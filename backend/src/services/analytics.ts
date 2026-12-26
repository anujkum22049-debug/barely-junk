import crypto from 'node:crypto';
import {
  buildEnding6IstMonthKeys,
  formatIstMonthLabel,
  getCurrentIstMonthKey,
  getIstDayBoundsUtc,
  getIstMonthBoundsUtc,
  isValidDateKey,
  toIstDateKey,
  toIstMonthKey,
  type ResolvedAnalyticsDateRange,
} from '../../../shared/analyticsDates.ts';
import type {
  AdminAnalysisReport,
  AdminMonthlyRevenuePoint,
  AnalyticsDailyRevenuePoint,
  AnalyticsFunnelStage,
  AnalyticsTopEndpointItem,
  AnalyticsTopPageItem,
  AnalyticsTopProductItem,
  RepeatCustomerRankingItem,
  RepeatCustomersResponse,
} from '../../../shared/types.ts';
import type {
  AnalyticsDailySummaryDoc,
  AnalyticsDailyVisitorDoc,
  AnalyticsDailyVisitorStages,
  MongoCollections,
} from '../db/collections.ts';
import { getCols } from '../db/mongodb.ts';
import {
  flushPendingApiMetricsNow,
  getPendingApiMetricsSnapshot,
} from './apiMetrics.ts';
import { isLegacyAdminPath, isSecretAdminPath } from './config.ts';

export const PUBLIC_TRACKABLE_EVENT_TYPES = [
  'page_view',
  'home_visit',
  'category_explore',
  'product_view',
  'add_to_cart',
  'checkout_started',
] as const;

export type PublicTrackableEventType = (typeof PUBLIC_TRACKABLE_EVENT_TYPES)[number];

const PUBLIC_STATIC_PAGES = new Set([
  '/',
  '/shop',
  '/cart',
  '/auth',
  '/checkout',
  '/order-success',
  '/orders',
  '/addresses',
  '/reviews',
  '/support',
  '/privacy-policy',
  '/terms',
  '/refund-policy',
  '/shipping-policy',
  '/account',
]);

const MAX_SESSION_IDS_PER_DAY = 20;
const MAX_TRACKED_PAGE_KEYS_PER_DAY = 100;
const MAX_UPSERT_RETRY_ATTEMPTS = 4;
export const ANALYTICS_DAILY_VISITOR_RETENTION_DAYS = 400;
const DAY_MS = 24 * 60 * 60 * 1000;

export function computeDailyVisitorTtlExpireAtFromDateKey(
  dateIst: string,
  fallbackIso?: string
): Date | null {
  if (typeof dateIst === 'string' && isValidDateKey(dateIst)) {
    const { endMs } = getIstDayBoundsUtc(dateIst);
    return new Date(endMs + ANALYTICS_DAILY_VISITOR_RETENTION_DAYS * DAY_MS);
  }
  if (typeof fallbackIso === 'string' && fallbackIso.trim()) {
    const parsedMs = Date.parse(fallbackIso);
    if (Number.isFinite(parsedMs)) {
      const derivedKey = toIstDateKey(parsedMs);
      if (isValidDateKey(derivedKey)) {
        const { endMs } = getIstDayBoundsUtc(derivedKey);
        return new Date(endMs + ANALYTICS_DAILY_VISITOR_RETENTION_DAYS * DAY_MS);
      }
    }
  }
  return null;
}

export function computeDailyVisitorTtlExpireAt(baseDate: Date): Date {
  const dateIst = toIstDateKey(baseDate);
  const anchored = computeDailyVisitorTtlExpireAtFromDateKey(dateIst);
  if (anchored) return anchored;
  return new Date(baseDate.getTime() + ANALYTICS_DAILY_VISITOR_RETENTION_DAYS * DAY_MS);
}

export function isMongoDuplicateKeyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; message?: unknown };
  if (record.code === 11000) return true;
  return typeof record.message === 'string' && record.message.includes('E11000');
}

async function runWithDuplicateKeyRetry<T>(
  operation: () => Promise<T>,
  maxAttempts: number = MAX_UPSERT_RETRY_ATTEMPTS
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      if (!isMongoDuplicateKeyError(err) || attempt === maxAttempts) {
        throw err;
      }
      lastErr = err;
    }
  }
  throw lastErr;
}

/**
 * Returns the canonical completion / revenue-recognition timestamp for a paid order:
 * payment.verifiedAt when valid, otherwise order.createdAt (e.g. legacy or COD records).
 */
export function getOrderEffectiveCompletedAtIso(order: {
  createdAt: string;
  paymentVerifiedAt?: string | null;
}): string {
  if (
    typeof order.paymentVerifiedAt === 'string' &&
    order.paymentVerifiedAt.trim() &&
    Number.isFinite(Date.parse(order.paymentVerifiedAt))
  ) {
    return order.paymentVerifiedAt;
  }
  return order.createdAt;
}

function paiseToRupees(paise: number): number {
  return Math.round(paise) / 100;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function sanitizeMongoKey(key: string): string {
  return key.replace(/\./g, '_').replace(/\$/g, '_');
}

function unsanitizePageKey(key: string): string {
  return key;
}

export function isValidVisitorId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{12,64}$/.test(value);
}

export function isValidSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(value);
}

/**
 * Validates and normalizes a storefront route path for privacy-safe page view analytics.
 * Returns null for admin paths, API paths, or malformed/private query strings.
 */
export function sanitizePublicAnalyticsPath(
  rawPath: string | undefined | null,
  rawCategory?: string | null
): string | null {
  if (!rawPath || typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;

  const withoutHash = trimmed.split('#')[0] ?? '';
  const qIndex = withoutHash.indexOf('?');
  const pathPart = (qIndex >= 0 ? withoutHash.slice(0, qIndex) : withoutHash).trim();
  const normalizedPath = (pathPart.startsWith('/') ? pathPart : `/${pathPart}`)
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '') || '/';

  if (
    isLegacyAdminPath(normalizedPath) ||
    isSecretAdminPath(normalizedPath) ||
    normalizedPath.startsWith('/api/') ||
    normalizedPath === '/api' ||
    normalizedPath.startsWith('/assets/')
  ) {
    return null;
  }

  if (normalizedPath === '/product' || normalizedPath.startsWith('/product/')) {
    const slug = normalizedPath.slice('/product/'.length).trim();
    if (!slug || !/^[a-zA-Z0-9_-]{1,80}$/.test(slug)) {
      return '/product';
    }
    return `/product/${slug.toLowerCase()}`;
  }

  if (normalizedPath === '/shop') {
    const catCandidate =
      typeof rawCategory === 'string' && rawCategory.trim()
        ? rawCategory.trim()
        : (() => {
            if (qIndex < 0) return '';
            try {
              const params = new URLSearchParams(withoutHash.slice(qIndex + 1));
              return params.get('category')?.trim() || '';
            } catch {
              return '';
            }
          })();
    if (
      catCandidate &&
      catCandidate.toLowerCase() !== 'all' &&
      /^[a-zA-Z0-9 _&-]{1,40}$/.test(catCandidate)
    ) {
      return `/shop?category=${catCandidate}`;
    }
    return '/shop';
  }

  if (PUBLIC_STATIC_PAGES.has(normalizedPath)) {
    return normalizedPath;
  }

  return null;
}

export function deriveAnonymousVisitorIdForUser(userId: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(`barely-junk:order-visitor:${userId}`)
    .digest('hex')
    .slice(0, 20);
  return `cust_${hash}`;
}

/**
 * Atomically upserts a daily visitor funnel document without a racy findOne-then-upsert.
 * Caps sessionIds atomically, preserves unique indexes, and retries bounded E11000 races.
 */
async function upsertDailyVisitorAtomic(
  cols: MongoCollections,
  params: {
    dateIst: string;
    visitorId: string;
    sessionId?: string | null;
    stagePatch: Record<string, boolean>;
    defaultStages: AnalyticsDailyVisitorStages;
    ttlExpireAt: Date;
    nowIso: string;
    addOrderId?: string;
  }
): Promise<{ upserted: boolean; modifiedOrderId: boolean }> {
  const { dateIst, visitorId, sessionId, stagePatch, defaultStages, ttlExpireAt, nowIso, addOrderId } =
    params;

  return runWithDuplicateKeyRetry(async () => {
    // Path 1: Existing doc where we can add a new sessionId without exceeding MAX_SESSION_IDS_PER_DAY
    if (sessionId) {
      const filterWithSessionCap: Record<string, unknown> = {
        dateIst,
        visitorId,
        sessionIds: { $ne: sessionId },
        [`sessionIds.${MAX_SESSION_IDS_PER_DAY - 1}`]: { $exists: false },
      };
      if (addOrderId) {
        filterWithSessionCap.completedOrderIds = { $ne: addOrderId };
      }
      const resWithSession = await cols.analyticsDailyVisitors.updateOne(
        filterWithSessionCap,
        {
          $set: {
            updatedAt: nowIso,
            ttlExpireAt,
            ...stagePatch,
          },
          $addToSet: {
            sessionIds: sessionId,
            ...(addOrderId ? { completedOrderIds: addOrderId } : {}),
          },
        }
      );
      if (resWithSession.matchedCount > 0) {
        return { upserted: false, modifiedOrderId: Boolean(addOrderId) };
      }
    }

    // Path 2: Existing doc (session already recorded or cap reached, or no sessionId)
    if (addOrderId) {
      const orderUpdate = await cols.analyticsDailyVisitors.updateOne(
        {
          dateIst,
          visitorId,
          completedOrderIds: { $ne: addOrderId },
        },
        {
          $set: {
            updatedAt: nowIso,
            ttlExpireAt,
            ...stagePatch,
          },
          $addToSet: {
            completedOrderIds: addOrderId,
          },
        }
      );
      if (orderUpdate.matchedCount > 0) {
        return { upserted: false, modifiedOrderId: true };
      }

      // If doc already exists with this orderId, treat as duplicate without double-counting
      const dupCheck = await cols.analyticsDailyVisitors.findOne(
        { dateIst, visitorId, completedOrderIds: addOrderId },
        { projection: { _id: 0, visitorId: 1 } }
      );
      if (dupCheck) {
        return { upserted: false, modifiedOrderId: false };
      }
    } else {
      const existingUpdate = await cols.analyticsDailyVisitors.updateOne(
        { dateIst, visitorId },
        {
          $set: {
            updatedAt: nowIso,
            ttlExpireAt,
            ...stagePatch,
          },
        }
      );
      if (existingUpdate.matchedCount > 0) {
        return { upserted: false, modifiedOrderId: false };
      }
    }

    // Path 3: Document does not exist yet — insert-only upsert (no $set/$setOnInsert conflict).
    // Concurrent inserts either raise E11000 (caught and retried above) or match an existing doc.
    const upsertRes = await cols.analyticsDailyVisitors.updateOne(
      { dateIst, visitorId },
      {
        $setOnInsert: {
          dateIst,
          visitorId,
          sessionIds: sessionId ? [sessionId] : [],
          stages: defaultStages,
          ...(addOrderId ? { completedOrderIds: [addOrderId] } : {}),
          updatedAt: nowIso,
          ttlExpireAt,
        },
      },
      { upsert: true }
    );

    const didInsert = Boolean(upsertRes.upsertedCount && upsertRes.upsertedCount > 0);
    if (didInsert) {
      return { upserted: true, modifiedOrderId: Boolean(addOrderId) };
    }

    // If a concurrent request inserted first before our upsert executed, force one retry
    // against the existing document so stagePatch / sessionId / addOrderId are never lost.
    throw Object.assign(new Error('E11000 concurrent daily visitor insert race'), {
      code: 11000,
    });
  });
}

