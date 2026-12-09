import type {
  Address,
  CartItem,
  Order,
  PaymentCurrency,
  PaymentInfo,
  PaymentStatus,
  RazorpayGatewayStatus,
  RefundStatus,
  RefundType,
} from '../types.ts';
import { ApiError, apiRequest, isApiConfigured } from './apiClient.ts';

const RAZORPAY_CHECKOUT_SCRIPT_URL = 'https://checkout.razorpay.com/v1/checkout.js';

/**
 * Only the PUBLIC Razorpay Key ID may ever be read on the client.
 * Key Secret and Webhook Secret must remain strictly on the backend server.
 */
export function getPublicRazorpayKeyId(): string {
  return (import.meta.env?.VITE_RAZORPAY_KEY_ID ?? '').trim();
}

export function isLiveRazorpayConfigured(): boolean {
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
// Backend API Contract DTOs
// ---------------------------------------------------------------------------

export interface CheckoutItemPayload {
  productId: string;
  packSize: CartItem['packSize'];
  quantity: number;
}

/**
 * Request sent to POST /api/payments/create-order.
 * Note: Frontend sends only product/variant/quantity & address; the backend
 * MUST calculate the authoritative payable amount in integer paise.
 */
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
  razorpayOrderId: string;
  /** Authoritative amount in integer paise computed on backend */
  amount: number;
  currency: PaymentCurrency;
  /** Public Razorpay Key ID supplied by backend or public config */
  keyId: string;
  customer?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  notes?: Record<string, string>;
}

export interface RazorpaySuccessPayload {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

export interface RazorpayFailurePayload {
  error?: {
    code?: string;
    description?: string;
    source?: string;
    step?: string;
    reason?: string;
    metadata?: {
      order_id?: string;
      payment_id?: string;
    };
  };
}

export interface RazorpayCheckoutOptions {
  key: string;
  amount: number;
  currency: PaymentCurrency;
  name: string;
  description: string;
  order_id: string;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  notes?: Record<string, string>;
  theme?: {
    color?: string;
  };
  retry?: {
    enabled: boolean;
    max_count?: number;
  };
  modal?: {
    ondismiss?: () => void;
    escape?: boolean;
    backdropclose?: boolean;
  };
  handler: (response: RazorpaySuccessPayload) => void;
}

export interface VerifyPaymentRequest {
  orderId: string;
  paymentId: string;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
}

export interface VerifyPaymentResponse {
  verified: boolean;
  /** True only when payment is captured at Razorpay (never on authorized alone) */
  captured?: boolean;
  gatewayStatus?: RazorpayGatewayStatus;
  paymentStatus: PaymentStatus;
  order: Order;
  payment: PaymentInfo;
  message?: string;
}

export interface PaymentStatusResponse {
  paymentId: string;
  orderId: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  captured?: boolean;
  gatewayStatus?: RazorpayGatewayStatus;
  paymentStatus: PaymentStatus;
  refundStatus?: RefundStatus;
  refundType?: RefundType;
  refundedAmount?: number;
  amount: number;
  currency: PaymentCurrency;
  updatedAt: string;
  order?: Order;
}

/**
 * Expected Razorpay webhook events processed strictly on the backend.
 * Signature verification (X-Razorpay-Signature HMAC-SHA256 over raw request body)
 * MUST happen exclusively on the backend using process.env.RAZORPAY_WEBHOOK_SECRET.
 */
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

/**
 * Ensures frontend only accepts a verified, captured payment as Paid.
 * Payments in 'authorized' state (before capture) must remain 'Pending'.
 */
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
  if (gatewayStatus === 'authorized' || gatewayStatus === 'created' || gatewayStatus === 'failed') {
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

/**
 * Guards against out-of-order or stale webhook events overwriting newer payment states.
 */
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

/**
 * Distinguishes partial refunds from full refunds in integer paise.
 * Never returns 'Refunded' when refunded paise is less than total order paise.
 */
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

export type RazorpayCheckoutOutcome =
  | { status: 'authorized'; payload: RazorpaySuccessPayload }
  | { status: 'cancelled'; message: string }
  | { status: 'failed'; message: string; code?: string };

interface RazorpayInstance {
  open: () => void;
  on: (
    event: 'payment.failed',
    handler: (response: RazorpayFailurePayload) => void
  ) => void;
}

interface RazorpayConstructor {
  new (options: RazorpayCheckoutOptions): RazorpayInstance;
}

declare global {
  interface Window {
    Razorpay?: RazorpayConstructor;
  }
}

let razorpayScriptPromise: Promise<void> | null = null;

export function loadRazorpayCheckoutScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Razorpay Checkout requires a browser environment.'));
  }
  if (window.Razorpay) {
    return Promise.resolve();
  }
  if (razorpayScriptPromise) {
    return razorpayScriptPromise;
  }

  razorpayScriptPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${RAZORPAY_CHECKOUT_SCRIPT_URL}"]`
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener(
        'error',
        () => {
          razorpayScriptPromise = null;
          reject(new Error('Unable to load Razorpay Checkout. Check your internet connection.'));
        },
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_CHECKOUT_SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      if (!window.Razorpay) {
        razorpayScriptPromise = null;
        reject(new Error('Razorpay Checkout initialized unexpectedly. Please retry.'));
        return;
      }
      resolve();
    };
    script.onerror = () => {
      razorpayScriptPromise = null;
      reject(new Error('Unable to load Razorpay Checkout. Please check your network and retry.'));
    };
    document.body.appendChild(script);
  });

  return razorpayScriptPromise;
}

/**
 * Opens Razorpay Standard Checkout modal and safely guards against duplicate
 * dismiss/failure/success callbacks within a single checkout attempt.
 */
export async function openRazorpayCheckout(
  orderSession: CreatePaymentOrderResponse
): Promise<RazorpayCheckoutOutcome> {
  await loadRazorpayCheckoutScript();

  const RazorpayCtor = window.Razorpay;
  if (!RazorpayCtor) {
    throw new Error('Razorpay Checkout SDK is unavailable.');
  }

  const publicKey = (orderSession.keyId || getPublicRazorpayKeyId()).trim();
  if (!publicKey) {
    throw new ApiError(
      'Razorpay public key ID is not configured.',
      500,
      'RAZORPAY_KEY_MISSING'
    );
  }

  return new Promise<RazorpayCheckoutOutcome>((resolve) => {
    let settled = false;

    const finish = (outcome: RazorpayCheckoutOutcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };

    const options: RazorpayCheckoutOptions = {
      key: publicKey,
      amount: orderSession.amount,
      currency: orderSession.currency,
      name: 'Barely Junk',
      description: `Order #${orderSession.orderId}`,
      order_id: orderSession.razorpayOrderId,
      prefill: orderSession.customer,
      notes: {
        orderId: orderSession.orderId,
        paymentId: orderSession.paymentId,
        ...(orderSession.notes ?? {}),
      },
      theme: {
        color: '#3a6b35',
      },
      retry: {
        enabled: true,
        max_count: 2,
      },
      modal: {
        escape: true,
        backdropclose: false,
        ondismiss: () => {
          finish({
            status: 'cancelled',
            message:
              'Payment checkout was closed before completion. Your cart and delivery address are saved.',
          });
        },
      },
      handler: (payload: RazorpaySuccessPayload) => {
        finish({
          status: 'authorized',
          payload,
        });
      },
    };

    const instance = new RazorpayCtor(options);

    instance.on('payment.failed', (failure: RazorpayFailurePayload) => {
      const description =
        failure.error?.description ||
        failure.error?.reason ||
        'Payment could not be completed. Please retry with another UPI, card, or net banking option.';
      finish({
        status: 'failed',
        message: description,
        code: failure.error?.code,
      });
    });

    instance.open();
  });
}

// ---------------------------------------------------------------------------
// Backend API Calls (no mock/fake verification implemented here)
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

export interface TestCheckoutResponse {
  order: Order;
  testMode: boolean;
}

export function createTestOrder(
  payload: CreatePaymentOrderRequest,
  signal?: AbortSignal
): Promise<TestCheckoutResponse> {
  return apiRequest<TestCheckoutResponse>('/api/orders/test-checkout', {
    method: 'POST',
    body: payload,
    signal,
  });
}

