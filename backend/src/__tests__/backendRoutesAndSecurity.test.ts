import assert from 'node:assert/strict';
import http from 'node:http';
import { afterEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { NextFunction, Response } from 'express';
import { createApp } from '../../server.ts';
import {
  buildMongoClientConfig,
  isDatabaseConfigured,
  redactMongoUri,
} from '../db/mongodb.ts';
import {
  canTransitionPaymentStatus,
  deriveRefundState,
  isVerifiedCapturedOnlinePayment,
} from '../../../shared/paymentMath.ts';
import {
  aggregateApprovedReviewStatsByProduct,
  calculateProductReviewSummary,
} from '../../../shared/reviewLogic.ts';
import {
  getAllowedOrigins,
  getSessionCookieOptions,
  isOriginAllowed,
} from '../services/config.ts';
import {
  requireAdmin,
  requireAuth,
  type AuthRequest,
} from '../middleware/auth.ts';
import { serializeOrder, serializeProduct } from '../services/serializers.ts';

const ORIGINAL_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  SESSION_SECRET: process.env.SESSION_SECRET,
  MONGODB_URI: process.env.MONGODB_URI,
  MONGODB_DB_NAME: process.env.MONGODB_DB_NAME,
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  APP_URL: process.env.APP_URL,
  CROSS_SITE_COOKIES: process.env.CROSS_SITE_COOKIES,
  ADMIN_EMAILS: process.env.ADMIN_EMAILS,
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

async function withTestServer(
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = createApp({ enableStaticHtmlFallback: false });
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

describe('Security config, CORS, cookie options, and MongoDB Atlas client builder', () => {
  it('enforces allowed origins strictly in production while allowing localhost in dev', () => {
    process.env.NODE_ENV = 'production';
    process.env.APP_URL = 'https://shop.barelyjunk.in';
    process.env.ALLOWED_ORIGINS = 'https://admin.barelyjunk.in';

    assert.deepEqual(getAllowedOrigins(), [
      'https://admin.barelyjunk.in',
      'https://shop.barelyjunk.in',
    ]);
    assert.equal(isOriginAllowed(undefined), true);
    assert.equal(isOriginAllowed('https://shop.barelyjunk.in', 'other.host'), true);
    assert.equal(isOriginAllowed('https://admin.barelyjunk.in', 'other.host'), true);
    assert.equal(isOriginAllowed('https://api.barelyjunk.in', 'api.barelyjunk.in'), true);
    assert.equal(isOriginAllowed('https://evil.example.com', 'shop.barelyjunk.in'), false);
    assert.equal(isOriginAllowed('http://localhost:3000', 'shop.barelyjunk.in'), false);

    process.env.NODE_ENV = 'development';
    assert.equal(isOriginAllowed('http://localhost:3000', 'localhost:5173'), true);
  });

  it('configures secure HttpOnly session cookies for same-site and explicit cross-site mode', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.CROSS_SITE_COOKIES;
    assert.deepEqual(getSessionCookieOptions(), {
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
      signed: true,
      path: '/',
    });

    process.env.NODE_ENV = 'development';
    process.env.CROSS_SITE_COOKIES = 'true';
    assert.deepEqual(getSessionCookieOptions(), {
      httpOnly: true,
      sameSite: 'none',
      secure: true,
      signed: true,
      path: '/',
      partitioned: true,
    });
  });

  it('builds MongoDB Atlas SRV TLS and EC2/local URI configurations without SQLite fallback', () => {
    const atlasCfg = buildMongoClientConfig(
      'mongodb+srv://appuser:supersecret@cluster0.abcd.mongodb.net/barely_junk_prod?retryWrites=true&w=majority'
    );
    assert.equal(atlasCfg.isAtlasSrv, true);
    assert.equal(atlasCfg.dbName, 'barely_junk_prod');
    assert.equal(atlasCfg.options.tls, true);
    assert.equal(atlasCfg.options.w, 'majority');

    const localCfg = buildMongoClientConfig(
      'mongodb://127.0.0.1:27017/barely_junk_dev',
      'custom_override_db'
    );
    assert.equal(localCfg.isAtlasSrv, false);
    assert.equal(localCfg.dbName, 'custom_override_db');
    assert.equal(localCfg.options.tls, undefined);

    assert.throws(() => buildMongoClientConfig('postgresql://user:pass@localhost:5432/bj'));
    assert.equal(
      redactMongoUri('mongodb+srv://admin:SecretPass!@cluster0.mongodb.net/barely_junk'),
      'mongodb+srv://admin:[REDACTED]@cluster0.mongodb.net/barely_junk'
    );
  });
});

describe('Serializers, Payment Guards & Public Review Aggregation', () => {
  it('derives product availability from variant stock and sorts pack sizes deterministically', () => {
    const outOfStock = serializeProduct(
      {
        id: 'bj-1',
        slug: 'peri-peri-makhana',
        name: 'Peri Peri Makhana',
        shortName: 'Peri Peri',
        category: 'Roasted Makhana',
        subcategory: null,
        inStock: true,
        isActive: true,
        shortDescription: 'Crisp roasted lotus seeds',
        fullDescription: 'Full description',
        ingredients: 'Makhana, Spices',
        imageKey: 'peri-peri',
        galleryKeysJson: '["peri-peri"]',
        defaultSize: '100g',
        isBestSeller: true,
        popularityScore: 95,
        isNew: false,
        dietaryJson: '["Gluten-Free"]',
        nutritionJson: '[{"label":"Energy","value":"110 kcal"}]',
      },
      [
        { packSize: '200g', pricePaise: 24900, mrpPaise: 29900, stockCount: 0, isAvailable: true },
        { packSize: '50g', pricePaise: 7900, mrpPaise: 9900, stockCount: 0, isAvailable: true },
      ]
    );

    assert.equal(outOfStock.inStock, false);
    assert.deepEqual(outOfStock.availableSizes, ['50g', '200g']);
    assert.deepEqual(outOfStock.variantStock, { '50g': 0, '200g': 0 });
    assert.equal(outOfStock.prices['50g'].price, 79);

    const stocked = serializeProduct(
      {
        id: 'bj-2',
        slug: 'mint-makhana',
        name: 'Mint Makhana',
        shortName: 'Mint',
        category: 'Roasted Makhana',
        subcategory: null,
        inStock: true,
        isActive: true,
        shortDescription: 'Cool mint roasted snacks',
        fullDescription: 'Full description',
        ingredients: 'Makhana, Mint',
        imageKey: 'mint',
        galleryKeysJson: '["mint"]',
        defaultSize: '100g',
        isBestSeller: false,
        popularityScore: 80,
        isNew: true,
        dietaryJson: '[]',
        nutritionJson: '[]',
      },
      [
        { packSize: '200g', pricePaise: 24900, mrpPaise: 29900, stockCount: 5, isAvailable: true },
        { packSize: '50g', pricePaise: 7900, mrpPaise: 9900, stockCount: 12, isAvailable: true },
      ]
    );

    assert.equal(stocked.inStock, true);
    assert.deepEqual(stocked.availableSizes, ['50g', '200g']);
    assert.equal(stocked.defaultSize, '50g');
    assert.deepEqual(stocked.variantStock, { '50g': 12, '200g': 5 });
  });

  it('serializes order shortage metadata cleanly', () => {
    const order = serializeOrder(
      {
        id: 'BJ-2026-4001',
        userId: 'usr_1',
        status: 'Order Placed',
        inventoryStatus: 'shortage',
        reservationExpiresAt: null,
        stockShortageJson: JSON.stringify([
          {
            productId: 'bj-1',
            variantId: 'var-1',
            name: 'Peri Peri Makhana',
            packSize: '100g',
            requestedQty: 3,
            reservedQty: 1,
            shortageQty: 2,
          },
        ]),
        paymentMethod: 'Online Payment',
        paymentStatus: 'Paid',
        subtotalPaise: 30000,
        deliveryFeePaise: 0,
        handlingFeePaise: 200,
        totalPaise: 30200,
        currency: 'INR',
        shippingAddressJson: JSON.stringify({
          id: 'addr_1',
          fullName: 'Aarav',
          phone: '9876543210',
          pincode: '560001',
          houseBuilding: '12B',
          streetArea: 'MG Road',
          city: 'Bengaluru',
          state: 'Karnataka',
          label: 'Home',
        }),
        placedAt: '17 Nov 2026',
        completedAt: null,
        createdAt: '2026-11-17T10:00:00.000Z',
        updatedAt: '2026-11-17T10:20:00.000Z',
      },
      [
        {
          productId: 'bj-1',
          productNameSnapshot: 'Peri Peri Makhana',
          productImageSnapshot: 'peri-peri',
          packSize: '100g',
          quantity: 3,
          unitPricePaise: 10000,
        },
      ],
      null
    );

    assert.equal(order.inventoryStatus, 'shortage');
    assert.equal(order.stockShortage?.length, 1);
    assert.equal(order.stockShortage?.[0]?.shortageQty, 2);
  });

  it('enforces refund derivation, monotonic state transitions, and capture-only Paid verification', () => {
    assert.equal(
      isVerifiedCapturedOnlinePayment({
        verified: true,
        captured: false,
        gatewayStatus: 'PENDING',
        paymentStatus: 'Pending',
        cashfreeOrderId: 'cf_order_1',
        cashfreePaymentId: '50112233',
      }),
      false
    );

    assert.equal(
      isVerifiedCapturedOnlinePayment({
        verified: true,
        captured: true,
        gatewayStatus: 'SUCCESS',
        paymentStatus: 'Paid',
        cashfreeOrderId: 'cf_order_1',
        cashfreePaymentId: '50112233',
      }),
      true
    );

    assert.equal(canTransitionPaymentStatus('Paid', 'Failed', 2000, 2100), false);
    assert.equal(canTransitionPaymentStatus('Pending', 'Paid', 2000, 1500), false);
    assert.equal(canTransitionPaymentStatus('Failed', 'Paid', 2000, 2500), true);

    const partial = deriveRefundState(30000, 10000, false);
    assert.equal(partial.paymentStatus, 'Partially Refunded');
    assert.equal(partial.refundType, 'Partial');
    assert.equal(partial.refundedAmount, 10000);

    const full = deriveRefundState(30000, 35000, false);
    assert.equal(full.paymentStatus, 'Refunded');
    assert.equal(full.refundType, 'Full');
    assert.equal(full.refundedAmount, 30000);
  });

  it('excludes Pending and Rejected reviews from public product review counts and average ratings', () => {
    const summary = calculateProductReviewSummary('bj-1', [
      {
        id: 'rev_1',
        productId: 'bj-1',
        userId: 'u1',
        customerName: 'Aarav',
        orderId: 'o1',
        rating: 5,
        comment: 'Crisp and delicious!',
        status: 'Approved',
        verifiedPurchase: true,
        createdAt: '2026-11-17T10:00:00.000Z',
        updatedAt: '2026-11-17T10:00:00.000Z',
      },
      {
        id: 'rev_2',
        productId: 'bj-1',
        userId: 'u2',
        customerName: 'Diya',
        orderId: 'o2',
        rating: 1,
        comment: 'Pending moderation review',
        status: 'Pending',
        verifiedPurchase: true,
        createdAt: '2026-11-17T11:00:00.000Z',
        updatedAt: '2026-11-17T11:00:00.000Z',
      },
      {
        id: 'rev_3',
        productId: 'bj-1',
        userId: 'u3',
        customerName: 'Rohan',
        orderId: 'o3',
        rating: 2,
        comment: 'Rejected spam review',
        status: 'Rejected',
        verifiedPurchase: true,
        createdAt: '2026-11-17T12:00:00.000Z',
        updatedAt: '2026-11-17T12:00:00.000Z',
      },
    ]);

    assert.equal(summary.totalReviews, 1);
    assert.equal(summary.averageRating, 5);
    assert.equal(summary.reviews.length, 1);
  });

  it('aggregates only Approved reviews per product for public catalog cards without fake defaults', () => {
    const stats = aggregateApprovedReviewStatsByProduct([
      { productId: 'bj-1', status: 'Approved', rating: 5 },
      { productId: 'bj-1', status: 'Approved', rating: 4 },
      { productId: 'bj-1', status: 'Pending', rating: 1 },
      { productId: 'bj-2', status: 'Rejected', rating: 2 },
    ]);

    assert.deepEqual(stats['bj-1'], { averageRating: 4.5, reviewCount: 2 });
    assert.equal(stats['bj-2'], undefined);
  });
});

describe('Express App Middleware, Fail-Safe DB Guard & RBAC Boundaries', () => {
  it('returns 503 on /api/health and data routes without leaking stack traces when MONGODB_URI is unset', async () => {
    delete process.env.MONGODB_URI;
    assert.equal(isDatabaseConfigured(), false);

    await withTestServer(async (baseUrl) => {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 503);
      const healthJson = (await healthRes.json()) as {
        ok: boolean;
        database: string;
        databaseConnected: boolean;
      };
      assert.equal(healthJson.ok, false);
      assert.equal(healthJson.database, 'mongodb');
      assert.equal(healthJson.databaseConnected, false);

      const productsRes = await fetch(`${baseUrl}/api/products`);
      assert.equal(productsRes.status, 503);
      const productsJson = (await productsRes.json()) as { code: string };
      assert.equal(productsJson.code, 'DATABASE_NOT_CONFIGURED');

      const otpRes = await fetch(`${baseUrl}/api/auth/otp/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'test@example.com', mode: 'signin' }),
      });
      assert.equal(otpRes.status, 503);
      const otpJson = (await otpRes.json()) as { code: string };
      assert.equal(otpJson.code, 'DATABASE_NOT_CONFIGURED');

      const visitRes = await fetch(`${baseUrl}/api/store/visit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body: JSON.stringify({ visitorId: 'visitor_preview_123456', path: '/' }),
      });
      assert.equal(visitRes.status, 200);
      const visitJson = (await visitRes.json()) as { ok: boolean; skipped?: boolean };
      assert.equal(visitJson.ok, true);
      assert.equal(visitJson.skipped, true);
    });
  });

  it('blocks disallowed browser Origin requests on /api in production with 403 CORS_ORIGIN_FORBIDDEN', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SESSION_SECRET = '9f8e7d6c5b4a392817263544536271809abcdef0123456789abcdef012345678';
    process.env.APP_URL = 'https://shop.barelyjunk.in';
    delete process.env.MONGODB_URI;

    await withTestServer(async (baseUrl) => {
      const blocked = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'https://evil-attacker.example' },
      });
      assert.equal(blocked.status, 403);
      const body = (await blocked.json()) as { code: string };
      assert.equal(body.code, 'CORS_ORIGIN_FORBIDDEN');
    });
  });

  it('rejects unauthenticated and non-admin requests in requireAuth and requireAdmin middleware', async () => {
    const mockRes = () => {
      let status = 200;
      let payload: unknown;
      const res = {
        status(code: number) {
          status = code;
          return res;
        },
        json(body: unknown) {
          payload = body;
          return res;
        },
      };
      return { res: res as unknown as Response, getStatus: () => status, getPayload: () => payload };
    };

    const unauthRes = mockRes();
    let nextCalled = false;
    await requireAuth(
      { headers: {}, signedCookies: {} } as unknown as AuthRequest,
      unauthRes.res,
      (() => {
        nextCalled = true;
      }) as NextFunction
    );
    assert.equal(nextCalled, false);
    assert.equal(unauthRes.getStatus(), 401);

    process.env.ADMIN_EMAILS = 'founder@barelyjunk.in';
    const customerReq = {
      auth: {
        via: 'cookie',
        user: {
          id: 'usr_1',
          uid: null,
          email: 'customer@example.com',
          name: 'Customer',
          phone: '',
          role: 'customer',
          providersJson: '["email"]',
          createdAt: '2026-11-17T00:00:00.000Z',
          updatedAt: '2026-11-17T00:00:00.000Z',
        },
      },
    } as unknown as AuthRequest;

    const forbiddenRes = mockRes();
    let adminNextCalled = false;
    requireAdmin(customerReq, forbiddenRes.res, (() => {
      adminNextCalled = true;
    }) as NextFunction);
    assert.equal(adminNextCalled, false);
    assert.equal(forbiddenRes.getStatus(), 403);

    const adminReq = {
      auth: {
        via: 'cookie',
        user: {
          ...customerReq.auth!.user,
          email: 'founder@barelyjunk.in',
          role: 'admin',
        },
      },
    } as unknown as AuthRequest;
    const allowedRes = mockRes();
    let adminAllowed = false;
    requireAdmin(adminReq, allowedRes.res, (() => {
      adminAllowed = true;
    }) as NextFunction);
    assert.equal(adminAllowed, true);
  });

  it('serves /robots.txt, /sitemap.xml with fallback catalog, and X-Robots-Tag on /api/*', async () => {
    delete process.env.MONGODB_URI;
    process.env.APP_URL = 'https://barelyjunk.in';

    await withTestServer(async (baseUrl) => {
      const robotsRes = await fetch(`${baseUrl}/robots.txt`);
      assert.equal(robotsRes.status, 200);
      const robotsText = await robotsRes.text();
      assert.match(robotsText, /Allow: \/shop/);
      assert.match(robotsText, /Disallow: \/checkout/);
      assert.doesNotMatch(robotsText, /Disallow: \/admin/);
      assert.match(robotsText, /Sitemap: https:\/\/barelyjunk\.in\/sitemap\.xml/);

      const adminProbeRes = await fetch(`${baseUrl}/admin`, {
        headers: { Accept: 'text/html' },
      });
      assert.equal(adminProbeRes.status, 404);
      assert.equal(adminProbeRes.headers.get('x-robots-tag'), 'noindex, nofollow');

      const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`);
      assert.equal(sitemapRes.status, 200);
      assert.match(sitemapRes.headers.get('content-type') || '', /application\/xml/);
      const sitemapXml = await sitemapRes.text();
      assert.match(sitemapXml, /<loc>https:\/\/barelyjunk\.in\/<\/loc>/);
      assert.match(sitemapXml, /<loc>https:\/\/barelyjunk\.in\/shop<\/loc>/);
      assert.match(
        sitemapXml,
        /<loc>https:\/\/barelyjunk\.in\/product\/makhana-chips-sour-cream-onion<\/loc>/
      );

      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.headers.get('x-robots-tag'), 'noindex, nofollow');
    });
  });
});
