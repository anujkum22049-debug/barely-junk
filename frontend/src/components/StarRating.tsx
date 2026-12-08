import React, { useState } from 'react';
import { Star } from 'lucide-react';

interface StarDisplayProps {
  rating: number;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}

const SIZE_CLASS: Record<NonNullable<StarDisplayProps['size']>, string> = {
  xs: 'w-3 h-3',
  sm: 'w-3.5 h-3.5',
  md: 'w-4 h-4',
  lg: 'w-5 h-5',
};

export const StarRatingDisplay: React.FC<StarDisplayProps> = ({
  rating,
  size = 'sm',
}) => {
  const iconClass = SIZE_CLASS[size];
  const hasRating = Number.isFinite(rating) && rating > 0;
  const rounded = hasRating ? Math.round(rating * 2) / 2 : 0;

  return (
    <div
      className="inline-flex items-center gap-0.5 shrink-0"
      aria-label={hasRating ? `${rating.toFixed(1)} out of 5 stars` : 'No reviews yet'}
    >
      {[1, 2, 3, 4, 5].map((star) => {
        const isFilled = hasRating && rounded >= star;
        const isHalf = hasRating && !isFilled && rounded >= star - 0.5;

        if (isHalf) {
          return (
            <span key={star} className={`relative inline-block ${iconClass}`}>
              <Star className={`${iconClass} text-[#DDD6C5] fill-[#DDD6C5]`} />
              <span className="absolute inset-0 overflow-hidden w-1/2">
                <Star className={`${iconClass} text-[#D9822B] fill-[#D9822B]`} />
              </span>
            </span>
          );
        }

        if (!hasRating) {
          return (
            <Star
              key={star}
              className={`${iconClass} text-[#C8BFA8] fill-transparent stroke-[1.75]`}
            />
          );
        }

        return (
          <Star
            key={star}
            className={`${iconClass} ${
              isFilled
                ? 'text-[#D9822B] fill-[#D9822B]'
                : 'text-[#DDD6C5] fill-[#DDD6C5]'
            }`}
          />
        );
      })}
    </div>
  );
};

interface StarRatingInputProps {
  value: number;
  onChange: (rating: number) => void;
  disabled?: boolean;
}

const RATING_LABELS: Record<number, string> = {
  1: 'Poor',
  2: 'Fair',
  3: 'Good',
  4: 'Very Good',
  5: 'Loved It',
};

export const StarRatingInput: React.FC<StarRatingInputProps> = ({
  value,
  onChange,
  disabled = false,
}) => {
  const [hovered, setHovered] = useState<number>(0);
  const displayValue = hovered || value;

  return (
    <div className="flex flex-wrap items-center gap-3">
      <div
        role="radiogroup"
        aria-label="Star rating"
        className="inline-flex items-center gap-1.5"
        onMouseLeave={() => setHovered(0)}
      >
        {[1, 2, 3, 4, 5].map((star) => {
          const active = star <= displayValue;
          const checked = star === value;
          return (
            <button
              key={star}
              type="button"
              role="radio"
              aria-checked={checked}
              aria-label={`${star} ${star === 1 ? 'star' : 'stars'}`}
              disabled={disabled}
              onMouseEnter={() => setHovered(star)}
              onClick={() => onChange(star)}
              className="p-1 rounded-lg transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-[#3a6b35] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Star
                className={`w-7 h-7 transition-colors ${
                  active
                    ? 'text-[#D9822B] fill-[#D9822B]'
                    : 'text-[#D7D0BF] fill-transparent hover:text-[#D9822B]'
                }`}
              />
            </button>
          );
        })}
      </div>

      {displayValue > 0 && (
        <span className="text-xs font-semibold text-[#1D3F1E] px-2.5 py-1 rounded-lg bg-[#EEF4EB] border border-[#D4E6CE]">
          {displayValue}/5 · {RATING_LABELS[displayValue]}
        </span>
      )}
    </div>
  );
};
