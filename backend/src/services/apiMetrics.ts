import crypto from 'node:crypto';
import type { ClientSession } from 'mongodb';
import { toIstDateKey } from '../../../shared/analyticsDates.ts';
import type { AnalyticsEndpointCounter, MongoCollections } from '../db/collections.ts';
import { getCols, isDatabaseConfigured, runMongoTransaction } from '../db/mongodb.ts';

const HEALTH_CHECK_PATHS = new Set([
  '/healthz',
  '/api/health',
  '/api/healthz',
  '/api/status',
]);

export const MAX_TRACKED_ENDPOINTS_PER_DAY = 60;
export const OTHER_ENDPOINT_BUCKET_KEY = 'OTHER /api/*';
const FLUSH_INTERVAL_MS = 60_000;
export const METRIC_BATCH_LEDGER_TTL_DAYS = 14;
/** Strictly below METRIC_BATCH_LEDGER_TTL_DAYS so no eligible retry can outlive its ledger entry. */
export const MAX_METRIC_BATCH_RETRY_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FAILED_BATCHES_IN_MEMORY = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DailyApiMetricsBucket {
  dateIst: string;
  apiTotal: number;
  apiSuccess: number;
  apiError4xx: number;
  apiError5xx: number;
  apiDurationSumMs: number;
  apiHealthChecks: number;
  apiEndpoints: Map<string, AnalyticsEndpointCounter>;
}

export interface PendingFlushBatch {
  batchId: string;
  dateIst: string;
  bucket: DailyApiMetricsBucket;
  createdAtMs: number;
}

const pendingBuckets = new Map<string, DailyApiMetricsBucket>();
const failedBatchesQueue: PendingFlushBatch[] = [];
let flushTimer: ReturnType<typeof setInterval> | null = null;
let activeFlushPromise: Promise<void> | null = null;

function isDuplicateKeyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; message?: unknown };
  if (rec.code === 11000) return true;
  return typeof rec.message === 'string' && rec.message.includes('E11000');
}

function cloneBucket(b: DailyApiMetricsBucket): DailyApiMetricsBucket {
  return {
    ...b,
    apiEndpoints: new Map(
      Array.from(b.apiEndpoints.entries()).map(([k, v]) => [k, { ...v }])
    ),
  };
}

/**
 * Normalizes an API request path into a low-cardinality route pattern so dynamic
 * IDs, slugs, emails, or tokens can never enter analytics storage or blow up memory.
 */
export function normalizeApiEndpointKey(method: string, rawPath: string): string {
  const upperMethod = (method || 'GET').toUpperCase().replace(/[^A-Z]/g, '') || 'GET';
  const pathOnly = (rawPath || '').split('?')[0].split('#')[0] || '/';
  const collapsed = pathOnly.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/';

  // Replace sensitive/high-cardinality path segments with placeholders
  const segments = collapsed.split('/').map((seg, idx) => {
    if (idx === 0 || seg === '' || seg === 'api') return seg;
    if (/^\d+$/.test(seg)) return ':id';
    if (/^[0-9a-f]{24}$/i.test(seg)) return ':id';
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)) return ':id';
    if (/^BJ-[A-Z0-9-]+$/i.test(seg)) return ':id';
    if (seg.includes('@')) return ':redacted';
    if (/^(ord|pay|usr|rev|addr|cat|alert|bak|run|snp|stk|eml|prod)_[a-zA-Z0-9_-]{4,}$/i.test(seg)) {
      return ':id';
    }
    if (seg.length > 36) return ':id';
    return seg.toLowerCase().replace(/[^a-z0-9_-]/g, '');
  });

  const normalized = segments.join('/') || '/api';
  const withPrefix = normalized.startsWith('/api') ? normalized : `/api${normalized}`;
  const finalPath = withPrefix.replace(/^(\/api\/products)\/(?!categories$|best-sellers$)[^/]+/, '$1/:slug');
  return `${upperMethod} ${finalPath}`.slice(0, 100);
}

export function isHealthCheckApiPath(rawPath: string): boolean {
  const pathOnly = (rawPath || '').split('?')[0].replace(/\/+$/, '') || '/';
  return HEALTH_CHECK_PATHS.has(pathOnly.toLowerCase());
}

