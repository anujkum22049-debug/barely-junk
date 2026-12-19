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
    <div className="flex flex-col h-full bg-[#FBF9F4]">
      {/* Top Bar */}
      <div className="bg-white border-b border-[#EAE5D9] px-4 sm:px-5 h-14 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleBack}
            aria-label={mode === 'drawer' ? 'Close cart' : 'Back to shop'}
            className="p-1.5 -ml-1.5 rounded-lg text-neutral-800 hover:bg-[#F6F3EA] cursor-pointer"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <h2 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E]">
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
              className="text-xs font-semibold text-neutral-600 hover:text-neutral-950 px-2 py-1 cursor-pointer"
            >
              Full view
            </button>
          )}
          {cart.length > 0 && (
            <button
              type="button"
              onClick={handleShareCart}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold text-[#3a6b35] hover:bg-[#e8f0e6] transition-colors cursor-pointer"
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
          <div className="w-16 h-16 rounded-2xl bg-[#e8f0e6] text-[#3a6b35] flex items-center justify-center mb-4">
            <ShoppingBag className="w-8 h-8" />
          </div>
          <h3 className="font-display text-xl font-bold text-[#1D3F1E]">
            Your cart is empty
          </h3>
          <p className="mt-1.5 text-sm text-neutral-600 max-w-xs">
            Add roasted makhana chips, namkeen, or potato crisps to get started.
          </p>
          <button
            type="button"
            onClick={() => {
              if (onClose) onClose();
              navigate('shop', { category: 'All', search: '' });
            }}
            className="mt-5 px-6 py-3 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            Browse Snacks
          </button>
        </div>
      ) : (
        <>
          {/* Scrollable Cards */}
          <div className="flex-1 overflow-y-auto overscroll-contain p-3.5 sm:p-4 space-y-3">
            {/* Cart Items Card */}
            <div className="bg-white rounded-2xl border border-[#EAE5D9] overflow-hidden">
              <div className="divide-y divide-[#EAE6DC]/70">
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
                        className="w-14 h-14 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] p-1 shrink-0 cursor-pointer"
                      >
                        <ProductImage
                          src={product.image}
                          alt={product.name}
                          className="w-full h-full object-contain mix-blend-multiply"
                        />
                      </button>

                      <div className="flex-1 min-w-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (onClose) onClose();
                            navigate('product', { productId: product.id });
                          }}
                          className="text-left font-display text-xs sm:text-sm font-semibold text-[#1D3F1E] hover:text-[#3a6b35] line-clamp-2 leading-snug cursor-pointer"
                        >
                          {product.name}
                        </button>
                        <p className="text-[11px] text-neutral-500 mt-0.5 tabular-nums">
                          {item.packSize}
                        </p>
                        <p className="mt-1 font-display text-sm font-bold text-[#1D3F1E] tabular-nums">
                          ₹{lineTotal}
                        </p>
                      </div>

                      {/* Blinkit-style Green Stepper Pill */}
                      <div className="inline-flex items-center rounded-lg bg-[#3a6b35] text-white shrink-0 shadow-xs">
                        <button
                          type="button"
                          aria-label={`Decrease quantity of ${product.shortName}`}
                          onClick={() =>
                            updateQuantity(item.productId, item.packSize, item.quantity - 1)
                          }
                          className="px-3 py-2 sm:px-2.5 sm:py-1.5 hover:bg-[#2c5228] rounded-l-lg transition-colors cursor-pointer"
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
                          className="px-3 py-2 sm:px-2.5 sm:py-1.5 hover:bg-[#2c5228] rounded-r-lg transition-colors cursor-pointer"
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
            <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 space-y-2.5">
              <h3 className="font-display text-sm font-bold text-[#1D3F1E]">
                Bill details
              </h3>

              <div className="flex items-center justify-between text-xs sm:text-sm text-neutral-700">
                <span className="inline-flex items-center gap-2">
                  <Receipt className="w-3.5 h-3.5 text-neutral-500" />
                  <span>Items total</span>
                </span>
                <span className="font-semibold text-neutral-950 tabular-nums">
                  ₹{subtotal}
                </span>
              </div>

              <div className="flex items-center justify-between text-xs sm:text-sm text-neutral-700">
                <span className="inline-flex items-center gap-2">
                  <Truck className="w-3.5 h-3.5 text-neutral-500" />
                  <span>Delivery charge</span>
                </span>
                {deliveryFee === 0 ? (
                  <span className="inline-flex items-center gap-1.5 tabular-nums">
                    {storeSettings.deliveryFeeRupees > 0 && (
                      <span className="text-neutral-400 line-through">
                        ₹{storeSettings.deliveryFeeRupees}
                      </span>
                    )}
                    <span className="font-bold text-[#3a6b35]">FREE</span>
                  </span>
                ) : (
                  <span className="font-semibold text-neutral-950 tabular-nums">
                    ₹{deliveryFee}
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between text-xs sm:text-sm text-neutral-700">
                <span className="inline-flex items-center gap-2">
                  <Info className="w-3.5 h-3.5 text-neutral-500" />
                  <span>Handling charge</span>
                </span>
                <span className="font-semibold text-neutral-950 tabular-nums">
                  ₹{handlingFee}
                </span>
              </div>

              {storeSettings.gstEnabled && (storeSettings.gstRatePercent ?? 0) > 0 && (
                <div className="flex items-center justify-between text-xs sm:text-sm text-neutral-700">
                  <span>
                    GST ({storeSettings.gstRatePercent}%
                    {storeSettings.pricesIncludeGst !== false ? ' incl.' : ''})
                  </span>
                  <span className="font-semibold text-neutral-950 tabular-nums">
                    ₹{tax}
                  </span>
                </div>
              )}

              {deliveryFee > 0 && storeSettings.freeDeliveryThresholdRupees > subtotal && (
                <p className="text-[11px] text-[#3a6b35] font-medium pt-0.5 tabular-nums">
                  Add ₹{Math.ceil(storeSettings.freeDeliveryThresholdRupees - subtotal)} more for FREE delivery
                </p>
              )}

              {storeSettings.minOrderValueRupees > 0 &&
                subtotal < storeSettings.minOrderValueRupees && (
                  <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 font-medium tabular-nums">
                    Minimum order value is ₹{storeSettings.minOrderValueRupees}. Add ₹
                    {Math.ceil(storeSettings.minOrderValueRupees - subtotal)} more to checkout.
                  </p>
                )}

              {!storeSettings.isStoreOpen && (
                <p className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5 font-medium">
                  {storeSettings.closureNotice}
                </p>
              )}

              <div className="pt-2.5 border-t border-[#EAE6DC] flex items-center justify-between">
                <span className="font-display text-sm sm:text-base font-bold text-[#1D3F1E]">
                  Grand total
                </span>
                <span className="font-display text-base sm:text-lg font-extrabold text-[#1D3F1E] tabular-nums">
                  ₹{total}
                </span>
              </div>
            </div>
          </div>

          {/* Sticky Bottom Green Action Bar */}
          <div className="bg-white border-t border-[#EAE5D9] p-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] shrink-0">
            <button
              type="button"
              disabled={
                !storeSettings.isStoreOpen ||
                (storeSettings.minOrderValueRupees > 0 &&
                  subtotal < storeSettings.minOrderValueRupees)
              }
              onClick={handleProceed}
              className="w-full rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] disabled:bg-neutral-300 disabled:cursor-not-allowed text-white px-4 py-3 flex items-center justify-between transition-colors shadow-sm cursor-pointer"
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
