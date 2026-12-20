import crypto from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { UserDoc } from '../db/collections.ts';
import {
  computeTtlExpireAtDate,
  getCols,
  getOtpTtlGraceMs,
  isDatabaseConfigured,
  runMongoTransaction,
} from '../db/mongodb.ts';
import { getConfiguredAdminEmails } from '../db/seed.ts';
import { verifyFirebaseIdToken } from '../lib/firebase-admin.ts';
import {
  getAdminPanelPath,
  getOtpTtlMinutes,
  getOtpTtlMs,
  getPositiveIntEnv,
  getSessionSecret,
  isProductionEnv,
  isSmtpConfigured,
  sendOtpEmail,
  verifyCaptchaTokenIfConfigured,
} from '../services/config.ts';
import {
  acquireOperationLockWithStore,
  consumeRateLimitBucket,
  createDbRateLimitMiddleware,
  createMongoOperationLockStore,
  isRateLimitBucketExceeded,
  type OperationLockStore,
  recordOtpEmailIpAnomalyAsync,
  releaseOperationLockWithStore,
} from '../services/dbRateLimitAndLocks.ts';
import { logError, logSecurityEvent } from '../services/logger.ts';
import {
  type AuthRequest,
  canLinkGoogleUid,
  clearSessionCookie,
  hashSecretToken,
  issueUserSession,
  optionalAuth,
  requireAuth,
  SESSION_COOKIE_NAME,
} from '../middleware/auth.ts';
import { type DbUserRow, serializeUser } from '../services/serializers.ts';

const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const REGISTRATION_TOKEN_TTL_MS = 5 * 60 * 1000;

export interface ActiveOtpRow {
  id: string;
  email: string;
  codeHash: string;
  purpose: string;
  pendingName: string | null;
  attempts: number;
  expiresAt: number;
  createdAt: number;
}

export interface AuthStore {
  findUserByEmail(email: string): Promise<DbUserRow | null>;
  getLatestActiveOtp(email: string): Promise<ActiveOtpRow | null>;
  replaceActiveOtp(params: {
    email: string;
    codeHash: string;
    purpose: 'signin' | 'signup';
    pendingName: string;
    expiresAt: number;
    nowMs: number;
  }): Promise<void>;
  markOtpUsed(otpId: string, nowMs: number): Promise<void>;
  incrementOtpAttempts(
    otpId: string,
    maxAttempts: number,
    nowMs: number
  ): Promise<{ attempts: number; lockedOut: boolean } | null>;
  claimOtpAndSignInOrRegister(params: {
    otpId: string;
    nowMs: number;
    email: string;
    resolvedRole: 'customer' | 'admin';
    username?: string;
    pendingName?: string | null;
    purpose?: string;
  }): Promise<
    | { status: 'authenticated'; user: DbUserRow; isReturningUser: boolean }
    | { status: 'needs_username'; otpId: string; email: string }
  >;
  completeOtpRegistration(params: {
    otpId: string;
    email: string;
    username: string;
    resolvedRole: 'customer' | 'admin';
    nowMs: number;
  }): Promise<{ user: DbUserRow; isReturningUser: boolean }>;
  upsertGoogleUser(params: {
    uid: string;
    email: string;
    displayName: string;
    resolvedRole: 'customer' | 'admin';
    nowIso: string;
  }): Promise<{ user: DbUserRow; isReturningUser: boolean; linked: boolean }>;
  revokeSessionById(sessionId: string, nowMs: number): Promise<void>;
  revokeSessionByTokenHash(tokenHash: string, nowMs: number): Promise<void>;
  revokeAllSessionsForUser?(userId: string, nowMs: number): Promise<number>;
  markSessionReauthenticated(sessionId: string, nowMs: number): Promise<void>;
  updateUserProfile(params: {
    userId: string;
    name: string;
    phone: string;
    nowIso: string;
  }): Promise<DbUserRow>;
  anonymizeCustomerAccount?(params: {
    userId: string;
    email: string;
    nowMs: number;
    nowIso: string;
  }): Promise<
    | { status: 'anonymized'; anonymizedEmail: string }
    | { status: 'blocked_active_orders'; activeOrderCount: number }
    | { status: 'not_found' }
  >;
}

