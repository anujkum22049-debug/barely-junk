import assert from 'node:assert/strict';
import http from 'node:http';
import test, { describe } from 'node:test';
import { createApp } from '../../server.ts';
import { buildMongoClientConfig, getMongoDbName } from '../db/mongodb.ts';
import {
  checkBackendDatabaseReady,
  resetBackendDatabaseReadyCache,
} from '../../../frontend/src/services/apiClient.ts';
import {
  acquireOperationLockWithStore,
  consumeSlidingWindowRateLimit,
  releaseOperationLockWithStore,
} from '../services/dbRateLimitAndLocks.ts';
import { cleanupExpiredAuthArtifacts } from '../services/maintenance.ts';

describe('Phase 4 — MongoDB Atlas Reliability, Locks, Rate Limits & Healthz', () => {
  test('enforces sliding window DB rate limits and resets after window expires', async () => {
    const table = new Map<string, { count: number; resetAtMs: number }>();
    const store = {
      async incrementAndGet({
        key,
        windowMs,
        nowMs,
      }: {
        key: string;
        windowMs: number;
        nowMs: number;
      }) {
        const existing = table.get(key);
        if (!existing || existing.resetAtMs <= nowMs) {
          const fresh = { count: 1, resetAtMs: nowMs + windowMs };
          table.set(key, fresh);
          return fresh;
        }
        existing.count += 1;
        return { ...existing };
      },
    };

    const t0 = 1_700_000_000_000;
    const first = await consumeSlidingWindowRateLimit(store, {
      key: 'otp:1',
      windowMs: 60_000,
      max: 2,
      nowMs: t0,
    });
    const second = await consumeSlidingWindowRateLimit(store, {
      key: 'otp:1',
      windowMs: 60_000,
      max: 2,
      nowMs: t0 + 1000,
    });
    const third = await consumeSlidingWindowRateLimit(store, {
      key: 'otp:1',
      windowMs: 60_000,
      max: 2,
      nowMs: t0 + 2000,
    });

    assert.equal(first.allowed, true);
    assert.equal(second.allowed, true);
    assert.equal(third.allowed, false);
    assert.equal(third.remaining, 0);

    const afterWindow = await consumeSlidingWindowRateLimit(store, {
      key: 'otp:1',
      windowMs: 60_000,
      max: 2,
      nowMs: t0 + 61_000,
    });
    assert.equal(afterWindow.allowed, true);
    assert.equal(afterWindow.count, 1);
  });

  test('prevents concurrent cross-instance lock acquisition until released or expired', async () => {
    const locks = new Map<string, { ownerId: string; expiresAtMs: number }>();
    const store = {
      async tryClaimLock({
        lockKey,
        ownerId,
        expiresAtMs,
        nowMs,
      }: {
        lockKey: string;
        ownerId: string;
        expiresAtMs: number;
        nowMs: number;
      }) {
        const cur = locks.get(lockKey);
        if (cur && cur.expiresAtMs > nowMs) return false;
        locks.set(lockKey, { ownerId, expiresAtMs });
        return true;
      },
      async releaseLock({ lockKey, ownerId }: { lockKey: string; ownerId: string }) {
        const cur = locks.get(lockKey);
        if (cur?.ownerId === ownerId) {
          locks.delete(lockKey);
        }
      },
    };

    const baseNow = 1_700_000_000_000;
    const lockA = await acquireOperationLockWithStore(store, 'order:BJ-1', 10_000, baseNow);
    const lockB = await acquireOperationLockWithStore(
      store,
      'order:BJ-1',
      10_000,
      baseNow + 1000
    );

    assert.equal(lockA.acquired, true);
    assert.equal(lockB.acquired, false);

    await releaseOperationLockWithStore(store, 'order:BJ-1', lockB.ownerId);
    assert.equal(locks.has('order:BJ-1'), true);

    await releaseOperationLockWithStore(store, 'order:BJ-1', lockA.ownerId);
    const lockC = await acquireOperationLockWithStore(
      store,
      'order:BJ-1',
      10_000,
      baseNow + 2000
    );
    assert.equal(lockC.acquired, true);
  });

  test('cleanupExpiredAuthArtifacts removes only expired/stale rows (>7d revoked) and leaves active/recent ones intact', async () => {
    const nowMs = 2_000_000_000_000;
    const otps = [
      { id: 'otp_active', expiresAt: nowMs + 60_000 },
      { id: 'otp_expired', expiresAt: nowMs - 1 },
    ];
    const sess = [
      { id: 'ses_active', expiresAt: nowMs + 86_400_000, revokedAt: null },
      { id: 'ses_recent_revoked', expiresAt: nowMs + 86_400_000, revokedAt: nowMs - 10_000 },
      { id: 'ses_revoked_within_7d', expiresAt: nowMs + 86_400_000, revokedAt: nowMs - 90_000_000 },
      { id: 'ses_old_revoked', expiresAt: nowMs + 86_400_000, revokedAt: nowMs - 8 * 86_400_000 },
      { id: 'ses_expired', expiresAt: nowMs - 1, revokedAt: null },
    ];

    const result = await cleanupExpiredAuthArtifacts(
      {
        async deleteExpiredOtps(cutoff) {
          const before = otps.length;
          for (let i = otps.length - 1; i >= 0; i--) {
            if (otps[i].expiresAt <= cutoff) otps.splice(i, 1);
          }
          return before - otps.length;
        },
        async deleteExpiredOrOldRevokedSessions(cutoff, revokedBefore) {
          const before = sess.length;
          for (let i = sess.length - 1; i >= 0; i--) {
            if (
              sess[i].expiresAt <= cutoff ||
              (sess[i].revokedAt !== null && sess[i].revokedAt! <= revokedBefore)
            ) {
              sess.splice(i, 1);
            }
          }
          return before - sess.length;
        },
        async deleteExpiredRateLimits() {
          return 3;
        },
        async deleteExpiredOperationLocks() {
          return 1;
        },
      },
      nowMs
    );

    assert.equal(result.deletedOtps, 1);
    assert.equal(result.deletedSessions, 2);
    assert.deepEqual(
      otps.map((o) => o.id),
      ['otp_active']
    );
    assert.deepEqual(
      sess.map((s) => s.id),
      ['ses_active', 'ses_recent_revoked', 'ses_revoked_within_7d']
    );
  });

  test('serves DB-independent 200 /healthz and configures MongoClient timeouts and Atlas TLS cleanly', async () => {
    const prevMongoUri = process.env.MONGODB_URI;
    process.env.MONGODB_URI = '';

    const clientCfg = buildMongoClientConfig(
      'mongodb+srv://user:pass@cluster0.mongodb.net/barely_junk'
    );
    assert.ok(
      typeof clientCfg.options.socketTimeoutMS === 'number' &&
        clientCfg.options.socketTimeoutMS >= 5000
    );
    assert.ok(
      typeof clientCfg.options.serverSelectionTimeoutMS === 'number' &&
        clientCfg.options.serverSelectionTimeoutMS >= 2000
    );
    assert.equal(clientCfg.options.tls, true);
    assert.equal(
      getMongoDbName('mongodb+srv://user:pass@cluster0.mongodb.net/barely_junk'),
      'barely_junk'
    );

    const app = createApp({ enableStaticHtmlFallback: false });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

    try {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const healthz = await fetch(`http://127.0.0.1:${port}/healthz`);
      assert.equal(healthz.status, 200);
      const body = (await healthz.json()) as {
        ok: boolean;
        service: string;
        databaseConfigured: boolean;
      };
      assert.equal(body.ok, true);
      assert.equal(body.service, 'barely-junk');
      assert.equal(body.databaseConfigured, false);

      const statusUnset = await fetch(`http://127.0.0.1:${port}/api/status`);
      assert.equal(statusUnset.status, 200);
      const statusUnsetBody = (await statusUnset.json()) as {
        ok: boolean;
        service: string;
        database: string;
        databaseConfigured: boolean;
      };
      assert.equal(statusUnsetBody.ok, true);
      assert.equal(statusUnsetBody.service, 'barely-junk-api');
      assert.equal(statusUnsetBody.database, 'mongodb');
      assert.equal(statusUnsetBody.databaseConfigured, false);

      process.env.MONGODB_URI = 'mongodb+srv://user:pass@cluster0.mongodb.net/barely_junk';
      const healthzConfigured = await fetch(`http://127.0.0.1:${port}/healthz`);
      assert.equal(healthzConfigured.status, 200);
      const configuredBody = (await healthzConfigured.json()) as {
        ok: boolean;
        databaseConfigured: boolean;
      };
      assert.equal(configuredBody.ok, true);
      assert.equal(configuredBody.databaseConfigured, true);

      const statusConfigured = await fetch(`http://127.0.0.1:${port}/api/status`);
      assert.equal(statusConfigured.status, 200);
      const statusConfiguredBody = (await statusConfigured.json()) as {
        ok: boolean;
        databaseConfigured: boolean;
      };
      assert.equal(statusConfiguredBody.ok, true);
      assert.equal(statusConfiguredBody.databaseConfigured, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (prevMongoUri === undefined) {
        delete process.env.MONGODB_URI;
      } else {
        process.env.MONGODB_URI = prevMongoUri;
      }
    }
  });

  test('checkBackendDatabaseReady queries /api/status, caches boolean, and fails safe on non-JSON responses', async () => {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevFetch = globalThis.fetch;
    let fetchCount = 0;
    const requestedUrls: string[] = [];

    try {
      (globalThis as Record<string, unknown>).window = {};
      resetBackendDatabaseReadyCache();
      globalThis.fetch = (async (input) => {
        fetchCount += 1;
        requestedUrls.push(String(input));
        return new Response(
          JSON.stringify({ ok: true, service: 'barely-junk-api', databaseConfigured: false }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      const [first, second] = await Promise.all([
        checkBackendDatabaseReady(),
        checkBackendDatabaseReady(),
      ]);
      assert.equal(first, false);
      assert.equal(second, false);
      assert.equal(fetchCount, 1);
      assert.equal(requestedUrls[0], '/api/status');

      resetBackendDatabaseReadyCache();
      globalThis.fetch = (async () => {
        fetchCount += 1;
        return new Response('ok', {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        });
      }) as typeof fetch;
      assert.equal(await checkBackendDatabaseReady(), false);

      globalThis.fetch = (async () => {
        fetchCount += 1;
        return new Response(
          JSON.stringify({ ok: true, service: 'barely-junk-api', databaseConfigured: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      assert.equal(await checkBackendDatabaseReady(), true);
      assert.equal(fetchCount, 3);
    } finally {
      resetBackendDatabaseReadyCache();
      globalThis.fetch = prevFetch;
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    }
  });
});
