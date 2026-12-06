import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  Lock,
  MessageSquarePlus,
  Pencil,
  ShieldCheck,
  Star,
  XCircle,
} from 'lucide-react';
import { ProductImage } from '../components/ProductImage';
import { ReviewModal } from '../components/ReviewForm';
import { StarRatingDisplay } from '../components/StarRating';
import { useStore } from '../context/StoreContext';
import {
  fetchMyReviews,
  formatReviewDate,
  isLiveReviewApiConfigured,
} from '../services/reviewService';
import { ProductReview, ReviewEligibilityItem, ReviewStatus } from '../types';
import { resolveProductById } from '../utils/catalog';

const REVIEW_STATUS_META: Record<
  ReviewStatus,
  { label: ReviewStatus; badgeClass: string; note: string }
> = {
  Pending: {
    label: 'Pending',
    badgeClass: 'bg-[#FDF5E4] text-[#7A4F0B] border border-[#EED9AF]',
    note: 'Awaiting admin moderation before public display.',
  },
  Approved: {
    label: 'Approved',
    badgeClass: 'bg-[#E3F2DF] text-[#1D3F1E] border border-[#BADBB2]',
    note: 'Published on the product page.',
  },
  Rejected: {
    label: 'Rejected',
    badgeClass: 'bg-red-50 text-red-700 border border-red-200',
    note: 'Not published. You may edit and resubmit this review.',
  },
};

