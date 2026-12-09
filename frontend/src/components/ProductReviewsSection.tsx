import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  ShieldCheck,
  Star,
  XCircle,
} from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { Product, ProductReviewSummary, ReviewRating } from '../types';
import { checkBackendDatabaseReady } from '../services/apiClient';
import {
  fetchPublicProductReviews,
  formatReviewDate,
  isLiveReviewApiConfigured,
  isProductEligibleForReview,
  validateReviewInput,
} from '../services/reviewService';
import { StarRatingDisplay, StarRatingInput } from './StarRating';

interface ProductReviewsSectionProps {
  product: Product;
  isEligibleToReview?: boolean;
  onSummaryUpdated?: (summary: ProductReviewSummary) => void;
}

const STAR_LEVELS: ReviewRating[] = [5, 4, 3, 2, 1];

export const ProductReviewsSection: React.FC<ProductReviewsSectionProps> = ({
  product,
  isEligibleToReview,
  onSummaryUpdated,
}) => {
  const {
    isOnline,
    authLoading,
    isAuthenticated,
    user,
    orders,
    eligibleReviewItems,
    myReviewsLoading,
    getProductReviewSummary,
    getCustomerReviewForProduct,
    submitProductReview,
    editProductReview,
    navigate,
  } = useStore();

  const onSummaryUpdatedRef = useRef(onSummaryUpdated);
  onSummaryUpdatedRef.current = onSummaryUpdated;

  const customerReview = isAuthenticated
    ? getCustomerReviewForProduct(product.id)
    : undefined;

  const [selectedStars, setSelectedStars] = useState<number>(
    customerReview?.rating ?? 0
  );
  const [submitting, setSubmitting] = useState(false);
  const [ratingError, setRatingError] = useState('');
  const [submitSuccess, setSubmitSuccess] = useState('');
  const [liveSummary, setLiveSummary] = useState<ProductReviewSummary | null>(null);
  const [loadingLiveRatings, setLoadingLiveRatings] = useState(false);

  useEffect(() => {
    setLiveSummary(null);
    setRatingError('');
    setSubmitSuccess('');
    setSelectedStars(customerReview?.rating ?? 0);
  }, [product.id]);

  useEffect(() => {
    setSelectedStars(customerReview?.rating ?? 0);
  }, [customerReview?.id, customerReview?.rating]);

  useEffect(() => {
    if (!isOnline || !isLiveReviewApiConfigured()) {
      setLoadingLiveRatings(false);
      return;
    }

    const controller = new AbortController();
    let active = true;

    void checkBackendDatabaseReady().then((ready) => {
      if (!active || !ready || controller.signal.aborted) {
        return;
      }
      setLoadingLiveRatings(true);
      fetchPublicProductReviews(product.id, controller.signal)
        .then((res) => {
          if (active && !controller.signal.aborted && res?.summary) {
            const sanitizedSummary: ProductReviewSummary = {
              ...res.summary,
              reviews: res.summary.reviews.filter((r) => r.status === 'Approved'),
            };
            setLiveSummary(sanitizedSummary);
            onSummaryUpdatedRef.current?.(sanitizedSummary);
          }
        })
        .catch(() => {
          // Keep fallback summary gracefully if endpoint is unreachable
        })
        .finally(() => {
          if (active && !controller.signal.aborted) {
            setLoadingLiveRatings(false);
          }
        });
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [
    isOnline,
    product.id,
    customerReview?.status,
    customerReview?.rating,
    customerReview?.updatedAt,
  ]);

  const localSummary = getProductReviewSummary(product.id);
  const summary = liveSummary ?? localSummary;

  const hasCompletedPurchase =
    isEligibleToReview !== undefined
      ? isEligibleToReview
      : isAuthenticated &&
        (eligibleReviewItems.some((item) => item.productId === product.id) ||
          isProductEligibleForReview(orders, product.id, user.email));

  const activeOrderForProduct = useMemo(() => {
    if (!isAuthenticated || hasCompletedPurchase) return undefined;
    return orders.find(
      (order) =>
        order.status !== 'Completed' &&
        order.status !== 'Cancelled' &&
        order.items.some((item) => item.productId === product.id && item.quantity > 0)
    );
  }, [hasCompletedPurchase, isAuthenticated, orders, product.id]);

  const canRateNew = Boolean(hasCompletedPurchase && !customerReview);
  const isHiddenByModeration = customerReview?.status === 'Rejected';
  const canEditExisting = Boolean(customerReview && !isHiddenByModeration);
  const showInteractiveRatingCard = canRateNew || Boolean(customerReview);

  const handleRatingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || isHiddenByModeration) return;

    const validation = validateReviewInput({ rating: selectedStars });
    if (!validation.valid || !validation.sanitized) {
      setRatingError(
        validation.errors.rating || 'Please select a star rating from 1 to 5.'
      );
      setSubmitSuccess('');
      return;
    }

    setRatingError('');
    setSubmitSuccess('');
    setSubmitting(true);

    try {
      const res = customerReview
        ? await editProductReview(customerReview.id, {
            rating: validation.sanitized.rating,
          })
        : await submitProductReview(product.id, {
            rating: validation.sanitized.rating,
          });

      if (!res.ok) {
        setRatingError(res.message);
        return;
      }

      if (res.summary) {
        const sanitizedSummary: ProductReviewSummary = {
          ...res.summary,
          reviews: res.summary.reviews.filter((r) => r.status === 'Approved'),
        };
        setLiveSummary(sanitizedSummary);
        onSummaryUpdatedRef.current?.(sanitizedSummary);
      }

      setSubmitSuccess(res.message);
    } finally {
      setSubmitting(false);
    }
  };

  const hasUnchangedExistingSelection =
    Boolean(customerReview) &&
    selectedStars === customerReview?.rating &&
    customerReview?.status === 'Approved';

  return (
    <section
      id="product-reviews"
      aria-labelledby="product-reviews-heading"
      className="mt-10 pt-8 border-t border-[#EAE6DC]"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h2
            id="product-reviews-heading"
            className="font-display text-xl sm:text-2xl font-extrabold text-[#1D3F1E] tracking-tight"
          >
            Customer Ratings
          </h2>
          <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
            Verified 1–5 star ratings from customers with completed Barely Junk orders.
          </p>
        </div>

        {!isAuthenticated && (
          <button
            type="button"
            onClick={() => navigate('auth')}
            className="px-4 py-2 rounded-xl border border-[#EAE5D9] bg-white hover:bg-[#F6F3EA] text-[#1D3F1E] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
          >
            Sign in to Rate
          </button>
        )}
      </div>

      {/* Interactive Verified-Buyer Star Rating Panel */}
      {showInteractiveRatingCard && (
        <form
          onSubmit={handleRatingSubmit}
          noValidate
          className="mb-6 rounded-2xl bg-white border border-[#EAE5D9] p-5 space-y-4 shadow-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E]">
                  {customerReview ? 'Your Product Rating' : `Rate ${product.shortName}`}
                </h3>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#E3F2DF] text-[#1D3F1E] border border-[#BADBB2] text-[11px] font-semibold">
                  <ShieldCheck className="w-3 h-3 text-[#3a6b35]" />
                  <span>Verified Purchase</span>
                </span>
              </div>
              <p className="text-xs text-neutral-600 mt-0.5">
                {isHiddenByModeration
                  ? customerReview?.moderationNote ||
                    'This rating was hidden by store moderation and cannot be modified.'
                  : customerReview
                    ? 'You can update your star rating anytime using the stars below.'
                    : 'Tap a star from 1 to 5 to publish your rating immediately.'}
              </p>
            </div>

            {customerReview && !isHiddenByModeration && (
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9]">
                <span className="text-[11px] font-semibold text-neutral-600">
                  Submitted:
                </span>
                <StarRatingDisplay rating={customerReview.rating} size="sm" />
                <span className="text-xs font-bold text-[#1D3F1E] tabular-nums">
                  {customerReview.rating}/5
                </span>
              </div>
            )}
          </div>

          {isHiddenByModeration ? (
            <div className="flex items-center gap-2 rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-medium text-red-700">
              <XCircle className="w-4 h-4 shrink-0" />
              <span>
                Your previous rating ({customerReview?.rating}/5) is hidden by moderation.
              </span>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-1">
              <StarRatingInput
                value={selectedStars}
                size="lg"
                disabled={submitting}
                onChange={(rating) => {
                  setSelectedStars(rating);
                  if (ratingError) setRatingError('');
                  if (submitSuccess) setSubmitSuccess('');
                }}
              />

              <div className="flex items-center gap-3 shrink-0">
                {canEditExisting && (
                  <button
                    type="button"
                    onClick={() => navigate('reviews')}
                    className="text-xs font-semibold text-[#3a6b35] hover:text-[#1D3F1E] underline underline-offset-4 cursor-pointer"
                  >
                    My Ratings
                  </button>
                )}

                <button
                  type="submit"
                  disabled={submitting || hasUnchangedExistingSelection}
                  className="px-5 py-2.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] disabled:bg-neutral-200 disabled:text-neutral-500 disabled:cursor-not-allowed text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>
                    {submitting
                      ? 'Submitting...'
                      : customerReview
                        ? 'Update Rating'
                        : 'Submit Rating'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {ratingError && (
            <p
              role="alert"
              className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2"
            >
              {ratingError}
            </p>
          )}

          {submitSuccess && (
            <div
              role="status"
              className="flex items-center gap-2 text-xs font-semibold text-[#1D3F1E] bg-[#EEF4EB] border border-[#BADBB2] rounded-xl px-3.5 py-2.5"
            >
              <CheckCircle2 className="w-4 h-4 text-[#3a6b35] shrink-0" />
              <span>{submitSuccess}</span>
            </div>
          )}
        </form>
      )}

      {isAuthenticated && !hasCompletedPurchase && !customerReview && (
        authLoading || myReviewsLoading ? (
          <div className="mb-6 inline-flex items-center gap-2 text-xs text-neutral-600 bg-white border border-[#EAE5D9] rounded-xl px-4 py-3">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#3a6b35]" />
            <span>Checking your verified purchase status...</span>
          </div>
        ) : (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 text-xs text-neutral-600 bg-white border border-[#EAE5D9] rounded-xl px-4 py-3 max-w-2xl">
            <span>
              {activeOrderForProduct ? (
                <>
                  Order <span className="font-semibold text-[#1D3F1E]">#{activeOrderForProduct.id}</span>{' '}
                  containing {product.shortName} is currently{' '}
                  <span className="font-semibold text-[#1D3F1E]">
                    {activeOrderForProduct.status}
                  </span>
                  . Ratings unlock once it is marked{' '}
                  <span className="font-semibold text-[#1D3F1E]">Completed</span>.
                </>
              ) : (
                <>
                  Ratings unlock once an order containing {product.shortName} is marked{' '}
                  <span className="font-semibold text-[#1D3F1E]">Completed</span>.
                </>
              )}
            </span>

            {orders.length > 0 && (
              <button
                type="button"
                onClick={() => navigate('orders')}
                className="font-semibold text-[#3a6b35] hover:text-[#1D3F1E] underline underline-offset-4 whitespace-nowrap cursor-pointer"
              >
                View My Orders
              </button>
            )}
          </div>
        )
      )}

      {loadingLiveRatings && summary.totalReviews === 0 && (
        <div className="mb-4 inline-flex items-center gap-2 text-xs text-neutral-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#3a6b35]" />
          <span>Loading ratings...</span>
        </div>
      )}

      {/* Rating Summary + Verified Star Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-4 bg-white rounded-2xl border border-[#EAE5D9] p-5 space-y-4">
          <div className="flex items-center gap-4">
            <div className="text-center min-w-[68px]">
              <p className="font-display text-3xl sm:text-4xl font-extrabold text-[#1D3F1E] tabular-nums leading-none">
                {summary.totalReviews > 0 ? summary.averageRating.toFixed(1) : '—'}
              </p>
              <p className="text-[11px] text-neutral-500 mt-1">out of 5</p>
            </div>

            <div className="space-y-1">
              <StarRatingDisplay rating={summary.averageRating} size="md" />
              <p className="text-xs text-neutral-600 tabular-nums">
                {summary.totalReviews === 0
                  ? '0 ratings'
                  : `Based on ${summary.totalReviews} ${
                      summary.totalReviews === 1 ? 'rating' : 'ratings'
                    }`}
              </p>
            </div>
          </div>

          <div className="space-y-2 pt-3 border-t border-[#EAE6DC]">
            {STAR_LEVELS.map((star) => {
              const count = summary.distribution[star];
              const pct =
                summary.totalReviews > 0
                  ? Math.round((count / summary.totalReviews) * 100)
                  : 0;
              return (
                <div
                  key={star}
                  className="flex items-center gap-2.5 text-xs tabular-nums"
                >
                  <span className="w-7 font-semibold text-[#1D3F1E] shrink-0">
                    {star} ★
                  </span>
                  <div className="flex-1 h-2 rounded-full bg-[#F2EFE6] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#3a6b35] transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <span className="w-7 text-right text-neutral-500 shrink-0">
                    {count}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Verified Customer Star Ratings List or Clean Empty State */}
        <div className="lg:col-span-8">
          {summary.reviews.length === 0 ? (
            <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 sm:p-10 text-center">
              <div className="w-12 h-12 rounded-2xl bg-[#EEF4EB] text-[#3a6b35] flex items-center justify-center mx-auto mb-3">
                <Star className="w-6 h-6" />
              </div>
              <h3 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E]">
                No ratings yet for {product.shortName}
              </h3>
              <p className="text-xs sm:text-sm text-neutral-600 mt-1 max-w-md mx-auto leading-relaxed">
                {canRateNew
                  ? 'You have a completed order for this snack. Select 1–5 stars above to submit the first rating!'
                  : 'Verified star ratings from completed Barely Junk orders will appear here.'}
              </p>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-[#EAE5D9] divide-y divide-[#EAE6DC]/80">
              {summary.reviews.map((ratingItem) => (
                <article
                  key={ratingItem.id}
                  className="px-5 py-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex flex-wrap items-center gap-3 min-w-0">
                    <StarRatingDisplay rating={ratingItem.rating} size="sm" />
                    <span className="text-xs font-bold text-[#1D3F1E] tabular-nums">
                      {ratingItem.rating}/5
                    </span>
                    <span className="text-xs font-semibold text-neutral-700 truncate">
                      {ratingItem.customerName}
                    </span>
                    {ratingItem.verifiedPurchase && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#E3F2DF] text-[#1D3F1E] border border-[#BADBB2] text-[11px] font-semibold">
                        <ShieldCheck className="w-3 h-3 text-[#3a6b35]" />
                        <span>Verified Purchase</span>
                      </span>
                    )}
                  </div>

                  <time
                    dateTime={ratingItem.createdAt}
                    className="text-xs text-neutral-500 tabular-nums shrink-0"
                  >
                    {formatReviewDate(ratingItem.createdAt)}
                  </time>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