export async function recordVisitorSession(
  cols: MongoCollections,
  params: {
    visitorId: string;
    sessionId?: string;
    path: string;
    now?: Date;
  }
): Promise<{ skipped: boolean; isNewSession: boolean }> {
  const safePath = sanitizePublicAnalyticsPath(params.path);
  if (!safePath) {
    return { skipped: true, isNewSession: false };
  }

  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const dateIst = toIstDateKey(now);
  const ttlExpireAt = computeDailyVisitorTtlExpireAt(now);
  const sessionId = isValidSessionId(params.sessionId)
    ? params.sessionId
    : `legacy_${dateIst}`;

  // Atomic store_visits update:
  // Legacy records without reliable sessionCount increment strictly from 0/missing -> 1
  // (never seeded from visitCount), so only >1 genuine distinct sessions count as returning.
  const isNewSession = await runWithDuplicateKeyRetry(async () => {
    // 1. Same active session touch (no count increment)
    const sameSessionRes = await cols.storeVisits.updateOne(
      { visitorId: params.visitorId, lastSessionId: sessionId },
      {
        $set: {
          lastVisitedAt: nowIso,
          lastPath: safePath,
        },
      }
    );
    if (sameSessionRes.matchedCount > 0) {
      return false;
    }

    // 2. Existing visitor starting a genuinely different session
    const newSessionRes = await cols.storeVisits.updateOne(
      { visitorId: params.visitorId, lastSessionId: { $ne: sessionId } },
      {
        $set: {
          lastVisitedAt: nowIso,
          lastPath: safePath,
          lastSessionId: sessionId,
        },
        $inc: {
          visitCount: 1,
          sessionCount: 1,
        },
      }
    );
    if (newSessionRes.matchedCount > 0) {
      return true;
    }

    // 3. Brand-new visitor insert-only upsert (retries on concurrent E11000)
    const insertRes = await cols.storeVisits.updateOne(
      { visitorId: params.visitorId },
      {
        $setOnInsert: {
          visitorId: params.visitorId,
          firstVisitedAt: nowIso,
          lastVisitedAt: nowIso,
          lastPath: safePath,
          lastSessionId: sessionId,
          visitCount: 1,
          sessionCount: 1,
        },
      },
      { upsert: true }
    );
    if (insertRes.upsertedCount && insertRes.upsertedCount > 0) {
      return true;
    }

    throw Object.assign(new Error('E11000 concurrent store_visits insert race'), {
      code: 11000,
    });
  });

  const stagePatch: Record<string, boolean> = {};
  if (safePath === '/') stagePatch['stages.homeVisit'] = true;
  if (safePath.startsWith('/shop?category=')) stagePatch['stages.categoryExplore'] = true;
  if (safePath.startsWith('/product/')) stagePatch['stages.productView'] = true;

  await upsertDailyVisitorAtomic(cols, {
    dateIst,
    visitorId: params.visitorId,
    sessionId,
    stagePatch,
    defaultStages: {
      homeVisit: safePath === '/',
      categoryExplore: safePath.startsWith('/shop?category='),
      productView: safePath.startsWith('/product/'),
      addToCart: false,
      checkoutStarted: false,
      orderCompleted: false,
    },
    ttlExpireAt,
    nowIso,
  });

  return { skipped: false, isNewSession };
}

export async function recordStorefrontEvent(
  cols: MongoCollections,
  params: {
    visitorId: string;
    sessionId?: string;
    eventType: PublicTrackableEventType;
    path?: string;
    category?: string;
    now?: Date;
  }
): Promise<{ skipped: boolean }> {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const dateIst = toIstDateKey(now);
  const ttlExpireAt = computeDailyVisitorTtlExpireAt(now);
  const safePath = sanitizePublicAnalyticsPath(params.path ?? '/', params.category);

  // Never track admin/API paths
  if (params.path && !safePath) {
    return { skipped: true };
  }

  const stagePatch: Record<string, boolean> = {};
  if (params.eventType === 'home_visit' || (params.eventType === 'page_view' && safePath === '/')) {
    stagePatch['stages.homeVisit'] = true;
  }
  if (
    params.eventType === 'category_explore' ||
    (params.eventType === 'page_view' && Boolean(safePath?.startsWith('/shop?category=')))
  ) {
    stagePatch['stages.categoryExplore'] = true;
  }
  if (
    params.eventType === 'product_view' ||
    (params.eventType === 'page_view' && Boolean(safePath?.startsWith('/product/')))
  ) {
    stagePatch['stages.productView'] = true;
  }
  if (params.eventType === 'add_to_cart') {
    stagePatch['stages.addToCart'] = true;
  }
  if (params.eventType === 'checkout_started') {
    stagePatch['stages.checkoutStarted'] = true;
  }

  const defaultStages: AnalyticsDailyVisitorStages = {
    homeVisit: Boolean(stagePatch['stages.homeVisit']),
    categoryExplore: Boolean(stagePatch['stages.categoryExplore']),
    productView: Boolean(stagePatch['stages.productView']),
    addToCart: Boolean(stagePatch['stages.addToCart']),
    checkoutStarted: Boolean(stagePatch['stages.checkoutStarted']),
    orderCompleted: false,
  };

  const sessionId = isValidSessionId(params.sessionId)
    ? params.sessionId
    : `legacy_${dateIst}`;

  await upsertDailyVisitorAtomic(cols, {
    dateIst,
    visitorId: params.visitorId,
    sessionId,
    stagePatch,
    defaultStages,
    ttlExpireAt,
    nowIso,
  });

  if (params.eventType === 'page_view' && safePath) {
    const safePageKey = sanitizeMongoKey(safePath);
    await runWithDuplicateKeyRetry(async () => {
      const incFields: Record<string, number> = { pageViews: 1 };

      const summaryExisting = await cols.analyticsDailySummary.findOne(
        { dateIst },
        { projection: { _id: 0, pages: 1 } }
      );
      const existingPages = summaryExisting?.pages ?? {};
      const pageCountKeys = Object.keys(existingPages).length;

      if (
        Object.prototype.hasOwnProperty.call(existingPages, safePageKey) ||
        pageCountKeys < MAX_TRACKED_PAGE_KEYS_PER_DAY
      ) {
        incFields[`pages.${safePageKey}`] = 1;
      }

      await cols.analyticsDailySummary.updateOne(
        { dateIst },
        {
          $setOnInsert: {
            dateIst,
            apiTotal: 0,
            apiSuccess: 0,
            apiError4xx: 0,
            apiError5xx: 0,
            apiDurationSumMs: 0,
            apiHealthChecks: 0,
            apiEndpoints: {},
          },
          $set: {
            updatedAt: nowIso,
          },
          $inc: incFields,
        },
        { upsert: true }
      );
    });
  }

  return { skipped: false };
}

/**
 * Records a verified backend order completion into the customer journey funnel.
 * Deduplicated by orderId so concurrent webhook + verify calls never double-count.
 * MUST ONLY be called after server-verified payment settlement on a non-test order.
 */
