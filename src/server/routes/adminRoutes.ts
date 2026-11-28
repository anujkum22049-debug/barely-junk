import crypto from 'node:crypto';
import { Router } from 'express';
import { and, desc, eq, gt, gte, ilike, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { type AppDatabase, db } from '../../db/index.ts';
import {
  adminAuditLogs,
  orderItems,
  orders,
  payments,
  products,
  productVariants,
  reviews,
  storeSettings,
  users,
  webhookEvents,
} from '../../db/schema.ts';
import {
  deriveRefundState,
  paiseToRupees,
  rupeesToPaise,
} from '../../services/paymentService.ts';
import type {
  AdminAuditLogItem,
  AdminCustomerDetail,
  AdminCustomerSummary,
  AdminInventoryVariantItem,
  AdminLowStockAlert,
  AdminOverviewMetrics,
  AdminPaginationMeta,
  AdminRefundLogEntry,
  AdminRefundOrderSummary,
  AuthProviderType,
  OrderStatus,
  OrderStockShortageItem,
  PackSize,
  UserRole,
} from '../../types.ts';
import {
  getRazorpayServerConfig,
  isProductionEnv,
  razorpayApiRequest,
} from '../config.ts';
import {
  buildOrderCancelledEmail,
  buildOrderDispatchedEmail,
  buildRefundUpdateEmail,
  dispatchIdempotentTransactionalEmail,
} from '../emailService.ts';
import {
  acquireOrderOperationLock,
  releaseOrderOperationLock,
} from '../dbRateLimitAndLocks.ts';
import { type AuthRequest, requireAdmin, requireAuth } from '../middleware/auth.ts';
import { serializeOrder, serializeProduct, serializeReview } from '../serializers.ts';
import {
  getActiveStoreSettings,
  serializeStoreSettingsRow,
  STORE_SETTINGS_ROW_ID,
  updateStoreSettingsSchema,
} from '../storeSettings.ts';

const router = Router();

type DbOrTx = Pick<AppDatabase, 'select' | 'insert' | 'update' | 'delete'>;

class InsufficientStockShortageError extends Error {}
class ConcurrentRefundConflictError extends Error {}
export class ProductNotFoundError extends Error {}
export class ProductReferencedInOrdersError extends Error {}
export class OrderNotFoundError extends Error {}
export class InvalidOrderCancelError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}
export class InventoryVariantNotFoundError extends Error {}
export class NegativeStockError extends Error {}

function slugifyProductText(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function safeParseProviders(raw: string): AuthProviderType[] {
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is AuthProviderType => item === 'email-otp' || item === 'google'
    );
  } catch {
    return [];
  }
}

export function buildCustomerDirectory(
  userRows: Array<{
    id: string;
    name: string;
    email: string;
    phone: string;
    role: string;
    providersJson: string;
    createdAt: string;
  }>,
  orderRows: Array<{
    id: string;
    userId: string;
    paymentStatus: string;
    totalPaise: number;
    createdAt: string;
  }>,
  paymentRows: Array<{
    orderId: string;
    refundedAmountPaise: number;
  }>
): AdminCustomerSummary[] {
  const refundedByOrder = new Map<string, number>();
  for (const p of paymentRows) {
    refundedByOrder.set(p.orderId, Math.max(0, p.refundedAmountPaise));
  }

  const statsByUser = new Map<
    string,
    {
      orderCount: number;
      paidOrderCount: number;
      totalPaidSpendPaise: number;
      totalRefundedPaise: number;
      lastOrderAt?: string;
    }
  >();

  for (const order of orderRows) {
    const current = statsByUser.get(order.userId) ?? {
      orderCount: 0,
      paidOrderCount: 0,
      totalPaidSpendPaise: 0,
      totalRefundedPaise: 0,
    };

    current.orderCount += 1;
    const refundedPaise = Math.min(order.totalPaise, refundedByOrder.get(order.id) ?? 0);
    if (
      order.paymentStatus === 'Paid' ||
      order.paymentStatus === 'Partially Refunded' ||
      order.paymentStatus === 'Refunded'
    ) {
      current.totalRefundedPaise += refundedPaise;
    }
    if (order.paymentStatus === 'Paid' || order.paymentStatus === 'Partially Refunded') {
      current.paidOrderCount += 1;
      current.totalPaidSpendPaise += Math.max(0, order.totalPaise - refundedPaise);
    }

    if (!current.lastOrderAt || order.createdAt > current.lastOrderAt) {
      current.lastOrderAt = order.createdAt;
    }

    statsByUser.set(order.userId, current);
  }

  return [...userRows]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((u) => {
      const stats = statsByUser.get(u.id);
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        phone: u.phone,
        role: (u.role === 'admin' ? 'admin' : 'customer') as UserRole,
        providers: safeParseProviders(u.providersJson),
        createdAt: u.createdAt,
        orderCount: stats?.orderCount ?? 0,
        paidOrderCount: stats?.paidOrderCount ?? 0,
        totalPaidSpendRupees: paiseToRupees(stats?.totalPaidSpendPaise ?? 0),
        totalRefundedRupees: paiseToRupees(stats?.totalRefundedPaise ?? 0),
        lastOrderAt: stats?.lastOrderAt,
      };
    });
}

export function computeAdminOverviewMetrics(input: {
  orders: Array<{
    id: string;
    status: string;
    inventoryStatus?: string | null;
    paymentMethod: string;
    paymentStatus: string;
    totalPaise: number;
  }>;
  payments: Array<{
    orderId: string;
    refundedAmountPaise: number;
  }>;
  reviews: Array<{ status: string }>;
  products: Array<{
    id: string;
    name: string;
    shortName: string;
    inStock: boolean;
    isActive: boolean;
  }>;
  variants: Array<{
    id: string;
    productId: string;
    packSize: string;
    pricePaise: number;
    stockCount: number;
    isAvailable: boolean;
  }>;
  users: Array<{ role: string }>;
  lowStockThreshold: number;
}): AdminOverviewMetrics {
  const refundedByOrder = new Map<string, number>();
  for (const p of input.payments) {
    refundedByOrder.set(p.orderId, Math.max(0, p.refundedAmountPaise));
  }

  const ordersByStatus: Record<OrderStatus, number> = {
    'Order Placed': 0,
    Processing: 0,
    Dispatched: 0,
    Completed: 0,
    Cancelled: 0,
  };

  let grossRevenuePaise = 0;
  let netRevenuePaise = 0;
  let totalRefundedPaise = 0;
  let paidOrdersCount = 0;
  let shortageOrdersCount = 0;

  for (const o of input.orders) {
    if (
      o.status === 'Order Placed' ||
      o.status === 'Processing' ||
      o.status === 'Dispatched' ||
      o.status === 'Completed' ||
      o.status === 'Cancelled'
    ) {
      ordersByStatus[o.status] += 1;
    }

    if (o.inventoryStatus === 'shortage' && o.status !== 'Cancelled') {
      shortageOrdersCount += 1;
    }

    const refundedPaise = Math.min(o.totalPaise, refundedByOrder.get(o.id) ?? 0);
    if (
      o.paymentStatus === 'Paid' ||
      o.paymentStatus === 'Partially Refunded' ||
      o.paymentStatus === 'Refunded'
    ) {
      grossRevenuePaise += Math.max(0, o.totalPaise);
      totalRefundedPaise += refundedPaise;
    }
    if (o.paymentStatus === 'Paid' || o.paymentStatus === 'Partially Refunded') {
      netRevenuePaise += Math.max(0, o.totalPaise - refundedPaise);
      paidOrdersCount += 1;
    }
  }

  let pendingReviewsCount = 0;
  let approvedReviewsCount = 0;
  for (const r of input.reviews) {
    if (r.status === 'Pending') pendingReviewsCount += 1;
    if (r.status === 'Approved') approvedReviewsCount += 1;
  }

  const productById = new Map(input.products.map((p) => [p.id, p]));
  const variantsByProduct = new Map<string, typeof input.variants>();
  const lowStockAlerts: AdminLowStockAlert[] = [];
  let lowStockVariantsCount = 0;
  let outOfStockVariantsCount = 0;

  for (const v of input.variants) {
    const list = variantsByProduct.get(v.productId) ?? [];
    list.push(v);
    variantsByProduct.set(v.productId, list);

    const parent = productById.get(v.productId);
    if (!parent || !v.isAvailable || v.pricePaise <= 0) continue;

    if (v.stockCount <= 0) {
      outOfStockVariantsCount += 1;
    } else if (v.stockCount <= input.lowStockThreshold) {
      lowStockVariantsCount += 1;
    }

    if (v.stockCount <= input.lowStockThreshold) {
      lowStockAlerts.push({
        variantId: v.id,
        productId: parent.id,
        productName: parent.name,
        shortName: parent.shortName,
        packSize: (v.packSize === '50g' || v.packSize === '200g' ? v.packSize : '100g') as PackSize,
        stockCount: Math.max(0, v.stockCount),
        isAvailable: Boolean(v.isAvailable),
        isActive: Boolean(parent.isActive),
      });
    }
  }

  lowStockAlerts.sort((a, b) => a.stockCount - b.stockCount);

  const outOfStockProductsCount = input.products.filter((p) => {
    if (!p.inStock) return true;
    const variants = variantsByProduct.get(p.id) ?? [];
    if (variants.length === 0) return false;
    return !variants.some((v) => v.isAvailable && v.pricePaise > 0 && v.stockCount > 0);
  }).length;

  const netRupees = paiseToRupees(netRevenuePaise);

  return {
    totalRevenueRupees: netRupees,
    netRevenueRupees: netRupees,
    grossRevenueRupees: paiseToRupees(grossRevenuePaise),
    totalRefundedRupees: paiseToRupees(totalRefundedPaise),
    paidOrdersCount,
    totalOrdersCount: input.orders.length,
    ordersByStatus,
    pendingReviewsCount,
    approvedReviewsCount,
    lowStockVariantsCount,
    outOfStockVariantsCount,
    outOfStockProductsCount,
    shortageOrdersCount,
    totalCustomersCount: input.users.filter((u) => u.role === 'customer').length,
    lowStockThreshold: input.lowStockThreshold,
    lowStockAlerts,
  };
}

export function parsePaginationQuery(
  query: Record<string, unknown>,
  defaultLimit = 50,
  maxLimit = 100
): { page: number; limit: number; offset: number } {
  const rawPage = Number(query.page);
  const rawLimit = Number(query.limit);
  const page =
    Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const limit =
    Number.isFinite(rawLimit) && rawLimit >= 1
      ? Math.min(maxLimit, Math.floor(rawLimit))
      : defaultLimit;
  return {
    page,
    limit,
    offset: (page - 1) * limit,
  };
}

export function buildPaginationMeta(
  page: number,
  limit: number,
  totalCount: number
): AdminPaginationMeta {
  const safeTotal = Math.max(0, Math.floor(totalCount));
  const totalPages = Math.max(1, Math.ceil(safeTotal / Math.max(1, limit)));
  return {
    page: Math.min(page, totalPages),
    limit,
    totalCount: safeTotal,
    totalPages,
  };
}