function renderReviewStatusIcon(status: ReviewStatus): React.ReactNode {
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
    isAuthenticated,
    products,
    userReviews,
    eligibleReviewItems,
    submitProductReview,
    editProductReview,
    navigate,
  } = useStore();

  const [writeTarget, setWriteTarget] = useState<ReviewEligibilityItem | null>(
    null
  );
  const [editTarget, setEditTarget] = useState<ProductReview | null>(null);
  const [liveReviews, setLiveReviews] = useState<ProductReview[] | null>(null);
  const [liveEligibleItems, setLiveEligibleItems] = useState<
    ReviewEligibilityItem[] | null
  >(null);
  const [loadingLive, setLoadingLive] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);

  useEffect(() => {
    if (!isAuthenticated || !isLiveReviewApiConfigured()) return;

    const controller = new AbortController();
    setLoadingLive(true);

    fetchMyReviews(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setLiveReviews(res.reviews);
          setLiveEligibleItems(res.eligibleItems);
        }
      })
      .catch(() => {
        // Fallback to local reviews state if endpoint is unavailable
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingLive(false);
        }
      });

    return () => controller.abort();
  }, [isAuthenticated, refreshVersion]);

  if (!isAuthenticated) {
    return (
      <div className="max-w-xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <div className="bg-white rounded-2xl border border-[#EAE5D9] p-7 sm:p-9 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[#e8f0e6] text-[#3a6b35] flex items-center justify-center">
            <Lock className="w-7 h-7" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-[#1D3F1E]">
            Sign in to view your reviews
          </h1>
          <p className="text-sm text-neutral-600">
            Log in to see your submitted snack reviews, check moderation status, and review completed orders.
          </p>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => navigate('auth')}
              className="px-6 py-3 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              Sign In
            </button>
          </div>
        </div>
      </div>
    );
  }

  const resolvedReviews = liveReviews ?? userReviews;
  const resolvedEligibleItems = liveEligibleItems ?? eligibleReviewItems;
  const pendingToReview = resolvedEligibleItems.filter(
    (item) => !item.existingReview
  );

  return (
    <div className="bg-[#FBF9F4] min-h-[calc(100vh-4rem)]">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10 space-y-8">
        {/* Page Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] tracking-tight">
              My Reviews
            </h1>
            <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
              Manage your snack reviews, track approval status, and review completed orders.
            </p>
          </div>

          <button
            type="button"
            onClick={() => navigate('orders')}
            className="text-xs sm:text-sm font-semibold text-[#3a6b35] hover:text-[#1D3F1E] transition-colors whitespace-nowrap cursor-pointer"
          >
            View My Orders
          </button>
        </div>

        {/* Ready to Review from Completed Orders */}
        {pendingToReview.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E]">
                Ready to Review ({pendingToReview.length})
              </h2>
              <span className="text-xs text-neutral-500">
                From completed orders
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              {pendingToReview.map((item) => (
                <div
                  key={`${item.orderId}-${item.productId}`}
                  className="bg-white rounded-2xl border border-[#EAE5D9] p-4 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <button
                      type="button"
                      onClick={() =>
                        navigate('product', { productId: item.productId })
                      }
                      className="w-12 h-12 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] p-1 shrink-0 cursor-pointer"
                    >
                      <ProductImage
                        src={item.productImage}
                        alt={item.productName}
                        className="w-full h-full object-contain mix-blend-multiply"
                      />
                    </button>
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          navigate('product', { productId: item.productId })
                        }
                        className="font-display text-sm font-bold text-[#1D3F1E] hover:text-[#3a6b35] truncate block text-left max-w-full cursor-pointer"
                      >
                        {item.productName}
                      </button>
                      <p className="text-xs text-neutral-500 mt-0.5 tabular-nums">
                        Order #{item.orderId} · {item.orderPlacedAt}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setWriteTarget(item)}
                    className="px-3.5 py-2 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    <span>Write Review</span>
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Submitted Reviews List */}
        <section className="space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E]">
              Submitted Reviews ({resolvedReviews.length})
            </h2>
            {loadingLive && (
              <span className="inline-flex items-center gap-1.5 text-xs text-neutral-500">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#3a6b35]" />
                <span>Syncing reviews...</span>
              </span>
            )}
          </div>

          {resolvedReviews.length === 0 ? (
            <div className="bg-white rounded-2xl border border-[#EAE5D9] px-6 py-12 text-center">
              <div className="w-14 h-14 rounded-2xl bg-[#EEF4EB] text-[#3a6b35] flex items-center justify-center mx-auto mb-3.5">
                <Star className="w-7 h-7" />
              </div>
              <h3 className="font-display text-lg sm:text-xl font-bold text-[#1D3F1E]">
                No Submitted Reviews Yet
              </h3>
              <p className="text-xs sm:text-sm text-neutral-600 mt-1.5 max-w-md mx-auto leading-relaxed">
                {pendingToReview.length > 0
                  ? 'Pick a snack from your completed orders above to share your first review.'
                  : 'Once your Barely Junk order is marked Completed, you can review the snacks you purchased here.'}
              </p>
              {pendingToReview.length === 0 && (
                <button
                  type="button"
                  onClick={() => navigate('shop', { category: 'All', search: '' })}
                  className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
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
                const statusMeta = REVIEW_STATUS_META[review.status];

                return (
                  <article
                    key={review.id}
                    className="bg-white rounded-2xl border border-[#EAE5D9] overflow-hidden"
                  >
                    <div className="px-4 sm:px-5 py-3 bg-[#F6F3EA]/70 border-b border-[#EAE6DC] flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex items-center gap-3 min-w-0">
                        <button
                          type="button"
                          onClick={() =>
                            navigate('product', { productId: product.id })
                          }
                          className="w-10 h-10 rounded-lg bg-white border border-[#EAE5D9] p-1 shrink-0 cursor-pointer"
                        >
                          <ProductImage
                            src={product.image}
                            alt={product.name}
                            className="w-full h-full object-contain mix-blend-multiply"
                          />
                        </button>
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() =>
                              navigate('product', { productId: product.id })
                            }
                            className="font-display text-sm sm:text-base font-bold text-[#1D3F1E] hover:text-[#3a6b35] truncate block text-left cursor-pointer"
                          >
                            {product.name}
                          </button>
                          <p className="text-xs text-neutral-500 tabular-nums">
                            Order #{review.orderId} ·{' '}
                            {formatReviewDate(review.updatedAt || review.createdAt)}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold ${statusMeta.badgeClass}`}
                        >
                          {renderReviewStatusIcon(review.status)}
                          <span>{statusMeta.label}</span>
                        </span>
                      </div>
                    </div>

                    <div className="px-4 sm:px-5 py-4 space-y-2.5">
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

                        <button
                          type="button"
                          onClick={() => setEditTarget(review)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] text-[#1D3F1E] text-xs font-semibold transition-colors cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Edit Review</span>
                        </button>
                      </div>

                      {review.title && (
                        <h3 className="font-display text-sm sm:text-base font-bold text-[#1D3F1E]">
                          {review.title}
                        </h3>
                      )}

                      <p className="text-xs sm:text-sm text-neutral-700 leading-relaxed whitespace-pre-line">
                        {review.comment}
                      </p>

                      <p className="text-xs text-neutral-500 pt-1">
                        {review.status === 'Rejected' && review.moderationNote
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

      {/* Write Review Modal (from Ready to Review) */}
      {writeTarget && (
        <ReviewModal
          isOpen
          heading="Write a Review"
          productName={writeTarget.productName}
          productImage={writeTarget.productImage}
          onClose={() => setWriteTarget(null)}
          onSubmit={async (input) => {
            const res = await submitProductReview(writeTarget.productId, input);
            if (res.ok) {
              setWriteTarget(null);
              setLiveReviews(null);
              setLiveEligibleItems(null);
              setRefreshVersion((v) => v + 1);
            }
            return res;
          }}
        />
      )}

      {/* Edit Review Modal */}
      {editTarget && (
        <ReviewModal
          isOpen
          heading="Edit Your Review"
          productName={resolveProductById(products, editTarget.productId).name}
          productImage={resolveProductById(products, editTarget.productId).image}
          initialRating={editTarget.rating}
          initialTitle={editTarget.title ?? ''}
          initialComment={editTarget.comment}
          submitLabel="Save Changes"
          onClose={() => setEditTarget(null)}
          onSubmit={async (input) => {
            const res = await editProductReview(editTarget.id, input);
            if (res.ok) {
              setEditTarget(null);
              setLiveReviews(null);
              setLiveEligibleItems(null);
              setRefreshVersion((v) => v + 1);
            }
            return res;
          }}
        />
      )}
    </div>
  );
};
