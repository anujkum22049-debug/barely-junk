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
      aria-label={hasRating ? `${rating.toFixed(1)} out of 5 stars` : '0 ratings'}
    >
      {[1, 2, 3, 4, 5].map((star) => {
        const isFilled = hasRating && rounded >= star;
        const isHalf = hasRating && !isFilled && rounded >= star - 0.5;

        if (isHalf) {
          return (
            <span key={star} className={`relative inline-block ${iconClass}`}>
              <Star className={`${iconClass} text-[#DDD6C5] fill-[#DDD6C5] dark:text-[#4B525C] dark:fill-[#4B525C]`} />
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
              className={`${iconClass} text-[#C2CEB7] dark:text-[#666F7B] fill-transparent stroke-[1.75]`}
            />
          );
        }

        return (
          <Star
            key={star}
            className={`${iconClass} ${
              isFilled
                ? 'text-[#D9822B] fill-[#D9822B]'
                : 'text-[#DCE5D3] fill-[#DCE5D3] dark:text-[#3F464F] dark:fill-[#3F464F]'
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
  size?: 'md' | 'lg';
}

export const StarRatingInput: React.FC<StarRatingInputProps> = ({
  value,
  onChange,
  disabled = false,
  size = 'md',
}) => {
  const [hovered, setHovered] = useState<number>(0);
  const displayValue = hovered || value;
  const starSizeClass = size === 'lg' ? 'w-7 h-7 sm:w-8 sm:h-8' : 'w-7 h-7';

  return (
    <div className="flex flex-wrap items-center gap-3">
      <div
        role="radiogroup"
        aria-label="Star rating"
        className="inline-flex items-center gap-1"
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
              aria-label={`Rate ${star} ${star === 1 ? 'star' : 'stars'}`}
              disabled={disabled}
              onMouseEnter={() => {
                if (!disabled) setHovered(star);
              }}
              onClick={() => {
                if (!disabled) onChange(star);
              }}
              className="min-w-[40px] min-h-[40px] p-1.5 rounded-full flex items-center justify-center transition-transform hover:scale-110 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
            >
              <Star
                className={`${starSizeClass} transition-colors ${
                  active
                    ? 'text-[#D9822B] fill-[#D9822B]'
                    : 'text-[#C2CEB7] dark:text-[#666F7B] fill-transparent hover:text-[#D9822B]'
                }`}
              />
            </button>
          );
        })}
      </div>

      {displayValue > 0 ? (
        <span className="text-[13px] font-display font-semibold text-[#08482D] dark:text-[#8FE09F] tabular-nums">
          {displayValue} / 5 {displayValue === 1 ? 'Star' : 'Stars'}
        </span>
      ) : (
        <span className="text-[13px] text-[#5E5E61] dark:text-[#B8C0C8]">Select 1 to 5 stars</span>
      )}
    </div>
  );
};
