import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  Pencil,
  ShieldCheck,
  Star,
  XCircle,
} from 'lucide-react';
import { ProductImage } from '../components/ProductImage';
import { ReviewModal } from '../components/ReviewForm';
import { StarRatingDisplay } from '../components/StarRating';
import { useStore } from '../context/StoreContext';
import { formatReviewDate } from '../services/reviewService';
import { ProductReview, ReviewEligibilityItem, ReviewStatus } from '../types';
import { resolveProductById } from '../utils/catalog';

const RATING_STATUS_META: Record<
  ReviewStatus,
  { label: string; badgeClass: string; note: string }
> = {
  Pending: {
    label: 'Pending',
    badgeClass: 'bg-[#FDF5E4] text-[#7A4F0B] border border-[#EED9AF] dark:bg-amber-950/45 dark:text-amber-200 dark:border-amber-800/60',
    note: 'Awaiting visibility update.',
  },
  Approved: {
    label: 'Published',
    badgeClass: 'bg-[#E3F2DF] text-[#1D3F1E] border border-[#BADBB2] dark:bg-[#223A2C] dark:text-[#8FE09F] dark:border-[#3B7A54]',
    note: 'Live and counted on the product page.',
  },
  Rejected: {
    label: 'Hidden',
    badgeClass: 'bg-red-50 text-red-700 border border-red-200 dark:bg-red-950/45 dark:text-red-300 dark:border-red-800/60',
    note: 'Hidden by store moderation and excluded from public averages.',
  },
};

function renderRatingStatusIcon(status: ReviewStatus): React.ReactNode {
  switch (status) {
    case 'Approved':
      return <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />;
    case 'Rejected':
      return <XCircle className="w-3.5 h-3.5 shrink-0" />;
    default:
      return <Clock className="w-3.5 h-3.5 shrink-0" />;
  }
}

