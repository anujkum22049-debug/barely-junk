import crypto from 'node:crypto';
import type { Order } from '../../../shared/types.ts';
import type { ScheduledEmailDoc } from '../db/collections.ts';
import { getCols, isDatabaseConfigured } from '../db/mongodb.ts';
import {
  acquireOperationLockWithStore,
  createMongoOperationLockStore,
  type OperationLockStore,
  releaseOperationLockWithStore,
} from './dbRateLimitAndLocks.ts';
import {
  buildOrderDispatchedEmail,
  dispatchIdempotentTransactionalEmail,
  type EmailClaimStore,
  type EmailSendTransport,
  resolveEmailPublicBaseUrl,
} from './emailService.ts';
import { logInfo, logWarn } from './logger.ts';
import { serializeOrder } from './serializers.ts';
import { getActiveStoreSettings } from './storeSettings.ts';

export const DEFAULT_DISPATCH_EMAIL_DELAY_MINUTES = 90;
export const MIN_DISPATCH_EMAIL_DELAY_MINUTES = 60;
export const MAX_DISPATCH_EMAIL_DELAY_MINUTES = 120;
export const DEFAULT_DISPATCH_EMAIL_MAX_ATTEMPTS = 5;
export const STALE_PROCESSING_RECOVERY_MS = 5 * 60_000;
const RETRY_BACKOFF_MS = [5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000];
const DISPATCH_SWEEP_LOCK_KEY = 'email:dispatch_sweep';

export function getDispatchEmailDelayMs(
  env: Record<string, string | undefined> = process.env
): number {
  const raw = Number.parseInt((env.DISPATCH_EMAIL_DELAY_MINUTES ?? '').trim(), 10);
  const minutes = Number.isFinite(raw)
    ? Math.min(MAX_DISPATCH_EMAIL_DELAY_MINUTES, Math.max(MIN_DISPATCH_EMAIL_DELAY_MINUTES, raw))
    : DEFAULT_DISPATCH_EMAIL_DELAY_MINUTES;
  return minutes * 60 * 1000;
}

export function buildTrackingFingerprint(tracking: {
  trackingCourier?: string | null;
  trackingNumber?: string | null;
  trackingUrl?: string | null;
}): string {
  const courier = (tracking.trackingCourier ?? '').trim().toLowerCase();
  const number = (tracking.trackingNumber ?? '').trim().toUpperCase();
  const url = (tracking.trackingUrl ?? '').trim();
  return `${courier}|${number}|${url}`;
}

export interface ScheduledDispatchEmailStore {
  findLatestForOrder(orderId: string): Promise<ScheduledEmailDoc | null>;
  findPendingForOrder(orderId: string): Promise<ScheduledEmailDoc | null>;
  insertJob(doc: ScheduledEmailDoc): Promise<void>;
  updateJob(
    id: string,
    patch: Partial<
      Pick<
        ScheduledEmailDoc,
        | 'status'
        | 'attempts'
        | 'lastError'
        | 'lastTrackingFingerprint'
        | 'updatedAt'
        | 'sentAt'
        | 'cancelledAt'
        | 'nextRetryAtMs'
      >
    >
  ): Promise<void>;
  cancelPendingByOrderId(orderId: string, nowIso: string): Promise<number>;
  listDuePending(nowMs: number, limit: number): Promise<ScheduledEmailDoc[]>;
}

export function createMongoScheduledDispatchEmailStore(): ScheduledDispatchEmailStore {
  return {
    async findLatestForOrder(orderId) {
      const cols = await getCols();
      return cols.scheduledEmails.findOne(
        { orderId, type: 'order_dispatched' },
        { sort: { revision: -1 }, projection: { _id: 0 } }
      );
    },
    async findPendingForOrder(orderId) {
      const cols = await getCols();
      return cols.scheduledEmails.findOne(
        {
          orderId,
          type: 'order_dispatched',
          status: { $in: ['pending', 'processing'] },
        },
        { sort: { revision: -1 }, projection: { _id: 0 } }
      );
    },
    async insertJob(doc) {
      const cols = await getCols();
      await cols.scheduledEmails.insertOne({ ...doc });
    },
    async updateJob(id, patch) {
      const cols = await getCols();
      await cols.scheduledEmails.updateOne({ id }, { $set: patch });
    },
    async cancelPendingByOrderId(orderId, nowIso) {
      const cols = await getCols();
      const res = await cols.scheduledEmails.updateMany(
        {
          orderId,
          type: 'order_dispatched',
          status: { $in: ['pending', 'processing'] },
        },
        {
          $set: {
            status: 'cancelled',
            cancelledAt: nowIso,
            updatedAt: nowIso,
          },
        }
      );
      return res.modifiedCount ?? 0;
    },
    async listDuePending(nowMs, limit) {
      const cols = await getCols();
      const staleCutoffIso = new Date(nowMs - STALE_PROCESSING_RECOVERY_MS).toISOString();
      return cols.scheduledEmails
        .find(
          {
            type: 'order_dispatched',
            scheduledForMs: { $lte: nowMs },
            $or: [
              { status: 'pending', nextRetryAtMs: null },
              { status: 'pending', nextRetryAtMs: { $lte: nowMs } },
              { status: 'processing', updatedAt: { $lte: staleCutoffIso } },
            ],
          },
          { projection: { _id: 0 } }
        )
        .sort({ scheduledForMs: 1 })
        .limit(limit)
        .toArray();
    },
  };
}

