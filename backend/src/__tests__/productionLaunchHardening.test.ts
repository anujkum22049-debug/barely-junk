import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createApp } from '../../server.ts';
import { SESSION_COOKIE_NAME } from '../middleware/auth.ts';
import { createAuthRouter, type AuthStore } from '../routes/authRoutes.ts';
import { createOrderRouter } from '../routes/orderRoutes.ts';
import { getCashfreeServerConfig, getSessionSecret } from '../services/config.ts';

function signCookieValue(val: string, secret: string): string {
  const mac = crypto
    .createHmac('sha256', secret)
    .update(val)
    .digest('base64')
    .replace(/=+$/, '');
  return `s:${val}.${mac}`;
}

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '../../..');
const TEST_PROD_SECRET = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';

const ORIGINAL_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  APP_URL: process.env.APP_URL,
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  MONGODB_URI: process.env.MONGODB_URI,
  SESSION_SECRET: process.env.SESSION_SECRET,
  CASHFREE_APP_ID: process.env.CASHFREE_APP_ID,
  CASHFREE_SECRET_KEY: process.env.CASHFREE_SECRET_KEY,
  CASHFREE_WEBHOOK_SECRET: process.env.CASHFREE_WEBHOOK_SECRET,
  CASHFREE_ENV: process.env.CASHFREE_ENV,
  SMTP_HOST: process.env.SMTP_HOST,
  SMTP_USER: process.env.SMTP_USER,
  SMTP_PASS: process.env.SMTP_PASS,
  SERVE_FRONTEND: process.env.SERVE_FRONTEND,
};

