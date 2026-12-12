import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CASHFREE_MAX_ORDER_EXPIRY_MS,
  CASHFREE_MIN_ORDER_EXPIRY_MS,
  compensateFailedGatewayOrderCreation,
  ONLINE_CHECKOUT_RESERVATION_TTL_MS,
  processCashfreeWebhook,
  releaseExpiredOnlineCheckouts,
  resolveCashfreeOrderExpiryIso,
  waitForActiveOnlineCheckoutExpirySweep,
  type OnlineCheckoutExpiryStore,
  type WebhookPaymentRecord,
  type WebhookTxStore,
} from '../routes/orderRoutes.ts';
import type { MongoCollections } from '../db/collections.ts';

interface SimOrder {
  orderId: string;
  userId: string;
  paymentMethod: 'Online Payment' | 'Cash on Delivery';
  paymentStatus: 'Pending' | 'Paid' | 'Failed' | 'Partially Refunded' | 'Refunded';
  inventoryStatus: 'reserved' | 'released' | 'shortage';
  gatewayStatus: 'ACTIVE' | 'PENDING' | 'SUCCESS' | 'FAILED' | 'refunded' | null;
  reservationExpiresAt: string | null;
  stockShortageJson: string | null;
  items: Array<{ variantId: string; quantity: number }>;
}

function createExpirySimulationHarness(
  initialOrders: SimOrder[],
  initialStock: Record<string, number>,
  options: { failOrderId?: string } = {}
) {
  const orderMap = new Map<string, SimOrder>(
    initialOrders.map((o) => [o.orderId, structuredClone(o)])
  );
  const stockMap = new Map<string, number>(Object.entries(initialStock));

  const store: OnlineCheckoutExpiryStore = {
    async findExpiredCandidates(nowIso) {
      const results = [];
      for (const order of orderMap.values()) {
        if (
          order.paymentMethod === 'Online Payment' &&
          order.paymentStatus === 'Pending' &&
          order.inventoryStatus === 'reserved' &&
          order.reservationExpiresAt !== null &&
          order.reservationExpiresAt <= nowIso
        ) {
          results.push({
            orderId: order.orderId,
            userId: order.userId,
            paymentStatus: order.paymentStatus,
            inventoryStatus: order.inventoryStatus,
            reservationExpiresAt: order.reservationExpiresAt,
          });
        }
      }
      return results;
    },

    async expireOrderTransaction(orderId, nowIso) {
      if (options.failOrderId === orderId) {
        throw new Error(`Simulated DB transaction failure for ${orderId}`);
      }

      const order = orderMap.get(orderId);
      if (!order) return false;

      if (
        order.paymentStatus !== 'Pending' ||
        (order.gatewayStatus !== null && order.gatewayStatus !== 'ACTIVE')
      ) {
        return false;
      }

      if (
        order.paymentMethod !== 'Online Payment' ||
        order.paymentStatus !== 'Pending' ||
        order.inventoryStatus !== 'reserved' ||
        !order.reservationExpiresAt ||
        order.reservationExpiresAt > nowIso
      ) {
        return false;
      }

      order.gatewayStatus = 'FAILED';
      order.paymentStatus = 'Failed';
      order.inventoryStatus = 'released';

      for (const item of order.items) {
        stockMap.set(
          item.variantId,
          (stockMap.get(item.variantId) ?? 0) + item.quantity
        );
      }

      return true;
    },
  };

  return {
    store,
    getOrder: (id: string) => orderMap.get(id),
    getStock: (variantId: string) => stockMap.get(variantId) ?? 0,
  };
}

