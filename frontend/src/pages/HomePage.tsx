import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { motion } from 'motion/react';
import { Footer } from '../components/Footer';
import { EASE_OUT_EXPO } from '../components/MotionPrimitives';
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

      {/* Section 1: Compact Framed Hero Banner + Clean Ingredient Strip */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 sm:pt-5">
        <OfflineCatalogBanner />
        <motion.button
          type="button"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: EASE_OUT_EXPO }}
          whileTap={{ scale: 0.995 }}
          onClick={() => navigate('shop', { category: 'All', search: '' })}
          aria-label="Shop Barely Junk snacks"
          className="group relative block w-full rounded-2xl overflow-hidden border border-[#EAE5D9] bg-[#F6F3EA] shadow-[0_14px_34px_-22px_rgba(29,63,30,0.28)] cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3a6b35]"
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
            className={`w-full aspect-[8/3] sm:aspect-auto sm:h-[225px] md:h-[275px] lg:h-[320px] xl:h-[340px] object-cover object-[50%_62%] block transition-all duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.018] ${
              bannerLoaded ? 'opacity-100' : 'opacity-0 absolute inset-0'
            }`}
          />
        </motion.button>
      </section>

      {/* Section 2: All Products Catalog Grid */}
      <section>
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-9">
          <div className="flex items-center justify-between gap-4 mb-5">
            <h2 className="font-display text-xl sm:text-2xl font-extrabold text-[#152815] tracking-tight">
              All Products
            </h2>

            <button
              type="button"
              onClick={() => navigate('shop', { category: 'All', search: '' })}
              className="group inline-flex items-center gap-1 text-xs sm:text-sm font-semibold text-[#318616] hover:text-[#1D3F1E] transition-colors whitespace-nowrap cursor-pointer"
            >
              <span>Browse by category</span>
              <ArrowRight className="w-3.5 h-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5 sm:gap-4">
            {visibleProducts.map((product, index) => (
              <motion.div
                key={product.id}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                  duration: 0.3,
                  delay: Math.min(index, 11) * 0.025,
                  ease: EASE_OUT_EXPO,
                }}
              >
                <ProductCard
                  product={product}
                  buttonVariant="blinkit"
                  tone="warm"
                  priority={index < 6}
                />
              </motion.div>
            ))}
          </div>

          {remainingCount > 0 && (
            <div className="mt-8 flex justify-center">
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={() => setVisibleCount((prev) => prev + PRODUCTS_PER_PAGE)}
                className="px-6 py-2.5 rounded-xl bg-white hover:bg-[#eef4eb] border border-[#EAE5D9] hover:border-[#318616] text-xs sm:text-sm font-semibold text-[#1D3F1E] transition-colors cursor-pointer tabular-nums"
              >
                Load More ({remainingCount} more)
              </motion.button>
            </div>
          )}
        </div>
      </section>

      {/* Section 3: Dark Editorial Footer */}
      <Footer />
    </div>
  );
};
