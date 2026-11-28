import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { and, eq, lte, sql } from 'drizzle-orm';
import { db, isDatabaseConfigured } from '../db/index.ts';
import { operationLocks, rateLimits } from '../db/schema.ts';

export interface DbRateLimitStore {
  incrementAndGet(params: {
    key: string;
    windowMs: number;
    nowMs: number;
  }): Promise<{ count: number; resetAtMs: number }>;
}

const memoryFallbackRateLimits = new Map<string, { count: number; resetAtMs: number }>();

export function createDrizzleRateLimitStore(): DbRateLimitStore {
  return {
    async incrementAndGet({ key, windowMs, nowMs }) {
      const nextResetAtMs = nowMs + windowMs;
      const [row] = await db
        .insert(rateLimits)
        .values({
          key,
          count: 1,
          resetAtMs: nextResetAtMs,
        })
        .onConflictDoUpdate({
          target: rateLimits.key,
          set: {
            count: sql`CASE WHEN ${rateLimits.resetAtMs} <= ${nowMs} THEN 1 ELSE ${rateLimits.count} + 1 END`,
            resetAtMs: sql`CASE WHEN ${rateLimits.resetAtMs} <= ${nowMs} THEN ${nextResetAtMs} ELSE ${rateLimits.resetAtMs} END`,
          },
        })
        .returning({
          count: rateLimits.count,
          resetAtMs: rateLimits.resetAtMs,
        });

      return row ?? { count: 1, resetAtMs: nextResetAtMs };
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

export function createDbRateLimitMiddleware(options: {
  prefix: string;
  windowMs: number;
  max: number;
  code: string;
  message: string;
  keyGenerator?: (req: Request) => string;
}) {
  const drizzleStore = createDrizzleRateLimitStore();

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const rawIdentifier = options.keyGenerator
      ? options.keyGenerator(req)
      : req.ip || req.socket.remoteAddress || 'unknown';
    const hashedId = crypto
      .createHash('sha256')
      .update(`${options.prefix}:${rawIdentifier}`)
      .digest('hex')
      .slice(0, 48);
    const key = `${options.prefix}:${hashedId}`;
    const nowMs = Date.now();

    let result: {
      allowed: boolean;
      count: number;
      remaining: number;
      retryAfterSeconds: number;
    };

    if (isDatabaseConfigured()) {
      try {
        result = await consumeSlidingWindowRateLimit(drizzleStore, {
          key,
          windowMs: options.windowMs,
          max: options.max,
          nowMs,
        });
      } catch {
        // Degrade safely to in-memory counter if transient DB read/write fails
        const prev = memoryFallbackRateLimits.get(key);
        const current =
          !prev || prev.resetAtMs <= nowMs
            ? { count: 1, resetAtMs: nowMs + options.windowMs }
            : { count: prev.count + 1, resetAtMs: prev.resetAtMs };
        memoryFallbackRateLimits.set(key, current);
        result = {
          allowed: current.count <= options.max,
          count: current.count,
          remaining: Math.max(0, options.max - current.count),
          retryAfterSeconds: Math.max(1, Math.ceil((current.resetAtMs - nowMs) / 1000)),
        };
      }
    } else {
      const prev = memoryFallbackRateLimits.get(key);
      const current =
        !prev || prev.resetAtMs <= nowMs
          ? { count: 1, resetAtMs: nowMs + options.windowMs }
          : { count: prev.count + 1, resetAtMs: prev.resetAtMs };
      memoryFallbackRateLimits.set(key, current);
      result = {
        allowed: current.count <= options.max,
        count: current.count,
        remaining: Math.max(0, options.max - current.count),
        retryAfterSeconds: Math.max(1, Math.ceil((current.resetAtMs - nowMs) / 1000)),
      };
    }

    res.setHeader('RateLimit-Limit', String(options.max));
    res.setHeader('RateLimit-Remaining', String(result.remaining));
    res.setHeader('RateLimit-Reset', String(result.retryAfterSeconds));

    if (!result.allowed) {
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
// DB-Backed Distributed Operation Locks (Multi-Instance Safe Refund/Cancel Mutex)
// ---------------------------------------------------------------------------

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

export function createDrizzleOperationLockStore(): OperationLockStore {
  return {
    async tryClaimLock({ lockKey, ownerId, expiresAtMs, nowMs, nowIso }) {
      const rows = await db
        .insert(operationLocks)
        .values({
          lockKey,
          ownerId,
          expiresAtMs,
          createdAt: nowIso,
        })
        .onConflictDoUpdate({
          target: operationLocks.lockKey,
          set: {
            ownerId,
            expiresAtMs,
            createdAt: nowIso,
          },
          where: lte(operationLocks.expiresAtMs, nowMs),
        })
        .returning({ ownerId: operationLocks.ownerId });

      return rows.length > 0 && rows[0].ownerId === ownerId;
    },
    async releaseLock({ lockKey, ownerId }) {
      await db
        .delete(operationLocks)
        .where(
          and(eq(operationLocks.lockKey, lockKey), eq(operationLocks.ownerId, ownerId))
        );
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

  // Fast in-process contention check
  const local = localFallbackLocks.get(lockKey);
  if (local && local.expiresAtMs > nowMs) {
    return { acquired: false, ownerId, mode: 'memory' };
  }

  localFallbackLocks.set(lockKey, { ownerId, expiresAtMs: nowMs + ttlMs });

  if (!isDatabaseConfigured()) {
    return { acquired: true, ownerId, mode: 'memory' };
  }

  try {
    const dbStore = createDrizzleOperationLockStore();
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
  } catch {
    return { acquired: true, ownerId, mode: 'memory' };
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
    await createDrizzleOperationLockStore()
      .releaseLock({ lockKey, ownerId })
      .catch(() => undefined);
  }
}
