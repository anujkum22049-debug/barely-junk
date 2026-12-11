import { getPositiveIntEnv } from './config.ts';

export type CleanupScheduleCadence =
  | 'checkout_2m'
  | 'hourly'
  | 'six_hourly'
  | 'daily'
  | 'weekly'
  | 'monthly';

export type CleanupScope =
  | 'all'
  | 'auth'
  | 'checkout'
  | 'logs_webhooks'
  | 'temp_files'
  | 'media_orphans';

export interface RetentionPolicyConfig {
  auth: {
    expiredOtpGraceMinutes: number;
    consumedOtpRetentionMinutes: number;
    registrationTokenMaxAgeMinutes: number;
    expiredSessionGraceMinutes: number;
    revokedSessionRetentionDays: number;
    expiredRateLimitGraceMinutes: number;
    expiredOperationLockGraceMinutes: number;
  };
  checkout: {
    abandonedReservationDefaultMinutes: number;
    sweepIntervalMinutes: number;
  };
  logs: {
    debugLogRetentionDays: number;
    appLogRetentionDays: number;
    apiErrorLogRetentionDays: number;
    failedOtpSecurityEventRetentionDays: number;
    securityEventRetentionDays: number;
    webhookLogRetentionDays: number;
    adminAuditLogMinRetentionDays: number;
    cleanupRunHistoryRetentionDays: number;
    compressRotatedLogsAfterDays: number;
  };
  filesAndMedia: {
    tempUploadRetentionHours: number;
    failedUploadRetentionHours: number;
    tempExportRetentionHours: number;
    failedJobFileRetentionDays: number;
    orphanedMediaGraceHours: number;
  };
  backups: {
    dailyRetentionDays: number;
    weeklyRetentionWeeks: number;
    monthlyRetentionMonths: number;
    pitrMinDays: number;
  };
  deploymentAndThresholds: {
    keepRollbackReleases: number;
    dbSizeWarnMb: number;
    dbSizeCriticalMb: number;
    diskUsageWarnPercent: number;
    diskUsageCriticalPercent: number;
    maxTempAuthRowsWarning: number;
  };
  execution: {
    batchSize: number;
    maxDeletionsPerRun: number;
    maxRetries: number;
    retryBaseDelayMs: number;
    lockTtlMs: number;
    hourlyIntervalMinutes: number;
    sixHourIntervalMinutes: number;
    dailyIntervalHours: number;
    weeklyIntervalDays: number;
    monthlyIntervalDays: number;
  };
}

export interface ProtectedDataCategory {
  tableOrAsset: string;
  description: string;
  policy: string;
}

export const PROTECTED_BUSINESS_DATA_CATEGORIES: ProtectedDataCategory[] = [
  {
    tableOrAsset: 'users',
    description: 'Customer & administrator accounts',
    policy: 'Never auto-deleted; only user-requested anonymization (preserving financial linkage).',
  },
  {
    tableOrAsset: 'orders & order_items',
    description: 'Placed orders, tax/GST snapshots, line items & shipping history',
    policy: 'Permanently preserved for customer history, accounting, and tax compliance.',
  },
  {
    tableOrAsset: 'payments & refunds',
    description: 'Cashfree & historical payment records, gateway states & refund audit balances',
    policy: 'Never auto-deleted; required for financial reconciliation and dispute defense.',
  },
  {
    tableOrAsset: 'products & product_variants',
    description: 'Active catalog items, variants, pricing & stock counts',
    policy: 'Never auto-deleted by maintenance jobs.',
  },
  {
    tableOrAsset: 'product_images (referenced)',
    description: 'Product imagery used by any catalog product or historical order snapshot',
    policy: 'Protected via DB reference scan before any orphaned-media cleanup.',
  },
  {
    tableOrAsset: 'admin_audit_logs',
    description: 'Immutable administrative action trail',
    policy: 'Protected for at least 365 days and never removed by automated jobs.',
  },
  {
    tableOrAsset: 'backups (within retention)',
    description: 'Daily (7d), Weekly (4w), Monthly (3m) & MongoDB Atlas PITR snapshots',
    policy: 'Protected against deletion inside active retention windows.',
  },
  {
    tableOrAsset: 'active auth & active reservations',
    description: 'Unexpired OTPs, active sessions, active rate limits & pending payment holds',
    policy: 'Explicitly excluded by timestamp and payment-state guards.',
  },
];

