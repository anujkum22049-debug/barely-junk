import type {
  GatewayLifecycleStatus,
  PaymentInfo,
  PaymentStatus,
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

export type CashfreeWebhookEventName =
  | 'PAYMENT_SUCCESS_WEBHOOK'
  | 'PAYMENT_FAILED_WEBHOOK'
  | 'PAYMENT_USER_DROPPED_WEBHOOK'
  | 'REFUND_STATUS_WEBHOOK';

export const WEBHOOK_SECURITY_CONTRACT = {
  signatureHeader: 'x-webhook-signature',
  timestampHeader: 'x-webhook-timestamp',
  idempotencyHeader: 'x-idempotency-key',
  verificationLocation: 'backend-only',
} as const;

export function isVerifiedCapturedOnlinePayment(result: {
  verified?: boolean;
  captured?: boolean;
  gatewayStatus?: GatewayLifecycleStatus;
  paymentStatus: PaymentStatus;
  payment?: PaymentInfo;
  cashfreeOrderId?: string | null;
  cashfreePaymentId?: string | null;
}): boolean {
  if (result.verified === false) return false;
  if (result.paymentStatus !== 'Paid') return false;

  const gatewayStatus = result.gatewayStatus ?? result.payment?.gatewayStatus;
  if (
    gatewayStatus === 'ACTIVE' ||
    gatewayStatus === 'PENDING' ||
    gatewayStatus === 'FAILED' ||
    gatewayStatus === 'USER_DROPPED' ||
    gatewayStatus === 'CANCELLED' ||
    gatewayStatus === 'authorized' ||
    gatewayStatus === 'created' ||
    gatewayStatus === 'failed'
  ) {
    return false;
  }
  if (result.captured === false) return false;

  const cfOrderId = result.payment?.cashfreeOrderId ?? result.cashfreeOrderId;
  const cfPaymentId = result.payment?.cashfreePaymentId ?? result.cashfreePaymentId;
  return Boolean(cfOrderId && cfPaymentId);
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
