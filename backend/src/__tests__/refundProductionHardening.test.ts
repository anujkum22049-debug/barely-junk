import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  normalizeRefundLedgerStatus,
  reconcilePaymentRefundLedger,
  upsertRefundLedgerEntry,
} from '../../../shared/paymentMath.ts';
import type { OrderDoc, PaymentDoc } from '../db/collections.ts';
import {
  cancelAdminOrderWithGuard,
  reconcileOrderRefundWithStore,
  resolveRefundGatewayExecution,
  type RefundReconcileStore,
} from '../routes/adminRoutes.ts';
import {
  processCashfreeWebhook,
  type WebhookPaymentRecord,
  type WebhookTxStore,
} from '../routes/orderRoutes.ts';
import {
  buildRefundUpdateEmail,
  dispatchIdempotentTransactionalEmail,
  resolveRefundEmailNotification,
  type EmailClaimStore,
  type EmailSendTransport,
} from '../services/emailService.ts';
import { executeIdempotentCashfreeRefund } from '../services/refundExecution.ts';

const NOW_ISO = '2026-12-23T12:00:00.000Z';

function makeOrderDoc(overrides: Partial<OrderDoc> = {}): OrderDoc {
  return {
    id: 'BJ-2026-9001',
    userId: 'user_1',
    idempotencyKey: 'idem_9001',
    placedAt: '2026-12-20T10:00:00.000Z',
    completedAt: null,
    cancelledAt: null,
    cancellationReason: null,
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    status: 'Order Placed',
    inventoryStatus: 'reserved',
    reservationExpiresAt: null,
    stockShortageJson: null,
    subtotalPaise: 50000,
    deliveryFeePaise: 0,
    handlingFeePaise: 0,
    taxPaise: 0,
    gstRateBps: 0,
    hsnCode: '',
    gstMode: 'disabled',
    totalPaise: 50000,
    currency: 'INR',
    shippingAddressJson: JSON.stringify({
      id: 'addr_1',
      fullName: 'Anuj Test',
      phone: '9999999999',
      pincode: '110001',
      houseBuilding: '12A',
      streetArea: 'MG Road',
      city: 'New Delhi',
      state: 'Delhi',
      label: 'Home',
    }),
    trackingCourier: null,
    trackingNumber: null,
    trackingUrl: null,
    dispatchedAt: null,
    paymentMethod: 'Online Payment',
    paymentStatus: 'Paid',
    isTestOrder: false,
    ...overrides,
  };
}

function makePaymentDoc(overrides: Partial<PaymentDoc> = {}): PaymentDoc {
  return {
    id: 'pay_9001',
    orderId: 'BJ-2026-9001',
    paymentGateway: 'cashfree',
    cashfreeOrderId: 'cf_order_9001',
    cfOrderId: '990011',
    cashfreePaymentId: 'cf_pay_9001',
    paymentMethod: 'Online Payment',
    paymentChannel: 'upi',
    gatewayStatus: 'SUCCESS',
    paymentStatus: 'Paid',
    refundStatus: 'None',
    refundType: 'None',
    refundedAmountPaise: 0,
    refundRecords: [],
    lastRefundId: null,
    pendingRefundId: null,
    pendingRefundAmountPaise: null,
    pendingRefundReason: null,
    pendingRefundCreatedAt: null,
    lastWebhookEventId: null,
    lastEventCreatedAt: 1700000000,
    verifiedAt: '2026-12-20T10:01:00.000Z',
    amountPaise: 50000,
    currency: 'INR',
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:01:00.000Z',
    isTestPayment: false,
    ...overrides,
  };
}

