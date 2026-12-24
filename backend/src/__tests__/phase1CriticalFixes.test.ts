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
        { productId: 'p1', packSize: '   ', quantity: 2 },
        { productId: 'p1', packSize: 'x'.repeat(40), quantity: 2 },
        { productId: 'p1', packSize: '100g', quantity: 0 },
      ]),
      []
    );

    assert.deepEqual(
      sanitizeStoredCartItems([
        { productId: 'makhana-sour-cream-onion', packSize: '100g', quantity: 2 },
        { productId: 'makhana-sour-cream-onion', packSize: '100g', quantity: 3 },
        { productId: 'p1', packSize: '500g', quantity: 2 },
      ]),
      [
        { productId: 'makhana-sour-cream-onion', packSize: '100g', quantity: 5 },
        { productId: 'p1', packSize: '500g', quantity: 2 },
      ]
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

  it('fails closed in all modes when Cashfree is unconfigured, payment is legacy Razorpay, or Cashfree IDs are missing', async () => {
    const missingCredsProd = await resolveRefundGatewayExecution({
      liveGatewayConfigured: false,
      isProduction: false,
      paymentGateway: 'cashfree',
      cashfreeOrderId: 'cf_ord_1',
      cashfreePaymentId: '50112233',
      amountPaise: 15000,
      issueGatewayRefund: async () => ({ refundId: 'should_not_run' }),
    });
    assert.equal(missingCredsProd.ok, false);
    if (!missingCredsProd.ok) {
      assert.equal(missingCredsProd.status, 503);
      assert.equal(missingCredsProd.code, 'CASHFREE_NOT_CONFIGURED');
    }

    const legacyRazorpayOrder = await resolveRefundGatewayExecution({
      liveGatewayConfigured: true,
      isProduction: true,
      paymentGateway: 'razorpay',
      cashfreeOrderId: null,
      cashfreePaymentId: null,
      razorpayPaymentId: 'pay_rzp_legacy_123',
      amountPaise: 15000,
      issueGatewayRefund: async () => ({ refundId: 'should_not_run' }),
    });
    assert.equal(legacyRazorpayOrder.ok, false);
    if (!legacyRazorpayOrder.ok) {
      assert.equal(legacyRazorpayOrder.status, 409);
      assert.equal(legacyRazorpayOrder.code, 'HISTORICAL_GATEWAY_UNSUPPORTED');
    }

    const missingPaymentIdProd = await resolveRefundGatewayExecution({
      liveGatewayConfigured: true,
      isProduction: true,
      paymentGateway: 'cashfree',
      cashfreeOrderId: 'cf_ord_1',
      cashfreePaymentId: null,
      amountPaise: 15000,
      issueGatewayRefund: async () => ({ refundId: 'should_not_run' }),
    });
    assert.equal(missingPaymentIdProd.ok, false);
    if (!missingPaymentIdProd.ok) {
      assert.equal(missingPaymentIdProd.status, 409);
      assert.equal(missingPaymentIdProd.code, 'MISSING_CASHFREE_PAYMENT_ID');
    }

    const liveSuccessProd = await resolveRefundGatewayExecution({
      liveGatewayConfigured: true,
      isProduction: true,
      paymentGateway: 'cashfree',
      cashfreeOrderId: 'cf_ord_1',
      cashfreePaymentId: '50112233',
      amountPaise: 15000,
      issueGatewayRefund: async () => ({ refundId: 'bj_rfnd_live_999' }),
    });
    assert.deepEqual(liveSuccessProd, {
      ok: true,
      refundId: 'bj_rfnd_live_999',
      cfRefundId: null,
      gatewayRefundPending: true,
      gatewayRefundStatus: 'PENDING',
      arn: null,
    });
  });

  it('refuses order cancellation refund fallback when cashfreePaymentId is missing', async () => {
    await assert.rejects(
      () =>
        cancelAdminOrderWithGuard(
          {
            async getOrder() {
              return {
                id: 'ord_missing_cf',
                status: 'Processing',
                inventoryStatus: 'reserved',
                stockShortageJson: null,
                paymentMethod: 'Online Payment',
                paymentStatus: 'Paid',
              };
            },
            async getPayment() {
              return {
                id: 'pay_missing_cf',
                orderId: 'ord_missing_cf',
                paymentGateway: 'cashfree',
                cashfreeOrderId: 'cf_ord_x',
                cashfreePaymentId: null,
                gatewayStatus: 'SUCCESS',
                paymentStatus: 'Paid',
                amountPaise: 25000,
                refundedAmountPaise: 0,
              };
            },
            async issueGatewayRefund() {
              throw new Error('should not invoke Cashfree API');
            },
            async applyCancellationTx() {
              throw new Error('should not apply DB cancellation');
            },
          },
          {
            orderId: 'ord_missing_cf',
            reason: 'Missing gateway ID',
            refundRemaining: true,
            liveGatewayConfigured: true,
            isProduction: true,
          }
        ),
      (err: unknown) =>
        err instanceof InvalidOrderCancelError && err.code === 'MISSING_CASHFREE_PAYMENT_ID'
    );
  });
});
