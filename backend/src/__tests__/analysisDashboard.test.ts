import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import {
  getIstMonthBoundsUtc,
  isFutureIstMonth,
  resolveAnalyticsDateRange,
  toIstDateKey,
  toIstMonthKey,
} from '../../../shared/analyticsDates.ts';
import {
  isAnalyticsTrackingAllowed,
  resolveOrRotateSession,
  resolveOrRotateSessionLocked,
  SESSION_TIMEOUT_MS,
  setAnalyticsAuthState,
  type StorageLike,
  trackStoreEvent,
  trackStoreVisit,
  type WebLocksLike,
} from '../../../frontend/src/services/analyticsClient.ts';
import { createApp } from '../../server.ts';
import type { AnalyticsDailySummaryDoc, MongoCollections } from '../db/collections.ts';
import {
  buildLast6MonthSlots,
  computeAdminOverviewMetrics,
} from '../routes/adminRoutes.ts';
import {
  aggregateDailySummaries,
  aggregateVisitorCohort,
  aggregateVisitorCohortFromDb,
  ANALYTICS_DAILY_VISITOR_RETENTION_DAYS,
  backfillDailyVisitorTtlExpireAt,
  buildAdminAnalysisReport,
  buildJourneyFunnelFromServerSummary,
  buildRepeatCustomerRankings,
  computeBusinessMetricsForOrders,
  computeJourneyFunnel,
  computeMonthlyRevenueBreakdown,
  fetchSixMonthOrdersIndexed,
  getOrderEffectiveCompletedAtIso,
  recordStorefrontEvent,
  recordVerifiedOrderCompletedEvent,
  recordVisitorSession,
  sanitizePublicAnalyticsPath,
} from '../services/analytics.ts';
import {
  flushPendingApiMetricsNow,
  getFailedMetricBatchIdsForTest,
  getPendingApiMetricsSnapshot,
  MAX_METRIC_BATCH_RETRY_AGE_MS,
  MAX_TRACKED_ENDPOINTS_PER_DAY,
  METRIC_BATCH_LEDGER_TTL_DAYS,
  normalizeApiEndpointKey,
  OTHER_ENDPOINT_BUCKET_KEY,
  recordApiRequestMetric,
  resetPendingApiMetricsForTest,
} from '../services/apiMetrics.ts';

function getByPath(obj: Record<string, unknown>, dotPath: string): unknown {
  const parts = dotPath.split('.');
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(p);
      cur = Number.isInteger(idx) ? cur[idx] : undefined;
    } else {
      cur = (cur as Record<string, unknown>)[p];
    }
  }
  return cur;
}

function matchesFilter(doc: Record<string, unknown>, filter: Record<string, unknown>): boolean {
  for (const [k, cond] of Object.entries(filter)) {
    const val = getByPath(doc, k);
    if (cond !== null && typeof cond === 'object' && !Array.isArray(cond)) {
      const ops = cond as Record<string, unknown>;
      if ('$ne' in ops) {
        if (Array.isArray(val)) {
          if (val.includes(ops.$ne)) return false;
        } else if (val === ops.$ne) {
          return false;
        }
      }
      if ('$exists' in ops) {
        const exists = val !== undefined;
        if (Boolean(ops.$exists) !== exists) return false;
      }
    } else if (Array.isArray(val)) {
      if (!val.includes(cond)) return false;
    } else if (val !== cond) {
      return false;
    }
  }
  return true;
}

function startTestServer() {
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  const app = createApp({ enableStaticHtmlFallback: false });
  const server = http.createServer(app);
  return new Promise<{
    baseUrl: string;
    close: () => Promise<void>;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => {
              process.env.NODE_ENV = prevNodeEnv;
              done();
            });
          }),
      });
    });
  });
}

function createFakeDailyVisitorCols(options?: {
  injectDuplicateKeyErrorsOnceOnInsert?: boolean;
}) {
  const visits = new Map<string, Record<string, unknown>>();
  const daily = new Map<string, Record<string, unknown>>();
  const summaries = new Map<string, Record<string, unknown>>();
  const injectedKeys = new Set<string>();

  const applyUpdate = (
    target: Record<string, unknown>,
    update: Record<string, Record<string, unknown>>
  ) => {
    if (update.$set) {
      for (const [k, v] of Object.entries(update.$set)) {
        if (k.includes('.')) {
          const [parent, child] = k.split('.');
          const cur = (target[parent] as Record<string, unknown>) ?? {};
          cur[child] = v;
          target[parent] = cur;
        } else {
          target[k] = v;
        }
      }
    }
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        const delta = Number(v);
        if (k.includes('.')) {
          const [parent, child] = k.split('.');
          const cur = (target[parent] as Record<string, unknown>) ?? {};
          cur[child] = Number(cur[child] ?? 0) + delta;
          target[parent] = cur;
        } else {
          target[k] = Number(target[k] ?? 0) + delta;
        }
      }
    }
    if (update.$addToSet) {
      for (const [k, v] of Object.entries(update.$addToSet)) {
        const arr = Array.isArray(target[k]) ? [...(target[k] as unknown[])] : [];
        if (!arr.includes(v)) arr.push(v);
        target[k] = arr;
      }
    }
  };

  const makeKey = (filter: Record<string, unknown>, fields: string[]) =>
    fields.map((f) => String(filter[f] ?? '')).join('|');

  const cols = {
    storeVisits: {
      async findOne(filter: Record<string, unknown>) {
        const doc = visits.get(String(filter.visitorId));
        return doc && matchesFilter(doc, filter) ? doc : null;
      },
      async updateOne(
        filter: Record<string, unknown>,
        update: Record<string, Record<string, unknown>>,
        opts?: { upsert?: boolean }
      ) {
        const key = String(filter.visitorId);
        const existing = visits.get(key);
        if (existing) {
          if (!matchesFilter(existing, filter)) {
            return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
          }
          applyUpdate(existing, update);
          return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
        }
        if (!opts?.upsert) {
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
        }
        if (options?.injectDuplicateKeyErrorsOnceOnInsert && !injectedKeys.has(`v:${key}`)) {
          injectedKeys.add(`v:${key}`);
          // Simulate a concurrent winner inserting right before our write
          visits.set(key, structuredClone(update.$setOnInsert ?? {}));
          throw Object.assign(new Error('E11000 duplicate key error collection: store_visits'), {
            code: 11000,
          });
        }
        const doc = structuredClone(update.$setOnInsert ?? {});
        // On genuine insert, $set / $inc / $addToSet apply too (MongoDB semantics)
        applyUpdate(doc, update);
        visits.set(key, doc);
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: key };
      },
    },
    analyticsDailyVisitors: {
      async findOne(filter: Record<string, unknown>) {
        for (const doc of daily.values()) {
          if (matchesFilter(doc, filter)) return doc;
        }
        return null;
      },
      async updateOne(
        filter: Record<string, unknown>,
        update: Record<string, Record<string, unknown>>,
        opts?: { upsert?: boolean }
      ) {
        const key = makeKey(filter, ['dateIst', 'visitorId']);
        const existing = daily.get(key);
        if (existing) {
          if (!matchesFilter(existing, filter)) {
            return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
          }
          applyUpdate(existing, update);
          return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
        }
        if (!opts?.upsert) {
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
        }
        if (options?.injectDuplicateKeyErrorsOnceOnInsert && !injectedKeys.has(`d:${key}`)) {
          injectedKeys.add(`d:${key}`);
          daily.set(key, structuredClone(update.$setOnInsert ?? {}));
          throw Object.assign(
            new Error('E11000 duplicate key error collection: analytics_daily_visitors'),
            { code: 11000 }
          );
        }
        const doc = structuredClone(update.$setOnInsert ?? {});
        applyUpdate(doc, update);
        daily.set(key, doc);
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: key };
      },
    },
    analyticsDailySummary: {
      async findOne(filter: Record<string, unknown>) {
        return summaries.get(String(filter.dateIst)) ?? null;
      },
      async updateOne(
        filter: Record<string, unknown>,
        update: Record<string, Record<string, unknown>>,
        opts?: { upsert?: boolean }
      ) {
        const key = String(filter.dateIst);
        const existing = summaries.get(key);
        if (existing) {
          applyUpdate(existing, update);
          return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
        }
        if (!opts?.upsert) {
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
        }
        if (options?.injectDuplicateKeyErrorsOnceOnInsert && !injectedKeys.has(`s:${key}`)) {
          injectedKeys.add(`s:${key}`);
          summaries.set(key, {
            dateIst: key,
            pageViews: 0,
            pages: {},
            apiTotal: 0,
            apiSuccess: 0,
            apiError4xx: 0,
            apiError5xx: 0,
            apiDurationSumMs: 0,
            apiHealthChecks: 0,
            apiEndpoints: {},
          });
          throw Object.assign(
            new Error('E11000 duplicate key error collection: analytics_daily_summary'),
            { code: 11000 }
          );
        }
        const doc = structuredClone(update.$setOnInsert ?? {});
        applyUpdate(doc, update);
        summaries.set(key, doc);
        return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1, upsertedId: key };
      },
    },
  };

  return { cols: cols as unknown as MongoCollections, visits, daily, summaries };
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