function getOrCreateBucket(dateIst: string): DailyApiMetricsBucket {
  let bucket = pendingBuckets.get(dateIst);
  if (!bucket) {
    bucket = {
      dateIst,
      apiTotal: 0,
      apiSuccess: 0,
      apiError4xx: 0,
      apiError5xx: 0,
      apiDurationSumMs: 0,
      apiHealthChecks: 0,
      apiEndpoints: new Map(),
    };
    pendingBuckets.set(dateIst, bucket);
  }
  return bucket;
}

function addEndpointCounter(
  endpoints: Map<string, AnalyticsEndpointCounter>,
  endpointKey: string,
  delta: AnalyticsEndpointCounter
): void {
  const existing = endpoints.get(endpointKey);
  if (existing) {
    existing.count += delta.count;
    existing.errors += delta.errors;
    existing.durationSumMs += delta.durationSumMs;
    return;
  }

  const trackedWithoutOther = endpoints.has(OTHER_ENDPOINT_BUCKET_KEY)
    ? endpoints.size - 1
    : endpoints.size;

  if (endpointKey !== OTHER_ENDPOINT_BUCKET_KEY && trackedWithoutOther < MAX_TRACKED_ENDPOINTS_PER_DAY) {
    endpoints.set(endpointKey, { ...delta });
    return;
  }

  const other = endpoints.get(OTHER_ENDPOINT_BUCKET_KEY) ?? {
    count: 0,
    errors: 0,
    durationSumMs: 0,
  };
  other.count += delta.count;
  other.errors += delta.errors;
  other.durationSumMs += delta.durationSumMs;
  endpoints.set(OTHER_ENDPOINT_BUCKET_KEY, other);
}

function mergeBucketInto(target: DailyApiMetricsBucket, source: DailyApiMetricsBucket): void {
  target.apiTotal += source.apiTotal;
  target.apiSuccess += source.apiSuccess;
  target.apiError4xx += source.apiError4xx;
  target.apiError5xx += source.apiError5xx;
  target.apiDurationSumMs += source.apiDurationSumMs;
  target.apiHealthChecks += source.apiHealthChecks;
  for (const [epKey, epVal] of source.apiEndpoints.entries()) {
    addEndpointCounter(target.apiEndpoints, epKey, epVal);
  }
}

/**
 * Records a completed HTTP request into the lightweight in-memory aggregator.
 * Counts /api/* requests only (plus /healthz separately as health checks).
 * Never stores bodies, query strings, headers, cookies, tokens, IPs, or PII.
 */
export function recordApiRequestMetric(params: {
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  now?: Date;
}): void {
  try {
    const rawPath = (params.path || '').split('?')[0];
    const isHealth = isHealthCheckApiPath(rawPath);
    const isApi = rawPath === '/api' || rawPath.startsWith('/api/');
    if (!isApi && !isHealth) return;

    const dateIst = toIstDateKey(params.now ?? new Date());
    if (!dateIst) return;

    const bucket = getOrCreateBucket(dateIst);
    if (isHealth) {
      bucket.apiHealthChecks += 1;
      return;
    }

    const durationMs =
      Number.isFinite(params.durationMs) && params.durationMs >= 0
        ? Math.min(600_000, params.durationMs)
        : 0;
    const status = Number.isFinite(params.statusCode) ? params.statusCode : 0;

    bucket.apiTotal += 1;
    bucket.apiDurationSumMs += durationMs;
    if (status >= 200 && status < 400) {
      bucket.apiSuccess += 1;
    } else if (status >= 400 && status < 500) {
      bucket.apiError4xx += 1;
    } else if (status >= 500) {
      bucket.apiError5xx += 1;
    }

    const endpointKey = normalizeApiEndpointKey(params.method, rawPath);
    addEndpointCounter(bucket.apiEndpoints, endpointKey, {
      count: 1,
      errors: status >= 400 ? 1 : 0,
      durationSumMs: durationMs,
    });
  } catch {
    // Monitoring must never interfere with normal API responses
  }
}

/**
 * Returns combined view of pending live buckets and discrete failed retry batches.
 */
