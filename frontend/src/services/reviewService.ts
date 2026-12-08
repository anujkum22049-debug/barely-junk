import type {
  Order,
  Product,
  ProductRatingSnapshot,
  ProductReview,
  ProductReviewSummary,
  ReviewEligibilityItem,
  ReviewRating,
} from '../types.ts';
import { apiRequest, isApiConfigured } from './apiClient.ts';

export const REVIEW_SNOOZE_DAYS = 7;
export const REVIEW_SNOOZE_MS = REVIEW_SNOOZE_DAYS * 24 * 60 * 60 * 1000;

export function isLiveReviewApiConfigured(): boolean {
  return isApiConfigured();
}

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

// ---------------------------------------------------------------------------
// Star-Only Input Validation
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Eligibility, Reminder Selection & Public Aggregation
// ---------------------------------------------------------------------------

function doesOrderQualifyForReview(order: Order, customerEmail?: string): boolean {
  if (order.status !== 'Completed') {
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

/**
 * Checks whether a customer has at least one 'Completed' order containing
 * the specified product. Pending ('Order Placed'), 'Dispatched', and
 * cancelled orders are excluded.
 * Note: Frontend eligibility is UX-only; backend must authoritatively enforce
 * Completed order ownership before accepting a rating.
 */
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

/**
 * Resolves products eligible for rating from Completed orders only.
 * Pending ('Order Placed'), 'Dispatched', or cancelled orders are excluded.
 * Note: Frontend eligibility is UX-only; backend must authoritatively enforce
 * Completed order ownership before persisting any rating.
 */
export function getEligibleProductsForReview(
  orders: Order[],
  customerReviews: ProductReview[],
  products: Product[],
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

/**
 * Selects at most ONE eligible unrated product whose 7-day snooze has expired.
 */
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

/**
 * Computes public rating summary for a product.
 * SECURITY RULE: Only ratings with status === 'Approved' are included publicly.
 * Pending and Rejected (hidden) ratings are strictly excluded from public counts & ratings.
 */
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

// ---------------------------------------------------------------------------
// API Contracts
// ---------------------------------------------------------------------------

export interface SubmitReviewRequest {
  productId: string;
  orderId: string;
  rating: ReviewRating;
}

export interface UpdateReviewRequest {
  rating: ReviewRating;
}

export interface ProductReviewsResponse {
  summary: ProductReviewSummary;
}

export interface MyReviewsResponse {
  reviews: ProductReview[];
  eligibleItems: ReviewEligibilityItem[];
}

export interface ReviewMutationResponse {
  review: ProductReview;
  summary?: ProductReviewSummary;
  productRating?: ProductRatingSnapshot;
}

const PUBLIC_REVIEWS_CACHE_TTL_MS = 30_000;
const PUBLIC_REVIEWS_CACHE_MAX_ENTRIES = 50;
const publicReviewsMemoryCache = new Map<
  string,
  { expiresAtMs: number; data: ProductReviewsResponse }
>();
const inFlightPublicReviews = new Map<string, Promise<ProductReviewsResponse>>();

export function invalidatePublicProductReviewsCache(productId?: string): void {
  if (productId) {
    publicReviewsMemoryCache.delete(productId);
    inFlightPublicReviews.delete(productId);
    return;
  }
  publicReviewsMemoryCache.clear();
  inFlightPublicReviews.clear();
}

export function seedPublicProductReviewsCache(
  productId: string,
  summary: ProductReviewSummary
): void {
  if (!productId) return;
  if (publicReviewsMemoryCache.size >= PUBLIC_REVIEWS_CACHE_MAX_ENTRIES) {
    const oldestKey = publicReviewsMemoryCache.keys().next().value;
    if (oldestKey) publicReviewsMemoryCache.delete(oldestKey);
  }
  publicReviewsMemoryCache.set(productId, {
    expiresAtMs: Date.now() + PUBLIC_REVIEWS_CACHE_TTL_MS,
    data: { summary },
  });
}

export async function fetchPublicProductReviews(
  productId: string,
  signal?: AbortSignal
): Promise<ProductReviewsResponse> {
  const now = Date.now();
  const cached = publicReviewsMemoryCache.get(productId);
  if (cached && cached.expiresAtMs > now) {
    return cached.data;
  }
  if (cached) {
    publicReviewsMemoryCache.delete(productId);
  }

  let sharedPromise = inFlightPublicReviews.get(productId);
  if (!sharedPromise) {
    sharedPromise = apiRequest<ProductReviewsResponse>(
      `/api/products/${encodeURIComponent(productId)}/reviews`,
      { method: 'GET', skipAuthHeader: true, cache: 'no-store' }
    )
      .then((res) => {
        if (publicReviewsMemoryCache.size >= PUBLIC_REVIEWS_CACHE_MAX_ENTRIES) {
          const oldestKey = publicReviewsMemoryCache.keys().next().value;
          if (oldestKey) publicReviewsMemoryCache.delete(oldestKey);
        }
        publicReviewsMemoryCache.set(productId, {
          expiresAtMs: Date.now() + PUBLIC_REVIEWS_CACHE_TTL_MS,
          data: res,
        });
        return res;
      })
      .finally(() => {
        inFlightPublicReviews.delete(productId);
      });
    inFlightPublicReviews.set(productId, sharedPromise);
  }

  if (!signal) {
    return sharedPromise;
  }

  return new Promise<ProductReviewsResponse>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    sharedPromise!
      .then((res) => {
        signal.removeEventListener('abort', onAbort);
        resolve(res);
      })
      .catch((err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      });
  });
}

export function fetchMyReviews(signal?: AbortSignal): Promise<MyReviewsResponse> {
  return apiRequest<MyReviewsResponse>('/api/reviews/my', {
    method: 'GET',
    cache: 'no-store',
    signal,
  });
}

export async function createReviewRequest(
  payload: SubmitReviewRequest,
  signal?: AbortSignal
): Promise<ReviewMutationResponse> {
  const res = await apiRequest<ReviewMutationResponse>('/api/reviews', {
    method: 'POST',
    body: payload,
    signal,
  });
  invalidatePublicProductReviewsCache(payload.productId);
  if (res.summary) {
    seedPublicProductReviewsCache(payload.productId, res.summary);
  }
  return res;
}

export async function updateReviewRequest(
  reviewId: string,
  payload: UpdateReviewRequest,
  signal?: AbortSignal
): Promise<ReviewMutationResponse> {
  const res = await apiRequest<ReviewMutationResponse>(
    `/api/reviews/${encodeURIComponent(reviewId)}`,
    {
      method: 'PATCH',
      body: payload,
      signal,
    }
  );
  const pid = res.review?.productId;
  invalidatePublicProductReviewsCache(pid);
  if (pid && res.summary) {
    seedPublicProductReviewsCache(pid, res.summary);
  }
  return res;
}