export function getRetentionPolicyConfig(): RetentionPolicyConfig {
  return {
    auth: {
      expiredOtpGraceMinutes: getPositiveIntEnv('CLEANUP_OTP_EXPIRED_GRACE_MINUTES', 60, 5, 1440),
      consumedOtpRetentionMinutes: getPositiveIntEnv('CLEANUP_CONSUMED_OTP_MINUTES', 20, 15, 1440),
      registrationTokenMaxAgeMinutes: 15,
      expiredSessionGraceMinutes: getPositiveIntEnv('CLEANUP_EXPIRED_SESSION_GRACE_MINUTES', 60, 5, 1440),
      revokedSessionRetentionDays: getPositiveIntEnv('CLEANUP_REVOKED_SESSION_DAYS', 7, 1, 90),
      expiredRateLimitGraceMinutes: getPositiveIntEnv('CLEANUP_RATE_LIMIT_GRACE_MINUTES', 60, 5, 1440),
      expiredOperationLockGraceMinutes: getPositiveIntEnv('CLEANUP_LOCK_GRACE_MINUTES', 15, 1, 1440),
    },
    checkout: {
      abandonedReservationDefaultMinutes: 15,
      sweepIntervalMinutes: getPositiveIntEnv('CHECKOUT_SWEEP_INTERVAL_MINUTES', 2, 1, 30),
    },
    logs: {
      debugLogRetentionDays: getPositiveIntEnv('RETENTION_DEBUG_LOG_DAYS', 7, 1, 90),
      appLogRetentionDays: getPositiveIntEnv('RETENTION_APP_LOG_DAYS', 30, 7, 365),
      apiErrorLogRetentionDays: getPositiveIntEnv('RETENTION_API_ERROR_LOG_DAYS', 30, 7, 365),
      failedOtpSecurityEventRetentionDays: getPositiveIntEnv('RETENTION_FAILED_OTP_EVENT_DAYS', 90, 30, 365),
      securityEventRetentionDays: getPositiveIntEnv('RETENTION_SECURITY_EVENT_DAYS', 90, 30, 365),
      webhookLogRetentionDays: getPositiveIntEnv('RETENTION_WEBHOOK_EVENT_DAYS', 90, 30, 365),
      adminAuditLogMinRetentionDays: getPositiveIntEnv('RETENTION_ADMIN_AUDIT_MIN_DAYS', 365, 365, 3650),
      cleanupRunHistoryRetentionDays: getPositiveIntEnv('RETENTION_CLEANUP_HISTORY_DAYS', 90, 30, 365),
      compressRotatedLogsAfterDays: getPositiveIntEnv('LOG_COMPRESS_AFTER_DAYS', 1, 1, 30),
    },
    filesAndMedia: {
      tempUploadRetentionHours: getPositiveIntEnv('RETENTION_TEMP_UPLOAD_HOURS', 24, 1, 168),
      failedUploadRetentionHours: getPositiveIntEnv('RETENTION_FAILED_UPLOAD_HOURS', 24, 1, 168),
      tempExportRetentionHours: getPositiveIntEnv('RETENTION_TEMP_EXPORT_HOURS', 24, 1, 168),
      failedJobFileRetentionDays: getPositiveIntEnv('RETENTION_FAILED_JOB_FILE_DAYS', 7, 1, 90),
      orphanedMediaGraceHours: getPositiveIntEnv('RETENTION_ORPHANED_MEDIA_GRACE_HOURS', 48, 24, 720),
    },
    backups: {
      dailyRetentionDays: getPositiveIntEnv('BACKUP_DAILY_RETENTION_DAYS', 7, 7, 90),
      weeklyRetentionWeeks: getPositiveIntEnv('BACKUP_WEEKLY_RETENTION_WEEKS', 4, 1, 52),
      monthlyRetentionMonths: getPositiveIntEnv('BACKUP_MONTHLY_RETENTION_MONTHS', 3, 1, 36),
      pitrMinDays: getPositiveIntEnv('BACKUP_PITR_MIN_DAYS', 7, 1, 35),
    },
    deploymentAndThresholds: {
      keepRollbackReleases: getPositiveIntEnv('DEPLOY_KEEP_RELEASES', 3, 2, 10),
      dbSizeWarnMb: getPositiveIntEnv('DB_SIZE_WARN_MB', 400, 50, 50000),
      dbSizeCriticalMb: getPositiveIntEnv('DB_SIZE_CRITICAL_MB', 475, 100, 100000),
      diskUsageWarnPercent: getPositiveIntEnv('DISK_USAGE_WARN_PERCENT', 80, 50, 95),
      diskUsageCriticalPercent: getPositiveIntEnv('DISK_USAGE_CRITICAL_PERCENT', 90, 60, 99),
      maxTempAuthRowsWarning: getPositiveIntEnv('TEMP_DATA_GROWTH_WARN_ROWS', 10000, 500, 1000000),
    },
    execution: {
      batchSize: getPositiveIntEnv('CLEANUP_BATCH_SIZE', 200, 25, 1000),
      maxDeletionsPerRun: getPositiveIntEnv('CLEANUP_MAX_DELETE_PER_RUN', 2000, 100, 20000),
      maxRetries: getPositiveIntEnv('CLEANUP_MAX_RETRIES', 2, 0, 5),
      retryBaseDelayMs: getPositiveIntEnv('CLEANUP_RETRY_BASE_MS', 500, 50, 10000),
      lockTtlMs: getPositiveIntEnv('CLEANUP_LOCK_TTL_MS', 5 * 60 * 1000, 30_000, 30 * 60 * 1000),
      hourlyIntervalMinutes: getPositiveIntEnv('CLEANUP_HOURLY_INTERVAL_MINUTES', 60, 15, 240),
      sixHourIntervalMinutes: getPositiveIntEnv('CLEANUP_SIX_HOUR_INTERVAL_MINUTES', 360, 60, 720),
      dailyIntervalHours: getPositiveIntEnv('CLEANUP_DAILY_INTERVAL_HOURS', 24, 6, 48),
      weeklyIntervalDays: getPositiveIntEnv('CLEANUP_WEEKLY_INTERVAL_DAYS', 7, 1, 14),
      monthlyIntervalDays: getPositiveIntEnv('CLEANUP_MONTHLY_INTERVAL_DAYS', 30, 7, 60),
    },
  };
}
