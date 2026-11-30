import crypto from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import { getConfiguredAdminEmails } from '../../db/seed.ts';
import { emailOtps, sessions, users } from '../../db/schema.ts';
import { verifyFirebaseIdToken } from '../../lib/firebase-admin.ts';
import { getSessionSecret, sendOtpEmail } from '../config.ts';
import { createDbRateLimitMiddleware } from '../dbRateLimitAndLocks.ts';
import { logError } from '../logger.ts';
import {
  type AuthRequest,
  clearSessionCookie,
  hashSecretToken,
  issueUserSession,
  optionalAuth,
  requireAuth,
  SESSION_COOKIE_NAME,
} from '../middleware/auth.ts';
import { type DbUserRow, serializeUser } from '../serializers.ts';

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;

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
    nextAttempts: number,
    nowMs: number,
    lockOut: boolean
  ): Promise<void>;
  claimOtpAndSignInOrRegister(params: {
    otpId: string;
    nowMs: number;
    email: string;
    resolvedRole: 'customer' | 'admin';
    username?: string;
    pendingName?: string | null;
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
  updateUserProfile(params: {
    userId: string;
    name: string;
    phone: string;
    nowIso: string;
  }): Promise<DbUserRow>;
}

export function createDrizzleAuthStore(): AuthStore {
  return {
    async findUserByEmail(email) {
      const [row] = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      return row ?? null;
    },

    async getLatestActiveOtp(email) {
      const [row] = await db
        .select()
        .from(emailOtps)
        .where(and(eq(emailOtps.email, email), isNull(emailOtps.usedAt)))
        .orderBy(desc(emailOtps.createdAt))
        .limit(1);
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
      await db.transaction(async (tx) => {
        await tx
          .update(emailOtps)
          .set({ usedAt: nowMs })
          .where(and(eq(emailOtps.email, email), isNull(emailOtps.usedAt)));

        await tx.insert(emailOtps).values({
          id: `otp_${crypto.randomUUID()}`,
          email,
          codeHash,
          purpose,
          pendingName,
          attempts: 0,
          expiresAt,
          createdAt: nowMs,
        });
      });
    },

    async markOtpUsed(otpId, nowMs) {
      await db
        .update(emailOtps)
        .set({ usedAt: nowMs })
        .where(eq(emailOtps.id, otpId));
    },

    async incrementOtpAttempts(otpId, nextAttempts, nowMs, lockOut) {
      await db
        .update(emailOtps)
        .set({
          attempts: nextAttempts,
          ...(lockOut ? { usedAt: nowMs } : {}),
        })
        .where(eq(emailOtps.id, otpId));
    },

    async claimOtpAndSignInOrRegister({
      otpId,
      nowMs,
      email,
      resolvedRole,
      username,
      pendingName,
    }) {
      return db.transaction(async (tx) => {
        const [claimedOtp] = await tx
          .update(emailOtps)
          .set({ usedAt: nowMs })
          .where(and(eq(emailOtps.id, otpId), isNull(emailOtps.usedAt)))
          .returning({ id: emailOtps.id });

        if (!claimedOtp) {
          throw new Error('OTP_ALREADY_USED');
        }

        const nowIso = new Date(nowMs).toISOString();
        const [existingUser] = await tx
          .select()
          .from(users)
          .where(eq(users.email, email))
          .limit(1);

        if (existingUser) {
          const providers: string[] = JSON.parse(existingUser.providersJson || '[]');
          const nextProviders = providers.includes('email-otp')
            ? providers
            : [...providers, 'email-otp'];

          const [updated] = await tx
            .update(users)
            .set({
              providersJson: JSON.stringify(nextProviders),
              role: resolvedRole,
              updatedAt: nowIso,
            })
            .where(eq(users.id, existingUser.id))
            .returning();

          return { user: updated, isReturningUser: true };
        }

        const resolvedName = (username || pendingName || '').trim();
        if (resolvedName.length < 2) {
          throw new Error('USERNAME_REQUIRED');
        }

        const newUserId = `usr_${crypto.randomUUID()}`;
        const [created] = await tx
          .insert(users)
          .values({
            id: newUserId,
            email,
            name: resolvedName,
            phone: '',
            role: resolvedRole,
            providersJson: JSON.stringify(['email-otp']),
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .onConflictDoNothing({ target: users.email })
          .returning();

        if (!created) {
          const [racedUser] = await tx
            .select()
            .from(users)
            .where(eq(users.email, email))
            .limit(1);
          return { user: racedUser, isReturningUser: true };
        }

        return { user: created, isReturningUser: false };
      });
    },

    async upsertGoogleUser({ uid, email, displayName, resolvedRole, nowIso }) {
      return db.transaction(async (tx) => {
        const [byUid] = await tx
          .select()
          .from(users)
          .where(eq(users.uid, uid))
          .limit(1);
        const [byEmail] = byUid
          ? [byUid]
          : await tx
              .select()
              .from(users)
              .where(eq(users.email, email))
              .limit(1);
        const existingUser = byEmail;

        if (existingUser) {
          const providers: string[] = JSON.parse(existingUser.providersJson || '[]');
          const linkedNewProvider = !providers.includes('google');
          const nextProviders = linkedNewProvider ? [...providers, 'google'] : providers;

          const [updated] = await tx
            .update(users)
            .set({
              uid,
              providersJson: JSON.stringify(nextProviders),
              role: resolvedRole,
              updatedAt: nowIso,
            })
            .where(eq(users.id, existingUser.id))
            .returning();

          return {
            user: updated,
            isReturningUser: true,
            linked: linkedNewProvider,
          };
        }

        const newUserId = `usr_${crypto.randomUUID()}`;
        const [created] = await tx
          .insert(users)
          .values({
            id: newUserId,
            uid,
            email,
            name: displayName,
            phone: '',
            role: resolvedRole,
            providersJson: JSON.stringify(['google']),
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .onConflictDoUpdate({
            target: users.email,
            set: {
              uid,
              role: resolvedRole,
              updatedAt: nowIso,
            },
          })
          .returning();

        return {
          user: created,
          isReturningUser: false,
          linked: false,
        };
      });
    },

    async revokeSessionById(sessionId, nowMs) {
      await db
        .update(sessions)
        .set({ revokedAt: nowMs })
        .where(eq(sessions.id, sessionId));
    },

    async revokeSessionByTokenHash(tokenHash, nowMs) {
      await db
        .update(sessions)
        .set({ revokedAt: nowMs })
        .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)));
    },

    async updateUserProfile({ userId, name, phone, nowIso }) {
      const [updated] = await db
        .update(users)
        .set({
          name,
          phone,
          updatedAt: nowIso,
        })
        .where(eq(users.id, userId))
        .returning();
      return updated;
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

const requestOtpSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').max(254),
  username: z
    .string()
    .trim()
    .min(2, 'Username must be at least 2 characters.')
    .max(80, 'Username must be 80 characters or less.')
    .optional(),
  mode: z.enum(['signin', 'signup']).default('signin'),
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

const googleLoginSchema = z.object({
  idToken: z.string().trim().min(20).optional(),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(100),
  phone: z.string().trim().max(25).optional().default(''),
});

export interface CreateAuthRouterDeps {
  store?: AuthStore;
  sendOtpEmail?: typeof sendOtpEmail;
  verifyFirebaseIdToken?: (idToken: string) => Promise<{
    uid: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
  }>;
  issueUserSession?: typeof issueUserSession;
  getAdminEmails?: () => Set<string>;
  otpRequestLimiter?: RequestHandler;
  otpVerifyLimiter?: RequestHandler;
  optionalAuthMiddleware?: RequestHandler;
  requireAuthMiddleware?: RequestHandler;
  now?: () => number;
}

export function createAuthRouter(deps: CreateAuthRouterDeps = {}): Router {
  const router = Router();
  const store = deps.store ?? createDrizzleAuthStore();
  const deliverOtpEmail = deps.sendOtpEmail ?? sendOtpEmail;
  const verifyGoogleToken = deps.verifyFirebaseIdToken ?? verifyFirebaseIdToken;
  const issueSession = deps.issueUserSession ?? issueUserSession;
  const getAdminEmails = deps.getAdminEmails ?? getConfiguredAdminEmails;
  const now = deps.now ?? (() => Date.now());

  const otpRequestLimiter =
    deps.otpRequestLimiter ??
    createDbRateLimitMiddleware({
      prefix: 'auth_otp_req',
      windowMs: 15 * 60 * 1000,
      max: 12,
      code: 'RATE_LIMITED',
      message: 'Too many OTP requests. Please wait a few minutes before retrying.',
      keyGenerator: (req) => {
        const email =
          typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        return `${req.ip || 'unknown'}:${email}`;
      },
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

      const normalizedEmail = parsed.data.email.toLowerCase();
      const existingUser = await store.findUserByEmail(normalizedEmail);
      const isReturningUser = Boolean(existingUser);

      if (!isReturningUser && !parsed.data.username) {
        if (parsed.data.mode === 'signup') {
          res.status(400).json({
            code: 'USERNAME_REQUIRED',
            message:
              'Please enter a username (at least 2 characters) to create your account.',
          });
          return;
        }
        res.status(200).json({
          ok: false,
          needsRegistration: true,
          isReturningUser: false,
          resolvedMode: 'signup',
          message:
            'New email detected. Enter your username to complete signup with Email OTP.',
        });
        return;
      }

      const nowMs = now();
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
        res.status(429).json({
          code: 'OTP_COOLDOWN',
          retryAfterSeconds,
          message: `Please wait ${retryAfterSeconds}s before requesting another verification code.`,
        });
        return;
      }

      const purpose: 'signin' | 'signup' = isReturningUser ? 'signin' : 'signup';
      const code = String(crypto.randomInt(100000, 1000000));
      const codeHash = hashOtpCode(normalizedEmail, code);
      const expiresAt = nowMs + OTP_TTL_MS;

      // Send OTP email before invalidating prior active codes so transient SMTP failures never burn a valid OTP
      let delivery: { deliveredVia: 'smtp' | 'dev-preview'; previewCode?: string };
      try {
        delivery = await deliverOtpEmail({
          to: normalizedEmail,
          code,
          username: isReturningUser ? existingUser!.name : parsed.data.username?.trim(),
          purpose,
        });
      } catch (error) {
        logError('auth.otp_email_delivery_failed', error);
        res.status(503).json({
          code: 'OTP_DELIVERY_FAILED',
          message:
            error instanceof Error
              ? error.message
              : 'Unable to send verification code right now.',
        });
        return;
      }

      await store.replaceActiveOtp({
        email: normalizedEmail,
        codeHash,
        purpose,
        pendingName: isReturningUser ? existingUser!.name : parsed.data.username!.trim(),
        expiresAt,
        nowMs,
      });

      res.json({
        ok: true,
        needsRegistration: false,
        isReturningUser,
        resolvedMode: purpose,
        returningName: isReturningUser ? existingUser!.name : undefined,
        deliveredVia: delivery.deliveredVia,
        ...(delivery.previewCode ? { devOtpPreview: delivery.previewCode } : {}),
        message: isReturningUser
          ? `Welcome back${existingUser?.name ? `, ${existingUser.name}` : ''}! Verification code sent to ${normalizedEmail}.`
          : `Verification code sent to ${normalizedEmail}.`,
      });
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
        const nextAttempts = latestOtp.attempts + 1;
        await store.incrementOtpAttempts(
          latestOtp.id,
          nextAttempts,
          nowMs,
          nextAttempts >= MAX_OTP_ATTEMPTS
        );

        res.status(400).json({
          code: 'OTP_INVALID',
          message:
            nextAttempts >= MAX_OTP_ATTEMPTS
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
      });

      await issueSession(res, result.user.id, 'email-otp');

      res.json({
        ok: true,
        isReturningUser: result.isReturningUser,
        user: serializeUser(result.user),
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

      await issueSession(res, outcome.user.id, 'google');

      res.json({
        ok: true,
        isReturningUser: outcome.isReturningUser,
        linked: outcome.linked,
        user: serializeUser(outcome.user),
        message: outcome.linked
          ? `Google signed in & linked to your existing ${outcome.user.email} account.`
          : outcome.isReturningUser
            ? `Signed in with Google as ${outcome.user.name}.`
            : `Account created with Google (${outcome.user.email}).`,
      });
    } catch (error) {
      logError('auth.google_token_verification_failed', error);
      res.status(401).json({
        code: 'INVALID_GOOGLE_TOKEN',
        message: 'Unable to verify Google Sign-In credentials. Please try again.',
      });
    }
  });

  router.get('/me', optionalAuthMw, (req: AuthRequest, res) => {
    if (!req.auth) {
      res.json({ authenticated: false, user: null });
      return;
    }
    res.json({
      authenticated: true,
      user: serializeUser(req.auth.user),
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

      res.json({
        ok: true,
        user: serializeUser(updated),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default createAuthRouter();
