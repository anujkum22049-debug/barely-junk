import crypto from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { ClientSession } from 'mongodb';
import { z } from 'zod';
import { calculateOrderGstBreakdown, checkPincodeServiceability, type GstMode } from '../../../shared/commerceRules.ts';
import { formatOrderDate } from '../../../shared/orderStatus.ts';
import {
  canTransitionPaymentStatus,
  isVerifiedCapturedOnlinePayment,
  normalizeRefundLedgerStatus,
  paiseToRupees,
  reconcilePaymentRefundLedger,
  rupeesToPaise,
  upsertRefundLedgerEntry,
} from '../../../shared/paymentMath.ts';
import type {
  GatewayLifecycleStatus,
  OrderStockShortageItem,
  PackSize,
  PaymentStatus,
  RefundLedgerEntry,
} from '../../../shared/types.ts';
import type { MongoCollections, PaymentDoc } from '../db/collections.ts';
import { getCols, runMongoTransaction } from '../db/mongodb.ts';
import {
  cashfreeApiRequest,
  fetchCashfreeRefundStatus,
  getCashfreeServerConfig,
  isProductionEnv,
  verifyCashfreeWebhookSignature,
} from '../services/config.ts';
import {
  buildOrderCancelledEmail,
  buildOrderConfirmedEmail,
  buildRefundUpdateEmail,
  dispatchIdempotentTransactionalEmail,
  resolveEmailPublicBaseUrl,
  resolveRefundEmailNotification,
  shouldSendOrderConfirmedEmail,
} from '../services/emailService.ts';
import {
  cancelPendingDispatchEmails,
  createMongoScheduledDispatchEmailStore,
} from '../services/emailNotifications.ts';
import {
  acquireOrderOperationLock,
  createDbRateLimitMiddleware,
  releaseOrderOperationLock,
} from '../services/dbRateLimitAndLocks.ts';
import { logError, logSecurityEvent, logWarn } from '../services/logger.ts';
import { type AuthRequest, requireAuth } from '../middleware/auth.ts';
import { serializeOrder } from '../services/serializers.ts';
import { recordVerifiedOrderCompletedEvent } from '../services/analytics.ts';
import { recordStockHistoryEntry } from '../services/stockHistory.ts';
import {
  getActiveStoreSettings,
  serializeStoreSettingsRow,
  type StoreSettingsRecord,
} from '../services/storeSettings.ts';
import {
  cancelAdminOrderWithGuard,
  InvalidOrderCancelError,
  OrderNotFoundError,
} from './adminRoutes.ts';

export interface OrderRouterDeps {
  getCols?: () => Promise<MongoCollections>;
  runMongoTransaction?: typeof runMongoTransaction;
  requireAuthMiddleware?: RequestHandler;
  rateLimitMiddleware?: RequestHandler;
  getActiveStoreSettingsFn?: typeof getActiveStoreSettings;
  isProductionFn?: () => boolean;
}

export const ONLINE_CHECKOUT_RESERVATION_TTL_MS = 15 * 60 * 1000;
export const EXPIRY_SWEEP_COOLDOWN_MS = 30 * 1000;
export const CASHFREE_MIN_ORDER_EXPIRY_MS = 16 * 60 * 1000;
export const CASHFREE_MAX_ORDER_EXPIRY_MS = 29 * 24 * 60 * 60 * 1000;

export function resolveCashfreeOrderExpiryIso(
  reservationExpiresAtIso: string,
  referenceNowMs: number = Date.now()
): string {
  const minMs = referenceNowMs + CASHFREE_MIN_ORDER_EXPIRY_MS;
  const maxMs = referenceNowMs + CASHFREE_MAX_ORDER_EXPIRY_MS;
  const requestedMs = Date.parse(reservationExpiresAtIso);
  const boundedMs = Number.isFinite(requestedMs)
    ? Math.min(maxMs, Math.max(minMs, requestedMs))
    : minMs;
  return new Date(boundedMs).toISOString();
}

const checkoutLimiter = createDbRateLimitMiddleware({
  prefix: 'checkout_create_order',
  windowMs: 15 * 60 * 1000,
  max: 30,
  code: 'RATE_LIMITED',
  message: 'Too many checkout requests. Please wait a moment before retrying.',
  keyGenerator: (req) => (req as AuthRequest).auth?.user.id || req.ip || 'unknown',
});

const paymentVerifyLimiter = createDbRateLimitMiddleware({
  prefix: 'payment_verify',
  windowMs: 15 * 60 * 1000,
  max: 30,
  code: 'RATE_LIMITED',
  message: 'Too many payment verification attempts. Please wait before retrying.',
  keyGenerator: (req) => (req as AuthRequest).auth?.user.id || req.ip || 'unknown',
});

const addressSnapshotSchema = z.object({
  id: z.string().trim().min(1).max(128).optional().default('checkout'),
  fullName: z.string().trim().min(2, 'Recipient name is required.').max(100),
  phone: z
    .string()
    .trim()
    .refine(
      (val) => val.replace(/\D/g, '').length >= 10,
      'Valid 10-digit delivery mobile number is required.'
    ),
  pincode: z.string().trim().regex(/^\d{6}$/, 'Valid 6-digit pincode is required.'),
  houseBuilding: z.string().trim().min(1).max(160),
  streetArea: z.string().trim().min(2).max(200),
  landmark: z.string().trim().max(160).optional(),
  city: z.string().trim().min(2).max(100),
  state: z.string().trim().min(2).max(100),
  label: z.enum(['Home', 'Work', 'Other']).default('Home'),
});

const checkoutItemSchema = z.object({
  productId: z.string().trim().min(1).max(128),
  packSize: z.string().trim().min(1).max(32),
  quantity: z.number().int().min(1).max(25),
});

const createCheckoutOrderSchema = z.object({
  items: z.array(checkoutItemSchema).min(1, 'Cart cannot be empty.').max(50),
  addressId: z.string().trim().max(128).optional(),
  address: addressSnapshotSchema,
  idempotencyKey: z.string().trim().min(8).max(128),
  currency: z.literal('INR').optional().default('INR'),
  analyticsVisitorId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{12,64}$/)
    .optional(),
});

class CheckoutValidationError extends Error {}
class ExpiryClaimAbortError extends Error {}

async function generateUniqueOrderId(
  session?: ClientSession,
  colsOverride?: MongoCollections
): Promise<string> {
  const cols = colsOverride ?? (await getCols());
  const year = new Date().getFullYear();
  for (let i = 0; i < 8; i++) {
    const candidate = `BJ-${year}-${crypto.randomInt(1000, 9999)}`;
    const existing = await cols.orders.findOne(
      { id: candidate },
      { session, projection: { _id: 0, id: 1 } }
    );
    if (!existing) return candidate;
  }
  return `BJ-${year}-${Date.now().toString().slice(-6)}`;
}

interface PricedCartLine {
  productId: string;
  variantId: string;
  name: string;
  subcategory: string | null;
  image: string;
  packSize: PackSize;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
  previousStock?: number;
  newStock?: number;
}

export function computeOrderPricingBreakdown(
  subtotalPaise: number,
  settingsRecord: StoreSettingsRecord = serializeStoreSettingsRow(null)
): {
  subtotalPaise: number;
  taxPaise: number;
  gstRateBps: number;
  hsnCode: string;
  gstMode: GstMode;
  deliveryFeePaise: number;
  handlingFeePaise: number;
  totalPaise: number;
} {
  if (
    settingsRecord.minOrderValuePaise > 0 &&
    subtotalPaise < settingsRecord.minOrderValuePaise
  ) {
    throw new CheckoutValidationError(
      `Minimum order subtotal is ₹${settingsRecord.settings.minOrderValueRupees}. Please add ₹${Math.ceil((settingsRecord.minOrderValuePaise - subtotalPaise) / 100)} more to checkout.`
    );
  }

  const deliveryFeePaise =
    subtotalPaise >= settingsRecord.freeDeliveryThresholdPaise
      ? 0
      : settingsRecord.deliveryFeePaise;
  const handlingFeePaise = settingsRecord.handlingFeePaise;
  const gst = calculateOrderGstBreakdown({
    subtotalPaise,
    gstEnabled: settingsRecord.gstEnabled,
    gstRateBps: settingsRecord.gstRateBps,
    pricesIncludeGst: settingsRecord.pricesIncludeGst,
  });
  const totalPaise =
    subtotalPaise +
    (gst.gstMode === 'exclusive' ? gst.taxPaise : 0) +
    deliveryFeePaise +
    handlingFeePaise;

  return {
    subtotalPaise,
    taxPaise: gst.taxPaise,
    gstRateBps: gst.gstRateBps,
    hsnCode: gst.gstMode === 'disabled' ? '' : settingsRecord.hsnCode,
    gstMode: gst.gstMode,
    deliveryFeePaise,
    handlingFeePaise,
    totalPaise,
  };
}

async function priceAndReserveCartItems(
  session: ClientSession | undefined,
  items: Array<z.infer<typeof checkoutItemSchema>>,
  options: { reserveStock: boolean; settingsRecord?: StoreSettingsRecord },
  colsOverride?: MongoCollections
): Promise<{
  lines: PricedCartLine[];
  subtotalPaise: number;
  taxPaise: number;
  gstRateBps: number;
  hsnCode: string;
  gstMode: GstMode;
  deliveryFeePaise: number;
  handlingFeePaise: number;
  totalPaise: number;
}> {
  const cols = colsOverride ?? (await getCols());
  const merged = new Map<string, z.infer<typeof checkoutItemSchema>>();
  for (const item of items) {
    const key = `${item.productId}::${item.packSize}`;
    const existing = merged.get(key);
    if (existing) {
      existing.quantity = Math.min(25, existing.quantity + item.quantity);
    } else {
      merged.set(key, { ...item });
    }
  }

  const lines: PricedCartLine[] = [];
  let subtotalPaise = 0;

  for (const item of merged.values()) {
    const productRow = await cols.products.findOne(
      { id: item.productId },
      { session, projection: { _id: 0 } }
    );

    if (!productRow || !productRow.isActive || !productRow.inStock) {
      throw new CheckoutValidationError(
        `Product "${item.productId}" is currently unavailable or out of stock.`
      );
    }

    const variantRow = await cols.productVariants.findOne(
      { productId: item.productId, packSize: item.packSize },
      { session, projection: { _id: 0 } }
    );

    if (!variantRow || !variantRow.isAvailable || variantRow.pricePaise <= 0) {
      throw new CheckoutValidationError(
        `Pack size ${item.packSize} for ${productRow.name} is unavailable.`
      );
    }

    let reservedPrevStock: number | undefined;
    let reservedNextStock: number | undefined;

    if (options.reserveStock) {
      const decremented = await cols.productVariants.findOneAndUpdate(
        { id: variantRow.id, stockCount: { $gte: item.quantity } },
        { $inc: { stockCount: -item.quantity } },
        {
          session,
          returnDocument: 'after',
          projection: { _id: 0, stockCount: 1 },
        }
      );

      if (!decremented) {
        const freshVariant = await cols.productVariants.findOne(
          { id: variantRow.id },
          { session, projection: { _id: 0, stockCount: 1 } }
        );
        throw new CheckoutValidationError(
          `Only ${freshVariant?.stockCount ?? 0} packs of ${productRow.shortName} (${item.packSize}) remain in stock.`
        );
      }
      reservedNextStock = Math.max(0, decremented.stockCount);
      reservedPrevStock = reservedNextStock + item.quantity;
    } else if (variantRow.stockCount < item.quantity) {
      throw new CheckoutValidationError(
        `Only ${variantRow.stockCount} packs of ${productRow.shortName} (${item.packSize}) remain in stock.`
      );
    }

    const lineTotalPaise = variantRow.pricePaise * item.quantity;
    subtotalPaise += lineTotalPaise;

    lines.push({
      productId: productRow.id,
      variantId: variantRow.id,
      name: productRow.name,
      subcategory: productRow.subcategory ?? null,
      image: productRow.imageKey,
      packSize: item.packSize,
      quantity: item.quantity,
      unitPricePaise: variantRow.pricePaise,
      lineTotalPaise,
      previousStock: reservedPrevStock,
      newStock: reservedNextStock,
    });
  }

  const breakdown = computeOrderPricingBreakdown(
    subtotalPaise,
    options.settingsRecord ?? serializeStoreSettingsRow(null)
  );

  return {
    lines,
    ...breakdown,
  };
}

