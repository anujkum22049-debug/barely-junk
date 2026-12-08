import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Loader2,
  MessageSquarePlus,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { Product, ProductReviewSummary, ReviewRating } from '../types';
import { checkBackendDatabaseReady } from '../services/apiClient';
import {
  fetchPublicProductReviews,
  formatReviewDate,
  isLiveReviewApiConfigured,
} from '../services/reviewService';
import { ReviewModal } from './ReviewForm';
import { StarRatingDisplay } from './StarRating';

interface ProductReviewsSectionProps {
  product: Product;
  isEligibleToReview?: boolean;
  writeReviewTrigger?: React.ReactNode;
  isWriteModalOpen?: boolean;
  onCloseWriteModal?: () => void;
}

const STAR_LEVELS: ReviewRating[] = [5, 4, 3, 2, 1];

export const ProductReviewsSection: React.FC<ProductReviewsSectionProps> = ({
  product,
  isEligibleToReview,
  writeReviewTrigger,
  isWriteModalOpen = false,
  onCloseWriteModal,
}) => {
  const {
    isOnline,
    isAuthenticated,
    eligibleReviewItems,
    getProductReviewSummary,
    getCustomerReviewForProduct,
    submitProductReview,
    editProductReview,
    navigate,
  } = useStore();

  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [liveSummary, setLiveSummary] = useState<ProductReviewSummary | null>(null);
  const [loadingLiveReviews, setLoadingLiveReviews] = useState(false);

  useEffect(() => {
    setIsEditModalOpen(false);
    setLiveSummary(null);
  }, [product.id]);

  const customerReview = isAuthenticated
    ? getCustomerReviewForProduct(product.id)
    : undefined;

  useEffect(() => {
    if (!isOnline || !isLiveReviewApiConfigured()) {
      setLoadingLiveReviews(false);
      return;
    }

    const controller = new AbortController();
    let active = true;

    void checkBackendDatabaseReady().then((ready) => {
      if (!active || !ready || controller.signal.aborted) {
        return;
      }
      setLoadingLiveReviews(true);
      fetchPublicProductReviews(product.id, controller.signal)
        .then((res) => {
          if (active && !controller.signal.aborted && res?.summary) {
            setLiveSummary({
              ...res.summary,
              reviews: res.summary.reviews.filter((r) => r.status === 'Approved'),
            });
          }
        })
        .catch(() => {
          // Keep empty/local state gracefully if live reviews endpoint is unreachable
        })
        .finally(() => {
          if (active && !controller.signal.aborted) {
            setLoadingLiveReviews(false);
          }
        });
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [isOnline, product.id, customerReview?.status, customerReview?.updatedAt]);

  const localSummary = getProductReviewSummary(product.id);
  const summary = liveSummary ?? localSummary;
  const hasCompletedPurchase =
    isEligibleToReview !== undefined
      ? isEligibleToReview
      : isAuthenticated &&
        eligibleReviewItems.some((item) => item.productId === product.id);

  const canWriteNewReview = Boolean(hasCompletedPurchase && !customerReview);
  const modalOpen = isEditModalOpen || (canWriteNewReview && isWriteModalOpen);

  const handleCloseModal = () => {
    setIsEditModalOpen(false);
    onCloseWriteModal?.();
  };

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
            Customer Reviews
          </h2>
          <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
            Only approved reviews from Barely Junk customers appear here.
          </p>
        </div>

        {canWriteNewReview && writeReviewTrigger}

        {!isAuthenticated && (
          <button
            type="button"
            onClick={() => navigate('auth')}
            className="px-4 py-2 rounded-xl border border-[#EAE5D9] bg-white hover:bg-[#F6F3EA] text-[#1D3F1E] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
          >
            Sign in to Review
          </button>
        )}
      </div>

      {/* Customer's own non-public review status notice */}
      {customerReview && (
        <div className="mb-6 rounded-2xl bg-white border border-[#EAE5D9] p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            {customerReview.status === 'Approved' ? (
              <CheckCircle2 className="w-4 h-4 text-[#3a6b35] shrink-0 mt-0.5" />
            ) : customerReview.status === 'Rejected' ? (
              <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            ) : (
              <Clock className="w-4 h-4 text-[#7A4F0B] shrink-0 mt-0.5" />
            )}
            <div className="text-xs sm:text-sm min-w-0">
              <p className="font-semibold text-[#1D3F1E]">
                Your review is{' '}
                <span
                  className={
                    customerReview.status === 'Approved'
                      ? 'text-[#3a6b35]'
                      : customerReview.status === 'Rejected'
                        ? 'text-red-700'
                        : 'text-[#7A4F0B]'
                  }
                >
                  {customerReview.status}
                </span>
              </p>
              <p className="text-neutral-600 text-xs mt-0.5">
                {customerReview.status === 'Pending'
                  ? 'It is awaiting moderation and will be displayed publicly once approved.'
                  : customerReview.status === 'Rejected'
                    ? customerReview.moderationNote ||
                      'This review was not approved for public display. You can edit and resubmit it.'
                    : 'Thank you! Your approved review is published below.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsEditModalOpen(true)}
              className="px-3.5 py-1.5 rounded-xl border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] text-[#1D3F1E] text-xs font-semibold transition-colors cursor-pointer"
            >
              Edit Review
            </button>
            <button
              type="button"
              onClick={() => navigate('reviews')}
              className="text-xs font-semibold text-[#3a6b35] hover:text-[#1D3F1E] underline underline-offset-4 cursor-pointer"
            >
              My Reviews
            </button>
          </div>
        </div>
      )}

      {isAuthenticated && !hasCompletedPurchase && !customerReview && (
        <p className="mb-6 text-xs text-neutral-500">
          Reviews can be submitted once an order containing {product.shortName} is marked{' '}
          <span className="font-semibold text-[#1D3F1E]">Completed</span>.
        </p>
      )}

      {loadingLiveReviews && summary.reviews.length === 0 && (
        <div className="mb-4 inline-flex items-center gap-2 text-xs text-neutral-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#3a6b35]" />
          <span>Loading approved reviews...</span>
        </div>
      )}

      {/* Rating Summary + Distribution Grid */}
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
                  ? 'No approved reviews yet'
                  : `Based on ${summary.totalReviews} ${
                      summary.totalReviews === 1 ? 'review' : 'reviews'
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

        {/* Public Approved Reviews List or Clean Empty State */}
        <div className="lg:col-span-8">
          {summary.reviews.length === 0 ? (
            <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 sm:p-10 text-center">
              <div className="w-12 h-12 rounded-2xl bg-[#EEF4EB] text-[#3a6b35] flex items-center justify-center mx-auto mb-3">
                <MessageSquarePlus className="w-6 h-6" />
              </div>
              <h3 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E]">
                No reviews yet for {product.shortName}
              </h3>
              <p className="text-xs sm:text-sm text-neutral-600 mt-1 max-w-md mx-auto leading-relaxed">
                {canWriteNewReview
                  ? 'You have a completed order for this snack. Share your honest tasting notes above!'
                  : 'Approved customer reviews from completed Barely Junk orders will appear here.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3.5">
              {summary.reviews.map((review) => (
                <article
                  key={review.id}
                  className="bg-white rounded-2xl border border-[#EAE5D9] p-5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <StarRatingDisplay rating={review.rating} size="sm" />
                      {review.verifiedPurchase && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#E3F2DF] text-[#1D3F1E] border border-[#BADBB2] text-[11px] font-semibold">
                          <ShieldCheck className="w-3 h-3 text-[#3a6b35]" />
                          <span>Verified Purchase</span>
                        </span>
                      )}
                    </div>

                    <time
                      dateTime={review.createdAt}
                      className="text-xs text-neutral-500 tabular-nums"
                    >
                      {formatReviewDate(review.createdAt)}
                    </time>
                  </div>

                  {review.title && (
                    <h3 className="font-display text-sm sm:text-base font-bold text-[#1D3F1E]">
                      {review.title}
                    </h3>
                  )}

                  <p className="text-xs sm:text-sm text-neutral-700 leading-relaxed whitespace-pre-line">
                    {review.comment}
                  </p>

                  <p className="text-xs font-semibold text-neutral-500 pt-1">
                    {review.customerName}
                  </p>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Write / Edit Review Modal */}
      {modalOpen && (canWriteNewReview || customerReview) && (
        <ReviewModal
          isOpen
          heading={customerReview ? 'Edit Your Review' : 'Write a Review'}
          productName={product.name}
          productImage={product.image}
          initialRating={customerReview?.rating ?? 0}
          initialTitle={customerReview?.title ?? ''}
          initialComment={customerReview?.comment ?? ''}
          submitLabel={customerReview ? 'Save Changes' : 'Submit Review'}
          onClose={handleCloseModal}
          onSubmit={async (input) => {
            const res = customerReview
              ? await editProductReview(customerReview.id, input)
              : await submitProductReview(product.id, input);
            if (res.ok) {
              handleCloseModal();
            }
            return res;
          }}
        />
      )}
    </section>
  );
};
