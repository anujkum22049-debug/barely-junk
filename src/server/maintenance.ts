import { and, isNotNull, lte, or } from 'drizzle-orm';
import { db, isDatabaseConfigured } from '../db/index.ts';
import { emailOtps, operationLocks, rateLimits, sessions } from '../db/schema.ts';

export const REVOKED_SESSION_RETENTION_MS = 24 * 60 * 60 * 1000;

export interface AuthCleanupStore {
  deleteExpiredOtps(nowMs: number): Promise<number>;
  deleteExpiredOrOldRevokedSessions(nowMs: number, revokedBeforeMs: number): Promise<number>;
  deleteExpiredRateLimits(nowMs: number): Promise<number>;
  deleteExpiredOperationLocks(nowMs: number): Promise<number>;
}

export function createDrizzleAuthCleanupStore(): AuthCleanupStore {
  return {
    async deleteExpiredOtps(nowMs) {
      const deleted = await db
        .delete(emailOtps)
        .where(lte(emailOtps.expiresAt, nowMs))
        .returning({ id: emailOtps.id });
      return deleted.length;
    },
    async deleteExpiredOrOldRevokedSessions(nowMs, revokedBeforeMs) {
      const deleted = await db
        .delete(sessions)
        .where(
          or(
            lte(sessions.expiresAt, nowMs),
            and(isNotNull(sessions.revokedAt), lte(sessions.revokedAt, revokedBeforeMs))
          )
        )
        .returning({ id: sessions.id });
      return deleted.length;
    },
    async deleteExpiredRateLimits(nowMs) {
      const deleted = await db
        .delete(rateLimits)
        .where(lte(rateLimits.resetAtMs, nowMs))
        .returning({ key: rateLimits.key });
      return deleted.length;
    },
    async deleteExpiredOperationLocks(nowMs) {
      const deleted = await db
        .delete(operationLocks)
        .where(lte(operationLocks.expiresAtMs, nowMs))
        .returning({ lockKey: operationLocks.lockKey });
      return deleted.length;
    },
  };
}

export async function cleanupExpiredAuthArtifacts(
  store: AuthCleanupStore = createDrizzleAuthCleanupStore(),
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

let activeMaintenanceCleanupPromise: Promise<unknown> | null = null;

export async function runSafeMaintenanceCleanup(): Promise<void> {
  if (!isDatabaseConfigured()) return;
  if (activeMaintenanceCleanupPromise) {
    await activeMaintenanceCleanupPromise;
    return;
  }

  activeMaintenanceCleanupPromise = cleanupExpiredAuthArtifacts().finally(() => {
    activeMaintenanceCleanupPromise = null;
  });
  await activeMaintenanceCleanupPromise;
}
