import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import type { StoreSettings } from '../../../shared/types.ts';
import { buildCorePageSeoDescriptor } from '../../../shared/seoDescriptor.ts';
import {
  readPublicCatalogCache,
  writePublicCatalogCache,
} from '../../../frontend/src/services/publicCatalogCache.ts';
import {
  areStoreSettingsEqual,
  isIncomingStoreSettingsNewer,
} from '../../../frontend/src/utils/storeSettingsHelpers.ts';
import { globalErrorHandler } from '../../server.ts';
import {
  isUnsupportedTransactionError,
  MongoTransactionRequiredError,
  runMongoTransaction,
} from '../db/mongodb.ts';
import { requireRecentAdminAuth } from '../middleware/auth.ts';
import adminRoutes from '../routes/adminRoutes.ts';
import { resolveCheckoutOrigin } from '../routes/orderRoutes.ts';
import storeRoutes from '../routes/storeRoutes.ts';
import { CashfreeApiError } from '../services/config.ts';
import {
  acquireOrderOperationLock,
  OperationLockUnavailableError,
} from '../services/dbRateLimitAndLocks.ts';
import { buildLlmsFullTxt, buildLlmsTxt } from '../services/llmsContent.ts';
import {
  executeIdempotentCashfreeRefund,
  type IdempotentRefundStore,
  type PendingRefundClaim,
} from '../services/refundExecution.ts';

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;
const ORIGINAL_APP_URL = process.env.APP_URL;

afterEach(() => {
  if (ORIGINAL_NODE_ENV === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = ORIGINAL_NODE_ENV;
  }
  if (ORIGINAL_APP_URL === undefined) {
    delete process.env.APP_URL;
  } else {
    process.env.APP_URL = ORIGINAL_APP_URL;
  }
});

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function makeBaseSettings(overrides: Partial<StoreSettings> = {}): StoreSettings {
  return {
    storeName: 'Barely Junk',
    supportEmail: 'Info.barelyjunk.co@gmail.com',
    supportPhone: '+91 8320462841',
    supportHours: 'Everyday · 9:00 AM – 9:00 PM',
    deliveryFeeRupees: 40,
    freeDeliveryThresholdRupees: 299,
    handlingFeeRupees: 2,
    minOrderValueRupees: 0,
    onlineReservationTtlMinutes: 15,
    lowStockThreshold: 10,
    estimatedDispatchHours: 24,
    enableOnlinePayment: true,
    isStoreOpen: true,
    closureNotice: 'Paused briefly for restocking.',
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
    updatedAt: '2026-12-16T00:00:00.000Z',
    ...overrides,
  };
}

