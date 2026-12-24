import crypto from 'node:crypto';
import { rupeesToPaise } from '../../../shared/paymentMath.ts';
import { CashfreeApiError } from './config.ts';

export interface PendingRefundRecord {
  pendingRefundId?: string | null;
  pendingRefundAmountPaise?: number | null;
  pendingRefundReason?: string | null;
  pendingRefundCreatedAt?: string | null;
}

export interface PendingRefundClaim {
  pendingRefundId: string;
  pendingRefundAmountPaise: number;
  pendingRefundReason: string | null;
  pendingRefundCreatedAt: string;
}

export interface GatewayRefundStatusSnapshot {
  refundId?: string;
  cfRefundId?: string | number;
  refundStatus?: string;
  refundAmount?: number;
  refundArn?: string;
}

export interface IdempotentRefundStore {
  recordPendingRefund(
    claim: PendingRefundClaim
  ): Promise<{ claimed: true } | { claimed: false; existing: PendingRefundRecord }>;
  clearPendingRefund(refundId: string): Promise<void>;
  fetchGatewayRefundStatus?: (params: {
    cashfreeOrderId: string;
    refundId: string;
  }) => Promise<GatewayRefundStatusSnapshot | null>;
  issueGatewayRefund: (params: {
    cashfreeOrderId: string;
    cashfreePaymentId: string;
    amountPaise: number;
    reason?: string;
    refundId?: string;
  }) => Promise<{
    refundId: string;
    cfRefundId?: string | number;
    refundStatus?: string;
    refundArn?: string;
  }>;
}

export type IdempotentRefundOutcome =
  | {
      ok: true;
      refundId: string;
      cfRefundId?: string | null;
      amountPaise: number;
      reconciled: boolean;
      gatewayRefundPending: boolean;
      gatewayRefundStatus: 'SUCCESS' | 'PENDING' | 'ONHOLD';
      arn?: string | null;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
    };

function normalizeRefundStatus(raw: string | undefined): string {
  return (raw ?? '').trim().toUpperCase();
}

function isGatewayRefundConfirmedOrInFlight(rawStatus: string): boolean {
  return rawStatus === 'SUCCESS' || rawStatus === 'PENDING' || rawStatus === 'ONHOLD';
}

function isGatewayRefundTerminalFailure(rawStatus: string): boolean {
  return rawStatus === 'FAILED' || rawStatus === 'CANCELLED' || rawStatus === 'CANCELED';
}

function toGatewayRefundStatus(rawStatus: string): 'SUCCESS' | 'PENDING' | 'ONHOLD' {
  if (rawStatus === 'SUCCESS') return 'SUCCESS';
  if (rawStatus === 'ONHOLD' || rawStatus === 'ON_HOLD') return 'ONHOLD';
  return 'PENDING';
}

function isNotFoundGatewayError(err: unknown): boolean {
  if (err instanceof CashfreeApiError) {
    return err.status === 404;
  }
  if (err && typeof err === 'object' && 'status' in err) {
    return Number((err as { status?: unknown }).status) === 404;
  }
  return false;
}

function isDeterministicClientRejection(err: unknown): boolean {
  if (err instanceof CashfreeApiError) {
    return (
      err.status >= 400 &&
      err.status < 500 &&
      err.status !== 408 &&
      err.status !== 409 &&
      err.status !== 429
    );
  }
  if (err && typeof err === 'object' && 'status' in err) {
    const status = Number((err as { status?: unknown }).status);
    return status >= 400 && status < 500 && status !== 408 && status !== 409 && status !== 429;
  }
  return false;
}

function isTimeoutError(err: unknown): boolean {
  if (err instanceof CashfreeApiError) {
    return err.status === 504 || err.code === 'CASHFREE_TIMEOUT';
  }
  return false;
}

async function inspectExistingPendingRefund(
  store: IdempotentRefundStore,
  cashfreeOrderId: string,
  existing: PendingRefundRecord
): Promise<
  | {
      action: 'recovered';
      refundId: string;
      cfRefundId: string | null;
      amountPaise: number;
      gatewayRefundPending: boolean;
      gatewayRefundStatus: 'SUCCESS' | 'PENDING' | 'ONHOLD';
      arn: string | null;
    }
  | { action: 'cleared' }
  | { action: 'fail'; status: number; code: string; message: string }
