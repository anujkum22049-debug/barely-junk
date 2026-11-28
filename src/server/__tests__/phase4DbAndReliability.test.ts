import assert from 'node:assert/strict';
import http from 'node:http';
import test, { describe } from 'node:test';
import { createApp } from '../../../server.ts';
import { buildPgPoolConfig } from '../../db/index.ts';
import {
  acquireOperationLockWithStore,
  consumeSlidingWindowRateLimit,
  releaseOperationLockWithStore,
} from '../dbRateLimitAndLocks.ts';
import { cleanupExpiredAuthArtifacts } from '../maintenance.ts';

describe('Phase 4 — DB Reliability, Locks, Rate Limits & Healthz', () => {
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

    // Wrong owner cannot release lock A
    await releaseOperationLockWithStore(store, 'order:BJ-1', lockB.ownerId);
    assert.equal(locks.has('order:BJ-1'), true);

    // Owner A releases properly
    await releaseOperationLockWithStore(store, 'order:BJ-1', lockA.ownerId);
    const lockC = await acquireOperationLockWithStore(
      store,
      'order:BJ-1',
      10_000,
      baseNow + 2000
    );
    assert.equal(lockC.acquired, true);
  });

  test('cleanupExpiredAuthArtifacts removes only expired/stale rows and leaves active ones intact', async () => {
    const nowMs = 2_000_000_000_000;
    const otps = [
      { id: 'otp_active', expiresAt: nowMs + 60_000 },
      { id: 'otp_expired', expiresAt: nowMs - 1 },
    ];
    const sess = [
      { id: 'ses_active', expiresAt: nowMs + 86_400_000, revokedAt: null },
      { id: 'ses_recent_revoked', expiresAt: nowMs + 86_400_000, revokedAt: nowMs - 10_000 },
      { id: 'ses_old_revoked', expiresAt: nowMs + 86_400_000, revokedAt: nowMs - 90_000_000 },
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
      ['ses_active', 'ses_recent_revoked']
    );
  });

  test('serves DB-independent 200 /healthz and configures statement_timeout on pg Pool', async () => {
    const prevDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = '';

    const poolCfg = buildPgPoolConfig('postgresql://user:pass@localhost:5432/barely_junk');
    assert.ok(typeof poolCfg.statement_timeout === 'number' && poolCfg.statement_timeout >= 2000);

    const app = createApp({ enableStaticHtmlFallback: false });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));

    try {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const healthz = await fetch(`http://127.0.0.1:${port}/healthz`);
      assert.equal(healthz.status, 200);
      const body = (await healthz.json()) as { ok: boolean; service: string };
      assert.equal(body.ok, true);
      assert.equal(body.service, 'barely-junk');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      process.env.DATABASE_URL = prevDbUrl;
    }
  });
});
