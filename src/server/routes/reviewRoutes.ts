import crypto from 'node:crypto';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  orderItems,
  orders,
  products,
  productVariants,
  reviews,
  reviewSnoozes,
} from '../../db/schema.ts';
import {
  computeSnoozeUntil,
  getEligibleProductsForReview,
  validateReviewInput,
} from '../../services/reviewService.ts';
import { type AuthRequest, requireAuth } from '../middleware/auth.ts';
import { serializeOrder, serializeProduct, serializeReview } from '../serializers.ts';

const router = Router();

const reviewMutationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    code: 'RATE_LIMITED',
    message: 'Too many review submissions. Please try again later.',
  },
});

async function loadAllCatalogProducts() {
  const productRows = await db.select().from(products);
  const variantRows = await db.select().from(productVariants);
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

    const userReviewRows = await db
      .select()
      .from(reviews)
      .where(eq(reviews.userId, user.id))
      .orderBy(desc(reviews.createdAt));

    const serializedReviews = userReviewRows.map((rev) =>
      serializeReview(
        rev,
        { name: user.name, email: user.email },
        { includePrivateFields: true }
      )
    );

    const completedOrderRows = await db
      .select()
      .from(orders)
      .where(and(eq(orders.userId, user.id), eq(orders.status, 'Completed')));

    const completedOrderIds = completedOrderRows.map((o) => o.id);
    const completedItems =
      completedOrderIds.length > 0
        ? await db
            .select()
            .from(orderItems)
            .where(inArray(orderItems.orderId, completedOrderIds))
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

    const catalogProducts = await loadAllCatalogProducts();
    const eligibleItems = getEligibleProductsForReview(
      serializedCompletedOrders,
      serializedReviews,
      catalogProducts,
      user.email
    );

    const snoozeRows = await db
      .select()
      .from(reviewSnoozes)
      .where(eq(reviewSnoozes.userId, user.id));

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

    const [orderRow] = await db
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, user.id)))
      .limit(1);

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

    const [purchasedLine] = await db
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.orderId, orderId), eq(orderItems.productId, productId)))
      .limit(1);

    if (!purchasedLine || purchasedLine.quantity <= 0) {
      res.status(403).json({
        code: 'PRODUCT_NOT_PURCHASED',
        message: 'This product was not found in the completed order.',
      });
      return;
    }

    const [duplicate] = await db
      .select({ id: reviews.id })
      .from(reviews)
      .where(and(eq(reviews.userId, user.id), eq(reviews.productId, productId)))
      .limit(1);

    if (duplicate) {
      res.status(409).json({
        code: 'REVIEW_EXISTS',
        message: 'You have already reviewed this product. Edit it from My Reviews.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const reviewId = `rev_${crypto.randomUUID()}`;

    const createdRow = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(reviews)
        .values({
          id: reviewId,
          productId,
          userId: user.id,
          orderId,
          rating: validation.sanitized!.rating,
          title: validation.sanitized!.title ?? null,
          comment: validation.sanitized!.comment,
          status: 'Pending',
          verifiedPurchase: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .returning();

      await tx
        .delete(reviewSnoozes)
        .where(
          and(eq(reviewSnoozes.userId, user.id), eq(reviewSnoozes.productId, productId))
        );

      return inserted;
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

      const user = req.auth!.user;
      const [existing] = await db
        .select()
        .from(reviews)
        .where(and(eq(reviews.id, reviewId), eq(reviews.userId, user.id)))
        .limit(1);

      if (!existing) {
        res.status(404).json({ code: 'REVIEW_NOT_FOUND', message: 'Review not found.' });
        return;
      }

      const nowIso = new Date().toISOString();
      const [updated] = await db
        .update(reviews)
        .set({
          rating: validation.sanitized.rating,
          title: validation.sanitized.title ?? null,
          comment: validation.sanitized.comment,
          status: 'Pending',
          moderationNote: null,
          moderatedByUserId: null,
          moderatedAt: null,
          updatedAt: nowIso,
        })
        .where(and(eq(reviews.id, reviewId), eq(reviews.userId, user.id)))
        .returning();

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

    await db
      .insert(reviewSnoozes)
      .values({
        userId,
        productId,
        snoozedUntilMs,
        updatedAt: nowIso,
      })
      .onConflictDoUpdate({
        target: [reviewSnoozes.userId, reviewSnoozes.productId],
        set: {
          snoozedUntilMs,
          updatedAt: nowIso,
        },
      });

    res.json({ ok: true, productId, snoozedUntilMs });
  } catch (err) {
    next(err);
  }
});

export default router;
