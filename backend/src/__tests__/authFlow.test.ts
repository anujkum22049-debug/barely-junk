import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createApp } from '../../server.ts';
import {
  ApiError,
  apiRequest,
  assertBackendReadyForAuth,
  resetBackendDatabaseReadyCache,
} from '../../../frontend/src/services/apiClient.ts';
import {
  assertValidAuthSessionResponse,
  assertValidOtpRequestResponse,
  assertValidOtpVerifyResponse,
  assertValidSessionMeResponse,
  authenticateGoogleToken,
  completeOtpRegistration,
  requestEmailOtp,
  verifyEmailOtp,
} from '../../../frontend/src/services/authService.ts';
import { resetSecurityTrackingForTests } from '../services/dbRateLimitAndLocks.ts';
import { formatFirebaseAuthError } from '../../../frontend/src/lib/firebaseAuthErrors.ts';
import type { DbUserRow } from '../services/serializers.ts';
import {
  type ActiveOtpRow,
  type AuthStore,
  createAuthRouter,
} from '../routes/authRoutes.ts';

export function createInMemoryAuthStore() {
  const usersById = new Map<string, DbUserRow>();
  const otpsById = new Map<string, ActiveOtpRow & { usedAt: number | null }>();
  const revokedSessions = new Set<string>();
  const reauthenticatedSessions = new Map<string, number>();
  let seq = 0;

  const store: AuthStore = {
    async findUserByEmail(email) {
      for (const user of usersById.values()) {
        if (user.email === email) return user;
      }
      return null;
    },

    async getLatestActiveOtp(email) {
      let latest: (ActiveOtpRow & { usedAt: number | null }) | null = null;
      for (const row of otpsById.values()) {
        if (row.email === email && row.usedAt === null) {
          if (!latest || row.createdAt > latest.createdAt) {
            latest = row;
          }
        }
      }
      return latest;
    },

    async replaceActiveOtp({
      email,
      codeHash,
      purpose,
      pendingName,
      expiresAt,
      nowMs,
    }) {
      for (const row of otpsById.values()) {
        if (row.email === email && row.usedAt === null) {
          row.usedAt = nowMs;
        }
      }
      seq += 1;
      const id = `otp_test_${seq}`;
      otpsById.set(id, {
        id,
        email,
        codeHash,
        purpose,
        pendingName,
        attempts: 0,
        expiresAt,
        createdAt: nowMs,
        usedAt: null,
      });
    },

    async markOtpUsed(otpId, nowMs) {
      const row = otpsById.get(otpId);
      if (row) row.usedAt = nowMs;
    },

    async incrementOtpAttempts(otpId, maxAttempts, nowMs) {
      const row = otpsById.get(otpId);
      if (!row || row.usedAt !== null || row.attempts >= maxAttempts) {
        if (row && row.usedAt === null && row.attempts >= maxAttempts) {
          row.usedAt = nowMs;
        }
        return null;
      }
      row.attempts += 1;
      const lockedOut = row.attempts >= maxAttempts;
      if (lockedOut) {
        row.usedAt = nowMs;
      }
      return { attempts: row.attempts, lockedOut };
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
      const otpRow = otpsById.get(otpId);
      if (!otpRow || otpRow.usedAt !== null) {
        throw new Error('OTP_ALREADY_USED');
      }
      otpRow.usedAt = nowMs;

      const nowIso = new Date(nowMs).toISOString();
      const existing = await store.findUserByEmail(email);
      if (existing) {
        otpRow.purpose = 'reg_completed';
        const providers: string[] = JSON.parse(existing.providersJson || '[]');
        const nextProviders = providers.includes('email-otp')
          ? providers
          : [...providers, 'email-otp'];
        existing.providersJson = JSON.stringify(nextProviders);
        existing.role = resolvedRole;
        existing.updatedAt = nowIso;
        return { status: 'authenticated', user: existing, isReturningUser: true };
      }

      const resolvedName = (username || pendingName || '').trim();
      if (resolvedName.length < 2) {
        if ((purpose ?? otpRow.purpose) === 'signup') {
          throw new Error('USERNAME_REQUIRED');
        }
        return { status: 'needs_username', otpId: otpRow.id, email };
      }

      otpRow.purpose = 'reg_completed';
      seq += 1;
      const created: DbUserRow = {
        id: `usr_test_${seq}`,
        uid: null,
        email,
        name: resolvedName,
        phone: '',
        role: resolvedRole,
        providersJson: JSON.stringify(['email-otp']),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      usersById.set(created.id, created);
      return { status: 'authenticated', user: created, isReturningUser: false };
    },

    async completeOtpRegistration({
      otpId,
      email,
      username,
      resolvedRole,
      nowMs,
    }) {
      const otpRow = otpsById.get(otpId);
      if (
        !otpRow ||
        otpRow.email !== email ||
        otpRow.usedAt === null ||
        otpRow.purpose === 'reg_completed'
      ) {
        throw new Error('REGISTRATION_TOKEN_USED');
      }
      otpRow.purpose = 'reg_completed';

      const nowIso = new Date(nowMs).toISOString();
      const existing = await store.findUserByEmail(email);
      if (existing) {
        const providers: string[] = JSON.parse(existing.providersJson || '[]');
        const nextProviders = providers.includes('email-otp')
          ? providers
          : [...providers, 'email-otp'];
        existing.providersJson = JSON.stringify(nextProviders);
        existing.role = resolvedRole;
        existing.updatedAt = nowIso;
        return { user: existing, isReturningUser: true };
      }

      const cleanName = username.trim();
      if (cleanName.length < 2) {
        throw new Error('USERNAME_REQUIRED');
      }

      seq += 1;
      const created: DbUserRow = {
        id: `usr_test_${seq}`,
        uid: null,
        email,
        name: cleanName,
        phone: '',
        role: resolvedRole,
        providersJson: JSON.stringify(['email-otp']),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      usersById.set(created.id, created);
      return { user: created, isReturningUser: false };
    },

    async upsertGoogleUser({ uid, email, displayName, resolvedRole, nowIso }) {
      let existing: DbUserRow | null = null;
      for (const u of usersById.values()) {
        if (u.uid === uid) {
          existing = u;
          break;
        }
      }
      if (!existing) {
        existing = await store.findUserByEmail(email);
      }

      if (existing) {
        if (existing.uid && existing.uid !== uid) {
          throw new Error('GOOGLE_UID_MISMATCH');
        }
        const providers: string[] = JSON.parse(existing.providersJson || '[]');
        const linked = !providers.includes('google');
        const nextProviders = linked ? [...providers, 'google'] : providers;
        existing.uid = existing.uid ?? uid;
        existing.providersJson = JSON.stringify(nextProviders);
        existing.role = resolvedRole;
        existing.updatedAt = nowIso;
        return { user: existing, isReturningUser: true, linked };
      }

      seq += 1;
      const created: DbUserRow = {
        id: `usr_test_${seq}`,
        uid,
        email,
        name: displayName,
        phone: '',
        role: resolvedRole,
        providersJson: JSON.stringify(['google']),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      usersById.set(created.id, created);
      return { user: created, isReturningUser: false, linked: false };
    },

    async revokeSessionById(sessionId) {
      revokedSessions.add(sessionId);
    },

    async revokeSessionByTokenHash(tokenHash) {
      revokedSessions.add(tokenHash);
    },

    async markSessionReauthenticated(sessionId, nowMs) {
      reauthenticatedSessions.set(sessionId, nowMs);
    },

    async updateUserProfile({ userId, name, phone, nowIso }) {
      const user = usersById.get(userId);
      if (!user) throw new Error('User not found');
      user.name = name;
      user.phone = phone;
      user.updatedAt = nowIso;
      return user;
    },
  };

  return { store, usersById, otpsById, revokedSessions, reauthenticatedSessions };
}

async function withAuthServer(
  options: {
    store: AuthStore;
    sentOtps?: Array<{ to: string; code: string; purpose: string }>;
    sendOtpEmail?: (args: { to: string; code: string; purpose: 'signin' | 'signup' }) => Promise<{
      deliveredVia: 'smtp' | 'dev-preview';
      previewCode?: string;
    }>;
    googleDecoder?: (token: string) => Promise<{
      uid: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
      auth_time?: number;
    }>;
  },
  fn: (baseUrl: string) => Promise<void>
) {
  const passThrough = (_req: Request, _res: Response, next: NextFunction) => next();
  const app = express();
  app.use(express.json());
  app.use(
    '/api/auth',
    createAuthRouter({
      store: options.store,
      otpRequestLimiter: passThrough,
      otpVerifyLimiter: passThrough,
      optionalAuthMiddleware: passThrough,
      requireAuthMiddleware: passThrough,
      getAdminEmails: () => new Set(['founder@barelyjunk.in']),
      sendOtpEmail:
        options.sendOtpEmail ??
        (async ({ to, code, purpose }) => {
          options.sentOtps?.push({ to, code, purpose });
          return { deliveredVia: 'dev-preview', previewCode: code };
        }),
      verifyFirebaseIdToken:
        options.googleDecoder ??
        (async (token) => {
          if (token === 'valid-google-token-new-user') {
            return {
              uid: 'fb_uid_1',
              email: 'newgoogle@example.com',
              email_verified: true,
              name: 'Google Newcomer',
            };
          }
          if (token === 'valid-google-token-existing') {
            return {
              uid: 'fb_uid_2',
              email: 'anuj@example.com',
              email_verified: true,
              name: 'Anuj Kumar',
            };
          }
          throw new Error('Invalid Firebase token');
        }),
      issueUserSession: async (_res, userId) => ({
        sessionId: `ses_${userId}`,
        expiresAt: Date.now() + 3_600_000,
      }),
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

const originalFetch = globalThis.fetch;
const hasOwnWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
const originalWindow = (globalThis as { window?: unknown }).window;

afterEach(() => {
  resetSecurityTrackingForTests();
  globalThis.fetch = originalFetch;
  if (hasOwnWindow) {
    (globalThis as { window?: unknown }).window = originalWindow;
  } else {
    delete (globalThis as { window?: unknown }).window;
  }
});

describe('Authentication Flow: Registration vs Login & Null/Invalid Response Safety', () => {
  it('enforces anti-enumeration on /otp/request, registers new users, completes post-OTP name setup, and signs in returning users', async () => {
    const { store, otpsById } = createInMemoryAuthStore();
    const sentOtps: Array<{ to: string; code: string; purpose: string }> = [];

    await withAuthServer({ store, sentOtps }, async (baseUrl) => {
      const signinPromptRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'newcustomer@example.com', mode: 'signin' }),
      });
      assert.equal(signinPromptRes.status, 200);
      const signinPromptJson = (await signinPromptRes.json()) as Record<string, unknown>;
      assert.equal(signinPromptJson.ok, true);
      assert.equal('needsRegistration' in signinPromptJson, false);
      assert.equal('isReturningUser' in signinPromptJson, false);
      assert.equal('returningName' in signinPromptJson, false);
      assert.equal(sentOtps.length, 1);

      const verifyNeedsNameRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'newcustomer@example.com',
          otp: sentOtps[0].code,
        }),
      });
      assert.equal(verifyNeedsNameRes.status, 200);
      const verifyNeedsNameJson = (await verifyNeedsNameRes.json()) as {
        ok: boolean;
        needsUsernameCompletion: boolean;
        registrationToken: string;
      };
      assert.equal(verifyNeedsNameJson.ok, false);
      assert.equal(verifyNeedsNameJson.needsUsernameCompletion, true);
      assert.ok(verifyNeedsNameJson.registrationToken);

      const completeRegRes = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          registrationToken: verifyNeedsNameJson.registrationToken,
          username: 'New Customer',
        }),
      });
      assert.equal(completeRegRes.status, 200);
      const completeRegJson = (await completeRegRes.json()) as {
        ok: boolean;
        user: { name: string; email: string };
      };
      assert.equal(completeRegJson.ok, true);
      assert.equal(completeRegJson.user.name, 'New Customer');

      const replayRegRes = await fetch(`${baseUrl}/api/auth/otp/complete-registration`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          registrationToken: verifyNeedsNameJson.registrationToken,
          username: 'Replay Hacker',
        }),
      });
      assert.equal(replayRegRes.status, 400);

      const missingUsernameRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'anuj@example.com', mode: 'signup' }),
      });
      assert.equal(missingUsernameRes.status, 400);
      const missingUsernameJson = (await missingUsernameRes.json()) as Record<string, unknown>;
      assert.equal(missingUsernameJson.code, 'USERNAME_REQUIRED');
      assert.equal(sentOtps.length, 1);

      const signupOtpRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'anuj@example.com',
          username: 'Anuj Kumar',
          mode: 'signup',
        }),
      });
      assert.equal(signupOtpRes.status, 200);
      const signupOtpJson = (await signupOtpRes.json()) as Record<string, unknown>;
      assert.equal(signupOtpJson.ok, true);
      assert.equal(sentOtps.length, 2);
      assert.equal(sentOtps[1].purpose, 'signup');

      const verifySignupRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'anuj@example.com',
          otp: sentOtps[1].code,
          username: 'Anuj Kumar',
        }),
      });
      assert.equal(verifySignupRes.status, 200);
      const verifySignupJson = (await verifySignupRes.json()) as {
        ok: boolean;
        isReturningUser: boolean;
        user: { name: string; email: string; providers: string[] };
      };
      assert.equal(verifySignupJson.ok, true);
      assert.equal(verifySignupJson.isReturningUser, false);
      assert.equal(verifySignupJson.user.name, 'Anuj Kumar');
      assert.deepEqual(verifySignupJson.user.providers, ['email-otp']);

      for (const row of otpsById.values()) {
        row.createdAt = Date.now() - 120_000;
      }

      const returningOtpRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'anuj@example.com',
          username: 'Different Name',
          mode: 'signup',
        }),
      });
      assert.equal(returningOtpRes.status, 200);
      const returningOtpJson = (await returningOtpRes.json()) as Record<string, unknown>;
      assert.equal(returningOtpJson.ok, true);
      assert.equal('returningName' in returningOtpJson, false);
      assert.equal(sentOtps.length, 3);
      assert.equal(sentOtps[2].purpose, 'signin');

      const verifyReturnRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'anuj@example.com',
          otp: sentOtps[2].code,
        }),
      });
      assert.equal(verifyReturnRes.status, 200);
      const verifyReturnJson = (await verifyReturnRes.json()) as {
        ok: boolean;
        isReturningUser: boolean;
        user: { name: string };
      };
      assert.equal(verifyReturnJson.ok, true);
      assert.equal(verifyReturnJson.isReturningUser, true);
      assert.equal(verifyReturnJson.user.name, 'Anuj Kumar');
    });
  });

  it('refuses /otp/verify account creation without a username when pendingName is absent on signup OTP', async () => {
    const { store } = createInMemoryAuthStore();
    const sentOtps: Array<{ to: string; code: string; purpose: string }> = [];

    await withAuthServer({ store, sentOtps }, async (baseUrl) => {
      await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'edgecase@example.com',
          username: 'Temp User',
          mode: 'signup',
        }),
      });
      const otpCode = sentOtps[0].code;
      const latest = await store.getLatestActiveOtp('edgecase@example.com');
      assert.ok(latest);
      latest.pendingName = '';

      const verifyRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'edgecase@example.com',
          otp: otpCode,
        }),
      });
      assert.equal(verifyRes.status, 400);
      const verifyJson = (await verifyRes.json()) as { code: string };
      assert.equal(verifyJson.code, 'USERNAME_REQUIRED');
    });
  });

  it('distinguishes new Google registration from returning Google linking', async () => {
    const { store } = createInMemoryAuthStore();
    const sentOtps: Array<{ to: string; code: string; purpose: string }> = [];

    await withAuthServer({ store, sentOtps }, async (baseUrl) => {
      await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'anuj@example.com',
          username: 'Anuj Kumar',
          mode: 'signup',
        }),
      });
      await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'anuj@example.com',
          otp: sentOtps[0].code,
        }),
      });

      const newGoogleRes = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'valid-google-token-new-user' }),
      });
      assert.equal(newGoogleRes.status, 200);
      const newGoogleJson = (await newGoogleRes.json()) as {
        ok: boolean;
        isReturningUser: boolean;
        linked: boolean;
        user: { providers: string[] };
      };
      assert.equal(newGoogleJson.ok, true);
      assert.equal(newGoogleJson.isReturningUser, false);
      assert.equal(newGoogleJson.linked, false);
      assert.deepEqual(newGoogleJson.user.providers, ['google']);

      const linkedRes = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'valid-google-token-existing' }),
      });
      assert.equal(linkedRes.status, 200);
      const linkedJson = (await linkedRes.json()) as {
        ok: boolean;
        isReturningUser: boolean;
        linked: boolean;
        user: { providers: string[] };
      };
      assert.equal(linkedJson.ok, true);
      assert.equal(linkedJson.isReturningUser, true);
      assert.equal(linkedJson.linked, true);
      assert.deepEqual(linkedJson.user.providers, ['email-otp', 'google']);
    });
  });

  it('rejects 200 HTML fallback, null JSON, empty bodies, and malformed auth responses with ApiError instead of returning null', async () => {
    (globalThis as { window?: unknown }).window = {};
    globalThis.fetch = async () =>
      new Response('<!doctype html><html><body>SPA</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });

    await assert.rejects(
      () =>
        requestEmailOtp({
          email: 'anujkumar19043@gmail.com',
          username: 'Anuj Kumar',
          mode: 'signup',
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.code === 'INVALID_API_RESPONSE' &&
        /unexpected response instead of JSON/i.test(err.message)
    );

    globalThis.fetch = async () =>
      new Response('null', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    await assert.rejects(
      () =>
        requestEmailOtp({
          email: 'anujkumar19043@gmail.com',
          username: 'Anuj Kumar',
          mode: 'signup',
        }),
      (err: unknown) =>
        err instanceof ApiError && err.code === 'INVALID_API_RESPONSE'
    );

    globalThis.fetch = async () =>
      new Response('', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    await assert.rejects(
      () =>
        verifyEmailOtp({
          email: 'anujkumar19043@gmail.com',
          otp: '123456',
        }),
      (err: unknown) =>
        err instanceof ApiError && err.code === 'INVALID_API_RESPONSE'
    );

    globalThis.fetch = async () =>
      new Response('{not-valid-json', {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    await assert.rejects(
      () => authenticateGoogleToken('some-valid-length-firebase-id-token'),
      (err: unknown) =>
        err instanceof ApiError && err.code === 'INVALID_API_RESPONSE'
    );

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          code: 'DATABASE_NOT_CONFIGURED',
          message: 'MongoDB Atlas MONGODB_URI is not configured on the server.',
        }),
        {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }
      );

    await assert.rejects(
      () =>
        requestEmailOtp({
          email: 'anujkumar19043@gmail.com',
          username: 'Anuj Kumar',
          mode: 'signup',
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 503 &&
        err.code === 'DATABASE_NOT_CONFIGURED' &&
        /MONGODB_URI/.test(err.message)
    );

    assert.throws(
      () => assertValidOtpRequestResponse(null),
      (err: unknown) => err instanceof ApiError && err.code === 'INVALID_AUTH_RESPONSE'
    );
    assert.throws(
      () => assertValidOtpRequestResponse({ ok: true }),
      (err: unknown) => err instanceof ApiError && err.code === 'INVALID_AUTH_RESPONSE'
    );
    assert.throws(
      () => assertValidAuthSessionResponse({ ok: true, user: null }),
      (err: unknown) => err instanceof ApiError && err.code === 'INVALID_AUTH_RESPONSE'
    );
    assert.throws(
      () => assertValidAuthSessionResponse({ ok: false, message: 'OTP rejected' }),
      (err: unknown) =>
        err instanceof ApiError && err.code === 'AUTH_FAILED' && err.message === 'OTP rejected'
    );
    assert.throws(
      () => assertValidOtpVerifyResponse(null),
      (err: unknown) => err instanceof ApiError && err.code === 'INVALID_AUTH_RESPONSE'
    );
    const pendingNameOutcome = assertValidOtpVerifyResponse({
      ok: false,
      needsUsernameCompletion: true,
      registrationToken: 'tok_1234567890',
      message: 'Enter your name',
    });
    assert.equal(pendingNameOutcome.ok, false);
    assert.throws(
      () => assertValidSessionMeResponse({ authenticated: true, user: null }),
      (err: unknown) => err instanceof ApiError && err.code === 'INVALID_AUTH_RESPONSE'
    );

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          ok: true,
          deliveredVia: 'dev-preview',
          devOtpPreview: '654321',
          message: 'Verification code sent to anujkumar19043@gmail.com.',
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      );

    const validRes = await requestEmailOtp({
      email: 'anujkumar19043@gmail.com',
      username: 'Anuj Kumar',
      mode: 'signup',
    });
    assert.equal(validRes.ok, true);

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          ok: true,
          user: {
            id: 'usr_99',
            name: 'Anuj Kumar',
            email: 'anujkumar19043@gmail.com',
            phone: '',
            role: 'customer',
            providers: ['email-otp'],
          },
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    const completed = await completeOtpRegistration({
      registrationToken: 'tok_1234567890',
      username: 'Anuj Kumar',
    });
    assert.equal(completed.ok, true);
    assert.equal(completed.user.id, 'usr_99');
  });

  it('assertBackendReadyForAuth surfaces BACKEND_UNAVAILABLE, DATABASE_NOT_CONFIGURED, and SMTP_NOT_CONFIGURED accurately via /api/status', async () => {
    resetBackendDatabaseReadyCache();
    (globalThis as { window?: unknown }).window = {};

    globalThis.fetch = async () =>
      new Response('<!doctype html><html><head><title>Starting Server...</title></head></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });

    await assert.rejects(
      () => assertBackendReadyForAuth({ requireOtpDelivery: true }),
      (err: unknown) => err instanceof ApiError && err.code === 'BACKEND_UNAVAILABLE'
    );

    await assert.rejects(
      () => apiRequest('/api/auth/otp/request', { method: 'POST', body: { email: 'a@b.com', mode: 'signin' } }),
      (err: unknown) => err instanceof ApiError && err.code === 'BACKEND_UNAVAILABLE'
    );

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          ok: true,
          service: 'barely-junk-api',
          database: 'mongodb',
          databaseConfigured: false,
          smtpConfigured: false,
          emailOtpReady: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    await assert.rejects(
      () => assertBackendReadyForAuth({ requireOtpDelivery: true }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.code === 'DATABASE_NOT_CONFIGURED' &&
        /MONGODB_URI/i.test(err.message)
    );

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          ok: true,
          service: 'barely-junk-api',
          database: 'mongodb',
          databaseConfigured: true,
          smtpConfigured: false,
          emailOtpReady: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    await assert.rejects(
      () => assertBackendReadyForAuth({ requireOtpDelivery: true }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.code === 'SMTP_NOT_CONFIGURED' &&
        /SMTP/i.test(err.message)
    );
    await assertBackendReadyForAuth({ requireOtpDelivery: false });

    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          ok: true,
          service: 'barely-junk-api',
          database: 'mongodb',
          databaseConfigured: true,
          smtpConfigured: true,
          emailOtpReady: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    await assertBackendReadyForAuth({ requireOtpDelivery: true });
    resetBackendDatabaseReadyCache();
  });

  it('exposes non-sensitive emailOtpReady capabilities on /api/status and returns 424 JSON on SMTP failure', async () => {
    const prevEnv = { ...process.env };
    try {
      delete process.env.MONGODB_URI;
      delete process.env.SMTP_HOST;
      delete process.env.SMTP_USER;
      delete process.env.SMTP_PASS;
      process.env.NODE_ENV = 'development';

      const app = createApp({ enableStaticHtmlFallback: false });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as AddressInfo;

      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/status`);
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type') || '', /application\/json/);
        const body = (await res.json()) as {
          ok: boolean;
          database: string;
          databaseConfigured: boolean;
          smtpConfigured: boolean;
          emailOtpReady: boolean;
        };
        assert.equal(body.ok, true);
        assert.equal(body.database, 'mongodb');
        assert.equal(body.databaseConfigured, false);
        assert.equal(body.smtpConfigured, false);
        assert.equal(body.emailOtpReady, false);

        process.env.MONGODB_URI = 'mongodb+srv://user:pass@cluster0.mongodb.net/barely_junk';
        const devReadyBody = (await (
          await fetch(`http://127.0.0.1:${port}/api/status`)
        ).json()) as { databaseConfigured: boolean; emailOtpReady: boolean };
        assert.equal(devReadyBody.databaseConfigured, true);
        assert.equal(devReadyBody.emailOtpReady, true);

        process.env.NODE_ENV = 'production';
        process.env.SESSION_SECRET = 'a1b2c3d4e5f60718293a4b5c6d7e8f901234567890abcdef';
        const prodMissingSmtpBody = (await (
          await fetch(`http://127.0.0.1:${port}/api/status`)
        ).json()) as { databaseConfigured: boolean; smtpConfigured: boolean; emailOtpReady: boolean };
        assert.equal(prodMissingSmtpBody.databaseConfigured, true);
        assert.equal(prodMissingSmtpBody.smtpConfigured, false);
        assert.equal(prodMissingSmtpBody.emailOtpReady, false);
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve()))
        );
      }

      const { store } = createInMemoryAuthStore();
      const passThrough = (_req: Request, _res: Response, next: NextFunction) => next();

      const missingSmtpApp = express();
      missingSmtpApp.use(express.json());
      missingSmtpApp.use(
        '/api/auth',
        createAuthRouter({
          store,
          otpRequestLimiter: passThrough,
          otpVerifyLimiter: passThrough,
        })
      );
      const missingSmtpServer = http.createServer(missingSmtpApp);
      await new Promise<void>((resolve) => missingSmtpServer.listen(0, '127.0.0.1', resolve));
      const missingSmtpPort = (missingSmtpServer.address() as AddressInfo).port;
      try {
        const missingRes = await fetch(`http://127.0.0.1:${missingSmtpPort}/api/auth/otp/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'customer@example.com', mode: 'signin' }),
        });
        assert.equal(missingRes.status, 424);
        assert.match(missingRes.headers.get('content-type') || '', /application\/json/);
        const missingJson = (await missingRes.json()) as { code: string; message: string };
        assert.equal(missingJson.code, 'SMTP_NOT_CONFIGURED');
      } finally {
        await new Promise<void>((resolve, reject) =>
          missingSmtpServer.close((err) => (err ? reject(err) : resolve()))
        );
      }

      const smtpFailApp = express();
      smtpFailApp.use(express.json());
      smtpFailApp.use(
        '/api/auth',
        createAuthRouter({
          store,
          otpRequestLimiter: passThrough,
          otpVerifyLimiter: passThrough,
          sendOtpEmail: async () => {
            throw new Error('SMTP connection refused');
          },
        })
      );
      const failServer = http.createServer(smtpFailApp);
      await new Promise<void>((resolve) => failServer.listen(0, '127.0.0.1', resolve));
      const failPort = (failServer.address() as AddressInfo).port;
      try {
        const failRes = await fetch(`http://127.0.0.1:${failPort}/api/auth/otp/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'customer@example.com', mode: 'signin' }),
        });
        assert.equal(failRes.status, 424);
        assert.match(failRes.headers.get('content-type') || '', /application\/json/);
        const failJson = (await failRes.json()) as { code: string; message: string };
        assert.equal(failJson.code, 'OTP_DELIVERY_FAILED');
        assert.doesNotMatch(failJson.message, /SMTP connection refused/i);
        assert.match(failJson.message, /Unable to send verification code/i);
      } finally {
        await new Promise<void>((resolve, reject) =>
          failServer.close((err) => (err ? reject(err) : resolve()))
        );
      }
    } finally {
      for (const key of Object.keys(process.env)) {
        if (!(key in prevEnv)) delete process.env[key];
      }
      for (const [k, v] of Object.entries(prevEnv)) {
        process.env[k] = v;
      }
    }
  });

  it('formats Firebase Auth errors cleanly including unauthorized-domain with active hostname guidance', () => {
    (globalThis as { window?: unknown }).window = {
      location: { hostname: '3.106.20.100' },
    };

    const unauthErr = Object.assign(
      new Error('Firebase: Error (auth/unauthorized-domain).'),
      { code: 'auth/unauthorized-domain' }
    );
    const formatted = formatFirebaseAuthError(unauthErr);
    assert.match(formatted, /3\.106\.20\.100/);
    assert.match(formatted, /Authorized domains/);
    assert.match(formatted, /Email OTP/);

    const popupClosed = formatFirebaseAuthError(
      new Error('Firebase: Error (auth/popup-closed-by-user).')
    );
    assert.match(popupClosed, /closed before completing sign-in/);
  });

  it('counts failed OTP attempts atomically under concurrent bursts and blocks verification after lockout', async () => {
    const { store, otpsById } = createInMemoryAuthStore();
    const sentOtps: Array<{ to: string; code: string; purpose: string }> = [];

    await withAuthServer(
      {
        store,
        sendOtpEmail: async ({ to, code, purpose }) => {
          sentOtps.push({ to, code, purpose });
          return { deliveredVia: 'dev-preview', previewCode: code };
        },
      },
      async (baseUrl) => {
        const reqRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'burst@example.com', mode: 'signin' }),
        });
        assert.equal(reqRes.status, 200);
        const realCode = sentOtps[0].code;
        const wrongCode = realCode === '000000' ? '111111' : '000000';

        const responses = await Promise.all(
          Array.from({ length: 8 }, () =>
            fetch(`${baseUrl}/api/auth/otp/verify`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ email: 'burst@example.com', otp: wrongCode }),
            })
          )
        );
        const statuses = responses.map((r) => r.status);
        assert.ok(statuses.every((s) => s === 400 || s === 429));

        const allRows = Array.from(otpsById.values());
        assert.equal(allRows.length, 1);
        assert.equal(allRows[0].attempts, 5);
        assert.notEqual(allRows[0].usedAt, null);

        const afterLockRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'burst@example.com', otp: realCode }),
        });
        assert.equal(afterLockRes.status, 400);
      }
    );
  });

  it('enforces 60s resend cooldown before consuming the 3-per-15m email OTP quota and locks concurrent requests', async () => {
    const { store, otpsById } = createInMemoryAuthStore();
    const sentOtps: Array<{ to: string; code: string; purpose: string }> = [];
    let releaseFirstSend!: () => void;
    let firstSendStarted!: () => void;
    const firstSendStartedPromise = new Promise<void>((resolve) => {
      firstSendStarted = resolve;
    });
    let holdFirstSend = false;

    await withAuthServer(
      {
        store,
        sendOtpEmail: async ({ to, code, purpose }) => {
          if (holdFirstSend) {
            holdFirstSend = false;
            firstSendStarted();
            await new Promise<void>((resolve) => {
              releaseFirstSend = resolve;
            });
          }
          sentOtps.push({ to, code, purpose });
          return { deliveredVia: 'dev-preview', previewCode: code };
        },
      },
      async (baseUrl) => {
        const email = 'cooldown-quota@example.com';

        const r1 = await fetch(`${baseUrl}/api/auth/otp/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, mode: 'signin' }),
        });
        assert.equal(r1.status, 200);

        for (let i = 0; i < 4; i += 1) {
          const early = await fetch(`${baseUrl}/api/auth/otp/request`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, mode: 'signin' }),
          });
          assert.equal(early.status, 429);
          const earlyJson = (await early.json()) as { code: string };
          assert.equal(earlyJson.code, 'OTP_COOLDOWN');
        }

        for (const row of otpsById.values()) {
          row.createdAt = Date.now() - 120_000;
        }
        const r2 = await fetch(`${baseUrl}/api/auth/otp/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, mode: 'signin' }),
        });
        assert.equal(r2.status, 200);

        for (const row of otpsById.values()) {
          row.createdAt = Date.now() - 120_000;
        }
        holdFirstSend = true;
        const slowReqPromise = fetch(`${baseUrl}/api/auth/otp/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, mode: 'signin' }),
        });
        await firstSendStartedPromise;

        const concurrentReq = await fetch(`${baseUrl}/api/auth/otp/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, mode: 'signin' }),
        });
        assert.equal(concurrentReq.status, 429);
        const concurrentJson = (await concurrentReq.json()) as { code: string };
        assert.equal(concurrentJson.code, 'OTP_COOLDOWN');
        assert.equal(concurrentReq.headers.get('retry-after'), '5');

        releaseFirstSend();
        const slowReq = await slowReqPromise;
        assert.equal(slowReq.status, 200);
        assert.equal(sentOtps.length, 3);
      }
    );
  });
});
