import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sanitizeStoredCartItems } from '../../../frontend/src/utils/cartStorage.ts';
import { buildOtpEmailContent, escapeEmailHtml } from '../services/config.ts';
import {
  cancelAdminOrderWithGuard,
  InvalidOrderCancelError,
  resolveRefundGatewayExecution,
} from '../routes/adminRoutes.ts';

describe('Phase 1 — Cart Initialization, OTP HTML Escaping & Production Refund Guards', () => {
  it('starts empty for new or malformed local storage and sanitizes valid guest cart items', () => {
    assert.deepEqual(sanitizeStoredCartItems(undefined), []);
    assert.deepEqual(sanitizeStoredCartItems(null), []);
    assert.deepEqual(sanitizeStoredCartItems('not-an-array'), []);
    assert.deepEqual(
      sanitizeStoredCartItems([
        { productId: '', packSize: '100g', quantity: 1 },
        { productId: 'p1', packSize: '500g', quantity: 2 },
        { productId: 'p1', packSize: '100g', quantity: 0 },
      ]),
      []
    );

    assert.deepEqual(
      sanitizeStoredCartItems([
        { productId: 'makhana-sour-cream-onion', packSize: '100g', quantity: 2 },
        { productId: 'makhana-sour-cream-onion', packSize: '100g', quantity: 3 },
      ]),
      [{ productId: 'makhana-sour-cream-onion', packSize: '100g', quantity: 5 }]
    );
  });

  it('escapes HTML and script injection payloads in OTP verification emails', () => {
    const xssUsername = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
    const content = buildOtpEmailContent({
      code: '482910',
      username: xssUsername,
      purpose: 'signup',
    });

    assert.equal(escapeEmailHtml('<"&>\''), '&lt;&quot;&amp;&gt;&#39;');
    assert.equal(content.html.includes('<script>'), false);
    assert.equal(content.html.includes('<img'), false);
    assert.match(content.html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
    assert.match(content.html, /482910/);
  });

  it('fails closed in production when Razorpay is unconfigured or razorpayPaymentId is missing', async () => {
    const missingCredsProd = await resolveRefundGatewayExecution({
      liveGatewayConfigured: false,
      isProduction: true,
      razorpayPaymentId: null,
      amountPaise: 15000,
      issueGatewayRefund: async () => ({ refundId: 'should_not_run' }),
    });
    assert.equal(missingCredsProd.ok, false);
    if (!missingCredsProd.ok) {
      assert.equal(missingCredsProd.status, 503);
      assert.equal(missingCredsProd.code, 'RAZORPAY_NOT_CONFIGURED');
    }

    const missingPaymentIdProd = await resolveRefundGatewayExecution({
      liveGatewayConfigured: true,
      isProduction: true,
      razorpayPaymentId: null,
      amountPaise: 15000,
      issueGatewayRefund: async () => ({ refundId: 'should_not_run' }),
    });
    assert.equal(missingPaymentIdProd.ok, false);
    if (!missingPaymentIdProd.ok) {
      assert.equal(missingPaymentIdProd.status, 409);
      assert.equal(missingPaymentIdProd.code, 'MISSING_RAZORPAY_PAYMENT_ID');
    }

    const liveSuccessProd = await resolveRefundGatewayExecution({
      liveGatewayConfigured: true,
      isProduction: true,
      razorpayPaymentId: 'pay_live_123',
      amountPaise: 15000,
      issueGatewayRefund: async () => ({ refundId: 'rfnd_live_999' }),
    });
    assert.deepEqual(liveSuccessProd, { ok: true, refundId: 'rfnd_live_999' });

    const devSimulated = await resolveRefundGatewayExecution({
      liveGatewayConfigured: false,
      isProduction: false,
      razorpayPaymentId: null,
      amountPaise: 15000,
      issueGatewayRefund: async () => ({ refundId: 'should_not_run' }),
    });
    assert.equal(devSimulated.ok, true);
    if (devSimulated.ok) {
      assert.match(devSimulated.refundId, /^rfnd_local_/);
    }
  });

  it('refuses order cancellation refund fallback in production when razorpayPaymentId is missing', async () => {
    await assert.rejects(
      () =>
        cancelAdminOrderWithGuard(
          {
            async getOrder() {
              return {
                id: 'ord_missing_rzp',
                status: 'Processing',
                inventoryStatus: 'reserved',
                stockShortageJson: null,
                paymentMethod: 'Online Payment',
                paymentStatus: 'Paid',
              };
            },
            async getPayment() {
              return {
                id: 'pay_missing_rzp',
                orderId: 'ord_missing_rzp',
                razorpayOrderId: 'order_rzp_x',
                razorpayPaymentId: null,
                gatewayStatus: 'captured',
                paymentStatus: 'Paid',
                amountPaise: 25000,
                refundedAmountPaise: 0,
              };
            },
            async issueGatewayRefund() {
              throw new Error('should not invoke Razorpay API');
            },
            async applyCancellationTx() {
              throw new Error('should not apply DB cancellation');
            },
          },
          {
            orderId: 'ord_missing_rzp',
            reason: 'Missing gateway ID',
            refundRemaining: true,
            liveGatewayConfigured: true,
            isProduction: true,
          }
        ),
      (err: unknown) =>
        err instanceof InvalidOrderCancelError && err.code === 'MISSING_RAZORPAY_PAYMENT_ID'
    );
  });
});
