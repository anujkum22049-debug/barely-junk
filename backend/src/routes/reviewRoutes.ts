import crypto from 'node:crypto';
import { type RequestHandler, Router } from 'express';
import { z } from 'zod';
import {
  computeSnoozeUntil,
  getEligibleProductsForReview,
  validateReviewInput,
} from '../../../shared/reviewLogic.ts';
import type { MongoCollections } from '../db/collections.ts';
import { getCols, runMongoTransaction } from '../db/mongodb.ts';
import { createDbRateLimitMiddleware } from '../services/dbRateLimitAndLocks.ts';
import { type AuthRequest, requireAuth } from '../middleware/auth.ts';
import { serializeOrder, serializeReview } from '../services/serializers.ts';
import { computeLiveProductRatingSummary } from '../services/reviewStats.ts';

export const createReviewSchema = z
  .object({
    productId: z.string().trim().min(1).max(128),
    orderId: z.string().trim().min(1).max(128),
    rating: z.number().int().min(1).max(5),
  })
  .strict();

export const updateReviewSchema = z
  .object({
    rating: z.number().int().min(1).max(5),
  })
  .strict();

export const snoozeSchema = z
  .object({
    productId: z.string().trim().min(1).max(128),
  })
  .strict();

function isMongoDuplicateKeyError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 11000
  );
}

export interface ReviewRouterDeps {
  getCols?: () => Promise<MongoCollections>;
  runMongoTransaction?: typeof runMongoTransaction;
  requireAuthMiddleware?: RequestHandler;
  rateLimitMiddleware?: RequestHandler;
}