export function getPendingApiMetricsSnapshot(): DailyApiMetricsBucket[] {
  const combined = new Map<string, DailyApiMetricsBucket>();
  const ensure = (dateIst: string) => {
    let b = combined.get(dateIst);
    if (!b) {
      b = {
        dateIst,
        apiTotal: 0,
        apiSuccess: 0,
        apiError4xx: 0,
        apiError5xx: 0,
        apiDurationSumMs: 0,
        apiHealthChecks: 0,
        apiEndpoints: new Map(),
      };
      combined.set(dateIst, b);
    }
    return b;
  };

  for (const failed of failedBatchesQueue) {
    mergeBucketInto(ensure(failed.dateIst), failed.bucket);
  }
  for (const live of pendingBuckets.values()) {
    mergeBucketInto(ensure(live.dateIst), live);
  }
  return Array.from(combined.values()).map(cloneBucket);
}

export function getFailedMetricBatchIdsForTest(): string[] {
  return failedBatchesQueue.map((b) => b.batchId);
}

export function resetPendingApiMetricsForTest(): void {
  pendingBuckets.clear();
  failedBatchesQueue.length = 0;
  activeFlushPromise = null;
}

function sanitizeMongoFieldKey(key: string): string {
  return key.replace(/\./g, '_').replace(/\$/g, '_');
}

function buildIncFields(bucket: DailyApiMetricsBucket): Record<string, number> {
  const incFields: Record<string, number> = {
    apiTotal: bucket.apiTotal,
    apiSuccess: bucket.apiSuccess,
    apiError4xx: bucket.apiError4xx,
    apiError5xx: bucket.apiError5xx,
    apiDurationSumMs: Math.round(bucket.apiDurationSumMs * 100) / 100,
    apiHealthChecks: bucket.apiHealthChecks,
  };

  for (const [epKey, epVal] of bucket.apiEndpoints.entries()) {
    const safeKey = sanitizeMongoFieldKey(epKey);
    incFields[`apiEndpoints.${safeKey}.count`] = epVal.count;
    incFields[`apiEndpoints.${safeKey}.errors`] = epVal.errors;
    incFields[`apiEndpoints.${safeKey}.durationSumMs`] =
      Math.round(epVal.durationSumMs * 100) / 100;
  }

  return incFields;
}

function enqueueFailedBatch(batch: PendingFlushBatch, nowMs: number): void {
  // Never keep a batch eligible for retry beyond MAX_METRIC_BATCH_RETRY_AGE_MS
  // (strictly shorter than METRIC_BATCH_LEDGER_TTL_DAYS) so ledger IDs can never
  // expire while their batch is still retryable.
  if (nowMs - batch.createdAtMs >= MAX_METRIC_BATCH_RETRY_AGE_MS) {
    return;
  }
  // Keep memory strictly bounded on 1 GB RAM EC2
  if (failedBatchesQueue.length >= MAX_FAILED_BATCHES_IN_MEMORY) {
    failedBatchesQueue.shift();
  }
  failedBatchesQueue.push(batch);
}

export interface FlushApiMetricsOptions {
  colsOverride?: Pick<MongoCollections, 'analyticsDailySummary' | 'analyticsMetricBatches'>;
  execTxOverride?: <T>(work: (session: ClientSession | undefined) => Promise<T>) => Promise<T>;
  skipDbConfigCheck?: boolean;
  /**
   * When true (e.g. graceful shutdown), awaits any in-flight flush first and
   * then flushes any remaining pending/failed batches before resolving.
   */
  waitForActive?: boolean;
  nowMs?: number;
}

function hasPendingWork(): boolean {
  return pendingBuckets.size > 0 || failedBatchesQueue.length > 0;
}

/**
 * Persists one discrete batch atomically inside a MongoDB multi-document transaction:
 *   1. Insert unique batchId into analytics_metric_batches (14-day TTL).
 *   2. Apply $inc counters to analytics_daily_summary.
 *
 * Because both commit or abort together:
 * - A timeout BEFORE commit leaves neither record in DB -> retry applies once.
 * - A timeout AFTER commit (lost TCP ACK) leaves batchId in DB -> retry hits E11000
 *   on batchId and is safely treated as already applied (zero double-counting).
 */
