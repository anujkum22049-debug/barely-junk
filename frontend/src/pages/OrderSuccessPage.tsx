import React from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  PackageCheck,
} from 'lucide-react';
import { ProductImage } from '../components/ProductImage';
import { useStore } from '../context/StoreContext';
import { formatFullAddress } from '../utils/address';
import { getPaymentStatusMeta } from '../utils/orderStatus';

export const OrderSuccessPage: React.FC = () => {
  const { lastPlacedOrder, orders, navigate } = useStore();
  const order = lastPlacedOrder ?? orders[0];

  if (!order) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-16 text-center">
        <h1 className="font-display text-2xl font-bold text-[#1D3F1E]">
          No recent order found
        </h1>
        <button
          type="button"
          onClick={() => navigate('shop', { category: 'All', search: '' })}
          className="mt-5 px-6 py-3 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold transition-colors cursor-pointer"
        >
          Continue Shopping
        </button>
      </div>
    );
  }

  const paymentStatus = order.payment?.paymentStatus ?? order.paymentStatus ?? 'Pending';
  const paymentMeta = getPaymentStatusMeta(paymentStatus);
  const isDemo = Boolean(order.isDemoOrder || order.payment?.isDemoPayment);
  const isTestOrder = Boolean(
    order.isTestOrder ||
      order.payment?.isTestPayment ||
      paymentStatus === 'NOT CHARGED'
  );
  const isPaid = paymentStatus === 'Paid' || paymentStatus === 'Partially Refunded' || paymentStatus === 'Refunded';

  const statusIcon =
    paymentStatus === 'Failed' ? (
      <AlertCircle className="w-8 h-8" />
    ) : isTestOrder ? (
      <CheckCircle2 className="w-8 h-8" />
    ) : !isPaid ? (
      <Clock className="w-8 h-8" />
    ) : (
      <CheckCircle2 className="w-8 h-8" />
    );

  const totalLabel = isTestOrder
    ? 'Order Total (Not Charged)'
    : isPaid
      ? 'Total Paid'
      : 'Order Total';

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
      <div className="bg-white rounded-2xl border border-[#EAE5D9] p-6 sm:p-10">
        <div className="text-center">
          <div
            className={`w-14 h-14 mx-auto rounded-2xl flex items-center justify-center mb-4 ${
              paymentStatus === 'Failed'
                ? 'bg-red-50 text-red-600'
                : isTestOrder || !isPaid
                  ? 'bg-[#FDF5E4] text-[#7A4F0B]'
                  : 'bg-[#e8f0e6] text-[#3a6b35]'
            }`}
          >
            {statusIcon}
          </div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#3a6b35]">
            {isTestOrder
              ? 'Test Order Confirmation'
              : isDemo
                ? 'Demo Order Confirmation'
                : 'Order Confirmation'}
          </p>
          <h1 className="mt-1 font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] tracking-tight">
            Order #{order.id}{' '}
            {isTestOrder
              ? 'Placed (Test Order)'
              : paymentStatus === 'Failed'
                ? 'Payment Failed'
                : isPaid
                  ? 'Confirmed'
                  : 'Awaiting Payment Verification'}
          </h1>
          <p className="mt-2 text-sm text-neutral-600 max-w-md mx-auto">
            {isTestOrder
              ? 'Historical record — NOT CHARGED payment status. No online payment was charged.'
              : isDemo
                ? 'Historical demo confirmation — no bank settlement was processed.'
                : isPaid
                  ? 'Your Barely Junk snack box is being prepared and your Cashfree payment is verified.'
                  : paymentStatus === 'Failed'
                    ? 'Online payment could not be verified. Please retry checkout with your saved cart.'
                    : 'Your checkout session is awaiting final Cashfree payment verification.'}
          </p>
        </div>

        {/* Summary Box */}
        <div className="mt-8 rounded-2xl bg-[#FBF9F4] border border-[#EAE5D9] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-600 pb-3 border-b border-[#EAE6DC]">
            <span>Placed on {order.placedAt}</span>
            <div className="inline-flex items-center gap-2">
              {isTestOrder && (
                <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-300 text-amber-800 text-[10.5px] font-bold uppercase tracking-wider">
                  TEST ORDER
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#2c5228]">
                <PackageCheck className="w-4 h-4" />
                {order.status}
              </span>
            </div>
          </div>

          <div className="space-y-3">
            {order.items.map((item, idx) => (
              <div key={`${item.productId}-${idx}`} className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-lg bg-white p-1 shrink-0 border border-[#EAE5D9]">
                  <ProductImage
                    src={item.image}
                    alt={item.name}
                    className="w-full h-full object-contain mix-blend-multiply"
                  />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-[#1D3F1E] truncate">
                    {item.name}
                  </p>
                  <p className="text-xs text-neutral-500">
                    {item.packSize} × {item.quantity}
                  </p>
                </div>
                <span className="text-sm font-semibold text-[#1D3F1E] tabular-nums">
                  ₹{item.unitPrice * item.quantity}
                </span>
              </div>
            ))}
          </div>

          <div className="pt-3 border-t border-[#EAE6DC] grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs sm:text-sm">
            <div className="min-w-0">
              <p className="font-semibold text-[#1D3F1E] mb-0.5">Delivering To</p>
              <p className="text-neutral-600 break-words">
                {order.address.fullName} · {formatFullAddress(order.address)}
              </p>
            </div>
            <div className="sm:text-right space-y-1">
              <div className="flex sm:justify-end items-center gap-2 flex-wrap">
                <span className="font-semibold text-[#1D3F1E]">
                  {isTestOrder ? 'Test Checkout' : order.paymentMethod}
                </span>
                <span
                  className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${paymentMeta.badgeClass}`}
                >
                  {paymentMeta.label}
                </span>
              </div>
              {(order.tax ?? 0) > 0 && (
                <p className="text-[11px] text-neutral-600 tabular-nums">
                  {order.gstMode === 'inclusive'
                    ? `Includes GST (${order.gstRatePercent ?? 0}%): ₹${order.tax}`
                    : `GST (${order.gstRatePercent ?? 0}%): ₹${order.tax}`}
                </p>
              )}
              <p className="font-display text-lg font-extrabold text-[#1D3F1E] tabular-nums">
                {totalLabel}: ₹{order.total}
              </p>
              {!isDemo &&
                !isTestOrder &&
                (order.payment?.cashfreePaymentId || order.payment?.razorpayPaymentId) && (
                  <p className="text-[11px] text-neutral-500 tabular-nums">
                    Ref: {order.payment.cashfreePaymentId || order.payment.razorpayPaymentId}
                  </p>
                )}
            </div>
          </div>
        </div>

        <div className="mt-7 flex flex-col sm:flex-row items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => navigate('orders')}
            className="w-full sm:w-auto px-6 py-3 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            View My Orders
          </button>
          <button
            type="button"
            onClick={() => navigate('shop', { category: 'All', search: '' })}
            className="w-full sm:w-auto px-6 py-3 rounded-xl bg-white hover:bg-[#F6F3EA] text-[#1D3F1E] border border-[#EAE5D9] text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <span>Continue Shopping</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};