export type ScheduleDispatchEmailResult =
  | { action: 'scheduled'; job: ScheduledEmailDoc }
  | { action: 'updated_pending'; job: ScheduledEmailDoc }
  | { action: 'unchanged'; reason: 'already_sent_same_tracking' | 'not_dispatched' | 'missing_recipient' | 'test_order' };

/**
 * Schedules a dispatch email to be delivered 1–2 hours after the admin marks an order
 * Dispatched (default 90 minutes).
 *
 * - Repeated saves while still pending update the tracking fingerprint without duplicating
 *   or resetting the timer (at send time the worker always reads the latest DB order).
 * - Repeated saves with identical tracking after the email was already sent are no-ops.
 * - Meaningful tracking updates (courier / tracking ID / URL changed) after an email was
 *   already sent schedule a new revision with a distinct idempotency key.
 */
export async function scheduleDispatchEmail(
  store: ScheduledDispatchEmailStore,
  params: {
    order: Pick<
      Order,
      | 'id'
      | 'status'
      | 'isTestOrder'
      | 'isDemoOrder'
      | 'customerEmail'
      | 'trackingCourier'
      | 'trackingNumber'
      | 'trackingUrl'
    >;
    nowMs?: number;
    delayMs?: number;
  }
): Promise<ScheduleDispatchEmailResult> {
  const { order } = params;
  if (order.isTestOrder || order.isDemoOrder) {
    return { action: 'unchanged', reason: 'test_order' };
  }
  if (order.status !== 'Dispatched') {
    return { action: 'unchanged', reason: 'not_dispatched' };
  }
  const recipient = order.customerEmail?.trim();
  if (!recipient || !recipient.includes('@')) {
    return { action: 'unchanged', reason: 'missing_recipient' };
  }

  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const delayMs = params.delayMs ?? getDispatchEmailDelayMs();
  const fingerprint = buildTrackingFingerprint(order);

  const pending = await store.findPendingForOrder(order.id);
  if (pending) {
    await store.updateJob(pending.id, {
      lastTrackingFingerprint: fingerprint,
      updatedAt: nowIso,
    });
    return {
      action: 'updated_pending',
      job: {
        ...pending,
        lastTrackingFingerprint: fingerprint,
        updatedAt: nowIso,
      },
    };
  }

  const latest = await store.findLatestForOrder(order.id);
  if (latest && latest.status === 'sent' && latest.lastTrackingFingerprint === fingerprint) {
    return { action: 'unchanged', reason: 'already_sent_same_tracking' };
  }

  const nextRevision = latest ? latest.revision + 1 : 1;
  const dedupKey =
    nextRevision === 1
      ? `email:order_dispatched:${order.id}`
      : `email:order_dispatched:${order.id}:rev${nextRevision}`;

  const job: ScheduledEmailDoc = {
    id: `sem_${crypto.randomUUID()}`,
    type: 'order_dispatched',
    orderId: order.id,
    dedupKey,
    revision: nextRevision,
    status: 'pending',
    scheduledForMs: nowMs + Math.max(0, delayMs),
    attempts: 0,
    maxAttempts: DEFAULT_DISPATCH_EMAIL_MAX_ATTEMPTS,
    lastError: null,
    lastTrackingFingerprint: fingerprint,
    createdAt: nowIso,
    updatedAt: nowIso,
    sentAt: null,
    cancelledAt: null,
    nextRetryAtMs: null,
  };

  await store.insertJob(job);
  logInfo('email.dispatch_scheduled', {
    orderId: order.id,
    revision: nextRevision,
    scheduledFor: new Date(job.scheduledForMs).toISOString(),
  });
  return { action: 'scheduled', job };
}

export async function cancelPendingDispatchEmails(
  store: ScheduledDispatchEmailStore,
  orderId: string,
  nowMs: number = Date.now()
): Promise<number> {
  const nowIso = new Date(nowMs).toISOString();
  const cancelledCount = await store.cancelPendingByOrderId(orderId, nowIso);
  if (cancelledCount > 0) {
    logInfo('email.dispatch_cancelled', { orderId, cancelledCount });
  }
  return cancelledCount;
}

