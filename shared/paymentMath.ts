import type {
  PaymentInfo,
  PaymentStatus,
  RazorpayGatewayStatus,
  RefundStatus,
  RefundType,
} from './types.ts';

export function rupeesToPaise(amountInRupees: number): number {
  if (!Number.isFinite(amountInRupees) || amountInRupees <= 0) return 0;
  return Math.round(amountInRupees * 100);
}

export function paiseToRupees(amountInPaise: number): number {
  if (!Number.isFinite(amountInPaise) || amountInPaise <= 0) return 0;
  return Math.round(amountInPaise) / 100;
}

export type RazorpayWebhookEventName =
  | 'payment.authorized'
  | 'payment.captured'
  | 'payment.failed'
  | 'order.paid'
  | 'refund.created'
  | 'refund.processed'
  | 'refund.failed';

export const WEBHOOK_SECURITY_CONTRACT = {
  signatureHeader: 'X-Razorpay-Signature',
  eventIdHeader: 'x-razorpay-event-id',
  verificationLocation: 'backend-only',
} as const;

export function isVerifiedCapturedOnlinePayment(result: {
  verified?: boolean;
  captured?: boolean;
  gatewayStatus?: RazorpayGatewayStatus;
  paymentStatus: PaymentStatus;
  payment?: PaymentInfo;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
}): boolean {
  if (result.verified === false) return false;
  if (result.paymentStatus !== 'Paid') return false;

  const gatewayStatus = result.gatewayStatus ?? result.payment?.gatewayStatus;
  if (
    gatewayStatus === 'authorized' ||
    gatewayStatus === 'created' ||
    gatewayStatus === 'failed'
  ) {
    return false;
  }
  if (result.captured === false) return false;

  const rzpOrderId = result.payment?.razorpayOrderId ?? result.razorpayOrderId;
  const rzpPaymentId = result.payment?.razorpayPaymentId ?? result.razorpayPaymentId;
  return Boolean(rzpOrderId && rzpPaymentId);
}

const PAYMENT_TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  Pending: ['Pending', 'Paid', 'Failed'],
  Failed: ['Failed', 'Paid'],
  Paid: ['Paid', 'Partially Refunded', 'Refunded'],
  'Partially Refunded': ['Partially Refunded', 'Refunded'],
  Refunded: ['Refunded'],
  'NOT CHARGED': ['NOT CHARGED'],
};

export function canTransitionPaymentStatus(
  currentStatus: PaymentStatus,
  nextStatus: PaymentStatus,
  currentEventCreatedAt?: number,
  incomingEventCreatedAt?: number
): boolean {
  if (
    currentEventCreatedAt !== undefined &&
    incomingEventCreatedAt !== undefined &&
    incomingEventCreatedAt < currentEventCreatedAt
  ) {
    return false;
  }
  return PAYMENT_TRANSITIONS[currentStatus].includes(nextStatus);
}

export function deriveRefundState(
  totalAmountPaise: number,
  totalRefundedPaise: number,
  refundInitiated = false
): {
  paymentStatus: Extract<PaymentStatus, 'Paid' | 'Partially Refunded' | 'Refunded'>;
  refundStatus: RefundStatus;
  refundType: RefundType;
  refundedAmount: number;
} {
  const safeTotal = Math.max(0, Math.round(totalAmountPaise));
  const safeRefunded = Math.max(0, Math.round(totalRefundedPaise));

  if (safeRefunded <= 0) {
    return {
      paymentStatus: 'Paid',
      refundStatus: refundInitiated ? 'Initiated' : 'None',
      refundType: 'None',
      refundedAmount: 0,
    };
  }

  if (safeTotal > 0 && safeRefunded < safeTotal) {
    return {
      paymentStatus: 'Partially Refunded',
      refundStatus: 'Partially Processed',
      refundType: 'Partial',
      refundedAmount: safeRefunded,
    };
  }

  return {
    paymentStatus: 'Refunded',
    refundStatus: 'Processed',
    refundType: 'Full',
    refundedAmount: safeTotal > 0 ? safeTotal : safeRefunded,
  };
}
