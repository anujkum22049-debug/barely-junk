import {
  MongoClient,
  type ClientSession,
  type Db,
  type MongoClientOptions,
} from 'mongodb';
import { COLLECTION_NAMES, getMongoCollections, type MongoCollections } from './collections.ts';

declare global {
  var _barelyJunkMongoClient: MongoClient | undefined;
  var _barelyJunkMongoUriKey: string | undefined;
  var _barelyJunkMongoDbName: string | undefined;
}

export class DatabaseNotConfiguredError extends Error {
  readonly code = 'DATABASE_NOT_CONFIGURED';
  constructor(
    message = 'MongoDB Atlas MONGODB_URI is not configured. Set MONGODB_URI to connect.'
  ) {
    super(message);
    this.name = 'DatabaseNotConfiguredError';
  }
}

export function getMongoUri(): string {
  return (process.env.MONGODB_URI ?? '').trim();
}

export function getMongoDbName(uri: string = getMongoUri()): string {
  const configured = (process.env.MONGODB_DB_NAME ?? '').trim();
  if (configured) return configured;

  if (uri) {
    try {
      const parsed = new URL(uri);
      const pathDb = parsed.pathname.replace(/^\/+/, '').split('/')[0]?.trim();
      if (pathDb) return pathDb;
    } catch {
      // Fall through to default db name
    }
  }
  return 'barely_junk';
}

export function hasUnreplacedUriPlaceholder(uri: string): boolean {
  return /<(?:db_)?password>/i.test(uri);
}

export function isDatabaseConfigured(): boolean {
  const uri = getMongoUri();
  return uri.length > 0 && !hasUnreplacedUriPlaceholder(uri);
}

export function redactMongoUri(value: string): string {
  return value.replace(/:\/\/([^:/@\s]+):([^@\s]+)@/g, '://$1:[REDACTED]@');
}

export interface ResolvedMongoClientConfig {
  uri: string;
  dbName: string;
  isAtlasSrv: boolean;
  options: MongoClientOptions;
}

/**
 * Builds MongoDB Atlas / MongoDB Node driver options supporting:
 * - MongoDB Atlas SRV URIs (`mongodb+srv://...` with TLS enabled by default)
 * - AWS EC2 / Private VPC MongoDB replica sets or local MongoDB (`mongodb://...`)
 */
export function buildMongoClientConfig(
  connectionString: string,
  explicitDbName?: string
): ResolvedMongoClientConfig {
  const trimmed = connectionString.trim();
  if (!trimmed) {
    throw new DatabaseNotConfiguredError();
  }

  if (hasUnreplacedUriPlaceholder(trimmed)) {
    throw new DatabaseNotConfiguredError(
      'MONGODB_URI still contains an unreplaced <db_password> placeholder. Replace it with your URL-encoded MongoDB Atlas database user password.'
    );
  }

  if (!/^mongodb(\+srv)?:\/\//i.test(trimmed)) {
    throw new Error(
      'Invalid MONGODB_URI format. Must begin with mongodb:// or mongodb+srv://'
    );
  }

  const isAtlasSrv = trimmed.toLowerCase().startsWith('mongodb+srv://');
  let hostname = '';
  let tlsParam = '';
  try {
    const parsed = new URL(trimmed);
    hostname = parsed.hostname.toLowerCase();
    tlsParam = (
      parsed.searchParams.get('tls') ||
      parsed.searchParams.get('ssl') ||
      ''
    ).toLowerCase();
  } catch {
    // Allow connection strings with special characters via driver parser
  }

  const isLocalHost =
    hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';

  const envTls = (process.env.MONGODB_TLS ?? '').trim().toLowerCase();
  const tls =
    envTls === 'false' || tlsParam === 'false'
      ? false
      : envTls === 'true' || tlsParam === 'true' || isAtlasSrv || hostname.includes('.mongodb.net')
        ? true
        : isLocalHost
          ? undefined
          : undefined;

  const tlsAllowInvalidCertificates =
    process.env.MONGODB_TLS_ALLOW_INVALID_CERTS === 'true' ? true : undefined;

  const maxPoolSize = Math.max(2, Math.min(100, Number(process.env.MONGODB_POOL_MAX || '20')));
  const minPoolSize = Math.max(0, Math.min(maxPoolSize, Number(process.env.MONGODB_POOL_MIN || '2')));
  const serverSelectionTimeoutMS = Math.max(
    2000,
    Number(process.env.MONGODB_SERVER_SELECTION_TIMEOUT_MS || '10000')
  );
  const socketTimeoutMS = Math.max(
    5000,
    Number(process.env.MONGODB_SOCKET_TIMEOUT_MS || '25000')
  );

  const options: MongoClientOptions = {
    maxPoolSize,
    minPoolSize,
    maxIdleTimeMS: 45_000,
    serverSelectionTimeoutMS,
    connectTimeoutMS: 12_000,
    socketTimeoutMS,
    retryWrites: true,
    w: 'majority',
    appName: 'BarelyJunkStorefront',
    ...(tls !== undefined ? { tls } : {}),
    ...(tlsAllowInvalidCertificates !== undefined ? { tlsAllowInvalidCertificates } : {}),
  };

  return {
    uri: trimmed,
    dbName: (explicitDbName || '').trim() || getMongoDbName(trimmed),
    isAtlasSrv,
    options,
  };
}

