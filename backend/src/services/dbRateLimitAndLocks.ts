import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  computeTtlExpireAtDate,
  DEFAULT_OPERATION_LOCK_TTL_GRACE_MS,
  DEFAULT_RATE_LIMIT_TTL_GRACE_MS,
  getCols,
  isDatabaseConfigured,
} from '../db/mongodb.ts';
import { logSecurityEvent } from './logger.ts';

export interface DbRateLimitStore {
  incrementAndGet(params: {
    key: string;
    windowMs: number;
    nowMs: number;
  }): Promise<{ count: number; resetAtMs: number }>;
}

const memoryFallbackRateLimits = new Map<string, { count: number; resetAtMs: number }>();
const otpIpSpreadMap = new Map<string, { ipHashes: Set<string>; resetAtMs: number }>();

export function resetSecurityTrackingForTests(): void {
  memoryFallbackRateLimits.clear();
  otpIpSpreadMap.clear();
}

function hashRateLimitKey(prefix: string, rawIdentifier: string): string {
  const hashedId = crypto
    .createHash('sha256')
    .update(`${prefix}:${rawIdentifier}`)
    .digest('hex')
    .slice(0, 48);
  return `${prefix}:${hashedId}`;
}

function isDuplicateKeyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { code?: number }).code === 11000;
}

export function createMongoRateLimitStore(): DbRateLimitStore {
  return {
    async incrementAndGet({ key, windowMs, nowMs }) {
      const nextResetAtMs = nowMs + windowMs;
      const nextTtlExpireAt = computeTtlExpireAtDate(
        nextResetAtMs,
        DEFAULT_RATE_LIMIT_TTL_GRACE_MS
      );
      const cols = await getCols();
      const updated = await cols.rateLimits.findOneAndUpdate(
        { key },
        [
          {
            $set: {
              key,
              count: {
                $cond: [
                  { $lte: [{ $ifNull: ['$resetAtMs', 0] }, nowMs] },
                  1,
                  { $add: [{ $ifNull: ['$count', 0] }, 1] },
                ],
              },
              resetAtMs: {
                $cond: [
                  { $lte: [{ $ifNull: ['$resetAtMs', 0] }, nowMs] },
                  nextResetAtMs,
                  { $ifNull: ['$resetAtMs', nextResetAtMs] },
                ],
              },
              ttlExpireAt: {
                $cond: [
                  { $lte: [{ $ifNull: ['$resetAtMs', 0] }, nowMs] },
                  nextTtlExpireAt,
                  { $ifNull: ['$ttlExpireAt', nextTtlExpireAt] },
                ],
              },
            },
          },
        ],
        {
          upsert: true,
          returnDocument: 'after',
          projection: { _id: 0, count: 1, resetAtMs: 1 },
        }
      );

      return updated
        ? { count: updated.count, resetAtMs: updated.resetAtMs }
        : { count: 1, resetAtMs: nextResetAtMs };
    },
  };
}

export async function consumeSlidingWindowRateLimit(
  store: DbRateLimitStore,
  params: { key: string; windowMs: number; max: number; nowMs?: number }
): Promise<{ allowed: boolean; count: number; remaining: number; retryAfterSeconds: number }> {
  const nowMs = params.nowMs ?? Date.now();
  const row = await store.incrementAndGet({
    key: params.key,
    windowMs: params.windowMs,
    nowMs,
  });

  const allowed = row.count <= params.max;
  const remaining = Math.max(0, params.max - row.count);
  const retryAfterSeconds = Math.max(1, Math.ceil((row.resetAtMs - nowMs) / 1000));

  return {
    allowed,
    count: row.count,
    remaining,
    retryAfterSeconds,
  };
}

