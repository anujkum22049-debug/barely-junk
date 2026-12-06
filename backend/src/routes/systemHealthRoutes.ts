import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import {
  createMongoOperationLockStore,
  type OperationLockStore,
} from '../services/dbRateLimitAndLocks.ts';
import {
  buildAdminSystemHealthSnapshot,
  createMongoRetentionMaintenanceStore,
  evaluateSystemAlerts,
  type RetentionMaintenanceStore,
  runScheduledCleanupJob,
} from '../services/maintenance.ts';
import { type AuthRequest, requireRecentAdminAuth } from '../middleware/auth.ts';
import { getRetentionPolicyConfig } from '../services/retentionConfig.ts';
import { getServerDiskUsage } from '../services/storageCleanup.ts';

const cleanupScopeSchema = z.enum([
  'all',
  'auth',
  'checkout',
  'logs_webhooks',
  'temp_files',
  'media_orphans',
]);

const previewCleanupSchema = z.object({
  scope: cleanupScopeSchema.default('all'),
});

const executeCleanupSchema = z.object({
  scope: cleanupScopeSchema,
  confirm: z.literal(true, {
    message: 'Explicit confirmation is required before running cleanup.',
  }),
});

const createBackupRecordSchema = z.object({
  backupType: z.enum(['daily', 'weekly', 'monthly', 'pitr_checkpoint']),
  provider: z.enum(['mongodb_atlas', 'mongodump', 'manual_checkpoint']),
  status: z.enum(['verified', 'failed', 'pending_setup']),
  encryptedAtRest: z.boolean().default(true),
  sizeBytes: z.number().int().min(0).max(10_000_000_000_000).default(0),
  retentionDays: z.number().int().min(1).max(3650).optional(),
  locationHint: z.string().trim().max(240).default(''),
  notes: z.string().trim().max(500).default(''),
});

export interface CreateSystemHealthRouterDeps {
  store?: RetentionMaintenanceStore;
  lockStore?: OperationLockStore;
  recentAdminMiddleware?: RequestHandler;
  workspaceRoot?: string;
  recordAudit?: (
    req: AuthRequest,
    action: string,
    targetType: string,
    targetId: string,
    details: Record<string, unknown>,
    createdAt: string
  ) => Promise<void>;
}

export function createSystemHealthRouter(
  deps: CreateSystemHealthRouterDeps = {}
): Router {
  const router = Router();
  const store = deps.store ?? createMongoRetentionMaintenanceStore();
  const lockStore = deps.lockStore ?? createMongoOperationLockStore();
  const recentAdminMw = deps.recentAdminMiddleware ?? requireRecentAdminAuth;

  router.get('/', async (_req, res, next) => {
    try {
      const snapshot = await buildAdminSystemHealthSnapshot(store);
      res.json(snapshot);
    } catch (err) {
      next(err);
    }
  });

  router.post('/preview', async (req: AuthRequest, res, next) => {
    try {
      const parsed = previewCleanupSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid preview scope.',
        });
        return;
      }

      const result = await runScheduledCleanupJob({
        jobName: 'admin_manual_preview',
        scope: parsed.data.scope,
        mode: 'dry-run',
        triggeredBy: req.auth?.user.email || 'admin',
        store,
        lockStore,
        workspaceRoot: deps.workspaceRoot,
      });

      res.json({
        preview: result.run,
        storageSummary: result.storageSummary,
        stepResults: result.stepResults,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/run', recentAdminMw, async (req: AuthRequest, res, next) => {
    try {
      const parsed = executeCleanupSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Confirmation is required.',
        });
        return;
      }

      const result = await runScheduledCleanupJob({
        jobName: 'admin_manual_cleanup',
        scope: parsed.data.scope,
        mode: 'execute',
        triggeredBy: req.auth?.user.email || 'admin',
        store,
        lockStore,
        workspaceRoot: deps.workspaceRoot,
      });

      if (deps.recordAudit) {
        await deps.recordAudit(
          req,
          'system.cleanup_executed',
          'system_health',
          result.run.id,
          {
            scope: parsed.data.scope,
            status: result.run.status,
            recordsScanned: result.run.recordsScanned,
            recordsDeleted: result.run.recordsDeleted,
            recordsFailed: result.run.recordsFailed,
          },
          result.run.completedAt
        );
      }

      res.json({
        run: result.run,
        storageSummary: result.storageSummary,
        stepResults: result.stepResults,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/alerts/:id/acknowledge', async (req: AuthRequest, res, next) => {
    try {
      const alertId = String(req.params.id || '').trim();
      if (!alertId) {
        res.status(400).json({ code: 'INVALID_ALERT_ID', message: 'Alert ID is required.' });
        return;
      }

      const updated = await store.acknowledgeAlert(alertId);
      if (!updated) {
        res.status(404).json({
          code: 'ALERT_NOT_FOUND',
          message: 'Open alert not found or already resolved.',
        });
        return;
      }

      if (deps.recordAudit) {
        await deps.recordAudit(
          req,
          'system.alert_acknowledged',
          'system_alert',
          updated.id,
          { alertType: updated.alertType, severity: updated.severity },
          new Date().toISOString()
        );
      }

      res.json({ alert: updated });
    } catch (err) {
      next(err);
    }
  });

  router.post('/backups', recentAdminMw, async (req: AuthRequest, res, next) => {
    try {
      const parsed = createBackupRecordSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Invalid backup checkpoint payload.',
        });
        return;
      }

      const config = getRetentionPolicyConfig();
      const d = parsed.data;
      const defaultDaysByType: Record<typeof d.backupType, number> = {
        daily: config.backups.dailyRetentionDays,
        weekly: config.backups.weeklyRetentionWeeks * 7,
        monthly: config.backups.monthlyRetentionMonths * 30,
        pitr_checkpoint: config.backups.pitrMinDays,
      };
      const effectiveDays = Math.max(defaultDaysByType[d.backupType], d.retentionDays ?? 0);
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const retentionUntil = new Date(nowMs + effectiveDays * 24 * 60 * 60 * 1000).toISOString();

      const record = await store.recordBackupRecord({
        backupType: d.backupType,
        provider: d.provider,
        status: d.status,
        encryptedAtRest: d.encryptedAtRest,
        sizeBytes: d.sizeBytes,
        retentionUntil,
        locationHint: d.locationHint,
        notes: d.notes,
        nowIso,
      });

      const [dbHealth, diskUsage, recentRuns, backups] = await Promise.all([
        store.getDatabaseHealthMetrics(),
        getServerDiskUsage(deps.workspaceRoot),
        store.getRecentCleanupRuns(25),
        store.listBackupRecords(20),
      ]);
      await evaluateSystemAlerts({
        store,
        config,
        nowMs,
        recentRuns,
        dbHealth,
        diskUsage,
        backups,
      });

      if (deps.recordAudit) {
        await deps.recordAudit(
          req,
          'system.backup_recorded',
          'backup_record',
          record.id,
          {
            backupType: record.backupType,
            provider: record.provider,
            status: record.status,
            retentionUntil: record.retentionUntil,
          },
          nowIso
        );
      }

      res.status(201).json({ backup: record });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
