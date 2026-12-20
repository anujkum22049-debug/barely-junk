import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import type { Request } from 'express';
import { resolveFirebaseAdminCredentialConfig } from '../lib/firebase-admin.ts';
import {
  hasSessionCookieAttempt,
  shouldAllowFirebaseBearerFallback,
} from '../middleware/auth.ts';

describe('Phase 3 — Firebase Admin Credentials & Session Revocation Hardening', () => {
  test('parses Firebase service account JSON and client_email/private_key env vars with newline normalization', () => {
    const jsonResult = resolveFirebaseAdminCredentialConfig({
      FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        project_id: 'barely-junk-prod',
        client_email: 'firebase-admin@barely-junk-prod.iam.gserviceaccount.com',
        private_key: '-----BEGIN PRIVATE KEY-----\\nLINE2\\n-----END PRIVATE KEY-----',
      }),
    });
    assert.equal(jsonResult.mode, 'service-account-json');
    assert.equal(jsonResult.hasCredentials, true);
    assert.equal(jsonResult.serviceAccount?.projectId, 'barely-junk-prod');
    assert.ok(jsonResult.serviceAccount?.privateKey?.includes('\nLINE2\n'));

    const fieldsResult = resolveFirebaseAdminCredentialConfig({
      FIREBASE_CLIENT_EMAIL: 'svc@barely-junk.iam.gserviceaccount.com',
      FIREBASE_PRIVATE_KEY: '-----BEGIN PRIVATE KEY-----\\nABC\\n-----END PRIVATE KEY-----',
    });
    assert.equal(fieldsResult.mode, 'service-account-fields');
    assert.equal(fieldsResult.hasCredentials, true);
    assert.ok(fieldsResult.serviceAccount?.privateKey?.includes('\nABC\n'));

    const gacResult = resolveFirebaseAdminCredentialConfig({
      GOOGLE_APPLICATION_CREDENTIALS: '/etc/secrets/firebase.json',
    });
    assert.equal(gacResult.mode, 'google-application-credentials');
    assert.equal(gacResult.hasCredentials, true);

    const fallbackResult = resolveFirebaseAdminCredentialConfig({});
    assert.equal(fallbackResult.mode, 'project-id-only');
    assert.equal(fallbackResult.hasCredentials, false);
  });

  test('blocks Firebase Bearer fallback whenever a bj_session cookie was presented and failed verification', () => {
    const reqWithSignedCookie = {
      signedCookies: { bj_session: 'revoked_or_expired_token' },
      cookies: {},
      headers: { authorization: 'Bearer firebase-jwt-token' },
    } as unknown as Pick<Request, 'signedCookies' | 'cookies' | 'headers'>;

    assert.equal(hasSessionCookieAttempt(reqWithSignedCookie), true);
    assert.equal(shouldAllowFirebaseBearerFallback(reqWithSignedCookie, false), false);

    const reqWithTamperedCookieHeader = {
      signedCookies: {},
      cookies: {},
      headers: {
        cookie: 'other=1; bj_session=forged-or-invalid-signature',
        authorization: 'Bearer firebase-jwt-token',
      },
    } as unknown as Pick<Request, 'signedCookies' | 'cookies' | 'headers'>;

    assert.equal(hasSessionCookieAttempt(reqWithTamperedCookieHeader), true);
    assert.equal(
      shouldAllowFirebaseBearerFallback(reqWithTamperedCookieHeader, false),
      false
    );

    const reqBearerOnly = {
      signedCookies: {},
      cookies: {},
      headers: { authorization: 'Bearer firebase-jwt-token' },
    } as unknown as Pick<Request, 'signedCookies' | 'cookies' | 'headers'>;

    assert.equal(hasSessionCookieAttempt(reqBearerOnly), false);
    assert.equal(shouldAllowFirebaseBearerFallback(reqBearerOnly, false), true);
    assert.equal(shouldAllowFirebaseBearerFallback(reqBearerOnly, true), false);
  });

  test('enforces checkRevoked=true whenever Firebase Admin credentials are configured', async () => {
    const { resolveFirebaseCheckRevoked } = await import('../lib/firebase-admin.ts');
    assert.equal(resolveFirebaseCheckRevoked(true, false), true);
    assert.equal(resolveFirebaseCheckRevoked(true, true), true);
    assert.equal(resolveFirebaseCheckRevoked(false, false), false);
    assert.equal(resolveFirebaseCheckRevoked(false, true), false);
  });
});

