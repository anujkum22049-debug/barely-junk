import React, { useMemo, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { OfflineCatalogBanner } from '../components/OfflineIndicator';
import { ProductCard } from '../components/ProductCard';
import { ProductFilterDrawer } from '../components/ProductFilterDrawer';
import { useStore } from '../context/StoreContext';
import { PackSize } from '../types';
import { buildCategoryTree, extractPackSizes } from '../utils/catalog';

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

  const categories = useMemo(
    () => buildCategoryTree(products).map((node) => node.name),
    [products]
  );
  const packSizeOptions = useMemo(() => extractPackSizes(products), [products]);

  const clearAll = () => {
    setShopCategory('All');
    setSearchQuery('');
    setSelectedPackSizes([]);
  };

  const filteredProducts = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();

    return products.filter((product) => {
      if (product.isActive === false) {
        return false;
      }
      if (shopCategory !== 'All' && product.category !== shopCategory) {
        return false;
      }

      if (query) {
        const matches =
          product.name.toLowerCase().includes(query) ||
          product.shortName.toLowerCase().includes(query) ||
          product.category.toLowerCase().includes(query) ||
          product.shortDescription.toLowerCase().includes(query);
        if (!matches) return false;
      }

      if (
        selectedPackSizes.length > 0 &&
        !selectedPackSizes.some((size) => product.availableSizes.includes(size))
      ) {
        return false;
      }

      return true;
    });
  }, [products, shopCategory, searchQuery, selectedPackSizes]);

  const activeFilterCount =
    (shopCategory !== 'All' ? 1 : 0) + selectedPackSizes.length;

  const hasAnyActiveFilter = activeFilterCount > 0 || searchQuery.trim().length > 0;
  const preferredCardSize =
    selectedPackSizes.length === 1 ? selectedPackSizes[0] : undefined;

  return (
    <div className="bg-[#FBF9F4] min-h-[calc(100vh-4rem)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10">
      <OfflineCatalogBanner />
      {/* Page Heading */}
      <div className="mb-4">
        <h1 className="font-display text-3xl sm:text-4xl font-extrabold text-[#1D3F1E] tracking-tight">
          Categories
        </h1>
      </div>

      {/* Horizontal Main Category Names */}
      <nav
        aria-label="Product categories"
        className="flex items-center gap-2 overflow-x-auto pb-1.5 mb-4"
      >
        {['All', ...categories].map((categoryName) => {
          const active = shopCategory === categoryName;
          return (
            <button
              key={categoryName}
              type="button"
              onClick={() => setShopCategory(categoryName)}
              className={`px-4 py-2 rounded-full text-xs sm:text-sm font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? 'bg-[#3a6b35] border-[#3a6b35] text-white'
                  : 'bg-white border-[#EAE5D9] text-neutral-700 hover:border-[#CBB891] hover:text-[#1D3F1E]'
              }`}
            >
              {categoryName}
            </button>
          );
        })}
      </nav>

      {/* Product Count & Filter Button */}
      <div className="flex flex-wrap items-center justify-between gap-3 py-3 mb-6 border-y border-[#EAE6DC]">
        <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-neutral-600">
          <span className="font-semibold text-neutral-950 tabular-nums">
            {filteredProducts.length} {filteredProducts.length === 1 ? 'product' : 'products'}
          </span>
          {searchQuery.trim() && (
            <>
              <span aria-hidden="true">·</span>
              <span>
                for <strong className="text-neutral-950">“{searchQuery.trim()}”</strong>
              </span>
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="text-xs font-semibold text-[#3a6b35] hover:underline cursor-pointer"
              >
                Clear
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-2.5 ml-auto">
          <button
            type="button"
            onClick={() => setFilterDrawerOpen(true)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs sm:text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              activeFilterCount > 0
                ? 'bg-[#eef4eb] border-[#3a6b35] text-[#234d1d]'
                : 'bg-white border-[#EAE5D9] text-neutral-900 hover:border-[#CBB891]'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span>Filter</span>
            {activeFilterCount > 0 && (
              <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#3a6b35] text-white text-[11px] font-bold flex items-center justify-center tabular-nums leading-none">
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Product Grid (Blinkit-sized compact cards) */}
      {filteredProducts.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[#EAE5D9] p-10 sm:p-14 text-center space-y-3">
          <p className="font-display text-lg sm:text-xl font-bold text-[#1D3F1E]">
            No snacks match your selection
          </p>
          <p className="text-sm text-neutral-600 max-w-md mx-auto">
            Try clearing your active filters or selecting another category.
          </p>
          {hasAnyActiveFilter && (
            <button
              type="button"
              onClick={clearAll}
              className="mt-2 inline-flex items-center justify-center px-5 py-2.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              Clear All Filters
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5 sm:gap-4">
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
    </div>
  );
};