async function flushDiscreteBatchAtomically(
  cols: Pick<MongoCollections, 'analyticsDailySummary' | 'analyticsMetricBatches'>,
  execTx: <T>(work: (session: ClientSession | undefined) => Promise<T>) => Promise<T>,
  batch: PendingFlushBatch,
  nowIso: string
): Promise<'applied' | 'already_applied'> {
  const incFields = buildIncFields(batch.bucket);
  const ttlExpireAt = new Date(batch.createdAtMs + METRIC_BATCH_LEDGER_TTL_DAYS * DAY_MS);

  try {
    await execTx(async (session) => {
      await cols.analyticsMetricBatches.insertOne(
        {
          batchId: batch.batchId,
          dateIst: batch.dateIst,
          createdAt: nowIso,
          ttlExpireAt,
        },
        session ? { session } : undefined
      );

      await cols.analyticsDailySummary.updateOne(
        { dateIst: batch.dateIst },
        {
          $setOnInsert: {
            dateIst: batch.dateIst,
            pageViews: 0,
            pages: {},
          },
          $set: {
            updatedAt: nowIso,
          },
          $inc: incFields,
        },
        session ? { upsert: true, session } : { upsert: true }
      );
    });
    return 'applied';
  } catch (err) {
    if (isDuplicateKeyError(err)) {
      return 'already_applied';
    }
    throw err;
  }
}

async function runSingleFlushPass(options?: FlushApiMetricsOptions): Promise<void> {
  if (!hasPendingWork()) return;
  if (!options?.skipDbConfigCheck && !isDatabaseConfigured()) return;

  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  // Take discrete failed batches first, preserving their original batchIds
  const toFlush: PendingFlushBatch[] = [];
  while (failedBatchesQueue.length > 0) {
    const existing = failedBatchesQueue.shift()!;
    if (nowMs - existing.createdAtMs < MAX_METRIC_BATCH_RETRY_AGE_MS) {
      toFlush.push(existing);
    }
  }

  // Snapshot live buckets into new discrete batches with stable UUID batchIds
  if (pendingBuckets.size > 0) {
    const liveEntries = Array.from(pendingBuckets.entries());
    pendingBuckets.clear();
    for (const [dateIst, bucket] of liveEntries) {
      toFlush.push({
        batchId: crypto.randomUUID(),
        dateIst,
        bucket,
        createdAtMs: nowMs,
      });
    }
  }

  if (toFlush.length === 0) return;

  let cols: Pick<MongoCollections, 'analyticsDailySummary' | 'analyticsMetricBatches'>;
  try {
    cols = options?.colsOverride ?? (await getCols());
  } catch {
    for (const batch of toFlush) enqueueFailedBatch(batch, nowMs);
    return;
  }

  const execTx =
    options?.execTxOverride ??
    (<T>(work: (session: ClientSession | undefined) => Promise<T>) => runMongoTransaction(work));

  for (const batch of toFlush) {
    try {
      await flushDiscreteBatchAtomically(cols, execTx, batch, nowIso);
    } catch {
      enqueueFailedBatch(batch, nowMs);
    }
  }
}

export async function flushPendingApiMetricsNow(
  options?: FlushApiMetricsOptions
): Promise<void> {
  if (activeFlushPromise) {
    if (!options?.waitForActive) {
      return;
    }
    await activeFlushPromise;
  }

  if (!hasPendingWork()) return;
  if (!options?.skipDbConfigCheck && !isDatabaseConfigured()) return;

  const currentRun = runSingleFlushPass(options).finally(() => {
    if (activeFlushPromise === currentRun) {
      activeFlushPromise = null;
    }
  });
  activeFlushPromise = currentRun;
  await currentRun;
}

export function startApiMetricsFlushTimer(): void {
  if (flushTimer) return;
  flushTimer = setInterval(() => {
    void flushPendingApiMetricsNow();
  }, FLUSH_INTERVAL_MS);
  flushTimer.unref();
}

export function stopApiMetricsFlushTimer(): void {
  if (flushTimer) {
    clearInterval(flushTimer);
    flushTimer = null;
  }
}