> {
  const existingId = existing.pendingRefundId?.trim();
  const existingAmount = existing.pendingRefundAmountPaise ?? 0;
  if (!existingId || existingAmount <= 0) {
    if (existingId) {
      await store.clearPendingRefund(existingId).catch(() => undefined);
    }
    return { action: 'cleared' };
  }

  if (!store.fetchGatewayRefundStatus) {
    return {
      action: 'fail',
      status: 409,
      code: 'REFUND_RECONCILIATION_REQUIRED',
      message: `A prior refund attempt (${existingId}) is pending reconciliation with Cashfree. Please check Cashfree status before issuing another refund.`,
    };
  }

  try {
    const snapshot = await store.fetchGatewayRefundStatus({
      cashfreeOrderId,
      refundId: existingId,
    });
    const rawStatus = normalizeRefundStatus(snapshot?.refundStatus);

    if (snapshot && isGatewayRefundConfirmedOrInFlight(rawStatus)) {
      const recoveredAmount =
        typeof snapshot.refundAmount === 'number' &&
        Number.isFinite(snapshot.refundAmount) &&
        snapshot.refundAmount > 0
          ? rupeesToPaise(snapshot.refundAmount)
          : existingAmount;
      const gatewayRefundStatus = toGatewayRefundStatus(rawStatus);
      return {
        action: 'recovered',
        refundId: snapshot.refundId?.trim() || existingId,
        cfRefundId: snapshot.cfRefundId !== undefined ? String(snapshot.cfRefundId) : null,
        amountPaise: recoveredAmount,
        gatewayRefundPending: gatewayRefundStatus !== 'SUCCESS',
        gatewayRefundStatus,
        arn: snapshot.refundArn?.trim() || null,
      };
    }

    if (!snapshot || isGatewayRefundTerminalFailure(rawStatus)) {
      await store.clearPendingRefund(existingId);
      return { action: 'cleared' };
    }

    return {
      action: 'fail',
      status: 502,
      code: 'REFUND_RECONCILIATION_REQUIRED',
      message: `Prior refund (${existingId}) returned ambiguous Cashfree status (${rawStatus || 'UNKNOWN'}). Verify on Cashfree before retrying.`,
    };
  } catch (err) {
    if (isNotFoundGatewayError(err)) {
      await store.clearPendingRefund(existingId);
      return { action: 'cleared' };
    }

    return {
      action: 'fail',
      status: isTimeoutError(err) ? 504 : 502,
      code: 'REFUND_RECONCILIATION_REQUIRED',
      message: `Unable to reconcile prior refund (${existingId}) with Cashfree: ${
        err instanceof Error ? err.message : 'gateway check failed'
      }. Retry shortly; duplicate refunds are blocked.`,
    };
  }
}

/**
 * Executes a Cashfree refund with persisted pending-refund intent so network timeouts
 * or crash windows between Cashfree POST /refunds and MongoDB commit can be reconciled
 * safely without double-refunding the customer.
 */