export async function consumeRateLimitBucket(params: {
  prefix: string;
  identifier: string;
  windowMs: number;
  max: number;
  nowMs?: number;
}): Promise<{ allowed: boolean; count: number; remaining: number; retryAfterSeconds: number }> {
  const nowMs = params.nowMs ?? Date.now();
  const key = hashRateLimitKey(params.prefix, params.identifier);

  if (isDatabaseConfigured()) {
    try {
      const mongoStore = createMongoRateLimitStore();
      return await consumeSlidingWindowRateLimit(mongoStore, {
        key,
        windowMs: params.windowMs,
        max: params.max,
        nowMs,
      });
    } catch {
      // Fall through safely to bounded in-memory bucket
    }
  }

  const prev = memoryFallbackRateLimits.get(key);
  const current =
    !prev || prev.resetAtMs <= nowMs
      ? { count: 1, resetAtMs: nowMs + params.windowMs }
      : { count: prev.count + 1, resetAtMs: prev.resetAtMs };
  memoryFallbackRateLimits.set(key, current);
  return {
    allowed: current.count <= params.max,
    count: current.count,
    remaining: Math.max(0, params.max - current.count),
    retryAfterSeconds: Math.max(1, Math.ceil((current.resetAtMs - nowMs) / 1000)),
  };
}

export async function isRateLimitBucketExceeded(params: {
  prefix: string;
  identifier: string;
  max: number;
  nowMs?: number;
}): Promise<{ exceeded: boolean; count: number; retryAfterSeconds: number }> {
  const nowMs = params.nowMs ?? Date.now();
  const key = hashRateLimitKey(params.prefix, params.identifier);

  if (isDatabaseConfigured()) {
    try {
      const cols = await getCols();
      const row = await cols.rateLimits.findOne(
        { key },
        { projection: { _id: 0, count: 1, resetAtMs: 1 } }
      );
      if (row && row.resetAtMs > nowMs) {
        return {
          exceeded: row.count >= params.max,
          count: row.count,
          retryAfterSeconds: Math.max(1, Math.ceil((row.resetAtMs - nowMs) / 1000)),
        };
      }
      return { exceeded: false, count: 0, retryAfterSeconds: 0 };
    } catch {
      // Fall through to in-memory check
    }
  }

  const prev = memoryFallbackRateLimits.get(key);
  if (prev && prev.resetAtMs > nowMs) {
    return {
      exceeded: prev.count >= params.max,
      count: prev.count,
      retryAfterSeconds: Math.max(1, Math.ceil((prev.resetAtMs - nowMs) / 1000)),
    };
  }
  return { exceeded: false, count: 0, retryAfterSeconds: 0 };
}

export function recordOtpEmailIpAnomaly(params: {
  email: string;
  ip: string;
  windowMs?: number;
  maxDistinctIps?: number;
  nowMs?: number;
}): { suspicious: boolean; distinctIps: number; retryAfterSeconds: number } {
  const nowMs = params.nowMs ?? Date.now();
  const windowMs = params.windowMs ?? 15 * 60 * 1000;
  const maxDistinctIps = params.maxDistinctIps ?? 3;
  const emailKey = hashRateLimitKey('otp_spray_email', params.email.trim().toLowerCase());
  const ipHash = crypto
    .createHash('sha256')
    .update(params.ip || 'unknown')
    .digest('hex')
    .slice(0, 16);

  if (otpIpSpreadMap.size > 5000) {
    for (const [k, entry] of otpIpSpreadMap.entries()) {
      if (entry.resetAtMs <= nowMs) otpIpSpreadMap.delete(k);
    }
  }

  let entry = otpIpSpreadMap.get(emailKey);
  if (!entry || entry.resetAtMs <= nowMs) {
    entry = { ipHashes: new Set([ipHash]), resetAtMs: nowMs + windowMs };
    otpIpSpreadMap.set(emailKey, entry);
  } else {
    entry.ipHashes.add(ipHash);
  }

  const distinctIps = entry.ipHashes.size;
  const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAtMs - nowMs) / 1000));
  return {
    suspicious: distinctIps > maxDistinctIps,
    distinctIps,
    retryAfterSeconds,
  };
}

/**
 * MongoDB-persisted variant of OTP email IP-spray anomaly detection so counts survive
 * server restarts and remain consistent across multiple Node.js instances.
 * Falls back safely to the bounded in-memory map if DB is unconfigured or temporarily unreachable.
 */