let connectPromise: Promise<MongoClient> | null = null;
let indexesPromise: Promise<void> | null = null;

export async function getMongoClient(): Promise<MongoClient> {
  const uri = getMongoUri();
  if (!uri) {
    throw new DatabaseNotConfiguredError();
  }

  const dbName = getMongoDbName(uri);

  if (
    globalThis._barelyJunkMongoClient &&
    globalThis._barelyJunkMongoUriKey === uri &&
    globalThis._barelyJunkMongoDbName === dbName
  ) {
    return globalThis._barelyJunkMongoClient;
  }

  if (connectPromise && globalThis._barelyJunkMongoUriKey === uri) {
    return connectPromise;
  }

  if (globalThis._barelyJunkMongoClient) {
    const oldClient = globalThis._barelyJunkMongoClient;
    globalThis._barelyJunkMongoClient = undefined;
    indexesPromise = null;
    await oldClient.close().catch(() => undefined);
  }

  const cfg = buildMongoClientConfig(uri, dbName);
  globalThis._barelyJunkMongoUriKey = uri;
  globalThis._barelyJunkMongoDbName = cfg.dbName;

  const client = new MongoClient(cfg.uri, cfg.options);
  connectPromise = client
    .connect()
    .then((connected) => {
      globalThis._barelyJunkMongoClient = connected;
      connectPromise = null;
      return connected;
    })
    .catch((err) => {
      connectPromise = null;
      globalThis._barelyJunkMongoUriKey = undefined;
      globalThis._barelyJunkMongoDbName = undefined;
      throw err;
    });

  return connectPromise;
}

export async function getMongoDb(): Promise<Db> {
  const client = await getMongoClient();
  return client.db(getMongoDbName());
}

export async function getCols(): Promise<MongoCollections> {
  const db = await getMongoDb();
  return getMongoCollections(db);
}

export class MongoTransactionRequiredError extends Error {
  readonly code = 'TRANSACTION_REQUIRED';
  readonly statusCode = 503;
  constructor(
    message = 'Database transactions require a MongoDB replica set; critical operation refused.'
  ) {
    super(message);
    this.name = 'MongoTransactionRequiredError';
  }
}

export function isUnsupportedTransactionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: number }).code;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code === 20 ||
    /Transaction numbers are only allowed on a replica set member or mongos/i.test(msg) ||
    /Standalone servers do not support transactions/i.test(msg)
  );
}

