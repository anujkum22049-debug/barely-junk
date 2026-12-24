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
  if (normalized === 'SUCCESS') return 'SUCCESS';
  if (normalized === 'ONHOLD' || normalized === 'ON_HOLD') return 'ONHOLD';
  if (normalized === 'FAILED') return 'FAILED';
  if (normalized === 'CANCELLED' || normalized === 'CANCELED') return 'CANCELLED';
  return 'PENDING';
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
  /** Optional webhook/event epoch timestamp (seconds) for per-refund monotonic ordering */
  eventCreatedAt?: number | null;
}

function normalizeEpochSeconds(value?: number | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : null;
}

/**
 * Merges a refund status update into the per-payment refund ledger without
 * double-counting or allowing stale in-flight/out-of-order statuses to overwrite newer ones.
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
  const incomingEventCreatedAt = normalizeEpochSeconds(input.eventCreatedAt);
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
      ...(incomingEventCreatedAt !== null ? { lastEventCreatedAt: incomingEventCreatedAt } : {}),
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
  const currentEventCreatedAt = normalizeEpochSeconds(current.lastEventCreatedAt);

  // Reject strictly older out-of-order events for the same refundId
  // (Same-second events remain allowed so rapid PENDING -> SUCCESS / FAILED settle cleanly.)
  if (
    currentEventCreatedAt !== null &&
    incomingEventCreatedAt !== null &&
    incomingEventCreatedAt < currentEventCreatedAt
  ) {
    return {
      records,
      changed: false,
      previousStatus: prevStatus,
      effectiveStatus: prevStatus,
    };
  }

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

  // Prevent invalid FAILED <-> CANCELLED terminal status flips
  if (
    isRefundLedgerStatusTerminalFailure(prevStatus) &&
    isRefundLedgerStatusTerminalFailure(input.status) &&
    prevStatus !== input.status
  ) {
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
  const nextLastEventCreatedAt =
    currentEventCreatedAt !== null && incomingEventCreatedAt !== null
      ? Math.max(currentEventCreatedAt, incomingEventCreatedAt)
      : incomingEventCreatedAt ?? currentEventCreatedAt;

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
    ...(nextLastEventCreatedAt !== null ? { lastEventCreatedAt: nextLastEventCreatedAt } : {}),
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

export interface RefundBalanceInput {
  amountPaise: number;
  refundedAmountPaise?: number | null;
  refundStatus?: RefundStatus | string | null;
  refundType?: RefundType | string | null;
  pendingRefundId?: string | null;
  pendingRefundAmountPaise?: number | null;
  refundRecords?: readonly import('./types.ts').RefundLedgerEntry[] | null;
}

export interface RefundBalanceBreakdown {
  totalPaise: number;
  settledPaise: number;
  pendingPaise: number;
  activePaise: number;
  remainingRefundablePaise: number;
  hasInFlightRefund: boolean;
  inFlightRefundId: string | null;
  inFlightAmountPaise: number;
  hasFailedRefund: boolean;
  latestFailedAmountPaise: number;
  isFullRefundPending: boolean;
  isFullRefundSettled: boolean;
}

/**
 * Authoritatively computes settled, pending, active, and remaining refundable balances
 * from the durable refundRecords ledger (with safe fallback for legacy pre-ledger orders).
 */
