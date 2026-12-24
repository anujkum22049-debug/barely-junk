import React, { useMemo, useRef, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { motion } from 'motion/react';
import { Footer } from '../components/Footer';
import { SPRING_TACTILE } from '../components/MotionPrimitives';
import { OfflineCatalogBanner } from '../components/OfflineIndicator';
import { ProductCard } from '../components/ProductCard';
import { ProductFilterDrawer } from '../components/ProductFilterDrawer';
import { BlurText } from '../components/reactbits/BlurText';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Separator } from '../components/ui/separator';
import { useStore } from '../context/StoreContext';
import { PackSize } from '../types';
import {
  buildCategoryTree,
  extractPackSizes,
  interleaveProductsByCategory,
  sortProductsInStockFirst,
} from '../utils/catalog';
import { searchProductsByIdentity } from '../../../shared/productSearch.ts';

export const ShopPage: React.FC = () => {
  const {
    products,
    shopCategory,
    setShopCategory,
    searchQuery,
    setSearchQuery,
  } = useStore();

  const [selectedPackSizes, setSelectedPackSizes] = useState<PackSize[]>([]);
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);

  const categoryNavRef = useRef<HTMLElement>(null);
  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startScrollLeft: number;
    moved: boolean;
  }>({ active: false, startX: 0, startScrollLeft: 0, moved: false });

  const categories = useMemo(
    () => buildCategoryTree(products).map((node) => node.name),
    [products]
  );

  const packSizeOptions = useMemo(() => extractPackSizes(products), [products]);

  const handleCategoryPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = categoryNavRef.current;
    if (!el || el.scrollWidth <= el.clientWidth) return;
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
      moved: false,
    };
  };

  const handleCategoryPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const state = dragStateRef.current;
    if (!state.active) return;
    const el = categoryNavRef.current;
    if (!el) return;
    const dx = e.clientX - state.startX;
    if (Math.abs(dx) >= 6) {
      state.moved = true;
    }
    if (state.moved) {
      el.scrollLeft = state.startScrollLeft - dx;
    }
  };

  const handleCategoryPointerEnd = () => {
    if (!dragStateRef.current.active) return;
    dragStateRef.current.active = false;
    window.setTimeout(() => {
      dragStateRef.current.moved = false;
    }, 0);
  };

  const handleSelectCategory = (
    categoryName: string,
    buttonEl: HTMLButtonElement
  ) => {
    if (dragStateRef.current.moved) return;
    setShopCategory(categoryName);
    buttonEl.scrollIntoView({
      behavior: 'smooth',
      inline: 'nearest',
      block: 'nearest',
    });
  };

  const clearAll = () => {
    setShopCategory('All');
    setSearchQuery('');
    setSelectedPackSizes([]);
  };

  const searchOutcome = useMemo(() => {
    const preFiltered = products.filter((product) => {
      if (product.isActive === false) {
        return false;
      }
      if (shopCategory !== 'All' && product.category !== shopCategory) {
        return false;
      }
      if (
        selectedPackSizes.length > 0 &&
        !selectedPackSizes.some((size) => product.availableSizes.includes(size))
      ) {
        return false;
      }
      return true;
    });

    if (!searchQuery.trim()) {
      const ordered =
        shopCategory === 'All'
          ? interleaveProductsByCategory(preFiltered)
          : sortProductsInStockFirst(preFiltered);
      return {
        items: ordered,
        hasFuzzyOnlyResults: false,
      };
    }

    const result = searchProductsByIdentity(preFiltered, searchQuery);
    return {
      items: sortProductsInStockFirst(result.matches.map((match) => match.item)),
      hasFuzzyOnlyResults: result.hasFuzzyOnlyResults,
    };
  }, [products, shopCategory, searchQuery, selectedPackSizes]);

  const filteredProducts = searchOutcome.items;

  const activeFilterCount =
    (shopCategory !== 'All' ? 1 : 0) + selectedPackSizes.length;

  const hasAnyActiveFilter = activeFilterCount > 0 || searchQuery.trim().length > 0;
  const preferredCardSize =
    selectedPackSizes.length === 1 ? selectedPackSizes[0] : undefined;

  return (
    <div className="bg-transparent flex flex-col min-h-[calc(100vh-4rem)] min-w-0 w-full overflow-x-clip">
      <div className="flex-1 min-w-0 w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-3 pb-10 sm:pt-4 sm:pb-12">
        <OfflineCatalogBanner />

        {/* Editorial Title + Unboxed Metadata + Subtle Handwritten Signature */}
        <div className="mb-3 sm:mb-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h1 className="font-display font-extrabold text-[#101410] dark:text-[#F4F6F4] tracking-[-0.035em] text-[clamp(1.75rem,4.5vw,2.65rem)] leading-[1.06] text-balance">
              <BlurText text="Categories" baseDelay={0} delayStep={0.05} />
            </h1>
            <span
              aria-hidden="true"
              className="hidden sm:inline-block font-note font-semibold text-[22px] text-[#08482D] dark:text-[#8FE09F] -rotate-[4deg] select-none"
            >
              Freshly roasted &amp; sealed
            </span>
          </div>
        </div>

        {/* Smooth Scrollable Category Strip (Touch swipe + mouse drag, zero arrow overlays) */}
        <div className="min-w-0 w-full mb-2 sm:mb-3">
          <nav
            ref={categoryNavRef}
            aria-label="Product categories"
            onPointerDown={handleCategoryPointerDown}
            onPointerMove={handleCategoryPointerMove}
            onPointerUp={handleCategoryPointerEnd}
            onPointerCancel={handleCategoryPointerEnd}
            onPointerLeave={handleCategoryPointerEnd}
            className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto overflow-y-hidden no-scrollbar touch-pan-x overscroll-x-contain py-0.5 pr-4 w-full min-w-0 select-none md:cursor-grab md:active:cursor-grabbing"
          >
            {['All', ...categories].map((categoryName) => {
              const active = shopCategory === categoryName;
              return (
                <button
                  key={categoryName}
                  type="button"
                  onClick={(e) => handleSelectCategory(categoryName, e.currentTarget)}
                  className={`relative h-8 sm:h-10 px-3.5 sm:px-5 rounded-full text-[12px] sm:text-[13.5px] font-display font-semibold border transition-all whitespace-nowrap shrink-0 cursor-pointer flex items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] ${
                    active
                      ? 'border-[#08482D] dark:border-[#6DD184]/50 text-white shadow-[0_8px_18px_-10px_rgba(8,72,45,0.45)] dark:shadow-[0_8px_20px_-8px_rgba(46,139,87,0.5)]'
                      : 'bg-white dark:bg-[#262A2F] border-[#D6E1C8] dark:border-white/[0.09] text-[#101410]/80 dark:text-[#D4DAE0] hover:border-[#08482D]/45 dark:hover:border-[#6DD184]/45 hover:text-[#08482D] dark:hover:text-[#8FE09F]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="shop-category-active"
                      transition={SPRING_TACTILE}
                      aria-hidden="true"
                      className="absolute inset-0 rounded-full bg-[#08482D] dark:bg-[#2E8B57]"
                    />
                  )}
                  <span className="relative z-10">{categoryName}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <Separator />

        {/* Product Count & Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 py-1.5 sm:py-2.5">
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] sm:text-[13.5px] text-[#5E5E61] dark:text-[#B8C0C8]">
            <span className="font-display font-semibold text-[#101410] dark:text-[#F4F6F4] tabular-nums">
              {filteredProducts.length} {filteredProducts.length === 1 ? 'product' : 'products'}
            </span>
            {searchQuery.trim() && (
              <>
                <span aria-hidden="true">·</span>
                <span>
                  {searchOutcome.hasFuzzyOnlyResults ? 'closest matches for ' : 'for '}
                  <strong className="text-[#101410] dark:text-[#F4F6F4]">“{searchQuery.trim()}”</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="text-xs font-display font-semibold text-[#08482D] dark:text-[#8FE09F] hover:underline cursor-pointer"
                >
                  Clear
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-2.5 ml-auto">
            <Button
              type="button"
              variant="warmOutline"
              size="pill"
              onClick={() => setFilterDrawerOpen(true)}
              className={`h-8 sm:h-10 px-3 sm:px-4 gap-1.5 sm:gap-2 text-[12px] sm:text-[13.5px] active:scale-[0.97] ${
                activeFilterCount > 0
                  ? 'bg-[#DAE7C7]/75 dark:bg-[#223A2C] border-[#08482D]/35 dark:border-[#6DD184]/60 text-[#08482D] dark:text-[#8FE09F]'
                  : 'text-[#101410] dark:text-[#F4F6F4]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#08482D] dark:text-[#8FE09F]" />
              <span>Filter</span>
              {activeFilterCount > 0 && (
                <span className="min-w-[18px] sm:min-w-[20px] h-[18px] sm:h-5 px-1 sm:px-1.5 rounded-full bg-[#08482D] dark:bg-[#2E8B57] text-white text-[10px] sm:text-[11px] font-bold flex items-center justify-center tabular-nums leading-none">
                  {activeFilterCount}
                </span>
              )}
            </Button>
          </div>
        </div>

        <Separator className="mb-2.5 sm:mb-4" />

        {/* Spacious 2 / 3 / 4 Column Collection Grid */}
        {filteredProducts.length === 0 ? (
          <Card className="rounded-[24px] border-[#D6E1C8] dark:border-[#353A41] p-10 sm:p-14 text-center space-y-3 shadow-xs">
            <p className="font-display text-lg sm:text-xl font-bold text-[#101410] dark:text-[#F4F6F4]">
              {searchQuery.trim()
                ? `No snacks match “${searchQuery.trim()}”`
                : 'No snacks match your selection'}
            </p>
            <p className="text-sm text-[#5E5E61] dark:text-[#B8C0C8] max-w-md mx-auto">
              {searchQuery.trim()
                ? 'Try searching by snack name, flavor (like Peri Peri or Achaari), or category.'
                : 'Try clearing your active filters or selecting another category.'}
            </p>
            {hasAnyActiveFilter && (
              <Button
                type="button"
                variant="default"
                size="pill"
                onClick={clearAll}
                className="mt-2 h-10 px-6 active:scale-[0.97]"
              >
                Clear All Filters
              </Button>
            )}
          </Card>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-5 lg:gap-6">
            {filteredProducts.map((product, index) => (
              <ProductCard
                key={product.id}
                product={product}
                buttonVariant="blinkit"
                preferredSize={preferredCardSize}
                tone="warm"
                priority={index < 6}
              />
            ))}
          </div>
        )}

        <ProductFilterDrawer
          open={filterDrawerOpen}
          onClose={() => setFilterDrawerOpen(false)}
          categories={categories}
          packSizeOptions={packSizeOptions}
          selectedCategory={shopCategory}
          selectedPackSizes={selectedPackSizes}
          onApply={({ category, packSizes }) => {
            setShopCategory(category);
            setSelectedPackSizes(packSizes);
          }}
          onClearAll={() => {
            setShopCategory('All');
            setSelectedPackSizes([]);
          }}
        />
      </div>

      <Footer />
    </div>
  );
};