export function computeAdminOverviewFromAggregates(input: {
  orderAggregates: Array<{
    status: string;
    inventoryStatus: string | null;
    paymentStatus: string;
    count: number;
    totalPaise: number | string;
    refundedPaise: number | string;
  }>;
  reviewCounts: Array<{ status: string; count: number }>;
  userCounts: Array<{ role: string; count: number }>;
  products: Array<{
    id: string;
    name: string;
    shortName: string;
    inStock: boolean;
    isActive: boolean;
  }>;
  variants: Array<{
    id: string;
    productId: string;
    packSize: string;
    pricePaise: number;
    stockCount: number;
    isAvailable: boolean;
  }>;
  lowStockThreshold: number;
}): AdminOverviewMetrics {
  const ordersByStatus: Record<OrderStatus, number> = {
    'Order Placed': 0,
    Processing: 0,
    Dispatched: 0,
    Completed: 0,
    Cancelled: 0,
  };

  let totalOrdersCount = 0;
  let grossRevenuePaise = 0;
  let netRevenuePaise = 0;
  let totalRefundedPaise = 0;
  let paidOrdersCount = 0;
  let shortageOrdersCount = 0;

  for (const row of input.orderAggregates) {
    const cnt = Math.max(0, Number(row.count || 0));
    const sumTotal = Math.max(0, Number(row.totalPaise || 0));
    const sumRefunded = Math.min(sumTotal, Math.max(0, Number(row.refundedPaise || 0)));

    totalOrdersCount += cnt;
    if (
      row.status === 'Order Placed' ||
      row.status === 'Processing' ||
      row.status === 'Dispatched' ||
      row.status === 'Completed' ||
      row.status === 'Cancelled'
    ) {
      ordersByStatus[row.status] += cnt;
    }

    if (row.inventoryStatus === 'shortage' && row.status !== 'Cancelled') {
      shortageOrdersCount += cnt;
    }

    if (
      row.paymentStatus === 'Paid' ||
      row.paymentStatus === 'Partially Refunded' ||
      row.paymentStatus === 'Refunded'
    ) {
      grossRevenuePaise += sumTotal;
      totalRefundedPaise += sumRefunded;
    }
    if (row.paymentStatus === 'Paid' || row.paymentStatus === 'Partially Refunded') {
      netRevenuePaise += Math.max(0, sumTotal - sumRefunded);
      paidOrdersCount += cnt;
    }
  }

  let pendingReviewsCount = 0;
  let approvedReviewsCount = 0;
  for (const row of input.reviewCounts) {
    const cnt = Math.max(0, Number(row.count || 0));
    if (row.status === 'Pending') pendingReviewsCount += cnt;
    if (row.status === 'Approved') approvedReviewsCount += cnt;
  }

  let totalCustomersCount = 0;
  for (const row of input.userCounts) {
    if (row.role === 'customer') {
      totalCustomersCount += Math.max(0, Number(row.count || 0));
    }
  }

  const productById = new Map(input.products.map((p) => [p.id, p]));
  const variantsByProduct = new Map<string, typeof input.variants>();
  const lowStockAlerts: AdminLowStockAlert[] = [];
  let lowStockVariantsCount = 0;
  let outOfStockVariantsCount = 0;

  for (const v of input.variants) {
    const list = variantsByProduct.get(v.productId) ?? [];
    list.push(v);
    variantsByProduct.set(v.productId, list);

    const parent = productById.get(v.productId);
    if (!parent || !v.isAvailable || v.pricePaise <= 0) continue;

    if (v.stockCount <= 0) {
      outOfStockVariantsCount += 1;
    } else if (v.stockCount <= input.lowStockThreshold) {
      lowStockVariantsCount += 1;
    }

    if (v.stockCount <= input.lowStockThreshold) {
      lowStockAlerts.push({
        variantId: v.id,
        productId: parent.id,
        productName: parent.name,
        shortName: parent.shortName,
        packSize: (v.packSize === '50g' || v.packSize === '200g' ? v.packSize : '100g') as PackSize,
        stockCount: Math.max(0, v.stockCount),
        isAvailable: Boolean(v.isAvailable),
        isActive: Boolean(parent.isActive),
      });
    }
  }

  lowStockAlerts.sort((a, b) => a.stockCount - b.stockCount);

  const outOfStockProductsCount = input.products.filter((p) => {
    if (!p.inStock) return true;
    const variants = variantsByProduct.get(p.id) ?? [];
    if (variants.length === 0) return false;
    return !variants.some((v) => v.isAvailable && v.pricePaise > 0 && v.stockCount > 0);
  }).length;

  const netRupees = paiseToRupees(netRevenuePaise);

  return {
    totalRevenueRupees: netRupees,
    netRevenueRupees: netRupees,
    grossRevenueRupees: paiseToRupees(grossRevenuePaise),
    totalRefundedRupees: paiseToRupees(totalRefundedPaise),
    paidOrdersCount,
    totalOrdersCount,
    ordersByStatus,
    pendingReviewsCount,
    approvedReviewsCount,
    lowStockVariantsCount,
    outOfStockVariantsCount,
    outOfStockProductsCount,
    shortageOrdersCount,
    totalCustomersCount,
    lowStockThreshold: input.lowStockThreshold,
    lowStockAlerts,
  };
}

export function parseAuditLogRow(row: {
  id: string;
  adminUserId: string;
  adminEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  detailsJson: string;
  createdAt: string;
}): AdminAuditLogItem {
  let details: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.detailsJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      details = parsed as Record<string, unknown>;
    }
  } catch {
    details = {};
  }
  return {
    id: row.id,
    adminUserId: row.adminUserId,
    adminEmail: row.adminEmail,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    details,
    createdAt: row.createdAt,
  };
}

export interface AdminProductDeleteStore {
  findProduct(productId: string): Promise<{ id: string; name: string; slug: string } | null>;
  hasHistoricalOrderReference(productId: string): Promise<boolean>;
  deleteProductAndRecordAudit(
    product: { id: string; name: string; slug: string },
    nowIso: string
  ): Promise<void>;
}

export async function deleteAdminProductWithGuard(
  store: AdminProductDeleteStore,
  productId: string,
  nowIso: string = new Date().toISOString()
): Promise<{ deleted: true; productId: string }> {
  const existing = await store.findProduct(productId);
  if (!existing) {
    throw new ProductNotFoundError('Product not found.');
  }

  const referenced = await store.hasHistoricalOrderReference(productId);
  if (referenced) {
    throw new ProductReferencedInOrdersError(
      'This product is referenced by historical customer orders and cannot be hard-deleted. Archive (hide) it instead to preserve order records.'
    );
  }

  await store.deleteProductAndRecordAudit(existing, nowIso);
  return { deleted: true, productId };
}

export interface CancelOrderStore {
  getOrder(orderId: string): Promise<{
    id: string;
    status: string;
    inventoryStatus: string;
    stockShortageJson: string | null;
    paymentMethod: string;
    paymentStatus: string;
  } | null>;
  getPayment(orderId: string): Promise<{
    id: string;
    orderId: string;
    razorpayOrderId: string | null;
    razorpayPaymentId: string | null;
    gatewayStatus: string | null;
    paymentStatus: string;
    amountPaise: number;
    refundedAmountPaise: number;
  } | null>;
  issueGatewayRefund(params: {
    razorpayPaymentId: string;
    amountPaise: number;
    reason: string;
  }): Promise<{ refundId: string }>;
  applyCancellationTx(params: {
    orderId: string;
    reason: string;
    nowIso: string;
    refund?: {
      paymentId: string;
      refundId: string;
      nextRefundedAmountPaise: number;
      paymentStatus: string;
      refundStatus: string;
      refundType: string;
      expectedPriorRefundedPaise: number;
      razorpayOrderId: string | null;
      razorpayPaymentId: string | null;
    };
  }): Promise<{ restoredUnits: number; inventoryTransition: string }>;
}

export async function cancelAdminOrderWithGuard(
  store: CancelOrderStore,
  input: {
    orderId: string;
    reason: string;
    refundRemaining: boolean;
    liveGatewayConfigured: boolean;
    isProduction: boolean;
    allowedStatuses?: OrderStatus[];
    nowIso?: string;
  }
): Promise<{
  cancelled: true;
  restoredUnits: number;
  refundId?: string;
}> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const order = await store.getOrder(input.orderId);
  if (!order) {
    throw new OrderNotFoundError('Order not found.');
  }
  if (order.status === 'Cancelled') {
    throw new InvalidOrderCancelError(
      'ORDER_ALREADY_CANCELLED',
      'Order is already cancelled.'
    );
  }
  if (order.status === 'Completed') {
    throw new InvalidOrderCancelError(
      'ORDER_ALREADY_COMPLETED',
      'Delivered (Completed) orders cannot be cancelled. Use Refunds if a post-delivery refund is needed.'
    );
  }
  if (
    input.allowedStatuses &&
    !input.allowedStatuses.includes(order.status as OrderStatus)
  ) {
    throw new InvalidOrderCancelError(
      'CANCELLATION_NOT_ALLOWED',
      `Orders in ${order.status} status can no longer be cancelled online. Please contact support.`
    );
  }

  const payment = await store.getPayment(input.orderId);
  if (
    order.paymentMethod === 'Online Payment' &&
    payment?.gatewayStatus === 'authorized' &&
    order.paymentStatus === 'Pending'
  ) {
    throw new InvalidOrderCancelError(
      'PAYMENT_AUTHORIZED_AWAITING_CAPTURE',
      'Payment is currently authorized and awaiting Razorpay capture webhook before it can be cancelled or refunded.'
    );
  }

  let refundPayload:
    | {
        paymentId: string;
        refundId: string;
        nextRefundedAmountPaise: number;
        paymentStatus: string;
        refundStatus: string;
        refundType: string;
        expectedPriorRefundedPaise: number;
        razorpayOrderId: string | null;
        razorpayPaymentId: string | null;
      }
    | undefined;

  if (
    input.refundRemaining &&
    payment &&
    (payment.paymentStatus === 'Paid' || payment.paymentStatus === 'Partially Refunded')
  ) {
    const remainingPaise = Math.max(0, payment.amountPaise - payment.refundedAmountPaise);
    if (remainingPaise > 0) {
      let refundId: string;
      if (input.liveGatewayConfigured && payment.razorpayPaymentId) {
        const res = await store.issueGatewayRefund({
          razorpayPaymentId: payment.razorpayPaymentId,
          amountPaise: remainingPaise,
          reason: input.reason,
        });
        refundId = res.refundId;
      } else if (input.isProduction) {
        if (!input.liveGatewayConfigured) {
          throw new InvalidOrderCancelError(
            'RAZORPAY_NOT_CONFIGURED',
            'Razorpay credentials are required in production to refund captured online payments on cancellation.'
          );
        }
        throw new InvalidOrderCancelError(
          'MISSING_RAZORPAY_PAYMENT_ID',
          'Cannot issue production refund because Razorpay payment ID is missing on this payment record.'
        );
      } else {
        refundId = `rfnd_local_${crypto.randomBytes(6).toString('hex')}`;
      }

      const nextTotal = payment.refundedAmountPaise + remainingPaise;
      const derived = deriveRefundState(payment.amountPaise, nextTotal);
      refundPayload = {
        paymentId: payment.id,
        refundId,
        nextRefundedAmountPaise: derived.refundedAmount,
        paymentStatus: derived.paymentStatus,
        refundStatus: derived.refundStatus,
        refundType: derived.refundType,
        expectedPriorRefundedPaise: payment.refundedAmountPaise,
        razorpayOrderId: payment.razorpayOrderId,
        razorpayPaymentId: payment.razorpayPaymentId,
      };
    }
  }

  const outcome = await store.applyCancellationTx({
    orderId: input.orderId,
    reason: input.reason,
    nowIso,
    refund: refundPayload,
  });

  return {
    cancelled: true,
    restoredUnits: outcome.restoredUnits,
    refundId: refundPayload?.refundId,
  };
}

export async function resolveRefundGatewayExecution(input: {
  liveGatewayConfigured: boolean;
  isProduction: boolean;
  razorpayPaymentId: string | null | undefined;
  amountPaise: number;
  reason?: string;
  issueGatewayRefund: (params: {
    razorpayPaymentId: string;
    amountPaise: number;
    reason?: string;
  }) => Promise<{ refundId: string }>;
}): Promise<
  | { ok: true; refundId: string }
  | { ok: false; status: number; code: string; message: string }