export function createMongoAuthStore(): AuthStore {
  return {
    async findUserByEmail(email) {
      const cols = await getCols();
      const row = await cols.users.findOne({ email }, { projection: { _id: 0 } });
      return row ?? null;
    },

    async getLatestActiveOtp(email) {
      const cols = await getCols();
      const row = await cols.emailOtps.findOne(
        { email, usedAt: null },
        { sort: { createdAt: -1 }, projection: { _id: 0 } }
      );
      return row ?? null;
    },

    async replaceActiveOtp({
      email,
      codeHash,
      purpose,
      pendingName,
      expiresAt,
      nowMs,
    }) {
      const cols = await getCols();
      await runMongoTransaction(async (session) => {
        await cols.emailOtps.updateMany(
          { email, usedAt: null },
          { $set: { usedAt: nowMs } },
          { session }
        );

        await cols.emailOtps.insertOne(
          {
            id: `otp_${crypto.randomUUID()}`,
            email,
            codeHash,
            purpose,
            pendingName,
            attempts: 0,
            usedAt: null,
            expiresAt,
            createdAt: nowMs,
            ttlExpireAt: computeTtlExpireAtDate(expiresAt, getOtpTtlGraceMs()),
          },
          { session }
        );
      });
    },

    async markOtpUsed(otpId, nowMs) {
      const cols = await getCols();
      await cols.emailOtps.updateOne({ id: otpId }, { $set: { usedAt: nowMs } });
    },

    async incrementOtpAttempts(otpId, maxAttempts, nowMs) {
      const cols = await getCols();
      const updated = await cols.emailOtps.findOneAndUpdate(
        { id: otpId, usedAt: null, attempts: { $lt: maxAttempts } },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after', projection: { _id: 0, attempts: 1 } }
      );
      if (!updated) {
        await cols.emailOtps.updateOne(
          { id: otpId, usedAt: null, attempts: { $gte: maxAttempts } },
          { $set: { usedAt: nowMs } }
        );
        return null;
      }
      const lockedOut = updated.attempts >= maxAttempts;
      if (lockedOut) {
        await cols.emailOtps.updateOne(
          { id: otpId, usedAt: null, attempts: { $gte: maxAttempts } },
          { $set: { usedAt: nowMs } }
        );
      }
      return { attempts: updated.attempts, lockedOut };
    },

    async claimOtpAndSignInOrRegister({
      otpId,
      nowMs,
      email,
      resolvedRole,
      username,
      pendingName,
      purpose,
    }) {
      const cols = await getCols();
      return runMongoTransaction(async (session) => {
        const claimedOtp = await cols.emailOtps.findOneAndUpdate(
          {
            id: otpId,
            usedAt: null,
            expiresAt: { $gt: nowMs },
            attempts: { $lt: MAX_OTP_ATTEMPTS },
          },
          { $set: { usedAt: nowMs } },
          {
            session,
            returnDocument: 'after',
            projection: { _id: 0, id: 1, purpose: 1 },
          }
        );

        if (!claimedOtp) {
          throw new Error('OTP_ALREADY_USED');
        }

        const nowIso = new Date(nowMs).toISOString();
        const existingUser = await cols.users.findOne(
          { email },
          { session, projection: { _id: 0 } }
        );

        if (existingUser) {
          await cols.emailOtps.updateOne(
            { id: otpId },
            { $set: { purpose: 'reg_completed' } },
            { session }
          );

          const providers: string[] = JSON.parse(existingUser.providersJson || '[]');
          const nextProviders = providers.includes('email-otp')
            ? providers
            : [...providers, 'email-otp'];

          const updated = await cols.users.findOneAndUpdate(
            { id: existingUser.id },
            {
              $set: {
                providersJson: JSON.stringify(nextProviders),
                role: resolvedRole,
                updatedAt: nowIso,
              },
            },
            { session, returnDocument: 'after', projection: { _id: 0 } }
          );

          return {
            status: 'authenticated',
            user: updated ?? existingUser,
            isReturningUser: true,
          };
        }

        const resolvedName = (username || pendingName || '').trim();
        if (resolvedName.length < 2) {
          const effectivePurpose = purpose ?? claimedOtp.purpose;
          if (effectivePurpose === 'signup') {
            throw new Error('USERNAME_REQUIRED');
          }
          return {
            status: 'needs_username',
            otpId: claimedOtp.id,
            email,
          };
        }

        await cols.emailOtps.updateOne(
          { id: otpId },
          { $set: { purpose: 'reg_completed' } },
          { session }
        );

        const newUserDoc: UserDoc = {
          id: `usr_${crypto.randomUUID()}`,
          uid: null,
          email,
          name: resolvedName,
          phone: '',
          role: resolvedRole,
          providersJson: JSON.stringify(['email-otp']),
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        // Use upsert $setOnInsert so concurrent races never trigger E11000 inside a Mongo transaction
        const upsertRes = await cols.users.updateOne(
          { email },
          { $setOnInsert: newUserDoc },
          { upsert: true, session }
        );

        if ((upsertRes.upsertedCount ?? 0) === 0) {
          const racedUser = await cols.users.findOne(
            { email },
            { session, projection: { _id: 0 } }
          );
          if (racedUser) {
            return {
              status: 'authenticated',
              user: racedUser,
              isReturningUser: true,
            };
          }
        }

        return {
          status: 'authenticated',
          user: newUserDoc,
          isReturningUser: false,
        };
      });
    },

    async completeOtpRegistration({
      otpId,
      email,
      username,
      resolvedRole,
      nowMs,
    }) {
      const cols = await getCols();
      return runMongoTransaction(async (session) => {
        const claimedReg = await cols.emailOtps.findOneAndUpdate(
          {
            id: otpId,
            email,
            usedAt: { $ne: null },
            purpose: { $ne: 'reg_completed' },
          },
          { $set: { purpose: 'reg_completed' } },
          {
            session,
            returnDocument: 'after',
            projection: { _id: 0, id: 1 },
          }
        );

        if (!claimedReg) {
          throw new Error('REGISTRATION_TOKEN_USED');
        }

        const nowIso = new Date(nowMs).toISOString();
        const existingUser = await cols.users.findOne(
          { email },
          { session, projection: { _id: 0 } }
        );

        if (existingUser) {
          const providers: string[] = JSON.parse(existingUser.providersJson || '[]');
          const nextProviders = providers.includes('email-otp')
            ? providers
            : [...providers, 'email-otp'];

          const updated = await cols.users.findOneAndUpdate(
            { id: existingUser.id },
            {
              $set: {
                providersJson: JSON.stringify(nextProviders),
                role: resolvedRole,
                updatedAt: nowIso,
              },
            },
            { session, returnDocument: 'after', projection: { _id: 0 } }
          );

          return { user: updated ?? existingUser, isReturningUser: true };
        }

        const cleanName = username.trim();
        if (cleanName.length < 2) {
          throw new Error('USERNAME_REQUIRED');
        }

        const newUserDoc: UserDoc = {
          id: `usr_${crypto.randomUUID()}`,
          uid: null,
          email,
          name: cleanName,
          phone: '',
          role: resolvedRole,
          providersJson: JSON.stringify(['email-otp']),
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        const upsertRes = await cols.users.updateOne(
          { email },
          { $setOnInsert: newUserDoc },
          { upsert: true, session }
        );

        if ((upsertRes.upsertedCount ?? 0) === 0) {
          const racedUser = await cols.users.findOne(
            { email },
            { session, projection: { _id: 0 } }
          );
          if (racedUser) {
            return { user: racedUser, isReturningUser: true };
          }
        }

        return { user: newUserDoc, isReturningUser: false };
      });
    },

    async upsertGoogleUser({ uid, email, displayName, resolvedRole, nowIso }) {
      const cols = await getCols();
      return runMongoTransaction(async (session) => {
        const byUid = await cols.users.findOne(
          { uid },
          { session, projection: { _id: 0 } }
        );
        const existingUser =
          byUid ??
          (await cols.users.findOne({ email }, { session, projection: { _id: 0 } }));

        if (existingUser) {
          if (!canLinkGoogleUid(existingUser.uid, uid)) {
            throw new Error('GOOGLE_UID_MISMATCH');
          }

          const providers: string[] = JSON.parse(existingUser.providersJson || '[]');
          const linkedNewProvider = !providers.includes('google');
          const nextProviders = linkedNewProvider ? [...providers, 'google'] : providers;

          const updated = await cols.users.findOneAndUpdate(
            { id: existingUser.id },
            {
              $set: {
                uid: existingUser.uid ?? uid,
                providersJson: JSON.stringify(nextProviders),
                role: resolvedRole,
                updatedAt: nowIso,
              },
            },
            { session, returnDocument: 'after', projection: { _id: 0 } }
          );

          return {
            user: updated ?? existingUser,
            isReturningUser: true,
            linked: linkedNewProvider,
          };
        }

        const candidateDoc: UserDoc = {
          id: `usr_${crypto.randomUUID()}`,
          uid,
          email,
          name: displayName,
          phone: '',
          role: resolvedRole,
          providersJson: JSON.stringify(['google']),
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        const upsertRes = await cols.users.updateOne(
          { email },
          { $setOnInsert: candidateDoc },
          { upsert: true, session }
        );

        if ((upsertRes.upsertedCount ?? 0) === 0) {
          const raced = await cols.users.findOne(
            { email },
            { session, projection: { _id: 0 } }
          );
          if (!raced || !canLinkGoogleUid(raced.uid, uid)) {
            throw new Error('GOOGLE_UID_MISMATCH');
          }
          const providers: string[] = JSON.parse(raced.providersJson || '[]');
          const linkedNewProvider = !providers.includes('google');
          const nextProviders = linkedNewProvider ? [...providers, 'google'] : providers;
          const updatedRaced = await cols.users.findOneAndUpdate(
            { id: raced.id },
            {
              $set: {
                uid: raced.uid ?? uid,
                providersJson: JSON.stringify(nextProviders),
                role: resolvedRole,
                updatedAt: nowIso,
              },
            },
            { session, returnDocument: 'after', projection: { _id: 0 } }
          );
          return {
            user: updatedRaced ?? raced,
            isReturningUser: true,
            linked: linkedNewProvider,
          };
        }

        return {
          user: candidateDoc,
          isReturningUser: false,
          linked: false,
        };
      });
    },

    async revokeSessionById(sessionId, nowMs) {
      const cols = await getCols();
      await cols.sessions.updateOne({ id: sessionId }, { $set: { revokedAt: nowMs } });
    },

    async revokeSessionByTokenHash(tokenHash, nowMs) {
      const cols = await getCols();
      await cols.sessions.updateMany(
        { tokenHash, revokedAt: null },
        { $set: { revokedAt: nowMs } }
      );
    },

    async revokeAllSessionsForUser(userId, nowMs) {
      const cols = await getCols();
      const result = await cols.sessions.updateMany(
        { userId, revokedAt: null },
        { $set: { revokedAt: nowMs } }
      );
      return result.modifiedCount ?? 0;
    },

    async markSessionReauthenticated(sessionId, nowMs) {
      const cols = await getCols();
      await cols.sessions.updateOne(
        { id: sessionId, revokedAt: null },
        { $set: { reauthAt: nowMs, lastActivityAt: nowMs } }
      );
    },

    async updateUserProfile({ userId, name, phone, nowIso }) {
      const cols = await getCols();
      const updated = await cols.users.findOneAndUpdate(
        { id: userId },
        { $set: { name, phone, updatedAt: nowIso } },
        { returnDocument: 'after', projection: { _id: 0 } }
      );
      if (!updated) {
        throw new Error('USER_NOT_FOUND');
      }
      return updated;
    },

    async anonymizeCustomerAccount({ userId, email, nowMs, nowIso }) {
      const cols = await getCols();
      return runMongoTransaction(async (session) => {
        const existingUser = await cols.users.findOne(
          { id: userId },
          { session, projection: { _id: 0, id: 1 } }
        );
        if (!existingUser) {
          return { status: 'not_found' };
        }

        const userOrders = await cols.orders
          .find({ userId }, { session, projection: { _id: 0, id: 1, status: 1 } })
          .toArray();

        const activeOrderIds = userOrders
          .filter(
            (o) =>
              o.status === 'Order Placed' ||
              o.status === 'Processing' ||
              o.status === 'Dispatched'
          )
          .map((o) => o.id);

        const userOrderIds = userOrders.map((o) => o.id);
        const unsettledRefundOrders =
          userOrderIds.length > 0
            ? await cols.payments
                .find(
                  {
                    orderId: { $in: userOrderIds },
                    $or: [{ refundStatus: 'Initiated' }, { gatewayStatus: 'authorized' }],
                  },
                  { session, projection: { _id: 0, orderId: 1 } }
                )
                .toArray()
            : [];

        const blockedIds = new Set([
          ...activeOrderIds,
          ...unsettledRefundOrders.map((p) => p.orderId),
        ]);
        if (blockedIds.size > 0) {
          return {
            status: 'blocked_active_orders',
            activeOrderCount: blockedIds.size,
          };
        }

        const anonymizedEmail = `deleted_${crypto
          .createHash('sha256')
          .update(`${userId}:${nowMs}`)
          .digest('hex')
          .slice(0, 16)}@anonymized.invalid`;

        await cols.users.updateOne(
          { id: userId },
          {
            $set: {
              name: 'Deleted Customer',
              email: anonymizedEmail,
              phone: '',
              uid: null,
              providersJson: '[]',
              updatedAt: nowIso,
            },
          },
          { session }
        );

        await cols.sessions.updateMany(
          { userId, revokedAt: null },
          { $set: { revokedAt: nowMs } },
          { session }
        );

        await cols.addresses.deleteMany({ userId }, { session });
        await cols.cartItems.deleteMany({ userId }, { session });
        await cols.reviewSnoozes.deleteMany({ userId }, { session });
        await cols.emailOtps.deleteMany({ email: email.toLowerCase() }, { session });

        return {
          status: 'anonymized',
          anonymizedEmail,
        };
      });
    },
  };
}

function hashOtpCode(email: string, code: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${email}:${code}`)
    .digest('hex');
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  const aBuf = Buffer.from(aHex, 'utf8');
  const bBuf = Buffer.from(bHex, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

interface PendingOtpRegistrationClaims {
  typ: 'otp_reg';
  email: string;
  otpId: string;
  exp: number;
}

export function issuePendingOtpRegistrationToken(
  params: { email: string; otpId: string },
  nowMs: number = Date.now()
): string {
  const payload: PendingOtpRegistrationClaims = {
    typ: 'otp_reg',
    email: params.email,
    otpId: params.otpId,
    exp: nowMs + REGISTRATION_TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`otp_reg:${encoded}`)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyPendingOtpRegistrationToken(
  token: string,
  nowMs: number = Date.now()
): PendingOtpRegistrationClaims | null {
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`otp_reg:${encoded}`)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as PendingOtpRegistrationClaims;
    if (
      !parsed ||
      parsed.typ !== 'otp_reg' ||
      typeof parsed.email !== 'string' ||
      typeof parsed.otpId !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= nowMs
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const requestOtpSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').max(254),
  username: z
    .string()
    .trim()
    .min(2, 'Username must be at least 2 characters.')
    .max(80, 'Username must be 80 characters or less.')
    .optional(),
  mode: z.enum(['signin', 'signup']).default('signin'),
  captchaToken: z.string().trim().max(4096).optional(),
});

const verifyOtpSchema = z.object({
  email: z.string().trim().email().max(254),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit verification code.'),
  username: z
    .string()
    .trim()
    .min(2, 'Username must be at least 2 characters.')
    .max(80, 'Username must be 80 characters or less.')
    .optional(),
});

const completeOtpRegistrationSchema = z.object({
  registrationToken: z.string().trim().min(10).max(1024),
  username: z
    .string()
    .trim()
    .min(2, 'Username must be at least 2 characters.')
    .max(80, 'Username must be 80 characters or less.'),
});

const googleLoginSchema = z.object({
  idToken: z.string().trim().min(20).optional(),
});

const adminStepUpSchema = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('otp'),
    otp: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'Enter the 6-digit verification code.'),
  }),
  z.object({
    method: z.literal('google'),
    idToken: z.string().trim().min(20, 'Google verification token is required.'),
  }),
]);

const updateProfileSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(100),
  phone: z.string().trim().max(25).optional().default(''),
});

const anonymizeAccountSchema = z.object({
  confirm: z.literal(true, {
    message: 'Please confirm permanent profile anonymization.',
  }),
  confirmEmail: z.string().trim().email('Enter your account email address to confirm.').max(254),
});

export interface CreateAuthRouterDeps {
  store?: AuthStore;
  sendOtpEmail?: typeof sendOtpEmail;
  verifyFirebaseIdToken?: (idToken: string) => Promise<{
    uid: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    auth_time?: number;
  }>;
  issueUserSession?: typeof issueUserSession;
  getAdminEmails?: () => Set<string>;
  otpRequestLimiter?: RequestHandler;
  otpVerifyLimiter?: RequestHandler;
  otpRequestLockStore?: OperationLockStore;
  optionalAuthMiddleware?: RequestHandler;
  requireAuthMiddleware?: RequestHandler;
  now?: () => number;
}

const memoryOtpRequestLocks = new Map<string, { ownerId: string; expiresAtMs: number }>();

function createMemoryOtpRequestLockStore(): OperationLockStore {
  return {
    async tryClaimLock({ lockKey, ownerId, expiresAtMs, nowMs }) {
      const existing = memoryOtpRequestLocks.get(lockKey);
      if (existing && existing.expiresAtMs > nowMs) {
        return false;
      }
      memoryOtpRequestLocks.set(lockKey, { ownerId, expiresAtMs });
      return true;
    },
    async releaseLock({ lockKey, ownerId }) {
      const existing = memoryOtpRequestLocks.get(lockKey);
      if (existing && existing.ownerId === ownerId) {
        memoryOtpRequestLocks.delete(lockKey);
      }
    },
  };
}

export function createAuthRouter(deps: CreateAuthRouterDeps = {}): Router {
  const router = Router();
  const store = deps.store ?? createMongoAuthStore();
  const deliverOtpEmail = deps.sendOtpEmail ?? sendOtpEmail;
  const verifyGoogleToken = deps.verifyFirebaseIdToken ?? verifyFirebaseIdToken;
  const issueSession = deps.issueUserSession ?? issueUserSession;
  const getAdminEmails = deps.getAdminEmails ?? getConfiguredAdminEmails;
  const now = deps.now ?? (() => Date.now());
  const defaultLockStore = deps.otpRequestLockStore
    ?? (deps.store ? createMemoryOtpRequestLockStore() : createMongoOperationLockStore());

  const otpIpLimitMax = getPositiveIntEnv('OTP_LIMIT_PER_IP', 10, 3, 100);
  const otpEmailLimitMax = getPositiveIntEnv('OTP_LIMIT_PER_EMAIL', 3, 2, 30);
  const signupIpLimitMax = getPositiveIntEnv('SIGNUP_LIMIT_PER_IP', 3, 2, 50);
  const otpHourlyLockoutMax = getPositiveIntEnv('OTP_MAX_FAILED_PER_HOUR', 10, 3, 50);

  const otpRequestLimiter =
    deps.otpRequestLimiter ??
    createDbRateLimitMiddleware({
      prefix: 'auth_otp_ip',
      windowMs: 15 * 60 * 1000,
      max: otpIpLimitMax,
      code: 'RATE_LIMITED',
      message: 'Too many OTP requests from this network. Please wait a few minutes before retrying.',
      keyGenerator: (req) => req.ip || req.socket.remoteAddress || 'unknown',
    });

  const otpVerifyLimiter =
    deps.otpVerifyLimiter ??
    createDbRateLimitMiddleware({
      prefix: 'auth_otp_verify',
      windowMs: 15 * 60 * 1000,
      max: 20,
      code: 'RATE_LIMITED',
      message: 'Too many verification attempts. Please request a fresh code.',
    });

  const optionalAuthMw = deps.optionalAuthMiddleware ?? optionalAuth;
  const requireAuthMw = deps.requireAuthMiddleware ?? requireAuth;

  router.post('/otp/request', otpRequestLimiter, async (req, res, next) => {
    try {
      const parsed = requestOtpSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid email OTP request.',
        });
        return;
      }

      // Validate signup username BEFORE DB lookup so existing vs non-existing accounts behave identically
      if (parsed.data.mode === 'signup' && !parsed.data.username) {
        res.status(400).json({
          code: 'USERNAME_REQUIRED',
          message:
            'Please enter a username (at least 2 characters) to create your account.',
        });
        return;
      }

      const captchaResult = await verifyCaptchaTokenIfConfigured(
        parsed.data.captchaToken,
        req.ip
      );
      if (!captchaResult.ok) {
        logSecurityEvent('security.captcha_failed', req, {
          path: '/api/auth/otp/request',
        });
        res.status(400).json({
          code: 'CAPTCHA_FAILED',
          message: captchaResult.reason || 'CAPTCHA verification failed.',
        });
        return;
      }

      const normalizedEmail = parsed.data.email.toLowerCase();
      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
      const nowMs = now();

      // Anti-bot spray detection: >3 distinct IPs requesting OTP for same email within 15 minutes
      const anomaly = await recordOtpEmailIpAnomalyAsync({
        email: normalizedEmail,
        ip: clientIp,
        nowMs,
      });
      if (anomaly.suspicious) {
        logSecurityEvent('security.otp_bot_spray_detected', req, {
          distinctIps: anomaly.distinctIps,
          email: normalizedEmail,
        });
        res.setHeader('Retry-After', String(anomaly.retryAfterSeconds));
        res.status(429).json({
          code: 'BOT_ANOMALY_BLOCKED',
          retryAfterSeconds: anomaly.retryAfterSeconds,
          message:
            'Unusual verification activity detected for this email. Please wait before trying again.',
        });
        return;
      }

      // Serialize concurrent OTP requests for the same email so cooldown and quota cannot be raced
      const emailLockKey = `otp_req:${crypto.createHash('sha256').update(normalizedEmail).digest('hex').slice(0, 32)}`;
      const useDbLock = Boolean(deps.otpRequestLockStore) || (!deps.store && isDatabaseConfigured());
      const activeLockStore = useDbLock ? defaultLockStore : createMemoryOtpRequestLockStore();
      const lock = await acquireOperationLockWithStore(activeLockStore, emailLockKey, 15_000, nowMs);
      if (!lock.acquired) {
        res.setHeader('Retry-After', '5');
        res.status(429).json({
          code: 'OTP_COOLDOWN',
          retryAfterSeconds: 5,
          message: 'A verification code request is already in progress. Please wait a few seconds.',
        });
        return;
      }

      try {
        // Check resend cooldown BEFORE consuming per-email or signup quotas so impatient retries do not burn quota
        const latestActiveOtp = await store.getLatestActiveOtp(normalizedEmail);

        if (
          latestActiveOtp &&
          latestActiveOtp.expiresAt > nowMs &&
          nowMs - latestActiveOtp.createdAt < OTP_RESEND_COOLDOWN_MS
        ) {
          const retryAfterSeconds = Math.max(
            1,
            Math.ceil((OTP_RESEND_COOLDOWN_MS - (nowMs - latestActiveOtp.createdAt)) / 1000)
          );
          res.setHeader('Retry-After', String(retryAfterSeconds));
          res.status(429).json({
            code: 'OTP_COOLDOWN',
            retryAfterSeconds,
            message: `Please wait ${retryAfterSeconds}s before requesting another verification code.`,
          });
          return;
        }

        // Per-IP signup throttle
        if (parsed.data.mode === 'signup') {
          const signupIpBucket = await consumeRateLimitBucket({
            prefix: 'auth_signup_ip',
            identifier: clientIp,
            windowMs: 60 * 60 * 1000,
            max: signupIpLimitMax,
            nowMs,
          });
          if (!signupIpBucket.allowed) {
            logSecurityEvent('security.signup_rate_limited', req, {
              retryAfterSeconds: signupIpBucket.retryAfterSeconds,
            });
            res.setHeader('Retry-After', String(signupIpBucket.retryAfterSeconds));
            res.status(429).json({
              code: 'RATE_LIMITED',
              retryAfterSeconds: signupIpBucket.retryAfterSeconds,
              message:
                'Too many new account signups from this network. Please try again later.',
            });
            return;
          }
        }

        // Per-email OTP request rate limit
        const emailBucket = await consumeRateLimitBucket({
          prefix: 'auth_otp_email',
          identifier: normalizedEmail,
          windowMs: 15 * 60 * 1000,
          max: otpEmailLimitMax,
          nowMs,
        });
        if (!emailBucket.allowed) {
          logSecurityEvent('security.otp_email_rate_limited', req, {
            email: normalizedEmail,
            retryAfterSeconds: emailBucket.retryAfterSeconds,
          });
          res.setHeader('Retry-After', String(emailBucket.retryAfterSeconds));
          res.status(429).json({
            code: 'RATE_LIMITED',
            retryAfterSeconds: emailBucket.retryAfterSeconds,
            message:
              'Too many verification code requests for this email. Please wait a few minutes.',
          });
          return;
        }

        const existingUser = await store.findUserByEmail(normalizedEmail);
        const isReturningUser = Boolean(existingUser);
        const purpose: 'signin' | 'signup' = isReturningUser ? 'signin' : parsed.data.mode;
        const code = String(crypto.randomInt(100000, 1000000));
        const codeHash = hashOtpCode(normalizedEmail, code);
        const ttlMs = getOtpTtlMs();
        const ttlMinutes = getOtpTtlMinutes();
        const expiresAt = nowMs + ttlMs;

        if (!deps.sendOtpEmail && isProductionEnv() && !isSmtpConfigured()) {
          res.status(424).json({
            code: 'SMTP_NOT_CONFIGURED',
            message:
              'Email verification is temporarily unavailable. Please try again later or continue with Google.',
          });
          return;
        }

        // Never include existing account name in email or HTTP payload to prevent enumeration
        const submittedName = parsed.data.username?.trim() || '';

        let delivery: { deliveredVia: 'smtp' | 'dev-preview'; previewCode?: string };
        try {
          delivery = await deliverOtpEmail({
            to: normalizedEmail,
            code,
            username: submittedName || undefined,
            purpose,
          });
        } catch (error) {
          logError('auth.otp_email_delivery_failed', error);
          res.status(424).json({
            code: 'OTP_DELIVERY_FAILED',
            message: 'Unable to send verification code right now. Please try again shortly.',
          });
          return;
        }

        await store.replaceActiveOtp({
          email: normalizedEmail,
          codeHash,
          purpose,
          pendingName: isReturningUser ? existingUser!.name : submittedName,
          expiresAt,
          nowMs,
        });

        const allowOtpPreview = !isProductionEnv();
        // Strictly uniform HTTP response regardless of whether account exists (anti-enumeration)
        res.json({
          ok: true,
          deliveredVia: allowOtpPreview ? delivery.deliveredVia : 'smtp',
          expiresInSeconds: Math.round(ttlMs / 1000),
          ...(allowOtpPreview && delivery.previewCode
            ? { devOtpPreview: delivery.previewCode }
            : {}),
          message: `Verification code sent to ${normalizedEmail}. Valid for ${ttlMinutes} minutes.`,
        });
      } finally {
        await releaseOperationLockWithStore(activeLockStore, emailLockKey, lock.ownerId).catch(
          () => undefined
        );
      }
    } catch (err) {
      next(err);
    }
  });

  router.post('/otp/verify', otpVerifyLimiter, async (req, res, next) => {
    try {
      const parsed = verifyOtpSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid verification code.',
        });
        return;
      }

      const normalizedEmail = parsed.data.email.toLowerCase();
      const nowMs = now();

      const acctLockout = await isRateLimitBucketExceeded({
        prefix: 'otp_fail_acct',
        identifier: normalizedEmail,
        max: otpHourlyLockoutMax,
        nowMs,
      });
      if (acctLockout.exceeded) {
        logSecurityEvent('security.otp_account_locked', req, {
          email: normalizedEmail,
          retryAfterSeconds: acctLockout.retryAfterSeconds,
        });
        res.setHeader('Retry-After', String(acctLockout.retryAfterSeconds));
        res.status(429).json({
          code: 'OTP_ACCOUNT_LOCKED',
          retryAfterSeconds: acctLockout.retryAfterSeconds,
          message:
            'Too many failed verification attempts for this account. Please wait before trying again.',
        });
        return;
      }

      const latestOtp = await store.getLatestActiveOtp(normalizedEmail);

      if (!latestOtp) {
        res.status(400).json({
          code: 'OTP_NOT_FOUND',
          message: 'No active verification code found. Please request a new code.',
        });
        return;
      }

      if (latestOtp.expiresAt <= nowMs) {
        await store.markOtpUsed(latestOtp.id, nowMs);
        res.status(400).json({
          code: 'OTP_EXPIRED',
          message: 'Verification code expired. Please request a new code.',
        });
        return;
      }

      if (latestOtp.attempts >= MAX_OTP_ATTEMPTS) {
        await store.markOtpUsed(latestOtp.id, nowMs);
        res.status(429).json({
          code: 'OTP_LOCKED',
          message: 'Maximum verification attempts exceeded. Request a new code.',
        });
        return;
      }

      const candidateHash = hashOtpCode(normalizedEmail, parsed.data.otp);
      if (!timingSafeHexEqual(latestOtp.codeHash, candidateHash)) {
        const attemptResult = await store.incrementOtpAttempts(
          latestOtp.id,
          MAX_OTP_ATTEMPTS,
          nowMs
        );
        await consumeRateLimitBucket({
          prefix: 'otp_fail_acct',
          identifier: normalizedEmail,
          windowMs: 60 * 60 * 1000,
          max: otpHourlyLockoutMax,
          nowMs,
        });
        logSecurityEvent('security.otp_verify_failed', req, {
          email: normalizedEmail,
          attempts: attemptResult?.attempts ?? MAX_OTP_ATTEMPTS,
        });

        if (!attemptResult) {
          res.status(429).json({
            code: 'OTP_LOCKED',
            message: 'Maximum verification attempts exceeded. Request a new code.',
          });
          return;
        }

        res.status(400).json({
          code: 'OTP_INVALID',
          message: attemptResult.lockedOut
            ? 'Too many incorrect codes. Please request a fresh verification code.'
            : 'Incorrect verification code. Please check and try again.',
        });
        return;
      }

      const adminEmails = getAdminEmails();
      const resolvedRole: 'customer' | 'admin' = adminEmails.has(normalizedEmail)
        ? 'admin'
        : 'customer';

      const result = await store.claimOtpAndSignInOrRegister({
        otpId: latestOtp.id,
        nowMs,
        email: normalizedEmail,
        resolvedRole,
        username: parsed.data.username,
        pendingName: latestOtp.pendingName,
        purpose: latestOtp.purpose,
      });

      if (result.status === 'needs_username') {
        const registrationToken = issuePendingOtpRegistrationToken(
          { email: result.email, otpId: result.otpId },
          nowMs
        );
        res.status(200).json({
          ok: false,
          needsUsernameCompletion: true,
          registrationToken,
          message:
            'Email verified! Enter your full name to finish creating your Barely Junk account.',
        });
        return;
      }

      await issueSession(res, result.user.id, 'email-otp', req, { role: resolvedRole });

      const isVerifiedAdmin =
        result.user.role === 'admin' &&
        getAdminEmails().has(result.user.email.toLowerCase());
      res.json({
        ok: true,
        isReturningUser: result.isReturningUser,
        user: {
          ...serializeUser(result.user),
          ...(isVerifiedAdmin ? { adminPanelPath: getAdminPanelPath() } : {}),
        },
        message: result.isReturningUser
          ? `Welcome back, ${result.user.name}!`
          : `Welcome to Barely Junk, ${result.user.name}!`,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'OTP_ALREADY_USED') {
        res.status(400).json({
          code: 'OTP_ALREADY_USED',
          message: 'Verification code has already been used. Please request a new code.',
        });
        return;
      }
      if (err instanceof Error && err.message === 'USERNAME_REQUIRED') {
        res.status(400).json({
          code: 'USERNAME_REQUIRED',
          message: 'Username is required for new account registration.',
        });
        return;
      }
      next(err);
    }
  });

  router.post('/otp/complete-registration', otpVerifyLimiter, async (req, res, next) => {
    try {
      const parsed = completeOtpRegistrationSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid registration details.',
        });
        return;
      }

      const nowMs = now();
      const claims = verifyPendingOtpRegistrationToken(
        parsed.data.registrationToken,
        nowMs
      );
      if (!claims) {
        res.status(401).json({
          code: 'INVALID_REGISTRATION_TOKEN',
          message:
            'Your email verification session expired. Please request a fresh verification code.',
        });
        return;
      }

      const adminEmails = getAdminEmails();
      const resolvedRole: 'customer' | 'admin' = adminEmails.has(claims.email)
        ? 'admin'
        : 'customer';

      const result = await store.completeOtpRegistration({
        otpId: claims.otpId,
        email: claims.email,
        username: parsed.data.username,
        resolvedRole,
        nowMs,
      });

      await issueSession(res, result.user.id, 'email-otp', req, { role: resolvedRole });

      const isVerifiedAdmin =
        result.user.role === 'admin' &&
        getAdminEmails().has(result.user.email.toLowerCase());
      res.json({
        ok: true,
        isReturningUser: result.isReturningUser,
        user: {
          ...serializeUser(result.user),
          ...(isVerifiedAdmin ? { adminPanelPath: getAdminPanelPath() } : {}),
        },
        message: result.isReturningUser
          ? `Welcome back, ${result.user.name}!`
          : `Welcome to Barely Junk, ${result.user.name}!`,
      });
    } catch (err) {
      if (err instanceof Error && err.message === 'REGISTRATION_TOKEN_USED') {
        res.status(400).json({
          code: 'REGISTRATION_TOKEN_USED',
          message:
            'This verification session has already been used. Please sign in or request a new code.',
        });
        return;
      }
      if (err instanceof Error && err.message === 'USERNAME_REQUIRED') {
        res.status(400).json({
          code: 'USERNAME_REQUIRED',
          message: 'Username must be at least 2 characters.',
        });
        return;
      }
      next(err);
    }
  });

  router.post('/google', otpVerifyLimiter, async (req, res) => {
    const parsed = googleLoginSchema.safeParse(req.body ?? {});
    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : undefined;

    const idToken = parsed.success ? parsed.data.idToken || bearerToken : bearerToken;
    if (!idToken) {
      res.status(400).json({
        code: 'MISSING_ID_TOKEN',
        message: 'Google verification token is required.',
      });
      return;
    }

    try {
      const decoded = await verifyGoogleToken(idToken);
      const normalizedEmail = decoded.email?.trim().toLowerCase();

      if (!normalizedEmail || decoded.email_verified !== true) {
        res.status(403).json({
          code: 'UNVERIFIED_GOOGLE_EMAIL',
          message: 'A verified Google email address is required.',
        });
        return;
      }

      const nowIso = new Date(now()).toISOString();
      const adminEmails = getAdminEmails();
      const resolvedRole: 'customer' | 'admin' = adminEmails.has(normalizedEmail)
        ? 'admin'
        : 'customer';
      const displayName =
        decoded.name?.trim() || normalizedEmail.split('@')[0] || 'Barely Junk Member';

      const outcome = await store.upsertGoogleUser({
        uid: decoded.uid,
        email: normalizedEmail,
        displayName,
        resolvedRole,
        nowIso,
      });

      await issueSession(res, outcome.user.id, 'google', req, { role: resolvedRole });

      const isVerifiedAdmin =
        outcome.user.role === 'admin' &&
        adminEmails.has(outcome.user.email.toLowerCase());
      res.json({
        ok: true,
        isReturningUser: outcome.isReturningUser,
        linked: outcome.linked,
        user: {
          ...serializeUser(outcome.user),
          ...(isVerifiedAdmin ? { adminPanelPath: getAdminPanelPath() } : {}),
        },
        message: outcome.linked
          ? `Google signed in & linked to your existing ${outcome.user.email} account.`
          : outcome.isReturningUser
            ? `Signed in with Google as ${outcome.user.name}.`
            : `Account created with Google (${outcome.user.email}).`,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'GOOGLE_UID_MISMATCH') {
        logSecurityEvent('security.google_uid_mismatch', req, {
          reason: 'conflicting_uid_on_google_login',
        });
        res.status(409).json({
          code: 'ACCOUNT_UID_CONFLICT',
          message:
            'This email is already linked to a different Google account. Please sign in with Email OTP or contact support.',
        });
        return;
      }
      logError('auth.google_token_verification_failed', error);
      res.status(401).json({
        code: 'INVALID_GOOGLE_TOKEN',
        message: 'Unable to verify Google Sign-In credentials. Please try again.',
      });
    }
  });

  router.post('/admin/step-up', requireAuthMw, otpVerifyLimiter, async (req: AuthRequest, res, next) => {
    try {
      const user = req.auth!.user;
      const adminEmails = getAdminEmails();
      if (user.role !== 'admin' || !adminEmails.has(user.email.toLowerCase())) {
        logSecurityEvent('security.admin_access_denied', req, {
          userId: user.id,
          route: '/api/auth/admin/step-up',
        });
        res.status(403).json({
          code: 'FORBIDDEN',
          message: 'Admin privileges required.',
        });
        return;
      }

      const parsed = adminStepUpSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Valid verification payload is required.',
        });
        return;
      }

      const nowMs = now();
      const normalizedEmail = user.email.toLowerCase();

      if (parsed.data.method === 'otp') {
        const acctLockout = await isRateLimitBucketExceeded({
          prefix: 'otp_fail_acct',
          identifier: normalizedEmail,
          max: otpHourlyLockoutMax,
          nowMs,
        });
        if (acctLockout.exceeded) {
          res.setHeader('Retry-After', String(acctLockout.retryAfterSeconds));
          res.status(429).json({
            code: 'OTP_ACCOUNT_LOCKED',
            retryAfterSeconds: acctLockout.retryAfterSeconds,
            message: 'Too many failed verification attempts. Please wait before retrying.',
          });
          return;
        }

        const latestOtp = await store.getLatestActiveOtp(normalizedEmail);
        if (!latestOtp || latestOtp.expiresAt <= nowMs) {
          if (latestOtp) await store.markOtpUsed(latestOtp.id, nowMs);
          res.status(400).json({
            code: 'OTP_EXPIRED',
            message: 'No valid verification code found. Please request a fresh code.',
          });
          return;
        }

        if (latestOtp.attempts >= MAX_OTP_ATTEMPTS) {
          await store.markOtpUsed(latestOtp.id, nowMs);
          res.status(429).json({
            code: 'OTP_LOCKED',
            message: 'Maximum verification attempts exceeded. Request a new code.',
          });
          return;
        }

        const candidateHash = hashOtpCode(normalizedEmail, parsed.data.otp);
        if (!timingSafeHexEqual(latestOtp.codeHash, candidateHash)) {
          const attemptResult = await store.incrementOtpAttempts(
            latestOtp.id,
            MAX_OTP_ATTEMPTS,
            nowMs
          );
          await consumeRateLimitBucket({
            prefix: 'otp_fail_acct',
            identifier: normalizedEmail,
            windowMs: 60 * 60 * 1000,
            max: otpHourlyLockoutMax,
            nowMs,
          });
          logSecurityEvent('security.admin_step_up_failed', req, {
            userId: user.id,
            method: 'otp',
            attempts: attemptResult?.attempts ?? MAX_OTP_ATTEMPTS,
          });
          if (!attemptResult) {
            res.status(429).json({
              code: 'OTP_LOCKED',
              message: 'Maximum verification attempts exceeded. Request a new code.',
            });
            return;
          }
          res.status(400).json({
            code: 'OTP_INVALID',
            message: attemptResult.lockedOut
              ? 'Too many incorrect codes. Please request a fresh verification code.'
              : 'Incorrect verification code. Please check and try again.',
          });
          return;
        }

        await store.markOtpUsed(latestOtp.id, nowMs);
      } else {
        let decoded: Awaited<ReturnType<typeof verifyGoogleToken>>;
        try {
          decoded = await verifyGoogleToken(parsed.data.idToken);
        } catch {
          res.status(401).json({
            code: 'INVALID_GOOGLE_TOKEN',
            message: 'Unable to verify Google re-authentication token.',
          });
          return;
        }

        const tokenEmail = decoded.email?.trim().toLowerCase();
        if (
          !tokenEmail ||
          decoded.email_verified !== true ||
          tokenEmail !== normalizedEmail ||
          !canLinkGoogleUid(user.uid, decoded.uid)
        ) {
          logSecurityEvent('security.admin_step_up_failed', req, {
            userId: user.id,
            method: 'google',
          });
          res.status(403).json({
            code: 'GOOGLE_ACCOUNT_MISMATCH',
            message: 'Please re-authenticate with the same admin Google account.',
          });
          return;
        }

        if (
          typeof decoded.auth_time === 'number' &&
          nowMs - decoded.auth_time * 1000 > 15 * 60 * 1000
        ) {
          res.status(401).json({
            code: 'STALE_GOOGLE_AUTH',
            message: 'Please complete a fresh Google Sign-In prompt to verify your identity.',
          });
          return;
        }
      }

      if (req.auth?.sessionId) {
        await store.markSessionReauthenticated(req.auth.sessionId, nowMs);
      } else {
        await issueSession(res, user.id, 'google', req, { role: 'admin' });
      }

      logSecurityEvent('security.admin_step_up_verified', req, {
        userId: user.id,
        method: parsed.data.method,
      });

      res.json({
        ok: true,
        reauthAt: nowMs,
        message: 'Admin identity verified.',
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', optionalAuthMw, (req: AuthRequest, res) => {
    if (!req.auth) {
      res.json({ authenticated: false, user: null });
      return;
    }
    const isVerifiedAdmin =
      req.auth.user.role === 'admin' &&
      getAdminEmails().has(req.auth.user.email.toLowerCase());
    res.json({
      authenticated: true,
      user: {
        ...serializeUser(req.auth.user),
        ...(isVerifiedAdmin ? { adminPanelPath: getAdminPanelPath() } : {}),
      },
    });
  });

  router.post('/logout', optionalAuthMw, async (req: AuthRequest, res, next) => {
    try {
      const nowMs = now();
      if (req.auth?.sessionId) {
        await store.revokeSessionById(req.auth.sessionId, nowMs);
      } else {
        const rawCookie = (req.signedCookies?.[SESSION_COOKIE_NAME] as string | undefined)?.trim();
        if (rawCookie) {
          const tokenHash = hashSecretToken(rawCookie);
          await store.revokeSessionByTokenHash(tokenHash, nowMs);
        }
      }
      clearSessionCookie(res);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout-all', requireAuthMw, async (req: AuthRequest, res, next) => {
    try {
      const userId = req.auth!.user.id;
      const nowMs = now();
      let revokedCount = 0;
      if (store.revokeAllSessionsForUser) {
        revokedCount = await store.revokeAllSessionsForUser(userId, nowMs);
      } else if (req.auth?.sessionId) {
        await store.revokeSessionById(req.auth.sessionId, nowMs);
        revokedCount = 1;
      }
      clearSessionCookie(res);
      logSecurityEvent('security.logout_all_devices', req, {
        userId,
        revokedCount,
      });
      res.json({
        ok: true,
        revokedCount,
        message: 'Signed out from all active devices.',
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/profile', requireAuthMw, async (req: AuthRequest, res, next) => {
    try {
      const parsed = updateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid profile input.',
        });
        return;
      }

      const updated = await store.updateUserProfile({
        userId: req.auth!.user.id,
        name: parsed.data.name,
        phone: parsed.data.phone,
        nowIso: new Date(now()).toISOString(),
      });

      const isVerifiedAdmin =
        updated.role === 'admin' &&
        getAdminEmails().has(updated.email.toLowerCase());
      res.json({
        ok: true,
        user: {
          ...serializeUser(updated),
          ...(isVerifiedAdmin ? { adminPanelPath: getAdminPanelPath() } : {}),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/account/anonymize', requireAuthMw, async (req: AuthRequest, res, next) => {
    try {
      const parsed = anonymizeAccountSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Confirmation is required.',
        });
        return;
      }

      const authUser = req.auth!.user;
      const adminEmails = getAdminEmails();
      if (authUser.role === 'admin' || adminEmails.has(authUser.email.toLowerCase())) {
        res.status(403).json({
          code: 'ADMIN_ACCOUNT_PROTECTED',
          message:
            'Administrator accounts cannot be self-anonymized. Remove admin access before deleting this profile.',
        });
        return;
      }

      if (parsed.data.confirmEmail.toLowerCase() !== authUser.email.toLowerCase()) {
        res.status(400).json({
          code: 'EMAIL_CONFIRMATION_MISMATCH',
          message: 'Entered email does not match your signed-in account email.',
        });
        return;
      }

      if (!store.anonymizeCustomerAccount) {
        res.status(501).json({
          code: 'UNSUPPORTED_OPERATION',
          message: 'Account anonymization is unavailable on this store backend.',
        });
        return;
      }

      const nowMs = now();
      const result = await store.anonymizeCustomerAccount({
        userId: authUser.id,
        email: authUser.email,
        nowMs,
        nowIso: new Date(nowMs).toISOString(),
      });

      if (result.status === 'blocked_active_orders') {
        res.status(409).json({
          code: 'ACTIVE_ORDERS_EXIST',
          message: `Account anonymization is paused while ${result.activeOrderCount} active or unsettled order(s) remain open. Wait until orders are completed or cancelled.`,
        });
        return;
      }

      if (result.status === 'not_found') {
        res.status(404).json({
          code: 'USER_NOT_FOUND',
          message: 'Account not found.',
        });
        return;
      }

      logSecurityEvent('security.customer_account_anonymized', req, {
        userId: authUser.id,
      });
      clearSessionCookie(res);

      res.json({
        ok: true,
        message:
          'Your personal profile, saved addresses, and active sessions have been permanently anonymized. Historical orders and tax records remain safely retained.',
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default createAuthRouter();
