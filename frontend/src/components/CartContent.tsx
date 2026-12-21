import React from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Info,
  Minus,
  Plus,
  Receipt,
  Share2,
  ShoppingBag,
  Truck,
} from 'lucide-react';
import { ProductImage } from './ProductImage';
import { useStore } from '../context/StoreContext';
import { getPackPricing, resolveProductById } from '../utils/catalog';

interface CartContentProps {
  mode: 'drawer' | 'page';
  onClose?: () => void;
}

export const CartContent: React.FC<CartContentProps> = ({ mode, onClose }) => {
  const {
    products,
    storeSettings,
    cart,
    subtotal,
    tax,
    deliveryFee,
    handlingFee,
    total,
    isAuthenticated,
    updateQuantity,
    navigate,
    startLoginFromCart,
    showToast,
  } = useStore();

  const resolveProduct = (productId: string) =>
    resolveProductById(products, productId);

  const handleBack = () => {
    if (mode === 'drawer' && onClose) {
      onClose();
      return;
    }
    navigate('shop', { category: 'All', search: '' });
  };

  const handleShareCart = () => {
    if (cart.length === 0) return;
    const summaryLines = cart.map((item) => {
      const p = resolveProduct(item.productId);
      return `• ${p.shortName} (${item.packSize}) × ${item.quantity}`;
    });
    const text = `My ${storeSettings.storeName} Cart:\n${summaryLines.join('\n')}\nGrand Total: ₹${total}`;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    showToast('Cart summary copied to share');
  };

  const handleProceed = () => {
    if (onClose) onClose();
    if (!isAuthenticated) {
      startLoginFromCart();
      return;
    }
    navigate('checkout');
  };

  return (
    <div className="flex flex-col h-full bg-[#FBF9F4] dark:bg-[#1B1E21]">
      {/* Top Bar */}
      <div className="bg-white dark:bg-[#1F2327] border-b border-[#EAE5D9] dark:border-[#353A41] px-4 sm:px-5 h-14 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleBack}
            aria-label={mode === 'drawer' ? 'Close cart' : 'Back to shop'}
            className="p-1.5 -ml-1.5 rounded-lg text-neutral-800 dark:text-[#F4F6F4] hover:bg-[#F6F3EA] dark:hover:bg-[#243329] cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <h2 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
            My Cart
          </h2>
        </div>

        <div className="flex items-center gap-2">
          {mode === 'drawer' && cart.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (onClose) onClose();
                navigate('cart');
              }}
              className="text-xs font-semibold text-neutral-600 dark:text-[#B8C0C8] hover:text-neutral-950 dark:hover:text-[#F4F6F4] px-2 py-1 cursor-pointer"
            >
              Full view
            </button>
          )}
          {cart.length > 0 && (
            <button
              type="button"
              onClick={handleShareCart}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:bg-[#e8f0e6] dark:hover:bg-[#343B43] transition-colors cursor-pointer"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Share</span>
            </button>
          )}
        </div>
      </div>

      {/* Empty State */}
      {cart.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <div className="w-16 h-16 rounded-2xl bg-[#e8f0e6] dark:bg-[#2F343B] text-[#3a6b35] dark:text-[#8FE09F] flex items-center justify-center mb-4">
            <ShoppingBag className="w-8 h-8" />
          </div>
          <h3 className="font-display text-xl font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
            Your cart is empty
          </h3>
          <p className="mt-1.5 text-sm text-neutral-600 dark:text-[#B8C0C8] max-w-xs">
            Add roasted makhana chips, namkeen, or potato crisps to get started.
          </p>
          <button
            type="button"
            onClick={() => {
              if (onClose) onClose();
              navigate('shop', { category: 'All', search: '' });
            }}
            className="mt-5 px-6 py-3 rounded-xl bg-[#3a6b35] dark:bg-[#2E8B57] hover:bg-[#2c5228] dark:hover:bg-[#369D63] text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            Browse Snacks
          </button>
        </div>
      ) : (
        <>
          {/* Scrollable Cards */}
          <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 sm:p-4 space-y-3">
            {/* Cart Items Card */}
            <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden">
              <div className="divide-y divide-[#EAE6DC]/70 dark:divide-[#3A414A]">
                {cart.map((item) => {
                  const product = resolveProduct(item.productId);
                  const unitPrice = getPackPricing(product, item.packSize)?.price ?? 0;
                  const lineTotal = unitPrice * item.quantity;

                  return (
                    <div
                      key={`${item.productId}-${item.packSize}`}
                      className="px-4 py-3.5 flex items-center gap-3"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (onClose) onClose();
                          navigate('product', { productId: product.id });
                        }}
                        className="w-14 h-14 rounded-xl bg-[#FBF9F4] dark:bg-white border border-[#EAE5D9] dark:border-[#454C56] p-1 shrink-0 cursor-pointer"
                      >
                        <ProductImage
                          src={product.image}
                          alt={product.name}
                          className="w-full h-full object-contain mix-blend-multiply dark:mix-blend-normal"
                        />
                      </button>

                      <div className="flex-1 min-w-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (onClose) onClose();
                            navigate('product', { productId: product.id });
                          }}
                          className="text-left font-display text-xs sm:text-sm font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] hover:text-[#3a6b35] dark:hover:text-[#8FE09F] line-clamp-2 leading-snug cursor-pointer"
                        >
                          {product.name}
                        </button>
                        <p className="text-[11px] text-neutral-500 dark:text-[#B8C0C8] mt-0.5 tabular-nums">
                          {item.packSize}
                        </p>
                        <p className="mt-1 font-display text-sm font-bold text-[#1D3F1E] dark:text-[#8FE09F] tabular-nums">
                          ₹{lineTotal}
                        </p>
                      </div>

                      {/* Green Stepper Pill */}
                      <div className="inline-flex items-center rounded-lg bg-[#3a6b35] dark:bg-[#2E8B57] text-white shrink-0 shadow-xs">
                        <button
                          type="button"
                          aria-label={`Decrease quantity of ${product.shortName}`}
                          onClick={() =>
                            updateQuantity(item.productId, item.packSize, item.quantity - 1)
                          }
                          className="px-3 py-2 sm:px-2.5 sm:py-1.5 hover:bg-[#2c5228] dark:hover:bg-[#369D63] rounded-l-lg transition-colors cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-6 text-center text-xs font-bold tabular-nums">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label={`Increase quantity of ${product.shortName}`}
                          onClick={() =>
                            updateQuantity(item.productId, item.packSize, item.quantity + 1)
                          }
                          className="px-3 py-2 sm:px-2.5 sm:py-1.5 hover:bg-[#2c5228] dark:hover:bg-[#369D63] rounded-r-lg transition-colors cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Bill Details Card */}
            <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 space-y-2.5">
              <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Bill details
              </h3>

              <div className="flex items-center justify-between text-xs sm:text-sm text-neutral-700 dark:text-[#CCD3DA]">
                <span className="inline-flex items-center gap-2">
                  <Receipt className="w-3.5 h-3.5 text-neutral-500 dark:text-[#9AA3AD]" />
                  <span>Items total</span>
                </span>
                <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                  ₹{subtotal}
                </span>
              </div>

              <div className="flex items-center justify-between text-xs sm:text-sm text-neutral-700 dark:text-[#CCD3DA]">
                <span className="inline-flex items-center gap-2">
                  <Truck className="w-3.5 h-3.5 text-neutral-500 dark:text-[#9AA3AD]" />
                  <span>Delivery charge</span>
                </span>
                {deliveryFee === 0 ? (
                  <span className="inline-flex items-center gap-1.5 tabular-nums">
                    {storeSettings.deliveryFeeRupees > 0 && (
                      <span className="text-neutral-400 dark:text-[#8E97A1] line-through">
                        ₹{storeSettings.deliveryFeeRupees}
                      </span>
                    )}
                    <span className="font-bold text-[#3a6b35] dark:text-[#6DD184]">FREE</span>
                  </span>
                ) : (
                  <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                    ₹{deliveryFee}
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between text-xs sm:text-sm text-neutral-700 dark:text-[#CCD3DA]">
                <span className="inline-flex items-center gap-2">
                  <Info className="w-3.5 h-3.5 text-neutral-500 dark:text-[#9AA3AD]" />
                  <span>Handling charge</span>
                </span>
                <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                  ₹{handlingFee}
                </span>
              </div>

              {storeSettings.gstEnabled && (storeSettings.gstRatePercent ?? 0) > 0 && (
                <div className="flex items-center justify-between text-xs sm:text-sm text-neutral-700 dark:text-[#CCD3DA]">
                  <span>
                    GST ({storeSettings.gstRatePercent}%
                    {storeSettings.pricesIncludeGst !== false ? ' incl.' : ''})
                  </span>
                  <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                    ₹{tax}
                  </span>
                </div>
              )}

              {deliveryFee > 0 && storeSettings.freeDeliveryThresholdRupees > subtotal && (
                <p className="text-[11px] text-[#3a6b35] dark:text-[#8FE09F] font-medium pt-0.5 tabular-nums">
                  Add ₹{Math.ceil(storeSettings.freeDeliveryThresholdRupees - subtotal)} more for FREE delivery
                </p>
              )}

              {storeSettings.minOrderValueRupees > 0 &&
                subtotal < storeSettings.minOrderValueRupees && (
                  <p className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 rounded-lg px-2.5 py-1.5 font-medium tabular-nums">
                    Minimum order value is ₹{storeSettings.minOrderValueRupees}. Add ₹
                    {Math.ceil(storeSettings.minOrderValueRupees - subtotal)} more to checkout.
                  </p>
                )}

              {!storeSettings.isStoreOpen && (
                <p className="text-[11px] text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 rounded-lg px-2.5 py-1.5 font-medium">
                  {storeSettings.closureNotice}
                </p>
              )}

              <div className="pt-2.5 border-t border-[#EAE6DC] dark:border-[#353A41] flex items-center justify-between">
                <span className="font-display text-sm sm:text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                  Grand total
                </span>
                <span className="font-display text-base sm:text-lg font-extrabold text-[#1D3F1E] dark:text-[#8FE09F] tabular-nums">
                  ₹{total}
                </span>
              </div>
            </div>
          </div>

          {/* Sticky Bottom Green Action Bar */}
          <div className="bg-white dark:bg-[#1F2327] border-t border-[#EAE5D9] dark:border-[#353A41] p-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] shrink-0">
            <button
              type="button"
              disabled={
                !storeSettings.isStoreOpen ||
                (storeSettings.minOrderValueRupees > 0 &&
                  subtotal < storeSettings.minOrderValueRupees)
              }
              onClick={handleProceed}
              className="w-full rounded-xl bg-[#3a6b35] dark:bg-[#2E8B57] hover:bg-[#2c5228] dark:hover:bg-[#369D63] disabled:bg-neutral-300 dark:disabled:bg-[#3A414A] disabled:text-neutral-500 dark:disabled:text-[#6F7E71] disabled:cursor-not-allowed text-white px-4 py-3 flex items-center justify-between transition-colors shadow-sm cursor-pointer"
            >
              <div className="text-left leading-tight">
                <span className="block font-display text-base font-extrabold tabular-nums">
                  ₹{total}
                </span>
                <span className="block text-[10px] font-semibold tracking-wider text-white/80 uppercase">
                  Total
                </span>
              </div>

              <span className="inline-flex items-center gap-1 font-display text-sm sm:text-base font-bold">
                <span>
                  {!storeSettings.isStoreOpen
                    ? 'Store Paused'
                    : isAuthenticated
                      ? 'Proceed to Checkout'
                      : 'Login to Proceed'}
                </span>
                <ChevronRight className="w-4 h-4" />
              </span>
            </button>
          </div>
        </>
      )}
    </div>
  );
};