test('IST date helpers respect UTC+05:30 midnight and month boundaries', () => {
  const isoCrossMonth = '2026-03-31T19:00:00.000Z';
  assert.equal(toIstDateKey(isoCrossMonth), '2026-04-01');
  assert.equal(toIstMonthKey(isoCrossMonth), '2026-04');

  const isoBeforeMidnight = '2026-03-31T18:29:59.000Z';
  assert.equal(toIstDateKey(isoBeforeMidnight), '2026-03-31');
  assert.equal(toIstMonthKey(isoBeforeMidnight), '2026-03');

  const aprilBounds = getIstMonthBoundsUtc('2026-04');
  assert.equal(aprilBounds.startDateKey, '2026-04-01');
  assert.equal(aprilBounds.endDateKey, '2026-04-30');
  assert.equal(aprilBounds.startUtcIso, '2026-03-31T18:30:00.000Z');
  assert.equal(aprilBounds.endUtcIso, '2026-04-30T18:29:59.999Z');
});

test('resolveAnalyticsDateRange and isFutureIstMonth validate presets, custom ranges, and future limits', () => {
  const now = new Date('2026-05-10T10:00:00.000Z');

  const today = resolveAnalyticsDateRange({ preset: 'today', now });
  assert.equal(today.ok, true);
  if (today.ok) {
    assert.equal(today.range.startDateKey, '2026-05-10');
    assert.equal(today.range.endDateKey, '2026-05-10');
    assert.equal(today.range.daysCount, 1);
  }

  const yesterday = resolveAnalyticsDateRange({ preset: 'yesterday', now });
  assert.equal(yesterday.ok, true);
  if (yesterday.ok) {
    assert.equal(yesterday.range.startDateKey, '2026-05-09');
    assert.equal(yesterday.range.endDateKey, '2026-05-09');
  }

  const validCustom = resolveAnalyticsDateRange({
    preset: 'custom',
    startDate: '2026-05-01',
    endDate: '2026-05-10',
    now,
  });
  assert.equal(validCustom.ok, true);

  assert.equal(
    resolveAnalyticsDateRange({
      preset: 'custom',
      startDate: '2026-05-10',
      endDate: '2026-05-01',
      now,
    }).ok,
    false
  );
  assert.equal(
    resolveAnalyticsDateRange({
      preset: 'custom',
      startDate: '2026-05-01',
      endDate: '2026-05-11',
      now,
    }).ok,
    false
  );
  assert.equal(
    resolveAnalyticsDateRange({
      preset: 'custom',
      startDate: '2024-01-01',
      endDate: '2026-05-10',
      now,
    }).ok,
    false
  );
  assert.equal(resolveAnalyticsDateRange({ preset: 'invalid_preset', now }).ok, false);

  assert.equal(isFutureIstMonth('2026-06', now), true);
  assert.equal(isFutureIstMonth('2026-05', now), false);
  assert.equal(isFutureIstMonth('2026-04', now), false);
});

test('sanitizePublicAnalyticsPath excludes admin, API, assets, and private query params', () => {
  assert.equal(sanitizePublicAnalyticsPath('/admin'), null);
  assert.equal(sanitizePublicAnalyticsPath('/admin/orders'), null);
  assert.equal(sanitizePublicAnalyticsPath('/api/admin/overview'), null);
  assert.equal(sanitizePublicAnalyticsPath('/assets/logo.webp'), null);
  assert.equal(sanitizePublicAnalyticsPath('/shop?category=Popcorn&token=secret123'), '/shop?category=Popcorn');
  assert.equal(sanitizePublicAnalyticsPath('/product/popcorn-cheddar-cheese'), '/product/popcorn-cheddar-cheese');
  assert.equal(sanitizePublicAnalyticsPath('/'), '/');
});

test('recordVisitorSession distinguishes same-session reload vs returning multi-session visitor and legacy records', async () => {
  const { cols, visits, daily } = createFakeDailyVisitorCols();
  const now = new Date('2026-05-10T08:00:00.000Z');

  const first = await recordVisitorSession(cols, {
    visitorId: 'visitor_alpha_1234',
    sessionId: 'session_001',
    path: '/',
    now,
  });
  assert.equal(first.isNewSession, true);

  // Same session reload must NOT increment sessionCount or visitCount
  const reload = await recordVisitorSession(cols, {
    visitorId: 'visitor_alpha_1234',
    sessionId: 'session_001',
    path: '/shop',
    now: new Date('2026-05-10T08:05:00.000Z'),
  });
  assert.equal(reload.isNewSession, false);
  assert.equal(visits.get('visitor_alpha_1234')?.sessionCount, 1);
  assert.equal(visits.get('visitor_alpha_1234')?.visitCount, 1);

  // New session marks returning visitor
  const secondSession = await recordVisitorSession(cols, {
    visitorId: 'visitor_alpha_1234',
    sessionId: 'session_002',
    path: '/product/popcorn-cheddar-cheese',
    now: new Date('2026-05-10T10:00:00.000Z'),
  });
  assert.equal(secondSession.isNewSession, true);
  assert.equal(visits.get('visitor_alpha_1234')?.sessionCount, 2);
  assert.equal(visits.get('visitor_alpha_1234')?.visitCount, 2);

  const dailyRow = daily.get('2026-05-10|visitor_alpha_1234');
  assert.equal((dailyRow?.sessionIds as string[]).length, 2);
  assert.equal((dailyRow?.stages as Record<string, boolean>).homeVisit, true);
  assert.equal((dailyRow?.stages as Record<string, boolean>).productView, true);
  // TTL retention stamp is a BSON Date ~400 days ahead
  assert.ok(dailyRow?.ttlExpireAt instanceof Date);
  const diffDays = ((dailyRow!.ttlExpireAt as Date).getTime() - now.getTime()) / (24 * 60 * 60 * 1000);
  assert.equal(Math.round(diffDays), ANALYTICS_DAILY_VISITOR_RETENTION_DAYS);

  // Legacy visitor with visitCount=5 but NO reliable sessionCount starts at sessionCount=1 (NOT returning!)
  visits.set('visitor_legacy_999', {
    visitorId: 'visitor_legacy_999',
    firstVisitedAt: '2026-01-01T00:00:00.000Z',
    lastVisitedAt: '2026-01-05T00:00:00.000Z',
    visitCount: 5,
    lastPath: '/',
  });
  const legacyFirst = await recordVisitorSession(cols, {
    visitorId: 'visitor_legacy_999',
    sessionId: 'legacy_sess_1',
    path: '/',
    now,
  });
  assert.equal(legacyFirst.isNewSession, true);
  assert.equal(visits.get('visitor_legacy_999')?.sessionCount, 1);
  assert.equal(visits.get('visitor_legacy_999')?.visitCount, 6);

  // Only after a SECOND genuine distinct session does sessionCount become 2
  const legacySecond = await recordVisitorSession(cols, {
    visitorId: 'visitor_legacy_999',
    sessionId: 'legacy_sess_2',
    path: '/shop',
    now: new Date(now.getTime() + 60 * 60 * 1000),
  });
  assert.equal(legacySecond.isNewSession, true);
  assert.equal(visits.get('visitor_legacy_999')?.sessionCount, 2);

  // Admin path must be skipped completely
  const adminSkip = await recordVisitorSession(cols, {
    visitorId: 'visitor_alpha_1234',
    sessionId: 'session_003',
    path: '/admin/orders',
    now,
  });
  assert.equal(adminSkip.skipped, true);
});

