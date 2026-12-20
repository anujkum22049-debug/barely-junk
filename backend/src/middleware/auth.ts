import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getCols } from '../db/mongodb.ts';
import { getConfiguredAdminEmails } from '../db/seed.ts';
import { verifyFirebaseIdToken } from '../lib/firebase-admin.ts';
import {
  getAdminIdleTimeoutMs,
  getAdminReauthWindowMs,
  getAdminSessionTtlMs,
  getCustomerIdleTimeoutMs,
  getCustomerSessionTtlMs,
  getSessionCookieOptions,
  getSessionSecret,
} from '../services/config.ts';
import { logSecurityEvent } from '../services/logger.ts';
import type { DbUserRow } from '../services/serializers.ts';

export const SESSION_COOKIE_NAME = 'bj_session';

export interface AuthRequest extends Request {
  auth?: {
    user: DbUserRow;
    sessionId?: string;
    via: 'cookie' | 'firebase-bearer';
    reauthAt?: number;
  };
}

export function canLinkGoogleUid(
  existingUid: string | null | undefined,
  incomingUid: string
): boolean {
  if (!existingUid) return true;
  return existingUid === incomingUid;
}

export function isSessionIdleExpired(
  lastActivityAtMs: number,
  role: 'customer' | 'admin',
  nowMs: number = Date.now()
): boolean {
  const idleLimitMs =
    role === 'admin' ? getAdminIdleTimeoutMs() : getCustomerIdleTimeoutMs();
  return nowMs - lastActivityAtMs > idleLimitMs;
}

export function isAdminReauthFresh(
  reauthAtMs: number | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (typeof reauthAtMs !== 'number' || !Number.isFinite(reauthAtMs) || reauthAtMs <= 0) {
    return false;
  }
  return nowMs - reauthAtMs <= getAdminReauthWindowMs();
}

export function hasSessionCookieAttempt(
  req: Pick<Request, 'signedCookies' | 'cookies' | 'headers'>
): boolean {
  if (
    typeof req.signedCookies?.[SESSION_COOKIE_NAME] === 'string' &&
    req.signedCookies[SESSION_COOKIE_NAME].trim().length > 0
  ) {
    return true;
  }
  if (
    typeof req.cookies?.[SESSION_COOKIE_NAME] === 'string' &&
    req.cookies[SESSION_COOKIE_NAME].trim().length > 0
  ) {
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

function isDuplicateKeyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { code?: number }).code === 11000;
}

export async function issueUserSession(
  res: Response,
  userId: string,
  authMethod: 'email-otp' | 'google',
  req?: Request,
  options?: { role?: 'customer' | 'admin' }
): Promise<{ sessionId: string; expiresAt: number }> {
  const cols = await getCols();
  const nowMs = Date.now();

  // Prevent session fixation: revoke any existing signed session presented by this client
  const priorRawToken = (req?.signedCookies?.[SESSION_COOKIE_NAME] as string | undefined)?.trim();
  if (priorRawToken) {
    const priorHash = hashSecretToken(priorRawToken);
    await cols.sessions
      .updateMany(
        { tokenHash: priorHash, revokedAt: null },
        { $set: { revokedAt: nowMs } }
      )
      .catch(() => undefined);
  }

  let resolvedRole: 'customer' | 'admin' = options?.role ?? 'customer';
  if (!options?.role) {
    const userRow = await cols.users.findOne(
      { id: userId },
      { projection: { _id: 0, email: 1, role: 1 } }
    );
    if (userRow) {
      const adminEmails = getConfiguredAdminEmails();
      resolvedRole =
        userRow.role === 'admin' && adminEmails.has(userRow.email.toLowerCase())
          ? 'admin'
          : 'customer';
    }
  }

  const ttlMs =
    resolvedRole === 'admin' ? getAdminSessionTtlMs() : getCustomerSessionTtlMs();
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSecretToken(rawToken);
  const sessionId = `ses_${crypto.randomUUID()}`;
  const expiresAt = nowMs + ttlMs;

  await cols.sessions.insertOne({
    id: sessionId,
    userId,
    tokenHash,
    authMethod,
    expiresAt,
    lastActivityAt: nowMs,
    reauthAt: nowMs,
    revokedAt: null,
    createdAt: new Date(nowMs).toISOString(),
  });

  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    ...getSessionCookieOptions(),
    maxAge: ttlMs,
  });

  return { sessionId, expiresAt };
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions());
}

