import dotenv from 'dotenv';
import path from 'node:path';
import { closeDatabasePool, isDatabaseConfigured } from './mongodb.ts';
import { seedDatabaseIfEmpty } from './seed.ts';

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
      '[db:seed] MONGODB_URI is not configured. Set MONGODB_URI before seeding.'
    );
    process.exitCode = 1;
    return;
  }

  console.log('[db:seed] Seeding initial Barely Junk catalog and store settings in MongoDB...');
  await seedDatabaseIfEmpty();
  console.log('[db:seed] MongoDB seed complete.');
}

main()
  .catch((err) => {
    console.error('[db:seed] Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDatabasePool().catch(() => undefined);
  });
