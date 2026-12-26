import crypto from 'node:crypto';
import { Router } from 'express';
import type { ClientSession } from 'mongodb';
import { z } from 'zod';
import { isSafeProductImageValue } from '../../../shared/imageValidation.ts';
import {
  buildEnding6IstMonthKeys,
  formatIstMonthLabel,
  getCurrentIstMonthKey,
  isFutureIstMonth,
  isValidMonthKey,
  resolveAnalyticsDateRange,
  toIstMonthKey,
} from '../../../shared/analyticsDates.ts';
import { comparePackSizes, normalizePackSizeLabel } from '../../../shared/packSize.ts';
import {
  getRefundBalanceBreakdown,
  getRefundDisplayStatus,
  isRefundLedgerStatusTerminalFailure,
  normalizeRefundLedgerStatus,
  paiseToRupees,
  reconcilePaymentRefundLedger,
  rupeesToPaise,
  upsertRefundLedgerEntry,
} from '../../../shared/paymentMath.ts';
import type {
  AdminAuditLogItem,
  AdminCustomerDetail,
  AdminCustomerSummary,
  AdminInventoryVariantItem,
  AdminLowStockAlert,
  AdminMonthlyRevenuePoint,
  AdminOverviewMetrics,
  AdminPaginationMeta,
  AdminRefundLogEntry,
  AdminRefundOrderSummary,
  AuthProviderType,
  OrderStatus,
  OrderStockShortageItem,
  PackSize,
  RefundLedgerEntry,
  RefundLedgerSource,
  UserRole,
} from '../../../shared/types.ts';
import type {
  AdminAuditLogDoc,
  CategoryDoc,
  OrderDoc,
  OrderItemDoc,
  PaymentDoc,
  ProductVariantDoc,
} from '../db/collections.ts';
import { getCols, runMongoTransaction } from '../db/mongodb.ts';
import {
  cashfreeApiRequest,
  fetchCashfreeRefundStatus,
  getCashfreeServerConfig,
} from '../services/config.ts';
import {
  executeIdempotentCashfreeRefund,
  type GatewayRefundStatusSnapshot,
  type PendingRefundClaim,
  type PendingRefundRecord,
} from '../services/refundExecution.ts';
import {
  buildOrderCancelledEmail,
  buildRefundUpdateEmail,
  dispatchIdempotentTransactionalEmail,
  resolveEmailPublicBaseUrl,
  resolveRefundEmailNotification,
} from '../services/emailService.ts';
import {
  cancelPendingDispatchEmails,
  createMongoScheduledDispatchEmailStore,
  scheduleDispatchEmail,
} from '../services/emailNotifications.ts';
import {
  acquireOrderOperationLock,
  createDbRateLimitMiddleware,
  releaseOrderOperationLock,
} from '../services/dbRateLimitAndLocks.ts';
import {
  type AuthRequest,
  requireAdmin,
  requireAuth,
  requireRecentAdminAuth,
} from '../middleware/auth.ts';
import {
  ensureCategoryAndSubcategoryExist,
  listAdminCategories,
  normalizeSubcategoryList,
} from '../services/categories.ts';
import { computeLiveProductRatingSummary } from '../services/reviewStats.ts';
import {
  buildAdminAnalysisReport,
  fetchRepeatCustomersRanked,
} from '../services/analytics.ts';
import { serializeOrder, serializeProduct, serializeReview } from '../services/serializers.ts';
import { listRecentStockHistory, recordStockHistoryEntry } from '../services/stockHistory.ts';
import {
  DEFAULT_STORE_SETTINGS,
  getActiveStoreSettings,
  serializeStoreSettingsRow,
  STORE_SETTINGS_ROW_ID,
  updateStoreSettingsSchema,
} from '../services/storeSettings.ts';
import { createSystemHealthRouter } from './systemHealthRoutes.ts';

