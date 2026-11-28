import path from 'node:path';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg, { type Pool as PgPool, type PoolConfig } from 'pg';
import * as schema from './schema.ts';

const { Pool } = pg;

declare global {
  var _barelyJunkPgPool: PgPool | undefined;
  var _barelyJunkPgPoolKey: string | undefined;
}

export type AppDatabase = NodePgDatabase<typeof schema>;

export class DatabaseNotConfiguredError extends Error {
  readonly code = 'DATABASE_NOT_CONFIGURED';
  constructor(
    message = 'PostgreSQL DATABASE_URL is not configured. Set DATABASE_URL to connect.'
  ) {
    super(message);
    this.name = 'DatabaseNotConfiguredError';
  }
}

export function getDatabaseUrl(): string {
  return (process.env.DATABASE_URL ?? '').trim();
}

export function isDatabaseConfigured(): boolean {
  return getDatabaseUrl().length > 0;
}

/**
 * Builds a pg.PoolConfig compatible with both:
 * - Neon PostgreSQL (pooled or direct URLs with TLS/sslmode=require)
 * - Google Cloud SQL PostgreSQL (Cloud SQL Auth Proxy TCP 127.0.0.1:5432,
 *   Unix domain sockets `/cloudsql/PROJECT:REGION:INSTANCE`, or SSL connections)
 */
export function buildPgPoolConfig(connectionString: string): PoolConfig {
  const trimmed = connectionString.trim();
  if (!trimmed) {
    throw new DatabaseNotConfiguredError();
  }

  let parsedUrl: URL | null = null;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    parsedUrl = null;
  }

  const hostParam = parsedUrl?.searchParams.get('host') ?? '';
  const sslMode = (parsedUrl?.searchParams.get('sslmode') ?? '').toLowerCase();
  const hostname = (parsedUrl?.hostname ?? '').toLowerCase();

  const isCloudSqlUnixSocket =
    hostParam.startsWith('/cloudsql/') || trimmed.includes('/cloudsql/');
  const isLocalHost =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  const isNeonHost = hostname.endsWith('.neon.tech') || hostname.includes('.neon.');

  let ssl: PoolConfig['ssl'] = undefined;

  if (isCloudSqlUnixSocket || sslMode === 'disable' || process.env.DATABASE_SSL === 'false') {
    ssl = false;
  } else if (
    sslMode === 'require' ||
    sslMode === 'verify-ca' ||
    sslMode === 'verify-full' ||
    isNeonHost ||
    process.env.DATABASE_SSL === 'true'
  ) {
    const rejectUnauthorized =
      process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'false' ? false : true;
    ssl = { rejectUnauthorized };
  } else if (isLocalHost) {
    ssl = false;
  }

  const statementTimeoutMs = Math.max(
    2000,
    Number(process.env.DATABASE_STATEMENT_TIMEOUT_MS || '15000')
  );

  return {
    connectionString: trimmed,
    ssl,
    max: Math.max(1, Number(process.env.DATABASE_POOL_MAX || '10')),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    statement_timeout: statementTimeoutMs,
    query_timeout: statementTimeoutMs,
  };
}

export function getPool(): PgPool {
  const databaseUrl = getDatabaseUrl();
  if (!databaseUrl) {
    throw new DatabaseNotConfiguredError();
  }

  if (!global._barelyJunkPgPool || global._barelyJunkPgPoolKey !== databaseUrl) {
    if (global._barelyJunkPgPool) {
      void global._barelyJunkPgPool.end().catch(() => undefined);
    }

    const pool = new Pool(buildPgPoolConfig(databaseUrl));
    pool.on('error', (err) => {
      console.error('Unexpected PostgreSQL pool error:', err);
    });

    global._barelyJunkPgPool = pool;
    global._barelyJunkPgPoolKey = databaseUrl;
  }

  return global._barelyJunkPgPool;
}

export function getDb(): AppDatabase {
  return drizzle(getPool(), { schema });
}

export const db: AppDatabase = new Proxy({} as AppDatabase, {
  get(_target, prop, receiver) {
    const instance = getDb();
    const value = Reflect.get(instance as object, prop, receiver);
    return typeof value === 'function' ? value.bind(instance) : value;
  },
});

let migrationsPromise: Promise<void> | null = null;

export async function runDatabaseMigrations(): Promise<void> {
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError();
  }
  if (!migrationsPromise) {
    migrationsPromise = migrate(getDb(), {
      migrationsFolder: path.resolve(process.cwd(), 'drizzle'),
    }).catch((err) => {
      migrationsPromise = null;
      throw err;
    });
  }
  await migrationsPromise;
}

export async function checkDatabaseHealth(): Promise<{
  connected: boolean;
  dialect: 'postgresql';
  serverVersion?: string;
}> {
  if (!isDatabaseConfigured()) {
    return { connected: false, dialect: 'postgresql' };
  }

  const result = await getDb().execute<{ version: string }>(
    sql`SELECT version() AS version`
  );
  return {
    connected: true,
    dialect: 'postgresql',
    serverVersion: result.rows[0]?.version,
  };
}

export async function closeDatabasePool(): Promise<void> {
  migrationsPromise = null;
  if (global._barelyJunkPgPool) {
    const pool = global._barelyJunkPgPool;
    global._barelyJunkPgPool = undefined;
    global._barelyJunkPgPoolKey = undefined;
    await pool.end();
  }
}