export async function recordVerifiedOrderCompletedEvent(
  colsOverride: MongoCollections | undefined,
  params: {
    orderId: string;
    userId: string;
    analyticsVisitorId?: string | null;
    isTestOrder?: boolean;
    occurredAtIso?: string;
  }
): Promise<{ recorded: boolean; reason?: string }> {
  if (params.isTestOrder) {
    return { recorded: false, reason: 'test_order' };
  }
  const cols = colsOverride ?? (await getCols());
  const alreadyRecorded = await cols.analyticsDailyVisitors.findOne(
    { completedOrderIds: params.orderId },
    { projection: { _id: 0, visitorId: 1 } }
  );
  if (alreadyRecorded) {
    return { recorded: false, reason: 'duplicate' };
  }

  const occurredDate = params.occurredAtIso ? new Date(params.occurredAtIso) : new Date();
  const validDate = Number.isNaN(occurredDate.getTime()) ? new Date() : occurredDate;
  const dateIst = toIstDateKey(validDate);
  const ttlExpireAt = computeDailyVisitorTtlExpireAt(validDate);
  const nowIso = new Date().toISOString();
  const visitorId = isValidVisitorId(params.analyticsVisitorId)
    ? params.analyticsVisitorId
    : deriveAnonymousVisitorIdForUser(params.userId);

  const outcome = await upsertDailyVisitorAtomic(cols, {
    dateIst,
    visitorId,
    sessionId: null,
    stagePatch: { 'stages.orderCompleted': true },
    defaultStages: {
      homeVisit: false,
      categoryExplore: false,
      productView: false,
      addToCart: false,
      checkoutStarted: false,
      orderCompleted: true,
    },
    ttlExpireAt,
    nowIso,
    addOrderId: params.orderId,
  });

  if (!outcome.upserted && !outcome.modifiedOrderId) {
    return { recorded: false, reason: 'duplicate' };
  }

  return { recorded: true };
}

export interface FunnelVisitorCohortRecord {
  visitorId: string;
  homeVisit: boolean;
  categoryExplore: boolean;
  productView: boolean;
  addToCart: boolean;
  checkoutStarted: boolean;
  orderCompleted: boolean;
  distinctSessionsCount: number;
}

const FUNNEL_STAGE_DEFS: ReadonlyArray<{
  key: AnalyticsFunnelStage['key'];
  field: keyof Pick<
    FunnelVisitorCohortRecord,
    | 'homeVisit'
    | 'categoryExplore'
    | 'productView'
    | 'addToCart'
    | 'checkoutStarted'
    | 'orderCompleted'
  >;
  label: string;
}> = [
  { key: 'home_visit', field: 'homeVisit', label: 'Home Page Visit' },
  { key: 'category_explore', field: 'categoryExplore', label: 'Category Exploration' },
  { key: 'product_view', field: 'productView', label: 'Product Detail View' },
  { key: 'add_to_cart', field: 'addToCart', label: 'Add to Cart' },
  { key: 'checkout_started', field: 'checkoutStarted', label: 'Checkout Started' },
  { key: 'order_completed', field: 'orderCompleted', label: 'Order Completed' },
];

export function aggregateVisitorCohort(
  docs: readonly AnalyticsDailyVisitorDoc[]
): FunnelVisitorCohortRecord[] {
  const byVisitor = new Map<
    string,
    {
      homeVisit: boolean;
      categoryExplore: boolean;
      productView: boolean;
      addToCart: boolean;
      checkoutStarted: boolean;
      orderCompleted: boolean;
      sessions: Set<string>;
    }
  >();

  for (const doc of docs) {
    if (!doc.visitorId) continue;
    let entry = byVisitor.get(doc.visitorId);
    if (!entry) {
      entry = {
        homeVisit: false,
        categoryExplore: false,
        productView: false,
        addToCart: false,
        checkoutStarted: false,
        orderCompleted: false,
        sessions: new Set(),
      };
      byVisitor.set(doc.visitorId, entry);
    }
    if (doc.stages?.homeVisit) entry.homeVisit = true;
    if (doc.stages?.categoryExplore) entry.categoryExplore = true;
    if (doc.stages?.productView) entry.productView = true;
    if (doc.stages?.addToCart) entry.addToCart = true;
    if (doc.stages?.checkoutStarted) entry.checkoutStarted = true;
    if (doc.stages?.orderCompleted) entry.orderCompleted = true;
    for (const sid of doc.sessionIds ?? []) {
      if (sid) entry.sessions.add(sid);
    }
  }

  return Array.from(byVisitor.entries()).map(([visitorId, entry]) => ({
    visitorId,
    homeVisit: entry.homeVisit,
    categoryExplore: entry.categoryExplore,
    productView: entry.productView,
    addToCart: entry.addToCart,
    checkoutStarted: entry.checkoutStarted,
    orderCompleted: entry.orderCompleted,
    distinctSessionsCount: entry.sessions.size,
  }));
}

export function computeJourneyFunnel(
  cohort: readonly FunnelVisitorCohortRecord[],
  verifiedCompletedOrdersCount: number
): {
  cohortVisitors: number;
  verifiedCompletedOrdersInMonth: number;
  stages: AnalyticsFunnelStage[];
} {
  const cohortVisitors = cohort.length;
  const stageCounts = [0, 0, 0, 0, 0, 0];
  const droppedAtStage = [0, 0, 0, 0, 0, 0];

  for (const v of cohort) {
    let highestStageIdx = -1;
    FUNNEL_STAGE_DEFS.forEach((def, idx) => {
      if (v[def.field]) {
        stageCounts[idx] += 1;
        highestStageIdx = idx;
      }
    });
    if (highestStageIdx >= 0 && highestStageIdx < FUNNEL_STAGE_DEFS.length - 1) {
      droppedAtStage[highestStageIdx] += 1;
    }
  }

  const stages: AnalyticsFunnelStage[] = FUNNEL_STAGE_DEFS.map((def, idx) => {
    const visitors = stageCounts[idx];
    const percentOfCohort =
      cohortVisitors > 0 ? round1((visitors / cohortVisitors) * 100) : 0;
    const prevVisitors = idx > 0 ? stageCounts[idx - 1] : cohortVisitors;
    const conversionFromPrevious =
      prevVisitors > 0 ? round1((visitors / prevVisitors) * 100) : 0;
    const nextVisitors = idx < FUNNEL_STAGE_DEFS.length - 1 ? stageCounts[idx + 1] : visitors;
    const notProgressedFromStage =
      idx < FUNNEL_STAGE_DEFS.length - 1 ? Math.max(0, visitors - nextVisitors) : 0;

    return {
      key: def.key,
      label: def.label,
      visitors,
      percentOfCohort,
      conversionFromPrevious,
      notProgressedFromStage,
      droppedAtStage: droppedAtStage[idx],
    };
  });

  return {
    cohortVisitors,
    verifiedCompletedOrdersInMonth: verifiedCompletedOrdersCount,
    stages,
  };
}

export interface VisitorCohortServerSummary {
  cohortVisitors: number;
  returningVisitors: number;
  homeVisit: number;
  categoryExplore: number;
  productView: number;
  addToCart: number;
  checkoutStarted: number;
  orderCompleted: number;
  droppedAt0: number;
  droppedAt1: number;
  droppedAt2: number;
  droppedAt3: number;
  droppedAt4: number;
}

export function buildJourneyFunnelFromServerSummary(
  summary: VisitorCohortServerSummary,
  verifiedCompletedOrdersCount: number
): {
  cohortVisitors: number;
  verifiedCompletedOrdersInMonth: number;
  stages: AnalyticsFunnelStage[];
} {
  const cohortVisitors = Math.max(0, Number(summary.cohortVisitors || 0));
  const stageCounts = [
    Math.max(0, Number(summary.homeVisit || 0)),
    Math.max(0, Number(summary.categoryExplore || 0)),
    Math.max(0, Number(summary.productView || 0)),
    Math.max(0, Number(summary.addToCart || 0)),
    Math.max(0, Number(summary.checkoutStarted || 0)),
    Math.max(0, Number(summary.orderCompleted || 0)),
  ];
  const droppedAtStage = [
    Math.max(0, Number(summary.droppedAt0 || 0)),
    Math.max(0, Number(summary.droppedAt1 || 0)),
    Math.max(0, Number(summary.droppedAt2 || 0)),
    Math.max(0, Number(summary.droppedAt3 || 0)),
    Math.max(0, Number(summary.droppedAt4 || 0)),
    0,
  ];

  const stages: AnalyticsFunnelStage[] = FUNNEL_STAGE_DEFS.map((def, idx) => {
    const visitors = stageCounts[idx];
    const percentOfCohort =
      cohortVisitors > 0 ? round1((visitors / cohortVisitors) * 100) : 0;
    const prevVisitors = idx > 0 ? stageCounts[idx - 1] : cohortVisitors;
    const conversionFromPrevious =
      prevVisitors > 0 ? round1((visitors / prevVisitors) * 100) : 0;
    const nextVisitors = idx < FUNNEL_STAGE_DEFS.length - 1 ? stageCounts[idx + 1] : visitors;
    const notProgressedFromStage =
      idx < FUNNEL_STAGE_DEFS.length - 1 ? Math.max(0, visitors - nextVisitors) : 0;

    return {
      key: def.key,
      label: def.label,
      visitors,
      percentOfCohort,
      conversionFromPrevious,
      notProgressedFromStage,
      droppedAtStage: droppedAtStage[idx],
    };
  });

  return {
    cohortVisitors,
    verifiedCompletedOrdersInMonth: verifiedCompletedOrdersCount,
    stages,
  };
}