/**
 * Executes an atomic multi-document transaction on MongoDB Atlas replica sets.
 * When `requireTransaction` is true (checkout, payment verification, cancellation, refunds, webhooks),
 * standalone instances without replica-set transaction support fail closed with MongoTransactionRequiredError.
 */
export async function runMongoTransaction<T>(
  work: (session: ClientSession | undefined) => Promise<T>,
  options: { requireTransaction?: boolean } = {}
): Promise<T> {
  if (options.requireTransaction && !isDatabaseConfigured()) {
    throw new MongoTransactionRequiredError();
  }
  const client = await getMongoClient();
  const session = client.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    if (isUnsupportedTransactionError(err)) {
      if (options.requireTransaction) {
        throw new MongoTransactionRequiredError();
      }
      return await work(undefined);
    }
    throw err;
  } finally {
    await session.endSession().catch(() => undefined);
  }
}

export async function ensureMongoIndexes(): Promise<void> {
  if (!isDatabaseConfigured()) {
    throw new DatabaseNotConfiguredError();
  }
  if (!indexesPromise) {
    indexesPromise = (async () => {
      const db = await getMongoDb();
      const cols = getMongoCollections(db);

      await Promise.all([
        // 1. users
        cols.users.createIndex({ id: 1 }, { unique: true, name: 'idx_users_id_unique' }),
        cols.users.createIndex({ email: 1 }, { unique: true, name: 'idx_users_email_unique' }),
        cols.users.createIndex(
          { uid: 1 },
          {
            unique: true,
            name: 'idx_users_uid_unique',
            partialFilterExpression: { uid: { $type: 'string' } },
          }
        ),

        // 2. sessions
        cols.sessions.createIndex({ id: 1 }, { unique: true, name: 'idx_sessions_id_unique' }),
        cols.sessions.createIndex(
          { tokenHash: 1 },
          { unique: true, name: 'idx_sessions_token_hash_unique' }
        ),
        cols.sessions.createIndex({ userId: 1 }, { name: 'idx_sessions_user_id' }),
        cols.sessions.createIndex({ expiresAt: 1 }, { name: 'idx_sessions_expires_at' }),
        cols.sessions.createIndex({ revokedAt: 1 }, { name: 'idx_sessions_revoked_at' }),

        // 3. email_otps
        cols.emailOtps.createIndex({ id: 1 }, { unique: true, name: 'idx_email_otps_id_unique' }),
        cols.emailOtps.createIndex({ email: 1 }, { name: 'idx_email_otps_email' }),
        cols.emailOtps.createIndex({ expiresAt: 1 }, { name: 'idx_email_otps_expires_at' }),
        cols.emailOtps.createIndex({ usedAt: 1 }, { name: 'idx_email_otps_used_at' }),
        ensureTtlIndex(cols.emailOtps, 'idx_email_otps_ttl'),

        // 4. addresses
        cols.addresses.createIndex({ id: 1 }, { unique: true, name: 'idx_addresses_id_unique' }),
        cols.addresses.createIndex({ userId: 1 }, { name: 'idx_addresses_user_id' }),

        // 5. products
        cols.products.createIndex({ id: 1 }, { unique: true, name: 'idx_products_id_unique' }),
        cols.products.createIndex({ slug: 1 }, { unique: true, name: 'idx_products_slug_unique' }),
        cols.products.createIndex(
          { isActive: 1, popularityScore: -1 },
          { name: 'idx_products_active_popularity' }
        ),

        // 6. product_variants
        cols.productVariants.createIndex(
          { id: 1 },
          { unique: true, name: 'idx_product_variants_id_unique' }
        ),
        cols.productVariants.createIndex(
          { productId: 1, packSize: 1 },
          { unique: true, name: 'idx_product_variants_product_pack' }
        ),

        // 7. orders
        cols.orders.createIndex({ id: 1 }, { unique: true, name: 'idx_orders_id_unique' }),
        cols.orders.createIndex(
          { userId: 1, idempotencyKey: 1 },
          { unique: true, name: 'idx_orders_user_idempotency' }
        ),
        cols.orders.createIndex({ userId: 1 }, { name: 'idx_orders_user_id' }),
        cols.orders.createIndex({ paymentStatus: 1 }, { name: 'idx_orders_payment_status' }),
        cols.orders.createIndex(
          { paymentMethod: 1, inventoryStatus: 1, reservationExpiresAt: 1 },
          { name: 'idx_orders_online_expiry' }
        ),
        cols.orders.createIndex({ createdAt: -1 }, { name: 'idx_orders_created_at' }),

        // 8. order_items
        cols.orderItems.createIndex({ orderId: 1 }, { name: 'idx_order_items_order_id' }),
        cols.orderItems.createIndex({ productId: 1 }, { name: 'idx_order_items_product_id' }),

        // 9. payments
        cols.payments.createIndex({ id: 1 }, { unique: true, name: 'idx_payments_id_unique' }),
        cols.payments.createIndex(
          { orderId: 1 },
          { unique: true, name: 'idx_payments_order_id_unique' }
        ),
        cols.payments.createIndex(
          { cashfreeOrderId: 1 },
          {
            unique: true,
            name: 'idx_payments_cf_order_unique',
            partialFilterExpression: { cashfreeOrderId: { $type: 'string' } },
          }
        ),
        cols.payments.createIndex(
          { cashfreePaymentId: 1 },
          {
            unique: true,
            name: 'idx_payments_cf_payment_unique',
            partialFilterExpression: { cashfreePaymentId: { $type: 'string' } },
          }
        ),
        cols.payments.createIndex(
          { razorpayOrderId: 1 },
          {
            unique: true,
            name: 'idx_payments_rzp_order_unique',
            partialFilterExpression: { razorpayOrderId: { $type: 'string' } },
          }
        ),
        cols.payments.createIndex(
          { razorpayPaymentId: 1 },
          {
            unique: true,
            name: 'idx_payments_rzp_payment_unique',
            partialFilterExpression: { razorpayPaymentId: { $type: 'string' } },
          }
        ),
        cols.payments.createIndex({ paymentStatus: 1 }, { name: 'idx_payments_payment_status' }),
        cols.payments.createIndex(
          { verifiedAt: 1 },
          {
            name: 'idx_payments_verified_at',
            partialFilterExpression: { verifiedAt: { $type: 'string' } },
          }
        ),

        // 10. webhook_events
        cols.webhookEvents.createIndex(
          { eventId: 1 },
          { unique: true, name: 'idx_webhook_events_event_id_unique' }
        ),
        cols.webhookEvents.createIndex(
          { processedAt: 1 },
          { name: 'idx_webhook_events_processed_at' }
        ),

        // 11. reviews
        cols.reviews.createIndex({ id: 1 }, { unique: true, name: 'idx_reviews_id_unique' }),
        cols.reviews.createIndex(
          { userId: 1, productId: 1 },
          { unique: true, name: 'idx_reviews_user_product' }
        ),
        cols.reviews.createIndex(
          { productId: 1, status: 1 },
          { name: 'idx_reviews_product_status' }
        ),
        cols.reviews.createIndex({ userId: 1 }, { name: 'idx_reviews_user_id' }),

        // 12. review_snoozes
        cols.reviewSnoozes.createIndex(
          { userId: 1, productId: 1 },
          { unique: true, name: 'idx_review_snoozes_user_product' }
        ),

        // 13. cart_items
        cols.cartItems.createIndex(
          { userId: 1, productId: 1, packSize: 1 },
          { unique: true, name: 'idx_cart_items_user_product_pack' }
        ),
        cols.cartItems.createIndex({ userId: 1 }, { name: 'idx_cart_items_user_id' }),

        // 14. admin_audit_logs
        cols.adminAuditLogs.createIndex(
          { id: 1 },
          { unique: true, name: 'idx_admin_audit_logs_id_unique' }
        ),
        cols.adminAuditLogs.createIndex(
          { createdAt: -1 },
          { name: 'idx_admin_audit_logs_created_at' }
        ),
        cols.adminAuditLogs.createIndex(
          { targetType: 1, targetId: 1 },
          { name: 'idx_admin_audit_logs_target' }
        ),

        // 15. store_settings
        cols.storeSettings.createIndex(
          { id: 1 },
          { unique: true, name: 'idx_store_settings_id_unique' }
        ),

        // 16. rate_limits
        cols.rateLimits.createIndex({ key: 1 }, { unique: true, name: 'idx_rate_limits_key_unique' }),
        cols.rateLimits.createIndex({ resetAtMs: 1 }, { name: 'idx_rate_limits_reset_at' }),
        ensureTtlIndex(cols.rateLimits, 'idx_rate_limits_ttl'),

        // 17. operation_locks
        cols.operationLocks.createIndex(
          { lockKey: 1 },
          { unique: true, name: 'idx_operation_locks_key_unique' }
        ),
        cols.operationLocks.createIndex(
          { expiresAtMs: 1 },
          { name: 'idx_operation_locks_expires_at' }
        ),
        ensureTtlIndex(cols.operationLocks, 'idx_operation_locks_ttl'),

        // 18. cleanup_runs
        cols.cleanupRuns.createIndex(
          { id: 1 },
          { unique: true, name: 'idx_cleanup_runs_id_unique' }
        ),
        cols.cleanupRuns.createIndex(
          { completedAt: -1 },
          { name: 'idx_cleanup_runs_completed_at' }
        ),
        cols.cleanupRuns.createIndex(
          { jobName: 1, completedAt: -1 },
          { name: 'idx_cleanup_runs_job_completed' }
        ),

        // 19. system_storage_snapshots
        cols.systemStorageSnapshots.createIndex(
          { id: 1 },
          { unique: true, name: 'idx_system_storage_snapshots_id_unique' }
        ),
        cols.systemStorageSnapshots.createIndex(
          { createdAt: -1 },
          { name: 'idx_system_storage_snapshots_created_at' }
        ),

        // 20. system_alerts
        cols.systemAlerts.createIndex(
          { id: 1 },
          { unique: true, name: 'idx_system_alerts_id_unique' }
        ),
        cols.systemAlerts.createIndex(
          { status: 1, createdAt: -1 },
          { name: 'idx_system_alerts_status_created' }
        ),
        cols.systemAlerts.createIndex(
          { alertType: 1, status: 1 },
          { name: 'idx_system_alerts_type_status' }
        ),

        // 21. backup_records
        cols.backupRecords.createIndex(
          { id: 1 },
          { unique: true, name: 'idx_backup_records_id_unique' }
        ),
        cols.backupRecords.createIndex(
          { recordedAt: -1 },
          { name: 'idx_backup_records_recorded_at' }
        ),
        cols.backupRecords.createIndex(
          { retentionUntil: 1 },
          { name: 'idx_backup_records_retention_until' }
        ),

        // 22. store_visits (NO TTL: permanent source of truth for all-time unique visitors)
        cols.storeVisits.createIndex(
          { visitorId: 1 },
          { unique: true, name: 'idx_store_visits_visitor_unique' }
        ),
        cols.storeVisits.createIndex(
          { lastVisitedAt: -1 },
          { name: 'idx_store_visits_last_visited' }
        ),

        // 22b. analytics_daily_visitors (~400-day TTL on BSON Date ttlExpireAt; does not touch store_visits)
        cols.analyticsDailyVisitors.createIndex(
          { dateIst: 1, visitorId: 1 },
          { unique: true, name: 'idx_analytics_daily_visitors_date_visitor' }
        ),
        cols.analyticsDailyVisitors.createIndex(
          { visitorId: 1 },
          { name: 'idx_analytics_daily_visitors_visitor' }
        ),
        cols.analyticsDailyVisitors.createIndex(
          { completedOrderIds: 1 },
          { sparse: true, name: 'idx_analytics_daily_visitors_completed_orders' }
        ),
        ensureTtlIndex(cols.analyticsDailyVisitors, 'idx_analytics_daily_visitors_ttl'),

        // 22c. analytics_daily_summary (NO TTL: 1 compact aggregate doc per IST day retained permanently)
        cols.analyticsDailySummary.createIndex(
          { dateIst: 1 },
          { unique: true, name: 'idx_analytics_daily_summary_date_unique' }
        ),

        // 22d. analytics_metric_batches (14-day TTL idempotency ledger for transactional API metric flushes)
        cols.analyticsMetricBatches.createIndex(
          { batchId: 1 },
          { unique: true, name: 'idx_analytics_metric_batches_id_unique' }
        ),
        ensureTtlIndex(cols.analyticsMetricBatches, 'idx_analytics_metric_batches_ttl'),

        // 23. categories
        cols.categories.createIndex(
          { id: 1 },
          { unique: true, name: 'idx_categories_id_unique' }
        ),
        cols.categories.createIndex(
          { name: 1 },
          { unique: true, name: 'idx_categories_name_unique' }
        ),

        // 24. media_assets
        cols.mediaAssets.createIndex(
          { id: 1 },
          { unique: true, name: 'idx_media_assets_id_unique' }
        ),
        cols.mediaAssets.createIndex(
          { sha256: 1 },
          { name: 'idx_media_assets_sha256' }
        ),

        // 25. stock_history
        cols.stockHistory.createIndex(
          { id: 1 },
          { unique: true, name: 'idx_stock_history_id_unique' }
        ),
        cols.stockHistory.createIndex(
          { createdAt: -1 },
          { name: 'idx_stock_history_created_at' }
        ),
        cols.stockHistory.createIndex(
          { variantId: 1, createdAt: -1 },
          { name: 'idx_stock_history_variant_created' }
        ),

        // 26. scheduled_emails
        cols.scheduledEmails.createIndex(
          { id: 1 },
          { unique: true, name: 'idx_scheduled_emails_id_unique' }
        ),
        cols.scheduledEmails.createIndex(
          { dedupKey: 1 },
          { unique: true, name: 'idx_scheduled_emails_dedup_key_unique' }
        ),
        cols.scheduledEmails.createIndex(
          { status: 1, scheduledForMs: 1 },
          { name: 'idx_scheduled_emails_status_due' }
        ),
        cols.scheduledEmails.createIndex(
          { orderId: 1, type: 1, status: 1 },
          { name: 'idx_scheduled_emails_order_type_status' }
        ),
      ]);
    })().catch((err) => {
      indexesPromise = null;
      throw err;
    });
  }
  await indexesPromise;
}

