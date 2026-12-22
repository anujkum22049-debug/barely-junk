import type {
  Order,
  OrderPaymentMethod,
  OrderStatus,
  PaymentInfo,
  PaymentMethod,
  PaymentStatus,
} from './types.ts';
import { deriveRefundState, rupeesToPaise } from './paymentMath.ts';

export const ORDER_PROGRESS_STEPS: OrderStatus[] = [
  'Order Placed',
  'Processing',
  'Dispatched',
  'Completed',
];

export interface OrderStatusMeta {
  label: OrderStatus;
  description: string;
  badgeClass: string;
}

export const ORDER_STATUS_META: Record<OrderStatus, OrderStatusMeta> = {
  'Order Placed': {
    label: 'Order Placed',
    description: 'Your order has been received and queued for confirmation.',
    badgeClass: 'bg-[#EEF4EB] text-[#1D3F1E] border border-[#C8DFC0] dark:bg-[#223A2C] dark:text-[#8FE09F] dark:border-[#3B7A54]',
  },
  Processing: {
    label: 'Processing',
    description: 'Your snack packs are being freshly packed at our kitchen.',
    badgeClass: 'bg-[#EEF3FA] text-[#1D3557] border border-[#C5D6EC] dark:bg-sky-950/50 dark:text-sky-200 dark:border-sky-800/60',
  },
  Dispatched: {
    label: 'Dispatched',
    description: 'Your snack box has been dispatched from our kitchen.',
    badgeClass: 'bg-[#FDF5E4] text-[#7A4F0B] border border-[#EED9AF] dark:bg-amber-950/45 dark:text-amber-200 dark:border-amber-800/60',
  },
  Completed: {
    label: 'Completed',
    description: 'Order delivered successfully.',
    badgeClass: 'bg-[#E3F2DF] text-[#1D3F1E] border border-[#BADBB2] dark:bg-[#223A2C] dark:text-[#8FE09F] dark:border-[#3B7A54]',
  },
  Cancelled: {
    label: 'Cancelled',
    description: 'This order was cancelled.',
    badgeClass: 'bg-red-50 text-red-700 border border-red-200 dark:bg-red-950/45 dark:text-red-300 dark:border-red-800/60',
  },
};

export interface PaymentStatusMeta {
  label: PaymentStatus;
  badgeClass: string;
}

export const PAYMENT_STATUS_META: Record<PaymentStatus, PaymentStatusMeta> = {
  Pending: {
    label: 'Pending',
    badgeClass: 'bg-[#FDF5E4] text-[#7A4F0B] border border-[#EED9AF] dark:bg-amber-950/45 dark:text-amber-200 dark:border-amber-800/60',
  },
  Paid: {
    label: 'Paid',
    badgeClass: 'bg-[#E3F2DF] text-[#1D3F1E] border border-[#BADBB2] dark:bg-[#223A2C] dark:text-[#8FE09F] dark:border-[#3B7A54]',
  },
  Failed: {
    label: 'Failed',
    badgeClass: 'bg-red-50 text-red-700 border border-red-200 dark:bg-red-950/45 dark:text-red-300 dark:border-red-800/60',
  },
  'Partially Refunded': {
    label: 'Partially Refunded',
    badgeClass: 'bg-[#FDF5E4] text-[#7A4F0B] border border-[#EED9AF] dark:bg-amber-950/45 dark:text-amber-200 dark:border-amber-800/60',
  },
  Refunded: {
    label: 'Refunded',
    badgeClass: 'bg-neutral-100 text-neutral-700 border border-neutral-300 dark:bg-[#343A42] dark:text-[#E2E6EA] dark:border-[#454C56]',
  },
  'NOT CHARGED': {
    label: 'NOT CHARGED',
    badgeClass: 'bg-amber-50 text-amber-800 border border-amber-300 dark:bg-amber-950/45 dark:text-amber-200 dark:border-amber-800/60',
  },
};

export function getOrderStatusMeta(status: OrderStatus): OrderStatusMeta {
  return ORDER_STATUS_META[status] ?? ORDER_STATUS_META['Order Placed'];
}

