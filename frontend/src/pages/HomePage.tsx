import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Footer } from '../components/Footer';
import { OfflineCatalogBanner } from '../components/OfflineIndicator';
import { ProductCard } from '../components/ProductCard';
import { useStore } from '../context/StoreContext';
import { BRAND_IMAGES } from '../data/products';

const PRODUCTS_PER_PAGE = 18;

function hashWithSeed(id: string, seed: number): number {
  let hash = seed;
  for (let i = 0; i < id.length; i += 1) {
    hash = ((hash << 5) - hash + id.charCodeAt(i)) | 0;
  }
  return hash;
}

export const HomePage: React.FC = () => {
  const { products, navigate } = useStore();
  const [visibleCount, setVisibleCount] = useState<number>(PRODUCTS_PER_PAGE);
  const [bannerLoaded, setBannerLoaded] = useState(false);
  const bannerImgRef = useRef<HTMLImageElement>(null);
  const sessionSeedRef = useRef<number>(Math.floor(Math.random() * 1_000_000) + 1);

  useLayoutEffect(() => {
    const el = bannerImgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setBannerLoaded(true);
    }
  }, []);

  // Maintain a stable per-visit order so async live catalog updates don't reshuffle visible cards
  const mixedProducts = useMemo(() => {
    const active = products.filter((p) => p.isActive !== false);
    const seed = sessionSeedRef.current;
    return [...active].sort(
      (a, b) => hashWithSeed(a.id, seed) - hashWithSeed(b.id, seed)
    );
  }, [products]);

  const visibleProducts = useMemo(
    () => mixedProducts.slice(0, visibleCount),
    [mixedProducts, visibleCount]
  );
  const remainingCount = Math.max(0, mixedProducts.length - visibleCount);

  return (
    <div className="bg-[#FBF9F4]">
      <h1 className="sr-only">
        Barely Junk — Roasted Makhana Chips, Wholesome Namkeen &amp; Guilt-Free Indian Snacks
      </h1>
      {/* Compact Framed Hero Banner */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 sm:pt-5">
        <OfflineCatalogBanner />
        <button
          type="button"
          onClick={() => navigate('shop', { category: 'All', search: '' })}
          aria-label="Shop Barely Junk snacks"
          className="relative block w-full rounded-2xl overflow-hidden border border-[#EAE5D9] bg-[#F6F3EA] shadow-xs cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3a6b35]"
        >
          {!bannerLoaded && (
            <div
              aria-hidden="true"
              className="w-full aspect-[8/3] sm:h-[225px] md:h-[275px] lg:h-[320px] xl:h-[340px] bg-[#EFE9DA] animate-pulse"
            />
          )}
          <img
            ref={bannerImgRef}
            src={BRAND_IMAGES.heroBanner}
            alt="Barely Junk roasted makhana chips, fox nuts, and clean-ingredient Indian snacks"
            width={1200}
            height={450}
            sizes="(max-width: 1280px) 95vw, 1216px"
            loading="eager"
            decoding="sync"
            fetchPriority="high"
            onLoad={() => setBannerLoaded(true)}
            className={`w-full aspect-[8/3] sm:aspect-auto sm:h-[225px] md:h-[275px] lg:h-[320px] xl:h-[340px] object-cover object-[50%_62%] block transition-opacity duration-200 ${
              bannerLoaded ? 'opacity-100' : 'opacity-0 absolute inset-0'
            }`}
          />
        </button>
      </section>

      {/* Clean Blinkit-Style "All Products" Grid on Soft Light Off-White */}
      <section>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
          <div className="flex items-center justify-between gap-4 mb-5">
            <h2 className="font-display text-xl sm:text-2xl font-extrabold text-[#1D3F1E] tracking-tight">
              All Products
            </h2>

            <button
              type="button"
              onClick={() => navigate('shop', { category: 'All', search: '' })}
              className="text-xs sm:text-sm font-semibold text-[#318616] hover:text-[#1D3F1E] transition-colors whitespace-nowrap cursor-pointer"
            >
              Browse by category
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5 sm:gap-4">
            {visibleProducts.map((product, index) => (
              <ProductCard
                key={product.id}
                product={product}
                buttonVariant="blinkit"
                tone="warm"
                priority={index < 6}
              />
            ))}
          </div>

          {remainingCount > 0 && (
            <div className="mt-7 flex justify-center">
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + PRODUCTS_PER_PAGE)}
                className="px-6 py-2.5 rounded-xl bg-white hover:bg-[#eef4eb] border border-[#EAE5D9] hover:border-[#318616] text-xs sm:text-sm font-semibold text-[#1D3F1E] transition-colors cursor-pointer tabular-nums"
              >
                Load More ({remainingCount} more)
              </button>
            </div>
          )}
        </div>
      </section>

      <Footer tone="warm" />
    </div>
  );
};