export interface DispatchSweepDependencies {
  store?: ScheduledDispatchEmailStore;
  lockStore?: OperationLockStore;
  hydrateOrder?: (orderId: string) => Promise<Order | null>;
  getBrandContext?: () => Promise<{
    storeName: string;
    supportEmail: string;
    supportPhone?: string;
    supportHours?: string;
    baseUrl?: string;
  }>;
  claimStore?: EmailClaimStore;
  transport?: EmailSendTransport;
  smtpConfigured?: boolean;
  nowMs?: number;
  batchLimit?: number;
}

export interface DispatchSweepSummary {
  checked: number;
  sent: number;
  cancelled: number;
  duplicates: number;
  retried: number;
  failed: number;
  skippedLocked: boolean;
}

async function defaultHydrateOrder(orderId: string): Promise<Order | null> {
  const cols = await getCols();
  const orderRow = await cols.orders.findOne({ id: orderId }, { projection: { _id: 0 } });
  if (!orderRow) return null;
  const [items, paymentRow, ownerRow] = await Promise.all([
    cols.orderItems.find({ orderId }, { projection: { _id: 0 } }).toArray(),
    cols.payments.findOne({ orderId }, { projection: { _id: 0 } }),
    cols.users.findOne(
      { id: orderRow.userId },
      { projection: { _id: 0, name: 1, email: 1, phone: 1 } }
    ),
  ]);
  return serializeOrder(orderRow, items, paymentRow ?? null, ownerRow ?? null);
}

async function defaultGetBrandContext() {
  const active = await getActiveStoreSettings();
  return {
    storeName: active.settings.storeName,
    supportEmail: active.settings.supportEmail,
    supportPhone: active.settings.supportPhone,
    supportHours: active.settings.supportHours,
    baseUrl: resolveEmailPublicBaseUrl(),
  };
}

