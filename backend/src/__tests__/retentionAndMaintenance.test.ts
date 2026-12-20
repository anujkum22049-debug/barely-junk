import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { describe } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import type { OperationLockStore } from '../services/dbRateLimitAndLocks.ts';
import {
  cleanupExpiredAuthArtifacts,
  evaluateSystemAlerts,
  MaintenanceScheduler,
  type RetentionMaintenanceStore,
  runScheduledCleanupJob,
} from '../services/maintenance.ts';
import {
  getRetentionPolicyConfig,
  PROTECTED_BUSINESS_DATA_CATEGORIES,
} from '../services/retentionConfig.ts';
import { type AuthStore, createAuthRouter } from '../routes/authRoutes.ts';
import { createSystemHealthRouter } from '../routes/systemHealthRoutes.ts';
import {
  getServerDiskUsage,
  isMediaPathReferenced,
  isStrictlyWithinRoot,
  runStorageAndMediaCleanup,
} from '../services/storageCleanup.ts';
import type {
  AdminBackupRecordItem,
  AdminCleanupRunItem,
  AdminDatabaseHealthSummary,
  AdminSystemAlertItem,
} from '../../../shared/types.ts';

function createInMemoryLockStore(): OperationLockStore {
  const locks = new Map<string, { ownerId: string; expiresAtMs: number }>();
  return {
    async tryClaimLock({ lockKey, ownerId, expiresAtMs, nowMs }) {
      const existing = locks.get(lockKey);
      if (existing && existing.expiresAtMs > nowMs) return false;
      locks.set(lockKey, { ownerId, expiresAtMs });
      return true;
    },
    async releaseLock({ lockKey, ownerId }) {
      const cur = locks.get(lockKey);
      if (cur?.ownerId === ownerId) {
        locks.delete(lockKey);
      }
    },
  };
}

interface MockRetentionState {
  otps: Array<{ id: string; expiresAt: number; usedAt: number | null }>;
  sessions: Array<{ id: string; expiresAt: number; revokedAt: number | null }>;
  rateLimits: Array<{ key: string; resetAtMs: number }>;
  locks: Array<{ lockKey: string; expiresAtMs: number }>;
  webhooks: Array<{ id: number; eventId: string; processedAt: string; hasPendingPayment?: boolean }>;
  runs: AdminCleanupRunItem[];
  alerts: AdminSystemAlertItem[];
  backups: AdminBackupRecordItem[];
  snapshots: Array<{
    id: string;
    dbSizeBytes: number;
    tableCounts: Record<string, number>;
    diskTotalBytes: number | null;
    diskFreeBytes: number | null;
    tempBytesReclaimed: number;
    createdAt: string;
  }>;
  protectedMediaRefs: Set<string> | null;
  dbSizeBytes: number;
  failOtpsAttempts: number;
}

