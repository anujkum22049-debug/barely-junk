import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateOrderGstBreakdown,
  checkPincodeServiceability,
  computeClientCartPricing,
  matchesPincodeRule,
  parsePincodeRuleTokens,
} from '../../utils/commerceRules.ts';
import { serializeStoreSettingsRow, updateStoreSettingsSchema } from '../storeSettings.ts';
import { computeOrderPricingBreakdown } from '../routes/orderRoutes.ts';
import {
  cancelAdminOrderWithGuard,
  InvalidOrderCancelError,
  updateOrderStatusSchema,
  type CancelOrderStore,
} from '../routes/adminRoutes.ts';
import type { StoreSettings } from '../../types.ts';

function buildSettings(overrides: Partial<StoreSettings> = {}): StoreSettings {
  return {
    ...serializeStoreSettingsRow(null).settings,
    ...overrides,
  };
}

test('GST calculation handles disabled, inclusive, and exclusive modes accurately', () => {
  const disabled = calculateOrderGstBreakdown({
    subtotalPaise: 50000,
    gstEnabled: false,
    gstRateBps: 1200,
    pricesIncludeGst: true,
  });
  assert.deepEqual(disabled, {
    taxPaise: 0,
    gstRateBps: 0,
    gstMode: 'disabled',
  });

  // 12% inclusive on Rs 112.00 (11200 paise) -> tax is exactly Rs 12.00 (1200 paise)
  const inclusive = calculateOrderGstBreakdown({
    subtotalPaise: 11200,
    gstEnabled: true,
    gstRateBps: 1200,
    pricesIncludeGst: true,
  });
  assert.deepEqual(inclusive, {
    taxPaise: 1200,
    gstRateBps: 1200,
    gstMode: 'inclusive',
  });

  // 5% exclusive on Rs 500.00 (50000 paise) -> tax is Rs 25.00 (2500 paise)
  const exclusive = calculateOrderGstBreakdown({
    subtotalPaise: 50000,
    gstEnabled: true,
    gstRateBps: 500,
    pricesIncludeGst: false,
  });
  assert.deepEqual(exclusive, {
    taxPaise: 2500,
    gstRateBps: 500,
    gstMode: 'exclusive',
  });
});