export const MyReviewsPage: React.FC = () => {
  const {
    isOnline,
    isAuthenticated,
    products,
    userReviews,
    eligibleReviewItems,
    myReviewsLoading,
    refreshMyReviews,
    submitProductReview,
    editProductReview,
    navigate,
  } = useStore();

  const [writeTarget, setWriteTarget] = useState<ReviewEligibilityItem | null>(
    null
  );
  const [editTarget, setEditTarget] = useState<ProductReview | null>(null);

  useEffect(() => {
    if (!isAuthenticated || !isOnline) return;
    void refreshMyReviews();
  }, [isAuthenticated, isOnline, refreshMyReviews]);

  if (!isAuthenticated) {
    return (
      <div className="max-w-xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-7 sm:p-9 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[#e8f0e6] dark:bg-[#223A2C] text-[#3a6b35] dark:text-[#8FE09F] flex items-center justify-center">
            <Lock className="w-7 h-7" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
            Sign in to view your ratings
          </h1>
          <p className="text-sm text-neutral-600 dark:text-[#B8C0C8]">
            Log in to see your submitted 1–5 star product ratings and rate items from completed orders.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => navigate('auth')}
              className="px-6 py-3 rounded-xl bg-[#3a6b35] dark:bg-[#2E8B57] hover:bg-[#2c5228] dark:hover:bg-[#369D63] text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              Sign In
            </button>
          </div>
        </div>
      </div>
    );
  }

  const resolvedReviews = userReviews;
  const resolvedEligibleItems = eligibleReviewItems;
  const pendingToRate = resolvedEligibleItems.filter(
    (item) => !item.existingReview
  );

  return (
    <div className="bg-transparent min-h-[calc(100vh-4rem)]">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10 space-y-8">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tracking-tight">
              My Ratings
            </h1>
            <p className="text-xs sm:text-sm text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
              Rate snacks from completed orders and update your 1–5 star ratings anytime.
            </p>
          </div>

          <button
            type="button"
            onClick={() => navigate('orders')}
            className="text-xs sm:text-sm font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:text-[#1D3F1E] dark:hover:text-[#B9E8AF] transition-colors whitespace-nowrap cursor-pointer"
          >
            View My Orders
          </button>
        </div>

        {/* Ready to Rate from Completed Orders */}
        {pendingToRate.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Ready to Rate ({pendingToRate.length})
              </h2>
              <span className="text-xs text-neutral-500 dark:text-[#B8C0C8]">
                From completed orders
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {pendingToRate.map((item) => (
                <div
                  key={`${item.orderId}-${item.productId}`}
                  className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <button
                      type="button"
                      onClick={() =>
                        navigate('product', { productId: item.productId })
                      }
                      className="w-12 h-12 rounded-xl bg-white dark:bg-white border border-[#EAE5D9] dark:border-[#454C56] p-1 shrink-0 cursor-pointer"
                    >
                      <ProductImage
                        src={item.productImage}
                        alt={item.productName}
                        className="w-full h-full object-contain mix-blend-multiply dark:mix-blend-normal"
                      />
                    </button>
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          navigate('product', { productId: item.productId })
                        }
                        className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] hover:text-[#3a6b35] dark:hover:text-[#8FE09F] truncate block text-left max-w-full cursor-pointer"
                      >
                        {item.productName}
                      </button>
                      <p className="text-xs text-neutral-500 dark:text-[#B8C0C8] mt-0.5 tabular-nums">
                        Order #{item.orderId} · {item.orderPlacedAt}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setWriteTarget(item)}
                    className="px-3.5 py-2 rounded-xl bg-[#3a6b35] dark:bg-[#2E8B57] hover:bg-[#2c5228] dark:hover:bg-[#369D63] text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                  >
                    <Star className="w-3.5 h-3.5" />
                    <span>Rate Now</span>
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Submitted Ratings List */}
        <section className="space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
              Submitted Ratings ({resolvedReviews.length})
            </h2>
            {myReviewsLoading && (
              <span className="inline-flex items-center gap-1.5 text-xs text-neutral-500 dark:text-[#B8C0C8]">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#3a6b35] dark:text-[#6DD184]" />
                <span>Syncing ratings...</span>
              </span>
            )}
          </div>

          {resolvedReviews.length === 0 ? (
            <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] px-6 py-12 text-center">
              <div className="w-14 h-14 rounded-2xl bg-[#EEF4EB] dark:bg-[#223A2C] text-[#3a6b35] dark:text-[#8FE09F] flex items-center justify-center mx-auto mb-3.5">
                <Star className="w-7 h-7" />
              </div>
              <h3 className="font-display text-lg sm:text-xl font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                No Submitted Ratings Yet
              </h3>
              <p className="text-xs sm:text-sm text-neutral-600 dark:text-[#B8C0C8] mt-1.5 max-w-md mx-auto leading-relaxed">
                {pendingToRate.length > 0
                  ? 'Pick a snack from your completed orders above to submit your first 1–5 star rating.'
                  : 'Once your Barely Junk order is marked Completed, you can rate the snacks you purchased here.'}
              </p>
              {pendingToRate.length === 0 && (
                <button
                  type="button"
                  onClick={() => navigate('shop', { category: 'All', search: '' })}
                  className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#3a6b35] dark:bg-[#2E8B57] hover:bg-[#2c5228] dark:hover:bg-[#369D63] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
                >
                  <span>Explore Snacks</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {resolvedReviews.map((review) => {
                const product = resolveProductById(products, review.productId);
                const statusMeta = RATING_STATUS_META[review.status];
                const isHidden = review.status === 'Rejected';

                return (
                  <article
                    key={review.id}
                    className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden"
                  >
                    <div className="px-4 sm:px-5 py-3 bg-[#F6F3EA]/70 dark:bg-[#2E3339] border-b border-[#EAE6DC] dark:border-[#353A41] flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex items-center gap-3 min-w-0">
                        <button
                          type="button"
                          onClick={() =>
                            navigate('product', { productId: product.id })
                          }
                          className="w-10 h-10 rounded-lg bg-white dark:bg-white border border-[#EAE5D9] dark:border-[#454C56] p-1 shrink-0 cursor-pointer"
                        >
                          <ProductImage
                            src={product.image}
                            alt={product.name}
                            className="w-full h-full object-contain mix-blend-multiply dark:mix-blend-normal"
                          />
                        </button>
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() =>
                              navigate('product', { productId: product.id })
                            }
                            className="font-display text-sm sm:text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4] hover:text-[#3a6b35] dark:hover:text-[#8FE09F] truncate block text-left cursor-pointer"
                          >
                            {product.name}
                          </button>
                          <p className="text-xs text-neutral-500 dark:text-[#B8C0C8] tabular-nums">
                            Order #{review.orderId} ·{' '}
                            {formatReviewDate(review.updatedAt || review.createdAt)}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold ${statusMeta.badgeClass}`}
                        >
                          {renderRatingStatusIcon(review.status)}
                          <span>{statusMeta.label}</span>
                        </span>
                      </div>
                    </div>

                    <div className="px-4 sm:px-5 py-4 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <StarRatingDisplay rating={review.rating} size="sm" />
                          <span className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                            {review.rating}/5
                          </span>
                          {review.verifiedPurchase && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#E3F2DF] dark:bg-[#223A2C] text-[#1D3F1E] dark:text-[#8FE09F] border border-[#BADBB2] dark:border-[#3B7A54] text-[11px] font-semibold">
                              <ShieldCheck className="w-3 h-3 text-[#3a6b35] dark:text-[#6DD184]" />
                              <span>Verified Purchase</span>
                            </span>
                          )}
                        </div>

                        {!isHidden && (
                          <button
                            type="button"
                            onClick={() => setEditTarget(review)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#EAE5D9] dark:border-[#454C56] bg-[#FBF9F4] dark:bg-[#2E3339] hover:bg-[#F6F3EA] dark:hover:bg-[#363C44] text-[#1D3F1E] dark:text-[#F4F6F4] text-xs font-semibold transition-colors cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Update Rating</span>
                          </button>
                        )}
                      </div>

                      <p className="text-xs text-neutral-500 dark:text-[#B8C0C8]">
                        {isHidden && review.moderationNote
                          ? review.moderationNote
                          : statusMeta.note}
                      </p>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Submit Star Rating Modal */}
      {writeTarget && (
        <ReviewModal
          isOpen
          heading="Rate Your Snack"
          productName={writeTarget.productName}
          productImage={writeTarget.productImage}
          submitLabel="Submit Rating"
          onClose={() => setWriteTarget(null)}
          onSubmit={async (input) => {
            const res = await submitProductReview(writeTarget.productId, input);
            if (res.ok) {
              setWriteTarget(null);
            }
            return res;
          }}
        />
      )}

      {/* Update Star Rating Modal */}
      {editTarget && (
        <ReviewModal
          isOpen
          heading="Update Your Rating"
          productName={resolveProductById(products, editTarget.productId).name}
          productImage={resolveProductById(products, editTarget.productId).image}
          initialRating={editTarget.rating}
          submitLabel="Update Rating"
          onClose={() => setEditTarget(null)}
          onSubmit={async (input) => {
            const res = await editProductReview(editTarget.id, input);
            if (res.ok) {
              setEditTarget(null);
            }
            return res;
          }}
        />
      )}
    </div>
  );
};
