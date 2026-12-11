import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createApp } from '../../server.ts';
import type { Product } from '../../../shared/types.ts';
import {
  ApiError,
  apiRequest,
  checkBackendDatabaseReady,
  resetBackendDatabaseReadyCache,
} from '../../../frontend/src/services/apiClient.ts';
import {
  PUBLIC_CATALOG_CACHE_KEY,
  PUBLIC_CATALOG_MAX_AGE_MS,
  readPublicCatalogCache,
  writePublicCatalogCache,
} from '../../../frontend/src/services/publicCatalogCache.ts';
import {
  fetchPublicProductReviews,
  invalidatePublicProductReviewsCache,
} from '../../../frontend/src/services/reviewService.ts';

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '../../..');

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

function setMockOnlineState(online: boolean): () => void {
  const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, 'onLine');
  Object.defineProperty(globalThis.navigator, 'onLine', {
    configurable: true,
    get: () => online,
  });
  return () => {
    if (originalDescriptor) {
      Object.defineProperty(globalThis.navigator, 'onLine', originalDescriptor);
    } else {
      delete (globalThis.navigator as unknown as Record<string, unknown>).onLine;
    }
  };
}

describe('Phase 8: Loading Reliability, Performance Deduplication & Offline PWA Security', () => {
  it('enforces bounded timeouts and GET-only retries in apiRequest without retrying mutations or DATABASE_NOT_CONFIGURED', async () => {
    const prevFetch = globalThis.fetch;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const restoreOnline = setMockOnlineState(true);

    try {
      (globalThis as Record<string, unknown>).window = {};

      let getCalls = 0;
      globalThis.fetch = (async () => {
        getCalls += 1;
        if (getCalls < 3) {
          return new Response(JSON.stringify({ message: 'Warming up' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ok: true, count: 1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      const getResult = await apiRequest<{ ok: boolean; count: number }>('/api/products', {
        method: 'GET',
        retries: 2,
      });
      assert.equal(getResult.ok, true);
      assert.equal(getCalls, 3);

      let dbNotReadyCalls = 0;
      globalThis.fetch = (async () => {
        dbNotReadyCalls += 1;
        return new Response(
          JSON.stringify({ code: 'DATABASE_NOT_CONFIGURED', message: 'Missing DB' }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      await assert.rejects(
        () => apiRequest('/api/products', { method: 'GET', retries: 2 }),
        (err: unknown) => err instanceof ApiError && err.code === 'DATABASE_NOT_CONFIGURED'
      );
      assert.equal(dbNotReadyCalls, 1);

      let postCalls = 0;
      globalThis.fetch = (async () => {
        postCalls += 1;
        return new Response(JSON.stringify({ message: 'Temporary error' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch;

      await assert.rejects(
        () => apiRequest('/api/orders', { method: 'POST', body: {} }),
        (err: unknown) => err instanceof ApiError && err.status === 503
      );
      assert.equal(postCalls, 1);

      globalThis.fetch = ((_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        })) as typeof fetch;

      await assert.rejects(
        () => apiRequest('/api/products', { method: 'GET', timeoutMs: 40, retries: 0 }),
        (err: unknown) => err instanceof ApiError && err.code === 'REQUEST_TIMEOUT'
      );
    } finally {
      globalThis.fetch = prevFetch;
      restoreOnline();
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });

  it('short-circuits apiRequest and DB readiness checks offline and refreshes once back online', async () => {
    const prevFetch = globalThis.fetch;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    let restoreOnline = setMockOnlineState(false);

    try {
      (globalThis as Record<string, unknown>).window = {};
      resetBackendDatabaseReadyCache();

      let fetchCalls = 0;
      globalThis.fetch = (async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({ ok: true, databaseConfigured: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      assert.equal(await checkBackendDatabaseReady(), false);
      await assert.rejects(
        () => apiRequest('/api/auth/otp/request', { method: 'POST', body: {} }),
        (err: unknown) => err instanceof ApiError && err.code === 'OFFLINE'
      );
      assert.equal(fetchCalls, 0, 'Offline checks must not fire network requests');

      restoreOnline();
      restoreOnline = setMockOnlineState(true);
      assert.equal(await checkBackendDatabaseReady(), true);
      assert.equal(fetchCalls, 1);

      assert.equal(await checkBackendDatabaseReady({ force: true }), true);
      assert.equal(fetchCalls, 2);
    } finally {
      resetBackendDatabaseReadyCache();
      globalThis.fetch = prevFetch;
      restoreOnline();
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });

  it('coalesces concurrent public product review requests into one fetch per product', async () => {
    const prevFetch = globalThis.fetch;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const restoreOnline = setMockOnlineState(true);

    try {
      (globalThis as Record<string, unknown>).window = {};
      invalidatePublicProductReviewsCache();

      let calls = 0;
      globalThis.fetch = (async () => {
        calls += 1;
        return new Response(
          JSON.stringify({
            summary: {
              productId: 'makhana-sour-cream-onion',
              averageRating: 4.8,
              totalReviews: 2,
              distribution: { 5: 2, 4: 0, 3: 0, 2: 0, 1: 0 },
              reviews: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const [r1, r2, r3] = await Promise.all([
        fetchPublicProductReviews('makhana-sour-cream-onion'),
        fetchPublicProductReviews('makhana-sour-cream-onion'),
        fetchPublicProductReviews('makhana-sour-cream-onion'),
      ]);

      assert.equal(calls, 1);
      assert.equal(r1.summary.averageRating, 4.8);
      assert.equal(r2.summary.totalReviews, 2);
      assert.equal(r3.summary.productId, 'makhana-sour-cream-onion');
    } finally {
      invalidatePublicProductReviewsCache();
      globalThis.fetch = prevFetch;
      restoreOnline();
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });

  it('caches only active public catalog & settings with bounded TTL and excludes inactive/expired snapshots', () => {
    const storage = new MemoryStorage();
    const now = 1_750_000_000_000;

    const makeProduct = (id: string, isActive: boolean): Product => ({
      id,
      slug: id,
      name: `Snack ${id}`,
      shortName: id,
      category: 'Makhana',
      inStock: true,
      isActive,
      shortDescription: 'Roasted makhana snack',
      fullDescription: 'Roasted makhana snack full description',
      ingredients: 'Fox nuts, oil, seasoning',
      image: '/assets/products/sour-cream-onion.jpg',
      gallery: ['/assets/products/sour-cream-onion.jpg'],
      prices: {
        '50g': { price: 59, mrp: 75 },
        '100g': { price: 99, mrp: 120 },
        '200g': { price: 185, mrp: 230 },
      },
      availableSizes: ['50g', '100g', '200g'],
      defaultSize: '100g',
      isBestSeller: false,
      popularityScore: 90,
      dietary: ['Vegetarian'],
      nutrition: [{ label: 'Energy', per100g: '410 kcal' }],
    });

    const sampleProducts: Product[] = [
      makeProduct('p-active-1', true),
      makeProduct('p-active-2', true),
      makeProduct('p-inactive-3', false),
    ];

    const written = writePublicCatalogCache(
      {
        products: sampleProducts,
        cashfreeConfigured: true,
        storeSettings: {
          storeName: 'Barely Junk',
          supportEmail: 'Info.barelyjunk.co@gmail.com',
          supportPhone: '+91 8320462841',
          supportHours: '9 AM - 9 PM',
          deliveryFeeRupees: 40,
          freeDeliveryThresholdRupees: 299,
          handlingFeeRupees: 2,
          minOrderValueRupees: 0,
          onlineReservationTtlMinutes: 15,
          lowStockThreshold: 10,
          estimatedDispatchHours: 24,
          enableOnlinePayment: true,
          isStoreOpen: true,
          closureNotice: '',
          legalEntityName: '',
          businessAddress: '',
          gstin: '',
          fssaiLicense: '',
          grievanceOfficerName: '',
          grievanceOfficerEmail: '',
          gstEnabled: false,
          gstRatePercent: 0,
          hsnCode: '',
          pricesIncludeGst: true,
          serviceabilityMode: 'all',
          serviceablePincodesText: '',
        },
      },
      storage,
      now
    );

    assert.ok(written);
    assert.equal(written.products.length, 2, 'Inactive products must be excluded from offline cache');

    const fresh = readPublicCatalogCache(storage, now + 60_000);
    assert.ok(fresh);
    assert.equal(fresh.products.length, 2);
    assert.equal(fresh.cashfreeConfigured, true);

    const expired = readPublicCatalogCache(
      storage,
      now + PUBLIC_CATALOG_MAX_AGE_MS + 1000
    );
    assert.equal(expired, null);
    assert.equal(storage.getItem(PUBLIC_CATALOG_CACHE_KEY), null);
  });

  it('enforces Cache-Control: no-store on sensitive API routes and serves self-contained offline.html', async () => {
    const offlineHtml = await fs.readFile(
      path.resolve(WORKSPACE_ROOT, 'frontend', 'public', 'offline.html'),
      'utf-8'
    );
    assert.match(offlineHtml, /You are currently offline/);
    assert.doesNotMatch(offlineHtml, /https:\/\/fonts\.googleapis\.com/);

    const app = createApp({ enableStaticHtmlFallback: false });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const authMe = await fetch(`http://127.0.0.1:${port}/api/auth/me`);
      assert.equal(authMe.headers.get('cache-control'), 'no-store');

      const ordersRes = await fetch(`http://127.0.0.1:${port}/api/orders`);
      assert.equal(ordersRes.headers.get('cache-control'), 'no-store');

      const statusRes = await fetch(`http://127.0.0.1:${port}/api/status`);
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.headers.get('cache-control'), 'no-store');
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });
});