test('concurrent first-visitor requests, storefront events, and order_completed handle E11000 races safely', async () => {
  const { cols, visits, daily, summaries } = createFakeDailyVisitorCols({
    injectDuplicateKeyErrorsOnceOnInsert: true,
  });
  const now = new Date('2026-05-10T09:00:00.000Z');

  // Simultaneous cold-start visit + page_view + product_view + add_to_cart + duplicate order_completed
  const results = await Promise.all([
    recordVisitorSession(cols, {
      visitorId: 'visitor_race_0001',
      sessionId: 'session_race_1',
      path: '/',
      now,
    }),
    recordStorefrontEvent(cols, {
      visitorId: 'visitor_race_0001',
      sessionId: 'session_race_1',
      eventType: 'page_view',
      path: '/',
      now,
    }),
    recordStorefrontEvent(cols, {
      visitorId: 'visitor_race_0001',
      sessionId: 'session_race_1',
      eventType: 'product_view',
      path: '/product/popcorn-cheddar-cheese',
      now,
    }),
    recordStorefrontEvent(cols, {
      visitorId: 'visitor_race_0001',
      sessionId: 'session_race_1',
      eventType: 'add_to_cart',
      path: '/product/popcorn-cheddar-cheese',
      now,
    }),
    recordVerifiedOrderCompletedEvent(cols, {
      orderId: 'BJ-RACE-0001',
      userId: 'user_race',
      analyticsVisitorId: 'visitor_race_0001',
      isTestOrder: false,
      occurredAtIso: now.toISOString(),
    }),
    recordVerifiedOrderCompletedEvent(cols, {
      orderId: 'BJ-RACE-0001',
      userId: 'user_race',
      analyticsVisitorId: 'visitor_race_0001',
      isTestOrder: false,
      occurredAtIso: now.toISOString(),
    }),
  ]);

  assert.equal(results[0].skipped, false);
  assert.equal(visits.get('visitor_race_0001')?.sessionCount, 1);
  assert.equal(visits.get('visitor_race_0001')?.visitCount, 1);

  const dailyRow = daily.get('2026-05-10|visitor_race_0001');
  assert.ok(dailyRow);
  const stages = dailyRow!.stages as Record<string, boolean>;
  assert.equal(stages.homeVisit, true);
  assert.equal(stages.productView, true);
  assert.equal(stages.addToCart, true);
  assert.equal(stages.orderCompleted, true);
  assert.deepEqual(dailyRow!.completedOrderIds, ['BJ-RACE-0001']);
  assert.equal(summaries.get('2026-05-10')?.pageViews, 1);

  // At least one of the two concurrent order_completed calls recorded; duplicates never duplicated
  const recordedCount = [results[4], results[5]].filter((r) => r.recorded).length;
  assert.ok(recordedCount >= 1 && recordedCount <= 2);
  const thirdCall = await recordVerifiedOrderCompletedEvent(cols, {
    orderId: 'BJ-RACE-0001',
    userId: 'user_race',
    analyticsVisitorId: 'visitor_race_0001',
    isTestOrder: false,
    occurredAtIso: now.toISOString(),
  });
  assert.equal(thirdCall.recorded, false);
  assert.equal(thirdCall.reason, 'duplicate');
});

test('multiple tabs share one session and rotate only after 30 minutes of inactivity', () => {
  const sharedStorage = createMemoryStorage();
  let seq = 0;
  const makeId = (p: string) => `${p}_test_${++seq}_abc`;

  const t0 = 1_700_000_000_000;
  const tab1 = resolveOrRotateSession(sharedStorage, t0, makeId);
  // Second tab opened 2 minutes later shares exact same session ID
  const tab2 = resolveOrRotateSession(sharedStorage, t0 + 2 * 60 * 1000, makeId);
  assert.equal(tab1.id, tab2.id);

  // Activity at +29 minutes refreshes existing session (does not rotate)
  const active = resolveOrRotateSession(sharedStorage, t0 + 29 * 60 * 1000, makeId);
  assert.equal(active.id, tab1.id);

  // Activity strictly after 30 minutes of inactivity mints a new session
  const rotated = resolveOrRotateSession(
    sharedStorage,
    t0 + 29 * 60 * 1000 + SESSION_TIMEOUT_MS + 1000,
    makeId
  );
  assert.notEqual(rotated.id, tab1.id);
});

test('recordStorefrontEvent tracks page views safely and verified order_completed deduplicates by orderId', async () => {
  const { cols, summaries } = createFakeDailyVisitorCols();
  const now = new Date('2026-05-10T09:00:00.000Z');

  await recordStorefrontEvent(cols, {
    visitorId: 'visitor_beta_56789',
    sessionId: 'session_b1',
    eventType: 'page_view',
    path: '/shop?category=Popcorn',
    category: 'Popcorn',
    now,
  });

  const adminEvent = await recordStorefrontEvent(cols, {
    visitorId: 'visitor_beta_56789',
    sessionId: 'session_b1',
    eventType: 'page_view',
    path: '/admin',
    now,
  });
  assert.equal(adminEvent.skipped, true);

  assert.equal(summaries.get('2026-05-10')?.pageViews, 1);

  const testOrder = await recordVerifiedOrderCompletedEvent(cols, {
    orderId: 'BJ-TEST-0001',
    userId: 'user_1',
    analyticsVisitorId: 'visitor_beta_56789',
    isTestOrder: true,
    occurredAtIso: now.toISOString(),
  });
  assert.equal(testOrder.recorded, false);
  assert.equal(testOrder.reason, 'test_order');

  const firstOrder = await recordVerifiedOrderCompletedEvent(cols, {
    orderId: 'BJ-2026-9001',
    userId: 'user_1',
    analyticsVisitorId: 'visitor_beta_56789',
    isTestOrder: false,
    occurredAtIso: now.toISOString(),
  });
  assert.equal(firstOrder.recorded, true);

  const dupOrder = await recordVerifiedOrderCompletedEvent(cols, {
    orderId: 'BJ-2026-9001',
    userId: 'user_1',
    analyticsVisitorId: 'visitor_beta_56789',
    isTestOrder: false,
    occurredAtIso: now.toISOString(),
  });
  assert.equal(dupOrder.recorded, false);
  assert.equal(dupOrder.reason, 'duplicate');
});

test('computeJourneyFunnel and server summary builder match on all 6 stages, skipped stages, and drop-off', () => {
  const cohort = aggregateVisitorCohort([
    {
      dateIst: '2026-05-01',
      updatedAt: '2026-05-01T10:00:00.000Z',
      visitorId: 'v1',
      sessionIds: ['s1'],
      stages: { homeVisit: true, categoryExplore: true, productView: true, addToCart: true, checkoutStarted: true, orderCompleted: true },
    },
    {
      dateIst: '2026-05-02',
      updatedAt: '2026-05-02T10:00:00.000Z',
      visitorId: 'v2',
      sessionIds: ['s2', 's3'],
      stages: { homeVisit: true, categoryExplore: false, productView: true, addToCart: true, checkoutStarted: false, orderCompleted: false },
    },
    {
      dateIst: '2026-05-03',
      updatedAt: '2026-05-03T10:00:00.000Z',
      visitorId: 'v3',
      sessionIds: ['s4'],
      stages: { homeVisit: true, categoryExplore: false, productView: false, addToCart: false, checkoutStarted: false, orderCompleted: false },
    },
    {
      dateIst: '2026-05-04',
      updatedAt: '2026-05-04T10:00:00.000Z',
      visitorId: 'v4',
      sessionIds: ['s5'],
      stages: { homeVisit: false, categoryExplore: false, productView: true, addToCart: false, checkoutStarted: true, orderCompleted: true },
    },
  ]);

  const funnel = computeJourneyFunnel(cohort, 2);
  const serverFunnel = buildJourneyFunnelFromServerSummary(
    {
      cohortVisitors: 4,
      returningVisitors: 1,
      homeVisit: 3,
      categoryExplore: 1,
      productView: 3,
      addToCart: 2,
      checkoutStarted: 2,
      orderCompleted: 2,
      droppedAt0: 1,
      droppedAt1: 0,
      droppedAt2: 0,
      droppedAt3: 1,
      droppedAt4: 0,
    },
    2
  );
  assert.deepEqual(serverFunnel, funnel);
  assert.equal(funnel.stages[0].droppedAtStage, 1);
  assert.equal(funnel.stages[3].droppedAtStage, 1);
  assert.equal(funnel.stages[5].droppedAtStage, 0);
});