async function startServer(app: express.Express): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe('Codebase Audit Fixes & Reliability Verification', () => {
  it('routes PATCH /api/admin/settings without step-up OTP while keeping destructive routes step-up protected', () => {
    const stack = (
      adminRoutes as unknown as {
        stack: Array<{
          route?: {
            path: string;
            methods: Record<string, boolean>;
            stack: Array<{ handle: unknown }>;
          };
        }>;
      }
    ).stack;

    const findHandles = (path: string, method: string): unknown[] => {
      const layer = stack.find((l) => l.route?.path === path && l.route.methods[method]);
      assert.ok(layer?.route, `Expected route ${method.toUpperCase()} ${path}`);
      return layer.route.stack.map((s) => s.handle);
    };

    const patchSettingsHandles = findHandles('/settings', 'patch');
    assert.equal(patchSettingsHandles.includes(requireRecentAdminAuth), false);

    const cancelHandles = findHandles('/orders/:id/cancel', 'post');
    assert.equal(cancelHandles.includes(requireRecentAdminAuth), true);

    const refundHandles = findHandles('/orders/:id/refund', 'post');
    assert.equal(refundHandles.includes(requireRecentAdminAuth), true);

    const deleteProductHandles = findHandles('/products/:id', 'delete');
    assert.equal(deleteProductHandles.includes(requireRecentAdminAuth), false);
  });

  it('sets no-store cache headers on GET /api/store/settings even across error or DB responses', async () => {
    const app = express();
    app.use('/api', storeRoutes);
    const srv = await startServer(app);

    try {
      const res = await fetch(`${srv.baseUrl}/api/store/settings`);
      assert.match(res.headers.get('cache-control') ?? '', /no-store/i);
      assert.equal(res.headers.get('pragma'), 'no-cache');
      assert.equal(res.headers.get('expires'), '0');
    } finally {
      await srv.close();
    }
  });

  it('rejects stale StoreSettings snapshots and supports equality checks', () => {
    const newer = makeBaseSettings({
      storeName: 'Barely Junk Fresh',
      updatedAt: '2026-12-17T10:00:00.000Z',
    });
    const older = makeBaseSettings({
      storeName: 'Barely Junk Old',
      updatedAt: '2026-12-16T08:00:00.000Z',
    });

    assert.equal(isIncomingStoreSettingsNewer(newer, older), false);
    assert.equal(isIncomingStoreSettingsNewer(older, newer), true);
    assert.equal(
      isIncomingStoreSettingsNewer(newer, makeBaseSettings({ updatedAt: undefined })),
      false
    );

    const sameA = makeBaseSettings({ updatedAt: '2026-12-17T10:00:00.000Z' });
    const sameB = makeBaseSettings({ updatedAt: '2026-12-17T11:00:00.000Z' });
    assert.equal(areStoreSettingsEqual(sameA, sameB), true);
    assert.equal(
      areStoreSettingsEqual(sameA, makeBaseSettings({ deliveryFeeRupees: 60 })),
      false
    );
  });

  it('preserves blocklist serviceability mode and updatedAt in publicCatalogCache', () => {
    const storage = createMemoryStorage();
    const settings = makeBaseSettings({
      serviceabilityMode: 'blocklist',
      serviceablePincodesText: '400001, 560*',
      updatedAt: '2026-12-17T09:15:00.000Z',
    });

    writePublicCatalogCache({ storeSettings: settings }, storage, 1_765_000_000_000);
    const snapshot = readPublicCatalogCache(storage, 1_765_000_005_000);

    assert.ok(snapshot?.storeSettings);
    assert.equal(snapshot.storeSettings.serviceabilityMode, 'blocklist');
    assert.equal(snapshot.storeSettings.serviceablePincodesText, '400001, 560*');
    assert.equal(snapshot.storeSettings.updatedAt, '2026-12-17T09:15:00.000Z');
  });

  it('omits fabricated legalEntityName and PostalAddress when unconfigured in SEO & LLMs output', () => {
    const emptySettings = makeBaseSettings({
      legalEntityName: '',
      businessAddress: '',
    });
    const descriptor = buildCorePageSeoDescriptor({
      page: 'home',
      origin: 'https://barelyjunk.tech',
      products: [],
      shopCategory: 'All',
      searchQuery: '',
      storeSettings: emptySettings,
    });
    const orgLd = descriptor.jsonLd.find((entry) => entry['@type'] === 'Organization');
    assert.ok(orgLd);
    assert.equal('legalName' in orgLd, false);
    assert.equal('address' in orgLd, false);

    const llms = buildLlmsTxt({
      baseUrl: 'https://barelyjunk.tech',
      settings: emptySettings,
      products: [],
    });
    const llmsFull = buildLlmsFullTxt({
      baseUrl: 'https://barelyjunk.tech',
      settings: emptySettings,
      products: [],
    });
    assert.equal(llms.includes('Private Limited'), false);
    assert.equal(llmsFull.includes('Private Limited'), false);
    assert.equal(llms.includes('Ahmedabad'), false);

    const populatedSettings = makeBaseSettings({
      legalEntityName: 'Barely Junk Foods LLP',
      businessAddress: '42 Roast House, Bengaluru',
    });
    const populatedDescriptor = buildCorePageSeoDescriptor({
      page: 'home',
      origin: 'https://barelyjunk.tech',
      products: [],
      shopCategory: 'All',
      searchQuery: '',
      storeSettings: populatedSettings,
    });
    const populatedOrg = populatedDescriptor.jsonLd.find(
      (entry) => entry['@type'] === 'Organization'
    );
    assert.equal(populatedOrg?.legalName, 'Barely Junk Foods LLP');
    assert.deepEqual(populatedOrg?.address, {
      '@type': 'PostalAddress',
      streetAddress: '42 Roast House, Bengaluru',
      addressCountry: 'IN',
    });
  });

  it('recovers from timeout on idempotent Cashfree refund without creating duplicate refund POSTs', async () => {
    let pendingClaim: PendingRefundClaim | null = null;
    let issueCalls = 0;
    let statusCalls = 0;

    const store: IdempotentRefundStore = {
      async recordPendingRefund(claim) {
        if (pendingClaim) {
          return { claimed: false, existing: pendingClaim };
        }
        pendingClaim = claim;
        return { claimed: true };
      },
      async clearPendingRefund(targetId) {
        if (pendingClaim?.pendingRefundId === targetId) {
          pendingClaim = null;
        }
      },
      async fetchGatewayRefundStatus({ refundId }) {
        statusCalls += 1;
        assert.equal(refundId, pendingClaim?.pendingRefundId);
        if (statusCalls === 1) {
          throw new CashfreeApiError('Gateway status timed out', 504, 'CASHFREE_TIMEOUT');
        }
        return {
          refundId,
          refundStatus: 'SUCCESS',
          refundAmount: 150,
        };
      },
      async issueGatewayRefund() {
        issueCalls += 1;
        throw new CashfreeApiError(
          'Cashfree refund request timed out after 15000ms.',
          504,
          'CASHFREE_TIMEOUT'
        );
      },
    };

    const firstAttempt = await executeIdempotentCashfreeRefund(store, {
      cashfreeOrderId: 'cf_ord_timeout_1',
      cashfreePaymentId: '50119988',
      amountPaise: 15000,
      reason: 'Customer requested cancel',
    });

    assert.equal(firstAttempt.ok, false);
    if (!firstAttempt.ok) {
      assert.equal(firstAttempt.code, 'REFUND_RECONCILIATION_REQUIRED');
    }
    assert.ok(pendingClaim !== null);
    assert.equal(issueCalls, 1);

    const retryAttempt = await executeIdempotentCashfreeRefund(store, {
      cashfreeOrderId: 'cf_ord_timeout_1',
      cashfreePaymentId: '50119988',
      amountPaise: 15000,
      reason: 'Customer requested cancel',
      existingPending: pendingClaim,
    });

    assert.equal(retryAttempt.ok, true);
    if (retryAttempt.ok) {
      assert.equal(retryAttempt.reconciled, true);
      assert.equal(retryAttempt.amountPaise, 15000);
    }
    assert.equal(issueCalls, 1);
  });

  it('clears stale failed pending refund and issues a fresh refund on retry', async () => {
    let pendingClaim: PendingRefundClaim | null = {
      pendingRefundId: 'bj_rfnd_failed_old',
      pendingRefundAmountPaise: 12000,
      pendingRefundReason: 'Prior attempt',
      pendingRefundCreatedAt: '2026-12-16T00:00:00.000Z',
    };
    let clearedOldId: string | null = null;
    let issueCalls = 0;

    const store: IdempotentRefundStore = {
      async recordPendingRefund(claim) {
        if (pendingClaim) {
          return { claimed: false, existing: pendingClaim };
        }
        pendingClaim = claim;
        return { claimed: true };
      },
      async clearPendingRefund(targetId) {
        if (pendingClaim?.pendingRefundId === targetId) {
          clearedOldId = targetId;
          pendingClaim = null;
        }
      },
      async fetchGatewayRefundStatus() {
        return { refundId: 'bj_rfnd_failed_old', refundStatus: 'FAILED' };
      },
      async issueGatewayRefund({ refundId }) {
        issueCalls += 1;
        return { refundId: refundId || 'bj_rfnd_new_ok', refundStatus: 'SUCCESS' };
      },
    };

    const result = await executeIdempotentCashfreeRefund(store, {
      cashfreeOrderId: 'cf_ord_retry_2',
      cashfreePaymentId: '50220011',
      amountPaise: 12000,
      reason: 'Re-issue after gateway failure',
      existingPending: pendingClaim,
    });

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.reconciled, false);
      assert.notEqual(result.refundId, 'bj_rfnd_failed_old');
      assert.equal(pendingClaim?.pendingRefundId, result.refundId);
    }
    assert.equal(clearedOldId, 'bj_rfnd_failed_old');
    assert.equal(issueCalls, 1);
  });

  it('maps OperationLockUnavailableError and MongoTransactionRequiredError to HTTP 503', async () => {
    const app = express();
    app.get('/fail-lock', () => {
      throw new OperationLockUnavailableError();
    });
    app.get('/fail-tx', () => {
      throw new MongoTransactionRequiredError();
    });
    app.use(globalErrorHandler);

    const srv = await startServer(app);
    try {
      const lockRes = await fetch(`${srv.baseUrl}/fail-lock`);
      assert.equal(lockRes.status, 503);
      const lockJson = (await lockRes.json()) as { code: string };
      assert.equal(lockJson.code, 'LOCK_UNAVAILABLE');

      const txRes = await fetch(`${srv.baseUrl}/fail-tx`);
      assert.equal(txRes.status, 503);
      const txJson = (await txRes.json()) as { code: string };
      assert.equal(txJson.code, 'TRANSACTION_REQUIRED');
    } finally {
      await srv.close();
    }
  });

  it('fails closed on acquireOrderOperationLock when DB is configured and unreachable', async () => {
    const prevUri = process.env.MONGODB_URI;
    process.env.MONGODB_URI = 'mongodb://127.0.0.1:1/barely_junk_unreachable?serverSelectionTimeoutMS=50';
    try {
      await assert.rejects(
        () => acquireOrderOperationLock('ord_fail_closed', 5000),
        (err: unknown) => err instanceof OperationLockUnavailableError
      );
    } finally {
      if (prevUri === undefined) {
        delete process.env.MONGODB_URI;
      } else {
        process.env.MONGODB_URI = prevUri;
      }
    }
  });

  it('fails closed on runMongoTransaction with requireTransaction=true outside database session', async () => {
    assert.equal(isUnsupportedTransactionError({ code: 20 }), true);
    assert.equal(
      isUnsupportedTransactionError(
        new Error('Transaction numbers are only allowed on a replica set member or mongos')
      ),
      true
    );

    const prevUri = process.env.MONGODB_URI;
    delete process.env.MONGODB_URI;
    try {
      await assert.rejects(
        () => runMongoTransaction(async () => 'should_not_run', { requireTransaction: true }),
        (err: unknown) => err instanceof MongoTransactionRequiredError
      );
    } finally {
      if (prevUri !== undefined) {
        process.env.MONGODB_URI = prevUri;
      }
    }
  });

  it('enforces https origin in production and allows http only on non-production loopback', () => {
    delete process.env.APP_URL;

    process.env.NODE_ENV = 'production';
    const prodReq = {
      protocol: 'http',
      get: (header: string) =>
        header.toLowerCase() === 'host' ? 'barelyjunk.tech' : undefined,
    } as unknown as express.Request;
    assert.equal(resolveCheckoutOrigin(prodReq), 'https://barelyjunk.tech');

    const prodLocalReq = {
      protocol: 'http',
      get: (header: string) =>
        header.toLowerCase() === 'host' ? 'localhost:3000' : undefined,
    } as unknown as express.Request;
    assert.equal(resolveCheckoutOrigin(prodLocalReq), 'https://localhost:3000');

    const badHostReq = {
      protocol: 'https',
      get: (header: string) =>
        header.toLowerCase() === 'host' ? 'evil.com/path?x=1' : undefined,
    } as unknown as express.Request;
    assert.equal(resolveCheckoutOrigin(badHostReq), 'https://barelyjunk.tech');

    process.env.NODE_ENV = 'development';
    const devLocalReq = {
      protocol: 'http',
      get: (header: string) =>
        header.toLowerCase() === 'host' ? '127.0.0.1:3000' : undefined,
    } as unknown as express.Request;
    assert.equal(resolveCheckoutOrigin(devLocalReq), 'http://127.0.0.1:3000');
  });
});
