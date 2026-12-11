import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import express from 'express';
import { deriveRefundState } from '../../../shared/paymentMath.ts';
import {
  cashfreeWebhookHandler,
  processCashfreeWebhook,
  type WebhookPaymentRecord,
  type WebhookTxStore,
} from '../routes/orderRoutes.ts';
import { verifyCashfreeWebhookSignature } from '../services/config.ts';

const ORIGINAL_WEBHOOK_SECRET = process.env.CASHFREE_WEBHOOK_SECRET;
const ORIGINAL_SECRET_KEY = process.env.CASHFREE_SECRET_KEY;

afterEach(() => {
  if (ORIGINAL_WEBHOOK_SECRET === undefined) {
    delete process.env.CASHFREE_WEBHOOK_SECRET;
  } else {
    process.env.CASHFREE_WEBHOOK_SECRET = ORIGINAL_WEBHOOK_SECRET;
  }
  if (ORIGINAL_SECRET_KEY === undefined) {
    delete process.env.CASHFREE_SECRET_KEY;
  } else {
    process.env.CASHFREE_SECRET_KEY = ORIGINAL_SECRET_KEY;
  }
});

function signCashfreeWebhook(rawBody: string, timestamp: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(timestamp, 'utf8'), Buffer.from(rawBody, 'utf8')]))
    .digest('base64');
}

function makePayment(overrides: Partial<WebhookPaymentRecord> = {}): WebhookPaymentRecord {
  return {
    id: 'pay_doc_1',
    orderId: 'BJ-2026-1001',
    paymentGateway: 'cashfree',
    cashfreeOrderId: 'cf_order_bj_1',
    cfOrderId: '1009988',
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
    amountPaise: 50000,
    currency: 'INR',
    createdAt: '2026-11-17T10:00:00.000Z',
    updatedAt: '2026-11-17T10:00:00.000Z',
    ...overrides,
  };
}

function createInMemoryWebhookHarness(
  initialPayment: WebhookPaymentRecord,
  initialInventoryStatus: 'reserved' | 'released' | 'shortage' = 'reserved'
) {
  let payment: WebhookPaymentRecord = { ...initialPayment };
  let orderPaymentStatus = initialPayment.paymentStatus;
  let inventoryStatus = initialInventoryStatus;
  let restoreCalls = 0;
  let reallocateCalls = 0;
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
    async updatePayment(_paymentId, patch) {
      payment = { ...payment, ...patch };
    },
    async updateOrderPaymentStatus(_orderId, nextStatus) {
      orderPaymentStatus = nextStatus;
    },
    async restoreOrderInventory() {
      restoreCalls += 1;
    },
    async getOrderInventoryStatus() {
      return inventoryStatus;
    },
    async claimOrderInventoryRelease() {
      if (inventoryStatus !== 'reserved') return false;
      inventoryStatus = 'released';
      return true;
    },
    async reallocateLateCapturedInventory() {
      reallocateCalls += 1;
      inventoryStatus = 'reserved';
    },
  };

  return {
    store,
    getState: () => ({
      payment: { ...payment },
      orderPaymentStatus,
      inventoryStatus,
      restoreCalls,
      reallocateCalls,
      eventIds: [...events],
    }),
  };
}