export const DEFAULT_OTP_TTL_GRACE_MS = 60 * 60 * 1000;
export const DEFAULT_RATE_LIMIT_TTL_GRACE_MS = 60 * 60 * 1000;
export const DEFAULT_OPERATION_LOCK_TTL_GRACE_MS = 15 * 60 * 1000;

export function getOtpTtlGraceMs(env: Record<string, string | undefined> = process.env): number {
  const raw = Number.parseInt((env.CLEANUP_OTP_EXPIRED_GRACE_MINUTES ?? '').trim(), 10);
  if (!Number.isFinite(raw) || raw < 20) return DEFAULT_OTP_TTL_GRACE_MS;
  return Math.min(24 * 60, raw) * 60 * 1000;
}

export function computeTtlExpireAtDate(baseEpochMs: number, graceMs: number): Date {
  return new Date(baseEpochMs + Math.max(0, graceMs));
}

async function ensureTtlIndex(
  collection: {
    createIndex(
      keys: Record<string, 1>,
      options: { expireAfterSeconds: number; name: string }
    ): Promise<string>;
  },
  name: string
): Promise<void> {
  try {
    await collection.createIndex({ ttlExpireAt: 1 }, { expireAfterSeconds: 0, name });
  } catch (err) {
    console.warn(
      `[mongodb] Could not create TTL index ${name}:`,
      err instanceof Error ? err.message : String(err)
    );
  }
}