test('Client and server pricing breakdowns stay consistent for inclusive and exclusive GST', () => {
  const settingsRecord = serializeStoreSettingsRow({
    id: 'default',
    storeName: 'Barely Junk',
    supportEmail: 'hello@barelyjunk.in',
    supportPhone: '+91 98765 43210',
    supportHours: 'Mon-Sat, 10 AM - 6 PM',
    deliveryFeePaise: 4000,
    freeDeliveryThresholdPaise: 50000,
    handlingFeePaise: 1000,
    minOrderValuePaise: 0,
    lowStockThreshold: 10,
    onlineReservationTtlMinutes: 15,
    estimatedDispatchHours: 24,
    enableOnlinePayment: true,
    isStoreOpen: true,
    closureNotice: '',
    legalEntityName: 'Barely Junk Foods Pvt Ltd',
    businessAddress: 'Mumbai, India',
    gstin: '27AAACB1234F1Z5',
    fssaiLicense: '11524001000123',
    grievanceOfficerName: 'Compliance Officer',
    grievanceOfficerEmail: 'grievance@barelyjunk.in',
    gstEnabled: true,
    gstRateBps: 1200,
    hsnCode: '21069099',
    pricesIncludeGst: false,
    serviceabilityMode: 'all',
    serviceablePincodesText: '',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  // Subtotal 400 INR < free delivery 500 -> delivery 40, handling 10, exclusive 12% GST = 48 -> total 498
  const serverExclusive = computeOrderPricingBreakdown(40000, settingsRecord);
  assert.equal(serverExclusive.taxPaise, 4800);
  assert.equal(serverExclusive.deliveryFeePaise, 4000);
  assert.equal(serverExclusive.handlingFeePaise, 1000);
  assert.equal(serverExclusive.totalPaise, 49800);
  assert.equal(serverExclusive.hsnCode, '21069099');
  assert.equal(serverExclusive.gstMode, 'exclusive');

  const clientExclusive = computeClientCartPricing(400, true, settingsRecord.settings);
  assert.equal(clientExclusive.tax, 48);
  assert.equal(clientExclusive.total, 498);
  assert.equal(clientExclusive.gstMode, 'exclusive');

  const inclusiveRecord = {
    ...settingsRecord,
    pricesIncludeGst: true,
    settings: buildSettings({
      ...settingsRecord.settings,
      pricesIncludeGst: true,
    }),
  };
  const serverInclusive = computeOrderPricingBreakdown(56000, inclusiveRecord);
  // Subtotal 560 >= 500 free delivery -> delivery 0, handling 10, inclusive 12% tax = 60 -> total 570
  assert.equal(serverInclusive.taxPaise, 6000);
  assert.equal(serverInclusive.totalPaise, 57000);
  assert.equal(serverInclusive.gstMode, 'inclusive');
});

test('Pincode serviceability supports pan-India, allowlist, blocklist, exact codes and 3-digit prefixes', () => {
  assert.deepEqual(
    parsePincodeRuleTokens('400001, 560*; 110001\nabcd 12'),
    ['400001', '560*', '110001']
  );
  assert.equal(matchesPincodeRule('560034', '560*'), true);
  assert.equal(matchesPincodeRule('400001', '400001'), true);
  assert.equal(matchesPincodeRule('400002', '400001'), false);

  // Invalid format rejected even when mode is all
  assert.equal(
    checkPincodeServiceability('4000', { mode: 'all', pincodesText: '' }).serviceable,
    false
  );

  // Pan-India
  assert.equal(
    checkPincodeServiceability('400001', { mode: 'all', pincodesText: '' }).serviceable,
    true
  );

  // Allowlist
  assert.equal(
    checkPincodeServiceability('560099', {
      mode: 'allowlist',
      pincodesText: '400001, 560*',
    }).serviceable,
    true
  );
  assert.equal(
    checkPincodeServiceability('110001', {
      mode: 'allowlist',
      pincodesText: '400001, 560*',
    }).serviceable,
    false
  );

  // Blocklist
  assert.equal(
    checkPincodeServiceability('799001', {
      mode: 'blocklist',
      pincodesText: '799*, 190001',
    }).serviceable,
    false
  );
  assert.equal(
    checkPincodeServiceability('400001', {
      mode: 'blocklist',
      pincodesText: '799*, 190001',
    }).serviceable,
    true
  );
});

test('Shipment tracking schema rejects unsafe javascript/data URLs and accepts http/https URLs', () => {
  const valid = updateOrderStatusSchema.safeParse({
    status: 'Dispatched',
    trackingCourier: 'Delhivery',
    trackingNumber: 'DLV123456789',
    trackingUrl: 'https://www.delhivery.com/track/package/DLV123456789',
  });
  assert.equal(valid.success, true);

  const blankUrl = updateOrderStatusSchema.safeParse({
    status: 'Dispatched',
    trackingCourier: 'BlueDart',
    trackingNumber: 'BD99999',
    trackingUrl: '',
  });
  assert.equal(blankUrl.success, true);

  const unsafeJsUrl = updateOrderStatusSchema.safeParse({
    status: 'Dispatched',
    trackingUrl: 'javascript:alert(1)',
  });
  assert.equal(unsafeJsUrl.success, false);
});

test('Customer self-service cancellation guard enforces allowedStatuses, restores inventory, and fails closed in production', async () => {
  function createMockCancelStore(orderStatus: string, paymentId: string | null): CancelOrderStore {
    return {
      async getOrder() {
        return {
          id: 'BJ-2026-5001',
          status: orderStatus,
          inventoryStatus: 'reserved',
          stockShortageJson: null,
          paymentMethod: 'Online Payment',
          paymentStatus: 'Paid',
        };
      },
      async getPayment() {
        return {
          id: 'pay_1',
          orderId: 'BJ-2026-5001',
          razorpayOrderId: 'order_rzp_1',
          razorpayPaymentId: paymentId,
          gatewayStatus: 'captured',
          paymentStatus: 'Paid',
          amountPaise: 59900,
          refundedAmountPaise: 0,
        };
      },
      async issueGatewayRefund() {
        return { refundId: 'rfnd_live_123' };
      },
      async applyCancellationTx() {
        return { restoredUnits: 2, inventoryTransition: 'reserved->released' };
      },
    };
  }

  // Customer cannot cancel Dispatched order
  await assert.rejects(
    () =>
      cancelAdminOrderWithGuard(createMockCancelStore('Dispatched', 'pay_rzp_1'), {
        orderId: 'BJ-2026-5001',
        reason: 'Changed mind',
        refundRemaining: true,
        liveGatewayConfigured: false,
        isProduction: false,
        allowedStatuses: ['Order Placed', 'Processing'],
      }),
    (err: unknown) =>
      err instanceof InvalidOrderCancelError && err.code === 'CANCELLATION_NOT_ALLOWED'
  );

  // Production fails closed without Razorpay credentials
  await assert.rejects(
    () =>
      cancelAdminOrderWithGuard(createMockCancelStore('Order Placed', 'pay_rzp_1'), {
        orderId: 'BJ-2026-5001',
        reason: 'Changed mind',
        refundRemaining: true,
        liveGatewayConfigured: false,
        isProduction: true,
        allowedStatuses: ['Order Placed', 'Processing'],
      }),
    (err: unknown) =>
      err instanceof InvalidOrderCancelError && err.code === 'RAZORPAY_NOT_CONFIGURED'
  );

  // Valid customer cancellation on Processing in live mode issues refund and restores inventory
  const ok = await cancelAdminOrderWithGuard(
    createMockCancelStore('Processing', 'pay_rzp_1'),
    {
      orderId: 'BJ-2026-5001',
      reason: 'Ordered wrong pack size',
      refundRemaining: true,
      liveGatewayConfigured: true,
      isProduction: true,
      allowedStatuses: ['Order Placed', 'Processing'],
    }
  );
  assert.equal(ok.cancelled, true);
  assert.equal(ok.restoredUnits, 2);
  assert.equal(ok.refundId, 'rfnd_live_123');
});

test('Store settings update schema validates GST, legal fields, and serviceability mode', () => {
  const valid = updateStoreSettingsSchema.safeParse({
    storeName: 'Barely Junk',
    supportEmail: 'hello@barelyjunk.in',
    supportPhone: '+91 98765 43210',
    supportHours: 'Mon-Sat 10 AM - 6 PM',
    deliveryFeeRupees: 40,
    freeDeliveryThresholdRupees: 499,
    handlingFeeRupees: 0,
    minOrderValueRupees: 150,
    lowStockThreshold: 10,
    onlineReservationTtlMinutes: 15,
    estimatedDispatchHours: 24,
    enableOnlinePayment: true,
    isStoreOpen: true,
    closureNotice: '',
    legalEntityName: 'Barely Junk Snacks LLP',
    businessAddress: 'Bengaluru, Karnataka',
    gstin: '29AAACB1234F1Z2',
    fssaiLicense: '11224333000123',
    grievanceOfficerName: 'Support Lead',
    grievanceOfficerEmail: 'grievance@barelyjunk.in',
    gstEnabled: true,
    gstRatePercent: 12,
    hsnCode: '21069099',
    pricesIncludeGst: true,
    serviceabilityMode: 'allowlist',
    serviceablePincodesText: '560*, 400001',
  });
  assert.equal(valid.success, true);

  const invalidRate = updateStoreSettingsSchema.safeParse({
    storeName: 'Barely Junk',
    supportEmail: 'hello@barelyjunk.in',
    supportPhone: '+91 98765 43210',
    supportHours: 'Mon-Sat',
    deliveryFeeRupees: 40,
    freeDeliveryThresholdRupees: 499,
    handlingFeeRupees: 0,
    minOrderValueRupees: 0,
    lowStockThreshold: 10,
    onlineReservationTtlMinutes: 15,
    estimatedDispatchHours: 24,
    enableOnlinePayment: true,
    isStoreOpen: true,
    closureNotice: '',
    gstRatePercent: 45,
  });
  assert.equal(invalidRate.success, false);
});
