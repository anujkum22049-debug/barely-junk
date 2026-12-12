import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  History,
  Layers,
  PackageCheck,
  PackageX,
  Plus,
  Search,
  SlidersHorizontal,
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
import { resolveCatalogImage } from '../utils/catalog';
import { comparePackSizes } from '../../../shared/packSize.ts';
import { ProductImage } from './ProductImage';

interface AdminInventoryTabProps {
  variants: AdminInventoryVariantItem[];
  lowStockThreshold: number;
  stockHistory: AdminStockHistoryItem[];
  onVariantsChange: (updater: (prev: AdminInventoryVariantItem[]) => AdminInventoryVariantItem[]) => void;
  onThresholdChange: (nextThreshold: number) => void;
  onInventoryMutated: () => void;
  showToast: (msg: string) => void;
}

type InventoryFilter = 'All' | 'InStock' | 'LowStock' | 'OutOfStock';
type InventorySubTab = 'stock' | 'history';
type VariantActionMode = 'add' | 'remove' | 'set';

interface VariantControlDraft {
  mode: VariantActionMode;
  amount: string;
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

  // Per-variant draft controls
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

  // Stock Overview Metrics
  const overviewStats = useMemo(() => {
    let inStock = 0;
    let lowStock = 0;
    let outOfStock = 0;

    for (const v of variants) {
      if (v.stockCount <= 0) {
        outOfStock += 1;
      } else if (v.stockCount <= lowStockThreshold) {
        lowStock += 1;
      } else {
        inStock += 1;
      }
    }

    return {
      totalVariants: variants.length,
      inStock,
      lowStock,
      outOfStock,
    };
  }, [variants, lowStockThreshold]);

  const categories = useMemo(
    () => Array.from(new Set(variants.map((v) => v.category))).sort(),
    [variants]
  );

  const filteredVariants = useMemo(() => {
    const query = search.trim().toLowerCase();
    return variants.filter((item) => {
      if (filter === 'InStock' && item.stockCount <= lowStockThreshold) return false;
      if (
        filter === 'LowStock' &&
        (item.stockCount <= 0 || item.stockCount > lowStockThreshold)
      ) {
        return false;
      }
      if (filter === 'OutOfStock' && item.stockCount > 0) return false;
      if (categoryFilter !== 'All' && item.category !== categoryFilter) return false;
      if (!query) return true;
      return (
        item.productName.toLowerCase().includes(query) ||
        item.shortName.toLowerCase().includes(query) ||
        item.packSize.toLowerCase().includes(query) ||
        item.category.toLowerCase().includes(query) ||
        (item.subcategory ?? '').toLowerCase().includes(query)
      );
    });
  }, [categoryFilter, filter, lowStockThreshold, search, variants]);

  // Group filtered variants cleanly under parent Products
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

  const getDraft = (variant: AdminInventoryVariantItem): VariantControlDraft => {
    return (
      drafts[variant.variantId] ?? {
        mode: 'add',
        amount: '',
        reason: '',
      }
    );
  };