export async function aggregateVisitorCohortFromDb(
  cols: Pick<MongoCollections, 'analyticsDailyVisitors'>,
  startDateKey: string,
  endDateKey: string
): Promise<VisitorCohortServerSummary> {
  const rows = await cols.analyticsDailyVisitors
    .aggregate<VisitorCohortServerSummary>([
      {
        $match: {
          dateIst: {
            $gte: startDateKey,
            $lte: endDateKey,
          },
        },
      },
      {
        $group: {
          _id: '$visitorId',
          homeVisit: { $max: { $cond: [{ $eq: ['$stages.homeVisit', true] }, 1, 0] } },
          categoryExplore: { $max: { $cond: [{ $eq: ['$stages.categoryExplore', true] }, 1, 0] } },
          productView: { $max: { $cond: [{ $eq: ['$stages.productView', true] }, 1, 0] } },
          addToCart: { $max: { $cond: [{ $eq: ['$stages.addToCart', true] }, 1, 0] } },
          checkoutStarted: { $max: { $cond: [{ $eq: ['$stages.checkoutStarted', true] }, 1, 0] } },
          orderCompleted: { $max: { $cond: [{ $eq: ['$stages.orderCompleted', true] }, 1, 0] } },
          sessionSets: { $push: { $ifNull: ['$sessionIds', []] } },
        },
      },
      {
        $project: {
          _id: 0,
          homeVisit: 1,
          categoryExplore: 1,
          productView: 1,
          addToCart: 1,
          checkoutStarted: 1,
          orderCompleted: 1,
          distinctSessionsCount: {
            $size: {
              $reduce: {
                input: '$sessionSets',
                initialValue: [],
                in: { $setUnion: ['$$value', '$$this'] },
              },
            },
          },
        },
      },
      {
        $group: {
          _id: null,
          cohortVisitors: { $sum: 1 },
          returningVisitors: {
            $sum: { $cond: [{ $gt: ['$distinctSessionsCount', 1] }, 1, 0] },
          },
          homeVisit: { $sum: '$homeVisit' },
          categoryExplore: { $sum: '$categoryExplore' },
          productView: { $sum: '$productView' },
          addToCart: { $sum: '$addToCart' },
          checkoutStarted: { $sum: '$checkoutStarted' },
          orderCompleted: { $sum: '$orderCompleted' },
          droppedAt4: {
            $sum: {
              $cond: [
                { $and: [{ $eq: ['$orderCompleted', 0] }, { $eq: ['$checkoutStarted', 1] }] },
                1,
                0,
              ],
            },
          },
          droppedAt3: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$orderCompleted', 0] },
                    { $eq: ['$checkoutStarted', 0] },
                    { $eq: ['$addToCart', 1] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          droppedAt2: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$orderCompleted', 0] },
                    { $eq: ['$checkoutStarted', 0] },
                    { $eq: ['$addToCart', 0] },
                    { $eq: ['$productView', 1] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          droppedAt1: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$orderCompleted', 0] },
                    { $eq: ['$checkoutStarted', 0] },
                    { $eq: ['$addToCart', 0] },
                    { $eq: ['$productView', 0] },
                    { $eq: ['$categoryExplore', 1] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          droppedAt0: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$orderCompleted', 0] },
                    { $eq: ['$checkoutStarted', 0] },
                    { $eq: ['$addToCart', 0] },
                    { $eq: ['$productView', 0] },
                    { $eq: ['$categoryExplore', 0] },
                    { $eq: ['$homeVisit', 1] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ])
    .toArray();

  return (
    rows[0] ?? {
      cohortVisitors: 0,
      returningVisitors: 0,
      homeVisit: 0,
      categoryExplore: 0,
      productView: 0,
      addToCart: 0,
      checkoutStarted: 0,
      orderCompleted: 0,
      droppedAt0: 0,
      droppedAt1: 0,
      droppedAt2: 0,
      droppedAt3: 0,
      droppedAt4: 0,
    }
  );
}

export interface AnalyticsOrderInput {
  id: string;
  userId: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  isTestOrder?: boolean;
  totalPaise: number;
  refundedAmountPaise: number;
  createdAt: string;
  paymentVerifiedAt?: string | null;
  items: Array<{
    productId: string;
    productNameSnapshot: string;
    quantity: number;
    lineTotalPaise: number;
  }>;
}

export function isQualifyingBusinessOrder(order: {
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  isTestOrder?: boolean;
}): boolean {
  if (order.isTestOrder || order.paymentStatus === 'NOT CHARGED') return false;
  if (order.status === 'Awaiting Payment' || order.status === 'Payment Failed') return false;
  return (
    order.paymentMethod === 'Cash on Delivery' ||
    order.paymentStatus === 'Paid' ||
    order.paymentStatus === 'Partially Refunded' ||
    order.paymentStatus === 'Refunded'
  );
}

export function isCollectedPaymentOrder(order: {
  paymentStatus: string;
  isTestOrder?: boolean;
}): boolean {
  if (order.isTestOrder || order.paymentStatus === 'NOT CHARGED') return false;
  return (
    order.paymentStatus === 'Paid' ||
    order.paymentStatus === 'Partially Refunded' ||
    order.paymentStatus === 'Refunded'
  );
}

export function isQualifyingPaidActiveOrder(order: {
  paymentStatus: string;
  isTestOrder?: boolean;
}): boolean {
  if (order.isTestOrder || order.paymentStatus === 'NOT CHARGED') return false;
  return order.paymentStatus === 'Paid' || order.paymentStatus === 'Partially Refunded';
}

export function computeBusinessMetricsForOrders(orders: readonly AnalyticsOrderInput[]) {
  let totalUnitsSold = 0;
  let totalOrdersCount = 0;
  let qualifyingPaidOrdersCount = 0;
  let placedOrdersCount = 0;
  let processingOrdersCount = 0;
  let dispatchedOrdersCount = 0;
  let completedOrdersCount = 0;
  let cancelledOrdersCount = 0;
  let refundedOrdersCount = 0;
  let grossSalesPaise = 0;
  let refundedAmountPaise = 0;
  let netCollectedRevenuePaise = 0;

  const productStats = new Map<
    string,
    { productId: string; productName: string; unitsSold: number; revenuePaise: number }
  >();
  const paidOrdersByUser = new Map<string, number>();

  for (const order of orders) {
    if (!isQualifyingBusinessOrder(order)) continue;

    totalOrdersCount += 1;
    if (order.status === 'Order Placed') placedOrdersCount += 1;
    else if (order.status === 'Processing') processingOrdersCount += 1;
    else if (order.status === 'Dispatched') dispatchedOrdersCount += 1;
    else if (order.status === 'Completed') completedOrdersCount += 1;
    else if (order.status === 'Cancelled') cancelledOrdersCount += 1;

    const orderTotal = Math.max(0, Number(order.totalPaise || 0));
    const refundedPaise = Math.min(orderTotal, Math.max(0, Number(order.refundedAmountPaise || 0)));

    if (isCollectedPaymentOrder(order)) {
      grossSalesPaise += orderTotal;
      refundedAmountPaise += refundedPaise;
      if (
        refundedPaise > 0 ||
        order.paymentStatus === 'Partially Refunded' ||
        order.paymentStatus === 'Refunded'
      ) {
        refundedOrdersCount += 1;
      }
    }

    if (isQualifyingPaidActiveOrder(order)) {
      qualifyingPaidOrdersCount += 1;
      netCollectedRevenuePaise += Math.max(0, orderTotal - refundedPaise);
      if (order.userId) {
        paidOrdersByUser.set(order.userId, (paidOrdersByUser.get(order.userId) ?? 0) + 1);
      }

      for (const item of order.items) {
        const qty = Math.max(0, Math.floor(Number(item.quantity || 0)));
        const linePaise = Math.max(0, Number(item.lineTotalPaise || 0));
        totalUnitsSold += qty;

        const pid = item.productId || item.productNameSnapshot || 'unknown';
        const existing = productStats.get(pid) ?? {
          productId: pid,
          productName: item.productNameSnapshot || 'Unnamed Product',
          unitsSold: 0,
          revenuePaise: 0,
        };
        existing.unitsSold += qty;
        existing.revenuePaise += linePaise;
        productStats.set(pid, existing);
      }
    }
  }

  let repeatCustomersCount = 0;
  for (const cnt of paidOrdersByUser.values()) {
    if (cnt > 1) repeatCustomersCount += 1;
  }

  const topSellingProducts: AnalyticsTopProductItem[] = Array.from(productStats.values())
    .sort((a, b) => b.unitsSold - a.unitsSold || b.revenuePaise - a.revenuePaise)
    .slice(0, 5)
    .map((p) => ({
      productId: p.productId,
      productName: p.productName,
      unitsSold: p.unitsSold,
      revenueRupees: paiseToRupees(p.revenuePaise),
    }));

  const pendingOrdersCount = placedOrdersCount + processingOrdersCount + dispatchedOrdersCount;

  return {
    totalUnitsSold,
    totalOrdersCount,
    qualifyingPaidOrdersCount,
    pendingOrdersCount,
    placedOrdersCount,
    processingOrdersCount,
    dispatchedOrdersCount,
    completedOrdersCount,
    cancelledOrdersCount,
    refundedOrdersCount,
    grossSalesRupees: paiseToRupees(grossSalesPaise),
    refundedAmountRupees: paiseToRupees(refundedAmountPaise),
    netCollectedRevenueRupees: paiseToRupees(netCollectedRevenuePaise),
    topSellingProducts,
    repeatCustomersCount,
  };
}

export function computeMonthlyRevenueBreakdown(params: {
  selectedMonthKey: string;
  currentMonthKey: string;
  orders: readonly AnalyticsOrderInput[];
  earliestMonthKey?: string;
}): AdminAnalysisReport['monthlyRevenue'] {
  const monthMeta = getIstMonthBoundsUtc(params.selectedMonthKey);
  const ending6Keys = buildEnding6IstMonthKeys(params.selectedMonthKey);

  const monthBuckets = new Map<
    string,
    { grossPaise: number; refundedPaise: number; netPaise: number; ordersCount: number }
  >();
  const dayBuckets = new Map<
    string,
    {
      ordersCount: number;
      unitsSold: number;
      grossPaise: number;
      refundedPaise: number;
      netPaise: number;
    }
  >();

  let selectedUnitsSold = 0;
  let selectedOrdersCount = 0;
  let selectedRefundedOrdersCount = 0;
  let selectedGrossPaise = 0;
  let selectedRefundedPaise = 0;
  let selectedNetPaise = 0;

  for (const order of params.orders) {
    if (!isCollectedPaymentOrder(order)) continue;
    // Bucket revenue and completed orders consistently by payment.verifiedAt ?? order.createdAt (IST)
    const istDateKey = toIstDateKey(getOrderEffectiveCompletedAtIso(order));
    const istMonthKey = istDateKey.slice(0, 7);
    if (!istMonthKey) continue;

    const orderTotal = Math.max(0, Number(order.totalPaise || 0));
    const refundedPaise = Math.min(orderTotal, Math.max(0, Number(order.refundedAmountPaise || 0)));
    const isActivePaid = isQualifyingPaidActiveOrder(order);
    const netPaise = isActivePaid ? Math.max(0, orderTotal - refundedPaise) : 0;

    const mBucket = monthBuckets.get(istMonthKey) ?? {
      grossPaise: 0,
      refundedPaise: 0,
      netPaise: 0,
      ordersCount: 0,
    };
    mBucket.grossPaise += orderTotal;
    mBucket.refundedPaise += refundedPaise;
    if (isActivePaid) {
      mBucket.netPaise += netPaise;
      mBucket.ordersCount += 1;
    }
    monthBuckets.set(istMonthKey, mBucket);

    if (istMonthKey === params.selectedMonthKey) {
      selectedGrossPaise += orderTotal;
      selectedRefundedPaise += refundedPaise;
      if (
        refundedPaise > 0 ||
        order.paymentStatus === 'Partially Refunded' ||
        order.paymentStatus === 'Refunded'
      ) {
        selectedRefundedOrdersCount += 1;
      }

      let orderUnits = 0;
      if (isActivePaid) {
        selectedOrdersCount += 1;
        selectedNetPaise += netPaise;
        for (const item of order.items) {
          orderUnits += Math.max(0, Math.floor(Number(item.quantity || 0)));
        }
        selectedUnitsSold += orderUnits;
      }

      const dBucket = dayBuckets.get(istDateKey) ?? {
        ordersCount: 0,
        unitsSold: 0,
        grossPaise: 0,
        refundedPaise: 0,
        netPaise: 0,
      };
      dBucket.grossPaise += orderTotal;
      dBucket.refundedPaise += refundedPaise;
      if (isActivePaid) {
        dBucket.ordersCount += 1;
        dBucket.unitsSold += orderUnits;
        dBucket.netPaise += netPaise;
      }
      dayBuckets.set(istDateKey, dBucket);
    }
  }

  const dailyBreakdown: AnalyticsDailyRevenuePoint[] = [];
  for (let day = 1; day <= monthMeta.daysInMonth; day += 1) {
    const dayStr = String(day).padStart(2, '0');
    const dateKey = `${monthMeta.monthKey}-${dayStr}`;
    const b = dayBuckets.get(dateKey);
    dailyBreakdown.push({
      day,
      dateKey,
      label: `${day} ${monthMeta.shortLabel.split(' ')[0]}`,
      ordersCount: b?.ordersCount ?? 0,
      unitsSold: b?.unitsSold ?? 0,
      grossRupees: paiseToRupees(b?.grossPaise ?? 0),
      refundedRupees: paiseToRupees(b?.refundedPaise ?? 0),
      netRupees: paiseToRupees(b?.netPaise ?? 0),
    });
  }

  const recentSixMonths: AdminMonthlyRevenuePoint[] = ending6Keys.map((mk) => {
    const b = monthBuckets.get(mk);
    return {
      monthKey: mk,
      label: formatIstMonthLabel(mk, 'short'),
      revenueRupees: paiseToRupees(b?.netPaise ?? 0),
      grossRupees: paiseToRupees(b?.grossPaise ?? 0),
      refundedRupees: paiseToRupees(b?.refundedPaise ?? 0),
      ordersCount: b?.ordersCount ?? 0,
    };
  });

  return {
    currentMonthKey: params.currentMonthKey,
    earliestMonthKey:
      params.earliestMonthKey && params.earliestMonthKey <= params.currentMonthKey
        ? params.earliestMonthKey
        : params.currentMonthKey,
    selectedMonth: {
      monthKey: monthMeta.monthKey,
      label: monthMeta.label,
      shortLabel: monthMeta.shortLabel,
      year: monthMeta.year,
      month: monthMeta.month,
      isCurrentMonth: monthMeta.monthKey === params.currentMonthKey,
      startDateKey: monthMeta.startDateKey,
      endDateKey: monthMeta.endDateKey,
      unitsSold: selectedUnitsSold,
      ordersCount: selectedOrdersCount,
      refundedOrdersCount: selectedRefundedOrdersCount,
      grossRevenueRupees: paiseToRupees(selectedGrossPaise),
      refundedRupees: paiseToRupees(selectedRefundedPaise),
      netRevenueRupees: paiseToRupees(selectedNetPaise),
      dailyBreakdown,
    },
    recentSixMonths,
  };
}

export function aggregateDailySummaries(
  docs: readonly AnalyticsDailySummaryDoc[],
  pendingExtra?: ReturnType<typeof getPendingApiMetricsSnapshot>,
  dateRange?: { startDateKey: string; endDateKey: string },
  earliestMonitoringDateKeyOverride?: string | null
): {
  pageViewsInPeriod: number;
  topPages: AnalyticsTopPageItem[];
  apiHealth: AdminAnalysisReport['apiHealth'];
} {
  let pageViewsInPeriod = 0;
  const pageCounts = new Map<string, number>();

  let totalRequests = 0;
  let successRequests = 0;
  let error4xxRequests = 0;
  let error5xxRequests = 0;
  let durationSumMs = 0;
  let healthCheckRequests = 0;
  let monitoringSinceDateKey: string | null = earliestMonitoringDateKeyOverride ?? null;
  const endpointTotals = new Map<string, { count: number; errors: number; durationSumMs: number }>();

  const trackDate = (d: string) => {
    if (!d) return;
    if (!monitoringSinceDateKey || d < monitoringSinceDateKey) {
      monitoringSinceDateKey = d;
    }
  };

  for (const doc of docs) {
    pageViewsInPeriod += Math.max(0, Number(doc.pageViews || 0));
    for (const [k, v] of Object.entries(doc.pages ?? {})) {
      const cnt = Math.max(0, Number(v || 0));
      if (cnt > 0) {
        const key = unsanitizePageKey(k);
        pageCounts.set(key, (pageCounts.get(key) ?? 0) + cnt);
      }
    }

    const reqCount = Math.max(0, Number(doc.apiTotal || 0));
    const hcCount = Math.max(0, Number(doc.apiHealthChecks || 0));
    if (reqCount > 0 || hcCount > 0) trackDate(doc.dateIst);

    totalRequests += reqCount;
    successRequests += Math.max(0, Number(doc.apiSuccess || 0));
    error4xxRequests += Math.max(0, Number(doc.apiError4xx || 0));
    error5xxRequests += Math.max(0, Number(doc.apiError5xx || 0));
    durationSumMs += Math.max(0, Number(doc.apiDurationSumMs || 0));
    healthCheckRequests += hcCount;

    for (const [epKey, val] of Object.entries(doc.apiEndpoints ?? {})) {
      const cur = endpointTotals.get(epKey) ?? { count: 0, errors: 0, durationSumMs: 0 };
      cur.count += Math.max(0, Number(val?.count || 0));
      cur.errors += Math.max(0, Number(val?.errors || 0));
      cur.durationSumMs += Math.max(0, Number(val?.durationSumMs || 0));
      endpointTotals.set(epKey, cur);
    }
  }

  for (const b of pendingExtra ?? []) {
    if (
      dateRange &&
      (b.dateIst < dateRange.startDateKey || b.dateIst > dateRange.endDateKey)
    ) {
      continue;
    }
    if (b.apiTotal > 0 || b.apiHealthChecks > 0) trackDate(b.dateIst);
    totalRequests += b.apiTotal;
    successRequests += b.apiSuccess;
    error4xxRequests += b.apiError4xx;
    error5xxRequests += b.apiError5xx;
    durationSumMs += b.apiDurationSumMs;
    healthCheckRequests += b.apiHealthChecks;

    for (const [epKey, val] of b.apiEndpoints.entries()) {
      const cur = endpointTotals.get(epKey) ?? { count: 0, errors: 0, durationSumMs: 0 };
      cur.count += val.count;
      cur.errors += val.errors;
      cur.durationSumMs += val.durationSumMs;
      endpointTotals.set(epKey, cur);
    }
  }

  const topPages: AnalyticsTopPageItem[] = Array.from(pageCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([path, views]) => ({ path, views }));

  const topEndpoints: AnalyticsTopEndpointItem[] = Array.from(endpointTotals.entries())
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 8)
    .map(([endpoint, val]) => ({
      endpoint,
      count: val.count,
      errors: val.errors,
      avgResponseMs: val.count > 0 ? round1(val.durationSumMs / val.count) : 0,
    }));

  return {
    pageViewsInPeriod,
    topPages,
    apiHealth: {
      monitoringSinceDateKey,
      totalRequests,
      successRequests,
      error4xxRequests,
      error5xxRequests,
      failedRequests: error4xxRequests + error5xxRequests,
      healthCheckRequests,
      avgResponseMs: totalRequests > 0 ? round1(durationSumMs / totalRequests) : 0,
      topEndpoints,
    },
  };
}

async function fetchOrdersWithPaymentsAndItems(
  cols: MongoCollections,
  matchStage: Record<string, unknown>,
  effectiveDateRange?: { startUtcIso: string; endUtcIso: string }
): Promise<AnalyticsOrderInput[]> {
  const pipeline: Record<string, unknown>[] = [
    { $match: matchStage },
    {
      $lookup: {
        from: 'payments',
        let: { oid: '$id' },
        pipeline: [
          { $match: { $expr: { $eq: ['$orderId', '$$oid'] } } },
          { $project: { _id: 0, refundedAmountPaise: 1, verifiedAt: 1 } },
        ],
        as: 'pay',
      },
    },
    {
      $addFields: {
        refundedAmountPaise: { $ifNull: [{ $first: '$pay.refundedAmountPaise' }, 0] },
        paymentVerifiedAt: { $ifNull: [{ $first: '$pay.verifiedAt' }, null] },
      },
    },
  ];

  if (effectiveDateRange) {
    pipeline.push(
      {
        $addFields: {
          effectiveCompletedAt: {
            $cond: [
              {
                $and: [
                  { $eq: [{ $type: '$paymentVerifiedAt' }, 'string'] },
                  { $gt: [{ $strLenBytes: '$paymentVerifiedAt' }, 0] },
                ],
              },
              '$paymentVerifiedAt',
              '$createdAt',
            ],
          },
        },
      },
      {
        $match: {
          effectiveCompletedAt: {
            $gte: effectiveDateRange.startUtcIso,
            $lte: effectiveDateRange.endUtcIso,
          },
        },
      }
    );
  }

  pipeline.push(
    {
      $lookup: {
        from: 'order_items',
        let: { oid: '$id' },
        pipeline: [
          { $match: { $expr: { $eq: ['$orderId', '$$oid'] } } },
          {
            $project: {
              _id: 0,
              productId: 1,
              productNameSnapshot: 1,
              quantity: 1,
              lineTotalPaise: 1,
            },
          },
        ],
        as: 'items',
      },
    },
    {
      $project: {
        _id: 0,
        id: 1,
        userId: 1,
        status: 1,
        paymentMethod: 1,
        paymentStatus: 1,
        isTestOrder: 1,
        totalPaise: 1,
        createdAt: 1,
        refundedAmountPaise: 1,
        paymentVerifiedAt: 1,
        items: 1,
      },
    }
  );

  const rows = await cols.orders
    .aggregate<
      Omit<AnalyticsOrderInput, 'isTestOrder' | 'refundedAmountPaise'> & {
        isTestOrder?: boolean;
        refundedAmountPaise?: number;
      }
    >(pipeline)
    .toArray();

  return rows.map((o) => ({
    id: o.id,
    userId: o.userId,
    status: o.status,
    paymentMethod: o.paymentMethod,
    paymentStatus: o.paymentStatus,
    isTestOrder: Boolean(o.isTestOrder),
    totalPaise: o.totalPaise,
    refundedAmountPaise: Math.max(0, Number(o.refundedAmountPaise || 0)),
    createdAt: o.createdAt,
    paymentVerifiedAt: o.paymentVerifiedAt ?? null,
    items: Array.isArray(o.items) ? o.items : [],
  }));
}

export interface DailyVisitorTtlBackfillOptions {
  batchSize?: number;
  maxBatches?: number;
  dryRun?: boolean;
}

export interface DailyVisitorTtlBackfillResult {
  scanned: number;
  eligible: number;
  updated: number;
  skipped: number;
  batches: number;
  dryRun: boolean;
  hasMore: boolean;
}

/**
 * Safely and idempotently backfills missing/null ttlExpireAt on existing
 * analytics_daily_visitors records without touching store_visits or analytics_daily_summary.
 * Uses _id cursor pagination so malformed records never cause an infinite loop.
 */
export async function backfillDailyVisitorTtlExpireAt(
  cols: MongoCollections,
  options: DailyVisitorTtlBackfillOptions = {}
): Promise<DailyVisitorTtlBackfillResult> {
  const batchSize = Math.max(1, Math.min(2000, Math.floor(options.batchSize ?? 500)));
  const maxBatches =
    options.maxBatches !== undefined && Number.isFinite(options.maxBatches)
      ? Math.max(1, Math.floor(options.maxBatches))
      : undefined;
  const dryRun = Boolean(options.dryRun);

  const missingFilter = {
    $or: [{ ttlExpireAt: { $exists: false } }, { ttlExpireAt: null }],
  };

  let lastId: unknown = undefined;
  let scanned = 0;
  let eligible = 0;
  let updated = 0;
  let skipped = 0;
  let batches = 0;
  let hasMore = false;

  while (true) {
    if (maxBatches !== undefined && batches >= maxBatches) {
      hasMore = true;
      break;
    }

    const filter =
      lastId === undefined
        ? missingFilter
        : { $and: [missingFilter, { _id: { $gt: lastId } }] };

    const docs = (await cols.analyticsDailyVisitors
      .find(filter as Record<string, unknown>, {
        projection: { _id: 1, dateIst: 1, updatedAt: 1 },
      })
      .sort({ _id: 1 })
      .limit(batchSize)
      .toArray()) as Array<{ _id: unknown; dateIst?: string; updatedAt?: string }>;

    if (docs.length === 0) {
      hasMore = false;
      break;
    }

    batches += 1;
    scanned += docs.length;
    lastId = docs[docs.length - 1]?._id;

    const bulkOps: Array<{
      updateOne: {
        filter: Record<string, unknown>;
        update: Record<string, unknown>;
      };
    }> = [];

    for (const doc of docs) {
      if (doc._id === undefined || doc._id === null) {
        skipped += 1;
        continue;
      }
      const ttlExpireAt = computeDailyVisitorTtlExpireAtFromDateKey(
        typeof doc.dateIst === 'string' ? doc.dateIst : '',
        typeof doc.updatedAt === 'string' ? doc.updatedAt : undefined
      );
      if (!ttlExpireAt) {
        skipped += 1;
        continue;
      }
      eligible += 1;
      if (!dryRun) {
        bulkOps.push({
          updateOne: {
            filter: {
              _id: doc._id,
              $or: [{ ttlExpireAt: { $exists: false } }, { ttlExpireAt: null }],
            },
            update: {
              $set: { ttlExpireAt },
            },
          },
        });
      }
    }

    if (!dryRun && bulkOps.length > 0) {
      const bulkRes = await cols.analyticsDailyVisitors.bulkWrite(bulkOps, {
        ordered: false,
      });
      updated += Number(bulkRes.modifiedCount ?? 0);
    }

    if (docs.length < batchSize) {
      hasMore = false;
      break;
    }

    if (maxBatches !== undefined && batches >= maxBatches) {
      hasMore = true;
      break;
    }
  }

  return {
    scanned,
    eligible,
    updated,
    skipped,
    batches,
    dryRun,
    hasMore,
  };
}

/**
 * Fetches paid/refunded non-test orders whose canonical completion timestamp
 * (payment.verifiedAt ?? order.createdAt) falls within [startUtcIso, endUtcIso].
 * Uses two indexed candidate lookups (payments.verifiedAt + orders.createdAt)
 * instead of scanning full order history.
 */
export async function fetchSixMonthOrdersIndexed(
  cols: MongoCollections,
  startUtcIso: string,
  endUtcIso: string
): Promise<AnalyticsOrderInput[]> {
  const qualifyingPaymentStatuses = ['Paid', 'Partially Refunded', 'Refunded'];

  const [paymentRows, orderRows] = await Promise.all([
    cols.payments
      .find(
        {
          verifiedAt: {
            $gte: startUtcIso,
            $lte: endUtcIso,
          },
        },
        { projection: { _id: 0, orderId: 1 } }
      )
      .toArray(),
    cols.orders
      .find(
        {
          createdAt: {
            $gte: startUtcIso,
            $lte: endUtcIso,
          },
          isTestOrder: { $ne: true },
          paymentStatus: { $in: qualifyingPaymentStatuses },
        },
        { projection: { _id: 0, id: 1 } }
      )
      .toArray(),
  ]);

  const candidateIdSet = new Set<string>();
  for (const row of paymentRows) {
    if (typeof row.orderId === 'string' && row.orderId) {
      candidateIdSet.add(row.orderId);
    }
  }
  for (const row of orderRows) {
    if (typeof row.id === 'string' && row.id) {
      candidateIdSet.add(row.id);
    }
  }

  if (candidateIdSet.size === 0) {
    return [];
  }

  return fetchOrdersWithPaymentsAndItems(
    cols,
    {
      id: { $in: Array.from(candidateIdSet) },
      isTestOrder: { $ne: true },
      paymentStatus: { $in: qualifyingPaymentStatuses },
    },
    {
      startUtcIso,
      endUtcIso,
    }
  );
}

export async function buildAdminAnalysisReport(
  cols: MongoCollections,
  params: {
    dateRange: ResolvedAnalyticsDateRange;
    selectedMonthKey: string;
    now?: Date;
  }
): Promise<AdminAnalysisReport> {
  // Opportunistically flush pending in-memory API counters so Analysis reflects fresh traffic
  await flushPendingApiMetricsNow();

  const now = params.now ?? new Date();
  const currentMonthKey = getCurrentIstMonthKey(now);
  const selectedMonthBounds = getIstMonthBoundsUtc(params.selectedMonthKey);
  const sixMonthKeys = buildEnding6IstMonthKeys(params.selectedMonthKey);
  const sixMonthStartBounds = getIstMonthBoundsUtc(sixMonthKeys[0]);

  const [
    allTimeVisitAgg,
    periodCohortSummary,
    monthCohortSummary,
    summaryDocs,
    earliestMonitoringRows,
    rangeOrders,
    sixMonthOrders,
    repeatCustomersAllTimeAgg,
    earliestOrderRow,
  ] = await Promise.all([
    cols.storeVisits
      .aggregate<{
        totalVisitors: number;
        totalVisits: number;
        returningVisitors: number;
      }>([
        {
          $group: {
            _id: null,
            totalVisitors: { $sum: 1 },
            totalVisits: { $sum: { $ifNull: ['$visitCount', 1] } },
            // Strict sessionCount check: legacy records with visitCount > 1 but no
            // reliable session history (sessionCount missing/0/1) are NOT returning.
            returningVisitors: {
              $sum: {
                $cond: [
                  { $gt: [{ $ifNull: ['$sessionCount', 0] }, 1] },
                  1,
                  0,
                ],
              },
            },
          },
        },
      ])
      .toArray(),
    aggregateVisitorCohortFromDb(
      cols,
      params.dateRange.startDateKey,
      params.dateRange.endDateKey
    ),
    aggregateVisitorCohortFromDb(
      cols,
      selectedMonthBounds.startDateKey,
      selectedMonthBounds.endDateKey
    ),
    cols.analyticsDailySummary
      .find(
        {
          dateIst: {
            $gte: params.dateRange.startDateKey,
            $lte: params.dateRange.endDateKey,
          },
        },
        { projection: { _id: 0 } }
      )
      .toArray(),
    cols.analyticsDailySummary
      .find(
        {
          $or: [{ apiTotal: { $gt: 0 } }, { apiHealthChecks: { $gt: 0 } }],
        },
        { projection: { _id: 0, dateIst: 1 } }
      )
      .sort({ dateIst: 1 })
      .limit(1)
      .toArray(),
    fetchOrdersWithPaymentsAndItems(cols, {
      createdAt: {
        $gte: params.dateRange.startUtcIso,
        $lte: params.dateRange.endUtcIso,
      },
      isTestOrder: { $ne: true },
      paymentStatus: { $ne: 'NOT CHARGED' },
    }),
    // Indexed two-way lookup (payments.verifiedAt + orders.createdAt) preserves
    // payment.verifiedAt ?? order.createdAt (IST) without scanning full order history.
    fetchSixMonthOrdersIndexed(
      cols,
      sixMonthStartBounds.startUtcIso,
      selectedMonthBounds.endUtcIso
    ),
    cols.orders
      .aggregate<{ count: number }>([
        {
          $match: {
            isTestOrder: { $ne: true },
            paymentStatus: { $in: ['Paid', 'Partially Refunded'] },
          },
        },
        { $group: { _id: '$userId', ordersCount: { $sum: 1 } } },
        { $match: { ordersCount: { $gt: 1 } } },
        { $count: 'count' },
      ])
      .toArray(),
    cols.orders
      .find(
        {
          isTestOrder: { $ne: true },
          paymentStatus: { $in: ['Paid', 'Partially Refunded', 'Refunded'] },
        },
        { projection: { _id: 0, createdAt: 1 } }
      )
      .sort({ createdAt: 1 })
      .limit(1)
      .toArray(),
  ]);

  const businessAll = computeBusinessMetricsForOrders(rangeOrders);
  const monthlyRevenue = computeMonthlyRevenueBreakdown({
    selectedMonthKey: params.selectedMonthKey,
    currentMonthKey,
    orders: sixMonthOrders,
    earliestMonthKey: earliestOrderRow[0]?.createdAt
      ? toIstMonthKey(earliestOrderRow[0].createdAt)
      : currentMonthKey,
  });

  // Consistent business definition: both monthly completed orders and monthly revenue
  // use verified payment/completion timestamp (payment.verifiedAt ?? order.createdAt).
  const journey = buildJourneyFunnelFromServerSummary(
    monthCohortSummary,
    monthlyRevenue.selectedMonth.ordersCount
  );

  const pendingAfterFlush = getPendingApiMetricsSnapshot();
  const earliestDbMonitoringDateKey = earliestMonitoringRows[0]?.dateIst ?? null;
  const summaryStats = aggregateDailySummaries(
    summaryDocs,
    pendingAfterFlush,
    {
      startDateKey: params.dateRange.startDateKey,
      endDateKey: params.dateRange.endDateKey,
    },
    earliestDbMonitoringDateKey
  );

  return {
    dateRange: {
      preset: params.dateRange.preset,
      startDateKey: params.dateRange.startDateKey,
      endDateKey: params.dateRange.endDateKey,
      label: params.dateRange.label,
      daysCount: params.dateRange.daysCount,
      timezone: params.dateRange.timezone,
    },
    traffic: {
      totalVisitorsAllTime: Number(allTimeVisitAgg[0]?.totalVisitors ?? 0),
      totalVisitsAllTime: Number(allTimeVisitAgg[0]?.totalVisits ?? 0),
      periodVisitors: periodCohortSummary.cohortVisitors,
      monthlyVisitors: monthCohortSummary.cohortVisitors,
      selectedMonthKey: selectedMonthBounds.monthKey,
      selectedMonthLabel: selectedMonthBounds.label,
      returningVisitorsAllTime: Number(allTimeVisitAgg[0]?.returningVisitors ?? 0),
      returningVisitorsInPeriod: periodCohortSummary.returningVisitors,
      repeatCustomersAllTime: Number(repeatCustomersAllTimeAgg[0]?.count ?? 0),
      repeatCustomersInPeriod: businessAll.repeatCustomersCount,
      pageViewsInPeriod: summaryStats.pageViewsInPeriod,
      topPages: summaryStats.topPages,
    },
    journey: {
      cohortMonthKey: selectedMonthBounds.monthKey,
      cohortMonthLabel: selectedMonthBounds.label,
      ...journey,
    },
    business: {
      totalUnitsSold: businessAll.totalUnitsSold,
      totalOrdersCount: businessAll.totalOrdersCount,
      qualifyingPaidOrdersCount: businessAll.qualifyingPaidOrdersCount,
      pendingOrdersCount: businessAll.pendingOrdersCount,
      placedOrdersCount: businessAll.placedOrdersCount,
      processingOrdersCount: businessAll.processingOrdersCount,
      dispatchedOrdersCount: businessAll.dispatchedOrdersCount,
      completedOrdersCount: businessAll.completedOrdersCount,
      cancelledOrdersCount: businessAll.cancelledOrdersCount,
      refundedOrdersCount: businessAll.refundedOrdersCount,
      grossSalesRupees: businessAll.grossSalesRupees,
      refundedAmountRupees: businessAll.refundedAmountRupees,
      netCollectedRevenueRupees: businessAll.netCollectedRevenueRupees,
      topSellingProducts: businessAll.topSellingProducts,
    },
    monthlyRevenue,
    apiHealth: summaryStats.apiHealth,
  };
}

export interface RepeatCustomerRawOrderRow {
  id: string;
  userId: string;
  totalPaise: number;
  refundedPaise?: number;
  createdAt: string;
  shippingAddressJson?: string | null;
}

export interface RepeatCustomerRawUserRow {
  id: string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
}

function parseShippingContactFallback(shippingAddressJson?: string | null): {
  fullName: string;
  phone: string;
  email: string;
} {
  if (!shippingAddressJson) return { fullName: '', phone: '', email: '' };
  try {
    const parsed = JSON.parse(shippingAddressJson) as {
      fullName?: string;
      phone?: string;
      email?: string;
    };
    return {
      fullName: typeof parsed.fullName === 'string' ? parsed.fullName.trim() : '',
      phone: typeof parsed.phone === 'string' ? parsed.phone.trim() : '',
      email: typeof parsed.email === 'string' ? parsed.email.trim() : '',
    };
  } catch {
    return { fullName: '', phone: '', email: '' };
  }
}

/**
 * Pure ranking helper for repeat customers.
 * Sorted strictly by highest paid order count first, then net spend, then most recent order.
 */
export function buildRepeatCustomerRankings(params: {
  orders: RepeatCustomerRawOrderRow[];
  usersById: Map<string, RepeatCustomerRawUserRow>;
  minOrders: number;
  search?: string;
  page?: number;
  limit?: number;
}): RepeatCustomersResponse {
  const safeMinOrders = params.minOrders <= 1 ? 1 : 2;
  const safePage = Math.max(1, Math.floor(params.page ?? 1));
  const safeLimit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 50)));
  const searchNorm = (params.search ?? '').trim().toLowerCase();

  interface Acc {
    userId: string;
    paidOrderCount: number;
    totalNetSpendPaise: number;
    totalRefundedPaise: number;
    firstOrderAt: string;
    lastOrderAt: string;
    recentOrders: Array<{ id: string; createdAt: string }>;
    fallbackName: string;
    fallbackPhone: string;
    fallbackEmail: string;
  }

  const byUser = new Map<string, Acc>();
  for (const order of params.orders) {
    if (!order.userId) continue;
    const totalPaise = Math.max(0, Number(order.totalPaise || 0));
    const refundedPaise = Math.min(totalPaise, Math.max(0, Number(order.refundedPaise || 0)));
    const netPaise = Math.max(0, totalPaise - refundedPaise);
    const createdAt = order.createdAt || '';
    const fb = parseShippingContactFallback(order.shippingAddressJson);

    const existing = byUser.get(order.userId);
    if (!existing) {
      byUser.set(order.userId, {
        userId: order.userId,
        paidOrderCount: 1,
        totalNetSpendPaise: netPaise,
        totalRefundedPaise: refundedPaise,
        firstOrderAt: createdAt,
        lastOrderAt: createdAt,
        recentOrders: [{ id: order.id, createdAt }],
        fallbackName: fb.fullName,
        fallbackPhone: fb.phone,
        fallbackEmail: fb.email,
      });
    } else {
      existing.paidOrderCount += 1;
      existing.totalNetSpendPaise += netPaise;
      existing.totalRefundedPaise += refundedPaise;
      if (createdAt && (!existing.firstOrderAt || createdAt < existing.firstOrderAt)) {
        existing.firstOrderAt = createdAt;
      }
      if (createdAt && (!existing.lastOrderAt || createdAt > existing.lastOrderAt)) {
        existing.lastOrderAt = createdAt;
        if (fb.fullName) existing.fallbackName = fb.fullName;
        if (fb.phone) existing.fallbackPhone = fb.phone;
        if (fb.email) existing.fallbackEmail = fb.email;
      } else {
        if (!existing.fallbackName && fb.fullName) existing.fallbackName = fb.fullName;
        if (!existing.fallbackPhone && fb.phone) existing.fallbackPhone = fb.phone;
        if (!existing.fallbackEmail && fb.email) existing.fallbackEmail = fb.email;
      }
      existing.recentOrders.push({ id: order.id, createdAt });
    }
  }

  let repeatCustomersAllTime = 0;
  let topPaidOrderCount = 0;
  const allRanked: RepeatCustomerRankingItem[] = [];

  for (const acc of byUser.values()) {
    if (acc.paidOrderCount > 1) repeatCustomersAllTime += 1;
    if (acc.paidOrderCount > topPaidOrderCount) topPaidOrderCount = acc.paidOrderCount;
    if (acc.paidOrderCount < safeMinOrders) continue;

    const user = params.usersById.get(acc.userId);
    const name = (user?.name?.trim() || acc.fallbackName || 'Customer').slice(0, 120);
    const email = (user?.email?.trim() || acc.fallbackEmail || '').slice(0, 160);
    const phone = (user?.phone?.trim() || acc.fallbackPhone || '').slice(0, 40);
    const recentOrderIds = acc.recentOrders
      .sort((a, b) => (b.createdAt > a.createdAt ? 1 : b.createdAt < a.createdAt ? -1 : 0))
      .slice(0, 3)
      .map((o) => o.id);

    allRanked.push({
      rank: 0,
      userId: acc.userId,
      name,
      email,
      phone,
      paidOrderCount: acc.paidOrderCount,
      repeatTimes: Math.max(0, acc.paidOrderCount - 1),
      totalNetSpendRupees: paiseToRupees(acc.totalNetSpendPaise),
      totalRefundedRupees: paiseToRupees(acc.totalRefundedPaise),
      firstOrderAt: acc.firstOrderAt,
      lastOrderAt: acc.lastOrderAt,
      recentOrderIds,
    });
  }

  allRanked.sort((a, b) => {
    if (b.paidOrderCount !== a.paidOrderCount) return b.paidOrderCount - a.paidOrderCount;
    if (b.totalNetSpendRupees !== a.totalNetSpendRupees) {
      return b.totalNetSpendRupees - a.totalNetSpendRupees;
    }
    return b.lastOrderAt > a.lastOrderAt ? 1 : b.lastOrderAt < a.lastOrderAt ? -1 : 0;
  });

  // Assign global rank before search filter so a searched customer still displays their true rank
  for (let i = 0; i < allRanked.length; i += 1) {
    allRanked[i].rank = i + 1;
  }

  const filtered = searchNorm
    ? allRanked.filter((c) => {
        if (c.name.toLowerCase().includes(searchNorm)) return true;
        if (c.email.toLowerCase().includes(searchNorm)) return true;
        if (c.phone.toLowerCase().includes(searchNorm)) return true;
        if (c.recentOrderIds.some((id) => id.toLowerCase().includes(searchNorm))) return true;
        return false;
      })
    : allRanked;

  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / safeLimit));
  const clampedPage = Math.min(safePage, totalPages);
  const offset = (clampedPage - 1) * safeLimit;
  const pageItems = filtered.slice(offset, offset + safeLimit);
  const totalPaidOrdersCount = filtered.reduce((sum, c) => sum + c.paidOrderCount, 0);

  return {
    customers: pageItems,
    pagination: {
      page: clampedPage,
      limit: safeLimit,
      totalCount,
      totalPages,
    },
    summary: {
      matchingCustomersCount: totalCount,
      repeatCustomersAllTime,
      totalPaidOrdersCount,
      topPaidOrderCount,
    },
    minOrders: safeMinOrders,
  };
}

