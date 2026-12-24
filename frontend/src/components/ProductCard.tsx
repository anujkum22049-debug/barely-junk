import React, { memo, useEffect, useState } from 'react';
import { Minus, Plus, ShoppingCart } from 'lucide-react';
import { motion } from 'motion/react';
import { useStore } from '../context/StoreContext';
import { PackSize, Product } from '../types';
import { getPackPricing, isVariantInStock } from '../utils/catalog';
import { SPRING_TACTILE } from './MotionPrimitives';
import { ProductImage } from './ProductImage';
import { StarRatingDisplay } from './StarRating';
import { Button } from './ui/button';
import { Card } from './ui/card';

interface ProductCardProps {
  product: Product;
  buttonVariant?: 'blinkit';
  preferredSize?: PackSize;
  tone?: 'default' | 'warm';
  priority?: boolean;
}

export const ProductCard: React.FC<ProductCardProps> = memo(({
  product,
  preferredSize,
  priority = false,
}) => {
  const { cartQuantityMap, navigate, addToCart, updateQuantity } = useStore();
  const [selectedSize, setSelectedSize] = useState<PackSize>(
    preferredSize && product.availableSizes.includes(preferredSize)
      ? preferredSize
      : product.defaultSize
  );

  useEffect(() => {
    if (preferredSize && product.availableSizes.includes(preferredSize)) {
      setSelectedSize(preferredSize);
    } else {
      setSelectedSize(product.defaultSize);
    }
  }, [preferredSize, product.availableSizes, product.defaultSize]);

  const inStock = isVariantInStock(product, selectedSize);
  const activePricing = getPackPricing(product, selectedSize);
  const reviewCount =
    typeof product.reviewCount === 'number' && Number.isFinite(product.reviewCount)
      ? Math.max(0, Math.floor(product.reviewCount))
      : 0;
  const averageRating =
    reviewCount > 0 &&
    typeof product.averageRating === 'number' &&
    Number.isFinite(product.averageRating)
      ? Math.max(0, Math.min(5, product.averageRating))
      : 0;

  const activeQtyInCart =
    cartQuantityMap.get(`${product.id}::${selectedSize}`) ?? 0;

  const handleOpenProduct = () => {
    navigate('product', { productId: product.id });
  };

  const handleAddToCart = (e: React.MouseEvent, size: PackSize = product.defaultSize) => {
    e.stopPropagation();
    if (!inStock) return;
    addToCart(product.id, size, 1);
  };

  return (
    <Card
      onClick={handleOpenProduct}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleOpenProduct();
        }
      }}
      tabIndex={0}
      className="group rounded-[20px] sm:rounded-[24px] border border-[#D8E3CA] dark:border-white/[0.08] bg-white dark:bg-[#262A2F] dark:shadow-[0_10px_28px_-16px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.06)] p-2.5 sm:p-3.5 flex flex-col justify-between transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-[#BFD3A7] dark:hover:border-[#6DD184]/40 hover:shadow-[0_14px_30px_-18px_rgba(8,72,45,0.22)] dark:hover:shadow-[0_18px_36px_-18px_rgba(0,0,0,0.72),inset_0_1px_0_rgba(255,255,255,0.08)] cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184]"
    >
      <div>
        {/* 1. Product Image — kept crisp on clean white ground with zero darkening filters */}
        <div className="relative w-full aspect-square rounded-[10px] sm:rounded-[12px] bg-white dark:bg-[#F7F8F7] dark:ring-1 dark:ring-black/5 overflow-hidden flex items-center justify-center mb-1.5 sm:mb-2.5">
          <ProductImage
            src={product.image}
            alt={product.name}
            width={280}
            height={280}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            decoding={priority ? 'sync' : 'async'}
            sizes="(max-width: 640px) 46vw, (max-width: 1024px) 31vw, 23vw"
            className="w-full h-full object-contain object-center transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.03]"
          />

          {(product.isBestSeller === true || !inStock) && (
            <div className="absolute top-2 right-2 sm:top-2.5 sm:right-2.5 z-10 flex flex-col items-end gap-1 pointer-events-none">
              {product.isBestSeller === true && (
                <span className="px-2 py-0.5 rounded-full bg-[#F2F7EB]/95 dark:bg-[#1E3126]/95 border border-[#CFE0B9] dark:border-[#3A5A46] text-[#08482D] dark:text-[#8FE09F] text-[10px] sm:text-[10.5px] font-semibold tracking-[0.01em] leading-tight">
                  Best Seller
                </span>
              )}
              {!inStock && (
                <span className="px-2 py-0.5 rounded-full bg-white/95 dark:bg-[#262A2F]/95 border border-[#D6E1C8] dark:border-[#454C56] text-[#101410] dark:text-[#F4F6F4] text-[10px] sm:text-[10.5px] font-medium leading-tight">
                  Out of Stock
                </span>
              )}
            </div>
          )}
        </div>

        {/* 2. Category + 3. Product Name + 4. Rating + 5. Pack Size Pills */}
        <div className="flex flex-col">
          <p className="text-[11.5px] sm:text-[12px] font-medium text-[#5E5E61] dark:text-[#B8C0C8] truncate">
            {product.category}
          </p>

          <h3 className="mt-0.5 font-display text-[14px] sm:text-[15.5px] font-bold text-[#101410] dark:text-[#F4F6F4] leading-[1.28] line-clamp-2 min-h-0 sm:min-h-[2.5rem]">
            {product.name}
          </h3>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              navigate('product', {
                productId: product.id,
                sectionId: 'product-reviews',
              });
            }}
            aria-label={
              reviewCount > 0
                ? `${averageRating.toFixed(1)} out of 5 stars from ${reviewCount} ${
                    reviewCount === 1 ? 'rating' : 'ratings'
                  }. View ratings`
                : `0 Rating yet for ${product.shortName}. View ratings`
            }
            className="mt-1 sm:mt-1.5 min-h-[20px] sm:min-h-[22px] inline-flex items-center gap-1.5 text-left rounded-md py-0.5 transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] cursor-pointer max-w-full self-start"
          >
            <StarRatingDisplay rating={averageRating} size="xs" />
            <span
              className={`text-[11.5px] sm:text-[12px] leading-none whitespace-nowrap truncate tabular-nums ${
                reviewCount > 0
                  ? 'font-medium text-[#101410] dark:text-[#F4F6F4]'
                  : 'font-normal text-[#5E5E61] dark:text-[#B8C0C8]'
              }`}
            >
              {reviewCount === 0
                ? '0 Rating'
                : `${reviewCount} ${reviewCount === 1 ? 'Rating' : 'Ratings'}`}
            </span>
          </button>

          {/* Direct Pack Size Selection Row (50g | 100g | 200g) */}
          <div
            className="mt-1.5 sm:mt-2 flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label={`Select pack size for ${product.shortName}`}
            onClick={(e) => e.stopPropagation()}
          >
            {product.availableSizes.map((size) => {
              const isSelected = size === selectedSize;
              const sizeAvailable = isVariantInStock(product, size);
              return (
                <button
                  key={size}
                  type="button"
                  onClick={() => setSelectedSize(size)}
                  aria-pressed={isSelected}
                  aria-label={`${size}${sizeAvailable ? '' : ' (Out of stock)'}`}
                  className={`px-2 sm:px-2.5 py-1 rounded-[9px] border text-[11px] sm:text-[11.5px] leading-none tabular-nums transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] ${
                    isSelected
                      ? 'border-[#08482D] dark:border-[#6DD184] bg-[#ECF2E3] dark:bg-[#223A2C] text-[#08482D] dark:text-[#8FE09F] font-bold shadow-[0_1px_2px_rgba(8,72,45,0.08)]'
                      : 'border-[#D6E1C8] dark:border-[#454C56] bg-white dark:bg-[#22262B] text-[#5E5E61] dark:text-[#CCD3DA] font-medium hover:border-[#08482D]/45 dark:hover:border-[#6DD184]/60 hover:text-[#101410] dark:hover:text-[#F4F6F4]'
                  } ${!sizeAvailable ? 'opacity-55 line-through' : ''}`}
                >
                  {size}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 7. Divider + 8. Inline Price/MRP & Cart Button */}
      <div className="pt-2 sm:pt-3 mt-2 sm:mt-3 border-t border-[#E6ECD9] dark:border-[#353A41] flex items-center justify-between gap-2">
        <div className="min-h-[24px] sm:min-h-[32px] flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-none tabular-nums min-w-0">
          <span className="font-display text-[15.5px] sm:text-[17px] font-bold text-[#101410] dark:text-[#F4F6F4]">
            ₹{activePricing.price}
          </span>
          {activePricing.mrp > activePricing.price && (
            <span className="text-[11.5px] sm:text-[12.5px] text-[#5E5E61] dark:text-[#9AA3AD] line-through">
              ₹{activePricing.mrp}
            </span>
          )}
        </div>

        {!inStock ? (
          <span className="text-[11.5px] sm:text-[12px] font-medium text-[#5E5E61] dark:text-[#9AA3AD] shrink-0">
            Sold Out
          </span>
        ) : activeQtyInCart > 0 ? (
          <motion.div
            initial={{ scale: 0.92 }}
            animate={{ scale: 1 }}
            transition={SPRING_TACTILE}
            onClick={(e) => e.stopPropagation()}
            className="h-8 sm:h-9 min-w-[74px] sm:min-w-[82px] inline-flex items-center justify-between rounded-full bg-[#08482D] dark:bg-[#2E8B57] text-white shadow-xs shrink-0"
          >
            <motion.button
              type="button"
              whileTap={{ scale: 0.88 }}
              aria-label={`Decrease quantity of ${product.shortName}`}
              onClick={() =>
                updateQuantity(product.id, selectedSize, activeQtyInCart - 1)
              }
              className="h-full px-2 sm:px-2.5 hover:bg-[#063822] dark:hover:bg-[#369D63] rounded-l-full transition-colors cursor-pointer flex items-center justify-center"
            >
              <Minus className="w-3.5 h-3.5" />
            </motion.button>
            <span className="px-1 text-center text-[12.5px] sm:text-[13px] font-bold tabular-nums">
              {activeQtyInCart}
            </span>
            <motion.button
              type="button"
              whileTap={{ scale: 0.88 }}
              aria-label={`Increase quantity of ${product.shortName}`}
              onClick={() =>
                updateQuantity(product.id, selectedSize, activeQtyInCart + 1)
              }
              className="h-full px-2 sm:px-2.5 hover:bg-[#063822] dark:hover:bg-[#369D63] rounded-r-full transition-colors cursor-pointer flex items-center justify-center"
            >
              <Plus className="w-3.5 h-3.5" />
            </motion.button>
          </motion.div>
        ) : (
          <Button
            type="button"
            variant="storeAdd"
            size="sm"
            onClick={(e) => handleAddToCart(e, selectedSize)}
            aria-label={`Add ${product.shortName} to cart`}
            className="h-8 sm:h-9 px-3 sm:px-3.5 rounded-full text-[12px] sm:text-[13px] font-semibold gap-1.5 shrink-0 active:scale-[0.95]"
          >
            <ShoppingCart className="w-3.5 h-3.5 shrink-0" />
            <span>Cart</span>
          </Button>
        )}
      </div>
    </Card>
  );
});
