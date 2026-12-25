import dotenv from 'dotenv';
import path from 'node:path';
import { backfillDailyVisitorTtlExpireAt } from '../services/analytics.ts';
import { closeDatabasePool, getCols, isDatabaseConfigured } from './mongodb.ts';

dotenv.config();
dotenv.config({ path: path.resolve(import.meta.dirname, '../../.env') });
dotenv.config({ path: path.resolve(import.meta.dirname, '../../../.env') });

function parsePositiveIntFlag(args: string[], prefix: string): number | undefined {
  const match = args.find((arg) => arg.startsWith(prefix));
  if (!match) return undefined;
  const raw = match.slice(prefix.length).trim();
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid value for ${prefix}: "${raw}". Expected a positive integer.`);
  }
  return parsed;
}

async function main(): Promise<void> {
  if (!isDatabaseConfigured()) {
    console.error(
      '[db:backfill-analytics-ttl] MONGODB_URI is not configured. Set MONGODB_URI before running backfill.'
    );
    process.exitCode = 1;
    return;
  }

  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const batchSize = parsePositiveIntFlag(args, '--batch-size=') ?? 500;
  const maxBatches = parsePositiveIntFlag(args, '--max-batches=');

  console.log(
    `[db:backfill-analytics-ttl] Starting (${dryRun ? 'DRY RUN' : 'APPLY'}) batchSize=${batchSize}${
      maxBatches ? ` maxBatches=${maxBatches}` : ''
    }...`
  );

  const cols = await getCols();
  const result = await backfillDailyVisitorTtlExpireAt(cols, {
    batchSize,
    maxBatches,
    dryRun,
  });

  console.log('[db:backfill-analytics-ttl] Completed:', JSON.stringify(result));
}

main()
  .catch((err) => {
    console.error('[db:backfill-analytics-ttl] Backfill failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDatabasePool().catch(() => undefined);
  });
