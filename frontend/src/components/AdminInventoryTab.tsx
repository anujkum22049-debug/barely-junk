import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  History,
  Layers,
  Search,
  X,
} from 'lucide-react';
import {
  adjustAdminInventoryVariant,
  updateAdminInventoryThreshold,
} from '../services/adminService';
import {
  AdminInventoryVariantItem,
  AdminStockHistoryItem,
  StockHistoryActionType,
} from '../types';
import { comparePackSizes } from '../../../shared/packSize.ts';
import { searchProductsByIdentity } from '../../../shared/productSearch.ts';

interface AdminInventoryTabProps {
  variants: AdminInventoryVariantItem[];
  lowStockThreshold: number;
  stockHistory: AdminStockHistoryItem[];
  onVariantsChange: (
    updater: (prev: AdminInventoryVariantItem[]) => AdminInventoryVariantItem[]
  ) => void;
  onThresholdChange: (nextThreshold: number) => void;
  onInventoryMutated: () => void;
  showToast: (msg: string) => void;
}

type InventoryFilter = 'All' | 'InStock' | 'LowStock' | 'OutOfStock' | 'ManualOrUnpriced';
type InventorySubTab = 'stock' | 'history';

interface VariantControlDraft {
  addAmount: string;
  removeAmount: string;
  reason: string;
}

