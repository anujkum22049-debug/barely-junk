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
      className="group rounded-[20px] sm:rounded-[24px] border border-[#D8E3CA] bg-white p-2.5 sm:p-3.5 flex flex-col justify-between transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-0.5 hover:border-[#BFD3A7] hover:shadow-[0_14px_30px_-18px_rgba(8,72,45,0.22)] cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D]"
    >
      <div>
        {/* 1. Product Image */}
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

        {/* 2. Category + 3. Product Name + 4. Short Description + 5. Rating + 6. Pack Size Pills */}
        <div className="pt-0.5 flex flex-col">
          <p className="text-[11.5px] sm:text-[12px] font-medium text-[#5E5E61] truncate">
            {product.category}
          </p>

          <h3 className="mt-0.5 font-display text-[14px] sm:text-[15.5px] font-bold text-[#101410] leading-[1.28] line-clamp-2 min-h-[2.3rem] sm:min-h-[2.5rem]">
            {product.name}
          </h3>

          <p className="mt-1 text-[11.5px] sm:text-[12.5px] text-[#5E5E61] leading-[1.38] line-clamp-2 min-h-[2.05rem] sm:min-h-[2.2rem]">
            {product.shortDescription}
          </p>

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
            className="mt-1.5 min-h-[22px] inline-flex items-center gap-1.5 text-left rounded-md py-0.5 transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] cursor-pointer max-w-full self-start"
          >
            <StarRatingDisplay rating={averageRating} size="xs" />
            <span
              className={`text-[11.5px] sm:text-[12px] leading-none whitespace-nowrap truncate tabular-nums ${
                reviewCount > 0
                  ? 'font-medium text-[#101410]'
                  : 'font-normal text-[#5E5E61]'
              }`}
            >
              {reviewCount === 0
                ? '0 Rating'
                : `${reviewCount} ${reviewCount === 1 ? 'Rating' : 'Ratings'}`}
            </span>
          </button>

          {/* Direct Pack Size Selection Row (50g | 100g | 200g) */}
          <div
            className="mt-2 flex flex-wrap items-center gap-1.5"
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
                  className={`px-2 sm:px-2.5 py-1 rounded-[9px] border text-[11px] sm:text-[11.5px] leading-none tabular-nums transition-all cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#08482D] ${
                    isSelected
                      ? 'border-[#08482D] bg-[#ECF2E3] text-[#08482D] font-bold shadow-[0_1px_2px_rgba(8,72,45,0.08)]'
                      : 'border-[#D6E1C8] bg-white text-[#5E5E61] font-medium hover:border-[#08482D]/45 hover:text-[#101410]'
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
      <div className="pt-2.5 sm:pt-3 mt-2.5 sm:mt-3 border-t border-[#E6ECD9] flex items-center justify-between gap-2">
        <div className="min-h-[32px] flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 leading-none tabular-nums min-w-0">
          <span className="font-display text-[15.5px] sm:text-[17px] font-bold text-[#101410]">
            ₹{activePricing.price}
          </span>
          {activePricing.mrp > activePricing.price && (
            <span className="text-[11.5px] sm:text-[12.5px] text-[#5E5E61] line-through">
              ₹{activePricing.mrp}
            </span>
          )}
        </div>

        {!inStock ? (
          <span className="text-[11.5px] sm:text-[12px] font-medium text-[#5E5E61] shrink-0">
            Sold Out
          </span>
        ) : activeQtyInCart > 0 ? (
          <motion.div
            initial={{ scale: 0.92 }}
            animate={{ scale: 1 }}
            transition={SPRING_TACTILE}
            onClick={(e) => e.stopPropagation()}
            className="h-8 sm:h-9 min-w-[74px] sm:min-w-[82px] inline-flex items-center justify-between rounded-full bg-[#08482D] text-white shadow-xs shrink-0"
          >
            <motion.button
              type="button"
              whileTap={{ scale: 0.88 }}
              aria-label={`Decrease quantity of ${product.shortName}`}
              onClick={() =>
                updateQuantity(product.id, selectedSize, activeQtyInCart - 1)
              }
              className="h-full px-2 sm:px-2.5 hover:bg-[#063822] rounded-l-full transition-colors cursor-pointer flex items-center justify-center"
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
              className="h-full px-2 sm:px-2.5 hover:bg-[#063822] rounded-r-full transition-colors cursor-pointer flex items-center justify-center"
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