export function getPaymentStatusMeta(status?: PaymentStatus): PaymentStatusMeta {
  if (status && PAYMENT_STATUS_META[status]) {
    return PAYMENT_STATUS_META[status];
  }
  return PAYMENT_STATUS_META.Pending;
}

export function getOrderStepIndex(status: OrderStatus): number {
  const index = ORDER_PROGRESS_STEPS.indexOf(status);
  return index >= 0 ? index : 0;
}

export function getDefaultPaymentStatus(_method: PaymentMethod): PaymentStatus {
  return 'Pending';
}

export function formatOrderDate(date: Date = new Date()): string {
  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function normalizeOrderStatus(rawStatus: string): OrderStatus {
  const normalized = rawStatus.trim().toLowerCase();
  if (normalized === 'cancelled' || normalized === 'canceled') {
    return 'Cancelled';
  }
  if (normalized === 'completed' || normalized === 'delivered') {
    return 'Completed';
  }
  if (
    normalized === 'dispatched' ||
    normalized === 'shipped' ||
    normalized === 'out for delivery' ||
    normalized === 'on the way' ||
    normalized === 'in transit'
  ) {
    return 'Dispatched';
  }
  if (
    normalized === 'processing' ||
    normalized === 'packed' ||
    normalized === 'preparing'
  ) {
    return 'Processing';
  }
  return 'Order Placed';
}

function normalizePaymentMethod(rawMethod: string): {
  method: OrderPaymentMethod;
  channel?: string;
} {
  const trimmed = rawMethod.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'cash on delivery' || lower === 'cod') {
    return { method: 'Cash on Delivery', channel: 'cod' };
  }
  if (
    lower === 'upi' ||
    lower === 'cards' ||
    lower === 'card' ||
    lower === 'net banking' ||
    lower === 'netbanking'
  ) {
    return { method: 'Online Payment', channel: lower.replace(/\s+/g, '') };
  }
  return { method: 'Online Payment' };
}

function normalizePaymentStatus(
  rawStatus?: string,
  gatewayStatus?: PaymentInfo['gatewayStatus']
): PaymentStatus {
  if (
    gatewayStatus === 'ACTIVE' ||
    gatewayStatus === 'PENDING' ||
    gatewayStatus === 'authorized' ||
    gatewayStatus === 'created'
  ) {
    return 'Pending';
  }
  const lower = (rawStatus ?? '').trim().toLowerCase();
  if (lower === 'paid' || lower === 'captured' || lower === 'success') return 'Paid';
  if (lower === 'failed' || lower === 'user_dropped' || lower === 'cancelled') return 'Failed';
  if (lower === 'partially refunded' || lower === 'partially_refunded') {
    return 'Partially Refunded';
  }
  if (lower === 'refunded') return 'Refunded';
  if (lower === 'not charged' || lower === 'not_charged') return 'NOT CHARGED';
  if (lower === 'pending' || lower === 'pay on delivery' || lower === 'authorized' || lower === 'active') {
    return 'Pending';
  }
  return 'Pending';
}