export async function recordOtpEmailIpAnomalyAsync(params: {
  email: string;
  ip: string;
  windowMs?: number;
  maxDistinctIps?: number;
  nowMs?: number;
}): Promise<{ suspicious: boolean; distinctIps: number; retryAfterSeconds: number }> {
  const nowMs = params.nowMs ?? Date.now();
  const windowMs = params.windowMs ?? 15 * 60 * 1000;
  const maxDistinctIps = params.maxDistinctIps ?? 3;
  const emailKey = hashRateLimitKey('otp_spray_email', params.email.trim().toLowerCase());
  const ipHash = crypto
    .createHash('sha256')
    .update(params.ip || 'unknown')
    .digest('hex')
    .slice(0, 16);

  if (isDatabaseConfigured()) {
    try {
      const cols = await getCols();
      const nextResetAtMs = nowMs + windowMs;
      const nextTtlExpireAt = computeTtlExpireAtDate(
        nextResetAtMs,
        DEFAULT_RATE_LIMIT_TTL_GRACE_MS
      );
      const updated = await cols.rateLimits.findOneAndUpdate(
        { key: emailKey },
        [
          {
            $set: {
              key: emailKey,
              ipHashes: {
                $cond: [
                  { $lte: [{ $ifNull: ['$resetAtMs', 0] }, nowMs] },
                  [ipHash],
                  { $setUnion: [{ $ifNull: ['$ipHashes', []] }, [ipHash]] },
                ],
              },
              resetAtMs: {
                $cond: [
                  { $lte: [{ $ifNull: ['$resetAtMs', 0] }, nowMs] },
                  nextResetAtMs,
                  { $ifNull: ['$resetAtMs', nextResetAtMs] },
                ],
              },
              ttlExpireAt: {
                $cond: [
                  { $lte: [{ $ifNull: ['$resetAtMs', 0] }, nowMs] },
                  nextTtlExpireAt,
                  { $ifNull: ['$ttlExpireAt', nextTtlExpireAt] },
                ],
              },
            },
          },
          {
            $set: {
              count: { $size: '$ipHashes' },
            },
          },
        ],
        {
          upsert: true,
          returnDocument: 'after',
          projection: { _id: 0, count: 1, resetAtMs: 1, ipHashes: 1 },
        }
      );

      if (updated) {
        const distinctIps = Array.isArray(updated.ipHashes)
          ? updated.ipHashes.length
          : updated.count;
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil(((updated.resetAtMs ?? nextResetAtMs) - nowMs) / 1000)
        );
        return {
          suspicious: distinctIps > maxDistinctIps,
          distinctIps,
          retryAfterSeconds,
        };
      }
    } catch {
      // Fall through safely to bounded in-memory tracking
    }
  }

  return recordOtpEmailIpAnomaly(params);
}

export function createDbRateLimitMiddleware(options: {
  prefix: string;
  windowMs: number;
  max: number;
  code: string;
  message: string;
  keyGenerator?: (req: Request) => string;
  skip?: (req: Request) => boolean;
}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (options.skip?.(req)) {
      next();
      return;
    }

    const rawIdentifier = options.keyGenerator
      ? options.keyGenerator(req)
      : req.ip || req.socket.remoteAddress || 'unknown';

    const result = await consumeRateLimitBucket({
      prefix: options.prefix,
      identifier: rawIdentifier,
      windowMs: options.windowMs,
      max: options.max,
    });

    res.setHeader('RateLimit-Limit', String(options.max));
    res.setHeader('RateLimit-Remaining', String(result.remaining));
    res.setHeader('RateLimit-Reset', String(result.retryAfterSeconds));

    if (!result.allowed) {
      logSecurityEvent('security.rate_limited', req, {
        limiterPrefix: options.prefix,
        code: options.code,
        retryAfterSeconds: result.retryAfterSeconds,
      });
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(429).json({
        code: options.code,
        message: options.message,
        retryAfterSeconds: result.retryAfterSeconds,
      });
      return;
    }

    next();
  };
}

// ---------------------------------------------------------------------------
// MongoDB-Backed Distributed Operation Locks (Multi-Instance Safe Refund/Cancel Mutex)
// ---------------------------------------------------------------------------

export class OperationLockUnavailableError extends Error {
  readonly code = 'LOCK_UNAVAILABLE';
  readonly statusCode = 503;
  constructor(
    message = 'Distributed order operation lock is unavailable. Please retry in a few moments.'
  ) {
    super(message);
    this.name = 'OperationLockUnavailableError';
  }
}

export interface OperationLockStore {
  tryClaimLock(params: {
    lockKey: string;
    ownerId: string;
    expiresAtMs: number;
    nowMs: number;
    nowIso: string;
  }): Promise<boolean>;
  releaseLock(params: { lockKey: string; ownerId: string }): Promise<void>;
}