> {
  if (input.liveGatewayConfigured && input.razorpayPaymentId) {
    try {
      const rzpRefund = await input.issueGatewayRefund({
        razorpayPaymentId: input.razorpayPaymentId,
        amountPaise: input.amountPaise,
        reason: input.reason,
      });
      return { ok: true, refundId: rzpRefund.refundId };
    } catch (err) {
      return {
        ok: false,
        status: 502,
        code: 'RAZORPAY_REFUND_FAILED',
        message:
          err instanceof Error ? err.message : 'Unable to process Razorpay refund.',
      };
    }
  }

  if (input.isProduction) {
    if (!input.liveGatewayConfigured) {
      return {
        ok: false,
        status: 503,
        code: 'RAZORPAY_NOT_CONFIGURED',
        message: 'Razorpay credentials required to process live refunds.',
      };
    }
    return {
      ok: false,
      status: 409,
      code: 'MISSING_RAZORPAY_PAYMENT_ID',
      message:
        'Cannot issue production refund because Razorpay payment ID is missing on this payment record.',
    };
  }

  return {
    ok: true,
    refundId: `rfnd_local_${crypto.randomBytes(6).toString('hex')}`,
  };
}

export const adjustInventoryVariantSchema = z.object({
  mode: z.enum(['set', 'adjust']).default('set'),
  quantity: z.number().int().min(-100000).max(100000),
  isAvailable: z.boolean().optional(),
  reason: z.string().trim().max(200).optional(),
});

export interface InventoryAdjustStore {
  getVariant(variantId: string): Promise<{
    id: string;
    productId: string;
    packSize: string;
    stockCount: number;
    isAvailable: boolean;
  } | null>;
  applyStockUpdateTx(params: {
    variantId: string;
    productId: string;
    packSize: string;
    mode: 'set' | 'adjust';
    quantity: number;
    previousStock: number;
    nextIsAvailable?: boolean;
    reason?: string;
    nowIso: string;
  }): Promise<{ newStockCount: number } | null>;
}

export async function adjustInventoryVariantWithGuard(
  store: InventoryAdjustStore,
  input: {
    variantId: string;
    mode: 'set' | 'adjust';
    quantity: number;
    isAvailable?: boolean;
    reason?: string;
    nowIso?: string;
  }
): Promise<{
  variantId: string;
  previousStock: number;
  newStockCount: number;
}> {
  const existing = await store.getVariant(input.variantId);
  if (!existing) {
    throw new InventoryVariantNotFoundError('Inventory variant not found.');
  }

  if (input.mode === 'set' && input.quantity < 0) {
    throw new NegativeStockError('Stock count cannot be negative.');
  }
  if (input.mode === 'adjust' && existing.stockCount + input.quantity < 0) {
    throw new NegativeStockError(
      `Cannot reduce ${existing.packSize} stock by ${Math.abs(input.quantity)}; only ${existing.stockCount} currently on hand.`
    );
  }

  const nowIso = input.nowIso ?? new Date().toISOString();
  const updated = await store.applyStockUpdateTx({
    variantId: existing.id,
    productId: existing.productId,
    packSize: existing.packSize,
    mode: input.mode,
    quantity: input.quantity,
    previousStock: existing.stockCount,
    nextIsAvailable: input.isAvailable,
    reason: input.reason,
    nowIso,
  });

  if (!updated) {
    throw new NegativeStockError(
      'Insufficient stock available to complete negative adjustment concurrently.'
    );
  }

  return {
    variantId: existing.id,
    previousStock: existing.stockCount,
    newStockCount: updated.newStockCount,
  };
}

export function buildRefundOrderSummaries(input: {
  orders: Array<typeof orders.$inferSelect>;
  itemsByOrder: Map<string, Array<typeof orderItems.$inferSelect>>;
  paymentByOrder: Map<string, typeof payments.$inferSelect>;
  userById: Map<string, { name: string; email: string; phone: string }>;
  auditRows: Array<typeof adminAuditLogs.$inferSelect>;
}): AdminRefundOrderSummary[] {
  const historyByOrder = new Map<string, AdminRefundLogEntry[]>();

  for (const row of input.auditRows) {
    if (
      row.targetType !== 'order' ||
      (row.action !== 'order.refund' && row.action !== 'order.cancelled')
    ) {
      continue;
    }
    const parsed = parseAuditLogRow(row);
    const refundId =
      typeof parsed.details.refundId === 'string'
        ? parsed.details.refundId
        : undefined;
    if (row.action === 'order.cancelled' && !refundId) continue;

    const entry: AdminRefundLogEntry = {
      id: parsed.id,
      orderId: parsed.targetId,
      adminEmail: parsed.adminEmail,
      action: parsed.action,
      refundId,
      amountRupees:
        typeof parsed.details.amountRupees === 'number'
          ? parsed.details.amountRupees
          : undefined,
      reason:
        typeof parsed.details.reason === 'string'
          ? parsed.details.reason
          : undefined,
      createdAt: parsed.createdAt,
    };
    const list = historyByOrder.get(parsed.targetId) ?? [];
    list.push(entry);
    historyByOrder.set(parsed.targetId, list);
  }

  return input.orders
    .filter(
      (o) =>
        o.paymentMethod === 'Online Payment' &&
        (o.paymentStatus === 'Paid' ||
          o.paymentStatus === 'Partially Refunded' ||
          o.paymentStatus === 'Refunded')
    )
    .map((o) => ({
      order: serializeOrder(
        o,
        input.itemsByOrder.get(o.id) ?? [],
        input.paymentByOrder.get(o.id) ?? null,
        input.userById.get(o.userId) ?? null
      ),
      history: historyByOrder.get(o.id) ?? [],
    }));
}

async function recordAdminAudit(
  executor: DbOrTx,
  req: AuthRequest,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, unknown> = {},
  createdAt: string = new Date().toISOString()
): Promise<void> {
  if (!req.auth?.user) return;
  await executor.insert(adminAuditLogs).values({
    id: `aud_${crypto.randomUUID()}`,
    adminUserId: req.auth.user.id,
    adminEmail: req.auth.user.email,
    action,
    targetType,
    targetId,
    detailsJson: JSON.stringify(details),
    createdAt,
  });
}

// Every route in this router requires BOTH authenticated identity AND database admin role
router.use(requireAuth, requireAdmin);

router.get('/overview', async (_req, res, next) => {
  try {
    const [
      orderAggregates,
      reviewCounts,
      userCounts,
      allProducts,
      allVariants,
      activeSettings,
    ] = await Promise.all([
      db
        .select({
          status: orders.status,
          inventoryStatus: orders.inventoryStatus,
          paymentStatus: orders.paymentStatus,
          count: sql<number>`count(*)::int`,
          totalPaise: sql<number>`coalesce(sum(${orders.totalPaise}), 0)::bigint`,
          refundedPaise: sql<number>`coalesce(sum(least(${orders.totalPaise}, coalesce(${payments.refundedAmountPaise}, 0))), 0)::bigint`,
        })
        .from(orders)
        .leftJoin(payments, eq(orders.id, payments.orderId))
        .groupBy(orders.status, orders.inventoryStatus, orders.paymentStatus),
      db
        .select({
          status: reviews.status,
          count: sql<number>`count(*)::int`,
        })
        .from(reviews)
        .groupBy(reviews.status),
      db
        .select({
          role: users.role,
          count: sql<number>`count(*)::int`,
        })
        .from(users)
        .groupBy(users.role),
      db
        .select({
          id: products.id,
          name: products.name,
          shortName: products.shortName,
          inStock: products.inStock,
          isActive: products.isActive,
        })
        .from(products),
      db
        .select({
          id: productVariants.id,
          productId: productVariants.productId,
          packSize: productVariants.packSize,
          pricePaise: productVariants.pricePaise,
          stockCount: productVariants.stockCount,
          isAvailable: productVariants.isAvailable,
        })
        .from(productVariants),
      getActiveStoreSettings(),
    ]);

    const metrics = computeAdminOverviewFromAggregates({
      orderAggregates,
      reviewCounts,
      userCounts,
      products: allProducts,
      variants: allVariants,
      lowStockThreshold: activeSettings.settings.lowStockThreshold,
    });

    res.json({ metrics });
  } catch (err) {
    next(err);
  }
});

router.get('/orders', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePaginationQuery(req.query as Record<string, unknown>, 50, 100);
    const statusParam = typeof req.query.status === 'string' ? req.query.status.trim() : 'All';
    const searchParam = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const conditions: SQL[] = [];
    if (statusParam === 'Shortages') {
      conditions.push(and(eq(orders.inventoryStatus, 'shortage'), ne(orders.status, 'Cancelled'))!);
    } else if (
      statusParam === 'Order Placed' ||
      statusParam === 'Processing' ||
      statusParam === 'Dispatched' ||
      statusParam === 'Completed' ||
      statusParam === 'Cancelled'
    ) {
      conditions.push(eq(orders.status, statusParam));
    }

    if (searchParam) {
      const pattern = `%${searchParam}%`;
      conditions.push(
        or(
          ilike(orders.id, pattern),
          ilike(users.name, pattern),
          ilike(users.email, pattern),
          ilike(payments.razorpayOrderId, pattern),
          ilike(payments.razorpayPaymentId, pattern)
        )!
      );
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [{ count: totalCountRaw }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(orders)
      .leftJoin(users, eq(orders.userId, users.id))
      .leftJoin(payments, eq(orders.id, payments.orderId))
      .where(whereClause);

    const totalCount = Math.max(0, Number(totalCountRaw || 0));
    const pagination = buildPaginationMeta(page, limit, totalCount);
    const effectiveOffset = (pagination.page - 1) * pagination.limit;

    if (totalCount === 0) {
      res.json({ orders: [], pagination });
      return;
    }

    const pageRows = await db
      .select({
        order: orders,
        payment: payments,
        userName: users.name,
        userEmail: users.email,
        userPhone: users.phone,
      })
      .from(orders)
      .leftJoin(users, eq(orders.userId, users.id))
      .leftJoin(payments, eq(orders.id, payments.orderId))
      .where(whereClause)
      .orderBy(desc(orders.createdAt))
      .limit(pagination.limit)
      .offset(effectiveOffset);

    const orderIds = pageRows.map((row) => row.order.id);
    const pageItems =
      orderIds.length > 0
        ? await db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds))
        : [];

    const itemsByOrder = new Map<string, typeof pageItems>();
    for (const item of pageItems) {
      const list = itemsByOrder.get(item.orderId) ?? [];
      list.push(item);
      itemsByOrder.set(item.orderId, list);
    }

    res.json({
      orders: pageRows.map((row) =>
        serializeOrder(
          row.order,
          itemsByOrder.get(row.order.id) ?? [],
          row.payment ?? null,
          row.userEmail
            ? { name: row.userName ?? '', email: row.userEmail, phone: row.userPhone ?? '' }
            : null
        )
      ),
      pagination,
    });
  } catch (err) {
    next(err);
  }
});