function formatHistoryDate(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatHistoryActionLabel(action: StockHistoryActionType): string {
  switch (action) {
    case 'add':
      return 'Added';
    case 'remove':
      return 'Removed';
    case 'set':
      return 'Updated';
    case 'order_deducted':
      return 'Order Deducted';
    case 'order_restored':
      return 'Order Restored';
    case 'availability':
      return 'Availability';
    default:
      return action;
  }
}

export const AdminInventoryTab: React.FC<AdminInventoryTabProps> = ({
  variants,
  lowStockThreshold,
  stockHistory,
  onVariantsChange,
  onThresholdChange,
  onInventoryMutated,
  showToast,
}) => {
  const [subTab, setSubTab] = useState<InventorySubTab>('stock');
  const [filter, setFilter] = useState<InventoryFilter>('All');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [search, setSearch] = useState('');

  // Low Stock Limit inline control
  const [thresholdInput, setThresholdInput] = useState(String(lowStockThreshold));
  const [savingThreshold, setSavingThreshold] = useState(false);

  // Per-variant draft controls (Add, Remove, Reason)
  const [drafts, setDrafts] = useState<Record<string, VariantControlDraft>>({});
  const [busyVariantId, setBusyVariantId] = useState<string | null>(null);

  // Stock history filter
  const [historySearch, setHistorySearch] = useState('');
  const [historyActionFilter, setHistoryActionFilter] = useState<'All' | StockHistoryActionType>(
    'All'
  );

  useEffect(() => {
    setThresholdInput(String(lowStockThreshold));
  }, [lowStockThreshold]);

  // Stock Overview Metrics (calculated dynamically from live variant stock counts)
  const overviewStats = useMemo(() => {
    let inStock = 0;
    let lowStock = 0;
    let outOfStock = 0;
    let manualOrUnpriced = 0;
    const categorySet = new Set<string>();
    const subcategorySet = new Set<string>();

    for (const v of variants) {
      if (v.category.trim()) categorySet.add(v.category.trim().toLowerCase());
      if (v.subcategory?.trim()) subcategorySet.add(v.subcategory.trim().toLowerCase());
      if (!v.isAvailable || v.priceRupees <= 0) manualOrUnpriced += 1;

      if (v.stockCount <= 0 || !v.isAvailable) {
        outOfStock += 1;
      } else if (v.stockCount <= lowStockThreshold) {
        lowStock += 1;
      } else {
        inStock += 1;
      }
    }

    return {
      totalItems: variants.length,
      categoryCount: categorySet.size,
      subcategoryCount: subcategorySet.size,
      inStock,
      lowStock,
      outOfStock,
      manualOrUnpriced,
    };
  }, [variants, lowStockThreshold]);

  const categories = useMemo(
    () => Array.from(new Set(variants.map((v) => v.category))).sort(),
    [variants]
  );

  const filteredVariants = useMemo(() => {
    const statusAndCatFiltered = variants.filter((item) => {
      const isOut = item.stockCount <= 0 || !item.isAvailable;
      const isLow = !isOut && item.stockCount <= lowStockThreshold;
      const isGoodInStock = !isOut && !isLow;
      const isManualOrUnpriced = !item.isAvailable || item.priceRupees <= 0;

      if (filter === 'InStock' && !isGoodInStock) return false;
      if (filter === 'LowStock' && !isLow) return false;
      if (filter === 'OutOfStock' && !isOut) return false;
      if (filter === 'ManualOrUnpriced' && !isManualOrUnpriced) return false;
      if (categoryFilter !== 'All' && item.category !== categoryFilter) return false;
      return true;
    });

    if (!search.trim()) return statusAndCatFiltered;

    const searchable = statusAndCatFiltered.map((item) => ({
      ...item,
      name: item.productName,
    }));
    return searchProductsByIdentity(searchable, search).matches.map(
      (match) => match.item
    );
  }, [categoryFilter, filter, lowStockThreshold, search, variants]);

  // Group pack-size variants cleanly under parent Products (Makhana (Peri Peri), Chips (Salty), ...)
  const groupedProducts = useMemo(() => {
    const map = new Map<
      string,
      {
        productId: string;
        productName: string;
        shortName: string;
        category: string;
        subcategory?: string;
        image: string;
        productIsActive: boolean;
        variants: AdminInventoryVariantItem[];
      }
    >();

    for (const v of filteredVariants) {
      let group = map.get(v.productId);
      if (!group) {
        group = {
          productId: v.productId,
          productName: v.productName,
          shortName: v.shortName,
          category: v.category,
          subcategory: v.subcategory,
          image: v.image,
          productIsActive: v.productIsActive,
          variants: [],
        };
        map.set(v.productId, group);
      }
      group.variants.push(v);
    }

    return Array.from(map.values())
      .map((group) => ({
        ...group,
        variants: [...group.variants].sort((a, b) =>
          comparePackSizes(a.packSize, b.packSize)
        ),
      }))
      .sort((a, b) => a.productName.localeCompare(b.productName));
  }, [filteredVariants]);

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return stockHistory.filter((entry) => {
      if (historyActionFilter !== 'All' && entry.actionType !== historyActionFilter) {
        return false;
      }
      if (!q) return true;
      return (
        entry.productName.toLowerCase().includes(q) ||
        (entry.subcategory ?? '').toLowerCase().includes(q) ||
        entry.packSize.toLowerCase().includes(q) ||
        entry.reason.toLowerCase().includes(q) ||
        (entry.orderId ?? '').toLowerCase().includes(q)
      );
    });
  }, [historyActionFilter, historySearch, stockHistory]);

  const getDraft = (variantId: string): VariantControlDraft => {
    return (
      drafts[variantId] ?? {
        addAmount: '',
        removeAmount: '',
        reason: '',
      }
    );
  };

  const updateDraft = (variantId: string, patch: Partial<VariantControlDraft>) => {
    setDrafts((prev) => {
      const current = prev[variantId] ?? {
        addAmount: '',
        removeAmount: '',
        reason: '',
      };
      return {
        ...prev,
        [variantId]: {
          ...current,
          ...patch,
        },
      };
    });
  };

  const handleSaveThreshold = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Math.floor(Number(thresholdInput));
    if (!Number.isFinite(num) || num < 1 || num > 1000) {
      showToast('Low stock limit must be a whole number between 1 and 1000.');
      return;
    }
    setSavingThreshold(true);
    try {
      const res = await updateAdminInventoryThreshold(num);
      onThresholdChange(res.lowStockThreshold);
      onInventoryMutated();
      showToast(`Low stock limit set to ${res.lowStockThreshold}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save low stock limit.');
    } finally {
      setSavingThreshold(false);
    }
  };

  const handleApplyStockChange = async (variant: AdminInventoryVariantItem) => {
    const draft = getDraft(variant.variantId);
    const addQty = draft.addAmount.trim() ? Math.floor(Number(draft.addAmount)) : 0;
    const removeQty = draft.removeAmount.trim() ? Math.floor(Number(draft.removeAmount)) : 0;

    if (addQty > 0 && removeQty > 0) {
      showToast('Enter either an Add quantity or a Remove quantity.');
      return;
    }

    if (addQty <= 0 && removeQty <= 0) {
      showToast('Enter a quantity to Add or Remove first.');
      return;
    }

    if (addQty > 0 && !Number.isFinite(addQty)) {
      showToast('Enter a valid whole number to add.');
      return;
    }

    if (removeQty > 0) {
      if (!Number.isFinite(removeQty)) {
        showToast('Enter a valid whole number to remove.');
        return;
      }
      if (variant.stockCount - removeQty < 0) {
        showToast(
          `Cannot remove ${removeQty} units; only ${variant.stockCount} currently in stock.`
        );
        return;
      }
    }

    const delta = addQty > 0 ? addQty : -removeQty;

    setBusyVariantId(variant.variantId);
    try {
      const res = await adjustAdminInventoryVariant(variant.variantId, {
        mode: 'adjust',
        quantity: delta,
        reason: draft.reason.trim() || undefined,
      });

      onVariantsChange((prev) =>
        prev.map((v) => (v.variantId === variant.variantId ? res.variant : v))
      );
      setDrafts((prev) => ({
        ...prev,
        [variant.variantId]: {
          addAmount: '',
          removeAmount: '',
          reason: '',
        },
      }));
      onInventoryMutated();
      showToast(
        `${variant.productName} (${variant.packSize}): ${res.adjustment.previousStock} → ${res.adjustment.newStockCount}`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update stock.');
    } finally {
      setBusyVariantId(null);
    }
  };

  const handleSetAvailability = async (
    variant: AdminInventoryVariantItem,
    nextAvailable: boolean
  ) => {
    if (variant.isAvailable === nextAvailable) return;
    if (nextAvailable && variant.stockCount <= 0) {
      showToast('Stock quantity is 0. Add stock quantity first so customers can buy this pack.');
    }

    setBusyVariantId(variant.variantId);
    try {
      const res = await adjustAdminInventoryVariant(variant.variantId, {
        mode: 'availability',
        isAvailable: nextAvailable,
        reason: nextAvailable ? 'Marked In Stock' : 'Marked Out of Stock',
      });
      onVariantsChange((prev) =>
        prev.map((v) => (v.variantId === variant.variantId ? res.variant : v))
      );
      onInventoryMutated();
      showToast(
        `${variant.productName} (${variant.packSize}) marked ${
          nextAvailable ? 'In Stock' : 'Out of Stock'
        }`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update status.');
    } finally {
      setBusyVariantId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Page Title + Compact Search / Stock History Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">Inventory</h2>

        <div className="flex flex-wrap items-center gap-2">
          {subTab === 'stock' && (
            <div className="relative w-48 sm:w-56">
              <Search className="w-3.5 h-3.5 text-neutral-400 dark:text-[#7E8791] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                role="searchbox"
                aria-label="Search inventory items"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && search) {
                    e.preventDefault();
                    setSearch('');
                  }
                }}
                placeholder="Search item..."
                className="w-full pl-8 pr-8 py-1.5 text-xs bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear inventory search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full flex items-center justify-center text-neutral-400 dark:text-[#7E8791] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => setSubTab(subTab === 'stock' ? 'history' : 'stock')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
              subTab === 'history'
                ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] border-[#1D3F1E] dark:border-[#2E8B57] text-white'
                : 'bg-white dark:bg-[#262A2F] border-[#EAE5D9] dark:border-[#353A41] text-[#1D3F1E] dark:text-[#F4F6F4] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
            }`}
          >
            {subTab === 'history' ? (
              <>
                <Layers className="w-3.5 h-3.5" />
                <span>Back to Inventory</span>
              </>
            ) : (
              <>
                <History className="w-3.5 h-3.5" />
                <span>Stock History ({stockHistory.length})</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* =================================================================== */}
      {/* TOP 4 SUMMARY CARDS (Matches Sketch: Total Items, Low, Out, In)     */}
      {/* =================================================================== */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => {
            setSubTab('stock');
            setFilter('All');
          }}
          className={`text-left bg-white dark:bg-[#262A2F] rounded-2xl border p-4 transition-colors cursor-pointer ${
            subTab === 'stock' && filter === 'All'
              ? 'border-[#3a6b35] dark:border-[#6DD184] ring-1 ring-[#3a6b35]/25 dark:ring-[#6DD184]/30'
              : 'border-[#EAE5D9] dark:border-[#353A41] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
          }`}
        >
          <p className="text-xs font-semibold text-neutral-600 dark:text-[#B8C0C8]">Total Items</p>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
            {overviewStats.totalItems}
          </p>
          <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
            Category {overviewStats.categoryCount} · Subcat {overviewStats.subcategoryCount}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setSubTab('stock');
            setFilter('LowStock');
          }}
          className={`text-left bg-white dark:bg-[#262A2F] rounded-2xl border p-4 transition-colors cursor-pointer ${
            subTab === 'stock' && filter === 'LowStock'
              ? 'border-[#7A4F0B] dark:border-amber-500 ring-1 ring-[#7A4F0B]/25 dark:ring-amber-500/30'
              : 'border-[#EAE5D9] dark:border-[#353A41] hover:border-[#7A4F0B] dark:hover:border-amber-500'
          }`}
        >
          <p className="text-xs font-semibold text-neutral-600 dark:text-[#B8C0C8]">Low stock</p>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-[#92400E] dark:text-amber-300 tabular-nums">
            {overviewStats.lowStock}
          </p>
          <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
            1 to {lowStockThreshold} units left
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setSubTab('stock');
            setFilter('OutOfStock');
          }}
          className={`text-left bg-white dark:bg-[#262A2F] rounded-2xl border p-4 transition-colors cursor-pointer ${
            subTab === 'stock' && filter === 'OutOfStock'
              ? 'border-red-600 ring-1 ring-red-600/25'
              : 'border-[#EAE5D9] dark:border-[#353A41] hover:border-red-400'
          }`}
        >
          <p className="text-xs font-semibold text-neutral-600 dark:text-[#B8C0C8]">Out of stock</p>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-red-700 dark:text-red-300 tabular-nums">
            {overviewStats.outOfStock}
          </p>
          <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
            0 left or marked off
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setSubTab('stock');
            setFilter('InStock');
          }}
          className={`text-left bg-white dark:bg-[#262A2F] rounded-2xl border p-4 transition-colors cursor-pointer ${
            subTab === 'stock' && filter === 'InStock'
              ? 'border-[#3a6b35] dark:border-[#6DD184] ring-1 ring-[#3a6b35]/25 dark:ring-[#6DD184]/30'
              : 'border-[#EAE5D9] dark:border-[#353A41] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
          }`}
        >
          <p className="text-xs font-semibold text-neutral-600 dark:text-[#B8C0C8]">In stock</p>
          <p className="mt-1.5 font-display text-2xl font-extrabold text-[#2D5E29] dark:text-[#8FE09F] tabular-nums">
            {overviewStats.inStock}
          </p>
          <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
            Above {lowStockThreshold} units
          </p>
        </button>
      </div>

      {/* =================================================================== */}
      {/* ROW 2: CATEGORY DROPDOWN, STATUS FILTERS & LOW STOCK LIMIT          */}
      {/* =================================================================== */}
      {subTab === 'stock' && (
        <>
          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter inventory by category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="px-3 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
              >
                <option value="All">All Category</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>

              {(
                [
                  { id: 'All', label: 'All' },
                  { id: 'InStock', label: 'In stock' },
                  { id: 'LowStock', label: 'Low stock' },
                  { id: 'OutOfStock', label: 'Out of stock' },
                  ...(overviewStats.manualOrUnpriced > 0 || filter === 'ManualOrUnpriced'
                    ? [
                        {
                          id: 'ManualOrUnpriced' as const,
                          label: `Marked off / ₹0 (${overviewStats.manualOrUnpriced})`,
                        },
                      ]
                    : []),
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                    filter === tab.id
                      ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] border-[#1D3F1E] dark:border-[#2E8B57] text-white'
                      : 'bg-[#FBF9F4] dark:bg-[#212529] border-[#EAE5D9] dark:border-[#353A41] text-[#1D3F1E] dark:text-[#F4F6F4] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => void handleSaveThreshold(e)}
              className="flex items-center gap-2 text-xs"
            >
              <label
                htmlFor="inv-low-stock-limit"
                className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] whitespace-nowrap"
              >
                Low stock limit
              </label>
              <input
                id="inv-low-stock-limit"
                type="number"
                min="1"
                max="1000"
                value={thresholdInput}
                onChange={(e) => setThresholdInput(e.target.value)}
                className="w-16 px-2.5 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl tabular-nums font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
              />
              <button
                type="submit"
                disabled={savingThreshold}
                className="px-3 py-1.5 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                {savingThreshold ? 'Saving...' : 'Save'}
              </button>
            </form>
          </div>

          {/* =============================================================== */}
          {/* PRODUCT INVENTORY CARDS (NEAT 3-COLUMN PACK ROWS PER SKETCH)    */}
          {/* =============================================================== */}
          {groupedProducts.length === 0 ? (
            <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 text-center text-sm text-neutral-600 dark:text-[#B8C0C8]">
              No matching inventory items found.
            </div>
          ) : (
            <div className="space-y-4">
              {groupedProducts.map((group) => (
                <article
                  key={group.productId}
                  className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden"
                >
                  {/* Product Card Heading */}
                  <div className="px-4 sm:px-5 py-3 bg-[#FBF9F4]/80 dark:bg-[#212529]/80 border-b border-[#EAE5D9] dark:border-[#353A41] flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                      <h3 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                        {group.productName}
                      </h3>
                      <span className="text-xs text-[#3a6b35] dark:text-[#8FE09F] font-medium">
                        {group.category}
                        {group.subcategory ? ` · ${group.subcategory}` : ''}
                        {!group.productIsActive ? ' · Inactive' : ''}
                      </span>
                    </div>
                  </div>

                  {/* Independent Pack Size Rows */}
                  <div className="divide-y divide-[#EAE6DC] dark:divide-[#353A41]">
                    {group.variants.map((variant) => {
                      const draft = getDraft(variant.variantId);
                      const isBusy = busyVariantId === variant.variantId;
                      const isOut = variant.stockCount <= 0 || !variant.isAvailable;
                      const isLow = !isOut && variant.stockCount <= lowStockThreshold;

                      const addVal = draft.addAmount.trim()
                        ? Math.max(0, Math.floor(Number(draft.addAmount)))
                        : 0;
                      const removeVal = draft.removeAmount.trim()
                        ? Math.max(0, Math.floor(Number(draft.removeAmount)))
                        : 0;
                      const previewQty =
                        addVal > 0
                          ? variant.stockCount + addVal
                          : removeVal > 0
                            ? Math.max(0, variant.stockCount - removeVal)
                            : null;

                      return (
                        <div
                          key={variant.variantId}
                          className="p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center"
                        >
                          {/* Column 1: Pack size + Live Quantity */}
                          <div className="lg:col-span-3 space-y-2">
                            <div className="flex items-center gap-2">
                              <span className="px-2.5 py-1 rounded-lg bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                                {variant.packSize}
                              </span>
                              <span className="text-xs text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                                ₹{variant.priceRupees}
                              </span>
                            </div>

                            <div>
                              <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD] mb-1">
                                Quantity
                              </p>
                              <div className="inline-flex items-baseline gap-2 px-3 py-1.5 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] min-w-[100px]">
                                <span
                                  className={`text-base font-extrabold tabular-nums ${
                                    isOut
                                      ? 'text-red-700 dark:text-red-300'
                                      : isLow
                                        ? 'text-[#92400E] dark:text-amber-300'
                                        : 'text-[#1D3F1E] dark:text-[#F4F6F4]'
                                  }`}
                                >
                                  {variant.stockCount}
                                </span>
                                {previewQty !== null && (
                                  <span
                                    className={`text-xs font-bold tabular-nums ${
                                      addVal > 0 ? 'text-[#2D5E29] dark:text-[#8FE09F]' : 'text-red-700 dark:text-red-300'
                                    }`}
                                  >
                                    → {previewQty}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Column 2: What you do -> Add box & Remove box */}
                          <div className="lg:col-span-4 space-y-1.5">
                            <p className="text-[11px] font-semibold text-neutral-600 dark:text-[#B8C0C8]">
                              What you do
                            </p>
                            <div className="grid grid-cols-2 gap-2.5 max-w-xs">
                              <div>
                                <label
                                  htmlFor={`inv-add-${variant.variantId}`}
                                  className="block text-[11px] font-semibold text-[#2D5E29] dark:text-[#8FE09F] mb-1"
                                >
                                  Add
                                </label>
                                <input
                                  id={`inv-add-${variant.variantId}`}
                                  type="number"
                                  min="1"
                                  step="1"
                                  value={draft.addAmount}
                                  onChange={(e) =>
                                    updateDraft(variant.variantId, {
                                      addAmount: e.target.value,
                                      removeAmount: e.target.value ? '' : draft.removeAmount,
                                    })
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void handleApplyStockChange(variant);
                                    }
                                  }}
                                  placeholder="0"
                                  className="w-full px-3 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl tabular-nums font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                                />
                              </div>

                              <div>
                                <label
                                  htmlFor={`inv-remove-${variant.variantId}`}
                                  className="block text-[11px] font-semibold text-red-700 dark:text-red-300 mb-1"
                                >
                                  Remove
                                </label>
                                <input
                                  id={`inv-remove-${variant.variantId}`}
                                  type="number"
                                  min="1"
                                  max={Math.max(1, variant.stockCount)}
                                  step="1"
                                  value={draft.removeAmount}
                                  onChange={(e) =>
                                    updateDraft(variant.variantId, {
                                      removeAmount: e.target.value,
                                      addAmount: e.target.value ? '' : draft.addAmount,
                                    })
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void handleApplyStockChange(variant);
                                    }
                                  }}
                                  placeholder="0"
                                  className="w-full px-3 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl tabular-nums font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-red-400"
                                />
                              </div>
                            </div>
                          </div>

                          {/* Column 3: Status (Out of stock / In stock), Reason & Update */}
                          <div className="lg:col-span-5 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs sm:text-[11px] font-semibold text-neutral-600 dark:text-[#B8C0C8]">
                                Status
                                {isLow && (
                                  <span className="ml-2 text-[#92400E] dark:text-amber-300">· Low stock</span>
                                )}
                                {variant.stockCount <= 0 && (
                                  <span className="ml-2 text-red-700 dark:text-red-300">· 0 left</span>
                                )}
                                {!variant.isAvailable && (
                                  <span className="ml-2 text-[#92400E] dark:text-amber-300">
                                    · Manually off
                                  </span>
                                )}
                                {variant.priceRupees <= 0 && (
                                  <span className="ml-2 text-[#92400E] dark:text-amber-300">
                                    · ₹0 price
                                  </span>
                                )}
                              </span>

                              <div
                                role="group"
                                aria-label={`Stock availability for ${variant.productName} ${variant.packSize}`}
                                className="inline-flex rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] p-0.5"
                              >
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleSetAvailability(variant, false)}
                                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                                    !variant.isAvailable || variant.stockCount <= 0
                                      ? 'bg-red-600 text-white'
                                      : 'text-neutral-600 dark:text-[#B8C0C8] hover:text-red-700 dark:hover:text-red-300'
                                  }`}
                                >
                                  Out of stock
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleSetAvailability(variant, true)}
                                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                                    variant.isAvailable && variant.stockCount > 0
                                      ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white'
                                      : 'text-neutral-600 dark:text-[#B8C0C8] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4]'
                                  }`}
                                >
                                  In stock
                                </button>
                              </div>
                            </div>

                            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                              <input
                                type="text"
                                aria-label="Add or Remove reason"
                                value={draft.reason}
                                onChange={(e) =>
                                  updateDraft(variant.variantId, {
                                    reason: e.target.value,
                                  })
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void handleApplyStockChange(variant);
                                  }
                                }}
                                placeholder="Add / Remove reason"
                                className="flex-1 min-w-[160px] px-3 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                              />

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleApplyStockChange(variant)}
                                className="px-4 py-1.5 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                              >
                                {isBusy ? 'Saving...' : 'Update'}
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      )}

      {/* =================================================================== */}
      {/* STOCK HISTORY LEDGER (Shows manual updates & automatic order buys)  */}
      {/* =================================================================== */}
      {subTab === 'history' && (
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Stock Change History
              </h3>
              <p className="text-xs text-neutral-500 dark:text-[#9AA3AD]">
                Tracks manual stock additions/removals and automatic customer order deductions.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <select
                aria-label="Filter stock history by action"
                value={historyActionFilter}
                onChange={(e) =>
                  setHistoryActionFilter(e.target.value as 'All' | StockHistoryActionType)
                }
                className="px-2.5 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
              >
                <option value="All">All Actions</option>
                <option value="add">Stock Added</option>
                <option value="remove">Stock Removed</option>
                <option value="set">Exact Quantity Set</option>
                <option value="order_deducted">Order Deducted</option>
                <option value="order_restored">Order Restored</option>
              </select>

              <div className="relative flex-1 sm:w-56">
                <Search className="w-3.5 h-3.5 text-neutral-400 dark:text-[#7E8791] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Search product, pack, order ID..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                />
              </div>
            </div>
          </div>

          {filteredHistory.length === 0 ? (
            <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] py-8 text-center">
              No stock history records match this filter yet.
            </p>
          ) : (
            <div className="overflow-x-auto border border-[#EAE5D9] dark:border-[#353A41] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-[#FBF9F4] dark:bg-[#212529] text-left text-neutral-600 dark:text-[#B8C0C8] border-b border-[#EAE5D9] dark:border-[#353A41]">
                  <tr>
                    <th className="px-3 py-2.5 font-semibold">Product</th>
                    <th className="px-3 py-2.5 font-semibold">Pack Size</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Previous</th>
                    <th className="px-3 py-2.5 font-semibold text-right">Change</th>
                    <th className="px-3 py-2.5 font-semibold text-right">New Stock</th>
                    <th className="px-3 py-2.5 font-semibold">Reason</th>
                    <th className="px-3 py-2.5 font-semibold">Date &amp; Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE6DC] dark:divide-[#353A41]">
                  {filteredHistory.map((item) => {
                    const isPositive = item.changeAmount > 0;
                    const isNegative = item.changeAmount < 0;
                    return (
                      <tr key={item.id} className="hover:bg-[#FBF9F4]/60 dark:hover:bg-[#2D3238]/70">
                        <td className="px-3 py-2.5">
                          <p className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">{item.productName}</p>
                          {item.subcategory && (
                            <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">{item.subcategory}</p>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="px-2 py-0.5 rounded bg-[#F6F3EA] dark:bg-[#2B3036] text-[#1D3F1E] dark:text-[#F4F6F4] font-bold tabular-nums">
                            {item.packSize}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-neutral-600 dark:text-[#B8C0C8]">
                          {item.previousStock}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-bold">
                          <span
                            className={`inline-flex items-center gap-0.5 ${
                              isPositive
                                ? 'text-[#2D5E29] dark:text-[#8FE09F]'
                                : isNegative
                                  ? 'text-red-700 dark:text-red-300'
                                  : 'text-neutral-500 dark:text-[#9AA3AD]'
                            }`}
                          >
                            {isPositive ? (
                              <ArrowUp className="w-3 h-3" />
                            ) : isNegative ? (
                              <ArrowDown className="w-3 h-3" />
                            ) : null}
                            {isPositive ? `+${item.changeAmount}` : item.changeAmount}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          {item.newStock}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="px-1.5 py-0.5 rounded bg-neutral-100 dark:bg-[#2B3036] text-neutral-700 dark:text-[#D5DCE2] text-[10px] font-semibold">
                              {formatHistoryActionLabel(item.actionType)}
                            </span>
                            <span className="text-neutral-700 dark:text-[#D5DCE2]">{item.reason}</span>
                            {item.orderId && (
                              <span className="text-[11px] font-mono text-neutral-500 dark:text-[#9AA3AD]">
                                #{item.orderId}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-neutral-500 dark:text-[#9AA3AD] whitespace-nowrap tabular-nums">
                          {formatHistoryDate(item.createdAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
