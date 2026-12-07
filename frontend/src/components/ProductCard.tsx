import React, { memo, useEffect, useState } from 'react';
import { ChevronDown, Minus, Plus } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { PackSize, Product } from '../types';
import { getPackPricing, isProductInStock } from '../utils/catalog';
import { ProductImage } from './ProductImage';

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

  const inStock = isProductInStock(product);
  const activePricing = getPackPricing(product, selectedSize);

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
      className={`group bg-white rounded-xl border p-2.5 flex flex-col justify-between transition-all duration-150 shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:shadow-sm cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#318616] ${
        tone === 'warm'
          ? 'border-[#EAE5D9] hover:border-[#D5CCB8]'
          : 'border-neutral-200/90 hover:border-neutral-300'
      }`}
    >
      <div>
        <div className="relative w-full aspect-square rounded-lg bg-white overflow-hidden flex items-center justify-center p-2 mb-2">
          <ProductImage
            src={product.image}
            alt={product.name}
            width={240}
            height={240}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            decoding={priority ? 'sync' : 'async'}
            sizes="(max-width: 640px) 46vw, (max-width: 1024px) 24vw, 18vw"
            className="w-full h-full object-contain object-center mix-blend-multiply transition-transform duration-200 group-hover:scale-[1.04]"
          />

          {!inStock && (
            <span className="absolute top-1.5 right-1.5 z-10 px-1.5 py-0.5 rounded bg-neutral-900/85 text-white text-[10px] font-semibold">
              Out of Stock
            </span>
          )}
        </div>

        <div className="pt-0.5">
          <h3 className="font-display text-[13px] font-semibold text-[#1D3F1E] leading-[1.3] line-clamp-2 min-h-[2.15rem]">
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
                  className="appearance-none bg-transparent pr-4 py-0.5 text-[12px] font-medium text-neutral-500 hover:text-neutral-900 cursor-pointer focus:outline-none tabular-nums"
                >
                  {product.availableSizes.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
                <ChevronDown className="w-3 h-3 text-[#318616] pointer-events-none absolute right-0" />
              </div>
            ) : (
              <span className="text-[12px] font-medium text-neutral-500 py-0.5 tabular-nums">
                {selectedSize}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="pt-2 flex items-center justify-between gap-1.5 sm:gap-2">
        <div className="min-h-[30px] flex flex-col justify-center leading-[1.15] tabular-nums min-w-0">
          <span className="text-[13px] font-bold text-[#1D3F1E]">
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
          <div
            onClick={(e) => e.stopPropagation()}
            className="h-[30px] min-w-[62px] sm:min-w-[66px] inline-flex items-center justify-between rounded-lg bg-[#318616] text-white shadow-xs shrink-0"
          >
            <button
              type="button"
              aria-label={`Decrease quantity of ${product.shortName}`}
              onClick={() =>
                updateQuantity(product.id, selectedSize, activeQtyInCart - 1)
              }
              className="h-full px-1.5 hover:bg-[#266b11] rounded-l-lg transition-colors cursor-pointer flex items-center justify-center"
            >
              <Minus className="w-3 h-3" />
            </button>
            <span className="px-1 text-center text-[12px] font-bold tabular-nums">
              {activeQtyInCart}
            </span>
            <button
              type="button"
              aria-label={`Increase quantity of ${product.shortName}`}
              onClick={() =>
                updateQuantity(product.id, selectedSize, activeQtyInCart + 1)
              }
              className="h-full px-1.5 hover:bg-[#266b11] rounded-r-lg transition-colors cursor-pointer flex items-center justify-center"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={(e) => handleAddToCart(e, selectedSize)}
            aria-label={`Add ${product.shortName} to cart`}
            className="h-[30px] min-w-[62px] sm:min-w-[66px] px-2.5 sm:px-3 rounded-lg border border-[#318616] bg-[#f7fff9] hover:bg-[#318616] text-[#318616] hover:text-white text-[12px] font-bold tracking-wide transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            ADD
          </button>
        )}
      </div>
    </article>
  );
});