test('computeBusinessMetricsForOrders and revenue/completion timestamps stay consistent across IST boundaries', () => {
  const orders = [
    // Created 2026-03-31 18:10 UTC (23:40 IST Mar 31), verified 2026-03-31 19:00 UTC (00:30 IST Apr 1)
    {
      id: 'BJ-CROSS-VERIFY',
      userId: 'u1',
      status: 'Completed',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Paid',
      isTestOrder: false,
      totalPaise: 50000,
      refundedAmountPaise: 0,
      createdAt: '2026-03-31T18:10:00.000Z',
      paymentVerifiedAt: '2026-03-31T19:00:00.000Z',
      items: [{ productId: 'p1', productNameSnapshot: 'Popcorn Cheddar', quantity: 2, lineTotalPaise: 50000 }],
    },
    {
      id: 'BJ-2',
      userId: 'u1',
      status: 'Dispatched',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Partially Refunded',
      isTestOrder: false,
      totalPaise: 40000,
      refundedAmountPaise: 10000,
      createdAt: '2026-04-10T10:00:00.000Z',
      paymentVerifiedAt: '2026-04-10T10:02:00.000Z',
      items: [{ productId: 'p2', productNameSnapshot: 'Peri Peri Makhana', quantity: 3, lineTotalPaise: 40000 }],
    },
    {
      id: 'BJ-3',
      userId: 'u2',
      status: 'Cancelled',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Refunded',
      isTestOrder: false,
      totalPaise: 25000,
      refundedAmountPaise: 25000,
      createdAt: '2026-04-15T10:00:00.000Z',
      items: [{ productId: 'p3', productNameSnapshot: 'Salted Chips', quantity: 1, lineTotalPaise: 25000 }],
    },
    {
      id: 'BJ-TEST',
      userId: 'u1',
      status: 'Completed',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Paid',
      isTestOrder: true,
      totalPaise: 999900,
      refundedAmountPaise: 0,
      createdAt: '2026-04-12T10:00:00.000Z',
      items: [{ productId: 'p1', productNameSnapshot: 'Popcorn Cheddar', quantity: 99, lineTotalPaise: 999900 }],
    },
    {
      id: 'BJ-FAIL',
      userId: 'u3',
      status: 'Payment Failed',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Failed',
      isTestOrder: false,
      totalPaise: 30000,
      refundedAmountPaise: 0,
      createdAt: '2026-04-12T10:00:00.000Z',
      items: [{ productId: 'p1', productNameSnapshot: 'Popcorn Cheddar', quantity: 1, lineTotalPaise: 30000 }],
    },
  ];

  assert.equal(getOrderEffectiveCompletedAtIso(orders[0]), '2026-03-31T19:00:00.000Z');
  assert.equal(getOrderEffectiveCompletedAtIso(orders[2]), '2026-04-15T10:00:00.000Z');

  const biz = computeBusinessMetricsForOrders(orders);
  assert.equal(biz.totalOrdersCount, 3);
  assert.equal(biz.qualifyingPaidOrdersCount, 2);
  assert.equal(biz.totalUnitsSold, 5);
  assert.equal(biz.grossSalesRupees, 1150);
  assert.equal(biz.refundedAmountRupees, 350);
  assert.equal(biz.netCollectedRevenueRupees, 800);
  assert.equal(biz.repeatCustomersCount, 1);

  const aprilMonthly = computeMonthlyRevenueBreakdown({
    selectedMonthKey: '2026-04',
    currentMonthKey: '2026-05',
    orders,
  });
  // BJ-CROSS-VERIFY belongs to April 2026 IST via paymentVerifiedAt!
  assert.equal(aprilMonthly.selectedMonth.netRevenueRupees, 800);
  assert.equal(aprilMonthly.selectedMonth.ordersCount, 2);
  assert.equal(aprilMonthly.selectedMonth.dailyBreakdown[0].netRupees, 500);

  const marchEmpty = computeMonthlyRevenueBreakdown({
    selectedMonthKey: '2026-03',
    currentMonthKey: '2026-05',
    orders,
  });
  assert.equal(marchEmpty.selectedMonth.ordersCount, 0);
  assert.equal(marchEmpty.selectedMonth.netRevenueRupees, 0);
});

test('legacy buildLast6MonthSlots and computeAdminOverviewMetrics align to IST midnight', () => {
  // 2026-03-31 19:00 UTC === 2026-04-01 00:30 IST
  const refDate = new Date('2026-03-31T19:00:00.000Z');
  const slots = buildLast6MonthSlots(refDate);
  assert.equal(slots.length, 6);
  assert.equal(slots[5].monthKey, '2026-04');
  assert.equal(slots[0].monthKey, '2025-11');

  const metrics = computeAdminOverviewMetrics({
    orders: [
      {
        id: 'ord_ist_edge',
        status: 'Completed',
        paymentMethod: 'Online Payment',
        paymentStatus: 'Paid',
        totalPaise: 25000,
        createdAt: '2026-03-31T19:15:00.000Z', // 2026-04-01 00:45 IST
      },
    ],
    payments: [],
    reviews: [],
    products: [],
    variants: [],
    users: [],
    lowStockThreshold: 5,
    referenceDate: refDate,
  });

  assert.equal(metrics.monthlyRevenues[5].monthKey, '2026-04');
  assert.equal(metrics.monthlyRevenues[5].revenueRupees, 250);
  assert.equal(metrics.monthlyRevenues[4].monthKey, '2026-03');
  assert.equal(metrics.monthlyRevenues[4].revenueRupees, 0);
});

test('apiMetrics partial flush never double-counts succeeded day buckets and folds overflow endpoints into OTHER /api/*', async () => {
  resetPendingApiMetricsForTest();
  const day1 = new Date('2026-05-09T10:00:00.000Z');
  const day2 = new Date('2026-05-10T10:00:00.000Z');

  recordApiRequestMetric({ method: 'GET', path: '/api/products', statusCode: 200, durationMs: 25, now: day1 });
  for (let i = 0; i < MAX_TRACKED_ENDPOINTS_PER_DAY + 5; i += 1) {
    recordApiRequestMetric({
      method: 'GET',
      path: `/api/route-${i}`,
      statusCode: 200,
      durationMs: 10,
      now: day2,
    });
  }

  const persisted = new Map<string, number>();
  const batchLedger = new Set<string>();
  let failDay2Once = true;

  const mockCols = {
    analyticsMetricBatches: {
      async insertOne(doc: { batchId: string }) {
        if (batchLedger.has(doc.batchId)) {
          throw Object.assign(new Error('E11000 duplicate key on batchId'), { code: 11000 });
        }
        batchLedger.add(doc.batchId);
        return { insertedId: doc.batchId };
      },
    },
    analyticsDailySummary: {
      async updateOne(filter: { dateIst: string }, update: { $inc: Record<string, number> }) {
        if (filter.dateIst === '2026-05-10' && failDay2Once) {
          failDay2Once = false;
          throw new Error('transient mongo write error');
        }
        persisted.set(
          filter.dateIst,
          (persisted.get(filter.dateIst) ?? 0) + (update.$inc.apiTotal ?? 0)
        );
        return { matchedCount: 1, modifiedCount: 1 };
      },
    },
  } as unknown as Pick<MongoCollections, 'analyticsDailySummary' | 'analyticsMetricBatches'>;

  const execTx = async <T>(work: (session: undefined) => Promise<T>): Promise<T> => {
    const ledgerBackup = new Set(batchLedger);
    const persistedBackup = new Map(persisted);
    try {
      return await work(undefined);
    } catch (err) {
      batchLedger.clear();
      for (const id of ledgerBackup) batchLedger.add(id);
      persisted.clear();
      for (const [k, v] of persistedBackup.entries()) persisted.set(k, v);
      throw err;
    }
  };

  await flushPendingApiMetricsNow({
    colsOverride: mockCols,
    execTxOverride: execTx,
    skipDbConfigCheck: true,
  });

  // Day 1 succeeded -> MUST NOT remain in pending buffer!
  // Day 2 failed -> MUST remain in pending buffer with overflow folded into OTHER /api/*
  const afterPartial = getPendingApiMetricsSnapshot();
  assert.equal(afterPartial.length, 1);
  assert.equal(afterPartial[0].dateIst, '2026-05-10');
  assert.equal(afterPartial[0].apiEndpoints.get(OTHER_ENDPOINT_BUCKET_KEY)?.count, 5);
  assert.equal(persisted.get('2026-05-09'), 1);

  // Retry flushes ONLY day 2; day 1 count stays exactly 1 (zero double counting!)
  await flushPendingApiMetricsNow({
    colsOverride: mockCols,
    execTxOverride: execTx,
    skipDbConfigCheck: true,
  });
  assert.equal(getPendingApiMetricsSnapshot().length, 0);
  assert.equal(persisted.get('2026-05-09'), 1);
  assert.equal(persisted.get('2026-05-10'), MAX_TRACKED_ENDPOINTS_PER_DAY + 5);
});

test('graceful shutdown flush awaits an active in-flight flush and persists newly arrived metrics', async () => {
  resetPendingApiMetricsForTest();
  const now = new Date('2026-05-10T12:00:00.000Z');
  recordApiRequestMetric({ method: 'GET', path: '/api/products', statusCode: 200, durationMs: 12, now });

  let releaseFirstWrite!: () => void;
  const firstWriteBlocked = new Promise<void>((resolve) => {
    releaseFirstWrite = resolve;
  });
  let totalFlushed = 0;
  const batchLedger = new Set<string>();

  const mockCols = {
    analyticsMetricBatches: {
      async insertOne(doc: { batchId: string }) {
        if (batchLedger.has(doc.batchId)) {
          throw Object.assign(new Error('E11000 duplicate key on batchId'), { code: 11000 });
        }
        batchLedger.add(doc.batchId);
        return { insertedId: doc.batchId };
      },
    },
    analyticsDailySummary: {
      async updateOne(_filter: { dateIst: string }, update: { $inc: Record<string, number> }) {
        if (totalFlushed === 0) {
          await firstWriteBlocked;
        }
        totalFlushed += update.$inc.apiTotal ?? 0;
        return { matchedCount: 1, modifiedCount: 1 };
      },
    },
  } as unknown as Pick<MongoCollections, 'analyticsDailySummary' | 'analyticsMetricBatches'>;

  const execTx = async <T>(work: (session: undefined) => Promise<T>): Promise<T> => work(undefined);

  const backgroundFlush = flushPendingApiMetricsNow({
    colsOverride: mockCols,
    execTxOverride: execTx,
    skipDbConfigCheck: true,
  });
  // Simulate request finishing while periodic flush is mid-flight
  recordApiRequestMetric({ method: 'POST', path: '/api/store/event', statusCode: 200, durationMs: 8, now });

  const shutdownFlush = flushPendingApiMetricsNow({
    colsOverride: mockCols,
    execTxOverride: execTx,
    skipDbConfigCheck: true,
    waitForActive: true,
  });

  releaseFirstWrite();
  await Promise.all([backgroundFlush, shutdownFlush]);

  assert.equal(totalFlushed, 2);
  assert.equal(getPendingApiMetricsSnapshot().length, 0);
});

