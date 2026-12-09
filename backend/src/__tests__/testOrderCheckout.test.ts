import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express from 'express';
import type { MongoCollections } from '../db/collections.ts';
import { createOrderRouter } from '../routes/orderRoutes.ts';
import {
  buildCustomerDirectory,
  buildRefundOrderSummaries,
  cancelAdminOrderWithGuard,
  computeAdminOverviewFromAggregates,
  computeAdminOverviewMetrics,
} from '../routes/adminRoutes.ts';
import { createReviewRouter } from '../routes/reviewRoutes.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import { serializeOrder } from '../services/serializers.ts';
import { isProductEligibleForReview } from '../../../shared/reviewLogic.ts';

async function withServer(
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

function matchesQuery(doc: Record<string, unknown>, query: Record<string, unknown>): boolean {
  for (const [key, expected] of Object.entries(query)) {
    if (expected === undefined) continue;
    if (key === '$or' && Array.isArray(expected)) {
      if (!expected.some((branch) => matchesQuery(doc, branch as Record<string, unknown>))) {
        return false;
      }
      continue;
    }
    const actual = doc[key];
    if (
      typeof expected === 'object' &&
      expected !== null &&
      !Array.isArray(expected)
    ) {
      const cond = expected as Record<string, unknown>;
      if ('$ne' in cond && actual === cond.$ne) return false;
      if ('$in' in cond && Array.isArray(cond.$in) && !cond.$in.includes(actual)) {
        return false;
      }
      if ('$gte' in cond && (typeof actual !== 'number' || actual < (cond.$gte as number))) {
        return false;
      }
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

function createInMemoryCollection<T extends Record<string, unknown>>(initial: T[] = []) {
  const rows: T[] = initial.map((item) => ({ ...item }));

  const makeCursor = (items: T[]) => {
    let working = [...items];
    const cursor = {
      sort(spec: Record<string, number>) {
        const [[field, dir]] = Object.entries(spec);
        working.sort((a, b) => {
          const av = String(a[field] ?? '');
          const bv = String(b[field] ?? '');
          return dir >= 0 ? av.localeCompare(bv) : bv.localeCompare(av);
        });
        return cursor;
      },
      async toArray() {
        return working.map((item) => ({ ...item }));
      },
    };
    return cursor;
  };

  return {
    rows,
    find(query: Record<string, unknown> = {}) {
      return makeCursor(rows.filter((doc) => matchesQuery(doc, query)));
    },
    async findOne(query: Record<string, unknown> = {}) {
      const found = rows.find((doc) => matchesQuery(doc, query));
      return found ? { ...found } : null;
    },
    async insertOne(doc: T) {
      rows.push({ ...doc });
      return { acknowledged: true, insertedId: doc.id ?? '' };
    },
    async insertMany(docs: T[]) {
      for (const d of docs) rows.push({ ...d });
      return { acknowledged: true, insertedCount: docs.length };
    },
    async findOneAndUpdate(
      filter: Record<string, unknown>,
      update: { $set?: Record<string, unknown>; $inc?: Record<string, number> },
      opts?: { returnDocument?: 'before' | 'after' }
    ) {
      const idx = rows.findIndex((doc) => matchesQuery(doc, filter));
      if (idx < 0) return null;
      const before = { ...rows[idx] };
      const next: Record<string, unknown> = { ...rows[idx] };
      if (update.$set) {
        Object.assign(next, update.$set);
      }
      if (update.$inc) {
        for (const [k, delta] of Object.entries(update.$inc)) {
          next[k] = Number(next[k] ?? 0) + delta;
        }
      }
      rows[idx] = next as T;
      return opts?.returnDocument === 'after' ? { ...next } : before;
    },
    async updateOne(
      filter: Record<string, unknown>,
      update: { $set?: Record<string, unknown>; $inc?: Record<string, number> }
    ) {
      const idx = rows.findIndex((doc) => matchesQuery(doc, filter));
      if (idx < 0) return { matchedCount: 0, modifiedCount: 0 };
      const next: Record<string, unknown> = { ...rows[idx] };
      if (update.$set) Object.assign(next, update.$set);
      if (update.$inc) {
        for (const [k, delta] of Object.entries(update.$inc)) {
          next[k] = Number(next[k] ?? 0) + delta;
        }
      }
      rows[idx] = next as T;
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async deleteMany(filter: Record<string, unknown>) {
      let deleted = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (matchesQuery(rows[i], filter)) {
          rows.splice(i, 1);
          deleted += 1;
        }
      }
      return { deletedCount: deleted };
    },
  };
}

function createMockColsHarness() {
  const users = createInMemoryCollection([
    {
      id: 'usr_test_customer',
      name: 'Asha Tester',
      email: 'asha@example.com',
      phone: '9876543210',
      role: 'customer',
      providersJson: '["email-otp"]',
      createdAt: '2026-12-01T00:00:00.000Z',
    },
  ]);

  const products = createInMemoryCollection([
    {
      id: 'bj-classic-salted',
      slug: 'classic-salted-makhana',
      name: 'Classic Salted Roasted Makhana',
      shortName: 'Classic Salted',
      category: 'Makhana',
      subcategory: null,
      inStock: true,
      isActive: true,
      shortDescription: 'Lightly salted roasted fox nuts',
      fullDescription: 'Roasted crunchy makhana with rock salt.',
      ingredients: 'Fox nuts, oil, salt',
      imageKey: 'classic-salted-makhana',
      galleryKeysJson: '["classic-salted-makhana"]',
      defaultSize: '100g',
      isBestSeller: true,
      popularityScore: 95,
      isNew: false,
      dietaryJson: '["Vegetarian"]',
      nutritionJson: '[]',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ]);

  const productVariants = createInMemoryCollection([
    {
      id: 'bj-classic-salted__100g',
      productId: 'bj-classic-salted',
      packSize: '100g',
      pricePaise: 19900,
      mrpPaise: 24000,
      stockCount: 42,
      isAvailable: true,
    },
  ]);

  const orders = createInMemoryCollection<Record<string, unknown>>([]);
  const orderItems = createInMemoryCollection<Record<string, unknown>>([]);
  const payments = createInMemoryCollection<Record<string, unknown>>([]);
  const reviews = createInMemoryCollection<Record<string, unknown>>([]);
  const reviewSnoozes = createInMemoryCollection<Record<string, unknown>>([]);

  const cols = {
    users,
    products,
    productVariants,
    orders,
    orderItems,
    payments,
    reviews,
    reviewSnoozes,
  } as unknown as MongoCollections;

  return {
    cols,
    stores: {
      users,
      products,
      productVariants,
      orders,
      orderItems,
      payments,
      reviews,
    },
  };
}

const TEST_ADDRESS = {
  id: 'addr_home',
  fullName: 'Asha Tester',
  phone: '9876543210',
  pincode: '560001',
  houseBuilding: '14 Palm Meadows',
  streetArea: 'MG Road',
  landmark: 'Near Metro',
  city: 'Bengaluru',
  state: 'Karnataka',
  label: 'Home' as const,
};

const ACTIVE_STORE_SETTINGS = {
  settings: {
    storeName: 'Barely Junk',
    supportEmail: 'support@barelyjunk.in',
    supportPhone: '+91 8320462841',
    supportHours: 'Everyday · 9 AM – 9 PM',
    deliveryFeeRupees: 40,
    freeDeliveryThresholdRupees: 500,
    handlingFeeRupees: 5,
    minOrderValueRupees: 0,
    onlineReservationTtlMinutes: 15,
    lowStockThreshold: 10,
    estimatedDispatchHours: 24,
    enableOnlinePayment: false,
    isStoreOpen: true,
    closureNotice: 'Closed briefly',
    gstEnabled: true,
    gstRatePercent: 5,
    hsnCode: '21069099',
    pricesIncludeGst: true,
    serviceabilityMode: 'all' as const,
    serviceablePincodesText: '',
  },
  deliveryFeePaise: 4000,
  freeDeliveryThresholdPaise: 50000,
  handlingFeePaise: 500,
  minOrderValuePaise: 0,
  gstEnabled: true,
  gstRateBps: 500,
  hsnCode: '21069099',
  pricesIncludeGst: true,
  serviceabilityMode: 'all' as const,
  serviceablePincodesText: '',
};

describe('Development-Only Test Order Checkout Flow', () => {
  it('blocks POST /api/orders/test-checkout in production (403)', async () => {
    const harness = createMockColsHarness();
    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createOrderRouter({
        getCols: async () => harness.cols,
        runMongoTransaction: async (work) => work(undefined as never),
        requireAuthMiddleware: (req, _res, next) => {
          (req as AuthRequest).auth = {
            sessionId: 'sess_1',
            via: 'cookie',
            user: {
              id: 'usr_test_customer',
              uid: null,
              name: 'Asha Tester',
              email: 'asha@example.com',
              phone: '9876543210',
              role: 'customer',
              providersJson: '["email-otp"]',
              createdAt: '2026-12-01T00:00:00.000Z',
              updatedAt: '2026-12-01T00:00:00.000Z',
            },
          };
          next();
        },
        rateLimitMiddleware: (_req, _res, next) => next(),
        getActiveStoreSettingsFn: async () => ACTIVE_STORE_SETTINGS,
        isProductionFn: () => true,
      })
    );

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/orders/test-checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{ productId: 'bj-classic-salted', packSize: '100g', quantity: 2 }],
          address: TEST_ADDRESS,
          idempotencyKey: 'test-prod-block-1234',
          currency: 'INR',
        }),
      });
      const body = (await res.json()) as { code: string };
      assert.equal(res.status, 403);
      assert.equal(body.code, 'TEST_CHECKOUT_DISABLED_IN_PRODUCTION');
      assert.equal(harness.stores.orders.rows.length, 0);
      assert.equal(harness.stores.productVariants.rows[0].stockCount, 42);
    });
  });

  it('creates a persisted TEST ORDER with NOT CHARGED status, preserves full pricing/details, skips inventory deduction, appears in customer & admin serialized orders, and cancels cleanly', async () => {
    const harness = createMockColsHarness();
    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createOrderRouter({
        getCols: async () => harness.cols,
        runMongoTransaction: async (work) => work(undefined as never),
        requireAuthMiddleware: (req, _res, next) => {
          (req as AuthRequest).auth = {
            sessionId: 'sess_1',
            via: 'cookie',
            user: {
              id: 'usr_test_customer',
              uid: null,
              name: 'Asha Tester',
              email: 'asha@example.com',
              phone: '9876543210',
              role: 'customer',
              providersJson: '["email-otp"]',
              createdAt: '2026-12-01T00:00:00.000Z',
              updatedAt: '2026-12-01T00:00:00.000Z',
            },
          };
          next();
        },
        rateLimitMiddleware: (_req, _res, next) => next(),
        getActiveStoreSettingsFn: async () => ACTIVE_STORE_SETTINGS,
        isProductionFn: () => false,
      })
    );

    await withServer(app, async (baseUrl) => {
      const createRes = await fetch(`${baseUrl}/api/orders/test-checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{ productId: 'bj-classic-salted', packSize: '100g', quantity: 2 }],
          addressId: TEST_ADDRESS.id,
          address: TEST_ADDRESS,
          idempotencyKey: 'test-checkout-key-0001',
          currency: 'INR',
        }),
      });
      assert.equal(createRes.status, 201);
      const createdBody = (await createRes.json()) as {
        testMode: boolean;
        order: ReturnType<typeof serializeOrder>;
      };
      assert.equal(createdBody.testMode, true);
      const order = createdBody.order;
      assert.match(order.id, /^BJ-\d{4}-[A-Z0-9]{4,}$/);
      assert.equal(order.isTestOrder, true);
      assert.equal(order.status, 'Order Placed');
      assert.equal(order.paymentStatus, 'NOT CHARGED');
      assert.equal(order.inventoryStatus, 'not_deducted');
      assert.equal(order.payment?.isTestPayment, true);
      assert.equal(order.payment?.paymentStatus, 'NOT CHARGED');
      assert.equal(order.customerName, 'Asha Tester');
      assert.equal(order.customerEmail, 'asha@example.com');
      assert.equal(order.address.pincode, '560001');
      assert.equal(order.items.length, 1);
      assert.equal(order.items[0].packSize, '100g');
      assert.equal(order.items[0].quantity, 2);
      assert.equal(order.subtotal, 398);
      assert.equal(order.deliveryFee, 40);
      assert.equal(order.handlingFee, 5);
      assert.equal(order.total, 443);
      assert.equal(order.gstRatePercent, 5);
      assert.equal(order.gstMode, 'inclusive');

      // Inventory stock remains completely untouched
      assert.equal(harness.stores.productVariants.rows[0].stockCount, 42);

      // Idempotent retry replays existing order without creating duplicates
      const replayRes = await fetch(`${baseUrl}/api/orders/test-checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{ productId: 'bj-classic-salted', packSize: '100g', quantity: 2 }],
          addressId: TEST_ADDRESS.id,
          address: TEST_ADDRESS,
          idempotencyKey: 'test-checkout-key-0001',
          currency: 'INR',
        }),
      });
      assert.equal(replayRes.status, 200);
      const replayBody = (await replayRes.json()) as {
        order: ReturnType<typeof serializeOrder>;
      };
      assert.equal(replayBody.order.id, order.id);
      assert.equal(harness.stores.orders.rows.length, 1);
      assert.equal(harness.stores.productVariants.rows[0].stockCount, 42);

      // Customer GET /orders includes the test order
      const listRes = await fetch(`${baseUrl}/api/orders`);
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as {
        orders: ReturnType<typeof serializeOrder>[];
      };
      assert.equal(listBody.orders.length, 1);
      assert.equal(listBody.orders[0].id, order.id);
      assert.equal(listBody.orders[0].isTestOrder, true);
      assert.equal(listBody.orders[0].paymentStatus, 'NOT CHARGED');

      // Admin serialization (Admin Dashboard -> Orders) sees exact same order with full metadata
      const adminSerialized = serializeOrder(
        harness.stores.orders.rows[0] as never,
        harness.stores.orderItems.rows as never,
        harness.stores.payments.rows[0] as never,
        harness.stores.users.rows[0] as never
      );
      assert.equal(adminSerialized.id, order.id);
      assert.equal(adminSerialized.isTestOrder, true);
      assert.equal(adminSerialized.paymentStatus, 'NOT CHARGED');
      assert.equal(adminSerialized.inventoryStatus, 'not_deducted');
      assert.equal(adminSerialized.total, 443);

      // Customer cancellation leaves stock untouched and does not touch inventoryStatus
      const cancelRes = await fetch(`${baseUrl}/api/orders/${order.id}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Finished checkout verification' }),
      });
      assert.equal(cancelRes.status, 200);
      const cancelBody = (await cancelRes.json()) as {
        restoredUnits: number;
        order: ReturnType<typeof serializeOrder>;
      };
      assert.equal(cancelBody.restoredUnits, 0);
      assert.equal(cancelBody.order.status, 'Cancelled');
      assert.equal(cancelBody.order.inventoryStatus, 'not_deducted');
      assert.equal(harness.stores.productVariants.rows[0].stockCount, 42);
    });
  });

  it('excludes test orders from overview revenue, paid-order counts, customer spend stats, refunds, and verified ratings', async () => {
    const overview = computeAdminOverviewMetrics({
      orders: [
        {
          id: 'BJ-2026-REAL',
          status: 'Completed',
          inventoryStatus: 'reserved',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Paid',
          totalPaise: 50000,
          isTestOrder: false,
        },
        {
          id: 'BJ-2026-TEST',
          status: 'Completed',
          inventoryStatus: 'not_deducted',
          paymentMethod: 'Online Payment',
          paymentStatus: 'NOT CHARGED',
          totalPaise: 99900,
          isTestOrder: true,
        },
      ],
      payments: [
        { orderId: 'BJ-2026-REAL', refundedAmountPaise: 0 },
        { orderId: 'BJ-2026-TEST', refundedAmountPaise: 0 },
      ],
      reviews: [],
      products: [],
      variants: [],
      users: [{ role: 'customer' }],
      lowStockThreshold: 10,
    });

    assert.equal(overview.totalOrdersCount, 2);
    assert.equal(overview.paidOrdersCount, 1);
    assert.equal(overview.grossRevenueRupees, 500);
    assert.equal(overview.netRevenueRupees, 500);
    assert.equal(overview.totalRevenueRupees, 500);

    const aggOverview = computeAdminOverviewFromAggregates({
      orderAggregates: [
        {
          status: 'Completed',
          inventoryStatus: 'reserved',
          paymentStatus: 'Paid',
          isTestOrder: false,
          count: 1,
          totalPaise: 50000,
          refundedPaise: 0,
        },
        {
          status: 'Order Placed',
          inventoryStatus: 'not_deducted',
          paymentStatus: 'NOT CHARGED',
          isTestOrder: true,
          count: 3,
          totalPaise: 250000,
          refundedPaise: 0,
        },
      ],
      reviewCounts: [],
      userCounts: [{ role: 'customer', count: 1 }],
      products: [],
      variants: [],
      lowStockThreshold: 10,
    });

    assert.equal(aggOverview.totalOrdersCount, 4);
    assert.equal(aggOverview.paidOrdersCount, 1);
    assert.equal(aggOverview.netRevenueRupees, 500);

    const directory = buildCustomerDirectory(
      [
        {
          id: 'usr_1',
          name: 'Asha',
          email: 'asha@example.com',
          phone: '9876543210',
          role: 'customer',
          providersJson: '[]',
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      [
        {
          id: 'BJ-2026-REAL',
          userId: 'usr_1',
          paymentStatus: 'Paid',
          totalPaise: 50000,
          createdAt: '2026-12-02T00:00:00.000Z',
          isTestOrder: false,
        },
        {
          id: 'BJ-2026-TEST',
          userId: 'usr_1',
          paymentStatus: 'NOT CHARGED',
          totalPaise: 99900,
          createdAt: '2026-12-03T00:00:00.000Z',
          isTestOrder: true,
        },
      ],
      []
    );

    assert.equal(directory[0].orderCount, 2);
    assert.equal(directory[0].paidOrderCount, 1);
    assert.equal(directory[0].totalPaidSpendRupees, 500);
    assert.equal(directory[0].totalRefundedRupees, 0);

    const refundSummaries = buildRefundOrderSummaries({
      orders: [
        {
          id: 'BJ-2026-TEST',
          userId: 'usr_1',
          idempotencyKey: 'k',
          status: 'Order Placed',
          inventoryStatus: 'not_deducted',
          reservationExpiresAt: null,
          stockShortageJson: null,
          paymentMethod: 'Online Payment',
          paymentStatus: 'Paid', // Even if mislabeled, isTestOrder filters it out
          isTestOrder: true,
          subtotalPaise: 10000,
          taxPaise: 0,
          gstRateBps: 0,
          hsnCode: '',
          gstMode: 'disabled',
          deliveryFeePaise: 0,
          handlingFeePaise: 0,
          totalPaise: 10000,
          currency: 'INR',
          shippingAddressJson: JSON.stringify(TEST_ADDRESS),
          trackingCourier: null,
          trackingNumber: null,
          trackingUrl: null,
          dispatchedAt: null,
          placedAt: '09 Dec 2026',
          completedAt: null,
          cancelledAt: null,
          cancellationReason: null,
          createdAt: '2026-12-09T00:00:00.000Z',
          updatedAt: '2026-12-09T00:00:00.000Z',
        },
      ],
      itemsByOrder: new Map(),
      paymentByOrder: new Map(),
      userById: new Map(),
      auditRows: [],
    });
    assert.equal(refundSummaries.length, 0);

    // Admin cancel guard never calls Razorpay gateway refund for test orders
    let gatewayCalled = false;
    const cancelResult = await cancelAdminOrderWithGuard(
      {
        async getOrder() {
          return {
            id: 'BJ-2026-TEST',
            status: 'Order Placed',
            inventoryStatus: 'not_deducted',
            stockShortageJson: null,
            paymentMethod: 'Online Payment',
            paymentStatus: 'NOT CHARGED',
            isTestOrder: true,
          };
        },
        async getPayment() {
          return {
            id: 'pay_test_1',
            orderId: 'BJ-2026-TEST',
            razorpayOrderId: null,
            razorpayPaymentId: null,
            gatewayStatus: null,
            paymentStatus: 'NOT CHARGED',
            amountPaise: 44300,
            refundedAmountPaise: 0,
            isTestPayment: true,
          };
        },
        async issueGatewayRefund() {
          gatewayCalled = true;
          return { refundId: 'rfnd_should_not_run' };
        },
        async applyCancellationTx() {
          return { restoredUnits: 0, inventoryTransition: 'unchanged' };
        },
      },
      {
        orderId: 'BJ-2026-TEST',
        reason: 'Cleanup dev test order',
        refundRemaining: true,
        liveGatewayConfigured: true,
        isProduction: true,
      }
    );
    assert.equal(gatewayCalled, false);
    assert.equal(cancelResult.cancelled, true);
    assert.equal(cancelResult.refundId, undefined);

    // Verified rating eligibility excludes completed test orders
    assert.equal(
      isProductEligibleForReview(
        [
          {
            id: 'BJ-2026-TEST',
            customerName: 'Asha Tester',
            customerEmail: 'asha@example.com',
            customerPhone: '9876543210',
            address: TEST_ADDRESS,
            items: [
              {
                productId: 'bj-classic-salted',
                name: 'Classic Salted Roasted Makhana',
                image: 'img',
                packSize: '100g',
                quantity: 1,
                unitPrice: 199,
              },
            ],
            subtotal: 199,
            deliveryFee: 0,
            handlingFee: 0,
            total: 199,
            status: 'Completed',
            paymentMethod: 'Online Payment',
            paymentStatus: 'NOT CHARGED',
            isTestOrder: true,
            placedAt: '09 Dec 2026',
          },
        ],
        'bj-classic-salted',
        'asha@example.com'
      ),
      false
    );

    const harness = createMockColsHarness();
    await harness.stores.orders.insertOne({
      id: 'BJ-2026-TEST',
      userId: 'usr_test_customer',
      status: 'Completed',
      inventoryStatus: 'not_deducted',
      paymentMethod: 'Online Payment',
      paymentStatus: 'NOT CHARGED',
      isTestOrder: true,
    });
    const reviewApp = express();
    reviewApp.use(express.json());
    reviewApp.use(
      '/api/reviews',
      createReviewRouter({
        getCols: async () => harness.cols,
        runMongoTransaction: async (work) => work(undefined as never),
        requireAuthMiddleware: (req, _res, next) => {
          (req as AuthRequest).auth = {
            sessionId: 'sess_1',
            via: 'cookie',
            user: {
              id: 'usr_test_customer',
              uid: null,
              name: 'Asha Tester',
              email: 'asha@example.com',
              phone: '9876543210',
              role: 'customer',
              providersJson: '["email-otp"]',
              createdAt: '2026-12-01T00:00:00.000Z',
              updatedAt: '2026-12-01T00:00:00.000Z',
            },
          };
          next();
        },
        rateLimitMiddleware: (_req, _res, next) => next(),
      })
    );

    await withServer(reviewApp, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: 'bj-classic-salted',
          orderId: 'BJ-2026-TEST',
          rating: 5,
        }),
      });
      const body = (await res.json()) as { code: string };
      assert.equal(res.status, 403);
      assert.equal(body.code, 'TEST_ORDER_INELIGIBLE');
    });
  });
});