function createMockRetentionStore(
  initial: Partial<MockRetentionState> = {}
): { store: RetentionMaintenanceStore; state: MockRetentionState } {
  const state: MockRetentionState = {
    otps: initial.otps ?? [],
    sessions: initial.sessions ?? [],
    rateLimits: initial.rateLimits ?? [],
    locks: initial.locks ?? [],
    webhooks: initial.webhooks ?? [],
    runs: initial.runs ?? [],
    alerts: initial.alerts ?? [],
    backups: initial.backups ?? [],
    snapshots: initial.snapshots ?? [],
    protectedMediaRefs:
      initial.protectedMediaRefs === undefined ? new Set() : initial.protectedMediaRefs,
    dbSizeBytes: initial.dbSizeBytes ?? 12 * 1024 * 1024,
    failOtpsAttempts: initial.failOtpsAttempts ?? 0,
  };

  let otpCalls = 0;

  const store: RetentionMaintenanceStore = {
    async cleanupExpiredAndConsumedOtps({
      expiredBeforeMs,
      consumedBeforeMs,
      batchSize,
      maxDeletions,
      dryRun,
    }) {
      otpCalls += 1;
      if (otpCalls <= state.failOtpsAttempts) {
        throw new Error('Transient OTP cleanup DB timeout');
      }
      const eligible = state.otps.filter(
        (o) => o.expiresAt <= expiredBeforeMs || (o.usedAt !== null && o.usedAt <= consumedBeforeMs)
      );
      const toDelete = eligible.slice(0, maxDeletions);
      if (!dryRun) {
        const ids = new Set(toDelete.map((o) => o.id));
        state.otps = state.otps.filter((o) => !ids.has(o.id));
      }
      return {
        scanned: eligible.length,
        deleted: toDelete.length,
        skipped: Math.max(0, eligible.length - toDelete.length),
        batches: toDelete.length > 0 ? Math.ceil(toDelete.length / batchSize) : 0,
      };
    },

    async cleanupExpiredAndRevokedSessions({
      expiredBeforeMs,
      revokedBeforeMs,
      batchSize,
      maxDeletions,
      dryRun,
    }) {
      const eligible = state.sessions.filter(
        (s) => s.expiresAt <= expiredBeforeMs || (s.revokedAt !== null && s.revokedAt <= revokedBeforeMs)
      );
      const toDelete = eligible.slice(0, maxDeletions);
      if (!dryRun) {
        const ids = new Set(toDelete.map((s) => s.id));
        state.sessions = state.sessions.filter((s) => !ids.has(s.id));
      }
      return {
        scanned: eligible.length,
        deleted: toDelete.length,
        skipped: Math.max(0, eligible.length - toDelete.length),
        batches: toDelete.length > 0 ? Math.ceil(toDelete.length / batchSize) : 0,
      };
    },

    async cleanupExpiredRateLimits({ expiredBeforeMs, batchSize, maxDeletions, dryRun }) {
      const eligible = state.rateLimits.filter((r) => r.resetAtMs <= expiredBeforeMs);
      const toDelete = eligible.slice(0, maxDeletions);
      if (!dryRun) {
        const keys = new Set(toDelete.map((r) => r.key));
        state.rateLimits = state.rateLimits.filter((r) => !keys.has(r.key));
      }
      return {
        scanned: eligible.length,
        deleted: toDelete.length,
        skipped: Math.max(0, eligible.length - toDelete.length),
        batches: toDelete.length > 0 ? Math.ceil(toDelete.length / batchSize) : 0,
      };
    },

    async cleanupExpiredOperationLocks({ expiredBeforeMs, batchSize, maxDeletions, dryRun }) {
      const eligible = state.locks.filter((l) => l.expiresAtMs <= expiredBeforeMs);
      const toDelete = eligible.slice(0, maxDeletions);
      if (!dryRun) {
        const keys = new Set(toDelete.map((l) => l.lockKey));
        state.locks = state.locks.filter((l) => !keys.has(l.lockKey));
      }
      return {
        scanned: eligible.length,
        deleted: toDelete.length,
        skipped: Math.max(0, eligible.length - toDelete.length),
        batches: toDelete.length > 0 ? Math.ceil(toDelete.length / batchSize) : 0,
      };
    },

    async cleanupOldWebhookEvents({ olderThanIso, batchSize, maxDeletions, dryRun }) {
      const candidates = state.webhooks.filter((w) => w.processedAt <= olderThanIso);
      const safe = candidates.filter((w) => !w.hasPendingPayment);
      const toDelete = safe.slice(0, maxDeletions);
      if (!dryRun) {
        const ids = new Set(toDelete.map((w) => w.id));
        state.webhooks = state.webhooks.filter((w) => !ids.has(w.id));
      }
      return {
        scanned: candidates.length,
        deleted: toDelete.length,
        skipped: candidates.length - toDelete.length,
        batches: toDelete.length > 0 ? Math.ceil(toDelete.length / batchSize) : 0,
      };
    },

    async cleanupOldCleanupRuns({ olderThanIso, batchSize, maxDeletions, dryRun }) {
      const eligible = state.runs.filter((r) => r.completedAt <= olderThanIso);
      const toDelete = eligible.slice(0, maxDeletions);
      if (!dryRun) {
        const ids = new Set(toDelete.map((r) => r.id));
        state.runs = state.runs.filter((r) => !ids.has(r.id));
      }
      return {
        scanned: eligible.length,
        deleted: toDelete.length,
        skipped: Math.max(0, eligible.length - toDelete.length),
        batches: toDelete.length > 0 ? Math.ceil(toDelete.length / batchSize) : 0,
      };
    },

    async collectProtectedMediaReferences() {
      return state.protectedMediaRefs;
    },

    async recordCleanupRun(run) {
      const item: AdminCleanupRunItem = {
        ...run,
        id: run.id ?? `cln_${state.runs.length + 1}`,
      };
      state.runs.unshift(item);
      return item;
    },

    async getRecentCleanupRuns(limit) {
      return state.runs.slice(0, limit);
    },

    async getDatabaseHealthMetrics(): Promise<AdminDatabaseHealthSummary> {
      return {
        connected: true,
        databaseSizeBytes: state.dbSizeBytes,
        autovacuumEnabled: true,
        activeConnections: 1,
        idleConnections: 2,
        growthDeltaBytes24h: 1024,
        temporaryRowCounts: {
          email_otps: state.otps.length,
          sessions: state.sessions.length,
          rate_limits: state.rateLimits.length,
          operation_locks: state.locks.length,
          webhook_events: state.webhooks.length,
          admin_audit_logs: 4,
        },
        tableStats: [
          {
            tableName: 'orders',
            liveTuples: 25,
            deadTuples: 2,
            totalBytes: 65536,
            lastAutovacuum: null,
            lastAutoanalyze: null,
          },
        ],
      };
    },

    async recordStorageSnapshot(snapshot) {
      state.snapshots.unshift({ id: `snp_${state.snapshots.length + 1}`, ...snapshot });
    },

    async getRecentStorageSnapshots(limit) {
      return state.snapshots.slice(0, limit);
    },

    async listAlerts(limit) {
      return state.alerts.slice(0, limit);
    },

    async upsertAlert({ alertType, severity, title, message, metadata, nowIso }) {
      const existing = state.alerts.find(
        (a) => a.alertType === alertType && (a.status === 'open' || a.status === 'acknowledged')
      );
      if (existing) {
        existing.severity = severity;
        existing.title = title;
        existing.message = message;
        existing.metadata = metadata;
        return { alert: existing, newlyOpened: false };
      }
      const created: AdminSystemAlertItem = {
        id: `alt_${state.alerts.length + 1}`,
        alertType,
        severity,
        title,
        message,
        metadata,
        status: 'open',
        emailNotifiedAt: null,
        createdAt: nowIso,
        resolvedAt: null,
      };
      state.alerts.unshift(created);
      return { alert: created, newlyOpened: true };
    },

    async markAlertEmailNotified(alertId, nowIso) {
      const found = state.alerts.find((a) => a.id === alertId);
      if (found) found.emailNotifiedAt = nowIso;
    },

    async resolveOpenAlertsByType(alertType, nowIso) {
      for (const alert of state.alerts) {
        if (alert.alertType === alertType && alert.status !== 'resolved') {
          alert.status = 'resolved';
          alert.resolvedAt = nowIso;
        }
      }
    },

    async acknowledgeAlert(alertId) {
      const found = state.alerts.find((a) => a.id === alertId && a.status === 'open');
      if (!found) return null;
      found.status = 'acknowledged';
      return found;
    },

    async listBackupRecords(limit) {
      return state.backups.slice(0, limit);
    },

    async recordBackupRecord(params) {
      const rec: AdminBackupRecordItem = {
        id: `bkp_${state.backups.length + 1}`,
        backupType: params.backupType,
        provider: params.provider,
        status: params.status,
        encryptedAtRest: params.encryptedAtRest,
        sizeBytes: params.sizeBytes,
        retentionUntil: params.retentionUntil,
        locationHint: params.locationHint,
        notes: params.notes,
        recordedAt: params.nowIso,
        verifiedAt: params.status === 'verified' ? params.nowIso : null,
      };
      state.backups.unshift(rec);
      return rec;
    },
  };

  return { store, state };
}