test('aggregateDailySummaries keeps earliest monitoring date independent of selected range filter', () => {
  const docs: AnalyticsDailySummaryDoc[] = [
    {
      dateIst: '2026-05-10',
      pageViews: 5,
      pages: { '/': 5 },
      apiTotal: 10,
      apiSuccess: 9,
      apiError4xx: 1,
      apiError5xx: 0,
      apiDurationSumMs: 100,
      apiHealthChecks: 1,
      apiEndpoints: {},
      updatedAt: '2026-05-10T10:00:00.000Z',
    },
  ];

  const stats = aggregateDailySummaries(
    docs,
    [],
    { startDateKey: '2026-05-10', endDateKey: '2026-05-10' },
    '2026-01-15'
  );
  assert.equal(stats.apiHealth.monitoringSinceDateKey, '2026-01-15');
});

test('aggregateVisitorCohortFromDb uses server-side aggregate instead of unbounded find().toArray()', async () => {
  let aggregateCalled = false;
  let findCalled = false;
  const mockCols = {
    analyticsDailyVisitors: {
      find() {
        findCalled = true;
        throw new Error('Must not call unbounded find().toArray() for visitor cohort');
      },
      aggregate() {
        aggregateCalled = true;
        return {
          async toArray() {
            return [
              {
                cohortVisitors: 12,
                returningVisitors: 4,
                homeVisit: 10,
                categoryExplore: 6,
                productView: 8,
                addToCart: 3,
                checkoutStarted: 2,
                orderCompleted: 1,
                droppedAt0: 2,
                droppedAt1: 1,
                droppedAt2: 4,
                droppedAt3: 2,
                droppedAt4: 1,
              },
            ];
          },
        };
      },
    },
  } as unknown as Pick<MongoCollections, 'analyticsDailyVisitors'>;

  const summary = await aggregateVisitorCohortFromDb(mockCols, '2026-05-01', '2026-05-10');
  assert.equal(aggregateCalled, true);
  assert.equal(findCalled, false);
  assert.equal(summary.cohortVisitors, 12);
  assert.equal(summary.returningVisitors, 4);
});

test('buildAdminAnalysisReport propagates MongoDB read errors instead of returning silent zeros', async () => {
  const failingCols = {
    storeVisits: {
      aggregate() {
        return { async toArray() { throw new Error('mongo connection lost'); } };
      },
    },
    analyticsDailyVisitors: {
      aggregate() {
        return { async toArray() { return []; } };
      },
    },
    analyticsDailySummary: {
      find() {
        return {
          sort() { return this; },
          limit() { return this; },
          async toArray() { return []; },
        };
      },
    },
    payments: {
      find() {
        return {
          async toArray() { return []; },
        };
      },
    },
    orders: {
      aggregate() {
        return { async toArray() { return []; } };
      },
      find() {
        return {
          sort() { return this; },
          limit() { return this; },
          async toArray() { return []; },
        };
      },
    },
  } as unknown as MongoCollections;

  const rangeRes = resolveAnalyticsDateRange({
    preset: '7d',
    now: new Date('2026-05-10T10:00:00.000Z'),
  });
  assert.equal(rangeRes.ok, true);
  if (!rangeRes.ok) return;

  await assert.rejects(
    () =>
      buildAdminAnalysisReport(failingCols, {
        dateRange: rangeRes.range,
        selectedMonthKey: '2026-05',
        now: new Date('2026-05-10T10:00:00.000Z'),
      }),
    /mongo connection lost/
  );
});

test('mounted Express routers record full /api/* paths, exclude static assets, strip queries, and skip DB-unconfigured telemetry gracefully', async () => {
  resetPendingApiMetricsForTest();
  const srv = await startTestServer();
  try {
    assert.equal(normalizeApiEndpointKey('GET', '/api/orders/BJ-2026-1234/status'), 'GET /api/orders/:id/status');
    assert.equal(normalizeApiEndpointKey('GET', '/api/users/alice@example.com'), 'GET /api/users/:redacted');
    assert.equal(normalizeApiEndpointKey('GET', '/api/products/popcorn-cheddar-cheese'), 'GET /api/products/:slug');

    const adminRes = await fetch(`${srv.baseUrl}/api/admin/overview?range=30d&token=ignoreme`);
    assert.ok(adminRes.status === 401 || adminRes.status === 503, `Expected 401 or 503, got ${adminRes.status}`);

    const visitRes = await fetch(`${srv.baseUrl}/api/store/visit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({ visitorId: 'visitor_test_12345', sessionId: 'session_123', path: '/' }),
    });
    assert.equal(visitRes.status, 200);
    const visitJson = (await visitRes.json()) as { ok: boolean; skipped?: boolean };
    assert.equal(visitJson.ok, true);

    const eventRes = await fetch(`${srv.baseUrl}/api/store/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' },
      body: JSON.stringify({
        visitorId: 'visitor_test_12345',
        sessionId: 'session_123',
        eventType: 'page_view',
        path: '/',
      }),
    });
    assert.equal(eventRes.status, 200);
    const eventJson = (await eventRes.json()) as { ok: boolean; skipped?: boolean };
    assert.equal(eventJson.ok, true);

    await fetch(`${srv.baseUrl}/assets/logo.webp`);

    const pending = getPendingApiMetricsSnapshot();
    assert.ok(pending.length >= 1, 'Expected pending API metrics bucket');
    const endpoints = new Map<string, number>();
    for (const bucket of pending) {
      for (const [k, v] of bucket.apiEndpoints.entries()) {
        endpoints.set(k, (endpoints.get(k) ?? 0) + v.count);
      }
    }

    assert.ok((endpoints.get('GET /api/admin/overview') ?? 0) >= 1, 'Missing GET /api/admin/overview');
    assert.ok((endpoints.get('POST /api/store/visit') ?? 0) >= 1, 'Missing POST /api/store/visit');
    assert.ok((endpoints.get('POST /api/store/event') ?? 0) >= 1, 'Missing POST /api/store/event');
    for (const epKey of endpoints.keys()) {
      assert.ok(!epKey.includes('ignoreme') && !epKey.includes('?'), `Query string leaked into ${epKey}`);
      assert.ok(!epKey.includes('/assets/'), `Static asset recorded in ${epKey}`);
    }

    const { PUBLIC_TRACKABLE_EVENT_TYPES } = await import('../services/analytics.ts');
    assert.equal(
      (PUBLIC_TRACKABLE_EVENT_TYPES as readonly string[]).includes('order_completed'),
      false
    );
  } finally {
    await srv.close();
    resetPendingApiMetricsForTest();
  }
});

test('frontend removes redundant home_visit event and never falls back to all-time order counts in period cards', () => {
  const root = process.cwd();
  const appSource = fs.readFileSync(path.join(root, 'frontend/src/App.tsx'), 'utf8');
  assert.ok(!appSource.includes("trackStoreEvent('home_visit'"), 'Redundant home_visit call should be removed');

  const sectionSource = fs.readFileSync(
    path.join(root, 'frontend/src/components/AdminAnalysisSection.tsx'),
    'utf8'
  );
  assert.ok(
    !sectionSource.includes("metrics?.ordersByStatus"),
    'Period-filtered cards must not fall back to all-time metrics.ordersByStatus'
  );
  assert.ok(
    !sectionSource.includes('metrics?.pendingOrdersCount'),
    'Period-filtered cards must not fall back to all-time metrics.pendingOrdersCount'
  );
});