export const updateOrderStatusSchema = z.object({
  status: z.enum(['Order Placed', 'Processing', 'Dispatched', 'Completed']),
  trackingCourier: z.string().trim().max(80).optional(),
  trackingNumber: z.string().trim().max(80).optional(),
  trackingUrl: z
    .string()
    .trim()
    .max(300)
    .refine(
      (val) => {
        if (!val) return true;
        try {
          const parsed = new URL(val);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      },
      { message: 'Tracking URL must be a valid http(s) link.' }
    )
    .optional(),
});

router.patch('/orders/:id/status', async (req: AuthRequest, res, next) => {
  try {
    const orderId = (req.params.id ?? '').trim();
    const parsed = updateOrderStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message:
          parsed.error.issues[0]?.message ||
          'Status must be Order Placed, Processing, Dispatched, or Completed.',
      });
      return;
    }

    const [existing] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);
    if (!existing) {
      res.status(404).json({ code: 'ORDER_NOT_FOUND', message: 'Order not found.' });
      return;
    }

    if (existing.status === 'Cancelled') {
      res.status(409).json({
        code: 'ORDER_CANCELLED',
        message: 'Cancelled orders cannot change fulfillment status.',
      });
      return;
    }

    const nextStatus = parsed.data.status;

    if (
      nextStatus === 'Processing' ||
      nextStatus === 'Dispatched' ||
      nextStatus === 'Completed'
    ) {
      if (existing.inventoryStatus !== 'reserved') {
        res.status(409).json({
          code: 'INVENTORY_SHORTAGE_UNRESOLVED',
          message:
            existing.inventoryStatus === 'shortage'
              ? 'Resolve stock shortage via Allocate Stock before processing, dispatching, or completing this order.'
              : 'Cannot fulfill an order whose inventory reservation was released.',
        });
        return;
      }

      if (
        existing.paymentMethod === 'Online Payment' &&
        existing.paymentStatus !== 'Paid' &&
        existing.paymentStatus !== 'Partially Refunded'
      ) {
        res.status(409).json({
          code: 'PAYMENT_NOT_CAPTURED',
          message:
            'Online Payment orders cannot be fulfilled or completed before payment is captured.',
        });
        return;
      }
    }

    if (nextStatus === 'Order Placed' && existing.status === 'Completed') {
      const [existingReview] = await db
        .select({ id: reviews.id })
        .from(reviews)
        .where(eq(reviews.orderId, orderId))
        .limit(1);
      if (existingReview) {
        res.status(409).json({
          code: 'ORDER_HAS_REVIEWS',
          message:
            'Cannot revert a Completed order to Order Placed after verified customer reviews exist.',
        });
        return;
      }
    }

    const nowIso = new Date().toISOString();
    const completedAt =
      nextStatus === 'Completed'
        ? existing.completedAt ?? nowIso
        : nextStatus === 'Order Placed'
          ? null
          : existing.completedAt;
    const dispatchedAt =
      nextStatus === 'Dispatched'
        ? existing.dispatchedAt ?? nowIso
        : nextStatus === 'Order Placed'
          ? null
          : existing.dispatchedAt;
    const trackingCourier =
      parsed.data.trackingCourier !== undefined
        ? parsed.data.trackingCourier || null
        : existing.trackingCourier;
    const trackingNumber =
      parsed.data.trackingNumber !== undefined
        ? parsed.data.trackingNumber || null
        : existing.trackingNumber;
    const trackingUrl =
      parsed.data.trackingUrl !== undefined
        ? parsed.data.trackingUrl || null
        : existing.trackingUrl;

    const updatedRow = await db.transaction(async (tx) => {
      const [ord] = await tx
        .update(orders)
        .set({
          status: nextStatus,
          trackingCourier,
          trackingNumber,
          trackingUrl,
          dispatchedAt,
          completedAt,
          updatedAt: nowIso,
        })
        .where(eq(orders.id, orderId))
        .returning();

      await recordAdminAudit(
        tx,
        req,
        'order.status_updated',
        'order',
        orderId,
        {
          previousStatus: existing.status,
          nextStatus,
          ...(trackingCourier ? { trackingCourier } : {}),
          ...(trackingNumber ? { trackingNumber } : {}),
          ...(trackingUrl ? { trackingUrl } : {}),
        },
        nowIso
      );

      return ord;
    });

    const [items, paymentRows, ownerRows] = await Promise.all([
      db.select().from(orderItems).where(eq(orderItems.orderId, orderId)),
      db.select().from(payments).where(eq(payments.orderId, orderId)).limit(1),
      db
        .select({ name: users.name, email: users.email, phone: users.phone })
        .from(users)
        .where(eq(users.id, updatedRow.userId))
        .limit(1),
    ]);

    const serializedOrder = serializeOrder(
      updatedRow,
      items,
      paymentRows[0] ?? null,
      ownerRows[0] ?? null
    );

    if (
      nextStatus === 'Dispatched' &&
      existing.status !== 'Dispatched' &&
      serializedOrder.customerEmail
    ) {
      void getActiveStoreSettings()
        .then((active) =>
          dispatchIdempotentTransactionalEmail({
            dedupKey: `email:order_dispatched:${serializedOrder.id}`,
            eventName: 'email.order_dispatched',
            to: serializedOrder.customerEmail,
            content: buildOrderDispatchedEmail({
              order: serializedOrder,
              storeName: active.settings.storeName,
              supportEmail: active.settings.supportEmail,
            }),
          })
        )
        .catch(() => {});
    }

    res.json({
      order: serializedOrder,
    });
  } catch (err) {
    next(err);
  }
});

const cancelOrderSchema = z.object({
  reason: z.string().trim().min(3, 'Cancellation reason is required (min 3 characters).').max(300),
  refundRemaining: z.boolean().optional().default(true),
});

router.post('/orders/:id/cancel', async (req: AuthRequest, res, next) => {
  const orderId = (req.params.id ?? '').trim();
  const lock = await acquireOrderOperationLock(orderId, 60_000);
  if (!lock.acquired) {
    res.status(409).json({
      code: 'ORDER_OPERATION_IN_PROGRESS',
      message: 'Another refund or cancellation is currently in progress for this order.',
    });
    return;
  }

  try {
    const parsed = cancelOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Valid cancellation reason is required.',
      });
      return;
    }

    const rzpConfig = getRazorpayServerConfig();
    const outcome = await cancelAdminOrderWithGuard(
      {
        async getOrder(id) {
          const [row] = await db
            .select({
              id: orders.id,
              status: orders.status,
              inventoryStatus: orders.inventoryStatus,
              stockShortageJson: orders.stockShortageJson,
              paymentMethod: orders.paymentMethod,
              paymentStatus: orders.paymentStatus,
            })
            .from(orders)
            .where(eq(orders.id, id))
            .limit(1);
          return row ?? null;
        },
        async getPayment(id) {
          const [row] = await db
            .select({
              id: payments.id,
              orderId: payments.orderId,
              razorpayOrderId: payments.razorpayOrderId,
              razorpayPaymentId: payments.razorpayPaymentId,
              gatewayStatus: payments.gatewayStatus,
              paymentStatus: payments.paymentStatus,
              amountPaise: payments.amountPaise,
              refundedAmountPaise: payments.refundedAmountPaise,
            })
            .from(payments)
            .where(eq(payments.orderId, id))
            .limit(1);
          return row ?? null;
        },
        async issueGatewayRefund({ razorpayPaymentId, amountPaise, reason }) {
          const rzpRefund = await razorpayApiRequest<{ id: string }>(
            `/payments/${encodeURIComponent(razorpayPaymentId)}/refund`,
            {
              method: 'POST',
              body: {
                amount: amountPaise,
                notes: { reason, source: 'admin_order_cancel' },
              },
            }
          );
          return { refundId: rzpRefund.id };
        },
        async applyCancellationTx({ orderId: targetOrderId, reason, nowIso, refund }) {
          return db.transaction(async (tx) => {
            const [claimedOrder] = await tx
              .update(orders)
              .set({
                status: 'Cancelled',
                cancelledAt: nowIso,
                cancellationReason: reason,
                reservationExpiresAt: null,
                updatedAt: nowIso,
                ...(refund ? { paymentStatus: refund.paymentStatus } : {}),
              })
              .where(and(eq(orders.id, targetOrderId), sql`${orders.status} <> 'Cancelled'`))
              .returning();

            if (!claimedOrder) {
              throw new InvalidOrderCancelError(
                'ORDER_ALREADY_CANCELLED',
                'Order was cancelled concurrently.'
              );
            }

            if (refund) {
              const [updatedPay] = await tx
                .update(payments)
                .set({
                  gatewayStatus:
                    refund.paymentStatus === 'Refunded' ? 'refunded' : undefined,
                  paymentStatus: refund.paymentStatus,
                  refundStatus: refund.refundStatus,
                  refundType: refund.refundType,
                  refundedAmountPaise: refund.nextRefundedAmountPaise,
                  lastRefundId: refund.refundId,
                  updatedAt: nowIso,
                })
                .where(
                  and(
                    eq(payments.id, refund.paymentId),
                    eq(payments.refundedAmountPaise, refund.expectedPriorRefundedPaise)
                  )
                )
                .returning({ id: payments.id });

              if (!updatedPay) {
                throw new ConcurrentRefundConflictError(
                  'Payment refund balance changed concurrently.'
                );
              }

              await tx
                .insert(webhookEvents)
                .values({
                  eventId: `refund_applied:${refund.refundId}`,
                  eventName: 'refund.admin_cancel_initiated',
                  razorpayOrderId: refund.razorpayOrderId,
                  razorpayPaymentId: refund.razorpayPaymentId,
                  eventCreatedAt: Math.floor(Date.now() / 1000),
                  processedAt: nowIso,
                })
                .onConflictDoNothing();
            }

            let restoredUnits = 0;
            let inventoryTransition = 'unchanged';

            if (
              claimedOrder.inventoryStatus === 'reserved' ||
              claimedOrder.inventoryStatus === 'shortage'
            ) {
              const [releasedClaim] = await tx
                .update(orders)
                .set({
                  inventoryStatus: 'released',
                  stockShortageJson: null,
                  updatedAt: nowIso,
                })
                .where(
                  and(
                    eq(orders.id, targetOrderId),
                    inArray(orders.inventoryStatus, ['reserved', 'shortage'])
                  )
                )
                .returning({ id: orders.id });

              if (releasedClaim) {
                const items = await tx
                  .select()
                  .from(orderItems)
                  .where(eq(orderItems.orderId, targetOrderId));

                let shortageByKey = new Map<string, OrderStockShortageItem>();
                if (
                  claimedOrder.inventoryStatus === 'shortage' &&
                  claimedOrder.stockShortageJson
                ) {
                  try {
                    const parsedShortages = JSON.parse(
                      claimedOrder.stockShortageJson
                    ) as OrderStockShortageItem[];
                    shortageByKey = new Map(
                      parsedShortages.map((s) => [`${s.productId}::${s.packSize}`, s])
                    );
                  } catch {
                    shortageByKey = new Map();
                  }
                }

                for (const item of items) {
                  if (!item.variantId) continue;
                  const entry = shortageByKey.get(`${item.productId}::${item.packSize}`);
                  const qtyToRestore =
                    claimedOrder.inventoryStatus === 'shortage' && entry
                      ? Math.max(0, entry.reservedQty)
                      : item.quantity;

                  if (qtyToRestore > 0) {
                    await tx
                      .update(productVariants)
                      .set({
                        stockCount: sql`${productVariants.stockCount} + ${qtyToRestore}`,
                      })
                      .where(eq(productVariants.id, item.variantId));
                    restoredUnits += qtyToRestore;
                  }
                }
                inventoryTransition = 'released';
              }
            }

            await recordAdminAudit(
              tx,
              req,
              'order.cancelled',
              'order',
              targetOrderId,
              {
                reason,
                restoredUnits,
                inventoryTransition,
                refundId: refund?.refundId ?? null,
                amountRupees: refund
                  ? paiseToRupees(
                      refund.nextRefundedAmountPaise - refund.expectedPriorRefundedPaise
                    )
                  : null,
              },
              nowIso
            );

            return { restoredUnits, inventoryTransition };
          });
        },
      },
      {
        orderId,
        reason: parsed.data.reason,
        refundRemaining: parsed.data.refundRemaining,
        liveGatewayConfigured: rzpConfig.liveConfigured,
        isProduction: isProductionEnv(),
      }
    );

    const [freshOrder, items, paymentRows] = await Promise.all([
      db.select().from(orders).where(eq(orders.id, orderId)).limit(1),
      db.select().from(orderItems).where(eq(orderItems.orderId, orderId)),
      db.select().from(payments).where(eq(payments.orderId, orderId)).limit(1),
    ]);

    const [ownerRow] = await db
      .select({ name: users.name, email: users.email, phone: users.phone })
      .from(users)
      .where(eq(users.id, freshOrder[0].userId))
      .limit(1);

    const serializedCancelled = serializeOrder(
      freshOrder[0],
      items,
      paymentRows[0] ?? null,
      ownerRow ?? null
    );

    if (serializedCancelled.customerEmail) {
      void getActiveStoreSettings()
        .then((active) =>
          dispatchIdempotentTransactionalEmail({
            dedupKey: `email:order_cancelled:${serializedCancelled.id}`,
            eventName: 'email.order_cancelled',
            to: serializedCancelled.customerEmail,
            content: buildOrderCancelledEmail({
              order: serializedCancelled,
              reason: parsed.data.reason,
              refundId: outcome.refundId,
              refundAmountRupees:
                outcome.refundId && paymentRows[0]
                  ? paiseToRupees(paymentRows[0].refundedAmountPaise)
                  : undefined,
              storeName: active.settings.storeName,
              supportEmail: active.settings.supportEmail,
            }),
          })
        )
        .catch(() => {});
    }

    res.json({
      order: serializedCancelled,
      restoredUnits: outcome.restoredUnits,
      refundId: outcome.refundId,
    });
  } catch (err) {
    if (err instanceof OrderNotFoundError) {
      res.status(404).json({ code: 'ORDER_NOT_FOUND', message: err.message });
      return;
    }
    if (err instanceof InvalidOrderCancelError) {
      res.status(409).json({ code: err.code, message: err.message });
      return;
    }
    if (err instanceof ConcurrentRefundConflictError) {
      res.status(409).json({ code: 'CONCURRENT_REFUND_CONFLICT', message: err.message });
      return;
    }
    next(err);
  } finally {
    await releaseOrderOperationLock(orderId, lock.ownerId);
  }
});