export async function processDueDispatchEmails(
  deps: DispatchSweepDependencies = {}
): Promise<DispatchSweepSummary> {
  const summary: DispatchSweepSummary = {
    checked: 0,
    sent: 0,
    cancelled: 0,
    duplicates: 0,
    retried: 0,
    failed: 0,
    skippedLocked: false,
  };

  if (!deps.store && !isDatabaseConfigured()) {
    return summary;
  }

  const nowMs = deps.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const lockStore = deps.lockStore ?? createMongoOperationLockStore();
  const lock = await acquireOperationLockWithStore(
    lockStore,
    DISPATCH_SWEEP_LOCK_KEY,
    60_000,
    nowMs
  );
  if (!lock.acquired) {
    summary.skippedLocked = true;
    return summary;
  }

  try {
    const store = deps.store ?? createMongoScheduledDispatchEmailStore();
    const hydrateOrder = deps.hydrateOrder ?? defaultHydrateOrder;
    const getBrandContext = deps.getBrandContext ?? defaultGetBrandContext;
    const dueJobs = await store.listDuePending(nowMs, deps.batchLimit ?? 25);
    summary.checked = dueJobs.length;
    if (dueJobs.length === 0) return summary;

    const brand = await getBrandContext();

    for (const job of dueJobs) {
      const nextAttempts = job.attempts + 1;
      try {
        if (job.status === 'processing') {
          logWarn('email.dispatch_stale_processing_recovered', {
            orderId: job.orderId,
            revision: job.revision,
            previousAttempts: job.attempts,
          });
        }

        // Re-fetch authoritative order state so cancellations and latest tracking edits always apply
        const latestOrder = await hydrateOrder(job.orderId);
        if (
          !latestOrder ||
          latestOrder.isTestOrder ||
          latestOrder.isDemoOrder ||
          latestOrder.status !== 'Dispatched' ||
          !latestOrder.customerEmail?.trim()
        ) {
          await store.updateJob(job.id, {
            status: 'cancelled',
            cancelledAt: nowIso,
            updatedAt: nowIso,
            lastError: latestOrder
              ? `Order status is ${latestOrder.status}; dispatch email suppressed.`
              : 'Order not found.',
          });
          summary.cancelled += 1;
          continue;
        }

        const currentFingerprint = buildTrackingFingerprint(latestOrder);
        await store.updateJob(job.id, {
          status: 'processing',
          attempts: nextAttempts,
          lastTrackingFingerprint: currentFingerprint,
          updatedAt: nowIso,
        });

        const content = buildOrderDispatchedEmail({
          order: latestOrder,
          storeName: brand.storeName,
          supportEmail: brand.supportEmail,
          supportPhone: brand.supportPhone,
          supportHours: brand.supportHours,
          baseUrl: brand.baseUrl,
          isTrackingUpdate: job.revision > 1,
        });

        const outcome = await dispatchIdempotentTransactionalEmail({
          dedupKey: job.dedupKey,
          eventName: job.revision > 1 ? 'email.order_dispatched_update' : 'email.order_dispatched',
          to: latestOrder.customerEmail,
          content,
          claimStore: deps.claimStore,
          transport: deps.transport,
          smtpConfigured: deps.smtpConfigured,
        });

        if (outcome.status === 'sent') {
          await store.updateJob(job.id, {
            status: 'sent',
            sentAt: nowIso,
            nextRetryAtMs: null,
            lastError: null,
            lastTrackingFingerprint: currentFingerprint,
            updatedAt: nowIso,
          });
          summary.sent += 1;
        } else if (outcome.status === 'duplicate') {
          await store.updateJob(job.id, {
            status: 'sent',
            sentAt: nowIso,
            nextRetryAtMs: null,
            lastError: null,
            lastTrackingFingerprint: currentFingerprint,
            updatedAt: nowIso,
          });
          summary.duplicates += 1;
        } else if (outcome.status === 'skipped-no-recipient') {
          await store.updateJob(job.id, {
            status: 'cancelled',
            cancelledAt: nowIso,
            lastError: 'Missing customer email address.',
            updatedAt: nowIso,
          });
          summary.cancelled += 1;
        } else {
          // 'failed' or 'skipped-no-smtp' — keep pending with bounded retry backoff
          const shouldExhaust = nextAttempts >= job.maxAttempts && outcome.status === 'failed';
          const backoffDelay =
            RETRY_BACKOFF_MS[Math.min(nextAttempts - 1, RETRY_BACKOFF_MS.length - 1)];
          await store.updateJob(job.id, {
            status: shouldExhaust ? 'failed' : 'pending',
            nextRetryAtMs: shouldExhaust ? null : nowMs + backoffDelay,
            lastError:
              outcome.status === 'skipped-no-smtp'
                ? 'SMTP provider is not configured.'
                : 'Temporary email delivery failure; scheduled for retry.',
            updatedAt: nowIso,
          });
          if (shouldExhaust) {
            summary.failed += 1;
            logWarn('email.dispatch_exhausted_retries', {
              orderId: job.orderId,
              revision: job.revision,
              attempts: nextAttempts,
            });
          } else {
            summary.retried += 1;
          }
        }
      } catch (err) {
        const shouldExhaust = nextAttempts >= job.maxAttempts;
        const backoffDelay =
          RETRY_BACKOFF_MS[Math.min(nextAttempts - 1, RETRY_BACKOFF_MS.length - 1)];
        const errMessage =
          err instanceof Error ? err.message.slice(0, 200) : 'Unexpected dispatch email error.';
        await store
          .updateJob(job.id, {
            status: shouldExhaust ? 'failed' : 'pending',
            attempts: nextAttempts,
            nextRetryAtMs: shouldExhaust ? null : nowMs + backoffDelay,
            lastError: errMessage,
            updatedAt: nowIso,
          })
          .catch(() => undefined);
        if (shouldExhaust) {
          summary.failed += 1;
          logWarn('email.dispatch_exhausted_retries', {
            orderId: job.orderId,
            revision: job.revision,
            attempts: nextAttempts,
          });
        } else {
          summary.retried += 1;
          logWarn('email.dispatch_job_error_retried', {
            orderId: job.orderId,
            revision: job.revision,
            attempts: nextAttempts,
          });
        }
      }
    }
  } finally {
    await releaseOperationLockWithStore(lockStore, DISPATCH_SWEEP_LOCK_KEY, lock.ownerId).catch(
      () => undefined
    );
  }

  return summary;
}

let activeSweepPromise: Promise<DispatchSweepSummary> | null = null;

export function runDueDispatchEmailSweepNow(): Promise<DispatchSweepSummary> {
  if (!isDatabaseConfigured()) {
    return Promise.resolve({
      checked: 0,
      sent: 0,
      cancelled: 0,
      duplicates: 0,
      retried: 0,
      failed: 0,
      skippedLocked: false,
    });
  }
  if (activeSweepPromise) return activeSweepPromise;
  activeSweepPromise = processDueDispatchEmails().finally(() => {
    activeSweepPromise = null;
  });
  return activeSweepPromise;
}

export async function waitForActiveDispatchEmailSweep(timeoutMs = 4500): Promise<void> {
  if (!activeSweepPromise) return;
  await Promise.race([
    activeSweepPromise.then(() => undefined, () => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
}