function toWebhookPayment(doc: PaymentDoc): WebhookPaymentRecord {
  return {
    id: doc.id,
    orderId: doc.orderId,
    paymentGateway: doc.paymentGateway,
    cashfreeOrderId: doc.cashfreeOrderId,
    cfOrderId: doc.cfOrderId,
    cashfreePaymentId: doc.cashfreePaymentId,
    paymentMethod: doc.paymentMethod,
    paymentChannel: doc.paymentChannel,
    gatewayStatus: doc.gatewayStatus,
    paymentStatus: doc.paymentStatus,
    refundStatus: doc.refundStatus,
    refundType: doc.refundType,
    refundedAmountPaise: doc.refundedAmountPaise,
    refundRecords: doc.refundRecords?.map((entry) => ({ ...entry })),
    lastRefundId: doc.lastRefundId,
    pendingRefundId: doc.pendingRefundId,
    pendingRefundAmountPaise: doc.pendingRefundAmountPaise,
    pendingRefundReason: doc.pendingRefundReason,
    pendingRefundCreatedAt: doc.pendingRefundCreatedAt,
    lastWebhookEventId: doc.lastWebhookEventId,
    lastEventCreatedAt: doc.lastEventCreatedAt,
    verifiedAt: doc.verifiedAt,
    amountPaise: doc.amountPaise,
    currency: doc.currency,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function createSharedHarness(initialOrder: OrderDoc, initialPayment: PaymentDoc) {
  let order: OrderDoc = { ...initialOrder };
  let payment: PaymentDoc = {
    ...initialPayment,
    refundRecords: initialPayment.refundRecords?.map((r) => ({ ...r })) ?? [],
  };
  const events = new Set<string>();
  const audits: Record<string, unknown>[] = [];
  let forceNextCasMissCount = 0;

  const webhookStore: WebhookTxStore = {
    async hasWebhookEvent(eventId) {
      return events.has(eventId);
    },
    async claimWebhookEvent(record) {
      if (events.has(record.eventId)) return false;
      events.add(record.eventId);
      return true;
    },
    async findTargetPayment(cfPaymentId, cfOrderId) {
      if (cfOrderId && payment.cashfreeOrderId === cfOrderId) return toWebhookPayment(payment);
      if (cfPaymentId && payment.cashfreePaymentId === cfPaymentId) return toWebhookPayment(payment);
      return null;
    },
    async updatePayment(_id, patch) {
      payment = {
        ...payment,
        ...patch,
        refundRecords: patch.refundRecords
          ? patch.refundRecords.map((r) => ({ ...r }))
          : payment.refundRecords,
      };
    },
    async updateOrderPaymentStatus(_orderId, nextStatus, nowIso) {
      order = { ...order, paymentStatus: nextStatus, updatedAt: nowIso };
    },
    async restoreOrderInventory() {},
  };

  function makeReconcileStore(
    fetchGatewayRefundStatus: RefundReconcileStore['fetchGatewayRefundStatus']
  ): RefundReconcileStore {
    return {
      async readOrderAndPayment() {
        return {
          order: { ...order },
          payment: {
            ...payment,
            refundRecords: payment.refundRecords?.map((r) => ({ ...r })) ?? [],
          },
        };
      },
      fetchGatewayRefundStatus,
      async runInTransaction(fn) {
        return fn({
          async readOrderAndPayment() {
            return {
              order: { ...order },
              payment: {
                ...payment,
                refundRecords: payment.refundRecords?.map((r) => ({ ...r })) ?? [],
              },
            };
          },
          async compareAndSwapPayment({
            paymentId,
            expectedUpdatedAt,
            expectedRefundedAmountPaise,
            set,
          }) {
            if (forceNextCasMissCount > 0) {
              forceNextCasMissCount -= 1;
              return null;
            }
            if (
              payment.id !== paymentId ||
              payment.updatedAt !== expectedUpdatedAt ||
              payment.refundedAmountPaise !== expectedRefundedAmountPaise
            ) {
              return null;
            }
            payment = {
              ...payment,
              ...set,
              refundRecords: set.refundRecords
                ? set.refundRecords.map((r) => ({ ...r }))
                : payment.refundRecords,
            };
            return {
              ...payment,
              refundRecords: payment.refundRecords?.map((r) => ({ ...r })) ?? [],
            };
          },
          async updateOrderPaymentStatus(targetOrderId, paymentStatus, nowIso) {
            if (order.id !== targetOrderId) return null;
            order = { ...order, paymentStatus, updatedAt: nowIso };
            return { ...order };
          },
          async recordRefundAppliedEvent({ refundId, ledgerStatus }) {
            events.add(`refund_applied:${refundId}:${ledgerStatus}`);
          },
          async recordAudit(details) {
            audits.push(details);
          },
        });
      },
    };
  }

  return {
    webhookStore,
    makeReconcileStore,
    getOrder: () => ({ ...order }),
    getPayment: () => ({
      ...payment,
      refundRecords: payment.refundRecords?.map((r) => ({ ...r })) ?? [],
    }),
    getEvents: () => new Set(events),
    getAudits: () => [...audits],
    setForceCasMissCount: (count: number) => {
      forceNextCasMissCount = count;
    },
  };
}

describe('Cashfree Refund Production Hardening — All 11 Audit Regression Scenarios', () => {
  it('1. Unknown, empty, null, and missing refund statuses fail closed to PENDING (never SUCCESS)', async () => {
    const unknownStatuses: Array<string | null | undefined> = [
      undefined,
      null,
      '',
      '   ',
      'PENDING',
      'INITIATED',
      'PROCESSING',
      'IN_PROGRESS',
      'UNKNOWN_GATEWAY_STATE',
    ];

    for (const raw of unknownStatuses) {
      assert.equal(normalizeRefundLedgerStatus(raw), 'PENDING', `Expected PENDING for ${String(raw)}`);
    }
    assert.equal(normalizeRefundLedgerStatus('ONHOLD'), 'ONHOLD');
    assert.equal(normalizeRefundLedgerStatus('ON_HOLD'), 'ONHOLD');
    assert.equal(normalizeRefundLedgerStatus('FAILED'), 'FAILED');
    assert.equal(normalizeRefundLedgerStatus('CANCELLED'), 'CANCELLED');
    assert.equal(normalizeRefundLedgerStatus('CANCELED'), 'CANCELLED');
    assert.equal(normalizeRefundLedgerStatus('success'), 'SUCCESS');
    assert.equal(normalizeRefundLedgerStatus('SUCCESS'), 'SUCCESS');

    // executeIdempotentCashfreeRefund must fail closed on missing/unknown POST /refunds status
    for (const rawStatus of [undefined, '', 'PROCESSING', 'INITIATED', 'MYSTERY_STATUS']) {
      let cleared = false;
      const result = await executeIdempotentCashfreeRefund(
        {
          recordPendingRefund: async () => ({ claimed: true }),
          clearPendingRefund: async () => {
            cleared = true;
          },
          issueGatewayRefund: async ({ refundId }) => ({
            refundId: refundId ?? 'cfref_fallback',
            refundStatus: rawStatus,
          }),
        },
        {
          cashfreeOrderId: 'cf_order_9001',
          cashfreePaymentId: 'cf_pay_9001',
          amountPaise: 20000,
          nowIso: NOW_ISO,
        }
      );
      assert.equal(result.ok, true);
      if (result.ok) {
        assert.equal(result.gatewayRefundStatus, 'PENDING');
        assert.equal(result.gatewayRefundPending, true);
      }
      assert.equal(cleared, false);
    }

    // Immediate FAILED / CANCELLED from POST /refunds must clear lock and return 502 error
    let clearedOnFail = false;
    const immediateFail = await executeIdempotentCashfreeRefund(
      {
        recordPendingRefund: async () => ({ claimed: true }),
        clearPendingRefund: async () => {
          clearedOnFail = true;
        },
        issueGatewayRefund: async ({ refundId }) => ({
          refundId: refundId ?? 'cfref_fail_fallback',
          refundStatus: 'FAILED',
        }),
      },
      {
        cashfreeOrderId: 'cf_order_9001',
        cashfreePaymentId: 'cf_pay_9001',
        amountPaise: 20000,
        nowIso: NOW_ISO,
      }
    );
    assert.equal(immediateFail.ok, false);
    if (!immediateFail.ok) assert.equal(immediateFail.code, 'CASHFREE_REFUND_FAILED');
    assert.equal(clearedOnFail, true);

    // resolveRefundGatewayExecution fallback must also fail closed and reject immediate FAILED
    const fallbackUnknown = await resolveRefundGatewayExecution({
      liveGatewayConfigured: true,
      cashfreeOrderId: 'cf_order_9001',
      cashfreePaymentId: 'cf_pay_9001',
      amountPaise: 10000,
      issueGatewayRefund: async () => ({
        refundId: 'cfref_unknown',
        refundStatus: 'PROCESSING',
      }),
    });
    assert.equal(fallbackUnknown.ok, true);
    if (fallbackUnknown.ok) {
      assert.equal(fallbackUnknown.gatewayRefundStatus, 'PENDING');
      assert.equal(fallbackUnknown.gatewayRefundPending, true);
    }

    const fallbackFailed = await resolveRefundGatewayExecution({
      liveGatewayConfigured: true,
      cashfreeOrderId: 'cf_order_9001',
      cashfreePaymentId: 'cf_pay_9001',
      amountPaise: 10000,
      issueGatewayRefund: async () => ({
        refundId: 'cfref_fail',
        refundStatus: 'CANCELLED',
      }),
    });
    assert.equal(fallbackFailed.ok, false);

    // cancelAdminOrderWithGuard fallback must fail closed
    let capturedRefundStatus: string | undefined;
    await cancelAdminOrderWithGuard(
      {
        getOrder: async () => makeOrderDoc(),
        getPayment: async () => makePaymentDoc(),
        issueGatewayRefund: async () => ({
          refundId: 'cfref_cancel_unknown',
          refundStatus: '',
        }),
        applyCancellationTx: async (args) => {
          capturedRefundStatus = args.refund?.refundStatus;
          return { restoredUnits: 1, inventoryTransition: 'released' };
        },
      },
      {
        orderId: 'BJ-2026-9001',
        reason: 'Customer request',
        refundRemaining: true,
        liveGatewayConfigured: true,
        nowIso: NOW_ISO,
      }
    );
    assert.equal(capturedRefundStatus, 'Initiated');

    // Webhook with missing refund_status must stay Initiated/PENDING, never Processed
    const harness = createSharedHarness(makeOrderDoc(), makePaymentDoc());
    const whResult = await processCashfreeWebhook(harness.webhookStore, {
      eventIdHeader: 'evt_missing_status',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:00:00Z',
        data: {
          refund: {
            order_id: 'cf_order_9001',
            refund_id: 'cfref_missing_1',
            refund_amount: 200,
          },
        },
      },
      nowIso: NOW_ISO,
    });
    assert.equal(whResult.duplicate, false);
    assert.equal(harness.getPayment().refundStatus, 'Initiated');
    assert.equal(harness.getPayment().refundRecords?.[0]?.status, 'PENDING');
  });

  it('2. Simultaneous webhook and manual reconciliation preserve newer webhook update without stale overwrite', async () => {
    const harness = createSharedHarness(
      makeOrderDoc({ paymentStatus: 'Paid' }),
      makePaymentDoc({
        pendingRefundId: 'cfref_race_1',
        pendingRefundAmountPaise: 20000,
        pendingRefundReason: 'Damaged pack',
        refundRecords: [
          {
            refundId: 'cfref_race_1',
            amountPaise: 20000,
            status: 'PENDING',
            source: 'admin',
            createdAt: '2026-12-23T11:55:00.000Z',
            updatedAt: '2026-12-23T11:55:00.000Z',
            settledAt: null,
            lastEventCreatedAt: 1700000100,
          },
        ],
      })
    );

    // Cashfree GET returns stale PENDING while webhook commits SUCCESS before reconcile's tx starts
    const store = harness.makeReconcileStore(async () => {
      await processCashfreeWebhook(harness.webhookStore, {
        eventIdHeader: 'evt_race_success',
        payload: {
          type: 'REFUND_STATUS_WEBHOOK',
          event_time: '2026-12-23T12:00:05Z',
          data: {
            refund: {
              order_id: 'cf_order_9001',
              refund_id: 'cfref_race_1',
              cf_refund_id: '90001',
              refund_amount: 200,
              refund_status: 'SUCCESS',
              refund_arn: 'ARN123456',
            },
          },
        },
        nowIso: '2026-12-23T12:00:05.000Z',
      });
      return {
        refund_id: 'cfref_race_1',
        refund_status: 'PENDING',
        refund_amount: 200,
      };
    });

    const outcome = await reconcileOrderRefundWithStore(store, {
      orderId: 'BJ-2026-9001',
      requestedRefundId: 'cfref_race_1',
      actorEmail: 'admin@barelyjunk.in',
      nowIso: '2026-12-23T12:00:06.000Z',
    });

    assert.equal(outcome.ok, true);
    if (outcome.ok) {
      assert.equal(outcome.effectiveStatus, 'SUCCESS');
      assert.equal(outcome.shouldNotifyEmail, false);
    }
    assert.equal(harness.getPayment().paymentStatus, 'Partially Refunded');
    assert.equal(harness.getPayment().refundStatus, 'Partially Processed');
    assert.equal(harness.getPayment().refundedAmountPaise, 20000);
    assert.equal(harness.getPayment().pendingRefundId, null);
    assert.equal(harness.getPayment().refundRecords?.[0]?.arn, 'ARN123456');

    // Persistent optimistic concurrency failure returns clean 409 conflict instead of null crash
    harness.setForceCasMissCount(5);
    const conflictOutcome = await reconcileOrderRefundWithStore(
      harness.makeReconcileStore(async () => ({
        refund_id: 'cfref_race_1',
        refund_status: 'SUCCESS',
        refund_amount: 200,
      })),
      {
        orderId: 'BJ-2026-9001',
        requestedRefundId: 'cfref_race_1',
        maxConflictRetries: 2,
      }
    );
    assert.equal(conflictOutcome.ok, false);
    if (!conflictOutcome.ok) {
      assert.equal(conflictOutcome.status, 409);
      assert.equal(conflictOutcome.code, 'CONCURRENT_REFUND_CONFLICT');
    }
  });

  it('3. Concurrent updates involving multiple partial refunds preserve both entries and exact balance', async () => {
    const harness = createSharedHarness(
      makeOrderDoc({ paymentStatus: 'Partially Refunded' }),
      makePaymentDoc({
        paymentStatus: 'Partially Refunded',
        refundStatus: 'Initiated',
        refundType: 'Partial',
        refundedAmountPaise: 30000,
        pendingRefundId: 'cfref_part_1',
        pendingRefundAmountPaise: 15000,
        refundRecords: [
          {
            refundId: 'cfref_part_1',
            amountPaise: 15000,
            status: 'PENDING',
            source: 'admin',
            createdAt: '2026-12-23T11:50:00.000Z',
            updatedAt: '2026-12-23T11:50:00.000Z',
            settledAt: null,
          },
          {
            refundId: 'cfref_part_2',
            amountPaise: 15000,
            status: 'PENDING',
            source: 'admin',
            createdAt: '2026-12-23T11:51:00.000Z',
            updatedAt: '2026-12-23T11:51:00.000Z',
            settledAt: null,
          },
        ],
      })
    );

    const store = harness.makeReconcileStore(async () => {
      // Simulate webhook settling cfref_part_2 while reconcile is calling Cashfree for cfref_part_1
      await processCashfreeWebhook(harness.webhookStore, {
        eventIdHeader: 'evt_part_2_success',
        payload: {
          type: 'REFUND_STATUS_WEBHOOK',
          event_time: '2026-12-23T12:00:02Z',
          data: {
            refund: {
              order_id: 'cf_order_9001',
              refund_id: 'cfref_part_2',
              refund_amount: 150,
              refund_status: 'SUCCESS',
            },
          },
        },
        nowIso: '2026-12-23T12:00:02.000Z',
      });
      return {
        refund_id: 'cfref_part_1',
        refund_status: 'SUCCESS',
        refund_amount: 150,
      };
    });

    const outcome = await reconcileOrderRefundWithStore(store, {
      orderId: 'BJ-2026-9001',
      requestedRefundId: 'cfref_part_1',
      nowIso: '2026-12-23T12:00:03.000Z',
    });

    assert.equal(outcome.ok, true);
    const pay = harness.getPayment();
    assert.equal(pay.refundRecords?.length, 2);
    assert.equal(
      pay.refundRecords?.find((r) => r.refundId === 'cfref_part_1')?.status,
      'SUCCESS'
    );
    assert.equal(
      pay.refundRecords?.find((r) => r.refundId === 'cfref_part_2')?.status,
      'SUCCESS'
    );
    assert.equal(pay.refundedAmountPaise, 30000);
    assert.equal(pay.paymentStatus, 'Partially Refunded');
    assert.equal(pay.refundStatus, 'Partially Processed');
    assert.equal(pay.amountPaise - pay.refundedAmountPaise, 20000);
  });

  it('4. Invalid refund IDs are rejected without calling Cashfree or creating synthetic FAILED records; 404 protects settled refunds', async () => {
    const harness = createSharedHarness(
      makeOrderDoc(),
      makePaymentDoc({
        pendingRefundId: 'cfref_valid_pending',
        pendingRefundAmountPaise: 10000,
        refundRecords: [
          {
            refundId: 'cfref_already_settled',
            amountPaise: 10000,
            status: 'SUCCESS',
            source: 'admin',
            createdAt: '2026-12-23T11:00:00.000Z',
            updatedAt: '2026-12-23T11:01:00.000Z',
            settledAt: '2026-12-23T11:01:00.000Z',
          },
          {
            refundId: 'cfref_valid_pending',
            amountPaise: 10000,
            status: 'PENDING',
            source: 'admin',
            createdAt: '2026-12-23T11:05:00.000Z',
            updatedAt: '2026-12-23T11:05:00.000Z',
            settledAt: null,
          },
        ],
      })
    );

    let cashfreeCalled = false;
    const invalidRes = await reconcileOrderRefundWithStore(
      harness.makeReconcileStore(async () => {
        cashfreeCalled = true;
        throw Object.assign(new Error('Not Found'), { status: 404 });
      }),
      {
        orderId: 'BJ-2026-9001',
        requestedRefundId: 'cfref_arbitrary_foreign_id',
      }
    );
    assert.equal(invalidRes.ok, false);
    if (!invalidRes.ok) {
      assert.equal(invalidRes.status, 404);
      assert.equal(invalidRes.code, 'REFUND_NOT_FOUND');
    }
    assert.equal(cashfreeCalled, false);
    assert.equal(harness.getPayment().refundRecords?.length, 2);

    // 404 on an already-SUCCESS refund must NEVER downgrade it to FAILED
    const settled404Res = await reconcileOrderRefundWithStore(
      harness.makeReconcileStore(async () => {
        throw Object.assign(new Error('Not Found'), { status: 404 });
      }),
      {
        orderId: 'BJ-2026-9001',
        requestedRefundId: 'cfref_already_settled',
      }
    );
    assert.equal(settled404Res.ok, true);
    if (settled404Res.ok) {
      assert.equal(settled404Res.effectiveStatus, 'SUCCESS');
      assert.equal(settled404Res.shouldNotifyEmail, false);
    }
    assert.equal(
      harness.getPayment().refundRecords?.find((r) => r.refundId === 'cfref_already_settled')
        ?.status,
      'SUCCESS'
    );

    // 404 on a legitimate pending refund marks it FAILED and clears pending lock
    const pending404Res = await reconcileOrderRefundWithStore(
      harness.makeReconcileStore(async () => {
        throw Object.assign(new Error('Not Found'), { status: 404 });
      }),
      {
        orderId: 'BJ-2026-9001',
        requestedRefundId: 'cfref_valid_pending',
      }
    );
    assert.equal(pending404Res.ok, true);
    if (pending404Res.ok) {
      assert.equal(pending404Res.effectiveStatus, 'FAILED');
      assert.equal(pending404Res.shouldNotifyEmail, true);
    }
    assert.equal(harness.getPayment().pendingRefundId, null);
    assert.equal(harness.getPayment().refundedAmountPaise, 10000);
  });

  it('5. Duplicate FAILED and CANCELLED webhooks are deduplicated and FAILED <-> CANCELLED flips are blocked', async () => {
    const harness = createSharedHarness(
      makeOrderDoc(),
      makePaymentDoc({
        pendingRefundId: 'cfref_dup_fail',
        pendingRefundAmountPaise: 20000,
        refundRecords: [
          {
            refundId: 'cfref_dup_fail',
            amountPaise: 20000,
            status: 'PENDING',
            source: 'admin',
            createdAt: '2026-12-23T11:00:00.000Z',
            updatedAt: '2026-12-23T11:00:00.000Z',
            settledAt: null,
          },
        ],
      })
    );

    const firstFail = await processCashfreeWebhook(harness.webhookStore, {
      eventIdHeader: 'evt_fail_1',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:00:00Z',
        data: {
          refund: {
            order_id: 'cf_order_9001',
            refund_id: 'cfref_dup_fail',
            refund_amount: 200,
            refund_status: 'FAILED',
          },
        },
      },
      nowIso: NOW_ISO,
    });
    assert.equal(firstFail.duplicate, false);
    assert.equal(harness.getPayment().refundRecords?.[0]?.status, 'FAILED');
    assert.equal(harness.getPayment().refundedAmountPaise, 0);

    // Duplicate FAILED with brand-new idempotency header must still return duplicate: true
    const dupFail = await processCashfreeWebhook(harness.webhookStore, {
      eventIdHeader: 'evt_fail_2',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:00:05Z',
        data: {
          refund: {
            order_id: 'cf_order_9001',
            refund_id: 'cfref_dup_fail',
            refund_amount: 200,
            refund_status: 'FAILED',
          },
        },
      },
      nowIso: NOW_ISO,
    });
    assert.equal(dupFail.duplicate, true);

    // CANCELLED after FAILED must NOT flip FAILED -> CANCELLED
    const flipAttempt = await processCashfreeWebhook(harness.webhookStore, {
      eventIdHeader: 'evt_cancel_after_fail',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:00:10Z',
        data: {
          refund: {
            order_id: 'cf_order_9001',
            refund_id: 'cfref_dup_fail',
            refund_amount: 200,
            refund_status: 'CANCELLED',
          },
        },
      },
      nowIso: NOW_ISO,
    });
    assert.equal(flipAttempt.ignored, true);
    assert.equal(harness.getPayment().refundRecords?.[0]?.status, 'FAILED');

    // Direct ledger unit check for CANCELLED -> FAILED flip prevention too
    const ledgerFlip = upsertRefundLedgerEntry(
      [
        {
          refundId: 'cfref_cancelled_1',
          amountPaise: 10000,
          status: 'CANCELLED',
          source: 'webhook',
          createdAt: NOW_ISO,
          updatedAt: NOW_ISO,
          settledAt: null,
        },
      ],
      {
        refundId: 'cfref_cancelled_1',
        amountPaise: 10000,
        status: 'FAILED',
        source: 'webhook',
        nowIso: NOW_ISO,
      }
    );
    assert.equal(ledgerFlip.changed, false);
    assert.equal(ledgerFlip.effectiveStatus, 'CANCELLED');
  });

  it('6. Stale webhook events are rejected by per-refund lastEventCreatedAt while same-second progression succeeds', async () => {
    const start = upsertRefundLedgerEntry([], {
      refundId: 'cfref_ts_1',
      amountPaise: 15000,
      status: 'PENDING',
      source: 'webhook',
      nowIso: '2026-12-23T12:00:10.000Z',
      eventCreatedAt: 1766491210,
    });

    // Older FAILED arriving after newer PENDING must be rejected
    const staleFail = upsertRefundLedgerEntry(start.records, {
      refundId: 'cfref_ts_1',
      amountPaise: 15000,
      status: 'FAILED',
      source: 'webhook',
      nowIso: '2026-12-23T12:00:05.000Z',
      eventCreatedAt: 1766491205,
    });
    assert.equal(staleFail.changed, false);
    assert.equal(staleFail.effectiveStatus, 'PENDING');

    // Same-second PENDING -> SUCCESS must succeed
    const sameSecondSuccess = upsertRefundLedgerEntry(start.records, {
      refundId: 'cfref_ts_1',
      amountPaise: 15000,
      status: 'SUCCESS',
      source: 'webhook',
      nowIso: '2026-12-23T12:00:10.000Z',
      eventCreatedAt: 1766491210,
    });
    assert.equal(sameSecondSuccess.changed, true);
    assert.equal(sameSecondSuccess.effectiveStatus, 'SUCCESS');

    // Older PENDING arriving after SUCCESS must be rejected
    const stalePending = upsertRefundLedgerEntry(sameSecondSuccess.records, {
      refundId: 'cfref_ts_1',
      amountPaise: 15000,
      status: 'PENDING',
      source: 'webhook',
      nowIso: '2026-12-23T12:00:01.000Z',
      eventCreatedAt: 1766491201,
    });
    assert.equal(stalePending.changed, false);
    assert.equal(stalePending.effectiveStatus, 'SUCCESS');
  });

  it('7. Partial refund email accurately distinguishes Partially Processed vs Processed even with another refund in-flight', () => {
    const partialNotif = resolveRefundEmailNotification({
      orderId: 'BJ-2026-9001',
      refundId: 'cfref_p1',
      entryStatus: 'SUCCESS',
      totalOrderAmountPaise: 50000,
      refundRecords: [
        { status: 'SUCCESS', amountPaise: 20000 },
        { status: 'PENDING', amountPaise: 10000 },
      ],
    });
    assert.equal(partialNotif.statusLabel, 'Partial Refund Processed');
    assert.equal(partialNotif.emailBucket, 'processed');
    assert.equal(partialNotif.dedupKey, 'email:refund:BJ-2026-9001:cfref_p1:processed');

    const fullNotif = resolveRefundEmailNotification({
      orderId: 'BJ-2026-9001',
      refundId: 'cfref_p3',
      entryStatus: 'SUCCESS',
      totalOrderAmountPaise: 50000,
      refundRecords: [
        { status: 'SUCCESS', amountPaise: 20000 },
        { status: 'SUCCESS', amountPaise: 30000 },
      ],
    });
    assert.equal(fullNotif.statusLabel, 'Full Refund Processed');
    assert.equal(fullNotif.emailBucket, 'processed');

    const mail = buildRefundUpdateEmail({
      order: {
        id: 'BJ-2026-9001',
        customerName: 'Anuj',
        address: {
          id: 'a1',
          fullName: 'Anuj',
          phone: '9999999999',
          pincode: '110001',
          houseBuilding: '1',
          streetArea: 'Road',
          city: 'Delhi',
          state: 'Delhi',
          label: 'Home',
        },
        placedAt: NOW_ISO,
        status: 'Processing',
        items: [],
        subtotal: 500,
        deliveryFee: 0,
        total: 500,
        paymentMethod: 'Online Payment',
      },
      refundId: 'cfref_p1',
      amountRupees: 200,
      refundStatus: partialNotif.statusLabel,
      storeName: 'Barely Junk',
      supportEmail: 'support@barelyjunk.in',
    });
    assert.match(mail.subject, /Partial Refund Processed/);
    assert.match(mail.text, /partial refund.*successfully processed/i);
    assert.match(mail.html, /Partial Refund Processed/);
  });

  it('8. Failed refund email uses accurate plain-text and HTML wording (never "has been failed")', () => {
    const failNotif = resolveRefundEmailNotification({
      orderId: 'BJ-2026-9001',
      refundId: 'cfref_f1',
      entryStatus: 'FAILED',
      totalOrderAmountPaise: 50000,
    });
    assert.equal(failNotif.statusLabel, 'Full Refund Failed');
    assert.equal(failNotif.emailBucket, 'failed');

    const mail = buildRefundUpdateEmail({
      order: {
        id: 'BJ-2026-9001',
        customerName: 'Anuj',
        address: {
          id: 'a1',
          fullName: 'Anuj',
          phone: '9999999999',
          pincode: '110001',
          houseBuilding: '1',
          streetArea: 'Road',
          city: 'Delhi',
          state: 'Delhi',
          label: 'Home',
        },
        placedAt: NOW_ISO,
        status: 'Processing',
        items: [],
        subtotal: 500,
        deliveryFee: 0,
        total: 500,
        paymentMethod: 'Online Payment',
      },
      refundId: 'cfref_f1',
      amountRupees: 150.5,
      refundStatus: failNotif.statusLabel,
      storeName: 'Barely Junk',
      supportEmail: 'support@barelyjunk.in',
    });
    assert.doesNotMatch(mail.text, /has been failed/i);
    assert.match(mail.text, /could not be completed by the payment bank/i);
    assert.match(mail.text, /₹150\.50/);
    assert.match(mail.text, /refundable balance remains intact/i);
    assert.match(mail.html, /could not be completed by the payment bank/i);
  });

  it('9. Manual reconciliation triggers email on terminal transition and shares dedup key with webhooks', async () => {
    const harness = createSharedHarness(
      makeOrderDoc(),
      makePaymentDoc({
        pendingRefundId: 'cfref_rec_mail',
        pendingRefundAmountPaise: 25000,
        refundRecords: [
          {
            refundId: 'cfref_rec_mail',
            amountPaise: 25000,
            status: 'PENDING',
            source: 'admin',
            createdAt: '2026-12-23T11:50:00.000Z',
            updatedAt: '2026-12-23T11:50:00.000Z',
            settledAt: null,
          },
        ],
      })
    );

    const reconcileRes = await reconcileOrderRefundWithStore(
      harness.makeReconcileStore(async () => ({
        refund_id: 'cfref_rec_mail',
        refund_status: 'SUCCESS',
        refund_amount: 250,
      })),
      {
        orderId: 'BJ-2026-9001',
        requestedRefundId: 'cfref_rec_mail',
        actorEmail: 'admin@barelyjunk.in',
        nowIso: NOW_ISO,
      }
    );
    assert.equal(reconcileRes.ok, true);
    if (reconcileRes.ok) {
      assert.equal(reconcileRes.shouldNotifyEmail, true);
      assert.equal(reconcileRes.effectiveAmountPaise, 25000);
    }

    // Subsequent webhook with same transition is deduplicated via refund_applied:id:SUCCESS
    const lateWebhook = await processCashfreeWebhook(harness.webhookStore, {
      eventIdHeader: 'evt_after_reconcile',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:00:10Z',
        data: {
          refund: {
            order_id: 'cf_order_9001',
            refund_id: 'cfref_rec_mail',
            refund_amount: 250,
            refund_status: 'SUCCESS',
          },
        },
      },
      nowIso: '2026-12-23T12:00:10.000Z',
    });
    assert.equal(lateWebhook.duplicate, true);

    // Email claim store guarantees exactly 1 email sent across reconcile + webhook paths
    const sentEmails: string[] = [];
    const claims = new Set<string>();
    const claimStore: EmailClaimStore = {
      async claim(key) {
        if (claims.has(key)) return false;
        claims.add(key);
        return true;
      },
      async release(key) {
        claims.delete(key);
      },
    };
    const transport: EmailSendTransport = {
      async sendMail({ subject }) {
        sentEmails.push(subject);
      },
    };

    const notif = resolveRefundEmailNotification({
      orderId: 'BJ-2026-9001',
      refundId: 'cfref_rec_mail',
      entryStatus: 'SUCCESS',
      totalOrderAmountPaise: 50000,
      refundRecords: harness.getPayment().refundRecords,
    });
    const content = buildRefundUpdateEmail({
      order: {
        id: 'BJ-2026-9001',
        customerName: 'Anuj',
        address: {
          id: 'a1',
          fullName: 'Anuj',
          phone: '9999999999',
          pincode: '110001',
          houseBuilding: '1',
          streetArea: 'Road',
          city: 'Delhi',
          state: 'Delhi',
          label: 'Home',
        },
        placedAt: NOW_ISO,
        status: 'Processing',
        items: [],
        subtotal: 500,
        deliveryFee: 0,
        total: 500,
        paymentMethod: 'Online Payment',
      },
      refundId: 'cfref_rec_mail',
      amountRupees: 250,
      refundStatus: notif.statusLabel,
      storeName: 'Barely Junk',
      supportEmail: 'support@barelyjunk.in',
    });

    const send1 = await dispatchIdempotentTransactionalEmail({
      dedupKey: notif.dedupKey,
      eventName: notif.eventName,
      to: 'customer@example.com',
      content,
      claimStore,
      transport,
      smtpConfigured: true,
    });
    const send2 = await dispatchIdempotentTransactionalEmail({
      dedupKey: notif.dedupKey,
      eventName: notif.eventName,
      to: 'customer@example.com',
      content,
      claimStore,
      transport,
      smtpConfigured: true,
    });
    assert.equal(send1.status, 'sent');
    assert.equal(send2.status, 'duplicate');
    assert.equal(sentEmails.length, 1);
  });

  it('10. Failed refund followed by successful retry restores balance cleanly and preserves full history', async () => {
    const harness = createSharedHarness(makeOrderDoc(), makePaymentDoc());

    // Attempt 1 initiated
    await processCashfreeWebhook(harness.webhookStore, {
      eventIdHeader: 'evt_r1_pending',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:00:01Z',
        data: {
          refund: {
            order_id: 'cf_order_9001',
            refund_id: 'cfref_retry_1',
            refund_amount: 500,
            refund_status: 'PENDING',
          },
        },
      },
      nowIso: NOW_ISO,
    });
    assert.equal(harness.getPayment().refundedAmountPaise, 50000);
    assert.equal(harness.getPayment().refundStatus, 'Initiated');

    // Attempt 1 fails -> balance restored to 0, refundable balance back to 50000
    await processCashfreeWebhook(harness.webhookStore, {
      eventIdHeader: 'evt_r1_failed',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:00:05Z',
        data: {
          refund: {
            order_id: 'cf_order_9001',
            refund_id: 'cfref_retry_1',
            refund_amount: 500,
            refund_status: 'FAILED',
          },
        },
      },
      nowIso: NOW_ISO,
    });
    assert.equal(harness.getPayment().refundedAmountPaise, 0);
    assert.equal(harness.getPayment().paymentStatus, 'Paid');
    assert.equal(harness.getPayment().refundStatus, 'Failed');

    // Attempt 2 succeeds -> full refund settled, both R1 and R2 retained in history
    await processCashfreeWebhook(harness.webhookStore, {
      eventIdHeader: 'evt_r2_success',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:00:10Z',
        data: {
          refund: {
            order_id: 'cf_order_9001',
            refund_id: 'cfref_retry_2',
            refund_amount: 500,
            refund_status: 'SUCCESS',
          },
        },
      },
      nowIso: NOW_ISO,
    });
    const finalPay = harness.getPayment();
    assert.equal(finalPay.paymentStatus, 'Refunded');
    assert.equal(finalPay.refundStatus, 'Processed');
    assert.equal(finalPay.gatewayStatus, 'refunded');
    assert.equal(finalPay.refundedAmountPaise, 50000);
    assert.equal(finalPay.refundRecords?.length, 2);
    assert.equal(finalPay.refundRecords?.find((r) => r.refundId === 'cfref_retry_1')?.status, 'FAILED');
    assert.equal(finalPay.refundRecords?.find((r) => r.refundId === 'cfref_retry_2')?.status, 'SUCCESS');
  });

  it('11. Full refund after multiple partial refunds tracks exact remaining balance at every step', () => {
    const total = 50000;
    let records = upsertRefundLedgerEntry([], {
      refundId: 'cfref_m1',
      amountPaise: 15000,
      status: 'SUCCESS',
      source: 'admin',
      nowIso: NOW_ISO,
    }).records;

    let state = reconcilePaymentRefundLedger({ totalAmountPaise: total, records });
    assert.equal(state.paymentStatus, 'Partially Refunded');
    assert.equal(state.refundStatus, 'Partially Processed');
    assert.equal(state.refundedAmount, 15000);
    assert.equal(total - state.refundedAmount, 35000);

    records = upsertRefundLedgerEntry(records, {
      refundId: 'cfref_m2',
      amountPaise: 15000,
      status: 'SUCCESS',
      source: 'admin',
      nowIso: NOW_ISO,
    }).records;

    state = reconcilePaymentRefundLedger({ totalAmountPaise: total, records });
    assert.equal(state.paymentStatus, 'Partially Refunded');
    assert.equal(state.refundStatus, 'Partially Processed');
    assert.equal(state.refundedAmount, 30000);
    assert.equal(total - state.refundedAmount, 20000);

    records = upsertRefundLedgerEntry(records, {
      refundId: 'cfref_m3',
      amountPaise: 20000,
      status: 'PENDING',
      source: 'admin',
      nowIso: NOW_ISO,
    }).records;

    state = reconcilePaymentRefundLedger({ totalAmountPaise: total, records });
    assert.equal(state.paymentStatus, 'Refunded');
    assert.equal(state.refundStatus, 'Initiated');
    assert.equal(state.settledAmountPaise, 30000);
    assert.equal(state.pendingAmountPaise, 20000);
    assert.equal(total - state.refundedAmount, 0);

    records = upsertRefundLedgerEntry(records, {
      refundId: 'cfref_m3',
      amountPaise: 20000,
      status: 'SUCCESS',
      source: 'webhook',
      nowIso: NOW_ISO,
    }).records;

    state = reconcilePaymentRefundLedger({ totalAmountPaise: total, records });
    assert.equal(state.paymentStatus, 'Refunded');
    assert.equal(state.refundStatus, 'Processed');
    assert.equal(state.refundType, 'Full');
    assert.equal(state.settledAmountPaise, 50000);
    assert.equal(state.pendingAmountPaise, 0);
    assert.equal(total - state.refundedAmount, 0);
    assert.equal(records.length, 3);
  });
});
