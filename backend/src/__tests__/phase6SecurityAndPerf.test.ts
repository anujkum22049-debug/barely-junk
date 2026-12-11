import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { createApp } from '../../server.ts';
import {
  DEFAULT_PUBLIC_OG_IMAGE_PATH,
  SEO_STATIC_PRODUCTS,
  resolvePublicProductOgImage,
} from '../../../shared/seoCatalog.ts';
import { redactSensitiveObject } from '../services/logger.ts';
import {
  buildPaginationMeta,
  computeAdminOverviewFromAggregates,
  parsePaginationQuery,
} from '../routes/adminRoutes.ts';
import {
  clearGeocodeCacheForTests,
  reverseGeocodeCoordinates,
} from '../routes/storeRoutes.ts';
import { resolveServerRouteSeo } from '../services/seoHtml.ts';

const ORIGINAL_APP_URL = process.env.APP_URL;

afterEach(() => {
  clearGeocodeCacheForTests();
  if (ORIGINAL_APP_URL === undefined) {
    delete process.env.APP_URL;
  } else {
    process.env.APP_URL = ORIGINAL_APP_URL;
  }
});

async function withServer(fn: (baseUrl: string) => Promise<void>): Promise<void> {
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

describe('Phase 6: Security headers, pagination, geocode proxy, logging redaction & real OG images', () => {
  it('emits Helmet CSP, COOP, X-Content-Type-Options, and X-Request-Id headers', async () => {
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/healthz`, {
        headers: { 'X-Request-Id': 'req-phase6-check-01' },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('x-request-id'), 'req-phase6-check-01');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(
        res.headers.get('cross-origin-opener-policy'),
        'same-origin-allow-popups'
      );

      const csp = res.headers.get('content-security-policy') || '';
      assert.match(csp, /default-src 'self'/);
      assert.match(csp, /sdk\.cashfree\.com/);
      assert.equal(csp.includes('razorpay'), false);
      assert.match(csp, /apis\.google\.com/);
      assert.match(csp, /object-src 'none'/);
    });
  });

  it('rejects invalid coordinates on GET /api/geocode/reverse with 400', async () => {
    await withServer(async (baseUrl) => {
      const badLat = await fetch(`${baseUrl}/api/geocode/reverse?lat=999&lon=77.2`);
      assert.equal(badLat.status, 400);
      const body = (await badLat.json()) as { code: string };
      assert.equal(body.code, 'INVALID_COORDINATES');

      const missingParams = await fetch(`${baseUrl}/api/geocode/reverse?lat=abc&lon=77.2`);
      assert.equal(missingParams.status, 400);
    });
  });

  it('resolves Nominatim, falls back to BigDataCloud, and caches reverse geocode lookups', async () => {
    let calls = 0;
    const nominatimFetch: typeof fetch = async () => {
      calls += 1;
      return new Response(
        JSON.stringify({
          address: {
            house_number: '42',
            road: 'Indiranagar 100 Ft Rd',
            suburb: 'HAL 2nd Stage',
            city: 'Bengaluru',
            state: 'Karnataka',
            postcode: '560038',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const first = await reverseGeocodeCoordinates(12.9716, 77.5946, nominatimFetch);
    assert.ok(first);
    assert.equal(first.city, 'Bengaluru');
    assert.equal(first.state, 'Karnataka');
    assert.equal(first.pincode, '560038');
    assert.equal(first.houseBuilding, '42');
    assert.equal(calls, 1);

    const cached = await reverseGeocodeCoordinates(12.97161, 77.59461, nominatimFetch);
    assert.ok(cached);
    assert.equal(cached.pincode, '560038');
    assert.equal(calls, 1, 'Expected second lookup within rounded cell to hit memory cache');

    clearGeocodeCacheForTests();
    let fallbackCalls = 0;
    const fallbackFetch: typeof fetch = async (input) => {
      fallbackCalls += 1;
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('openstreetmap.org')) {
        return new Response('upstream error', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          locality: 'Bandra West',
          city: 'Mumbai',
          principalSubdivision: 'Maharashtra',
          postcode: '400050',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const fallbackLoc = await reverseGeocodeCoordinates(19.0607, 72.8362, fallbackFetch);
    assert.ok(fallbackLoc);
    assert.equal(fallbackLoc.city, 'Mumbai');
    assert.equal(fallbackLoc.streetArea, 'Bandra West');
    assert.equal(fallbackLoc.pincode, '400050');
    assert.equal(fallbackCalls, 2);
  });

  it('parses pagination bounds safely and builds accurate pagination metadata', () => {
    assert.deepEqual(parsePaginationQuery({ page: '0', limit: '999' }, 50, 100), {
      page: 1,
      limit: 100,
      offset: 0,
    });
    assert.deepEqual(parsePaginationQuery({ page: '3', limit: '20' }, 50, 100), {
      page: 3,
      limit: 20,
      offset: 40,
    });
    assert.deepEqual(buildPaginationMeta(9, 25, 42), {
      page: 2,
      limit: 25,
      totalCount: 42,
      totalPages: 2,
    });
    assert.deepEqual(buildPaginationMeta(1, 50, 0), {
      page: 1,
      limit: 50,
      totalCount: 0,
      totalPages: 1,
    });
  });

  it('computes Admin overview metrics accurately from aggregation pipelines', () => {
    const metrics = computeAdminOverviewFromAggregates({
      orderAggregates: [
        {
          status: 'Completed',
          inventoryStatus: 'reserved',
          paymentStatus: 'Paid',
          count: 3,
          totalPaise: 90000,
          refundedPaise: 0,
        },
        {
          status: 'Processing',
          inventoryStatus: 'shortage',
          paymentStatus: 'Partially Refunded',
          count: 1,
          totalPaise: 40000,
          refundedPaise: 10000,
        },
        {
          status: 'Cancelled',
          inventoryStatus: 'released',
          paymentStatus: 'Refunded',
          count: 1,
          totalPaise: 20000,
          refundedPaise: 20000,
        },
      ],
      reviewCounts: [
        { status: 'Pending', count: 2 },
        { status: 'Approved', count: 5 },
      ],
      userCounts: [
        { role: 'customer', count: 14 },
        { role: 'admin', count: 1 },
      ],
      products: [
        {
          id: 'p1',
          name: 'Makhana',
          shortName: 'Makhana',
          inStock: true,
          isActive: true,
        },
      ],
      variants: [
        {
          id: 'v1',
          productId: 'p1',
          packSize: '100g',
          pricePaise: 9900,
          stockCount: 0,
          isAvailable: true,
        },
        {
          id: 'v2',
          productId: 'p1',
          packSize: '200g',
          pricePaise: 18500,
          stockCount: 4,
          isAvailable: true,
        },
      ],
      lowStockThreshold: 10,
    });

    assert.equal(metrics.grossRevenueRupees, 1500);
    assert.equal(metrics.totalRefundedRupees, 300);
    assert.equal(metrics.netRevenueRupees, 1200);
    assert.equal(metrics.paidOrdersCount, 4);
    assert.equal(metrics.totalOrdersCount, 5);
    assert.equal(metrics.shortageOrdersCount, 1);
    assert.equal(metrics.pendingReviewsCount, 2);
    assert.equal(metrics.approvedReviewsCount, 5);
    assert.equal(metrics.totalCustomersCount, 14);
    assert.equal(metrics.outOfStockVariantsCount, 1);
    assert.equal(metrics.lowStockVariantsCount, 1);
    assert.equal(metrics.outOfStockProductsCount, 0);
    assert.equal(metrics.lowStockAlerts[0]?.packSize, '100g');
  });

  it('redacts sensitive secrets, tokens, cookies, OTPs, MongoDB URIs, and Bearer credentials', () => {
    const redacted = redactSensitiveObject({
      email: 'ops@barelyjunk.in',
      password: 'super-secret-password',
      cashfreeSignature: 'sig_123',
      otpCode: '482910',
      headers: {
        authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
        cookie: 'bj_session=abc123',
      },
      note: 'Bearer abcdef12345 connecting to mongodb+srv://admin:secretpass@cluster0.mongodb.net/bj',
    }) as Record<string, unknown>;

    assert.equal(redacted.email, 'ops@barelyjunk.in');
    assert.equal(redacted.password, '[REDACTED]');
    assert.equal(redacted.cashfreeSignature, '[REDACTED]');
    assert.equal(redacted.otpCode, '[REDACTED]');
    assert.deepEqual(redacted.headers, {
      authorization: '[REDACTED]',
      cookie: '[REDACTED]',
    });
    assert.equal(
      redacted.note,
      'Bearer [REDACTED] connecting to mongodb+srv://admin:[REDACTED]@cluster0.mongodb.net/bj'
    );
  });

  it('resolves distinct real /assets/products/ OG images per product for SSR SEO', async () => {
    process.env.APP_URL = 'https://barelyjunk.in';
    const seenImages = new Set<string>();

    for (const prod of SEO_STATIC_PRODUCTS) {
      assert.match(prod.image, /^\/assets\/products\/[a-z0-9-]+\.(jpg|webp|png)$/);
      assert.notEqual(prod.image, DEFAULT_PUBLIC_OG_IMAGE_PATH);
      seenImages.add(prod.image);

      const resolved = await resolveServerRouteSeo({
        originalUrl: `/product/${prod.slug}`,
        path: `/product/${prod.slug}`,
        protocol: 'https',
        get: (h) => (h.toLowerCase() === 'host' ? 'barelyjunk.in' : undefined),
      });
      assert.equal(
        resolved.descriptor.ogImageUrl,
        `https://barelyjunk.in${prod.image}`
      );
    }

    assert.equal(seenImages.size, SEO_STATIC_PRODUCTS.length);
    assert.equal(
      resolvePublicProductOgImage('makhana-sour-cream-onion'),
      '/assets/products/sour-cream-onion.jpg'
    );
  });
});
