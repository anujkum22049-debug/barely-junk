import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  FileText,
  MapPin,
  Package,
  Printer,
  ShoppingBag,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import { ProductImage } from '../components/ProductImage';
import { useStore } from '../context/StoreContext';
import { Order, OrderStatus } from '../types';
import {
  getRefundBalanceBreakdown,
  getRefundDisplayStatus,
  paiseToRupees,
  rupeesToPaise,
} from '../services/paymentService';
import { formatFullAddress } from '../utils/address';
import {
  getOrderStatusMeta,
  getOrderStepIndex,
  getPaymentStatusMeta,
  ORDER_PROGRESS_STEPS,
} from '../utils/orderStatus';

type OrderTab = 'All Orders' | 'Completed';

const ORDER_TABS: OrderTab[] = ['All Orders', 'Completed'];

function renderStatusIcon(status: OrderStatus): React.ReactNode {
  switch (status) {
    case 'Completed':
      return <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />;
    case 'Dispatched':
      return <Truck className="w-3.5 h-3.5 shrink-0" />;
    case 'Processing':
      return <Package className="w-3.5 h-3.5 shrink-0" />;
    case 'Cancelled':
      return <XCircle className="w-3.5 h-3.5 shrink-0" />;
    default:
      return <Clock className="w-3.5 h-3.5 shrink-0" />;
  }
}

interface OrderProgressBarProps {
  status: OrderStatus;
  compact?: boolean;
  cancellationReason?: string;
}

