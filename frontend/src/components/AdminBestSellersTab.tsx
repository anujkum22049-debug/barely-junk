import React, { useCallback, useState } from 'react';
import { Image as ImageIcon, Loader2 } from 'lucide-react';
import { ApiError } from '../services/apiClient';
import { updateAdminProduct, uploadAdminMedia } from '../services/adminService';
import type { Product } from '../types';
import { hydrateBackendProduct } from '../utils/catalog';
import { ProductImage } from './ProductImage';
import { ProductLineImageEditorModal } from './ProductLineImageEditorModal';

interface AdminBestSellersTabProps {
  products: Product[];
  onProductsChange: React.Dispatch<React.SetStateAction<Product[]>>;
  onCatalogMutated: () => void;
  onReauthRequired: (err: unknown) => boolean;
  showToast: (message: string) => void;
}

export const AdminBestSellersTab: React.FC<AdminBestSellersTabProps> = ({
  products,
  onProductsChange,
  onCatalogMutated,
  onReauthRequired,
  showToast,
}) => {
  const [busyProductId, setBusyProductId] = useState<string | null>(null);
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [savingLineImage, setSavingLineImage] = useState(false);

  const editingProduct = editingProductId
    ? products.find((p) => p.id === editingProductId) ?? null
    : null;

  const handleToggleBestSeller = useCallback(
    async (product: Product, nextValue: boolean) => {
      if (busyProductId === product.id || product.isBestSeller === nextValue) {
        return;
      }

      const previousValue = product.isBestSeller;
      setBusyProductId(product.id);
      onProductsChange((prev) =>
        prev.map((item) =>
          item.id === product.id ? { ...item, isBestSeller: nextValue } : item
        )
      );

      try {
        const res = await updateAdminProduct(product.id, { isBestSeller: nextValue });
        const hydrated = hydrateBackendProduct(res.product);
        onProductsChange((prev) =>
          prev.map((item) => (item.id === product.id ? hydrated : item))
        );
        onCatalogMutated();
        showToast(
          nextValue
            ? `${product.shortName || product.name} marked as Best Seller`
            : `${product.shortName || product.name} removed from Best Sellers`
        );
      } catch (err) {
        onProductsChange((prev) =>
          prev.map((item) =>
            item.id === product.id ? { ...item, isBestSeller: previousValue } : item
          )
        );
        if (!onReauthRequired(err)) {
          showToast(
            err instanceof ApiError || err instanceof Error
              ? err.message
              : 'Unable to update Best Seller status.'
          );
        }
      } finally {
        setBusyProductId(null);
      }
    },
    [busyProductId, onProductsChange, onCatalogMutated, onReauthRequired, showToast]
  );

  const handleSaveProductLineImage = useCallback(
    async (payload: { mimeType: 'image/webp' | 'image/jpeg'; dataBase64: string }) => {
      if (!editingProduct) return;
      setSavingLineImage(true);
      try {
        const uploaded = await uploadAdminMedia(payload);
        const res = await updateAdminProduct(editingProduct.id, {
          productLineImage: uploaded.url,
        });
        const hydrated = hydrateBackendProduct(res.product);
        onProductsChange((prev) =>
          prev.map((item) => (item.id === editingProduct.id ? hydrated : item))
        );
        onCatalogMutated();
        setEditingProductId(null);
        showToast(`Updated Product Line image for ${editingProduct.shortName || editingProduct.name}`);
      } catch (err) {
        if (onReauthRequired(err)) return;
        throw err;
      } finally {
        setSavingLineImage(false);
      }
    },
    [editingProduct, onProductsChange, onCatalogMutated, onReauthRequired, showToast]
  );

  const handleRemoveProductLineImage = useCallback(async () => {
    if (!editingProduct) return;
    setSavingLineImage(true);
    try {
      const res = await updateAdminProduct(editingProduct.id, {
        productLineImage: null,
      });
      const hydrated = hydrateBackendProduct(res.product);
      onProductsChange((prev) =>
        prev.map((item) => (item.id === editingProduct.id ? hydrated : item))
      );
      onCatalogMutated();
      setEditingProductId(null);
      showToast(
        `Reset ${editingProduct.shortName || editingProduct.name} to use its original product image`
      );
    } catch (err) {
      if (!onReauthRequired(err)) {
        showToast(
          err instanceof ApiError || err instanceof Error
            ? err.message
            : 'Unable to reset Product Line image.'
        );
      }
    } finally {
      setSavingLineImage(false);
    }
  }, [editingProduct, onProductsChange, onCatalogMutated, onReauthRequired, showToast]);

  return (
    <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden">
      <div className="px-5 py-4 border-b border-[#EAE6DC] dark:border-[#353A41]">
        <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">Best Sellers</h2>
        <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] mt-1">
          Choose which products appear in the homepage moving product line and carry the Best Seller badge.
        </p>
      </div>

      {products.length === 0 ? (
        <div className="p-8 text-center text-sm text-neutral-500 dark:text-[#9AA3AD]">
          No products found in the catalog.
        </div>
      ) : (
        <div className="divide-y divide-[#EAE6DC] dark:divide-[#353A41]">
          {products.map((product) => {
            const isBusy = busyProductId === product.id;
            const hasCustomLineImage = Boolean(product.productLineImage?.trim());

            return (
              <div
                key={product.id}
                className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center gap-3.5 sm:gap-4"
              >
                {/* Product thumbnail + name + unboxed category/subcategory */}
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  <div className="w-12 h-12 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] overflow-hidden shrink-0 flex items-center justify-center">
                    <ProductImage
                      src={product.image}
                      alt={product.name}
                      width={48}
                      height={48}
                      className="w-full h-full object-contain"
                    />
                  </div>
                  <div className="min-w-0">
                    <p className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
                      {product.name}
                    </p>
                    <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] truncate mt-0.5">
                      <span>{product.category}</span>
                      {product.subcategory?.trim() && (
                        <>
                          <span aria-hidden="true"> / </span>
                          <span>{product.subcategory.trim()}</span>
                        </>
                      )}
                      {hasCustomLineImage && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span className="text-[#3a6b35] dark:text-[#8FE09F] font-medium">Custom line image</span>
                        </>
                      )}
                      {product.isActive === false && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span className="text-neutral-500 dark:text-[#9AA3AD]">Inactive</span>
                        </>
                      )}
                    </p>
                  </div>
                </div>

                {/* Simple Yes/No Best Seller control + Edit Product Line Image */}
                <div className="flex items-center justify-between sm:justify-end gap-2.5 shrink-0">
                  <div
                    role="group"
                    aria-label={`Best Seller status for ${product.name}`}
                    className="inline-flex items-center p-1 rounded-xl bg-[#F4F2EC] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41]"
                  >
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-pressed={product.isBestSeller}
                      onClick={() => void handleToggleBestSeller(product, true)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 min-w-[46px] ${
                        product.isBestSeller
                          ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white shadow-xs'
                          : 'text-neutral-600 dark:text-[#B8C0C8] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4]'
                      }`}
                    >
                      Yes
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-pressed={!product.isBestSeller}
                      onClick={() => void handleToggleBestSeller(product, false)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 min-w-[46px] ${
                        !product.isBestSeller
                          ? 'bg-white dark:bg-[#262A2F] text-[#1D3F1E] dark:text-[#F4F6F4] shadow-xs'
                          : 'text-neutral-600 dark:text-[#B8C0C8] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4]'
                      }`}
                    >
                      No
                    </button>
                  </div>

                  {isBusy && <Loader2 className="w-4 h-4 animate-spin text-[#1D3F1E] dark:text-[#F4F6F4] shrink-0" />}

                  <button
                    type="button"
                    onClick={() => setEditingProductId(product.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#EFECE2] dark:hover:bg-[#31363D] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <ImageIcon className="w-3.5 h-3.5 text-[#3a6b35] dark:text-[#8FE09F] shrink-0" />
                    <span>Edit Product Line Image</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ProductLineImageEditorModal
        open={Boolean(editingProduct)}
        product={editingProduct}
        saving={savingLineImage}
        onCancel={() => {
          if (!savingLineImage) setEditingProductId(null);
        }}
        onSaveUpload={handleSaveProductLineImage}
        onRemoveSpecialImage={handleRemoveProductLineImage}
      />
    </div>
  );
};
