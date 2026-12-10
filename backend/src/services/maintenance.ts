import crypto from 'node:crypto';
import type {
  AdminBackupRecordItem,
  AdminCleanupRunItem,
  AdminCleanupScheduleItem,
  AdminDatabaseHealthSummary,
  AdminSystemAlertItem,
  AdminSystemHealthSnapshot,
  BackupProvider,
} from '../../../shared/types.ts';
import { getCols, getMongoDatabaseStats, isDatabaseConfigured } from '../db/mongodb.ts';
import { getConfiguredAdminEmails } from '../db/seed.ts';
import { escapeEmailHtml, isSmtpConfigured, sanitizeHeaderText } from './config.ts';
import {
  acquireOperationLockWithStore,
  createMongoOperationLockStore,
  type OperationLockStore,
  releaseOperationLockWithStore,
} from './dbRateLimitAndLocks.ts';
import { dispatchIdempotentTransactionalEmail } from './emailService.ts';
import { logError, logInfo, logWarn } from './logger.ts';
import {
  type CleanupScheduleCadence,
  type CleanupScope,
  getRetentionPolicyConfig,
  PROTECTED_BUSINESS_DATA_CATEGORIES,
  type RetentionPolicyConfig,
} from './retentionConfig.ts';
import { runOnlineCheckoutExpirySweepNow } from '../routes/orderRoutes.ts';
import {
  getServerDiskUsage,
  runStorageAndMediaCleanup,
  type StorageCleanupSummary,
} from './storageCleanup.ts';

// 7 days retention for revoked sessions (also clears old audit/forensic revoked sessions safely)
export const REVOKED_SESSION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export interface AuthCleanupStore {
  deleteExpiredOtps(nowMs: number): Promise<number>;
  deleteExpiredOrOldRevokedSessions(nowMs: number, revokedBeforeMs: number): Promise<number>;
  deleteExpiredRateLimits(nowMs: number): Promise<number>;
  deleteExpiredOperationLocks(nowMs: number): Promise<number>;
}

export function createMongoAuthCleanupStore(): AuthCleanupStore {
  return {
    async deleteExpiredOtps(nowMs) {
      const cols = await getCols();
      const res = await cols.emailOtps.deleteMany({ expiresAt: { $lte: nowMs } });
      return res.deletedCount ?? 0;
    },
    async deleteExpiredOrOldRevokedSessions(nowMs, revokedBeforeMs) {
      const cols = await getCols();
      const res = await cols.sessions.deleteMany({
        $or: [
          { expiresAt: { $lte: nowMs } },
          { revokedAt: { $ne: null, $lte: revokedBeforeMs } },
        ],
      });
      return res.deletedCount ?? 0;
    },
    async deleteExpiredRateLimits(nowMs) {
      const cols = await getCols();
      const res = await cols.rateLimits.deleteMany({ resetAtMs: { $lte: nowMs } });
      return res.deletedCount ?? 0;
    },
    async deleteExpiredOperationLocks(nowMs) {
      const cols = await getCols();
      const res = await cols.operationLocks.deleteMany({ expiresAtMs: { $lte: nowMs } });
      return res.deletedCount ?? 0;
    },
  };
}

export async function cleanupExpiredAuthArtifacts(
  store: AuthCleanupStore = createMongoAuthCleanupStore(),
  nowMs: number = Date.now()
): Promise<{
  deletedOtps: number;
  deletedSessions: number;
  deletedRateLimits: number;
  deletedLocks: number;
}> {
  const revokedBeforeMs = nowMs - REVOKED_SESSION_RETENTION_MS;
  const [deletedOtps, deletedSessions, deletedRateLimits, deletedLocks] = await Promise.all([
    store.deleteExpiredOtps(nowMs),
    store.deleteExpiredOrOldRevokedSessions(nowMs, revokedBeforeMs),
    store.deleteExpiredRateLimits(nowMs),
    store.deleteExpiredOperationLocks(nowMs),
  ]);

  return {
    deletedOtps,
    deletedSessions,
    deletedRateLimits,
    deletedLocks,
  };
}

// ---------------------------------------------------------------------------
// Batched Retention Maintenance Store (MongoDB + In-Memory Testable)
// ---------------------------------------------------------------------------

export interface BatchedDeleteSummary {
  scanned: number;
  deleted: number;
  skipped: number;
  batches: number;
}

export interface RetentionMaintenanceStore {
  cleanupExpiredAndConsumedOtps(params: {
    expiredBeforeMs: number;
    consumedBeforeMs: number;
    batchSize: number;
    maxDeletions: number;
    dryRun: boolean;
  }): Promise<BatchedDeleteSummary>;

  cleanupExpiredAndRevokedSessions(params: {
    expiredBeforeMs: number;
    revokedBeforeMs: number;
    batchSize: number;
    maxDeletions: number;
    dryRun: boolean;
  }): Promise<BatchedDeleteSummary>;

  cleanupExpiredRateLimits(params: {
    expiredBeforeMs: number;
    batchSize: number;
    maxDeletions: number;
    dryRun: boolean;
  }): Promise<BatchedDeleteSummary>;

  cleanupExpiredOperationLocks(params: {
    expiredBeforeMs: number;
    batchSize: number;
    maxDeletions: number;
    dryRun: boolean;
  }): Promise<BatchedDeleteSummary>;

  cleanupOldWebhookEvents(params: {
    olderThanIso: string;
    batchSize: number;
    maxDeletions: number;
    dryRun: boolean;
  }): Promise<BatchedDeleteSummary>;

  cleanupOldCleanupRuns(params: {
    olderThanIso: string;
    batchSize: number;
    maxDeletions: number;
    dryRun: boolean;
  }): Promise<BatchedDeleteSummary>;

  collectProtectedMediaReferences(): Promise<Set<string> | null>;

  recordCleanupRun(
    run: Omit<AdminCleanupRunItem, 'id'> & { id?: string }
  ): Promise<AdminCleanupRunItem>;
  getRecentCleanupRuns(limit: number): Promise<AdminCleanupRunItem[]>;

  getDatabaseHealthMetrics(): Promise<AdminDatabaseHealthSummary>;

  recordStorageSnapshot(snapshot: {
    dbSizeBytes: number;
    tableCounts: Record<string, number>;
    diskTotalBytes: number | null;
    diskFreeBytes: number | null;
    tempBytesReclaimed: number;
    createdAt: string;
  }): Promise<void>;
  getRecentStorageSnapshots(limit: number): Promise<
    Array<{
      id: string;
      dbSizeBytes: number;
      tableCounts: Record<string, number>;
      diskTotalBytes: number | null;
      diskFreeBytes: number | null;
      tempBytesReclaimed: number;
      createdAt: string;
    }>
  >;

  listAlerts(limit: number): Promise<AdminSystemAlertItem[]>;
  upsertAlert(params: {
    alertType: string;
    severity: 'info' | 'warning' | 'critical';
    title: string;
    message: string;
    metadata: Record<string, unknown>;
    nowIso: string;
  }): Promise<{ alert: AdminSystemAlertItem; newlyOpened: boolean }>;
  markAlertEmailNotified(alertId: string, nowIso: string): Promise<void>;
  resolveOpenAlertsByType(alertType: string, nowIso: string): Promise<void>;
  acknowledgeAlert(alertId: string): Promise<AdminSystemAlertItem | null>;