export function normalizeStoredOrder(
  raw: Omit<Order, 'status' | 'paymentMethod' | 'paymentStatus'> & {
    status: string;
    paymentMethod: string;
    paymentStatus?: string;
  }
): Order {
  const normalizedStatus = normalizeOrderStatus(raw.status);
  const { method, channel } = normalizePaymentMethod(raw.paymentMethod);
  const rawPayment = raw.payment;
  const amountPaise =
    rawPayment && Number.isFinite(rawPayment.amount) && rawPayment.amount >= 0
      ? Math.round(rawPayment.amount)
      : rupeesToPaise(raw.total);

  let paymentStatus = normalizePaymentStatus(
    rawPayment?.paymentStatus ?? raw.paymentStatus,
    rawPayment?.gatewayStatus
  );

  let refundStatus = rawPayment?.refundStatus ?? 'None';
  let refundType = rawPayment?.refundType ?? 'None';
  const refundedAmount = Math.max(0, Math.round(rawPayment?.refundedAmount ?? 0));

  const hasInFlightLedgerRefund = Boolean(
    rawPayment?.refundRecords?.some((r) => r.status === 'PENDING' || r.status === 'ONHOLD')
  );
  const refundInitiated =
    rawPayment?.refundStatus === 'Initiated' || hasInFlightLedgerRefund;
  const refundFailed =
    rawPayment?.refundStatus === 'Failed' ||
    Boolean(
      rawPayment?.refundRecords?.length &&
        rawPayment.refundRecords.some(
          (r) => r.status === 'FAILED' || r.status === 'CANCELLED'
        ) &&
        refundedAmount === 0
    );

  if (refundedAmount > 0 && amountPaise > 0) {
    const derived = deriveRefundState(
      amountPaise,
      refundedAmount,
      refundInitiated,
      refundFailed
    );
    paymentStatus = derived.paymentStatus;
    refundStatus = derived.refundStatus;
    refundType = derived.refundType;
  } else if (paymentStatus === 'Partially Refunded') {
    refundType = 'Partial';
    if (refundStatus === 'None') {
      refundStatus = refundInitiated ? 'Initiated' : 'Partially Processed';
    }
  } else if (paymentStatus === 'Refunded') {
    refundType = 'Full';
    if (refundStatus === 'None') {
      refundStatus = refundInitiated ? 'Initiated' : 'Processed';
    }
  }

  const fallbackIso = new Date().toISOString();
  const createdAt = raw.createdAt ?? rawPayment?.createdAt ?? fallbackIso;
  const updatedAt = raw.updatedAt ?? rawPayment?.updatedAt ?? createdAt;

  const payment: PaymentInfo = rawPayment
    ? {
        ...rawPayment,
        orderId: rawPayment.orderId || raw.id,
        paymentMethod: method,
        paymentChannel: rawPayment.paymentChannel ?? channel,
        paymentStatus,
        refundStatus,
        refundType,
        refundedAmount,
        amount: amountPaise,
        currency: 'INR',
        createdAt,
        updatedAt,
      }
    : {
        paymentId: `pay_legacy_${raw.id}`,
        orderId: raw.id,
        cashfreeOrderId: null,
        cashfreePaymentId: null,
        paymentMethod: method,
        paymentChannel: channel,
        paymentStatus,
        refundStatus,
        refundType,
        refundedAmount,
        amount: amountPaise,
        currency: 'INR',
        createdAt,
        updatedAt,
        isDemoPayment: raw.isDemoOrder ?? true,
        ...(raw.isTestOrder ? { isTestPayment: true } : {}),
      };

  return {
    id: raw.id,
    userId: raw.userId,
    customerName: raw.customerName ?? raw.address?.fullName,
    customerEmail: raw.customerEmail,
    customerPhone: raw.customerPhone ?? raw.address?.phone,
    placedAt: raw.placedAt,
    createdAt,
    updatedAt,
    completedAt: raw.completedAt,
    cancelledAt: raw.cancelledAt,
    cancellationReason: raw.cancellationReason,
    status: normalizedStatus,
    inventoryStatus: raw.inventoryStatus,
    reservationExpiresAt: raw.reservationExpiresAt,
    stockShortage: raw.stockShortage,
    items: raw.items,
    subtotal: raw.subtotal,
    ...(raw.tax !== undefined ? { tax: raw.tax } : {}),
    ...(raw.gstRatePercent !== undefined ? { gstRatePercent: raw.gstRatePercent } : {}),
    ...(raw.hsnCode !== undefined ? { hsnCode: raw.hsnCode } : {}),
    ...(raw.gstMode !== undefined ? { gstMode: raw.gstMode } : {}),
    deliveryFee: raw.deliveryFee,
    handlingFee: raw.handlingFee,
    total: raw.total,
    currency: 'INR',
    address: raw.address,
    paymentMethod: method,
    paymentStatus,
    payment,
    ...(raw.trackingCourier !== undefined ? { trackingCourier: raw.trackingCourier } : {}),
    ...(raw.trackingNumber !== undefined ? { trackingNumber: raw.trackingNumber } : {}),
    ...(raw.trackingUrl !== undefined ? { trackingUrl: raw.trackingUrl } : {}),
    ...(raw.dispatchedAt !== undefined ? { dispatchedAt: raw.dispatchedAt } : {}),
    isDemoOrder: raw.isDemoOrder,
    ...(raw.isTestOrder ? { isTestOrder: true } : {}),
  };
}