export async function runDatabaseMigrations(): Promise<void> {
  await ensureMongoIndexes();
}

export async function checkDatabaseHealth(): Promise<{
  connected: boolean;
  dialect: 'mongodb';
  serverVersion?: string;
}> {
  if (!isDatabaseConfigured()) {
    return { connected: false, dialect: 'mongodb' };
  }

  const db = await getMongoDb();
  await db.command({ ping: 1 });
  let serverVersion: string | undefined;
  try {
    const buildInfo = await db.command({ buildInfo: 1 });
    if (typeof buildInfo?.version === 'string') {
      serverVersion = buildInfo.version;
    }
  } catch {
    // Some restricted Atlas users omit buildInfo; ping already proved connectivity
  }

  return {
    connected: true,
    dialect: 'mongodb',
    serverVersion,
  };
}

export async function getMongoDatabaseStats(): Promise<{
  databaseSizeBytes: number;
  activeConnections: number;
  idleConnections: number;
  collectionStats: Array<{
    collectionName: string;
    documentCount: number;
    totalBytes: number;
  }>;
}> {
  const db = await getMongoDb();
  const dbStats = await db.stats().catch(() => ({ dataSize: 0, indexSize: 0, storageSize: 0 }));
  const dataSize = Number(dbStats.dataSize || 0);
  const indexSize = Number(dbStats.indexSize || 0);
  const storageSize = Number(dbStats.storageSize || 0);
  const databaseSizeBytes = Math.max(storageSize, dataSize + indexSize);

  let activeConnections = 1;
  let idleConnections = 0;
  try {
    const status = await db.admin().serverStatus();
    if (status?.connections) {
      activeConnections = Number(status.connections.active || status.connections.current || 1);
      idleConnections = Number(status.connections.available || 0);
    }
  } catch {
    // Shared M0 Atlas clusters restrict serverStatus; preserve safe pool baseline
  }

  const allCollectionNames = Object.values(COLLECTION_NAMES);
  const collectionStats = await Promise.all(
    allCollectionNames.map(async (name) => {
      try {
        const col = db.collection(name);
        const [count, stats] = await Promise.all([
          col.estimatedDocumentCount().catch(() => 0),
          db
            .command({ collStats: name })
            .catch(() => ({ totalSize: 0, size: 0, totalIndexSize: 0 })),
        ]);
        const totalBytes = Number(
          stats.totalSize || Number(stats.size || 0) + Number(stats.totalIndexSize || 0) || 0
        );
        return {
          collectionName: name,
          documentCount: Number(count || 0),
          totalBytes,
        };
      } catch {
        return {
          collectionName: name,
          documentCount: 0,
          totalBytes: 0,
        };
      }
    })
  );

  collectionStats.sort((a, b) => b.totalBytes - a.totalBytes || b.documentCount - a.documentCount);

  return {
    databaseSizeBytes,
    activeConnections,
    idleConnections,
    collectionStats: collectionStats.slice(0, 16),
  };
}

export async function closeDatabasePool(): Promise<void> {
  connectPromise = null;
  indexesPromise = null;
  if (globalThis._barelyJunkMongoClient) {
    const client = globalThis._barelyJunkMongoClient;
    globalThis._barelyJunkMongoClient = undefined;
    globalThis._barelyJunkMongoUriKey = undefined;
    globalThis._barelyJunkMongoDbName = undefined;
    await client.close();
  }
}
