import type {
  Address,
  CartItem,
  GatewayLifecycleStatus,
  Order,
  PaymentCurrency,
  PaymentInfo,
  PaymentStatus,
  RefundStatus,
  RefundType,
} from '../types.ts';
import { apiRequest, isApiConfigured } from './apiClient.ts';

export const CASHFREE_SDK_SCRIPT_URL = 'https://sdk.cashfree.com/js/v3/cashfree.js';

export function isLiveCashfreeConfigured(): boolean {
  return isApiConfigured();
}

export function rupeesToPaise(amountInRupees: number): number {
  if (!Number.isFinite(amountInRupees) || amountInRupees <= 0) return 0;
  return Math.round(amountInRupees * 100);
}

export function paiseToRupees(amountInPaise: number): number {
  if (!Number.isFinite(amountInPaise) || amountInPaise <= 0) return 0;
  return Math.round(amountInPaise) / 100;
}

export function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `chk_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

// ---------------------------------------------------------------------------
// Backend API Contract DTOs (Cashfree Production Only)
// ---------------------------------------------------------------------------

export interface CheckoutItemPayload {
  productId: string;
  packSize: CartItem['packSize'];
  quantity: number;
}

export interface CreatePaymentOrderRequest {
  items: CheckoutItemPayload[];
  addressId?: string;
  address: Address;
  currency: PaymentCurrency;
  idempotencyKey: string;
}

export interface CreatePaymentOrderResponse {
  orderId: string;
  paymentId: string;
  cashfreeOrderId: string;
  cfOrderId?: string;
  paymentSessionId: string;
  /** Authoritative amount in integer paise computed on backend */
  amount: number;
  currency: PaymentCurrency;
  environment: 'production';
  reservationExpiresAt?: string;
}

export interface VerifyPaymentRequest {
  orderId?: string;
  paymentId?: string;
  cashfreeOrderId: string;
}

export interface VerifyPaymentResponse {
  verified: boolean;
  /** True only when payment is verified as SUCCESS at Cashfree Production */
  captured?: boolean;
  gatewayStatus?: GatewayLifecycleStatus;
  paymentStatus: PaymentStatus;
  order: Order;
  payment: PaymentInfo;
  message?: string;
}

export interface PaymentStatusResponse {
  paymentId: string;
  orderId: string;
  cashfreeOrderId: string | null;
  cfOrderId?: string | null;
  cashfreePaymentId: string | null;
  captured?: boolean;
  gatewayStatus?: GatewayLifecycleStatus;
  paymentStatus: PaymentStatus;
  refundStatus?: RefundStatus;
  refundType?: RefundType;
  refundedAmount?: number;
  amount: number;
  currency: PaymentCurrency;
  updatedAt: string;
  order?: Order;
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

/**
 * Ensures frontend only accepts a backend-verified captured Cashfree payment as Paid.
 */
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

// ---------------------------------------------------------------------------
// Cashfree JS SDK v3 (Production Only)
// ---------------------------------------------------------------------------

export type CashfreeCheckoutOutcome =
  | { status: 'completed'; cashfreeOrderId: string }
  | { status: 'redirecting'; cashfreeOrderId: string }
  | { status: 'cancelled'; message: string; cashfreeOrderId: string }
  | { status: 'failed'; message: string; cashfreeOrderId: string; code?: string };

interface CashfreeSdkCheckoutResult {
  error?: {
    message?: string;
    code?: string;
    type?: string;
  };
  redirect?: boolean;
  paymentDetails?: {
    paymentMessage?: string;
  };
}

interface CashfreeInstance {
  checkout: (options: {
    paymentSessionId: string;
    redirectTarget?: '_self' | '_blank' | '_top' | '_modal';
  }) => Promise<CashfreeSdkCheckoutResult>;
}

type CashfreeFactory = (config: { mode: 'production' }) => CashfreeInstance;

declare global {
  interface Window {
    Cashfree?: CashfreeFactory;
  }
}

let cashfreeScriptPromise: Promise<void> | null = null;

export function loadCashfreeCheckoutScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Cashfree Checkout requires a browser environment.'));
  }
  if (window.Cashfree) {
    return Promise.resolve();
  }
  if (cashfreeScriptPromise) {
    return cashfreeScriptPromise;
  }

  cashfreeScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${CASHFREE_SDK_SCRIPT_URL}"]`
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          cashfreeScriptPromise = null;
          reject(new Error('Unable to load Cashfree Checkout. Check your internet connection.'));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = CASHFREE_SDK_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      if (!window.Cashfree) {
        cashfreeScriptPromise = null;
        reject(new Error('Cashfree Checkout initialized unexpectedly. Please retry.'));
        return;
      }
      resolve();
    };
    script.onerror = () => {
      cashfreeScriptPromise = null;
      reject(new Error('Unable to load Cashfree Checkout. Please check your network and retry.'));
    };
    document.body.appendChild(script);
  });

  return cashfreeScriptPromise;
}

