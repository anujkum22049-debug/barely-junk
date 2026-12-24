import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  HardDrive,
  Loader2,
  Play,
  RefreshCw,
  SearchCheck,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import {
  acknowledgeAdminSystemAlert,
  fetchAdminSystemHealth,
  previewAdminCleanup,
  recordAdminBackupCheckpoint,
  runAdminCleanup,
} from '../services/adminService';
import type {
  AdminCleanupRunItem,
  AdminSystemHealthSnapshot,
  BackupProvider,
  CleanupScopeOption,
} from '../types';

interface AdminSystemHealthTabProps {
  onReauthRequired: (err: unknown) => boolean;
  showToast: (message: string) => void;
}

const SCOPE_OPTIONS: Array<{ value: CleanupScopeOption; label: string; hint: string }> = [
  {
    value: 'all',
    label: 'Full Safe Maintenance (All Scopes)',
    hint: 'Auth tokens/sessions (>7d revoked), checkout expiry, logs/webhooks (>90d), temp files & referenced-safe media.',
  },
  {
    value: 'auth',
    label: 'Auth & Security Artifacts',
    hint: 'Expired/consumed OTPs, expired & >7d revoked sessions, expired rate limits & locks.',
  },
  {
    value: 'checkout',
    label: 'Abandoned Checkout Reservations',
    hint: 'Releases expired 15m online checkout inventory holds safely.',
  },
  {
    value: 'logs_webhooks',
    label: 'Logs, Webhooks & Run History',
    hint: 'Gzip/prune rotated logs and delete >90d non-pending webhook idempotency records.',
  },
  {
    value: 'temp_files',
    label: 'Temporary Uploads & Exports',
    hint: 'Prunes expired storage/tmp/* files beyond 24h–7d retention.',
  },
  {
    value: 'media_orphans',
    label: 'Orphaned Local Media Check',
    hint: 'Scans products and historical order snapshots before touching >48h unreferenced files.',
  },
];

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return 'N/A';
  if (bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

function formatIntervalLabel(ms: number): string {
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `Every ${mins}m`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `Every ${hrs}h`;
  const days = Math.round(hrs / 24);
  return `Every ${days}d`;
}

export const AdminSystemHealthTab: React.FC<AdminSystemHealthTabProps> = ({
  onReauthRequired,
  showToast,
}) => {
  const [snapshot, setSnapshot] = useState<AdminSystemHealthSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [selectedScope, setSelectedScope] = useState<CleanupScopeOption>('all');
  const [previewRun, setPreviewRun] = useState<AdminCleanupRunItem | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [executeBusy, setExecuteBusy] = useState(false);
  const [confirmExecute, setConfirmExecute] = useState(false);
  const [ackBusyId, setAckBusyId] = useState<string | null>(null);

  const [backupType, setBackupType] = useState<'daily' | 'weekly' | 'monthly' | 'pitr_checkpoint'>('daily');
  const [backupProvider, setBackupProvider] = useState<BackupProvider>('mongodb_atlas');
  const [backupStatus, setBackupStatus] = useState<'verified' | 'failed' | 'pending_setup'>('verified');
  const [backupSizeMb, setBackupSizeMb] = useState('0');
  const [backupLocationHint, setBackupLocationHint] = useState('');
  const [backupNotes, setBackupNotes] = useState('');
  const [backupBusy, setBackupBusy] = useState(false);

  const loadHealth = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const data = await fetchAdminSystemHealth(signal);
      setSnapshot(data);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Unable to load system health metrics.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadHealth(controller.signal);
    return () => controller.abort();
  }, [loadHealth]);

  const handlePreviewCleanup = async () => {
    if (previewBusy || executeBusy) return;
    setPreviewBusy(true);
    setConfirmExecute(false);
    try {
      const res = await previewAdminCleanup(selectedScope);
      setPreviewRun(res.preview);
      showToast('Dry-run preview completed. No data was modified.');
      await loadHealth();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Preview failed.');
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleExecuteCleanup = async () => {
    if (executeBusy || previewBusy) return;
    if (!confirmExecute) {
      setConfirmExecute(true);
      return;
    }
    setExecuteBusy(true);
    try {
      const res = await runAdminCleanup(selectedScope);
      setConfirmExecute(false);
      setPreviewRun(null);
      showToast(
        `Cleanup (${res.run.status}): scanned ${res.run.recordsScanned}, cleaned ${res.run.recordsDeleted}.`
      );
      await loadHealth();
    } catch (err) {
      if (onReauthRequired(err)) return;
      showToast(err instanceof Error ? err.message : 'Cleanup execution failed.');
    } finally {
      setExecuteBusy(false);
    }
  };

  const handleAcknowledgeAlert = async (alertId: string) => {
    setAckBusyId(alertId);
    try {
      await acknowledgeAdminSystemAlert(alertId);
      showToast('Alert acknowledged.');
      await loadHealth();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to acknowledge alert.');
    } finally {
      setAckBusyId(null);
    }
  };

  const handleRecordBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (backupBusy) return;
    const sizeBytes = Math.max(0, Math.round((Number(backupSizeMb) || 0) * 1024 * 1024));
    setBackupBusy(true);
    try {
      await recordAdminBackupCheckpoint({
        backupType,
        provider: backupProvider,
        status: backupStatus,
        encryptedAtRest: true,
        sizeBytes,
        locationHint: backupLocationHint.trim(),
        notes: backupNotes.trim(),
      });
      setBackupLocationHint('');
      setBackupNotes('');
      showToast('Backup checkpoint recorded.');
      await loadHealth();
    } catch (err) {
      if (onReauthRequired(err)) return;
      showToast(err instanceof Error ? err.message : 'Unable to save backup checkpoint.');
    } finally {
      setBackupBusy(false);
    }
  };

  if (loading && !snapshot) {
    return (
      <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-10 flex items-center justify-center gap-2 text-sm text-neutral-600 dark:text-[#B8C0C8]">
        <Loader2 className="w-4 h-4 animate-spin text-[#3a6b35] dark:text-[#8FE09F]" />
        <span>Loading system health & retention telemetry...</span>
      </div>
    );
  }

  if (error && !snapshot) {
    return (
      <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-red-200 dark:border-red-900/60 p-6 space-y-3">
        <p className="text-sm font-semibold text-red-700 dark:text-red-300">{error}</p>
        <button
          type="button"
          onClick={() => void loadHealth()}
          className="px-4 py-2 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] text-white text-xs font-semibold cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!snapshot) return null;

  const openAlerts = snapshot.alerts.filter((a) => a.status !== 'resolved');
  const totalDeadTuples = snapshot.dbHealth.tableStats.reduce(
    (sum, t) => sum + t.deadTuples,
    0
  );
  const latestBackup = snapshot.backups[0] ?? null;
  const selectedScopeMeta = SCOPE_OPTIONS.find((o) => o.value === selectedScope);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
            System Health, Data Retention & Maintenance
          </h2>
          <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
            Monitor MongoDB Atlas storage, automated cleanup cadences, backup verification, and protected business records.
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={() => void loadHealth()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F1ECE0] dark:hover:bg-[#31363D] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Top Health Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-[#9AA3AD]">
            <span className="font-semibold">MongoDB Atlas Storage</span>
            <Database className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
          </div>
          <p className="font-display text-xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
            {snapshot.dbHealth.connected
              ? formatBytes(snapshot.dbHealth.databaseSizeBytes)
              : 'Disconnected'}
          </p>
          <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
            {snapshot.dbHealth.growthDeltaBytes24h !== null
              ? `24h delta: ${snapshot.dbHealth.growthDeltaBytes24h >= 0 ? '+' : ''}${formatBytes(snapshot.dbHealth.growthDeltaBytes24h)}`
              : `Connections: ${snapshot.dbHealth.activeConnections} active / ${snapshot.dbHealth.idleConnections} idle`}
          </p>
        </div>

        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-[#9AA3AD]">
            <span className="font-semibold">Cluster Compaction &amp; Indexes</span>
            <Activity className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
          </div>
          <p className="font-display text-xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
            {snapshot.dbHealth.autovacuumEnabled ? 'Healthy' : 'Disabled'}
          </p>
          <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
            Collections indexed · Overhead tracked: {totalDeadTuples.toLocaleString('en-IN')}
          </p>
        </div>

        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-[#9AA3AD]">
            <span className="font-semibold">Server Disk Space</span>
            <HardDrive className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
          </div>
          <p className="font-display text-xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
            {snapshot.diskUsage.available
              ? `${snapshot.diskUsage.usedPercent}% used`
              : 'Unavailable'}
          </p>
          <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
            {snapshot.diskUsage.available
              ? `${formatBytes(snapshot.diskUsage.freeBytes)} free of ${formatBytes(snapshot.diskUsage.totalBytes)}`
              : 'Statfs unavailable on current runtime'}
          </p>
        </div>

        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-neutral-500 dark:text-[#9AA3AD]">
            <span className="font-semibold">Latest Cleanup & Alerts</span>
            {openAlerts.length > 0 ? (
              <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            ) : (
              <ShieldCheck className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
            )}
          </div>
          <p className="font-display text-xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
            {openAlerts.length === 0 ? 'All Healthy' : `${openAlerts.length} Open Alert(s)`}
          </p>
          <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] truncate">
            {snapshot.lastRun
              ? `Last run: ${snapshot.lastRun.status} (${formatDateTime(snapshot.lastRun.completedAt)})`
              : 'No automated run recorded yet'}
          </p>
        </div>
      </div>

      {/* System Alerts */}
      {openAlerts.length > 0 && (
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-amber-200 dark:border-amber-800/60 p-5 space-y-3">
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <h3 className="font-display text-sm font-bold">
              Active System & Threshold Alerts
            </h3>
          </div>
          <div className="space-y-2.5">
            {openAlerts.map((alert) => (
              <div
                key={alert.id}
                className={`rounded-xl border p-3.5 flex flex-wrap items-start justify-between gap-3 ${
                  alert.severity === 'critical'
                    ? 'bg-red-50/70 dark:bg-red-950/40 border-red-200 dark:border-red-900/60'
                    : 'bg-amber-50/70 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800/60'
                }`}
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                        alert.severity === 'critical'
                          ? 'bg-red-100 dark:bg-red-950/70 text-red-800 dark:text-red-300'
                          : 'bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200'
                      }`}
                    >
                      {alert.severity}
                    </span>
                    <span className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">{alert.title}</span>
                    <span className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
                      ({alert.status}) · {formatDateTime(alert.createdAt)}
                    </span>
                  </div>
                  <p className="text-xs text-neutral-700 dark:text-[#D5DCE2]">{alert.message}</p>
                </div>
                {alert.status === 'open' && (
                  <button
                    type="button"
                    disabled={ackBusyId === alert.id}
                    onClick={() => void handleAcknowledgeAlert(alert.id)}
                    className="px-3 py-1.5 rounded-lg border border-neutral-300 dark:border-[#424952] bg-white dark:bg-[#262A2F] hover:bg-neutral-50 dark:hover:bg-[#31363D] text-xs font-semibold text-neutral-800 dark:text-[#F4F6F4] cursor-pointer disabled:opacity-60"
                  >
                    {ackBusyId === alert.id ? 'Saving...' : 'Acknowledge'}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Manual Dry-Run Preview & Safe Execute Controls */}
      <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h3 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
              Manual Maintenance & Dry-Run Preview
            </h3>
            <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
              Always run a Dry-Run Preview first to inspect eligible expired records before executing cleanup. Business orders, payments, users, products, and &lt;365d audit logs are never touched.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-end">
          <div className="lg:col-span-2">
            <label
              htmlFor="cleanup-scope-select"
              className="block text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1"
            >
              Cleanup Scope
            </label>
            <select
              id="cleanup-scope-select"
              value={selectedScope}
              onChange={(e) => {
                setSelectedScope(e.target.value as CleanupScopeOption);
                setConfirmExecute(false);
                setPreviewRun(null);
              }}
              className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
            >
              {SCOPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            {selectedScopeMeta && (
              <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] mt-1">{selectedScopeMeta.hint}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={previewBusy || executeBusy}
              onClick={() => void handlePreviewCleanup()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F1ECE0] dark:hover:bg-[#31363D] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-60"
            >
              {previewBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <SearchCheck className="w-3.5 h-3.5" />
              )}
              <span>{previewBusy ? 'Scanning...' : 'Dry-Run Preview'}</span>
            </button>

            <button
              type="button"
              disabled={executeBusy || previewBusy}
              onClick={() => void handleExecuteCleanup()}
              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-white text-xs font-semibold cursor-pointer disabled:opacity-60 ${
                confirmExecute
                  ? 'bg-red-700 dark:bg-red-600 hover:bg-red-800'
                  : 'bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169]'
              }`}
            >
              {executeBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              <span>
                {executeBusy
                  ? 'Running...'
                  : confirmExecute
                    ? 'Confirm Safe Cleanup'
                    : 'Run Cleanup'}
              </span>
            </button>
          </div>
        </div>

        {previewRun && (
          <div className="rounded-xl border border-[#DCE8D8] dark:border-[#3A5A46] bg-[#F4F9F2] dark:bg-[#223228] p-4 space-y-2">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <span className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Dry-Run Preview Summary (No Data Deleted)
              </span>
              <span className="text-[11px] text-neutral-600 dark:text-[#B8C0C8]">
                Duration: {previewRun.durationMs}ms
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div>
                <span className="text-neutral-500 dark:text-[#9AA3AD] block text-[11px]">Scanned</span>
                <strong className="text-[#1D3F1E] dark:text-[#F4F6F4]">{previewRun.recordsScanned}</strong>
              </div>
              <div>
                <span className="text-neutral-500 dark:text-[#9AA3AD] block text-[11px]">Eligible to Clean</span>
                <strong className="text-[#3a6b35] dark:text-[#8FE09F]">{previewRun.recordsDeleted}</strong>
              </div>
              <div>
                <span className="text-neutral-500 dark:text-[#9AA3AD] block text-[11px]">Skipped / Protected</span>
                <strong className="text-neutral-700 dark:text-[#D5DCE2]">{previewRun.recordsSkipped}</strong>
              </div>
              <div>
                <span className="text-neutral-500 dark:text-[#9AA3AD] block text-[11px]">Est. Storage Freed</span>
                <strong className="text-[#1D3F1E] dark:text-[#F4F6F4]">
                  {formatBytes(previewRun.estimatedBytesReclaimed)}
                </strong>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Scheduled Maintenance Cadences */}
      <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 space-y-3">
        <div className="flex items-center gap-2">
          <Clock className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
          <h3 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
            Automated Cleanup Cadences
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-[#EAE5D9] dark:border-[#353A41] text-neutral-500 dark:text-[#9AA3AD]">
                <th className="py-2 pr-4 font-semibold">Job</th>
                <th className="py-2 pr-4 font-semibold">Cadence</th>
                <th className="py-2 pr-4 font-semibold">Status</th>
                <th className="py-2 pr-4 font-semibold">Last Run</th>
                <th className="py-2 font-semibold">Next Scheduled Run</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F3EFE6] dark:divide-[#353A41]">
              {snapshot.schedules.map((sch) => (
                <tr key={sch.jobName}>
                  <td className="py-2.5 pr-4">
                    <div className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">{sch.jobName}</div>
                    <div className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">{sch.description}</div>
                  </td>
                  <td className="py-2.5 pr-4 whitespace-nowrap text-neutral-700 dark:text-[#D5DCE2]">
                    {formatIntervalLabel(sch.intervalMs)}
                  </td>
                  <td className="py-2.5 pr-4 whitespace-nowrap">
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                        sch.enabled
                          ? 'bg-[#e8f0e6] dark:bg-[#253A2E] text-[#2c5228] dark:text-[#8FE09F]'
                          : 'bg-neutral-100 dark:bg-[#2B3036] text-neutral-600 dark:text-[#B8C0C8]'
                      }`}
                    >
                      {sch.enabled ? sch.lastStatus || 'Scheduled' : 'Idle'}
                    </span>
                  </td>
                  <td className="py-2.5 pr-4 whitespace-nowrap text-neutral-600 dark:text-[#B8C0C8]">
                    {formatDateTime(sch.lastRunAt)}
                  </td>
                  <td className="py-2.5 whitespace-nowrap text-neutral-600 dark:text-[#B8C0C8]">
                    {formatDateTime(sch.nextRunAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Retention Policies & Protected Categories */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 space-y-3">
          <h3 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
            Active Retention Policy Rules
          </h3>
          <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2.5 text-xs">
            <div className="border-b border-[#F3EFE6] dark:border-[#353A41] pb-2">
              <dt className="text-neutral-500 dark:text-[#9AA3AD]">Expired OTP Grace</dt>
              <dd className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {snapshot.retentionPolicy.auth.expiredOtpGraceMinutes} min
              </dd>
            </div>
            <div className="border-b border-[#F3EFE6] dark:border-[#353A41] pb-2">
              <dt className="text-neutral-500 dark:text-[#9AA3AD]">Consumed OTP Retention</dt>
              <dd className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {snapshot.retentionPolicy.auth.consumedOtpRetentionMinutes} min (protects 15m signup token)
              </dd>
            </div>
            <div className="border-b border-[#F3EFE6] dark:border-[#353A41] pb-2">
              <dt className="text-neutral-500 dark:text-[#9AA3AD]">Revoked Sessions</dt>
              <dd className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {snapshot.retentionPolicy.auth.revokedSessionRetentionDays} days
              </dd>
            </div>
            <div className="border-b border-[#F3EFE6] dark:border-[#353A41] pb-2">
              <dt className="text-neutral-500 dark:text-[#9AA3AD]">Webhook Idempotency Logs</dt>
              <dd className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {snapshot.retentionPolicy.logs.webhookLogRetentionDays} days
              </dd>
            </div>
            <div className="border-b border-[#F3EFE6] dark:border-[#353A41] pb-2">
              <dt className="text-neutral-500 dark:text-[#9AA3AD]">Debug / App Logs</dt>
              <dd className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {snapshot.retentionPolicy.logs.debugLogRetentionDays}d /{' '}
                {snapshot.retentionPolicy.logs.appLogRetentionDays}d (gzip after{' '}
                {snapshot.retentionPolicy.logs.compressRotatedLogsAfterDays}d)
              </dd>
            </div>
            <div className="border-b border-[#F3EFE6] dark:border-[#353A41] pb-2">
              <dt className="text-neutral-500 dark:text-[#9AA3AD]">Admin Audit Logs</dt>
              <dd className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Min {snapshot.retentionPolicy.logs.adminAuditLogMinRetentionDays} days (Immutable)
              </dd>
            </div>
            <div className="border-b border-[#F3EFE6] dark:border-[#353A41] pb-2">
              <dt className="text-neutral-500 dark:text-[#9AA3AD]">Temp Uploads / Failed Jobs</dt>
              <dd className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {snapshot.retentionPolicy.filesAndMedia.tempUploadRetentionHours}h /{' '}
                {snapshot.retentionPolicy.filesAndMedia.failedJobFileRetentionDays}d
              </dd>
            </div>
            <div className="border-b border-[#F3EFE6] dark:border-[#353A41] pb-2">
              <dt className="text-neutral-500 dark:text-[#9AA3AD]">Batch Size / Safety Cap</dt>
              <dd className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {snapshot.retentionPolicy.execution.batchSize} / max{' '}
                {snapshot.retentionPolicy.execution.maxDeletionsPerRun} per run
              </dd>
            </div>
          </dl>
        </div>

        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
            <h3 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
              Protected Business Data (Never Auto-Deleted)
            </h3>
          </div>
          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {snapshot.protectedCategories.map((cat) => (
              <div
                key={cat.tableOrAsset}
                className="rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] p-2.5 text-xs"
              >
                <div className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">{cat.tableOrAsset}</div>
                <div className="text-[11px] text-neutral-600 dark:text-[#B8C0C8]">{cat.policy}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Backup Verification & Retention */}
      <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
              Backup Verification & Retention Policy
            </h3>
            <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
              Policy: {snapshot.retentionPolicy.backups.dailyRetentionDays}d daily,{' '}
              {snapshot.retentionPolicy.backups.weeklyRetentionWeeks}w weekly,{' '}
              {snapshot.retentionPolicy.backups.monthlyRetentionMonths}m monthly, and min{' '}
              {snapshot.retentionPolicy.backups.pitrMinDays}d PITR encrypted at rest.
            </p>
          </div>
          {latestBackup && (
            <span
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold ${
                latestBackup.status === 'verified'
                  ? 'bg-[#e8f0e6] dark:bg-[#253A2E] text-[#2c5228] dark:text-[#8FE09F]'
                  : latestBackup.status === 'failed'
                    ? 'bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300'
                    : 'bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-300'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                Latest: {latestBackup.provider} ({latestBackup.status})
              </span>
            </span>
          )}
        </div>

        <form onSubmit={handleRecordBackup} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div>
            <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
              Backup Type
            </label>
            <select
              value={backupType}
              onChange={(e) =>
                setBackupType(e.target.value as 'daily' | 'weekly' | 'monthly' | 'pitr_checkpoint')
              }
              className="w-full px-2.5 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl"
            >
              <option value="daily">Daily (7d+)</option>
              <option value="weekly">Weekly (4w)</option>
              <option value="monthly">Monthly (3m)</option>
              <option value="pitr_checkpoint">PITR Checkpoint</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
              Provider
            </label>
            <select
              value={backupProvider}
              onChange={(e) =>
                setBackupProvider(e.target.value as BackupProvider)
              }
              className="w-full px-2.5 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl"
            >
              <option value="mongodb_atlas">MongoDB Atlas</option>
              <option value="mongodump">Encrypted mongodump</option>
              <option value="manual_checkpoint">Manual Checkpoint</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
              Status
            </label>
            <select
              value={backupStatus}
              onChange={(e) =>
                setBackupStatus(e.target.value as 'verified' | 'failed' | 'pending_setup')
              }
              className="w-full px-2.5 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl"
            >
              <option value="verified">Verified</option>
              <option value="pending_setup">Pending Setup</option>
              <option value="failed">Failed</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
              Size (MB)
            </label>
            <input
              type="number"
              min="0"
              step="1"
              value={backupSizeMb}
              onChange={(e) => setBackupSizeMb(e.target.value)}
              className="w-full px-2.5 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl"
            />
          </div>
          <div>
            <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
              Snapshot / Location Hint
            </label>
            <input
              type="text"
              maxLength={200}
              placeholder="e.g. atlas:barely-junk-prod-daily"
              value={backupLocationHint}
              onChange={(e) => setBackupLocationHint(e.target.value)}
              className="w-full px-2.5 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl"
            />
          </div>
          <div>
            <button
              type="submit"
              disabled={backupBusy}
              className="w-full py-2 px-3 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
            >
              {backupBusy ? 'Saving...' : 'Log Checkpoint'}
            </button>
          </div>
          <div className="sm:col-span-2 lg:col-span-6">
            <input
              type="text"
              maxLength={400}
              placeholder="Verification notes (optional, e.g. restore drill verified)"
              value={backupNotes}
              onChange={(e) => setBackupNotes(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl"
            />
          </div>
        </form>

        {snapshot.backups.length > 0 && (
          <div className="overflow-x-auto pt-1">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#EAE5D9] dark:border-[#353A41] text-neutral-500 dark:text-[#9AA3AD]">
                  <th className="py-2 pr-3 font-semibold">Type</th>
                  <th className="py-2 pr-3 font-semibold">Provider</th>
                  <th className="py-2 pr-3 font-semibold">Status</th>
                  <th className="py-2 pr-3 font-semibold">Size</th>
                  <th className="py-2 pr-3 font-semibold">Protected Until</th>
                  <th className="py-2 font-semibold">Location / Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F3EFE6] dark:divide-[#353A41]">
                {snapshot.backups.slice(0, 8).map((b) => (
                  <tr key={b.id}>
                    <td className="py-2 pr-3 font-medium text-[#1D3F1E] dark:text-[#F4F6F4]">{b.backupType}</td>
                    <td className="py-2 pr-3 text-neutral-700 dark:text-[#D5DCE2]">{b.provider}</td>
                    <td className="py-2 pr-3">{b.status}</td>
                    <td className="py-2 pr-3">{formatBytes(b.sizeBytes)}</td>
                    <td className="py-2 pr-3">{formatDateTime(b.retentionUntil)}</td>
                    <td className="py-2 text-neutral-600 dark:text-[#B8C0C8] truncate max-w-xs">
                      {[b.locationHint, b.notes].filter(Boolean).join(' — ') || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* MongoDB Atlas Collection Stats & Temp Document Counts */}
      <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 space-y-4">
        <h3 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
          Temporary Document Counts &amp; MongoDB Atlas Collection Stats
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {Object.entries(snapshot.dbHealth.temporaryRowCounts).map(([table, count]) => (
            <div
              key={table}
              className="rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] p-3 text-xs"
            >
              <span className="text-neutral-500 dark:text-[#9AA3AD] block text-[11px] truncate">{table}</span>
              <strong className="text-base font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {count.toLocaleString('en-IN')}
              </strong>
            </div>
          ))}
        </div>

        {snapshot.dbHealth.tableStats.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#EAE5D9] dark:border-[#353A41] text-neutral-500 dark:text-[#9AA3AD]">
                  <th className="py-2 pr-4 font-semibold">Collection</th>
                  <th className="py-2 pr-4 font-semibold">Documents</th>
                  <th className="py-2 pr-4 font-semibold">Index / Overhead</th>
                  <th className="py-2 pr-4 font-semibold">Total Size</th>
                  <th className="py-2 font-semibold">Last Maintenance</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F3EFE6] dark:divide-[#353A41]">
                {snapshot.dbHealth.tableStats.map((t) => (
                  <tr key={t.tableName}>
                    <td className="py-2 pr-4 font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">{t.tableName}</td>
                    <td className="py-2 pr-4 tabular-nums">{t.liveTuples.toLocaleString('en-IN')}</td>
                    <td className="py-2 pr-4 tabular-nums">{t.deadTuples.toLocaleString('en-IN')}</td>
                    <td className="py-2 pr-4 tabular-nums">{formatBytes(t.totalBytes)}</td>
                    <td className="py-2 text-neutral-600 dark:text-[#B8C0C8]">{formatDateTime(t.lastAutovacuum)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Recent Cleanup Runs Audit History */}
      <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 space-y-3">
        <h3 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
          Recent Cleanup & Dry-Run Audit History
        </h3>
        {snapshot.recentRuns.length === 0 ? (
          <p className="text-xs text-neutral-500 dark:text-[#9AA3AD]">No cleanup runs logged yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#EAE5D9] dark:border-[#353A41] text-neutral-500 dark:text-[#9AA3AD]">
                  <th className="py-2 pr-3 font-semibold">Job</th>
                  <th className="py-2 pr-3 font-semibold">Mode</th>
                  <th className="py-2 pr-3 font-semibold">Status</th>
                  <th className="py-2 pr-3 font-semibold">Scanned / Deleted / Skipped</th>
                  <th className="py-2 pr-3 font-semibold">Reclaimed</th>
                  <th className="py-2 pr-3 font-semibold">Duration</th>
                  <th className="py-2 pr-3 font-semibold">Triggered By</th>
                  <th className="py-2 font-semibold">Completed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F3EFE6] dark:divide-[#353A41]">
                {snapshot.recentRuns.map((run) => (
                  <tr key={run.id}>
                    <td className="py-2 pr-3 font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">{run.jobName}</td>
                    <td className="py-2 pr-3">{run.mode}</td>
                    <td className="py-2 pr-3">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                          run.status === 'success'
                            ? 'bg-[#e8f0e6] dark:bg-[#253A2E] text-[#2c5228] dark:text-[#8FE09F]'
                            : run.status === 'failed'
                              ? 'bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300'
                              : 'bg-amber-50 dark:bg-amber-950/45 text-amber-800 dark:text-amber-300'
                        }`}
                      >
                        {run.status}
                      </span>
                    </td>
                    <td className="py-2 pr-3 tabular-nums">
                      {run.recordsScanned} / {run.recordsDeleted} / {run.recordsSkipped}
                      {run.recordsFailed > 0 ? ` (${run.recordsFailed} failed)` : ''}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">
                      {formatBytes(run.estimatedBytesReclaimed)}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">{run.durationMs}ms</td>
                    <td className="py-2 pr-3 text-neutral-600 dark:text-[#B8C0C8]">{run.triggeredBy}</td>
                    <td className="py-2 text-neutral-600 dark:text-[#B8C0C8]">{formatDateTime(run.completedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
