import crypto from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { ClientSession } from 'mongodb';
import { z } from 'zod';
import { calculateOrderGstBreakdown, checkPincodeServiceability, type GstMode } from '../../../shared/commerceRules.ts';
import { formatOrderDate } from '../../../shared/orderStatus.ts';
import {
  canTransitionPaymentStatus,
  deriveRefundState,
  isVerifiedCapturedOnlinePayment,
  paiseToRupees,
} from '../../../shared/paymentMath.ts';
import type {
  OrderStockShortageItem,
  PackSize,
  PaymentStatus,
  RazorpayGatewayStatus,
} from '../../../shared/types.ts';
import type { MongoCollections, PaymentDoc } from '../db/collections.ts';
import { getCols, runMongoTransaction } from '../db/mongodb.ts';
import {
  getRazorpayServerConfig,
  isProductionEnv,
  razorpayApiRequest,
  timingSafeHmacVerify,
} from '../services/config.ts';
import {
  buildOrderCancelledEmail,
  buildOrderConfirmedEmail,
  buildRefundUpdateEmail,
  dispatchIdempotentTransactionalEmail,
} from '../services/emailService.ts';
import {
  acquireOrderOperationLock,
  createDbRateLimitMiddleware,
  releaseOrderOperationLock,
} from '../services/dbRateLimitAndLocks.ts';
import { logError, logSecurityEvent, logWarn } from '../services/logger.ts';
import { type AuthRequest, requireAuth } from '../middleware/auth.ts';
import { serializeOrder } from '../services/serializers.ts';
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
  packSize: z.enum(['50g', '100g', '200g']),
  quantity: z.number().int().min(1).max(25),
});

