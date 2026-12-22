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
  refundInitiated = false,
  refundFailed = false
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
      refundStatus: refundInitiated ? 'Initiated' : refundFailed ? 'Failed' : 'None',
      refundType: 'None',
      refundedAmount: 0,
    };
  }

  if (safeTotal > 0 && safeRefunded < safeTotal) {
    return {
      paymentStatus: 'Partially Refunded',
      refundStatus: refundInitiated ? 'Initiated' : 'Partially Processed',
      refundType: 'Partial',
      refundedAmount: safeRefunded,
    };
  }

  return {
    paymentStatus: 'Refunded',
    refundStatus: refundInitiated ? 'Initiated' : 'Processed',
    refundType: 'Full',
    refundedAmount: safeTotal > 0 ? safeTotal : safeRefunded,
  };
}

export type NormalizedRefundLedgerStatus =
  | 'PENDING'
  | 'ONHOLD'
  | 'SUCCESS'
  | 'FAILED'
  | 'CANCELLED';

export function normalizeRefundLedgerStatus(
  rawStatus?: string | null
): NormalizedRefundLedgerStatus {
  const normalized = (rawStatus ?? '').trim().toUpperCase();
  if (normalized === 'PENDING') return 'PENDING';
  if (normalized === 'ONHOLD' || normalized === 'ON_HOLD') return 'ONHOLD';
  if (normalized === 'FAILED') return 'FAILED';
  if (normalized === 'CANCELLED' || normalized === 'CANCELED') return 'CANCELLED';
  return 'SUCCESS';
}

export function isRefundLedgerStatusInFlight(
  status: NormalizedRefundLedgerStatus
): boolean {
  return status === 'PENDING' || status === 'ONHOLD';
}

export function isRefundLedgerStatusTerminalFailure(
  status: NormalizedRefundLedgerStatus
): boolean {
  return status === 'FAILED' || status === 'CANCELLED';
}

export interface UpsertRefundLedgerInput {
  refundId: string;
  cfRefundId?: string | null;
  amountPaise: number;
  status: NormalizedRefundLedgerStatus;
  source: import('./types.ts').RefundLedgerSource;
  reason?: string | null;
  arn?: string | null;
  actorEmail?: string | null;
  nowIso: string;
}

/**
 * Merges a refund status update into the per-payment refund ledger without
 * double-counting or allowing stale in-flight statuses to downgrade terminal ones.
 */
export function upsertRefundLedgerEntry(
  existingRecords: readonly import('./types.ts').RefundLedgerEntry[] | undefined,
  input: UpsertRefundLedgerInput
): {
  records: import('./types.ts').RefundLedgerEntry[];
  changed: boolean;
  previousStatus: NormalizedRefundLedgerStatus | null;
  effectiveStatus: NormalizedRefundLedgerStatus;
} {
  const records = (existingRecords ?? []).map((entry) => ({ ...entry }));
  const targetId = input.refundId.trim();
  const safeAmount = Math.max(0, Math.round(input.amountPaise));
  const idx = records.findIndex((entry) => entry.refundId === targetId);

  if (idx === -1) {
    records.push({
      refundId: targetId,
      cfRefundId: input.cfRefundId ?? null,
      amountPaise: safeAmount,
      status: input.status,
      source: input.source,
      reason: input.reason?.trim() || null,
      arn: input.arn?.trim() || null,
      actorEmail: input.actorEmail?.trim() || null,
      createdAt: input.nowIso,
      updatedAt: input.nowIso,
      settledAt: input.status === 'SUCCESS' ? input.nowIso : null,
    });
    return {
      records,
      changed: true,
      previousStatus: null,
      effectiveStatus: input.status,
    };
  }

  const current = records[idx];
  const prevStatus = current.status;

  // Never downgrade a settled refund to PENDING/ONHOLD/FAILED/CANCELLED
  if (prevStatus === 'SUCCESS' && input.status !== 'SUCCESS') {
    return {
      records,
      changed: false,
      previousStatus: prevStatus,
      effectiveStatus: prevStatus,
    };
  }

  // Never downgrade a terminal failure back to PENDING/ONHOLD
  if (isRefundLedgerStatusTerminalFailure(prevStatus) && isRefundLedgerStatusInFlight(input.status)) {
    return {
      records,
      changed: false,
      previousStatus: prevStatus,
      effectiveStatus: prevStatus,
    };
  }

  const nextAmount =
    safeAmount > 0
      ? safeAmount
      : Math.max(0, Math.round(current.amountPaise));
  const nextCfRefundId = input.cfRefundId ?? current.cfRefundId ?? null;
  const nextReason = input.reason?.trim() || current.reason || null;
  const nextArn = input.arn?.trim() || current.arn || null;
  const nextActorEmail = input.actorEmail?.trim() || current.actorEmail || null;
  const nextSettledAt =
    input.status === 'SUCCESS' ? current.settledAt || input.nowIso : current.settledAt ?? null;

  const changed =
    prevStatus !== input.status ||
    current.amountPaise !== nextAmount ||
    (current.arn ?? null) !== nextArn ||
    (current.cfRefundId ?? null) !== nextCfRefundId;

  records[idx] = {
    ...current,
    cfRefundId: nextCfRefundId,
    amountPaise: nextAmount,
    status: input.status,
    reason: nextReason,
    arn: nextArn,
    actorEmail: nextActorEmail,
    updatedAt: changed ? input.nowIso : current.updatedAt,
    settledAt: nextSettledAt,
  };

  return {
    records,
    changed,
    previousStatus: prevStatus,
    effectiveStatus: input.status,
  };
}

/**
 * Computes authoritative payment refund totals and status from the durable ledger.
 * Excludes FAILED/CANCELLED attempts so rolled-back refunds restore refundable balance.
 */
export function reconcilePaymentRefundLedger(params: {
  totalAmountPaise: number;
  records: readonly import('./types.ts').RefundLedgerEntry[];
}): ReturnType<typeof deriveRefundState> & {
  settledAmountPaise: number;
  pendingAmountPaise: number;
  hasInFlightRefund: boolean;
  hasFailedRefund: boolean;
} {
  let activePaise = 0;
  let settledPaise = 0;
  let pendingPaise = 0;
  let hasFailedRefund = false;

  for (const entry of params.records) {
    const amt = Math.max(0, Math.round(entry.amountPaise));
    if (entry.status === 'SUCCESS') {
      activePaise += amt;
      settledPaise += amt;
    } else if (entry.status === 'PENDING' || entry.status === 'ONHOLD') {
      activePaise += amt;
      pendingPaise += amt;
    } else if (entry.status === 'FAILED' || entry.status === 'CANCELLED') {
      hasFailedRefund = true;
    }
  }

  const safeTotal = Math.max(0, Math.round(params.totalAmountPaise));
  const cappedActive = safeTotal > 0 ? Math.min(safeTotal, activePaise) : activePaise;
  const hasInFlightRefund = pendingPaise > 0;
  const derived = deriveRefundState(
    safeTotal,
    cappedActive,
    hasInFlightRefund,
    hasFailedRefund && cappedActive === 0
  );

  return {
    ...derived,
    settledAmountPaise: safeTotal > 0 ? Math.min(safeTotal, settledPaise) : settledPaise,
    pendingAmountPaise: pendingPaise,
    hasInFlightRefund,
    hasFailedRefund,
  };
}