/**
 * Opens Cashfree Production Drop-in Modal using server-issued paymentSessionId.
 * Never trusts client-side result alone; caller always verifies server-side via /api/payments/verify.
 */
export async function openCashfreeCheckout(
  orderSession: CreatePaymentOrderResponse
): Promise<CashfreeCheckoutOutcome> {
  if (orderSession.environment !== 'production' || !orderSession.paymentSessionId) {
    throw new Error('Cashfree Production payment session is unavailable.');
  }

  await loadCashfreeCheckoutScript();

  const cashfreeFactory = window.Cashfree;
  if (!cashfreeFactory) {
    throw new Error('Cashfree Checkout SDK is unavailable.');
  }

  const cashfree = cashfreeFactory({ mode: 'production' });
  const result = await cashfree.checkout({
    paymentSessionId: orderSession.paymentSessionId,
    redirectTarget: '_modal',
  });

  if (result?.redirect) {
    return {
      status: 'redirecting',
      cashfreeOrderId: orderSession.cashfreeOrderId,
    };
  }

  if (result?.paymentDetails) {
    return {
      status: 'completed',
      cashfreeOrderId: orderSession.cashfreeOrderId,
    };
  }

  if (result?.error) {
    const msg = (result.error.message || '').trim();
    const isCancel =
      result.error.code === 'action_cancelled' ||
      /cancel|closed|dismiss|abort/i.test(msg);
    if (isCancel) {
      return {
        status: 'cancelled',
        cashfreeOrderId: orderSession.cashfreeOrderId,
        message:
          'Payment checkout was closed before completion. Your cart and delivery address are saved.',
      };
    }
    return {
      status: 'failed',
      cashfreeOrderId: orderSession.cashfreeOrderId,
      code: result.error.code,
      message:
        msg ||
        'Payment could not be completed. Please retry with another UPI, card, or net banking option.',
    };
  }

  return {
    status: 'cancelled',
    cashfreeOrderId: orderSession.cashfreeOrderId,
    message:
      'Payment checkout was closed before completion. Your cart and delivery address are saved.',
  };
}

// ---------------------------------------------------------------------------
// Backend API Calls (strict server verification only)
// ---------------------------------------------------------------------------

export function createPaymentOrder(
  payload: CreatePaymentOrderRequest,
  signal?: AbortSignal
): Promise<CreatePaymentOrderResponse> {
  return apiRequest<CreatePaymentOrderResponse>('/api/payments/create-order', {
    method: 'POST',
    body: payload,
    signal,
  });
}

export function verifyPayment(
  payload: VerifyPaymentRequest,
  signal?: AbortSignal
): Promise<VerifyPaymentResponse> {
  return apiRequest<VerifyPaymentResponse>('/api/payments/verify', {
    method: 'POST',
    body: payload,
    signal,
  });
}

export function getPaymentStatus(
  paymentId: string,
  signal?: AbortSignal
): Promise<PaymentStatusResponse> {
  return apiRequest<PaymentStatusResponse>(
    `/api/payments/${encodeURIComponent(paymentId)}/status`,
    {
      method: 'GET',
      signal,
    }
  );
}