async function restoreOrderItemsStock(
  session: ClientSession | undefined,
  orderId: string,
  reason = 'Order payment failed or expired'
): Promise<void> {
  const cols = await getCols();
  const itemsToRestore = await cols.orderItems
    .find({ orderId }, { session, projection: { _id: 0 } })
    .toArray();

  const productSubById = new Map<string, string | null>();

  for (const item of itemsToRestore) {
    if (item.variantId && item.quantity > 0) {
      const updated = await cols.productVariants.findOneAndUpdate(
        { id: item.variantId },
        { $inc: { stockCount: item.quantity } },
        { session, returnDocument: 'after', projection: { _id: 0, stockCount: 1 } }
      );
      if (updated) {
        let sub = productSubById.get(item.productId);
        if (sub === undefined) {
          const prod = await cols.products.findOne(
            { id: item.productId },
            { session, projection: { _id: 0, subcategory: 1 } }
          );
          sub = prod?.subcategory ?? null;
          productSubById.set(item.productId, sub);
        }
        const nextStock = Math.max(0, updated.stockCount);
        await recordStockHistoryEntry(
          session,
          {
            productId: item.productId,
            productName: item.productNameSnapshot,
            subcategory: sub,
            variantId: item.variantId,
            packSize: item.packSize,
            previousStock: Math.max(0, nextStock - item.quantity),
            newStock: nextStock,
            actionType: 'order_restored',
            reason,
            orderId,
          },
          cols
        );
      }
    }
  }
}

/**
 * Re-allocates stock for a late-captured payment whose reservation had previously been released.
 * Never allows variant stock to drop below zero; records remaining shortage for admin resolution.
 */
async function reallocateInventoryForLateCapture(
  session: ClientSession | undefined,
  orderId: string,
  nowIso: string
): Promise<void> {
  const cols = await getCols();
  const items = await cols.orderItems
    .find({ orderId }, { session, projection: { _id: 0 } })
    .toArray();

  const shortages: OrderStockShortageItem[] = [];

  for (const item of items) {
    let remainingToReserve = item.quantity;
    let totalReserved = 0;

    if (item.variantId) {
      for (let attempt = 0; attempt < 2 && remainingToReserve > 0; attempt++) {
        const variant = await cols.productVariants.findOne(
          { id: item.variantId },
          { session, projection: { _id: 0, stockCount: 1 } }
        );

        const available = Math.max(0, variant?.stockCount ?? 0);
        const take = Math.min(available, remainingToReserve);
        if (take <= 0) break;

        const claimed = await cols.productVariants.findOneAndUpdate(
          { id: item.variantId, stockCount: { $gte: take } },
          { $inc: { stockCount: -take } },
          {
            session,
            returnDocument: 'after',
            projection: { _id: 0, stockCount: 1 },
          }
        );

        if (claimed) {
          totalReserved += take;
          remainingToReserve -= take;
          const prod = await cols.products.findOne(
            { id: item.productId },
            { session, projection: { _id: 0, subcategory: 1 } }
          );
          const nextStock = Math.max(0, claimed.stockCount);
          await recordStockHistoryEntry(
            session,
            {
              productId: item.productId,
              productName: item.productNameSnapshot,
              subcategory: prod?.subcategory ?? null,
              variantId: item.variantId,
              packSize: item.packSize,
              previousStock: nextStock + take,
              newStock: nextStock,
              actionType: 'order_deducted',
              reason: `Late payment capture stock allocation (${orderId})`,
              orderId,
              createdAt: nowIso,
            },
            cols
          );
          break;
        }
      }
    }

    if (remainingToReserve > 0) {
      shortages.push({
        productId: item.productId,
        variantId: item.variantId,
        name: item.productNameSnapshot,
        packSize: item.packSize as PackSize,
        requestedQty: item.quantity,
        reservedQty: totalReserved,
        shortageQty: remainingToReserve,
      });
    }
  }

  const freshOrderRow = await cols.orders.findOne(
    { id: orderId },
    { session, projection: { _id: 0, status: 1, placedAt: 1 } }
  );
  const shouldMarkPlaced =
    freshOrderRow?.status === 'Awaiting Payment' ||
    freshOrderRow?.status === 'Payment Failed';

  await cols.orders.updateOne(
    { id: orderId },
    {
      $set: {
        ...(shouldMarkPlaced
          ? { status: 'Order Placed', placedAt: formatOrderDate(new Date()) }
          : {}),
        paymentStatus: 'Paid',
        inventoryStatus: shortages.length > 0 ? 'shortage' : 'reserved',
        stockShortageJson: shortages.length > 0 ? JSON.stringify(shortages) : null,
        reservationExpiresAt: null,
        updatedAt: nowIso,
      },
    },
    { session }
  );
}

export async function compensateFailedGatewayOrderCreation(
  orderId: string,
  paymentId: string,
  colsOverride?: MongoCollections,
  execTxOverride?: typeof runMongoTransaction
): Promise<void> {
  const cols = colsOverride ?? (await getCols());
  const execTx = execTxOverride ?? runMongoTransaction;
  const nowIso = new Date().toISOString();

  await execTx(
    async (session) => {
    const claimedOrder = await cols.orders.findOneAndUpdate(
      { id: orderId, paymentStatus: 'Pending', inventoryStatus: 'reserved' },
      {
        $set: {
          status: 'Payment Failed',
          paymentStatus: 'Failed',
          inventoryStatus: 'released',
          updatedAt: nowIso,
        },
      },
      { session, returnDocument: 'after', projection: { _id: 0, id: 1 } }
    );

    if (!claimedOrder) return;

    const itemsToRestore = await cols.orderItems
      .find({ orderId }, { session, projection: { _id: 0, variantId: 1, quantity: 1 } })
      .toArray();

    for (const item of itemsToRestore) {
      if (item.variantId && item.quantity > 0) {
        await cols.productVariants.updateOne(
          { id: item.variantId },
          { $inc: { stockCount: item.quantity } },
          { session }
        );
      }
    }

    await Promise.all([
      cols.stockHistory.deleteMany({ orderId }, { session }),
      cols.orderItems.deleteMany({ orderId }, { session }),
      cols.payments.deleteOne({ id: paymentId, orderId }, { session }),
      cols.orders.deleteOne({ id: orderId }, { session }),
    ]);
  },
    { requireTransaction: true }
  );
}

// ---------------------------------------------------------------------------
// P1 Abandoned Online Checkout Expiry Sweep (Mongo-Atomic & Multi-Instance Safe)
// ---------------------------------------------------------------------------

export interface ExpiredOnlineOrderCandidate {
  orderId: string;
  userId: string;
  paymentStatus: string;
  inventoryStatus: string;
  reservationExpiresAt: string | null;
}

export interface OnlineCheckoutExpiryStore {
  findExpiredCandidates(nowIso: string): Promise<ExpiredOnlineOrderCandidate[]>;
  expireOrderTransaction(orderId: string, nowIso: string): Promise<boolean>;
}

export function createMongoExpiryStore(): OnlineCheckoutExpiryStore {
  return {
    async findExpiredCandidates(nowIso) {
      const cols = await getCols();
      const rows = await cols.orders
        .find(
          {
            paymentMethod: 'Online Payment',
            paymentStatus: 'Pending',
            inventoryStatus: 'reserved',
            reservationExpiresAt: { $ne: null, $lte: nowIso },
          },
          {
            limit: 100,
            projection: {
              _id: 0,
              id: 1,
              userId: 1,
              paymentStatus: 1,
              inventoryStatus: 1,
              reservationExpiresAt: 1,
            },
          }
        )
        .toArray();

      return rows.map((r) => ({
        orderId: r.id,
        userId: r.userId,
        paymentStatus: r.paymentStatus,
        inventoryStatus: r.inventoryStatus,
        reservationExpiresAt: r.reservationExpiresAt,
      }));
    },

    async expireOrderTransaction(orderId, nowIso) {
      const cols = await getCols();
      try {
        return await runMongoTransaction(async (session) => {
          // 1. Protect settled/captured/refunded/pending-bank gateway states atomically
          const claimedPayment = await cols.payments.findOneAndUpdate(
            {
              orderId,
              paymentStatus: 'Pending',
              $or: [
                { gatewayStatus: null },
                { gatewayStatus: 'created' },
                { gatewayStatus: 'ACTIVE' },
              ],
            },
            {
              $set: {
                gatewayStatus: 'failed',
                paymentStatus: 'Failed',
                updatedAt: nowIso,
              },
            },
            { session, returnDocument: 'after', projection: { _id: 0, id: 1 } }
          );

          if (!claimedPayment) {
            return false;
          }

          // 2. Claim the single inventory release on orders atomically
          const claimedOrder = await cols.orders.findOneAndUpdate(
            {
              id: orderId,
              paymentMethod: 'Online Payment',
              paymentStatus: 'Pending',
              inventoryStatus: 'reserved',
              reservationExpiresAt: { $ne: null, $lte: nowIso },
            },
            {
              $set: {
                paymentStatus: 'Failed',
                inventoryStatus: 'released',
                updatedAt: nowIso,
              },
            },
            { session, returnDocument: 'after', projection: { _id: 0, id: 1, status: 1 } }
          );

          if (!claimedOrder) {
            throw new ExpiryClaimAbortError();
          }

          if (claimedOrder.status === 'Awaiting Payment') {
            await cols.orders.updateOne(
              { id: orderId, status: 'Awaiting Payment' },
              { $set: { status: 'Payment Failed', updatedAt: nowIso } },
              { session }
            );
          }

          // 3. Restore stock ONLY after both atomic claims succeed
          await restoreOrderItemsStock(session, orderId, 'Online checkout reservation expired');
          return true;
        },
        { requireTransaction: true }
      );
      } catch (err) {
        if (err instanceof ExpiryClaimAbortError) {
          return false;
        }
        throw err;
      }
    },
  };
}

export async function releaseExpiredOnlineCheckouts(
  store: OnlineCheckoutExpiryStore = createMongoExpiryStore(),
  nowMs: number = Date.now()
): Promise<{ checked: number; released: number; errors: number }> {
  const nowIso = new Date(nowMs).toISOString();
  const candidates = await store.findExpiredCandidates(nowIso);

  let released = 0;
  let errors = 0;

  for (const candidate of candidates) {
    try {
      const didRelease = await store.expireOrderTransaction(candidate.orderId, nowIso);
      if (didRelease) {
        released += 1;
      }
    } catch (err) {
      errors += 1;
      logError('expiry_sweep.release_failed', err, {
        orderId: candidate.orderId,
      });
    }
  }

  return {
    checked: candidates.length,
    released,
    errors,
  };
}

let activeExpirySweepPromise: Promise<{
  checked: number;
  released: number;
  errors: number;
}> | null = null;
let lastExpirySweepCompletedAt = 0;

export async function runOnlineCheckoutExpirySweepNow(): Promise<{
  checked: number;
  released: number;
  errors: number;
}> {
  if (activeExpirySweepPromise) {
    return activeExpirySweepPromise;
  }

  const sweepPromise = (async () => {
    try {
      const result = await releaseExpiredOnlineCheckouts();
      lastExpirySweepCompletedAt = Date.now();
      return result;
    } finally {
      activeExpirySweepPromise = null;
    }
  })();

  activeExpirySweepPromise = sweepPromise;
  return sweepPromise;
}

