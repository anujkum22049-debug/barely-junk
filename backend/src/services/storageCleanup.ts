import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { getRetentionPolicyConfig, type RetentionPolicyConfig } from './retentionConfig.ts';

const gzipAsync = promisify(zlib.gzip);

const FORBIDDEN_TOP_LEVEL_SEGMENTS = new Set([
  'src',
  'backend',
  'frontend',
  'shared',
  'deploy',
  'dist',
  'dist-server',
  'dev-dist',
  'node_modules',
  'public',
  '.git',
  '.aistudio',
]);

export interface DiskUsageSummary {
  available: boolean;
  mountPath: string;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPercent: number;
}

export interface FileCleanupItemResult {
  category:
    | 'temp_uploads'
    | 'failed_uploads'
    | 'temp_exports'
    | 'failed_job_files'
    | 'rotated_logs'
    | 'orphaned_media'
    | 'backup_files'
    | 'old_releases';
  relativePath: string;
  action: 'would_delete' | 'deleted' | 'would_compress' | 'compressed' | 'skipped' | 'failed';
  reason: string;
  sizeBytes: number;
}

export interface StorageCleanupSummary {
  mode: 'dry-run' | 'execute';
  scanned: number;
  deleted: number;
  compressed: number;
  skipped: number;
  failed: number;
  estimatedBytesReclaimed: number;
  items: FileCleanupItemResult[];
}

export interface BackupFileMetadata {
  relativePath: string;
  retentionUntilMs?: number;
  backupType?: 'daily' | 'weekly' | 'monthly';
}

export function isStrictlyWithinRoot(baseDir: string, candidatePath: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  if (resolvedCandidate === resolvedBase) return false;
  if (!resolvedCandidate.startsWith(resolvedBase + path.sep)) return false;

  const rel = path.relative(resolvedBase, resolvedCandidate);
  const segments = rel.split(path.sep).filter(Boolean);
  if (segments.length === 0) return false;
  if (segments[0].startsWith('.env') || segments[0].startsWith('package')) return false;
  if (FORBIDDEN_TOP_LEVEL_SEGMENTS.has(segments[0])) return false;

  return true;
}

export async function getServerDiskUsage(
  targetPath: string = process.cwd()
): Promise<DiskUsageSummary> {
  try {
    const resolved = path.resolve(targetPath);
    const stats = await fs.statfs(resolved);
    const blockSize = Number(stats.bsize || 0);
    const totalBlocks = Number(stats.blocks || 0);
    const availBlocks = Number(stats.bavail ?? stats.bfree ?? 0);
    const totalBytes = Math.max(0, blockSize * totalBlocks);
    const freeBytes = Math.max(0, blockSize * availBlocks);
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const usedPercent =
      totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;

    return {
      available: totalBytes > 0,
      mountPath: resolved,
      totalBytes,
      freeBytes,
      usedBytes,
      usedPercent,
    };
  } catch {
    return {
      available: false,
      mountPath: path.resolve(targetPath),
      totalBytes: 0,
      freeBytes: 0,
      usedBytes: 0,
      usedPercent: 0,
    };
  }
}

export function normalizeMediaReferenceKey(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      return parsed.pathname.replace(/^\/+/, '');
    } catch {
      return trimmed;
    }
  }
  return trimmed.replace(/^\/+/, '');
}

export function isMediaPathReferenced(
  relativeFilePath: string,
  protectedRefs: Set<string>
): boolean {
  const normalizedRel = normalizeMediaReferenceKey(relativeFilePath).replace(/\\/g, '/');
  if (!normalizedRel) return true;
  const baseName = path.posix.basename(normalizedRel);

  for (const ref of protectedRefs) {
    const cleanRef = normalizeMediaReferenceKey(ref).replace(/\\/g, '/');
    if (!cleanRef) continue;
    if (
      cleanRef === normalizedRel ||
      cleanRef === baseName ||
      cleanRef.endsWith(`/${normalizedRel}`) ||
      cleanRef.endsWith(`/${baseName}`)
    ) {
      return true;
    }
  }
  return false;
}

