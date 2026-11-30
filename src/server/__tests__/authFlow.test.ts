import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import express, { type NextFunction, type Request, type Response } from 'express';
import { ApiError } from '../../services/apiClient.ts';
import {
  assertValidAuthSessionResponse,
  assertValidOtpRequestResponse,
  assertValidSessionMeResponse,
  authenticateGoogleToken,
  requestEmailOtp,
  verifyEmailOtp,
} from '../../services/authService.ts';
import type { DbUserRow } from '../serializers.ts';
import {
  type ActiveOtpRow,
  type AuthStore,
  createAuthRouter,
} from '../routes/authRoutes.ts';

function createInMemoryAuthStore() {
  const usersById = new Map<string, DbUserRow>();
  const otpsById = new Map<string, ActiveOtpRow & { usedAt: number | null }>();
  const revokedSessions = new Set<string>();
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

    async incrementOtpAttempts(otpId, nextAttempts, nowMs, lockOut) {
      const row = otpsById.get(otpId);
      if (row) {
        row.attempts = nextAttempts;
        if (lockOut) row.usedAt = nowMs;
      }
    },

    async claimOtpAndSignInOrRegister({
      otpId,
      nowMs,
      email,
      resolvedRole,
      username,
      pendingName,
    }) {
      const otpRow = otpsById.get(otpId);
      if (!otpRow || otpRow.usedAt !== null) {
        throw new Error('OTP_ALREADY_USED');
      }
      otpRow.usedAt = nowMs;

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

      const resolvedName = (username || pendingName || '').trim();
      if (resolvedName.length < 2) {
        throw new Error('USERNAME_REQUIRED');
      }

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
        const providers: string[] = JSON.parse(existing.providersJson || '[]');
        const linked = !providers.includes('google');
        const nextProviders = linked ? [...providers, 'google'] : providers;
        existing.uid = uid;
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

    async updateUserProfile({ userId, name, phone, nowIso }) {
      const user = usersById.get(userId);
      if (!user) throw new Error('User not found');
      user.name = name;
      user.phone = phone;
      user.updatedAt = nowIso;
      return user;
    },
  };

  return { store, usersById, otpsById };
}

async function withAuthServer(
  options: {
    store: AuthStore;
    sentOtps: Array<{ to: string; code: string; purpose: string }>;
    googleDecoder?: (token: string) => Promise<{
      uid: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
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
      sendOtpEmail: async ({ to, code, purpose }) => {
        options.sentOtps.push({ to, code, purpose });
        return { deliveredVia: 'dev-preview', previewCode: code };
      },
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
  globalThis.fetch = originalFetch;
  if (hasOwnWindow) {
    (globalThis as { window?: unknown }).window = originalWindow;
  } else {
    delete (globalThis as { window?: unknown }).window;
  }
});

describe('Authentication Flow: Registration vs Login & Null/Invalid Response Safety', () => {
  it('registers a new user via Email + OTP, distinguishes returning users on login, and rejects missing signup usernames', async () => {
    const { store, otpsById } = createInMemoryAuthStore();
    const sentOtps: Array<{ to: string; code: string; purpose: string }> = [];

    await withAuthServer({ store, sentOtps }, async (baseUrl) => {
      // 1. Unknown user on signin without username -> returns needsRegistration: true without sending OTP
      const signinPromptRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'anuj@example.com', mode: 'signin' }),
      });
      assert.equal(signinPromptRes.status, 200);
      const signinPromptJson = (await signinPromptRes.json()) as Record<string, unknown>;
      assert.equal(signinPromptJson.ok, false);
      assert.equal(signinPromptJson.needsRegistration, true);
      assert.equal(signinPromptJson.resolvedMode, 'signup');
      assert.equal(sentOtps.length, 0);

      // 2. Unknown user on signup without username -> rejected with 400 USERNAME_REQUIRED
      const missingUsernameRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'anuj@example.com', mode: 'signup' }),
      });
      assert.equal(missingUsernameRes.status, 400);
      const missingUsernameJson = (await missingUsernameRes.json()) as Record<string, unknown>;
      assert.equal(missingUsernameJson.code, 'USERNAME_REQUIRED');
      assert.equal(sentOtps.length, 0);

      // 3. New user Create Account with username + email -> sends signup OTP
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
      assert.equal(signupOtpJson.needsRegistration, false);
      assert.equal(signupOtpJson.isReturningUser, false);
      assert.equal(signupOtpJson.resolvedMode, 'signup');
      assert.equal(sentOtps.length, 1);
      assert.equal(sentOtps[0].purpose, 'signup');

      // 4. Verify signup OTP -> creates new user and sets isReturningUser: false
      const verifySignupRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'anuj@example.com',
          otp: sentOtps[0].code,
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

      // Backdate previous OTP creation so cooldown test doesn't block returning login check
      for (const row of otpsById.values()) {
        row.createdAt = Date.now() - 120_000;
      }

      // 5. Returning user submits Create Account with same email -> resolves cleanly to signin without overwriting stored name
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
      assert.equal(returningOtpJson.needsRegistration, false);
      assert.equal(returningOtpJson.isReturningUser, true);
      assert.equal(returningOtpJson.resolvedMode, 'signin');
      assert.equal(sentOtps.length, 2);
      assert.equal(sentOtps[1].purpose, 'signin');

      const verifyReturnRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'anuj@example.com',
          otp: sentOtps[1].code,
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

  it('refuses /otp/verify account creation without a username when pendingName is absent', async () => {
    const { store } = createInMemoryAuthStore();
    const sentOtps: Array<{ to: string; code: string; purpose: string }> = [];

    await withAuthServer({ store, sentOtps }, async (baseUrl) => {
      // Request OTP for a temp user, then remove user before verify and clear pendingName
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
      // Seed existing email-otp user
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

      // Brand new Google user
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

      // Returning user linking Google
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
    // Regression test for: "Cannot read properties of null (reading 'needsRegistration')"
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

    // HTTP 200 application/json with literal null body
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

    // HTTP 200 application/json with empty body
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

    // HTTP 200 application/json with malformed JSON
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

    // HTTP 503 structured error from server (e.g. missing DATABASE_URL) preserves server message
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          code: 'DATABASE_NOT_CONFIGURED',
          message: 'PostgreSQL DATABASE_URL is not configured on the server.',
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
        err.message === 'PostgreSQL DATABASE_URL is not configured on the server.'
    );

    // Direct validators reject null / incomplete payloads cleanly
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
      () => assertValidSessionMeResponse({ authenticated: true, user: null }),
      (err: unknown) => err instanceof ApiError && err.code === 'INVALID_AUTH_RESPONSE'
    );

    // Valid OTP request response passes through cleanly
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          ok: true,
          needsRegistration: false,
          isReturningUser: false,
          resolvedMode: 'signup',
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
    assert.equal(validRes.needsRegistration, false);
    assert.equal(validRes.resolvedMode, 'signup');
  });
});
