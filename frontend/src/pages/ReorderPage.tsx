import React from 'react';
import {
  CheckCircle2,
  Clock,
  Package,
  Plus,
  RotateCcw,
  ShoppingBag,
  Truck,
  XCircle,
} from 'lucide-react';
import { ProductImage } from '../components/ProductImage';
import { useStore } from '../context/StoreContext';
import { Order, OrderStatus } from '../types';
import { getOrderStatusMeta } from '../utils/orderStatus';

function getReorderStatusIcon(status: OrderStatus): React.ReactNode {
  switch (status) {
    case 'Completed':
      return <CheckCircle2 className="w-3.5 h-3.5" />;
    case 'Dispatched':
      return <Truck className="w-3.5 h-3.5" />;
    case 'Processing':
      return <Package className="w-3.5 h-3.5" />;
    case 'Cancelled':
      return <XCircle className="w-3.5 h-3.5" />;
    default:
      return <Clock className="w-3.5 h-3.5" />;
  }
}

export const ReorderPage: React.FC = () => {
  const { products, orders, addToCart, openCartDrawer, showToast, navigate } = useStore();

  const isCatalogProductAvailable = (productId: string) =>
    products.some((p) => p.id === productId && p.isActive !== false);

  const handleReorderAll = (order: Order) => {
    const availableItems = order.items.filter((item) =>
      isCatalogProductAvailable(item.productId)
    );
    if (availableItems.length === 0) {
      showToast('These items are no longer available in the store');
      return;
    }
    availableItems.forEach((item) => {
      addToCart(item.productId, item.packSize, item.quantity);
    });
    const skipped = order.items.length - availableItems.length;
    showToast(
      skipped > 0
        ? `Added ${availableItems.length} available item(s) to cart (${skipped} discontinued)`
        : `Added ${availableItems.length} item(s) from #${order.id} to cart`
    );
    openCartDrawer();
  };

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] tracking-tight">
            Reorder
          </h1>
          <p className="text-xs sm:text-sm text-neutral-600 mt-0.5">
            One-click restock of snacks from your previous orders.
          </p>
        </div>

        <button
          type="button"
          onClick={() => navigate('shop', { category: 'All', search: '' })}
          className="text-xs sm:text-sm font-semibold text-[#3a6b35] hover:text-[#1D3F1E] transition-colors cursor-pointer"
        >
          Browse All Snacks
        </button>
      </div>

      {orders.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[#EAE5D9] p-10 text-center">
          <ShoppingBag className="w-10 h-10 text-neutral-400 mx-auto mb-3" />
          <h2 className="font-display text-lg font-bold text-[#1D3F1E]">
            No previous orders yet
          </h2>
          <p className="text-sm text-neutral-600 mt-1 mb-5">
            Once you place an order, your favourite snacks will appear here for quick reordering.
          </p>
          <button
            type="button"
            onClick={() => navigate('shop', { category: 'All', search: '' })}
            className="px-6 py-2.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            Explore Snacks
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const statusMeta = getOrderStatusMeta(order.status);
            return (
              <section
                key={order.id}
                className="bg-white rounded-2xl border border-[#EAE5D9] p-5 sm:p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#EAE6DC]">
                  <div>
                    <div className="flex items-center gap-2.5">
                      <h2 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E] tabular-nums">
                        Order #{order.id}
                      </h2>
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xs font-semibold ${statusMeta.badgeClass}`}
                      >
                        {getReorderStatusIcon(order.status)}
                        <span>{statusMeta.label}</span>
                      </span>
                    </div>
                    <p className="text-xs text-neutral-500 mt-0.5 tabular-nums">
                      Ordered on {order.placedAt} · Total ₹{order.total}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleReorderAll(order)}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Reorder All</span>
                  </button>
                </div>

                <div className="divide-y divide-[#EAE6DC]/70 mt-2">
                  {order.items.map((item, idx) => {
                    const isAvailable = isCatalogProductAvailable(item.productId);
                    return (
                      <div
                        key={`${order.id}-${item.productId}-${idx}`}
                        className="py-3.5 flex items-center justify-between gap-4"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (!isAvailable) {
                              showToast(`${item.name} is no longer available`);
                              return;
                            }
                            navigate('product', { productId: item.productId });
                          }}
                          className="flex-1 flex items-center gap-3.5 text-left min-w-0 group cursor-pointer"
                        >
                          <div className="w-14 h-14 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] p-1.5 shrink-0">
                            <ProductImage
                              src={item.image}
                              alt={item.name}
                              className="w-full h-full object-contain mix-blend-multiply"
                            />
                          </div>
                          <div className="min-w-0">
                            <p className="font-display text-sm font-bold text-[#1D3F1E] group-hover:text-[#3a6b35] truncate">
                              {item.name}
                            </p>
                            <p className="text-xs text-neutral-500 mt-0.5 tabular-nums">
                              {item.packSize} · Prev Qty: {item.quantity} · ₹{item.unitPrice}
                            </p>
                          </div>
                        </button>

                        <button
                          type="button"
                          disabled={!isAvailable}
                          onClick={() => addToCart(item.productId, item.packSize, 1)}
                          className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg border border-[#3a6b35] text-[#2c5228] bg-[#f8fbf7] hover:bg-[#e8f0e6] text-xs font-semibold transition-colors shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:border-neutral-300 disabled:text-neutral-500 disabled:bg-neutral-50"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{isAvailable ? 'Add' : 'Unavailable'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
};