export async function executeIdempotentCashfreeRefund(
  store: IdempotentRefundStore,
  params: {
    cashfreeOrderId: string;
    cashfreePaymentId: string;
    amountPaise: number;
    reason?: string;
    existingPending?: PendingRefundRecord | null;
    nowIso?: string;
  }
): Promise<IdempotentRefundOutcome> {
  const nowIso = params.nowIso ?? new Date().toISOString();

  if (params.existingPending?.pendingRefundId) {
    const inspected = await inspectExistingPendingRefund(
      store,
      params.cashfreeOrderId,
      params.existingPending
    );
    if (inspected.action === 'recovered') {
      return {
        ok: true,
        refundId: inspected.refundId,
        cfRefundId: inspected.cfRefundId,
        amountPaise: inspected.amountPaise,
        reconciled: true,
        gatewayRefundPending: inspected.gatewayRefundPending,
        gatewayRefundStatus: inspected.gatewayRefundStatus,
        arn: inspected.arn,
      };
    }
    if (inspected.action === 'fail') {
      return {
        ok: false,
        status: inspected.status,
        code: inspected.code,
        message: inspected.message,
      };
    }
  }

  const refundId = `cfref_${crypto.randomBytes(8).toString('hex')}`;
  const claimResult = await store.recordPendingRefund({
    pendingRefundId: refundId,
    pendingRefundAmountPaise: params.amountPaise,
    pendingRefundReason: params.reason?.trim() || null,
    pendingRefundCreatedAt: nowIso,
  });

  if (!claimResult.claimed) {
    const inspected = await inspectExistingPendingRefund(
      store,
      params.cashfreeOrderId,
      claimResult.existing
    );
    if (inspected.action === 'recovered') {
      return {
        ok: true,
        refundId: inspected.refundId,
        cfRefundId: inspected.cfRefundId,
        amountPaise: inspected.amountPaise,
        reconciled: true,
        gatewayRefundPending: inspected.gatewayRefundPending,
        gatewayRefundStatus: inspected.gatewayRefundStatus,
        arn: inspected.arn,
      };
    }
    if (inspected.action === 'fail') {
      return {
        ok: false,
        status: inspected.status,
        code: inspected.code,
        message: inspected.message,
      };
    }

    const retryClaim = await store.recordPendingRefund({
      pendingRefundId: refundId,
      pendingRefundAmountPaise: params.amountPaise,
      pendingRefundReason: params.reason?.trim() || null,
      pendingRefundCreatedAt: nowIso,
    });
    if (!retryClaim.claimed) {
      return {
        ok: false,
        status: 409,
        code: 'REFUND_IN_PROGRESS',
        message: 'Another refund attempt is already recorded for this payment.',
      };
    }
  }

  try {
    const cfRefund = await store.issueGatewayRefund({
      cashfreeOrderId: params.cashfreeOrderId,
      cashfreePaymentId: params.cashfreePaymentId,
      amountPaise: params.amountPaise,
      reason: params.reason,
      refundId,
    });
    const rawStatus = normalizeRefundStatus(cfRefund.refundStatus);
    if (isGatewayRefundTerminalFailure(rawStatus)) {
      await store.clearPendingRefund(refundId).catch(() => undefined);
      return {
        ok: false,
        status: 502,
        code: 'CASHFREE_REFUND_FAILED',
        message: 'Cashfree marked the refund attempt as failed. You may safely retry.',
      };
    }
    const gatewayRefundStatus = toGatewayRefundStatus(rawStatus);
    return {
      ok: true,
      refundId: cfRefund.refundId?.trim() || refundId,
      cfRefundId: cfRefund.cfRefundId !== undefined ? String(cfRefund.cfRefundId) : null,
      amountPaise: params.amountPaise,
      reconciled: false,
      gatewayRefundPending: gatewayRefundStatus !== 'SUCCESS',
      gatewayRefundStatus,
      arn: cfRefund.refundArn?.trim() || null,
    };
  } catch (err) {
    if (isDeterministicClientRejection(err) && !isNotFoundGatewayError(err)) {
      await store.clearPendingRefund(refundId).catch(() => undefined);
      return {
        ok: false,
        status: err instanceof CashfreeApiError ? err.status : 400,
        code: 'CASHFREE_REFUND_REJECTED',
        message: err instanceof Error ? err.message : 'Cashfree rejected the refund request.',
      };
    }

    if (store.fetchGatewayRefundStatus) {
      try {
        const snapshot = await store.fetchGatewayRefundStatus({
          cashfreeOrderId: params.cashfreeOrderId,
          refundId,
        });
        const rawStatus = normalizeRefundStatus(snapshot?.refundStatus);
        if (snapshot && isGatewayRefundConfirmedOrInFlight(rawStatus)) {
          const recoveredAmount =
            typeof snapshot.refundAmount === 'number' &&
            Number.isFinite(snapshot.refundAmount) &&
            snapshot.refundAmount > 0
              ? rupeesToPaise(snapshot.refundAmount)
              : params.amountPaise;
          const gatewayRefundStatus = toGatewayRefundStatus(rawStatus);
          return {
            ok: true,
            refundId: snapshot.refundId?.trim() || refundId,
            cfRefundId: snapshot.cfRefundId !== undefined ? String(snapshot.cfRefundId) : null,
            amountPaise: recoveredAmount,
            reconciled: true,
            gatewayRefundPending: gatewayRefundStatus !== 'SUCCESS',
            gatewayRefundStatus,
            arn: snapshot.refundArn?.trim() || null,
          };
        }
        if (snapshot && isGatewayRefundTerminalFailure(rawStatus)) {
          await store.clearPendingRefund(refundId).catch(() => undefined);
          return {
            ok: false,
            status: 502,
            code: 'CASHFREE_REFUND_FAILED',
            message: 'Cashfree marked the refund attempt as failed. You may safely retry.',
          };
        }
      } catch (checkErr) {
        if (isNotFoundGatewayError(checkErr)) {
          await store.clearPendingRefund(refundId).catch(() => undefined);
          return {
            ok: false,
            status: isTimeoutError(err) ? 504 : 502,
            code: 'CASHFREE_REFUND_FAILED',
            message:
              err instanceof Error
                ? `${err.message} Verified no refund was created on Cashfree; you may safely retry.`
                : 'Cashfree refund did not reach gateway; you may safely retry.',
          };
        }
      }
    }

    return {
      ok: false,
      status: isTimeoutError(err) ? 504 : 502,
      code: 'REFUND_RECONCILIATION_REQUIRED',
      message: `Cashfree refund status uncertain (${
        err instanceof Error ? err.message : 'gateway timeout'
      }). Pending refund ${refundId} has been locked — click Sync / Retry Refund to reconcile without double-refunding.`,
    };
  }
}
