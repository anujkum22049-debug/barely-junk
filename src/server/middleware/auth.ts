import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { getConfiguredAdminEmails } from '../../db/seed.ts';
import { sessions, users } from '../../db/schema.ts';
import { verifyFirebaseIdToken } from '../../lib/firebase-admin.ts';
import { getSessionCookieOptions, getSessionSecret } from '../config.ts';
import type { DbUserRow } from '../serializers.ts';

export const SESSION_COOKIE_NAME = 'bj_session';
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export interface AuthRequest extends Request {
  auth?: {
    user: DbUserRow;
    sessionId?: string;
    via: 'cookie' | 'firebase-bearer';
  };
}

export function hasSessionCookieAttempt(req: Pick<Request, 'signedCookies' | 'cookies' | 'headers'>): boolean {
  if (typeof req.signedCookies?.[SESSION_COOKIE_NAME] === 'string' && req.signedCookies[SESSION_COOKIE_NAME].trim().length > 0) {
    return true;
  }
  if (typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string' && req.cookies[SESSION_COOKIE_NAME].trim().length > 0) {
    return true;
  }
  const rawCookieHeader = req.headers?.cookie;
  if (typeof rawCookieHeader === 'string' && /(?:^|;\s*)bj_session=/.test(rawCookieHeader)) {
    return true;
  }
  return false;
}

export function shouldAllowFirebaseBearerFallback(
  req: Pick<Request, 'signedCookies' | 'cookies' | 'headers'>,
  hasAuthenticatedSession: boolean
): boolean {
  if (hasAuthenticatedSession) return false;
  return !hasSessionCookieAttempt(req);
}

export function hashSecretToken(rawToken: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(rawToken)
    .digest('hex');
}

export async function issueUserSession(
  res: Response,
  userId: string,
  authMethod: 'email-otp' | 'google'
): Promise<{ sessionId: string; expiresAt: number }> {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSecretToken(rawToken);
  const sessionId = `ses_${crypto.randomUUID()}`;
  const nowMs = Date.now();
  const expiresAt = nowMs + SESSION_TTL_MS;

  await db.insert(sessions).values({
    id: sessionId,
    userId,
    tokenHash,
    authMethod,
    expiresAt,
    createdAt: new Date(nowMs).toISOString(),
  });

  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    ...getSessionCookieOptions(),
    maxAge: SESSION_TTL_MS,
  });

  return { sessionId, expiresAt };
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions());
}

async function resolveAuthFromRequest(
  req: AuthRequest
): Promise<AuthRequest['auth'] | undefined> {
  const adminEmails = getConfiguredAdminEmails();

  // 1. Signed HttpOnly session cookie (supports Email OTP + persisted Google sessions)
  const rawCookie = (req.signedCookies?.[SESSION_COOKIE_NAME] as string | undefined)?.trim();
  if (rawCookie) {
    const tokenHash = hashSecretToken(rawCookie);
    const nowMs = Date.now();
    const [sessionRow] = await db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.tokenHash, tokenHash),
          isNull(sessions.revokedAt),
          gt(sessions.expiresAt, nowMs)
        )
      )
      .limit(1);

    if (sessionRow) {
      const [userRow] = await db
        .select()
        .from(users)
        .where(eq(users.id, sessionRow.userId))
        .limit(1);

      if (userRow) {
        const expectedRole = adminEmails.has(userRow.email.toLowerCase())
          ? 'admin'
          : 'customer';
        if (userRow.role !== expectedRole) {
          const [syncedUser] = await db
            .update(users)
            .set({ role: expectedRole, updatedAt: new Date().toISOString() })
            .where(eq(users.id, userRow.id))
            .returning();
          return { user: syncedUser ?? userRow, sessionId: sessionRow.id, via: 'cookie' };
        }
        return { user: userRow, sessionId: sessionRow.id, via: 'cookie' };
      }
    }

    // Session cookie was presented but missing, expired, or revoked: do not silently fall back to Bearer.
    return undefined;
  }

  // If a malformed/unsigned bj_session cookie header was sent, refuse silent Bearer bypass.
  if (!shouldAllowFirebaseBearerFallback(req, false)) {
    return undefined;
  }

  // 2. Fallback: Authorization: Bearer <Firebase ID Token> (only when no session cookie exists)
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const idToken = authHeader.slice('Bearer '.length).trim();
    if (!idToken) return undefined;

    try {
      const decoded = await verifyFirebaseIdToken(idToken);
      const email = decoded.email?.trim().toLowerCase();
      if (!email || decoded.email_verified !== true) {
        return undefined;
      }

      const nowIso = new Date().toISOString();
      const expectedRole = adminEmails.has(email) ? 'admin' : 'customer';

      const [byUid] = await db
        .select()
        .from(users)
        .where(eq(users.uid, decoded.uid))
        .limit(1);
      const [byEmail] = byUid
        ? [byUid]
        : await db.select().from(users).where(eq(users.email, email)).limit(1);
      let userRow = byEmail;

      if (userRow) {
        const existingProviders: string[] = JSON.parse(userRow.providersJson || '[]');
        const nextProviders = existingProviders.includes('google')
          ? existingProviders
          : [...existingProviders, 'google'];

        if (
          !userRow.uid ||
          !existingProviders.includes('google') ||
          userRow.role !== expectedRole
        ) {
          const [updated] = await db
            .update(users)
            .set({
              uid: decoded.uid,
              providersJson: JSON.stringify(nextProviders),
              role: expectedRole,
              updatedAt: nowIso,
            })
            .where(eq(users.id, userRow.id))
            .returning();
          userRow = updated ?? userRow;
        }
      } else {
        const newId = `usr_${crypto.randomUUID()}`;
        const displayName =
          decoded.name?.trim() || email.split('@')[0] || 'Barely Junk Customer';

        const [created] = await db
          .insert(users)
          .values({
            id: newId,
            uid: decoded.uid,
            email,
            name: displayName,
            phone: '',
            role: expectedRole,
            providersJson: JSON.stringify(['google']),
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .onConflictDoUpdate({
            target: users.email,
            set: {
              uid: decoded.uid,
              role: expectedRole,
              updatedAt: nowIso,
            },
          })
          .returning();

        userRow = created;
      }

      return { user: userRow, via: 'firebase-bearer' };
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export async function optionalAuth(
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    req.auth = await resolveAuthFromRequest(req);
    next();
  } catch (err) {
    next(err);
  }
}

export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const auth = await resolveAuthFromRequest(req);
    if (!auth) {
      res.status(401).json({
        code: 'UNAUTHORIZED',
        message: 'Authentication required. Please sign in to continue.',
      });
      return;
    }
    req.auth = auth;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdmin(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): void {
  if (!req.auth) {
    res.status(401).json({
      code: 'UNAUTHORIZED',
      message: 'Authentication required.',
    });
    return;
  }
  const adminEmails = getConfiguredAdminEmails();
  if (
    req.auth.user.role !== 'admin' ||
    !adminEmails.has(req.auth.user.email.toLowerCase())
  ) {
    res.status(403).json({
      code: 'FORBIDDEN',
      message: 'Admin privileges required for this action.',
    });
    return;
  }
  next();
}
