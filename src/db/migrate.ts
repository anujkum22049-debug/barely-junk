import 'dotenv/config';
import {
  closeDatabasePool,
  isDatabaseConfigured,
  runDatabaseMigrations,
} from './index.ts';

async function main(): Promise<void> {
  if (!isDatabaseConfigured()) {
    console.error(
      '[db:migrate] DATABASE_URL is not configured. Set DATABASE_URL before running migrations.'
    );
    process.exitCode = 1;
    return;
  }

  console.log('[db:migrate] Applying pending Drizzle PostgreSQL migrations...');
  await runDatabaseMigrations();
  console.log('[db:migrate] PostgreSQL schema is up to date.');
}

main()
  .catch((err) => {
    console.error('[db:migrate] Migration failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDatabasePool().catch(() => undefined);
  });