export function getRefundBalanceBreakdown(
  input: RefundBalanceInput
): RefundBalanceBreakdown {
  const totalPaise = Math.max(0, Math.round(input.amountPaise || 0));
  const records = Array.isArray(input.refundRecords) ? input.refundRecords : [];
  const pendingIdProp = input.pendingRefundId?.trim() || null;

  let settledPaise = 0;
  let pendingPaise = 0;
  let inFlightEntry: import('./types.ts').RefundLedgerEntry | undefined;
  let latestFailedEntry: import('./types.ts').RefundLedgerEntry | undefined;

  if (records.length > 0) {
    for (const entry of records) {
      const amt = Math.max(0, Math.round(entry.amountPaise || 0));
      if (entry.status === 'SUCCESS') {
        settledPaise += amt;
      } else if (entry.status === 'PENDING' || entry.status === 'ONHOLD') {
        pendingPaise += amt;
        if (!inFlightEntry) inFlightEntry = entry;
      } else if (entry.status === 'FAILED' || entry.status === 'CANCELLED') {
        if (
          !latestFailedEntry ||
          entry.updatedAt.localeCompare(latestFailedEntry.updatedAt) >= 0
        ) {
          latestFailedEntry = entry;
        }
      }
    }

    // Include untracked pendingRefundId intent if not yet recorded in refundRecords
    const pendingTrackedInLedger =
      pendingIdProp && records.some((entry) => entry.refundId === pendingIdProp);
    if (pendingIdProp && !pendingTrackedInLedger) {
      const untrackedAmt = Math.max(0, Math.round(input.pendingRefundAmountPaise || 0));
      pendingPaise += untrackedAmt;
    }
  } else {
    const legacyRefunded = Math.max(0, Math.round(input.refundedAmountPaise || 0));
    const pendingAmtProp = Math.max(0, Math.round(input.pendingRefundAmountPaise || 0));
    if (input.refundStatus === 'Initiated' || Boolean(pendingIdProp)) {
      pendingPaise = pendingAmtProp > 0 ? pendingAmtProp : legacyRefunded;
      settledPaise = Math.max(0, legacyRefunded - pendingPaise);
    } else if (input.refundStatus === 'Failed') {
      settledPaise = 0;
      pendingPaise = 0;
    } else {
      settledPaise = legacyRefunded;
    }
  }

  const cappedSettled = totalPaise > 0 ? Math.min(totalPaise, settledPaise) : settledPaise;
  const activePaise =
    totalPaise > 0 ? Math.min(totalPaise, cappedSettled + pendingPaise) : cappedSettled + pendingPaise;
  const remainingRefundablePaise = Math.max(0, totalPaise - activePaise);

  const hasInFlightRefund =
    Boolean(inFlightEntry) ||
    Boolean(pendingIdProp) ||
    input.refundStatus === 'Initiated';
  const inFlightRefundId = inFlightEntry?.refundId ?? pendingIdProp ?? null;
  const inFlightAmountPaise =
    inFlightEntry?.amountPaise ??
    (input.pendingRefundAmountPaise ? Math.max(0, Math.round(input.pendingRefundAmountPaise)) : 0) ??
    pendingPaise;

  const hasFailedRefund =
    Boolean(latestFailedEntry) || input.refundStatus === 'Failed';
  const latestFailedAmountPaise = latestFailedEntry
    ? Math.max(0, Math.round(latestFailedEntry.amountPaise || 0))
    : 0;

  const isFullRefundSettled = totalPaise > 0 && cappedSettled >= totalPaise;
  const isFullRefundPending =
    hasInFlightRefund &&
    !isFullRefundSettled &&
    ((totalPaise > 0 && activePaise >= totalPaise) ||
      (totalPaise > 0 && inFlightAmountPaise >= totalPaise - cappedSettled) ||
      input.refundType === 'Full');

  return {
    totalPaise,
    settledPaise: cappedSettled,
    pendingPaise,
    activePaise,
    remainingRefundablePaise,
    hasInFlightRefund,
    inFlightRefundId,
    inFlightAmountPaise: inFlightAmountPaise || pendingPaise,
    hasFailedRefund,
    latestFailedAmountPaise,
    isFullRefundPending,
    isFullRefundSettled,
  };
}

export type RefundDisplayStatusLabel =
  | 'Full Refund Initiated'
  | 'Full Refund Processed'
  | 'Full Refund Failed'
  | 'Partial Refund Initiated'
  | 'Partial Refund Processed'
  | 'Partial Refund Failed';

export interface RefundDisplayStatusInfo {
  label: RefundDisplayStatusLabel;
  tone: 'pending' | 'settled' | 'failed';
  isPending: boolean;
  isSettledFull: boolean;
  isSettledPartial: boolean;
  isFailed: boolean;
  /** True when UI must NOT show a settled "Refunded" badge yet */
  hideSettledPaymentBadge: boolean;
}

/**
 * Produces unambiguous human-readable refund status labels ensuring a pending
 * refund is NEVER displayed as a settled "Refunded" order before Cashfree confirms SUCCESS.
 */
export function getRefundDisplayStatus(
  input: RefundBalanceInput
): RefundDisplayStatusInfo | null {
  const b = getRefundBalanceBreakdown(input);

  if (b.isFullRefundPending) {
    return {
      label: 'Full Refund Initiated',
      tone: 'pending',
      isPending: true,
      isSettledFull: false,
      isSettledPartial: false,
      isFailed: false,
      hideSettledPaymentBadge: true,
    };
  }

  if (b.hasInFlightRefund) {
    return {
      label: 'Partial Refund Initiated',
      tone: 'pending',
      isPending: true,
      isSettledFull: false,
      isSettledPartial: false,
      isFailed: false,
      hideSettledPaymentBadge: true,
    };
  }

  if (b.isFullRefundSettled) {
    return {
      label: 'Full Refund Processed',
      tone: 'settled',
      isPending: false,
      isSettledFull: true,
      isSettledPartial: false,
      isFailed: false,
      hideSettledPaymentBadge: false,
    };
  }

  if (b.settledPaise > 0) {
    return {
      label: 'Partial Refund Processed',
      tone: 'settled',
      isPending: false,
      isSettledFull: false,
      isSettledPartial: true,
      isFailed: false,
      hideSettledPaymentBadge: false,
    };
  }

  if (b.hasFailedRefund) {
    const isFullFailure =
      input.refundType === 'Full' ||
      (b.totalPaise > 0 && b.latestFailedAmountPaise >= b.totalPaise) ||
      b.latestFailedAmountPaise === 0;
    return {
      label: isFullFailure ? 'Full Refund Failed' : 'Partial Refund Failed',
      tone: 'failed',
      isPending: false,
      isSettledFull: false,
      isSettledPartial: false,
      isFailed: true,
      hideSettledPaymentBadge: true,
    };
  }

  return null;
}