async function resolveAuthFromRequest(
  req: AuthRequest,
  res?: Response
): Promise<AuthRequest['auth'] | undefined> {
  // 1. Signed HttpOnly session cookie (supports Email OTP + persisted Google sessions)
  const rawCookie = (req.signedCookies?.[SESSION_COOKIE_NAME] as string | undefined)?.trim();
  if (rawCookie) {
    const cols = await getCols();
    const adminEmails = getConfiguredAdminEmails();
    const tokenHash = hashSecretToken(rawCookie);
    const nowMs = Date.now();
    const sessionRow = await cols.sessions.findOne(
      {
        tokenHash,
        revokedAt: null,
        expiresAt: { $gt: nowMs },
      },
      { projection: { _id: 0 } }
    );

    if (sessionRow) {
      const userRow = await cols.users.findOne(
        { id: sessionRow.userId },
        { projection: { _id: 0 } }
      );

      if (userRow) {
        const expectedRole: 'customer' | 'admin' = adminEmails.has(userRow.email.toLowerCase())
          ? 'admin'
          : 'customer';

        const createdAtMs = Date.parse(sessionRow.createdAt) || nowMs;
        const lastActivityMs = sessionRow.lastActivityAt ?? createdAtMs;
        if (isSessionIdleExpired(lastActivityMs, expectedRole, nowMs)) {
          await cols.sessions
            .updateOne({ id: sessionRow.id }, { $set: { revokedAt: nowMs } })
            .catch(() => undefined);
          logSecurityEvent('security.session_idle_expired', req, {
            userId: userRow.id,
            role: expectedRole,
          });
          if (res) {
            clearSessionCookie(res);
          }
          return undefined;
        }

        if (nowMs - lastActivityMs > 60_000) {
          void cols.sessions
            .updateOne({ id: sessionRow.id }, { $set: { lastActivityAt: nowMs } })
            .catch(() => undefined);
        }

        const reauthAt = sessionRow.reauthAt ?? createdAtMs;

        if (userRow.role !== expectedRole) {
          const syncedUser = await cols.users.findOneAndUpdate(
            { id: userRow.id },
            { $set: { role: expectedRole, updatedAt: new Date(nowMs).toISOString() } },
            { returnDocument: 'after', projection: { _id: 0 } }
          );
          return {
            user: syncedUser ?? { ...userRow, role: expectedRole },
            sessionId: sessionRow.id,
            via: 'cookie',
            reauthAt,
          };
        }
        return {
          user: userRow,
          sessionId: sessionRow.id,
          via: 'cookie',
          reauthAt,
        };
      }
    }

    logSecurityEvent('security.invalid_session_cookie', req, {
      hasSignedCookie: true,
    });
    if (res) {
      clearSessionCookie(res);
    }
    return undefined;
  }

  if (!shouldAllowFirebaseBearerFallback(req, false)) {
    logSecurityEvent('security.invalid_session_cookie', req, {
      hasSignedCookie: false,
    });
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

      const cols = await getCols();
      const adminEmails = getConfiguredAdminEmails();
      const nowIso = new Date().toISOString();
      const expectedRole = adminEmails.has(email) ? 'admin' : 'customer';

      const byUid = await cols.users.findOne(
        { uid: decoded.uid },
        { projection: { _id: 0 } }
      );
      let userRow: DbUserRow | null =
        byUid ??
        (await cols.users.findOne({ email }, { projection: { _id: 0 } }));

      if (userRow) {
        if (!canLinkGoogleUid(userRow.uid, decoded.uid)) {
          logSecurityEvent('security.google_uid_mismatch', req, {
            userId: userRow.id,
          });
          return undefined;
        }

        const existingProviders: string[] = JSON.parse(userRow.providersJson || '[]');
        const nextProviders = existingProviders.includes('google')
          ? existingProviders
          : [...existingProviders, 'google'];

        if (
          !userRow.uid ||
          !existingProviders.includes('google') ||
          userRow.role !== expectedRole
        ) {
          const updated = await cols.users.findOneAndUpdate(
            { id: userRow.id },
            {
              $set: {
                uid: userRow.uid ?? decoded.uid,
                providersJson: JSON.stringify(nextProviders),
                role: expectedRole,
                updatedAt: nowIso,
              },
            },
            { returnDocument: 'after', projection: { _id: 0 } }
          );
          userRow = updated ?? userRow;
        }
      } else {
        const newId = `usr_${crypto.randomUUID()}`;
        const displayName =
          decoded.name?.trim() || email.split('@')[0] || 'Barely Junk Customer';
        const candidateDoc: DbUserRow = {
          id: newId,
          uid: decoded.uid,
          email,
          name: displayName,
          phone: '',
          role: expectedRole,
          providersJson: JSON.stringify(['google']),
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        try {
          await cols.users.insertOne({ ...candidateDoc });
          userRow = candidateDoc;
        } catch (err) {
          if (!isDuplicateKeyError(err)) throw err;
          const raced = await cols.users.findOne(
            { email },
            { projection: { _id: 0 } }
          );
          if (!raced || !canLinkGoogleUid(raced.uid, decoded.uid)) {
            return undefined;
          }
          userRow = raced;
        }
      }

      if (!userRow) return undefined;
      const authTimeMs =
        typeof decoded.auth_time === 'number' ? decoded.auth_time * 1000 : 0;
      return { user: userRow, via: 'firebase-bearer', reauthAt: authTimeMs };
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export async function optionalAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    req.auth = await resolveAuthFromRequest(req, res);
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
    const auth = await resolveAuthFromRequest(req, res);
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
    logSecurityEvent('security.admin_access_denied', req, {
      userId: req.auth.user.id,
    });
    res.status(403).json({
      code: 'FORBIDDEN',
      message: 'Admin privileges required for this action.',
    });
    return;
  }
  next();
}

export async function resolveAuthenticatedAdminFromRequest(
  req: AuthRequest,
  res?: Response
): Promise<boolean> {
  try {
    const auth = await resolveAuthFromRequest(req, res);
    if (!auth) return false;
    const adminEmails = getConfiguredAdminEmails();
    return (
      auth.user.role === 'admin' &&
      adminEmails.has(auth.user.email.toLowerCase())
    );
  } catch {
    return false;
  }
}

export function requireRecentAdminAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): void {
  requireAdmin(req, res, () => {
    if (!isAdminReauthFresh(req.auth?.reauthAt)) {
      logSecurityEvent('security.admin_reauth_required', req, {
        userId: req.auth?.user.id,
      });
      res.status(403).json({
        code: 'ADMIN_REAUTH_REQUIRED',
        message:
          'For your security, please verify your identity again before performing this sensitive admin action.',
      });
      return;
    }
    next();
  });
}