router.patch('/orders/:id/payment', (_req: AuthRequest, res) => {
  res.status(410).json({
    code: 'COD_DISCONTINUED',
    message:
      'Manual COD payment collection has been removed. Barely Junk accepts online prepaid orders only.',
  });
});

router.post('/orders/:id/resolve-shortage', async (req: AuthRequest, res, next) => {
  try {
    const orderId = (req.params.id ?? '').trim();
    const [existing] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!existing) {
      res.status(404).json({ code: 'ORDER_NOT_FOUND', message: 'Order not found.' });
      return;
    }
    if (existing.inventoryStatus !== 'shortage') {
      res.status(400).json({
        code: 'NO_SHORTAGE',
        message: 'This order does not have an unresolved inventory shortage.',
      });
      return;
    }
    if (
      existing.paymentStatus !== 'Paid' &&
      existing.paymentStatus !== 'Partially Refunded'
    ) {
      res.status(409).json({
        code: 'ORDER_NOT_PAID',
        message: 'Only Paid or Partially Refunded orders can have shortage stock allocated.',
      });
      return;
    }

    let shortages: OrderStockShortageItem[] = [];
    if (existing.stockShortageJson) {
      try {
        shortages = JSON.parse(existing.stockShortageJson) as OrderStockShortageItem[];
      } catch {
        shortages = [];
      }
    }

    const nowIso = new Date().toISOString();
    const updatedOrder = await db.transaction(async (tx) => {
      for (const item of shortages) {
        if (item.shortageQty <= 0) continue;

        let targetVariantId = item.variantId ?? null;
        if (!targetVariantId) {
          const [matchedVariant] = await tx
            .select({ id: productVariants.id })
            .from(productVariants)
            .where(
              and(
                eq(productVariants.productId, item.productId),
                eq(productVariants.packSize, item.packSize)
              )
            )
            .limit(1);
          targetVariantId = matchedVariant?.id ?? null;
        }

        if (!targetVariantId) {
          throw new InsufficientStockShortageError(
            `Variant for ${item.name} (${item.packSize}) is unavailable.`
          );
        }

        const [decremented] = await tx
          .update(productVariants)
          .set({
            stockCount: sql`${productVariants.stockCount} - ${item.shortageQty}`,
          })
          .where(
            and(
              eq(productVariants.id, targetVariantId),
              gte(productVariants.stockCount, item.shortageQty)
            )
          )
          .returning({ stockCount: productVariants.stockCount });

        if (!decremented) {
          const [fresh] = await tx
            .select({ stockCount: productVariants.stockCount })
            .from(productVariants)
            .where(eq(productVariants.id, targetVariantId))
            .limit(1);
          throw new InsufficientStockShortageError(
            `Need ${item.shortageQty} more units of ${item.name} (${item.packSize}); only ${fresh?.stockCount ?? 0} currently in stock.`
          );
        }
      }

      const [ord] = await tx
        .update(orders)
        .set({
          inventoryStatus: 'reserved',
          stockShortageJson: null,
          updatedAt: nowIso,
        })
        .where(and(eq(orders.id, orderId), eq(orders.inventoryStatus, 'shortage')))
        .returning();

      if (!ord) {
        throw new InsufficientStockShortageError(
          'Order shortage state changed concurrently. Please refresh and retry.'
        );
      }

      await recordAdminAudit(
        tx,
        req,
        'order.resolve_shortage',
        'order',
        orderId,
        { allocatedItems: shortages },
        nowIso
      );

      return ord;
    });

    const [items, paymentRows, ownerRows] = await Promise.all([
      db.select().from(orderItems).where(eq(orderItems.orderId, orderId)),
      db.select().from(payments).where(eq(payments.orderId, orderId)).limit(1),
      db
        .select({ name: users.name, email: users.email, phone: users.phone })
        .from(users)
        .where(eq(users.id, updatedOrder.userId))
        .limit(1),
    ]);

    res.json({
      order: serializeOrder(
        updatedOrder,
        items,
        paymentRows[0] ?? null,
        ownerRows[0] ?? null
      ),
    });
  } catch (err) {
    if (err instanceof InsufficientStockShortageError) {
      res.status(409).json({
        code: 'INSUFFICIENT_STOCK_FOR_SHORTAGE',
        message: err.message,
      });
      return;
    }
    next(err);
  }
});

const refundOrderSchema = z.object({
  amountRupees: z.number().positive('Refund amount must be positive.'),
  reason: z.string().trim().max(200).optional(),
});

router.post('/orders/:id/refund', async (req: AuthRequest, res, next) => {
  const orderId = (req.params.id ?? '').trim();
  const lock = await acquireOrderOperationLock(orderId, 60_000);
  if (!lock.acquired) {
    res.status(409).json({
      code: 'REFUND_IN_PROGRESS',
      message: 'Another refund operation is currently in progress for this order.',
    });
    return;
  }

  try {
    const parsed = refundOrderSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid refund amount.',
      });
      return;
    }

    const [orderRow] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, orderId))
      .limit(1);
    const [paymentRow] = await db
      .select()
      .from(payments)
      .where(eq(payments.orderId, orderId))
      .limit(1);

    if (!orderRow || !paymentRow) {
      res
        .status(404)
        .json({ code: 'ORDER_NOT_FOUND', message: 'Order payment not found.' });
      return;
    }

    if (
      paymentRow.paymentStatus !== 'Paid' &&
      paymentRow.paymentStatus !== 'Partially Refunded'
    ) {
      res.status(400).json({
        code: 'NOT_REFUNDABLE',
        message: 'Only Paid or Partially Refunded orders can be refunded.',
      });
      return;
    }

    const requestedPaise = rupeesToPaise(parsed.data.amountRupees);
    const remainingPaise = paymentRow.amountPaise - paymentRow.refundedAmountPaise;
    if (requestedPaise <= 0 || requestedPaise > remainingPaise) {
      res.status(400).json({
        code: 'REFUND_EXCEEDS_BALANCE',
        message: `Maximum refundable balance is ₹${paiseToRupees(remainingPaise)}.`,
      });
      return;
    }

    const rzpConfig = getRazorpayServerConfig();
    const resolvedRefund = await resolveRefundGatewayExecution({
      liveGatewayConfigured: rzpConfig.liveConfigured,
      isProduction: isProductionEnv(),
      razorpayPaymentId: paymentRow.razorpayPaymentId,
      amountPaise: requestedPaise,
      reason: parsed.data.reason,
      issueGatewayRefund: async ({ razorpayPaymentId, amountPaise, reason }) => {
        const rzpRefund = await razorpayApiRequest<{ id: string }>(
          `/payments/${encodeURIComponent(razorpayPaymentId)}/refund`,
          {
            method: 'POST',
            body: {
              amount: amountPaise,
              notes: reason ? { reason } : undefined,
            },
          }
        );
        return { refundId: rzpRefund.id };
      },
    });

    if (!resolvedRefund.ok) {
      res.status(resolvedRefund.status).json({
        code: resolvedRefund.code,
        message: resolvedRefund.message,
      });
      return;
    }

    const refundId = resolvedRefund.refundId;

    const nextRefundedTotal = paymentRow.refundedAmountPaise + requestedPaise;
    const refundState = deriveRefundState(paymentRow.amountPaise, nextRefundedTotal);
    const nowIso = new Date().toISOString();

    const { updatedOrder, updatedPay } = await db.transaction(async (tx) => {
      const [pay] = await tx
        .update(payments)
        .set({
          gatewayStatus:
            refundState.paymentStatus === 'Refunded'
              ? 'refunded'
              : paymentRow.gatewayStatus,
          paymentStatus: refundState.paymentStatus,
          refundStatus: refundState.refundStatus,
          refundType: refundState.refundType,
          refundedAmountPaise: refundState.refundedAmount,
          lastRefundId: refundId,
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(payments.id, paymentRow.id),
            eq(payments.refundedAmountPaise, paymentRow.refundedAmountPaise)
          )
        )
        .returning();

      if (!pay) {
        throw new ConcurrentRefundConflictError(
          'Payment refund balance changed concurrently. Please refresh and verify before retrying.'
        );
      }

      await tx
        .insert(webhookEvents)
        .values({
          eventId: `refund_applied:${refundId}`,
          eventName: 'refund.admin_initiated',
          razorpayOrderId: paymentRow.razorpayOrderId,
          razorpayPaymentId: paymentRow.razorpayPaymentId,
          eventCreatedAt: Math.floor(Date.now() / 1000),
          processedAt: nowIso,
        })
        .onConflictDoNothing();

      // If full refund occurs on an order in unresolved shortage, release any partially reserved units
      let nextInventoryStatus = orderRow.inventoryStatus;
      let nextStockShortageJson = orderRow.stockShortageJson;

      if (
        refundState.paymentStatus === 'Refunded' &&
        orderRow.inventoryStatus === 'shortage'
      ) {
        let shortages: OrderStockShortageItem[] = [];
        if (orderRow.stockShortageJson) {
          try {
            shortages = JSON.parse(orderRow.stockShortageJson) as OrderStockShortageItem[];
          } catch {
            shortages = [];
          }
        }
        const shortageByKey = new Map<string, OrderStockShortageItem>();
        for (const s of shortages) {
          shortageByKey.set(`${s.productId}::${s.packSize}`, s);
        }

        const items = await tx
          .select()
          .from(orderItems)
          .where(eq(orderItems.orderId, orderId));

        for (const item of items) {
          if (!item.variantId) continue;
          const shortageEntry = shortageByKey.get(`${item.productId}::${item.packSize}`);
          const qtyToRestore = shortageEntry
            ? Math.max(0, shortageEntry.reservedQty)
            : item.quantity;
          if (qtyToRestore > 0) {
            await tx
              .update(productVariants)
              .set({
                stockCount: sql`${productVariants.stockCount} + ${qtyToRestore}`,
              })
              .where(eq(productVariants.id, item.variantId));
          }
        }

        nextInventoryStatus = 'released';
        nextStockShortageJson = null;
      }

      const [ord] = await tx
        .update(orders)
        .set({
          paymentStatus: refundState.paymentStatus,
          inventoryStatus: nextInventoryStatus,
          stockShortageJson: nextStockShortageJson,
          updatedAt: nowIso,
        })
        .where(eq(orders.id, orderId))
        .returning();

      await recordAdminAudit(
        tx,
        req,
        'order.refund',
        'order',
        orderId,
        {
          refundId,
          amountRupees: parsed.data.amountRupees,
          reason: parsed.data.reason ?? null,
          nextPaymentStatus: refundState.paymentStatus,
          nextInventoryStatus,
        },
        nowIso
      );

      return { updatedOrder: ord, updatedPay: pay };
    });

    const [items, ownerRows] = await Promise.all([
      db.select().from(orderItems).where(eq(orderItems.orderId, orderId)),
      db
        .select({ name: users.name, email: users.email, phone: users.phone })
        .from(users)
        .where(eq(users.id, updatedOrder.userId))
        .limit(1),
    ]);

    const serializedRefunded = serializeOrder(
      updatedOrder,
      items,
      updatedPay,
      ownerRows[0] ?? null
    );

    if (serializedRefunded.customerEmail) {
      void getActiveStoreSettings()
        .then((active) =>
          dispatchIdempotentTransactionalEmail({
            dedupKey: `email:refund:${serializedRefunded.id}:${refundId}:initiated`,
            eventName: 'email.refund_initiated',
            to: serializedRefunded.customerEmail,
            content: buildRefundUpdateEmail({
              order: serializedRefunded,
              refundId,
              amountRupees: parsed.data.amountRupees,
              refundStatus: refundState.refundStatus,
              reason: parsed.data.reason,
              storeName: active.settings.storeName,
              supportEmail: active.settings.supportEmail,
            }),
          })
        )
        .catch(() => {});
    }

    res.json({
      order: serializedRefunded,
      refundState,
    });
  } catch (err) {
    if (err instanceof ConcurrentRefundConflictError) {
      res.status(409).json({
        code: 'CONCURRENT_REFUND_CONFLICT',
        message: err.message,
      });
      return;
    }
    next(err);
  } finally {
    await releaseOrderOperationLock(orderId, lock.ownerId);
  }
});