describe('Priority 2 — Cloudflare Turnstile CAPTCHA & MongoDB TTL Policy', () => {
  test('reports config mismatch warnings when only one Turnstile key is configured', async () => {
    const { resolveTurnstileConfigWarnings } = await import('../services/config.ts');
    assert.deepEqual(resolveTurnstileConfigWarnings({}), []);
    assert.deepEqual(
      resolveTurnstileConfigWarnings({
        CAPTCHA_SECRET_KEY: 'secret_key',
        VITE_TURNSTILE_SITE_KEY: 'site_key',
      }),
      []
    );
    const missingSite = resolveTurnstileConfigWarnings({ CAPTCHA_SECRET_KEY: 'secret_key' });
    assert.equal(missingSite.length, 1);
    assert.match(missingSite[0], /VITE_TURNSTILE_SITE_KEY/);

    const missingSecret = resolveTurnstileConfigWarnings({ VITE_TURNSTILE_SITE_KEY: 'site_key' });
    assert.equal(missingSecret.length, 1);
    assert.match(missingSecret[0], /CAPTCHA_SECRET_KEY/);
  });

  test('verifies Turnstile tokens when configured and bypasses cleanly when unset', async () => {
    const { verifyCaptchaTokenIfConfigured } = await import('../services/config.ts');
    const prevSecret = process.env.CAPTCHA_SECRET_KEY;
    const prevFetch = globalThis.fetch;
    try {
      delete process.env.CAPTCHA_SECRET_KEY;
      const disabled = await verifyCaptchaTokenIfConfigured(undefined, '127.0.0.1');
      assert.deepEqual(disabled, { required: false, ok: true });

      process.env.CAPTCHA_SECRET_KEY = 'cf_test_secret';
      const missing = await verifyCaptchaTokenIfConfigured('   ', '127.0.0.1');
      assert.equal(missing.required, true);
      assert.equal(missing.ok, false);

      globalThis.fetch = async () =>
        new Response(JSON.stringify({ success: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      const rejected = await verifyCaptchaTokenIfConfigured('bad_token', '127.0.0.1');
      assert.equal(rejected.required, true);
      assert.equal(rejected.ok, false);

      globalThis.fetch = async () =>
        new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      const accepted = await verifyCaptchaTokenIfConfigured('good_token', '127.0.0.1');
      assert.deepEqual(accepted, { required: true, ok: true });

      globalThis.fetch = async () => {
        throw new Error('network down');
      };
      const offline = await verifyCaptchaTokenIfConfigured('good_token', '127.0.0.1');
      assert.equal(offline.required, true);
      assert.equal(offline.ok, false);
    } finally {
      globalThis.fetch = prevFetch;
      if (prevSecret === undefined) delete process.env.CAPTCHA_SECRET_KEY;
      else process.env.CAPTCHA_SECRET_KEY = prevSecret;
    }
  });

  test('computes BSON Date ttlExpireAt values respecting retention grace floors', async () => {
    const {
      DEFAULT_OTP_TTL_GRACE_MS,
      computeTtlExpireAtDate,
      getOtpTtlGraceMs,
    } = await import('../db/mongodb.ts');
    assert.equal(getOtpTtlGraceMs({}), DEFAULT_OTP_TTL_GRACE_MS);
    assert.equal(getOtpTtlGraceMs({ CLEANUP_OTP_EXPIRED_GRACE_MINUTES: '5' }), DEFAULT_OTP_TTL_GRACE_MS);
    assert.equal(getOtpTtlGraceMs({ CLEANUP_OTP_EXPIRED_GRACE_MINUTES: '45' }), 45 * 60 * 1000);

    const base = 1_700_000_000_000;
    const expireDate = computeTtlExpireAtDate(base, 60 * 60 * 1000);
    assert.ok(expireDate instanceof Date);
    assert.equal(expireDate.getTime(), base + 60 * 60 * 1000);
  });
});

describe('Priority 3 — Session, Email, Transport & Logout Hardening', () => {
  test('omits the 6-digit OTP code from email subject line while preserving it in body', async () => {
    const { buildOtpEmailContent } = await import('../services/config.ts');
    const content = buildOtpEmailContent({
      code: '739204',
      purpose: 'signin',
      ttlMinutes: 5,
    });
    assert.equal(content.subject, 'Your Barely Junk Verification Code');
    assert.doesNotMatch(content.subject, /739204/);
    assert.match(content.text, /739204/);
    assert.match(content.html, /739204/);
  });

  test('blocks plain http:// APP_URL in production unless ALLOW_INSECURE_HTTP_PROD=true', async () => {
    const { assertProductionTransportConfig } = await import('../services/config.ts');
    assert.doesNotThrow(() =>
      assertProductionTransportConfig({ NODE_ENV: 'development', APP_URL: 'http://localhost:3000' })
    );
    assert.doesNotThrow(() =>
      assertProductionTransportConfig({ NODE_ENV: 'production', APP_URL: 'https://barelyjunk.tech' })
    );
    assert.throws(
      () =>
        assertProductionTransportConfig({
          NODE_ENV: 'production',
          APP_URL: 'http://barelyjunk.tech',
        }),
      /APP_URL starts with http:\/\//
    );
    assert.doesNotThrow(() =>
      assertProductionTransportConfig({
        NODE_ENV: 'production',
        APP_URL: 'http://3.106.20.100',
        ALLOW_INSECURE_HTTP_PROD: 'true',
      })
    );
  });

  test('detects multi-IP OTP spray anomaly via async helper with safe fallback', async () => {
    const {
      recordOtpEmailIpAnomalyAsync,
      resetSecurityTrackingForTests,
    } = await import('../services/dbRateLimitAndLocks.ts');
    resetSecurityTrackingForTests();
    const prevMongo = process.env.MONGODB_URI;
    delete process.env.MONGODB_URI;
    try {
      const email = 'spray-target@example.com';
      const nowMs = Date.now();
      assert.equal((await recordOtpEmailIpAnomalyAsync({ email, ip: '1.1.1.1', nowMs })).suspicious, false);
      assert.equal((await recordOtpEmailIpAnomalyAsync({ email, ip: '2.2.2.2', nowMs })).suspicious, false);
      assert.equal((await recordOtpEmailIpAnomalyAsync({ email, ip: '3.3.3.3', nowMs })).suspicious, false);
      const fourth = await recordOtpEmailIpAnomalyAsync({ email, ip: '4.4.4.4', nowMs });
      assert.equal(fourth.suspicious, true);
      assert.equal(fourth.distinctIps, 4);
    } finally {
      if (prevMongo === undefined) delete process.env.MONGODB_URI;
      else process.env.MONGODB_URI = prevMongo;
      resetSecurityTrackingForTests();
    }
  });

  test('revokes all sessions for the authenticated user on POST /api/auth/logout-all', async () => {
    const http = await import('node:http');
    const express = (await import('express')).default;
    const cookieParser = (await import('cookie-parser')).default;
    const { createAuthRouter } = await import('../routes/authRoutes.ts');
    const revokedCalls: Array<{ userId: string; nowMs: number }> = [];
    const store: import('../routes/authRoutes.ts').AuthStore = {
      async findUserByEmail() { return null; },
      async getLatestActiveOtp() { return null; },
      async replaceActiveOtp() {},
      async markOtpUsed() {},
      async incrementOtpAttempts() { return { attempts: 1, lockedOut: false }; },
      async claimOtpAndSignInOrRegister() { throw new Error('unused'); },
      async completeOtpRegistration() { throw new Error('unused'); },
      async upsertGoogleUser() { throw new Error('unused'); },
      async revokeSessionById() {},
      async revokeSessionByTokenHash() {},
      async revokeAllSessionsForUser(userId, nowMs) {
        revokedCalls.push({ userId, nowMs });
        return 3;
      },
      async markSessionReauthenticated() {},
      async updateUserProfile() { throw new Error('unused'); },
    };

    const app = express();
    app.use(express.json());
    app.use(cookieParser('a1b2c3d4e5f60718293a4b5c6d7e8f901234567890abcdef'));
    const passThrough = (
      _req: Request,
      _res: import('express').Response,
      next: import('express').NextFunction
    ) => next();
    app.use(
      '/api/auth',
      createAuthRouter({
        store,
        otpRequestLimiter: passThrough,
        otpVerifyLimiter: passThrough,
        optionalAuthMiddleware: passThrough,
        requireAuthMiddleware: (req, _res, next) => {
          (req as import('../middleware/auth.ts').AuthRequest).auth = {
            user: {
              id: 'usr_target_42',
              uid: null,
              email: 'buyer@example.com',
              name: 'Buyer',
              phone: '',
              role: 'customer',
              providersJson: '["email-otp"]',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
            sessionId: 'ses_active',
            via: 'cookie',
          };
          next();
        },
      })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as import('node:net').AddressInfo;
    try {
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/auth/logout-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'usr_spoofed_attacker' }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { ok: boolean; revokedCount: number };
      assert.equal(body.ok, true);
      assert.equal(body.revokedCount, 3);
      assert.equal(revokedCalls.length, 1);
      assert.equal(revokedCalls[0].userId, 'usr_target_42');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  test('transmits Google ID token once via Authorization Bearer header (no duplicate body)', async () => {
    const { authenticateGoogleToken } = await import('../../../frontend/src/services/authService.ts');
    const prevFetch = globalThis.fetch;
    const hasOwnWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
    const prevWindow = (globalThis as { window?: unknown }).window;
    let capturedAuthHeader: string | null = null;
    let capturedBody: BodyInit | null | undefined;
    try {
      (globalThis as { window?: unknown }).window = {};
      globalThis.fetch = async (_input, init) => {
        const headers = new Headers(init?.headers);
        capturedAuthHeader = headers.get('authorization');
        capturedBody = init?.body;
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              id: 'usr_g1',
              name: 'Google Buyer',
              email: 'gbuyer@example.com',
              phone: '',
              role: 'customer',
              providers: ['google'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      };

      const token = 'firebase-test-id-token-1234567890';
      await authenticateGoogleToken(token);
      assert.equal(capturedAuthHeader, `Bearer ${token}`);
      assert.equal(capturedBody, undefined);
    } finally {
      globalThis.fetch = prevFetch;
      if (hasOwnWindow) (globalThis as { window?: unknown }).window = prevWindow;
      else delete (globalThis as { window?: unknown }).window;
    }
  });
});