export function createReviewRouter(deps: ReviewRouterDeps = {}): Router {
  const router = Router();
  const resolveCols = deps.getCols ?? getCols;
  const execTransaction = deps.runMongoTransaction ?? runMongoTransaction;
  const authGuard = deps.requireAuthMiddleware ?? requireAuth;
  const mutationLimiter =
    deps.rateLimitMiddleware ??
    createDbRateLimitMiddleware({
      prefix: 'review_mutation',
      windowMs: 15 * 60 * 1000,
      max: 25,
      code: 'RATE_LIMITED',
      message: 'Too many rating submissions. Please try again later.',
      keyGenerator: (req) => (req as AuthRequest).auth?.user.id || req.ip || 'unknown',
    });

  async function loadLightweightCatalogProducts() {
    const cols = await resolveCols();
    const productRows = await cols.products
      .find({}, { projection: { _id: 0, id: 1, name: 1, imageKey: 1 } })
      .toArray();
    return productRows.map((p) => ({
      id: p.id,
      name: p.name,
      image: p.imageKey,
    }));
  }

  router.get('/my', authGuard, async (req: AuthRequest, res, next) => {
    try {
      const user = req.auth!.user;
      const cols = await resolveCols();

      const [userReviewRows, completedOrderRows, snoozeRows, catalogProducts] =
        await Promise.all([
          cols.reviews
            .find({ userId: user.id }, { projection: { _id: 0 } })
            .sort({ createdAt: -1 })
            .toArray(),
          cols.orders
            .find(
              {
                userId: user.id,
                status: 'Completed',
                isTestOrder: { $ne: true },
                paymentStatus: { $ne: 'NOT CHARGED' },
              },
              { projection: { _id: 0 } }
            )
            .toArray(),
          cols.reviewSnoozes
            .find({ userId: user.id }, { projection: { _id: 0 } })
            .toArray(),
          loadLightweightCatalogProducts(),
        ]);

      const serializedReviews = userReviewRows.map((rev) =>
        serializeReview(
          rev,
          { name: user.name, email: user.email },
          { includePrivateFields: true }
        )
      );

      const completedOrderIds = completedOrderRows.map((o) => o.id);
      const completedItems =
        completedOrderIds.length > 0
          ? await cols.orderItems
              .find({ orderId: { $in: completedOrderIds } }, { projection: { _id: 0 } })
              .toArray()
          : [];

      const itemsByOrder = new Map<string, typeof completedItems>();
      for (const item of completedItems) {
        const list = itemsByOrder.get(item.orderId) ?? [];
        list.push(item);
        itemsByOrder.set(item.orderId, list);
      }

      const serializedCompletedOrders = completedOrderRows.map((orderRow) =>
        serializeOrder(orderRow, itemsByOrder.get(orderRow.id) ?? [], null, {
          name: user.name,
          email: user.email,
          phone: user.phone,
        })
      );

      const eligibleItems = getEligibleProductsForReview(
        serializedCompletedOrders,
        serializedReviews,
        catalogProducts,
        user.email
      );

      const snoozedUntilByProduct: Record<string, number> = {};
      for (const s of snoozeRows) {
        snoozedUntilByProduct[s.productId] = s.snoozedUntilMs;
      }

      res.json({
        reviews: serializedReviews,
        eligibleItems,
        snoozedUntilByProduct,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/', authGuard, mutationLimiter, async (req: AuthRequest, res, next) => {
    try {
      const parsed = createReviewSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message:
            parsed.error.issues[0]?.message ||
            'Please select a star rating between 1 and 5.',
        });
        return;
      }

      const validation = validateReviewInput({ rating: parsed.data.rating });
      if (!validation.valid || !validation.sanitized) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message:
            validation.errors.rating || 'Please select a star rating from 1 to 5.',
        });
        return;
      }

      const user = req.auth!.user;
      const { productId, orderId } = parsed.data;
      const cols = await resolveCols();

      const orderRow = await cols.orders.findOne(
        { id: orderId, userId: user.id },
        { projection: { _id: 0 } }
      );

      if (!orderRow) {
        res.status(403).json({
          code: 'ORDER_NOT_OWNED',
          message: 'You can only rate products from your own completed orders.',
        });
        return;
      }

      if (orderRow.isTestOrder || orderRow.paymentStatus === 'NOT CHARGED') {
        res.status(403).json({
          code: 'TEST_ORDER_INELIGIBLE',
          message: 'Test orders are not eligible for verified customer ratings.',
        });
        return;
      }

      if (orderRow.status !== 'Completed' || orderRow.inventoryStatus === 'released') {
        res.status(403).json({
          code: 'ORDER_NOT_COMPLETED',
          message: 'Only Completed orders are eligible for product ratings.',
        });
        return;
      }

      const [productRow, purchasedLine] = await Promise.all([
        cols.products.findOne(
          { id: productId },
          { projection: { _id: 0, id: 1 } }
        ),
        cols.orderItems.findOne(
          { orderId, productId },
          { projection: { _id: 0 } }
        ),
      ]);

      if (!productRow) {
        res.status(404).json({
          code: 'PRODUCT_NOT_FOUND',
          message: 'Product not found.',
        });
        return;
      }

      if (!purchasedLine || purchasedLine.quantity <= 0) {
        res.status(403).json({
          code: 'PRODUCT_NOT_PURCHASED',
          message: 'This product was not found in the completed order.',
        });
        return;
      }

      const duplicate = await cols.reviews.findOne(
        { userId: user.id, productId },
        { projection: { _id: 0, id: 1 } }
      );

      if (duplicate) {
        res.status(409).json({
          code: 'REVIEW_EXISTS',
          message:
            'You have already rated this product. You can update your star rating instead.',
        });
        return;
      }

      const nowIso = new Date().toISOString();
      const reviewId = `rev_${crypto.randomUUID()}`;

      let createdRow;
      try {
        createdRow = await execTransaction(async (session) => {
          const reviewDoc = {
            id: reviewId,
            productId,
            userId: user.id,
            orderId,
            rating: validation.sanitized!.rating,
            title: null,
            comment: '',
            status: 'Approved',
            verifiedPurchase: true,
            moderationNote: null,
            moderatedByUserId: null,
            moderatedAt: null,
            createdAt: nowIso,
            updatedAt: nowIso,
          };
          await cols.reviews.insertOne({ ...reviewDoc }, { session });
          await cols.reviewSnoozes.deleteMany(
            { userId: user.id, productId },
            { session }
          );
          return reviewDoc;
        });
      } catch (err) {
        if (isMongoDuplicateKeyError(err)) {
          res.status(409).json({
            code: 'REVIEW_EXISTS',
            message:
              'You have already rated this product. You can update your star rating instead.',
          });
          return;
        }
        throw err;
      }

      const { summary, productRating } = await computeLiveProductRatingSummary(
        productId,
        cols
      );

      res.status(201).json({
        review: serializeReview(
          createdRow,
          { name: user.name, email: user.email },
          { includePrivateFields: true }
        ),
        summary,
        productRating,
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/:reviewId',
    authGuard,
    mutationLimiter,
    async (req: AuthRequest, res, next) => {
      try {
        const reviewId = (req.params.reviewId ?? '').trim();
        if (!reviewId || reviewId.length > 128) {
          res.status(400).json({
            code: 'VALIDATION_ERROR',
            message: 'Valid rating ID is required.',
          });
          return;
        }

        const parsed = updateReviewSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            code: 'VALIDATION_ERROR',
            message:
              parsed.error.issues[0]?.message ||
              'Please select a star rating between 1 and 5.',
          });
          return;
        }

        const validation = validateReviewInput({ rating: parsed.data.rating });
        if (!validation.valid || !validation.sanitized) {
          res.status(400).json({
            code: 'VALIDATION_ERROR',
            message:
              validation.errors.rating || 'Please select a star rating from 1 to 5.',
          });
          return;
        }

        const cols = await resolveCols();
        const user = req.auth!.user;
        const existing = await cols.reviews.findOne(
          { id: reviewId, userId: user.id },
          { projection: { _id: 0 } }
        );

        if (!existing) {
          res.status(404).json({ code: 'REVIEW_NOT_FOUND', message: 'Rating not found.' });
          return;
        }

        if (existing.status === 'Rejected') {
          res.status(403).json({
            code: 'RATING_HIDDEN_BY_ADMIN',
            message:
              'This rating was hidden by store moderation and cannot be modified.',
          });
          return;
        }

        const backingOrder = await cols.orders.findOne(
          { id: existing.orderId, userId: user.id },
          {
            projection: {
              _id: 0,
              id: 1,
              status: 1,
              inventoryStatus: 1,
              isTestOrder: 1,
              paymentStatus: 1,
            },
          }
        );
        if (
          !backingOrder ||
          backingOrder.isTestOrder ||
          backingOrder.paymentStatus === 'NOT CHARGED' ||
          backingOrder.status !== 'Completed' ||
          backingOrder.inventoryStatus === 'released'
        ) {
          res.status(403).json({
            code: 'ORDER_NOT_COMPLETED',
            message: 'Only ratings linked to Completed orders can be updated.',
          });
          return;
        }

        const nowIso = new Date().toISOString();
        const updated = await cols.reviews.findOneAndUpdate(
          { id: reviewId, userId: user.id },
          {
            $set: {
              rating: validation.sanitized.rating,
              title: null,
              comment: '',
              status: 'Approved',
              updatedAt: nowIso,
            },
          },
          { returnDocument: 'after', projection: { _id: 0 } }
        );

        if (!updated) {
          res.status(404).json({ code: 'REVIEW_NOT_FOUND', message: 'Rating not found.' });
          return;
        }

        const { summary, productRating } = await computeLiveProductRatingSummary(
          updated.productId,
          cols
        );

        res.json({
          review: serializeReview(
            updated,
            { name: user.name, email: user.email },
            { includePrivateFields: true }
          ),
          summary,
          productRating,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    '/snooze',
    authGuard,
    mutationLimiter,
    async (req: AuthRequest, res, next) => {
      try {
        const parsed = snoozeSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            code: 'VALIDATION_ERROR',
            message: 'Valid productId is required.',
          });
          return;
        }

        const userId = req.auth!.user.id;
        const { productId } = parsed.data;
        const cols = await resolveCols();

        const productRow = await cols.products.findOne(
          { id: productId },
          { projection: { _id: 0, id: 1 } }
        );
        if (!productRow) {
          res.status(404).json({
            code: 'PRODUCT_NOT_FOUND',
            message: 'Product not found.',
          });
          return;
        }

        const snoozedUntilMs = computeSnoozeUntil();
        const nowIso = new Date().toISOString();

        await cols.reviewSnoozes.updateOne(
          { userId, productId },
          {
            $set: {
              snoozedUntilMs,
              updatedAt: nowIso,
            },
            $setOnInsert: {
              id: `snz_${crypto.randomUUID()}`,
              userId,
              productId,
            },
          },
          { upsert: true }
        );

        res.json({ ok: true, productId, snoozedUntilMs });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

export default createReviewRouter();
