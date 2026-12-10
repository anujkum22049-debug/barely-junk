import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, describe, it } from 'node:test';
import type { Request, Response } from 'express';
import {
  processRazorpayWebhook,
  razorpayWebhookHandler,
  type WebhookPaymentRecord,
  type WebhookTxStore,
} from '../routes/orderRoutes.ts';

const ORIGINAL_WEBHOOK_SECRET = process.env.RAZORPAY_WEBHOOK_SECRET;

afterEach(() => {
  if (ORIGINAL_WEBHOOK_SECRET === undefined) {
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
  } else {
    process.env.RAZORPAY_WEBHOOK_SECRET = ORIGINAL_WEBHOOK_SECRET;
  }
});

function createInMemoryWebhookStore(initial: {
  payment: WebhookPaymentRecord;
  preRecordedRefundIds?: string[];
}): {
  store: WebhookTxStore;
  getPayment: () => WebhookPaymentRecord;
  getOrderPaymentStatus: () => string;
  getWebhookEventCount: () => number;
} {
  let payment: WebhookPaymentRecord = { ...initial.payment };
  let orderPaymentStatus = initial.payment.paymentStatus;
  const recordedEvents = new Set<string>(
    (initial.preRecordedRefundIds ?? []).map((id) => `refund_applied:${id}`)
  );

  const store: WebhookTxStore = {
    async hasWebhookEvent(eventId) {
      return recordedEvents.has(eventId);
    },
    async claimWebhookEvent(record) {
      if (recordedEvents.has(record.eventId)) {
        return false;
      }
      recordedEvents.add(record.eventId);
      return true;
    },
    async findTargetPayment(rzpPaymentId, rzpOrderId) {
      if (rzpPaymentId && payment.razorpayPaymentId === rzpPaymentId) {
        return { ...payment };
      }
      if (rzpOrderId && payment.razorpayOrderId === rzpOrderId) {
        return { ...payment };
      }
      return null;
    },
    async updatePayment(_paymentId, patch) {
      payment = { ...payment, ...patch };
    },
    async updateOrderPaymentStatus(_orderId, nextStatus) {
      orderPaymentStatus = nextStatus;
    },
    async restoreOrderInventory() {},
  };

  return {
    store,
    getPayment: () => ({ ...payment }),
    getOrderPaymentStatus: () => orderPaymentStatus,
    getWebhookEventCount: () => recordedEvents.size,
  };
}

function makePaidPayment(
  overrides: Partial<WebhookPaymentRecord> = {}
): WebhookPaymentRecord {
  return {
    id: 'pay_1',
    orderId: 'BJ-2026-1001',
    razorpayOrderId: 'order_rzp_1',
    razorpayPaymentId: 'pay_rzp_1',
    paymentMethod: 'Online Payment',
    paymentChannel: 'upi',
    gatewayStatus: 'captured',
    paymentStatus: 'Paid',
    refundStatus: 'None',
    refundType: 'None',
    refundedAmountPaise: 0,
    lastRefundId: null,
    lastWebhookEventId: null,
    lastEventCreatedAt: 1000,
    verifiedAt: '2026-11-17T10:00:00.000Z',
    amountPaise: 30000,
    currency: 'INR',
    createdAt: '2026-11-17T10:00:00.000Z',
    updatedAt: '2026-11-17T10:00:00.000Z',
    ...overrides,
  };
}

