import dotenv from 'dotenv';
import path from 'node:path';
import {
  closeDatabasePool,
  isDatabaseConfigured,
  runDatabaseMigrations,
} from './mongodb.ts';

dotenv.config();
if (!process.env.MONGODB_URI) {
  dotenv.config({ path: path.resolve(import.meta.dirname, '../../.env') });
}
if (!process.env.MONGODB_URI) {
  dotenv.config({ path: path.resolve(import.meta.dirname, '../../../.env') });
}

async function main(): Promise<void> {
  if (!isDatabaseConfigured()) {
    console.error(
      '[db:migrate] MONGODB_URI is not configured. Set MONGODB_URI before initializing MongoDB indexes.'
    );
    process.exitCode = 1;
    return;
  }

  console.log('[db:migrate] Ensuring MongoDB Atlas collections and indexes...');
  await runDatabaseMigrations();
  console.log('[db:migrate] MongoDB Atlas indexes are up to date.');
}

main()
  .catch((err) => {
    console.error('[db:migrate] Index setup failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDatabasePool().catch(() => undefined);
  });