test('apiMetrics idempotency prevents double-counting after ambiguous commit timeout and keeps failed batches discrete', async () => {
  resetPendingApiMetricsForTest();
  assert.ok(
    MAX_METRIC_BATCH_RETRY_AGE_MS < METRIC_BATCH_LEDGER_TTL_DAYS * 24 * 60 * 60 * 1000,
    'Retry age limit must be strictly shorter than metric batch ledger TTL'
  );

  const now = new Date('2026-05-10T10:00:00.000Z');
  recordApiRequestMetric({ method: 'GET', path: '/api/products', statusCode: 200, durationMs: 20, now });
  recordApiRequestMetric({ method: 'GET', path: '/api/products', statusCode: 200, durationMs: 30, now });

  const batchLedger = new Set<string>();
  const persisted = new Map<string, number>();
  let simulateLostAckOnce = true;

  const mockCols = {
    analyticsMetricBatches: {
      async insertOne(doc: { batchId: string }) {
        if (batchLedger.has(doc.batchId)) {
          throw Object.assign(new Error('E11000 duplicate key on batchId'), { code: 11000 });
        }
        batchLedger.add(doc.batchId);
        return { insertedId: doc.batchId };
      },
    },
    analyticsDailySummary: {
      async updateOne(filter: { dateIst: string }, update: { $inc: Record<string, number> }) {
        persisted.set(
          filter.dateIst,
          (persisted.get(filter.dateIst) ?? 0) + (update.$inc.apiTotal ?? 0)
        );
        return { matchedCount: 1, modifiedCount: 1 };
      },
    },
  } as unknown as Pick<MongoCollections, 'analyticsDailySummary' | 'analyticsMetricBatches'>;

  const execTx = async <T>(work: (session: undefined) => Promise<T>): Promise<T> => {
    const result = await work(undefined);
    if (simulateLostAckOnce) {
      simulateLostAckOnce = false;
      // Transaction ALREADY committed on MongoDB, but network ACK timed out!
      throw new Error('MongoNetworkTimeoutError: socket closed after commit');
    }
    return result;
  };

  // Attempt 1: server commits batchId + $inc(2), client sees timeout and retains discrete batch
  await flushPendingApiMetricsNow({
    colsOverride: mockCols,
    execTxOverride: execTx,
    skipDbConfigCheck: true,
    nowMs: now.getTime(),
  });

  const failedIdsAfterFirst = getFailedMetricBatchIdsForTest();
  assert.equal(failedIdsAfterFirst.length, 1);
  assert.equal(persisted.get('2026-05-10'), 2);

  // New live request arrives while failed batch is waiting — must NOT merge into failed batch!
  recordApiRequestMetric({ method: 'GET', path: '/api/health', statusCode: 200, durationMs: 5, now });
  recordApiRequestMetric({ method: 'POST', path: '/api/store/visit', statusCode: 200, durationMs: 15, now });

  // Attempt 2: failed batch hits E11000 (already applied, 0 extra increments); new live batch applies cleanly once
  await flushPendingApiMetricsNow({
    colsOverride: mockCols,
    execTxOverride: execTx,
    skipDbConfigCheck: true,
    nowMs: now.getTime() + 1000,
  });

  assert.equal(getFailedMetricBatchIdsForTest().length, 0);
  assert.equal(getPendingApiMetricsSnapshot().length, 0);
  // 2 (from ambiguous batch, NOT 4!) + 1 (from new live /api/store/visit batch) = 3
  assert.equal(persisted.get('2026-05-10'), 3);
  assert.equal(batchLedger.size, 2);

  // Verify expired failed batch (> MAX_METRIC_BATCH_RETRY_AGE_MS) is pruned safely before ledger TTL expires
  resetPendingApiMetricsForTest();
  recordApiRequestMetric({ method: 'GET', path: '/api/products', statusCode: 200, durationMs: 10, now });
  const alwaysFailTx = async <T>(): Promise<T> => {
    throw new Error('offline');
  };
  await flushPendingApiMetricsNow({
    colsOverride: mockCols,
    execTxOverride: alwaysFailTx,
    skipDbConfigCheck: true,
    nowMs: now.getTime(),
  });
  assert.equal(getFailedMetricBatchIdsForTest().length, 1);

  await flushPendingApiMetricsNow({
    colsOverride: mockCols,
    execTxOverride: alwaysFailTx,
    skipDbConfigCheck: true,
    nowMs: now.getTime() + MAX_METRIC_BATCH_RETRY_AGE_MS + 1000,
  });
  assert.equal(getFailedMetricBatchIdsForTest().length, 0);
});

test('backfillDailyVisitorTtlExpireAt is idempotent, supports dry-run, skips malformed docs, and existing update paths heal missing ttlExpireAt', async () => {
  const docs: Array<Record<string, unknown>> = [
    { _id: 1, dateIst: '2026-02-01', updatedAt: '2026-02-01T10:00:00.000Z' },
    { _id: 2, dateIst: '2026-03-01', updatedAt: '2026-03-01T10:00:00.000Z', ttlExpireAt: null },
    { _id: 3, dateIst: '2026-04-01', updatedAt: '2026-04-01T10:00:00.000Z', ttlExpireAt: new Date('2027-06-01T00:00:00.000Z') },
    { _id: 4, dateIst: 'invalid-date', updatedAt: 'not-a-date' },
  ];

  const matchMissing = (d: Record<string, unknown>) =>
    d.ttlExpireAt === undefined || d.ttlExpireAt === null;

  const mockBackfillCols = {
    analyticsDailyVisitors: {
      find(filter: Record<string, unknown>) {
        const gtClause = Array.isArray(filter.$and)
          ? (filter.$and as Array<Record<string, unknown>>).find((c) => '_id' in c)
          : undefined;
        const gtId = gtClause ? Number((gtClause._id as { $gt: number }).$gt) : undefined;
        let rows = docs.filter((d) => matchMissing(d));
        if (gtId !== undefined) {
          rows = rows.filter((d) => Number(d._id) > gtId);
        }
        return {
          sort() { return this; },
          limit(n: number) {
            rows = rows.slice(0, n);
            return this;
          },
          async toArray() {
            return rows.map((d) => ({ _id: d._id, dateIst: d.dateIst, updatedAt: d.updatedAt }));
          },
        };
      },
      async bulkWrite(ops: Array<{ updateOne: { filter: Record<string, unknown>; update: { $set: { ttlExpireAt: Date } } } }>) {
        let modifiedCount = 0;
        for (const op of ops) {
          const doc = docs.find((d) => d._id === op.updateOne.filter._id);
          if (doc && matchMissing(doc)) {
            doc.ttlExpireAt = op.updateOne.update.$set.ttlExpireAt;
            modifiedCount += 1;
          }
        }
        return { modifiedCount };
      },
    },
  } as unknown as MongoCollections;

  // Dry-run updates zero documents
  const dryRes = await backfillDailyVisitorTtlExpireAt(mockBackfillCols, {
    batchSize: 2,
    dryRun: true,
  });
  assert.equal(dryRes.dryRun, true);
  assert.equal(dryRes.scanned, 3);
  assert.equal(dryRes.eligible, 2);
  assert.equal(dryRes.skipped, 1);
  assert.equal(dryRes.updated, 0);
  assert.equal(docs[0].ttlExpireAt, undefined);

  // Real run updates only docs 1 & 2, skips invalid doc 4, leaves already-set doc 3 untouched
  const existingDoc3Ttl = docs[2].ttlExpireAt;
  const run1 = await backfillDailyVisitorTtlExpireAt(mockBackfillCols, { batchSize: 2 });
  assert.equal(run1.updated, 2);
  assert.equal(run1.skipped, 1);
  const readTtl = (idx: number): unknown => docs[idx].ttlExpireAt;
  assert.ok(readTtl(0) instanceof Date);
  assert.ok(readTtl(1) instanceof Date);
  assert.equal(readTtl(2), existingDoc3Ttl);
  assert.equal(readTtl(3), undefined);

  // Re-run is idempotent: updates 0 docs and terminates cleanly despite skipped malformed doc
  const run2 = await backfillDailyVisitorTtlExpireAt(mockBackfillCols, { batchSize: 2 });
  assert.equal(run2.scanned, 1);
  assert.equal(run2.eligible, 0);
  assert.equal(run2.skipped, 1);
  assert.equal(run2.updated, 0);

  // Verify existing-record update paths (Path 1 new session & Path 2 existing session) heal missing ttlExpireAt
  const { cols, daily } = createFakeDailyVisitorCols();
  daily.set('2026-05-10|visitor_old_doc_p1', {
    dateIst: '2026-05-10',
    visitorId: 'visitor_old_doc_p1',
    sessionIds: ['sess_old_1'],
    stages: { homeVisit: true, categoryExplore: false, productView: false, addToCart: false, checkoutStarted: false, orderCompleted: false },
    updatedAt: '2026-05-10T05:00:00.000Z',
  });
  await recordVisitorSession(cols, {
    visitorId: 'visitor_old_doc_p1',
    sessionId: 'sess_new_2', // Path 1
    path: '/shop',
    now: new Date('2026-05-10T08:00:00.000Z'),
  });
  assert.ok(daily.get('2026-05-10|visitor_old_doc_p1')?.ttlExpireAt instanceof Date);

  daily.set('2026-05-10|visitor_old_doc_p2', {
    dateIst: '2026-05-10',
    visitorId: 'visitor_old_doc_p2',
    sessionIds: ['sess_same'],
    stages: { homeVisit: true, categoryExplore: false, productView: false, addToCart: false, checkoutStarted: false, orderCompleted: false },
    updatedAt: '2026-05-10T05:00:00.000Z',
  });
  await recordStorefrontEvent(cols, {
    visitorId: 'visitor_old_doc_p2',
    sessionId: 'sess_same', // Path 2
    eventType: 'add_to_cart',
    path: '/product/popcorn-cheddar-cheese',
    now: new Date('2026-05-10T08:30:00.000Z'),
  });
  assert.ok(daily.get('2026-05-10|visitor_old_doc_p2')?.ttlExpireAt instanceof Date);
});

