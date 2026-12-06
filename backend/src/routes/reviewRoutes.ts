import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  computeSnoozeUntil,
  getEligibleProductsForReview,
  validateReviewInput,
} from '../../../shared/reviewLogic.ts';
import { getCols, runMongoTransaction } from '../db/mongodb.ts';
import { createDbRateLimitMiddleware } from '../services/dbRateLimitAndLocks.ts';
import { type AuthRequest, requireAuth } from '../middleware/auth.ts';
import { serializeOrder, serializeProduct, serializeReview } from '../services/serializers.ts';

const router = Router();

const reviewMutationLimiter = createDbRateLimitMiddleware({
  prefix: 'review_mutation',
  windowMs: 15 * 60 * 1000,
  max: 25,
  code: 'RATE_LIMITED',
  message: 'Too many review submissions. Please try again later.',
  keyGenerator: (req) => (req as AuthRequest).auth?.user.id || req.ip || 'unknown',
});

async function loadAllCatalogProducts() {
  const cols = await getCols();
  const [productRows, variantRows] = await Promise.all([
    cols.products.find({}, { projection: { _id: 0 } }).toArray(),
    cols.productVariants.find({}, { projection: { _id: 0 } }).toArray(),
  ]);
  const variantsByProduct = new Map<string, typeof variantRows>();
  for (const v of variantRows) {
    const list = variantsByProduct.get(v.productId) ?? [];
    list.push(v);
    variantsByProduct.set(v.productId, list);
  }
  return productRows.map((p) =>
    serializeProduct(p, variantsByProduct.get(p.id) ?? [])
  );
}

router.get('/my', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const user = req.auth!.user;
    const cols = await getCols();

    const [userReviewRows, completedOrderRows, snoozeRows, catalogProducts] =
      await Promise.all([
        cols.reviews
          .find({ userId: user.id }, { projection: { _id: 0 } })
          .sort({ createdAt: -1 })
          .toArray(),
        cols.orders
          .find({ userId: user.id, status: 'Completed' }, { projection: { _id: 0 } })
          .toArray(),
        cols.reviewSnoozes
          .find({ userId: user.id }, { projection: { _id: 0 } })
          .toArray(),
        loadAllCatalogProducts(),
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

const createReviewSchema = z.object({
  productId: z.string().trim().min(1).max(128),
  orderId: z.string().trim().min(1).max(128),
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(100).optional(),
  comment: z.string().trim().min(10).max(1000),
});

router.post('/', requireAuth, reviewMutationLimiter, async (req: AuthRequest, res, next) => {
  try {
    const parsed = createReviewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid review input.',
      });
      return;
    }

    const validation = validateReviewInput(parsed.data);
    if (!validation.valid || !validation.sanitized) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message:
          validation.errors.rating ||
          validation.errors.title ||
          validation.errors.comment ||
          'Invalid review input.',
      });
      return;
    }

    const user = req.auth!.user;
    const { productId, orderId } = parsed.data;
    const cols = await getCols();

    const orderRow = await cols.orders.findOne(
      { id: orderId, userId: user.id },
      { projection: { _id: 0 } }
    );

    if (!orderRow) {
      res.status(403).json({
        code: 'ORDER_NOT_OWNED',
        message: 'You can only review products from your own completed orders.',
      });
      return;
    }

    if (orderRow.status !== 'Completed') {
      res.status(403).json({
        code: 'ORDER_NOT_COMPLETED',
        message: 'Only Completed orders are eligible for product reviews.',
      });
      return;
    }

    const purchasedLine = await cols.orderItems.findOne(
      { orderId, productId },
      { projection: { _id: 0 } }
    );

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
        message: 'You have already reviewed this product. Edit it from My Reviews.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const reviewId = `rev_${crypto.randomUUID()}`;

    const createdRow = await runMongoTransaction(async (session) => {
      const reviewDoc = {
        id: reviewId,
        productId,
        userId: user.id,
        orderId,
        rating: validation.sanitized!.rating,
        title: validation.sanitized!.title ?? null,
        comment: validation.sanitized!.comment,
        status: 'Pending',
        verifiedPurchase: true,
        moderationNote: null,
        moderatedByUserId: null,
        moderatedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await cols.reviews.insertOne({ ...reviewDoc }, { session });
      await cols.reviewSnoozes.deleteMany({ userId: user.id, productId }, { session });
      return reviewDoc;
    });

    res.status(201).json({
      review: serializeReview(
        createdRow,
        { name: user.name, email: user.email },
        { includePrivateFields: true }
      ),
    });
  } catch (err) {
    next(err);
  }
});

const updateReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(100).optional(),
  comment: z.string().trim().min(10).max(1000),
});

router.patch(
  '/:reviewId',
  requireAuth,
  reviewMutationLimiter,
  async (req: AuthRequest, res, next) => {
    try {
      const reviewId = (req.params.reviewId ?? '').trim();
      const parsed = updateReviewSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid review update.',
        });
        return;
      }

      const validation = validateReviewInput(parsed.data);
      if (!validation.valid || !validation.sanitized) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: 'Invalid review rating or comment.',
        });
        return;
      }

      const cols = await getCols();
      const user = req.auth!.user;
      const nowIso = new Date().toISOString();
      const updated = await cols.reviews.findOneAndUpdate(
        { id: reviewId, userId: user.id },
        {
          $set: {
            rating: validation.sanitized.rating,
            title: validation.sanitized.title ?? null,
            comment: validation.sanitized.comment,
            status: 'Pending',
            moderationNote: null,
            moderatedByUserId: null,
            moderatedAt: null,
            updatedAt: nowIso,
          },
        },
        { returnDocument: 'after', projection: { _id: 0 } }
      );

      if (!updated) {
        res.status(404).json({ code: 'REVIEW_NOT_FOUND', message: 'Review not found.' });
        return;
      }

      res.json({
        review: serializeReview(
          updated,
          { name: user.name, email: user.email },
          { includePrivateFields: true }
        ),
      });
    } catch (err) {
      next(err);
    }
  }
);

const snoozeSchema = z.object({
  productId: z.string().trim().min(1).max(128),
});

router.post('/snooze', requireAuth, async (req: AuthRequest, res, next) => {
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
    const snoozedUntilMs = computeSnoozeUntil();
    const nowIso = new Date().toISOString();
    const cols = await getCols();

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
});

export default router;
