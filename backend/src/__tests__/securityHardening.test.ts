import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createApp } from '../../server.ts';
import {
  isVerifiedCapturedOnlinePayment,
  deriveRefundState,
} from '../../../shared/paymentMath.ts';
import { validateReviewInput } from '../../../shared/reviewLogic.ts';
import { isSafeProductImageValue, sanitizeSafeImageValue } from '../../../shared/imageValidation.ts';
import {
  getAdminIdleTimeoutMs,
  getAdminReauthWindowMs,
  getAdminSessionTtlMs,
  getCustomerIdleTimeoutMs,
  getCustomerSessionTtlMs,
  getOtpTtlMinutes,
  resolveTrustProxySetting,
  verifyCashfreeWebhookSignature,
} from '../services/config.ts';
import {
  acquireOperationLockWithStore,
  type OperationLockStore,
  recordOtpEmailIpAnomaly,
  resetSecurityTrackingForTests,
} from '../services/dbRateLimitAndLocks.ts';
import {
  type AuthRequest,
  canLinkGoogleUid,
  hasSessionCookieAttempt,
  isAdminReauthFresh,
  isSessionIdleExpired,
  requireAdmin,
  requireRecentAdminAuth,
  shouldAllowFirebaseBearerFallback,
} from '../middleware/auth.ts';
import {
  cancelAdminOrderWithGuard,
  createAdminProductSchema,
  escapeRegexPattern,
  patchProductSchema,
} from '../routes/adminRoutes.ts';
import {
  createAuthRouter,
  issuePendingOtpRegistrationToken,
  verifyPendingOtpRegistrationToken,
} from '../routes/authRoutes.ts';
import {
  cashfreeWebhookHandler,
  processCashfreeWebhook,
  type WebhookPaymentRecord,
  type WebhookTxStore,
} from '../routes/orderRoutes.ts';
import { createInMemoryAuthStore } from './authFlow.test.ts';

const ORIGINAL_ENV = { ...process.env };

afterEach(() => {
  resetSecurityTrackingForTests();
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) {
      delete process.env[key];
    }
  }
  for (const [key, val] of Object.entries(ORIGINAL_ENV)) {
    process.env[key] = val;
  }
});

