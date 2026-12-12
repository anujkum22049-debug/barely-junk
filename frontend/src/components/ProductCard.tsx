import React, { memo, useEffect, useState } from 'react';
import { ChevronDown, Minus, Plus } from 'lucide-react';
import { motion } from 'motion/react';
import { useStore } from '../context/StoreContext';
import { PackSize, Product } from '../types';
import { getPackPricing, isVariantInStock } from '../utils/catalog';
import { SPRING_TACTILE } from './MotionPrimitives';
import { ProductImage } from './ProductImage';
import { StarRatingDisplay } from './StarRating';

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
  tone = 'default',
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
    <article
      onClick={handleOpenProduct}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleOpenProduct();
        }
      }}
      tabIndex={0}
      className={`group bg-white rounded-2xl border p-3 flex flex-col justify-between transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:shadow-[0_14px_28px_-16px_rgba(29,63,30,0.18)] cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#318616] ${
        tone === 'warm'
          ? 'border-[#EAE5D9] hover:border-[#D7CEBB]'
          : 'border-neutral-200/90 hover:border-neutral-300'
      }`}
    >
      <div>
        <div className="relative w-full aspect-square rounded-xl bg-[#FAF7F0] overflow-hidden flex items-center justify-center p-2.5 mb-2.5">
          <ProductImage
            src={product.image}
            alt={product.name}
            width={240}
            height={240}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            decoding={priority ? 'sync' : 'async'}
            sizes="(max-width: 640px) 46vw, (max-width: 1024px) 24vw, 19vw"
            className="w-full h-full object-contain object-center mix-blend-multiply transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.06]"
          />

          {!inStock && (
            <span className="absolute top-2 right-2 z-10 px-2 py-0.5 rounded-md bg-white/95 border border-[#EAE5D9] text-neutral-700 text-[10px] font-semibold">
              Out of Stock
            </span>
          )}
        </div>

        <div className="pt-0.5">
          <p className="text-[11px] font-medium text-[#5E6D5A] tracking-wide truncate">
            {product.category}
          </p>
          <h3 className="mt-0.5 font-display text-[13.5px] font-semibold text-[#152815] leading-[1.3] line-clamp-2 min-h-[2.2rem]">
            {product.name}
          </h3>

          <div
            className="mt-1 min-h-[24px] flex items-center"
            onClick={(e) => e.stopPropagation()}
          >
            {product.availableSizes.length > 1 ? (
              <div className="relative inline-flex items-center">
                <select
                  aria-label={`Select pack size for ${product.shortName}`}
                  value={selectedSize}
                  onChange={(e) => setSelectedSize(e.target.value as PackSize)}
                  className="appearance-none bg-transparent pr-4 py-0.5 text-[12px] font-medium text-neutral-500 hover:text-[#152815] cursor-pointer focus:outline-none tabular-nums"
                >
                  {product.availableSizes.map((size) => {
                    const sizeAvailable = isVariantInStock(product, size);
                    return (
                      <option key={size} value={size}>
                        {sizeAvailable ? size : `${size} (Out of Stock)`}
                      </option>
                    );
                  })}
                </select>
                <ChevronDown className="w-3 h-3 text-[#318616] pointer-events-none absolute right-0" />
              </div>
            ) : (
              <span className="text-[12px] font-medium text-neutral-500 py-0.5 tabular-nums">
                {selectedSize}
              </span>
            )}
          </div>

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
                : `0 ratings yet for ${product.shortName}. View ratings`
            }
            className="mt-1 min-h-[20px] inline-flex items-center gap-1.5 text-left rounded-md py-0.5 transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#318616] cursor-pointer max-w-full"
          >
            <StarRatingDisplay rating={averageRating} size="xs" />
            <span
              className={`text-[11.5px] leading-none whitespace-nowrap truncate tabular-nums ${
                reviewCount > 0
                  ? 'font-medium text-[#152815]'
                  : 'font-normal text-neutral-400'
              }`}
            >
              {reviewCount} {reviewCount === 1 ? 'rating' : 'ratings'}
            </span>
          </button>
        </div>
      </div>

      <div className="pt-2.5 mt-1 border-t border-[#F3EFE4] flex items-center justify-between gap-2">
        <div className="min-h-[30px] flex flex-col justify-center leading-[1.15] tabular-nums min-w-0">
          <span className="text-[14px] font-bold text-[#152815]">
            ₹{activePricing.price}
          </span>
          {activePricing.mrp > activePricing.price && (
            <span className="text-[11px] text-neutral-400 line-through">
              ₹{activePricing.mrp}
            </span>
          )}
        </div>

        {!inStock ? (
          <span className="text-[11px] font-semibold text-neutral-400">
            Sold Out
          </span>
        ) : activeQtyInCart > 0 ? (
          <motion.div
            initial={{ scale: 0.92 }}
            animate={{ scale: 1 }}
            transition={SPRING_TACTILE}
            onClick={(e) => e.stopPropagation()}
            className="h-[32px] min-w-[64px] sm:min-w-[68px] inline-flex items-center justify-between rounded-lg bg-[#318616] text-white shadow-xs shrink-0"
          >
            <motion.button
              type="button"
              whileTap={{ scale: 0.88 }}
              aria-label={`Decrease quantity of ${product.shortName}`}
              onClick={() =>
                updateQuantity(product.id, selectedSize, activeQtyInCart - 1)
              }
              className="h-full px-1.5 hover:bg-[#266b11] rounded-l-lg transition-colors cursor-pointer flex items-center justify-center"
            >
              <Minus className="w-3 h-3" />
            </motion.button>
            <span className="px-1 text-center text-[12px] font-bold tabular-nums">
              {activeQtyInCart}
            </span>
            <motion.button
              type="button"
              whileTap={{ scale: 0.88 }}
              aria-label={`Increase quantity of ${product.shortName}`}
              onClick={() =>
                updateQuantity(product.id, selectedSize, activeQtyInCart + 1)
              }
              className="h-full px-1.5 hover:bg-[#266b11] rounded-r-lg transition-colors cursor-pointer flex items-center justify-center"
            >
              <Plus className="w-3 h-3" />
            </motion.button>
          </motion.div>
        ) : (
          <motion.button
            type="button"
            whileTap={{ scale: 0.93 }}
            onClick={(e) => handleAddToCart(e, selectedSize)}
            aria-label={`Add ${product.shortName} to cart`}
            className="h-[32px] min-w-[64px] sm:min-w-[68px] px-3 rounded-lg border border-[#318616] bg-[#f7fff9] hover:bg-[#318616] text-[#318616] hover:text-white text-[12px] font-bold tracking-wide transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            ADD
          </motion.button>
        )}
      </div>
    </article>
  );
});
