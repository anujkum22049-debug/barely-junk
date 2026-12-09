import type {
  Order,
  Product,
  ProductReview,
  ProductReviewSummary,
  ReviewEligibilityItem,
  ReviewRating,
} from './types.ts';

export const REVIEW_SNOOZE_DAYS = 7;
export const REVIEW_SNOOZE_MS = REVIEW_SNOOZE_DAYS * 24 * 60 * 60 * 1000;

export function computeSnoozeUntil(nowMs: number = Date.now()): number {
  return nowMs + REVIEW_SNOOZE_MS;
}

export function formatReviewDate(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) {
    return isoDate;
  }
  return parsed.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export interface ReviewFormInput {
  rating: number;
}

export interface ReviewValidationResult {
  valid: boolean;
  errors: {
    rating?: string;
  };
  sanitized?: {
    rating: ReviewRating;
  };
}

export function validateReviewInput(input: ReviewFormInput): ReviewValidationResult {
  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
    return {
      valid: false,
      errors: {
        rating: 'Please select a star rating from 1 to 5.',
      },
    };
  }

  return {
    valid: true,
    errors: {},
    sanitized: {
      rating: input.rating as ReviewRating,
    },
  };
}

function doesOrderQualifyForReview(order: Order, customerEmail?: string): boolean {
  if (order.status !== 'Completed') {
    return false;
  }
  if (order.isTestOrder || order.paymentStatus === 'NOT CHARGED') {
    return false;
  }

  const normalizedEmail = customerEmail?.trim().toLowerCase();
  if (
    normalizedEmail &&
    order.customerEmail &&
    order.customerEmail.trim().toLowerCase() !== normalizedEmail
  ) {
    return false;
  }

  return true;
}

export function isProductEligibleForReview(
  orders: Order[],
  productId: string,
  customerEmail?: string
): boolean {
  if (!productId) return false;

  return orders.some(
    (order) =>
      doesOrderQualifyForReview(order, customerEmail) &&
      order.items.some(
        (item) => item.productId === productId && item.quantity > 0
      )
  );
}

export function getEligibleProductsForReview(
  orders: Order[],
  customerReviews: ProductReview[],
  products: Array<Pick<Product, 'id' | 'name' | 'image'>>,
  customerEmail?: string
): ReviewEligibilityItem[] {
  const reviewByProductId = new Map<string, ProductReview>();
  for (const rev of customerReviews) {
    reviewByProductId.set(rev.productId, rev);
  }

  const eligibleMap = new Map<string, ReviewEligibilityItem>();

  for (const order of orders) {
    if (!doesOrderQualifyForReview(order, customerEmail)) {
      continue;
    }

    const completedAt = order.updatedAt ?? order.createdAt ?? order.placedAt;

    for (const item of order.items) {
      if (item.quantity <= 0) continue;

      const existingEntry = eligibleMap.get(item.productId);
      if (existingEntry) {
        const existingTs = Date.parse(existingEntry.completedAt) || 0;
        const nextTs = Date.parse(completedAt) || 0;
        if (nextTs > existingTs) {
          eligibleMap.set(item.productId, {
            ...existingEntry,
            orderId: order.id,
            orderPlacedAt: order.placedAt,
            completedAt,
          });
        }
        continue;
      }

      const catalogProduct = products.find((p) => p.id === item.productId);
      eligibleMap.set(item.productId, {
        productId: item.productId,
        productName: catalogProduct?.name || item.name,
        productImage: catalogProduct?.image || item.image,
        orderId: order.id,
        orderPlacedAt: order.placedAt,
        completedAt,
        existingReview: reviewByProductId.get(item.productId),
      });
    }
  }

  return Array.from(eligibleMap.values()).sort((a, b) => {
    const aTime = Date.parse(a.completedAt) || 0;
    const bTime = Date.parse(b.completedAt) || 0;
    return bTime - aTime;
  });
}

export function getNextReminderCandidate(
  eligibleItems: ReviewEligibilityItem[],
  snoozedUntilByProduct: Record<string, number>,
  nowMs: number = Date.now()
): ReviewEligibilityItem | null {
  for (const item of eligibleItems) {
    if (item.existingReview) {
      continue;
    }
    const snoozedUntil = snoozedUntilByProduct[item.productId] ?? 0;
    if (snoozedUntil > nowMs) {
      continue;
    }
    return item;
  }
  return null;
}

export function calculateProductReviewSummary(
  productId: string,
  allReviews: ProductReview[]
): ProductReviewSummary {
  const distribution: Record<ReviewRating, number> = {
    5: 0,
    4: 0,
    3: 0,
    2: 0,
    1: 0,
  };

  const approvedReviews = allReviews
    .filter((review) => review.productId === productId && review.status === 'Approved')
    .sort((a, b) => {
      const aTs = Date.parse(a.createdAt) || 0;
      const bTs = Date.parse(b.createdAt) || 0;
      return bTs - aTs;
    });

  let ratingSum = 0;
  for (const review of approvedReviews) {
    const clamped = Math.min(5, Math.max(1, Math.round(review.rating))) as ReviewRating;
    distribution[clamped] += 1;
    ratingSum += clamped;
  }

  const totalReviews = approvedReviews.length;
  const averageRating =
    totalReviews > 0 ? Math.round((ratingSum / totalReviews) * 10) / 10 : 0;

  return {
    productId,
    averageRating,
    totalReviews,
    distribution,
    reviews: approvedReviews,
  };
}

export interface ProductReviewCounts {
  averageRating: number;
  reviewCount: number;
}

/**
 * Aggregates public product review counts and average ratings per productId.
 * Strictly counts reviews with status === 'Approved'; Pending/Rejected are excluded.
 */
export function aggregateApprovedReviewStatsByProduct(
  reviews: Array<{ productId: string; status: string; rating: number }>
): Record<string, ProductReviewCounts> {
  const buckets = new Map<string, { sum: number; count: number }>();

  for (const review of reviews) {
    if (review.status !== 'Approved') continue;
    const clamped = Math.min(5, Math.max(1, Math.round(review.rating)));
    const bucket = buckets.get(review.productId) ?? { sum: 0, count: 0 };
    bucket.sum += clamped;
    bucket.count += 1;
    buckets.set(review.productId, bucket);
  }

  const out: Record<string, ProductReviewCounts> = {};
  for (const [productId, bucket] of buckets.entries()) {
    out[productId] = {
      averageRating:
        bucket.count > 0 ? Math.round((bucket.sum / bucket.count) * 10) / 10 : 0,
      reviewCount: bucket.count,
    };
  }
  return out;
}
