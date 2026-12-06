import React, { useEffect, useState } from 'react';
import { MessageSquarePlus, Minus, Plus, ShoppingCart } from 'lucide-react';
import { OfflineCatalogBanner } from '../components/OfflineIndicator';
import { ProductImage } from '../components/ProductImage';
import { ProductReviewsSection } from '../components/ProductReviewsSection';
import { StarRatingDisplay } from '../components/StarRating';
import { useStore } from '../context/StoreContext';
import { checkBackendDatabaseReady } from '../services/apiClient';
import {
  fetchPublicProductReviews,
  isLiveReviewApiConfigured,
  isProductEligibleForReview,
} from '../services/reviewService';
import { PackSize, ProductReviewSummary } from '../types';
import {
  getPackPricing,
  isProductInStock,
  resolveProductById,
} from '../utils/catalog';

type DetailTab = 'description' | 'nutrition';

export const ProductDetailsPage: React.FC = () => {
  const {
    products,
    selectedProductId,
    isOnline,
    isAuthenticated,
    user,
    orders,
    getProductReviewSummary,
    getCustomerReviewForProduct,
    navigate,
    addToCart,
  } = useStore();
  const product = resolveProductById(products, selectedProductId);

  const [selectedSize, setSelectedSize] = useState<PackSize>(product.defaultSize);
  const [quantity, setQuantity] = useState<number>(1);
  const [activeImageIdx, setActiveImageIdx] = useState<number>(0);
  const [activeTab, setActiveTab] = useState<DetailTab>('description');
  const [isWriteReviewModalOpen, setIsWriteReviewModalOpen] = useState(false);
  const [publicSummary, setPublicSummary] = useState<ProductReviewSummary | null>(
    null
  );

  useEffect(() => {
    setSelectedSize(product.defaultSize);
    setQuantity(1);
    setActiveImageIdx(0);
    setActiveTab('description');
    setIsWriteReviewModalOpen(false);
    setPublicSummary(null);
  }, [product.id, product.defaultSize]);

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
  }, [isOnline, product.id]);

  const isEligibleForReview =
    isAuthenticated &&
    isProductEligibleForReview(orders, product.id, user.email);
  const existingCustomerReview = isAuthenticated
    ? getCustomerReviewForProduct(product.id)
    : undefined;
  const canWriteReview = isEligibleForReview && !existingCustomerReview;
  const reviewSummary = publicSummary ?? getProductReviewSummary(product.id);

  const inStock = isProductInStock(product);
  const currentPricing = getPackPricing(product, selectedSize);
  const discountPercent =
    currentPricing.mrp > 0
      ? Math.round(((currentPricing.mrp - currentPricing.price) / currentPricing.mrp) * 100)
      : 0;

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
    <div className="bg-[#FBF9F4] border-b border-[#EAE6DC]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10">
        <OfflineCatalogBanner compact />
        {/* Main 2-Column Product Layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-start">
          {/* Left Gallery */}
          <div className="lg:col-span-6 flex flex-col-reverse sm:flex-row gap-4">
            <div className="flex sm:flex-col gap-3 overflow-x-auto pb-1 sm:pb-0 sm:overflow-visible">
              {product.gallery.map((imgUrl, idx) => (
                <button
                  key={`${product.id}-thumb-${idx}`}
                  type="button"
                  onClick={() => setActiveImageIdx(idx)}
                  aria-label={`View image ${idx + 1}`}
                  className={`w-16 h-16 sm:w-20 sm:h-20 rounded-xl bg-white border p-1.5 shrink-0 overflow-hidden transition-all cursor-pointer ${
                    activeImageIdx === idx
                      ? 'border-[#1D3F1E] ring-1 ring-[#1D3F1E]'
                      : 'border-[#EAE5D9] hover:border-[#CBB891]'
                  }`}
                >
                  <ProductImage
                    src={imgUrl}
                    alt={`${product.name} thumbnail ${idx + 1}`}
                    className="w-full h-full object-contain mix-blend-multiply rounded-lg"
                  />
                </button>
              ))}
            </div>

            <div className="flex-1 bg-white border border-[#EAE5D9] rounded-2xl p-6 sm:p-10 aspect-square flex items-center justify-center overflow-hidden">
              <ProductImage
                src={product.gallery[activeImageIdx] ?? product.image}
                alt={`${product.name} (${product.category}) pack`}
                loading="eager"
                fetchPriority="high"
                width={600}
                height={600}
                className="w-full h-full object-contain mix-blend-multiply"
              />
            </div>
          </div>

          {/* Right Purchase Column */}
          <div className="lg:col-span-6">
            <h1 className="font-display text-2xl sm:text-4xl font-extrabold text-[#1D3F1E] tracking-tight leading-tight">
              {product.name}
            </h1>

            {reviewSummary.totalReviews > 0 && (
              <a
                href="#product-reviews"
                className="mt-2.5 inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-neutral-700 hover:text-[#1D3F1E] transition-colors"
              >
                <StarRatingDisplay rating={reviewSummary.averageRating} size="sm" />
                <span className="font-semibold text-[#1D3F1E] tabular-nums">
                  {reviewSummary.averageRating.toFixed(1)}
                </span>
                <span className="text-neutral-500 tabular-nums">
                  ({reviewSummary.totalReviews}{' '}
                  {reviewSummary.totalReviews === 1 ? 'review' : 'reviews'})
                </span>
              </a>
            )}

            {/* Price Row */}
            <div className="mt-5 flex items-center gap-3 tabular-nums">
              <span className="font-display text-3xl font-extrabold text-[#1D3F1E]">
                ₹{currentPricing.price}
              </span>
              {currentPricing.mrp > currentPricing.price && (
                <>
                  <span className="text-lg text-neutral-400 line-through">
                    ₹{currentPricing.mrp}
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-[#cce3c3] text-[#234d1d] text-xs font-bold">
                    {discountPercent}% OFF
                  </span>
                </>
              )}
            </div>

            <p className="mt-4 text-sm sm:text-base text-neutral-700 leading-relaxed max-w-lg">
              {product.shortDescription}
            </p>

            {/* Compact Inline Pack Size Selector */}
            <div className="mt-5 flex flex-wrap items-center gap-2.5">
              <span className="text-sm font-semibold text-[#1D3F1E] mr-1">
                Pack Size:
              </span>
              {product.availableSizes.map((size) => {
                const active = selectedSize === size;
                return (
                  <button
                    key={size}
                    type="button"
                    onClick={() => setSelectedSize(size)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer tabular-nums ${
                      active
                        ? 'bg-[#1D3F1E] text-white border-[#1D3F1E]'
                        : 'bg-white text-neutral-800 border-[#EAE5D9] hover:border-[#3a6b35]'
                    }`}
                  >
                    {size}
                  </button>
                );
              })}
            </div>

            {/* Quantity Stepper */}
            <div className="mt-4">
              <span className="block text-sm font-semibold text-[#1D3F1E] mb-2">
                Quantity:
              </span>
              <div className="inline-flex items-center bg-white border border-[#EAE5D9] rounded-xl h-10">
                <button
                  type="button"
                  aria-label="Decrease quantity"
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  className="w-10 h-full flex items-center justify-center text-neutral-700 hover:text-[#1D3F1E] cursor-pointer"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="w-10 text-center text-sm font-semibold text-[#1D3F1E] tabular-nums">
                  {quantity}
                </span>
                <button
                  type="button"
                  aria-label="Increase quantity"
                  onClick={() => setQuantity((q) => Math.min(25, q + 1))}
                  className="w-10 h-full flex items-center justify-center text-neutral-700 hover:text-[#1D3F1E] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="mt-6 space-y-3 max-w-lg">
              <button
                type="button"
                disabled={!inStock}
                onClick={handleAdd}
                className="w-full py-3.5 px-6 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] disabled:bg-neutral-200 disabled:text-neutral-500 disabled:cursor-not-allowed text-white font-semibold text-sm sm:text-base inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <ShoppingCart className="w-4 h-4" />
                <span>{inStock ? 'Add to Cart' : 'Out of Stock'}</span>
              </button>

              <button
                type="button"
                disabled={!inStock}
                onClick={handleBuyNow}
                className="w-full py-3.5 px-6 rounded-xl bg-white hover:bg-[#F6F3EA] disabled:bg-neutral-100 disabled:text-neutral-400 disabled:cursor-not-allowed text-[#1D3F1E] border border-[#EAE5D9] hover:border-[#CBB891] font-semibold text-sm sm:text-base transition-colors cursor-pointer"
              >
                Buy Now
              </button>
            </div>
          </div>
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
                className={`pb-3 text-sm font-semibold whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                  activeTab === tab.id
                    ? 'border-[#3a6b35] text-[#1D3F1E]'
                    : 'border-transparent text-neutral-500 hover:text-[#1D3F1E]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="pt-5">
            {activeTab === 'description' && (
              <div className="space-y-4 max-w-3xl">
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
              </div>
            )}

            {activeTab === 'nutrition' && (
              <div className="max-w-md">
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
              </div>
            )}
          </div>
        </div>

        {/* Customer Reviews Section */}
        <ProductReviewsSection
          product={product}
          isEligibleToReview={isEligibleForReview}
          isWriteModalOpen={isWriteReviewModalOpen}
          onCloseWriteModal={() => setIsWriteReviewModalOpen(false)}
          writeReviewTrigger={
            canWriteReview ? (
              <button
                type="button"
                onClick={() => setIsWriteReviewModalOpen(true)}
                className="px-4 py-2.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
              >
                <MessageSquarePlus className="w-4 h-4" />
                <span>Write a Review</span>
              </button>
            ) : null
          }
        />
      </div>
    </div>
  );
};