const createCheckoutOrderSchema = z.object({
  items: z.array(checkoutItemSchema).min(1, 'Cart cannot be empty.').max(50),
  addressId: z.string().trim().max(128).optional(),
  address: addressSnapshotSchema,
  idempotencyKey: z.string().trim().min(8).max(128),
  currency: z.literal('INR').optional().default('INR'),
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
  image: string;
  packSize: '50g' | '100g' | '200g';
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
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
      image: productRow.imageKey,
      packSize: item.packSize,
      quantity: item.quantity,
      unitPricePaise: variantRow.pricePaise,
      lineTotalPaise,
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
  orderId: string
): Promise<void> {
  const cols = await getCols();
  const itemsToRestore = await cols.orderItems
    .find({ orderId }, { session, projection: { _id: 0 } })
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

  await cols.orders.updateOne(
    { id: orderId },
    {
      $set: {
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

async function compensateFailedGatewayOrderCreation(
  orderId: string,
  paymentId: string
): Promise<void> {
  const cols = await getCols();
  const nowIso = new Date().toISOString();
  await runMongoTransaction(async (session) => {
    const claimedOrder = await cols.orders.findOneAndUpdate(
      { id: orderId, paymentStatus: 'Pending', inventoryStatus: 'reserved' },
      {
        $set: {
          paymentStatus: 'Failed',
          inventoryStatus: 'released',
          updatedAt: nowIso,
        },
      },
      { session, returnDocument: 'after', projection: { _id: 0, id: 1 } }
    );

    if (!claimedOrder) return;

    await cols.payments.updateOne(
      { id: paymentId, paymentStatus: 'Pending' },
      {
        $set: {
          gatewayStatus: 'failed',
          paymentStatus: 'Failed',
          updatedAt: nowIso,
        },
      },
      { session }
    );

    await restoreOrderItemsStock(session, orderId);
  });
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
          // 1. Protect authorized/captured/refunded gateway states atomically
          const claimedPayment = await cols.payments.findOneAndUpdate(
            {
              orderId,
              paymentStatus: 'Pending',
              $or: [{ gatewayStatus: null }, { gatewayStatus: 'created' }],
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
            { session, returnDocument: 'after', projection: { _id: 0, id: 1 } }
          );

          if (!claimedOrder) {
            throw new ExpiryClaimAbortError();
          }

          // 3. Restore stock ONLY after both atomic claims succeed
          await restoreOrderItemsStock(session, orderId);
          return true;
        });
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
          $or: [
            {
              paymentStatus: {
                $in: ['Paid', 'Partially Refunded', 'Refunded', 'NOT CHARGED'],
              },
            },
            { isTestOrder: true },
            { paymentMethod: { $ne: 'Online Payment' } },
          ],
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
    const rzpConfig = getRazorpayServerConfig();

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
                razorpayOrderId: 1,
                razorpayPaymentId: 1,
                gatewayStatus: 1,
                paymentStatus: 1,
                isTestPayment: 1,
                amountPaise: 1,
                refundedAmountPaise: 1,
              },
            }
          );
          return row ?? null;
        },
        async issueGatewayRefund({ razorpayPaymentId, amountPaise, reason: refundReason }) {
          const rzpRefund = await razorpayApiRequest<{ id: string }>(
            `/payments/${encodeURIComponent(razorpayPaymentId)}/refund`,
            {
              method: 'POST',
              body: {
                amount: amountPaise,
                notes: { reason: refundReason, source: 'customer_self_cancel' },
              },
            }
          );
          return { refundId: rzpRefund.id };
        },
        async applyCancellationTx({ orderId: targetOrderId, reason: cancelReason, nowIso, refund }) {
          return execTransaction(async (session) => {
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
                    ...(refund.paymentStatus === 'Refunded' ? { gatewayStatus: 'refunded' } : {}),
                    paymentStatus: refund.paymentStatus,
                    refundStatus: refund.refundStatus,
                    refundType: refund.refundType,
                    refundedAmountPaise: refund.nextRefundedAmountPaise,
                    lastRefundId: refund.refundId,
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
                    razorpayOrderId: refund.razorpayOrderId,
                    razorpayPaymentId: refund.razorpayPaymentId,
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
                    await cols.productVariants.updateOne(
                      { id: item.variantId },
                      { $inc: { stockCount: qtyToRestore } },
                      { session }
                    );
                    restoredUnits += qtyToRestore;
                  }
                }
                inventoryTransition = 'released';
              }
            }

            return { restoredUnits, inventoryTransition };
          });
        },
      },
      {
        orderId,
        reason,
        refundRemaining: true,
        liveGatewayConfigured: rzpConfig.liveConfigured,
        isProduction: checkIsProduction(),
        allowedStatuses: ['Order Placed', 'Processing'],
      }
    );

    const hydrated = (await hydrateSerializedOrder(orderId, undefined, cols))!;

    if (hydrated.customerEmail && !hydrated.isTestOrder) {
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
                outcome.refundId && hydrated.payment?.refundedAmount
                  ? paiseToRupees(hydrated.payment.refundedAmount)
                  : undefined,
              storeName: active.settings.storeName,
              supportEmail: active.settings.supportEmail,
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
      res.status(409).json({ code: err.code, message: err.message });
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
// Development-Only Test Order Checkout (Zero Razorpay Charge & Zero Stock Mutation)
// ---------------------------------------------------------------------------

router.post(
  '/orders/test-checkout',
  authGuard,
  orderCheckoutLimiter,
  async (req: AuthRequest, res, next) => {
    if (checkIsProduction()) {
      res.status(403).json({
        code: 'TEST_CHECKOUT_DISABLED_IN_PRODUCTION',
        message: 'Test order checkout is disabled in production.',
      });
      return;
    }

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
          message: parsed.error.issues[0]?.message || 'Invalid test checkout payload.',
        });
        return;
      }

      const cols = await resolveCols();
      const userId = req.auth!.user.id;
      const { idempotencyKey, address, items } = parsed.data;
      const now = new Date();
      const nowIso = now.toISOString();

      const existingOrder = await cols.orders.findOne(
        { userId, idempotencyKey },
        { projection: { _id: 0 } }
      );

      if (existingOrder) {
        if (existingOrder.isTestOrder || existingOrder.paymentStatus === 'NOT CHARGED') {
          const hydratedExisting = await hydrateSerializedOrder(
            existingOrder.id,
            undefined,
            cols
          );
          res.status(200).json({ order: hydratedExisting, testMode: true });
          return;
        }
        res.status(409).json({
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'This checkout key was already used for a live order.',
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

      const created = await execTransaction(async (session) => {
        const raceOrder = await cols.orders.findOne(
          { userId, idempotencyKey },
          { session, projection: { _id: 0 } }
        );
        if (raceOrder) {
          if (!raceOrder.isTestOrder && raceOrder.paymentStatus !== 'NOT CHARGED') {
            throw new CheckoutValidationError(
              'This checkout key was already used for a live order.'
            );
          }
          return { reused: true as const, orderId: raceOrder.id };
        }

        const pricing = await priceAndReserveCartItems(
          session,
          items,
          {
            reserveStock: false,
            settingsRecord: activeSettings,
          },
          cols
        );
        const orderId = await generateUniqueOrderId(session, cols);
        const paymentId = `pay_test_${crypto.randomUUID()}`;

        await cols.orders.insertOne(
          {
            id: orderId,
            userId,
            idempotencyKey,
            status: 'Order Placed',
            inventoryStatus: 'not_deducted',
            reservationExpiresAt: null,
            stockShortageJson: null,
            paymentMethod: 'Online Payment',
            paymentStatus: 'NOT CHARGED',
            isTestOrder: true,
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
        }

        await cols.payments.insertOne(
          {
            id: paymentId,
            orderId,
            razorpayOrderId: null,
            razorpayPaymentId: null,
            paymentMethod: 'Online Payment',
            paymentChannel: 'test-checkout',
            gatewayStatus: null,
            paymentStatus: 'NOT CHARGED',
            isTestPayment: true,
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

        return { reused: false as const, orderId };
      });

      const hydrated = (await hydrateSerializedOrder(created.orderId, undefined, cols))!;
      res.status(created.reused ? 200 : 201).json({
        order: hydrated,
        testMode: true,
      });
    } catch (err) {
      if (err instanceof CheckoutValidationError) {
        res.status(400).json({
          code: 'TEST_CHECKOUT_ERROR',
          message: err.message,
        });
        return;
      }
      next(err);
    }
  }
);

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
// Razorpay Online Checkout: Reserve Stock First, Create Gateway Order, Verify Capture
// ---------------------------------------------------------------------------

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

      const rzpConfig = getRazorpayServerConfig();
      if (!rzpConfig.liveConfigured) {
        res.status(503).json({
          code: 'RAZORPAY_NOT_CONFIGURED',
          message: 'Online payment gateway (Razorpay) is not configured on the server yet.',
        });
        return;
      }

      await runThrottledOnlineCheckoutExpirySweep();

      const cols = await getCols();
      const userId = req.auth!.user.id;
      const { idempotencyKey, address, items } = parsed.data;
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
          (!existingPayment?.gatewayStatus || existingPayment.gatewayStatus === 'created')
        ) {
          await createMongoExpiryStore().expireOrderTransaction(existingOrder.id, nowIso);
          res.status(409).json({
            code: 'PAYMENT_SESSION_EXPIRED',
            message: 'Payment reservation expired. Please retry checkout.',
          });
          return;
        }

        if (existingPayment?.razorpayOrderId) {
          res.json({
            orderId: existingOrder.id,
            paymentId: existingPayment.id,
            razorpayOrderId: existingPayment.razorpayOrderId,
            amount: existingPayment.amountPaise,
            currency: 'INR',
            keyId: rzpConfig.keyId,
            reservationExpiresAt: existingOrder.reservationExpiresAt ?? undefined,
            customer: {
              name: address.fullName,
              email: req.auth!.user.email,
              contact: address.phone,
            },
            notes: {
              orderId: existingOrder.id,
            },
          });
          return;
        }

        res.status(409).json({
          code: 'PAYMENT_ORDER_IN_PROGRESS',
          message: 'Payment session is currently initializing. Please retry in a moment.',
        });
        return;
      }

      const activeSettings = await getActiveStoreSettings();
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
      const reserved = await runMongoTransaction(async (session) => {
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

        const pricing = await priceAndReserveCartItems(session, items, {
          reserveStock: true,
          settingsRecord: activeSettings,
        });
        const orderId = await generateUniqueOrderId(session);
        const paymentId = `pay_${crypto.randomUUID()}`;

        await cols.orders.insertOne(
          {
            id: orderId,
            userId,
            idempotencyKey,
            status: 'Order Placed',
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
        }

        await cols.payments.insertOne(
          {
            id: paymentId,
            orderId,
            razorpayOrderId: null,
            razorpayPaymentId: null,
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
      });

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
        if (reserved.payment?.razorpayOrderId) {
          res.json({
            orderId: reserved.order.id,
            paymentId: reserved.payment.id,
            razorpayOrderId: reserved.payment.razorpayOrderId,
            amount: reserved.payment.amountPaise,
            currency: 'INR',
            keyId: rzpConfig.keyId,
            reservationExpiresAt: reserved.order.reservationExpiresAt ?? undefined,
            customer: {
              name: address.fullName,
              email: req.auth!.user.email,
              contact: address.phone,
            },
            notes: {
              orderId: reserved.order.id,
            },
          });
          return;
        }
        res.status(409).json({
          code: 'PAYMENT_ORDER_IN_PROGRESS',
          message: 'Payment session is currently initializing. Please retry shortly.',
        });
        return;
      }

      // Step 2: Create Razorpay Order outside DB transaction; compensate if gateway fails
      let razorpayOrderId: string;
      try {
        const rzpOrder = await razorpayApiRequest<{ id: string }>('/orders', {
          method: 'POST',
          body: {
            amount: reserved.amountPaise,
            currency: 'INR',
            receipt: reserved.orderId,
            notes: {
              orderId: reserved.orderId,
              userId,
            },
          },
        });
        razorpayOrderId = rzpOrder.id;
      } catch (rzpErr) {
        await compensateFailedGatewayOrderCreation(reserved.orderId, reserved.paymentId);
        res.status(502).json({
          code: 'RAZORPAY_ORDER_FAILED',
          message:
            rzpErr instanceof Error
              ? rzpErr.message
              : 'Unable to initialize Razorpay payment order.',
        });
        return;
      }

      await cols.payments.updateOne(
        { id: reserved.paymentId },
        { $set: { razorpayOrderId, updatedAt: new Date().toISOString() } }
      );

      res.status(201).json({
        orderId: reserved.orderId,
        paymentId: reserved.paymentId,
        razorpayOrderId,
        amount: reserved.amountPaise,
        currency: 'INR',
        keyId: rzpConfig.keyId,
        reservationExpiresAt,
        customer: {
          name: address.fullName,
          email: req.auth!.user.email,
          contact: address.phone,
        },
        notes: {
          orderId: reserved.orderId,
        },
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
  orderId: z.string().trim().min(1).max(128),
  paymentId: z.string().trim().min(1).max(128),
  razorpayOrderId: z.string().trim().min(1).max(128),
  razorpayPaymentId: z.string().trim().min(1).max(128),
  razorpaySignature: z.string().trim().min(1).max(256),
});

router.post(
  '/payments/verify',
  requireAuth,
  paymentVerifyLimiter,
  async (req: AuthRequest, res, next) => {
    try {
      const parsed = verifyPaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: 'Missing required Razorpay verification parameters.',
        });
        return;
      }

      const cols = await getCols();
      const { orderId, paymentId, razorpayOrderId, razorpayPaymentId, razorpaySignature } =
        parsed.data;

      const orderRow = await cols.orders.findOne(
        { id: orderId },
        { projection: { _id: 0 } }
      );
      if (!orderRow || orderRow.userId !== req.auth!.user.id) {
        res.status(404).json({ code: 'ORDER_NOT_FOUND', message: 'Order not found.' });
        return;
      }

      const paymentRow = await cols.payments.findOne(
        { id: paymentId, orderId },
        { projection: { _id: 0 } }
      );

      if (!paymentRow || paymentRow.razorpayOrderId !== razorpayOrderId) {
        logSecurityEvent('security.payment_verify_mismatch', req, {
          orderId,
          paymentId,
        });
        res.status(400).json({
          code: 'PAYMENT_MISMATCH',
          message: 'Razorpay order mismatch.',
        });
        return;
      }

      const rzpConfig = getRazorpayServerConfig();

      if (
        paymentRow.paymentStatus === 'Paid' &&
        paymentRow.gatewayStatus === 'captured' &&
        paymentRow.razorpayPaymentId
      ) {
        const existingOrder = (await hydrateSerializedOrder(orderId))!;
        res.json({
          verified: true,
          captured: true,
          gatewayStatus: 'captured',
          paymentStatus: 'Paid',
          order: existingOrder,
          payment: existingOrder.payment,
        });
        return;
      }

      if (!rzpConfig.liveConfigured) {
        res.status(503).json({
          code: 'RAZORPAY_NOT_CONFIGURED',
          message: 'Razorpay payment gateway credentials are required to verify payments.',
        });
        return;
      }

      const signatureOk = timingSafeHmacVerify(
        `${razorpayOrderId}|${razorpayPaymentId}`,
        razorpaySignature,
        rzpConfig.keySecret
      );
      if (!signatureOk) {
        logSecurityEvent('security.payment_invalid_signature', req, {
          orderId,
          paymentId,
        });
        res.status(400).json({
          code: 'INVALID_SIGNATURE',
          message: 'Razorpay payment signature verification failed.',
        });
        return;
      }

      let gatewayStatus: RazorpayGatewayStatus = 'authorized';
      let channel: string | undefined;

      try {
        const rzpPay = await razorpayApiRequest<{
          id: string;
          order_id: string;
          amount: number;
          status: string;
          method?: string;
        }>(`/payments/${encodeURIComponent(razorpayPaymentId)}`);

        if (rzpPay.order_id !== razorpayOrderId || rzpPay.amount !== paymentRow.amountPaise) {
          logSecurityEvent('security.payment_amount_or_order_mismatch', req, {
            orderId,
            paymentId,
            expectedAmountPaise: paymentRow.amountPaise,
            gatewayAmountPaise: rzpPay.amount,
          });
          res.status(400).json({
            code: 'AMOUNT_OR_ORDER_MISMATCH',
            message: 'Payment amount or order ID does not match order total.',
          });
          return;
        }

        gatewayStatus = (
          ['created', 'authorized', 'captured', 'failed', 'refunded'].includes(rzpPay.status)
            ? rzpPay.status
            : 'authorized'
        ) as RazorpayGatewayStatus;
        channel = rzpPay.method;
      } catch (err) {
        res.status(502).json({
          code: 'RAZORPAY_FETCH_FAILED',
          message:
            err instanceof Error
              ? err.message
              : 'Unable to verify capture state with Razorpay.',
        });
        return;
      }

      // CRITICAL SECURITY RULE: payment.authorized alone NEVER becomes Paid
      const nextPaymentStatus: PaymentStatus =
        gatewayStatus === 'captured'
          ? 'Paid'
          : gatewayStatus === 'failed'
            ? 'Failed'
            : 'Pending';

      const nowIso = new Date().toISOString();
      const txOutcome = await runMongoTransaction(async (session) => {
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
              razorpayPaymentId,
              gatewayStatus,
              paymentStatus: nextPaymentStatus,
              paymentChannel: channel ?? freshPayment.paymentChannel,
              verifiedAt:
                gatewayStatus === 'captured' ? freshPayment.verifiedAt ?? nowIso : null,
              updatedAt: nowIso,
            },
          },
          { session }
        );

        if (nextPaymentStatus === 'Paid') {
          if (freshOrder.inventoryStatus === 'released') {
            await reallocateInventoryForLateCapture(session, orderId, nowIso);
          } else {
            await cols.orders.updateOne(
              { id: orderId },
              {
                $set: {
                  paymentStatus: 'Paid',
                  reservationExpiresAt: null,
                  updatedAt: nowIso,
                },
              },
              { session }
            );
          }
        } else if (nextPaymentStatus === 'Failed') {
          const releasedClaim = await cols.orders.findOneAndUpdate(
            { id: orderId, inventoryStatus: 'reserved' },
            {
              $set: {
                paymentStatus: 'Failed',
                inventoryStatus: 'released',
                updatedAt: nowIso,
              },
            },
            { session, returnDocument: 'after', projection: { _id: 0, id: 1 } }
          );

          if (releasedClaim) {
            await restoreOrderItemsStock(session, orderId);
          } else {
            await cols.orders.updateOne(
              { id: orderId },
              { $set: { paymentStatus: 'Failed', updatedAt: nowIso } },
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
      });

      const updatedOrder = (await hydrateSerializedOrder(orderId))!;
      if (!txOutcome.transitionAllowed) {
        res.json({
          verified: isVerifiedCapturedOnlinePayment({
            verified: true,
            captured: updatedOrder.payment?.gatewayStatus === 'captured',
            gatewayStatus: updatedOrder.payment?.gatewayStatus,
            paymentStatus: updatedOrder.paymentStatus ?? 'Pending',
            payment: updatedOrder.payment,
          }),
          captured: updatedOrder.payment?.gatewayStatus === 'captured',
          gatewayStatus: updatedOrder.payment?.gatewayStatus,
          paymentStatus: updatedOrder.paymentStatus ?? 'Pending',
          order: updatedOrder,
          payment: updatedOrder.payment,
        });
        return;
      }

      const captured = gatewayStatus === 'captured' && nextPaymentStatus === 'Paid';

      if (captured && updatedOrder.customerEmail) {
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
          ? 'Payment verified and captured.'
          : 'Payment is authorized and awaiting capture confirmation.',
      });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/payments/:paymentId/status', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const cols = await getCols();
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

    const hydrated = (await hydrateSerializedOrder(orderRow.id))!;
    res.json({
      paymentId: paymentRow.id,
      orderId: paymentRow.orderId,
      razorpayOrderId: paymentRow.razorpayOrderId,
      razorpayPaymentId: paymentRow.razorpayPaymentId,
      captured: paymentRow.gatewayStatus === 'captured',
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
// Razorpay Webhook Handler (Mounted BEFORE express.json() with express.raw)
// ---------------------------------------------------------------------------

export interface RazorpayWebhookPayload {
  event?: string;
  created_at?: number;
  payload?: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string;
        amount?: number;
        currency?: string;
        status?: string;
        method?: string;
      };
    };
    order?: {
      entity?: {
        id?: string;
        amount?: number;
        amount_paid?: number;
        currency?: string;
      };
    };
    refund?: {
      entity?: {
        id?: string;
        payment_id?: string;
        amount?: number;
        status?: string;
      };
    };
  };
}

export type WebhookPaymentRecord = PaymentDoc;

export interface WebhookTxStore {
  hasWebhookEvent(eventId: string): Promise<boolean>;
  claimWebhookEvent(record: {
    eventId: string;
    eventName: string;
    razorpayOrderId: string | null;
    razorpayPaymentId: string | null;
    eventCreatedAt: number;
    processedAt: string;
  }): Promise<boolean>;
  findTargetPayment(
    rzpPaymentId: string | null,
    rzpOrderId: string | null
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
    async findTargetPayment(rzpPaymentId, rzpOrderId) {
      if (rzpPaymentId) {
        const byRzpPay = await cols.payments.findOne(
          { razorpayPaymentId: rzpPaymentId },
          { session, projection: { _id: 0 } }
        );
        if (byRzpPay) return byRzpPay;
      }

      if (rzpOrderId) {
        const byRzpOrder = await cols.payments.findOne(
          { razorpayOrderId: rzpOrderId },
          { session, projection: { _id: 0 } }
        );
        return byRzpOrder ?? null;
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
    },
    async restoreOrderInventory(orderId) {
      await restoreOrderItemsStock(session, orderId);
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

export async function processRazorpayWebhook(
  store: WebhookTxStore,
  params: {
    eventIdHeader: string;
    payload: RazorpayWebhookPayload;
    nowIso?: string;
  }
): Promise<{ duplicate: boolean; ignored?: boolean }> {
  const { eventIdHeader, payload } = params;
  const nowIso = params.nowIso ?? new Date().toISOString();

  const eventName = payload.event ?? '';
  const incomingCreatedAt =
    typeof payload.created_at === 'number'
      ? payload.created_at
      : Math.floor(Date.now() / 1000);
  const paymentEntity = payload.payload?.payment?.entity;
  const orderEntity = payload.payload?.order?.entity;
  const refundEntity = payload.payload?.refund?.entity;

  const rzpOrderId = paymentEntity?.order_id || orderEntity?.id || null;
  const rzpPaymentId = paymentEntity?.id || refundEntity?.payment_id || null;

  // Idempotency deduplication via UNIQUE(event_id)
  if (await store.hasWebhookEvent(eventIdHeader)) {
    return { duplicate: true };
  }

  const claimed = await store.claimWebhookEvent({
    eventId: eventIdHeader,
    eventName,
    razorpayOrderId: rzpOrderId,
    razorpayPaymentId: rzpPaymentId,
    eventCreatedAt: incomingCreatedAt,
    processedAt: nowIso,
  });
  if (!claimed) {
    return { duplicate: true };
  }

  const targetPayment = await store.findTargetPayment(rzpPaymentId, rzpOrderId);
  if (!targetPayment) {
    return { duplicate: false, ignored: true };
  }

  // Monotonic timestamp guard: ignore out-of-order stale events
  if (
    targetPayment.lastEventCreatedAt !== null &&
    targetPayment.lastEventCreatedAt !== undefined &&
    incomingCreatedAt < targetPayment.lastEventCreatedAt
  ) {
    return { duplicate: false, ignored: true };
  }

  const currentStatus = targetPayment.paymentStatus as PaymentStatus;

  if (eventName === 'payment.authorized') {
    if (
      !canTransitionPaymentStatus(
        currentStatus,
        'Pending',
        targetPayment.lastEventCreatedAt ?? undefined,
        incomingCreatedAt
      )
    ) {
      return { duplicate: false, ignored: true };
    }
    await store.updatePayment(targetPayment.id, {
      razorpayPaymentId: rzpPaymentId ?? targetPayment.razorpayPaymentId,
      gatewayStatus: 'authorized',
      paymentStatus: 'Pending',
      lastWebhookEventId: eventIdHeader,
      lastEventCreatedAt: incomingCreatedAt,
      updatedAt: nowIso,
    });
    return { duplicate: false };
  }

  if (eventName === 'payment.captured' || eventName === 'order.paid') {
    const orderIdFromPayload = paymentEntity?.order_id ?? orderEntity?.id ?? null;
    if (
      orderIdFromPayload &&
      targetPayment.razorpayOrderId &&
      orderIdFromPayload !== targetPayment.razorpayOrderId
    ) {
      logWarn('razorpay.webhook_order_mismatch', {
        eventId: eventIdHeader,
        eventName,
        paymentId: targetPayment.id,
        expectedOrderId: targetPayment.razorpayOrderId,
        payloadOrderId: orderIdFromPayload,
      });
      return { duplicate: false, ignored: true };
    }

    const capturedAmountPaise =
      typeof paymentEntity?.amount === 'number'
        ? paymentEntity.amount
        : typeof orderEntity?.amount_paid === 'number'
          ? orderEntity.amount_paid
          : typeof orderEntity?.amount === 'number'
            ? orderEntity.amount
            : null;
    if (
      capturedAmountPaise === null ||
      !Number.isFinite(capturedAmountPaise) ||
      capturedAmountPaise !== targetPayment.amountPaise
    ) {
      logWarn('razorpay.webhook_amount_mismatch', {
        eventId: eventIdHeader,
        eventName,
        paymentId: targetPayment.id,
        expectedAmountPaise: targetPayment.amountPaise,
        capturedAmountPaise,
      });
      return { duplicate: false, ignored: true };
    }

    const expectedCurrency = (targetPayment.currency || 'INR').trim().toUpperCase();
    const capturedCurrency = (paymentEntity?.currency ?? orderEntity?.currency)
      ?.trim()
      .toUpperCase();
    if (capturedCurrency && capturedCurrency !== expectedCurrency) {
      logWarn('razorpay.webhook_currency_mismatch', {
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
      razorpayPaymentId: rzpPaymentId ?? targetPayment.razorpayPaymentId,
      gatewayStatus: 'captured',
      paymentStatus: 'Paid',
      paymentChannel: paymentEntity?.method ?? targetPayment.paymentChannel,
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

  if (eventName === 'payment.failed') {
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
    await store.updatePayment(targetPayment.id, {
      razorpayPaymentId: rzpPaymentId ?? targetPayment.razorpayPaymentId,
      gatewayStatus: 'failed',
      paymentStatus: 'Failed',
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

  if (eventName === 'refund.created' || eventName === 'refund.processed') {
    const refundId = (refundEntity?.id ?? '').trim();
    const refundAmount = Math.max(0, Math.round(refundEntity?.amount ?? 0));

    if (refundAmount <= 0) {
      return { duplicate: false, ignored: true };
    }

    // Refund-level idempotency across admin-initiated refunds, refund.created, and refund.processed
    if (refundId) {
      const alreadyLastRefund = targetPayment.lastRefundId === refundId;
      const claimedRefund =
        !alreadyLastRefund &&
        (await store.claimWebhookEvent({
          eventId: `refund_applied:${refundId}`,
          eventName: `${eventName}:refund`,
          razorpayOrderId: rzpOrderId,
          razorpayPaymentId: rzpPaymentId,
          eventCreatedAt: incomingCreatedAt,
          processedAt: nowIso,
        }));

      if (!claimedRefund) {
        await store.updatePayment(targetPayment.id, {
          lastWebhookEventId: eventIdHeader,
          lastEventCreatedAt: incomingCreatedAt,
          updatedAt: nowIso,
        });
        return { duplicate: false, ignored: true };
      }
    }

    const nextRefundedTotal = Math.min(
      targetPayment.amountPaise,
      targetPayment.refundedAmountPaise + refundAmount
    );
    const refundState = deriveRefundState(
      targetPayment.amountPaise,
      nextRefundedTotal,
      eventName === 'refund.created'
    );

    if (
      !canTransitionPaymentStatus(
        currentStatus,
        refundState.paymentStatus,
        targetPayment.lastEventCreatedAt ?? undefined,
        incomingCreatedAt
      )
    ) {
      return { duplicate: false, ignored: true };
    }

    await store.updatePayment(targetPayment.id, {
      gatewayStatus:
        refundState.paymentStatus === 'Refunded'
          ? 'refunded'
          : targetPayment.gatewayStatus,
      paymentStatus: refundState.paymentStatus,
      refundStatus: refundState.refundStatus,
      refundType: refundState.refundType,
      refundedAmountPaise: refundState.refundedAmount,
      lastRefundId: refundId || targetPayment.lastRefundId,
      lastWebhookEventId: eventIdHeader,
      lastEventCreatedAt: incomingCreatedAt,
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

export async function razorpayWebhookHandler(req: Request, res: Response): Promise<void> {
  const { webhookSecret } = getRazorpayServerConfig();
  if (!webhookSecret) {
    res.status(503).json({
      code: 'WEBHOOK_NOT_CONFIGURED',
      message: 'RAZORPAY_WEBHOOK_SECRET is not configured.',
    });
    return;
  }

  const signatureHeader =
    (req.headers['x-razorpay-signature'] as string | undefined) ?? '';
  const rawBody = Buffer.isBuffer(req.body)
    ? req.body
    : Buffer.from(typeof req.body === 'string' ? req.body : '', 'utf8');

  if (!timingSafeHmacVerify(rawBody, signatureHeader, webhookSecret)) {
    logSecurityEvent('security.webhook_invalid_signature', req);
    res.status(401).json({
      code: 'INVALID_WEBHOOK_SIGNATURE',
      message: 'Invalid Razorpay webhook signature.',
    });
    return;
  }

  let payload: RazorpayWebhookPayload;

  try {
    payload = JSON.parse(rawBody.toString('utf8'));
  } catch {
    res.status(400).json({ code: 'INVALID_JSON', message: 'Malformed webhook body.' });
    return;
  }

  const eventName = payload.event ?? '';
  const incomingCreatedAt =
    typeof payload.created_at === 'number'
      ? payload.created_at
      : Math.floor(Date.now() / 1000);
  const paymentEntity = payload.payload?.payment?.entity;
  const orderEntity = payload.payload?.order?.entity;
  const refundEntity = payload.payload?.refund?.entity;

  const eventIdHeader =
    (req.headers['x-razorpay-event-id'] as string | undefined)?.trim() ||
    `${eventName}:${paymentEntity?.id || refundEntity?.id || orderEntity?.id || 'unknown'}:${incomingCreatedAt}`;

  try {
    const outcome = await runMongoTransaction(async (session) =>
      processRazorpayWebhook(await createMongoWebhookStore(session), {
        eventIdHeader,
        payload,
      })
    );

    if (!outcome.duplicate && !outcome.ignored) {
      const rzpOrderId = paymentEntity?.order_id || orderEntity?.id || null;
      const rzpPaymentId = paymentEntity?.id || refundEntity?.payment_id || null;

      if (
        eventName === 'payment.captured' ||
        eventName === 'order.paid' ||
        eventName === 'refund.created' ||
        eventName === 'refund.processed'
      ) {
        void (async () => {
          const cols = await getCols();
          const payRow = rzpPaymentId
            ? await cols.payments.findOne(
                { razorpayPaymentId: rzpPaymentId },
                { projection: { _id: 0, orderId: 1 } }
              )
            : rzpOrderId
              ? await cols.payments.findOne(
                  { razorpayOrderId: rzpOrderId },
                  { projection: { _id: 0, orderId: 1 } }
                )
              : null;

          if (!payRow) return;
          const [hydrated, active] = await Promise.all([
            hydrateSerializedOrder(payRow.orderId),
            getActiveStoreSettings(),
          ]);
          if (!hydrated || !hydrated.customerEmail) return;

          if (eventName === 'payment.captured' || eventName === 'order.paid') {
            await dispatchIdempotentTransactionalEmail({
              dedupKey: `email:order_confirmed:${hydrated.id}`,
              eventName: 'email.order_confirmed',
              to: hydrated.customerEmail,
              content: buildOrderConfirmedEmail({
                order: hydrated,
                storeName: active.settings.storeName,
                supportEmail: active.settings.supportEmail,
              }),
            });
          } else if (refundEntity?.id && (refundEntity.amount ?? 0) > 0) {
            const refundId = refundEntity.id.trim();
            const amountRupees = Math.round(refundEntity.amount ?? 0) / 100;
            const statusText = eventName === 'refund.processed' ? 'Processed' : 'Initiated';
            await dispatchIdempotentTransactionalEmail({
              dedupKey: `email:refund:${hydrated.id}:${refundId}:${statusText.toLowerCase()}`,
              eventName: `email.refund_${statusText.toLowerCase()}`,
              to: hydrated.customerEmail,
              content: buildRefundUpdateEmail({
                order: hydrated,
                refundId,
                amountRupees,
                refundStatus: statusText,
                storeName: active.settings.storeName,
                supportEmail: active.settings.supportEmail,
              }),
            });
          }
        })().catch(() => {});
      }
    }

    res.status(200).json({ ok: true, ...outcome });
  } catch (err) {
    logError('razorpay.webhook_processing_error', err, {
      eventName,
      eventId: eventIdHeader,
    });
    res
      .status(500)
      .json({ code: 'WEBHOOK_ERROR', message: 'Internal error processing webhook.' });
  }
}

export default createOrderRouter();