/**
 * Fetches ranked repeat (or all paying) customers directly from MongoDB using the
 * exact same paid non-test order definition as the Repeat Customers KPI card.
 */
export async function fetchRepeatCustomersRanked(
  cols: Pick<MongoCollections, 'orders' | 'users'>,
  params: {
    minOrders?: number;
    search?: string;
    page?: number;
    limit?: number;
  } = {}
): Promise<RepeatCustomersResponse> {
  const safeMinOrders = (params.minOrders ?? 2) <= 1 ? 1 : 2;
  const safePage = Math.max(1, Math.floor(params.page ?? 1));
  const safeLimit = Math.min(100, Math.max(1, Math.floor(params.limit ?? 50)));
  const searchRaw = (params.search ?? '').trim();

  const groupedRows = await cols.orders
    .aggregate<{
      _id: string;
      paidOrderCount: number;
      totalNetSpendPaise: number;
      totalRefundedPaise: number;
      firstOrderAt: string;
      lastOrderAt: string;
      recentOrders: Array<{ id: string; createdAt: string }>;
      latestShippingAddressJson?: string | null;
    }>([
      {
        $match: {
          isTestOrder: { $ne: true },
          paymentStatus: { $in: ['Paid', 'Partially Refunded'] },
        },
      },
      {
        $lookup: {
          from: 'payments',
          localField: 'id',
          foreignField: 'orderId',
          as: 'pay',
        },
      },
      {
        $addFields: {
          refundedPaiseClamped: {
            $min: [
              '$totalPaise',
              { $max: [0, { $ifNull: [{ $first: '$pay.refundedAmountPaise' }, 0] }] },
            ],
          },
        },
      },
      {
        $addFields: {
          netPaise: { $max: [0, { $subtract: ['$totalPaise', '$refundedPaiseClamped'] }] },
        },
      },
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: '$userId',
          paidOrderCount: { $sum: 1 },
          totalNetSpendPaise: { $sum: '$netPaise' },
          totalRefundedPaise: { $sum: '$refundedPaiseClamped' },
          firstOrderAt: { $min: '$createdAt' },
          lastOrderAt: { $max: '$createdAt' },
          recentOrders: { $push: { id: '$id', createdAt: '$createdAt' } },
          latestShippingAddressJson: { $first: '$shippingAddressJson' },
        },
      },
      {
        $project: {
          _id: 1,
          paidOrderCount: 1,
          totalNetSpendPaise: 1,
          totalRefundedPaise: 1,
          firstOrderAt: 1,
          lastOrderAt: 1,
          recentOrders: { $slice: ['$recentOrders', 3] },
          latestShippingAddressJson: 1,
        },
      },
      { $sort: { paidOrderCount: -1, totalNetSpendPaise: -1, lastOrderAt: -1 } },
    ])
    .toArray();

  let repeatCustomersAllTime = 0;
  let topPaidOrderCount = 0;
  for (const row of groupedRows) {
    if (row.paidOrderCount > 1) repeatCustomersAllTime += 1;
    if (row.paidOrderCount > topPaidOrderCount) topPaidOrderCount = row.paidOrderCount;
  }

  const eligibleRows = groupedRows.filter((row) => row.paidOrderCount >= safeMinOrders);
  if (eligibleRows.length === 0) {
    return {
      customers: [],
      pagination: { page: 1, limit: safeLimit, totalCount: 0, totalPages: 1 },
      summary: {
        matchingCustomersCount: 0,
        repeatCustomersAllTime,
        totalPaidOrdersCount: 0,
        topPaidOrderCount,
      },
      minOrders: safeMinOrders,
    };
  }

  const userIds = eligibleRows.map((row) => row._id).filter(Boolean);
  const userDocs = await cols.users
    .find(
      { id: { $in: userIds } },
      { projection: { _id: 0, id: 1, name: 1, email: 1, phone: 1 } }
    )
    .toArray();
  const usersById = new Map(userDocs.map((u) => [u.id, u]));

  const rankedAll: RepeatCustomerRankingItem[] = eligibleRows.map((row, idx) => {
    const user = usersById.get(row._id);
    const fb = parseShippingContactFallback(row.latestShippingAddressJson);
    return {
      rank: idx + 1,
      userId: row._id,
      name: (user?.name?.trim() || fb.fullName || 'Customer').slice(0, 120),
      email: (user?.email?.trim() || fb.email || '').slice(0, 160),
      phone: (user?.phone?.trim() || fb.phone || '').slice(0, 40),
      paidOrderCount: Math.max(0, Number(row.paidOrderCount || 0)),
      repeatTimes: Math.max(0, Number(row.paidOrderCount || 0) - 1),
      totalNetSpendRupees: paiseToRupees(Math.max(0, Number(row.totalNetSpendPaise || 0))),
      totalRefundedRupees: paiseToRupees(Math.max(0, Number(row.totalRefundedPaise || 0))),
      firstOrderAt: row.firstOrderAt || '',
      lastOrderAt: row.lastOrderAt || '',
      recentOrderIds: (row.recentOrders ?? []).map((o) => o.id).filter(Boolean),
    };
  });

  const searchNorm = searchRaw.toLowerCase();
  const filtered = searchNorm
    ? rankedAll.filter(
        (c) =>
          c.name.toLowerCase().includes(searchNorm) ||
          c.email.toLowerCase().includes(searchNorm) ||
          c.phone.toLowerCase().includes(searchNorm) ||
          c.recentOrderIds.some((id) => id.toLowerCase().includes(searchNorm))
      )
    : rankedAll;

  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / safeLimit));
  const clampedPage = Math.min(safePage, totalPages);
  const offset = (clampedPage - 1) * safeLimit;
  const customers = filtered.slice(offset, offset + safeLimit);
  const totalPaidOrdersCount = filtered.reduce((sum, c) => sum + c.paidOrderCount, 0);

  return {
    customers,
    pagination: {
      page: clampedPage,
      limit: safeLimit,
      totalCount,
      totalPages,
    },
    summary: {
      matchingCustomersCount: totalCount,
      repeatCustomersAllTime,
      totalPaidOrdersCount,
      topPaidOrderCount,
    },
    minOrders: safeMinOrders,
  };
}