export function escapeRegexPattern(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const adminLimiter = createDbRateLimitMiddleware({
  prefix: 'admin_api',
  windowMs: 60 * 1000,
  max: 120,
  code: 'RATE_LIMITED',
  message: 'Too many admin requests. Please slow down briefly.',
  keyGenerator: (req) => (req as AuthRequest).auth?.user.id || req.ip || 'unknown',
});

const router = Router();

class InsufficientStockShortageError extends Error {}
class ConcurrentRefundConflictError extends Error {}
export class ProductNotFoundError extends Error {}
export class ProductReferencedInOrdersError extends Error {}
export class OrderNotFoundError extends Error {}
export class InvalidOrderCancelError extends Error {
  code: string;
  statusCode?: number;
  constructor(code: string, message: string, statusCode?: number) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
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
    isTestOrder?: boolean;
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

    const isTestOrder = Boolean(order.isTestOrder) || order.paymentStatus === 'NOT CHARGED';
    current.orderCount += 1;
    const refundedPaise = Math.min(order.totalPaise, refundedByOrder.get(order.id) ?? 0);
    if (
      !isTestOrder &&
      (order.paymentStatus === 'Paid' ||
        order.paymentStatus === 'Partially Refunded' ||
        order.paymentStatus === 'Refunded')
    ) {
      current.totalRefundedPaise += refundedPaise;
    }
    if (
      !isTestOrder &&
      (order.paymentStatus === 'Paid' || order.paymentStatus === 'Partially Refunded')
    ) {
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

export function buildLast6MonthSlots(
  referenceDate: Date = new Date()
): Array<{ monthKey: string; label: string }> {
  const endMonthKey = getCurrentIstMonthKey(referenceDate);
  return buildEnding6IstMonthKeys(endMonthKey).map((monthKey) => ({
    monthKey,
    label: formatIstMonthLabel(monthKey, 'short'),
  }));
}

export function computeAdminOverviewMetrics(input: {
  orders: Array<{
    id: string;
    status: string;
    inventoryStatus?: string | null;
    paymentMethod: string;
    paymentStatus: string;
    totalPaise: number;
    isTestOrder?: boolean;
    createdAt?: string;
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
  totalVisitorsCount?: number;
  totalVisitsCount?: number;
  totalUnitsSold?: number;
  referenceDate?: Date;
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
  const monthBuckets = new Map<
    string,
    { grossPaise: number; refundedPaise: number; netPaise: number; ordersCount: number }
  >();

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

    const isTestOrder = Boolean(o.isTestOrder) || o.paymentStatus === 'NOT CHARGED';

    if (!isTestOrder && o.inventoryStatus === 'shortage' && o.status !== 'Cancelled') {
      shortageOrdersCount += 1;
    }

    const refundedPaise = Math.min(o.totalPaise, refundedByOrder.get(o.id) ?? 0);
    const monthKey =
      typeof o.createdAt === 'string' && o.createdAt.trim()
        ? toIstMonthKey(o.createdAt)
        : '';
    const monthEntry = monthKey
      ? monthBuckets.get(monthKey) ?? {
          grossPaise: 0,
          refundedPaise: 0,
          netPaise: 0,
          ordersCount: 0,
        }
      : null;

    if (
      !isTestOrder &&
      (o.paymentStatus === 'Paid' ||
        o.paymentStatus === 'Partially Refunded' ||
        o.paymentStatus === 'Refunded')
    ) {
      grossRevenuePaise += Math.max(0, o.totalPaise);
      totalRefundedPaise += refundedPaise;
      if (monthEntry) {
        monthEntry.grossPaise += Math.max(0, o.totalPaise);
        monthEntry.refundedPaise += refundedPaise;
      }
    }
    if (
      !isTestOrder &&
      (o.paymentStatus === 'Paid' || o.paymentStatus === 'Partially Refunded')
    ) {
      const netLine = Math.max(0, o.totalPaise - refundedPaise);
      netRevenuePaise += netLine;
      paidOrdersCount += 1;
      if (monthEntry) {
        monthEntry.netPaise += netLine;
        monthEntry.ordersCount += 1;
      }
    }

    if (monthKey && monthEntry) {
      monthBuckets.set(monthKey, monthEntry);
    }
  }

  const monthlyRevenues: AdminMonthlyRevenuePoint[] = buildLast6MonthSlots(input.referenceDate).map(
    (slot) => {
      const bucket = monthBuckets.get(slot.monthKey);
      return {
        monthKey: slot.monthKey,
        label: slot.label,
        revenueRupees: paiseToRupees(bucket?.netPaise ?? 0),
        grossRupees: paiseToRupees(bucket?.grossPaise ?? 0),
        refundedRupees: paiseToRupees(bucket?.refundedPaise ?? 0),
        ordersCount: bucket?.ordersCount ?? 0,
      };
    }
  );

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
    if (!parent) continue;

    const isOut = v.stockCount <= 0 || !v.isAvailable;
    if (isOut) {
      outOfStockVariantsCount += 1;
    } else if (v.stockCount <= input.lowStockThreshold) {
      lowStockVariantsCount += 1;
    }

    if (isOut || v.stockCount <= input.lowStockThreshold) {
      lowStockAlerts.push({
        variantId: v.id,
        productId: parent.id,
        productName: parent.name,
        shortName: parent.shortName,
        packSize: v.packSize as PackSize,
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
  const pendingOrdersCount =
    ordersByStatus['Order Placed'] + ordersByStatus.Processing + ordersByStatus.Dispatched;

  return {
    totalVisitorsCount: Math.max(0, Math.floor(input.totalVisitorsCount ?? 0)),
    totalVisitsCount: Math.max(0, Math.floor(input.totalVisitsCount ?? 0)),
    totalSalesCount: paidOrdersCount,
    totalUnitsSold: Math.max(0, Math.floor(input.totalUnitsSold ?? 0)),
    pendingOrdersCount,
    totalRevenueRupees: netRupees,
    netRevenueRupees: netRupees,
    grossRevenueRupees: paiseToRupees(grossRevenuePaise),
    totalRefundedRupees: paiseToRupees(totalRefundedPaise),
    paidOrdersCount,
    totalOrdersCount: input.orders.length,
    ordersByStatus,
    monthlyRevenues,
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
    isTestOrder?: boolean;
    monthKey?: string;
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
  totalVisitorsCount?: number;
  totalVisitsCount?: number;
  totalUnitsSold?: number;
  referenceDate?: Date;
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
  const monthBuckets = new Map<
    string,
    { grossPaise: number; refundedPaise: number; netPaise: number; ordersCount: number }
  >();

  for (const row of input.orderAggregates) {
    const cnt = Math.max(0, Number(row.count || 0));
    const sumTotal = Math.max(0, Number(row.totalPaise || 0));
    const sumRefunded = Math.min(sumTotal, Math.max(0, Number(row.refundedPaise || 0)));
    const isTestOrder = Boolean(row.isTestOrder) || row.paymentStatus === 'NOT CHARGED';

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

    if (!isTestOrder && row.inventoryStatus === 'shortage' && row.status !== 'Cancelled') {
      shortageOrdersCount += cnt;
    }

    const monthKey =
      typeof row.monthKey === 'string' && /^\d{4}-\d{2}$/.test(row.monthKey)
        ? row.monthKey
        : '';
    const monthEntry = monthKey
      ? monthBuckets.get(monthKey) ?? {
          grossPaise: 0,
          refundedPaise: 0,
          netPaise: 0,
          ordersCount: 0,
        }
      : null;

    if (
      !isTestOrder &&
      (row.paymentStatus === 'Paid' ||
        row.paymentStatus === 'Partially Refunded' ||
        row.paymentStatus === 'Refunded')
    ) {
      grossRevenuePaise += sumTotal;
      totalRefundedPaise += sumRefunded;
      if (monthEntry) {
        monthEntry.grossPaise += sumTotal;
        monthEntry.refundedPaise += sumRefunded;
      }
    }
    if (
      !isTestOrder &&
      (row.paymentStatus === 'Paid' || row.paymentStatus === 'Partially Refunded')
    ) {
      const netLine = Math.max(0, sumTotal - sumRefunded);
      netRevenuePaise += netLine;
      paidOrdersCount += cnt;
      if (monthEntry) {
        monthEntry.netPaise += netLine;
        monthEntry.ordersCount += cnt;
      }
    }

    if (monthKey && monthEntry) {
      monthBuckets.set(monthKey, monthEntry);
    }
  }

  const monthlyRevenues: AdminMonthlyRevenuePoint[] = buildLast6MonthSlots(input.referenceDate).map(
    (slot) => {
      const bucket = monthBuckets.get(slot.monthKey);
      return {
        monthKey: slot.monthKey,
        label: slot.label,
        revenueRupees: paiseToRupees(bucket?.netPaise ?? 0),
        grossRupees: paiseToRupees(bucket?.grossPaise ?? 0),
        refundedRupees: paiseToRupees(bucket?.refundedPaise ?? 0),
        ordersCount: bucket?.ordersCount ?? 0,
      };
    }
  );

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
    if (!parent) continue;

    const isOut = v.stockCount <= 0 || !v.isAvailable;
    if (isOut) {
      outOfStockVariantsCount += 1;
    } else if (v.stockCount <= input.lowStockThreshold) {
      lowStockVariantsCount += 1;
    }

    if (isOut || v.stockCount <= input.lowStockThreshold) {
      lowStockAlerts.push({
        variantId: v.id,
        productId: parent.id,
        productName: parent.name,
        shortName: parent.shortName,
        packSize: v.packSize as PackSize,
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
  const pendingOrdersCount =
    ordersByStatus['Order Placed'] + ordersByStatus.Processing + ordersByStatus.Dispatched;

  return {
    totalVisitorsCount: Math.max(0, Math.floor(input.totalVisitorsCount ?? 0)),
    totalVisitsCount: Math.max(0, Math.floor(input.totalVisitsCount ?? 0)),
    totalSalesCount: paidOrdersCount,
    totalUnitsSold: Math.max(0, Math.floor(input.totalUnitsSold ?? 0)),
    pendingOrdersCount,
    totalRevenueRupees: netRupees,
    netRevenueRupees: netRupees,
    grossRevenueRupees: paiseToRupees(grossRevenuePaise),
    totalRefundedRupees: paiseToRupees(totalRefundedPaise),
    paidOrdersCount,
    totalOrdersCount,
    ordersByStatus,
    monthlyRevenues,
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
  hasHistoricalOrderReference?: (productId: string) => Promise<boolean>;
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
    isTestOrder?: boolean;
  } | null>;
  getPayment(orderId: string): Promise<{
    id: string;
    orderId: string;
    paymentGateway?: string;
    cashfreeOrderId?: string | null;
    cashfreePaymentId?: string | null;
    razorpayOrderId?: string | null;
    razorpayPaymentId?: string | null;
    gatewayStatus: string | null;
    paymentStatus: string;
    amountPaise: number;
    refundedAmountPaise: number;
    refundStatus?: string;
    lastRefundId?: string | null;
    isTestPayment?: boolean;
    pendingRefundId?: string | null;
    pendingRefundAmountPaise?: number | null;
    pendingRefundReason?: string | null;
    pendingRefundCreatedAt?: string | null;
    refundRecords?: RefundLedgerEntry[];
  } | null>;
  recordPendingRefund?: (
    paymentId: string,
    claim: PendingRefundClaim
  ) => Promise<{ claimed: true } | { claimed: false; existing: PendingRefundRecord }>;
  clearPendingRefund?: (paymentId: string, refundId: string) => Promise<void>;
  fetchGatewayRefundStatus?: (params: {
    cashfreeOrderId: string;
    refundId: string;
  }) => Promise<GatewayRefundStatusSnapshot | null>;
  issueGatewayRefund(params: {
    cashfreeOrderId: string;
    cashfreePaymentId: string;
    amountPaise: number;
    reason: string;
    refundId?: string;
  }): Promise<{
    refundId: string;
    cfRefundId?: string | number;
    refundStatus?: string;
    refundArn?: string;
  }>;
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
      cashfreeOrderId: string | null;
      cashfreePaymentId: string | null;
      refundRecords?: RefundLedgerEntry[];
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
    isProduction?: boolean;
    allowedStatuses?: OrderStatus[];
    nowIso?: string;
    refundSource?: RefundLedgerSource;
    actorEmail?: string | null;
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
    (payment?.gatewayStatus === 'PENDING' || payment?.gatewayStatus === 'authorized') &&
    order.paymentStatus === 'Pending'
  ) {
    throw new InvalidOrderCancelError(
      'PAYMENT_PENDING_CONFIRMATION',
      'Payment is currently awaiting Cashfree confirmation before it can be cancelled or refunded.'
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
        cashfreeOrderId: string | null;
        cashfreePaymentId: string | null;
        refundRecords?: RefundLedgerEntry[];
      }
    | undefined;

  const isTestOrder =
    Boolean(order.isTestOrder) ||
    Boolean(payment?.isTestPayment) ||
    order.paymentStatus === 'NOT CHARGED' ||
    payment?.paymentStatus === 'NOT CHARGED';

  if (
    !isTestOrder &&
    input.refundRemaining &&
    payment &&
    (payment.paymentStatus === 'Paid' || payment.paymentStatus === 'Partially Refunded')
  ) {
    const remainingPaise = Math.max(0, payment.amountPaise - payment.refundedAmountPaise);
    if (remainingPaise > 0) {
      if (!input.liveGatewayConfigured) {
        throw new InvalidOrderCancelError(
          'CASHFREE_NOT_CONFIGURED',
          'Cashfree Production credentials are required to refund captured online payments on cancellation.'
        );
      }

      if (
        payment.paymentGateway === 'razorpay' ||
        (payment.razorpayPaymentId && !payment.cashfreeOrderId)
      ) {
        throw new InvalidOrderCancelError(
          'HISTORICAL_GATEWAY_UNSUPPORTED',
          'This historical order was processed via legacy Razorpay before migration to Cashfree. Please issue any refund manually via the legacy gateway dashboard.'
        );
      }

      if (!payment.cashfreeOrderId || !payment.cashfreePaymentId) {
        throw new InvalidOrderCancelError(
          'MISSING_CASHFREE_PAYMENT_ID',
          'Cannot issue production refund because Cashfree order or payment ID is missing on this payment record.'
        );
      }

      let refundId: string;
      let cfRefundId: string | null = null;
      let arn: string | null = null;
      let effectiveAmountPaise = remainingPaise;
      let gatewayRefundStatus: 'SUCCESS' | 'PENDING' | 'ONHOLD' = 'PENDING';

      if (store.recordPendingRefund && store.clearPendingRefund) {
        const paymentId = payment.id;
        const execOutcome = await executeIdempotentCashfreeRefund(
          {
            recordPendingRefund: (claim) => store.recordPendingRefund!(paymentId, claim),
            clearPendingRefund: (targetRefundId) =>
              store.clearPendingRefund!(paymentId, targetRefundId),
            fetchGatewayRefundStatus: store.fetchGatewayRefundStatus,
            issueGatewayRefund: ({ cashfreeOrderId, cashfreePaymentId, amountPaise, reason, refundId: claimId }) =>
              store.issueGatewayRefund({
                cashfreeOrderId,
                cashfreePaymentId,
                amountPaise,
                reason: reason ?? input.reason,
                refundId: claimId,
              }),
          },
          {
            cashfreeOrderId: payment.cashfreeOrderId,
            cashfreePaymentId: payment.cashfreePaymentId,
            amountPaise: remainingPaise,
            reason: input.reason,
            existingPending: {
              pendingRefundId: payment.pendingRefundId,
              pendingRefundAmountPaise: payment.pendingRefundAmountPaise,
              pendingRefundReason: payment.pendingRefundReason,
              pendingRefundCreatedAt: payment.pendingRefundCreatedAt,
            },
            nowIso,
          }
        );

        if (!execOutcome.ok) {
          throw new InvalidOrderCancelError(
            execOutcome.code,
            execOutcome.message,
            execOutcome.status
          );
        }

        refundId = execOutcome.refundId;
        cfRefundId = execOutcome.cfRefundId ?? null;
        arn = execOutcome.arn ?? null;
        effectiveAmountPaise = Math.min(remainingPaise, Math.max(1, execOutcome.amountPaise));
        gatewayRefundStatus = execOutcome.gatewayRefundStatus;
      } else {
        const res = await store.issueGatewayRefund({
          cashfreeOrderId: payment.cashfreeOrderId,
          cashfreePaymentId: payment.cashfreePaymentId,
          amountPaise: remainingPaise,
          reason: input.reason,
        });
        refundId = res.refundId;
        cfRefundId = res.cfRefundId !== undefined ? String(res.cfRefundId) : null;
        arn = res.refundArn?.trim() || null;
        const norm = normalizeRefundLedgerStatus(res.refundStatus);
        if (isRefundLedgerStatusTerminalFailure(norm)) {
          throw new InvalidOrderCancelError(
            'CASHFREE_REFUND_FAILED',
            'Cashfree marked the refund attempt as failed. You may safely retry.',
            502
          );
        }
        gatewayRefundStatus =
          norm === 'SUCCESS' ? 'SUCCESS' : norm === 'ONHOLD' ? 'ONHOLD' : 'PENDING';
      }

      const baselineRecords: RefundLedgerEntry[] = Array.isArray(payment.refundRecords)
        ? payment.refundRecords.map((entry) => ({ ...entry }))
        : [];
      if (baselineRecords.length === 0 && payment.refundedAmountPaise > 0) {
        baselineRecords.push({
          refundId: payment.lastRefundId?.trim() || 'legacy_prior_refunds',
          amountPaise: payment.refundedAmountPaise,
          status: payment.refundStatus === 'Initiated' ? 'PENDING' : 'SUCCESS',
          source: 'admin',
          reason: 'Pre-ledger refund balance',
          createdAt: nowIso,
          updatedAt: nowIso,
          settledAt: payment.refundStatus === 'Initiated' ? null : nowIso,
        });
      }

      const merged = upsertRefundLedgerEntry(baselineRecords, {
        refundId,
        cfRefundId,
        amountPaise: effectiveAmountPaise,
        status: gatewayRefundStatus,
        source: input.refundSource ?? 'admin_cancel',
        reason: input.reason,
        arn,
        actorEmail: input.actorEmail ?? null,
        nowIso,
      });

      const derived = reconcilePaymentRefundLedger({
        totalAmountPaise: payment.amountPaise,
        records: merged.records,
      });
      refundPayload = {
        paymentId: payment.id,
        refundId,
        nextRefundedAmountPaise: derived.refundedAmount,
        paymentStatus: derived.paymentStatus,
        refundStatus: derived.refundStatus,
        refundType: derived.refundType,
        expectedPriorRefundedPaise: payment.refundedAmountPaise,
        cashfreeOrderId: payment.cashfreeOrderId ?? null,
        cashfreePaymentId: payment.cashfreePaymentId ?? null,
        refundRecords: merged.records,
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
  isProduction?: boolean;
  paymentGateway?: string;
  cashfreeOrderId: string | null | undefined;
  cashfreePaymentId: string | null | undefined;
  razorpayPaymentId?: string | null | undefined;
  amountPaise: number;
  reason?: string;
  existingPending?: PendingRefundRecord | null;
  recordPendingRefund?: (
    claim: PendingRefundClaim
  ) => Promise<{ claimed: true } | { claimed: false; existing: PendingRefundRecord }>;
  clearPendingRefund?: (refundId: string) => Promise<void>;
  fetchGatewayRefundStatus?: (params: {
    cashfreeOrderId: string;
    refundId: string;
  }) => Promise<GatewayRefundStatusSnapshot | null>;
  issueGatewayRefund: (params: {
    cashfreeOrderId: string;
    cashfreePaymentId: string;
    amountPaise: number;
    reason?: string;
    refundId?: string;
  }) => Promise<{
    refundId: string;
    cfRefundId?: string | number;
    refundStatus?: string;
    refundArn?: string;
  }>;
}): Promise<
  | {
      ok: true;
      refundId: string;
      cfRefundId?: string | null;
      amountPaise?: number;
      reconciled?: boolean;
      gatewayRefundPending?: boolean;
      gatewayRefundStatus?: 'SUCCESS' | 'PENDING' | 'ONHOLD';
      arn?: string | null;
    }
  | { ok: false; status: number; code: string; message: string }
> {
  if (!input.liveGatewayConfigured) {
    return {
      ok: false,
      status: 503,
      code: 'CASHFREE_NOT_CONFIGURED',
      message: 'Cashfree Production credentials are required to process live refunds.',
    };
  }

  if (
    input.paymentGateway === 'razorpay' ||
    (input.razorpayPaymentId && !input.cashfreeOrderId)
  ) {
    return {
      ok: false,
      status: 409,
      code: 'HISTORICAL_GATEWAY_UNSUPPORTED',
      message:
        'Historical Razorpay orders cannot be refunded via Cashfree API. Process this refund in the legacy Razorpay dashboard.',
    };
  }

  if (!input.cashfreeOrderId || !input.cashfreePaymentId) {
    return {
      ok: false,
      status: 409,
      code: 'MISSING_CASHFREE_PAYMENT_ID',
      message:
        'Cannot issue production refund because Cashfree order or payment ID is missing on this payment record.',
    };
  }

  if (input.recordPendingRefund && input.clearPendingRefund) {
    return executeIdempotentCashfreeRefund(
      {
        recordPendingRefund: input.recordPendingRefund,
        clearPendingRefund: input.clearPendingRefund,
        fetchGatewayRefundStatus: input.fetchGatewayRefundStatus,
        issueGatewayRefund: input.issueGatewayRefund,
      },
      {
        cashfreeOrderId: input.cashfreeOrderId,
        cashfreePaymentId: input.cashfreePaymentId,
        amountPaise: input.amountPaise,
        reason: input.reason,
        existingPending: input.existingPending,
      }
    );
  }

  try {
    const cfRefund = await input.issueGatewayRefund({
      cashfreeOrderId: input.cashfreeOrderId,
      cashfreePaymentId: input.cashfreePaymentId,
      amountPaise: input.amountPaise,
      reason: input.reason,
    });
    const norm = normalizeRefundLedgerStatus(cfRefund.refundStatus);
    if (isRefundLedgerStatusTerminalFailure(norm)) {
      return {
        ok: false,
        status: 502,
        code: 'CASHFREE_REFUND_FAILED',
        message: 'Cashfree marked the refund attempt as failed. You may safely retry.',
      };
    }
    const gatewayRefundStatus: 'SUCCESS' | 'PENDING' | 'ONHOLD' =
      norm === 'SUCCESS' ? 'SUCCESS' : norm === 'ONHOLD' ? 'ONHOLD' : 'PENDING';
    return {
      ok: true,
      refundId: cfRefund.refundId,
      cfRefundId: cfRefund.cfRefundId !== undefined ? String(cfRefund.cfRefundId) : null,
      gatewayRefundPending: gatewayRefundStatus !== 'SUCCESS',
      gatewayRefundStatus,
      arn: cfRefund.refundArn?.trim() || null,
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      code: 'CASHFREE_REFUND_FAILED',
      message:
        err instanceof Error ? err.message : 'Unable to process Cashfree refund.',
    };
  }
}

export const adjustInventoryVariantSchema = z.object({
  mode: z.enum(['set', 'adjust', 'availability']).default('set'),
  quantity: z.number().int().min(-100000).max(100000).default(0),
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
    mode: 'set' | 'adjust' | 'availability';
    quantity: number;
    previousStock: number;
    nextIsAvailable?: boolean;
    reason?: string;
    nowIso: string;
  }): Promise<{ newStockCount: number } | null>;
}

export function shouldAutoRestoreProductInStock(input: {
  explicitInStock?: boolean;
  updatedVariantStockOrAvailability: boolean;
  variants: Array<{ isAvailable: boolean; pricePaise: number; stockCount: number }>;
}): boolean {
  if (input.explicitInStock !== undefined) return false;
  if (!input.updatedVariantStockOrAvailability) return false;
  return input.variants.some(
    (v) => Boolean(v.isAvailable) && v.pricePaise > 0 && v.stockCount > 0
  );
}

export async function adjustInventoryVariantWithGuard(
  store: InventoryAdjustStore,
  input: {
    variantId: string;
    mode: 'set' | 'adjust' | 'availability';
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
    quantity: input.mode === 'availability' ? 0 : input.quantity,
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
  orders: OrderDoc[];
  itemsByOrder: Map<string, OrderItemDoc[]>;
  paymentByOrder: Map<string, PaymentDoc>;
  userById: Map<string, { name: string; email: string; phone: string }>;
  auditRows: AdminAuditLogDoc[];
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
        o.isTestOrder !== true &&
        o.paymentStatus !== 'NOT CHARGED' &&
        o.paymentMethod === 'Online Payment' &&
        (o.paymentStatus === 'Paid' ||
          o.paymentStatus === 'Partially Refunded' ||
          o.paymentStatus === 'Refunded')
    )
    .map((o) => {
      const payment = input.paymentByOrder.get(o.id) ?? null;
      const auditEntries = historyByOrder.get(o.id) ?? [];
      const seenRefundIds = new Set<string>();
      const mergedEntries: AdminRefundLogEntry[] = [];

      // Prioritize durable payment.refundRecords so history survives audit log cleanup
      if (payment?.refundRecords && Array.isArray(payment.refundRecords)) {
        const sortedRecords = [...payment.refundRecords].sort((a, b) =>
          b.updatedAt.localeCompare(a.updatedAt)
        );
        for (const rec of sortedRecords) {
          seenRefundIds.add(rec.refundId);
          const matchingAudit = auditEntries.find((a) => a.refundId === rec.refundId);
          mergedEntries.push({
            id: matchingAudit?.id ?? `ledger_${rec.refundId}`,
            orderId: o.id,
            adminEmail:
              rec.actorEmail ||
              matchingAudit?.adminEmail ||
              (rec.source === 'customer_cancel'
                ? 'Customer'
                : rec.source === 'webhook'
                  ? 'Cashfree Webhook'
                  : 'System'),
            action: matchingAudit?.action ?? `refund.${rec.source}`,
            refundId: rec.refundId,
            amountRupees: paiseToRupees(rec.amountPaise),
            status: rec.status,
            source: rec.source,
            arn: rec.arn ?? undefined,
            settledAt: rec.settledAt ?? undefined,
            reason: rec.reason ?? matchingAudit?.reason,
            createdAt: rec.createdAt,
          });
        }
      }

      for (const auditEntry of auditEntries) {
        if (auditEntry.refundId && seenRefundIds.has(auditEntry.refundId)) continue;
        mergedEntries.push(auditEntry);
      }

      mergedEntries.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      return {
        order: serializeOrder(
          o,
          input.itemsByOrder.get(o.id) ?? [],
          payment,
          input.userById.get(o.userId) ?? null
        ),
        history: mergedEntries,
      };
    });
}

async function recordAdminAudit(
  session: ClientSession | undefined,
  req: AuthRequest,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, unknown> = {},
  createdAt: string = new Date().toISOString()
): Promise<void> {
  if (!req.auth?.user) return;
  const cols = await getCols();
  await cols.adminAuditLogs.insertOne(
    {
      id: `aud_${crypto.randomUUID()}`,
      adminUserId: req.auth.user.id,
      adminEmail: req.auth.user.email,
      action,
      targetType,
      targetId,
      detailsJson: JSON.stringify(details),
      createdAt,
    },
    { session }
  );
}

// Every route in this router requires BOTH authenticated identity, admin role, and rate limiting
router.use(requireAuth, requireAdmin, adminLimiter);

router.get('/overview', async (req, res, next) => {
  try {
    const rawRange = typeof req.query.range === 'string' ? req.query.range.trim() : undefined;
    const rawStartDate =
      typeof req.query.startDate === 'string' ? req.query.startDate.trim() : undefined;
    const rawEndDate =
      typeof req.query.endDate === 'string' ? req.query.endDate.trim() : undefined;
    const rawMonth = typeof req.query.month === 'string' ? req.query.month.trim() : undefined;

    const rangeResult = resolveAnalyticsDateRange({
      preset: rawRange || '30d',
      startDate: rawStartDate,
      endDate: rawEndDate,
    });
    if (!rangeResult.ok) {
      res.status(400).json({
        code: rangeResult.code,
        message: rangeResult.message,
      });
      return;
    }

    const selectedMonthKey = rawMonth || getCurrentIstMonthKey();
    if (!isValidMonthKey(selectedMonthKey)) {
      res.status(400).json({
        code: 'INVALID_MONTH',
        message: 'Month must use YYYY-MM format.',
      });
      return;
    }
    if (isFutureIstMonth(selectedMonthKey)) {
      res.status(400).json({
        code: 'FUTURE_MONTH_NOT_ALLOWED',
        message: 'Future months cannot be selected for revenue analysis.',
      });
      return;
    }

    const cols = await getCols();
    const [
      rawOrderAggs,
      rawReviewCounts,
      rawUserCounts,
      rawVisitStats,
      rawUnitsSold,
      allProducts,
      allVariants,
      activeSettings,
    ] = await Promise.all([
      cols.orders
        .aggregate<{
          _id: {
            status: string;
            inventoryStatus: string | null;
            paymentStatus: string;
            isTestOrder: boolean;
            monthKey: string;
          };
          count: number;
          totalPaise: number;
          refundedPaise: number;
        }>([
          {
            $match: {
              status: { $nin: ['Awaiting Payment', 'Payment Failed'] },
              $or: [
                { isTestOrder: true },
                { paymentMethod: 'Cash on Delivery' },
                { paymentStatus: { $in: ['Paid', 'Partially Refunded', 'Refunded'] } },
              ],
            },
          },
          {
            $lookup: {
              from: 'payments',
              localField: 'id',
              foreignField: 'orderId',
              as: 'pay',
            },
          },
          {
            $addFields: {
              refundedPaiseRaw: {
                $ifNull: [{ $first: '$pay.refundedAmountPaise' }, 0],
              },
            },
          },
          {
            $group: {
              _id: {
                status: '$status',
                inventoryStatus: '$inventoryStatus',
                paymentStatus: '$paymentStatus',
                isTestOrder: { $eq: [{ $ifNull: ['$isTestOrder', false] }, true] },
                monthKey: {
                  $cond: [
                    {
                      $and: [
                        { $eq: [{ $type: '$createdAt' }, 'string'] },
                        { $gt: [{ $strLenBytes: '$createdAt' }, 0] },
                      ],
                    },
                    {
                      $dateToString: {
                        format: '%Y-%m',
                        date: {
                          $dateFromString: {
                            dateString: '$createdAt',
                            onError: null,
                            onNull: null,
                          },
                        },
                        timezone: 'Asia/Kolkata',
                      },
                    },
                    '',
                  ],
                },
              },
              count: { $sum: 1 },
              totalPaise: { $sum: '$totalPaise' },
              refundedPaise: {
                $sum: {
                  $min: ['$totalPaise', { $max: [0, '$refundedPaiseRaw'] }],
                },
              },
            },
          },
        ])
        .toArray(),
      cols.reviews
        .aggregate<{ _id: string; count: number }>([
          { $group: { _id: '$status', count: { $sum: 1 } } },
        ])
        .toArray(),
      cols.users
        .aggregate<{ _id: string; count: number }>([
          { $group: { _id: '$role', count: { $sum: 1 } } },
        ])
        .toArray(),
      cols.storeVisits
        .aggregate<{ totalVisitors: number; totalVisits: number }>([
          {
            $group: {
              _id: null,
              totalVisitors: { $sum: 1 },
              totalVisits: { $sum: { $ifNull: ['$visitCount', 1] } },
            },
          },
        ])
        .toArray(),
      cols.orders
        .aggregate<{ unitsSold: number }>([
          {
            $match: {
              isTestOrder: { $ne: true },
              paymentStatus: { $in: ['Paid', 'Partially Refunded'] },
            },
          },
          {
            $lookup: {
              from: 'order_items',
              localField: 'id',
              foreignField: 'orderId',
              as: 'items',
            },
          },
          { $unwind: '$items' },
          {
            $group: {
              _id: null,
              unitsSold: { $sum: { $max: [0, '$items.quantity'] } },
            },
          },
        ])
        .toArray(),
      cols.products
        .find(
          {},
          {
            projection: {
              _id: 0,
              id: 1,
              name: 1,
              shortName: 1,
              inStock: 1,
              isActive: 1,
            },
          }
        )
        .toArray(),
      cols.productVariants
        .find(
          {},
          {
            projection: {
              _id: 0,
              id: 1,
              productId: 1,
              packSize: 1,
              pricePaise: 1,
              stockCount: 1,
              isAvailable: 1,
            },
          }
        )
        .toArray(),
      getActiveStoreSettings(),
    ]);

    const orderAggregates = rawOrderAggs.map((row) => ({
      status: row._id.status,
      inventoryStatus: row._id.inventoryStatus ?? null,
      paymentStatus: row._id.paymentStatus,
      isTestOrder: Boolean(row._id.isTestOrder),
      monthKey: row._id.monthKey ?? '',
      count: row.count,
      totalPaise: row.totalPaise,
      refundedPaise: row.refundedPaise,
    }));

    const reviewCounts = rawReviewCounts.map((r) => ({
      status: r._id,
      count: r.count,
    }));

    const userCounts = rawUserCounts.map((u) => ({
      role: u._id,
      count: u.count,
    }));

    const totalVisitorsCount = Number(rawVisitStats[0]?.totalVisitors ?? 0);
    const totalVisitsCount = Number(rawVisitStats[0]?.totalVisits ?? 0);
    const totalUnitsSold = Number(rawUnitsSold[0]?.unitsSold ?? 0);

    const metrics = computeAdminOverviewFromAggregates({
      orderAggregates,
      reviewCounts,
      userCounts,
      products: allProducts,
      variants: allVariants,
      lowStockThreshold: activeSettings.settings.lowStockThreshold,
      totalVisitorsCount,
      totalVisitsCount,
      totalUnitsSold,
    });

    const analysis = await buildAdminAnalysisReport(cols, {
      dateRange: rangeResult.range,
      selectedMonthKey,
    });

    res.json({ metrics, analysis });
  } catch (err) {
    next(err);
  }
});

router.get('/orders', async (req, res, next) => {
  try {
    const cols = await getCols();
    const { page, limit } = parsePaginationQuery(req.query as Record<string, unknown>, 50, 100);
    const statusParam = typeof req.query.status === 'string' ? req.query.status.trim() : 'All';
    const searchParam = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const orderMatch: Record<string, unknown> = {};
    if (statusParam === 'Shortages') {
      orderMatch.inventoryStatus = 'shortage';
      orderMatch.status = { $ne: 'Cancelled' };
    } else if (
      statusParam === 'Order Placed' ||
      statusParam === 'Processing' ||
      statusParam === 'Dispatched' ||
      statusParam === 'Completed' ||
      statusParam === 'Cancelled'
    ) {
      orderMatch.status = statusParam;
    }

    const baseStages: Record<string, unknown>[] = [
      {
        $match: {
          status: { $nin: ['Awaiting Payment', 'Payment Failed'] },
          $or: [
            { isTestOrder: true },
            { paymentMethod: 'Cash on Delivery' },
            { paymentStatus: { $in: ['Paid', 'Partially Refunded', 'Refunded'] } },
          ],
        },
      },
    ];
    if (Object.keys(orderMatch).length > 0) {
      baseStages.push({ $match: orderMatch });
    }
    baseStages.push(
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: 'id',
          as: 'user',
        },
      },
      {
        $unwind: {
          path: '$user',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: 'payments',
          localField: 'id',
          foreignField: 'orderId',
          as: 'payment',
        },
      },
      {
        $unwind: {
          path: '$payment',
          preserveNullAndEmptyArrays: true,
        },
      }
    );

    if (searchParam) {
      const regex = { $regex: escapeRegexPattern(searchParam), $options: 'i' };
      baseStages.push({
        $match: {
          $or: [
            { id: regex },
            { 'user.name': regex },
            { 'user.email': regex },
            { 'payment.cashfreeOrderId': regex },
            { 'payment.cfOrderId': regex },
            { 'payment.cashfreePaymentId': regex },
            { 'payment.razorpayOrderId': regex },
            { 'payment.razorpayPaymentId': regex },
          ],
        },
      });
    }

    const countResult = await cols.orders
      .aggregate<{ count: number }>([...baseStages, { $count: 'count' }])
      .toArray();
    const totalCount = Math.max(0, Number(countResult[0]?.count || 0));
    const pagination = buildPaginationMeta(page, limit, totalCount);
    const effectiveOffset = (pagination.page - 1) * pagination.limit;

    if (totalCount === 0) {
      res.json({ orders: [], pagination });
      return;
    }

    const pageRows = await cols.orders
      .aggregate<
        OrderDoc & {
          user?: { name?: string; email?: string; phone?: string };
          payment?: PaymentDoc;
        }
      >([
        ...baseStages,
        { $sort: { createdAt: -1 } },
        { $skip: effectiveOffset },
        { $limit: pagination.limit },
        { $project: { _id: 0, 'user._id': 0, 'payment._id': 0 } },
      ])
      .toArray();

    const orderIds = pageRows.map((row) => row.id);
    const pageItems =
      orderIds.length > 0
        ? await cols.orderItems
            .find({ orderId: { $in: orderIds } }, { projection: { _id: 0 } })
            .toArray()
        : [];

    const itemsByOrder = new Map<string, OrderItemDoc[]>();
    for (const item of pageItems) {
      const list = itemsByOrder.get(item.orderId) ?? [];
      list.push(item);
      itemsByOrder.set(item.orderId, list);
    }

    res.json({
      orders: pageRows.map((row) =>
        serializeOrder(
          row,
          itemsByOrder.get(row.id) ?? [],
          row.payment ?? null,
          row.user?.email
            ? {
                name: row.user.name ?? '',
                email: row.user.email,
                phone: row.user.phone ?? '',
              }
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
    const cols = await getCols();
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

    const existing = await cols.orders.findOne(
      { id: orderId },
      { projection: { _id: 0 } }
    );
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

    if (existing.isTestOrder) {
      res.status(409).json({
        code: 'TEST_ORDER_NOT_FULFILLABLE',
        message: 'Historical test orders cannot be fulfilled.',
      });
      return;
    }

    if (
      !existing.isTestOrder &&
      (nextStatus === 'Processing' ||
        nextStatus === 'Dispatched' ||
        nextStatus === 'Completed')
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

    if (existing.status === 'Completed' && nextStatus !== 'Completed') {
      const existingReview = await cols.reviews.findOne(
        { orderId },
        { projection: { _id: 0, id: 1 } }
      );
      if (existingReview) {
        res.status(409).json({
          code: 'ORDER_HAS_REVIEWS',
          message:
            'Cannot revert a Completed order to an earlier fulfillment status after verified customer ratings exist.',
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

    const updatedRow = await runMongoTransaction(async (session) => {
      const ord = await cols.orders.findOneAndUpdate(
        { id: orderId },
        {
          $set: {
            status: nextStatus,
            trackingCourier,
            trackingNumber,
            trackingUrl,
            dispatchedAt,
            completedAt,
            updatedAt: nowIso,
          },
        },
        { session, returnDocument: 'after', projection: { _id: 0 } }
      );

      await recordAdminAudit(
        session,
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

      return ord!;
    });

    const [items, paymentRow, ownerRow] = await Promise.all([
      cols.orderItems.find({ orderId }, { projection: { _id: 0 } }).toArray(),
      cols.payments.findOne({ orderId }, { projection: { _id: 0 } }),
      cols.users.findOne(
        { id: updatedRow.userId },
        { projection: { _id: 0, name: 1, email: 1, phone: 1 } }
      ),
    ]);

    const serializedOrder = serializeOrder(
      updatedRow,
      items,
      paymentRow ?? null,
      ownerRow ?? null
    );

    let dispatchEmailScheduledFor: string | null = null;
    if (!serializedOrder.isTestOrder) {
      const dispatchEmailStore = createMongoScheduledDispatchEmailStore();
      if (nextStatus === 'Dispatched' && serializedOrder.customerEmail) {
        try {
          const scheduleRes = await scheduleDispatchEmail(dispatchEmailStore, {
            order: serializedOrder,
          });
          if (scheduleRes.action === 'scheduled' || scheduleRes.action === 'updated_pending') {
            dispatchEmailScheduledFor = new Date(scheduleRes.job.scheduledForMs).toISOString();
          }
        } catch (scheduleErr) {
          console.warn(
            '[email] Non-blocking dispatch email scheduling warning:',
            scheduleErr
          );
        }
      } else if (nextStatus === 'Order Placed' || nextStatus === 'Processing') {
        await cancelPendingDispatchEmails(dispatchEmailStore, serializedOrder.id).catch(
          () => {}
        );
      }
    }

    res.json({
      order: serializedOrder,
      ...(dispatchEmailScheduledFor ? { dispatchEmailScheduledFor } : {}),
    });
  } catch (err) {
    next(err);
  }
});

const cancelOrderSchema = z.object({
  reason: z.string().trim().min(3, 'Cancellation reason is required (min 3 characters).').max(300),
  refundRemaining: z.boolean().optional().default(true),
});

router.post('/orders/:id/cancel', requireRecentAdminAuth, async (req: AuthRequest, res, next) => {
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

    const cols = await getCols();
    const cfConfig = getCashfreeServerConfig();
    const outcome = await cancelAdminOrderWithGuard(
      {
        async getOrder(id) {
          const row = await cols.orders.findOne(
            { id },
            {
              projection: {
                _id: 0,
                id: 1,
                status: 1,
                inventoryStatus: 1,
                stockShortageJson: 1,
                paymentMethod: 1,
                paymentStatus: 1,
                isTestOrder: 1,
              },
            }
          );
          return row ?? null;
        },
        async getPayment(id) {
          const row = await cols.payments.findOne(
            { orderId: id },
            {
              projection: {
                _id: 0,
                id: 1,
                orderId: 1,
                paymentGateway: 1,
                cashfreeOrderId: 1,
                cashfreePaymentId: 1,
                razorpayOrderId: 1,
                razorpayPaymentId: 1,
                gatewayStatus: 1,
                paymentStatus: 1,
                amountPaise: 1,
                refundedAmountPaise: 1,
                isTestPayment: 1,
                pendingRefundId: 1,
                pendingRefundAmountPaise: 1,
                pendingRefundReason: 1,
                pendingRefundCreatedAt: 1,
                refundRecords: 1,
                lastRefundId: 1,
                refundStatus: 1,
              },
            }
          );
          return row ?? null;
        },
        async recordPendingRefund(paymentId, claim) {
          const updated = await cols.payments.findOneAndUpdate(
            {
              id: paymentId,
              $or: [{ pendingRefundId: null }, { pendingRefundId: { $exists: false } }],
            },
            {
              $set: {
                pendingRefundId: claim.pendingRefundId,
                pendingRefundAmountPaise: claim.pendingRefundAmountPaise,
                pendingRefundReason: claim.pendingRefundReason,
                pendingRefundCreatedAt: claim.pendingRefundCreatedAt,
              },
            },
            { returnDocument: 'after', projection: { _id: 0, pendingRefundId: 1 } }
          );
          if (updated) {
            return { claimed: true as const };
          }
          const latest = await cols.payments.findOne(
            { id: paymentId },
            {
              projection: {
                _id: 0,
                pendingRefundId: 1,
                pendingRefundAmountPaise: 1,
                pendingRefundReason: 1,
                pendingRefundCreatedAt: 1,
              },
            }
          );
          return {
            claimed: false as const,
            existing: {
              pendingRefundId: latest?.pendingRefundId ?? null,
              pendingRefundAmountPaise: latest?.pendingRefundAmountPaise ?? null,
              pendingRefundReason: latest?.pendingRefundReason ?? null,
              pendingRefundCreatedAt: latest?.pendingRefundCreatedAt ?? null,
            },
          };
        },
        async clearPendingRefund(paymentId, targetRefundId) {
          await cols.payments.updateOne(
            { id: paymentId, pendingRefundId: targetRefundId },
            {
              $set: {
                pendingRefundId: null,
                pendingRefundAmountPaise: null,
                pendingRefundReason: null,
                pendingRefundCreatedAt: null,
              },
            }
          );
        },
        async fetchGatewayRefundStatus({ cashfreeOrderId, refundId }) {
          const cfStatus = await fetchCashfreeRefundStatus(cashfreeOrderId, refundId);
          return {
            refundId: cfStatus.refund_id || (cfStatus.cf_refund_id ? String(cfStatus.cf_refund_id) : undefined),
            cfRefundId: cfStatus.cf_refund_id,
            refundStatus: cfStatus.refund_status,
            refundAmount: cfStatus.refund_amount,
            refundArn: cfStatus.refund_arn,
          };
        },
        async issueGatewayRefund({ cashfreeOrderId, amountPaise, reason, refundId: claimedRefundId }) {
          const refundId = claimedRefundId || `cfref_${crypto.randomBytes(8).toString('hex')}`;
          const cfRefund = await cashfreeApiRequest<{
            cf_refund_id?: string | number;
            refund_id?: string;
            refund_status?: string;
            refund_arn?: string;
          }>(`/orders/${encodeURIComponent(cashfreeOrderId)}/refunds`, {
            method: 'POST',
            idempotencyKey: refundId,
            body: {
              refund_amount: paiseToRupees(amountPaise),
              refund_id: refundId,
              refund_note: reason || 'Admin order cancellation refund',
            },
          });
          return {
            refundId: cfRefund.refund_id || String(cfRefund.cf_refund_id || refundId),
            cfRefundId: cfRefund.cf_refund_id,
            refundStatus: cfRefund.refund_status,
            refundArn: cfRefund.refund_arn,
          };
        },
        async applyCancellationTx({ orderId: targetOrderId, reason, nowIso, refund }) {
          return runMongoTransaction(
            async (session) => {
            const claimedOrder = await cols.orders.findOneAndUpdate(
              { id: targetOrderId, status: { $ne: 'Cancelled' } },
              {
                $set: {
                  status: 'Cancelled',
                  cancelledAt: nowIso,
                  cancellationReason: reason,
                  reservationExpiresAt: null,
                  updatedAt: nowIso,
                  ...(refund ? { paymentStatus: refund.paymentStatus } : {}),
                },
              },
              { session, returnDocument: 'after', projection: { _id: 0 } }
            );

            if (!claimedOrder) {
              throw new InvalidOrderCancelError(
                'ORDER_ALREADY_CANCELLED',
                'Order was cancelled concurrently.'
              );
            }

            if (refund) {
              const updatedPay = await cols.payments.findOneAndUpdate(
                {
                  id: refund.paymentId,
                  refundedAmountPaise: refund.expectedPriorRefundedPaise,
                },
                {
                  $set: {
                    ...(refund.paymentStatus === 'Refunded' && refund.refundStatus === 'Processed'
                      ? { gatewayStatus: 'refunded' }
                      : {}),
                    paymentStatus: refund.paymentStatus,
                    refundStatus: refund.refundStatus,
                    refundType: refund.refundType,
                    refundedAmountPaise: refund.nextRefundedAmountPaise,
                    lastRefundId: refund.refundId,
                    ...(refund.refundRecords ? { refundRecords: refund.refundRecords } : {}),
                    pendingRefundId: null,
                    pendingRefundAmountPaise: null,
                    pendingRefundReason: null,
                    pendingRefundCreatedAt: null,
                    updatedAt: nowIso,
                  },
                },
                { session, returnDocument: 'after', projection: { _id: 0, id: 1 } }
              );

              if (!updatedPay) {
                throw new ConcurrentRefundConflictError(
                  'Payment refund balance changed concurrently.'
                );
              }

              await cols.webhookEvents.updateOne(
                { eventId: `refund_applied:${refund.refundId}` },
                {
                  $setOnInsert: {
                    id: `wh_${crypto.randomUUID()}`,
                    eventId: `refund_applied:${refund.refundId}`,
                    eventName: 'refund.admin_cancel_initiated',
                    cashfreeOrderId: refund.cashfreeOrderId,
                    cashfreePaymentId: refund.cashfreePaymentId,
                    eventCreatedAt: Math.floor(Date.now() / 1000),
                    processedAt: nowIso,
                  },
                },
                { upsert: true, session }
              );
            }

            let restoredUnits = 0;
            let inventoryTransition = 'unchanged';

            if (
              !claimedOrder.isTestOrder &&
              (claimedOrder.inventoryStatus === 'reserved' ||
                claimedOrder.inventoryStatus === 'shortage')
            ) {
              const releasedClaim = await cols.orders.findOneAndUpdate(
                {
                  id: targetOrderId,
                  inventoryStatus: { $in: ['reserved', 'shortage'] },
                },
                {
                  $set: {
                    inventoryStatus: 'released',
                    stockShortageJson: null,
                    updatedAt: nowIso,
                  },
                },
                { session, returnDocument: 'after', projection: { _id: 0, id: 1 } }
              );

              if (releasedClaim) {
                const items = await cols.orderItems
                  .find({ orderId: targetOrderId }, { session, projection: { _id: 0 } })
                  .toArray();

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
                    const updatedVar = await cols.productVariants.findOneAndUpdate(
                      { id: item.variantId },
                      { $inc: { stockCount: qtyToRestore } },
                      { session, returnDocument: 'after', projection: { _id: 0, stockCount: 1 } }
                    );
                    if (updatedVar) {
                      const prod = await cols.products.findOne(
                        { id: item.productId },
                        { session, projection: { _id: 0, subcategory: 1 } }
                      );
                      const nextStock = Math.max(0, updatedVar.stockCount);
                      await recordStockHistoryEntry(
                        session,
                        {
                          productId: item.productId,
                          productName: item.productNameSnapshot,
                          subcategory: prod?.subcategory ?? null,
                          variantId: item.variantId,
                          packSize: item.packSize,
                          previousStock: Math.max(0, nextStock - qtyToRestore),
                          newStock: nextStock,
                          actionType: 'order_restored',
                          reason: `Admin cancelled order (${targetOrderId}): ${reason}`,
                          actorEmail: req.auth?.user.email ?? null,
                          orderId: targetOrderId,
                          createdAt: nowIso,
                        },
                        cols
                      );
                    }
                    restoredUnits += qtyToRestore;
                  }
                }
                inventoryTransition = 'released';
              }
            }

            await recordAdminAudit(
              session,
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
          },
          { requireTransaction: true }
        );
        },
      },
      {
        orderId,
        reason: parsed.data.reason,
        refundRemaining: parsed.data.refundRemaining,
        liveGatewayConfigured: cfConfig.liveConfigured,
        isProduction: true,
        refundSource: 'admin_cancel',
        actorEmail: req.auth?.user.email ?? null,
      }
    );

    const [freshOrder, items, paymentRow] = await Promise.all([
      cols.orders.findOne({ id: orderId }, { projection: { _id: 0 } }),
      cols.orderItems.find({ orderId }, { projection: { _id: 0 } }).toArray(),
      cols.payments.findOne({ orderId }, { projection: { _id: 0 } }),
    ]);

    const ownerRow = freshOrder
      ? await cols.users.findOne(
          { id: freshOrder.userId },
          { projection: { _id: 0, name: 1, email: 1, phone: 1 } }
        )
      : null;

    const serializedCancelled = serializeOrder(
      freshOrder!,
      items,
      paymentRow ?? null,
      ownerRow ?? null
    );

    await cancelPendingDispatchEmails(
      createMongoScheduledDispatchEmailStore(),
      orderId
    ).catch(() => {});

    if (!serializedCancelled.isTestOrder && serializedCancelled.customerEmail) {
      const matchedRefundEntry = outcome.refundId
        ? paymentRow?.refundRecords?.find((r) => r.refundId === outcome.refundId)
        : undefined;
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
                outcome.refundId && paymentRow
                  ? paiseToRupees(matchedRefundEntry?.amountPaise ?? paymentRow.refundedAmountPaise)
                  : undefined,
              refundSettled: matchedRefundEntry?.status === 'SUCCESS',
              storeName: active.settings.storeName,
              supportEmail: active.settings.supportEmail,
              supportPhone: active.settings.supportPhone,
              supportHours: active.settings.supportHours,
              baseUrl: resolveEmailPublicBaseUrl(),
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
      res.status(err.statusCode ?? 409).json({ code: err.code, message: err.message });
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
    const cols = await getCols();
    const orderId = (req.params.id ?? '').trim();
    const existing = await cols.orders.findOne(
      { id: orderId },
      { projection: { _id: 0 } }
    );

    if (!existing) {
      res.status(404).json({ code: 'ORDER_NOT_FOUND', message: 'Order not found.' });
      return;
    }
    if (existing.isTestOrder) {
      res.status(400).json({
        code: 'NO_SHORTAGE',
        message: 'Test orders do not reserve or allocate inventory.',
      });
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
    const updatedOrder = await runMongoTransaction(async (session) => {
      for (const item of shortages) {
        if (item.shortageQty <= 0) continue;

        let targetVariantId = item.variantId ?? null;
        if (!targetVariantId) {
          const matchedVariant = await cols.productVariants.findOne(
            { productId: item.productId, packSize: item.packSize },
            { session, projection: { _id: 0, id: 1 } }
          );
          targetVariantId = matchedVariant?.id ?? null;
        }

        if (!targetVariantId) {
          throw new InsufficientStockShortageError(
            `Variant for ${item.name} (${item.packSize}) is unavailable.`
          );
        }

        const decremented = await cols.productVariants.findOneAndUpdate(
          { id: targetVariantId, stockCount: { $gte: item.shortageQty } },
          { $inc: { stockCount: -item.shortageQty } },
          { session, returnDocument: 'after', projection: { _id: 0, stockCount: 1 } }
        );

        if (!decremented) {
          const fresh = await cols.productVariants.findOne(
            { id: targetVariantId },
            { session, projection: { _id: 0, stockCount: 1 } }
          );
          throw new InsufficientStockShortageError(
            `Need ${item.shortageQty} more units of ${item.name} (${item.packSize}); only ${fresh?.stockCount ?? 0} currently in stock.`
          );
        }

        const prod = await cols.products.findOne(
          { id: item.productId },
          { session, projection: { _id: 0, subcategory: 1 } }
        );
        const nextStock = Math.max(0, decremented.stockCount);
        await recordStockHistoryEntry(
          session,
          {
            productId: item.productId,
            productName: item.name,
            subcategory: prod?.subcategory ?? null,
            variantId: targetVariantId,
            packSize: item.packSize,
            previousStock: nextStock + item.shortageQty,
            newStock: nextStock,
            actionType: 'order_deducted',
            reason: `Allocated shortage stock (${orderId})`,
            actorEmail: req.auth?.user.email ?? null,
            orderId,
            createdAt: nowIso,
          },
          cols
        );
      }

      const ord = await cols.orders.findOneAndUpdate(
        { id: orderId, inventoryStatus: 'shortage' },
        {
          $set: {
            inventoryStatus: 'reserved',
            stockShortageJson: null,
            updatedAt: nowIso,
          },
        },
        { session, returnDocument: 'after', projection: { _id: 0 } }
      );

      if (!ord) {
        throw new InsufficientStockShortageError(
          'Order shortage state changed concurrently. Please refresh and retry.'
        );
      }

      await recordAdminAudit(
        session,
        req,
        'order.resolve_shortage',
        'order',
        orderId,
        { allocatedItems: shortages },
        nowIso
      );

      return ord;
    },
    { requireTransaction: true }
  );

    const [items, paymentRow, ownerRow] = await Promise.all([
      cols.orderItems.find({ orderId }, { projection: { _id: 0 } }).toArray(),
      cols.payments.findOne({ orderId }, { projection: { _id: 0 } }),
      cols.users.findOne(
        { id: updatedOrder.userId },
        { projection: { _id: 0, name: 1, email: 1, phone: 1 } }
      ),
    ]);

    res.json({
      order: serializeOrder(
        updatedOrder,
        items,
        paymentRow ?? null,
        ownerRow ?? null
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

const refundOrderSchema = z
  .object({
    mode: z.enum(['full', 'partial']).optional(),
    amountRupees: z.number().positive('Refund amount must be positive.').optional(),
    reason: z.string().trim().max(200).optional(),
  })
  .refine(
    (data) => data.mode === 'full' || typeof data.amountRupees === 'number',
    { message: 'Enter a positive refund amount for a partial refund.' }
  );

export type AdminRefundPlanResult =
  | {
      ok: true;
      mode: 'full' | 'partial';
      requestedPaise: number;
      remainingPaise: number;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
      pendingRefundId?: string | null;
    };

/**
 * Authoritatively plans a Full or Partial admin refund from the payment ledger
 * and strictly blocks any new initiation while a refund is PENDING or ONHOLD.
 */
export function planAdminRefundRequest(
  payment: {
    paymentStatus: string;
    isTestPayment?: boolean;
    amountPaise: number;
    refundedAmountPaise: number;
    refundStatus?: string | null;
    pendingRefundId?: string | null;
    pendingRefundAmountPaise?: number | null;
    refundRecords?: RefundLedgerEntry[];
  },
  request: { mode?: 'full' | 'partial'; amountRupees?: number },
  order?: { isTestOrder?: boolean; paymentStatus?: string }
): AdminRefundPlanResult {
  if (
    order?.isTestOrder ||
    payment.isTestPayment ||
    order?.paymentStatus === 'NOT CHARGED' ||
    payment.paymentStatus === 'NOT CHARGED'
  ) {
    return {
      ok: false,
      status: 400,
      code: 'NOT_REFUNDABLE',
      message: 'Test orders (NOT CHARGED) cannot be refunded.',
    };
  }

  const breakdown = getRefundBalanceBreakdown({
    amountPaise: payment.amountPaise,
    refundedAmountPaise: payment.refundedAmountPaise,
    refundStatus: payment.refundStatus,
    pendingRefundId: payment.pendingRefundId,
    pendingRefundAmountPaise: payment.pendingRefundAmountPaise,
    refundRecords: payment.refundRecords,
  });

  // Never initiate a second refund while ANY refund is PENDING or ONHOLD
  if (breakdown.hasInFlightRefund) {
    return {
      ok: false,
      status: 409,
      code: 'REFUND_PENDING_IN_FLIGHT',
      pendingRefundId: breakdown.inFlightRefundId,
      message: `A refund${
        breakdown.inFlightRefundId ? ` (${breakdown.inFlightRefundId})` : ''
      } is already pending or on hold with Cashfree. Please sync/reconcile it before initiating another refund.`,
    };
  }

  if (
    payment.paymentStatus !== 'Paid' &&
    payment.paymentStatus !== 'Partially Refunded'
  ) {
    return {
      ok: false,
      status: 400,
      code: 'NOT_REFUNDABLE',
      message: 'Only Paid or Partially Refunded orders can be refunded.',
    };
  }

  const remainingPaise = breakdown.remainingRefundablePaise;
  if (remainingPaise <= 0) {
    return {
      ok: false,
      status: 400,
      code: 'REFUND_EXCEEDS_BALANCE',
      message: 'No refundable balance remains on this order.',
    };
  }

  const mode: 'full' | 'partial' =
    request.mode ?? (typeof request.amountRupees === 'number' ? 'partial' : 'full');

  const requestedPaise =
    mode === 'full' ? remainingPaise : rupeesToPaise(request.amountRupees ?? 0);

  if (requestedPaise <= 0 || requestedPaise > remainingPaise) {
    return {
      ok: false,
      status: 400,
      code: 'REFUND_EXCEEDS_BALANCE',
      message: `Maximum refundable balance is ₹${paiseToRupees(remainingPaise)}.`,
    };
  }

  return {
    ok: true,
    mode,
    requestedPaise,
    remainingPaise,
  };
}

router.post('/orders/:id/refund', requireRecentAdminAuth, async (req: AuthRequest, res, next) => {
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
    const parsed = refundOrderSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid refund request.',
      });
      return;
    }

    const cols = await getCols();
    const [orderRow, paymentRow] = await Promise.all([
      cols.orders.findOne({ id: orderId }, { projection: { _id: 0 } }),
      cols.payments.findOne({ orderId }, { projection: { _id: 0 } }),
    ]);

    if (!orderRow || !paymentRow) {
      res
        .status(404)
        .json({ code: 'ORDER_NOT_FOUND', message: 'Order payment not found.' });
      return;
    }

    const plan = planAdminRefundRequest(paymentRow, parsed.data, orderRow);
    if (!plan.ok) {
      res.status(plan.status).json({
        code: plan.code,
        message: plan.message,
        ...(plan.pendingRefundId ? { pendingRefundId: plan.pendingRefundId } : {}),
      });
      return;
    }

    const { mode: refundMode, requestedPaise, remainingPaise } = plan;

    const cfConfig = getCashfreeServerConfig();
    const resolvedRefund = await resolveRefundGatewayExecution({
      liveGatewayConfigured: cfConfig.liveConfigured,
      paymentGateway: paymentRow.paymentGateway,
      cashfreeOrderId: paymentRow.cashfreeOrderId,
      cashfreePaymentId: paymentRow.cashfreePaymentId,
      razorpayPaymentId: paymentRow.razorpayPaymentId,
      amountPaise: requestedPaise,
      reason: parsed.data.reason,
      existingPending: {
        pendingRefundId: paymentRow.pendingRefundId,
        pendingRefundAmountPaise: paymentRow.pendingRefundAmountPaise,
        pendingRefundReason: paymentRow.pendingRefundReason,
        pendingRefundCreatedAt: paymentRow.pendingRefundCreatedAt,
      },
      recordPendingRefund: async (claim) => {
        const claimedPay = await cols.payments.findOneAndUpdate(
          {
            id: paymentRow.id,
            $or: [{ pendingRefundId: null }, { pendingRefundId: { $exists: false } }],
          },
          {
            $set: {
              pendingRefundId: claim.pendingRefundId,
              pendingRefundAmountPaise: claim.pendingRefundAmountPaise,
              pendingRefundReason: claim.pendingRefundReason,
              pendingRefundCreatedAt: claim.pendingRefundCreatedAt,
            },
          },
          { returnDocument: 'after', projection: { _id: 0, pendingRefundId: 1 } }
        );
        if (claimedPay) {
          return { claimed: true as const };
        }
        const latest = await cols.payments.findOne(
          { id: paymentRow.id },
          {
            projection: {
              _id: 0,
              pendingRefundId: 1,
              pendingRefundAmountPaise: 1,
              pendingRefundReason: 1,
              pendingRefundCreatedAt: 1,
            },
          }
        );
        return {
          claimed: false as const,
          existing: {
            pendingRefundId: latest?.pendingRefundId ?? null,
            pendingRefundAmountPaise: latest?.pendingRefundAmountPaise ?? null,
            pendingRefundReason: latest?.pendingRefundReason ?? null,
            pendingRefundCreatedAt: latest?.pendingRefundCreatedAt ?? null,
          },
        };
      },
      clearPendingRefund: async (targetRefundId) => {
        await cols.payments.updateOne(
          { id: paymentRow.id, pendingRefundId: targetRefundId },
          {
            $set: {
              pendingRefundId: null,
              pendingRefundAmountPaise: null,
              pendingRefundReason: null,
              pendingRefundCreatedAt: null,
            },
          }
        );
      },
        fetchGatewayRefundStatus: async ({ cashfreeOrderId, refundId }) => {
          const cfStatus = await fetchCashfreeRefundStatus(cashfreeOrderId, refundId);
          return {
            refundId:
              cfStatus.refund_id ||
              (cfStatus.cf_refund_id ? String(cfStatus.cf_refund_id) : undefined),
            cfRefundId: cfStatus.cf_refund_id,
            refundStatus: cfStatus.refund_status,
            refundAmount: cfStatus.refund_amount,
            refundArn: cfStatus.refund_arn,
          };
        },
        issueGatewayRefund: async ({
          cashfreeOrderId,
          amountPaise,
          reason,
          refundId: claimedRefundId,
        }) => {
          const refundId = claimedRefundId || `cfref_${crypto.randomBytes(8).toString('hex')}`;
          const cfRefund = await cashfreeApiRequest<{
            cf_refund_id?: string | number;
            refund_id?: string;
            refund_status?: string;
            refund_arn?: string;
          }>(`/orders/${encodeURIComponent(cashfreeOrderId)}/refunds`, {
            method: 'POST',
            idempotencyKey: refundId,
            body: {
              refund_amount: paiseToRupees(amountPaise),
              refund_id: refundId,
              refund_note: reason || 'Admin initiated refund',
            },
          });
          return {
            refundId: cfRefund.refund_id || String(cfRefund.cf_refund_id || refundId),
            cfRefundId: cfRefund.cf_refund_id,
            refundStatus: cfRefund.refund_status,
            refundArn: cfRefund.refund_arn,
          };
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
    const settledAmountPaise = Math.min(
      remainingPaise,
      Math.max(1, resolvedRefund.amountPaise ?? requestedPaise)
    );
    const settledAmountRupees = paiseToRupees(settledAmountPaise);
    const nowIso = new Date().toISOString();
    const ledgerStatus = resolvedRefund.gatewayRefundStatus ?? 'PENDING';

    const baselineRecords: RefundLedgerEntry[] = Array.isArray(paymentRow.refundRecords)
      ? paymentRow.refundRecords.map((entry) => ({ ...entry }))
      : [];
    if (baselineRecords.length === 0 && paymentRow.refundedAmountPaise > 0) {
      baselineRecords.push({
        refundId: paymentRow.lastRefundId?.trim() || 'legacy_prior_refunds',
        amountPaise: paymentRow.refundedAmountPaise,
        status: paymentRow.refundStatus === 'Initiated' ? 'PENDING' : 'SUCCESS',
        source: 'admin',
        reason: 'Pre-ledger refund balance',
        createdAt: paymentRow.updatedAt,
        updatedAt: paymentRow.updatedAt,
        settledAt: paymentRow.refundStatus === 'Initiated' ? null : paymentRow.updatedAt,
      });
    }

    const mergedLedger = upsertRefundLedgerEntry(baselineRecords, {
      refundId,
      cfRefundId: resolvedRefund.cfRefundId ?? null,
      amountPaise: settledAmountPaise,
      status: ledgerStatus,
      source: 'admin',
      reason: parsed.data.reason ?? null,
      arn: resolvedRefund.arn ?? null,
      actorEmail: req.auth?.user.email ?? null,
      nowIso,
    });

    const refundState = reconcilePaymentRefundLedger({
      totalAmountPaise: paymentRow.amountPaise,
      records: mergedLedger.records,
    });

    const nextGatewayStatus =
      refundState.paymentStatus === 'Refunded' && refundState.refundStatus === 'Processed'
        ? 'refunded'
        : paymentRow.gatewayStatus === 'refunded'
          ? 'SUCCESS'
          : paymentRow.gatewayStatus;

    const { updatedOrder, updatedPay } = await runMongoTransaction(
      async (session) => {
      const pay = await cols.payments.findOneAndUpdate(
        {
          id: paymentRow.id,
          refundedAmountPaise: paymentRow.refundedAmountPaise,
          updatedAt: paymentRow.updatedAt,
        },
        {
          $set: {
            gatewayStatus: nextGatewayStatus,
            paymentStatus: refundState.paymentStatus,
            refundStatus: refundState.refundStatus,
            refundType: refundState.refundType,
            refundedAmountPaise: refundState.refundedAmount,
            refundRecords: mergedLedger.records,
            lastRefundId: refundId,
            pendingRefundId: null,
            pendingRefundAmountPaise: null,
            pendingRefundReason: null,
            pendingRefundCreatedAt: null,
            updatedAt: nowIso,
          },
        },
        { session, returnDocument: 'after', projection: { _id: 0 } }
      );

      if (!pay) {
        throw new ConcurrentRefundConflictError(
          'Payment refund balance changed concurrently. Please refresh and verify before retrying.'
        );
      }

      await cols.webhookEvents.updateOne(
        { eventId: `refund_applied:${refundId}` },
        {
          $setOnInsert: {
            id: `wh_${crypto.randomUUID()}`,
            eventId: `refund_applied:${refundId}`,
            eventName: 'refund.admin_initiated',
            cashfreeOrderId: paymentRow.cashfreeOrderId ?? null,
            cashfreePaymentId: paymentRow.cashfreePaymentId ?? null,
            eventCreatedAt: Math.floor(Date.now() / 1000),
            processedAt: nowIso,
          },
        },
        { upsert: true, session }
      );
      await cols.webhookEvents.updateOne(
        { eventId: `refund_applied:${refundId}:${ledgerStatus}` },
        {
          $setOnInsert: {
            id: `wh_${crypto.randomUUID()}`,
            eventId: `refund_applied:${refundId}:${ledgerStatus}`,
            eventName: `refund.admin_initiated:${ledgerStatus.toLowerCase()}`,
            cashfreeOrderId: paymentRow.cashfreeOrderId ?? null,
            cashfreePaymentId: paymentRow.cashfreePaymentId ?? null,
            eventCreatedAt: Math.floor(Date.now() / 1000),
            processedAt: nowIso,
          },
        },
        { upsert: true, session }
      );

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

        const items = await cols.orderItems
          .find({ orderId }, { session, projection: { _id: 0 } })
          .toArray();

        for (const item of items) {
          if (!item.variantId) continue;
          const shortageEntry = shortageByKey.get(`${item.productId}::${item.packSize}`);
          const qtyToRestore = shortageEntry
            ? Math.max(0, shortageEntry.reservedQty)
            : item.quantity;
          if (qtyToRestore > 0) {
            const updatedVar = await cols.productVariants.findOneAndUpdate(
              { id: item.variantId },
              { $inc: { stockCount: qtyToRestore } },
              { session, returnDocument: 'after', projection: { _id: 0, stockCount: 1 } }
            );
            if (updatedVar) {
              const prod = await cols.products.findOne(
                { id: item.productId },
                { session, projection: { _id: 0, subcategory: 1 } }
              );
              const nextStock = Math.max(0, updatedVar.stockCount);
              await recordStockHistoryEntry(
                session,
                {
                  productId: item.productId,
                  productName: item.productNameSnapshot,
                  subcategory: prod?.subcategory ?? null,
                  variantId: item.variantId,
                  packSize: item.packSize,
                  previousStock: Math.max(0, nextStock - qtyToRestore),
                  newStock: nextStock,
                  actionType: 'order_restored',
                  reason: `Full refund shortage stock release (${orderId})`,
                  actorEmail: req.auth?.user.email ?? null,
                  orderId,
                  createdAt: nowIso,
                },
                cols
              );
            }
          }
        }

        nextInventoryStatus = 'released';
        nextStockShortageJson = null;
      }

      const ord = await cols.orders.findOneAndUpdate(
        { id: orderId },
        {
          $set: {
            paymentStatus: refundState.paymentStatus,
            inventoryStatus: nextInventoryStatus,
            stockShortageJson: nextStockShortageJson,
            updatedAt: nowIso,
          },
        },
        { session, returnDocument: 'after', projection: { _id: 0 } }
      );

      await recordAdminAudit(
        session,
        req,
        'order.refund',
        'order',
        orderId,
        {
          refundId,
          amountRupees: settledAmountRupees,
          reason: parsed.data.reason ?? null,
          reconciled: Boolean(resolvedRefund.reconciled),
          nextPaymentStatus: refundState.paymentStatus,
          nextInventoryStatus,
        },
        nowIso
      );

      return { updatedOrder: ord!, updatedPay: pay };
    },
    { requireTransaction: true }
  );

    const [items, ownerRow] = await Promise.all([
      cols.orderItems.find({ orderId }, { projection: { _id: 0 } }).toArray(),
      cols.users.findOne(
        { id: updatedOrder.userId },
        { projection: { _id: 0, name: 1, email: 1, phone: 1 } }
      ),
    ]);

    const serializedRefunded = serializeOrder(
      updatedOrder,
      items,
      updatedPay,
      ownerRow ?? null
    );

    if (serializedRefunded.customerEmail) {
      const notification = resolveRefundEmailNotification({
        orderId: serializedRefunded.id,
        refundId,
        entryStatus: ledgerStatus,
        totalOrderAmountPaise: paymentRow.amountPaise,
        refundRecords: mergedLedger.records,
        fallbackSettledPaise: refundState.settledAmountPaise,
        entryAmountPaise: settledAmountPaise,
      });
      void getActiveStoreSettings()
        .then((active) =>
          dispatchIdempotentTransactionalEmail({
            dedupKey: notification.dedupKey,
            eventName: notification.eventName,
            to: serializedRefunded.customerEmail,
            content: buildRefundUpdateEmail({
              order: serializedRefunded,
              refundId,
              amountRupees: settledAmountRupees,
              refundStatus: notification.statusLabel,
              reason: parsed.data.reason,
              arn: resolvedRefund.arn ?? null,
              storeName: active.settings.storeName,
              supportEmail: active.settings.supportEmail,
              supportPhone: active.settings.supportPhone,
              supportHours: active.settings.supportHours,
              baseUrl: resolveEmailPublicBaseUrl(),
            }),
          })
        )
        .catch(() => {});
    }

    const displayStatus = getRefundDisplayStatus({
      amountPaise: updatedPay.amountPaise,
      refundedAmountPaise: updatedPay.refundedAmountPaise,
      refundStatus: updatedPay.refundStatus,
      refundType: updatedPay.refundType,
      pendingRefundId: updatedPay.pendingRefundId,
      pendingRefundAmountPaise: updatedPay.pendingRefundAmountPaise,
      refundRecords: updatedPay.refundRecords,
    });

    res.json({
      order: serializedRefunded,
      refundState,
      refundId,
      refundMode,
      ledgerStatus,
      displayStatus: displayStatus?.label ?? null,
      reconciled: Boolean(resolvedRefund.reconciled),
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

const reconcileRefundSchema = z.object({
  refundId: z.string().trim().min(1).max(120).optional(),
});

export interface RefundReconcileStore {
  readOrderAndPayment(): Promise<{ order: OrderDoc | null; payment: PaymentDoc | null }>;
  fetchGatewayRefundStatus(
    cashfreeOrderId: string,
    refundId: string
  ): Promise<Awaited<ReturnType<typeof fetchCashfreeRefundStatus>>>;
  runInTransaction<T>(fn: (tx: {
    readOrderAndPayment(): Promise<{ order: OrderDoc | null; payment: PaymentDoc | null }>;
    compareAndSwapPayment(params: {
      paymentId: string;
      expectedUpdatedAt: string;
      expectedRefundedAmountPaise: number;
      set: Partial<PaymentDoc>;
    }): Promise<PaymentDoc | null>;
    updateOrderPaymentStatus(
      orderId: string,
      paymentStatus: OrderDoc['paymentStatus'],
      nowIso: string
    ): Promise<OrderDoc | null>;
    recordRefundAppliedEvent(params: {
      refundId: string;
      ledgerStatus: string;
      cashfreeOrderId: string | null;
      cashfreePaymentId: string | null;
      nowIso: string;
    }): Promise<void>;
    recordAudit(details: Record<string, unknown>, nowIso: string): Promise<void>;
  }) => Promise<T>): Promise<T>;
}

export type RefundReconcileOutcome =
  | {
      ok: true;
      updatedOrder: OrderDoc;
      updatedPay: PaymentDoc;
      refundId: string;
      gatewayStatus: string;
      refundState: ReturnType<typeof reconcilePaymentRefundLedger>;
      records: RefundLedgerEntry[];
      previousStatus: RefundLedgerEntry['status'] | null;
      effectiveStatus: RefundLedgerEntry['status'];
      effectiveAmountPaise: number;
      reason: string | null;
      shouldNotifyEmail: boolean;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
    };

export async function reconcileOrderRefundWithStore(
  store: RefundReconcileStore,
  params: {
    orderId: string;
    requestedRefundId?: string;
    actorEmail?: string | null;
    nowIso?: string;
    maxConflictRetries?: number;
  }
): Promise<RefundReconcileOutcome> {
  const { orderId } = params;
  const maxRetries = Math.max(1, params.maxConflictRetries ?? 3);

  const initial = await store.readOrderAndPayment();
  if (!initial.order || !initial.payment) {
    return { ok: false, status: 404, code: 'ORDER_NOT_FOUND', message: 'Order payment not found.' };
  }
  if (!initial.payment.cashfreeOrderId) {
    return {
      ok: false,
      status: 409,
      code: 'MISSING_CASHFREE_ORDER_ID',
      message: 'Cashfree order ID is missing on this payment record.',
    };
  }

  const inFlightRecord = initial.payment.refundRecords?.find(
    (r) => r.status === 'PENDING' || r.status === 'ONHOLD'
  );
  const requestedId = params.requestedRefundId?.trim() || '';
  const targetRefundId = (
    requestedId ||
    initial.payment.pendingRefundId ||
    inFlightRecord?.refundId ||
    ''
  ).trim();

  if (!targetRefundId) {
    return {
      ok: false,
      status: 400,
      code: 'NO_REFUND_TO_RECONCILE',
      message: 'No pending or in-flight refund found to sync for this order.',
    };
  }

  // Strictly validate targetRefundId belongs to this order's pending intent or existing ledger
  const belongsToPending = initial.payment.pendingRefundId === targetRefundId;
  const belongsToLedger = Boolean(
    initial.payment.refundRecords?.some((r) => r.refundId === targetRefundId)
  );
  if (!belongsToPending && !belongsToLedger) {
    return {
      ok: false,
      status: 404,
      code: 'REFUND_NOT_FOUND',
      message: `Refund ${targetRefundId} does not belong to order ${orderId}.`,
    };
  }

  let cfSnapshot: Awaited<ReturnType<typeof fetchCashfreeRefundStatus>> | null = null;
  let notFoundOnGateway = false;
  try {
    cfSnapshot = await store.fetchGatewayRefundStatus(
      initial.payment.cashfreeOrderId,
      targetRefundId
    );
  } catch (err) {
    if (
      err &&
      typeof err === 'object' &&
      'status' in err &&
      Number((err as { status?: unknown }).status) === 404
    ) {
      notFoundOnGateway = true;
    } else {
      return {
        ok: false,
        status: 502,
        code: 'CASHFREE_SYNC_FAILED',
        message:
          err instanceof Error
            ? err.message
            : 'Unable to fetch refund status from Cashfree.',
      };
    }
  }

  const nowIso = params.nowIso ?? new Date().toISOString();

  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    try {
      return await store.runInTransaction(async (tx) => {
        // Re-read the latest order & payment inside the transaction so concurrent
        // webhooks that landed while Cashfree HTTP was in flight are never overwritten.
        const fresh = await tx.readOrderAndPayment();
        if (!fresh.order || !fresh.payment) {
          return {
            ok: false,
            status: 404,
            code: 'ORDER_NOT_FOUND',
            message: 'Order payment not found.',
          } as RefundReconcileOutcome;
        }
        const latestPay = fresh.payment;
        const freshMatchesPending = latestPay.pendingRefundId === targetRefundId;
        const freshEntry = latestPay.refundRecords?.find(
          (r) => r.refundId === targetRefundId
        );

        if (!freshMatchesPending && !freshEntry) {
          return {
            ok: false,
            status: 404,
            code: 'REFUND_NOT_FOUND',
            message: `Refund ${targetRefundId} is no longer present on order ${orderId}.`,
          } as RefundReconcileOutcome;
        }

        // Never downgrade a settled SUCCESS entry to FAILED on a 404 response
        let ledgerStatus: RefundLedgerEntry['status'];
        if (notFoundOnGateway) {
          if (freshEntry?.status === 'SUCCESS') {
            ledgerStatus = 'SUCCESS';
          } else if (freshEntry?.status === 'CANCELLED') {
            ledgerStatus = 'CANCELLED';
          } else if (freshEntry?.status === 'FAILED') {
            ledgerStatus = 'FAILED';
          } else {
            ledgerStatus = 'FAILED';
          }
        } else {
          ledgerStatus = normalizeRefundLedgerStatus(cfSnapshot?.refund_status);
        }

        const fallbackAmount = freshMatchesPending
          ? latestPay.pendingRefundAmountPaise ?? freshEntry?.amountPaise ?? 0
          : freshEntry?.amountPaise ?? 0;
        const effectiveAmountPaise =
          cfSnapshot &&
          typeof cfSnapshot.refund_amount === 'number' &&
          Number.isFinite(cfSnapshot.refund_amount) &&
          cfSnapshot.refund_amount > 0
            ? rupeesToPaise(cfSnapshot.refund_amount)
            : fallbackAmount;

        const baselineRecords: RefundLedgerEntry[] = Array.isArray(latestPay.refundRecords)
          ? latestPay.refundRecords.map((entry) => ({ ...entry }))
          : [];
        if (baselineRecords.length === 0 && latestPay.refundedAmountPaise > 0) {
          baselineRecords.push({
            refundId: latestPay.lastRefundId?.trim() || 'legacy_prior_refunds',
            amountPaise: latestPay.refundedAmountPaise,
            status: latestPay.refundStatus === 'Initiated' ? 'PENDING' : 'SUCCESS',
            source: 'admin',
            reason: 'Pre-ledger refund balance',
            createdAt: latestPay.updatedAt,
            updatedAt: latestPay.updatedAt,
            settledAt: latestPay.refundStatus === 'Initiated' ? null : latestPay.updatedAt,
          });
        }

        const effectiveRefundId = cfSnapshot?.refund_id?.trim() || targetRefundId;
        const reasonText = notFoundOnGateway
          ? 'Not found on Cashfree during reconciliation'
          : cfSnapshot?.refund_note ??
            (freshMatchesPending ? latestPay.pendingRefundReason : freshEntry?.reason ?? null);

        const merged = upsertRefundLedgerEntry(baselineRecords, {
          refundId: effectiveRefundId,
          cfRefundId:
            cfSnapshot?.cf_refund_id !== undefined ? String(cfSnapshot.cf_refund_id) : null,
          amountPaise: effectiveAmountPaise,
          status: ledgerStatus,
          source: 'admin',
          reason: reasonText,
          arn: cfSnapshot?.refund_arn?.trim() || null,
          actorEmail: params.actorEmail ?? null,
          nowIso,
        });

        const refundState = reconcilePaymentRefundLedger({
          totalAmountPaise: latestPay.amountPaise,
          records: merged.records,
        });

        const nextGatewayStatus =
          refundState.paymentStatus === 'Refunded' && refundState.refundStatus === 'Processed'
            ? 'refunded'
            : latestPay.gatewayStatus === 'refunded'
              ? 'SUCCESS'
              : latestPay.gatewayStatus;

        const clearsPending =
          freshMatchesPending &&
          (merged.effectiveStatus === 'SUCCESS' ||
            merged.effectiveStatus === 'FAILED' ||
            merged.effectiveStatus === 'CANCELLED');

        const updatedPay = await tx.compareAndSwapPayment({
          paymentId: latestPay.id,
          expectedUpdatedAt: latestPay.updatedAt,
          expectedRefundedAmountPaise: latestPay.refundedAmountPaise,
          set: {
            gatewayStatus: nextGatewayStatus,
            paymentStatus: refundState.paymentStatus,
            refundStatus: refundState.refundStatus,
            refundType: refundState.refundType,
            refundedAmountPaise: refundState.refundedAmount,
            refundRecords: merged.records,
            lastRefundId:
              merged.effectiveStatus === 'FAILED' || merged.effectiveStatus === 'CANCELLED'
                ? latestPay.lastRefundId
                : effectiveRefundId,
            ...(clearsPending
              ? {
                  pendingRefundId: null,
                  pendingRefundAmountPaise: null,
                  pendingRefundReason: null,
                  pendingRefundCreatedAt: null,
                }
              : {}),
            updatedAt: nowIso,
          },
        });

        if (!updatedPay) {
          throw new ConcurrentRefundConflictError(
            'Payment refund state changed concurrently during reconciliation.'
          );
        }

        const updatedOrder = await tx.updateOrderPaymentStatus(
          orderId,
          refundState.paymentStatus,
          nowIso
        );
        if (!updatedOrder) {
          throw new OrderNotFoundError(`Order ${orderId} could not be updated.`);
        }

        if (
          merged.effectiveStatus === 'SUCCESS' ||
          merged.effectiveStatus === 'FAILED' ||
          merged.effectiveStatus === 'CANCELLED'
        ) {
          await tx.recordRefundAppliedEvent({
            refundId: effectiveRefundId,
            ledgerStatus: merged.effectiveStatus,
            cashfreeOrderId: latestPay.cashfreeOrderId ?? null,
            cashfreePaymentId: latestPay.cashfreePaymentId ?? null,
            nowIso,
          });
        }

        await tx.recordAudit(
          {
            refundId: effectiveRefundId,
            gatewayStatus: notFoundOnGateway ? 'NOT_FOUND' : merged.effectiveStatus,
            amountRupees: paiseToRupees(effectiveAmountPaise),
            nextPaymentStatus: refundState.paymentStatus,
            nextRefundStatus: refundState.refundStatus,
            previousStatus: merged.previousStatus,
          },
          nowIso
        );

        const settledEntry = merged.records.find(
          (entry) => entry.refundId === effectiveRefundId
        );
        const transitionedToTerminal =
          merged.previousStatus !== merged.effectiveStatus &&
          (merged.effectiveStatus === 'SUCCESS' ||
            merged.effectiveStatus === 'FAILED' ||
            merged.effectiveStatus === 'CANCELLED');

        return {
          ok: true,
          updatedOrder,
          updatedPay,
          refundId: effectiveRefundId,
          gatewayStatus: notFoundOnGateway ? 'NOT_FOUND' : merged.effectiveStatus,
          refundState,
          records: merged.records,
          previousStatus: merged.previousStatus,
          effectiveStatus: merged.effectiveStatus,
          effectiveAmountPaise: settledEntry?.amountPaise ?? effectiveAmountPaise,
          reason: reasonText ?? null,
          shouldNotifyEmail: transitionedToTerminal,
        } as RefundReconcileOutcome;
      });
    } catch (err) {
      if (err instanceof ConcurrentRefundConflictError) {
        if (attempt < maxRetries) continue;
        return {
          ok: false,
          status: 409,
          code: 'CONCURRENT_REFUND_CONFLICT',
          message:
            'Payment refund state was updated concurrently. Please refresh and verify before retrying.',
        };
      }
      if (err instanceof OrderNotFoundError) {
        return {
          ok: false,
          status: 404,
          code: 'ORDER_NOT_FOUND',
          message: err.message,
        };
      }
      throw err;
    }
  }

  return {
    ok: false,
    status: 409,
    code: 'CONCURRENT_REFUND_CONFLICT',
    message: 'Payment refund state changed concurrently. Please refresh and retry.',
  };
}

router.post(
  '/orders/:id/refund/reconcile',
  requireRecentAdminAuth,
  async (req: AuthRequest, res, next) => {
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
      const parsed = reconcileRefundSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: 'Invalid refund ID.',
        });
        return;
      }

      const cfConfig = getCashfreeServerConfig();
      if (!cfConfig.liveConfigured) {
        res.status(503).json({
          code: 'CASHFREE_NOT_CONFIGURED',
          message: 'Cashfree Production credentials are required to sync refund status.',
        });
        return;
      }

      const cols = await getCols();
      const outcome = await reconcileOrderRefundWithStore(
        {
          readOrderAndPayment: async () => {
            const [order, payment] = await Promise.all([
              cols.orders.findOne({ id: orderId }, { projection: { _id: 0 } }),
              cols.payments.findOne({ orderId }, { projection: { _id: 0 } }),
            ]);
            return { order, payment };
          },
          fetchGatewayRefundStatus: (cashfreeOrderId, refundId) =>
            fetchCashfreeRefundStatus(cashfreeOrderId, refundId),
          runInTransaction: (fn) =>
            runMongoTransaction(
              async (session) =>
                fn({
                  readOrderAndPayment: async () => {
                    const [order, payment] = await Promise.all([
                      cols.orders.findOne({ id: orderId }, { session, projection: { _id: 0 } }),
                      cols.payments.findOne({ orderId }, { session, projection: { _id: 0 } }),
                    ]);
                    return { order, payment };
                  },
                  compareAndSwapPayment: async ({
                    paymentId,
                    expectedUpdatedAt,
                    expectedRefundedAmountPaise,
                    set,
                  }) =>
                    cols.payments.findOneAndUpdate(
                      {
                        id: paymentId,
                        updatedAt: expectedUpdatedAt,
                        refundedAmountPaise: expectedRefundedAmountPaise,
                      },
                      { $set: set },
                      { session, returnDocument: 'after', projection: { _id: 0 } }
                    ),
                  updateOrderPaymentStatus: async (targetOrderId, paymentStatus, nowIso) =>
                    cols.orders.findOneAndUpdate(
                      { id: targetOrderId },
                      { $set: { paymentStatus, updatedAt: nowIso } },
                      { session, returnDocument: 'after', projection: { _id: 0 } }
                    ),
                  recordRefundAppliedEvent: async ({
                    refundId,
                    ledgerStatus,
                    cashfreeOrderId,
                    cashfreePaymentId,
                    nowIso,
                  }) => {
                    await cols.webhookEvents.updateOne(
                      { eventId: `refund_applied:${refundId}:${ledgerStatus}` },
                      {
                        $setOnInsert: {
                          id: `wh_${crypto.randomUUID()}`,
                          eventId: `refund_applied:${refundId}:${ledgerStatus}`,
                          eventName: `refund.reconciled:${ledgerStatus.toLowerCase()}`,
                          cashfreeOrderId,
                          cashfreePaymentId,
                          eventCreatedAt: Math.floor(Date.now() / 1000),
                          processedAt: nowIso,
                        },
                      },
                      { upsert: true, session }
                    );
                  },
                  recordAudit: async (details, nowIso) => {
                    await recordAdminAudit(
                      session,
                      req,
                      'order.refund_reconciled',
                      'order',
                      orderId,
                      details,
                      nowIso
                    );
                  },
                }),
              { requireTransaction: true }
            ),
        },
        {
          orderId,
          requestedRefundId: parsed.data.refundId,
          actorEmail: req.auth?.user.email ?? null,
        }
      );

      if (!outcome.ok) {
        res.status(outcome.status).json({
          code: outcome.code,
          message: outcome.message,
        });
        return;
      }

      const [items, ownerRow] = await Promise.all([
        cols.orderItems.find({ orderId }, { projection: { _id: 0 } }).toArray(),
        cols.users.findOne(
          { id: outcome.updatedOrder.userId },
          { projection: { _id: 0, name: 1, email: 1, phone: 1 } }
        ),
      ]);

      const serialized = serializeOrder(
        outcome.updatedOrder,
        items,
        outcome.updatedPay,
        ownerRow ?? null
      );

      if (
        outcome.shouldNotifyEmail &&
        serialized.customerEmail &&
        outcome.effectiveAmountPaise > 0
      ) {
        const reconciledEntry = outcome.records.find(
          (r) => r.refundId === outcome.refundId
        );
        const notification = resolveRefundEmailNotification({
          orderId: serialized.id,
          refundId: outcome.refundId,
          entryStatus: outcome.effectiveStatus,
          totalOrderAmountPaise: outcome.updatedPay.amountPaise,
          refundRecords: outcome.records,
          fallbackSettledPaise: outcome.refundState.settledAmountPaise,
          entryAmountPaise: outcome.effectiveAmountPaise,
        });
        void getActiveStoreSettings()
          .then((active) =>
            dispatchIdempotentTransactionalEmail({
              dedupKey: notification.dedupKey,
              eventName: notification.eventName,
              to: serialized.customerEmail,
              content: buildRefundUpdateEmail({
                order: serialized,
                refundId: outcome.refundId,
                amountRupees: paiseToRupees(outcome.effectiveAmountPaise),
                refundStatus: notification.statusLabel,
                reason: outcome.reason ?? undefined,
                arn: reconciledEntry?.arn ?? null,
                storeName: active.settings.storeName,
                supportEmail: active.settings.supportEmail,
                supportPhone: active.settings.supportPhone,
                supportHours: active.settings.supportHours,
                baseUrl: resolveEmailPublicBaseUrl(),
              }),
            })
          )
          .catch(() => {});
      }

      res.json({
        order: serialized,
        refundId: outcome.refundId,
        gatewayStatus: outcome.gatewayStatus,
        refundState: outcome.refundState,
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
  }
);

// ---------------------------------------------------------------------------
// Admin Compressed Image Upload (Stored Deduplicated in MongoDB media_assets)
// ---------------------------------------------------------------------------

const ALLOWED_MEDIA_MIME_TYPES = new Set([
  'image/webp',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'image/avif',
]);

const uploadAdminMediaSchema = z.object({
  mimeType: z
    .string()
    .trim()
    .toLowerCase()
    .refine((val) => ALLOWED_MEDIA_MIME_TYPES.has(val), {
      message: 'Image must be PNG, JPG, JPEG, WebP, GIF, or AVIF.',
    }),
  dataBase64: z
    .string()
    .trim()
    .min(16, 'Compressed image payload is empty.')
    .max(700_000, 'Compressed image payload exceeds maximum allowed size.'),
});

router.post('/media', async (req: AuthRequest, res, next) => {
  try {
    const parsed = uploadAdminMediaSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid image upload payload.',
      });
      return;
    }

    const cleanBase64 = parsed.data.dataBase64.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, '');
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.length === 0 || buffer.length > 450 * 1024) {
      res.status(400).json({
        code: 'IMAGE_TOO_LARGE',
        message: 'Compressed image must be non-empty and under 450 KB.',
      });
      return;
    }

    const mimeType = parsed.data.mimeType === 'image/jpg' ? 'image/jpeg' : parsed.data.mimeType;
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const cols = await getCols();

    const existing = await cols.mediaAssets.findOne(
      { sha256 },
      { projection: { _id: 0, id: 1, mimeType: 1, sizeBytes: 1 } }
    );
    if (existing) {
      res.json({
        id: existing.id,
        url: `/api/media/${existing.id}`,
        mimeType: existing.mimeType,
        sizeBytes: existing.sizeBytes,
        deduplicated: true,
      });
      return;
    }

    const id = `med_${crypto.randomBytes(10).toString('hex')}`;
    const nowIso = new Date().toISOString();
    await cols.mediaAssets.insertOne({
      id,
      sha256,
      mimeType,
      dataBase64: buffer.toString('base64'),
      sizeBytes: buffer.length,
      uploadedByUserId: req.auth!.user.id,
      createdAt: nowIso,
    });

    res.status(201).json({
      id,
      url: `/api/media/${id}`,
      mimeType,
      sizeBytes: buffer.length,
      deduplicated: false,
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Admin Category & Subcategory Management
// ---------------------------------------------------------------------------

const categoryNameSchema = z
  .string()
  .trim()
  .min(2, 'Category name must be at least 2 characters.')
  .max(60, 'Category name must be 60 characters or fewer.');

const subcategoryNameSchema = z
  .string()
  .trim()
  .min(1, 'Subcategory name is required.')
  .max(60, 'Subcategory name must be 60 characters or fewer.');

router.get('/categories', async (_req, res, next) => {
  try {
    const categories = await listAdminCategories();
    res.json({ categories });
  } catch (err) {
    next(err);
  }
});

router.post('/categories', async (req: AuthRequest, res, next) => {
  try {
    const schema = z.object({
      name: categoryNameSchema,
      subcategories: z.array(subcategoryNameSchema).max(40).optional().default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid category payload.',
      });
      return;
    }

    const cols = await getCols();
    const cleanName = parsed.data.name.trim();
    const existingAll = await cols.categories.find({}, { projection: { _id: 0 } }).toArray();
    if (existingAll.some((c) => c.name.trim().toLowerCase() === cleanName.toLowerCase())) {
      res.status(409).json({
        code: 'CATEGORY_EXISTS',
        message: `Category "${cleanName}" already exists.`,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const slugPart = slugifyProductText(cleanName) || crypto.randomBytes(3).toString('hex');
    const idCandidate = `cat_${slugPart}`;
    const id = existingAll.some((c) => c.id === idCandidate)
      ? `${idCandidate}_${crypto.randomBytes(2).toString('hex')}`
      : idCandidate;
    const cleanSubs = normalizeSubcategoryList(parsed.data.subcategories);

    const doc: CategoryDoc = {
      id,
      name: cleanName,
      subcategories: cleanSubs,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    await runMongoTransaction(async (session) => {
      await cols.categories.insertOne(doc, { session });
      await recordAdminAudit(
        session,
        req,
        'category.created',
        'product',
        id,
        { name: cleanName, subcategories: cleanSubs },
        nowIso
      );
    });

    res.status(201).json({
      category: {
        ...doc,
        productCount: 0,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/categories/:id', async (req: AuthRequest, res, next) => {
  try {
    const categoryId = (req.params.id ?? '').trim();
    const parsed = z.object({ name: categoryNameSchema }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid category name.',
      });
      return;
    }

    const cols = await getCols();
    const allCats = await cols.categories.find({}, { projection: { _id: 0 } }).toArray();
    const existing = allCats.find((c) => c.id === categoryId);
    if (!existing) {
      res.status(404).json({ code: 'CATEGORY_NOT_FOUND', message: 'Category not found.' });
      return;
    }

    const nextName = parsed.data.name.trim();
    const conflict = allCats.find(
      (c) => c.id !== categoryId && c.name.trim().toLowerCase() === nextName.toLowerCase()
    );
    if (conflict) {
      res.status(409).json({
        code: 'CATEGORY_EXISTS',
        message: `Category "${nextName}" already exists.`,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    await runMongoTransaction(async (session) => {
      await cols.categories.updateOne(
        { id: categoryId },
        { $set: { name: nextName, updatedAt: nowIso } },
        { session }
      );
      if (existing.name !== nextName) {
        await cols.products.updateMany(
          { category: existing.name },
          { $set: { category: nextName, updatedAt: nowIso } },
          { session }
        );
      }
      await recordAdminAudit(
        session,
        req,
        'category.updated',
        'product',
        categoryId,
        { previousName: existing.name, nextName },
        nowIso
      );
    });

    const categories = await listAdminCategories(cols);
    const updated = categories.find((c) => c.id === categoryId);
    res.json({ category: updated });
  } catch (err) {
    next(err);
  }
});

router.delete('/categories/:id', async (req: AuthRequest, res, next) => {
  try {
    const categoryId = (req.params.id ?? '').trim();
    const cols = await getCols();
    const existing = await cols.categories.findOne(
      { id: categoryId },
      { projection: { _id: 0 } }
    );
    if (!existing) {
      res.status(404).json({ code: 'CATEGORY_NOT_FOUND', message: 'Category not found.' });
      return;
    }

    const productCount = await cols.products.countDocuments({
      category: existing.name,
    });
    if (productCount > 0) {
      res.status(409).json({
        code: 'CATEGORY_IN_USE',
        message: `Cannot delete "${existing.name}" because ${productCount} product(s) still use it. Move or delete those products first.`,
      });
      return;
    }

    const nowIso = new Date().toISOString();
    await runMongoTransaction(async (session) => {
      await cols.categories.deleteOne({ id: categoryId }, { session });
      await recordAdminAudit(
        session,
        req,
        'category.deleted',
        'product',
        categoryId,
        { name: existing.name },
        nowIso
      );
    });

    res.json({ deleted: true, categoryId });
  } catch (err) {
    next(err);
  }
});

router.post('/categories/:id/subcategories', async (req: AuthRequest, res, next) => {
  try {
    const categoryId = (req.params.id ?? '').trim();
    const parsed = z.object({ name: subcategoryNameSchema }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Subcategory name is required.',
      });
      return;
    }

    const cols = await getCols();
    const existing = await cols.categories.findOne(
      { id: categoryId },
      { projection: { _id: 0 } }
    );
    if (!existing) {
      res.status(404).json({ code: 'CATEGORY_NOT_FOUND', message: 'Category not found.' });
      return;
    }

    const subName = parsed.data.name.trim();
    if (existing.subcategories.some((s) => s.trim().toLowerCase() === subName.toLowerCase())) {
      res.status(409).json({
        code: 'SUBCATEGORY_EXISTS',
        message: `Subcategory "${subName}" already exists under ${existing.name}.`,
      });
      return;
    }

    const nextSubs = normalizeSubcategoryList([...existing.subcategories, subName]);
    const nowIso = new Date().toISOString();
    await runMongoTransaction(async (session) => {
      await cols.categories.updateOne(
        { id: categoryId },
        { $set: { subcategories: nextSubs, updatedAt: nowIso } },
        { session }
      );
      await recordAdminAudit(
        session,
        req,
        'subcategory.created',
        'product',
        categoryId,
        { categoryName: existing.name, subcategory: subName },
        nowIso
      );
    });

    const categories = await listAdminCategories(cols);
    res.status(201).json({ category: categories.find((c) => c.id === categoryId) });
  } catch (err) {
    next(err);
  }
});

router.patch('/categories/:id/subcategories', async (req: AuthRequest, res, next) => {
  try {
    const categoryId = (req.params.id ?? '').trim();
    const parsed = z
      .object({
        oldName: subcategoryNameSchema,
        newName: subcategoryNameSchema,
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Both old and new subcategory names are required.',
      });
      return;
    }

    const cols = await getCols();
    const existing = await cols.categories.findOne(
      { id: categoryId },
      { projection: { _id: 0 } }
    );
    if (!existing) {
      res.status(404).json({ code: 'CATEGORY_NOT_FOUND', message: 'Category not found.' });
      return;
    }

    const oldClean = parsed.data.oldName.trim();
    const newClean = parsed.data.newName.trim();
    const oldIndex = existing.subcategories.findIndex(
      (s) => s.trim().toLowerCase() === oldClean.toLowerCase()
    );
    if (oldIndex === -1) {
      res.status(404).json({
        code: 'SUBCATEGORY_NOT_FOUND',
        message: `Subcategory "${oldClean}" not found in ${existing.name}.`,
      });
      return;
    }

    const duplicate = existing.subcategories.some(
      (s, idx) => idx !== oldIndex && s.trim().toLowerCase() === newClean.toLowerCase()
    );
    if (duplicate) {
      res.status(409).json({
        code: 'SUBCATEGORY_EXISTS',
        message: `Subcategory "${newClean}" already exists under ${existing.name}.`,
      });
      return;
    }

    const actualOldName = existing.subcategories[oldIndex];
    const replaced = existing.subcategories.map((s, idx) => (idx === oldIndex ? newClean : s));
    const nextSubs = normalizeSubcategoryList(replaced);
    const nowIso = new Date().toISOString();

    await runMongoTransaction(async (session) => {
      await cols.categories.updateOne(
        { id: categoryId },
        { $set: { subcategories: nextSubs, updatedAt: nowIso } },
        { session }
      );
      await cols.products.updateMany(
        { category: existing.name, subcategory: actualOldName },
        { $set: { subcategory: newClean, updatedAt: nowIso } },
        { session }
      );
      await recordAdminAudit(
        session,
        req,
        'subcategory.updated',
        'product',
        categoryId,
        { categoryName: existing.name, previousName: actualOldName, nextName: newClean },
        nowIso
      );
    });

    const categories = await listAdminCategories(cols);
    res.json({ category: categories.find((c) => c.id === categoryId) });
  } catch (err) {
    next(err);
  }
});

router.delete('/categories/:id/subcategories', async (req: AuthRequest, res, next) => {
  try {
    const categoryId = (req.params.id ?? '').trim();
    const rawName =
      typeof req.body?.name === 'string'
        ? req.body.name
        : typeof req.query.name === 'string'
          ? req.query.name
          : '';
    const parsed = subcategoryNameSchema.safeParse(rawName);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: 'Subcategory name is required.',
      });
      return;
    }

    const cols = await getCols();
    const existing = await cols.categories.findOne(
      { id: categoryId },
      { projection: { _id: 0 } }
    );
    if (!existing) {
      res.status(404).json({ code: 'CATEGORY_NOT_FOUND', message: 'Category not found.' });
      return;
    }

    const targetClean = parsed.data.trim();
    const match = existing.subcategories.find(
      (s) => s.trim().toLowerCase() === targetClean.toLowerCase()
    );
    if (!match) {
      res.status(404).json({
        code: 'SUBCATEGORY_NOT_FOUND',
        message: `Subcategory "${targetClean}" not found.`,
      });
      return;
    }

    const nextSubs = existing.subcategories.filter(
      (s) => s.trim().toLowerCase() !== targetClean.toLowerCase()
    );
    const nowIso = new Date().toISOString();

    await runMongoTransaction(async (session) => {
      await cols.categories.updateOne(
        { id: categoryId },
        { $set: { subcategories: nextSubs, updatedAt: nowIso } },
        { session }
      );
      await cols.products.updateMany(
        { category: existing.name, subcategory: match },
        { $set: { subcategory: null, updatedAt: nowIso } },
        { session }
      );
      await recordAdminAudit(
        session,
        req,
        'subcategory.deleted',
        'product',
        categoryId,
        { categoryName: existing.name, subcategory: match },
        nowIso
      );
    });

    const categories = await listAdminCategories(cols);
    res.json({ category: categories.find((c) => c.id === categoryId) });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Admin Products Management
// ---------------------------------------------------------------------------

router.get('/products', async (_req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    const cols = await getCols();
    const [productRows, variantRows] = await Promise.all([
      cols.products
        .find({}, { sort: { popularityScore: -1 }, projection: { _id: 0 } })
        .toArray(),
      cols.productVariants.find({}, { projection: { _id: 0 } }).toArray(),
    ]);

    const variantsByProduct = new Map<string, ProductVariantDoc[]>();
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

const packSizeSchema = z
  .string()
  .trim()
  .min(1, 'Pack size is required.')
  .max(32, 'Pack size must be 32 characters or fewer.');
const dietaryTagSchema = z.enum(['Vegetarian', 'Gluten Free', 'High Protein']);
const nutritionRowSchema = z.object({
  label: z.string().trim().min(1).max(60),
  per100g: z.string().trim().min(1).max(60),
});
const variantCreateSchema = z.object({
  price: z.number().positive(),
  mrp: z.number().positive(),
  stockCount: z.number().int().min(0).max(100000).default(0),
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
  image: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(isSafeProductImageValue, {
      message: 'Product image must be an uploaded image, built-in key, /assets path, or https URL.',
    })
    .default('brand-makhana-bowl'),
  productLineImage: z
    .string()
    .trim()
    .max(500)
    .refine((val) => val.length === 0 || isSafeProductImageValue(val), {
      message: 'Product line image must be an uploaded image, built-in key, /assets path, or https URL.',
    })
    .nullable()
    .optional(),
  gallery: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(500)
        .refine(isSafeProductImageValue, {
          message: 'Gallery image must be an uploaded image, built-in key, /assets path, or https URL.',
        })
    )
    .max(10)
    .optional(),
  defaultSize: packSizeSchema.optional(),
  inStock: z.boolean().default(true),
  isActive: z.boolean().default(true),
  isBestSeller: z.boolean().default(false),
  isNew: z.boolean().default(true),
  popularityScore: z.number().int().min(0).max(1000).default(80),
  dietary: z.array(dietaryTagSchema).max(10).default(['Vegetarian']),
  nutrition: z.array(nutritionRowSchema).max(20).default([]),
  variants: z
    .record(packSizeSchema, variantCreateSchema)
    .refine((val) => Object.keys(val).length >= 1, {
      message: 'At least one pack size variant is required.',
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

    const cols = await getCols();
    const data = parsed.data;
    const baseSlug =
      slugifyProductText(data.name) || `product-${crypto.randomBytes(3).toString('hex')}`;
    const existingByIdOrSlug = await cols.products.findOne(
      { slug: baseSlug },
      { projection: { _id: 0, id: 1 } }
    );

    const uniqueSuffix = existingByIdOrSlug
      ? `-${crypto.randomBytes(2).toString('hex')}`
      : '';
    const productId = `${baseSlug}${uniqueSuffix}`;
    const productSlug = `${baseSlug}${uniqueSuffix}`;
    const imageKey = data.image.trim() || 'brand-makhana-bowl';
    const galleryKeys =
      data.gallery && data.gallery.length > 0 ? data.gallery : [imageKey];
    const nowIso = new Date().toISOString();

    const variantEntries = new Map<string, z.infer<typeof variantCreateSchema>>();
    for (const [rawSize, variantVal] of Object.entries(data.variants)) {
      const normalizedSize = normalizePackSizeLabel(rawSize);
      if (!normalizedSize) continue;
      variantEntries.set(normalizedSize, variantVal);
    }

    if (variantEntries.size === 0) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: 'At least one valid pack size is required.',
      });
      return;
    }

    const sortedSizes = Array.from(variantEntries.keys()).sort(comparePackSizes);
    const requestedDefault = data.defaultSize ? normalizePackSizeLabel(data.defaultSize) : '';
    const resolvedDefaultSize =
      sortedSizes.find((s) => s.toLowerCase() === requestedDefault.toLowerCase()) ??
      sortedSizes[0];

    const created = await runMongoTransaction(async (session) => {
      const prodDoc = {
        id: productId,
        slug: productSlug,
        name: data.name,
        shortName: data.shortName,
        category: data.category.trim(),
        subcategory: data.subcategory?.trim() || null,
        inStock: data.inStock,
        isActive: data.isActive,
        shortDescription: data.shortDescription,
        fullDescription: data.fullDescription,
        ingredients: data.ingredients,
        imageKey,
        ...(data.productLineImage !== undefined
          ? { productLineImage: data.productLineImage?.trim() || null }
          : {}),
        galleryKeysJson: JSON.stringify(galleryKeys),
        defaultSize: resolvedDefaultSize,
        isBestSeller: data.isBestSeller,
        popularityScore: data.popularityScore,
        isNew: data.isNew,
        dietaryJson: JSON.stringify(data.dietary),
        nutritionJson: JSON.stringify(data.nutrition),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await cols.products.insertOne(prodDoc, { session });

      await ensureCategoryAndSubcategoryExist(
        session,
        prodDoc.category,
        prodDoc.subcategory,
        cols,
        nowIso
      );

      const insertedVariants: ProductVariantDoc[] = sortedSizes.map((size) => {
        const v = variantEntries.get(size)!;
        return {
          id: `${productId}__${size}`,
          productId,
          packSize: size,
          pricePaise: rupeesToPaise(v.price),
          mrpPaise: rupeesToPaise(Math.max(v.mrp, v.price)),
          stockCount: v.stockCount,
          isAvailable: v.isAvailable,
        };
      });
      await cols.productVariants.insertMany(insertedVariants, { session });

      for (const variant of insertedVariants) {
        if (variant.stockCount > 0) {
          await recordStockHistoryEntry(
            session,
            {
              productId,
              productName: prodDoc.name,
              subcategory: prodDoc.subcategory,
              variantId: variant.id,
              packSize: variant.packSize,
              previousStock: 0,
              newStock: variant.stockCount,
              actionType: 'add',
              reason: 'Initial stock on product creation',
              actorEmail: req.auth?.user.email ?? null,
              createdAt: nowIso,
            },
            cols
          );
        }
      }

      await recordAdminAudit(
        session,
        req,
        'product.created',
        'product',
        productId,
        {
          name: data.name,
          category: prodDoc.category,
          subcategory: prodDoc.subcategory,
          packSizes: sortedSizes,
          isActive: data.isActive,
          inStock: data.inStock,
        },
        nowIso
      );

      return { prod: prodDoc, insertedVariants };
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
  image: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(isSafeProductImageValue, {
      message: 'Product image must be an uploaded image, built-in key, /assets path, or https URL.',
    })
    .optional(),
  productLineImage: z
    .string()
    .trim()
    .max(500)
    .refine((val) => val.length === 0 || isSafeProductImageValue(val), {
      message: 'Product line image must be an uploaded image, built-in key, /assets path, or https URL.',
    })
    .nullable()
    .optional(),
  gallery: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(500)
        .refine(isSafeProductImageValue, {
          message: 'Gallery image must be an uploaded image, built-in key, /assets path, or https URL.',
        })
    )
    .max(10)
    .optional(),
  defaultSize: packSizeSchema.optional(),
  isBestSeller: z.boolean().optional(),
  isNew: z.boolean().optional(),
  popularityScore: z.number().int().min(0).max(1000).optional(),
  dietary: z.array(dietaryTagSchema).max(10).optional(),
  nutrition: z.array(nutritionRowSchema).max(20).optional(),
  prices: z
    .record(
      packSizeSchema,
      z.object({ price: z.number().positive(), mrp: z.number().positive() })
    )
    .optional(),
  variantStock: z
    .record(packSizeSchema, z.number().int().min(0).max(100000))
    .optional(),
  variantAvailability: z
    .record(packSizeSchema, z.boolean())
    .optional(),
  removePackSizes: z.array(packSizeSchema).max(20).optional(),
});

export interface PatchedVariantPlan {
  normalizedRemoveLowerSet: Set<string>;
  normalizedPrices: Map<string, { price: number; mrp: number }>;
  normalizedStock: Map<string, number>;
  normalizedAvail: Map<string, boolean>;
  touchedSizeByLower: Map<string, string>;
  sortedTouched: Array<[string, string]>;
  willLeaveEmptyVariants: boolean;
}

export function planPatchedProductVariants(
  data: Pick<
    z.infer<typeof patchProductSchema>,
    'prices' | 'variantStock' | 'variantAvailability' | 'removePackSizes'
  >,
  existingPackSizes: string[]
): PatchedVariantPlan {
  const normalizedRemoveLowerSet = new Set(
    (data.removePackSizes ?? [])
      .map((s) => normalizePackSizeLabel(s).toLowerCase())
      .filter(Boolean)
  );
  const normalizedPrices = new Map<string, { price: number; mrp: number }>();
  const normalizedStock = new Map<string, number>();
  const normalizedAvail = new Map<string, boolean>();
  const touchedSizeByLower = new Map<string, string>();

  for (const [rawSize, val] of Object.entries(data.prices ?? {})) {
    const clean = normalizePackSizeLabel(rawSize);
    const key = clean.toLowerCase();
    if (!clean || normalizedRemoveLowerSet.has(key)) continue;
    normalizedPrices.set(key, val);
    touchedSizeByLower.set(key, clean);
  }
  for (const [rawSize, val] of Object.entries(data.variantStock ?? {})) {
    const clean = normalizePackSizeLabel(rawSize);
    const key = clean.toLowerCase();
    if (!clean || normalizedRemoveLowerSet.has(key)) continue;
    normalizedStock.set(key, val);
    if (!touchedSizeByLower.has(key)) touchedSizeByLower.set(key, clean);
  }
  for (const [rawSize, val] of Object.entries(data.variantAvailability ?? {})) {
    const clean = normalizePackSizeLabel(rawSize);
    const key = clean.toLowerCase();
    if (!clean || normalizedRemoveLowerSet.has(key)) continue;
    normalizedAvail.set(key, val);
    if (!touchedSizeByLower.has(key)) touchedSizeByLower.set(key, clean);
  }

  let willLeaveEmptyVariants = false;
  if (normalizedRemoveLowerSet.size > 0) {
    const afterSizes = new Set(
      existingPackSizes.map((s) => normalizePackSizeLabel(s).toLowerCase()).filter(Boolean)
    );
    for (const key of touchedSizeByLower.keys()) afterSizes.add(key);
    for (const remKey of normalizedRemoveLowerSet) {
      if (!touchedSizeByLower.has(remKey)) {
        afterSizes.delete(remKey);
      }
    }
    willLeaveEmptyVariants = afterSizes.size === 0;
  }

  const sortedTouched = Array.from(touchedSizeByLower.entries()).sort(([, a], [, b]) =>
    comparePackSizes(a, b)
  );

  return {
    normalizedRemoveLowerSet,
    normalizedPrices,
    normalizedStock,
    normalizedAvail,
    touchedSizeByLower,
    sortedTouched,
    willLeaveEmptyVariants,
  };
}

export function resolvePatchedDefaultSize(
  remainingPackSizes: string[],
  currentDefaultSize: string
): string {
  if (remainingPackSizes.length === 0) return currentDefaultSize;
  const sorted = [...remainingPackSizes].sort(comparePackSizes);
  const normalizedTarget = normalizePackSizeLabel(currentDefaultSize).toLowerCase();
  const matchedExactOrCase = sorted.find(
    (s) => normalizePackSizeLabel(s).toLowerCase() === normalizedTarget
  );
  return matchedExactOrCase ?? sorted[0];
}

router.patch('/products/:id', async (req: AuthRequest, res, next) => {
  try {
    const cols = await getCols();
    const productId = (req.params.id ?? '').trim();
    const parsed = patchProductSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid product update.',
      });
      return;
    }

    const existing = await cols.products.findOne(
      { id: productId },
      { projection: { _id: 0 } }
    );
    if (!existing) {
      res.status(404).json({ code: 'PRODUCT_NOT_FOUND', message: 'Product not found.' });
      return;
    }

    const data = parsed.data;
    const nowIso = new Date().toISOString();

    const currentVariantsForCheck =
      (data.removePackSizes?.length ?? 0) > 0
        ? await cols.productVariants
            .find({ productId }, { projection: { _id: 0, packSize: 1 } })
            .toArray()
        : [];
    const variantPlan = planPatchedProductVariants(
      data,
      currentVariantsForCheck.map((v) => v.packSize)
    );
    if (variantPlan.willLeaveEmptyVariants) {
      res.status(400).json({
        code: 'CANNOT_REMOVE_LAST_VARIANT',
        message: 'A product must keep at least one pack size.',
      });
      return;
    }

    const {
      normalizedRemoveLowerSet,
      normalizedPrices,
      normalizedStock,
      normalizedAvail,
      touchedSizeByLower,
      sortedTouched,
    } = variantPlan;

    const updated = await runMongoTransaction(async (session) => {
      const existingVariantsInTx = await cols.productVariants
        .find({ productId }, { session, projection: { _id: 0 } })
        .toArray();
      const existingVarByLower = new Map<string, ProductVariantDoc>();
      for (const v of existingVariantsInTx) {
        const key = normalizePackSizeLabel(v.packSize).toLowerCase();
        if (key && !existingVarByLower.has(key)) {
          existingVarByLower.set(key, v);
        }
      }

      const inheritedPositiveStock =
        existingVariantsInTx.find((v) => v.stockCount > 0)?.stockCount ??
        (existing.inStock ? 100 : 0);

      const nextCategory = data.category !== undefined ? data.category.trim() : existing.category;
      const nextSubcategory =
        data.subcategory !== undefined ? data.subcategory?.trim() || null : existing.subcategory;

      const prod = await cols.products.findOneAndUpdate(
        { id: productId },
        {
          $set: {
            ...(data.inStock !== undefined ? { inStock: data.inStock } : {}),
            ...(data.isActive !== undefined ? { isActive: data.isActive } : {}),
            ...(data.name !== undefined ? { name: data.name } : {}),
            ...(data.shortName !== undefined ? { shortName: data.shortName } : {}),
            ...(data.category !== undefined ? { category: nextCategory } : {}),
            ...(data.subcategory !== undefined ? { subcategory: nextSubcategory } : {}),
            ...(data.shortDescription !== undefined
              ? { shortDescription: data.shortDescription }
              : {}),
            ...(data.fullDescription !== undefined
              ? { fullDescription: data.fullDescription }
              : {}),
            ...(data.ingredients !== undefined ? { ingredients: data.ingredients } : {}),
            ...(data.image !== undefined ? { imageKey: data.image } : {}),
            ...(data.productLineImage !== undefined
              ? { productLineImage: data.productLineImage?.trim() || null }
              : {}),
            ...(data.gallery !== undefined
              ? { galleryKeysJson: JSON.stringify(data.gallery) }
              : {}),
            ...(data.defaultSize !== undefined
              ? { defaultSize: normalizePackSizeLabel(data.defaultSize) }
              : {}),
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
          },
        },
        { session, returnDocument: 'after', projection: { _id: 0 } }
      );

      if (data.category !== undefined || data.subcategory !== undefined) {
        await ensureCategoryAndSubcategoryExist(
          session,
          nextCategory,
          nextSubcategory,
          cols,
          nowIso
        );
      }

      if (normalizedRemoveLowerSet.size > 0) {
        const idsToDelete = existingVariantsInTx
          .filter((v) => {
            const key = normalizePackSizeLabel(v.packSize).toLowerCase();
            return normalizedRemoveLowerSet.has(key) && !touchedSizeByLower.has(key);
          })
          .map((v) => v.id);
        if (idsToDelete.length > 0) {
          await cols.productVariants.deleteMany(
            { productId, id: { $in: idsToDelete } },
            { session }
          );
        }
      }

      for (const [lowerKey, size] of sortedTouched) {
        const priceUpdate = normalizedPrices.get(lowerKey);
        const stockUpdate = normalizedStock.get(lowerKey);
        const availUpdate = normalizedAvail.get(lowerKey);
        const priorVariant = existingVarByLower.get(lowerKey);

        if (priceUpdate) {
          if (priorVariant) {
            await cols.productVariants.updateOne(
              { productId, id: priorVariant.id },
              {
                $set: {
                  packSize: size,
                  pricePaise: rupeesToPaise(priceUpdate.price),
                  mrpPaise: rupeesToPaise(Math.max(priceUpdate.mrp, priceUpdate.price)),
                  ...(stockUpdate !== undefined ? { stockCount: stockUpdate } : {}),
                  ...(availUpdate !== undefined
                    ? { isAvailable: availUpdate }
                    : !priorVariant.isAvailable
                      ? { isAvailable: true }
                      : {}),
                },
              },
              { session }
            );
          } else {
            await cols.productVariants.updateOne(
              { productId, packSize: size },
              {
                $setOnInsert: {
                  id: `${productId}__${size}`,
                  productId,
                  packSize: size,
                  ...(stockUpdate === undefined ? { stockCount: inheritedPositiveStock } : {}),
                  ...(availUpdate === undefined ? { isAvailable: true } : {}),
                },
                $set: {
                  pricePaise: rupeesToPaise(priceUpdate.price),
                  mrpPaise: rupeesToPaise(Math.max(priceUpdate.mrp, priceUpdate.price)),
                  ...(stockUpdate !== undefined ? { stockCount: stockUpdate } : {}),
                  ...(availUpdate !== undefined ? { isAvailable: availUpdate } : {}),
                },
              },
              { upsert: true, session }
            );
          }
        } else if (stockUpdate !== undefined || availUpdate !== undefined) {
          await cols.productVariants.updateOne(
            priorVariant ? { productId, id: priorVariant.id } : { productId, packSize: size },
            {
              $set: {
                ...(stockUpdate !== undefined ? { stockCount: stockUpdate } : {}),
                ...(availUpdate !== undefined ? { isAvailable: availUpdate } : {}),
              },
            },
            { session }
          );
        }

        if (stockUpdate !== undefined) {
          const prevStock = priorVariant ? Math.max(0, priorVariant.stockCount) : 0;
          if (prevStock !== stockUpdate) {
            await recordStockHistoryEntry(
              session,
              {
                productId,
                productName: prod?.name ?? existing.name,
                subcategory: nextSubcategory,
                variantId: priorVariant?.id ?? `${productId}__${size}`,
                packSize: size,
                previousStock: prevStock,
                newStock: stockUpdate,
                actionType: 'set',
                reason: 'Updated via product catalog',
                actorEmail: req.auth?.user.email ?? null,
                createdAt: nowIso,
              },
              cols
            );
          }
        }
      }

      const currentVariantsAfter = await cols.productVariants
        .find({ productId }, { session, projection: { _id: 0 } })
        .toArray();

      let finalProduct = prod!;
      const remainingPackSizes = currentVariantsAfter.map((v) => v.packSize).sort(comparePackSizes);
      if (remainingPackSizes.length > 0) {
        const targetDefault = resolvePatchedDefaultSize(
          remainingPackSizes,
          finalProduct.defaultSize
        );
        if (targetDefault !== finalProduct.defaultSize) {
          const patchedDefault = await cols.products.findOneAndUpdate(
            { id: productId },
            { $set: { defaultSize: targetDefault, updatedAt: nowIso } },
            { session, returnDocument: 'after', projection: { _id: 0 } }
          );
          if (patchedDefault) {
            finalProduct = patchedDefault;
          }
        }
      }

      if (
        shouldAutoRestoreProductInStock({
          explicitInStock: data.inStock,
          updatedVariantStockOrAvailability:
            data.variantStock !== undefined || data.variantAvailability !== undefined,
          variants: currentVariantsAfter,
        }) &&
        !finalProduct.inStock
      ) {
        const restored = await cols.products.findOneAndUpdate(
          { id: productId },
          { $set: { inStock: true, updatedAt: nowIso } },
          { session, returnDocument: 'after', projection: { _id: 0 } }
        );
        if (restored) {
          finalProduct = restored;
        }
      }

      const auditAction =
        data.isActive === false && existing.isActive
          ? 'product.archived'
          : data.isActive === true && !existing.isActive
            ? 'product.restored'
            : 'product.updated';

      await recordAdminAudit(
        session,
        req,
        auditAction,
        'product',
        productId,
        data as Record<string, unknown>,
        nowIso
      );

      return finalProduct;
    });

    const variants = await cols.productVariants
      .find({ productId }, { projection: { _id: 0 } })
      .toArray();

    res.json({ product: serializeProduct(updated, variants) });
  } catch (err) {
    next(err);
  }
});

router.delete('/products/:id', async (req: AuthRequest, res, next) => {
  try {
    const cols = await getCols();
    const productId = (req.params.id ?? '').trim();

    const outcome = await deleteAdminProductWithGuard(
      {
        async findProduct(id) {
          const row = await cols.products.findOne(
            { id },
            { projection: { _id: 0, id: 1, name: 1, slug: 1 } }
          );
          return row ?? null;
        },
        async deleteProductAndRecordAudit(product, nowIso) {
          await runMongoTransaction(async (session) => {
            await cols.productVariants.deleteMany({ productId: product.id }, { session });
            await cols.products.deleteOne({ id: product.id }, { session });

            await recordAdminAudit(
              session,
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
    const cols = await getCols();
    const [reviewRows, allUsers, allProducts] = await Promise.all([
      cols.reviews
        .find({}, { sort: { createdAt: -1 }, projection: { _id: 0 } })
        .toArray(),
      cols.users
        .find({}, { projection: { _id: 0, id: 1, name: 1, email: 1 } })
        .toArray(),
      cols.products
        .find({}, { projection: { _id: 0, id: 1, name: 1 } })
        .toArray(),
    ]);

    const userMap = new Map(allUsers.map((u) => [u.id, u]));
    const productMap = new Map(allProducts.map((p) => [p.id, p]));

    const hydrated = reviewRows
      .map((review) => {
        const user = userMap.get(review.userId);
        const product = productMap.get(review.productId);
        if (!user || !product) return null;
        return {
          ...serializeReview(
            review,
            { name: user.name, email: user.email },
            { includePrivateFields: true }
          ),
          productName: product.name,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    res.json({ reviews: hydrated });
  } catch (err) {
    next(err);
  }
});

export const moderateReviewSchema = z
  .object({
    status: z.enum(['Pending', 'Approved', 'Rejected']),
    moderationNote: z.string().trim().max(300).optional(),
  })
  .strict();

router.patch('/reviews/:id', async (req: AuthRequest, res, next) => {
  try {
    const cols = await getCols();
    const reviewId = (req.params.id ?? '').trim();
    if (!reviewId || reviewId.length > 128) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: 'Valid review ID is required.',
      });
      return;
    }

    const parsed = moderateReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: 'Review moderation status must be Pending, Approved, or Rejected.',
      });
      return;
    }

    const existing = await cols.reviews.findOne(
      { id: reviewId },
      { projection: { _id: 0 } }
    );
    if (!existing) {
      res.status(404).json({ code: 'REVIEW_NOT_FOUND', message: 'Review not found.' });
      return;
    }

    const nextModerationNote =
      parsed.data.moderationNote !== undefined
        ? parsed.data.moderationNote || null
        : parsed.data.status === 'Approved'
          ? null
          : existing.moderationNote;

    const nowIso = new Date().toISOString();
    const updated = await runMongoTransaction(async (session) => {
      const rev = await cols.reviews.findOneAndUpdate(
        { id: reviewId },
        {
          $set: {
            status: parsed.data.status,
            moderationNote: nextModerationNote,
            moderatedByUserId: req.auth!.user.id,
            moderatedAt: nowIso,
            updatedAt: nowIso,
          },
        },
        { session, returnDocument: 'after', projection: { _id: 0 } }
      );

      await recordAdminAudit(
        session,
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

      return rev!;
    });

    const author = await cols.users.findOne(
      { id: updated.userId },
      { projection: { _id: 0, name: 1, email: 1 } }
    );
    const { summary, productRating } = await computeLiveProductRatingSummary(updated.productId);

    res.json({
      review: serializeReview(
        updated,
        author ?? { name: 'Customer' },
        { includePrivateFields: true }
      ),
      summary,
      productRating,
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
    const cols = await getCols();
    const [variantRows, productRows, activeSettings, stockHistory] = await Promise.all([
      cols.productVariants.find({}, { projection: { _id: 0 } }).toArray(),
      cols.products.find({}, { projection: { _id: 0 } }).toArray(),
      getActiveStoreSettings(),
      listRecentStockHistory(150, cols),
    ]);

    const productById = new Map(productRows.map((p) => [p.id, p]));

    const variants: AdminInventoryVariantItem[] = variantRows
      .flatMap((v): AdminInventoryVariantItem[] => {
        const parent = productById.get(v.productId);
        if (!parent) return [];
        return [
          {
            variantId: v.id,
            productId: parent.id,
            productName: parent.name,
            shortName: parent.shortName,
            slug: parent.slug,
            category: parent.category,
            subcategory: parent.subcategory ?? undefined,
            image: parent.imageKey,
            productInStock: Boolean(parent.inStock),
            productIsActive: Boolean(parent.isActive),
            packSize: v.packSize as PackSize,
            priceRupees: paiseToRupees(v.pricePaise),
            mrpRupees: paiseToRupees(v.mrpPaise),
            stockCount: Math.max(0, v.stockCount),
            isAvailable: Boolean(v.isAvailable),
          },
        ];
      })
      .sort((a, b) => {
        const byName = a.productName.localeCompare(b.productName);
        if (byName !== 0) return byName;
        return comparePackSizes(a.packSize, b.packSize);
      });

    res.json({
      variants,
      lowStockThreshold: activeSettings.settings.lowStockThreshold,
      stockHistory,
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/inventory/threshold', async (req: AuthRequest, res, next) => {
  try {
    const schema = z.object({
      lowStockThreshold: z
        .number()
        .int('Threshold must be a whole number.')
        .min(1, 'Low stock limit must be at least 1.')
        .max(1000, 'Low stock limit must be 1000 or fewer.'),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid low stock threshold.',
      });
      return;
    }

    const cols = await getCols();
    const nowIso = new Date().toISOString();
    const nextThreshold = parsed.data.lowStockThreshold;
    const defaults = DEFAULT_STORE_SETTINGS;

    const updated = await runMongoTransaction(async (session) => {
      const existing = await cols.storeSettings.findOne(
        { id: STORE_SETTINGS_ROW_ID },
        { session, projection: { _id: 0 } }
      );
      if (!existing) {
        const inserted = {
          id: STORE_SETTINGS_ROW_ID,
          storeName: defaults.storeName,
          supportEmail: defaults.supportEmail,
          supportPhone: defaults.supportPhone,
          supportHours: defaults.supportHours,
          deliveryFeePaise: rupeesToPaise(defaults.deliveryFeeRupees),
          freeDeliveryThresholdPaise: rupeesToPaise(defaults.freeDeliveryThresholdRupees),
          handlingFeePaise: rupeesToPaise(defaults.handlingFeeRupees),
          minOrderValuePaise: rupeesToPaise(defaults.minOrderValueRupees),
          onlineReservationTtlMinutes: defaults.onlineReservationTtlMinutes,
          lowStockThreshold: nextThreshold,
          estimatedDispatchHours: defaults.estimatedDispatchHours,
          enableOnlinePayment: defaults.enableOnlinePayment,
          enableCod: false,
          isStoreOpen: defaults.isStoreOpen,
          closureNotice: defaults.closureNotice,
          legalEntityName: defaults.legalEntityName ?? '',
          businessAddress: defaults.businessAddress ?? '',
          gstin: defaults.gstin ?? '',
          fssaiLicense: defaults.fssaiLicense ?? '',
          grievanceOfficerName: defaults.grievanceOfficerName ?? '',
          grievanceOfficerEmail: defaults.grievanceOfficerEmail ?? '',
          gstEnabled: Boolean(defaults.gstEnabled),
          gstRateBps: Math.round((defaults.gstRatePercent ?? 0) * 100),
          hsnCode: defaults.hsnCode ?? '',
          pricesIncludeGst: defaults.pricesIncludeGst ?? true,
          serviceabilityMode: defaults.serviceabilityMode ?? 'all',
          serviceablePincodesText: defaults.serviceablePincodesText ?? '',
          updatedByEmail: req.auth!.user.email,
          updatedAt: nowIso,
        };
        await cols.storeSettings.insertOne(inserted, { session });
      } else {
        await cols.storeSettings.updateOne(
          { id: STORE_SETTINGS_ROW_ID },
          {
            $set: {
              lowStockThreshold: nextThreshold,
              updatedByEmail: req.auth!.user.email,
              updatedAt: nowIso,
            },
          },
          { session }
        );
      }

      await recordAdminAudit(
        session,
        req,
        'inventory.threshold_updated',
        'settings',
        STORE_SETTINGS_ROW_ID,
        { lowStockThreshold: nextThreshold },
        nowIso
      );

      return nextThreshold;
    });

    res.json({ lowStockThreshold: updated });
  } catch (err) {
    next(err);
  }
});

router.patch('/inventory/:variantId', async (req: AuthRequest, res, next) => {
  try {
    const cols = await getCols();
    const variantId = (req.params.variantId ?? '').trim();
    const parsed = adjustInventoryVariantSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid inventory update payload.',
      });
      return;
    }

    if (parsed.data.mode === 'availability' && parsed.data.isAvailable === undefined) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: 'Availability status is required.',
      });
      return;
    }

    const result = await adjustInventoryVariantWithGuard(
      {
        async getVariant(id) {
          const row = await cols.productVariants.findOne(
            { id },
            { projection: { _id: 0 } }
          );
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
          return runMongoTransaction(async (session) => {
            const minRequired = mode === 'adjust' && quantity < 0 ? Math.abs(quantity) : 0;
            const filter =
              minRequired > 0 ? { id, stockCount: { $gte: minRequired } } : { id };

            const updateDoc =
              mode === 'availability'
                ? {
                    $set: {
                      isAvailable: Boolean(nextIsAvailable),
                    },
                  }
                : mode === 'set'
                  ? {
                      $set: {
                        stockCount: quantity,
                        ...(nextIsAvailable !== undefined ? { isAvailable: nextIsAvailable } : {}),
                      },
                    }
                  : {
                      $inc: { stockCount: quantity },
                      ...(nextIsAvailable !== undefined
                        ? { $set: { isAvailable: nextIsAvailable } }
                        : {}),
                    };

            const updated = await cols.productVariants.findOneAndUpdate(
              filter,
              updateDoc,
              {
                session,
                returnDocument: 'after',
                projection: { _id: 0, stockCount: 1, isAvailable: 1, pricePaise: 1 },
              }
            );

            if (!updated) return null;

            const restockedOrEnabled =
              (mode === 'set' && quantity > 0) ||
              (mode === 'adjust' && quantity > 0) ||
              nextIsAvailable === true;

            if (
              restockedOrEnabled &&
              updated.isAvailable &&
              updated.pricePaise > 0 &&
              updated.stockCount > 0
            ) {
              await cols.products.updateOne(
                { id: productId, inStock: false },
                { $set: { inStock: true, updatedAt: nowIso } },
                { session }
              );
            }

            if (mode !== 'availability' && previousStock !== updated.stockCount) {
              const parentProduct = await cols.products.findOne(
                { id: productId },
                { session, projection: { _id: 0, name: 1, subcategory: 1 } }
              );
              const actionType =
                mode === 'set'
                  ? 'set'
                  : updated.stockCount > previousStock
                    ? 'add'
                    : 'remove';
              const defaultReason =
                actionType === 'add'
                  ? 'Stock added'
                  : actionType === 'remove'
                    ? 'Stock removed'
                    : 'Quantity updated';

              await recordStockHistoryEntry(
                session,
                {
                  productId,
                  productName: parentProduct?.name ?? productId,
                  subcategory: parentProduct?.subcategory ?? null,
                  variantId: id,
                  packSize,
                  previousStock,
                  newStock: updated.stockCount,
                  actionType,
                  reason: reason?.trim() || defaultReason,
                  actorEmail: req.auth?.user.email ?? null,
                  createdAt: nowIso,
                },
                cols
              );
            }

            await recordAdminAudit(
              session,
              req,
              mode === 'availability' ? 'inventory.availability_toggled' : 'inventory.adjusted',
              'inventory',
              id,
              {
                productId,
                packSize,
                mode,
                quantity,
                previousStock,
                newStockCount: updated.stockCount,
                isAvailable: nextIsAvailable ?? updated.isAvailable,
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

    const variantRow = (await cols.productVariants.findOne(
      { id: variantId },
      { projection: { _id: 0 } }
    ))!;
    const parent = (await cols.products.findOne(
      { id: variantRow.productId },
      { projection: { _id: 0 } }
    ))!;

    res.json({
      variant: {
        variantId: variantRow.id,
        productId: parent.id,
        productName: parent.name,
        shortName: parent.shortName,
        slug: parent.slug,
        category: parent.category,
        subcategory: parent.subcategory ?? undefined,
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
    const cols = await getCols();
    const { page, limit } = parsePaginationQuery(req.query as Record<string, unknown>, 50, 100);
    const filterParam = typeof req.query.filter === 'string' ? req.query.filter.trim() : 'All';
    const searchParam = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const baseStages: Record<string, unknown>[] = [
      {
        $match: {
          isTestOrder: { $ne: true },
          paymentMethod: 'Online Payment',
          paymentStatus: { $in: ['Paid', 'Partially Refunded', 'Refunded'] },
        },
      },
      {
        $lookup: {
          from: 'payments',
          localField: 'id',
          foreignField: 'orderId',
          as: 'payment',
        },
      },
      {
        $unwind: {
          path: '$payment',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: 'id',
          as: 'user',
        },
      },
      {
        $unwind: {
          path: '$user',
          preserveNullAndEmptyArrays: true,
        },
      },
    ];

    if (filterParam === 'Refundable') {
      baseStages.push({
        $match: {
          $expr: {
            $gt: [
              {
                $subtract: [
                  { $ifNull: ['$payment.amountPaise', '$totalPaise'] },
                  { $ifNull: ['$payment.refundedAmountPaise', 0] },
                ],
              },
              0,
            ],
          },
        },
      });
    } else if (filterParam === 'Refunded') {
      baseStages.push({
        $match: {
          $or: [
            { 'payment.refundedAmountPaise': { $gt: 0 } },
            { 'payment.refundRecords.0': { $exists: true } },
          ],
        },
      });
    } else if (filterParam === 'InFlight') {
      baseStages.push({
        $match: {
          $or: [
            { 'payment.pendingRefundId': { $exists: true, $nin: [null, ''] } },
            { 'payment.refundStatus': { $in: ['Initiated', 'Failed'] } },
            {
              'payment.refundRecords.status': { $in: ['PENDING', 'ONHOLD'] },
            },
          ],
        },
      });
    }

    if (searchParam) {
      const regex = { $regex: escapeRegexPattern(searchParam), $options: 'i' };
      baseStages.push({
        $match: {
          $or: [
            { id: regex },
            { 'user.name': regex },
            { 'user.email': regex },
            { 'payment.cashfreeOrderId': regex },
            { 'payment.cashfreePaymentId': regex },
            { 'payment.razorpayPaymentId': regex },
            { 'payment.lastRefundId': regex },
            { 'payment.pendingRefundId': regex },
            { 'payment.refundRecords.refundId': regex },
            { 'payment.refundRecords.arn': regex },
          ],
        },
      });
    }

    const countResult = await cols.orders
      .aggregate<{ count: number }>([...baseStages, { $count: 'count' }])
      .toArray();
    const totalCount = Math.max(0, Number(countResult[0]?.count || 0));
    const pagination = buildPaginationMeta(page, limit, totalCount);
    const effectiveOffset = (pagination.page - 1) * pagination.limit;

    if (totalCount === 0) {
      res.json({ refunds: [], pagination });
      return;
    }

    const pageRows = await cols.orders
      .aggregate<
        OrderDoc & {
          payment?: PaymentDoc;
          user?: { name?: string; email?: string; phone?: string };
        }
      >([
        ...baseStages,
        { $sort: { createdAt: -1 } },
        { $skip: effectiveOffset },
        { $limit: pagination.limit },
        { $project: { _id: 0, 'user._id': 0, 'payment._id': 0 } },
      ])
      .toArray();

    const pageOrderIds = pageRows.map((row) => row.id);
    const [pageItems, pageAuditRows] = await Promise.all([
      cols.orderItems
        .find({ orderId: { $in: pageOrderIds } }, { projection: { _id: 0 } })
        .toArray(),
      cols.adminAuditLogs
        .find(
          { targetType: 'order', targetId: { $in: pageOrderIds } },
          { sort: { createdAt: -1 }, projection: { _id: 0 } }
        )
        .toArray(),
    ]);

    const itemsByOrder = new Map<string, OrderItemDoc[]>();
    for (const item of pageItems) {
      const list = itemsByOrder.get(item.orderId) ?? [];
      list.push(item);
      itemsByOrder.set(item.orderId, list);
    }
    const paymentByOrder = new Map<string, PaymentDoc>();
    const userById = new Map<string, { name: string; email: string; phone: string }>();
    for (const row of pageRows) {
      if (row.payment) paymentByOrder.set(row.id, row.payment);
      if (row.user?.email) {
        userById.set(row.userId, {
          name: row.user.name ?? '',
          email: row.user.email,
          phone: row.user.phone ?? '',
        });
      }
    }

    res.json({
      refunds: buildRefundOrderSummaries({
        orders: pageRows,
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
    const cols = await getCols();
    const { page, limit } = parsePaginationQuery(req.query as Record<string, unknown>, 50, 100);
    const filterParam = typeof req.query.filter === 'string' ? req.query.filter.trim() : 'All';
    const searchParam = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const userMatch: Record<string, unknown> = {};
    if (filterParam === 'CustomersOnly') {
      userMatch.role = 'customer';
    } else if (filterParam === 'Admins') {
      userMatch.role = 'admin';
    }
    if (searchParam) {
      const regex = { $regex: escapeRegexPattern(searchParam), $options: 'i' };
      userMatch.$or = [
        { name: regex },
        { email: regex },
        { phone: regex },
        { id: regex },
      ];
    }

    const baseStages: Record<string, unknown>[] = [];
    if (Object.keys(userMatch).length > 0) {
      baseStages.push({ $match: userMatch });
    }

    baseStages.push(
      {
        $lookup: {
          from: 'orders',
          let: { uid: '$id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$userId', '$$uid'] },
                status: { $nin: ['Awaiting Payment', 'Payment Failed'] },
                $or: [
                  { isTestOrder: true },
                  { paymentMethod: 'Cash on Delivery' },
                  { paymentStatus: { $in: ['Paid', 'Partially Refunded', 'Refunded'] } },
                ],
              },
            },
            {
              $lookup: {
                from: 'payments',
                localField: 'id',
                foreignField: 'orderId',
                as: 'pay',
              },
            },
            {
              $addFields: {
                refundedPaiseRaw: {
                  $ifNull: [{ $first: '$pay.refundedAmountPaise' }, 0],
                },
              },
            },
          ],
          as: 'userOrders',
        },
      },
      {
        $addFields: {
          orderCount: { $size: '$userOrders' },
          paidOrderCount: {
            $size: {
              $filter: {
                input: '$userOrders',
                as: 'o',
                cond: {
                  $and: [
                    { $ne: ['$$o.isTestOrder', true] },
                    { $ne: ['$$o.paymentStatus', 'NOT CHARGED'] },
                    { $in: ['$$o.paymentStatus', ['Paid', 'Partially Refunded']] },
                  ],
                },
              },
            },
          },
          totalPaidSpendPaise: {
            $reduce: {
              input: '$userOrders',
              initialValue: 0,
              in: {
                $add: [
                  '$$value',
                  {
                    $cond: [
                      {
                        $and: [
                          { $ne: ['$$this.isTestOrder', true] },
                          { $ne: ['$$this.paymentStatus', 'NOT CHARGED'] },
                          { $in: ['$$this.paymentStatus', ['Paid', 'Partially Refunded']] },
                        ],
                      },
                      {
                        $max: [
                          0,
                          {
                            $subtract: [
                              '$$this.totalPaise',
                              {
                                $min: [
                                  '$$this.totalPaise',
                                  { $max: [0, '$$this.refundedPaiseRaw'] },
                                ],
                              },
                            ],
                          },
                        ],
                      },
                      0,
                    ],
                  },
                ],
              },
            },
          },
          totalRefundedPaise: {
            $reduce: {
              input: '$userOrders',
              initialValue: 0,
              in: {
                $add: [
                  '$$value',
                  {
                    $cond: [
                      {
                        $and: [
                          { $ne: ['$$this.isTestOrder', true] },
                          { $ne: ['$$this.paymentStatus', 'NOT CHARGED'] },
                          {
                            $in: [
                              '$$this.paymentStatus',
                              ['Paid', 'Partially Refunded', 'Refunded'],
                            ],
                          },
                        ],
                      },
                      {
                        $min: [
                          '$$this.totalPaise',
                          { $max: [0, '$$this.refundedPaiseRaw'] },
                        ],
                      },
                      0,
                    ],
                  },
                ],
              },
            },
          },
          lastOrderAt: { $max: '$userOrders.createdAt' },
        },
      }
    );

    if (filterParam === 'PaidOrders') {
      baseStages.push({ $match: { paidOrderCount: { $gt: 0 } } });
    } else if (filterParam === 'NoOrders') {
      baseStages.push({ $match: { orderCount: 0 } });
    }

    const countResult = await cols.users
      .aggregate<{ count: number }>([...baseStages, { $count: 'count' }])
      .toArray();
    const totalCount = Math.max(0, Number(countResult[0]?.count || 0));
    const pagination = buildPaginationMeta(page, limit, totalCount);
    const effectiveOffset = (pagination.page - 1) * pagination.limit;

    if (totalCount === 0) {
      res.json({ customers: [], pagination });
      return;
    }

    const rows = await cols.users
      .aggregate<{
        id: string;
        name: string;
        email: string;
        phone: string;
        role: string;
        providersJson: string;
        createdAt: string;
        orderCount: number;
        paidOrderCount: number;
        totalPaidSpendPaise: number;
        totalRefundedPaise: number;
        lastOrderAt?: string | null;
      }>([
        ...baseStages,
        { $sort: { createdAt: -1 } },
        { $skip: effectiveOffset },
        { $limit: pagination.limit },
        {
          $project: {
            _id: 0,
            id: 1,
            name: 1,
            email: 1,
            phone: 1,
            role: 1,
            providersJson: 1,
            createdAt: 1,
            orderCount: 1,
            paidOrderCount: 1,
            totalPaidSpendPaise: 1,
            totalRefundedPaise: 1,
            lastOrderAt: 1,
          },
        },
      ])
      .toArray();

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

router.get('/repeat-customers', async (req, res, next) => {
  try {
    const cols = await getCols();
    const { page, limit } = parsePaginationQuery(req.query as Record<string, unknown>, 50, 100);
    const minOrdersRaw = Number(req.query.minOrders);
    const minOrders = minOrdersRaw === 1 ? 1 : 2;
    const search =
      typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';

    const data = await fetchRepeatCustomersRanked(cols, {
      minOrders,
      search,
      page,
      limit,
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.get('/customers/:id', async (req, res, next) => {
  try {
    const cols = await getCols();
    const customerId = (req.params.id ?? '').trim();
    const userRow = await cols.users.findOne(
      { id: customerId },
      {
        projection: {
          _id: 0,
          id: 1,
          name: 1,
          email: 1,
          phone: 1,
          role: 1,
          providersJson: 1,
          createdAt: 1,
        },
      }
    );

    if (!userRow) {
      res.status(404).json({ code: 'CUSTOMER_NOT_FOUND', message: 'Customer not found.' });
      return;
    }

    const userOrders = await cols.orders
      .find(
        {
          userId: customerId,
          status: { $nin: ['Awaiting Payment', 'Payment Failed'] },
          $or: [
            { isTestOrder: true },
            { paymentMethod: 'Cash on Delivery' },
            { paymentStatus: { $in: ['Paid', 'Partially Refunded', 'Refunded'] } },
          ],
        },
        { sort: { createdAt: -1 }, projection: { _id: 0 } }
      )
      .toArray();

    const orderIds = userOrders.map((o) => o.id);
    const [userItems, userPayments] =
      orderIds.length > 0
        ? await Promise.all([
            cols.orderItems
              .find({ orderId: { $in: orderIds } }, { projection: { _id: 0 } })
              .toArray(),
            cols.payments
              .find({ orderId: { $in: orderIds } }, { projection: { _id: 0 } })
              .toArray(),
          ])
        : [[], []];

    const itemsByOrder = new Map<string, OrderItemDoc[]>();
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
    const cols = await getCols();
    const rows = await cols.adminAuditLogs
      .find({}, { sort: { createdAt: -1 }, limit: 300, projection: { _id: 0 } })
      .toArray();

    res.json({
      auditLogs: rows.map(parseAuditLogRow),
    });
  } catch (err) {
    next(err);
  }
});

const auditLogIdParamSchema = z.string().trim().min(1).max(160);

router.delete('/audit-logs', requireRecentAdminAuth, async (_req: AuthRequest, res, next) => {
  try {
    const cols = await getCols();
    const result = await cols.adminAuditLogs.deleteMany({});
    res.json({
      deletedCount: result.deletedCount ?? 0,
    });
  } catch (err) {
    next(err);
  }
});

router.delete('/audit-logs/:id', requireRecentAdminAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsedId = auditLogIdParamSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: 'Invalid audit log ID.',
      });
      return;
    }

    const cols = await getCols();
    const result = await cols.adminAuditLogs.deleteOne({ id: parsedId.data });
    if (!result.deletedCount) {
      res.status(404).json({
        code: 'AUDIT_LOG_NOT_FOUND',
        message: 'Audit log entry not found.',
      });
      return;
    }

    res.json({
      deleted: true,
      id: parsedId.data,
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
    const cf = getCashfreeServerConfig();
    res.json({
      settings: active.settings,
      cashfreeConfigured: cf.liveConfigured,
      cashfreeEnvironment: cf.environment,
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

    const cols = await getCols();
    const d = parsed.data;
    const nowIso = new Date().toISOString();
    const gstRateBps = Math.round((d.gstRatePercent ?? 0) * 100);

    const updatedRow = await runMongoTransaction(async (session) => {
      const settingsFields = {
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
      };

      const row = await cols.storeSettings.findOneAndUpdate(
        { id: STORE_SETTINGS_ROW_ID },
        {
          $setOnInsert: { id: STORE_SETTINGS_ROW_ID },
          $set: settingsFields,
        },
        { upsert: true, session, returnDocument: 'after', projection: { _id: 0 } }
      );

      await recordAdminAudit(
        session,
        req,
        'settings.updated',
        'settings',
        STORE_SETTINGS_ROW_ID,
        d as unknown as Record<string, unknown>,
        nowIso
      );

      return row!;
    });

    const cf = getCashfreeServerConfig();
    res.json({
      settings: serializeStoreSettingsRow(updatedRow).settings,
      cashfreeConfigured: cf.liveConfigured,
      cashfreeEnvironment: cf.environment,
    });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Admin System Health, Data Retention & Backup Verification
// ---------------------------------------------------------------------------

router.use(
  '/system-health',
  createSystemHealthRouter({
    recordAudit: (req, action, targetType, targetId, details, createdAt) =>
      recordAdminAudit(undefined, req, action, targetType, targetId, details, createdAt),
  })
);

export default router;
