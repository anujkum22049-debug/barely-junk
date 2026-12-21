import React, { startTransition, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { PackSize } from '../types';
import { EASE_OUT_EXPO } from './MotionPrimitives';
import { Button } from './ui/button';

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

  const drawerContent = (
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
            className="fixed inset-0 bg-[#101410]/45 dark:bg-black/70"
            onClick={onClose}
          />

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 20 }}
            transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
            className="relative z-10 w-full md:max-w-sm bg-white dark:bg-[#262A2F] rounded-t-3xl md:rounded-none md:rounded-l-3xl max-h-[85vh] md:max-h-none md:h-full flex flex-col shadow-2xl will-change-transform border-t md:border-t-0 md:border-l border-transparent dark:border-[#353A41]"
          >
            {/* Mobile Drag Handle */}
            <div className="md:hidden pt-3 pb-1 flex justify-center shrink-0">
              <span className="w-10 h-1 rounded-full bg-[#D6E1C8] dark:bg-[#454C56]" />
            </div>

            <div className="px-5 py-3.5 md:py-4 border-b border-[#DCE6CF] dark:border-[#353A41] flex items-center justify-between shrink-0">
              <h2 className="font-display text-lg font-bold text-[#101410] dark:text-[#F4F6F4]">
                Filters
              </h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close filters"
                className="p-2 rounded-full text-[#5E5E61] dark:text-[#B8C0C8] hover:text-[#101410] dark:hover:text-[#F4F6F4] hover:bg-[#ECF2E3] dark:hover:bg-[#343A42] cursor-pointer transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-5 divide-y divide-[#DCE6CF] dark:divide-[#353A41]">
              {/* Categories */}
              <div className="pb-5">
                <h3 className="font-display text-[13px] font-semibold text-[#5E5E61] dark:text-[#B8C0C8] mb-3">
                  Categories
                </h3>
                <div className="space-y-2.5">
                  {['All', ...categories].map((categoryName) => (
                    <label
                      key={categoryName}
                      className="flex items-center gap-2.5 text-sm text-[#5E5E61] dark:text-[#CCD3DA] cursor-pointer hover:text-[#101410] dark:hover:text-[#F4F6F4] transition-colors"
                    >
                      <input
                        type="radio"
                        name="drawer-category"
                        checked={draftCategory === categoryName}
                        onChange={() => setDraftCategory(categoryName)}
                        className="accent-[#08482D] dark:accent-[#56BD72] w-4 h-4 cursor-pointer"
                      />
                      <span
                        className={
                          draftCategory === categoryName
                            ? 'font-semibold text-[#101410] dark:text-[#F4F6F4]'
                            : ''
                        }
                      >
                        {categoryName}
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Pack Size */}
              {packSizeOptions.length > 0 && (
                <div className="pt-5">
                  <h3 className="font-display text-[13px] font-semibold text-[#5E5E61] dark:text-[#B8C0C8] mb-3">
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
                          className={`h-10 px-3 rounded-full text-xs font-display font-semibold border transition-colors cursor-pointer tabular-nums ${
                            active
                              ? 'bg-[#08482D] dark:bg-[#2E8B57] border-[#08482D] dark:border-[#6DD184] text-white'
                              : 'bg-[#F5F8EF] dark:bg-[#2E3339] border-[#D6E1C8] dark:border-[#454C56] text-[#101410] dark:text-[#F4F6F4] hover:border-[#08482D] dark:hover:border-[#6DD184]'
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

            <div className="p-4 pb-[max(1rem,env(safe-area-inset-bottom))] border-t border-[#DCE6CF] dark:border-[#353A41] bg-[#F5F8EF] dark:bg-[#1F2327] flex items-center gap-3 shrink-0">
              <Button
                type="button"
                variant="warmOutline"
                size="pill"
                onClick={handleClear}
                className="flex-1 h-10"
              >
                Clear All
              </Button>
              <Button
                type="button"
                variant="default"
                size="pill"
                onClick={handleApply}
                className="flex-1 h-10 shadow-none"
              >
                Apply Filters
              </Button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );

  if (typeof document === 'undefined') {
    return null;
  }

  return createPortal(drawerContent, document.body);
};
