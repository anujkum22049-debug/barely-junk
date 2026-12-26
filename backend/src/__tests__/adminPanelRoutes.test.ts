import assert from 'node:assert/strict';
import http from 'node:http';
import { afterEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { createApp } from '../../server.ts';
import {
  adjustInventoryVariantWithGuard,
  buildCustomerDirectory,
  buildRefundOrderSummaries,
  cancelAdminOrderWithGuard,
  computeAdminOverviewFromAggregates,
  computeAdminOverviewMetrics,
  createAdminProductSchema,
  deleteAdminProductWithGuard,
  InvalidOrderCancelError,
  InventoryVariantNotFoundError,
  NegativeStockError,
  OrderNotFoundError,
  parseAuditLogRow,
  patchProductSchema,
  planPatchedProductVariants,
  ProductNotFoundError,
  resolvePatchedDefaultSize,
  shouldAutoRestoreProductInStock,
} from '../routes/adminRoutes.ts';
import { computeOrderPricingBreakdown } from '../routes/orderRoutes.ts';
import {
  serializeStoreSettingsRow,
  updateStoreSettingsSchema,
} from '../services/storeSettings.ts';
import { serializeProduct } from '../services/serializers.ts';
import { requireAdmin, type AuthRequest } from '../middleware/auth.ts';

const ORIGINAL_ENV = {
  MONGODB_URI: process.env.MONGODB_URI,
  ADMIN_EMAILS: process.env.ADMIN_EMAILS,
};

afterEach(() => {
  if (ORIGINAL_ENV.MONGODB_URI === undefined) {
    delete process.env.MONGODB_URI;
  } else {
    process.env.MONGODB_URI = ORIGINAL_ENV.MONGODB_URI;
  }
  if (ORIGINAL_ENV.ADMIN_EMAILS === undefined) {
    delete process.env.ADMIN_EMAILS;
  } else {
    process.env.ADMIN_EMAILS = ORIGINAL_ENV.ADMIN_EMAILS;
  }
});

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

describe('Phase 1 Admin Panel — Product Variant Availability & Serialization', () => {
  it('excludes disabled variants from availableSizes and derives overall stock correctly', () => {
    const baseProduct = {
      id: 'bj-makhana-1',
      slug: 'peri-peri-makhana',
      name: 'Peri Peri Makhana',
      shortName: 'Peri Peri',
      category: 'Makhana',
      subcategory: 'Spicy',
      inStock: true,
      isActive: true,
      shortDescription: 'Fiery roasted lotus seeds',
      fullDescription: 'Slow-roasted lotus seeds dusted with peri peri spices.',
      ingredients: 'Fox Nuts, Cold-Pressed Sunflower Oil, Spices',
      imageKey: 'peri-peri-makhana',
      galleryKeysJson: '["peri-peri-makhana"]',
      defaultSize: '100g',
      isBestSeller: true,
      popularityScore: 92,
      isNew: false,
      dietaryJson: '["Vegetarian","Gluten Free"]',
      nutritionJson: '[{"label":"Energy","per100g":"380 kcal"}]',
    };

    const partialAvailable = serializeProduct(baseProduct, [
      { packSize: '50g', pricePaise: 9900, mrpPaise: 12000, stockCount: 15, isAvailable: true },
      { packSize: '100g', pricePaise: 17900, mrpPaise: 21000, stockCount: 25, isAvailable: false },
      { packSize: '200g', pricePaise: 32900, mrpPaise: 38000, stockCount: 8, isAvailable: true },
    ]);

    assert.equal(partialAvailable.inStock, true);
    assert.deepEqual(partialAvailable.availableSizes, ['50g', '200g']);
    assert.equal(partialAvailable.defaultSize, '50g');
    assert.deepEqual(partialAvailable.variantAvailability, {
      '50g': true,
      '100g': false,
      '200g': true,
    });

    const noneInStockOrAvailable = serializeProduct(baseProduct, [
      { packSize: '50g', pricePaise: 9900, mrpPaise: 12000, stockCount: 15, isAvailable: false },
      { packSize: '100g', pricePaise: 17900, mrpPaise: 21000, stockCount: 0, isAvailable: true },
      { packSize: '200g', pricePaise: 32900, mrpPaise: 38000, stockCount: 0, isAvailable: false },
    ]);

    assert.equal(noneInStockOrAvailable.inStock, false);

    const dynamicPacks = serializeProduct(
      { ...baseProduct, defaultSize: '250g' },
      [
        { packSize: '1kg', pricePaise: 99900, mrpPaise: 119900, stockCount: 0, isAvailable: true },
        { packSize: '500g', pricePaise: 54900, mrpPaise: 64900, stockCount: 0, isAvailable: true },
        { packSize: '250g', pricePaise: 29900, mrpPaise: 34900, stockCount: 0, isAvailable: true },
      ]
    );
    assert.equal(dynamicPacks.inStock, false);
    assert.deepEqual(dynamicPacks.availableSizes, ['250g', '500g', '1kg']);
    assert.equal(dynamicPacks.defaultSize, '250g');
    assert.equal(dynamicPacks.prices['1kg']?.price, 999);
  });
});

describe('Phase 1 Admin Panel — Safe Product Validation & Delete Guard', () => {
  it('validates dynamic pack sizes with omitted stockCount on creation and partial detail patches', () => {
    const validCreate = createAdminProductSchema.safeParse({
      name: 'Himalayan Salt Makhana',
      shortName: 'Salted Makhana',
      category: 'Makhana',
      subcategory: 'Classic',
      shortDescription: 'Lightly roasted lotus seeds with pink salt.',
      fullDescription: 'Crisp slow-roasted fox nuts seasoned gently with Himalayan pink salt.',
      ingredients: 'Fox Nuts (85%), Olive Oil, Himalayan Pink Salt',
      image: '/api/media/med_abc123',
      gallery: ['/api/media/med_abc123'],
      defaultSize: '250g',
      inStock: true,
      isActive: true,
      isBestSeller: false,
      isNew: true,
      popularityScore: 85,
      dietary: ['Vegetarian', 'Gluten Free'],
      nutrition: [{ label: 'Energy', per100g: '360 kcal' }],
      variants: {
        '50g': { price: 89, mrp: 110, isAvailable: true },
        '100g': { price: 169, mrp: 199, isAvailable: true },
        '250g': { price: 379, mrp: 429, isAvailable: true },
      },
    });
    assert.equal(validCreate.success, true);
    if (validCreate.success) {
      assert.equal(validCreate.data.variants['50g']?.stockCount, 0);
      assert.equal(validCreate.data.variants['250g']?.stockCount, 0);
    }

    const emptyVariants = createAdminProductSchema.safeParse({
      name: 'Incomplete Product',
      shortName: 'Incomplete',
      category: 'Makhana',
      shortDescription: 'Missing any variants.',
      fullDescription: 'Full description for empty variants test payload.',
      ingredients: 'Fox Nuts',
      variants: {},
    });
    assert.equal(emptyVariants.success, false);

    const validPatch = patchProductSchema.safeParse({
      isActive: false,
      subcategory: null,
      variantAvailability: { '50g': false, '100g': true },
      removePackSizes: ['200g'],
      dietary: ['Vegetarian', 'High Protein'],
    });
    assert.equal(validPatch.success, true);
  });

  it('allows deleting products even when historical order_items exist while rejecting missing products', async () => {
    const deletedIds: string[] = [];

    await assert.rejects(
      () =>
        deleteAdminProductWithGuard(
          {
            async findProduct() {
              return null;
            },
            async deleteProductAndRecordAudit(prod) {
              deletedIds.push(prod.id);
            },
          },
          'missing-prod'
        ),
      ProductNotFoundError
    );
    assert.equal(deletedIds.length, 0);

    const orderedResult = await deleteAdminProductWithGuard(
      {
        async findProduct(id) {
          return { id, name: 'Test Snack', slug: 'test-snack' };
        },
        async hasHistoricalOrderReference() {
          return true;
        },
        async deleteProductAndRecordAudit(prod) {
          deletedIds.push(prod.id);
        },
      },
      'ordered-prod'
    );
    assert.deepEqual(orderedResult, { deleted: true, productId: 'ordered-prod' });
    assert.deepEqual(deletedIds, ['ordered-prod']);

    let recordedAuditIso = '';
    const result = await deleteAdminProductWithGuard(
      {
        async findProduct(id) {
          return { id, name: 'Unused Draft Snack', slug: 'unused-draft-snack' };
        },
        async deleteProductAndRecordAudit(prod, nowIso) {
          deletedIds.push(prod.id);
          recordedAuditIso = nowIso;
        },
      },
      'unused-prod',
      '2026-11-19T12:00:00.000Z'
    );

    assert.deepEqual(result, { deleted: true, productId: 'unused-prod' });
    assert.deepEqual(deletedIds, ['ordered-prod', 'unused-prod']);
    assert.equal(recordedAuditIso, '2026-11-19T12:00:00.000Z');
  });
});

describe('Phase 1 Admin Panel — Customer Directory & Audit Log Parsing', () => {
  it('aggregates customer order counts, net paid spend minus refunds, refunded totals, sorting, and bad provider JSON safely', () => {
    const directory = buildCustomerDirectory(
      [
        {
          id: 'u_old',
          name: 'Aarav',
          email: 'aarav@example.com',
          phone: '9876543210',
          role: 'customer',
          providersJson: '["email-otp","google"]',
          createdAt: '2026-10-01T08:00:00.000Z',
        },
        {
          id: 'u_new',
          name: 'Meera Admin',
          email: 'meera@barelyjunk.in',
          phone: '',
          role: 'admin',
          providersJson: 'invalid-json',
          createdAt: '2026-11-10T09:00:00.000Z',
        },
      ],
      [
        {
          id: 'ord_paid',
          userId: 'u_old',
          paymentStatus: 'Paid',
          totalPaise: 50000,
          createdAt: '2026-11-01T10:00:00.000Z',
        },
        {
          id: 'ord_partial_refund',
          userId: 'u_old',
          paymentStatus: 'Partially Refunded',
          totalPaise: 30000,
          createdAt: '2026-11-05T14:00:00.000Z',
        },
        {
          id: 'ord_full_refund',
          userId: 'u_old',
          paymentStatus: 'Refunded',
          totalPaise: 20000,
          createdAt: '2026-11-06T12:00:00.000Z',
        },
        {
          id: 'ord_pending',
          userId: 'u_old',
          paymentStatus: 'Pending',
          totalPaise: 40000,
          createdAt: '2026-11-07T12:00:00.000Z',
        },
      ],
      [
        { orderId: 'ord_partial_refund', refundedAmountPaise: 10000 },
        { orderId: 'ord_full_refund', refundedAmountPaise: 20000 },
      ]
    );

    assert.equal(directory.length, 2);
    assert.equal(directory[0]?.id, 'u_new');
    assert.equal(directory[0]?.role, 'admin');
    assert.deepEqual(directory[0]?.providers, []);
    assert.equal(directory[0]?.orderCount, 0);
    assert.equal(directory[0]?.totalPaidSpendRupees, 0);
    assert.equal(directory[0]?.totalRefundedRupees, 0);

    const aarav = directory[1]!;
    assert.equal(aarav.id, 'u_old');
    assert.deepEqual(aarav.providers, ['email-otp', 'google']);
    assert.equal(aarav.orderCount, 4);
    assert.equal(aarav.paidOrderCount, 2);
    assert.equal(aarav.totalPaidSpendRupees, 700);
    assert.equal(aarav.totalRefundedRupees, 300);
    assert.equal(aarav.lastOrderAt, '2026-11-07T12:00:00.000Z');
    assert.equal('uid' in aarav, false);
    assert.equal('passwordHash' in aarav, false);
  });

  it('parses audit log details cleanly and recovers safely from malformed JSON', () => {
    const valid = parseAuditLogRow({
      id: 'aud_1',
      adminUserId: 'adm_1',
      adminEmail: 'founder@barelyjunk.in',
      action: 'product.created',
      targetType: 'product',
      targetId: 'bj-1',
      detailsJson: '{"name":"Peri Peri Makhana","isActive":true}',
      createdAt: '2026-11-19T10:00:00.000Z',
    });
    assert.deepEqual(valid.details, { name: 'Peri Peri Makhana', isActive: true });

    const broken = parseAuditLogRow({
      id: 'aud_2',
      adminUserId: 'adm_1',
      adminEmail: 'founder@barelyjunk.in',
      action: 'product.deleted',
      targetType: 'product',
      targetId: 'bj-2',
      detailsJson: '{not-json',
      createdAt: '2026-11-19T10:05:00.000Z',
    });
    assert.deepEqual(broken.details, {});
  });
});

describe('Final Admin Panel — Overview Metrics & Low-Stock Alerts', () => {
  it('computes gross vs net revenue, COD pending excluding cancelled, all 5 statuses, and sorted low-stock alerts', () => {
    const metrics = computeAdminOverviewMetrics({
      orders: [
        {
          id: 'ord_1',
          status: 'Completed',
          inventoryStatus: 'reserved',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Paid',
          totalPaise: 50000,
        },
        {
          id: 'ord_2',
          status: 'Processing',
          inventoryStatus: 'shortage',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Partially Refunded',
          totalPaise: 40000,
        },
        {
          id: 'ord_3',
          status: 'Cancelled',
          inventoryStatus: 'released',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Refunded',
          totalPaise: 25000,
        },
        {
          id: 'ord_4',
          status: 'Dispatched',
          inventoryStatus: 'reserved',
          paymentMethod: 'Cash on Delivery',
          paymentStatus: 'Pending',
          totalPaise: 30000,
        },
        {
          id: 'ord_5',
          status: 'Cancelled',
          inventoryStatus: 'released',
          paymentMethod: 'Cash on Delivery',
          paymentStatus: 'Pending',
          totalPaise: 19900,
        },
        {
          id: 'ord_6',
          status: 'Order Placed',
          inventoryStatus: 'shortage',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Failed',
          totalPaise: 15000,
        },
      ],
      payments: [
        { orderId: 'ord_2', refundedAmountPaise: 15000 },
        { orderId: 'ord_3', refundedAmountPaise: 25000 },
      ],
      reviews: [{ status: 'Pending' }, { status: 'Approved' }, { status: 'Rejected' }],
      products: [
        {
          id: 'p_1',
          name: 'Peri Peri Makhana',
          shortName: 'Peri Peri',
          inStock: true,
          isActive: true,
        },
        {
          id: 'p_2',
          name: 'Classic Salted',
          shortName: 'Salted',
          inStock: false,
          isActive: true,
        },
      ],
      variants: [
        { id: 'v_1', productId: 'p_1', packSize: '50g', pricePaise: 9900, stockCount: 5, isAvailable: true },
        { id: 'v_2', productId: 'p_1', packSize: '100g', pricePaise: 17900, stockCount: 0, isAvailable: true },
        { id: 'v_3', productId: 'p_1', packSize: '200g', pricePaise: 32900, stockCount: 25, isAvailable: true },
        { id: 'v_4', productId: 'p_2', packSize: '100g', pricePaise: 9900, stockCount: 0, isAvailable: false },
      ],
      users: [{ role: 'customer' }, { role: 'customer' }, { role: 'admin' }],
      lowStockThreshold: 8,
    });

    assert.equal(metrics.grossRevenueRupees, 1150);
    assert.equal(metrics.totalRefundedRupees, 400);
    assert.equal(metrics.netRevenueRupees, 750);
    assert.equal(metrics.totalRevenueRupees, 750);
    assert.equal(metrics.paidOrdersCount, 2);
    assert.equal(metrics.totalOrdersCount, 6);
    assert.deepEqual(metrics.ordersByStatus, {
      'Order Placed': 1,
      Processing: 1,
      Dispatched: 1,
      Completed: 1,
      Cancelled: 2,
    });
    assert.equal(metrics.shortageOrdersCount, 2);
    assert.equal(metrics.pendingReviewsCount, 1);
    assert.equal(metrics.approvedReviewsCount, 1);
    assert.equal(metrics.totalCustomersCount, 2);
    assert.equal(metrics.lowStockThreshold, 8);
    assert.equal(metrics.outOfStockVariantsCount, 2);
    assert.equal(metrics.lowStockVariantsCount, 1);
    assert.equal(metrics.outOfStockProductsCount, 1);
    assert.deepEqual(
      metrics.lowStockAlerts.map((a) => `${a.variantId}:${a.stockCount}`).sort(),
      ['v_1:5', 'v_2:0', 'v_4:0']
    );
    assert.equal(metrics.pendingOrdersCount, 3);
    assert.equal(metrics.totalSalesCount, 2);
  });

  it('computes visitors, sales, pending orders, and 6-month monthlyRevenues excluding test orders', () => {
    const refDate = new Date('2026-12-09T12:00:00.000Z');
    const metrics = computeAdminOverviewMetrics({
      orders: [
        {
          id: 'ord_nov',
          status: 'Completed',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Paid',
          totalPaise: 50000,
          createdAt: '2026-11-15T10:00:00.000Z',
        },
        {
          id: 'ord_dec_real',
          status: 'Order Placed',
          paymentMethod: 'Online Payment',
          paymentStatus: 'Paid',
          totalPaise: 37800,
          createdAt: '2026-12-05T10:00:00.000Z',
        },
        {
          id: 'ord_dec_test',
          status: 'Completed',
          paymentMethod: 'Online Payment',
          paymentStatus: 'NOT CHARGED',
          isTestOrder: true,
          totalPaise: 99900,
          createdAt: '2026-12-09T10:00:00.000Z',
        },
      ],
      payments: [],
      reviews: [],
      products: [],
      variants: [],
      users: [{ role: 'customer' }],
      lowStockThreshold: 10,
      totalVisitorsCount: 42,
      totalVisitsCount: 68,
      totalUnitsSold: 5,
      referenceDate: refDate,
    });

    assert.equal(metrics.totalVisitorsCount, 42);
    assert.equal(metrics.totalVisitsCount, 68);
    assert.equal(metrics.totalSalesCount, 2);
    assert.equal(metrics.totalUnitsSold, 5);
    assert.equal(metrics.totalOrdersCount, 3);
    assert.equal(metrics.pendingOrdersCount, 1);
    assert.equal(metrics.netRevenueRupees, 878);
    assert.equal(metrics.monthlyRevenues.length, 6);
    assert.equal(metrics.monthlyRevenues[0].monthKey, '2026-07');
    assert.equal(metrics.monthlyRevenues[4].monthKey, '2026-11');
    assert.equal(metrics.monthlyRevenues[4].revenueRupees, 500);
    assert.equal(metrics.monthlyRevenues[4].ordersCount, 1);
    assert.equal(metrics.monthlyRevenues[5].monthKey, '2026-12');
    assert.equal(metrics.monthlyRevenues[5].revenueRupees, 378);
    assert.equal(metrics.monthlyRevenues[5].ordersCount, 1);

    const aggMetrics = computeAdminOverviewFromAggregates({
      orderAggregates: [
        {
          status: 'Processing',
          inventoryStatus: 'reserved',
          paymentStatus: 'Paid',
          isTestOrder: false,
          monthKey: '2026-12',
          count: 2,
          totalPaise: 70000,
          refundedPaise: 10000,
        },
        {
          status: 'Order Placed',
          inventoryStatus: 'not_deducted',
          paymentStatus: 'NOT CHARGED',
          isTestOrder: true,
          monthKey: '2026-12',
          count: 1,
          totalPaise: 37800,
          refundedPaise: 0,
        },
      ],
      reviewCounts: [],
      userCounts: [{ role: 'customer', count: 3 }],
      products: [],
      variants: [],
      lowStockThreshold: 10,
      totalVisitorsCount: 19,
      totalVisitsCount: 25,
      totalUnitsSold: 4,
      referenceDate: refDate,
    });

    assert.equal(aggMetrics.totalVisitorsCount, 19);
    assert.equal(aggMetrics.totalSalesCount, 2);
    assert.equal(aggMetrics.pendingOrdersCount, 3);
    assert.equal(aggMetrics.monthlyRevenues[5].revenueRupees, 600);
    assert.equal(aggMetrics.monthlyRevenues[5].grossRupees, 700);
    assert.equal(aggMetrics.monthlyRevenues[5].refundedRupees, 100);
    assert.equal(aggMetrics.monthlyRevenues[5].ordersCount, 2);
  });
});

describe('Final Admin Panel — Order Cancellation, Inventory Adjustment & Refund Summaries', () => {
  it('enforces order cancellation guards, gateway refunds, and blocks cancelling Completed/Cancelled/Authorized orders', async () => {
    await assert.rejects(
      () =>
        cancelAdminOrderWithGuard(
          {
            async getOrder() {
              return null;
            },
            async getPayment() {
              return null;
            },
            async issueGatewayRefund() {
              throw new Error('should not run');
            },
            async applyCancellationTx() {
              throw new Error('should not run');
            },
          },
          {
            orderId: 'missing',
            reason: 'Customer request',
            refundRemaining: true,
            liveGatewayConfigured: false,
            isProduction: false,
          }
        ),
      OrderNotFoundError
    );

    for (const badState of [
      { status: 'Cancelled', paymentStatus: 'Pending', gatewayStatus: null },
      { status: 'Completed', paymentStatus: 'Paid', gatewayStatus: 'SUCCESS' },
      { status: 'Order Placed', paymentStatus: 'Pending', gatewayStatus: 'PENDING' },
    ]) {
      await assert.rejects(
        () =>
          cancelAdminOrderWithGuard(
            {
              async getOrder() {
                return {
                  id: 'ord_bad',
                  status: badState.status,
                  inventoryStatus: 'reserved',
                  stockShortageJson: null,
                  paymentMethod: 'Online Payment',
                  paymentStatus: badState.paymentStatus,
                };
              },
              async getPayment() {
                return {
                  id: 'pay_1',
                  orderId: 'ord_bad',
                  paymentGateway: 'cashfree',
                  cashfreeOrderId: 'cf_order_1',
                  cashfreePaymentId: '50112233',
                  gatewayStatus: badState.gatewayStatus,
                  paymentStatus: badState.paymentStatus,
                  amountPaise: 30000,
                  refundedAmountPaise: 0,
                };
              },
              async issueGatewayRefund() {
                throw new Error('should not run');
              },
              async applyCancellationTx() {
                throw new Error('should not run');
              },
            },
            {
              orderId: 'ord_bad',
              reason: 'Out of stock',
              refundRemaining: true,
              liveGatewayConfigured: false,
              isProduction: false,
            }
          ),
        InvalidOrderCancelError
      );
    }

    let gatewayAmount = 0;
    let txRefundStatus = '';
    const okResult = await cancelAdminOrderWithGuard(
      {
        async getOrder() {
          return {
            id: 'ord_live_cancel',
            status: 'Processing',
            inventoryStatus: 'reserved',
            stockShortageJson: null,
            paymentMethod: 'Online Payment',
            paymentStatus: 'Partially Refunded',
          };
        },
        async getPayment() {
          return {
            id: 'pay_live',
            orderId: 'ord_live_cancel',
            paymentGateway: 'cashfree',
            cashfreeOrderId: 'cf_order_2',
            cashfreePaymentId: '50112234',
            gatewayStatus: 'SUCCESS',
            paymentStatus: 'Partially Refunded',
            amountPaise: 50000,
            refundedAmountPaise: 20000,
          };
        },
        async issueGatewayRefund({ amountPaise }) {
          gatewayAmount = amountPaise;
          return { refundId: 'bj_rfnd_gateway_300' };
        },
        async applyCancellationTx({ refund }) {
          txRefundStatus = refund?.paymentStatus ?? '';
          return { restoredUnits: 3, inventoryTransition: 'released' };
        },
      },
      {
        orderId: 'ord_live_cancel',
        reason: 'Customer cancelled prior to dispatch',
        refundRemaining: true,
        liveGatewayConfigured: true,
        isProduction: true,
        nowIso: '2026-11-19T15:00:00.000Z',
      }
    );

    assert.equal(gatewayAmount, 30000);
    assert.equal(txRefundStatus, 'Refunded');
    assert.deepEqual(okResult, {
      cancelled: true,
      restoredUnits: 3,
      refundId: 'bj_rfnd_gateway_300',
    });
  });

  it('prevents negative stock on exact sets, over-deductions, and concurrent stock races', async () => {
    await assert.rejects(
      () =>
        adjustInventoryVariantWithGuard(
          {
            async getVariant() {
              return null;
            },
            async applyStockUpdateTx() {
              return { newStockCount: 0 };
            },
          },
          { variantId: 'missing', mode: 'set', quantity: 10 }
        ),
      InventoryVariantNotFoundError
    );

    await assert.rejects(
      () =>
        adjustInventoryVariantWithGuard(
          {
            async getVariant(id) {
              return { id, productId: 'p1', packSize: '100g', stockCount: 5, isAvailable: true };
            },
            async applyStockUpdateTx() {
              throw new Error('should not execute TX');
            },
          },
          { variantId: 'v1', mode: 'adjust', quantity: -6 }
        ),
      NegativeStockError
    );

    await assert.rejects(
      () =>
        adjustInventoryVariantWithGuard(
          {
            async getVariant(id) {
              return { id, productId: 'p1', packSize: '100g', stockCount: 5, isAvailable: true };
            },
            async applyStockUpdateTx() {
              return null;
            },
          },
          { variantId: 'v1', mode: 'adjust', quantity: -4 }
        ),
      NegativeStockError
    );

    const success = await adjustInventoryVariantWithGuard(
      {
        async getVariant(id) {
          return { id, productId: 'p1', packSize: '100g', stockCount: 12, isAvailable: true };
        },
        async applyStockUpdateTx({ previousStock, quantity }) {
          return { newStockCount: previousStock + quantity };
        },
      },
      { variantId: 'v1', mode: 'adjust', quantity: 8, reason: 'Fresh batch received' }
    );
    assert.deepEqual(success, { variantId: 'v1', previousStock: 12, newStockCount: 20 });

    let capturedAvailability: boolean | undefined;
    const availabilityOnly = await adjustInventoryVariantWithGuard(
      {
        async getVariant(id) {
          return { id, productId: 'p1', packSize: '100g', stockCount: 18, isAvailable: true };
        },
        async applyStockUpdateTx({ previousStock, quantity, nextIsAvailable }) {
          capturedAvailability = nextIsAvailable;
          return { newStockCount: previousStock + quantity };
        },
      },
      { variantId: 'v1', mode: 'availability', quantity: 99, isAvailable: false }
    );
    assert.equal(capturedAvailability, false);
    assert.deepEqual(availabilityOnly, {
      variantId: 'v1',
      previousStock: 18,
      newStockCount: 18,
    });
  });

  it('correlates order refund & refunding cancellation audit logs in buildRefundOrderSummaries', () => {
    const orderRow = {
      id: 'ord_r1',
      userId: 'u1',
      idempotencyKey: 'idem_r1',
      status: 'Cancelled',
      inventoryStatus: 'released',
      reservationExpiresAt: null,
      stockShortageJson: null,
      paymentMethod: 'Online Payment',
      paymentStatus: 'Refunded',
      subtotalPaise: 30000,
      taxPaise: 0,
      gstRateBps: 0,
      hsnCode: '',
      gstMode: 'disabled',
      deliveryFeePaise: 0,
      handlingFeePaise: 200,
      totalPaise: 30200,
      currency: 'INR',
      shippingAddressJson:
        '{"id":"addr_1","fullName":"Aarav","phone":"9876543210","pincode":"380015","houseBuilding":"12","streetArea":"SG Highway","city":"Ahmedabad","state":"Gujarat","label":"Home"}',
      trackingCourier: null,
      trackingNumber: null,
      trackingUrl: null,
      dispatchedAt: null,
      placedAt: '19 Nov 2026',
      completedAt: null,
      cancelledAt: '2026-11-19T10:30:00.000Z',
      cancellationReason: 'Customer request',
      createdAt: '2026-11-19T10:00:00.000Z',
      updatedAt: '2026-11-19T10:30:00.000Z',
    };

    const paymentRow = {
      id: 'pay_r1',
      orderId: 'ord_r1',
      paymentGateway: 'cashfree',
      cashfreeOrderId: 'cf_order_r1',
      cfOrderId: '100998',
      cashfreePaymentId: '50112235',
      paymentMethod: 'Online Payment',
      paymentChannel: 'upi',
      gatewayStatus: 'refunded',
      paymentStatus: 'Refunded',
      refundStatus: 'Processed',
      refundType: 'Full',
      refundedAmountPaise: 30200,
      lastRefundId: 'rfnd_final_1',
      lastWebhookEventId: null,
      lastEventCreatedAt: null,
      verifiedAt: '2026-11-19T10:01:00.000Z',
      amountPaise: 30200,
      currency: 'INR',
      createdAt: '2026-11-19T10:00:00.000Z',
      updatedAt: '2026-11-19T10:30:00.000Z',
    };

    const summaries = buildRefundOrderSummaries({
      orders: [orderRow],
      itemsByOrder: new Map(),
      paymentByOrder: new Map([['ord_r1', paymentRow]]),
      userById: new Map([
        ['u1', { name: 'Aarav', email: 'aarav@example.com', phone: '9876543210' }],
      ]),
      auditRows: [
        {
          id: 'aud_ref_1',
          adminUserId: 'adm_1',
          adminEmail: 'admin@barelyjunk.in',
          action: 'order.refund',
          targetType: 'order',
          targetId: 'ord_r1',
          detailsJson: JSON.stringify({
            refundId: 'rfnd_partial_1',
            amountRupees: 100,
            reason: 'Missing sachet',
          }),
          createdAt: '2026-11-19T10:15:00.000Z',
        },
        {
          id: 'aud_ref_2',
          adminUserId: 'adm_1',
          adminEmail: 'admin@barelyjunk.in',
          action: 'order.cancelled',
          targetType: 'order',
          targetId: 'ord_r1',
          detailsJson: JSON.stringify({
            refundId: 'rfnd_final_1',
            amountRupees: 202,
            reason: 'Customer request',
          }),
          createdAt: '2026-11-19T10:30:00.000Z',
        },
        {
          id: 'aud_cancel_no_refund',
          adminUserId: 'adm_1',
          adminEmail: 'admin@barelyjunk.in',
          action: 'order.cancelled',
          targetType: 'order',
          targetId: 'ord_r1',
          detailsJson: JSON.stringify({ reason: 'Unpaid cancel', refundId: null }),
          createdAt: '2026-11-19T09:55:00.000Z',
        },
      ],
    });

    assert.equal(summaries.length, 1);
    assert.equal(summaries[0]?.history.length, 2);
    assert.equal(summaries[0]?.history[0]?.refundId, 'rfnd_partial_1');
    assert.equal(summaries[0]?.history[1]?.refundId, 'rfnd_final_1');
  });

  it('preserves durable refund ledger history even after admin audit logs are cleaned', () => {
    const orderRow = {
      id: 'ord_r2',
      userId: 'u1',
      idempotencyKey: 'idem_r2',
      status: 'Processing',
      placedAt: '19 Nov 2026',
      createdAt: '2026-11-19T10:00:00.000Z',
      updatedAt: '2026-11-19T10:30:00.000Z',
      completedAt: null,
      cancelledAt: null,
      cancellationReason: null,
      shippingAddressJson: JSON.stringify({
        id: 'a1',
        fullName: 'Aarav',
        phone: '9876543210',
        pincode: '380009',
        houseBuilding: '12',
        streetArea: 'CG Road',
        city: 'Ahmedabad',
        state: 'Gujarat',
        label: 'Home',
      }),
      paymentMethod: 'Online Payment',
      paymentStatus: 'Partially Refunded',
      inventoryStatus: 'reserved',
      stockShortageJson: null,
      reservationExpiresAt: null,
      subtotalPaise: 50000,
      taxPaise: 0,
      gstRateBps: 0,
      hsnCode: '',
      gstMode: 'disabled',
      deliveryFeePaise: 0,
      handlingFeePaise: 0,
      totalPaise: 50000,
      currency: 'INR',
      trackingCourier: null,
      trackingNumber: null,
      trackingUrl: null,
      dispatchedAt: null,
    };

    const paymentRow = {
      id: 'pay_r2',
      orderId: 'ord_r2',
      paymentGateway: 'cashfree',
      cashfreeOrderId: 'cf_order_r2',
      cfOrderId: '100999',
      cashfreePaymentId: '50112299',
      paymentMethod: 'Online Payment',
      paymentChannel: 'upi',
      gatewayStatus: 'SUCCESS',
      paymentStatus: 'Partially Refunded',
      refundStatus: 'Initiated',
      refundType: 'Partial',
      refundedAmountPaise: 15000,
      lastRefundId: 'cfref_ledger_1',
      refundRecords: [
        {
          refundId: 'cfref_ledger_1',
          amountPaise: 15000,
          status: 'PENDING' as const,
          source: 'admin' as const,
          reason: 'Damaged tin',
          arn: null,
          actorEmail: 'admin@barelyjunk.in',
          createdAt: '2026-11-19T10:15:00.000Z',
          updatedAt: '2026-11-19T10:15:00.000Z',
          settledAt: null,
        },
      ],
      lastWebhookEventId: null,
      lastEventCreatedAt: null,
      verifiedAt: '2026-11-19T10:01:00.000Z',
      amountPaise: 50000,
      currency: 'INR',
      createdAt: '2026-11-19T10:00:00.000Z',
      updatedAt: '2026-11-19T10:15:00.000Z',
    };

    const summaries = buildRefundOrderSummaries({
      orders: [orderRow],
      itemsByOrder: new Map(),
      paymentByOrder: new Map([['ord_r2', paymentRow]]),
      userById: new Map([
        ['u1', { name: 'Aarav', email: 'aarav@example.com', phone: '9876543210' }],
      ]),
      auditRows: [],
    });

    assert.equal(summaries.length, 1);
    assert.equal(summaries[0]?.history.length, 1);
    assert.equal(summaries[0]?.history[0]?.refundId, 'cfref_ledger_1');
    assert.equal(summaries[0]?.history[0]?.status, 'PENDING');
    assert.equal(summaries[0]?.history[0]?.amountRupees, 150);
    assert.equal(summaries[0]?.order.payment?.refundStatus, 'Initiated');
  });
});

describe('Final Admin Panel — Store Settings & Pricing Enforcement', () => {
  it('validates prepaid store settings payload cleanly without COD option', () => {
    const valid = updateStoreSettingsSchema.safeParse({
      storeName: 'Barely Junk',
      supportEmail: 'support@barelyjunk.in',
      supportPhone: '+91 8320462841',
      supportHours: 'Everyday · 9 AM – 9 PM',
      deliveryFeeRupees: 45,
      freeDeliveryThresholdRupees: 349,
      handlingFeeRupees: 5,
      minOrderValueRupees: 150,
      onlineReservationTtlMinutes: 20,
      lowStockThreshold: 12,
      estimatedDispatchHours: 24,
      enableOnlinePayment: true,
      isStoreOpen: true,
      closureNotice: 'Back soon with fresh roasted batches.',
    });
    assert.equal(valid.success, true);

    const invalidFee = updateStoreSettingsSchema.safeParse({
      ...(valid.success ? valid.data : {}),
      deliveryFeeRupees: -5,
    });
    assert.equal(invalidFee.success, false);
  });

  it('computes dynamic delivery fee, handling fee, free delivery threshold, and minimum order enforcement', () => {
    const settingsRecord = serializeStoreSettingsRow({
      deliveryFeePaise: 5000,
      freeDeliveryThresholdPaise: 35000,
      handlingFeePaise: 500,
      minOrderValuePaise: 15000,
    });

    assert.throws(() => computeOrderPricingBreakdown(12000, settingsRecord));

    const paidShipping = computeOrderPricingBreakdown(20000, settingsRecord);
    assert.deepEqual(paidShipping, {
      subtotalPaise: 20000,
      taxPaise: 0,
      gstRateBps: 0,
      hsnCode: '',
      gstMode: 'disabled',
      deliveryFeePaise: 5000,
      handlingFeePaise: 500,
      totalPaise: 25500,
    });

    const freeShipping = computeOrderPricingBreakdown(35000, settingsRecord);
    assert.deepEqual(freeShipping, {
      subtotalPaise: 35000,
      taxPaise: 0,
      gstRateBps: 0,
      hsnCode: '',
      gstMode: 'disabled',
      deliveryFeePaise: 0,
      handlingFeePaise: 500,
      totalPaise: 35500,
    });
  });
});

describe('Phase 1 & Final Admin Panel — Route Authorization & DB Fail-Safe Boundaries', () => {
  it('enforces requireDatabase on all admin & public store-settings endpoints when MONGODB_URI is unset', async () => {
    delete process.env.MONGODB_URI;

    await withServer(createApp({ enableStaticHtmlFallback: false }), async (baseUrl) => {
      for (const req of [
        { method: 'GET', path: '/api/store/settings' },
        { method: 'GET', path: '/api/admin/customers' },
        { method: 'GET', path: '/api/admin/customers/u1' },
        { method: 'GET', path: '/api/admin/audit-logs' },
        { method: 'GET', path: '/api/admin/inventory' },
        { method: 'PATCH', path: '/api/admin/inventory/threshold' },
        { method: 'PATCH', path: '/api/admin/inventory/v1' },
        { method: 'GET', path: '/api/admin/categories' },
        { method: 'POST', path: '/api/admin/categories' },
        { method: 'POST', path: '/api/admin/media' },
        { method: 'GET', path: '/api/admin/refunds' },
        { method: 'POST', path: '/api/admin/orders/o1/cancel' },
        { method: 'GET', path: '/api/admin/settings' },
        { method: 'PATCH', path: '/api/admin/settings' },
        { method: 'POST', path: '/api/admin/products' },
        { method: 'DELETE', path: '/api/admin/products/some-id' },
      ]) {
        const res = await fetch(`${baseUrl}${req.path}`, {
          method: req.method,
          headers: { 'Content-Type': 'application/json' },
          body: req.method === 'POST' || req.method === 'PATCH' ? '{}' : undefined,
        });
        assert.equal(res.status, 503, `Expected 503 for ${req.method} ${req.path}`);
        const body = (await res.json()) as { code: string };
        assert.equal(body.code, 'DATABASE_NOT_CONFIGURED');
      }
    });
  });

  it('blocks non-admin authenticated callers via requireAdmin guard', async () => {
    const app = express();
    app.use((req, _res, next) => {
      (req as AuthRequest).auth = {
        via: 'cookie',
        user: {
          id: 'usr_cust',
          uid: null,
          email: 'customer@example.com',
          name: 'Customer',
          phone: '',
          role: 'customer',
          providersJson: '["email-otp"]',
          createdAt: '2026-11-19T00:00:00.000Z',
          updatedAt: '2026-11-19T00:00:00.000Z',
        },
      };
      next();
    });
    app.get('/customers', requireAdmin, (_req, res) => {
      res.json({ ok: true });
    });

    await withServer(app, async (baseUrl) => {
      const res = await fetch(`${baseUrl}/customers`);
      assert.equal(res.status, 403);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, 'FORBIDDEN');
    });
  });

  it('auto-restores product.inStock only when variant stock/availability is updated with sellable stock and no explicit inStock override', () => {
    assert.equal(
      shouldAutoRestoreProductInStock({
        explicitInStock: undefined,
        updatedVariantStockOrAvailability: true,
        variants: [
          { isAvailable: true, pricePaise: 5900, stockCount: 0 },
          { isAvailable: true, pricePaise: 18500, stockCount: 100 },
        ],
      }),
      true
    );

    assert.equal(
      shouldAutoRestoreProductInStock({
        explicitInStock: false,
        updatedVariantStockOrAvailability: true,
        variants: [{ isAvailable: true, pricePaise: 18500, stockCount: 100 }],
      }),
      false
    );

    assert.equal(
      shouldAutoRestoreProductInStock({
        explicitInStock: undefined,
        updatedVariantStockOrAvailability: false,
        variants: [{ isAvailable: true, pricePaise: 18500, stockCount: 100 }],
      }),
      false
    );

    assert.equal(
      shouldAutoRestoreProductInStock({
        explicitInStock: undefined,
        updatedVariantStockOrAvailability: true,
        variants: [
          { isAvailable: true, pricePaise: 5900, stockCount: 0 },
          { isAvailable: false, pricePaise: 18500, stockCount: 100 },
        ],
      }),
      false
    );
  });

  it('normalizes spaced pack sizes, handles sole-variant replacement (100g -> 50g), and resolves defaultSize case-insensitively', () => {
    const plan = planPatchedProductVariants(
      {
        prices: {
          '50   g': { price: 99, mrp: 120 },
          '200g': { price: 240, mrp: 280 },
        },
        removePackSizes: ['100G'],
      },
      ['100g']
    );

    assert.equal(plan.willLeaveEmptyVariants, false);
    assert.deepEqual(plan.sortedTouched, [
      ['50 g', '50 g'],
      ['200g', '200g'],
    ]);
    assert.deepEqual(plan.normalizedPrices.get('50 g'), { price: 99, mrp: 120 });
    assert.equal(plan.normalizedRemoveLowerSet.has('100g'), true);

    const emptyCheck = planPatchedProductVariants(
      {
        removePackSizes: ['100g'],
      },
      ['100g']
    );
    assert.equal(emptyCheck.willLeaveEmptyVariants, true);

    assert.equal(resolvePatchedDefaultSize(['200g', '50g'], '50G'), '50g');
    assert.equal(resolvePatchedDefaultSize(['50g', '200g'], '100g'), '50g');
  });
});