test('fetchSixMonthOrdersIndexed uses indexed payments.verifiedAt and orders.createdAt lookups and handles late payment verification', async () => {
  const startUtcIso = '2025-11-30T18:30:00.000Z';
  const endUtcIso = '2026-05-31T18:29:59.999Z';

  const paymentsData = [
    // Old order created in 2024, verified inside the 6-month window!
    { orderId: 'ord_late_verified', verifiedAt: '2026-04-10T08:00:00.000Z', refundedAmountPaise: 0 },
    // Created in window, verified after window ends -> excluded
    { orderId: 'ord_verified_after', verifiedAt: '2026-06-05T08:00:00.000Z', refundedAmountPaise: 0 },
    // Test order verified inside window -> excluded
    { orderId: 'ord_test_paid', verifiedAt: '2026-04-12T08:00:00.000Z', refundedAmountPaise: 0 },
  ];

  const ordersData = [
    {
      id: 'ord_late_verified',
      userId: 'u1',
      status: 'Completed',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Paid',
      isTestOrder: false,
      totalPaise: 45000,
      createdAt: '2024-02-01T10:00:00.000Z',
    },
    {
      id: 'ord_legacy_no_verified',
      userId: 'u2',
      status: 'Completed',
      paymentMethod: 'Cash on Delivery',
      paymentStatus: 'Paid',
      isTestOrder: false,
      totalPaise: 30000,
      createdAt: '2026-03-15T10:00:00.000Z',
    },
    {
      id: 'ord_verified_after',
      userId: 'u3',
      status: 'Completed',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Paid',
      isTestOrder: false,
      totalPaise: 50000,
      createdAt: '2026-05-30T10:00:00.000Z',
    },
    {
      id: 'ord_test_paid',
      userId: 'u4',
      status: 'Completed',
      paymentMethod: 'Online Payment',
      paymentStatus: 'Paid',
      isTestOrder: true,
      totalPaise: 99900,
      createdAt: '2026-04-12T07:55:00.000Z',
    },
  ];

  let sawBoundedIdInMatch = false;
  let sawPaymentsVerifiedRange = false;
  let sawOrdersCreatedRange = false;

  const mockCols = {
    payments: {
      find(filter: { verifiedAt?: { $gte: string; $lte: string } }) {
        if (filter.verifiedAt?.$gte === startUtcIso && filter.verifiedAt?.$lte === endUtcIso) {
          sawPaymentsVerifiedRange = true;
        }
        const matched = paymentsData.filter(
          (p) =>
            p.verifiedAt >= (filter.verifiedAt?.$gte ?? '') &&
            p.verifiedAt <= (filter.verifiedAt?.$lte ?? '')
        );
        return { async toArray() { return matched.map((p) => ({ orderId: p.orderId })); } };
      },
    },
    orders: {
      find(filter: { createdAt?: { $gte: string; $lte: string }; paymentStatus?: { $in: string[] } }) {
        if (filter.createdAt?.$gte === startUtcIso && filter.createdAt?.$lte === endUtcIso) {
          sawOrdersCreatedRange = true;
        }
        const matched = ordersData.filter(
          (o) =>
            o.createdAt >= (filter.createdAt?.$gte ?? '') &&
            o.createdAt <= (filter.createdAt?.$lte ?? '') &&
            !o.isTestOrder &&
            (filter.paymentStatus?.$in ?? []).includes(o.paymentStatus)
        );
        return { async toArray() { return matched.map((o) => ({ id: o.id })); } };
      },
      aggregate(pipeline: Array<{ $match?: { id?: { $in?: string[] } } }>) {
        const match = pipeline[0]?.$match;
        if (Array.isArray(match?.id?.$in)) {
          sawBoundedIdInMatch = true;
        }
        const ids = new Set(match?.id?.$in ?? []);
        const rows = ordersData
          .filter((o) => ids.has(o.id) && !o.isTestOrder)
          .map((o) => {
            const pay = paymentsData.find((p) => p.orderId === o.id);
            const paymentVerifiedAt = pay?.verifiedAt ?? null;
            const effectiveCompletedAt = paymentVerifiedAt ?? o.createdAt;
            return {
              ...o,
              refundedAmountPaise: pay?.refundedAmountPaise ?? 0,
              paymentVerifiedAt,
              effectiveCompletedAt,
              items: [],
            };
          })
          .filter((o) => o.effectiveCompletedAt >= startUtcIso && o.effectiveCompletedAt <= endUtcIso);
        return { async toArray() { return rows; } };
      },
    },
  } as unknown as MongoCollections;

  const result = await fetchSixMonthOrdersIndexed(mockCols, startUtcIso, endUtcIso);
  assert.equal(sawPaymentsVerifiedRange, true);
  assert.equal(sawOrdersCreatedRange, true);
  assert.equal(sawBoundedIdInMatch, true);
  assert.deepEqual(
    result.map((r) => r.id).sort(),
    ['ord_late_verified', 'ord_legacy_no_verified']
  );
});

test('resolveOrRotateSessionLocked serializes simultaneous cross-tab startup under Web Locks and falls back safely when unavailable', async () => {
  const sharedStorage = createMemoryStorage();
  let lockChain: Promise<unknown> = Promise.resolve();
  let lockAcquisitions = 0;

  const fakeLocks: WebLocksLike = {
    async request(_name, _options, callback) {
      lockAcquisitions += 1;
      const run = lockChain.then(() => callback());
      lockChain = run.catch(() => undefined);
      return await run;
    },
  };

  let seq = 0;
  const makeId = (p: string) => `${p}_locked_${++seq}_xyz`;
  const t0 = 1_700_000_000_000;

  const [tab1, tab2, tab3] = await Promise.all([
    resolveOrRotateSessionLocked(sharedStorage, t0, makeId, fakeLocks),
    resolveOrRotateSessionLocked(sharedStorage, t0 + 100, makeId, fakeLocks),
    resolveOrRotateSessionLocked(sharedStorage, t0 + 200, makeId, fakeLocks),
  ]);

  assert.equal(lockAcquisitions, 3);
  assert.equal(tab1.id, tab2.id);
  assert.equal(tab2.id, tab3.id);
  assert.equal(seq, 1, 'Exclusive lock should mint only one session ID across simultaneous tabs');

  // Fallback when navigator.locks is unavailable (null)
  const fallbackStorage = createMemoryStorage();
  let fbSeq = 0;
  const fbMakeId = (p: string) => `${p}_fallback_${++fbSeq}_xyz`;
  const fbTab1 = await resolveOrRotateSessionLocked(fallbackStorage, t0, fbMakeId, null);
  const fbTab2 = await resolveOrRotateSessionLocked(fallbackStorage, t0 + 500, fbMakeId, null);
  assert.equal(fbTab1.id, fbTab2.id);
});

