import React, { useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { ProductImage } from './ProductImage';
import { StarRatingInput } from './StarRating';
import {
  MAX_REVIEW_COMMENT_LENGTH,
  MAX_REVIEW_TITLE_LENGTH,
  MIN_REVIEW_COMMENT_LENGTH,
  ReviewFormInput,
  validateReviewInput,
} from '../services/reviewService';

interface ReviewFormProps {
  productName: string;
  productImage: string;
  initialRating?: number;
  initialTitle?: string;
  initialComment?: string;
  submitLabel?: string;
  onSubmit: (
    input: ReviewFormInput
  ) => Promise<{ ok: boolean; message: string }>;
  onCancel?: () => void;
}

export const ReviewForm: React.FC<ReviewFormProps> = ({
  productName,
  productImage,
  initialRating = 0,
  initialTitle = '',
  initialComment = '',
  submitLabel = 'Submit Review',
  onSubmit,
  onCancel,
}) => {
  const [rating, setRating] = useState<number>(initialRating);
  const [title, setTitle] = useState<string>(initialTitle);
  const [comment, setComment] = useState<string>(initialComment);
  const [fieldErrors, setFieldErrors] = useState<{
    rating?: string;
    title?: string;
    comment?: string;
  }>({});
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setRating(initialRating);
    setTitle(initialTitle);
    setComment(initialComment);
    setFieldErrors({});
    setSubmitError('');
  }, [initialRating, initialTitle, initialComment]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;

    const check = validateReviewInput({ rating, title, comment });
    if (!check.valid) {
      setFieldErrors(check.errors);
      setSubmitError('');
      return;
    }

    setFieldErrors({});
    setSubmitError('');
    setSubmitting(true);
    try {
      const result = await onSubmit({
        rating,
        title: title.trim() || undefined,
        comment: comment.trim(),
      });
      if (!result.ok) {
        setSubmitError(result.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-4">
      {/* Product Header */}
      <div className="flex items-center gap-3.5 p-3 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9]">
        <div className="w-12 h-12 rounded-lg bg-white border border-[#EAE5D9] p-1 shrink-0">
          <ProductImage
            src={productImage}
            alt={productName}
            className="w-full h-full object-contain mix-blend-multiply"
          />
        </div>
        <div className="min-w-0">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#3a6b35]">
            Reviewing Snack
          </p>
          <p className="font-display text-sm sm:text-base font-bold text-[#1D3F1E] truncate">
            {productName}
          </p>
        </div>
      </div>

      {/* Mandatory 1-5 Star Rating */}
      <div>
        <label className="block text-xs font-semibold text-neutral-800 mb-1.5">
          Overall Rating <span className="text-red-600">*</span>
        </label>
        <StarRatingInput
          value={rating}
          onChange={(val) => {
            setRating(val);
            if (fieldErrors.rating) {
              setFieldErrors((prev) => ({ ...prev, rating: undefined }));
            }
          }}
          disabled={submitting}
        />
        {fieldErrors.rating && (
          <p role="alert" className="mt-1 text-xs font-medium text-red-600">
            {fieldErrors.rating}
          </p>
        )}
      </div>

      {/* Optional Review Title */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label
            htmlFor="review-title-input"
            className="text-xs font-semibold text-neutral-800"
          >
            Review Title{' '}
            <span className="font-normal text-neutral-500">(Optional)</span>
          </label>
          <span className="text-[11px] text-neutral-400 tabular-nums">
            {title.length}/{MAX_REVIEW_TITLE_LENGTH}
          </span>
        </div>
        <input
          id="review-title-input"
          type="text"
          maxLength={MAX_REVIEW_TITLE_LENGTH}
          disabled={submitting}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            if (fieldErrors.title) {
              setFieldErrors((prev) => ({ ...prev, title: undefined }));
            }
          }}
          placeholder="e.g. Crisp crunch and balanced masala"
          className="w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl focus:outline-none focus:bg-white focus:border-[#3a6b35]"
        />
        {fieldErrors.title && (
          <p role="alert" className="mt-1 text-xs font-medium text-red-600">
            {fieldErrors.title}
          </p>
        )}
      </div>

      {/* Mandatory Written Comment */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label
            htmlFor="review-comment-input"
            className="text-xs font-semibold text-neutral-800"
          >
            Your Review <span className="text-red-600">*</span>
          </label>
          <span className="text-[11px] text-neutral-400 tabular-nums">
            {comment.trim().length}/{MAX_REVIEW_COMMENT_LENGTH}
          </span>
        </div>
        <textarea
          id="review-comment-input"
          rows={4}
          maxLength={MAX_REVIEW_COMMENT_LENGTH}
          disabled={submitting}
          value={comment}
          onChange={(e) => {
            setComment(e.target.value);
            if (fieldErrors.comment) {
              setFieldErrors((prev) => ({ ...prev, comment: undefined }));
            }
          }}
          placeholder={`Tell us about the taste, crunch, and freshness (at least ${MIN_REVIEW_COMMENT_LENGTH} characters)...`}
          className="w-full px-3.5 py-2.5 text-sm bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl focus:outline-none focus:bg-white focus:border-[#3a6b35] resize-y"
        />
        {fieldErrors.comment && (
          <p role="alert" className="mt-1 text-xs font-medium text-red-600">
            {fieldErrors.comment}
          </p>
        )}
      </div>

      {submitError && (
        <p
          role="alert"
          className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5"
        >
          {submitError}
        </p>
      )}

      <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5 pt-1">
        {onCancel && (
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="w-full sm:w-auto px-4 py-2.5 rounded-xl border border-[#EAE5D9] bg-white hover:bg-[#F6F3EA] text-[#1D3F1E] text-sm font-semibold transition-colors cursor-pointer disabled:opacity-60"
          >
            Cancel
          </button>
        )}
        <button
          type="submit"
          disabled={submitting}
          className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] disabled:bg-neutral-300 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
          <span>{submitting ? 'Submitting...' : submitLabel}</span>
        </button>
      </div>
    </form>
  );
};

interface ReviewModalProps {
  isOpen: boolean;
  heading: string;
  productName: string;
  productImage: string;
  initialRating?: number;
  initialTitle?: string;
  initialComment?: string;
  submitLabel?: string;
  onClose: () => void;
  onSubmit: (
    input: ReviewFormInput
  ) => Promise<{ ok: boolean; message: string }>;
}

export const ReviewModal: React.FC<ReviewModalProps> = ({
  isOpen,
  heading,
  productName,
  productImage,
  initialRating,
  initialTitle,
  initialComment,
  submitLabel,
  onClose,
  onSubmit,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/45 backdrop-blur-[1px] p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="review-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl border border-[#EAE5D9] shadow-2xl max-h-[92vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-[#EAE5D9] flex items-center justify-between gap-3 sticky top-0 bg-white z-10">
          <h2
            id="review-modal-title"
            className="font-display text-lg font-extrabold text-[#1D3F1E]"
          >
            {heading}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close review form"
            className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-950 hover:bg-[#F6F3EA] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <ReviewForm
            productName={productName}
            productImage={productImage}
            initialRating={initialRating}
            initialTitle={initialTitle}
            initialComment={initialComment}
            submitLabel={submitLabel}
            onSubmit={onSubmit}
            onCancel={onClose}
          />
        </div>
      </div>
    </div>
  );
};
