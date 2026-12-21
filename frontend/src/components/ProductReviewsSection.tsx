import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  ShieldCheck,
  ShoppingBag,
  X,
  XCircle,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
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
import { EASE_OUT_EXPO } from './MotionPrimitives';
import { StarRatingDisplay, StarRatingInput } from './StarRating';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Separator } from './ui/separator';

interface ProductReviewsSectionProps {
  product: Product;
  isEligibleToReview?: boolean;
  onSummaryUpdated?: (summary: ProductReviewSummary) => void;
}

interface RatingPopupState {
  kind: 'auth_required' | 'not_purchased' | 'order_pending';
  title: string;
  message: string;
}

const STAR_LEVELS: ReviewRating[] = [5, 4, 3, 2, 1];

export const ProductReviewsSection: React.FC<ProductReviewsSectionProps> = ({
  product,
  isEligibleToReview,
  onSummaryUpdated,
}) => {
  const {
    isOnline,
    isAuthenticated,
    user,
    orders,
    eligibleReviewItems,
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
  const [eligibilityPopup, setEligibilityPopup] = useState<RatingPopupState | null>(
    null
  );

  useEffect(() => {
    setLiveSummary(null);
    setRatingError('');
    setSubmitSuccess('');
    setEligibilityPopup(null);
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

  const isHiddenByModeration = customerReview?.status === 'Rejected';

  const closeEligibilityPopup = useCallback(() => {
    setEligibilityPopup(null);
    if (!customerReview && !hasCompletedPurchase) {
      setSelectedStars(0);
    }
  }, [customerReview, hasCompletedPurchase]);

  useEffect(() => {
    if (!eligibilityPopup) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeEligibilityPopup();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [eligibilityPopup, closeEligibilityPopup]);

  const openNotPurchasedPopup = () => {
    const normalizedEmail = user.email.trim().toLowerCase();
    const pendingOrder = orders.find((order) => {
      if (order.status === 'Cancelled' || order.status === 'Completed') {
        return false;
      }
      if (
        normalizedEmail &&
        order.customerEmail &&
        order.customerEmail.trim().toLowerCase() !== normalizedEmail
      ) {
        return false;
      }
      return order.items.some(
        (item) => item.productId === product.id && item.quantity > 0
      );
    });

    if (pendingOrder) {
      setEligibilityPopup({
        kind: 'order_pending',
        title: 'Order not completed yet',
        message: `Your order #${pendingOrder.id} for ${product.shortName} is currently ${pendingOrder.status}. You can submit a rating once it is marked Completed.`,
      });
      return;
    }

    setEligibilityPopup({
      kind: 'not_purchased',
      title: "You haven't bought this product yet",
      message: `You have not purchased ${product.shortName} yet. Only customers who have bought this product and received a Completed order can submit a rating.`,
    });
  };

  const handleRatingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || isHiddenByModeration) return;

    setRatingError('');
    setSubmitSuccess('');

    if (!isAuthenticated) {
      setEligibilityPopup({
        kind: 'auth_required',
        title: "You haven't bought this product yet",
        message: `Sign in with the account you used to purchase ${product.shortName} to submit a rating.`,
      });
      return;
    }

    if (!customerReview && !hasCompletedPurchase) {
      if (!Number.isInteger(selectedStars) || selectedStars < 1 || selectedStars > 5) {
        openNotPurchasedPopup();
        return;
      }

      setSubmitting(true);
      try {
        const res = await submitProductReview(product.id, {
          rating: selectedStars,
        });

        if (!res.ok) {
          if (res.code === 'NOT_PURCHASED') {
            openNotPurchasedPopup();
          } else {
            setRatingError(res.message);
          }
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
      return;
    }

    const validation = validateReviewInput({ rating: selectedStars });
    if (!validation.valid || !validation.sanitized) {
      setRatingError(
        validation.errors.rating || 'Please select a star rating from 1 to 5.'
      );
      return;
    }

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
        if ('code' in res && res.code === 'NOT_PURCHASED') {
          openNotPurchasedPopup();
        } else {
          setRatingError(res.message);
        }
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

  const ratingFormCard = (
    <Card className="rounded-[22px] border-[#D8E3CA] dark:border-[#353A41] bg-white dark:bg-[#262A2F] p-5 sm:p-6 shadow-xs">
      <form onSubmit={handleRatingSubmit} noValidate className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h3 className="font-display text-base sm:text-lg font-bold text-[#101410] dark:text-[#F4F6F4]">
                {customerReview ? 'Your Product Rating' : `Rate ${product.shortName}`}
              </h3>
              {(hasCompletedPurchase || Boolean(customerReview)) && (
                <span className="inline-flex items-center gap-1 text-[12px] font-display font-semibold text-[#08482D] dark:text-[#8FE09F]">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#08482D] dark:text-[#6DD184]" />
                  <span>Verified Purchase</span>
                </span>
              )}
            </div>
            <p className="text-[13px] text-[#5E5E61] dark:text-[#B8C0C8] mt-1">
              {isHiddenByModeration
                ? customerReview?.moderationNote ||
                  'This rating was hidden by store moderation and cannot be modified.'
                : customerReview
                  ? 'You can update your star rating anytime using the stars below.'
                  : 'Select 1 to 5 stars to submit your rating.'}
            </p>
          </div>

          {customerReview && !isHiddenByModeration && (
            <div className="inline-flex items-center gap-2 text-[13px] text-[#5E5E61] dark:text-[#B8C0C8]">
              <span>Submitted</span>
              <StarRatingDisplay rating={customerReview.rating} size="sm" />
              <span className="font-display font-bold text-[#101410] dark:text-[#F4F6F4] tabular-nums">
                {customerReview.rating}/5
              </span>
            </div>
          )}
        </div>

        {isHiddenByModeration ? (
          <div className="flex items-center gap-2 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:text-red-300">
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

            <Button
              type="submit"
              variant="default"
              size="pill"
              disabled={submitting || hasUnchangedExistingSelection}
              className="h-10 px-5 text-[13.5px] font-display font-semibold gap-2 disabled:bg-[#E4ECE0] dark:disabled:bg-[#343A42] disabled:text-[#5E5E61] dark:disabled:text-[#9AA3AD] disabled:opacity-100 active:scale-[0.97]"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {submitting
                  ? 'Submitting...'
                  : customerReview
                    ? 'Update Rating'
                    : 'Submit Rating'}
              </span>
            </Button>
          </div>
        )}

        {ratingError && (
          <p
            role="alert"
            className="text-xs font-medium text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 rounded-xl px-3.5 py-2"
          >
            {ratingError}
          </p>
        )}

        {submitSuccess && (
          <div
            role="status"
            className="flex items-center gap-2 text-xs font-semibold text-[#08482D] dark:text-[#8FE09F] bg-[#ECF2E3] dark:bg-[#223A2C] border border-[#BFD3A7] dark:border-[#3B7A54] rounded-xl px-3.5 py-2.5"
          >
            <CheckCircle2 className="w-4 h-4 text-[#08482D] dark:text-[#6DD184] shrink-0" />
            <span>{submitSuccess}</span>
          </div>
        )}
      </form>
    </Card>
  );

  const summaryCard = (
    <Card className="rounded-[22px] border-[#D8E3CA] dark:border-[#353A41] bg-white dark:bg-[#262A2F] p-5 sm:p-6 space-y-4 shadow-xs">
      <div className="flex items-center gap-4">
        <div className="text-center min-w-[68px]">
          <p className="font-display text-3xl sm:text-4xl font-extrabold text-[#101410] dark:text-[#F4F6F4] tabular-nums leading-none">
            {summary.totalReviews > 0 ? summary.averageRating.toFixed(1) : '0.0'}
          </p>
          <p className="text-[12px] text-[#5E5E61] dark:text-[#B8C0C8] mt-1">out of 5</p>
        </div>

        <div className="space-y-1">
          <StarRatingDisplay rating={summary.averageRating} size="md" />
          <p className="text-[13px] text-[#5E5E61] dark:text-[#B8C0C8] tabular-nums">
            {summary.totalReviews === 0
              ? '0 ratings'
              : `Based on ${summary.totalReviews} ${
                  summary.totalReviews === 1 ? 'rating' : 'ratings'
                }`}
          </p>
        </div>
      </div>

      <Separator />

      <div className="space-y-2">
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
              <span className="w-7 font-display font-semibold text-[#101410] dark:text-[#F4F6F4] shrink-0">
                {star} ★
              </span>
              <div className="flex-1 h-2 rounded-full bg-[#ECF2E3] dark:bg-[#363C44] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#08482D] dark:bg-[#56BD72] transition-all duration-300"
                  style={{ width: `${pct}%` }}
                />
              </div>
              <span className="w-7 text-right text-[#5E5E61] dark:text-[#B8C0C8] shrink-0">
                {count}
              </span>
            </div>
          );
        })}
      </div>
    </Card>
  );

  return (
    <>
      <section
        id="product-reviews"
        aria-labelledby="product-reviews-heading"
        className="mt-6 pt-5 border-t border-[#D6E1C8] dark:border-[#353A41]"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <h2
            id="product-reviews-heading"
            className="font-display text-xl sm:text-2xl font-extrabold text-[#101410] dark:text-[#F4F6F4] tracking-[-0.02em]"
          >
            Ratings
          </h2>

          {!isAuthenticated && (
            <Button
              type="button"
              variant="warmOutline"
              size="pill"
              onClick={() => navigate('auth')}
              className="h-10 px-4 text-[13.5px] font-display font-semibold text-[#08482D] dark:text-[#8FE09F] border-[#D6E1C8] dark:border-[#454C56] hover:border-[#08482D]/45 dark:hover:border-[#6DD184] hover:bg-[#ECF2E3] dark:hover:bg-[#343A42]"
            >
              Sign in to Rate
            </Button>
          )}
        </div>

        {loadingLiveRatings && summary.totalReviews === 0 && (
          <div className="mb-4 inline-flex items-center gap-2 text-xs text-[#5E5E61] dark:text-[#B8C0C8]">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#08482D] dark:text-[#6DD184]" />
            <span>Loading ratings...</span>
          </div>
        )}

        {summary.reviews.length > 0 ? (
          <>
            <div className="mb-6">{ratingFormCard}</div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
              <div className="lg:col-span-4">{summaryCard}</div>

              <div className="lg:col-span-8">
                <Card className="rounded-[22px] border-[#D8E3CA] dark:border-[#353A41] bg-white dark:bg-[#262A2F] divide-y divide-[#D6E1C8]/70 dark:divide-[#353A41] shadow-xs">
                  {summary.reviews.map((ratingItem) => (
                    <article
                      key={ratingItem.id}
                      className="px-5 py-4 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="flex flex-wrap items-center gap-3 min-w-0">
                        <StarRatingDisplay rating={ratingItem.rating} size="sm" />
                        <span className="text-xs font-display font-bold text-[#101410] dark:text-[#F4F6F4] tabular-nums">
                          {ratingItem.rating}/5
                        </span>
                        <span className="text-[13px] font-medium text-[#101410] dark:text-[#F4F6F4] truncate">
                          {ratingItem.customerName}
                        </span>
                        {ratingItem.verifiedPurchase && (
                          <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[#08482D] dark:text-[#8FE09F]">
                            <ShieldCheck className="w-3.5 h-3.5 text-[#08482D] dark:text-[#6DD184]" />
                            <span>Verified Purchase</span>
                          </span>
                        )}
                      </div>

                      <time
                        dateTime={ratingItem.createdAt}
                        className="text-xs text-[#5E5E61] dark:text-[#B8C0C8] tabular-nums shrink-0"
                      >
                        {formatReviewDate(ratingItem.createdAt)}
                      </time>
                    </article>
                  ))}
                </Card>
              </div>
            </div>
          </>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 lg:gap-6 items-start">
            <div className="lg:col-span-4">{summaryCard}</div>
            <div className="lg:col-span-8">{ratingFormCard}</div>
          </div>
        )}
      </section>

      <AnimatePresence>
        {eligibilityPopup && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="rating-eligibility-popup-title"
            onClick={closeEligibilityPopup}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 dark:bg-black/65 backdrop-blur-[1px] p-4"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm bg-white dark:bg-[#262A2F] rounded-[22px] border border-[#D6E1C8] dark:border-[#353A41] shadow-[0_20px_44px_-16px_rgba(8,72,45,0.25)] dark:shadow-[0_24px_48px_-16px_rgba(0,0,0,0.65)] p-5 sm:p-6"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-full bg-[#ECF2E3] dark:bg-[#223A2C] border border-[#D6E1C8] dark:border-[#3B7A54] text-[#08482D] dark:text-[#8FE09F] flex items-center justify-center shrink-0">
                    <ShoppingBag className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3
                      id="rating-eligibility-popup-title"
                      className="font-display text-base font-bold text-[#101410] dark:text-[#F4F6F4] leading-snug"
                    >
                      {eligibilityPopup.title}
                    </h3>
                    <p className="mt-1.5 text-xs sm:text-sm text-[#5E5E61] dark:text-[#B8C0C8] leading-relaxed">
                      {eligibilityPopup.message}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={closeEligibilityPopup}
                  aria-label="Close message"
                  className="p-1.5 -mr-1 -mt-1 rounded-full text-[#5E5E61] dark:text-[#B8C0C8] hover:text-[#101410] dark:hover:text-[#F4F6F4] hover:bg-[#ECF2E3] dark:hover:bg-[#343A42] transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="mt-5 flex flex-wrap items-center justify-end gap-2.5">
                {eligibilityPopup.kind === 'order_pending' && (
                  <Button
                    type="button"
                    variant="warmOutline"
                    size="pill"
                    onClick={() => {
                      closeEligibilityPopup();
                      navigate('orders');
                    }}
                    className="h-10 px-4 text-xs sm:text-sm text-[#08482D] dark:text-[#8FE09F]"
                  >
                    View Orders
                  </Button>
                )}

                {eligibilityPopup.kind === 'auth_required' && (
                  <Button
                    type="button"
                    variant="warmOutline"
                    size="pill"
                    onClick={() => {
                      closeEligibilityPopup();
                      navigate('auth');
                    }}
                    className="h-10 px-4 text-xs sm:text-sm text-[#08482D] dark:text-[#8FE09F]"
                  >
                    Sign In
                  </Button>
                )}

                <Button
                  type="button"
                  variant="default"
                  size="pill"
                  onClick={closeEligibilityPopup}
                  className="h-10 px-5 text-xs sm:text-sm"
                >
                  Okay
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};