async function withExpressServer(
  app: express.Express,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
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

describe('Enterprise Security Hardening Verification Suite', () => {
  it('1. Prevents email enumeration across /otp/request for existing vs unknown accounts', async () => {
    const { store, otpsById } = createInMemoryAuthStore();
    const sentOtps: Array<{ to: string; code: string; purpose: string }> = [];

    const app = express();
    app.use(express.json());
    app.use(
      '/api/auth',
      createAuthRouter({
        store,
        getAdminEmails: () => new Set(['admin@barelyjunk.in']),
        issueUserSession: async (_res, userId) => ({
          sessionId: `ses_${userId}`,
          expiresAt: Date.now() + 60_000,
        }),
        sendOtpEmail: async ({ to, code, purpose }) => {
          sentOtps.push({ to, code, purpose });
          return { deliveredVia: 'smtp' };
        },
      })
    );

    await withExpressServer(app, async (baseUrl) => {
      await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'existing@example.com',
          username: 'Existing User',
          mode: 'signup',
        }),
      });
      const seedVerifyRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'existing@example.com',
          otp: sentOtps[0].code,
        }),
      });
      assert.equal(seedVerifyRes.status, 200);
      for (const row of otpsById.values()) row.createdAt = Date.now() - 120_000;

      const resExisting = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'existing@example.com', mode: 'signin' }),
      });
      const jsonExisting = (await resExisting.json()) as Record<string, unknown>;

      const resUnknown = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'unknown@example.com', mode: 'signin' }),
      });
      const jsonUnknown = (await resUnknown.json()) as Record<string, unknown>;

      assert.equal(resExisting.status, 200);
      assert.equal(resUnknown.status, 200);
      assert.deepEqual(Object.keys(jsonExisting).sort(), Object.keys(jsonUnknown).sort());
      assert.equal('needsRegistration' in jsonUnknown, false);
      assert.equal('returningName' in jsonExisting, false);
      assert.equal('isReturningUser' in jsonExisting, false);
    });
  });

  it('2. Enforces OTP 5-minute TTL, single-use replay prevention, 5-attempt lockout, 60s cooldown, and hourly account lockout', async () => {
    assert.equal(getOtpTtlMinutes(), 5);

    const { store, otpsById } = createInMemoryAuthStore();
    let nowMs = 1_700_000_000_000;
    const sentOtps: Array<{ to: string; code: string }> = [];

    const app = express();
    app.use(express.json());
    app.use(
      '/api/auth',
      createAuthRouter({
        store,
        now: () => nowMs,
        otpRequestLimiter: (_req, _res, next) => next(),
        otpVerifyLimiter: (_req, _res, next) => next(),
        issueUserSession: async (_res, userId) => ({
          sessionId: `ses_${userId}`,
          expiresAt: Date.now() + 60_000,
        }),
        sendOtpEmail: async ({ to, code }) => {
          sentOtps.push({ to, code });
          return { deliveredVia: 'smtp' };
        },
      })
    );

    await withExpressServer(app, async (baseUrl) => {
      const req1 = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'lockout@example.com',
          username: 'Test Customer',
          mode: 'signup',
        }),
      });
      assert.equal(req1.status, 200);

      nowMs += 15_000;
      const cooldownRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'lockout@example.com',
          username: 'Test Customer',
          mode: 'signup',
        }),
      });
      assert.equal(cooldownRes.status, 429);
      const cooldownJson = (await cooldownRes.json()) as { code: string };
      assert.equal(cooldownJson.code, 'OTP_COOLDOWN');

      nowMs += 5 * 60 * 1000;
      const expiredRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'lockout@example.com',
          otp: sentOtps[0].code,
        }),
      });
      assert.equal(expiredRes.status, 400);
      assert.equal(((await expiredRes.json()) as { code: string }).code, 'OTP_EXPIRED');

      nowMs += 16 * 60 * 1000;
      const otp2Req = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'lockout@example.com',
          mode: 'signin',
        }),
      });
      assert.equal(otp2Req.status, 200);
      for (let i = 0; i < 5; i++) {
        const badRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'lockout@example.com', otp: '000000' }),
        });
        assert.equal(badRes.status, 400);
      }
      const burnedRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'lockout@example.com', otp: sentOtps[1].code }),
      });
      assert.equal(burnedRes.status, 400);

      nowMs += 16 * 60 * 1000;
      const otp3Req = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'lockout@example.com',
          mode: 'signin',
        }),
      });
      assert.equal(otp3Req.status, 200);
      for (let i = 0; i < 5; i++) {
        await fetch(`${baseUrl}/api/auth/otp/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'lockout@example.com', otp: '111111' }),
        });
      }
      const acctLockedRes = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'lockout@example.com', otp: sentOtps[2].code }),
      });
      assert.equal(acctLockedRes.status, 429);
      assert.equal(((await acctLockedRes.json()) as { code: string }).code, 'OTP_ACCOUNT_LOCKED');

      nowMs += 2 * 60 * 60 * 1000;
      const freshReq = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'replay@example.com',
          username: 'Replay User',
          mode: 'signup',
        }),
      });
      assert.equal(freshReq.status, 200);
      const validOtp = sentOtps[sentOtps.length - 1].code;
      const okVerify = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'replay@example.com', otp: validOtp }),
      });
      assert.equal(okVerify.status, 200);
      const replayVerify = await fetch(`${baseUrl}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'replay@example.com', otp: validOtp }),
      });
      assert.equal(replayVerify.status, 400);
      assert.ok(otpsById.size >= 4);
    });
  });

  it('3. Enforces per-email, per-signup-IP, multi-IP bot anomaly, and global API rate limits', async () => {
    const { store, otpsById } = createInMemoryAuthStore();

    const app = express();
    app.use(express.json());
    app.use(
      '/api/auth',
      createAuthRouter({
        store,
        sendOtpEmail: async () => ({ deliveredVia: 'smtp' }),
      })
    );

    await withExpressServer(app, async (baseUrl) => {
      for (let i = 1; i <= 3; i++) {
        const res = await fetch(`${baseUrl}/api/auth/otp/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: `signup${i}@example.com`,
            username: `User ${i}`,
            mode: 'signup',
          }),
        });
        assert.equal(res.status, 200);
      }
      const fourthSignup = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'signup4@example.com',
          username: 'User 4',
          mode: 'signup',
        }),
      });
      assert.equal(fourthSignup.status, 429);
      assert.ok(fourthSignup.headers.get('retry-after'));

      for (const row of otpsById.values()) row.createdAt = Date.now() - 120_000;
      for (let i = 1; i <= 3; i++) {
        const res = await fetch(`${baseUrl}/api/auth/otp/request`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'ratelimit-target@example.com', mode: 'signin' }),
        });
        assert.equal(res.status, 200);
        for (const row of otpsById.values()) row.createdAt = Date.now() - 120_000;
      }
      const fourthEmail = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'ratelimit-target@example.com', mode: 'signin' }),
      });
      assert.equal(fourthEmail.status, 429);
    });

    assert.equal(recordOtpEmailIpAnomaly({ email: 'victim@example.com', ip: '1.1.1.1' }).suspicious, false);
    assert.equal(recordOtpEmailIpAnomaly({ email: 'victim@example.com', ip: '2.2.2.2' }).suspicious, false);
    assert.equal(recordOtpEmailIpAnomaly({ email: 'victim@example.com', ip: '3.3.3.3' }).suspicious, false);
    const fourthIp = recordOtpEmailIpAnomaly({ email: 'victim@example.com', ip: '4.4.4.4' });
    assert.equal(fourthIp.suspicious, true);
    assert.equal(fourthIp.distinctIps, 4);
  });

  it('4. Enforces CSRF origin/Referer/Sec-Fetch-Site/X-Requested-With protections and exempts Cashfree webhooks', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SESSION_SECRET = 'a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0';
    process.env.APP_URL = 'https://barelyjunk.in';
    process.env.CASHFREE_WEBHOOK_SECRET = 'cf_whsec_test_1234567890';
    delete process.env.MONGODB_URI;

    const app = createApp({ enableStaticHtmlFallback: false });
    await withExpressServer(app, async (baseUrl) => {
      const badOrigin = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Origin: 'https://evil-phishing.example',
          'Content-Type': 'application/json',
        },
      });
      assert.equal(badOrigin.status, 403);

      const badReferer = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Referer: 'https://evil-phishing.example/attack.html',
          'Content-Type': 'application/json',
        },
      });
      assert.equal(badReferer.status, 403);
      assert.equal(((await badReferer.json()) as { code: string }).code, 'CSRF_ORIGIN_FORBIDDEN');

      const crossSite = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          'Sec-Fetch-Site': 'cross-site',
          'Content-Type': 'application/json',
        },
      });
      assert.equal(crossSite.status, 403);
      assert.equal(((await crossSite.json()) as { code: string }).code, 'CSRF_CROSS_SITE_FORBIDDEN');

      const missingHeader = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Origin: 'https://barelyjunk.in',
          Cookie: 'bj_session=some_signed_cookie_value',
          'Content-Type': 'application/json',
        },
      });
      assert.equal(missingHeader.status, 403);
      assert.equal(((await missingHeader.json()) as { code: string }).code, 'CSRF_HEADER_REQUIRED');

      const withHeader = await fetch(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Origin: 'https://barelyjunk.in',
          Cookie: 'bj_session=some_signed_cookie_value',
          'X-Requested-With': 'fetch',
          'Content-Type': 'application/json',
        },
      });
      assert.equal(withHeader.status, 503);

      const webhookRes = await fetch(`${baseUrl}/api/webhooks/cashfree`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': '1764583200',
          'x-webhook-signature': 'tampered_sig',
        },
        body: JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' }),
      });
      assert.equal(webhookRes.status, 401);
      assert.equal(
        ((await webhookRes.json()) as { code: string }).code,
        'INVALID_WEBHOOK_SIGNATURE'
      );
    });
  });

  it('5. Blocks prototype pollution payloads, malformed JSON (400), oversized bodies (413), and sets security headers', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SESSION_SECRET = 'a9b8c7d6e5f4a3b2c1d0e9f8a7b6c5d4e3f2a1b0';
    delete process.env.MONGODB_URI;

    const app = createApp({ enableStaticHtmlFallback: false });
    await withExpressServer(app, async (baseUrl) => {
      const protoRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"email":"test@example.com","__proto__":{"isAdmin":true}}',
      });
      assert.equal(protoRes.status, 400);
      assert.equal(((await protoRes.json()) as { code: string }).code, 'VALIDATION_ERROR');
      assert.equal(({} as Record<string, unknown>).isAdmin, undefined);

      const ctorRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"email":"test@example.com","constructor":{"prototype":{"pwned":true}}}',
      });
      assert.equal(ctorRes.status, 400);

      const badJsonRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"email":',
      });
      assert.equal(badJsonRes.status, 400);
      assert.equal(((await badJsonRes.json()) as { code: string }).code, 'INVALID_JSON');

      const hugeBody = JSON.stringify({ email: 'a@b.com', pad: 'x'.repeat(1_200_000) });
      const hugeRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: hugeBody,
      });
      assert.equal(hugeRes.status, 413);
      assert.equal(((await hugeRes.json()) as { code: string }).code, 'PAYLOAD_TOO_LARGE');

      const healthRes = await fetch(`${baseUrl}/healthz`);
      assert.equal(healthRes.status, 200);
      assert.ok(healthRes.headers.get('permissions-policy'));
      assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.match(healthRes.headers.get('strict-transport-security') || '', /max-age=31536000/);
    });

    assert.equal(resolveTrustProxySetting(undefined), 'loopback');
    assert.equal(resolveTrustProxySetting('false'), false);
    assert.equal(resolveTrustProxySetting('1'), 1);
  });

  it('6. Rejects unsafe image/SSRF URLs, strips XSS in reviews, escapes MongoDB regex metacharacters, and guards Google UID linking', async () => {
    assert.equal(isSafeProductImageValue('brand-makhana-bowl'), true);
    assert.equal(isSafeProductImageValue('/assets/products/peri-peri.jpg'), true);
    assert.equal(isSafeProductImageValue('https://cdn.barelyjunk.in/snacks.webp'), true);
    assert.equal(isSafeProductImageValue('javascript:alert(1)'), false);
    assert.equal(isSafeProductImageValue('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isSafeProductImageValue('data:image/svg+xml;base64,PHN2Zz4='), false);
    assert.equal(isSafeProductImageValue('http://169.254.169.254/latest/meta-data/'), false);
    assert.equal(isSafeProductImageValue('https://127.0.0.1/internal'), false);
    assert.equal(isSafeProductImageValue('https://10.0.0.12/admin'), false);

    const resolved = sanitizeSafeImageValue('javascript:alert(1)', '/assets/fallback.webp');
    assert.equal(resolved, '/assets/fallback.webp');
    assert.equal(resolved.startsWith('javascript:'), false);

    const badProd = createAdminProductSchema.safeParse({
      name: 'Test Snack',
      shortName: 'Snack',
      category: 'Makhana',
      shortDescription: 'Healthy snack description',
      fullDescription: 'Detailed healthy snack description',
      ingredients: 'Makhana, Spices',
      image: 'javascript:alert(1)',
      variants: {
        '50g': { price: 99, mrp: 120, stockCount: 10, isAvailable: true },
        '100g': { price: 179, mrp: 200, stockCount: 10, isAvailable: true },
        '200g': { price: 299, mrp: 340, stockCount: 10, isAvailable: true },
      },
    });
    assert.equal(badProd.success, false);

    const badPatch = patchProductSchema.safeParse({
      gallery: ['https://169.254.169.254/latest/meta-data/'],
    });
    assert.equal(badPatch.success, false);

    // MongoDB ReDoS-safe regex escaping
    assert.equal(escapeRegexPattern('a.*+?^${}()|[]\\b'), 'a\\.\\*\\+\\?\\^\\$\\{\\}\\(\\)\\|\\[\\]\\\\b');

    const reviewValidation = validateReviewInput({ rating: 5 });
    assert.equal(reviewValidation.valid, true);
    assert.equal(reviewValidation.sanitized?.rating, 5);
    assert.equal(validateReviewInput({ rating: 0 }).valid, false);
    assert.equal(validateReviewInput({ rating: 6 }).valid, false);
    assert.equal(validateReviewInput({ rating: 4.5 }).valid, false);

    assert.equal(canLinkGoogleUid(null, 'uid_new'), true);
    assert.equal(canLinkGoogleUid('uid_owner', 'uid_owner'), true);
    assert.equal(canLinkGoogleUid('uid_owner', 'uid_attacker'), false);

    const { store } = createInMemoryAuthStore();
    const sentOtps: Array<{ to: string; code: string }> = [];
    const app = express();
    app.use(express.json());
    app.use(
      '/api/auth',
      createAuthRouter({
        store,
        sendOtpEmail: async ({ to, code }) => {
          sentOtps.push({ to, code });
          return { deliveredVia: 'smtp' };
        },
        verifyFirebaseIdToken: async (token) => {
          if (token === 'owner-token-valid-len-12345') {
            return { uid: 'uid_owner', email: 'victim@example.com', email_verified: true };
          }
          return { uid: 'uid_attacker', email: 'victim@example.com', email_verified: true };
        },
        issueUserSession: async (_res, userId) => ({
          sessionId: `ses_${userId}`,
          expiresAt: Date.now() + 60_000,
        }),
      })
    );
    await withExpressServer(app, async (baseUrl) => {
      const ownerLogin = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'owner-token-valid-len-12345' }),
      });
      assert.equal(ownerLogin.status, 200);

      const hijackLogin = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: 'attacker-token-valid-len-12345' }),
      });
      assert.equal(hijackLogin.status, 409);
      assert.equal(((await hijackLogin.json()) as { code: string }).code, 'ACCOUNT_UID_CONFLICT');
    });
  });

  it('7. Enforces per-role idle timeouts, admin step-up re-auth middleware, and registrationToken integrity', async () => {
    const nowMs = 1_700_000_000_000;
    assert.ok(getAdminSessionTtlMs() < getCustomerSessionTtlMs());
    assert.ok(getAdminIdleTimeoutMs() < getCustomerIdleTimeoutMs());

    assert.equal(isSessionIdleExpired(nowMs - 31 * 60 * 1000, 'admin', nowMs), true);
    assert.equal(isSessionIdleExpired(nowMs - 31 * 60 * 1000, 'customer', nowMs), false);
    assert.equal(isSessionIdleExpired(nowMs - 10 * 60 * 1000, 'admin', nowMs), false);

    assert.equal(isAdminReauthFresh(nowMs - getAdminReauthWindowMs() - 1000, nowMs), false);
    assert.equal(isAdminReauthFresh(nowMs - 5 * 60 * 1000, nowMs), true);

    const forgedCookieReq = {
      signedCookies: {},
      cookies: {},
      headers: {
        cookie: 'bj_session=tampered',
        authorization: 'Bearer valid_token',
      },
    } as unknown as Pick<Request, 'signedCookies' | 'cookies' | 'headers'>;
    assert.equal(hasSessionCookieAttempt(forgedCookieReq), true);
    assert.equal(shouldAllowFirebaseBearerFallback(forgedCookieReq, false), false);

    process.env.ADMIN_EMAILS = 'founder@barelyjunk.in';
    const makeRes = () => {
      let status = 200;
      let body: unknown;
      const res = {
        status(code: number) {
          status = code;
          return res;
        },
        json(payload: unknown) {
          body = payload;
          return res;
        },
      };
      return { res: res as unknown as Response, getStatus: () => status, getBody: () => body };
    };

    const staleAdminReq = {
      headers: {},
      auth: {
        via: 'cookie',
        sessionId: 'ses_admin_1',
        reauthAt: Date.now() - 2 * 60 * 60 * 1000,
        user: {
          id: 'usr_admin',
          uid: null,
          email: 'founder@barelyjunk.in',
          name: 'Founder',
          phone: '',
          role: 'admin',
          providersJson: '["email-otp"]',
          createdAt: '2026-11-17T00:00:00.000Z',
          updatedAt: '2026-11-17T00:00:00.000Z',
        },
      },
    } as unknown as AuthRequest;

    const staleRes = makeRes();
    let passed = false;
    requireRecentAdminAuth(staleAdminReq, staleRes.res, (() => {
      passed = true;
    }) as NextFunction);
    assert.equal(passed, false);
    assert.equal(staleRes.getStatus(), 403);
    assert.equal((staleRes.getBody() as { code: string }).code, 'ADMIN_REAUTH_REQUIRED');

    const customerReq = {
      headers: {},
      auth: {
        via: 'cookie',
        user: { ...staleAdminReq.auth!.user, email: 'user@example.com', role: 'customer' },
      },
    } as unknown as AuthRequest;
    const customerRes = makeRes();
    requireAdmin(customerReq, customerRes.res, (() => {}) as NextFunction);
    assert.equal(customerRes.getStatus(), 403);

    const { store, reauthenticatedSessions } = createInMemoryAuthStore();
    const sentOtps: Array<{ to: string; code: string }> = [];
    const authApp = express();
    authApp.use(express.json());
    authApp.use((req, _res, next) => {
      (req as AuthRequest).auth = staleAdminReq.auth;
      next();
    });
    authApp.use(
      '/api/auth',
      createAuthRouter({
        store,
        requireAuthMiddleware: (_req, _res, next) => next(),
        getAdminEmails: () => new Set(['founder@barelyjunk.in']),
        sendOtpEmail: async ({ to, code }) => {
          sentOtps.push({ to, code });
          return { deliveredVia: 'smtp' };
        },
      })
    );
    await withExpressServer(authApp, async (baseUrl) => {
      await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'founder@barelyjunk.in', mode: 'signin' }),
      });
      const stepUpRes = await fetch(`${baseUrl}/api/auth/admin/step-up`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ method: 'otp', otp: sentOtps[0].code }),
      });
      assert.equal(stepUpRes.status, 200);
      assert.ok(reauthenticatedSessions.has('ses_admin_1'));
    });

    const regToken = issuePendingOtpRegistrationToken(
      { email: 'a@b.com', otpId: 'otp_1' },
      1_000_000
    );
    assert.ok(verifyPendingOtpRegistrationToken(regToken, 1_005_000));
    assert.equal(verifyPendingOtpRegistrationToken(`${regToken}x`, 1_005_000), null);
    assert.equal(verifyPendingOtpRegistrationToken(regToken, 2_000_000), null);
  });

  it('8. Protects payment verification, webhooks (signature & replay), refund balances, and concurrent locks', async () => {
    assert.equal(
      verifyCashfreeWebhookSignature({
        rawBody: '{"type":"PAYMENT_SUCCESS_WEBHOOK"}',
        timestamp: '1764583200',
        signature: 'deadbeef',
        secret: 'cf_secret_123',
      }),
      false
    );
    assert.equal(
      isVerifiedCapturedOnlinePayment({
        verified: true,
        captured: false,
        gatewayStatus: 'PENDING',
        paymentStatus: 'Pending',
      }),
      false
    );

    process.env.CASHFREE_WEBHOOK_SECRET = 'cf_whsec_prod_test_123';
    const whApp = express();
    whApp.post(
      '/api/webhooks/cashfree',
      express.raw({ type: 'application/json' }),
      cashfreeWebhookHandler
    );
    await withExpressServer(whApp, async (baseUrl) => {
      const badSigRes = await fetch(`${baseUrl}/api/webhooks/cashfree`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': '1764583200',
          'x-webhook-signature': 'invalid',
        },
        body: JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' }),
      });
      assert.equal(badSigRes.status, 401);
    });

    const claimedEvents = new Set<string>();
    const paymentRow: WebhookPaymentRecord = {
      id: 'pay_1',
      orderId: 'BJ-2026-9999',
      paymentGateway: 'cashfree',
      cashfreeOrderId: 'cf_order_1',
      cfOrderId: '100999',
      cashfreePaymentId: '50112233',
      gatewayStatus: 'SUCCESS',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Paid',
      paymentChannel: 'upi',
      amountPaise: 50000,
      currency: 'INR',
      refundStatus: 'None',
      refundType: 'None',
      refundedAmountPaise: 0,
      lastRefundId: null,
      lastWebhookEventId: null,
      lastEventCreatedAt: Math.floor(Date.parse('2026-11-29T00:00:00.000Z') / 1000),
      verifiedAt: '2026-11-29T00:00:00.000Z',
      createdAt: '2026-11-29T00:00:00.000Z',
      updatedAt: '2026-11-29T00:00:00.000Z',
    };
    const whStore: WebhookTxStore = {
      async hasWebhookEvent(eventId) {
        return claimedEvents.has(eventId);
      },
      async claimWebhookEvent(record) {
        if (claimedEvents.has(record.eventId)) return false;
        claimedEvents.add(record.eventId);
        return true;
      },
      async findTargetPayment() {
        return paymentRow;
      },
      async updatePayment(_id, patch) {
        Object.assign(paymentRow, patch);
      },
      async updateOrderPaymentStatus() {},
      async restoreOrderInventory() {},
    };

    const firstRefund = await processCashfreeWebhook(whStore, {
      eventIdHeader: 'evt_refund_1',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-11-29T00:10:00.000Z',
        data: {
          refund: {
            refund_id: 'bj_rfnd_1',
            cf_payment_id: '50112233',
            order_id: 'cf_order_1',
            refund_amount: 200,
            refund_status: 'SUCCESS',
          },
        },
      },
    });
    assert.equal(firstRefund.duplicate, false);
    assert.equal(paymentRow.refundedAmountPaise, 20000);
    assert.equal(paymentRow.paymentStatus, 'Partially Refunded');

    const replayRefund = await processCashfreeWebhook(whStore, {
      eventIdHeader: 'evt_refund_1',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-11-29T00:10:00.000Z',
        data: {
          refund: {
            refund_id: 'bj_rfnd_1',
            cf_payment_id: '50112233',
            order_id: 'cf_order_1',
            refund_amount: 200,
            refund_status: 'SUCCESS',
          },
        },
      },
    });
    assert.equal(replayRefund.duplicate, true);
    assert.equal(paymentRow.refundedAmountPaise, 20000);

    const locks = new Map<string, string>();
    const lockStore: OperationLockStore = {
      async tryClaimLock({ lockKey, ownerId }) {
        if (locks.has(lockKey)) return false;
        locks.set(lockKey, ownerId);
        return true;
      },
      async releaseLock({ lockKey, ownerId }) {
        if (locks.get(lockKey) === ownerId) locks.delete(lockKey);
      },
    };
    const l1 = await acquireOperationLockWithStore(lockStore, 'order_mutation:BJ-1');
    const l2 = await acquireOperationLockWithStore(lockStore, 'order_mutation:BJ-1');
    assert.equal(l1.acquired, true);
    assert.equal(l2.acquired, false);

    const capped = deriveRefundState(50000, 90000, false);
    assert.equal(capped.refundedAmount, 50000);
    assert.equal(capped.paymentStatus, 'Refunded');

    let gatewayCalled = false;
    await assert.rejects(
      () =>
        cancelAdminOrderWithGuard(
          {
            async getOrder() {
              return {
                id: 'BJ-1',
                status: 'Order Placed',
                inventoryStatus: 'reserved',
                stockShortageJson: null,
                paymentMethod: 'Online Payment',
                paymentStatus: 'Pending',
              };
            },
            async getPayment() {
              return {
                id: 'pay_x',
                orderId: 'BJ-1',
                paymentGateway: 'cashfree',
                cashfreeOrderId: 'cf_ord_x',
                cashfreePaymentId: null,
                gatewayStatus: 'PENDING',
                paymentStatus: 'Pending',
                amountPaise: 10000,
                refundedAmountPaise: 0,
              };
            },
            async issueGatewayRefund() {
              gatewayCalled = true;
              return { refundId: 'rfnd_bad' };
            },
            async applyCancellationTx() {
              return { restoredUnits: 1, inventoryTransition: 'released' };
            },
          },
          {
            orderId: 'BJ-1',
            reason: 'Customer cancelled',
            refundRemaining: true,
            liveGatewayConfigured: true,
            isProduction: true,
          }
        ),
      { code: 'PAYMENT_PENDING_CONFIRMATION' }
    );
    assert.equal(gatewayCalled, false);
  });
});