describe('Cashfree Production Webhook Verification, Replay Deduplication & Refunds', () => {
  it('verifies Cashfree HMAC-SHA256 base64 signatures using timestamp + rawBody and rejects tampering', () => {
    const secret = 'cf_prod_webhook_secret_12345';
    const rawBody = JSON.stringify({
      type: 'PAYMENT_SUCCESS_WEBHOOK',
      event_time: '2026-12-01T10:00:00Z',
      data: {
        order: { order_id: 'cf_order_1', order_amount: 500, order_currency: 'INR' },
        payment: { cf_payment_id: '5011223344', payment_status: 'SUCCESS', payment_amount: 500 },
      },
    });
    const ts = '1764583200';
    const validSig = signCashfreeWebhook(rawBody, ts, secret);

    assert.equal(
      verifyCashfreeWebhookSignature({
        rawBody,
        timestamp: ts,
        signature: validSig,
        secret,
      }),
      true
    );

    assert.equal(
      verifyCashfreeWebhookSignature({
        rawBody: rawBody.replace('500', '100'),
        timestamp: ts,
        signature: validSig,
        secret,
      }),
      false
    );

    assert.equal(
      verifyCashfreeWebhookSignature({
        rawBody,
        timestamp: '',
        signature: validSig,
        secret,
      }),
      false
    );
  });

  it('rejects unconfigured webhook secrets with 503 and invalid signatures/timestamps with 401', async () => {
    delete process.env.CASHFREE_WEBHOOK_SECRET;
    delete process.env.CASHFREE_SECRET_KEY;

    const app = express();
    app.post(
      '/api/webhooks/cashfree',
      express.raw({ type: 'application/json' }),
      cashfreeWebhookHandler
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const noSecretRes = await fetch(`http://127.0.0.1:${port}/api/webhooks/cashfree`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' }),
      });
      assert.equal(noSecretRes.status, 503);
      assert.equal(((await noSecretRes.json()) as { code: string }).code, 'WEBHOOK_NOT_CONFIGURED');

      process.env.CASHFREE_WEBHOOK_SECRET = 'cf_whsec_live_test_secret';

      const badSigRes = await fetch(`http://127.0.0.1:${port}/api/webhooks/cashfree`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-timestamp': '1764583200',
          'x-webhook-signature': 'invalid-base64-signature',
        },
        body: JSON.stringify({ type: 'PAYMENT_SUCCESS_WEBHOOK' }),
      });
      assert.equal(badSigRes.status, 401);
      assert.equal(((await badSigRes.json()) as { code: string }).code, 'INVALID_WEBHOOK_SIGNATURE');

      const missingTsRes = await fetch(`http://127.0.0.1:${port}/api/webhooks/cashfree`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-webhook-signature': signCashfreeWebhook('{"type":"PAYMENT_SUCCESS_WEBHOOK"}', '1764583200', 'cf_whsec_live_test_secret'),
        },
        body: '{"type":"PAYMENT_SUCCESS_WEBHOOK"}',
      });
      assert.equal(missingTsRes.status, 401);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('validates amount, currency, and order match on PAYMENT_SUCCESS_WEBHOOK and rejects tampering', async () => {
    const harness = createInMemoryWebhookHarness(
      makePayment({
        amountPaise: 50000,
        currency: 'INR',
        cashfreeOrderId: 'cf_order_bj_1',
        cashfreePaymentId: null,
      })
    );

    const mismatchAmount = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'cf_evt_bad_amt',
      payload: {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        event_time: '2026-12-01T10:05:00.000Z',
        data: {
          order: { order_id: 'cf_order_bj_1', order_amount: 100, order_currency: 'INR' },
          payment: {
            cf_payment_id: '9001122',
            payment_status: 'SUCCESS',
            payment_amount: 100,
            payment_currency: 'INR',
          },
        },
      },
    });
    assert.deepEqual(mismatchAmount, { duplicate: false, ignored: true });
    assert.equal(harness.getState().payment.paymentStatus, 'Pending');

    const badCurrency = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'cf_evt_bad_curr',
      payload: {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        event_time: '2026-12-01T10:06:00.000Z',
        data: {
          order: { order_id: 'cf_order_bj_1', order_amount: 500, order_currency: 'USD' },
          payment: {
            cf_payment_id: '9001122',
            payment_status: 'SUCCESS',
            payment_amount: 500,
            payment_currency: 'USD',
          },
        },
      },
    });
    assert.deepEqual(badCurrency, { duplicate: false, ignored: true });
    assert.equal(harness.getState().payment.paymentStatus, 'Pending');

    const validSuccess = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'cf_evt_ok_1',
      payload: {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        event_time: '2026-12-01T10:07:00.000Z',
        data: {
          order: { order_id: 'cf_order_bj_1', order_amount: 500, order_currency: 'INR' },
          payment: {
            cf_payment_id: '9001122',
            payment_status: 'SUCCESS',
            payment_amount: 500,
            payment_currency: 'INR',
            payment_group: 'upi',
          },
        },
      },
    });
    assert.deepEqual(validSuccess, { duplicate: false });
    assert.equal(harness.getState().payment.paymentStatus, 'Paid');
    assert.equal(harness.getState().payment.gatewayStatus, 'SUCCESS');
    assert.equal(harness.getState().payment.cashfreePaymentId, '9001122');

    // Replay same x-idempotency-key must return duplicate: true
    const replay = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'cf_evt_ok_1',
      payload: {
        type: 'PAYMENT_SUCCESS_WEBHOOK',
        event_time: '2026-12-01T10:07:00.000Z',
        data: {
          order: { order_id: 'cf_order_bj_1', order_amount: 500, order_currency: 'INR' },
          payment: {
            cf_payment_id: '9001122',
            payment_status: 'SUCCESS',
            payment_amount: 500,
            payment_currency: 'INR',
          },
        },
      },
    });
    assert.deepEqual(replay, { duplicate: true });
  });

  it('releases inventory atomically on PAYMENT_FAILED_WEBHOOK and PAYMENT_USER_DROPPED_WEBHOOK without double-restoring', async () => {
    const harness = createInMemoryWebhookHarness(
      makePayment({ paymentStatus: 'Pending', gatewayStatus: 'ACTIVE', lastEventCreatedAt: 1000 }),
      'reserved'
    );

    const dropped = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'cf_evt_drop_1',
      payload: {
        type: 'PAYMENT_USER_DROPPED_WEBHOOK',
        event_time: '2026-12-01T10:10:00.000Z',
        data: {
          order: { order_id: 'cf_order_bj_1' },
          payment: { cf_payment_id: '5011223344', payment_status: 'USER_DROPPED' },
        },
      },
    });
    assert.deepEqual(dropped, { duplicate: false });
    assert.equal(harness.getState().payment.paymentStatus, 'Failed');
    assert.equal(harness.getState().payment.gatewayStatus, 'USER_DROPPED');
    assert.equal(harness.getState().inventoryStatus, 'released');
    assert.equal(harness.getState().restoreCalls, 1);

    const secondFail = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'cf_evt_fail_2',
      payload: {
        type: 'PAYMENT_FAILED_WEBHOOK',
        event_time: '2026-12-01T10:11:00.000Z',
        data: {
          order: { order_id: 'cf_order_bj_1' },
          payment: { cf_payment_id: '5011223344', payment_status: 'FAILED' },
        },
      },
    });
    assert.deepEqual(secondFail, { duplicate: false });
    assert.equal(harness.getState().restoreCalls, 1);
  });

  it('prevents double-counting between admin-initiated Cashfree refunds and REFUND_STATUS_WEBHOOK', async () => {
    const harness = createInMemoryWebhookHarness(
      makePayment({
        amountPaise: 100000,
        gatewayStatus: 'SUCCESS',
        paymentStatus: 'Paid',
        refundStatus: 'Partially Processed',
        refundType: 'Partial',
        refundedAmountPaise: 30000,
        lastRefundId: 'bj_rfnd_admin_1',
        lastEventCreatedAt: 1000,
      })
    );

    // Webhook echo of the same admin refund ID must be ignored (no double subtraction)
    const echo = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'cf_evt_refund_echo',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-01T10:20:00.000Z',
        data: {
          refund: {
            refund_id: 'bj_rfnd_admin_1',
            cf_refund_id: 778899,
            order_id: 'cf_order_bj_1',
            cf_payment_id: '5011223344',
            refund_amount: 300,
            refund_status: 'SUCCESS',
          },
        },
      },
    });
    assert.deepEqual(echo, { duplicate: false, ignored: true });
    assert.equal(harness.getState().payment.refundedAmountPaise, 30000);

    // Distinct merchant dashboard partial refund adds cleanly
    const externalPartial = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'cf_evt_refund_ext_1',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-01T10:25:00.000Z',
        data: {
          refund: {
            refund_id: 'cf_dash_rfnd_2',
            order_id: 'cf_order_bj_1',
            cf_payment_id: '5011223344',
            refund_amount: 400,
            refund_status: 'SUCCESS',
          },
        },
      },
    });
    assert.deepEqual(externalPartial, { duplicate: false });
    assert.equal(harness.getState().payment.refundedAmountPaise, 70000);
    assert.equal(harness.getState().payment.paymentStatus, 'Partially Refunded');

    // Final remaining refund completes to Refunded
    const fullFinish = await processCashfreeWebhook(harness.store, {
      eventIdHeader: 'cf_evt_refund_ext_2',
      payload: {
        type: 'REFUND_STATUS_WEBHOOK',
        event_time: '2026-12-01T10:30:00.000Z',
        data: {
          refund: {
            refund_id: 'cf_dash_rfnd_3',
            order_id: 'cf_order_bj_1',
            cf_payment_id: '5011223344',
            refund_amount: 300,
            refund_status: 'SUCCESS',
          },
        },
      },
    });
    assert.deepEqual(fullFinish, { duplicate: false });
    assert.equal(harness.getState().payment.refundedAmountPaise, 100000);
    assert.equal(harness.getState().payment.paymentStatus, 'Refunded');
    assert.equal(harness.getState().orderPaymentStatus, 'Refunded');

    const capped = deriveRefundState(50000, 75000, false);
    assert.equal(capped.refundedAmount, 50000);
    assert.equal(capped.paymentStatus, 'Refunded');
  });
});