async function listSubtreeFiles(
  rootBoundary: string,
  dirPath: string
): Promise<Array<{ fullPath: string; relativePath: string; sizeBytes: number; mtimeMs: number }>> {
  const resolvedDir = path.resolve(dirPath);
  if (
    resolvedDir !== path.resolve(rootBoundary) &&
    !resolvedDir.startsWith(path.resolve(rootBoundary) + path.sep)
  ) {
    return [];
  }

  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(resolvedDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: Array<{
    fullPath: string;
    relativePath: string;
    sizeBytes: number;
    mtimeMs: number;
  }> = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const candidate = path.join(resolvedDir, entry.name);
    if (!isStrictlyWithinRoot(rootBoundary, candidate)) continue;

    let stat: import('node:fs').Stats;
    try {
      stat = await fs.lstat(candidate);
    } catch {
      continue;
    }

    if (stat.isSymbolicLink()) continue;

    if (stat.isDirectory()) {
      const nested = await listSubtreeFiles(rootBoundary, candidate);
      results.push(...nested);
    } else if (stat.isFile()) {
      results.push({
        fullPath: candidate,
        relativePath: path.relative(rootBoundary, candidate).replace(/\\/g, '/'),
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    }
  }

  return results;
}

function resolveLogCategoryRetentionDays(
  fileName: string,
  config: RetentionPolicyConfig
): number {
  const lower = fileName.toLowerCase();
  if (lower.includes('debug')) return config.logs.debugLogRetentionDays;
  if (lower.includes('security') || lower.includes('otp')) {
    return config.logs.securityEventRetentionDays;
  }
  if (lower.includes('error')) return config.logs.apiErrorLogRetentionDays;
  return config.logs.appLogRetentionDays;
}

async function compressLogFileSafely(fullPath: string): Promise<number> {
  const content = await fs.readFile(fullPath);
  const gzBuffer = await gzipAsync(content, { level: zlib.constants.Z_BEST_SPEED });
  const gzPath = `${fullPath}.gz`;
  await fs.writeFile(gzPath, gzBuffer);
  await fs.unlink(fullPath);
  return Math.max(0, content.byteLength - gzBuffer.byteLength);
}

export interface RunStorageCleanupParams {
  workspaceRoot?: string;
  mode: 'dry-run' | 'execute';
  nowMs?: number;
  config?: RetentionPolicyConfig;
  protectedMediaRefs?: Set<string>;
  protectedBackups?: BackupFileMetadata[];
  includeTempFiles?: boolean;
  includeLogs?: boolean;
  includeOrphanedMedia?: boolean;
  includeOldReleases?: boolean;
  releasesRootDir?: string;
  maxActions?: number;
}

export async function runStorageAndMediaCleanup(
  params: RunStorageCleanupParams
): Promise<StorageCleanupSummary> {
  const workspaceRoot = path.resolve(params.workspaceRoot ?? process.cwd());
  const config = params.config ?? getRetentionPolicyConfig();
  const nowMs = params.nowMs ?? Date.now();
  const maxActions = Math.max(1, params.maxActions ?? config.execution.maxDeletionsPerRun);
  const items: FileCleanupItemResult[] = [];

  let scanned = 0;
  let deleted = 0;
  let compressed = 0;
  let skipped = 0;
  let failed = 0;
  let estimatedBytesReclaimed = 0;
  let actionsRemaining = maxActions;

  const pushItem = (item: FileCleanupItemResult) => {
    if (items.length < 200) {
      items.push(item);
    }
  };

  // 1. Disposable temporary uploads, failed uploads, exports, failed background-job files
  if (params.includeTempFiles !== false) {
    const tempTargets: Array<{
      relDir: string;
      category: FileCleanupItemResult['category'];
      maxAgeMs: number;
    }> = [
      {
        relDir: path.join('storage', 'tmp', 'uploads'),
        category: 'temp_uploads',
        maxAgeMs: config.filesAndMedia.tempUploadRetentionHours * 60 * 60 * 1000,
      },
      {
        relDir: path.join('storage', 'tmp', 'failed-uploads'),
        category: 'failed_uploads',
        maxAgeMs: config.filesAndMedia.failedUploadRetentionHours * 60 * 60 * 1000,
      },
      {
        relDir: path.join('storage', 'tmp', 'exports'),
        category: 'temp_exports',
        maxAgeMs: config.filesAndMedia.tempExportRetentionHours * 60 * 60 * 1000,
      },
      {
        relDir: path.join('storage', 'tmp', 'jobs'),
        category: 'failed_job_files',
        maxAgeMs: config.filesAndMedia.failedJobFileRetentionDays * 24 * 60 * 60 * 1000,
      },
    ];

    for (const target of tempTargets) {
      const targetDir = path.join(workspaceRoot, target.relDir);
      const files = await listSubtreeFiles(workspaceRoot, targetDir);
      for (const file of files) {
        scanned += 1;
        const ageMs = nowMs - file.mtimeMs;
        if (ageMs < target.maxAgeMs) {
          skipped += 1;
          pushItem({
            category: target.category,
            relativePath: file.relativePath,
            action: 'skipped',
            reason: 'within_retention_window',
            sizeBytes: file.sizeBytes,
          });
          continue;
        }
        if (actionsRemaining <= 0) {
          skipped += 1;
          pushItem({
            category: target.category,
            relativePath: file.relativePath,
            action: 'skipped',
            reason: 'max_actions_limit_reached',
            sizeBytes: file.sizeBytes,
          });
          continue;
        }
        actionsRemaining -= 1;
        if (params.mode === 'dry-run') {
          deleted += 1;
          estimatedBytesReclaimed += file.sizeBytes;
          pushItem({
            category: target.category,
            relativePath: file.relativePath,
            action: 'would_delete',
            reason: 'expired_temp_file',
            sizeBytes: file.sizeBytes,
          });
        } else {
          try {
            await fs.unlink(file.fullPath);
            deleted += 1;
            estimatedBytesReclaimed += file.sizeBytes;
            pushItem({
              category: target.category,
              relativePath: file.relativePath,
              action: 'deleted',
              reason: 'expired_temp_file',
              sizeBytes: file.sizeBytes,
            });
          } catch {
            failed += 1;
            pushItem({
              category: target.category,
              relativePath: file.relativePath,
              action: 'failed',
              reason: 'unlink_failed',
              sizeBytes: file.sizeBytes,
            });
          }
        }
      }
    }
  }

  // 2. Rotated application log files (compress archived logs before expiry, never unlink active current logs)
  if (params.includeLogs !== false) {
    const customLogDir = (process.env.APP_LOG_DIR ?? '').trim();
    const logDir = customLogDir
      ? path.resolve(customLogDir)
      : path.join(workspaceRoot, 'storage', 'logs');
    const logRoot = customLogDir ? path.dirname(logDir) : workspaceRoot;
    const logFiles = await listSubtreeFiles(logRoot, logDir);
    const compressAfterMs =
      config.logs.compressRotatedLogsAfterDays * 24 * 60 * 60 * 1000;

    for (const file of logFiles) {
      scanned += 1;
      const base = path.basename(file.relativePath);
      if (base === 'app.log' || base === 'current.log' || base === 'server.log') {
        skipped += 1;
        pushItem({
          category: 'rotated_logs',
          relativePath: file.relativePath,
          action: 'skipped',
          reason: 'active_log_file_protected',
          sizeBytes: file.sizeBytes,
        });
        continue;
      }

      const ageMs = nowMs - file.mtimeMs;
      const retentionDays = resolveLogCategoryRetentionDays(base, config);
      const retentionMs = retentionDays * 24 * 60 * 60 * 1000;

      if (ageMs >= retentionMs && actionsRemaining > 0) {
        actionsRemaining -= 1;
        if (params.mode === 'dry-run') {
          deleted += 1;
          estimatedBytesReclaimed += file.sizeBytes;
          pushItem({
            category: 'rotated_logs',
            relativePath: file.relativePath,
            action: 'would_delete',
            reason: `exceeded_${retentionDays}d_log_retention`,
            sizeBytes: file.sizeBytes,
          });
        } else {
          try {
            await fs.unlink(file.fullPath);
            deleted += 1;
            estimatedBytesReclaimed += file.sizeBytes;
            pushItem({
              category: 'rotated_logs',
              relativePath: file.relativePath,
              action: 'deleted',
              reason: `exceeded_${retentionDays}d_log_retention`,
              sizeBytes: file.sizeBytes,
            });
          } catch {
            failed += 1;
            pushItem({
              category: 'rotated_logs',
              relativePath: file.relativePath,
              action: 'failed',
              reason: 'log_unlink_failed',
              sizeBytes: file.sizeBytes,
            });
          }
        }
      } else if (
        !base.endsWith('.gz') &&
        ageMs >= compressAfterMs &&
        actionsRemaining > 0
      ) {
        actionsRemaining -= 1;
        if (params.mode === 'dry-run') {
          compressed += 1;
          pushItem({
            category: 'rotated_logs',
            relativePath: file.relativePath,
            action: 'would_compress',
            reason: 'eligible_for_gzip_archive',
            sizeBytes: file.sizeBytes,
          });
        } else {
          try {
            const savedBytes = await compressLogFileSafely(file.fullPath);
            compressed += 1;
            estimatedBytesReclaimed += savedBytes;
            pushItem({
              category: 'rotated_logs',
              relativePath: file.relativePath,
              action: 'compressed',
              reason: 'gzip_archived',
              sizeBytes: savedBytes,
            });
          } catch {
            failed += 1;
            pushItem({
              category: 'rotated_logs',
              relativePath: file.relativePath,
              action: 'failed',
              reason: 'gzip_compress_failed',
              sizeBytes: file.sizeBytes,
            });
          }
        }
      } else {
        skipped += 1;
        pushItem({
          category: 'rotated_logs',
          relativePath: file.relativePath,
          action: 'skipped',
          reason: 'within_retention_window',
          sizeBytes: file.sizeBytes,
        });
      }
    }
  }

  // 3. Orphaned uploaded product media (ONLY when reference set is explicitly verified)
  if (params.includeOrphanedMedia) {
    const mediaDir = path.join(workspaceRoot, 'storage', 'media');
    const mediaFiles = await listSubtreeFiles(workspaceRoot, mediaDir);
    const graceMs = config.filesAndMedia.orphanedMediaGraceHours * 60 * 60 * 1000;

    if (!params.protectedMediaRefs) {
      for (const file of mediaFiles) {
        scanned += 1;
        skipped += 1;
        pushItem({
          category: 'orphaned_media',
          relativePath: file.relativePath,
          action: 'skipped',
          reason: 'reference_check_unavailable',
          sizeBytes: file.sizeBytes,
        });
      }
    } else {
      for (const file of mediaFiles) {
        scanned += 1;
        if (isMediaPathReferenced(file.relativePath, params.protectedMediaRefs)) {
          skipped += 1;
          pushItem({
            category: 'orphaned_media',
            relativePath: file.relativePath,
            action: 'skipped',
            reason: 'referenced_by_product_or_order',
            sizeBytes: file.sizeBytes,
          });
          continue;
        }
        if (nowMs - file.mtimeMs < graceMs) {
          skipped += 1;
          pushItem({
            category: 'orphaned_media',
            relativePath: file.relativePath,
            action: 'skipped',
            reason: 'within_grace_period',
            sizeBytes: file.sizeBytes,
          });
          continue;
        }
        if (actionsRemaining <= 0) {
          skipped += 1;
          continue;
        }
        actionsRemaining -= 1;
        if (params.mode === 'dry-run') {
          deleted += 1;
          estimatedBytesReclaimed += file.sizeBytes;
          pushItem({
            category: 'orphaned_media',
            relativePath: file.relativePath,
            action: 'would_delete',
            reason: 'unreferenced_orphaned_media',
            sizeBytes: file.sizeBytes,
          });
        } else {
          try {
            await fs.unlink(file.fullPath);
            deleted += 1;
            estimatedBytesReclaimed += file.sizeBytes;
            pushItem({
              category: 'orphaned_media',
              relativePath: file.relativePath,
              action: 'deleted',
              reason: 'unreferenced_orphaned_media',
              sizeBytes: file.sizeBytes,
            });
          } catch {
            failed += 1;
            pushItem({
              category: 'orphaned_media',
              relativePath: file.relativePath,
              action: 'failed',
              reason: 'media_unlink_failed',
              sizeBytes: file.sizeBytes,
            });
          }
        }
      }
    }
  }

  // 4. Backup file retention guard (never delete backups inside retention; report & protect)
  const backupDir = path.join(workspaceRoot, 'storage', 'backups');
  const backupFiles = await listSubtreeFiles(workspaceRoot, backupDir);
  if (backupFiles.length > 0) {
    const protectedByPath = new Map(
      (params.protectedBackups ?? []).map((b) => [b.relativePath.replace(/\\/g, '/'), b])
    );
    const defaultMinRetentionMs =
      config.backups.dailyRetentionDays * 24 * 60 * 60 * 1000;
    for (const file of backupFiles) {
      scanned += 1;
      const meta = protectedByPath.get(file.relativePath);
      const retentionUntilMs =
        meta?.retentionUntilMs ?? file.mtimeMs + defaultMinRetentionMs;
      if (retentionUntilMs > nowMs || !meta) {
        skipped += 1;
        pushItem({
          category: 'backup_files',
          relativePath: file.relativePath,
          action: 'skipped',
          reason:
            retentionUntilMs > nowMs
              ? 'backup_within_retention_period'
              : 'backup_unclassified_preserved',
          sizeBytes: file.sizeBytes,
        });
      }
    }
  }

  // 5. Optional old deployment rollback release pruning (strictly preserves current + N newest)
  if (params.includeOldReleases && params.releasesRootDir) {
    const releasesDir = path.resolve(params.releasesRootDir);
    const keepCount = Math.max(2, config.deploymentAndThresholds.keepRollbackReleases);
    try {
      const entries = await fs.readdir(releasesDir, { withFileTypes: true });
      const releaseStats: Array<{ name: string; fullPath: string; mtimeMs: number }> = [];
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const fullPath = path.join(releasesDir, entry.name);
        if (!fullPath.startsWith(releasesDir + path.sep)) continue;
        const st = await fs.lstat(fullPath).catch(() => null);
        if (st && st.isDirectory() && !st.isSymbolicLink()) {
          releaseStats.push({ name: entry.name, fullPath, mtimeMs: st.mtimeMs });
        }
      }
      releaseStats.sort((a, b) => b.mtimeMs - a.mtimeMs);
      const activeOrKeep = releaseStats.slice(0, keepCount + 1);
      const pruneCandidates = releaseStats.slice(keepCount + 1);
      for (const rel of activeOrKeep) {
        scanned += 1;
        skipped += 1;
        pushItem({
          category: 'old_releases',
          relativePath: rel.name,
          action: 'skipped',
          reason: 'preserved_active_or_rollback_release',
          sizeBytes: 0,
        });
      }
      for (const rel of pruneCandidates) {
        scanned += 1;
        if (actionsRemaining <= 0) {
          skipped += 1;
          continue;
        }
        actionsRemaining -= 1;
        if (params.mode === 'dry-run') {
          deleted += 1;
          pushItem({
            category: 'old_releases',
            relativePath: rel.name,
            action: 'would_delete',
            reason: 'old_release_beyond_rollback_limit',
            sizeBytes: 0,
          });
        } else {
          await fs.rm(rel.fullPath, { recursive: true, force: false });
          deleted += 1;
          pushItem({
            category: 'old_releases',
            relativePath: rel.name,
            action: 'deleted',
            reason: 'old_release_beyond_rollback_limit',
            sizeBytes: 0,
          });
        }
      }
    } catch {
      // Ignore missing releases directory cleanly
    }
  }

  return {
    mode: params.mode,
    scanned,
    deleted,
    compressed,
    skipped,
    failed,
    estimatedBytesReclaimed,
    items,
  };
}
