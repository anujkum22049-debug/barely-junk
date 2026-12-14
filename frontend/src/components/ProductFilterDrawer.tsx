import React, { startTransition, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { PackSize } from '../types';
import { EASE_OUT_EXPO } from './MotionPrimitives';

interface ProductFilterDrawerProps {
  open: boolean;
  onClose: () => void;
  categories: string[];
  packSizeOptions: PackSize[];
  selectedCategory: string;
  selectedPackSizes: PackSize[];
  onApply: (filters: {
    category: string;
    packSizes: PackSize[];
  }) => void;
  onClearAll: () => void;
}

export const ProductFilterDrawer: React.FC<ProductFilterDrawerProps> = ({
  open,
  onClose,
  categories,
  packSizeOptions,
  selectedCategory,
  selectedPackSizes,
  onApply,
  onClearAll,
}) => {
  const [draftCategory, setDraftCategory] = useState<string>(selectedCategory);
  const [draftPackSizes, setDraftPackSizes] = useState<PackSize[]>(selectedPackSizes);

  useEffect(() => {
    if (!open) return;
    setDraftCategory(selectedCategory);
    setDraftPackSizes(selectedPackSizes);
  }, [open, selectedCategory, selectedPackSizes]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const toggleDraftPackSize = (size: PackSize) => {
    setDraftPackSizes((prev) =>
      prev.includes(size) ? prev.filter((item) => item !== size) : [...prev, size]
    );
  };

  const handleApply = () => {
    const nextCategory = draftCategory;
    const nextPackSizes = draftPackSizes;
    onClose();
    startTransition(() => {
      onApply({
        category: nextCategory,
        packSizes: nextPackSizes,
      });
    });
  };

  const handleClear = () => {
    setDraftCategory('All');
    setDraftPackSizes([]);
    onClose();
    startTransition(() => {
      onClearAll();
    });
  };

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end md:items-stretch md:justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="Filter snacks"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: 'linear' }}
            className="fixed inset-0 bg-black/45"
            onClick={onClose}
          />

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            className="relative z-10 w-full md:max-w-sm bg-white rounded-t-3xl md:rounded-none md:rounded-l-2xl max-h-[85vh] md:max-h-none md:h-full flex flex-col shadow-2xl will-change-transform"
          >
        {/* Mobile Drag Handle */}
        <div className="md:hidden pt-3 pb-1 flex justify-center shrink-0">
          <span className="w-10 h-1 rounded-full bg-neutral-300" />
        </div>

        <div className="px-5 py-3.5 md:py-4 border-b border-[#EAE5D9] flex items-center justify-between shrink-0">
          <h2 className="font-display text-lg font-bold text-[#1D3F1E]">
            Filters
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-900 hover:bg-[#F6F3EA] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-5 divide-y divide-[#EAE6DC]">
          {/* Categories (Dynamic) */}
          <div className="pb-5">
            <h3 className="font-display text-xs font-bold uppercase tracking-wider text-neutral-500 mb-3">
              Categories
            </h3>
            <div className="space-y-2.5">
              {['All', ...categories].map((categoryName) => (
                <label
                  key={categoryName}
                  className="flex items-center gap-2.5 text-sm text-neutral-700 cursor-pointer"
                >
                  <input
                    type="radio"
                    name="drawer-category"
                    checked={draftCategory === categoryName}
                    onChange={() => setDraftCategory(categoryName)}
                    className="accent-[#3a6b35] w-4 h-4 cursor-pointer"
                  />
                  <span
                    className={
                      draftCategory === categoryName
                        ? 'font-semibold text-neutral-950'
                        : ''
                    }
                  >
                    {categoryName}
                  </span>
                </label>
              ))}
            </div>
          </div>

          {/* Pack Size (Dynamic) */}
          {packSizeOptions.length > 0 && (
            <div className="pt-5">
              <h3 className="font-display text-xs font-bold uppercase tracking-wider text-neutral-500 mb-3">
                Pack Size
              </h3>
              <div className="grid grid-cols-3 gap-2">
                {packSizeOptions.map((size) => {
                  const active = draftPackSizes.includes(size);
                  return (
                    <button
                      key={size}
                      type="button"
                      onClick={() => toggleDraftPackSize(size)}
                      className={`py-2 px-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer tabular-nums ${
                        active
                          ? 'bg-[#3a6b35] border-[#3a6b35] text-white'
                          : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#CBB891]'
                      }`}
                    >
                      {size}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-[#EAE5D9] bg-[#FBF9F4] flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={handleClear}
            className="flex-1 py-2.5 px-4 rounded-xl border border-[#EAE5D9] bg-white hover:bg-[#F6F3EA] text-sm font-semibold text-neutral-800 transition-colors cursor-pointer"
          >
            Clear All
          </button>
          <button
            type="button"
            onClick={handleApply}
            className="flex-1 py-2.5 px-4 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            Apply Filters
          </button>
        </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