// ---------------------------------------------------------------------------
// Admin Products & Stock Management
// ---------------------------------------------------------------------------

router.get('/products', async (_req, res, next) => {
  try {
    const [productRows, variantRows] = await Promise.all([
      db.select().from(products).orderBy(desc(products.popularityScore)),
      db.select().from(productVariants),
    ]);

    const variantsByProduct = new Map<string, typeof variantRows>();
    for (const v of variantRows) {
      const list = variantsByProduct.get(v.productId) ?? [];
      list.push(v);
      variantsByProduct.set(v.productId, list);
    }
    res.json({
      products: productRows.map((p) =>
        serializeProduct(p, variantsByProduct.get(p.id) ?? [])
      ),
    });
  } catch (err) {
    next(err);
  }
});

const packSizeSchema = z.enum(['50g', '100g', '200g']);
const dietaryTagSchema = z.enum(['Vegetarian', 'Gluten Free', 'High Protein']);
const nutritionRowSchema = z.object({
  label: z.string().trim().min(1).max(60),
  per100g: z.string().trim().min(1).max(60),
});
const variantCreateSchema = z.object({
  price: z.number().positive(),
  mrp: z.number().positive(),
  stockCount: z.number().int().min(0).max(100000).default(100),
  isAvailable: z.boolean().default(true),
});

export const createAdminProductSchema = z.object({
  name: z.string().trim().min(2, 'Product name is required.').max(120),
  shortName: z.string().trim().min(2, 'Short name is required.').max(80),
  category: z.string().trim().min(2, 'Category is required.').max(60),
  subcategory: z.string().trim().max(60).optional(),
  shortDescription: z.string().trim().min(5, 'Short description is required.').max(400),
  fullDescription: z.string().trim().min(5, 'Full description is required.').max(2500),
  ingredients: z.string().trim().min(2, 'Ingredients are required.').max(1000),
  image: z.string().trim().min(1).max(500).default('brand-makhana-bowl'),
  gallery: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
  defaultSize: packSizeSchema.default('100g'),
  inStock: z.boolean().default(true),
  isActive: z.boolean().default(true),
  isBestSeller: z.boolean().default(false),
  isNew: z.boolean().default(true),
  popularityScore: z.number().int().min(0).max(1000).default(80),
  dietary: z.array(dietaryTagSchema).max(10).default(['Vegetarian']),
  nutrition: z.array(nutritionRowSchema).max(20).default([]),
  variants: z.object({
    '50g': variantCreateSchema,
    '100g': variantCreateSchema,
    '200g': variantCreateSchema,
  }),
});

router.post('/products', async (req: AuthRequest, res, next) => {
  try {
    const parsed = createAdminProductSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid new product payload.',
      });
      return;
    }

    const data = parsed.data;
    const baseSlug = slugifyProductText(data.name) || `product-${crypto.randomBytes(3).toString('hex')}`;
    const [existingByIdOrSlug] = await db
      .select({ id: products.id })
      .from(products)
      .where(eq(products.slug, baseSlug))
      .limit(1);

    const uniqueSuffix = existingByIdOrSlug
      ? `-${crypto.randomBytes(2).toString('hex')}`
      : '';
    const productId = `${baseSlug}${uniqueSuffix}`;
    const productSlug = `${baseSlug}${uniqueSuffix}`;
    const imageKey = data.image.trim() || 'brand-makhana-bowl';
    const galleryKeys =
      data.gallery && data.gallery.length > 0 ? data.gallery : [imageKey];
    const nowIso = new Date().toISOString();

    const created = await db.transaction(async (tx) => {
      const [prod] = await tx
        .insert(products)
        .values({
          id: productId,
          slug: productSlug,
          name: data.name,
          shortName: data.shortName,
          category: data.category,
          subcategory: data.subcategory?.trim() || null,
          inStock: data.inStock,
          isActive: data.isActive,
          shortDescription: data.shortDescription,
          fullDescription: data.fullDescription,
          ingredients: data.ingredients,
          imageKey,
          galleryKeysJson: JSON.stringify(galleryKeys),
          defaultSize: data.defaultSize,
          isBestSeller: data.isBestSeller,
          popularityScore: data.popularityScore,
          isNew: data.isNew,
          dietaryJson: JSON.stringify(data.dietary),
          nutritionJson: JSON.stringify(data.nutrition),
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning();

      const insertedVariants = [];
      for (const size of ['50g', '100g', '200g'] as const) {
        const v = data.variants[size];
        const [variantRow] = await tx
          .insert(productVariants)
          .values({
            id: `${productId}__${size}`,
            productId,
            packSize: size,
            pricePaise: rupeesToPaise(v.price),
            mrpPaise: rupeesToPaise(Math.max(v.mrp, v.price)),
            stockCount: v.stockCount,
            isAvailable: v.isAvailable,
          })
          .returning();
        insertedVariants.push(variantRow);
      }

      await recordAdminAudit(
        tx,
        req,
        'product.created',
        'product',
        productId,
        {
          name: data.name,
          category: data.category,
          isActive: data.isActive,
          inStock: data.inStock,
        },
        nowIso
      );

      return { prod, insertedVariants };
    });

    res.status(201).json({
      product: serializeProduct(created.prod, created.insertedVariants),
    });
  } catch (err) {
    next(err);
  }
});

export const patchProductSchema = z.object({
  inStock: z.boolean().optional(),
  isActive: z.boolean().optional(),
  name: z.string().trim().min(2).max(120).optional(),
  shortName: z.string().trim().min(2).max(80).optional(),
  category: z.string().trim().min(2).max(60).optional(),
  subcategory: z.string().trim().max(60).nullable().optional(),
  shortDescription: z.string().trim().min(5).max(400).optional(),
  fullDescription: z.string().trim().min(5).max(2500).optional(),
  ingredients: z.string().trim().min(2).max(1000).optional(),
  image: z.string().trim().min(1).max(500).optional(),
  gallery: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
  defaultSize: packSizeSchema.optional(),
  isBestSeller: z.boolean().optional(),
  isNew: z.boolean().optional(),
  popularityScore: z.number().int().min(0).max(1000).optional(),
  dietary: z.array(dietaryTagSchema).max(10).optional(),
  nutrition: z.array(nutritionRowSchema).max(20).optional(),
  prices: z
    .object({
      '50g': z.object({ price: z.number().positive(), mrp: z.number().positive() }).optional(),
      '100g': z.object({ price: z.number().positive(), mrp: z.number().positive() }).optional(),
      '200g': z.object({ price: z.number().positive(), mrp: z.number().positive() }).optional(),
    })
    .optional(),
  variantStock: z
    .object({
      '50g': z.number().int().min(0).max(100000).optional(),
      '100g': z.number().int().min(0).max(100000).optional(),
      '200g': z.number().int().min(0).max(100000).optional(),
    })
    .optional(),
  variantAvailability: z
    .object({
      '50g': z.boolean().optional(),
      '100g': z.boolean().optional(),
      '200g': z.boolean().optional(),
    })
    .optional(),
});

router.patch('/products/:id', async (req: AuthRequest, res, next) => {
  try {
    const productId = (req.params.id ?? '').trim();
    const parsed = patchProductSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid product update.',
      });
      return;
    }

    const [existing] = await db
      .select()
      .from(products)
      .where(eq(products.id, productId))
      .limit(1);
    if (!existing) {
      res.status(404).json({ code: 'PRODUCT_NOT_FOUND', message: 'Product not found.' });
      return;
    }

    const data = parsed.data;
    const nowIso = new Date().toISOString();
    const updated = await db.transaction(async (tx) => {
      const [prod] = await tx
        .update(products)
        .set({
          ...(data.inStock !== undefined ? { inStock: data.inStock } : {}),
          ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.shortName !== undefined ? { shortName: data.shortName } : {}),
          ...(data.category !== undefined ? { category: data.category } : {}),
          ...(data.subcategory !== undefined
            ? { subcategory: data.subcategory?.trim() || null }
            : {}),
          ...(data.shortDescription !== undefined
            ? { shortDescription: data.shortDescription }
            : {}),
          ...(data.fullDescription !== undefined
            ? { fullDescription: data.fullDescription }
            : {}),
          ...(data.ingredients !== undefined ? { ingredients: data.ingredients } : {}),
          ...(data.image !== undefined ? { imageKey: data.image } : {}),
          ...(data.gallery !== undefined
            ? { galleryKeysJson: JSON.stringify(data.gallery) }
            : {}),
          ...(data.defaultSize !== undefined ? { defaultSize: data.defaultSize } : {}),
          ...(data.isBestSeller !== undefined ? { isBestSeller: data.isBestSeller } : {}),
          ...(data.isNew !== undefined ? { isNew: data.isNew } : {}),
          ...(data.popularityScore !== undefined
            ? { popularityScore: data.popularityScore }
            : {}),
          ...(data.dietary !== undefined
            ? { dietaryJson: JSON.stringify(data.dietary) }
            : {}),
          ...(data.nutrition !== undefined
            ? { nutritionJson: JSON.stringify(data.nutrition) }
            : {}),
          updatedAt: nowIso,
        })
        .where(eq(products.id, productId))
        .returning();

      for (const size of ['50g', '100g', '200g'] as const) {
        const priceUpdate = data.prices?.[size];
        const stockUpdate = data.variantStock?.[size];
        const availUpdate = data.variantAvailability?.[size];

        if (priceUpdate) {
          await tx
            .insert(productVariants)
            .values({
              id: `${productId}__${size}`,
              productId,
              packSize: size,
              pricePaise: rupeesToPaise(priceUpdate.price),
              mrpPaise: rupeesToPaise(Math.max(priceUpdate.mrp, priceUpdate.price)),
              stockCount: stockUpdate ?? 100,
              isAvailable: availUpdate ?? true,
            })
            .onConflictDoUpdate({
              target: [productVariants.productId, productVariants.packSize],
              set: {
                pricePaise: rupeesToPaise(priceUpdate.price),
                mrpPaise: rupeesToPaise(Math.max(priceUpdate.mrp, priceUpdate.price)),
                ...(stockUpdate !== undefined ? { stockCount: stockUpdate } : {}),
                ...(availUpdate !== undefined ? { isAvailable: availUpdate } : {}),
              },
            });
        } else if (stockUpdate !== undefined || availUpdate !== undefined) {
          await tx
            .update(productVariants)
            .set({
              ...(stockUpdate !== undefined ? { stockCount: stockUpdate } : {}),
              ...(availUpdate !== undefined ? { isAvailable: availUpdate } : {}),
            })
            .where(
              and(
                eq(productVariants.productId, productId),
                eq(productVariants.packSize, size)
              )
            );
        }
      }

      const auditAction =
        data.isActive === false && existing.isActive
          ? 'product.archived'
          : data.isActive === true && !existing.isActive
            ? 'product.restored'
            : 'product.updated';

      await recordAdminAudit(
        tx,
        req,
        auditAction,
        'product',
        productId,
        data as Record<string, unknown>,
        nowIso
      );

      return prod;
    });

    const variants = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, productId));

    res.json({ product: serializeProduct(updated, variants) });
  } catch (err) {
    next(err);
  }
});

