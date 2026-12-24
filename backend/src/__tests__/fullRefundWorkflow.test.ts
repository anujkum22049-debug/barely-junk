import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  getRefundBalanceBreakdown,
  getRefundDisplayStatus,
  reconcilePaymentRefundLedger,
  upsertRefundLedgerEntry,
} from '../../../shared/paymentMath.ts';
import { planAdminRefundRequest } from '../routes/adminRoutes.ts';
import {
  processCashfreeWebhook,
  type WebhookPaymentRecord,
  type WebhookTxStore,
} from '../routes/orderRoutes.ts';

const NOW_ISO = '2026-12-23T12:30:00.000Z';

function makeWebhookPayment(
  overrides: Partial<WebhookPaymentRecord> = {}
): WebhookPaymentRecord {
  return {
    id: 'pay_full_1',
    orderId: 'BJ-2026-7001',
    paymentGateway: 'cashfree',
    cashfreeOrderId: 'cf_order_7001',
    cfOrderId: '770011',
    cashfreePaymentId: 'cf_pay_7001',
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
    verifiedAt: NOW_ISO,
    amountPaise: 50000,
    currency: 'INR',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ...overrides,
  };
}

function makeWebhookHarness(initialPayment: WebhookPaymentRecord) {
  let payment: WebhookPaymentRecord = {
    ...initialPayment,
    refundRecords: initialPayment.refundRecords?.map((r) => ({ ...r })) ?? [],
  };
  const events = new Set<string>();
  const store: WebhookTxStore = {
    async hasWebhookEvent(eventId) {
      return events.has(eventId);
    },
    async claimWebhookEvent(record) {
      if (events.has(record.eventId)) return false;
      events.add(record.eventId);
      return true;
    },
    async findTargetPayment(cfPaymentId, cfOrderId) {
      if (cfOrderId && payment.cashfreeOrderId === cfOrderId) return { ...payment };
      if (cfPaymentId && payment.cashfreePaymentId === cfPaymentId) return { ...payment };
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
    async updateOrderPaymentStatus() {},
    async restoreOrderInventory() {},
  };
  return {
    store,
    getPayment: () => ({
      ...payment,
      refundRecords: payment.refundRecords?.map((r) => ({ ...r })) ?? [],
    }),
  };
}

describe('Simplified Full Refund Workflow & Status Safeguards', () => {
  it('1. Full Refund mode calculates the entire ₹500 balance in one transaction without client amount', () => {
    const plan = planAdminRefundRequest(
      {
        paymentStatus: 'Paid',
        amountPaise: 50000,
        refundedAmountPaise: 0,
        refundStatus: 'None',
        refundRecords: [],
      },
      { mode: 'full' }
    );
    assert.equal(plan.ok, true);
    if (plan.ok) {
      assert.equal(plan.mode, 'full');
      assert.equal(plan.requestedPaise, 50000);
      assert.equal(plan.remainingPaise, 50000);
    }

    // Even if caller omitted both mode and amountRupees, default is full remaining balance
    const implicitFull = planAdminRefundRequest(
      {
        paymentStatus: 'Paid',
        amountPaise: 50000,
        refundedAmountPaise: 0,
        refundStatus: 'None',
      },
      {}
    );
    assert.equal(implicitFull.ok, true);
    if (implicitFull.ok) {
      assert.equal(implicitFull.mode, 'full');
      assert.equal(implicitFull.requestedPaise, 50000);
    }
  });

  it('2. Full Refund after prior partial refund refunds ONLY the remaining balance (never original total)', () => {
    const payment = {
      paymentStatus: 'Partially Refunded',
      amountPaise: 50000,
      refundedAmountPaise: 15000,
      refundStatus: 'Partially Processed',
      refundRecords: [
        {
          refundId: 'cfref_partial_1',
          amountPaise: 15000,
          status: 'SUCCESS' as const,
          source: 'admin' as const,
          createdAt: '2026-12-23T11:00:00.000Z',
          updatedAt: '2026-12-23T11:01:00.000Z',
          settledAt: '2026-12-23T11:01:00.000Z',
        },
      ],
    };

    const plan = planAdminRefundRequest(payment, { mode: 'full' });
    assert.equal(plan.ok, true);
    if (plan.ok) {
      assert.equal(plan.mode, 'full');
      assert.equal(plan.requestedPaise, 35000);
      assert.equal(plan.remainingPaise, 35000);
    }

    const breakdown = getRefundBalanceBreakdown(payment);
    assert.equal(breakdown.settledPaise, 15000);
    assert.equal(breakdown.pendingPaise, 0);
    assert.equal(breakdown.remainingRefundablePaise, 35000);

    const display = getRefundDisplayStatus(payment);
    assert.equal(display?.label, 'Partial Refund Processed');
    assert.equal(display?.hideSettledPaymentBadge, false);
  });

  it('3. Blocks any new refund while PENDING or ONHOLD (via pendingRefundId OR refundRecords)', () => {
    // Case A: pendingRefundId set (even with empty refundRecords)
    const blockedByPendingId = planAdminRefundRequest(
      {
        paymentStatus: 'Paid',
        amountPaise: 50000,
        refundedAmountPaise: 0,
        pendingRefundId: 'cfref_pending_lock',
        pendingRefundAmountPaise: 50000,
        refundRecords: [],
      },
      { mode: 'full' }
    );
    assert.equal(blockedByPendingId.ok, false);
    if (!blockedByPendingId.ok) {
      assert.equal(blockedByPendingId.status, 409);
      assert.equal(blockedByPendingId.code, 'REFUND_PENDING_IN_FLIGHT');
      assert.equal(blockedByPendingId.pendingRefundId, 'cfref_pending_lock');
    }

    // Case B: refundRecords entry is PENDING while pendingRefundId is null
    const blockedByLedgerPending = planAdminRefundRequest(
      {
        paymentStatus: 'Partially Refunded',
        amountPaise: 50000,
        refundedAmountPaise: 20000,
        pendingRefundId: null,
        refundRecords: [
          {
            refundId: 'cfref_webhook_pending',
            amountPaise: 20000,
            status: 'PENDING',
            source: 'webhook',
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            settledAt: null,
          },
        ],
      },
      { mode: 'full' }
    );
    assert.equal(blockedByLedgerPending.ok, false);
    if (!blockedByLedgerPending.ok) {
      assert.equal(blockedByLedgerPending.status, 409);
      assert.equal(blockedByLedgerPending.code, 'REFUND_PENDING_IN_FLIGHT');
      assert.equal(blockedByLedgerPending.pendingRefundId, 'cfref_webhook_pending');
    }

    // Case C: refundRecords entry is ONHOLD while pendingRefundId is null, partial mode also blocked
    const blockedByOnhold = planAdminRefundRequest(
      {
        paymentStatus: 'Paid',
        amountPaise: 50000,
        refundedAmountPaise: 50000,
        pendingRefundId: null,
        refundRecords: [
          {
            refundId: 'cfref_onhold_1',
            amountPaise: 50000,
            status: 'ONHOLD',
            source: 'webhook',
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            settledAt: null,
          },
        ],
      },
      { mode: 'partial', amountRupees: 100 }
    );
    assert.equal(blockedByOnhold.ok, false);
    if (!blockedByOnhold.ok) {
      assert.equal(blockedByOnhold.status, 409);
      assert.equal(blockedByOnhold.code, 'REFUND_PENDING_IN_FLIGHT');
      assert.equal(blockedByOnhold.pendingRefundId, 'cfref_onhold_1');
    }
  });

  it('4. Full Refund lifecycle distinguishes Initiated (never settled Refunded) -> Processed only on Cashfree SUCCESS', async () => {
    const harness = makeWebhookHarness(makeWebhookPayment());

    // Step 1: Full refund initiated (PENDING)
    await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'evt_full_pending',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:30:01Z',
        data: {
          refund: {
            order_id: 'cf_order_7001',
            refund_id: 'cfref_full_1',
            refund_amount: 500,
            refund_status: 'PENDING',
          },
        },
      },
      nowIso: NOW_ISO,
    });

    const pendingPay = harness.getPayment();
    const pendingDisplay = getRefundDisplayStatus({
      amountPaise: pendingPay.amountPaise,
      refundedAmountPaise: pendingPay.refundedAmountPaise,
      refundStatus: pendingPay.refundStatus,
      refundType: pendingPay.refundType,
      pendingRefundId: pendingPay.pendingRefundId,
      refundRecords: pendingPay.refundRecords,
    });
    assert.equal(pendingDisplay?.label, 'Full Refund Initiated');
    assert.equal(pendingDisplay?.hideSettledPaymentBadge, true);
    assert.equal(pendingDisplay?.isSettledFull, false);
    assert.equal(pendingPay.gatewayStatus, 'SUCCESS');

    // Step 2: Cashfree confirms SUCCESS -> Full Refund Processed
    await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'evt_full_success',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:30:10Z',
        data: {
          refund: {
            order_id: 'cf_order_7001',
            refund_id: 'cfref_full_1',
            refund_amount: 500,
            refund_status: 'SUCCESS',
            refund_arn: 'ARN_FULL_001',
          },
        },
      },
      nowIso: '2026-12-23T12:30:10.000Z',
    });

    const settledPay = harness.getPayment();
    const settledDisplay = getRefundDisplayStatus({
      amountPaise: settledPay.amountPaise,
      refundedAmountPaise: settledPay.refundedAmountPaise,
      refundStatus: settledPay.refundStatus,
      refundType: settledPay.refundType,
      pendingRefundId: settledPay.pendingRefundId,
      refundRecords: settledPay.refundRecords,
    });
    assert.equal(settledDisplay?.label, 'Full Refund Processed');
    assert.equal(settledDisplay?.hideSettledPaymentBadge, false);
    assert.equal(settledDisplay?.isSettledFull, true);
    assert.equal(settledPay.gatewayStatus, 'refunded');
  });

  it('5. Failed Full Refund shows Full Refund Failed, restores ₹500 balance, allows safe retry, and preserves history', async () => {
    const harness = makeWebhookHarness(
      makeWebhookPayment({
        pendingRefundId: 'cfref_full_fail_1',
        pendingRefundAmountPaise: 50000,
        refundRecords: [
          {
            refundId: 'cfref_full_fail_1',
            amountPaise: 50000,
            status: 'PENDING',
            source: 'admin',
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            settledAt: null,
          },
        ],
      })
    );

    // Fails on bank side
    await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'evt_full_failed',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:31:00Z',
        data: {
          refund: {
            order_id: 'cf_order_7001',
            refund_id: 'cfref_full_fail_1',
            refund_amount: 500,
            refund_status: 'FAILED',
          },
        },
      },
      nowIso: '2026-12-23T12:31:00.000Z',
    });

    const failedPay = harness.getPayment();
    const failedDisplay = getRefundDisplayStatus({
      amountPaise: failedPay.amountPaise,
      refundedAmountPaise: failedPay.refundedAmountPaise,
      refundStatus: failedPay.refundStatus,
      refundType: failedPay.refundType,
      pendingRefundId: failedPay.pendingRefundId,
      refundRecords: failedPay.refundRecords,
    });
    assert.equal(failedDisplay?.label, 'Full Refund Failed');
    assert.equal(failedDisplay?.hideSettledPaymentBadge, true);
    assert.equal(failedPay.refundedAmountPaise, 0);
    assert.equal(failedPay.pendingRefundId, null);

    // Retry Full Refund is now allowed for the full ₹500
    const retryPlan = planAdminRefundRequest(failedPay, { mode: 'full' });
    assert.equal(retryPlan.ok, true);
    if (retryPlan.ok) {
      assert.equal(retryPlan.mode, 'full');
      assert.equal(retryPlan.requestedPaise, 50000);
    }

    // Retry succeeds with new refund ID; prior failed record stays preserved
    await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'evt_full_retry_success',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-23T12:32:00Z',
        data: {
          refund: {
            order_id: 'cf_order_7001',
            refund_id: 'cfref_full_retry_2',
            refund_amount: 500,
            refund_status: 'SUCCESS',
          },
        },
      },
      nowIso: '2026-12-23T12:32:00.000Z',
    });

    const finalPay = harness.getPayment();
    assert.equal(finalPay.refundRecords?.length, 2);
    assert.equal(
      finalPay.refundRecords?.find((r) => r.refundId === 'cfref_full_fail_1')?.status,
      'FAILED'
    );
    assert.equal(
      finalPay.refundRecords?.find((r) => r.refundId === 'cfref_full_retry_2')?.status,
      'SUCCESS'
    );
    assert.equal(
      getRefundDisplayStatus({
        amountPaise: finalPay.amountPaise,
        refundedAmountPaise: finalPay.refundedAmountPaise,
        refundStatus: finalPay.refundStatus,
        refundType: finalPay.refundType,
        refundRecords: finalPay.refundRecords,
      })?.label,
      'Full Refund Processed'
    );
  });

  it('6. Optional Partial Refund remains supported and validates remaining balance', () => {
    const partialPlan = planAdminRefundRequest(
      {
        paymentStatus: 'Paid',
        amountPaise: 50000,
        refundedAmountPaise: 0,
        refundStatus: 'None',
      },
      { mode: 'partial', amountRupees: 125 }
    );
    assert.equal(partialPlan.ok, true);
    if (partialPlan.ok) {
      assert.equal(partialPlan.mode, 'partial');
      assert.equal(partialPlan.requestedPaise, 12500);
      assert.equal(partialPlan.remainingPaise, 50000);
    }

    const overBalance = planAdminRefundRequest(
      {
        paymentStatus: 'Partially Refunded',
        amountPaise: 50000,
        refundedAmountPaise: 40000,
        refundRecords: [
          {
            refundId: 'cfref_prev_400',
            amountPaise: 40000,
            status: 'SUCCESS',
            source: 'admin',
            createdAt: NOW_ISO,
            updatedAt: NOW_ISO,
            settledAt: NOW_ISO,
          },
        ],
      },
      { mode: 'partial', amountRupees: 150 }
    );
    assert.equal(overBalance.ok, false);
    if (!overBalance.ok) {
      assert.equal(overBalance.code, 'REFUND_EXCEEDS_BALANCE');
    }

    // Legacy pre-ledger balance compatibility check
    const legacyPlan = planAdminRefundRequest(
      {
        paymentStatus: 'Partially Refunded',
        amountPaise: 50000,
        refundedAmountPaise: 20000,
        refundStatus: 'Partially Processed',
      },
      { mode: 'full' }
    );
    assert.equal(legacyPlan.ok, true);
    if (legacyPlan.ok) {
      assert.equal(legacyPlan.requestedPaise, 30000);
    }

    // Ensure reconcilePaymentRefundLedger stays completely consistent
    const recs = upsertRefundLedgerEntry([], {
      refundId: 'cfref_p_ok',
      amountPaise: 12500,
      status: 'SUCCESS',
      source: 'admin',
      nowIso: NOW_ISO,
    }).records;
    const state = reconcilePaymentRefundLedger({ totalAmountPaise: 50000, records: recs });
    assert.equal(state.paymentStatus, 'Partially Refunded');
    assert.equal(state.refundStatus, 'Partially Processed');
  });
});