describe('Razorpay webhook refund idempotency', () => {
  it('does not double or triple count an admin-initiated partial refund across refund.created and refund.processed', async () => {
    const harness = createInMemoryWebhookStore({
      payment: makePaidPayment({
        paymentStatus: 'Partially Refunded',
        refundStatus: 'Partially Processed',
        refundType: 'Partial',
        refundedAmountPaise: 10000,
        lastRefundId: 'rfnd_admin_1',
      }),
      preRecordedRefundIds: ['rfnd_admin_1'],
    });

    const createdRes = await processRazorpayWebhook(harness.store, {
      eventIdHeader: 'evt_refund_created_1',
      payload: {
        event: 'refund.created',
        created_at: 1010,
        payload: {
          refund: {
            entity: {
              id: 'rfnd_admin_1',
              payment_id: 'pay_rzp_1',
              amount: 10000,
              status: 'pending',
            },
          },
        },
      },
    });

    const processedRes = await processRazorpayWebhook(harness.store, {
      eventIdHeader: 'evt_refund_processed_1',
      payload: {
        event: 'refund.processed',
        created_at: 1020,
        payload: {
          refund: {
            entity: {
              id: 'rfnd_admin_1',
              payment_id: 'pay_rzp_1',
              amount: 10000,
              status: 'processed',
            },
          },
        },
      },
    });

    assert.deepEqual(createdRes, { duplicate: false, ignored: true });
    assert.deepEqual(processedRes, { duplicate: false, ignored: true });
    assert.equal(harness.getPayment().refundedAmountPaise, 10000);
    assert.equal(harness.getPayment().paymentStatus, 'Partially Refunded');
    assert.equal(harness.getOrderPaymentStatus(), 'Partially Refunded');
  });

  it('applies an external refund.created once and ignores subsequent refund.processed for the same refund ID', async () => {
    const harness = createInMemoryWebhookStore({
      payment: makePaidPayment(),
    });

    const first = await processRazorpayWebhook(harness.store, {
      eventIdHeader: 'evt_ext_created_1',
      payload: {
        event: 'refund.created',
        created_at: 1010,
        payload: {
          refund: {
            entity: {
              id: 'rfnd_ext_1',
              payment_id: 'pay_rzp_1',
              amount: 10000,
              status: 'pending',
            },
          },
        },
      },
    });

    const second = await processRazorpayWebhook(harness.store, {
      eventIdHeader: 'evt_ext_processed_1',
      payload: {
        event: 'refund.processed',
        created_at: 1020,
        payload: {
          refund: {
            entity: {
              id: 'rfnd_ext_1',
              payment_id: 'pay_rzp_1',
              amount: 10000,
              status: 'processed',
            },
          },
        },
      },
    });

    assert.deepEqual(first, { duplicate: false });
    assert.deepEqual(second, { duplicate: false, ignored: true });
    assert.equal(harness.getPayment().refundedAmountPaise, 10000);
    assert.equal(harness.getPayment().paymentStatus, 'Partially Refunded');
    assert.equal(harness.getPayment().refundType, 'Partial');
    assert.equal(harness.getOrderPaymentStatus(), 'Partially Refunded');
  });

  it('accumulates multiple distinct partial refunds accurately even with interleaved webhook deliveries', async () => {
    const harness = createInMemoryWebhookStore({
      payment: makePaidPayment({
        paymentStatus: 'Partially Refunded',
        refundStatus: 'Partially Processed',
        refundType: 'Partial',
        refundedAmountPaise: 15000,
        lastRefundId: 'rfnd_2',
      }),
      preRecordedRefundIds: ['rfnd_1', 'rfnd_2'],
    });

    await processRazorpayWebhook(harness.store, {
      eventIdHeader: 'evt_rfnd1_created',
      payload: {
        event: 'refund.created',
        created_at: 1005,
        payload: {
          refund: { entity: { id: 'rfnd_1', payment_id: 'pay_rzp_1', amount: 10000 } },
        },
      },
    });
    await processRazorpayWebhook(harness.store, {
      eventIdHeader: 'evt_rfnd1_processed',
      payload: {
        event: 'refund.processed',
        created_at: 1006,
        payload: {
          refund: { entity: { id: 'rfnd_1', payment_id: 'pay_rzp_1', amount: 10000 } },
        },
      },
    });

    assert.equal(harness.getPayment().refundedAmountPaise, 15000);
    assert.equal(harness.getPayment().paymentStatus, 'Partially Refunded');

    await processRazorpayWebhook(harness.store, {
      eventIdHeader: 'evt_rfnd3_created',
      payload: {
        event: 'refund.created',
        created_at: 1010,
        payload: {
          refund: { entity: { id: 'rfnd_3', payment_id: 'pay_rzp_1', amount: 15000 } },
        },
      },
    });
    await processRazorpayWebhook(harness.store, {
      eventIdHeader: 'evt_rfnd3_processed',
      payload: {
        event: 'refund.processed',
        created_at: 1020,
        payload: {
          refund: { entity: { id: 'rfnd_3', payment_id: 'pay_rzp_1', amount: 15000 } },
        },
      },
    });

    assert.equal(harness.getPayment().refundedAmountPaise, 30000);
    assert.equal(harness.getPayment().paymentStatus, 'Refunded');
    assert.equal(harness.getPayment().refundType, 'Full');
    assert.equal(harness.getOrderPaymentStatus(), 'Refunded');
  });

  it('deduplicates replayed webhook deliveries with the same x-razorpay-event-id', async () => {
    const harness = createInMemoryWebhookStore({
      payment: makePaidPayment(),
    });

    const payload = {
      event: 'refund.processed',
      created_at: 1050,
      payload: {
        refund: {
          entity: { id: 'rfnd_replay_1', payment_id: 'pay_rzp_1', amount: 5000 },
        },
      },
    };

    const first = await processRazorpayWebhook(harness.store, {
      eventIdHeader: 'evt_same_id',
      payload,
    });
    const replay = await processRazorpayWebhook(harness.store, {
      eventIdHeader: 'evt_same_id',
      payload,
    });

    assert.deepEqual(first, { duplicate: false });
    assert.deepEqual(replay, { duplicate: true });
    assert.equal(harness.getPayment().refundedAmountPaise, 5000);
  });

  it('rejects requests without webhook secret (503) or invalid HMAC signature (401)', async () => {
    const createMockRes = () => {
      let statusCode = 200;
      let body: unknown;
      const res = {
        status(code: number) {
          statusCode = code;
          return res;
        },
        json(data: unknown) {
          body = data;
          return res;
        },
      };
      return { res: res as unknown as Response, getStatus: () => statusCode, getBody: () => body };
    };

    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    const noSecretRes = createMockRes();
    await razorpayWebhookHandler(
      { headers: {}, body: Buffer.from('{}') } as unknown as Request,
      noSecretRes.res
    );
    assert.equal(noSecretRes.getStatus(), 503);

    process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test_secret_123456';
    const rawBody = Buffer.from(JSON.stringify({ event: 'refund.processed' }));
    const validSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(rawBody)
      .digest('hex');

    const badSigRes = createMockRes();
    await razorpayWebhookHandler(
      {
        headers: { 'x-razorpay-signature': `${validSig.slice(0, -2)}00` },
        body: rawBody,
      } as unknown as Request,
      badSigRes.res
    );
    assert.equal(badSigRes.getStatus(), 401);
  });

  it('ignores payment.captured and order.paid webhooks with mismatched amount, currency, or order ID', async () => {
    const mismatchedAmountHarness = createInMemoryWebhookStore({
      payment: makePaidPayment({
        paymentStatus: 'Pending',
        gatewayStatus: 'created',
        amountPaise: 30000,
        currency: 'INR',
      }),
    });

    const lowAmountRes = await processRazorpayWebhook(mismatchedAmountHarness.store, {
      eventIdHeader: 'evt_capture_low_amount',
      payload: {
        event: 'payment.captured',
        created_at: 2000,
        payload: {
          payment: {
            entity: {
              id: 'pay_rzp_1',
              order_id: 'order_rzp_1',
              amount: 100,
              currency: 'INR',
              status: 'captured',
            },
          },
        },
      },
    });
    assert.deepEqual(lowAmountRes, { duplicate: false, ignored: true });
    assert.equal(mismatchedAmountHarness.getPayment().paymentStatus, 'Pending');
    assert.equal(mismatchedAmountHarness.getOrderPaymentStatus(), 'Pending');

    const badCurrencyHarness = createInMemoryWebhookStore({
      payment: makePaidPayment({
        paymentStatus: 'Pending',
        gatewayStatus: 'created',
        amountPaise: 30000,
        currency: 'INR',
      }),
    });

    const usdCaptureRes = await processRazorpayWebhook(badCurrencyHarness.store, {
      eventIdHeader: 'evt_capture_usd',
      payload: {
        event: 'payment.captured',
        created_at: 2001,
        payload: {
          payment: {
            entity: {
              id: 'pay_rzp_1',
              order_id: 'order_rzp_1',
              amount: 30000,
              currency: 'USD',
              status: 'captured',
            },
          },
        },
      },
    });
    assert.deepEqual(usdCaptureRes, { duplicate: false, ignored: true });
    assert.equal(badCurrencyHarness.getPayment().paymentStatus, 'Pending');

    const mismatchedOrderHarness = createInMemoryWebhookStore({
      payment: makePaidPayment({
        paymentStatus: 'Pending',
        gatewayStatus: 'created',
        razorpayOrderId: 'order_rzp_expected',
        amountPaise: 30000,
        currency: 'INR',
      }),
    });

    const wrongOrderRes = await processRazorpayWebhook(mismatchedOrderHarness.store, {
      eventIdHeader: 'evt_capture_wrong_order',
      payload: {
        event: 'order.paid',
        created_at: 2002,
        payload: {
          payment: {
            entity: {
              id: 'pay_rzp_1',
              order_id: 'order_rzp_other',
              amount: 30000,
              currency: 'INR',
              status: 'captured',
            },
          },
        },
      },
    });
    assert.deepEqual(wrongOrderRes, { duplicate: false, ignored: true });
    assert.equal(mismatchedOrderHarness.getPayment().paymentStatus, 'Pending');

    const validOrderPaidHarness = createInMemoryWebhookStore({
      payment: makePaidPayment({
        paymentStatus: 'Pending',
        gatewayStatus: 'created',
        razorpayOrderId: 'order_rzp_1',
        amountPaise: 30000,
        currency: 'INR',
      }),
    });

    const validOrderPaidRes = await processRazorpayWebhook(validOrderPaidHarness.store, {
      eventIdHeader: 'evt_order_paid_valid',
      payload: {
        event: 'order.paid',
        created_at: 2003,
        payload: {
          order: {
            entity: {
              id: 'order_rzp_1',
              amount: 30000,
              amount_paid: 30000,
              currency: 'INR',
            },
          },
        },
      },
    });
    assert.deepEqual(validOrderPaidRes, { duplicate: false });
    assert.equal(validOrderPaidHarness.getPayment().paymentStatus, 'Paid');
    assert.equal(validOrderPaidHarness.getOrderPaymentStatus(), 'Paid');
  });
});