function makeWebhookPayment(
  overrides: Partial<WebhookPaymentRecord> = {}
): WebhookPaymentRecord {
  return {
    id: 'pay_p1_1',
    orderId: 'BJ-2026-2001',
    paymentGateway: 'cashfree',
    cashfreeOrderId: 'cf_order_p1',
    cfOrderId: '1009911',
    cashfreePaymentId: '5011223344',
    paymentMethod: 'Online Payment',
    paymentChannel: 'upi',
    gatewayStatus: 'ACTIVE',
    paymentStatus: 'Pending',
    refundStatus: 'None',
    refundType: 'None',
    refundedAmountPaise: 0,
    lastRefundId: null,
    lastWebhookEventId: null,
    lastEventCreatedAt: 1000,
    verifiedAt: null,
    amountPaise: 30000,
    currency: 'INR',
    createdAt: '2026-11-17T10:00:00.000Z',
    updatedAt: '2026-11-17T10:00:00.000Z',
    ...overrides,
  };
}

function createP1WebhookHarness(initial: {
  payment: WebhookPaymentRecord;
  inventoryStatus: 'reserved' | 'released' | 'shortage';
  reservationExpiresAt?: string | null;
}) {
  let payment: WebhookPaymentRecord = { ...initial.payment };
  let orderPaymentStatus = initial.payment.paymentStatus;
  let inventoryStatus = initial.inventoryStatus;
  let reservationExpiresAt: string | null =
    initial.reservationExpiresAt === undefined
      ? '2026-11-17T10:15:00.000Z'
      : initial.reservationExpiresAt;
  const recordedEvents = new Set<string>();

  let restoreCount = 0;
  let reallocateCount = 0;
  let clearedExpiryCount = 0;

  const store: WebhookTxStore = {
    async hasWebhookEvent(eventId) {
      return recordedEvents.has(eventId);
    },
    async claimWebhookEvent(record) {
      if (recordedEvents.has(record.eventId)) return false;
      recordedEvents.add(record.eventId);
      return true;
    },
    async findTargetPayment(cfPaymentId, cfOrderId) {
      if (cfOrderId && payment.cashfreeOrderId === cfOrderId) return { ...payment };
      if (cfPaymentId && payment.cashfreePaymentId === cfPaymentId) return { ...payment };
      return null;
    },
    async updatePayment(_paymentId, patch) {
      payment = { ...payment, ...patch };
    },
    async updateOrderPaymentStatus(_orderId, nextStatus) {
      orderPaymentStatus = nextStatus;
    },
    async restoreOrderInventory() {
      restoreCount += 1;
    },
    async getOrderInventoryStatus() {
      return inventoryStatus;
    },
    async claimOrderInventoryRelease() {
      if (inventoryStatus !== 'reserved') return false;
      inventoryStatus = 'released';
      return true;
    },
    async clearOrderReservationExpiry() {
      clearedExpiryCount += 1;
      reservationExpiresAt = null;
    },
    async reallocateLateCapturedInventory() {
      reallocateCount += 1;
      reservationExpiresAt = null;
      inventoryStatus = 'shortage';
    },
  };

  return {
    store,
    getState: () => ({
      payment: { ...payment },
      orderPaymentStatus,
      inventoryStatus,
      reservationExpiresAt,
      restoreCount,
      reallocateCount,
      clearedExpiryCount,
    }),
  };
}