describe('Automatic Cleanup, Data Retention & System Maintenance System', () => {
  test('1. central retention config defines safe defaults, env overrides, and protected business categories', () => {
    const prev = process.env.CLEANUP_REVOKED_SESSION_DAYS;
    process.env.CLEANUP_REVOKED_SESSION_DAYS = '14';
    try {
      const cfg = getRetentionPolicyConfig();
      assert.equal(cfg.auth.revokedSessionRetentionDays, 14);
      assert.equal(cfg.auth.consumedOtpRetentionMinutes, 20);
      assert.equal(cfg.logs.webhookLogRetentionDays, 90);
      assert.ok(cfg.logs.adminAuditLogMinRetentionDays >= 365);
      const protectedNames = PROTECTED_BUSINESS_DATA_CATEGORIES.map((c) => c.tableOrAsset);
      assert.ok(protectedNames.includes('users'));
      assert.ok(protectedNames.includes('orders & order_items'));
      assert.ok(protectedNames.includes('payments & refunds'));
      assert.ok(protectedNames.includes('admin_audit_logs'));
    } finally {
      process.env.CLEANUP_REVOKED_SESSION_DAYS = prev;
    }
  });

  test('2-5. batched auth & webhook cleanup respects retention windows, registration grace, and pending payment protection', async () => {
    const nowMs = 1_800_000_000_000;
    const min = 60_000;
    const day = 86_400_000;
    const { store, state } = createMockRetentionStore({
      otps: [
        { id: 'otp_active', expiresAt: nowMs + 5 * min, usedAt: null },
        { id: 'otp_expired_recent', expiresAt: nowMs - 10 * min, usedAt: null },
        { id: 'otp_expired_old', expiresAt: nowMs - 90 * min, usedAt: null },
        { id: 'otp_consumed_reg_window', expiresAt: nowMs + 5 * min, usedAt: nowMs - 10 * min },
        { id: 'otp_consumed_old', expiresAt: nowMs + 5 * min, usedAt: nowMs - 30 * min },
      ],
      sessions: [
        { id: 'ses_active', expiresAt: nowMs + day, revokedAt: null },
        { id: 'ses_revoked_3d', expiresAt: nowMs + day, revokedAt: nowMs - 3 * day },
        { id: 'ses_revoked_10d', expiresAt: nowMs + day, revokedAt: nowMs - 10 * day },
        { id: 'ses_expired_old', expiresAt: nowMs - 2 * 60 * min, revokedAt: null },
      ],
      rateLimits: [
        { key: 'rl_active', resetAtMs: nowMs + 5 * min },
        { key: 'rl_old', resetAtMs: nowMs - 90 * min },
      ],
      locks: [
        { lockKey: 'lk_active', expiresAtMs: nowMs + 5 * min },
        { lockKey: 'lk_old', expiresAtMs: nowMs - 20 * min },
      ],
      webhooks: [
        { id: 1, eventId: 'evt_recent', processedAt: new Date(nowMs - 10 * day).toISOString() },
        {
          id: 2,
          eventId: 'evt_old_pending_payment',
          processedAt: new Date(nowMs - 120 * day).toISOString(),
          hasPendingPayment: true,
        },
        { id: 3, eventId: 'evt_old_settled', processedAt: new Date(nowMs - 120 * day).toISOString() },
      ],
    });

    const lockStore = createInMemoryLockStore();
    const dryRes = await runScheduledCleanupJob({
      jobName: 'test_dry',
      scope: 'all',
      mode: 'dry-run',
      triggeredBy: 'admin@barelyjunk.in',
      store,
      lockStore,
      nowMs,
    });

    assert.equal(dryRes.run.mode, 'dry-run');
    assert.equal(dryRes.run.recordsDeleted, 7);
    assert.equal(state.otps.length, 5);
    assert.equal(state.webhooks.length, 3);

    const execRes = await runScheduledCleanupJob({
      jobName: 'test_exec',
      scope: 'all',
      mode: 'execute',
      triggeredBy: 'scheduler',
      store,
      lockStore,
      nowMs,
      checkoutSweepFn: async () => ({ checked: 0, released: 0, errors: 0 }),
      sendAlertEmail: false,
    });

    assert.equal(execRes.run.status, 'success');
    assert.deepEqual(
      state.otps.map((o) => o.id),
      ['otp_active', 'otp_expired_recent', 'otp_consumed_reg_window']
    );
    assert.deepEqual(
      state.sessions.map((s) => s.id),
      ['ses_active', 'ses_revoked_3d']
    );
    assert.deepEqual(
      state.rateLimits.map((r) => r.key),
      ['rl_active']
    );
    assert.deepEqual(
      state.locks.map((l) => l.lockKey),
      ['lk_active']
    );
    assert.deepEqual(
      state.webhooks.map((w) => w.eventId),
      ['evt_recent', 'evt_old_pending_payment']
    );
  });

  test('6. enforces maxDeletionsPerRun cap without deleting excess rows in one batch run', async () => {
    const nowMs = 1_800_000_000_000;
    const cfg = getRetentionPolicyConfig();
    cfg.execution.batchSize = 2;
    cfg.execution.maxDeletionsPerRun = 3;

    const { store, state } = createMockRetentionStore({
      otps: Array.from({ length: 6 }, (_, i) => ({
        id: `otp_${i}`,
        expiresAt: nowMs - 120 * 60_000,
        usedAt: null,
      })),
    });

    const res = await runScheduledCleanupJob({
      jobName: 'cap_check',
      scope: 'auth',
      mode: 'execute',
      triggeredBy: 'test',
      store,
      lockStore: createInMemoryLockStore(),
      nowMs,
      config: cfg,
    });

    assert.equal(res.run.recordsDeleted, 3);
    assert.equal(state.otps.length, 3);
  });

  test('7. multi-instance DB lock blocks duplicate concurrent job execution cleanly', async () => {
    const nowMs = 1_800_000_000_000;
    const lockStore = createInMemoryLockStore();
    await lockStore.tryClaimLock({
      lockKey: 'cleanup_job:daily_maintenance:execute',
      ownerId: 'other-instance',
      expiresAtMs: nowMs + 60_000,
      nowMs,
      nowIso: new Date(nowMs).toISOString(),
    });

    const { store } = createMockRetentionStore();
    const res = await runScheduledCleanupJob({
      jobName: 'daily_maintenance',
      scope: 'all',
      mode: 'execute',
      triggeredBy: 'scheduler',
      store,
      lockStore,
      nowMs,
    });

    assert.equal(res.run.status, 'skipped_locked');
    assert.equal(res.run.recordsDeleted, 0);
  });

  test('8-9. bounded retries recover transient errors and fault isolation continues remaining steps on permanent step failure', async () => {
    const nowMs = 1_800_000_000_000;
    const cfg = getRetentionPolicyConfig();
    cfg.execution.maxRetries = 1;
    cfg.execution.retryBaseDelayMs = 10;

    const transient = createMockRetentionStore({
      failOtpsAttempts: 1,
      otps: [{ id: 'otp_old', expiresAt: nowMs - 120 * 60_000, usedAt: null }],
    });
    const okRes = await runScheduledCleanupJob({
      jobName: 'retry_ok',
      scope: 'auth',
      mode: 'execute',
      triggeredBy: 'test',
      store: transient.store,
      lockStore: createInMemoryLockStore(),
      nowMs,
      config: cfg,
    });
    assert.equal(okRes.run.status, 'success');
    assert.equal(okRes.run.recordsDeleted, 1);

    const permanent = createMockRetentionStore({
      failOtpsAttempts: 5,
      otps: [{ id: 'otp_old', expiresAt: nowMs - 120 * 60_000, usedAt: null }],
      sessions: [{ id: 'ses_old', expiresAt: nowMs - 120 * 60_000, revokedAt: null }],
    });
    const partialRes = await runScheduledCleanupJob({
      jobName: 'fault_isolated',
      scope: 'auth',
      mode: 'execute',
      triggeredBy: 'test',
      store: permanent.store,
      lockStore: createInMemoryLockStore(),
      nowMs,
      config: cfg,
    });
    assert.equal(partialRes.run.status, 'partial');
    assert.equal(partialRes.run.recordsDeleted, 1);
    assert.equal(permanent.state.sessions.length, 0);
  });

  test('10. checkout scope delegates to abandoned checkout expiry hook cleanly', async () => {
    let called = 0;
    const { store } = createMockRetentionStore();
    const res = await runScheduledCleanupJob({
      jobName: 'checkout_check',
      scope: 'checkout',
      mode: 'execute',
      triggeredBy: 'scheduler',
      store,
      lockStore: createInMemoryLockStore(),
      checkoutSweepFn: async () => {
        called += 1;
        return { checked: 4, released: 2, errors: 0 };
      },
    });
    assert.equal(called, 1);
    assert.equal(res.run.recordsScanned, 4);
    assert.equal(res.run.recordsDeleted, 2);
  });

  test('11-15. path confinement, temp cleanup, rotated log compression/expiry, orphaned media reference checks & backup/release guards', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bj-cleanup-test-'));
    try {
      assert.equal(isStrictlyWithinRoot(tmpRoot, path.join(tmpRoot, 'storage/tmp/uploads/a.jpg')), true);
      assert.equal(isStrictlyWithinRoot(tmpRoot, path.join(tmpRoot, '../outside.txt')), false);
      assert.equal(isStrictlyWithinRoot(tmpRoot, path.join(tmpRoot, 'src/index.ts')), false);
      assert.equal(isStrictlyWithinRoot(tmpRoot, path.join(tmpRoot, 'dist/app.js')), false);
      assert.equal(isStrictlyWithinRoot(tmpRoot, path.join(tmpRoot, '.env')), false);
      assert.equal(isStrictlyWithinRoot(tmpRoot, path.join(tmpRoot, 'package.json')), false);

      const uploadDir = path.join(tmpRoot, 'storage/tmp/uploads');
      const jobDir = path.join(tmpRoot, 'storage/tmp/jobs');
      const logDir = path.join(tmpRoot, 'storage/logs');
      const mediaDir = path.join(tmpRoot, 'storage/media');
      const backupDir = path.join(tmpRoot, 'storage/backups');
      const releasesDir = path.join(tmpRoot, 'releases');

      await Promise.all([
        fs.mkdir(uploadDir, { recursive: true }),
        fs.mkdir(jobDir, { recursive: true }),
        fs.mkdir(logDir, { recursive: true }),
        fs.mkdir(mediaDir, { recursive: true }),
        fs.mkdir(backupDir, { recursive: true }),
        fs.mkdir(path.join(releasesDir, 'rel-5'), { recursive: true }),
        fs.mkdir(path.join(releasesDir, 'rel-4'), { recursive: true }),
        fs.mkdir(path.join(releasesDir, 'rel-3'), { recursive: true }),
        fs.mkdir(path.join(releasesDir, 'rel-2'), { recursive: true }),
        fs.mkdir(path.join(releasesDir, 'rel-1'), { recursive: true }),
      ]);

      const nowMs = Date.now();
      const hour = 3_600_000;
      const day = 86_400_000;

      const writeAged = async (filePath: string, content: string, ageMs: number) => {
        await fs.writeFile(filePath, content, 'utf8');
        const ts = new Date(nowMs - ageMs);
        await fs.utimes(filePath, ts, ts);
      };

      await writeAged(path.join(uploadDir, 'old.tmp'), 'expired', 30 * hour);
      await writeAged(path.join(uploadDir, 'fresh.tmp'), 'keep', 2 * hour);
      await writeAged(path.join(jobDir, 'stale-job.json'), '{}', 10 * day);

      await writeAged(path.join(logDir, 'app.log'), 'active stream', 40 * day);
      await writeAged(path.join(logDir, 'app-2026-01.log'), 'rotated log line\n'.repeat(20), 3 * day);
      await writeAged(path.join(logDir, 'debug-2026-01.log'), 'old debug log', 10 * day);

      await writeAged(path.join(mediaDir, 'active-snack.png'), 'img', 90 * day);
      await writeAged(path.join(mediaDir, 'historic-order-snack.png'), 'img', 90 * day);
      await writeAged(path.join(mediaDir, 'recent-orphan.png'), 'img', 12 * hour);
      await writeAged(path.join(mediaDir, 'dead-orphan.png'), 'img', 72 * hour);

      await writeAged(path.join(backupDir, 'daily.dump.enc'), 'backup', 2 * day);

      for (const [idx, relName] of ['rel-1', 'rel-2', 'rel-3', 'rel-4', 'rel-5'].entries()) {
        const ts = new Date(nowMs - (5 - idx) * day);
        await fs.utimes(path.join(releasesDir, relName), ts, ts);
      }

      const refs = new Set(['active-snack.png', 'storage/media/historic-order-snack.png']);
      assert.equal(isMediaPathReferenced('storage/media/active-snack.png', refs), true);
      assert.equal(isMediaPathReferenced('storage/media/dead-orphan.png', refs), false);

      const missingRefSummary = await runStorageAndMediaCleanup({
        workspaceRoot: tmpRoot,
        mode: 'execute',
        nowMs,
        includeTempFiles: false,
        includeLogs: false,
        includeOrphanedMedia: true,
        protectedMediaRefs: undefined,
      });
      assert.equal(missingRefSummary.deleted, 0);
      await fs.access(path.join(mediaDir, 'dead-orphan.png'));

      const drySummary = await runStorageAndMediaCleanup({
        workspaceRoot: tmpRoot,
        mode: 'dry-run',
        nowMs,
        protectedMediaRefs: refs,
        includeOrphanedMedia: true,
        includeOldReleases: true,
        releasesRootDir: releasesDir,
      });
      assert.ok(drySummary.deleted >= 4);
      assert.equal(drySummary.compressed, 1);

      const execSummary = await runStorageAndMediaCleanup({
        workspaceRoot: tmpRoot,
        mode: 'execute',
        nowMs,
        protectedMediaRefs: refs,
        includeOrphanedMedia: true,
        includeOldReleases: true,
        releasesRootDir: releasesDir,
      });
      assert.equal(execSummary.failed, 0);

      await fs.access(path.join(uploadDir, 'fresh.tmp'));
      await fs.access(path.join(logDir, 'app.log'));
      await fs.access(path.join(logDir, 'app-2026-01.log.gz'));
      await fs.access(path.join(mediaDir, 'active-snack.png'));
      await fs.access(path.join(mediaDir, 'historic-order-snack.png'));
      await fs.access(path.join(mediaDir, 'recent-orphan.png'));
      await fs.access(path.join(backupDir, 'daily.dump.enc'));
      await fs.access(path.join(releasesDir, 'rel-5'));
      await fs.access(path.join(releasesDir, 'rel-2'));

      await assert.rejects(() => fs.access(path.join(uploadDir, 'old.tmp')));
      await assert.rejects(() => fs.access(path.join(jobDir, 'stale-job.json')));
      await assert.rejects(() => fs.access(path.join(logDir, 'debug-2026-01.log')));
      await assert.rejects(() => fs.access(path.join(mediaDir, 'dead-orphan.png')));
      await assert.rejects(() => fs.access(path.join(releasesDir, 'rel-1')));

      const disk = await getServerDiskUsage(tmpRoot);
      assert.equal(typeof disk.usedPercent, 'number');
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  test('16. alerting engine raises threshold, repeated failure, and backup alerts, and resolves cleared alerts', async () => {
    const nowMs = 1_800_000_000_000;
    const { store, state } = createMockRetentionStore({
      dbSizeBytes: 490 * 1024 * 1024,
      runs: [
        {
          id: 'r2',
          jobName: 'daily_maintenance',
          mode: 'execute',
          status: 'failed',
          recordsScanned: 0,
          recordsDeleted: 0,
          recordsSkipped: 0,
          recordsFailed: 1,
          estimatedBytesReclaimed: 0,
          durationMs: 10,
          details: {},
          triggeredBy: 'scheduler',
          startedAt: new Date(nowMs - 1000).toISOString(),
          completedAt: new Date(nowMs - 500).toISOString(),
        },
        {
          id: 'r1',
          jobName: 'daily_maintenance',
          mode: 'execute',
          status: 'failed',
          recordsScanned: 0,
          recordsDeleted: 0,
          recordsSkipped: 0,
          recordsFailed: 1,
          estimatedBytesReclaimed: 0,
          durationMs: 10,
          details: {},
          triggeredBy: 'scheduler',
          startedAt: new Date(nowMs - 2000).toISOString(),
          completedAt: new Date(nowMs - 1500).toISOString(),
        },
      ],
      backups: [
        {
          id: 'bkp_1',
          backupType: 'daily',
          provider: 'mongodb_atlas',
          status: 'failed',
          encryptedAtRest: true,
          sizeBytes: 0,
          retentionUntil: new Date(nowMs + 7 * 86_400_000).toISOString(),
          locationHint: '',
          notes: '',
          recordedAt: new Date(nowMs).toISOString(),
          verifiedAt: null,
        },
      ],
    });

    const cfg = getRetentionPolicyConfig();
    const alerts = await evaluateSystemAlerts({
      store,
      config: cfg,
      nowMs,
      recentRuns: state.runs,
      dbHealth: await store.getDatabaseHealthMetrics(),
      diskUsage: {
        available: true,
        mountPath: '/',
        totalBytes: 1000,
        freeBytes: 50,
        usedBytes: 950,
        usedPercent: 95,
      },
      backups: state.backups,
      sendAlertEmail: false,
    });

    const openTypes = alerts.filter((a) => a.status === 'open').map((a) => a.alertType);
    assert.ok(openTypes.includes('cleanup_repeated_failure'));
    assert.ok(openTypes.includes('db_size_threshold'));
    assert.ok(openTypes.includes('disk_usage_threshold'));
    assert.ok(openTypes.includes('backup_health'));

    state.dbSizeBytes = 50 * 1024 * 1024;
    state.backups[0].status = 'verified';
    state.runs[0].status = 'success';
    const resolvedAlerts = await evaluateSystemAlerts({
      store,
      config: cfg,
      nowMs: nowMs + 60_000,
      recentRuns: state.runs,
      dbHealth: await store.getDatabaseHealthMetrics(),
      diskUsage: {
        available: true,
        mountPath: '/',
        totalBytes: 1000,
        freeBytes: 700,
        usedBytes: 300,
        usedPercent: 30,
      },
      backups: state.backups,
      sendAlertEmail: false,
    });
    assert.equal(resolvedAlerts.filter((a) => a.status === 'open').length, 0);
  });

  test('17. legacy cleanupExpiredAuthArtifacts remains backwards-compatible with 7d revoked session window', async () => {
    const nowMs = 2_000_000_000_000;
    const sess = [
      { id: 'keep_3d', expiresAt: nowMs + 86_400_000, revokedAt: nowMs - 3 * 86_400_000 },
      { id: 'del_8d', expiresAt: nowMs + 86_400_000, revokedAt: nowMs - 8 * 86_400_000 },
    ];
    const res = await cleanupExpiredAuthArtifacts(
      {
        async deleteExpiredOtps() {
          return 0;
        },
        async deleteExpiredOrOldRevokedSessions(_cutoff, revokedBefore) {
          const before = sess.length;
          for (let i = sess.length - 1; i >= 0; i--) {
            if (sess[i].revokedAt !== null && sess[i].revokedAt <= revokedBefore) sess.splice(i, 1);
          }
          return before - sess.length;
        },
        async deleteExpiredRateLimits() {
          return 0;
        },
        async deleteExpiredOperationLocks() {
          return 0;
        },
      },
      nowMs
    );
    assert.equal(res.deletedSessions, 1);
    assert.deepEqual(
      sess.map((s) => s.id),
      ['keep_3d']
    );
  });

  test('18. customer account anonymization blocks admins and active orders while preserving completed financial history', async () => {
    let activeUser: {
      id: string;
      email: string;
      name: string;
      role: string;
    } = {
      id: 'usr_cust_1',
      email: 'customer@example.com',
      name: 'Customer One',
      role: 'customer',
    };
    let hasActiveOrders = true;
    const anonymizedCalls: string[] = [];

    const mockStore: AuthStore = {
      async findUserByEmail() {
        return null;
      },
      async getLatestActiveOtp() {
        return null;
      },
      async replaceActiveOtp() {},
      async markOtpUsed() {},
      async incrementOtpAttempts() {
        return { attempts: 1, lockedOut: false };
      },
      async claimOtpAndSignInOrRegister() {
        throw new Error('unused');
      },
      async completeOtpRegistration() {
        throw new Error('unused');
      },
      async upsertGoogleUser() {
        throw new Error('unused');
      },
      async revokeSessionById() {},
      async revokeSessionByTokenHash() {},
      async markSessionReauthenticated() {},
      async updateUserProfile() {
        throw new Error('unused');
      },
      async anonymizeCustomerAccount({ userId }) {
        if (hasActiveOrders) {
          return { status: 'blocked_active_orders', activeOrderCount: 1 };
        }
        anonymizedCalls.push(userId);
        return { status: 'anonymized', anonymizedEmail: 'deleted_abc@anonymized.invalid' };
      },
    };

    const app = express();
    app.use(cookieParser('test-secret'));
    app.use(express.json());
    app.use(
      '/api/auth',
      createAuthRouter({
        store: mockStore,
        getAdminEmails: () => new Set(['admin@barelyjunk.in']),
        requireAuthMiddleware: (req, _res, next) => {
          (req as { auth?: unknown }).auth = {
            sessionId: 'ses_1',
            authMethod: 'email-otp',
            reauthAt: Date.now(),
            user: {
              ...activeUser,
              uid: null,
              phone: '9999999999',
              providersJson: '["email-otp"]',
              createdAt: '',
              updatedAt: '',
            },
          };
          next();
        },
      })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      activeUser = {
        id: 'usr_adm_1',
        email: 'admin@barelyjunk.in',
        name: 'Admin',
        role: 'admin',
      };
      const admRes = await fetch(`${base}/api/auth/account/anonymize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true, confirmEmail: 'admin@barelyjunk.in' }),
      });
      assert.equal(admRes.status, 403);

      activeUser = {
        id: 'usr_cust_1',
        email: 'customer@example.com',
        name: 'Customer One',
        role: 'customer',
      };
      const activeRes = await fetch(`${base}/api/auth/account/anonymize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true, confirmEmail: 'customer@example.com' }),
      });
      assert.equal(activeRes.status, 409);

      hasActiveOrders = false;
      const mismatchRes = await fetch(`${base}/api/auth/account/anonymize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true, confirmEmail: 'wrong@example.com' }),
      });
      assert.equal(mismatchRes.status, 400);

      const okRes = await fetch(`${base}/api/auth/account/anonymize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true, confirmEmail: 'customer@example.com' }),
      });
      assert.equal(okRes.status, 200);
      assert.deepEqual(anonymizedCalls, ['usr_cust_1']);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('19-20. admin system-health router supports snapshot, dry-run preview, audited execution, alert ack, and MongoDB Atlas backup checkpoint', async () => {
    const { store, state } = createMockRetentionStore({
      otps: [{ id: 'otp_old', expiresAt: 1000, usedAt: null }],
    });
    await store.upsertAlert({
      alertType: 'disk_usage_threshold',
      severity: 'warning',
      title: 'Disk Elevated',
      message: '82% used',
      metadata: {},
      nowIso: new Date().toISOString(),
    });

    const auditActions: string[] = [];
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as { auth?: unknown }).auth = {
        sessionId: 'ses_adm',
        authMethod: 'google',
        reauthAt: Date.now(),
        user: { id: 'adm_1', email: 'admin@barelyjunk.in', role: 'admin' },
      };
      next();
    });
    app.use(
      '/api/admin/system-health',
      createSystemHealthRouter({
        store,
        lockStore: createInMemoryLockStore(),
        recentAdminMiddleware: (_req, _res, next) => next(),
        recordAudit: async (_req, action) => {
          auditActions.push(action);
        },
      })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      const snapRes = await fetch(`${base}/api/admin/system-health`);
      assert.equal(snapRes.status, 200);
      const snap = (await snapRes.json()) as { schedules: Array<{ jobName: string }> };
      assert.equal(snap.schedules.length, 6);

      const prevRes = await fetch(`${base}/api/admin/system-health/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'auth' }),
      });
      assert.equal(prevRes.status, 200);
      assert.equal(state.otps.length, 1);

      const unconfirmed = await fetch(`${base}/api/admin/system-health/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'auth', confirm: false }),
      });
      assert.equal(unconfirmed.status, 400);

      const execRes = await fetch(`${base}/api/admin/system-health/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: 'auth', confirm: true }),
      });
      assert.equal(execRes.status, 200);
      assert.equal(state.otps.length, 0);

      const ackRes = await fetch(
        `${base}/api/admin/system-health/alerts/${state.alerts[0].id}/acknowledge`,
        { method: 'POST' }
      );
      assert.equal(ackRes.status, 200);
      assert.equal(state.alerts[0].status, 'acknowledged');

      const bkpRes = await fetch(`${base}/api/admin/system-health/backups`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          backupType: 'daily',
          provider: 'mongodb_atlas',
          status: 'verified',
          encryptedAtRest: true,
          sizeBytes: 1024 * 1024,
          locationHint: 'atlas:cluster0-snapshot-1',
          notes: 'Verified Atlas snapshot',
        }),
      });
      assert.equal(bkpRes.status, 201);
      assert.ok(auditActions.includes('system.cleanup_executed'));
      assert.ok(auditActions.includes('system.alert_acknowledged'));
      assert.ok(auditActions.includes('system.backup_recorded'));
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('21. MaintenanceScheduler registers all cadences and drains/stops cleanly', async () => {
    const scheduler = new MaintenanceScheduler();
    scheduler.start();
    const state = scheduler.getScheduleState();
    assert.equal(state.length, 6);
    assert.deepEqual(
      state.map((s) => s.cadence),
      ['checkout_2m', 'hourly', 'six_hourly', 'daily', 'weekly', 'monthly']
    );
    await scheduler.stop(500);
  });
});
