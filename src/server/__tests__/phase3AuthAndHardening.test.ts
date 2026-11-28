import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import type { Request } from 'express';
import { resolveFirebaseAdminCredentialConfig } from '../../lib/firebase-admin.ts';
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
});