const OrderProgressBar: React.FC<OrderProgressBarProps> = ({
  status,
  compact = false,
  cancellationReason,
}) => {
  if (status === 'Cancelled') {
    return (
      <div
        aria-label="Order cancelled"
        className={compact ? 'pt-3 border-t border-[#EAE6DC]/80 dark:border-[#353A41]' : ''}
      >
        <div className="rounded-xl bg-red-50 border border-red-200 dark:bg-red-950/40 dark:border-red-800/60 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-red-800 dark:text-red-300">
          <XCircle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
          <div className="min-w-0">
            <p className="font-semibold text-red-900 dark:text-red-200">Order Cancelled</p>
            {cancellationReason && (
              <p className="text-red-700 dark:text-red-300/90 mt-0.5 break-words">{cancellationReason}</p>
            )}
          </div>
        </div>
      </div>
    );
  }

  const currentIdx = getOrderStepIndex(status);

  return (
    <div
      aria-label={`Order progress: ${status}`}
      className={compact ? 'pt-3 border-t border-[#EAE6DC]/80 dark:border-[#353A41]' : ''}
    >
      <div className="grid grid-cols-4 gap-0 relative">
        {ORDER_PROGRESS_STEPS.map((step, idx) => {
          const isDone = idx <= currentIdx;
          const isCurrent = idx === currentIdx;
          const hasRightConnector = idx < ORDER_PROGRESS_STEPS.length - 1;
          const rightConnectorFilled = idx < currentIdx;

          return (
            <div
              key={step}
              className="relative flex flex-col items-center text-center"
            >
              {/* Connecting line to next step */}
              {hasRightConnector && (
                <div
                  aria-hidden="true"
                  className={`absolute top-[11px] left-1/2 right-[-50%] h-[2px] ${
                    rightConnectorFilled
                      ? 'bg-[#3a6b35] dark:bg-[#56BD72]'
                      : 'bg-[#E2DDD0] dark:bg-[#454C56]'
                  }`}
                />
              )}

              {/* Step Node */}
              <div
                className={`relative z-10 w-6 h-6 rounded-full flex items-center justify-center transition-colors ${
                  isDone
                    ? 'bg-[#3a6b35] dark:bg-[#2E8B57] text-white'
                    : 'bg-white dark:bg-[#262A2F] border-2 border-[#D8D2C3] dark:border-[#5B636E] text-transparent'
                } ${
                  isCurrent && status !== 'Completed'
                    ? 'ring-4 ring-[#E3F2DF] dark:ring-[#223A2C]'
                    : ''
                }`}
              >
                {isDone && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
              </div>

              {/* Step Label */}
              <span
                className={`mt-1.5 text-[10.5px] sm:text-[11px] leading-tight whitespace-nowrap ${
                  isDone
                    ? 'font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]'
                    : 'font-medium text-neutral-400 dark:text-[#8E97A1]'
                }`}
              >
                {step}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const OrdersPage: React.FC = () => {
  const { orders, storeSettings, navigate, cancelCustomerOrder } = useStore();
  const [activeTab, setActiveTab] = useState<OrderTab>('All Orders');
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [showCancelForm, setShowCancelForm] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancellingOrder, setCancellingOrder] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [invoiceOrder, setInvoiceOrder] = useState<Order | null>(null);

  useEffect(() => {
    setShowCancelForm(false);
    setCancelReason('');
    setCancelError('');
  }, [selectedOrder?.id]);

  useEffect(() => {
    if (!invoiceOrder && !selectedOrder) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (invoiceOrder) {
          setInvoiceOrder(null);
        } else {
          setSelectedOrder(null);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [invoiceOrder, selectedOrder]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (invoiceOrder) {
      document.body.classList.add('printing-invoice');
    } else {
      document.body.classList.remove('printing-invoice');
    }
    return () => document.body.classList.remove('printing-invoice');
  }, [invoiceOrder]);

  const completedCount = useMemo(
    () => orders.filter((order) => order.status === 'Completed').length,
    [orders]
  );

  const visibleOrders = useMemo(() => {
    if (activeTab === 'Completed') {
      return orders.filter((order) => order.status === 'Completed');
    }
    return orders;
  }, [orders, activeTab]);

  return (
    <div className="bg-transparent min-h-[calc(100vh-4rem)]">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10">
        {/* Page Header */}
        <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tracking-tight">
              My Orders
            </h1>
            <p className="text-xs sm:text-sm text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
              Track your snack box orders and inspect full order details.
            </p>
          </div>

          <button
            type="button"
            onClick={() => navigate('shop', { category: 'All', search: '' })}
            className="text-xs sm:text-sm font-semibold text-[#3a6b35] hover:text-[#1D3F1E] dark:text-[#8FE09F] dark:hover:text-[#F4F6F4] transition-colors whitespace-nowrap cursor-pointer"
          >
            Shop More Snacks
          </button>
        </div>

        {orders.length === 0 ? (
          /* Clean Empty State when customer has no orders */
          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] px-6 py-14 text-center max-w-lg mx-auto mt-6 transition-colors">
            <div className="w-16 h-16 rounded-2xl bg-[#EEF4EB] text-[#3a6b35] dark:bg-[#223A2C] dark:text-[#8FE09F] flex items-center justify-center mx-auto mb-4">
              <ShoppingBag className="w-8 h-8" />
            </div>
            <h2 className="font-display text-xl sm:text-2xl font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
              No Orders Yet
            </h2>
            <p className="text-sm text-neutral-600 dark:text-[#B8C0C8] mt-2 max-w-sm mx-auto leading-relaxed">
              You haven&apos;t placed any snack orders yet. Explore our roasted makhana,
              namkeen, and chips to get started.
            </p>
            <button
              type="button"
              onClick={() => navigate('shop', { category: 'All', search: '' })}
              className="mt-6 inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              <span>Shop Now</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <>
            {/* Two Filter Tabs: All Orders & Completed */}
            <div
              role="tablist"
              aria-label="Filter orders"
              className="flex items-center gap-2 mb-6 overflow-x-auto pb-0.5"
            >
              {ORDER_TABS.map((tab) => {
                const active = activeTab === tab;
                const count = tab === 'All Orders' ? orders.length : completedCount;
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(tab)}
                    className={`px-4 py-2 rounded-full text-xs sm:text-sm font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                      active
                        ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white dark:bg-[#2E8B57] dark:border-[#2E8B57]'
                        : 'bg-white border-[#EAE5D9] text-neutral-700 hover:border-[#CBB891] hover:text-[#1D3F1E] dark:bg-[#262A2F] dark:border-[#353A41] dark:text-[#CCD3DA] dark:hover:border-[#5B636E] dark:hover:text-[#F4F6F4]'
                    }`}
                  >
                    {tab} ({count})
                  </button>
                );
              })}
            </div>

            {visibleOrders.length === 0 ? (
              <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-10 text-center transition-colors">
                <Package className="w-10 h-10 text-neutral-400 dark:text-[#8E97A1] mx-auto mb-3" />
                <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                  No Completed Orders Yet
                </h2>
                <p className="text-sm text-neutral-600 dark:text-[#B8C0C8] mt-1 max-w-md mx-auto">
                  Orders marked completed after delivery will appear here.
                </p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => setActiveTab('All Orders')}
                    className="px-4 py-2 rounded-xl border border-[#EAE5D9] bg-white hover:bg-[#F6F3EA] text-[#1D3F1E] dark:border-[#454C56] dark:bg-[#2E3339] dark:hover:bg-[#343A42] dark:text-[#F4F6F4] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
                  >
                    View All Orders
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate('shop', { category: 'All', search: '' })}
                    className="px-5 py-2 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
                  >
                    Shop Now
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {visibleOrders.map((order) => {
                  const statusMeta = getOrderStatusMeta(order.status);
                  const totalUnits = order.items.reduce(
                    (sum, item) => sum + item.quantity,
                    0
                  );
                  const previewItems = order.items.slice(0, 2);
                  const extraCount = Math.max(0, order.items.length - 2);

                  return (
                    <article
                      key={order.id}
                      className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden transition-colors"
                    >
                      {/* Compact Card Header: Order ID, Date & Status */}
                      <div className="px-4 sm:px-5 py-3 bg-[#F6F3EA]/70 dark:bg-[#2E3339] border-b border-[#EAE6DC] dark:border-[#353A41] flex flex-wrap items-center justify-between gap-2.5">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 min-w-0">
                          <h2 className="font-display text-sm sm:text-base font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                            Order #{order.id}
                          </h2>
                          <span aria-hidden="true" className="text-neutral-300 dark:text-[#5B636E]">
                            ·
                          </span>
                          <span className="text-xs text-neutral-600 dark:text-[#B8C0C8] tabular-nums">
                            {order.placedAt}
                          </span>
                          {(order.isTestOrder || order.paymentStatus === 'NOT CHARGED') && (
                            <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-300 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-200 text-[10.5px] font-bold uppercase tracking-wider">
                              TEST ORDER · NOT CHARGED
                            </span>
                          )}
                        </div>

                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 ${statusMeta.badgeClass}`}
                        >
                          {renderStatusIcon(order.status)}
                          <span>{statusMeta.label}</span>
                        </span>
                      </div>

                      {/* Card Body: Product Preview + Quantity + Total + 3-Step Indicator */}
                      <div className="px-4 sm:px-5 py-4 space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                          <div className="flex-1 min-w-0 space-y-2.5">
                            {previewItems.map((item, idx) => (
                              <div
                                key={`${order.id}-${item.productId}-${idx}`}
                                className="flex items-center gap-3 min-w-0"
                              >
                                <div className="w-12 h-12 rounded-xl bg-white dark:bg-white border border-[#EAE5D9] dark:border-[#454C56] p-1 shrink-0">
                                  <ProductImage
                                    src={item.image}
                                    alt={item.name}
                                    className="w-full h-full object-contain mix-blend-multiply dark:mix-blend-normal"
                                  />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <p className="text-xs sm:text-sm font-semibold text-neutral-950 dark:text-[#F4F6F4] truncate">
                                    {item.name}
                                  </p>
                                  <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] mt-0.5 tabular-nums">
                                    Qty: {item.quantity} ({item.packSize})
                                  </p>
                                </div>
                              </div>
                            ))}

                            {extraCount > 0 && (
                              <p className="text-xs font-medium text-[#3a6b35] dark:text-[#8FE09F]">
                                +{extraCount} more{' '}
                                {extraCount === 1 ? 'item' : 'items'} in this order
                              </p>
                            )}
                          </div>

                          <div className="pt-3 sm:pt-0 border-t sm:border-t-0 sm:border-l border-[#EAE6DC] dark:border-[#353A41] sm:pl-5 flex sm:flex-col items-center sm:items-end justify-between gap-1 shrink-0">
                            <span className="text-xs text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                              Total ({totalUnits}{' '}
                              {totalUnits === 1 ? 'item' : 'items'})
                            </span>
                            <span className="font-display text-lg font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                              ₹{order.total}
                            </span>
                          </div>
                        </div>

                        {/* 4-Step Order Progress Indicator or Cancellation Notice */}
                        <OrderProgressBar
                          status={order.status}
                          cancellationReason={order.cancellationReason}
                          compact
                        />
                      </div>

                      {/* Footer: Only View Order Details Button */}
                      <div className="px-4 sm:px-5 py-3 bg-[#FDFCF9] dark:bg-[#1F2327] border-t border-[#EAE6DC]/80 dark:border-[#353A41] flex items-center justify-end">
                        <button
                          type="button"
                          onClick={() => setSelectedOrder(order)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <span>View Order Details</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {/* View Order Details Slide-Over Drawer / Modal */}
      {selectedOrder && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/45 dark:bg-black/65 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="order-details-drawer-title"
          onClick={() => setSelectedOrder(null)}
        >
          <div
            className="w-full max-w-lg bg-[#FBF9F4] dark:bg-[#1B1E21] h-full flex flex-col shadow-2xl border-l border-[#EAE5D9] dark:border-[#353A41] transition-colors"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="bg-white dark:bg-[#262A2F] border-b border-[#EAE5D9] dark:border-[#353A41] px-5 py-4 flex items-start justify-between gap-3 shrink-0">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="order-details-drawer-title"
                    className="font-display text-lg font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums"
                  >
                    Order #{selectedOrder.id}
                  </h2>
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xs font-semibold ${
                      getOrderStatusMeta(selectedOrder.status).badgeClass
                    }`}
                  >
                    {renderStatusIcon(selectedOrder.status)}
                    <span>{selectedOrder.status}</span>
                  </span>
                  {(selectedOrder.isTestOrder ||
                    selectedOrder.paymentStatus === 'NOT CHARGED') && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-300 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-200 text-[10.5px] font-bold uppercase tracking-wider">
                      TEST ORDER
                    </span>
                  )}
                </div>
                <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] mt-1 tabular-nums">
                  Placed on {selectedOrder.placedAt}
                </p>
              </div>

              <button
                type="button"
                onClick={() => setSelectedOrder(null)}
                aria-label="Close order details"
                className="p-1.5 rounded-lg text-neutral-500 hover:text-neutral-950 hover:bg-[#F6F3EA] dark:text-[#B8C0C8] dark:hover:text-[#F4F6F4] dark:hover:bg-[#343A42] transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Drawer Scrollable Content */}
            <div className="flex-1 overflow-y-auto overscroll-contain p-5 space-y-5">
              {/* Order Progress */}
              <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-4">
                <div>
                  <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                    Order Progress
                  </h3>
                  <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
                    {getOrderStatusMeta(selectedOrder.status).description}
                  </p>
                </div>
                <OrderProgressBar
                  status={selectedOrder.status}
                  cancellationReason={selectedOrder.cancellationReason}
                />
              </section>

              {/* Shipment Tracking Card */}
              {(selectedOrder.trackingCourier ||
                selectedOrder.trackingNumber ||
                selectedOrder.trackingUrl ||
                selectedOrder.dispatchedAt) && (
                <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <Truck className="w-4 h-4 text-[#3a6b35] dark:text-[#6DD184]" />
                    <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                      Shipment Tracking
                    </h3>
                  </div>
                  <div className="space-y-1.5 text-xs sm:text-sm text-neutral-700 dark:text-[#CCD3DA]">
                    {selectedOrder.trackingCourier && (
                      <div className="flex items-center justify-between gap-3">
                        <span>Courier Partner</span>
                        <span className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          {selectedOrder.trackingCourier}
                        </span>
                      </div>
                    )}
                    {selectedOrder.trackingNumber && (
                      <div className="flex items-center justify-between gap-3">
                        <span>Tracking / AWB Number</span>
                        <span className="font-mono text-xs font-semibold text-neutral-950 dark:text-[#F4F6F4]">
                          {selectedOrder.trackingNumber}
                        </span>
                      </div>
                    )}
                    {selectedOrder.dispatchedAt && (
                      <div className="flex items-center justify-between gap-3">
                        <span>Dispatched On</span>
                        <span className="text-xs font-medium text-neutral-800 dark:text-[#E2E6EA] tabular-nums">
                          {new Date(selectedOrder.dispatchedAt).toLocaleDateString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </span>
                      </div>
                    )}
                    {selectedOrder.trackingUrl &&
                      /^https?:\/\//i.test(selectedOrder.trackingUrl) && (
                        <div className="pt-1.5">
                          <a
                            href={selectedOrder.trackingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#eef4eb] hover:bg-[#dfeadd] text-[#1D3F1E] dark:bg-[#223A2C] dark:hover:bg-[#264230] dark:text-[#8FE09F] text-xs font-semibold transition-colors"
                          >
                            <span>Track Shipment</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                      )}
                  </div>
                </section>
              )}

              {/* Complete Product Details */}
              <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden">
                <div className="px-4 sm:px-5 py-3.5 bg-[#F6F3EA]/60 dark:bg-[#2E3339] border-b border-[#EAE6DC] dark:border-[#353A41]">
                  <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                    Product Details ({selectedOrder.items.length}{' '}
                    {selectedOrder.items.length === 1 ? 'item' : 'items'})
                  </h3>
                </div>
                <div className="divide-y divide-[#EAE6DC]/70 dark:divide-[#353A41]">
                  {selectedOrder.items.map((item, idx) => (
                    <div
                      key={`${selectedOrder.id}-drawer-item-${idx}`}
                      className="px-4 sm:px-5 py-3.5 flex items-center gap-3.5"
                    >
                      <div className="w-14 h-14 rounded-xl bg-white dark:bg-white border border-[#EAE5D9] dark:border-[#454C56] p-1 shrink-0">
                        <ProductImage
                          src={item.image}
                          alt={item.name}
                          className="w-full h-full object-contain mix-blend-multiply dark:mix-blend-normal"
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <p className="font-display text-xs sm:text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
                          {item.name}
                        </p>
                        <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] mt-0.5 tabular-nums">
                          {item.packSize} · Qty: {item.quantity} · ₹{item.unitPrice} each
                        </p>
                      </div>
                      <span className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums shrink-0">
                        ₹{item.unitPrice * item.quantity}
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              {/* Payment Information */}
              <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CreditCard className="w-4 h-4 text-[#3a6b35] dark:text-[#6DD184]" />
                    <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                      Payment Information
                    </h3>
                  </div>
                  {(selectedOrder.isTestOrder ||
                    selectedOrder.payment?.isTestPayment ||
                    selectedOrder.paymentStatus === 'NOT CHARGED') && (
                    <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-300 dark:bg-amber-950/40 dark:border-amber-800/60 dark:text-amber-200 text-[10.5px] font-bold uppercase tracking-wider text-amber-800">
                      Test Order (Not Charged)
                    </span>
                  )}
                  {(selectedOrder.isDemoOrder || selectedOrder.payment?.isDemoPayment) && (
                    <span className="px-2 py-0.5 rounded-md bg-[#F6F3EA] border border-[#EAE5D9] dark:bg-[#343A42] dark:border-[#454C56] dark:text-[#E2E6EA] text-[10.5px] font-semibold text-neutral-600">
                      Demo Transaction
                    </span>
                  )}
                </div>

                {(() => {
                  const resolvedStatus =
                    selectedOrder.payment?.paymentStatus ??
                    selectedOrder.paymentStatus ??
                    'Pending';
                  const paymentMeta = getPaymentStatusMeta(resolvedStatus);
                  const paymentInfo = selectedOrder.payment;
                  const refundBreakdown = getRefundBalanceBreakdown({
                    amountPaise: paymentInfo?.amount ?? rupeesToPaise(selectedOrder.total),
                    refundedAmountPaise: paymentInfo?.refundedAmount ?? 0,
                    refundStatus: paymentInfo?.refundStatus,
                    refundType: paymentInfo?.refundType,
                    pendingRefundId: paymentInfo?.pendingRefundId,
                    pendingRefundAmountPaise: paymentInfo?.pendingRefundAmountPaise,
                    refundRecords: paymentInfo?.refundRecords,
                  });
                  const refundDisplay = getRefundDisplayStatus({
                    amountPaise: paymentInfo?.amount ?? rupeesToPaise(selectedOrder.total),
                    refundedAmountPaise: paymentInfo?.refundedAmount ?? 0,
                    refundStatus: paymentInfo?.refundStatus,
                    refundType: paymentInfo?.refundType,
                    pendingRefundId: paymentInfo?.pendingRefundId,
                    pendingRefundAmountPaise: paymentInfo?.pendingRefundAmountPaise,
                    refundRecords: paymentInfo?.refundRecords,
                  });
                  const showSettledRefundedStatus =
                    resolvedStatus === 'Refunded' && refundDisplay?.hideSettledPaymentBadge;

                  return (
                    <div className="space-y-2 text-xs sm:text-sm">
                      <div className="flex items-center justify-between text-neutral-700 dark:text-[#B8C0C8]">
                        <span>Payment Method</span>
                        <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4]">
                          {selectedOrder.paymentMethod}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-neutral-700 dark:text-[#B8C0C8]">
                        <span>Payment Status</span>
                        <span
                          className={`px-2 py-0.5 rounded-md text-xs font-semibold ${
                            showSettledRefundedStatus
                              ? refundDisplay?.tone === 'pending'
                                ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
                                : 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200'
                              : paymentMeta.badgeClass
                          }`}
                        >
                          {showSettledRefundedStatus
                            ? refundDisplay?.label ?? paymentMeta.label
                            : paymentMeta.label}
                        </span>
                      </div>
                      {paymentInfo?.cashfreePaymentId && (
                        <div className="flex items-center justify-between gap-3 text-neutral-700 dark:text-[#B8C0C8]">
                          <span>Cashfree Payment ID</span>
                          <span className="font-mono text-xs font-semibold text-neutral-950 dark:text-[#F4F6F4] truncate">
                            {paymentInfo.cashfreePaymentId}
                          </span>
                        </div>
                      )}
                      {paymentInfo?.cashfreeOrderId && (
                        <div className="flex items-center justify-between gap-3 text-neutral-700 dark:text-[#B8C0C8]">
                          <span>Cashfree Order ID</span>
                          <span className="font-mono text-xs font-semibold text-neutral-950 dark:text-[#F4F6F4] truncate">
                            {paymentInfo.cashfreeOrderId}
                          </span>
                        </div>
                      )}
                      {paymentInfo?.razorpayPaymentId && (
                        <div className="flex items-center justify-between gap-3 text-neutral-700 dark:text-[#B8C0C8]">
                          <span>Legacy Payment ID</span>
                          <span className="font-mono text-xs font-semibold text-neutral-950 dark:text-[#F4F6F4] truncate">
                            {paymentInfo.razorpayPaymentId}
                          </span>
                        </div>
                      )}
                      {paymentInfo?.razorpayOrderId && (
                        <div className="flex items-center justify-between gap-3 text-neutral-700 dark:text-[#B8C0C8]">
                          <span>Legacy Gateway Order ID</span>
                          <span className="font-mono text-xs font-semibold text-neutral-950 dark:text-[#F4F6F4] truncate">
                            {paymentInfo.razorpayOrderId}
                          </span>
                        </div>
                      )}
                      {refundDisplay && (
                        <div className="flex items-center justify-between text-neutral-700 dark:text-[#B8C0C8]">
                          <span>Refund Status</span>
                          <span
                            className={`px-2 py-0.5 rounded-md text-xs font-semibold ${
                              refundDisplay.tone === 'pending'
                                ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'
                                : refundDisplay.tone === 'failed'
                                  ? 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200'
                                  : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200'
                            }`}
                          >
                            {refundDisplay.label}
                          </span>
                        </div>
                      )}
                      {paymentInfo?.lastRefundId && (
                        <div className="flex items-center justify-between gap-3 text-neutral-700 dark:text-[#B8C0C8]">
                          <span>Refund Reference</span>
                          <span className="font-mono text-xs font-semibold text-neutral-950 dark:text-[#F4F6F4] truncate">
                            {paymentInfo.lastRefundId}
                          </span>
                        </div>
                      )}
                      {refundBreakdown.settledPaise > 0 && (
                        <div className="flex items-center justify-between text-neutral-700 dark:text-[#B8C0C8]">
                          <span>Refunded Amount</span>
                          <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                            ₹{paiseToRupees(refundBreakdown.settledPaise)}
                          </span>
                        </div>
                      )}
                      {refundBreakdown.pendingPaise > 0 && (
                        <div className="flex items-center justify-between text-neutral-700 dark:text-[#B8C0C8]">
                          <span>Pending Refund Amount</span>
                          <span className="font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                            ₹{paiseToRupees(refundBreakdown.pendingPaise)}
                          </span>
                        </div>
                      )}
                      <div className="flex items-center justify-between text-neutral-700 dark:text-[#B8C0C8] pt-2 border-t border-[#EAE6DC]/70 dark:border-[#353A41]">
                        <span>Items Subtotal</span>
                        <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                          ₹{selectedOrder.subtotal}
                        </span>
                      </div>
                      {(selectedOrder.handlingFee ?? 0) > 0 && (
                        <div className="flex items-center justify-between text-neutral-700 dark:text-[#B8C0C8]">
                          <span>Handling Charge</span>
                          <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                            ₹{selectedOrder.handlingFee}
                          </span>
                        </div>
                      )}
                      {selectedOrder.gstMode &&
                        selectedOrder.gstMode !== 'disabled' &&
                        (selectedOrder.tax ?? 0) > 0 && (
                          <div className="flex items-center justify-between text-neutral-700 dark:text-[#B8C0C8]">
                            <span>
                              GST ({selectedOrder.gstRatePercent ?? 0}%
                              {selectedOrder.gstMode === 'inclusive' ? ' incl.' : ''})
                              {selectedOrder.hsnCode ? ` · HSN ${selectedOrder.hsnCode}` : ''}
                            </span>
                            <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                              ₹{selectedOrder.tax}
                            </span>
                          </div>
                        )}
                      <div className="flex items-center justify-between text-neutral-700 dark:text-[#B8C0C8]">
                        <span>Delivery Charge</span>
                        {selectedOrder.deliveryFee === 0 ? (
                          <span className="font-bold text-[#3a6b35] dark:text-[#8FE09F]">FREE</span>
                        ) : (
                          <span className="font-semibold text-neutral-950 dark:text-[#F4F6F4] tabular-nums">
                            ₹{selectedOrder.deliveryFee}
                          </span>
                        )}
                      </div>
                      <div className="pt-2.5 border-t border-[#EAE6DC] dark:border-[#353A41] flex items-center justify-between">
                        <span className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          Total Amount ({selectedOrder.currency ?? 'INR'})
                        </span>
                        <span className="font-display text-base sm:text-lg font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                          ₹{selectedOrder.total}
                        </span>
                      </div>
                    </div>
                  );
                })()}
              </section>

              {/* Delivery Address */}
              <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-2.5">
                <div className="flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-[#3a6b35] dark:text-[#6DD184]" />
                  <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                    Delivery Address
                  </h3>
                </div>
                <div className="text-xs sm:text-sm text-neutral-700 dark:text-[#CCD3DA] space-y-1">
                  <p className="font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                    {selectedOrder.address.fullName}{' '}
                    <span className="font-medium text-neutral-500 dark:text-[#9AA3AD]">
                      ({selectedOrder.address.label})
                    </span>
                  </p>
                  <p className="leading-relaxed break-words">
                    {formatFullAddress(selectedOrder.address)}
                  </p>
                  <p className="text-neutral-600 dark:text-[#B8C0C8] pt-0.5 tabular-nums">
                    Phone: {selectedOrder.address.phone}
                  </p>
                </div>
              </section>

              {/* Customer Self-Service Pre-Dispatch Cancellation */}
              {(selectedOrder.status === 'Order Placed' ||
                selectedOrder.status === 'Processing') && (
                <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-3">
                  {!showCancelForm ? (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          Need to cancel this order?
                        </h3>
                        <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
                          {selectedOrder.isTestOrder || selectedOrder.paymentStatus === 'NOT CHARGED'
                            ? 'Eligible before dispatch. No payment was charged and no stock was deducted.'
                            : 'Eligible before dispatch. Full refund is initiated back to your payment source.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowCancelForm(true)}
                        className="px-3.5 py-2 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 dark:border-red-800/60 dark:bg-red-950/40 dark:hover:bg-red-950/60 dark:text-red-300 text-xs font-semibold transition-colors cursor-pointer"
                      >
                        Cancel Order
                      </button>
                    </div>
                  ) : (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setCancelError('');
                        if (cancellingOrder) return;
                        setCancellingOrder(true);
                        const result = await cancelCustomerOrder(
                          selectedOrder.id,
                          cancelReason.trim() || undefined
                        );
                        setCancellingOrder(false);
                        if (result.ok && result.order) {
                          setSelectedOrder(result.order);
                          setShowCancelForm(false);
                        } else if (!result.ok) {
                          setCancelError(result.message);
                        }
                      }}
                      className="space-y-2.5"
                    >
                      <p className="text-xs font-bold text-red-800 dark:text-red-300">
                        Confirm Order Cancellation (#{selectedOrder.id})
                      </p>
                      <input
                        type="text"
                        maxLength={300}
                        value={cancelReason}
                        onChange={(e) => setCancelReason(e.target.value)}
                        placeholder="Optional reason (e.g. Ordered wrong pack size)..."
                        className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#1F2327] border border-[#EAE5D9] dark:border-[#454C56] text-neutral-900 dark:text-[#F4F6F4] placeholder:text-neutral-400 dark:placeholder:text-[#8E97A1] rounded-xl focus:outline-none focus:border-red-400 dark:focus:border-red-500"
                      />
                      {cancelError && (
                        <p className="text-xs font-medium text-red-600 dark:text-red-400">{cancelError}</p>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="submit"
                          disabled={cancellingOrder}
                          className="px-4 py-2 rounded-xl bg-red-700 hover:bg-red-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                        >
                          {cancellingOrder
                            ? 'Cancelling...'
                            : selectedOrder.isTestOrder || selectedOrder.paymentStatus === 'NOT CHARGED'
                              ? 'Confirm Cancel Test Order'
                              : 'Confirm Cancel & Refund'}
                        </button>
                        <button
                          type="button"
                          disabled={cancellingOrder}
                          onClick={() => {
                            setShowCancelForm(false);
                            setCancelError('');
                          }}
                          className="px-4 py-2 rounded-xl border border-[#EAE5D9] bg-white hover:bg-[#F6F3EA] text-neutral-700 dark:border-[#454C56] dark:bg-[#2E3339] dark:hover:bg-[#343A42] dark:text-[#F4F6F4] text-xs font-semibold cursor-pointer"
                        >
                          Keep Order
                        </button>
                      </div>
                    </form>
                  )}
                </section>
              )}
            </div>

            {/* Drawer Footer */}
            <div className="bg-white dark:bg-[#262A2F] border-t border-[#EAE5D9] dark:border-[#353A41] px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] shrink-0 flex flex-wrap items-center justify-between gap-2.5">
              <button
                type="button"
                onClick={() => setInvoiceOrder(selectedOrder)}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] text-[#1D3F1E] dark:border-[#454C56] dark:bg-[#2E3339] dark:hover:bg-[#343A42] dark:text-[#F4F6F4] text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                <FileText className="w-4 h-4 text-[#3a6b35] dark:text-[#6DD184]" />
                <span>Tax Invoice</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedOrder(null)}
                className="px-5 py-2.5 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] dark:bg-[#2E8B57] dark:hover:bg-[#369D63] text-white text-xs sm:text-sm font-semibold transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Printable Tax Invoice Modal */}
      {invoiceOrder && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 dark:bg-black/75 p-3 sm:p-6 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label={`Tax Invoice for Order ${invoiceOrder.id}`}
          onClick={() => setInvoiceOrder(null)}
        >
          <div
            id="bj-printable-invoice"
            className="w-full max-w-2xl bg-white rounded-2xl border border-[#EAE5D9] shadow-2xl p-5 sm:p-8 space-y-5 my-auto text-neutral-900"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-[#EAE5D9] pb-4">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#3a6b35]">
                  {invoiceOrder.gstMode && invoiceOrder.gstMode !== 'disabled'
                    ? 'Tax Invoice / Order Receipt'
                    : 'Order Receipt'}
                </p>
                <h2 className="font-display text-xl font-extrabold text-[#1D3F1E] mt-0.5">
                  {storeSettings.legalEntityName?.trim() || storeSettings.storeName || 'Barely Junk'}
                </h2>
                {storeSettings.businessAddress?.trim() && (
                  <p className="text-xs text-neutral-600 mt-1 max-w-md">
                    {storeSettings.businessAddress.trim()}
                  </p>
                )}
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-neutral-600">
                  {storeSettings.gstin?.trim() && (
                    <span>GSTIN: {storeSettings.gstin.trim()}</span>
                  )}
                  {storeSettings.fssaiLicense?.trim() && (
                    <span>FSSAI: {storeSettings.fssaiLicense.trim()}</span>
                  )}
                  {invoiceOrder.hsnCode && <span>HSN: {invoiceOrder.hsnCode}</span>}
                </div>
              </div>

              <div className="text-right text-xs space-y-0.5 shrink-0">
                <p className="font-bold text-[#1D3F1E] tabular-nums">
                  Invoice #{invoiceOrder.id}
                </p>
                {(invoiceOrder.isTestOrder || invoiceOrder.paymentStatus === 'NOT CHARGED') && (
                  <p className="inline-block px-2 py-0.5 rounded bg-amber-50 border border-amber-300 text-amber-800 text-[10px] font-bold uppercase tracking-wider">
                    TEST ORDER · NOT CHARGED
                  </p>
                )}
                <p className="text-neutral-600 tabular-nums">Date: {invoiceOrder.placedAt}</p>
                <p className="text-neutral-600">
                  Payment: {invoiceOrder.payment?.paymentStatus ?? invoiceOrder.paymentStatus ?? 'Paid'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs bg-[#FBF9F4] rounded-xl border border-[#EAE5D9] p-4">
              <div>
                <p className="font-bold text-[#1D3F1E] uppercase tracking-wider text-[10px]">
                  Billed &amp; Shipped To
                </p>
                <p className="font-semibold text-neutral-900 mt-1">
                  {invoiceOrder.address.fullName}
                </p>
                <p className="text-neutral-600 mt-0.5 leading-relaxed">
                  {formatFullAddress(invoiceOrder.address)}
                </p>
                <p className="text-neutral-600 mt-0.5 tabular-nums">
                  Phone: {invoiceOrder.address.phone}
                </p>
              </div>
              <div className="sm:text-right">
                <p className="font-bold text-[#1D3F1E] uppercase tracking-wider text-[10px]">
                  Payment Reference
                </p>
                <p className="font-semibold text-neutral-900 mt-1">
                  {invoiceOrder.paymentMethod}
                </p>
                {(invoiceOrder.payment?.cashfreePaymentId ||
                  invoiceOrder.payment?.razorpayPaymentId) && (
                  <p className="font-mono text-[11px] text-neutral-600 mt-0.5 break-all">
                    {invoiceOrder.payment.cashfreePaymentId ||
                      invoiceOrder.payment.razorpayPaymentId}
                  </p>
                )}
                {storeSettings.supportEmail && (
                  <p className="text-neutral-600 mt-1">{storeSettings.supportEmail}</p>
                )}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#EAE5D9] text-neutral-600">
                    <th className="py-2 text-left font-semibold">Item</th>
                    <th className="py-2 text-center font-semibold">Pack</th>
                    <th className="py-2 text-center font-semibold">Qty</th>
                    <th className="py-2 text-right font-semibold">Rate</th>
                    <th className="py-2 text-right font-semibold">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE6DC]/70">
                  {invoiceOrder.items.map((item, idx) => (
                    <tr key={`inv-${idx}`}>
                      <td className="py-2.5 pr-2 font-medium text-neutral-900">
                        {item.name}
                      </td>
                      <td className="py-2.5 text-center text-neutral-600">{item.packSize}</td>
                      <td className="py-2.5 text-center tabular-nums">{item.quantity}</td>
                      <td className="py-2.5 text-right tabular-nums">₹{item.unitPrice}</td>
                      <td className="py-2.5 text-right font-semibold tabular-nums">
                        ₹{item.unitPrice * item.quantity}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="border-t border-[#EAE5D9] pt-3 space-y-1.5 text-xs max-w-xs ml-auto">
              <div className="flex justify-between text-neutral-600">
                <span>Items Subtotal</span>
                <span className="tabular-nums font-medium">₹{invoiceOrder.subtotal}</span>
              </div>
              {invoiceOrder.gstMode &&
                invoiceOrder.gstMode !== 'disabled' &&
                (invoiceOrder.tax ?? 0) > 0 && (
                  <div className="flex justify-between text-neutral-600">
                    <span>
                      GST ({invoiceOrder.gstRatePercent ?? 0}%
                      {invoiceOrder.gstMode === 'inclusive' ? ' included' : ''})
                    </span>
                    <span className="tabular-nums font-medium">₹{invoiceOrder.tax}</span>
                  </div>
                )}
              <div className="flex justify-between text-neutral-600">
                <span>Delivery Fee</span>
                <span className="tabular-nums font-medium">
                  {invoiceOrder.deliveryFee === 0 ? 'FREE' : `₹${invoiceOrder.deliveryFee}`}
                </span>
              </div>
              {(invoiceOrder.handlingFee ?? 0) > 0 && (
                <div className="flex justify-between text-neutral-600">
                  <span>Handling Charge</span>
                  <span className="tabular-nums font-medium">₹{invoiceOrder.handlingFee}</span>
                </div>
              )}
              <div className="flex justify-between pt-2 border-t border-[#EAE5D9] text-sm font-extrabold text-[#1D3F1E]">
                <span>Grand Total ({invoiceOrder.currency ?? 'INR'})</span>
                <span className="tabular-nums">₹{invoiceOrder.total}</span>
              </div>
            </div>

            <div className="no-print flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-[#EAE5D9]">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs font-semibold cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>Print / Save PDF</span>
              </button>
              <button
                type="button"
                onClick={() => setInvoiceOrder(null)}
                className="px-4 py-2 rounded-xl border border-[#EAE5D9] bg-white hover:bg-[#F6F3EA] text-xs font-semibold text-neutral-700 cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
