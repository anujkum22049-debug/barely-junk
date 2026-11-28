import crypto from 'node:crypto';
import { Router } from 'express';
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
import { serializeUser } from '../serializers.ts';

const router = Router();

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;

const otpRequestLimiter = createDbRateLimitMiddleware({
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

const otpVerifyLimiter = createDbRateLimitMiddleware({
  prefix: 'auth_otp_verify',
  windowMs: 15 * 60 * 1000,
  max: 20,
  code: 'RATE_LIMITED',
  message: 'Too many verification attempts. Please request a fresh code.',
});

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
  username: z.string().trim().min(2).max(80).optional(),
  mode: z.enum(['signin', 'signup']).default('signin'),
});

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
    const [existingUser] = await db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    const isReturningUser = Boolean(existingUser);

    if (!isReturningUser && !parsed.data.username) {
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

    const nowMs = Date.now();
    const [latestActiveOtp] = await db
      .select()
      .from(emailOtps)
      .where(and(eq(emailOtps.email, normalizedEmail), isNull(emailOtps.usedAt)))
      .orderBy(desc(emailOtps.createdAt))
      .limit(1);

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
      delivery = await sendOtpEmail({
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

    await db.transaction(async (tx) => {
      await tx
        .update(emailOtps)
        .set({ usedAt: nowMs })
        .where(and(eq(emailOtps.email, normalizedEmail), isNull(emailOtps.usedAt)));

      await tx.insert(emailOtps).values({
        id: `otp_${crypto.randomUUID()}`,
        email: normalizedEmail,
        codeHash,
        purpose,
        pendingName: isReturningUser ? existingUser!.name : parsed.data.username!.trim(),
        attempts: 0,
        expiresAt,
        createdAt: nowMs,
      });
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

const verifyOtpSchema = z.object({
  email: z.string().trim().email().max(254),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit verification code.'),
  username: z.string().trim().min(2).max(80).optional(),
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
    const nowMs = Date.now();

    const [latestOtp] = await db
      .select()
      .from(emailOtps)
      .where(and(eq(emailOtps.email, normalizedEmail), isNull(emailOtps.usedAt)))
      .orderBy(desc(emailOtps.createdAt))
      .limit(1);

    if (!latestOtp) {
      res.status(400).json({
        code: 'OTP_NOT_FOUND',
        message: 'No active verification code found. Please request a new code.',
      });
      return;
    }

    if (latestOtp.expiresAt <= nowMs) {
      await db
        .update(emailOtps)
        .set({ usedAt: nowMs })
        .where(eq(emailOtps.id, latestOtp.id));
      res.status(400).json({
        code: 'OTP_EXPIRED',
        message: 'Verification code expired. Please request a new code.',
      });
      return;
    }

    if (latestOtp.attempts >= MAX_OTP_ATTEMPTS) {
      await db
        .update(emailOtps)
        .set({ usedAt: nowMs })
        .where(eq(emailOtps.id, latestOtp.id));
      res.status(429).json({
        code: 'OTP_LOCKED',
        message: 'Maximum verification attempts exceeded. Request a new code.',
      });
      return;
    }

    const candidateHash = hashOtpCode(normalizedEmail, parsed.data.otp);
    if (!timingSafeHexEqual(latestOtp.codeHash, candidateHash)) {
      const nextAttempts = latestOtp.attempts + 1;
      await db
        .update(emailOtps)
        .set({
          attempts: nextAttempts,
          ...(nextAttempts >= MAX_OTP_ATTEMPTS ? { usedAt: nowMs } : {}),
        })
        .where(eq(emailOtps.id, latestOtp.id));

      res.status(400).json({
        code: 'OTP_INVALID',
        message:
          nextAttempts >= MAX_OTP_ATTEMPTS
            ? 'Too many incorrect codes. Please request a fresh verification code.'
            : 'Incorrect verification code. Please check and try again.',
      });
      return;
    }

    const result = await db.transaction(async (tx) => {
      const [claimedOtp] = await tx
        .update(emailOtps)
        .set({ usedAt: nowMs })
        .where(and(eq(emailOtps.id, latestOtp.id), isNull(emailOtps.usedAt)))
        .returning({ id: emailOtps.id });

      if (!claimedOtp) {
        throw new Error('OTP_ALREADY_USED');
      }

      const nowIso = new Date(nowMs).toISOString();
      const adminEmails = getConfiguredAdminEmails();
      const resolvedRole = adminEmails.has(normalizedEmail) ? 'admin' : 'customer';

      const [existingUser] = await tx
        .select()
        .from(users)
        .where(eq(users.email, normalizedEmail))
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

      const resolvedName = (
        parsed.data.username ||
        latestOtp.pendingName ||
        normalizedEmail.split('@')[0]
      ).trim();

      if (resolvedName.length < 2) {
        throw new Error('USERNAME_REQUIRED');
      }

      const newUserId = `usr_${crypto.randomUUID()}`;
      const [created] = await tx
        .insert(users)
        .values({
          id: newUserId,
          email: normalizedEmail,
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
          .where(eq(users.email, normalizedEmail))
          .limit(1);
        return { user: racedUser, isReturningUser: true };
      }

      return { user: created, isReturningUser: false };
    });

    await issueUserSession(res, result.user.id, 'email-otp');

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

const googleLoginSchema = z.object({
  idToken: z.string().trim().min(20).optional(),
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
    const decoded = await verifyFirebaseIdToken(idToken);
    const normalizedEmail = decoded.email?.trim().toLowerCase();

    if (!normalizedEmail || decoded.email_verified !== true) {
      res.status(403).json({
        code: 'UNVERIFIED_GOOGLE_EMAIL',
        message: 'A verified Google email address is required.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const adminEmails = getConfiguredAdminEmails();
    const resolvedRole = adminEmails.has(normalizedEmail) ? 'admin' : 'customer';

    const outcome = await db.transaction(async (tx) => {
      const [byUid] = await tx
        .select()
        .from(users)
        .where(eq(users.uid, decoded.uid))
        .limit(1);
      const [byEmail] = byUid
        ? [byUid]
        : await tx
            .select()
            .from(users)
            .where(eq(users.email, normalizedEmail))
            .limit(1);
      const existingUser = byEmail;

      if (existingUser) {
        const providers: string[] = JSON.parse(existingUser.providersJson || '[]');
        const linkedNewProvider = !providers.includes('google');
        const nextProviders = linkedNewProvider ? [...providers, 'google'] : providers;

        const [updated] = await tx
          .update(users)
          .set({
            uid: decoded.uid,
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
      const displayName =
        decoded.name?.trim() || normalizedEmail.split('@')[0] || 'Barely Junk Member';

      const [created] = await tx
        .insert(users)
        .values({
          id: newUserId,
          uid: decoded.uid,
          email: normalizedEmail,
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
            uid: decoded.uid,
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

    await issueUserSession(res, outcome.user.id, 'google');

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

router.get('/me', optionalAuth, (req: AuthRequest, res) => {
  if (!req.auth) {
    res.json({ authenticated: false, user: null });
    return;
  }
  res.json({
    authenticated: true,
    user: serializeUser(req.auth.user),
  });
});

router.post('/logout', optionalAuth, async (req: AuthRequest, res, next) => {
  try {
    const nowMs = Date.now();
    if (req.auth?.sessionId) {
      await db
        .update(sessions)
        .set({ revokedAt: nowMs })
        .where(eq(sessions.id, req.auth.sessionId));
    } else {
      const rawCookie = (req.signedCookies?.[SESSION_COOKIE_NAME] as string | undefined)?.trim();
      if (rawCookie) {
        const tokenHash = hashSecretToken(rawCookie);
        await db
          .update(sessions)
          .set({ revokedAt: nowMs })
          .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)));
      }
    }
    clearSessionCookie(res);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters.').max(100),
  phone: z.string().trim().max(25).optional().default(''),
});

router.patch('/profile', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid profile input.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const [updated] = await db
      .update(users)
      .set({
        name: parsed.data.name,
        phone: parsed.data.phone,
        updatedAt: nowIso,
      })
      .where(eq(users.id, req.auth!.user.id))
      .returning();

    res.json({
      ok: true,
      user: serializeUser(updated),
    });
  } catch (err) {
    next(err);
  }
});

export default router;
