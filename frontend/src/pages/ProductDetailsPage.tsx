import React, { useEffect, useState } from 'react';
import { ArrowLeft, Minus, Plus, ShoppingCart } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Footer } from '../components/Footer';
import { EASE_OUT_EXPO, SPRING_TACTILE } from '../components/MotionPrimitives';
import { OfflineCatalogBanner } from '../components/OfflineIndicator';
import { ProductImage } from '../components/ProductImage';
import { ProductReviewsSection } from '../components/ProductReviewsSection';
import { BlurText } from '../components/reactbits/BlurText';
import { StarRatingDisplay } from '../components/StarRating';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Separator } from '../components/ui/separator';
import { useStore } from '../context/StoreContext';
import { PackSize, ProductReviewSummary } from '../types';
import {
  getPackPricing,
  getVariantMaxOrderableQty,
  isVariantInStock,
  resolveProductById,
} from '../utils/catalog';

type DetailTab = 'description' | 'nutrition';

export const ProductDetailsPage: React.FC = () => {
  const {
    products,
    selectedProductId,
    shopCategory,
    catalogSyncedThisSession,
    getProductReviewSummary,
    navigate,
    addToCart,
  } = useStore();
  const hasExactMatch = products.some((item) => item.id === selectedProductId);
  const product = resolveProductById(products, selectedProductId);
  const returnCategory = shopCategory || 'All';
  const backLabel =
    returnCategory === 'All' ? 'Back to Categories' : `Back to ${returnCategory}`;

  const [selectedSize, setSelectedSize] = useState<PackSize>(product.defaultSize);
  const [quantity, setQuantity] = useState<number>(1);
  const [activeImageIdx, setActiveImageIdx] = useState<number>(0);
  const [activeTab, setActiveTab] = useState<DetailTab>('description');
  const [publicSummary, setPublicSummary] = useState<ProductReviewSummary | null>(
    null
  );

  useEffect(() => {
    setSelectedSize(product.defaultSize);
    setQuantity(1);
    setActiveImageIdx(0);
    setActiveTab('description');
    setPublicSummary(null);
  }, [product.id, product.defaultSize]);

  const localSummary = getProductReviewSummary(product.id);
  const fallbackCount =
    typeof product.reviewCount === 'number' && Number.isFinite(product.reviewCount)
      ? Math.max(0, Math.floor(product.reviewCount))
      : localSummary.totalReviews;
  const fallbackAvg =
    fallbackCount > 0 &&
    typeof product.averageRating === 'number' &&
    Number.isFinite(product.averageRating)
      ? Math.max(0, Math.min(5, product.averageRating))
      : localSummary.averageRating;
  const displayReviewCount = publicSummary ? publicSummary.totalReviews : fallbackCount;
  const displayAverageRating = publicSummary ? publicSummary.averageRating : fallbackAvg;

  const inStock = isVariantInStock(product, selectedSize);
  const maxSelectableQty = Math.max(1, getVariantMaxOrderableQty(product, selectedSize));
  const currentPricing = getPackPricing(product, selectedSize);
  const discountPercent =
    currentPricing.mrp > 0
      ? Math.round(((currentPricing.mrp - currentPricing.price) / currentPricing.mrp) * 100)
      : 0;

  useEffect(() => {
    setQuantity((q) => Math.min(maxSelectableQty, Math.max(1, q)));
  }, [maxSelectableQty, selectedSize]);

  if (catalogSyncedThisSession && !hasExactMatch) {
    return (
      <div className="bg-transparent min-h-[calc(100vh-4rem)] flex flex-col justify-between">
        <div className="max-w-xl mx-auto px-4 py-14 sm:py-16 w-full">
          <Card className="rounded-[24px] border-[#D8E3CA] p-8 sm:p-10 text-center space-y-4 shadow-xs">
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#101410] tracking-[-0.025em]">
              Product Unavailable
            </h1>
            <p className="text-sm text-[#5E5E61]">
              This snack is currently inactive or unavailable in our live catalog.
            </p>
            <Button
              type="button"
              variant="default"
              size="pill"
              onClick={() => navigate('shop', { category: returnCategory })}
              className="h-10 px-6"
            >
              {returnCategory === 'All'
                ? 'Browse Available Snacks'
                : `Back to ${returnCategory}`}
            </Button>
          </Card>
        </div>
        <Footer />
      </div>
    );
  }

  const handleAdd = () => {
    if (!inStock) return;
    addToCart(product.id, selectedSize, quantity);
  };

  const handleBuyNow = () => {
    if (!inStock) return;
    addToCart(product.id, selectedSize, quantity);
    navigate('checkout');
  };

  return (
    <div className="bg-transparent min-h-[calc(100vh-4rem)] flex flex-col">
      <div className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-2.5 pb-8 sm:pt-3.5 sm:pb-10">
        <OfflineCatalogBanner compact />

        {/* Back to exact Category where product was opened */}
        <div className="mb-3 sm:mb-3.5">
          <Button
            type="button"
            variant="warmOutline"
            size="pill"
            onClick={() => navigate('shop', { category: returnCategory })}
            className="h-9 sm:h-10 px-3.5 sm:px-4 gap-2 text-[13px] sm:text-[13.5px] font-display font-semibold text-[#08482D] bg-white border-[#D6E1C8] hover:border-[#08482D]/45 hover:bg-[#ECF2E3] active:scale-[0.97]"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span>{backLabel}</span>
          </Button>
        </div>

        {/* Main 2-Column Contiguous Purchase Module */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-10 items-start">
          {/* Left Sticky Sage-Mint Gallery Stage */}
          <div className="lg:col-span-6 lg:sticky lg:top-6 flex flex-col-reverse sm:flex-row gap-3 sm:gap-3.5">
            <div className="flex sm:flex-col gap-2.5 overflow-x-auto no-scrollbar pb-1 sm:pb-0 sm:overflow-visible">
              {product.gallery.map((imgUrl, idx) => (
                <button
                  key={`${product.id}-thumb-${idx}`}
                  type="button"
                  onClick={() => setActiveImageIdx(idx)}
                  aria-label={`View image ${idx + 1}`}
                  className={`w-16 h-16 sm:w-[74px] sm:h-[74px] rounded-[14px] bg-[#ECF2E3] border p-1 shrink-0 overflow-hidden transition-colors duration-150 cursor-pointer active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] ${
                    activeImageIdx === idx
                      ? 'border-[#08482D] ring-1 ring-[#08482D] bg-white'
                      : 'border-[#D6E1C8] hover:border-[#08482D]/45'
                  }`}
                >
                  <ProductImage
                    src={imgUrl}
                    alt={`${product.name} thumbnail ${idx + 1}`}
                    loading="eager"
                    className="w-full h-full object-contain mix-blend-multiply rounded-[8px]"
                  />
                </button>
              ))}
            </div>

            <div className="relative flex-1 bg-[#ECF2E3] border border-[#D8E3CA] rounded-[22px] p-3 sm:p-5 aspect-square max-h-[500px] lg:max-h-[520px] flex items-center justify-center overflow-hidden shadow-[0_12px_28px_-22px_rgba(8,72,45,0.2)]">
              <ProductImage
                src={product.gallery[activeImageIdx] ?? product.image}
                alt={`${product.name} (${product.category}) pack`}
                loading="eager"
                fetchPriority="high"
                decoding="sync"
                width={560}
                height={560}
                className="w-full h-full object-contain mix-blend-multiply rounded-[14px]"
              />

              {!inStock && (
                <span className="absolute top-3 right-3 z-10 px-3 py-1 rounded-full bg-white/95 border border-[#D6E1C8] text-[#101410] text-xs font-medium">
                  Out of Stock
                </span>
              )}
            </div>
          </div>

          {/* Right Contiguous Purchase Column */}
          <div className="lg:col-span-6 min-w-0">
            <button
              type="button"
              onClick={() => navigate('shop', { category: product.category })}
              className="text-[13.5px] font-display font-semibold text-[#08482D] hover:underline cursor-pointer mb-1 inline-flex items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] rounded-sm"
            >
              {product.category}
            </button>

            <h1 className="font-display text-[clamp(1.65rem,3.3vw,2.45rem)] font-extrabold text-[#101410] tracking-[-0.03em] leading-[1.08] text-balance">
              <BlurText text={product.name} baseDelay={0} delayStep={0.035} />
            </h1>

            <a
              href="#product-reviews"
              className="mt-2 inline-flex items-center gap-2 text-[13.5px] font-medium text-[#5E5E61] hover:text-[#101410] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] rounded-sm"
            >
              <StarRatingDisplay rating={displayAverageRating} size="sm" />
              {displayReviewCount > 0 ? (
                <>
                  <span className="font-display font-semibold text-[#101410] tabular-nums">
                    {displayAverageRating.toFixed(1)}
                  </span>
                  <span className="tabular-nums">
                    ({displayReviewCount}{' '}
                    {displayReviewCount === 1 ? 'rating' : 'ratings'})
                  </span>
                </>
              ) : (
                <span className="tabular-nums">0 ratings</span>
              )}
            </a>

            {/* Price Row (Zero-Pill Unboxed Metadata with Tabular Numerals) */}
            <div className="mt-3 flex items-baseline gap-3 tabular-nums">
              <span className="font-display text-[30px] font-extrabold text-[#101410] leading-none">
                ₹{currentPricing.price}
              </span>
              {currentPricing.mrp > currentPricing.price && (
                <>
                  <span className="text-base sm:text-lg text-[#5E5E61]/80 line-through">
                    ₹{currentPricing.mrp}
                  </span>
                  <span className="text-[13px] font-display font-semibold text-[#08482D]">
                    Save {discountPercent}%
                  </span>
                </>
              )}
            </div>

            <p className="mt-2.5 text-[14.5px] sm:text-[15px] text-[#5E5E61] leading-relaxed max-w-lg">
              {product.shortDescription}
            </p>

            <Separator className="my-4 max-w-lg" />

            {/* Pack Size Selector (>= 40px Pill Touch Targets) */}
            <div className="space-y-2">
              <span className="block text-[13.5px] font-display font-semibold text-[#101410]">
                Pack Size
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {product.availableSizes.map((size) => {
                  const active = selectedSize === size;
                  const sizeAvailable = isVariantInStock(product, size);
                  return (
                    <button
                      key={size}
                      type="button"
                      onClick={() => setSelectedSize(size)}
                      className={`h-10 px-4 rounded-full text-[13px] font-display font-semibold border transition-colors duration-150 cursor-pointer active:scale-[0.96] tabular-nums whitespace-nowrap shrink-0 flex items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] ${
                        active
                          ? 'bg-[#08482D] text-white border-[#08482D] shadow-[0_6px_16px_-10px_rgba(8,72,45,0.45)]'
                          : sizeAvailable
                            ? 'bg-white text-[#101410] border-[#D6E1C8] hover:border-[#08482D]/45 hover:text-[#08482D]'
                            : 'bg-[#ECF2E3]/70 text-[#5E5E61] border-[#D6E1C8] hover:border-[#08482D]/35'
                      }`}
                    >
                      {size}
                      {!sizeAvailable ? ' · Out of Stock' : ''}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Quantity Stepper (>= 40px Touch Targets) */}
            <div className="mt-3.5 space-y-1.5">
              <span className="block text-[13.5px] font-display font-semibold text-[#101410]">
                Quantity
              </span>
              <div className="inline-flex items-center bg-white border border-[#D6E1C8] rounded-full h-10 p-0.5">
                <button
                  type="button"
                  aria-label="Decrease quantity"
                  disabled={!inStock}
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  className="w-10 h-full rounded-full flex items-center justify-center text-[#08482D] hover:bg-[#ECF2E3] transition-colors active:scale-90 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="w-10 text-center text-sm font-display font-bold text-[#101410] tabular-nums">
                  {quantity}
                </span>
                <button
                  type="button"
                  aria-label="Increase quantity"
                  disabled={!inStock || quantity >= maxSelectableQty}
                  onClick={() => setQuantity((q) => Math.min(maxSelectableQty, q + 1))}
                  className="w-10 h-full rounded-full flex items-center justify-center text-[#08482D] hover:bg-[#ECF2E3] transition-colors active:scale-90 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Primary & Secondary Action Buttons */}
            <div className="mt-5 space-y-2.5 max-w-lg">
              <Button
                type="button"
                variant="default"
                size="pill"
                disabled={!inStock}
                onClick={handleAdd}
                className="w-full h-11 px-6 text-[14.5px] font-display font-semibold gap-2 shadow-[0_12px_24px_-12px_rgba(8,72,45,0.48)] disabled:bg-[#E4ECE0] disabled:text-[#5E5E61] disabled:border disabled:border-[#D6E1C8] disabled:shadow-none disabled:opacity-100 active:scale-[0.985]"
              >
                <ShoppingCart className="w-4 h-4 shrink-0" />
                <span>{inStock ? 'Add to Cart' : 'Out of Stock'}</span>
              </Button>

              <Button
                type="button"
                variant="warmOutline"
                size="pill"
                disabled={!inStock}
                onClick={handleBuyNow}
                className="w-full h-11 px-6 text-[14.5px] font-display font-semibold text-[#08482D] bg-white border-[#D6E1C8] hover:border-[#08482D]/50 hover:bg-[#ECF2E3] disabled:bg-white/60 disabled:text-[#5E5E61]/70 disabled:border-[#D6E1C8] disabled:opacity-100 active:scale-[0.985]"
              >
                Buy Now
              </Button>
            </div>
          </div>
        </div>

        {/* Unboxed Product Tabs */}
        <Separator className="mt-7" />
        <div className="pt-3">
          <div className="flex items-center gap-7 border-b border-[#D6E1C8] overflow-x-auto no-scrollbar">
            {(
              [
                { id: 'description', label: 'Description' },
                { id: 'nutrition', label: 'Nutritional Info' },
              ] as { id: DetailTab; label: string }[]
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`relative min-h-[40px] pb-2 text-sm font-display whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] ${
                  activeTab === tab.id
                    ? 'font-bold text-[#08482D]'
                    : 'font-medium text-[#5E5E61] hover:text-[#08482D]'
                }`}
              >
                {tab.label}
                {activeTab === tab.id && (
                  <motion.span
                    layoutId="pdp-tab-underline"
                    transition={SPRING_TACTILE}
                    className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D]"
                  />
                )}
              </button>
            ))}
          </div>

          <div className="pt-4">
            <AnimatePresence mode="wait" initial={false}>
              {activeTab === 'description' ? (
                <motion.div
                  key="pdp-tab-description"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.14, ease: EASE_OUT_EXPO }}
                  className="space-y-3.5 max-w-3xl"
                >
                  <p className="text-[14.5px] sm:text-[15.5px] text-[#101410]/85 leading-relaxed">
                    {product.fullDescription}
                  </p>
                  <div>
                    <h3 className="font-display text-sm font-bold text-[#101410] mb-1">
                      Ingredients
                    </h3>
                    <p className="text-sm text-[#5E5E61] leading-relaxed">
                      {product.ingredients}
                    </p>
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  key="pdp-tab-nutrition"
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.14, ease: EASE_OUT_EXPO }}
                  className="max-w-md"
                >
                  <p className="text-xs text-[#5E5E61] mb-2.5">
                    Approximate values per 100g serving
                  </p>
                  <table className="w-full text-sm">
                    <tbody className="divide-y divide-[#D6E1C8]/80">
                      {product.nutrition.map((row) => (
                        <tr key={row.label}>
                          <td className="py-2 text-[#5E5E61]">{row.label}</td>
                          <td className="py-2 text-right font-display font-semibold text-[#101410] tabular-nums">
                            {row.per100g}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* Customer Ratings Section */}
        <ProductReviewsSection
          product={product}
          onSummaryUpdated={setPublicSummary}
        />
      </div>

      <Footer />
    </div>
  );
};