afterEach(() => {
  for (const [key, val] of Object.entries(ORIGINAL_ENV)) {
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
});

async function withProdApp(fn: (baseUrl: string, port: number) => Promise<void>): Promise<void> {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`, port);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

function rawHttpGet(
  port: number,
  reqPath: string,
  headers: Record<string, string>
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'GET',
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

describe('Official Production Launch Hardening & Deployment Config', () => {
  it('enforces strong SESSION_SECRET, removes test-checkout, and blocks OTP dev previews in production', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.SESSION_SECRET;
    assert.throws(() => getSessionSecret(), /SESSION_SECRET is missing or insecure/i);

    process.env.SESSION_SECRET = TEST_PROD_SECRET;
    assert.equal(getSessionSecret(), TEST_PROD_SECRET);

    delete process.env.SMTP_HOST;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;

    const mockAuthStore: Pick<
      AuthStore,
      'getLatestActiveOtp' | 'findUserByEmail' | 'replaceActiveOtp'
    > = {
      async getLatestActiveOtp() {
        return null;
      },
      async findUserByEmail() {
        return null;
      },
      async replaceActiveOtp() {
        // no-op
      },
    };

    const expressMod = (await import('express')).default;
    const authApp = expressMod();
    authApp.use(expressMod.json());
    authApp.use(
      '/api/auth',
      createAuthRouter({
        store: mockAuthStore as AuthStore,
      })
    );

    await new Promise<void>((resolve, reject) => {
      const server = http.createServer(authApp);
      server.listen(0, '127.0.0.1', async () => {
        try {
          const { port } = server.address() as AddressInfo;
          const otpRes = await fetch(`http://127.0.0.1:${port}/api/auth/otp/request`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'launch-check@barelyjunk.tech', mode: 'signin' }),
          });
          assert.equal(otpRes.status, 424);
          const otpJson = (await otpRes.json()) as { code: string; devOtpPreview?: string };
          assert.equal(otpJson.code, 'SMTP_NOT_CONFIGURED');
          assert.equal(otpJson.devOtpPreview, undefined);
          resolve();
        } catch (err) {
          reject(err);
        } finally {
          server.close();
        }
      });
    });

    // Even if custom mailer returned a previewCode, production never returns devOtpPreview
    const guardedAuthApp = expressMod();
    guardedAuthApp.use(expressMod.json());
    guardedAuthApp.use(
      '/api/auth',
      createAuthRouter({
        store: mockAuthStore as AuthStore,
        sendOtpEmail: async () => ({
          deliveredVia: 'dev-preview',
          previewCode: '123456',
        }),
      })
    );
    await new Promise<void>((resolve, reject) => {
      const server = http.createServer(guardedAuthApp);
      server.listen(0, '127.0.0.1', async () => {
        try {
          const { port } = server.address() as AddressInfo;
          const otpRes = await fetch(`http://127.0.0.1:${port}/api/auth/otp/request`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'launch-guard@barelyjunk.tech', mode: 'signin' }),
          });
          assert.equal(otpRes.status, 200);
          const otpJson = (await otpRes.json()) as {
            deliveredVia: string;
            devOtpPreview?: string;
          };
          assert.equal(otpJson.deliveredVia, 'smtp');
          assert.equal(otpJson.devOtpPreview, undefined);
          resolve();
        } catch (err) {
          reject(err);
        } finally {
          server.close();
        }
      });
    });

    const orderApp = expressMod();
    orderApp.use(expressMod.json());
    orderApp.use(
      '/api',
      createOrderRouter({
        requireAuthMiddleware: ((req, _res, next) => {
          (req as unknown as { auth?: unknown }).auth = {
            via: 'cookie',
            user: {
              id: 'usr_prod_guard',
              name: 'Prod Guard',
              email: 'guard@barelyjunk.tech',
              phone: '9999999999',
              role: 'customer',
              providers: ['email'],
            },
          };
          next();
        }) as import('express').RequestHandler,
        rateLimitMiddleware: ((_req, _res, next) => next()) as import('express').RequestHandler,
      })
    );

    await new Promise<void>((resolve, reject) => {
      const server = http.createServer(orderApp);
      server.listen(0, '127.0.0.1', async () => {
        try {
          const { port } = server.address() as AddressInfo;
          const res = await fetch(`http://127.0.0.1:${port}/api/orders/test-checkout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          });
          assert.equal(res.status, 404);
          resolve();
        } catch (err) {
          reject(err);
        } finally {
          server.close();
        }
      });
    });
  });

  it('blocks dev/source paths and extensionless invalid /assets/* paths with 404 + no-store in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SESSION_SECRET = TEST_PROD_SECRET;
    process.env.APP_URL = 'https://barelyjunk.tech';
    delete process.env.MONGODB_URI;

    await withProdApp(async (baseUrl) => {
      const blockedPaths = [
        '/src/main.tsx',
        '/@vite/client',
        '/@react-refresh',
        '/assets/invalid-product',
        '/assets/missing-bundle-xyz.js',
        '/node_modules/react/index.js',
        '/.env',
      ];

      for (const p of blockedPaths) {
        const res = await fetch(`${baseUrl}${p}`);
        assert.equal(res.status, 404, `Expected 404 for ${p}`);
        assert.equal(res.headers.get('cache-control'), 'no-store', `Expected no-store on ${p}`);
      }
    });
  });

  it('enforces canonical barelyjunk.tech redirect, SEO URLs, CORS, non-duplicate security headers, and hides serverVersion on /api/health', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SESSION_SECRET = TEST_PROD_SECRET;
    process.env.APP_URL = 'https://barelyjunk.tech';
    process.env.ALLOWED_ORIGINS = 'https://barelyjunk.tech,https://www.barelyjunk.tech';
    delete process.env.MONGODB_URI;

    await withProdApp(async (baseUrl, port) => {
      // Unauthenticated health checks must not expose serverVersion
      const healthRes = await fetch(`${baseUrl}/api/health`);
      const healthBody = (await healthRes.json()) as Record<string, unknown>;
      assert.equal('serverVersion' in healthBody, false);
      assert.equal(healthRes.headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.equal(healthRes.headers.get('cache-control'), 'no-store');

      // Security headers emitted once cleanly
      assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.equal(healthRes.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
      assert.match(healthRes.headers.get('strict-transport-security') || '', /max-age=31536000/);

      // www.barelyjunk.tech -> 301 redirect to https://barelyjunk.tech preserving path & query
      const wwwRedirectRes = await rawHttpGet(port, '/shop?category=Makhana', {
        Host: 'www.barelyjunk.tech',
      });
      assert.equal(wwwRedirectRes.status, 301);
      assert.equal(
        wwwRedirectRes.headers.location,
        'https://barelyjunk.tech/shop?category=Makhana'
      );

      // HTML carries no-store Cache-Control & canonical URL
      const homeRes = await rawHttpGet(port, '/', {
        Host: 'barelyjunk.tech',
      });
      assert.equal(homeRes.status, 200);
      assert.equal(homeRes.headers['cache-control'], 'no-cache, no-store, must-revalidate');
      assert.match(homeRes.body, /<link rel="canonical" href="https:\/\/barelyjunk\.tech\/" \/>/);

      // robots.txt & sitemap.xml use barelyjunk.tech
      const robotsText = await (await fetch(`${baseUrl}/robots.txt`)).text();
      assert.match(robotsText, /Sitemap: https:\/\/barelyjunk\.tech\/sitemap\.xml/);
      const sitemapXml = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
      assert.match(sitemapXml, /<loc>https:\/\/barelyjunk\.tech\/<\/loc>/);

      // CORS allowlist & rejection
      const allowedCors = await fetch(`${baseUrl}/api/status`, {
        headers: { Origin: 'https://barelyjunk.tech' },
      });
      assert.equal(allowedCors.status, 200);
      assert.equal(allowedCors.headers.get('access-control-allow-origin'), 'https://barelyjunk.tech');

      const blockedCors = await fetch(`${baseUrl}/api/status`, {
        headers: { Origin: 'https://attacker.example.com' },
      });
      assert.equal(blockedCors.status, 403);
    });
  });

  it('requires X-Requested-With on signed-in POST /api/store/visit and succeeds when provided without DB', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SESSION_SECRET = TEST_PROD_SECRET;
    process.env.APP_URL = 'https://barelyjunk.tech';
    delete process.env.MONGODB_URI;

    const signedCookie = signCookieValue('sid_visit_prod_test', TEST_PROD_SECRET);

    await withProdApp(async (baseUrl) => {
      const blocked = await fetch(`${baseUrl}/api/store/visit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barelyjunk.tech',
          Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
        },
        body: JSON.stringify({ visitorId: 'visitor_prod_check_1234', path: '/' }),
      });
      assert.equal(blocked.status, 403);
      const blockedBody = (await blocked.json()) as { code: string };
      assert.equal(blockedBody.code, 'CSRF_HEADER_REQUIRED');

      const allowed = await fetch(`${baseUrl}/api/store/visit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://barelyjunk.tech',
          'X-Requested-With': 'fetch',
          Cookie: `${SESSION_COOKIE_NAME}=${encodeURIComponent(signedCookie)}`,
        },
        body: JSON.stringify({ visitorId: 'visitor_prod_check_1234', path: '/' }),
      });
      assert.equal(allowed.status, 200);
      const allowedBody = (await allowed.json()) as { ok: boolean; skipped?: boolean };
      assert.deepEqual(allowedBody, { ok: true, skipped: true });
    });
  });

  it('enforces Cashfree Production environment only and rejects Sandbox mode without exposing secrets', () => {
    process.env.NODE_ENV = 'production';
    process.env.CASHFREE_APP_ID = 'cf_prod_app_12345';
    process.env.CASHFREE_SECRET_KEY = 'cf_prod_secret_not_leaked';
    process.env.CASHFREE_ENV = 'sandbox';

    const sandboxCfg = getCashfreeServerConfig();
    assert.equal(sandboxCfg.sandboxRejected, true);
    assert.equal(sandboxCfg.liveConfigured, false);
    assert.equal(sandboxCfg.environment, 'unconfigured');

    process.env.CASHFREE_ENV = 'production';
    const liveCfg = getCashfreeServerConfig();
    assert.equal(liveCfg.sandboxRejected, false);
    assert.equal(liveCfg.liveConfigured, true);
    assert.equal(liveCfg.environment, 'production');
    assert.equal(liveCfg.baseUrl, 'https://api.cashfree.com/pg');

    delete process.env.CASHFREE_APP_ID;
    const unconfiguredCfg = getCashfreeServerConfig();
    assert.equal(unconfiguredCfg.liveConfigured, false);
    assert.equal(unconfiguredCfg.environment, 'unconfigured');
  });

  it('serves compiled frontend dist, sw.js, and manifest.webmanifest cleanly in NODE_ENV=production', async () => {
    const distDir = path.join(WORKSPACE_ROOT, 'frontend', 'dist');
    const distHtml = await fs.readFile(path.join(distDir, 'index.html'), 'utf-8');
    assert.equal(distHtml.includes('/src/main.tsx'), false);
    assert.equal(distHtml.includes('@vite/client'), false);
    assert.match(distHtml, /<script type="module"[^>]*src="\/assets\/index-[^"]+\.js"/);

    process.env.NODE_ENV = 'production';
    process.env.SESSION_SECRET = TEST_PROD_SECRET;
    process.env.APP_URL = 'https://barelyjunk.tech';
    delete process.env.MONGODB_URI;

    await withProdApp(async (baseUrl) => {
      const swRes = await fetch(`${baseUrl}/sw.js`);
      assert.equal(swRes.status, 200);
      assert.equal(swRes.headers.get('cache-control'), 'no-cache, no-store, must-revalidate');

      const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
      assert.equal(manifestRes.status, 200);
      assert.equal(manifestRes.headers.get('cache-control'), 'no-cache, no-store, must-revalidate');
      const manifest = (await manifestRes.json()) as {
        short_name?: string;
        display?: string;
        icons?: Array<{ src?: string }>;
      };
      assert.equal(manifest.short_name, 'Barely Junk');
      assert.equal(manifest.display, 'standalone');
      assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
    });
  });

  it('validates EC2 PM2 config, Nginx canonical apex rules, and static SEO fallbacks use barelyjunk.tech', async () => {
    const ecosystemText = await fs.readFile(
      path.join(WORKSPACE_ROOT, 'deploy', 'ec2', 'ecosystem.config.cjs'),
      'utf-8'
    );
    assert.match(ecosystemText, /NODE_ENV:\s*'production'/);
    assert.match(ecosystemText, /PORT:\s*3000/);
    assert.match(ecosystemText, /SERVE_FRONTEND:\s*'true'/);
    assert.match(ecosystemText, /exec_mode:\s*'cluster'/);
    assert.match(ecosystemText, /wait_ready:\s*true/);
    assert.match(ecosystemText, /dist-server\/server\.mjs/);

    const nginxText = await fs.readFile(
      path.join(WORKSPACE_ROOT, 'deploy', 'ec2', 'nginx.conf'),
      'utf-8'
    );
    assert.match(nginxText, /server\s+127\.0\.0\.1:3000\s+max_fails=0;/);
    assert.match(nginxText, /keepalive_timeout\s+60s;/);
    assert.match(nginxText, /server_name\s+www\.barelyjunk\.tech;/);
    assert.match(nginxText, /return\s+301\s+https:\/\/barelyjunk\.tech\$request_uri;/);
    assert.match(nginxText, /server_tokens\s+off;/);
    assert.equal(/add_header\s+X-Content-Type-Options/i.test(nginxText), false);
    assert.equal(/add_header\s+Referrer-Policy/i.test(nginxText), false);
    assert.equal(/add_header\s+Cache-Control/i.test(nginxText), false);

    const serverText = await fs.readFile(
      path.join(WORKSPACE_ROOT, 'backend', 'server.ts'),
      'utf-8'
    );
    assert.match(serverText, /process\.send\('ready'\)/);
    assert.match(serverText, /server\.keepAliveTimeout\s*=\s*65_000/);
    assert.match(serverText, /server\.headersTimeout\s*=\s*66_000/);

    const sitemapStatic = await fs.readFile(
      path.join(WORKSPACE_ROOT, 'frontend', 'public', 'sitemap.xml'),
      'utf-8'
    );
    assert.match(sitemapStatic, /https:\/\/barelyjunk\.tech\//);
    assert.equal(sitemapStatic.includes('barelyjunk.in'), false);

    const robotsStatic = await fs.readFile(
      path.join(WORKSPACE_ROOT, 'frontend', 'public', 'robots.txt'),
      'utf-8'
    );
    assert.match(robotsStatic, /Sitemap:\s*https:\/\/barelyjunk\.tech\/sitemap\.xml/);

    const firestoreRulesText = await fs.readFile(
      path.join(WORKSPACE_ROOT, 'firestore.rules'),
      'utf-8'
    );
    assert.equal(firestoreRulesText.includes('@gmail.com'), false);
    assert.match(firestoreRulesText, /exists\(\/databases\/\$\(database\)\/documents\/admins\/\$\(request\.auth\.uid\)\)/);
  });

  it('rejects untrusted Host headers on /robots.txt and /sitemap.xml when APP_URL is unset', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SESSION_SECRET = TEST_PROD_SECRET;
    delete process.env.APP_URL;
    delete process.env.MONGODB_URI;

    await withProdApp(async (_baseUrl, port) => {
      const evilHost = 'evil.example.com/path?x=1';
      const robotsRes = await rawHttpGet(port, '/robots.txt', { Host: evilHost });
      assert.equal(robotsRes.status, 200);
      assert.equal(robotsRes.body.includes('evil.example.com'), false);
      assert.match(robotsRes.body, /Sitemap: https?:\/\/barelyjunk\.tech\/sitemap\.xml/);

      const sitemapRes = await rawHttpGet(port, '/sitemap.xml', { Host: evilHost });
      assert.equal(sitemapRes.status, 200);
      assert.equal(sitemapRes.body.includes('evil.example.com'), false);
      assert.match(sitemapRes.body, /<loc>https?:\/\/barelyjunk\.tech\/<\/loc>/);
    });
  });
});
