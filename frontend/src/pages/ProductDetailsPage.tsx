import React, { useEffect, useState } from 'react';
import { Minus, Plus, ShoppingCart } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Footer } from '../components/Footer';
import { EASE_OUT_EXPO, SPRING_TACTILE } from '../components/MotionPrimitives';
import { OfflineCatalogBanner } from '../components/OfflineIndicator';
import { ProductImage } from '../components/ProductImage';
import { ProductReviewsSection } from '../components/ProductReviewsSection';
import { StarRatingDisplay } from '../components/StarRating';
import { useStore } from '../context/StoreContext';
import { checkBackendDatabaseReady } from '../services/apiClient';
import {
  fetchPublicProductReviews,
  isLiveReviewApiConfigured,
} from '../services/reviewService';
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
    isOnline,
    isAuthenticated,
    catalogSyncedThisSession,
    getProductReviewSummary,
    getCustomerReviewForProduct,
    navigate,
    addToCart,
  } = useStore();
  const hasExactMatch = products.some((item) => item.id === selectedProductId);
  const product = resolveProductById(products, selectedProductId);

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

  const existingCustomerReview = isAuthenticated
    ? getCustomerReviewForProduct(product.id)
    : undefined;

  useEffect(() => {
    if (!isOnline || !isLiveReviewApiConfigured()) return;
    const controller = new AbortController();
    let active = true;

    void checkBackendDatabaseReady().then((ready) => {
      if (!active || !ready || controller.signal.aborted) return;
      fetchPublicProductReviews(product.id, controller.signal)
        .then((res) => {
          if (active && !controller.signal.aborted) {
            setPublicSummary(res.summary);
          }
        })
        .catch(() => {
          // Ignore transient public summary fetch failures
        });
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [
    isOnline,
    product.id,
    existingCustomerReview?.status,
    existingCustomerReview?.updatedAt,
  ]);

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
      <div className="bg-[#FBF9F4] min-h-[70vh] flex flex-col justify-between">
        <div className="max-w-xl mx-auto px-4 py-16 text-center space-y-4">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#152815]">
            Product Unavailable
          </h1>
          <p className="text-sm text-neutral-600">
            This snack is currently inactive or unavailable in our live catalog.
          </p>
          <button
            type="button"
            onClick={() => navigate('shop', { category: 'All', search: '' })}
            className="px-6 py-3 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            Browse Available Snacks
          </button>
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
    <div className="bg-[#FBF9F4]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10">
        <OfflineCatalogBanner compact />
        {/* Main 2-Column Product Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          {/* Left Sticky Gallery */}
          <div className="lg:col-span-6 lg:sticky lg:top-24 flex flex-col-reverse sm:flex-row gap-4">
            <div className="flex sm:flex-col gap-3 overflow-x-auto pb-1 sm:pb-0 sm:overflow-visible">
              {product.gallery.map((imgUrl, idx) => (
                <motion.button
                  key={`${product.id}-thumb-${idx}`}
                  type="button"
                  whileTap={{ scale: 0.95 }}
                  onClick={() => setActiveImageIdx(idx)}
                  aria-label={`View image ${idx + 1}`}
                  className={`w-16 h-16 sm:w-20 sm:h-20 rounded-xl bg-[#FAF7F0] border p-1.5 shrink-0 overflow-hidden transition-colors cursor-pointer ${
                    activeImageIdx === idx
                      ? 'border-[#152815] ring-1 ring-[#152815] bg-white'
                      : 'border-[#EAE5D9] hover:border-[#CBB891]'
                  }`}
                >
                  <ProductImage
                    src={imgUrl}
                    alt={`${product.name} thumbnail ${idx + 1}`}
                    className="w-full h-full object-contain mix-blend-multiply rounded-lg"
                  />
                </motion.button>
              ))}
            </div>

            <div className="flex-1 bg-[#FAF7F0] border border-[#EAE5D9] rounded-2xl p-6 sm:p-10 aspect-square flex items-center justify-center overflow-hidden">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={`${product.id}-img-${activeImageIdx}`}
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
                  className="w-full h-full flex items-center justify-center"
                >
                  <ProductImage
                    src={product.gallery[activeImageIdx] ?? product.image}
                    alt={`${product.name} (${product.category}) pack`}
                    loading="eager"
                    fetchPriority="high"
                    width={600}
                    height={600}
                    className="w-full h-full object-contain mix-blend-multiply"
                  />
                </motion.div>
              </AnimatePresence>
            </div>
          </div>

          {/* Right Purchase Column */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.38, ease: EASE_OUT_EXPO }}
            className="lg:col-span-6"
          >
            <p className="text-xs font-semibold uppercase tracking-[0.1em] text-[#3a6b35] mb-1.5">
              {product.category}
            </p>
            <h1 className="font-display text-2xl sm:text-4xl font-extrabold text-[#152815] tracking-tight leading-tight text-balance">
              {product.name}
            </h1>

            <a
              href="#product-reviews"
              className="mt-2.5 inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-neutral-700 hover:text-[#152815] transition-colors"
            >
              <StarRatingDisplay rating={displayAverageRating} size="sm" />
              {displayReviewCount > 0 ? (
                <>
                  <span className="font-semibold text-[#152815] tabular-nums">
                    {displayAverageRating.toFixed(1)}
                  </span>
                  <span className="text-neutral-500 tabular-nums">
                    ({displayReviewCount}{' '}
                    {displayReviewCount === 1 ? 'rating' : 'ratings'})
                  </span>
                </>
              ) : (
                <span className="text-neutral-500 tabular-nums">0 ratings</span>
              )}
            </a>

            {/* Price Row (Zero-Pill Unboxed Metadata) */}
            <div className="mt-5 flex items-baseline gap-3 tabular-nums">
              <span className="font-display text-3xl font-extrabold text-[#152815]">
                ₹{currentPricing.price}
              </span>
              {currentPricing.mrp > currentPricing.price && (
                <>
                  <span className="text-lg text-neutral-400 line-through">
                    ₹{currentPricing.mrp}
                  </span>
                  <span className="text-xs font-bold text-[#2D5E29] tracking-wide">
                    Save {discountPercent}%
                  </span>
                </>
              )}
            </div>

            <p className="mt-4 text-sm sm:text-base text-neutral-700 leading-relaxed max-w-lg">
              {product.shortDescription}
            </p>

            {/* Compact Inline Pack Size Selector */}
            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              <span className="text-sm font-semibold text-[#152815] mr-1">
                Pack Size:
              </span>
              {product.availableSizes.map((size) => {
                const active = selectedSize === size;
                const sizeAvailable = isVariantInStock(product, size);
                return (
                  <motion.button
                    key={size}
                    type="button"
                    whileTap={{ scale: 0.96 }}
                    onClick={() => setSelectedSize(size)}
                    className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer tabular-nums ${
                      active
                        ? 'bg-[#152815] text-white border-[#152815]'
                        : sizeAvailable
                          ? 'bg-white text-neutral-800 border-[#EAE5D9] hover:border-[#3a6b35]'
                          : 'bg-neutral-50 text-neutral-400 border-[#EAE5D9] line-through'
                    }`}
                  >
                    {size}
                    {!sizeAvailable ? ' (Out of Stock)' : ''}
                  </motion.button>
                );
              })}
            </div>

            {/* Quantity Stepper */}
            <div className="mt-4">
              <span className="block text-sm font-semibold text-[#152815] mb-2">
                Quantity:
              </span>
              <div className="inline-flex items-center bg-white border border-[#EAE5D9] rounded-xl h-10">
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.9 }}
                  aria-label="Decrease quantity"
                  disabled={!inStock}
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  className="w-10 h-full flex items-center justify-center text-neutral-700 hover:text-[#152815] cursor-pointer disabled:opacity-40"
                >
                  <Minus className="w-3.5 h-3.5" />
                </motion.button>
                <span className="w-10 text-center text-sm font-semibold text-[#152815] tabular-nums">
                  {quantity}
                </span>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.9 }}
                  aria-label="Increase quantity"
                  disabled={!inStock || quantity >= maxSelectableQty}
                  onClick={() => setQuantity((q) => Math.min(maxSelectableQty, q + 1))}
                  className="w-10 h-full flex items-center justify-center text-neutral-700 hover:text-[#152815] cursor-pointer disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" />
                </motion.button>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="mt-6 space-y-3 max-w-lg">
              <motion.button
                type="button"
                disabled={!inStock}
                whileTap={{ scale: 0.985 }}
                onClick={handleAdd}
                className="w-full py-3.5 px-6 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] disabled:bg-neutral-200 disabled:text-neutral-500 disabled:cursor-not-allowed text-white font-semibold text-sm sm:text-base inline-flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-xs"
              >
                <ShoppingCart className="w-4 h-4" />
                <span>{inStock ? 'Add to Cart' : 'Out of Stock'}</span>
              </motion.button>

              <motion.button
                type="button"
                disabled={!inStock}
                whileTap={{ scale: 0.985 }}
                onClick={handleBuyNow}
                className="w-full py-3.5 px-6 rounded-xl bg-white hover:bg-[#F6F3EA] disabled:bg-neutral-100 disabled:text-neutral-400 disabled:cursor-not-allowed text-[#152815] border border-[#EAE5D9] hover:border-[#CBB891] font-semibold text-sm sm:text-base transition-colors cursor-pointer"
              >
                Buy Now
              </motion.button>
            </div>
          </motion.div>
        </div>

        {/* Unboxed Product Tabs */}
        <div className="mt-10 pt-6 border-t border-[#EAE6DC]">
          <div className="flex items-center gap-7 border-b border-[#EAE6DC] overflow-x-auto">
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
                className={`relative pb-3 text-sm font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  activeTab === tab.id
                    ? 'text-[#1D3F1E]'
                    : 'text-neutral-500 hover:text-[#1D3F1E]'
                }`}
              >
                {tab.label}
                {activeTab === tab.id && (
                  <motion.span
                    layoutId="pdp-tab-underline"
                    transition={SPRING_TACTILE}
                    className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#3a6b35]"
                  />
                )}
              </button>
            ))}
          </div>

          <div className="pt-5">
            <AnimatePresence mode="wait" initial={false}>
              {activeTab === 'description' ? (
                <motion.div
                  key="pdp-tab-description"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                  className="space-y-4 max-w-3xl"
                >
                  <p className="text-sm sm:text-base text-neutral-700 leading-relaxed">
                    {product.fullDescription}
                  </p>
                  <div>
                    <h3 className="font-display text-sm font-bold text-[#1D3F1E] mb-1">
                      Ingredients
                    </h3>
                    <p className="text-sm text-neutral-600 leading-relaxed">
                      {product.ingredients}
                    </p>
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  key="pdp-tab-nutrition"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
                  className="max-w-md"
                >
                  <p className="text-xs text-neutral-500 mb-3">
                    Approximate values per 100g serving
                  </p>
                  <table className="w-full text-sm">
                    <tbody className="divide-y divide-[#EAE6DC]/70">
                      {product.nutrition.map((row) => (
                        <tr key={row.label}>
                          <td className="py-2.5 text-neutral-700">{row.label}</td>
                          <td className="py-2.5 text-right font-semibold text-[#1D3F1E] tabular-nums">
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