test('frontend analytics client pauses during auth loading, suppresses signed-in admins, and skips marking admin_excluded responses', async () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalFetch = globalThis.fetch;
  const localMem = createMemoryStorage();
  const sessionMem = createMemoryStorage();

  const recordedUrls: string[] = [];
  let responseBody: Record<string, unknown> = { ok: true };

  (globalThis as { window?: unknown }).window = {
    location: { pathname: '/shop', search: '', origin: 'http://localhost:3000' },
    localStorage: localMem,
    sessionStorage: sessionMem,
    crypto: { randomUUID: () => '12345678-1234-4123-8123-1234567890ab' },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    recordedUrls.push(url);
    if (url.includes('/api/status') || url.includes('/api/health')) {
      return new Response(JSON.stringify({ ok: true, databaseConfigured: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify(responseBody), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    // 1. Auth loading pauses tracking
    setAnalyticsAuthState({ loading: true, isAdmin: false });
    assert.equal(isAnalyticsTrackingAllowed(), false);
    await trackStoreVisit('/shop');
    await trackStoreEvent('page_view', { path: '/shop' });
    await trackStoreEvent('add_to_cart', { path: '/shop' });
    assert.equal(recordedUrls.length, 0, 'No telemetry should fire while auth is loading');

    // 2. Signed-in admin is completely excluded
    setAnalyticsAuthState({ loading: false, isAdmin: true });
    assert.equal(isAnalyticsTrackingAllowed(), false);
    await trackStoreVisit('/shop');
    await trackStoreEvent('page_view', { path: '/shop' });
    await trackStoreEvent('product_view', { path: '/product/makhana' });
    await trackStoreEvent('add_to_cart', { path: '/shop' });
    await trackStoreEvent('checkout_started', { path: '/checkout' });
    assert.equal(recordedUrls.length, 0, 'No telemetry should fire for a signed-in admin');

    // 3. Server-side admin_excluded response does not mark visitRecorded or stagesSent
    setAnalyticsAuthState({ loading: false, isAdmin: false });
    assert.equal(isAnalyticsTrackingAllowed(), true);
    responseBody = { ok: true, skipped: true, reason: 'admin_excluded' };
    await trackStoreVisit('/shop');
    await trackStoreEvent('category_explore', { path: '/shop', category: 'Makhana' });
    const rawStateAfterSkip = localMem.getItem('bj_session_state');
    const parsedAfterSkip = rawStateAfterSkip
      ? (JSON.parse(rawStateAfterSkip) as { visitRecorded?: boolean; stagesSent?: Record<string, 1> })
      : {};
    assert.equal(Boolean(parsedAfterSkip.visitRecorded), false);
    assert.equal(parsedAfterSkip.stagesSent?.category_explore, undefined);

    // 4. Normal customer tracking succeeds and records markers
    responseBody = { ok: true };
    recordedUrls.length = 0;
    await trackStoreVisit('/shop');
    await trackStoreEvent('category_explore', { path: '/shop', category: 'Makhana' });
    assert.ok(recordedUrls.some((u) => u.includes('/api/store/visit')));
    assert.ok(recordedUrls.some((u) => u.includes('/api/store/event')));
    const rawStateAfterCustomer = localMem.getItem('bj_session_state');
    const parsedAfterCustomer = rawStateAfterCustomer
      ? (JSON.parse(rawStateAfterCustomer) as { visitRecorded?: boolean; stagesSent?: Record<string, 1> })
      : {};
    assert.equal(parsedAfterCustomer.visitRecorded, true);
    assert.equal(parsedAfterCustomer.stagesSent?.category_explore, 1);
  } finally {
    setAnalyticsAuthState({ loading: false, isAdmin: false });
    (globalThis as { window?: unknown }).window = originalWindow;
    globalThis.fetch = originalFetch;
  }
});

test('backend storeRoutes excludes authenticated admins from /store/visit and /store/event before recording analytics', () => {
  const storeRoutesPath = path.resolve(process.cwd(), 'backend/src/routes/storeRoutes.ts');
  const source = fs.readFileSync(storeRoutesPath, 'utf8');

  const visitIdx = source.indexOf("'/store/visit'");
  const eventIdx = source.indexOf("'/store/event'");
  assert.ok(visitIdx > 0 && eventIdx > visitIdx);

  const visitSection = source.slice(visitIdx, eventIdx);
  const visitAdminCheck = visitSection.indexOf('resolveAuthenticatedAdminFromRequest(req)');
  const visitRecordCall = visitSection.indexOf('recordVisitorSession(');
  assert.ok(
    visitAdminCheck > 0 && visitRecordCall > visitAdminCheck,
    '/store/visit must check resolveAuthenticatedAdminFromRequest(req) before recordVisitorSession'
  );
  assert.ok(visitSection.includes("reason: 'admin_excluded'"));

  const eventSection = source.slice(eventIdx, eventIdx + 1600);
  const eventAdminCheck = eventSection.indexOf('resolveAuthenticatedAdminFromRequest(req)');
  const eventRecordCall = eventSection.indexOf('recordStorefrontEvent(');
  assert.ok(
    eventAdminCheck > 0 && eventRecordCall > eventAdminCheck,
    '/store/event must check resolveAuthenticatedAdminFromRequest(req) before recordStorefrontEvent'
  );
  assert.ok(eventSection.includes("reason: 'admin_excluded'"));
});

test('buildRepeatCustomerRankings sorts most repeated customers first, subtracts partial refunds, falls back to shipping contact, and preserves global rank on search', () => {
  const usersById = new Map([
    ['u_top', { id: 'u_top', name: 'Asha Patel', email: 'asha@example.com', phone: '9876543210' }],
    ['u_second_high_spend', { id: 'u_second_high_spend', name: 'Rohan Mehta', email: 'rohan@example.com', phone: '' }],
    ['u_second_low_spend', { id: 'u_second_low_spend', name: 'Meera Nair', email: 'meera@example.com', phone: '9123456789' }],
    ['u_once', { id: 'u_once', name: 'Single Buyer', email: 'single@example.com', phone: '9000000001' }],
  ]);

  const orders = [
    // u_top: 4 paid orders (3 repeats)
    { id: 'BJ-101', userId: 'u_top', totalPaise: 20000, createdAt: '2026-10-01T10:00:00.000Z' },
    { id: 'BJ-102', userId: 'u_top', totalPaise: 20000, createdAt: '2026-10-15T10:00:00.000Z' },
    { id: 'BJ-103', userId: 'u_top', totalPaise: 20000, refundedPaise: 5000, createdAt: '2026-11-01T10:00:00.000Z' },
    { id: 'BJ-104', userId: 'u_top', totalPaise: 20000, createdAt: '2026-12-01T10:00:00.000Z' },
    // u_second_high_spend: 2 paid orders, net 90000 paise = ₹900, shipping phone fallback
    {
      id: 'BJ-201',
      userId: 'u_second_high_spend',
      totalPaise: 50000,
      createdAt: '2026-11-10T10:00:00.000Z',
      shippingAddressJson: JSON.stringify({ phone: '9988776655', fullName: 'Rohan M.' }),
    },
    {
      id: 'BJ-202',
      userId: 'u_second_high_spend',
      totalPaise: 40000,
      createdAt: '2026-12-10T10:00:00.000Z',
      shippingAddressJson: JSON.stringify({ phone: '9988776655', fullName: 'Rohan M.' }),
    },
    // u_second_low_spend: 2 paid orders, net 30000 paise = ₹300 (ranks #3 behind Rohan)
    { id: 'BJ-301', userId: 'u_second_low_spend', totalPaise: 20000, createdAt: '2026-11-05T10:00:00.000Z' },
    { id: 'BJ-302', userId: 'u_second_low_spend', totalPaise: 15000, refundedPaise: 5000, createdAt: '2026-12-20T10:00:00.000Z' },
    // u_once: 1 paid order (excluded when minOrders=2)
    { id: 'BJ-401', userId: 'u_once', totalPaise: 99900, createdAt: '2026-12-23T10:00:00.000Z' },
  ];

  const repeatOnly = buildRepeatCustomerRankings({ orders, usersById, minOrders: 2 });
  assert.equal(repeatOnly.summary.repeatCustomersAllTime, 3);
  assert.equal(repeatOnly.summary.topPaidOrderCount, 4);
  assert.equal(repeatOnly.summary.totalPaidOrdersCount, 8);
  assert.deepEqual(
    repeatOnly.customers.map((c) => [c.rank, c.userId, c.paidOrderCount, c.repeatTimes, c.totalNetSpendRupees]),
    [
      [1, 'u_top', 4, 3, 750],
      [2, 'u_second_high_spend', 2, 1, 900],
      [3, 'u_second_low_spend', 2, 1, 300],
    ]
  );
  assert.equal(repeatOnly.customers[0].recentOrderIds[0], 'BJ-104');
  assert.equal(repeatOnly.customers[1].phone, '9988776655');
  assert.equal(repeatOnly.customers[0].totalRefundedRupees, 50);

  // Search preserves global rank (#3 for Meera)
  const searched = buildRepeatCustomerRankings({
    orders,
    usersById,
    minOrders: 2,
    search: 'meera@',
  });
  assert.equal(searched.customers.length, 1);
  assert.equal(searched.customers[0].rank, 3);
  assert.equal(searched.customers[0].userId, 'u_second_low_spend');

  // minOrders=1 includes single-order buyer ranked at #4
  const allBuyers = buildRepeatCustomerRankings({ orders, usersById, minOrders: 1 });
  assert.equal(allBuyers.customers.length, 4);
  assert.equal(allBuyers.customers[3].userId, 'u_once');
  assert.equal(allBuyers.customers[3].repeatTimes, 0);
});

test('adminRoutes exposes GET /repeat-customers behind requireAuth and requireAdmin', () => {
  const adminRoutesPath = path.resolve(process.cwd(), 'backend/src/routes/adminRoutes.ts');
  const source = fs.readFileSync(adminRoutesPath, 'utf8');
  const authGuardIdx = source.indexOf('router.use(requireAuth, requireAdmin');
  const routeIdx = source.indexOf("router.get('/repeat-customers'");
  assert.ok(authGuardIdx > 0 && routeIdx > authGuardIdx);
  assert.ok(source.slice(routeIdx, routeIdx + 500).includes('fetchRepeatCustomersRanked('));
});