  const setDraft = (
    variantId: string,
    patch: Partial<VariantControlDraft>,
    fallbackVariant: AdminInventoryVariantItem
  ) => {
    setDrafts((prev) => {
      const current = prev[variantId] ?? {
        mode: 'add' as VariantActionMode,
        amount: '',
        reason: '',
      };
      return {
        ...prev,
        [variantId]: {
          ...current,
          ...patch,
          ...(patch.mode === 'set' && patch.amount === undefined
            ? { amount: String(fallbackVariant.stockCount) }
            : {}),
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
      showToast(`Low stock alert limit updated to ${res.lowStockThreshold} units`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save low stock limit.');
    } finally {
      setSavingThreshold(false);
    }
  };

  const handleApplyStockChange = async (variant: AdminInventoryVariantItem) => {
    const draft = getDraft(variant);
    const parsedNum = Math.floor(Number(draft.amount));

    if (!Number.isFinite(parsedNum)) {
      showToast('Enter a valid whole number.');
      return;
    }

    if ((draft.mode === 'add' || draft.mode === 'remove') && parsedNum <= 0) {
      showToast('Enter a quantity greater than 0.');
      return;
    }

    if (draft.mode === 'set' && parsedNum < 0) {
      showToast('Stock quantity cannot be negative.');
      return;
    }

    if (draft.mode === 'remove' && variant.stockCount - parsedNum < 0) {
      showToast(
        `Cannot remove ${parsedNum} units; only ${variant.stockCount} currently in stock.`
      );
      return;
    }

    const backendMode = draft.mode === 'set' ? 'set' : 'adjust';
    const backendQty = draft.mode === 'remove' ? -parsedNum : parsedNum;

    setBusyVariantId(variant.variantId);
    try {
      const res = await adjustAdminInventoryVariant(variant.variantId, {
        mode: backendMode,
        quantity: backendQty,
        reason: draft.reason.trim() || undefined,
      });

      onVariantsChange((prev) =>
        prev.map((v) => (v.variantId === variant.variantId ? res.variant : v))
      );
      setDrafts((prev) => ({
        ...prev,
        [variant.variantId]: {
          mode: draft.mode,
          amount: draft.mode === 'set' ? String(res.variant.stockCount) : '',
          reason: '',
        },
      }));
      onInventoryMutated();
      showToast(
        `${variant.shortName} (${variant.packSize}): ${res.adjustment.previousStock} → ${res.adjustment.newStockCount}`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update stock.');
    } finally {
      setBusyVariantId(null);
    }
  };

  const handleQuickAddStock = async (
    variant: AdminInventoryVariantItem,
    addUnits: number
  ) => {
    setBusyVariantId(variant.variantId);
    try {
      const res = await adjustAdminInventoryVariant(variant.variantId, {
        mode: 'adjust',
        quantity: addUnits,
        reason: `Quick add +${addUnits}`,
      });
      onVariantsChange((prev) =>
        prev.map((v) => (v.variantId === variant.variantId ? res.variant : v))
      );
      onInventoryMutated();
      showToast(
        `Quick added +${addUnits} to ${variant.shortName} (${variant.packSize}): now ${res.adjustment.newStockCount}`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to quick-add stock.');
    } finally {
      setBusyVariantId(null);
    }
  };

  const handleToggleAvailability = async (variant: AdminInventoryVariantItem) => {
    const nextAvail = !variant.isAvailable;
    setBusyVariantId(variant.variantId);
    try {
      const res = await adjustAdminInventoryVariant(variant.variantId, {
        mode: 'availability',
        isAvailable: nextAvail,
        reason: nextAvail ? 'Marked Available' : 'Marked Unavailable',
      });
      onVariantsChange((prev) =>
        prev.map((v) => (v.variantId === variant.variantId ? res.variant : v))
      );
      onInventoryMutated();
      showToast(
        `${variant.shortName} (${variant.packSize}) marked ${
          nextAvail ? 'Available' : 'Unavailable'
        }`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to toggle availability.');
    } finally {
      setBusyVariantId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* A. STOCK OVERVIEW SUMMARY CARDS */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => {
            setSubTab('stock');
            setFilter('All');
          }}
          className={`text-left bg-white rounded-2xl border p-4 transition-colors cursor-pointer ${
            subTab === 'stock' && filter === 'All'
              ? 'border-[#3a6b35] ring-1 ring-[#3a6b35]/30'
              : 'border-[#EAE5D9] hover:border-[#3a6b35]'
          }`}
        >
          <div className="flex items-center justify-between text-neutral-500">
            <span className="text-xs font-semibold">Total Variants</span>
            <Layers className="w-4 h-4 text-[#3a6b35]" />
          </div>
          <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] tabular-nums">
            {overviewStats.totalVariants}
          </p>
          <p className="mt-0.5 text-[11px] text-neutral-500">All product pack sizes</p>
        </button>

        <button
          type="button"
          onClick={() => {
            setSubTab('stock');
            setFilter('InStock');
          }}
          className={`text-left bg-white rounded-2xl border p-4 transition-colors cursor-pointer ${
            subTab === 'stock' && filter === 'InStock'
              ? 'border-[#3a6b35] ring-1 ring-[#3a6b35]/30'
              : 'border-[#EAE5D9] hover:border-[#3a6b35]'
          }`}
        >
          <div className="flex items-center justify-between text-neutral-500">
            <span className="text-xs font-semibold">In Stock</span>
            <PackageCheck className="w-4 h-4 text-[#2D5E29]" />
          </div>
          <p className="mt-2 font-display text-2xl font-extrabold text-[#2D5E29] tabular-nums">
            {overviewStats.inStock}
          </p>
          <p className="mt-0.5 text-[11px] text-neutral-500 tabular-nums">
            Above {lowStockThreshold} units
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setSubTab('stock');
            setFilter('LowStock');
          }}
          className={`text-left bg-white rounded-2xl border p-4 transition-colors cursor-pointer ${
            subTab === 'stock' && filter === 'LowStock'
              ? 'border-[#7A4F0B] ring-1 ring-[#7A4F0B]/30'
              : 'border-[#EAE5D9] hover:border-[#7A4F0B]'
          }`}
        >
          <div className="flex items-center justify-between text-neutral-500">
            <span className="text-xs font-semibold">Low Stock</span>
            <AlertTriangle className="w-4 h-4 text-[#B45309]" />
          </div>
          <p className="mt-2 font-display text-2xl font-extrabold text-[#92400E] tabular-nums">
            {overviewStats.lowStock}
          </p>
          <p className="mt-0.5 text-[11px] text-neutral-500 tabular-nums">
            1 to {lowStockThreshold} units left
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setSubTab('stock');
            setFilter('OutOfStock');
          }}
          className={`text-left bg-white rounded-2xl border p-4 transition-colors cursor-pointer ${
            subTab === 'stock' && filter === 'OutOfStock'
              ? 'border-red-600 ring-1 ring-red-600/30'
              : 'border-[#EAE5D9] hover:border-red-400'
          }`}
        >
          <div className="flex items-center justify-between text-neutral-500">
            <span className="text-xs font-semibold">Out of Stock</span>
            <PackageX className="w-4 h-4 text-red-600" />
          </div>
          <p className="mt-2 font-display text-2xl font-extrabold text-red-700 tabular-nums">
            {overviewStats.outOfStock}
          </p>
          <p className="mt-0.5 text-[11px] text-neutral-500">0 units available</p>
        </button>
      </div>

      {/* Header, Sub-Tabs, Threshold Setting & Filters */}
      <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSubTab('stock')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                subTab === 'stock'
                  ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white'
                  : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Stock &amp; Availability ({groupedProducts.length} products)</span>
            </button>

            <button
              type="button"
              onClick={() => setSubTab('history')}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                subTab === 'history'
                  ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white'
                  : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span>Stock History ({stockHistory.length})</span>
            </button>
          </div>

          {/* Low Stock Threshold Inline Editor */}
          <form
            onSubmit={(e) => void handleSaveThreshold(e)}
            className="flex items-center gap-2 text-xs"
          >
            <label htmlFor="inv-low-stock-limit" className="font-semibold text-neutral-600">
              Low Stock Limit:
            </label>
            <input
              id="inv-low-stock-limit"
              type="number"
              min="1"
              max="1000"
              value={thresholdInput}
              onChange={(e) => setThresholdInput(e.target.value)}
              className="w-16 px-2.5 py-1.5 bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums font-semibold text-[#1D3F1E] focus:outline-none focus:border-[#3a6b35]"
            />
            <button
              type="submit"
              disabled={savingThreshold}
              className="px-3 py-1.5 rounded-lg bg-[#FBF9F4] hover:bg-[#e8f0e6] border border-[#EAE5D9] font-semibold text-[#1D3F1E] cursor-pointer disabled:opacity-60"
            >
              {savingThreshold ? 'Saving...' : 'Save Limit'}
            </button>
          </form>
        </div>

        {subTab === 'stock' && (
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-3 border-t border-[#EAE6DC]">
            {/* D. Stock Filter Tabs */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'All', label: `All Inventory (${overviewStats.totalVariants})` },
                  { id: 'InStock', label: `In Stock (${overviewStats.inStock})` },
                  { id: 'LowStock', label: `Low Stock (${overviewStats.lowStock})` },
                  { id: 'OutOfStock', label: `Out of Stock (${overviewStats.outOfStock})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                    filter === tab.id
                      ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white'
                      : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <select
                aria-label="Filter inventory by category"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
              >
                <option value="All">All Categories</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>

              <div className="relative flex-1 sm:w-56">
                <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search product, flavour, pack..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* =================================================================== */}
      {/* VIEW 1: PRODUCT-WISE INVENTORY (INDEPENDENT PACK SIZES)             */}
      {/* =================================================================== */}
      {subTab === 'stock' && (
        <>
          {groupedProducts.length === 0 ? (
            <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center text-sm text-neutral-600">
              No matching inventory variants found.
            </div>
          ) : (
            <div className="space-y-4">
              {groupedProducts.map((group) => (
                <article
                  key={group.productId}
                  className="bg-white rounded-2xl border border-[#EAE5D9] overflow-hidden"
                >
                  {/* Parent Product Header */}
                  <div className="px-4 py-3.5 bg-[#FBF9F4]/80 border-b border-[#EAE5D9] flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-xl bg-white border border-[#EAE5D9] p-1 shrink-0">
                        <ProductImage
                          src={resolveCatalogImage(group.image, group.productId)}
                          alt={group.productName}
                          className="w-full h-full object-contain mix-blend-multiply"
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-display text-sm sm:text-base font-bold text-[#1D3F1E] truncate">
                            {group.productName}
                          </h3>
                          {!group.productIsActive && (
                            <span className="px-2 py-0.5 rounded-md bg-neutral-200 text-neutral-700 text-[10px] font-bold">
                              Product Inactive
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-neutral-500">
                          {group.category}
                          {group.subcategory ? ` › ${group.subcategory}` : ''} ·{' '}
                          {group.variants.length}{' '}
                          {group.variants.length === 1 ? 'pack size' : 'pack sizes'}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Independent Pack Size Rows */}
                  <div className="divide-y divide-[#EAE6DC]">
                    {group.variants.map((variant) => {
                      const draft = getDraft(variant);
                      const isBusy = busyVariantId === variant.variantId;
                      const isOos = variant.stockCount <= 0;
                      const isLow = !isOos && variant.stockCount <= lowStockThreshold;

                      return (
                        <div
                          key={variant.variantId}
                          className="p-4 space-y-3"
                        >
                          {/* Row Top: Pack Size, Stock Status, Price & Availability Toggle */}
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex flex-wrap items-center gap-2.5">
                              <span className="px-2.5 py-1 rounded-lg bg-[#1D3F1E] text-white text-xs font-bold tabular-nums">
                                {variant.packSize}
                              </span>

                              <span
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold tabular-nums border ${
                                  isOos
                                    ? 'bg-red-50 text-red-700 border-red-200'
                                    : isLow
                                      ? 'bg-[#FDF5E4] text-[#92400E] border-[#EED9AF]'
                                      : 'bg-[#E3F2DF] text-[#1D3F1E] border-[#BADBB2]'
                                }`}
                              >
                                {isOos
                                  ? 'Out of Stock · 0 packs'
                                  : isLow
                                    ? `Low Stock · ${variant.stockCount} packs`
                                    : `In Stock · ${variant.stockCount} packs`}
                              </span>

                              <span className="text-xs text-neutral-500 tabular-nums">
                                ₹{variant.priceRupees} (MRP ₹{variant.mrpRupees})
                              </span>
                            </div>

                            {/* Independent Variant Availability Toggle (Never Modifies Stock) */}
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleToggleAvailability(variant)}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                                  variant.isAvailable
                                    ? 'bg-[#E3F2DF] border-[#BADBB2] text-[#1D3F1E] hover:bg-[#d5ebd0]'
                                    : 'bg-neutral-100 border-neutral-300 text-neutral-700 hover:bg-neutral-200'
                                }`}
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>
                                  {variant.isAvailable ? 'Available' : 'Unavailable'}
                                </span>
                              </button>
                            </div>
                          </div>

                          {/* Row Bottom: Stock Actions + Quick Add */}
                          <div className="flex flex-wrap items-end justify-between gap-3">
                            {/* Add / Remove / Update Stock Controls */}
                            <div className="flex flex-wrap items-end gap-2 flex-1 min-w-[260px]">
                              <div>
                                <label className="block text-[10px] font-semibold text-neutral-500 mb-1">
                                  Action
                                </label>
                                <div className="inline-flex rounded-lg border border-[#EAE5D9] bg-[#FBF9F4] p-0.5">
                                  {(
                                    [
                                      { id: 'add', label: '+ Add' },
                                      { id: 'remove', label: '- Remove' },
                                      { id: 'set', label: 'Set Qty' },
                                    ] as const
                                  ).map((actionBtn) => (
                                    <button
                                      key={actionBtn.id}
                                      type="button"
                                      onClick={() =>
                                        setDraft(
                                          variant.variantId,
                                          {
                                            mode: actionBtn.id,
                                            amount:
                                              actionBtn.id === 'set'
                                                ? String(variant.stockCount)
                                                : '',
                                          },
                                          variant
                                        )
                                      }
                                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer transition-colors ${
                                        draft.mode === actionBtn.id
                                          ? 'bg-[#1D3F1E] text-white'
                                          : 'text-neutral-700 hover:text-[#1D3F1E]'
                                      }`}
                                    >
                                      {actionBtn.label}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="w-24">
                                <label className="block text-[10px] font-semibold text-neutral-500 mb-1">
                                  {draft.mode === 'set' ? 'New Stock' : 'Quantity'}
                                </label>
                                <input
                                  type="number"
                                  min={draft.mode === 'set' ? 0 : 1}
                                  value={draft.amount}
                                  onChange={(e) =>
                                    setDraft(
                                      variant.variantId,
                                      { amount: e.target.value },
                                      variant
                                    )
                                  }
                                  placeholder={draft.mode === 'set' ? String(variant.stockCount) : '10'}
                                  className="w-full px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                                />
                              </div>

                              <div className="flex-1 min-w-[140px] max-w-xs">
                                <label className="block text-[10px] font-semibold text-neutral-500 mb-1">
                                  Reason (Optional)
                                </label>
                                <input
                                  type="text"
                                  value={draft.reason}
                                  onChange={(e) =>
                                    setDraft(
                                      variant.variantId,
                                      { reason: e.target.value },
                                      variant
                                    )
                                  }
                                  placeholder="New batch / stock count"
                                  className="w-full px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                                />
                              </div>

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleApplyStockChange(variant)}
                                className="px-3.5 py-1.5 rounded-lg bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                              >
                                {isBusy ? 'Saving...' : 'Update'}
                              </button>
                            </div>

                            {/* G. Quick Add Stock Buttons (especially highlighted on Low/Out of Stock) */}
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] font-semibold text-neutral-500 mr-0.5">
                                Quick Add:
                              </span>
                              {[10, 25, 50].map((qty) => (
                                <button
                                  key={qty}
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleQuickAddStock(variant, qty)}
                                  className={`inline-flex items-center gap-0.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-bold tabular-nums cursor-pointer disabled:opacity-60 ${
                                    isOos || isLow
                                      ? 'bg-[#e8f0e6] border-[#3a6b35] text-[#1D3F1E] hover:bg-[#d7e8d3]'
                                      : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
                                  }`}
                                >
                                  <Plus className="w-3 h-3" />
                                  <span>{qty}</span>
                                </button>
                              ))}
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
      {/* H. STOCK HISTORY LEDGER                                             */}
      {/* =================================================================== */}
      {subTab === 'history' && (
        <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-base font-bold text-[#1D3F1E]">
                Stock Change History
              </h3>
              <p className="text-xs text-neutral-500">
                Complete audit log of stock additions, removals, updates, and order deductions/restorations.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <select
                aria-label="Filter stock history by action"
                value={historyActionFilter}
                onChange={(e) =>
                  setHistoryActionFilter(e.target.value as 'All' | StockHistoryActionType)
                }
                className="px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
              >
                <option value="All">All Actions</option>
                <option value="add">Stock Added</option>
                <option value="remove">Stock Removed</option>
                <option value="set">Exact Quantity Set</option>
                <option value="order_deducted">Order Deducted</option>
                <option value="order_restored">Order Restored</option>
              </select>

              <div className="relative flex-1 sm:w-56">
                <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Search product, pack, order ID..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                />
              </div>
            </div>
          </div>

          {filteredHistory.length === 0 ? (
            <p className="text-xs text-neutral-600 py-8 text-center">
              No stock history records match this filter yet.
            </p>
          ) : (
            <div className="overflow-x-auto border border-[#EAE5D9] rounded-xl">
              <table className="w-full text-xs">
                <thead className="bg-[#FBF9F4] text-left text-neutral-600 border-b border-[#EAE5D9]">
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
                <tbody className="divide-y divide-[#EAE6DC]">
                  {filteredHistory.map((item) => {
                    const isPositive = item.changeAmount > 0;
                    const isNegative = item.changeAmount < 0;
                    return (
                      <tr key={item.id} className="hover:bg-[#FBF9F4]/60">
                        <td className="px-3 py-2.5">
                          <p className="font-semibold text-[#1D3F1E]">{item.productName}</p>
                          {item.subcategory && (
                            <p className="text-[11px] text-neutral-500">{item.subcategory}</p>
                          )}
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="px-2 py-0.5 rounded bg-[#F6F3EA] text-[#1D3F1E] font-bold tabular-nums">
                            {item.packSize}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-neutral-600">
                          {item.previousStock}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums font-bold">
                          <span
                            className={`inline-flex items-center gap-0.5 ${
                              isPositive
                                ? 'text-[#2D5E29]'
                                : isNegative
                                  ? 'text-red-700'
                                  : 'text-neutral-500'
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
                        <td className="px-3 py-2.5 text-right tabular-nums font-bold text-[#1D3F1E]">
                          {item.newStock}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-700 text-[10px] font-semibold">
                              {formatHistoryActionLabel(item.actionType)}
                            </span>
                            <span className="text-neutral-700">{item.reason}</span>
                            {item.orderId && (
                              <span className="text-[11px] font-mono text-neutral-500">
                                #{item.orderId}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-neutral-500 whitespace-nowrap tabular-nums">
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