router.delete('/products/:id', async (req: AuthRequest, res, next) => {
  try {
    const productId = (req.params.id ?? '').trim();

    const outcome = await deleteAdminProductWithGuard(
      {
        async findProduct(id) {
          const [row] = await db
            .select({ id: products.id, name: products.name, slug: products.slug })
            .from(products)
            .where(eq(products.id, id))
            .limit(1);
          return row ?? null;
        },
        async hasHistoricalOrderReference(id) {
          const [ref] = await db
            .select({ id: orderItems.id })
            .from(orderItems)
            .where(eq(orderItems.productId, id))
            .limit(1);
          return Boolean(ref);
        },
        async deleteProductAndRecordAudit(product, nowIso) {
          await db.transaction(async (tx) => {
            const [refInTx] = await tx
              .select({ id: orderItems.id })
              .from(orderItems)
              .where(eq(orderItems.productId, product.id))
              .limit(1);

            if (refInTx) {
              throw new ProductReferencedInOrdersError(
                'This product is referenced by historical customer orders and cannot be hard-deleted. Archive (hide) it instead to preserve order records.'
              );
            }

            await tx.delete(products).where(eq(products.id, product.id));

            await recordAdminAudit(
              tx,
              req,
              'product.deleted',
              'product',
              product.id,
              { name: product.name, slug: product.slug },
              nowIso
            );
          });
        },
      },
      productId
    );

    res.json(outcome);
  } catch (err) {
    if (err instanceof ProductNotFoundError) {
      res.status(404).json({ code: 'PRODUCT_NOT_FOUND', message: err.message });
      return;
    }
    if (err instanceof ProductReferencedInOrdersError) {
      res.status(409).json({
        code: 'PRODUCT_IN_ORDER_HISTORY',
        message: err.message,
      });
      return;
    }
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Admin Review Moderation
// ---------------------------------------------------------------------------

router.get('/reviews', async (_req, res, next) => {
  try {
    const rows = await db
      .select({
        review: reviews,
        authorName: users.name,
        authorEmail: users.email,
        productName: products.name,
      })
      .from(reviews)
      .innerJoin(users, eq(reviews.userId, users.id))
      .innerJoin(products, eq(reviews.productId, products.id))
      .orderBy(desc(reviews.createdAt));

    res.json({
      reviews: rows.map(({ review, authorName, authorEmail, productName }) => ({
        ...serializeReview(
          review,
          { name: authorName, email: authorEmail },
          { includePrivateFields: true }
        ),
        productName,
      })),
    });
  } catch (err) {
    next(err);
  }
});

const moderateReviewSchema = z.object({
  status: z.enum(['Pending', 'Approved', 'Rejected']),
  moderationNote: z.string().trim().max(300).optional(),
});

router.patch('/reviews/:id', async (req: AuthRequest, res, next) => {
  try {
    const reviewId = (req.params.id ?? '').trim();
    const parsed = moderateReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: 'Review moderation status must be Pending, Approved, or Rejected.',
      });
      return;
    }

    const [existing] = await db
      .select()
      .from(reviews)
      .where(eq(reviews.id, reviewId))
      .limit(1);
    if (!existing) {
      res.status(404).json({ code: 'REVIEW_NOT_FOUND', message: 'Review not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const updated = await db.transaction(async (tx) => {
      const [rev] = await tx
        .update(reviews)
        .set({
          status: parsed.data.status,
          moderationNote: parsed.data.moderationNote ?? existing.moderationNote,
          moderatedByUserId: req.auth!.user.id,
          moderatedAt: nowIso,
          updatedAt: nowIso,
        })
        .where(eq(reviews.id, reviewId))
        .returning();

      await recordAdminAudit(
        tx,
        req,
        'review.moderated',
        'review',
        reviewId,
        {
          previousStatus: existing.status,
          nextStatus: parsed.data.status,
          moderationNote: parsed.data.moderationNote ?? null,
        },
        nowIso
      );

      return rev;
    });

    const [author] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, updated.userId))
      .limit(1);

    res.json({
      review: serializeReview(updated, author, { includePrivateFields: true }),
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Admin Dedicated Inventory Management
// ---------------------------------------------------------------------------

router.get('/inventory', async (_req, res, next) => {
  try {
    const [variantRows, productRows, activeSettings] = await Promise.all([
      db.select().from(productVariants),
      db.select().from(products),
      getActiveStoreSettings(),
    ]);

    const productById = new Map(productRows.map((p) => [p.id, p]));
    const sizeOrder: Record<PackSize, number> = { '50g': 1, '100g': 2, '200g': 3 };

    const variants: AdminInventoryVariantItem[] = variantRows
      .map((v) => {
        const parent = productById.get(v.productId);
        if (!parent) return null;
        const packSize = (
          v.packSize === '50g' || v.packSize === '200g' ? v.packSize : '100g'
        ) as PackSize;
        return {
          variantId: v.id,
          productId: parent.id,
          productName: parent.name,
          shortName: parent.shortName,
          slug: parent.slug,
          category: parent.category,
          image: parent.imageKey,
          productInStock: Boolean(parent.inStock),
          productIsActive: Boolean(parent.isActive),
          packSize,
          priceRupees: paiseToRupees(v.pricePaise),
          mrpRupees: paiseToRupees(v.mrpPaise),
          stockCount: Math.max(0, v.stockCount),
          isAvailable: Boolean(v.isAvailable),
        };
      })
      .filter((item): item is AdminInventoryVariantItem => item !== null)
      .sort((a, b) => {
        const byName = a.productName.localeCompare(b.productName);
        if (byName !== 0) return byName;
        return sizeOrder[a.packSize] - sizeOrder[b.packSize];
      });

    res.json({
      variants,
      lowStockThreshold: activeSettings.settings.lowStockThreshold,
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/inventory/:variantId', async (req: AuthRequest, res, next) => {
  try {
    const variantId = (req.params.variantId ?? '').trim();
    const parsed = adjustInventoryVariantSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid inventory update payload.',
      });
      return;
    }

    const result = await adjustInventoryVariantWithGuard(
      {
        async getVariant(id) {
          const [row] = await db
            .select()
            .from(productVariants)
            .where(eq(productVariants.id, id))
            .limit(1);
          return row ?? null;
        },
        async applyStockUpdateTx({
          variantId: id,
          productId,
          packSize,
          mode,
          quantity,
          previousStock,
          nextIsAvailable,
          reason,
          nowIso,
        }) {
          return db.transaction(async (tx) => {
            const minRequired = mode === 'adjust' && quantity < 0 ? Math.abs(quantity) : 0;
            const [updated] = await tx
              .update(productVariants)
              .set({
                stockCount:
                  mode === 'set'
                    ? quantity
                    : sql`${productVariants.stockCount} + ${quantity}`,
                ...(nextIsAvailable !== undefined ? { isAvailable: nextIsAvailable } : {}),
              })
              .where(
                minRequired > 0
                  ? and(
                      eq(productVariants.id, id),
                      gte(productVariants.stockCount, minRequired)
                    )
                  : eq(productVariants.id, id)
              )
              .returning({ stockCount: productVariants.stockCount });

            if (!updated) return null;

            await recordAdminAudit(
              tx,
              req,
              'inventory.adjusted',
              'inventory',
              id,
              {
                productId,
                packSize,
                mode,
                quantity,
                previousStock,
                newStockCount: updated.stockCount,
                isAvailable: nextIsAvailable,
                reason: reason ?? null,
              },
              nowIso
            );

            return { newStockCount: updated.stockCount };
          });
        },
      },
      {
        variantId,
        mode: parsed.data.mode,
        quantity: parsed.data.quantity,
        isAvailable: parsed.data.isAvailable,
        reason: parsed.data.reason,
      }
    );

    const [variantRow] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.id, variantId))
      .limit(1);
    const [parent] = await db
      .select()
      .from(products)
      .where(eq(products.id, variantRow.productId))
      .limit(1);

    res.json({
      variant: {
        variantId: variantRow.id,
        productId: parent.id,
        productName: parent.name,
        shortName: parent.shortName,
        slug: parent.slug,
        category: parent.category,
        image: parent.imageKey,
        productInStock: Boolean(parent.inStock),
        productIsActive: Boolean(parent.isActive),
        packSize: variantRow.packSize as PackSize,
        priceRupees: paiseToRupees(variantRow.pricePaise),
        mrpRupees: paiseToRupees(variantRow.mrpPaise),
        stockCount: Math.max(0, variantRow.stockCount),
        isAvailable: Boolean(variantRow.isAvailable),
      } satisfies AdminInventoryVariantItem,
      adjustment: result,
    });
  } catch (err) {
    if (err instanceof InventoryVariantNotFoundError) {
      res.status(404).json({ code: 'INVENTORY_VARIANT_NOT_FOUND', message: err.message });
      return;
    }
    if (err instanceof NegativeStockError) {
      res.status(409).json({ code: 'NEGATIVE_STOCK_FORBIDDEN', message: err.message });
      return;
    }
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Admin Refund Eligibility & History
// ---------------------------------------------------------------------------

router.get('/refunds', async (req, res, next) => {
  try {
    const { page, limit } = parsePaginationQuery(req.query as Record<string, unknown>, 50, 100);
    const filterParam = typeof req.query.filter === 'string' ? req.query.filter.trim() : 'All';
    const searchParam = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const conditions: SQL[] = [
      eq(orders.paymentMethod, 'Online Payment'),
      inArray(orders.paymentStatus, ['Paid', 'Partially Refunded', 'Refunded']),
    ];

    if (filterParam === 'Refundable') {
      conditions.push(
        gt(
          sql<number>`coalesce(${payments.amountPaise}, ${orders.totalPaise}) - coalesce(${payments.refundedAmountPaise}, 0)`,
          0
        )
      );
    } else if (filterParam === 'Refunded') {
      conditions.push(gt(payments.refundedAmountPaise, 0));
    }

    if (searchParam) {
      const pattern = `%${searchParam}%`;
      conditions.push(
        or(
          ilike(orders.id, pattern),
          ilike(users.name, pattern),
          ilike(users.email, pattern),
          ilike(payments.razorpayPaymentId, pattern),
          ilike(payments.lastRefundId, pattern)
        )!
      );
    }

    const whereClause = and(...conditions);

    const [{ count: totalCountRaw }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(orders)
      .leftJoin(payments, eq(orders.id, payments.orderId))
      .leftJoin(users, eq(orders.userId, users.id))
      .where(whereClause);

    const totalCount = Math.max(0, Number(totalCountRaw || 0));
    const pagination = buildPaginationMeta(page, limit, totalCount);
    const effectiveOffset = (pagination.page - 1) * pagination.limit;

    if (totalCount === 0) {
      res.json({ refunds: [], pagination });
      return;
    }

    const pageRows = await db
      .select({
        order: orders,
        payment: payments,
        userName: users.name,
        userEmail: users.email,
        userPhone: users.phone,
      })
      .from(orders)
      .leftJoin(payments, eq(orders.id, payments.orderId))
      .leftJoin(users, eq(orders.userId, users.id))
      .where(whereClause)
      .orderBy(desc(orders.createdAt))
      .limit(pagination.limit)
      .offset(effectiveOffset);

    const pageOrderIds = pageRows.map((row) => row.order.id);
    const [pageItems, pageAuditRows] = await Promise.all([
      db.select().from(orderItems).where(inArray(orderItems.orderId, pageOrderIds)),
      db
        .select()
        .from(adminAuditLogs)
        .where(
          and(
            eq(adminAuditLogs.targetType, 'order'),
            inArray(adminAuditLogs.targetId, pageOrderIds)
          )
        )
        .orderBy(desc(adminAuditLogs.createdAt)),
    ]);

    const itemsByOrder = new Map<string, typeof pageItems>();
    for (const item of pageItems) {
      const list = itemsByOrder.get(item.orderId) ?? [];
      list.push(item);
      itemsByOrder.set(item.orderId, list);
    }
    const paymentByOrder = new Map<string, typeof payments.$inferSelect>();
    const userById = new Map<string, { name: string; email: string; phone: string }>();
    for (const row of pageRows) {
      if (row.payment) paymentByOrder.set(row.order.id, row.payment);
      if (row.userEmail) {
        userById.set(row.order.userId, {
          name: row.userName ?? '',
          email: row.userEmail,
          phone: row.userPhone ?? '',
        });
      }
    }

    res.json({
      refunds: buildRefundOrderSummaries({
        orders: pageRows.map((row) => row.order),
        itemsByOrder,
        paymentByOrder,
        userById,
        auditRows: pageAuditRows,
      }),
      pagination,
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Admin Customer Directory & Order History
// ---------------------------------------------------------------------------

router.get('/customers', async (req, res, next) => {
  try {
    const { page, limit } = parsePaginationQuery(req.query as Record<string, unknown>, 50, 100);
    const filterParam = typeof req.query.filter === 'string' ? req.query.filter.trim() : 'All';
    const searchParam = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const whereConditions: SQL[] = [];
    if (filterParam === 'CustomersOnly') {
      whereConditions.push(eq(users.role, 'customer'));
    } else if (filterParam === 'Admins') {
      whereConditions.push(eq(users.role, 'admin'));
    }
    if (searchParam) {
      const pattern = `%${searchParam}%`;
      whereConditions.push(
        or(
          ilike(users.name, pattern),
          ilike(users.email, pattern),
          ilike(users.phone, pattern),
          ilike(users.id, pattern)
        )!
      );
    }

    const whereClause = whereConditions.length > 0 ? and(...whereConditions) : undefined;
    const paidOrderCond = sql`${orders.paymentStatus} in ('Paid', 'Partially Refunded')`;
    const refundedAnyCond = sql`${orders.paymentStatus} in ('Paid', 'Partially Refunded', 'Refunded')`;

    const havingClause =
      filterParam === 'PaidOrders'
        ? sql`count(*) filter (where ${paidOrderCond}) > 0`
        : filterParam === 'NoOrders'
          ? sql`count(${orders.id}) = 0`
          : undefined;

    const aggregatedSubquery = db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        phone: users.phone,
        role: users.role,
        providersJson: users.providersJson,
        createdAt: users.createdAt,
        orderCount: sql<number>`count(${orders.id})::int`.as('order_count'),
        paidOrderCount: sql<number>`count(*) filter (where ${paidOrderCond})::int`.as(
          'paid_order_count'
        ),
        totalPaidSpendPaise: sql<number>`coalesce(sum(case when ${paidOrderCond} then greatest(0, ${orders.totalPaise} - least(${orders.totalPaise}, coalesce(${payments.refundedAmountPaise}, 0))) else 0 end), 0)::bigint`.as(
          'total_paid_spend_paise'
        ),
        totalRefundedPaise: sql<number>`coalesce(sum(case when ${refundedAnyCond} then least(${orders.totalPaise}, coalesce(${payments.refundedAmountPaise}, 0)) else 0 end), 0)::bigint`.as(
          'total_refunded_paise'
        ),
        lastOrderAt: sql<string | null>`max(${orders.createdAt})`.as('last_order_at'),
      })
      .from(users)
      .leftJoin(orders, eq(orders.userId, users.id))
      .leftJoin(payments, eq(payments.orderId, orders.id))
      .where(whereClause)
      .groupBy(users.id)
      .having(havingClause)
      .as('customer_stats');

    const [{ count: totalCountRaw }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(aggregatedSubquery);

    const totalCount = Math.max(0, Number(totalCountRaw || 0));
    const pagination = buildPaginationMeta(page, limit, totalCount);
    const effectiveOffset = (pagination.page - 1) * pagination.limit;

    if (totalCount === 0) {
      res.json({ customers: [], pagination });
      return;
    }

    const rows = await db
      .select()
      .from(aggregatedSubquery)
      .orderBy(desc(aggregatedSubquery.createdAt))
      .limit(pagination.limit)
      .offset(effectiveOffset);

    const customersList: AdminCustomerSummary[] = rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      role: (row.role === 'admin' ? 'admin' : 'customer') as UserRole,
      providers: safeParseProviders(row.providersJson),
      createdAt: row.createdAt,
      orderCount: Math.max(0, Number(row.orderCount || 0)),
      paidOrderCount: Math.max(0, Number(row.paidOrderCount || 0)),
      totalPaidSpendRupees: paiseToRupees(
        Math.max(0, Number(row.totalPaidSpendPaise || 0))
      ),
      totalRefundedRupees: paiseToRupees(
        Math.max(0, Number(row.totalRefundedPaise || 0))
      ),
      lastOrderAt: row.lastOrderAt ?? undefined,
    }));

    res.json({
      customers: customersList,
      pagination,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/customers/:id', async (req, res, next) => {
  try {
    const customerId = (req.params.id ?? '').trim();
    const [userRow] = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        phone: users.phone,
        role: users.role,
        providersJson: users.providersJson,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, customerId))
      .limit(1);

    if (!userRow) {
      res.status(404).json({ code: 'CUSTOMER_NOT_FOUND', message: 'Customer not found.' });
      return;
    }

    const userOrders = await db
      .select()
      .from(orders)
      .where(eq(orders.userId, customerId))
      .orderBy(desc(orders.createdAt));

    const orderIds = userOrders.map((o) => o.id);
    const [userItems, userPayments] =
      orderIds.length > 0
        ? await Promise.all([
            db.select().from(orderItems).where(inArray(orderItems.orderId, orderIds)),
            db.select().from(payments).where(inArray(payments.orderId, orderIds)),
          ])
        : [[], []];

    const itemsByOrder = new Map<string, typeof userItems>();
    for (const item of userItems) {
      const list = itemsByOrder.get(item.orderId) ?? [];
      list.push(item);
      itemsByOrder.set(item.orderId, list);
    }
    const paymentByOrder = new Map(userPayments.map((p) => [p.orderId, p]));

    const [customerSummary] = buildCustomerDirectory(
      [userRow],
      userOrders,
      userPayments.map((p) => ({
        orderId: p.orderId,
        refundedAmountPaise: p.refundedAmountPaise,
      }))
    );

    const detail: AdminCustomerDetail = {
      customer: customerSummary,
      orders: userOrders.map((o) =>
        serializeOrder(o, itemsByOrder.get(o.id) ?? [], paymentByOrder.get(o.id) ?? null, {
          name: userRow.name,
          email: userRow.email,
          phone: userRow.phone,
        })
      ),
    };

    res.json(detail);
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Admin Operational Audit Trail
// ---------------------------------------------------------------------------

router.get('/audit-logs', async (_req, res, next) => {
  try {
    const rows = await db
      .select()
      .from(adminAuditLogs)
      .orderBy(desc(adminAuditLogs.createdAt))
      .limit(300);

    res.json({
      auditLogs: rows.map(parseAuditLogRow),
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Admin Store Settings Configuration
// ---------------------------------------------------------------------------

router.get('/settings', async (_req, res, next) => {
  try {
    const active = await getActiveStoreSettings();
    res.json({
      settings: active.settings,
      razorpayConfigured: getRazorpayServerConfig().liveConfigured,
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/settings', async (req: AuthRequest, res, next) => {
  try {
    const parsed = updateStoreSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid store settings payload.',
      });
      return;
    }

    const d = parsed.data;
    const nowIso = new Date().toISOString();
    const gstRateBps = Math.round((d.gstRatePercent ?? 0) * 100);

    const updatedRow = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(storeSettings)
        .values({
          id: STORE_SETTINGS_ROW_ID,
          storeName: d.storeName,
          supportEmail: d.supportEmail,
          supportPhone: d.supportPhone,
          supportHours: d.supportHours,
          deliveryFeePaise: rupeesToPaise(d.deliveryFeeRupees),
          freeDeliveryThresholdPaise: rupeesToPaise(d.freeDeliveryThresholdRupees),
          handlingFeePaise: rupeesToPaise(d.handlingFeeRupees),
          minOrderValuePaise: rupeesToPaise(d.minOrderValueRupees),
          onlineReservationTtlMinutes: d.onlineReservationTtlMinutes,
          lowStockThreshold: d.lowStockThreshold,
          estimatedDispatchHours: d.estimatedDispatchHours,
          enableOnlinePayment: d.enableOnlinePayment,
          enableCod: false,
          isStoreOpen: d.isStoreOpen,
          closureNotice: d.closureNotice,
          legalEntityName: d.legalEntityName ?? '',
          businessAddress: d.businessAddress ?? '',
          gstin: d.gstin ?? '',
          fssaiLicense: d.fssaiLicense ?? '',
          grievanceOfficerName: d.grievanceOfficerName ?? '',
          grievanceOfficerEmail: d.grievanceOfficerEmail ?? '',
          gstEnabled: Boolean(d.gstEnabled),
          gstRateBps,
          hsnCode: d.hsnCode ?? '',
          pricesIncludeGst: d.pricesIncludeGst ?? true,
          serviceabilityMode: d.serviceabilityMode ?? 'all',
          serviceablePincodesText: d.serviceablePincodesText ?? '',
          updatedByEmail: req.auth!.user.email,
          updatedAt: nowIso,
        })
        .onConflictDoUpdate({
          target: storeSettings.id,
          set: {
            storeName: d.storeName,
            supportEmail: d.supportEmail,
            supportPhone: d.supportPhone,
            supportHours: d.supportHours,
            deliveryFeePaise: rupeesToPaise(d.deliveryFeeRupees),
            freeDeliveryThresholdPaise: rupeesToPaise(d.freeDeliveryThresholdRupees),
            handlingFeePaise: rupeesToPaise(d.handlingFeeRupees),
            minOrderValuePaise: rupeesToPaise(d.minOrderValueRupees),
            onlineReservationTtlMinutes: d.onlineReservationTtlMinutes,
            lowStockThreshold: d.lowStockThreshold,
            estimatedDispatchHours: d.estimatedDispatchHours,
            enableOnlinePayment: d.enableOnlinePayment,
            enableCod: false,
            isStoreOpen: d.isStoreOpen,
            closureNotice: d.closureNotice,
            legalEntityName: d.legalEntityName ?? '',
            businessAddress: d.businessAddress ?? '',
            gstin: d.gstin ?? '',
            fssaiLicense: d.fssaiLicense ?? '',
            grievanceOfficerName: d.grievanceOfficerName ?? '',
            grievanceOfficerEmail: d.grievanceOfficerEmail ?? '',
            gstEnabled: Boolean(d.gstEnabled),
            gstRateBps,
            hsnCode: d.hsnCode ?? '',
            pricesIncludeGst: d.pricesIncludeGst ?? true,
            serviceabilityMode: d.serviceabilityMode ?? 'all',
            serviceablePincodesText: d.serviceablePincodesText ?? '',
            updatedByEmail: req.auth!.user.email,
            updatedAt: nowIso,
          },
        })
        .returning();

      await recordAdminAudit(
        tx,
        req,
        'settings.updated',
        'settings',
        STORE_SETTINGS_ROW_ID,
        d as unknown as Record<string, unknown>,
        nowIso
      );

      return row;
    });

    res.json({
      settings: serializeStoreSettingsRow(updatedRow).settings,
      razorpayConfigured: getRazorpayServerConfig().liveConfigured,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