describe('P1 Abandoned Online Checkout Stock-Leak Prevention', () => {
  it('expires unpaid Online Payment orders after TTL and restores reserved stock once', async () => {
    const expiryIso = new Date(Date.now() - 60_000).toISOString();
    const harness = createExpirySimulationHarness(
      [
        {
          orderId: 'BJ-2026-3001',
          userId: 'usr_1',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Pending',
          inventoryStatus: 'reserved',
          gatewayStatus: 'ACTIVE',
          reservationExpiresAt: expiryIso,
          stockShortageJson: null,
          items: [
            { variantId: 'var_50g', quantity: 3 },
            { variantId: 'var_100g', quantity: 2 },
          ],
        },
      ],
      { var_50g: 7, var_100g: 4 }
    );

    assert.equal(ONLINE_CHECKOUT_RESERVATION_TTL_MS, 15 * 60 * 1000);

    const first = await releaseExpiredOnlineCheckouts(harness.store, Date.now());
    assert.deepEqual(first, { checked: 1, released: 1, errors: 0 });
    assert.equal(harness.getOrder('BJ-2026-3001')?.paymentStatus, 'Failed');
    assert.equal(harness.getOrder('BJ-2026-3001')?.inventoryStatus, 'released');
    assert.equal(harness.getStock('var_50g'), 10);
    assert.equal(harness.getStock('var_100g'), 6);

    const second = await releaseExpiredOnlineCheckouts(harness.store, Date.now());
    assert.deepEqual(second, { checked: 0, released: 0, errors: 0 });
    assert.equal(harness.getStock('var_50g'), 10);
    assert.equal(harness.getStock('var_100g'), 6);
  });

  it('never expires Paid, Partially Refunded, Refunded, Cash on Delivery, or bank-pending orders', async () => {
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 300_000).toISOString();
    const harness = createExpirySimulationHarness(
      [
        {
          orderId: 'BJ-PAID',
          userId: 'usr_1',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Paid',
          inventoryStatus: 'reserved',
          gatewayStatus: 'SUCCESS',
          reservationExpiresAt: pastIso,
          stockShortageJson: null,
          items: [{ variantId: 'var_1', quantity: 2 }],
        },
        {
          orderId: 'BJ-PARTIAL-REFUND',
          userId: 'usr_1',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Partially Refunded',
          inventoryStatus: 'reserved',
          gatewayStatus: 'SUCCESS',
          reservationExpiresAt: pastIso,
          stockShortageJson: null,
          items: [{ variantId: 'var_1', quantity: 2 }],
        },
        {
          orderId: 'BJ-REFUNDED',
          userId: 'usr_1',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Refunded',
          inventoryStatus: 'reserved',
          gatewayStatus: 'refunded',
          reservationExpiresAt: pastIso,
          stockShortageJson: null,
          items: [{ variantId: 'var_1', quantity: 2 }],
        },
        {
          orderId: 'BJ-COD',
          userId: 'usr_1',
          paymentMethod: 'Cash on Delivery',
          paymentStatus: 'Pending',
          inventoryStatus: 'reserved',
          gatewayStatus: 'ACTIVE',
          reservationExpiresAt: pastIso,
          stockShortageJson: null,
          items: [{ variantId: 'var_1', quantity: 2 }],
        },
        {
          orderId: 'BJ-BANK-PENDING',
          userId: 'usr_1',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Pending',
          inventoryStatus: 'reserved',
          gatewayStatus: 'PENDING',
          reservationExpiresAt: pastIso,
          stockShortageJson: null,
          items: [{ variantId: 'var_1', quantity: 2 }],
        },
        {
          orderId: 'BJ-ACTIVE',
          userId: 'usr_1',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Pending',
          inventoryStatus: 'reserved',
          gatewayStatus: 'ACTIVE',
          reservationExpiresAt: futureIso,
          stockShortageJson: null,
          items: [{ variantId: 'var_1', quantity: 2 }],
        },
      ],
      { var_1: 5 }
    );

    const outcome = await releaseExpiredOnlineCheckouts(harness.store, Date.now());
    assert.equal(outcome.released, 0);
    assert.equal(harness.getStock('var_1'), 5);
    assert.equal(harness.getOrder('BJ-BANK-PENDING')?.paymentStatus, 'Pending');
    assert.equal(harness.getOrder('BJ-BANK-PENDING')?.inventoryStatus, 'reserved');
    assert.equal(harness.getOrder('BJ-COD')?.paymentStatus, 'Pending');
    assert.equal(harness.getOrder('BJ-PAID')?.paymentStatus, 'Paid');
  });

  it('guarantees concurrent expiry sweeps restore stock strictly once (multi-instance safety)', async () => {
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const harness = createExpirySimulationHarness(
      [
        {
          orderId: 'BJ-RACE-1',
          userId: 'usr_1',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Pending',
          inventoryStatus: 'reserved',
          gatewayStatus: 'ACTIVE',
          reservationExpiresAt: pastIso,
          stockShortageJson: null,
          items: [{ variantId: 'var_race', quantity: 5 }],
        },
      ],
      { var_race: 10 }
    );

    const [r1, r2, r3] = await Promise.all([
      releaseExpiredOnlineCheckouts(harness.store, Date.now()),
      releaseExpiredOnlineCheckouts(harness.store, Date.now()),
      releaseExpiredOnlineCheckouts(harness.store, Date.now()),
    ]);

    assert.equal(r1.released + r2.released + r3.released, 1);
    assert.equal(harness.getStock('var_race'), 15);
  });

  it('isolates per-order transaction errors so healthy expired orders still release stock', async () => {
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const harness = createExpirySimulationHarness(
      [
        {
          orderId: 'BJ-BROKEN',
          userId: 'usr_1',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Pending',
          inventoryStatus: 'reserved',
          gatewayStatus: 'ACTIVE',
          reservationExpiresAt: pastIso,
          stockShortageJson: null,
          items: [{ variantId: 'var_broken', quantity: 2 }],
        },
        {
          orderId: 'BJ-HEALTHY',
          userId: 'usr_2',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Pending',
          inventoryStatus: 'reserved',
          gatewayStatus: 'ACTIVE',
          reservationExpiresAt: pastIso,
          stockShortageJson: null,
          items: [{ variantId: 'var_healthy', quantity: 4 }],
        },
      ],
      { var_broken: 10, var_healthy: 10 },
      { failOrderId: 'BJ-BROKEN' }
    );

    const outcome = await releaseExpiredOnlineCheckouts(harness.store, Date.now());
    assert.deepEqual(outcome, { checked: 2, released: 1, errors: 1 });
    assert.equal(harness.getStock('var_broken'), 10);
    assert.equal(harness.getStock('var_healthy'), 14);
    assert.equal(harness.getOrder('BJ-HEALTHY')?.inventoryStatus, 'released');
  });

  it('handles late PAYMENT_SUCCESS_WEBHOOK after expiry by preserving Paid status and reallocating inventory cleanly', async () => {
    const harness = createP1WebhookHarness({
      payment: makeWebhookPayment({
        gatewayStatus: 'FAILED',
        paymentStatus: 'Failed',
        lastEventCreatedAt: Math.floor(Date.parse('2026-11-17T10:00:00.000Z') / 1000),
      }),
      inventoryStatus: 'released',
    });

    const outcome = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'evt_late_capture_1',
      payload: {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        event_time: '2026-11-17T10:20:00.000Z',
        data: {
          order: { order_id: 'cf_order_p1', order_amount: 300, order_currency: 'INR' },
          payment: {
            cf_payment_id: '5011223344',
            payment_amount: 300,
            payment_currency: 'INR',
            payment_status: 'SUCCESS',
            payment_group: 'upi',
          },
        },
      },
    });

    assert.deepEqual(outcome, { duplicate: false });
    const state = harness.getState();
    assert.equal(state.payment.paymentStatus, 'Paid');
    assert.equal(state.payment.gatewayStatus, 'SUCCESS');
    assert.equal(state.orderPaymentStatus, 'Paid');
    assert.equal(state.reallocateCount, 1);
    assert.equal(state.inventoryStatus, 'shortage');
    assert.equal(state.reservationExpiresAt, null);
  });

  it('does not double-restore stock when PAYMENT_FAILED_WEBHOOK arrives after expiry already released inventory', async () => {
    const harness = createP1WebhookHarness({
      payment: makeWebhookPayment({
        gatewayStatus: 'ACTIVE',
        paymentStatus: 'Pending',
        lastEventCreatedAt: Math.floor(Date.parse('2026-11-17T10:00:00.000Z') / 1000),
      }),
      inventoryStatus: 'released',
    });

    const outcome = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'evt_late_failed_1',
      payload: {
        type: 'PAYMENT_FAILED_WEBHOOK',
        event_time: '2026-11-17T10:18:00.000Z',
        data: {
          order: { order_id: 'cf_order_p1' },
          payment: {
            cf_payment_id: '5011223344',
            payment_status: 'FAILED',
          },
        },
      },
    });

    assert.deepEqual(outcome, { duplicate: false });
    const state = harness.getState();
    assert.equal(state.payment.paymentStatus, 'Failed');
    assert.equal(state.restoreCount, 0);
  });

  it('never releases stock if PAYMENT_FAILED_WEBHOOK arrives out of order after Paid', async () => {
    const harness = createP1WebhookHarness({
      payment: makeWebhookPayment({
        gatewayStatus: 'SUCCESS',
        paymentStatus: 'Paid',
        lastEventCreatedAt: Math.floor(Date.parse('2026-11-17T10:20:00.000Z') / 1000),
      }),
      inventoryStatus: 'reserved',
      reservationExpiresAt: null,
    });

    const outcome = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'evt_stale_fail_after_paid',
      payload: {
        type: 'PAYMENT_FAILED_WEBHOOK',
        event_time: '2026-11-17T10:22:00.000Z',
        data: {
          order: { order_id: 'cf_order_p1' },
          payment: {
            cf_payment_id: '5011223344',
            payment_status: 'FAILED',
          },
        },
      },
    });

    assert.deepEqual(outcome, { duplicate: false, ignored: true });
    const state = harness.getState();
    assert.equal(state.payment.paymentStatus, 'Paid');
    assert.equal(state.inventoryStatus, 'reserved');
    assert.equal(state.restoreCount, 0);
  });

  it('drains waitForActiveOnlineCheckoutExpirySweep gracefully when idle', async () => {
    await waitForActiveOnlineCheckoutExpirySweep(250);
    assert.ok(true);
  });

  it('enforces Cashfree order_expiry_time strictly above 15 min and below 30 days', () => {
    const nowMs = Date.parse('2026-12-12T10:00:00.000Z');
    const fifteenMinIso = new Date(nowMs + 15 * 60 * 1000).toISOString();
    const fiveMinIso = new Date(nowMs + 5 * 60 * 1000).toISOString();
    const thirtyMinIso = new Date(nowMs + 30 * 60 * 1000).toISOString();
    const fortyDaysIso = new Date(nowMs + 40 * 24 * 60 * 60 * 1000).toISOString();

    assert.equal(
      resolveCashfreeOrderExpiryIso(fifteenMinIso, nowMs),
      new Date(nowMs + CASHFREE_MIN_ORDER_EXPIRY_MS).toISOString()
    );
    assert.equal(
      resolveCashfreeOrderExpiryIso(fiveMinIso, nowMs),
      new Date(nowMs + CASHFREE_MIN_ORDER_EXPIRY_MS).toISOString()
    );
    assert.equal(resolveCashfreeOrderExpiryIso(thirtyMinIso, nowMs), thirtyMinIso);
    assert.equal(
      resolveCashfreeOrderExpiryIso(fortyDaysIso, nowMs),
      new Date(nowMs + CASHFREE_MAX_ORDER_EXPIRY_MS).toISOString()
    );
  });

  it('compensateFailedGatewayOrderCreation atomically restores variant stock and deletes tentative order, items, payment, and stockHistory', async () => {
    const orders = [
      {
        id: 'BJ-2026-9901',
        paymentStatus: 'Pending',
        inventoryStatus: 'reserved',
        status: 'Awaiting Payment',
      },
      {
        id: 'BJ-2026-OTHER',
        paymentStatus: 'Paid',
        inventoryStatus: 'reserved',
        status: 'Order Placed',
      },
    ];
    const orderItems = [
      { id: 'oi_1', orderId: 'BJ-2026-9901', variantId: 'var_50g', quantity: 3 },
      { id: 'oi_2', orderId: 'BJ-2026-9901', variantId: 'var_100g', quantity: 2 },
      { id: 'oi_3', orderId: 'BJ-2026-OTHER', variantId: 'var_50g', quantity: 1 },
    ];
    const payments = [
      { id: 'pay_9901', orderId: 'BJ-2026-9901' },
      { id: 'pay_other', orderId: 'BJ-2026-OTHER' },
    ];
    const stockHistory = [
      { id: 'sh_1', orderId: 'BJ-2026-9901' },
      { id: 'sh_2', orderId: 'BJ-2026-9901' },
      { id: 'sh_other', orderId: 'BJ-2026-OTHER' },
    ];
    const variants = [
      { id: 'var_50g', stockCount: 7 },
      { id: 'var_100g', stockCount: 4 },
    ];

    const mockCols = {
      orders: {
        async findOneAndUpdate(
          filter: { id: string; paymentStatus: string; inventoryStatus: string },
          update: { $set: Record<string, unknown> }
        ) {
          const match = orders.find(
            (o) =>
              o.id === filter.id &&
              o.paymentStatus === filter.paymentStatus &&
              o.inventoryStatus === filter.inventoryStatus
          );
          if (!match) return null;
          Object.assign(match, update.$set);
          return { id: match.id };
        },
        async deleteOne(filter: { id: string }) {
          const idx = orders.findIndex((o) => o.id === filter.id);
          if (idx >= 0) orders.splice(idx, 1);
          return { deletedCount: idx >= 0 ? 1 : 0 };
        },
      },
      orderItems: {
        find(filter: { orderId: string }) {
          return {
            async toArray() {
              return orderItems.filter((i) => i.orderId === filter.orderId);
            },
          };
        },
        async deleteMany(filter: { orderId: string }) {
          for (let i = orderItems.length - 1; i >= 0; i--) {
            if (orderItems[i].orderId === filter.orderId) orderItems.splice(i, 1);
          }
          return { deletedCount: 0 };
        },
      },
      productVariants: {
        async updateOne(filter: { id: string }, update: { $inc: { stockCount: number } }) {
          const v = variants.find((item) => item.id === filter.id);
          if (v) v.stockCount += update.$inc.stockCount;
          return { modifiedCount: v ? 1 : 0 };
        },
      },
      stockHistory: {
        async deleteMany(filter: { orderId: string }) {
          for (let i = stockHistory.length - 1; i >= 0; i--) {
            if (stockHistory[i].orderId === filter.orderId) stockHistory.splice(i, 1);
          }
          return { deletedCount: 0 };
        },
      },
      payments: {
        async deleteOne(filter: { id: string; orderId: string }) {
          const idx = payments.findIndex(
            (p) => p.id === filter.id && p.orderId === filter.orderId
          );
          if (idx >= 0) payments.splice(idx, 1);
          return { deletedCount: idx >= 0 ? 1 : 0 };
        },
      },
    } as unknown as MongoCollections;

    const fakeTx = (async <T>(fn: (session: undefined) => Promise<T>): Promise<T> =>
      fn(undefined)) as unknown as Parameters<typeof compensateFailedGatewayOrderCreation>[3];

    await compensateFailedGatewayOrderCreation(
      'BJ-2026-9901',
      'pay_9901',
      mockCols,
      fakeTx
    );

    assert.equal(variants.find((v) => v.id === 'var_50g')?.stockCount, 10);
    assert.equal(variants.find((v) => v.id === 'var_100g')?.stockCount, 6);
    assert.equal(orders.length, 1);
    assert.equal(orders[0].id, 'BJ-2026-OTHER');
    assert.equal(orderItems.length, 1);
    assert.equal(payments.length, 1);
    assert.equal(stockHistory.length, 1);

    // Calling again or targeting an already-Paid order must be a strict no-op
    await compensateFailedGatewayOrderCreation(
      'BJ-2026-OTHER',
      'pay_other',
      mockCols,
      fakeTx
    );
    assert.equal(variants.find((v) => v.id === 'var_50g')?.stockCount, 10);
    assert.equal(orders.length, 1);
    assert.equal(orderItems.length, 1);
    assert.equal(payments.length, 1);
    assert.equal(stockHistory.length, 1);
  });
});