export async function runThrottledOnlineCheckoutExpirySweep(): Promise<void> {
  if (
    Date.now() - lastExpirySweepCompletedAt < EXPIRY_SWEEP_COOLDOWN_MS &&
    !activeExpirySweepPromise
  ) {
    return;
  }
  try {
    await runOnlineCheckoutExpirySweepNow();
  } catch (err) {
    logWarn('expiry_sweep.pre_checkout_failed', {
      message: err instanceof Error ? err.message : 'Sweep failed',
    });
  }
}

export async function waitForActiveOnlineCheckoutExpirySweep(
  timeoutMs = 5000
): Promise<void> {
  if (!activeExpirySweepPromise) return;
  await Promise.race([
    activeExpirySweepPromise.catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}

async function hydrateSerializedOrder(
  orderId: string,
  session?: ClientSession,
  colsOverride?: MongoCollections
) {
  const cols = colsOverride ?? (await getCols());
  const orderRow = await cols.orders.findOne(
    { id: orderId },
    { session, projection: { _id: 0 } }
  );
  if (!orderRow) return null;

  const [itemRows, paymentRow, ownerRow] = await Promise.all([
    cols.orderItems.find({ orderId }, { session, projection: { _id: 0 } }).toArray(),
    cols.payments.findOne({ orderId }, { session, projection: { _id: 0 } }),
    cols.users.findOne(
      { id: orderRow.userId },
      { session, projection: { _id: 0, name: 1, email: 1, phone: 1 } }
    ),
  ]);

  return serializeOrder(orderRow, itemRows, paymentRow ?? null, ownerRow ?? null);
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
}

export function resolveCheckoutOrigin(req: Request): string {
  const isProd = isProductionEnv();
  const configured = (process.env.APP_URL ?? '').trim().replace(/\/+$/, '');
  if (configured) {
    try {
      const parsed = new URL(configured);
      const allowHttp = !isProd && isLoopbackHostname(parsed.hostname);
      const proto = parsed.protocol === 'http:' && !allowHttp ? 'https:' : parsed.protocol;
      return `${proto}//${parsed.host}`;
    } catch {
      // Fall back to sanitized request host
    }
  }

  const rawHost = String(req.get('host') || '').trim();
  let cleanHost = 'barelyjunk.tech';
  let hostname = 'barelyjunk.tech';
  if (rawHost && !/[\s\\/@?#]/.test(rawHost)) {
    try {
      const parsedHost = new URL(`https://${rawHost}`);
      cleanHost = parsedHost.host;
      hostname = parsedHost.hostname;
    } catch {
      cleanHost = 'barelyjunk.tech';
      hostname = 'barelyjunk.tech';
    }
  }

  const allowHttp = !isProd && isLoopbackHostname(hostname) && req.protocol === 'http';
  return `${allowHttp ? 'http' : 'https'}://${cleanHost}`;
}

export function createOrderRouter(deps: OrderRouterDeps = {}): Router {
  const router = Router();
  const resolveCols = deps.getCols ?? getCols;
  const execTransaction = deps.runMongoTransaction ?? runMongoTransaction;
  const authGuard = deps.requireAuthMiddleware ?? requireAuth;
  const resolveStoreSettings = deps.getActiveStoreSettingsFn ?? getActiveStoreSettings;
  const checkIsProduction = deps.isProductionFn ?? isProductionEnv;
  const orderCheckoutLimiter = deps.rateLimitMiddleware ?? checkoutLimiter;

// ---------------------------------------------------------------------------
// Authenticated Customer Order Reads (Strictly Owner-Scoped)
// ---------------------------------------------------------------------------

router.get('/orders', authGuard, async (req: AuthRequest, res, next) => {
  try {
    const cols = await resolveCols();
    const userId = req.auth!.user.id;
    const orderRows = await cols.orders
      .find(
        {
          userId,
          isTestOrder: { $ne: true },
          paymentStatus: {
            $in: ['Paid', 'Partially Refunded', 'Refunded'],
          },
        },
        { sort: { createdAt: -1 }, projection: { _id: 0 } }
      )
      .toArray();

    if (orderRows.length === 0) {
      res.json({ orders: [] });
      return;
    }

    const orderIds = orderRows.map((o) => o.id);
    const [allItems, allPayments] = await Promise.all([
      cols.orderItems
        .find({ orderId: { $in: orderIds } }, { projection: { _id: 0 } })
        .toArray(),
      cols.payments
        .find({ orderId: { $in: orderIds } }, { projection: { _id: 0 } })
        .toArray(),
    ]);

    const itemsByOrder = new Map<string, typeof allItems>();
    for (const item of allItems) {
      const list = itemsByOrder.get(item.orderId) ?? [];
      list.push(item);
      itemsByOrder.set(item.orderId, list);
    }

    const paymentByOrder = new Map<string, PaymentDoc>();
    for (const pay of allPayments) {
      paymentByOrder.set(pay.orderId, pay);
    }

    const ownerInfo = {
      name: req.auth!.user.name,
      email: req.auth!.user.email,
      phone: req.auth!.user.phone,
    };

    res.json({
      orders: orderRows.map((o) =>
        serializeOrder(
          o,
          itemsByOrder.get(o.id) ?? [],
          paymentByOrder.get(o.id) ?? null,
          ownerInfo
        )
      ),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/orders/:id', authGuard, async (req: AuthRequest, res, next) => {
  try {
    const cols = await resolveCols();
    const orderId = (req.params.id ?? '').trim();
    const orderRow = await cols.orders.findOne(
      { id: orderId },
      { projection: { _id: 0 } }
    );

    if (
      !orderRow ||
      (orderRow.userId !== req.auth!.user.id && req.auth!.user.role !== 'admin') ||
      (req.auth!.user.role !== 'admin' &&
        orderRow.paymentMethod === 'Online Payment' &&
        (orderRow.paymentStatus === 'Pending' || orderRow.paymentStatus === 'Failed'))
    ) {
      res.status(404).json({ code: 'ORDER_NOT_FOUND', message: 'Order not found.' });
      return;
    }

    res.json({ order: await hydrateSerializedOrder(orderRow.id, undefined, cols) });
  } catch (err) {
    next(err);
  }
});

const customerCancelOrderSchema = z.object({
  reason: z.string().trim().min(3).max(300).optional(),
});

router.post('/orders/:id/cancel', authGuard, async (req: AuthRequest, res, next) => {
  const orderId = (req.params.id ?? '').trim();
  const lock = deps.getCols
    ? { acquired: true, ownerId: 'test-lock' }
    : await acquireOrderOperationLock(orderId, 60_000);
  if (!lock.acquired) {
    res.status(409).json({
      code: 'ORDER_OPERATION_IN_PROGRESS',
      message: 'Another operation is currently in progress for this order. Please retry shortly.',
    });
    return;
  }

  try {
    const parsed = customerCancelOrderSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message:
          parsed.error.issues[0]?.message || 'Cancellation reason must be 3–300 characters.',
      });
      return;
    }

    const cols = await resolveCols();
    const userId = req.auth!.user.id;
    const existingOrder = await cols.orders.findOne(
      { id: orderId },
      { projection: { _id: 0 } }
    );

    if (
      !existingOrder ||
      existingOrder.userId !== userId ||
      (existingOrder.paymentMethod === 'Online Payment' &&
        (existingOrder.paymentStatus === 'Pending' ||
          existingOrder.paymentStatus === 'Failed'))
    ) {
      res.status(404).json({ code: 'ORDER_NOT_FOUND', message: 'Order not found.' });
      return;
    }

    const reason =
      parsed.data.reason?.trim() || 'Cancelled by customer before dispatch';
    const cfConfig = getCashfreeServerConfig();

    const outcome = await cancelAdminOrderWithGuard(
      {
        async getOrder(id) {
          const row = await cols.orders.findOne(
            { id, userId },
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
                isTestPayment: 1,
                amountPaise: 1,
                refundedAmountPaise: 1,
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
            refundId:
              cfStatus.refund_id ||
              (cfStatus.cf_refund_id ? String(cfStatus.cf_refund_id) : undefined),
            cfRefundId: cfStatus.cf_refund_id,
            refundStatus: cfStatus.refund_status,
            refundAmount: cfStatus.refund_amount,
            refundArn: cfStatus.refund_arn,
          };
        },
        async issueGatewayRefund({
          cashfreeOrderId,
          amountPaise,
          reason: refundReason,
          refundId: claimedRefundId,
        }) {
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
              refund_note: refundReason || 'Customer self-cancellation refund',
            },
          });
          return {
            refundId: cfRefund.refund_id || String(cfRefund.cf_refund_id || refundId),
            cfRefundId: cfRefund.cf_refund_id,
            refundStatus: cfRefund.refund_status,
            refundArn: cfRefund.refund_arn,
          };
        },
        async applyCancellationTx({ orderId: targetOrderId, reason: cancelReason, nowIso, refund }) {
          return execTransaction(
            async (session) => {
            const claimedOrder = await cols.orders.findOneAndUpdate(
              {
                id: targetOrderId,
                userId,
                status: { $in: ['Order Placed', 'Processing'] },
              },
              {
                $set: {
                  status: 'Cancelled',
                  cancelledAt: nowIso,
                  cancellationReason: cancelReason,
                  reservationExpiresAt: null,
                  updatedAt: nowIso,
                  ...(refund ? { paymentStatus: refund.paymentStatus } : {}),
                },
              },
              { session, returnDocument: 'after', projection: { _id: 0 } }
            );

            if (!claimedOrder) {
              throw new InvalidOrderCancelError(
                'CANCELLATION_NOT_ALLOWED',
                'Order can no longer be cancelled online.'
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
                throw new InvalidOrderCancelError(
                  'CONCURRENT_REFUND_CONFLICT',
                  'Payment state changed concurrently. Please refresh and try again.'
                );
              }

              await cols.webhookEvents.updateOne(
                { eventId: `refund_applied:${refund.refundId}` },
                {
                  $setOnInsert: {
                    id: `wh_${crypto.randomUUID()}`,
                    eventId: `refund_applied:${refund.refundId}`,
                    eventName: 'refund.customer_cancel_initiated',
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
                          reason: `Customer cancelled order (${targetOrderId})`,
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

            return { restoredUnits, inventoryTransition };
          },
          { requireTransaction: true }
        );
        },
      },
      {
        orderId,
        reason,
        refundRemaining: true,
        liveGatewayConfigured: cfConfig.liveConfigured,
        isProduction: checkIsProduction(),
        allowedStatuses: ['Order Placed', 'Processing'],
        refundSource: 'customer_cancel',
        actorEmail: req.auth?.user.email ?? null,
      }
    );

    const hydrated = (await hydrateSerializedOrder(orderId, undefined, cols))!;

    await cancelPendingDispatchEmails(
      createMongoScheduledDispatchEmailStore(),
      orderId
    ).catch(() => {});

    if (hydrated.customerEmail && !hydrated.isTestOrder) {
      const matchedRefundEntry = outcome.refundId
        ? hydrated.payment?.refundRecords?.find((r) => r.refundId === outcome.refundId)
        : undefined;
      void getActiveStoreSettings()
        .then((active) =>
          dispatchIdempotentTransactionalEmail({
            dedupKey: `email:order_cancelled:${hydrated.id}`,
            eventName: 'email.order_cancelled',
            to: hydrated.customerEmail,
            content: buildOrderCancelledEmail({
              order: hydrated,
              reason,
              refundId: outcome.refundId,
              refundAmountRupees:
                outcome.refundId && hydrated.payment
                  ? (() => {
                      const paise =
                        matchedRefundEntry?.amountPaise ?? hydrated.payment.refundedAmount ?? 0;
                      return paise > 0 ? paiseToRupees(paise) : undefined;
                    })()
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
      order: hydrated,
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
    next(err);
  } finally {
    if (!deps.getCols) {
      await releaseOrderOperationLock(orderId, lock.ownerId);
    }
  }
});

// ---------------------------------------------------------------------------
// Cash on Delivery Discontinued (Prepaid Online Orders Only)
// ---------------------------------------------------------------------------

router.post('/orders', authGuard, (_req: AuthRequest, res) => {
  res.status(410).json({
    code: 'COD_DISCONTINUED',
    message:
      'Cash on Delivery has been discontinued. Barely Junk accepts verified online prepaid orders only.',
  });
});

// ---------------------------------------------------------------------------
// Cashfree Production Checkout: Reserve Stock First, Create Order Session, Verify
// ---------------------------------------------------------------------------

interface CashfreeOrderApiResponse {
  cf_order_id?: string | number;
  order_id?: string;
  order_amount?: number;
  order_currency?: string;
  order_status?: string;
  payment_session_id?: string;
}

interface CashfreePaymentEntry {
  cf_payment_id?: string | number;
  order_id?: string;
  payment_amount?: number;
  payment_currency?: string;
  payment_status?: string;
  payment_group?: string;
  payment_time?: string;
}


function formatCashfreePhone(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length >= 10) return digits.slice(-10);
  return '9999999999';
}

function formatCashfreeCustomerId(userId: string): string {
  const cleaned = userId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  return cleaned || 'cust_barelyjunk';
}

router.post(
  '/payments/create-order',
  authGuard,
  orderCheckoutLimiter,
  async (req: AuthRequest, res, next) => {
    try {
      if (
        typeof req.body === 'object' &&
        req.body !== null &&
        (req.body as Record<string, unknown>).paymentMethod === 'Cash on Delivery'
      ) {
        res.status(410).json({
          code: 'COD_DISCONTINUED',
          message:
            'Cash on Delivery has been discontinued. Barely Junk accepts online prepaid orders only.',
        });
        return;
      }

      const parsed = createCheckoutOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid checkout payload.',
        });
        return;
      }

      const cfConfig = getCashfreeServerConfig();
      if (!cfConfig.liveConfigured) {
        res.status(503).json({
          code: 'CASHFREE_NOT_CONFIGURED',
          message: cfConfig.sandboxRejected
            ? 'Cashfree Sandbox mode is disabled; configure Cashfree Production credentials only.'
            : 'Online payment gateway (Cashfree Production) is not configured on the server yet.',
        });
        return;
      }

      await runThrottledOnlineCheckoutExpirySweep();

      const cols = await resolveCols();
      const userId = req.auth!.user.id;
      const { idempotencyKey, address, items, analyticsVisitorId } = parsed.data;
      const now = new Date();
      const nowIso = now.toISOString();

      const existingOrder = await cols.orders.findOne(
        { userId, idempotencyKey },
        { projection: { _id: 0 } }
      );

      if (existingOrder) {
        const existingPayment = await cols.payments.findOne(
          { orderId: existingOrder.id },
          { projection: { _id: 0 } }
        );

        if (
          existingOrder.paymentStatus === 'Paid' ||
          existingOrder.paymentStatus === 'Partially Refunded' ||
          existingOrder.paymentStatus === 'Refunded'
        ) {
          res.status(409).json({
            code: 'ORDER_ALREADY_PAID',
            message: 'This checkout session has already been paid.',
          });
          return;
        }

        if (
          existingOrder.paymentStatus === 'Failed' ||
          existingOrder.inventoryStatus === 'released'
        ) {
          res.status(409).json({
            code: 'PAYMENT_SESSION_EXPIRED',
            message: 'Previous payment attempt expired or failed. Retrying with a fresh session.',
          });
          return;
        }

        if (
          existingOrder.reservationExpiresAt &&
          existingOrder.reservationExpiresAt <= nowIso &&
          (!existingPayment?.gatewayStatus ||
            existingPayment.gatewayStatus === 'created' ||
            existingPayment.gatewayStatus === 'ACTIVE')
        ) {
          await createMongoExpiryStore().expireOrderTransaction(existingOrder.id, nowIso);
          res.status(409).json({
            code: 'PAYMENT_SESSION_EXPIRED',
            message: 'Payment reservation expired. Please retry checkout.',
          });
          return;
        }

        if (existingPayment?.cashfreeOrderId) {
          const cfExisting = await cashfreeApiRequest<CashfreeOrderApiResponse>(
            `/orders/${encodeURIComponent(existingPayment.cashfreeOrderId)}`
          );
          const cfStatus = (cfExisting.order_status ?? '').trim().toUpperCase();
          if (cfStatus === 'PAID') {
            res.status(409).json({
              code: 'ORDER_ALREADY_PAID',
              message: 'This payment was already completed. Refreshing order status.',
            });
            return;
          }
          if (cfStatus === 'EXPIRED' || cfStatus === 'TERMINATED') {
            await createMongoExpiryStore().expireOrderTransaction(existingOrder.id, nowIso);
            res.status(409).json({
              code: 'PAYMENT_SESSION_EXPIRED',
              message: 'Previous Cashfree payment session expired. Starting a fresh session.',
            });
            return;
          }
          if (cfExisting.payment_session_id) {
            res.json({
              orderId: existingOrder.id,
              paymentId: existingPayment.id,
              cashfreeOrderId: existingPayment.cashfreeOrderId,
              cfOrderId: existingPayment.cfOrderId ?? String(cfExisting.cf_order_id ?? ''),
              paymentSessionId: cfExisting.payment_session_id,
              amount: existingPayment.amountPaise,
              currency: 'INR',
              environment: 'production',
              reservationExpiresAt: existingOrder.reservationExpiresAt ?? undefined,
            });
            return;
          }
        }

        res.status(409).json({
          code: 'PAYMENT_ORDER_IN_PROGRESS',
          message: 'Payment session is currently initializing. Please retry in a moment.',
        });
        return;
      }

      const activeSettings = await resolveStoreSettings();
      if (!activeSettings.settings.isStoreOpen) {
        res.status(503).json({
          code: 'STORE_PAUSED',
          message: activeSettings.settings.closureNotice,
        });
        return;
      }
      if (!activeSettings.settings.enableOnlinePayment) {
        res.status(400).json({
          code: 'PAYMENT_METHOD_DISABLED',
          message: 'Online payments are currently disabled in store settings.',
        });
        return;
      }

      const pincodeCheck = checkPincodeServiceability(address.pincode, {
        mode: activeSettings.serviceabilityMode,
        pincodesText: activeSettings.serviceablePincodesText,
      });
      if (!pincodeCheck.serviceable) {
        res.status(400).json({
          code: 'PINCODE_NOT_SERVICEABLE',
          message:
            pincodeCheck.reason ||
            `Delivery is currently unavailable for pincode ${address.pincode}.`,
        });
        return;
      }

      const reservationTtlMs =
        Math.max(5, activeSettings.settings.onlineReservationTtlMinutes) * 60 * 1000;
      const reservationExpiresAt = new Date(
        now.getTime() + reservationTtlMs
      ).toISOString();

      // Step 1: Reserve inventory atomically in MongoDB FIRST (zero external I/O inside tx)
      const reserved = await execTransaction(async (session) => {
        const raceOrder = await cols.orders.findOne(
          { userId, idempotencyKey },
          { session, projection: { _id: 0 } }
        );

        if (raceOrder) {
          const racePay = await cols.payments.findOne(
            { orderId: raceOrder.id },
            { session, projection: { _id: 0 } }
          );
          return {
            reused: true as const,
            order: raceOrder,
            payment: racePay ?? null,
          };
        }

        const pricing = await priceAndReserveCartItems(
          session,
          items,
          {
            reserveStock: true,
            settingsRecord: activeSettings,
          },
          cols
        );
        const orderId = await generateUniqueOrderId(session, cols);
        const paymentId = `pay_${crypto.randomUUID()}`;

        await cols.orders.insertOne(
          {
            id: orderId,
            userId,
            idempotencyKey,
            status: 'Awaiting Payment',
            inventoryStatus: 'reserved',
            reservationExpiresAt,
            stockShortageJson: null,
            paymentMethod: 'Online Payment',
            paymentStatus: 'Pending',
            subtotalPaise: pricing.subtotalPaise,
            taxPaise: pricing.taxPaise,
            gstRateBps: pricing.gstRateBps,
            hsnCode: pricing.hsnCode,
            gstMode: pricing.gstMode,
            deliveryFeePaise: pricing.deliveryFeePaise,
            handlingFeePaise: pricing.handlingFeePaise,
            totalPaise: pricing.totalPaise,
            currency: 'INR',
            shippingAddressJson: JSON.stringify(address),
            trackingCourier: null,
            trackingNumber: null,
            trackingUrl: null,
            dispatchedAt: null,
            placedAt: formatOrderDate(now),
            completedAt: null,
            cancelledAt: null,
            cancellationReason: null,
            analyticsVisitorId: analyticsVisitorId ?? null,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          { session }
        );

        if (pricing.lines.length > 0) {
          await cols.orderItems.insertMany(
            pricing.lines.map((line) => ({
              id: `oi_${crypto.randomUUID()}`,
              orderId,
              productId: line.productId,
              variantId: line.variantId,
              productNameSnapshot: line.name,
              productImageSnapshot: line.image,
              packSize: line.packSize,
              quantity: line.quantity,
              unitPricePaise: line.unitPricePaise,
              lineTotalPaise: line.lineTotalPaise,
            })),
            { session }
          );

          for (const line of pricing.lines) {
            if (line.previousStock !== undefined && line.newStock !== undefined) {
              await recordStockHistoryEntry(
                session,
                {
                  productId: line.productId,
                  productName: line.name,
                  subcategory: line.subcategory,
                  variantId: line.variantId,
                  packSize: line.packSize,
                  previousStock: line.previousStock,
                  newStock: line.newStock,
                  actionType: 'order_deducted',
                  reason: `Order checkout (${orderId})`,
                  actorEmail: req.auth?.user.email ?? null,
                  orderId,
                  createdAt: nowIso,
                },
                cols
              );
            }
          }
        }

        await cols.payments.insertOne(
          {
            id: paymentId,
            orderId,
            paymentGateway: 'cashfree',
            cashfreeOrderId: null,
            cfOrderId: null,
            cashfreePaymentId: null,
            paymentMethod: 'Online Payment',
            paymentChannel: null,
            gatewayStatus: 'created',
            paymentStatus: 'Pending',
            refundStatus: 'None',
            refundType: 'None',
            refundedAmountPaise: 0,
            lastRefundId: null,
            lastWebhookEventId: null,
            lastEventCreatedAt: null,
            verifiedAt: null,
            amountPaise: pricing.totalPaise,
            currency: 'INR',
            createdAt: nowIso,
            updatedAt: nowIso,
          },
          { session }
        );

        return {
          reused: false as const,
          orderId,
          paymentId,
          amountPaise: pricing.totalPaise,
        };
      },
      { requireTransaction: true }
    );

      if (reserved.reused) {
        if (
          reserved.order.paymentStatus === 'Paid' ||
          reserved.order.paymentStatus === 'Partially Refunded' ||
          reserved.order.paymentStatus === 'Refunded'
        ) {
          res.status(409).json({
            code: 'ORDER_ALREADY_PAID',
            message: 'This checkout session has already been paid.',
          });
          return;
        }
        if (
          reserved.order.paymentStatus === 'Failed' ||
          reserved.order.inventoryStatus === 'released'
        ) {
          res.status(409).json({
            code: 'PAYMENT_SESSION_EXPIRED',
            message: 'Previous payment attempt expired or failed. Retrying with a fresh session.',
          });
          return;
        }
        if (reserved.payment?.cashfreeOrderId) {
          const cfExisting = await cashfreeApiRequest<CashfreeOrderApiResponse>(
            `/orders/${encodeURIComponent(reserved.payment.cashfreeOrderId)}`
          );
          if (cfExisting.payment_session_id) {
            res.json({
              orderId: reserved.order.id,
              paymentId: reserved.payment.id,
              cashfreeOrderId: reserved.payment.cashfreeOrderId,
              cfOrderId:
                reserved.payment.cfOrderId ?? String(cfExisting.cf_order_id ?? ''),
              paymentSessionId: cfExisting.payment_session_id,
              amount: reserved.payment.amountPaise,
              currency: 'INR',
              environment: 'production',
              reservationExpiresAt: reserved.order.reservationExpiresAt ?? undefined,
            });
            return;
          }
        }
        res.status(409).json({
          code: 'PAYMENT_ORDER_IN_PROGRESS',
          message: 'Payment session is currently initializing. Please retry shortly.',
        });
        return;
      }

      // Step 2: Create Cashfree Production Order outside DB tx; compensate if gateway fails
      const returnOrigin = resolveCheckoutOrigin(req);
      let cashfreeOrderId: string;
      let cfOrderId: string;
      let paymentSessionId: string;

      try {
        const customerEmail = req.auth!.user.email?.trim();
        const cfOrder = await cashfreeApiRequest<CashfreeOrderApiResponse>('/orders', {
          method: 'POST',
          idempotencyKey: reserved.orderId,
          body: {
            order_id: reserved.orderId,
            order_amount: paiseToRupees(reserved.amountPaise),
            order_currency: 'INR',
            customer_details: {
              customer_id: formatCashfreeCustomerId(userId),
              customer_name: address.fullName.trim() || 'Barely Junk Customer',
              ...(customerEmail ? { customer_email: customerEmail } : {}),
              customer_phone: formatCashfreePhone(address.phone),
            },
            order_meta: {
              return_url: `${returnOrigin}/checkout?cf_order_id={order_id}`,
              ...(returnOrigin.startsWith('https://')
                ? { notify_url: `${returnOrigin}/api/webhooks/cashfree` }
                : {}),
            },
            order_expiry_time: resolveCashfreeOrderExpiryIso(reservationExpiresAt),
            order_note: `Barely Junk Order ${reserved.orderId}`,
          },
        });

        cashfreeOrderId = (cfOrder.order_id || reserved.orderId).trim();
        cfOrderId = String(cfOrder.cf_order_id ?? '').trim();
        paymentSessionId = (cfOrder.payment_session_id ?? '').trim();
        if (!paymentSessionId) {
          throw new Error('Cashfree did not return a payment session ID.');
        }

        await cols.payments.updateOne(
          { id: reserved.paymentId },
          {
            $set: {
              paymentGateway: 'cashfree',
              cashfreeOrderId,
              cfOrderId: cfOrderId || null,
              gatewayStatus: 'ACTIVE',
              updatedAt: new Date().toISOString(),
            },
          }
        );
      } catch (cfErr) {
        try {
          await compensateFailedGatewayOrderCreation(
            reserved.orderId,
            reserved.paymentId,
            cols,
            execTransaction
          );
        } catch (compErr) {
          logError('checkout.gateway_compensation_failed', compErr, {
            orderId: reserved.orderId,
            paymentId: reserved.paymentId,
          });
        }
        res.status(502).json({
          code: 'CASHFREE_ORDER_FAILED',
          message:
            cfErr instanceof Error
              ? cfErr.message
              : 'Unable to initialize Cashfree payment order.',
        });
        return;
      }

      res.status(201).json({
        orderId: reserved.orderId,
        paymentId: reserved.paymentId,
        cashfreeOrderId,
        cfOrderId,
        paymentSessionId,
        amount: reserved.amountPaise,
        currency: 'INR',
        environment: 'production',
        reservationExpiresAt,
      });
    } catch (err) {
      if (err instanceof CheckoutValidationError) {
        res.status(400).json({
          code: 'PAYMENT_ORDER_ERROR',
          message: err.message,
        });
        return;
      }
      next(err);
    }
  }
);

const verifyPaymentSchema = z.object({
  orderId: z.string().trim().min(1).max(128).optional(),
  paymentId: z.string().trim().min(1).max(128).optional(),
  cashfreeOrderId: z.string().trim().min(1).max(128),
});

router.post(
  '/payments/verify',
  authGuard,
  paymentVerifyLimiter,
  async (req: AuthRequest, res, next) => {
    try {
      const parsed = verifyPaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: 'Missing required Cashfree order verification parameters.',
        });
        return;
      }

      const cols = await resolveCols();
      const { orderId: requestedOrderId, paymentId: requestedPaymentId, cashfreeOrderId } =
        parsed.data;

      const paymentRow = requestedPaymentId
        ? await cols.payments.findOne(
            { id: requestedPaymentId },
            { projection: { _id: 0 } }
          )
        : await cols.payments.findOne(
            { cashfreeOrderId },
            { projection: { _id: 0 } }
          );

      if (
        !paymentRow ||
        paymentRow.cashfreeOrderId !== cashfreeOrderId ||
        (requestedOrderId && paymentRow.orderId !== requestedOrderId)
      ) {
        logSecurityEvent('security.payment_verify_mismatch', req, {
          orderId: requestedOrderId,
          paymentId: requestedPaymentId,
          cashfreeOrderId,
        });
        res.status(400).json({
          code: 'PAYMENT_MISMATCH',
          message: 'Cashfree order mismatch.',
        });
        return;
      }

      const orderId = paymentRow.orderId;
      const paymentId = paymentRow.id;

      const orderRow = await cols.orders.findOne(
        { id: orderId },
        { projection: { _id: 0 } }
      );
      if (!orderRow || orderRow.userId !== req.auth!.user.id) {
        res.status(404).json({ code: 'ORDER_NOT_FOUND', message: 'Order not found.' });
        return;
      }

      const cfConfig = getCashfreeServerConfig();

      if (
        paymentRow.paymentStatus === 'Paid' &&
        (paymentRow.gatewayStatus === 'SUCCESS' || paymentRow.gatewayStatus === 'PAID') &&
        paymentRow.cashfreePaymentId
      ) {
        const existingOrder = (await hydrateSerializedOrder(orderId, undefined, cols))!;
        res.json({
          verified: true,
          captured: true,
          gatewayStatus: paymentRow.gatewayStatus,
          paymentStatus: 'Paid',
          order: existingOrder,
          payment: existingOrder.payment,
        });
        return;
      }

      if (!cfConfig.liveConfigured) {
        res.status(503).json({
          code: 'CASHFREE_NOT_CONFIGURED',
          message: 'Cashfree Production credentials are required to verify payments.',
        });
        return;
      }

      let gatewayStatus: GatewayLifecycleStatus = 'ACTIVE';
      let channel: string | undefined;
      let cashfreePaymentId: string | null = paymentRow.cashfreePaymentId ?? null;
      let cfOrderStatus = 'ACTIVE';

      try {
        const [cfOrder, cfPayments] = await Promise.all([
          cashfreeApiRequest<CashfreeOrderApiResponse>(
            `/orders/${encodeURIComponent(cashfreeOrderId)}`
          ),
          cashfreeApiRequest<CashfreePaymentEntry[]>(
            `/orders/${encodeURIComponent(cashfreeOrderId)}/payments`
          ),
        ]);

        const orderCurrency = (cfOrder.order_currency ?? '').trim().toUpperCase();
        const orderAmountPaise =
          typeof cfOrder.order_amount === 'number'
            ? rupeesToPaise(cfOrder.order_amount)
            : 0;

        if (
          cfOrder.order_id !== cashfreeOrderId ||
          orderCurrency !== 'INR' ||
          orderAmountPaise !== paymentRow.amountPaise
        ) {
          logSecurityEvent('security.payment_amount_or_order_mismatch', req, {
            orderId,
            paymentId,
            expectedAmountPaise: paymentRow.amountPaise,
            gatewayAmountPaise: orderAmountPaise,
            gatewayCurrency: orderCurrency,
          });
          res.status(400).json({
            code: 'AMOUNT_OR_ORDER_MISMATCH',
            message: 'Payment amount, currency, or order ID does not match order total.',
          });
          return;
        }

        cfOrderStatus = (cfOrder.order_status ?? 'ACTIVE').trim().toUpperCase();
        const paymentList = Array.isArray(cfPayments) ? cfPayments : [];

        const successPayment = paymentList.find(
          (entry) => (entry.payment_status ?? '').trim().toUpperCase() === 'SUCCESS'
        );

        if (successPayment) {
          const entryCurrency = (successPayment.payment_currency ?? 'INR')
            .trim()
            .toUpperCase();
          const entryAmountPaise =
            typeof successPayment.payment_amount === 'number'
              ? rupeesToPaise(successPayment.payment_amount)
              : orderAmountPaise;
          if (entryCurrency !== 'INR' || entryAmountPaise !== paymentRow.amountPaise) {
            logSecurityEvent('security.payment_amount_or_order_mismatch', req, {
              orderId,
              paymentId,
              expectedAmountPaise: paymentRow.amountPaise,
              gatewayAmountPaise: entryAmountPaise,
              gatewayCurrency: entryCurrency,
            });
            res.status(400).json({
              code: 'AMOUNT_OR_ORDER_MISMATCH',
              message: 'Captured payment amount or currency does not match order total.',
            });
            return;
          }

          if (!successPayment.cf_payment_id) {
            res.status(502).json({
              code: 'CASHFREE_VERIFY_INCOMPLETE',
              message: 'Cashfree did not return a payment reference ID.',
            });
            return;
          }

          cashfreePaymentId = String(successPayment.cf_payment_id);
          gatewayStatus = 'SUCCESS';
          channel = successPayment.payment_group;
        } else {
          const pendingPayment = paymentList.find(
            (entry) => (entry.payment_status ?? '').trim().toUpperCase() === 'PENDING'
          );
          if (pendingPayment) {
            cashfreePaymentId = pendingPayment.cf_payment_id
              ? String(pendingPayment.cf_payment_id)
              : cashfreePaymentId;
            gatewayStatus = 'PENDING';
            channel = pendingPayment.payment_group;
          } else if (paymentList.length > 0) {
            const latest = paymentList[paymentList.length - 1];
            const rawStatus = (latest?.payment_status ?? 'FAILED').trim().toUpperCase();
            cashfreePaymentId = latest?.cf_payment_id
              ? String(latest.cf_payment_id)
              : cashfreePaymentId;
            channel = latest?.payment_group;
            gatewayStatus =
              rawStatus === 'USER_DROPPED'
                ? 'USER_DROPPED'
                : rawStatus === 'CANCELLED'
                  ? 'CANCELLED'
                  : 'FAILED';
          } else if (cfOrderStatus === 'EXPIRED' || cfOrderStatus === 'TERMINATED') {
            gatewayStatus = 'CANCELLED';
          } else {
            gatewayStatus = 'ACTIVE';
          }
        }
      } catch (err) {
        res.status(502).json({
          code: 'CASHFREE_FETCH_FAILED',
          message:
            err instanceof Error
              ? err.message
              : 'Unable to verify payment status with Cashfree.',
        });
        return;
      }

      const nextPaymentStatus: PaymentStatus =
        gatewayStatus === 'SUCCESS'
          ? 'Paid'
          : gatewayStatus === 'FAILED' ||
              gatewayStatus === 'USER_DROPPED' ||
              gatewayStatus === 'CANCELLED'
            ? 'Failed'
            : 'Pending';

      const nowIso = new Date().toISOString();
      const txOutcome = await execTransaction(async (session) => {
        const freshOrder = await cols.orders.findOne(
          { id: orderId },
          { session, projection: { _id: 0 } }
        );
        const freshPayment = await cols.payments.findOne(
          { id: paymentId },
          { session, projection: { _id: 0 } }
        );

        if (!freshOrder || !freshPayment) {
          return { transitionAllowed: false as const };
        }

        if (
          !canTransitionPaymentStatus(
            freshPayment.paymentStatus as PaymentStatus,
            nextPaymentStatus
          )
        ) {
          return { transitionAllowed: false as const };
        }

        await cols.payments.updateOne(
          { id: paymentId },
          {
            $set: {
              paymentGateway: 'cashfree',
              cashfreePaymentId,
              gatewayStatus,
              paymentStatus: nextPaymentStatus,
              paymentChannel: channel ?? freshPayment.paymentChannel,
              verifiedAt:
                nextPaymentStatus === 'Paid' ? freshPayment.verifiedAt ?? nowIso : null,
              updatedAt: nowIso,
            },
          },
          { session }
        );

        if (nextPaymentStatus === 'Paid') {
          if (freshOrder.inventoryStatus === 'released') {
            await reallocateInventoryForLateCapture(session, orderId, nowIso);
          } else {
            const shouldMarkPlaced =
              freshOrder.status === 'Awaiting Payment' ||
              freshOrder.status === 'Payment Failed';
            await cols.orders.updateOne(
              { id: orderId },
              {
                $set: {
                  ...(shouldMarkPlaced
                    ? { status: 'Order Placed', placedAt: formatOrderDate(new Date()) }
                    : {}),
                  paymentStatus: 'Paid',
                  reservationExpiresAt: null,
                  updatedAt: nowIso,
                },
              },
              { session }
            );
          }
        } else if (nextPaymentStatus === 'Failed') {
          const nextOrderStatus =
            freshOrder.status === 'Awaiting Payment' ? 'Payment Failed' : freshOrder.status;
          const releasedClaim = await cols.orders.findOneAndUpdate(
            { id: orderId, inventoryStatus: 'reserved' },
            {
              $set: {
                status: nextOrderStatus,
                paymentStatus: 'Failed',
                inventoryStatus: 'released',
                updatedAt: nowIso,
              },
            },
            { session, returnDocument: 'after', projection: { _id: 0, id: 1 } }
          );

          if (releasedClaim) {
            await restoreOrderItemsStock(
              session,
              orderId,
              `Payment ${gatewayStatus.toLowerCase()} (${orderId})`
            );
          } else {
            await cols.orders.updateOne(
              { id: orderId },
              { $set: { status: nextOrderStatus, paymentStatus: 'Failed', updatedAt: nowIso } },
              { session }
            );
          }
        } else {
          await cols.orders.updateOne(
            { id: orderId },
            { $set: { paymentStatus: nextPaymentStatus, updatedAt: nowIso } },
            { session }
          );
        }

        return { transitionAllowed: true as const };
      },
      { requireTransaction: true }
    );

      const updatedOrder = (await hydrateSerializedOrder(orderId, undefined, cols))!;
      if (!txOutcome.transitionAllowed) {
        const isCapturedNow =
          updatedOrder.paymentStatus === 'Paid' &&
          isVerifiedCapturedOnlinePayment({
            verified: true,
            captured: true,
            gatewayStatus: updatedOrder.payment?.gatewayStatus,
            paymentStatus: updatedOrder.paymentStatus ?? 'Pending',
            payment: updatedOrder.payment,
          });
        res.json({
          verified: isCapturedNow,
          captured: isCapturedNow,
          gatewayStatus: updatedOrder.payment?.gatewayStatus,
          paymentStatus: updatedOrder.paymentStatus ?? 'Pending',
          order: updatedOrder,
          payment: updatedOrder.payment,
        });
        return;
      }

      const captured = gatewayStatus === 'SUCCESS' && nextPaymentStatus === 'Paid';

      if (captured) {
        try {
          const rawOrderRow = await cols.orders.findOne(
            { id: updatedOrder.id },
            { projection: { _id: 0, userId: 1, analyticsVisitorId: 1, isTestOrder: 1, createdAt: 1 } }
          );
          if (rawOrderRow && !rawOrderRow.isTestOrder) {
            await recordVerifiedOrderCompletedEvent(cols, {
              orderId: updatedOrder.id,
              userId: rawOrderRow.userId,
              analyticsVisitorId: rawOrderRow.analyticsVisitorId ?? null,
              isTestOrder: Boolean(rawOrderRow.isTestOrder),
              occurredAtIso: updatedOrder.payment?.verifiedAt ?? rawOrderRow.createdAt,
            });
          }
        } catch (analyticsErr) {
          logWarn('analytics.order_completed_record_failed', {
            orderId: updatedOrder.id,
            message: analyticsErr instanceof Error ? analyticsErr.message : 'Analytics warning',
          });
        }
      }

      if (captured && shouldSendOrderConfirmedEmail(updatedOrder)) {
        void getActiveStoreSettings()
          .then((active) =>
            dispatchIdempotentTransactionalEmail({
              dedupKey: `email:order_confirmed:${updatedOrder.id}`,
              eventName: 'email.order_confirmed',
              to: updatedOrder.customerEmail,
              content: buildOrderConfirmedEmail({
                order: updatedOrder,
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
        verified: true,
        captured,
        gatewayStatus,
        paymentStatus: nextPaymentStatus,
        order: updatedOrder,
        payment: updatedOrder.payment,
        message: captured
          ? 'Payment verified and confirmed via Cashfree.'
          : gatewayStatus === 'PENDING'
            ? 'Payment confirmation is pending from your bank or UPI app.'
            : gatewayStatus === 'ACTIVE'
              ? 'Payment was not completed yet. Your stock reservation remains active for retry.'
              : 'Payment was cancelled or failed.',
      });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/payments/:paymentId/status', authGuard, async (req: AuthRequest, res, next) => {
  try {
    const cols = await resolveCols();
    const paymentId = (req.params.paymentId ?? '').trim();
    const paymentRow = await cols.payments.findOne(
      { id: paymentId },
      { projection: { _id: 0 } }
    );
    if (!paymentRow) {
      res.status(404).json({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found.' });
      return;
    }

    const orderRow = await cols.orders.findOne(
      { id: paymentRow.orderId },
      { projection: { _id: 0 } }
    );

    if (
      !orderRow ||
      (orderRow.userId !== req.auth!.user.id && req.auth!.user.role !== 'admin')
    ) {
      res.status(404).json({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found.' });
      return;
    }

    const hydrated = (await hydrateSerializedOrder(orderRow.id, undefined, cols))!;
    const captured =
      paymentRow.paymentStatus === 'Paid' ||
      paymentRow.paymentStatus === 'Partially Refunded' ||
      paymentRow.paymentStatus === 'Refunded' ||
      paymentRow.gatewayStatus === 'SUCCESS' ||
      paymentRow.gatewayStatus === 'PAID' ||
      paymentRow.gatewayStatus === 'captured';

    res.json({
      paymentId: paymentRow.id,
      orderId: paymentRow.orderId,
      cashfreeOrderId: paymentRow.cashfreeOrderId ?? null,
      cfOrderId: paymentRow.cfOrderId ?? null,
      cashfreePaymentId: paymentRow.cashfreePaymentId ?? null,
      captured,
      gatewayStatus: paymentRow.gatewayStatus,
      paymentStatus: paymentRow.paymentStatus,
      refundStatus: paymentRow.refundStatus,
      refundType: paymentRow.refundType,
      refundedAmount: paymentRow.refundedAmountPaise,
      amount: paymentRow.amountPaise,
      currency: 'INR',
      updatedAt: paymentRow.updatedAt,
      order: hydrated,
    });
  } catch (err) {
    next(err);
  }
});

  return router;
}

// ---------------------------------------------------------------------------
// Cashfree Production Webhook Handler (Mounted BEFORE express.json() with express.raw)
// ---------------------------------------------------------------------------

export interface CashfreeWebhookPayload {
  type?: string;
  event_time?: string;
  data?: {
    order?: {
      order_id?: string;
      order_amount?: number;
      order_currency?: string;
      cf_order_id?: string | number;
    };
    payment?: {
      cf_payment_id?: string | number;
      payment_status?: string;
      payment_amount?: number;
      payment_currency?: string;
      payment_group?: string;
      payment_time?: string;
    };
    refund?: {
      cf_refund_id?: string | number;
      refund_id?: string;
      cf_payment_id?: string | number;
      order_id?: string;
      refund_amount?: number;
      refund_currency?: string;
      refund_status?: string;
      refund_arn?: string;
      refund_note?: string;
    };
  };
}

export type WebhookPaymentRecord = PaymentDoc;

export interface WebhookTxStore {
  hasWebhookEvent(eventId: string): Promise<boolean>;
  claimWebhookEvent(record: {
    eventId: string;
    eventName: string;
    cashfreeOrderId: string | null;
    cashfreePaymentId: string | null;
    eventCreatedAt: number;
    processedAt: string;
  }): Promise<boolean>;
  findTargetPayment(
    cfPaymentId: string | null,
    cfOrderId: string | null
  ): Promise<WebhookPaymentRecord | null>;
  updatePayment(
    paymentId: string,
    patch: Partial<PaymentDoc>
  ): Promise<void>;
  updateOrderPaymentStatus(
    orderId: string,
    paymentStatus: string,
    updatedAt: string
  ): Promise<void>;
  restoreOrderInventory(orderId: string): Promise<void>;
  getOrderInventoryStatus?(orderId: string): Promise<string | null>;
  claimOrderInventoryRelease?(orderId: string, nowIso: string): Promise<boolean>;
  clearOrderReservationExpiry?(orderId: string, nowIso: string): Promise<void>;
  reallocateLateCapturedInventory?(orderId: string, nowIso: string): Promise<void>;
}

async function createMongoWebhookStore(
  session: ClientSession | undefined
): Promise<WebhookTxStore> {
  const cols = await getCols();
  return {
    async hasWebhookEvent(eventId) {
      const existing = await cols.webhookEvents.findOne(
        { eventId },
        { session, projection: { _id: 0, id: 1 } }
      );
      return Boolean(existing);
    },
    async claimWebhookEvent(record) {
      const res = await cols.webhookEvents.updateOne(
        { eventId: record.eventId },
        {
          $setOnInsert: {
            id: `wh_${crypto.randomUUID()}`,
            ...record,
          },
        },
        { upsert: true, session }
      );
      return (res.upsertedCount ?? 0) > 0;
    },
    async findTargetPayment(cfPaymentId, cfOrderId) {
      if (cfOrderId) {
        const byOrder = await cols.payments.findOne(
          { cashfreeOrderId: cfOrderId },
          { session, projection: { _id: 0 } }
        );
        if (byOrder) return byOrder;
      }

      if (cfPaymentId) {
        const byPay = await cols.payments.findOne(
          { cashfreePaymentId: cfPaymentId },
          { session, projection: { _id: 0 } }
        );
        return byPay ?? null;
      }
      return null;
    },
    async updatePayment(paymentId, patch) {
      await cols.payments.updateOne({ id: paymentId }, { $set: patch }, { session });
    },
    async updateOrderPaymentStatus(orderId, paymentStatus, updatedAt) {
      await cols.orders.updateOne(
        { id: orderId },
        { $set: { paymentStatus, updatedAt } },
        { session }
      );
      if (paymentStatus === 'Paid') {
        await cols.orders.updateOne(
          { id: orderId, status: { $in: ['Awaiting Payment', 'Payment Failed'] } },
          {
            $set: {
              status: 'Order Placed',
              placedAt: formatOrderDate(new Date()),
              updatedAt,
            },
          },
          { session }
        );
      } else if (paymentStatus === 'Failed') {
        await cols.orders.updateOne(
          { id: orderId, status: 'Awaiting Payment' },
          { $set: { status: 'Payment Failed', updatedAt } },
          { session }
        );
      }
    },
    async restoreOrderInventory(orderId) {
      await restoreOrderItemsStock(session, orderId, `Cashfree webhook payment failed (${orderId})`);
    },
    async getOrderInventoryStatus(orderId) {
      const ord = await cols.orders.findOne(
        { id: orderId },
        { session, projection: { _id: 0, inventoryStatus: 1 } }
      );
      return ord?.inventoryStatus ?? null;
    },
    async claimOrderInventoryRelease(orderId, nowIso) {
      const claimed = await cols.orders.findOneAndUpdate(
        { id: orderId, inventoryStatus: 'reserved' },
        { $set: { inventoryStatus: 'released', updatedAt: nowIso } },
        { session, returnDocument: 'after', projection: { _id: 0, id: 1 } }
      );
      return Boolean(claimed);
    },
    async clearOrderReservationExpiry(orderId, nowIso) {
      await cols.orders.updateOne(
        { id: orderId },
        { $set: { reservationExpiresAt: null, updatedAt: nowIso } },
        { session }
      );
    },
    async reallocateLateCapturedInventory(orderId, nowIso) {
      await reallocateInventoryForLateCapture(session, orderId, nowIso);
    },
  };
}

function parseWebhookEventEpochSeconds(eventTime?: string): number {
  if (eventTime) {
    const ms = Date.parse(eventTime);
    if (Number.isFinite(ms) && ms > 0) {
      return Math.floor(ms / 1000);
    }
  }
  return Math.floor(Date.now() / 1000);
}

export async function processCashfreeWebhook(
  store: WebhookTxStore,
  params: {
    eventIdHeader: string;
    payload: CashfreeWebhookPayload;
    nowIso?: string;
  }
): Promise<{ duplicate: boolean; ignored?: boolean }> {
  const { eventIdHeader, payload } = params;
  const nowIso = params.nowIso ?? new Date().toISOString();

  const eventName = (payload.type ?? '').trim();
  const incomingCreatedAt = parseWebhookEventEpochSeconds(payload.event_time);
  const orderEntity = payload.data?.order;
  const paymentEntity = payload.data?.payment;
  const refundEntity = payload.data?.refund;

  const cfOrderId =
    orderEntity?.order_id?.trim() || refundEntity?.order_id?.trim() || null;
  const cfPaymentId = paymentEntity?.cf_payment_id
    ? String(paymentEntity.cf_payment_id).trim()
    : refundEntity?.cf_payment_id
      ? String(refundEntity.cf_payment_id).trim()
      : null;

  // Idempotency deduplication via UNIQUE(event_id)
  if (await store.hasWebhookEvent(eventIdHeader)) {
    return { duplicate: true };
  }

  const claimed = await store.claimWebhookEvent({
    eventId: eventIdHeader,
    eventName,
    cashfreeOrderId: cfOrderId,
    cashfreePaymentId: cfPaymentId,
    eventCreatedAt: incomingCreatedAt,
    processedAt: nowIso,
  });
  if (!claimed) {
    return { duplicate: true };
  }

  const targetPayment = await store.findTargetPayment(cfPaymentId, cfOrderId);
  if (!targetPayment) {
    return { duplicate: false, ignored: true };
  }

  // Monotonic timestamp guard: ignore out-of-order stale events
  // (Refund status webhooks are validated per-refundId via ledger state precedence so
  //  PENDING -> SUCCESS or PENDING -> FAILED arriving in the same second still settle cleanly.)
  if (
    eventName !== 'REFUND_STATUS_WEBHOOK' &&
    targetPayment.lastEventCreatedAt !== null &&
    targetPayment.lastEventCreatedAt !== undefined &&
    incomingCreatedAt < targetPayment.lastEventCreatedAt
  ) {
    return { duplicate: false, ignored: true };
  }

  const currentStatus = targetPayment.paymentStatus as PaymentStatus;

  if (eventName === 'PAYMENT_SUCCESS_WEBHOOK') {
    if (
      cfOrderId &&
      targetPayment.cashfreeOrderId &&
      cfOrderId !== targetPayment.cashfreeOrderId
    ) {
      logWarn('cashfree.webhook_order_mismatch', {
        eventId: eventIdHeader,
        eventName,
        paymentId: targetPayment.id,
        expectedOrderId: targetPayment.cashfreeOrderId,
        payloadOrderId: cfOrderId,
      });
      return { duplicate: false, ignored: true };
    }

    const capturedAmountRupees =
      typeof paymentEntity?.payment_amount === 'number'
        ? paymentEntity.payment_amount
        : typeof orderEntity?.order_amount === 'number'
          ? orderEntity.order_amount
          : null;
    const capturedAmountPaise =
      capturedAmountRupees !== null && Number.isFinite(capturedAmountRupees)
        ? rupeesToPaise(capturedAmountRupees)
        : null;

    if (
      capturedAmountPaise === null ||
      capturedAmountPaise <= 0 ||
      capturedAmountPaise !== targetPayment.amountPaise
    ) {
      logWarn('cashfree.webhook_amount_mismatch', {
        eventId: eventIdHeader,
        eventName,
        paymentId: targetPayment.id,
        expectedAmountPaise: targetPayment.amountPaise,
        capturedAmountPaise,
      });
      return { duplicate: false, ignored: true };
    }

    const expectedCurrency = (targetPayment.currency || 'INR').trim().toUpperCase();
    const capturedCurrency = (
      paymentEntity?.payment_currency ?? orderEntity?.order_currency
    )
      ?.trim()
      .toUpperCase();
    if (capturedCurrency && capturedCurrency !== expectedCurrency) {
      logWarn('cashfree.webhook_currency_mismatch', {
        eventId: eventIdHeader,
        eventName,
        paymentId: targetPayment.id,
        expectedCurrency,
        capturedCurrency,
      });
      return { duplicate: false, ignored: true };
    }

    if (
      !canTransitionPaymentStatus(
        currentStatus,
        'Paid',
        targetPayment.lastEventCreatedAt ?? undefined,
        incomingCreatedAt
      )
    ) {
      return { duplicate: false, ignored: true };
    }

    await store.updatePayment(targetPayment.id, {
      paymentGateway: 'cashfree',
      cashfreePaymentId: cfPaymentId ?? targetPayment.cashfreePaymentId,
      gatewayStatus: 'SUCCESS',
      paymentStatus: 'Paid',
      paymentChannel: paymentEntity?.payment_group ?? targetPayment.paymentChannel,
      verifiedAt: targetPayment.verifiedAt ?? nowIso,
      lastWebhookEventId: eventIdHeader,
      lastEventCreatedAt: incomingCreatedAt,
      updatedAt: nowIso,
    });
    await store.updateOrderPaymentStatus(targetPayment.orderId, 'Paid', nowIso);

    const invStatus = store.getOrderInventoryStatus
      ? await store.getOrderInventoryStatus(targetPayment.orderId)
      : 'reserved';

    if (invStatus === 'released' && store.reallocateLateCapturedInventory) {
      await store.reallocateLateCapturedInventory(targetPayment.orderId, nowIso);
    } else if (store.clearOrderReservationExpiry) {
      await store.clearOrderReservationExpiry(targetPayment.orderId, nowIso);
    }

    return { duplicate: false };
  }

  if (
    eventName === 'PAYMENT_FAILED_WEBHOOK' ||
    eventName === 'PAYMENT_USER_DROPPED_WEBHOOK'
  ) {
    if (
      !canTransitionPaymentStatus(
        currentStatus,
        'Failed',
        targetPayment.lastEventCreatedAt ?? undefined,
        incomingCreatedAt
      )
    ) {
      return { duplicate: false, ignored: true };
    }

    const nextGatewayStatus: GatewayLifecycleStatus =
      eventName === 'PAYMENT_USER_DROPPED_WEBHOOK' ? 'USER_DROPPED' : 'FAILED';

    await store.updatePayment(targetPayment.id, {
      cashfreePaymentId: cfPaymentId ?? targetPayment.cashfreePaymentId,
      gatewayStatus: nextGatewayStatus,
      paymentStatus: 'Failed',
      paymentChannel: paymentEntity?.payment_group ?? targetPayment.paymentChannel,
      lastWebhookEventId: eventIdHeader,
      lastEventCreatedAt: incomingCreatedAt,
      updatedAt: nowIso,
    });
    await store.updateOrderPaymentStatus(targetPayment.orderId, 'Failed', nowIso);

    if (store.claimOrderInventoryRelease) {
      const didClaimRelease = await store.claimOrderInventoryRelease(
        targetPayment.orderId,
        nowIso
      );
      if (didClaimRelease) {
        await store.restoreOrderInventory(targetPayment.orderId);
      }
    } else if (currentStatus !== 'Failed') {
      await store.restoreOrderInventory(targetPayment.orderId);
    }

    return { duplicate: false };
  }

  if (eventName === 'REFUND_STATUS_WEBHOOK') {
    const ledgerStatus = normalizeRefundLedgerStatus(refundEntity?.refund_status);
    const refundId = (
      refundEntity?.refund_id ||
      (refundEntity?.cf_refund_id ? String(refundEntity.cf_refund_id) : '')
    ).trim();
    const cfRefundId =
      refundEntity?.cf_refund_id !== undefined && refundEntity?.cf_refund_id !== null
        ? String(refundEntity.cf_refund_id).trim()
        : null;
    const refundArn = refundEntity?.refund_arn?.trim() || null;

    if (!refundId) {
      return { duplicate: false, ignored: true };
    }

    const webhookAmountPaise =
      typeof refundEntity?.refund_amount === 'number' &&
      Number.isFinite(refundEntity.refund_amount) &&
      refundEntity.refund_amount > 0
        ? rupeesToPaise(refundEntity.refund_amount)
        : 0;

    // Seed baseline ledger for legacy pre-ledger payments so prior balances are never lost or double-counted
    const baselineRecords: RefundLedgerEntry[] = Array.isArray(targetPayment.refundRecords)
      ? targetPayment.refundRecords.map((entry) => ({ ...entry }))
      : [];

    if (baselineRecords.length === 0 && targetPayment.refundedAmountPaise > 0) {
      const priorId = targetPayment.lastRefundId?.trim();
      const priorStatus =
        targetPayment.refundStatus === 'Initiated' ? 'PENDING' : 'SUCCESS';
      if (priorId && priorId === refundId) {
        baselineRecords.push({
          refundId: priorId,
          amountPaise:
            webhookAmountPaise > 0
              ? Math.min(targetPayment.refundedAmountPaise, webhookAmountPaise)
              : targetPayment.refundedAmountPaise,
          status: priorStatus,
          source: 'admin',
          createdAt: targetPayment.updatedAt,
          updatedAt: targetPayment.updatedAt,
          settledAt: priorStatus === 'SUCCESS' ? targetPayment.updatedAt : null,
        });
        const residual = targetPayment.refundedAmountPaise - baselineRecords[0].amountPaise;
        if (residual > 0) {
          baselineRecords.push({
            refundId: 'legacy_prior_refunds',
            amountPaise: residual,
            status: 'SUCCESS',
            source: 'admin',
            reason: 'Pre-ledger settled refunds',
            createdAt: targetPayment.createdAt,
            updatedAt: targetPayment.updatedAt,
            settledAt: targetPayment.updatedAt,
          });
        }
      } else {
        baselineRecords.push({
          refundId: priorId || 'legacy_prior_refunds',
          amountPaise: targetPayment.refundedAmountPaise,
          status: 'SUCCESS',
          source: 'admin',
          reason: 'Pre-ledger settled refunds',
          createdAt: targetPayment.createdAt,
          updatedAt: targetPayment.updatedAt,
          settledAt: targetPayment.updatedAt,
        });
      }
    }

    const existingEntry = baselineRecords.find((entry) => entry.refundId === refundId);
    const effectiveAmountPaise =
      webhookAmountPaise > 0
        ? webhookAmountPaise
        : existingEntry?.amountPaise ??
          (targetPayment.pendingRefundId === refundId
            ? targetPayment.pendingRefundAmountPaise ?? 0
            : 0);

    if (
      (ledgerStatus === 'FAILED' || ledgerStatus === 'CANCELLED') &&
      !existingEntry &&
      targetPayment.pendingRefundId !== refundId
    ) {
      return { duplicate: false, ignored: true };
    }

    if (
      ledgerStatus !== 'FAILED' &&
      ledgerStatus !== 'CANCELLED' &&
      effectiveAmountPaise <= 0
    ) {
      return { duplicate: false, ignored: true };
    }

    // Per-(refundId, status) idempotency so PENDING -> SUCCESS and PENDING -> FAILED both advance
    const refundClaimed = await store.claimWebhookEvent({
      eventId: `refund_applied:${refundId}:${ledgerStatus}`,
      eventName: `${eventName}:${ledgerStatus.toLowerCase()}`,
      cashfreeOrderId: cfOrderId,
      cashfreePaymentId: cfPaymentId,
      eventCreatedAt: incomingCreatedAt,
      processedAt: nowIso,
    });

    const merged = upsertRefundLedgerEntry(baselineRecords, {
      refundId,
      cfRefundId,
      amountPaise: effectiveAmountPaise,
      status: ledgerStatus,
      source: 'webhook',
      reason: refundEntity?.refund_note ?? null,
      arn: refundArn,
      nowIso,
      eventCreatedAt: incomingCreatedAt,
    });

    const matchesPending =
      Boolean(targetPayment.pendingRefundId) && targetPayment.pendingRefundId === refundId;

    const isMetadataOnlyEcho =
      merged.previousStatus === 'SUCCESS' &&
      merged.effectiveStatus === 'SUCCESS' &&
      (existingEntry?.amountPaise ?? effectiveAmountPaise) === effectiveAmountPaise;

    if (!refundClaimed) {
      if (merged.previousStatus === 'SUCCESS' && ledgerStatus !== 'SUCCESS') {
        return { duplicate: false, ignored: true };
      }
      if (ledgerStatus === 'FAILED' || ledgerStatus === 'CANCELLED') {
        return { duplicate: true };
      }
      if (isMetadataOnlyEcho && merged.changed && !matchesPending) {
        await store.updatePayment(targetPayment.id, {
          refundRecords: merged.records,
          lastWebhookEventId: eventIdHeader,
          lastEventCreatedAt: Math.max(targetPayment.lastEventCreatedAt ?? 0, incomingCreatedAt),
          updatedAt: nowIso,
        });
        return { duplicate: false, ignored: true };
      }
      if (!merged.changed && !matchesPending) {
        return { duplicate: true };
      }
    }

    if (!merged.changed && !matchesPending) {
      return { duplicate: false, ignored: true };
    }

    if (isMetadataOnlyEcho && !matchesPending) {
      await store.updatePayment(targetPayment.id, {
        refundRecords: merged.records,
        lastWebhookEventId: eventIdHeader,
        lastEventCreatedAt: Math.max(targetPayment.lastEventCreatedAt ?? 0, incomingCreatedAt),
        updatedAt: nowIso,
      });
      return { duplicate: false, ignored: true };
    }

    const refundState = reconcilePaymentRefundLedger({
      totalAmountPaise: targetPayment.amountPaise,
      records: merged.records,
    });

    const nextLastEventCreatedAt = Math.max(
      targetPayment.lastEventCreatedAt ?? 0,
      incomingCreatedAt
    );

    const isSettledFullRefund =
      refundState.paymentStatus === 'Refunded' && refundState.refundStatus === 'Processed';
    const nextGatewayStatus = isSettledFullRefund
      ? 'refunded'
      : targetPayment.gatewayStatus === 'refunded'
        ? 'SUCCESS'
        : targetPayment.gatewayStatus;

    const clearsPending =
      matchesPending &&
      (merged.effectiveStatus === 'SUCCESS' ||
        merged.effectiveStatus === 'FAILED' ||
        merged.effectiveStatus === 'CANCELLED');

    await store.updatePayment(targetPayment.id, {
      gatewayStatus: nextGatewayStatus,
      paymentStatus: refundState.paymentStatus,
      refundStatus: refundState.refundStatus,
      refundType: refundState.refundType,
      refundedAmountPaise: refundState.refundedAmount,
      refundRecords: merged.records,
      lastRefundId:
        merged.effectiveStatus === 'FAILED' || merged.effectiveStatus === 'CANCELLED'
          ? targetPayment.lastRefundId
          : refundId,
      ...(clearsPending
        ? {
            pendingRefundId: null,
            pendingRefundAmountPaise: null,
            pendingRefundReason: null,
            pendingRefundCreatedAt: null,
          }
        : {}),
      lastWebhookEventId: eventIdHeader,
      lastEventCreatedAt: nextLastEventCreatedAt,
      updatedAt: nowIso,
    });

    await store.updateOrderPaymentStatus(
      targetPayment.orderId,
      refundState.paymentStatus,
      nowIso
    );

    return { duplicate: false };
  }

  return { duplicate: false };
}

export async function cashfreeWebhookHandler(req: Request, res: Response): Promise<void> {
  const { webhookSecret } = getCashfreeServerConfig();
  if (!webhookSecret) {
    res.status(503).json({
      code: 'WEBHOOK_NOT_CONFIGURED',
      message: 'CASHFREE_WEBHOOK_SECRET or CASHFREE_SECRET_KEY is not configured.',
    });
    return;
  }

  const signatureHeader =
    (req.headers['x-webhook-signature'] as string | undefined) ?? '';
  const timestampHeader =
    (req.headers['x-webhook-timestamp'] as string | undefined) ?? '';
  const rawBody = Buffer.isBuffer(req.body)
    ? req.body
    : Buffer.from(typeof req.body === 'string' ? req.body : '', 'utf8');

  if (
    !verifyCashfreeWebhookSignature({
      rawBody,
      timestamp: timestampHeader,
      signature: signatureHeader,
      secret: webhookSecret,
    })
  ) {
    logSecurityEvent('security.webhook_invalid_signature', req);
    res.status(401).json({
      code: 'INVALID_WEBHOOK_SIGNATURE',
      message: 'Invalid Cashfree webhook signature.',
    });
    return;
  }

  let payload: CashfreeWebhookPayload;

  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    res.status(400).json({ code: 'INVALID_JSON', message: 'Malformed webhook body.' });
    return;
  }

  const eventName = (payload.type ?? '').trim();
  const orderEntity = payload.data?.order;
  const paymentEntity = payload.data?.payment;
  const refundEntity = payload.data?.refund;

  const cfOrderId =
    orderEntity?.order_id?.trim() || refundEntity?.order_id?.trim() || null;
  const cfPaymentId = paymentEntity?.cf_payment_id
    ? String(paymentEntity.cf_payment_id).trim()
    : refundEntity?.cf_payment_id
      ? String(refundEntity.cf_payment_id).trim()
      : null;
  const refundId = (
    refundEntity?.refund_id ||
    (refundEntity?.cf_refund_id ? String(refundEntity.cf_refund_id) : '')
  ).trim();

  const incomingCreatedAt = parseWebhookEventEpochSeconds(payload.event_time);
  const eventIdHeader =
    (req.headers['x-idempotency-key'] as string | undefined)?.trim() ||
    `${eventName}:${cfPaymentId || refundId || cfOrderId || 'unknown'}:${refundEntity?.refund_status || ''}:${incomingCreatedAt}`;

  try {
    const outcome = await runMongoTransaction(
      async (session) =>
        processCashfreeWebhook(await createMongoWebhookStore(session), {
          eventIdHeader,
          payload,
        }),
      { requireTransaction: true }
    );

    if (!outcome.duplicate && !outcome.ignored) {
      if (
        eventName === 'PAYMENT_SUCCESS_WEBHOOK' ||
        eventName === 'REFUND_STATUS_WEBHOOK'
      ) {
        void (async () => {
          const cols = await getCols();
          const payRow = cfOrderId
            ? await cols.payments.findOne(
                { cashfreeOrderId: cfOrderId },
                { projection: { _id: 0, orderId: 1 } }
              )
            : cfPaymentId
              ? await cols.payments.findOne(
                  { cashfreePaymentId: cfPaymentId },
                  { projection: { _id: 0, orderId: 1 } }
                )
              : null;

          if (!payRow) return;
          const [hydrated, active] = await Promise.all([
            hydrateSerializedOrder(payRow.orderId),
            getActiveStoreSettings(),
          ]);
          if (!hydrated || !hydrated.customerEmail) return;

          if (eventName === 'PAYMENT_SUCCESS_WEBHOOK') {
            try {
              const rawOrderRow = await cols.orders.findOne(
                { id: payRow.orderId },
                { projection: { _id: 0, id: 1, userId: 1, analyticsVisitorId: 1, isTestOrder: 1, paymentStatus: 1, createdAt: 1 } }
              );
              if (
                rawOrderRow &&
                !rawOrderRow.isTestOrder &&
                rawOrderRow.paymentStatus === 'Paid'
              ) {
                await recordVerifiedOrderCompletedEvent(cols, {
                  orderId: rawOrderRow.id,
                  userId: rawOrderRow.userId,
                  analyticsVisitorId: rawOrderRow.analyticsVisitorId ?? null,
                  isTestOrder: Boolean(rawOrderRow.isTestOrder),
                  occurredAtIso: hydrated.payment?.verifiedAt ?? rawOrderRow.createdAt,
                });
              }
            } catch (analyticsErr) {
              logWarn('analytics.webhook_order_completed_failed', {
                orderId: payRow.orderId,
                message: analyticsErr instanceof Error ? analyticsErr.message : 'Analytics warning',
              });
            }
            if (shouldSendOrderConfirmedEmail(hydrated)) {
              await dispatchIdempotentTransactionalEmail({
                dedupKey: `email:order_confirmed:${hydrated.id}`,
                eventName: 'email.order_confirmed',
                to: hydrated.customerEmail,
                content: buildOrderConfirmedEmail({
                  order: hydrated,
                  storeName: active.settings.storeName,
                  supportEmail: active.settings.supportEmail,
                  supportPhone: active.settings.supportPhone,
                  supportHours: active.settings.supportHours,
                  baseUrl: resolveEmailPublicBaseUrl(),
                }),
              });
            }
          } else if (refundId) {
            const ledgerEntry = hydrated.payment?.refundRecords?.find(
              (entry) => entry.refundId === refundId
            );
            const effectiveLedgerStatus =
              ledgerEntry?.status ?? normalizeRefundLedgerStatus(refundEntity?.refund_status);
            const entryAmountPaise =
              ledgerEntry && ledgerEntry.amountPaise > 0
                ? ledgerEntry.amountPaise
                : typeof refundEntity?.refund_amount === 'number' &&
                    Number.isFinite(refundEntity.refund_amount) &&
                    refundEntity.refund_amount > 0
                  ? rupeesToPaise(refundEntity.refund_amount)
                  : 0;
            const amountRupees = entryAmountPaise > 0 ? paiseToRupees(entryAmountPaise) : 0;
            if (amountRupees > 0) {
              const notification = resolveRefundEmailNotification({
                orderId: hydrated.id,
                refundId,
                entryStatus: effectiveLedgerStatus,
                totalOrderAmountPaise:
                  hydrated.payment?.amount ?? rupeesToPaise(hydrated.total),
                refundRecords: hydrated.payment?.refundRecords,
                fallbackSettledPaise: hydrated.payment?.refundedAmount ?? 0,
                entryAmountPaise,
              });
              await dispatchIdempotentTransactionalEmail({
                dedupKey: notification.dedupKey,
                eventName: notification.eventName,
                to: hydrated.customerEmail,
                content: buildRefundUpdateEmail({
                  order: hydrated,
                  refundId,
                  amountRupees,
                  refundStatus: notification.statusLabel,
                  reason: refundEntity?.refund_note ?? ledgerEntry?.reason ?? undefined,
                  arn: ledgerEntry?.arn ?? refundEntity?.refund_arn ?? null,
                  storeName: active.settings.storeName,
                  supportEmail: active.settings.supportEmail,
                  supportPhone: active.settings.supportPhone,
                  supportHours: active.settings.supportHours,
                  baseUrl: resolveEmailPublicBaseUrl(),
                }),
              });
            }
          }
        })().catch(() => {});
      }
    }

    res.status(200).json({ ok: true, ...outcome });
  } catch (err) {
    logError('cashfree.webhook_processing_error', err, {
      eventName,
      eventId: eventIdHeader,
    });
    res
      .status(500)
      .json({ code: 'WEBHOOK_ERROR', message: 'Internal error processing webhook.' });
  }
}

export default createOrderRouter();
