import React, { useState } from 'react';
import { Star, X } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { ReviewEligibilityItem } from '../types';
import { ProductImage } from './ProductImage';
import { ReviewModal } from './ReviewForm';

const SUPPRESSED_ROUTES = new Set(['checkout', 'auth', 'order-success', 'cart', 'admin']);

export const ReviewReminderBanner: React.FC = () => {
  const {
    currentPage,
    activeReviewReminder,
    submitProductReview,
    snoozeProductReviewReminder,
    dismissReviewReminderSession,
  } = useStore();

  const [modalTarget, setModalTarget] = useState<ReviewEligibilityItem | null>(
    null
  );

  const shouldHideFloatingReminder =
    !activeReviewReminder || SUPPRESSED_ROUTES.has(currentPage);

  return (
    <>
      {!shouldHideFloatingReminder && activeReviewReminder && !modalTarget && (
        <aside
          aria-label="Product rating reminder"
          className="fixed bottom-[calc(70px+env(safe-area-inset-bottom))] md:bottom-5 left-3 right-3 sm:left-auto sm:right-5 sm:w-[370px] z-30 bg-white rounded-2xl border border-[#EAE5D9] shadow-[0_10px_30px_rgba(29,63,30,0.12)] p-4"
        >
          <div className="flex items-start gap-3">
            <div className="w-12 h-12 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] p-1.5 shrink-0">
              <ProductImage
                src={activeReviewReminder.productImage}
                alt={activeReviewReminder.productName}
                className="w-full h-full object-contain mix-blend-multiply"
              />
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-start justify-between gap-2">
                <p className="font-display text-sm font-bold text-[#1D3F1E] leading-snug">
                  How was your last order?
                </p>
                <button
                  type="button"
                  onClick={() =>
                    snoozeProductReviewReminder(activeReviewReminder.productId)
                  }
                  aria-label="Remind me later"
                  className="p-1 -mr-1 -mt-1 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-[#F6F3EA] transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-neutral-600 mt-0.5 leading-relaxed">
                Tap 1–5 stars to rate{' '}
                <span className="font-semibold text-[#1D3F1E]">
                  {activeReviewReminder.productName}
                </span>
                .
              </p>

              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setModalTarget(activeReviewReminder)}
                  className="px-3.5 py-1.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Star className="w-3.5 h-3.5" />
                  <span>Rate Product</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    snoozeProductReviewReminder(activeReviewReminder.productId)
                  }
                  className="px-3 py-1.5 rounded-xl border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] text-neutral-700 text-xs font-semibold transition-colors cursor-pointer"
                >
                  Maybe Later
                </button>
              </div>
            </div>
          </div>
        </aside>
      )}

      {modalTarget && (
        <ReviewModal
          isOpen
          heading="Rate Your Snack"
          productName={modalTarget.productName}
          productImage={modalTarget.productImage}
          submitLabel="Submit Rating"
          onClose={() => setModalTarget(null)}
          onSubmit={async (input) => {
            const res = await submitProductReview(modalTarget.productId, input);
            if (res.ok) {
              setModalTarget(null);
              dismissReviewReminderSession();
            }
            return res;
          }}
        />
      )}
    </>
  );
};