const localFallbackLocks = new Map<string, { ownerId: string; expiresAtMs: number }>();

export function createMongoOperationLockStore(): OperationLockStore {
  return {
    async tryClaimLock({ lockKey, ownerId, expiresAtMs, nowMs, nowIso }) {
      const cols = await getCols();
      const ttlExpireAt = computeTtlExpireAtDate(
        expiresAtMs,
        DEFAULT_OPERATION_LOCK_TTL_GRACE_MS
      );
      // 1. Reclaim an expired lock atomically if one exists
      const reclaimed = await cols.operationLocks.findOneAndUpdate(
        { lockKey, expiresAtMs: { $lte: nowMs } },
        { $set: { ownerId, expiresAtMs, createdAt: nowIso, ttlExpireAt } },
        { returnDocument: 'after', projection: { _id: 0, ownerId: 1 } }
      );
      if (reclaimed) {
        return reclaimed.ownerId === ownerId;
      }

      // 2. Otherwise insert a fresh lock document; E11000 means a live lock is already held
      try {
        await cols.operationLocks.insertOne({
          lockKey,
          ownerId,
          expiresAtMs,
          createdAt: nowIso,
          ttlExpireAt,
        });
        return true;
      } catch (err) {
        if (isDuplicateKeyError(err)) {
          return false;
        }
        throw err;
      }
    },
    async releaseLock({ lockKey, ownerId }) {
      const cols = await getCols();
      await cols.operationLocks.deleteOne({ lockKey, ownerId });
    },
  };
}

export async function acquireOperationLockWithStore(
  store: OperationLockStore,
  lockKey: string,
  ttlMs = 60_000,
  nowMs = Date.now()
): Promise<{ acquired: boolean; ownerId: string }> {
  const ownerId = `lock_${crypto.randomUUID()}`;
  const acquired = await store.tryClaimLock({
    lockKey,
    ownerId,
    expiresAtMs: nowMs + Math.max(5_000, ttlMs),
    nowMs,
    nowIso: new Date(nowMs).toISOString(),
  });
  return { acquired, ownerId };
}

export async function releaseOperationLockWithStore(
  store: OperationLockStore,
  lockKey: string,
  ownerId: string
): Promise<void> {
  await store.releaseLock({ lockKey, ownerId });
}

export async function acquireOrderOperationLock(
  orderId: string,
  ttlMs = 60_000
): Promise<{ acquired: boolean; ownerId: string; mode: 'db' | 'memory' }> {
  const lockKey = `order_mutation:${orderId}`;
  const nowMs = Date.now();
  const ownerId = `lock_${crypto.randomUUID()}`;

  const local = localFallbackLocks.get(lockKey);
  if (local && local.expiresAtMs > nowMs) {
    return { acquired: false, ownerId, mode: 'memory' };
  }

  localFallbackLocks.set(lockKey, { ownerId, expiresAtMs: nowMs + ttlMs });

  if (!isDatabaseConfigured()) {
    return { acquired: true, ownerId, mode: 'memory' };
  }

  try {
    const dbStore = createMongoOperationLockStore();
    const acquired = await dbStore.tryClaimLock({
      lockKey,
      ownerId,
      expiresAtMs: nowMs + ttlMs,
      nowMs,
      nowIso: new Date(nowMs).toISOString(),
    });
    if (!acquired) {
      localFallbackLocks.delete(lockKey);
    }
    return { acquired, ownerId, mode: 'db' };
  } catch (err) {
    localFallbackLocks.delete(lockKey);
    throw new OperationLockUnavailableError(
      err instanceof Error
        ? `Distributed order lock failed (${err.message}). Please retry shortly.`
        : 'Distributed order operation lock is unavailable. Please retry in a few moments.'
    );
  }
}

export async function releaseOrderOperationLock(
  orderId: string,
  ownerId: string
): Promise<void> {
  const lockKey = `order_mutation:${orderId}`;
  const local = localFallbackLocks.get(lockKey);
  if (local && local.ownerId === ownerId) {
    localFallbackLocks.delete(lockKey);
  }
  if (isDatabaseConfigured()) {
    await createMongoOperationLockStore()
      .releaseLock({ lockKey, ownerId })
      .catch(() => undefined);
  }
}
