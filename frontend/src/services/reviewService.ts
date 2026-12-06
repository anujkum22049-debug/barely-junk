import type {
  Order,
  Product,
  ProductReview,
  ProductReviewSummary,
  ReviewEligibilityItem,
  ReviewRating,
} from '../types.ts';
import { apiRequest, isApiConfigured } from './apiClient.ts';

export const REVIEW_SNOOZE_DAYS = 7;
export const REVIEW_SNOOZE_MS = REVIEW_SNOOZE_DAYS * 24 * 60 * 60 * 1000;
export const MIN_REVIEW_COMMENT_LENGTH = 10;
export const MAX_REVIEW_COMMENT_LENGTH = 1000;
export const MAX_REVIEW_TITLE_LENGTH = 100;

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
// Input Validation
// ---------------------------------------------------------------------------

export interface ReviewFormInput {
  rating: number;
  title?: string;
  comment: string;
}

export interface ReviewValidationResult {
  valid: boolean;
  errors: {
    rating?: string;
    title?: string;
    comment?: string;
  };
  sanitized?: {
    rating: ReviewRating;
    title?: string;
    comment: string;
  };
}

function stripReviewControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) {
      out += value[i];
    }
  }
  return out;
}

export function validateReviewInput(input: ReviewFormInput): ReviewValidationResult {
  const errors: ReviewValidationResult['errors'] = {};

  if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) {
    errors.rating = 'Please select a star rating from 1 to 5.';
  }

  const trimmedTitle = stripReviewControlChars(input.title ?? '').trim();
  if (trimmedTitle.length > MAX_REVIEW_TITLE_LENGTH) {
    errors.title = `Review title must be ${MAX_REVIEW_TITLE_LENGTH} characters or less.`;
  }

  const trimmedComment = stripReviewControlChars(input.comment).trim();
  if (!trimmedComment) {
    errors.comment = 'Please share a few words about your snack experience.';
  } else if (trimmedComment.length < MIN_REVIEW_COMMENT_LENGTH) {
    errors.comment = `Please write at least ${MIN_REVIEW_COMMENT_LENGTH} characters.`;
  } else if (trimmedComment.length > MAX_REVIEW_COMMENT_LENGTH) {
    errors.comment = `Review must be ${MAX_REVIEW_COMMENT_LENGTH} characters or less.`;
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: {},
    sanitized: {
      rating: input.rating as ReviewRating,
      title: trimmedTitle || undefined,
      comment: trimmedComment,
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
 * Completed order ownership before accepting a review.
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
 * Resolves products eligible for review from Completed orders only.
 * Pending ('Order Placed'), 'Dispatched', or cancelled orders are excluded.
 * Note: Frontend eligibility is UX-only; backend must authoritatively enforce
 * Completed order ownership before persisting any review.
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
        // Keep the latest completed order timestamp for display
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
 * Selects at most ONE eligible unreviewed product whose 7-day snooze has expired.
 * Eligible products are surfaced one-by-one rather than flooding the customer.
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
 * Computes public review summary for a product.
 * SECURITY RULE: Only reviews with status === 'Approved' are included publicly.
 * Pending and Rejected reviews are strictly excluded from public counts & ratings.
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
// Future Backend API Contracts (No fake/demo verification on client)
// ---------------------------------------------------------------------------

export interface SubmitReviewRequest {
  productId: string;
  orderId: string;
  rating: ReviewRating;
  title?: string;
  comment: string;
}

export interface UpdateReviewRequest {
  rating: ReviewRating;
  title?: string;
  comment: string;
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
    // Do not bind a single consumer component's AbortSignal to the shared in-flight request
    // so unmounting one caller (e.g. SeoHead) never aborts the request for ProductDetailsPage.
    sharedPromise = apiRequest<ProductReviewsResponse>(
      `/api/products/${encodeURIComponent(productId)}/reviews`,
      { method: 'GET', skipAuthHeader: true }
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
  invalidatePublicProductReviewsCache(res.review?.productId);
  return res;
}