  listBackupRecords(limit: number): Promise<AdminBackupRecordItem[]>;
  recordBackupRecord(params: {
    backupType: 'daily' | 'weekly' | 'monthly' | 'pitr_checkpoint';
    provider: BackupProvider;
    status: 'verified' | 'failed' | 'pending_setup';
    encryptedAtRest: boolean;
    sizeBytes: number;
    retentionUntil: string;
    locationHint: string;
    notes: string;
    nowIso: string;
  }): Promise<AdminBackupRecordItem>;
}

async function runBatchedIdDelete<TId>(params: {
  batchSize: number;
  maxDeletions: number;
  dryRun: boolean;
  countEligible: () => Promise<number>;
  fetchBatchIds: (limit: number) => Promise<TId[]>;
  deleteBatchIds: (ids: TId[]) => Promise<number>;
}): Promise<BatchedDeleteSummary> {
  if (params.dryRun) {
    const eligible = await params.countEligible();
    const capped = Math.min(eligible, params.maxDeletions);
    return {
      scanned: eligible,
      deleted: capped,
      skipped: Math.max(0, eligible - capped),
      batches: capped > 0 ? Math.ceil(capped / params.batchSize) : 0,
    };
  }

  let deleted = 0;
  let scanned = 0;
  let batches = 0;
  let remaining = Math.max(0, params.maxDeletions);

  while (remaining > 0) {
    const take = Math.min(params.batchSize, remaining);
    const ids = await params.fetchBatchIds(take);
    if (ids.length === 0) break;
    scanned += ids.length;
    const removed = await params.deleteBatchIds(ids);
    deleted += removed;
    remaining -= ids.length;
    batches += 1;
    if (ids.length < take) break;
  }

  return {
    scanned,
    deleted,
    skipped: Math.max(0, scanned - deleted),
    batches,
  };
}

function safeJsonParseObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function createMongoRetentionMaintenanceStore(): RetentionMaintenanceStore {
  return {
    async cleanupExpiredAndConsumedOtps({
      expiredBeforeMs,
      consumedBeforeMs,
      batchSize,
      maxDeletions,
      dryRun,
    }) {
      const cols = await getCols();
      const filter = {
        $or: [
          { expiresAt: { $lte: expiredBeforeMs } },
          { usedAt: { $ne: null, $lte: consumedBeforeMs } },
        ],
      };
      return runBatchedIdDelete({
        batchSize,
        maxDeletions,
        dryRun,
        async countEligible() {
          return cols.emailOtps.countDocuments(filter);
        },
        async fetchBatchIds(limit) {
          const rows = await cols.emailOtps
            .find(filter, { projection: { _id: 0, id: 1 } })
            .limit(limit)
            .toArray();
          return rows.map((r) => r.id);
        },
        async deleteBatchIds(ids) {
          const res = await cols.emailOtps.deleteMany({ id: { $in: ids } });
          return res.deletedCount ?? 0;
        },
      });
    },

    async cleanupExpiredAndRevokedSessions({
      expiredBeforeMs,
      revokedBeforeMs,
      batchSize,
      maxDeletions,
      dryRun,
    }) {
      const cols = await getCols();
      const filter = {
        $or: [
          { expiresAt: { $lte: expiredBeforeMs } },
          { revokedAt: { $ne: null, $lte: revokedBeforeMs } },
        ],
      };
      return runBatchedIdDelete({
        batchSize,
        maxDeletions,
        dryRun,
        async countEligible() {
          return cols.sessions.countDocuments(filter);
        },
        async fetchBatchIds(limit) {
          const rows = await cols.sessions
            .find(filter, { projection: { _id: 0, id: 1 } })
            .limit(limit)
            .toArray();
          return rows.map((r) => r.id);
        },
        async deleteBatchIds(ids) {
          const res = await cols.sessions.deleteMany({ id: { $in: ids } });
          return res.deletedCount ?? 0;
        },
      });
    },

    async cleanupExpiredRateLimits({
      expiredBeforeMs,
      batchSize,
      maxDeletions,
      dryRun,
    }) {
      const cols = await getCols();
      const filter = { resetAtMs: { $lte: expiredBeforeMs } };
      return runBatchedIdDelete({
        batchSize,
        maxDeletions,
        dryRun,
        async countEligible() {
          return cols.rateLimits.countDocuments(filter);
        },
        async fetchBatchIds(limit) {
          const rows = await cols.rateLimits
            .find(filter, { projection: { _id: 0, key: 1 } })
            .limit(limit)
            .toArray();
          return rows.map((r) => r.key);
        },
        async deleteBatchIds(keys) {
          const res = await cols.rateLimits.deleteMany({ key: { $in: keys } });
          return res.deletedCount ?? 0;
        },
      });
    },

    async cleanupExpiredOperationLocks({
      expiredBeforeMs,
      batchSize,
      maxDeletions,
      dryRun,
    }) {
      const cols = await getCols();
      const filter = { expiresAtMs: { $lte: expiredBeforeMs } };
      return runBatchedIdDelete({
        batchSize,
        maxDeletions,
        dryRun,
        async countEligible() {
          return cols.operationLocks.countDocuments(filter);
        },
        async fetchBatchIds(limit) {
          const rows = await cols.operationLocks
            .find(filter, { projection: { _id: 0, lockKey: 1 } })
            .limit(limit)
            .toArray();
          return rows.map((r) => r.lockKey);
        },
        async deleteBatchIds(keys) {
          const res = await cols.operationLocks.deleteMany({ lockKey: { $in: keys } });
          return res.deletedCount ?? 0;
        },
      });
    },

    async cleanupOldWebhookEvents({
      olderThanIso,
      batchSize,
      maxDeletions,
      dryRun,
    }) {
      const cols = await getCols();
      // Protect any webhook idempotency keys referenced by Pending/Authorized payments
      const protectedPaymentRows = await cols.payments
        .find(
          {
            lastWebhookEventId: { $ne: null },
            $or: [
              { paymentStatus: 'Pending' },
              { gatewayStatus: { $in: ['created', 'authorized'] } },
            ],
          },
          { projection: { _id: 0, lastWebhookEventId: 1 } }
        )
        .toArray();

      const protectedEventIds = new Set(
        protectedPaymentRows
          .map((r) => r.lastWebhookEventId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0)
      );

      const olderFilter = { processedAt: { $lte: olderThanIso } };

      if (dryRun) {
        const candidates = await cols.webhookEvents
          .find(olderFilter, { projection: { _id: 0, id: 1, eventId: 1 } })
          .limit(maxDeletions + 200)
          .toArray();
        const eligible = candidates.filter((c) => !protectedEventIds.has(c.eventId));
        const capped = Math.min(eligible.length, maxDeletions);
        return {
          scanned: candidates.length,
          deleted: capped,
          skipped: candidates.length - capped,
          batches: capped > 0 ? Math.ceil(capped / batchSize) : 0,
        };
      }

      let scanned = 0;
      let deleted = 0;
      let skipped = 0;
      let batches = 0;
      let remaining = maxDeletions;

      while (remaining > 0) {
        const take = Math.min(batchSize, remaining);
        const candidates = await cols.webhookEvents
          .find(olderFilter, { projection: { _id: 0, id: 1, eventId: 1 } })
          .limit(take)
          .toArray();
        if (candidates.length === 0) break;
        scanned += candidates.length;

        const safeIds = candidates
          .filter((c) => !protectedEventIds.has(c.eventId))
          .map((c) => c.id);
        skipped += candidates.length - safeIds.length;

        if (safeIds.length === 0) break;
        const removed = await cols.webhookEvents.deleteMany({ id: { $in: safeIds } });
        deleted += removed.deletedCount ?? 0;
        remaining -= safeIds.length;
        batches += 1;
        if (candidates.length < take) break;
      }

      return { scanned, deleted, skipped, batches };
    },

    async cleanupOldCleanupRuns({
      olderThanIso,
      batchSize,
      maxDeletions,
      dryRun,
    }) {
      const cols = await getCols();
      const filter = { completedAt: { $lte: olderThanIso } };
      return runBatchedIdDelete({
        batchSize,
        maxDeletions,
        dryRun,
        async countEligible() {
          return cols.cleanupRuns.countDocuments(filter);
        },
        async fetchBatchIds(limit) {
          const rows = await cols.cleanupRuns
            .find(filter, { projection: { _id: 0, id: 1 } })
            .limit(limit)
            .toArray();
          return rows.map((r) => r.id);
        },
        async deleteBatchIds(ids) {
          const res = await cols.cleanupRuns.deleteMany({ id: { $in: ids } });
          return res.deletedCount ?? 0;
        },
      });
    },

    async collectProtectedMediaReferences() {
      try {
        const cols = await getCols();
        const [productRows, orderItemRows] = await Promise.all([
          cols.products
            .find({}, { projection: { _id: 0, imageKey: 1, galleryKeysJson: 1 } })
            .toArray(),
          cols.orderItems
            .find({}, { projection: { _id: 0, productImageSnapshot: 1 } })
            .toArray(),
        ]);

        const refs = new Set<string>();
        for (const row of productRows) {
          if (row.imageKey?.trim()) refs.add(row.imageKey.trim());
          try {
            const gallery = JSON.parse(row.galleryKeysJson || '[]');
            if (Array.isArray(gallery)) {
              for (const item of gallery) {
                if (typeof item === 'string' && item.trim()) {
                  refs.add(item.trim());
                }
              }
            }
          } catch {
            // Ignore malformed gallery JSON safely
          }
        }
        for (const row of orderItemRows) {
          if (row.productImageSnapshot?.trim()) {
            refs.add(row.productImageSnapshot.trim());
          }
        }
        return refs;
      } catch (err) {
        logWarn('maintenance.media_reference_scan_failed', {
          message: err instanceof Error ? err.message : 'Reference scan failed',
        });
        return null;
      }
    },

    async recordCleanupRun(run) {
      const cols = await getCols();
      const id = run.id ?? `cln_${crypto.randomUUID()}`;
      const doc = {
        id,
        jobName: run.jobName,
        mode: run.mode,
        status: run.status,
        recordsScanned: run.recordsScanned,
        recordsDeleted: run.recordsDeleted,
        recordsSkipped: run.recordsSkipped,
        recordsFailed: run.recordsFailed,
        estimatedBytesReclaimed: run.estimatedBytesReclaimed,
        durationMs: run.durationMs,
        detailsJson: JSON.stringify(run.details ?? {}),
        triggeredBy: run.triggeredBy,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
      };
      await cols.cleanupRuns.insertOne({ ...doc });

      return {
        id: doc.id,
        jobName: doc.jobName,
        mode: doc.mode === 'dry-run' ? 'dry-run' : 'execute',
        status: doc.status as AdminCleanupRunItem['status'],
        recordsScanned: doc.recordsScanned,
        recordsDeleted: doc.recordsDeleted,
        recordsSkipped: doc.recordsSkipped,
        recordsFailed: doc.recordsFailed,
        estimatedBytesReclaimed: doc.estimatedBytesReclaimed,
        durationMs: doc.durationMs,
        details: safeJsonParseObject(doc.detailsJson),
        triggeredBy: doc.triggeredBy,
        startedAt: doc.startedAt,
        completedAt: doc.completedAt,
      };
    },

    async getRecentCleanupRuns(limit) {
      const cols = await getCols();
      const rows = await cols.cleanupRuns
        .find({}, { projection: { _id: 0 } })
        .sort({ completedAt: -1 })
        .limit(limit)
        .toArray();

      return rows.map((row) => ({
        id: row.id,
        jobName: row.jobName,
        mode: row.mode === 'dry-run' ? 'dry-run' : 'execute',
        status: row.status as AdminCleanupRunItem['status'],
        recordsScanned: row.recordsScanned,
        recordsDeleted: row.recordsDeleted,
        recordsSkipped: row.recordsSkipped,
        recordsFailed: row.recordsFailed,
        estimatedBytesReclaimed: row.estimatedBytesReclaimed,
        durationMs: row.durationMs,
        details: safeJsonParseObject(row.detailsJson),
        triggeredBy: row.triggeredBy,
        startedAt: row.startedAt,
        completedAt: row.completedAt,
      }));
    },

    async getDatabaseHealthMetrics() {
      if (!isDatabaseConfigured()) {
        return {
          connected: false,
          databaseSizeBytes: 0,
          autovacuumEnabled: false,
          activeConnections: 0,
          idleConnections: 0,
          tableStats: [],
          temporaryRowCounts: {} as Record<string, number>,
          growthDeltaBytes24h: null,
        };
      }

      const cols = await getCols();
      const [
        mongoStats,
        otpCount,
        sessionCount,
        rateLimitCount,
        lockCount,
        webhookCount,
        auditCount,
        snapshotRows,
      ] = await Promise.all([
        getMongoDatabaseStats(),
        cols.emailOtps.countDocuments().catch(() => 0),
        cols.sessions.countDocuments().catch(() => 0),
        cols.rateLimits.countDocuments().catch(() => 0),
        cols.operationLocks.countDocuments().catch(() => 0),
        cols.webhookEvents.countDocuments().catch(() => 0),
        cols.adminAuditLogs.countDocuments().catch(() => 0),
        cols.systemStorageSnapshots
          .find({}, { projection: { _id: 0 } })
          .sort({ createdAt: -1 })
          .limit(10)
          .toArray()
          .catch(() => []),
      ]);

      const dayAgoMs = Date.now() - 24 * 60 * 60 * 1000;
      const baselineSnapshot =
        [...snapshotRows]
          .reverse()
          .find((s) => Date.parse(s.createdAt) <= dayAgoMs) ??
        snapshotRows[snapshotRows.length - 1];
      const growthDeltaBytes24h =
        baselineSnapshot && mongoStats.databaseSizeBytes > 0
          ? mongoStats.databaseSizeBytes - baselineSnapshot.dbSizeBytes
          : null;

      return {
        connected: true,
        databaseSizeBytes: mongoStats.databaseSizeBytes,
        autovacuumEnabled: true,
        activeConnections: mongoStats.activeConnections,
        idleConnections: mongoStats.idleConnections,
        growthDeltaBytes24h,
        temporaryRowCounts: {
          email_otps: otpCount,
          sessions: sessionCount,
          rate_limits: rateLimitCount,
          operation_locks: lockCount,
          webhook_events: webhookCount,
          admin_audit_logs: auditCount,
        },
        tableStats: mongoStats.collectionStats.map((c) => ({
          tableName: c.collectionName,
          liveTuples: c.documentCount,
          deadTuples: 0,
          totalBytes: c.totalBytes,
          lastAutovacuum: null,
          lastAutoanalyze: null,
        })),
      };
    },

    async recordStorageSnapshot(snapshot) {
      const cols = await getCols();
      await cols.systemStorageSnapshots.insertOne({
        id: `snp_${crypto.randomUUID()}`,
        dbSizeBytes: snapshot.dbSizeBytes,
        tableCountsJson: JSON.stringify(snapshot.tableCounts),
        diskTotalBytes: snapshot.diskTotalBytes,
        diskFreeBytes: snapshot.diskFreeBytes,
        tempBytesReclaimed: snapshot.tempBytesReclaimed,
        createdAt: snapshot.createdAt,
      });
    },

    async getRecentStorageSnapshots(limit) {
      const cols = await getCols();
      const rows = await cols.systemStorageSnapshots
        .find({}, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(limit)
        .toArray();
      return rows.map((r) => ({
        id: r.id,
        dbSizeBytes: r.dbSizeBytes,
        tableCounts: safeJsonParseObject(r.tableCountsJson) as Record<string, number>,
        diskTotalBytes: r.diskTotalBytes,
        diskFreeBytes: r.diskFreeBytes,
        tempBytesReclaimed: r.tempBytesReclaimed,
        createdAt: r.createdAt,
      }));
    },

    async listAlerts(limit) {
      const cols = await getCols();
      const rows = await cols.systemAlerts
        .find({}, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(limit)
        .toArray();
      return rows.map((r) => ({
        id: r.id,
        alertType: r.alertType,
        severity: r.severity as AdminSystemAlertItem['severity'],
        title: r.title,
        message: r.message,
        metadata: safeJsonParseObject(r.metadataJson),
        status: r.status as AdminSystemAlertItem['status'],
        emailNotifiedAt: r.emailNotifiedAt,
        createdAt: r.createdAt,
        resolvedAt: r.resolvedAt,
      }));
    },

    async upsertAlert({ alertType, severity, title, message, metadata, nowIso }) {
      const cols = await getCols();
      const existing = await cols.systemAlerts.findOne(
        { alertType, status: { $in: ['open', 'acknowledged'] } },
        { sort: { createdAt: -1 }, projection: { _id: 0 } }
      );

      if (existing) {
        const updated = await cols.systemAlerts.findOneAndUpdate(
          { id: existing.id },
          {
            $set: {
              severity,
              title,
              message,
              metadataJson: JSON.stringify(metadata),
            },
          },
          { returnDocument: 'after', projection: { _id: 0 } }
        );
        const doc = updated ?? existing;
        return {
          newlyOpened: false,
          alert: {
            id: doc.id,
            alertType: doc.alertType,
            severity: doc.severity as AdminSystemAlertItem['severity'],
            title: doc.title,
            message: doc.message,
            metadata: safeJsonParseObject(doc.metadataJson),
            status: doc.status as AdminSystemAlertItem['status'],
            emailNotifiedAt: doc.emailNotifiedAt,
            createdAt: doc.createdAt,
            resolvedAt: doc.resolvedAt,
          },
        };
      }

      const inserted = {
        id: `alt_${crypto.randomUUID()}`,
        alertType,
        severity,
        title,
        message,
        metadataJson: JSON.stringify(metadata),
        status: 'open',
        emailNotifiedAt: null,
        createdAt: nowIso,
        resolvedAt: null,
      };
      await cols.systemAlerts.insertOne({ ...inserted });

      return {
        newlyOpened: true,
        alert: {
          id: inserted.id,
          alertType: inserted.alertType,
          severity: inserted.severity as AdminSystemAlertItem['severity'],
          title: inserted.title,
          message: inserted.message,
          metadata: safeJsonParseObject(inserted.metadataJson),
          status: inserted.status as AdminSystemAlertItem['status'],
          emailNotifiedAt: inserted.emailNotifiedAt,
          createdAt: inserted.createdAt,
          resolvedAt: inserted.resolvedAt,
        },
      };
    },

    async markAlertEmailNotified(alertId, nowIso) {
      const cols = await getCols();
      await cols.systemAlerts.updateOne(
        { id: alertId },
        { $set: { emailNotifiedAt: nowIso } }
      );
    },

    async resolveOpenAlertsByType(alertType, nowIso) {
      const cols = await getCols();
      await cols.systemAlerts.updateMany(
        { alertType, status: { $in: ['open', 'acknowledged'] } },
        { $set: { status: 'resolved', resolvedAt: nowIso } }
      );
    },

    async acknowledgeAlert(alertId) {
      const cols = await getCols();
      const updated = await cols.systemAlerts.findOneAndUpdate(
        { id: alertId, status: 'open' },
        { $set: { status: 'acknowledged' } },
        { returnDocument: 'after', projection: { _id: 0 } }
      );
      if (!updated) return null;
      return {
        id: updated.id,
        alertType: updated.alertType,
        severity: updated.severity as AdminSystemAlertItem['severity'],
        title: updated.title,
        message: updated.message,
        metadata: safeJsonParseObject(updated.metadataJson),
        status: updated.status as AdminSystemAlertItem['status'],
        emailNotifiedAt: updated.emailNotifiedAt,
        createdAt: updated.createdAt,
        resolvedAt: updated.resolvedAt,
      };
    },

    async listBackupRecords(limit) {
      const cols = await getCols();
      const rows = await cols.backupRecords
        .find({}, { projection: { _id: 0 } })
        .sort({ recordedAt: -1 })
        .limit(limit)
        .toArray();
      return rows.map((r) => ({
        id: r.id,
        backupType: r.backupType as AdminBackupRecordItem['backupType'],
        provider: r.provider as BackupProvider,
        status: r.status as AdminBackupRecordItem['status'],
        encryptedAtRest: r.encryptedAtRest,
        sizeBytes: r.sizeBytes,
        retentionUntil: r.retentionUntil,
        locationHint: r.locationHint,
        notes: r.notes,
        recordedAt: r.recordedAt,
        verifiedAt: r.verifiedAt,
      }));
    },

    async recordBackupRecord(params) {
      const cols = await getCols();
      const doc = {
        id: `bkp_${crypto.randomUUID()}`,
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
      await cols.backupRecords.insertOne({ ...doc });

      return {
        id: doc.id,
        backupType: doc.backupType as AdminBackupRecordItem['backupType'],
        provider: doc.provider as BackupProvider,
        status: doc.status as AdminBackupRecordItem['status'],
        encryptedAtRest: doc.encryptedAtRest,
        sizeBytes: doc.sizeBytes,
        retentionUntil: doc.retentionUntil,
        locationHint: doc.locationHint,
        notes: doc.notes,
        recordedAt: doc.recordedAt,
        verifiedAt: doc.verifiedAt,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Retry with Bounded Exponential Backoff & Fault-Isolated Job Execution
// ---------------------------------------------------------------------------

async function runWithBoundedRetry<T>(
  fn: () => Promise<T>,
  maxRetries: number,
  baseDelayMs: number
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        const delayMs = Math.min(5000, baseDelayMs * 2 ** attempt);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

export interface RunCleanupJobParams {
  jobName: string;
  scope: CleanupScope;
  mode: 'execute' | 'dry-run';
  triggeredBy: string;
  store?: RetentionMaintenanceStore;
  lockStore?: OperationLockStore;
  workspaceRoot?: string;
  releasesRootDir?: string;
  nowMs?: number;
  config?: RetentionPolicyConfig;
  checkoutSweepFn?: () => Promise<{ checked: number; released: number; errors: number }>;
  sendAlertEmail?: boolean;
}

export interface CleanupJobExecutionResult {
  run: AdminCleanupRunItem;
  storageSummary?: StorageCleanupSummary;
  stepResults: Record<string, unknown>;
}

async function sendAdminSystemAlertEmailIfConfigured(params: {
  alert: AdminSystemAlertItem;
  store: RetentionMaintenanceStore;
  nowIso: string;
}): Promise<void> {
  const explicitRecipient = (process.env.ADMIN_ALERT_EMAIL ?? '').trim().toLowerCase();
  const adminEmails = Array.from(getConfiguredAdminEmails());
  const recipient = explicitRecipient || adminEmails[0];
  if (!recipient || !isSmtpConfigured()) return;

  const safeTitle = sanitizeHeaderText(params.alert.title);
  const safeSeverity = sanitizeHeaderText(params.alert.severity.toUpperCase());
  const safeHtmlTitle = escapeEmailHtml(params.alert.title);
  const safeHtmlSeverity = escapeEmailHtml(params.alert.severity);
  const safeHtmlMessage = escapeEmailHtml(params.alert.message);
  const safeHtmlTime = escapeEmailHtml(params.nowIso);

  const outcome = await dispatchIdempotentTransactionalEmail({
    dedupKey: `email:sysalert:${params.alert.id}:${params.alert.severity}`,
    eventName: 'system.alert_email',
    to: recipient,
    content: {
      subject: `[Barely Junk ${safeSeverity}] ${safeTitle}`,
      text: `${params.alert.title}\n\nSeverity: ${params.alert.severity}\nType: ${params.alert.alertType}\n\n${params.alert.message}\n\nTime: ${params.nowIso}`,
      html: `<div style="font-family:sans-serif;padding:16px;color:#1D3F1E;"><h2>${safeHtmlTitle}</h2><p><strong>Severity:</strong> ${safeHtmlSeverity}</p><p>${safeHtmlMessage}</p><p style="color:#6B7280;font-size:12px;">Detected at ${safeHtmlTime}</p></div>`,
    },
  });
  if (outcome.status === 'sent') {
    await params.store.markAlertEmailNotified(params.alert.id, params.nowIso).catch(() => {});
  }
}

export async function evaluateSystemAlerts(params: {
  store: RetentionMaintenanceStore;
  config: RetentionPolicyConfig;
  nowMs: number;
  recentRuns: AdminCleanupRunItem[];
  dbHealth: AdminDatabaseHealthSummary;
  diskUsage: Awaited<ReturnType<typeof getServerDiskUsage>>;
  backups: AdminBackupRecordItem[];
  scheduleStates?: AdminCleanupScheduleItem[];
  sendAlertEmail?: boolean;
}): Promise<AdminSystemAlertItem[]> {
  const nowIso = new Date(params.nowMs).toISOString();
  const { store, config } = params;

  const raise = async (input: {
    alertType: string;
    severity: 'info' | 'warning' | 'critical';
    title: string;
    message: string;
    metadata: Record<string, unknown>;
  }) => {
    const { alert, newlyOpened } = await store.upsertAlert({ ...input, nowIso });
    if (newlyOpened && params.sendAlertEmail !== false && input.severity === 'critical') {
      await sendAdminSystemAlertEmailIfConfigured({ alert, store, nowIso });
    }
  };

  // 1. Repeated cleanup failures (>=2 consecutive failed execute runs for any job)
  const failedByJob = new Map<string, number>();
  const latestByJobSeen = new Set<string>();
  for (const run of params.recentRuns) {
    if (run.mode !== 'execute') continue;
    if (latestByJobSeen.has(run.jobName)) continue;
    if (run.status === 'failed') {
      failedByJob.set(run.jobName, (failedByJob.get(run.jobName) ?? 0) + 1);
    } else {
      latestByJobSeen.add(run.jobName);
    }
  }
  const repeatedFailedJobs = Array.from(failedByJob.entries())
    .filter(([, count]) => count >= 2)
    .map(([job]) => job);

  if (repeatedFailedJobs.length > 0) {
    await raise({
      alertType: 'cleanup_repeated_failure',
      severity: 'critical',
      title: 'Repeated Maintenance Job Failures Detected',
      message: `Cleanup jobs failed multiple consecutive runs: ${repeatedFailedJobs.join(', ')}. Review cleanup logs immediately.`,
      metadata: { jobs: repeatedFailedJobs },
    });
  } else {
    await store.resolveOpenAlertsByType('cleanup_repeated_failure', nowIso);
  }

  // 2. Database size thresholds
  if (params.dbHealth.connected && params.dbHealth.databaseSizeBytes > 0) {
    const dbSizeMb = params.dbHealth.databaseSizeBytes / (1024 * 1024);
    if (dbSizeMb >= config.deploymentAndThresholds.dbSizeCriticalMb) {
      await raise({
        alertType: 'db_size_threshold',
        severity: 'critical',
        title: 'MongoDB Atlas Cluster Approaching Storage Limit',
        message: `Database size is ${dbSizeMb.toFixed(1)} MB (critical threshold: ${config.deploymentAndThresholds.dbSizeCriticalMb} MB).`,
        metadata: { dbSizeMb: Math.round(dbSizeMb * 10) / 10 },
      });
    } else if (dbSizeMb >= config.deploymentAndThresholds.dbSizeWarnMb) {
      await raise({
        alertType: 'db_size_threshold',
        severity: 'warning',
        title: 'MongoDB Atlas Cluster Storage Warning',
        message: `Database size is ${dbSizeMb.toFixed(1)} MB (warning threshold: ${config.deploymentAndThresholds.dbSizeWarnMb} MB).`,
        metadata: { dbSizeMb: Math.round(dbSizeMb * 10) / 10 },
      });
    } else {
      await store.resolveOpenAlertsByType('db_size_threshold', nowIso);
    }
  }

  // 3. Server disk usage thresholds
  if (params.diskUsage.available) {
    if (params.diskUsage.usedPercent >= config.deploymentAndThresholds.diskUsageCriticalPercent) {
      await raise({
        alertType: 'disk_usage_threshold',
        severity: 'critical',
        title: 'Server Disk Usage Critical',
        message: `Disk utilization is ${params.diskUsage.usedPercent}% (critical threshold: ${config.deploymentAndThresholds.diskUsageCriticalPercent}%).`,
        metadata: { usedPercent: params.diskUsage.usedPercent },
      });
    } else if (params.diskUsage.usedPercent >= config.deploymentAndThresholds.diskUsageWarnPercent) {
      await raise({
        alertType: 'disk_usage_threshold',
        severity: 'warning',
        title: 'Server Disk Usage Elevated',
        message: `Disk utilization is ${params.diskUsage.usedPercent}% (warning threshold: ${config.deploymentAndThresholds.diskUsageWarnPercent}%).`,
        metadata: { usedPercent: params.diskUsage.usedPercent },
      });
    } else {
      await store.resolveOpenAlertsByType('disk_usage_threshold', nowIso);
    }
  }

  // 4. Temporary / auth document growth check
  const tempCounts = params.dbHealth.temporaryRowCounts;
  const totalTempAuthRows =
    (tempCounts.email_otps ?? 0) +
    (tempCounts.sessions ?? 0) +
    (tempCounts.rate_limits ?? 0) +
    (tempCounts.operation_locks ?? 0);
  if (totalTempAuthRows >= config.deploymentAndThresholds.maxTempAuthRowsWarning) {
    await raise({
      alertType: 'temp_data_growth',
      severity: 'warning',
      title: 'Unexpected Temporary/Auth Collection Growth',
      message: `Temporary auth/security collections hold ${totalTempAuthRows} documents (warning threshold: ${config.deploymentAndThresholds.maxTempAuthRowsWarning}).`,
      metadata: { totalTempAuthRows, breakdown: tempCounts },
    });
  } else {
    await store.resolveOpenAlertsByType('temp_data_growth', nowIso);
  }

  // 5. Backup status check
  const latestBackup = params.backups[0];
  if (latestBackup?.status === 'failed') {
    await raise({
      alertType: 'backup_health',
      severity: 'critical',
      title: 'Database Backup Verification Failed',
      message: `Latest backup checkpoint (${latestBackup.provider} / ${latestBackup.backupType}) reported failure status. Verify MongoDB Atlas automated backups or mongodump storage immediately.`,
      metadata: { backupId: latestBackup.id, provider: latestBackup.provider },
    });
  } else if (!latestBackup || latestBackup.status === 'pending_setup') {
    await raise({
      alertType: 'backup_health',
      severity: 'warning',
      title: 'Automated Database Backup Checkpoint Not Yet Verified',
      message:
        'Enable MongoDB Atlas Continuous Backup / automated snapshots (min 7d retention + PITR) or record an encrypted mongodump verification checkpoint.',
      metadata: { configured: Boolean(latestBackup) },
    });
  } else {
    await store.resolveOpenAlertsByType('backup_health', nowIso);
  }

  // 6. Stale scheduler check (if schedule state is available)
  if (params.scheduleStates && params.scheduleStates.length > 0) {
    const staleJobs = params.scheduleStates.filter((s) => {
      if (!s.enabled || !s.lastRunAt) return false;
      const elapsedMs = params.nowMs - Date.parse(s.lastRunAt);
      return Number.isFinite(elapsedMs) && elapsedMs > s.intervalMs * 2.5;
    });
    if (staleJobs.length > 0) {
      await raise({
        alertType: 'scheduler_stale',
        severity: 'warning',
        title: 'Scheduled Maintenance Cadence Delayed',
        message: `One or more maintenance schedules have not reported within expected intervals: ${staleJobs.map((j) => j.jobName).join(', ')}.`,
        metadata: { jobs: staleJobs.map((j) => j.jobName) },
      });
    } else {
      await store.resolveOpenAlertsByType('scheduler_stale', nowIso);
    }
  }

  return store.listAlerts(25);
}

export async function runScheduledCleanupJob(
  params: RunCleanupJobParams
): Promise<CleanupJobExecutionResult> {
  const config = params.config ?? getRetentionPolicyConfig();
  const store = params.store ?? createMongoRetentionMaintenanceStore();
  const lockStore = params.lockStore ?? createMongoOperationLockStore();
  const nowMs = params.nowMs ?? Date.now();
  const startedAt = new Date(nowMs).toISOString();
  const lockKey = `cleanup_job:${params.jobName}:${params.mode}`;

  // Multi-instance execution guard (dry-run also serialized briefly so admin clicks don't double-scan)
  const lock = await acquireOperationLockWithStore(
    lockStore,
    lockKey,
    params.mode === 'dry-run' ? 30_000 : config.execution.lockTtlMs,
    nowMs
  );

  if (!lock.acquired) {
    const completedAt = new Date().toISOString();
    const skippedRun = await store.recordCleanupRun({
      jobName: params.jobName,
      mode: params.mode,
      status: 'skipped_locked',
      recordsScanned: 0,
      recordsDeleted: 0,
      recordsSkipped: 0,
      recordsFailed: 0,
      estimatedBytesReclaimed: 0,
      durationMs: 0,
      details: { reason: 'lock_held_by_another_instance', scope: params.scope },
      triggeredBy: params.triggeredBy,
      startedAt,
      completedAt,
    });
    return {
      run: skippedRun,
      stepResults: { skipped: true, reason: 'locked' },
    };
  }

  const dryRun = params.mode === 'dry-run';
  const stepResults: Record<string, unknown> = {};
  let recordsScanned = 0;
  let recordsDeleted = 0;
  let recordsSkipped = 0;
  let recordsFailed = 0;
  let estimatedBytesReclaimed = 0;
  let storageSummary: StorageCleanupSummary | undefined;
  let stepErrorCount = 0;

  const shouldRun = (target: CleanupScope): boolean =>
    params.scope === 'all' || params.scope === target;

  const runIsolatedStep = async (stepName: string, fn: () => Promise<void>) => {
    try {
      await runWithBoundedRetry(
        fn,
        config.execution.maxRetries,
        config.execution.retryBaseDelayMs
      );
    } catch (err) {
      stepErrorCount += 1;
      recordsFailed += 1;
      const errMsg = err instanceof Error ? err.message : 'Step execution error';
      stepResults[stepName] = { error: errMsg };
      logError(`maintenance.step_failed.${stepName}`, err, {
        jobName: params.jobName,
        mode: params.mode,
      });
    }
  };

  try {
    // Step 1: Expired / consumed OTPs, expired / >7d revoked sessions, rate limits, operation locks
    if (shouldRun('auth')) {
      await runIsolatedStep('auth_otps', async () => {
        const res = await store.cleanupExpiredAndConsumedOtps({
          expiredBeforeMs: nowMs - config.auth.expiredOtpGraceMinutes * 60 * 1000,
          consumedBeforeMs: nowMs - config.auth.consumedOtpRetentionMinutes * 60 * 1000,
          batchSize: config.execution.batchSize,
          maxDeletions: config.execution.maxDeletionsPerRun,
          dryRun,
        });
        recordsScanned += res.scanned;
        recordsDeleted += res.deleted;
        recordsSkipped += res.skipped;
        stepResults.auth_otps = res;
      });

      await runIsolatedStep('auth_sessions', async () => {
        const res = await store.cleanupExpiredAndRevokedSessions({
          expiredBeforeMs: nowMs - config.auth.expiredSessionGraceMinutes * 60 * 1000,
          revokedBeforeMs: nowMs - config.auth.revokedSessionRetentionDays * 24 * 60 * 60 * 1000,
          batchSize: config.execution.batchSize,
          maxDeletions: config.execution.maxDeletionsPerRun,
          dryRun,
        });
        recordsScanned += res.scanned;
        recordsDeleted += res.deleted;
        recordsSkipped += res.skipped;
        stepResults.auth_sessions = res;
      });

      await runIsolatedStep('auth_rate_limits', async () => {
        const res = await store.cleanupExpiredRateLimits({
          expiredBeforeMs: nowMs - config.auth.expiredRateLimitGraceMinutes * 60 * 1000,
          batchSize: config.execution.batchSize,
          maxDeletions: config.execution.maxDeletionsPerRun,
          dryRun,
        });
        recordsScanned += res.scanned;
        recordsDeleted += res.deleted;
        recordsSkipped += res.skipped;
        stepResults.auth_rate_limits = res;
      });

      await runIsolatedStep('auth_operation_locks', async () => {
        const res = await store.cleanupExpiredOperationLocks({
          expiredBeforeMs: nowMs - config.auth.expiredOperationLockGraceMinutes * 60 * 1000,
          batchSize: config.execution.batchSize,
          maxDeletions: config.execution.maxDeletionsPerRun,
          dryRun,
        });
        recordsScanned += res.scanned;
        recordsDeleted += res.deleted;
        recordsSkipped += res.skipped;
        stepResults.auth_operation_locks = res;
      });
    }

    // Step 2: Abandoned online checkout reservations (delegated to atomic sweep)
    if (shouldRun('checkout')) {
      await runIsolatedStep('checkout_expiry', async () => {
        if (dryRun) {
          stepResults.checkout_expiry = {
            note: 'Dry-run skips checkout inventory release; active 2-minute sweep handles abandoned holds atomically.',
            checked: 0,
            released: 0,
            errors: 0,
          };
          return;
        }
        if (!params.checkoutSweepFn && !isDatabaseConfigured()) {
          stepResults.checkout_expiry = {
            skipped: true,
            reason: 'database_not_configured',
            checked: 0,
            released: 0,
            errors: 0,
          };
          return;
        }
        const sweepFn = params.checkoutSweepFn ?? runOnlineCheckoutExpirySweepNow;
        const sweepRes = await sweepFn();
        recordsScanned += sweepRes.checked;
        recordsDeleted += sweepRes.released;
        recordsFailed += sweepRes.errors;
        if (sweepRes.errors > 0) stepErrorCount += 1;
        stepResults.checkout_expiry = sweepRes;
      });
    }

    // Step 3: Webhook idempotency retention (>90d), cleanup_runs (>90d), rotated log compression/expiry
    if (shouldRun('logs_webhooks')) {
      await runIsolatedStep('webhook_events', async () => {
        const olderThanIso = new Date(
          nowMs - config.logs.webhookLogRetentionDays * 24 * 60 * 60 * 1000
        ).toISOString();
        const res = await store.cleanupOldWebhookEvents({
          olderThanIso,
          batchSize: config.execution.batchSize,
          maxDeletions: config.execution.maxDeletionsPerRun,
          dryRun,
        });
        recordsScanned += res.scanned;
        recordsDeleted += res.deleted;
        recordsSkipped += res.skipped;
        stepResults.webhook_events = res;
      });

      await runIsolatedStep('cleanup_run_history', async () => {
        const olderThanIso = new Date(
          nowMs - config.logs.cleanupRunHistoryRetentionDays * 24 * 60 * 60 * 1000
        ).toISOString();
        const res = await store.cleanupOldCleanupRuns({
          olderThanIso,
          batchSize: config.execution.batchSize,
          maxDeletions: config.execution.maxDeletionsPerRun,
          dryRun,
        });
        recordsScanned += res.scanned;
        recordsDeleted += res.deleted;
        recordsSkipped += res.skipped;
        stepResults.cleanup_run_history = res;
      });
    }

    // Step 4: Local storage cleanup (temp files, rotated logs, orphaned media, old releases)
    const runTemp = shouldRun('temp_files');
    const runLogs = shouldRun('logs_webhooks');
    const runMedia = shouldRun('media_orphans');

    if (runTemp || runLogs || runMedia) {
      await runIsolatedStep('storage_and_media', async () => {
        const protectedMediaRefs = runMedia
          ? (await store.collectProtectedMediaReferences()) ?? undefined
          : undefined;

        const backups = await store.listBackupRecords(100);
        const protectedBackups = backups
          .filter((b) => b.locationHint)
          .map((b) => ({
            relativePath: b.locationHint,
            retentionUntilMs: Date.parse(b.retentionUntil) || undefined,
          }));

        storageSummary = await runStorageAndMediaCleanup({
          workspaceRoot: params.workspaceRoot,
          mode: params.mode,
          nowMs,
          config,
          protectedMediaRefs,
          protectedBackups,
          includeTempFiles: runTemp,
          includeLogs: runLogs,
          includeOrphanedMedia: runMedia,
          includeOldReleases: Boolean(params.releasesRootDir && params.scope === 'all'),
          releasesRootDir: params.releasesRootDir,
        });

        recordsScanned += storageSummary.scanned;
        recordsDeleted += storageSummary.deleted;
        recordsSkipped += storageSummary.skipped;
        recordsFailed += storageSummary.failed;
        estimatedBytesReclaimed += storageSummary.estimatedBytesReclaimed;
        if (storageSummary.failed > 0) stepErrorCount += 1;
        stepResults.storage_and_media = {
          scanned: storageSummary.scanned,
          deleted: storageSummary.deleted,
          compressed: storageSummary.compressed,
          skipped: storageSummary.skipped,
          failed: storageSummary.failed,
          estimatedBytesReclaimed: storageSummary.estimatedBytesReclaimed,
        };
      });
    }

    const completedMs = Date.now();
    const durationMs = Math.max(0, completedMs - nowMs);
    const totalSucceededSteps = Object.keys(stepResults).length - stepErrorCount;
    const status: AdminCleanupRunItem['status'] =
      stepErrorCount === 0
        ? 'success'
        : totalSucceededSteps > 0
          ? 'partial'
          : 'failed';

    const run = await store.recordCleanupRun({
      jobName: params.jobName,
      mode: params.mode,
      status,
      recordsScanned,
      recordsDeleted,
      recordsSkipped,
      recordsFailed,
      estimatedBytesReclaimed,
      durationMs,
      details: {
        scope: params.scope,
        steps: stepResults,
      },
      triggeredBy: params.triggeredBy,
      startedAt,
      completedAt: new Date(completedMs).toISOString(),
    });

    // Step 5: Record storage snapshot & evaluate system alerts on full execute runs
    if (!dryRun && params.scope === 'all') {
      await runIsolatedStep('health_snapshot_and_alerts', async () => {
        const [dbHealth, diskUsage, recentRuns, backups] = await Promise.all([
          store.getDatabaseHealthMetrics(),
          getServerDiskUsage(params.workspaceRoot),
          store.getRecentCleanupRuns(25),
          store.listBackupRecords(20),
        ]);
        await store.recordStorageSnapshot({
          dbSizeBytes: dbHealth.databaseSizeBytes,
          tableCounts: dbHealth.temporaryRowCounts,
          diskTotalBytes: diskUsage.available ? diskUsage.totalBytes : null,
          diskFreeBytes: diskUsage.available ? diskUsage.freeBytes : null,
          tempBytesReclaimed: estimatedBytesReclaimed,
          createdAt: new Date(completedMs).toISOString(),
        });
        await evaluateSystemAlerts({
          store,
          config,
          nowMs: completedMs,
          recentRuns,
          dbHealth,
          diskUsage,
          backups,
          sendAlertEmail: params.sendAlertEmail,
        });
      });
    }

    logInfo('maintenance.cleanup_completed', {
      jobName: params.jobName,
      scope: params.scope,
      mode: params.mode,
      status: run.status,
      recordsScanned,
      recordsDeleted,
      recordsFailed,
      durationMs,
    });

    return {
      run,
      storageSummary,
      stepResults,
    };
  } finally {
    await releaseOperationLockWithStore(lockStore, lockKey, lock.ownerId).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Multi-Cadence Scheduler & Graceful Shutdown Coordination
// ---------------------------------------------------------------------------

interface ScheduledJobDefinition {
  jobName: string;
  cadence: CleanupScheduleCadence;
  scope: CleanupScope;
  description: string;
  intervalMs: number;
  runOnStartup?: boolean;
}

export class MaintenanceScheduler {
  private readonly jobs: ScheduledJobDefinition[];
  private readonly timers = new Map<string, ReturnType<typeof setInterval>>();
  private readonly inFlight = new Set<Promise<unknown>>();
  private readonly lastRunByJob = new Map<string, { at: string; status: string }>();
  private readonly nextRunByJob = new Map<string, string>();
  private readonly nextRunMsByJob = new Map<string, number>();
  private running = false;

  constructor(private readonly config: RetentionPolicyConfig = getRetentionPolicyConfig()) {
    this.jobs = [
      {
        jobName: 'hourly_auth_cleanup',
        cadence: 'hourly',
        scope: 'auth',
        description: 'Expired OTPs, consumed OTPs past registration window, expired rate limits & stale locks',
        intervalMs: config.execution.hourlyIntervalMinutes * 60 * 1000,
        runOnStartup: true,
      },
      {
        jobName: 'six_hour_session_ratelimit',
        cadence: 'six_hourly',
        scope: 'auth',
        description: 'Expired & >7d revoked sessions plus auth token sweep',
        intervalMs: config.execution.sixHourIntervalMinutes * 60 * 1000,
      },
      {
        jobName: 'daily_maintenance',
        cadence: 'daily',
        scope: 'all',
        description: 'Rotated log compression/expiry, >90d webhooks, temp files, DB health snapshot & alert evaluation',
        intervalMs: config.execution.dailyIntervalHours * 60 * 60 * 1000,
      },
      {
        jobName: 'weekly_media_storage',
        cadence: 'weekly',
        scope: 'media_orphans',
        description: 'DB-referenced orphaned media check (>48h grace) & storage hygiene',
        intervalMs: config.execution.weeklyIntervalDays * 24 * 60 * 60 * 1000,
      },
      {
        jobName: 'monthly_growth_backup',
        cadence: 'monthly',
        scope: 'all',
        description: 'Monthly capacity audit, retention verification & backup status evaluation',
        intervalMs: config.execution.monthlyIntervalDays * 24 * 60 * 60 * 1000,
      },
    ];
  }

  private async invokeJob(job: ScheduledJobDefinition): Promise<void> {
    if (!isDatabaseConfigured()) return;
    const p = (async () => {
      try {
        const result = await runScheduledCleanupJob({
          jobName: job.jobName,
          scope: job.scope,
          mode: 'execute',
          triggeredBy: 'scheduler',
          config: this.config,
        });
        this.lastRunByJob.set(job.jobName, {
          at: result.run.completedAt,
          status: result.run.status,
        });
      } catch (err) {
        this.lastRunByJob.set(job.jobName, {
          at: new Date().toISOString(),
          status: 'failed',
        });
        logWarn(`maintenance.scheduled_job_failed.${job.jobName}`, {
          message: err instanceof Error ? err.message : 'Scheduled job error',
        });
      } finally {
        const nextMs = Date.now() + job.intervalMs;
        this.nextRunMsByJob.set(job.jobName, nextMs);
        this.nextRunByJob.set(job.jobName, new Date(nextMs).toISOString());
      }
    })();

    this.inFlight.add(p);
    p.finally(() => this.inFlight.delete(p));
    await p;
  }

  start(): void {
    if (this.running) return;
    this.running = true;

    // Clamp native setInterval to <= 6h so 30d monthly cadences never overflow Node's 32-bit timer limit
    const maxTickMs = 6 * 60 * 60 * 1000;

    for (const job of this.jobs) {
      const firstNextMs = Date.now() + job.intervalMs;
      this.nextRunMsByJob.set(job.jobName, firstNextMs);
      this.nextRunByJob.set(job.jobName, new Date(firstNextMs).toISOString());
      if (job.runOnStartup) {
        void this.invokeJob(job);
      }
      const tickMs = Math.min(job.intervalMs, maxTickMs);
      const timer = setInterval(() => {
        const dueAtMs = this.nextRunMsByJob.get(job.jobName) ?? 0;
        if (Date.now() < dueAtMs) return;
        this.nextRunMsByJob.set(job.jobName, Date.now() + job.intervalMs);
        void this.invokeJob(job);
      }, tickMs);
      timer.unref();
      this.timers.set(job.jobName, timer);
    }
  }

  async stop(timeoutMs = 5000): Promise<void> {
    this.running = false;
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();

    if (this.inFlight.size === 0) return;
    await Promise.race([
      Promise.allSettled(Array.from(this.inFlight)),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  getScheduleState(recentRuns: AdminCleanupRunItem[] = []): AdminCleanupScheduleItem[] {
    const latestRunMap = new Map<string, AdminCleanupRunItem>();
    for (const run of recentRuns) {
      if (!latestRunMap.has(run.jobName)) {
        latestRunMap.set(run.jobName, run);
      }
    }

    const checkoutSchedule: AdminCleanupScheduleItem = {
      jobName: 'checkout_abandoned_hold_sweep',
      cadence: 'checkout_2m',
      scope: 'checkout',
      description: 'Releases abandoned 15-minute online checkout inventory reservations safely',
      intervalMs: this.config.checkout.sweepIntervalMinutes * 60 * 1000,
      enabled: isDatabaseConfigured(),
      lastRunAt: latestRunMap.get('checkout_abandoned_hold_sweep')?.completedAt ?? null,
      lastStatus: latestRunMap.get('checkout_abandoned_hold_sweep')?.status ?? null,
      nextRunAt: null,
    };

    return [
      checkoutSchedule,
      ...this.jobs.map((job) => {
        const mem = this.lastRunByJob.get(job.jobName);
        const dbRun = latestRunMap.get(job.jobName);
        return {
          jobName: job.jobName,
          cadence: job.cadence,
          scope: job.scope,
          description: job.description,
          intervalMs: job.intervalMs,
          enabled: this.running,
          lastRunAt: mem?.at ?? dbRun?.completedAt ?? null,
          lastStatus: (mem?.status ?? dbRun?.status ?? null) as AdminCleanupScheduleItem['lastStatus'],
          nextRunAt: this.nextRunByJob.get(job.jobName) ?? null,
        };
      }),
    ];
  }
}

let singletonScheduler: MaintenanceScheduler | null = null;

export function getMaintenanceScheduler(): MaintenanceScheduler {
  if (!singletonScheduler) {
    singletonScheduler = new MaintenanceScheduler();
  }
  return singletonScheduler;
}

export async function runSafeMaintenanceCleanup(): Promise<void> {
  if (!isDatabaseConfigured()) return;
  await runScheduledCleanupJob({
    jobName: 'hourly_auth_cleanup',
    scope: 'auth',
    mode: 'execute',
    triggeredBy: 'manual_safe',
  });
}

export async function buildAdminSystemHealthSnapshot(
  store: RetentionMaintenanceStore = createMongoRetentionMaintenanceStore()
): Promise<AdminSystemHealthSnapshot> {
  const config = getRetentionPolicyConfig();
  const [dbHealth, diskUsage, recentRuns, alerts, backups, snapshots] = await Promise.all([
    store.getDatabaseHealthMetrics(),
    getServerDiskUsage(),
    store.getRecentCleanupRuns(30),
    store.listAlerts(30),
    store.listBackupRecords(20),
    store.getRecentStorageSnapshots(14),
  ]);

  const schedules = getMaintenanceScheduler().getScheduleState(recentRuns);
  const lastExecuteRun = recentRuns.find((r) => r.mode === 'execute') ?? null;

  return {
    generatedAt: new Date().toISOString(),
    dbHealth,
    diskUsage,
    schedules,
    lastRun: lastExecuteRun,
    recentRuns,
    alerts,
    backups,
    storageSnapshots: snapshots,
    retentionPolicy: config,
    protectedCategories: PROTECTED_BUSINESS_DATA_CATEGORIES,
  };
}
