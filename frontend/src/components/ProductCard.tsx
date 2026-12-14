import React, { memo, useEffect, useState } from 'react';
import { ChevronDown, Minus, Plus } from 'lucide-react';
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
      className="group rounded-[22px] sm:rounded-[24px] border border-[#D8E3CA] bg-white p-3 sm:p-3.5 flex flex-col justify-between transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-[#BFD3A7] hover:shadow-[0_14px_30px_-18px_rgba(8,72,45,0.22)] cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D]"
    >
      <div>
        <div className="relative w-full aspect-square rounded-[10px] sm:rounded-[12px] bg-[#ECF2E3] overflow-hidden flex items-center justify-center p-2.5 sm:p-3 mb-2.5 sm:mb-3">
          <ProductImage
            src={product.image}
            alt={product.name}
            width={280}
            height={280}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            decoding={priority ? 'sync' : 'async'}
            sizes="(max-width: 640px) 46vw, (max-width: 1024px) 31vw, 23vw"
            className="w-full h-full object-contain object-center mix-blend-multiply transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.05]"
          />

          {!inStock && (
            <span className="absolute top-2.5 right-2.5 z-10 px-2.5 py-0.5 rounded-full bg-white/95 border border-[#D6E1C8] text-[#101410] text-[11px] font-medium">
              Out of Stock
            </span>
          )}
        </div>

        <div className="pt-0.5">
          <p className="text-[12px] font-medium text-[#5E5E61] truncate">
            {product.category}
          </p>
          <h3 className="mt-0.5 font-display text-[15px] font-semibold text-[#101410] leading-[1.32] line-clamp-2 min-h-[2.5rem]">
            {product.name}
          </h3>

          <div
            className="mt-1.5 min-h-[24px] flex items-center"
            onClick={(e) => e.stopPropagation()}
          >
            {product.availableSizes.length > 1 ? (
              <div className="relative inline-flex items-center">
                <select
                  aria-label={`Select pack size for ${product.shortName}`}
                  value={selectedSize}
                  onChange={(e) => setSelectedSize(e.target.value as PackSize)}
                  className="appearance-none bg-transparent pr-4 py-0.5 text-[12.5px] font-medium text-[#5E5E61] hover:text-[#08482D] cursor-pointer focus:outline-none tabular-nums"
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
                <ChevronDown className="w-3.5 h-3.5 text-[#08482D] pointer-events-none absolute right-0" />
              </div>
            ) : (
              <span className="text-[12.5px] font-medium text-[#5E5E61] py-0.5 tabular-nums">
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
            className="mt-1 min-h-[22px] inline-flex items-center gap-1.5 text-left rounded-md py-0.5 transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] cursor-pointer max-w-full"
          >
            <StarRatingDisplay rating={averageRating} size="xs" />
            <span
              className={`text-[12px] leading-none whitespace-nowrap truncate tabular-nums ${
                reviewCount > 0
                  ? 'font-medium text-[#101410]'
                  : 'font-normal text-[#5E5E61]'
              }`}
            >
              {reviewCount} {reviewCount === 1 ? 'rating' : 'ratings'}
            </span>
          </button>
        </div>
      </div>

      <div className="pt-3 mt-2 border-t border-[#EBF0E2] flex items-center justify-between gap-2">
        <div className="min-h-[34px] flex flex-col justify-center leading-[1.15] tabular-nums min-w-0">
          <span className="font-display text-[16px] font-bold text-[#101410]">
            ₹{activePricing.price}
          </span>
          {activePricing.mrp > activePricing.price && (
            <span className="text-[12px] text-[#5E5E61] line-through">
              ₹{activePricing.mrp}
            </span>
          )}
        </div>

        {!inStock ? (
          <span className="text-[12px] font-medium text-[#5E5E61]">
            Sold Out
          </span>
        ) : activeQtyInCart > 0 ? (
          <motion.div
            initial={{ scale: 0.92 }}
            animate={{ scale: 1 }}
            transition={SPRING_TACTILE}
            onClick={(e) => e.stopPropagation()}
            className="h-9 min-w-[78px] inline-flex items-center justify-between rounded-full bg-[#08482D] text-white shadow-xs shrink-0"
          >
            <motion.button
              type="button"
              whileTap={{ scale: 0.88 }}
              aria-label={`Decrease quantity of ${product.shortName}`}
              onClick={() =>
                updateQuantity(product.id, selectedSize, activeQtyInCart - 1)
              }
              className="h-full px-2.5 hover:bg-[#063822] rounded-l-full transition-colors cursor-pointer flex items-center justify-center"
            >
              <Minus className="w-3.5 h-3.5" />
            </motion.button>
            <span className="px-1 text-center text-[13px] font-bold tabular-nums">
              {activeQtyInCart}
            </span>
            <motion.button
              type="button"
              whileTap={{ scale: 0.88 }}
              aria-label={`Increase quantity of ${product.shortName}`}
              onClick={() =>
                updateQuantity(product.id, selectedSize, activeQtyInCart + 1)
              }
              className="h-full px-2.5 hover:bg-[#063822] rounded-r-full transition-colors cursor-pointer flex items-center justify-center"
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
            className="h-9 min-w-[72px] px-4 rounded-full text-[13px] font-semibold shrink-0 active:scale-[0.95]"
          >
            Add
          </Button>
        )}
      </div>
    </Card>
  );
});
