import type { Collection, Db } from 'mongodb';
import type { RefundLedgerEntry } from '../../../shared/types.ts';

export const COLLECTION_NAMES = {
  users: 'users',
  sessions: 'sessions',
  emailOtps: 'email_otps',
  addresses: 'addresses',
  products: 'products',
  productVariants: 'product_variants',
  orders: 'orders',
  orderItems: 'order_items',
  payments: 'payments',
  webhookEvents: 'webhook_events',
  reviews: 'reviews',
  reviewSnoozes: 'review_snoozes',
  cartItems: 'cart_items',
  adminAuditLogs: 'admin_audit_logs',
  storeSettings: 'store_settings',
  rateLimits: 'rate_limits',
  operationLocks: 'operation_locks',
  cleanupRuns: 'cleanup_runs',
  systemStorageSnapshots: 'system_storage_snapshots',
  systemAlerts: 'system_alerts',
  backupRecords: 'backup_records',
  storeVisits: 'store_visits',
  categories: 'categories',
  mediaAssets: 'media_assets',
  stockHistory: 'stock_history',
  scheduledEmails: 'scheduled_emails',
  analyticsDailyVisitors: 'analytics_daily_visitors',
  analyticsDailySummary: 'analytics_daily_summary',
  analyticsMetricBatches: 'analytics_metric_batches',
} as const;

export interface UserDoc {
  id: string;
  uid: string | null;
  email: string;
  name: string;
  phone: string;
  role: string;
  providersJson: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionDoc {
  id: string;
  userId: string;
  tokenHash: string;
  authMethod: string;
  expiresAt: number;
  lastActivityAt: number | null;
  reauthAt: number | null;
  revokedAt: number | null;
  createdAt: string;
}

export interface EmailOtpDoc {
  id: string;
  email: string;
  codeHash: string;
  purpose: string;
  pendingName: string | null;
  attempts: number;
  usedAt: number | null;
  expiresAt: number;
  createdAt: number;
  ttlExpireAt?: Date;
}

export interface AddressDoc {
  id: string;
  userId: string;
  fullName: string;
  phone: string;
  pincode: string;
  houseBuilding: string;
  streetArea: string;
  landmark: string | null;
  city: string;
  state: string;
  label: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductDoc {
  id: string;
  slug: string;
  name: string;
  shortName: string;
  category: string;
  subcategory: string | null;
  inStock: boolean;
  isActive: boolean;
  shortDescription: string;
  fullDescription: string;
  ingredients: string;
  imageKey: string;
  productLineImage?: string | null;
  galleryKeysJson: string;
  defaultSize: string;
  isBestSeller: boolean;
  popularityScore: number;
  isNew: boolean;
  dietaryJson: string;
  nutritionJson: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProductVariantDoc {
  id: string;
  productId: string;
  packSize: string;
  pricePaise: number;
  mrpPaise: number;
  stockCount: number;
  isAvailable: boolean;
}

export interface OrderDoc {
  id: string;
  userId: string;
  idempotencyKey: string;
  status: string;
  inventoryStatus: string;
  reservationExpiresAt: string | null;
  stockShortageJson: string | null;
  paymentMethod: string;
  paymentStatus: string;
  isTestOrder?: boolean;
  analyticsVisitorId?: string | null;
  subtotalPaise: number;
  deliveryFeePaise: number;
  handlingFeePaise: number;
  taxPaise: number;
  gstRateBps: number;
  hsnCode: string;
  gstMode: string;
  totalPaise: number;
  currency: string;
  shippingAddressJson: string;
  trackingCourier: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  dispatchedAt: string | null;
  placedAt: string;
  completedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrderItemDoc {
  id: string;
  orderId: string;
  productId: string;
  variantId: string | null;
  productNameSnapshot: string;
  productImageSnapshot: string;
  packSize: string;
  quantity: number;
  unitPricePaise: number;
  lineTotalPaise: number;
}

export interface PaymentDoc {
  id: string;
  orderId: string;
  paymentGateway?: string;
  cashfreeOrderId?: string | null;
  cfOrderId?: string | null;
  cashfreePaymentId?: string | null;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  paymentMethod: string;
  paymentChannel: string | null;
  gatewayStatus: string | null;
  paymentStatus: string;
  isTestPayment?: boolean;
  refundStatus: string;
  refundType: string;
  refundedAmountPaise: number;
  lastRefundId: string | null;
  pendingRefundId?: string | null;
  pendingRefundAmountPaise?: number | null;
  pendingRefundReason?: string | null;
  pendingRefundCreatedAt?: string | null;
  refundRecords?: RefundLedgerEntry[];
  lastWebhookEventId: string | null;
  lastEventCreatedAt: number | null;
  verifiedAt: string | null;
  amountPaise: number;
  currency: string;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookEventDoc {
  id: string;
  eventId: string;
  eventName: string;
  cashfreeOrderId?: string | null;
  cashfreePaymentId?: string | null;
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  eventCreatedAt: number | null;
  processedAt: string;
}

export interface ReviewDoc {
  id: string;
  productId: string;
  userId: string;
  orderId: string;
  rating: number;
  title: string | null;
  comment: string;
  status: string;
  verifiedPurchase: boolean;
  moderationNote: string | null;
  moderatedByUserId: string | null;
  moderatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewSnoozeDoc {
  id: string;
  userId: string;
  productId: string;
  snoozedUntilMs: number;
  updatedAt: string;
}

export interface CartItemDoc {
  id: string;
  userId: string;
  productId: string;
  packSize: string;
  quantity: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAuditLogDoc {
  id: string;
  adminUserId: string;
  adminEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  detailsJson: string;
  createdAt: string;
}

export interface StoreSettingsDoc {
  id: string;
  storeName: string;
  supportEmail: string;
  supportPhone: string;
  supportHours: string;
  deliveryFeePaise: number;
  freeDeliveryThresholdPaise: number;
  handlingFeePaise: number;
  minOrderValuePaise: number;
  onlineReservationTtlMinutes: number;
  lowStockThreshold: number;
  estimatedDispatchHours: number;
  enableOnlinePayment: boolean;
  enableCod: boolean;
  isStoreOpen: boolean;
  closureNotice: string;
  legalEntityName: string;
  businessAddress: string;
  gstin: string;
  fssaiLicense: string;
  grievanceOfficerName: string;
  grievanceOfficerEmail: string;
  gstEnabled: boolean;
  gstRateBps: number;
  hsnCode: string;
  pricesIncludeGst: boolean;
  serviceabilityMode: string;
  serviceablePincodesText: string;
  updatedByEmail: string | null;
  updatedAt: string;
}

export interface RateLimitDoc {
  key: string;
  count: number;
  resetAtMs: number;
  ttlExpireAt?: Date;
  ipHashes?: string[];
}

export interface OperationLockDoc {
  lockKey: string;
  ownerId: string;
  expiresAtMs: number;
  createdAt: string;
  ttlExpireAt?: Date;
}

export interface CleanupRunDoc {
  id: string;
  jobName: string;
  mode: string;
  status: string;
  recordsScanned: number;
  recordsDeleted: number;
  recordsSkipped: number;
  recordsFailed: number;
  estimatedBytesReclaimed: number;
  durationMs: number;
  detailsJson: string;
  triggeredBy: string;
  startedAt: string;
  completedAt: string;
}

export interface SystemStorageSnapshotDoc {
  id: string;
  dbSizeBytes: number;
  tableCountsJson: string;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  tempBytesReclaimed: number;
  createdAt: string;
}

export interface SystemAlertDoc {
  id: string;
  alertType: string;
  severity: string;
  title: string;
  message: string;
  metadataJson: string;
  status: string;
  emailNotifiedAt: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface BackupRecordDoc {
  id: string;
  backupType: string;
  provider: string;
  status: string;
  encryptedAtRest: boolean;
  sizeBytes: number;
  retentionUntil: string;
  locationHint: string;
  notes: string;
  recordedAt: string;
  verifiedAt: string | null;
}

export interface StoreVisitDoc {
  visitorId: string;
  firstVisitedAt: string;
  lastVisitedAt: string;
  visitCount: number;
  lastPath: string;
  lastSessionId?: string | null;
  sessionCount?: number;
}

export interface AnalyticsDailyVisitorStages {
  homeVisit: boolean;
  categoryExplore: boolean;
  productView: boolean;
  addToCart: boolean;
  checkoutStarted: boolean;
  orderCompleted: boolean;
}

export interface AnalyticsDailyVisitorDoc {
  dateIst: string;
  visitorId: string;
  sessionIds: string[];
  stages: AnalyticsDailyVisitorStages;
  completedOrderIds?: string[];
  updatedAt: string;
  /** BSON Date used by MongoDB TTL index for automatic ~400-day cleanup. */
  ttlExpireAt?: Date;
}

export interface AnalyticsEndpointCounter {
  count: number;
  errors: number;
  durationSumMs: number;
}

export interface AnalyticsDailySummaryDoc {
  dateIst: string;
  pageViews: number;
  pages: Record<string, number>;
  apiTotal: number;
  apiSuccess: number;
  apiError4xx: number;
  apiError5xx: number;
  apiDurationSumMs: number;
  apiHealthChecks: number;
  apiEndpoints: Record<string, AnalyticsEndpointCounter>;
  updatedAt: string;
}

/**
 * Durable idempotency ledger for flushed API metrics batches.
 * Committed atomically in the same MongoDB transaction as analytics_daily_summary $inc.
 */
export interface AnalyticsMetricBatchDoc {
  batchId: string;
  dateIst: string;
  createdAt: string;
  /** BSON Date TTL expiry (~14 days, strictly exceeding max in-memory retry age of 7 days). */
  ttlExpireAt: Date;
}

export interface CategoryDoc {
  id: string;
  name: string;
  subcategories: string[];
  createdAt: string;
  updatedAt: string;
}

export interface MediaAssetDoc {
  id: string;
  sha256: string;
  mimeType: string;
  dataBase64: string;
  sizeBytes: number;
  uploadedByUserId: string;
  createdAt: string;
}

export interface StockHistoryDoc {
  id: string;
  productId: string;
  productName: string;
  subcategory: string | null;
  variantId: string;
  packSize: string;
  previousStock: number;
  changeAmount: number;
  newStock: number;
  actionType: string;
  reason: string;
  actorEmail: string | null;
  orderId: string | null;
  createdAt: string;
}

export interface ScheduledEmailDoc {
  id: string;
  type: 'order_dispatched';
  orderId: string;
  dedupKey: string;
  revision: number;
  status: 'pending' | 'processing' | 'sent' | 'cancelled' | 'failed';
  scheduledForMs: number;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  lastTrackingFingerprint: string;
  createdAt: string;
  updatedAt: string;
  sentAt: string | null;
  cancelledAt: string | null;
  nextRetryAtMs: number | null;
}

export interface MongoCollections {
  users: Collection<UserDoc>;
  sessions: Collection<SessionDoc>;
  emailOtps: Collection<EmailOtpDoc>;
  addresses: Collection<AddressDoc>;
  products: Collection<ProductDoc>;
  productVariants: Collection<ProductVariantDoc>;
  orders: Collection<OrderDoc>;
  orderItems: Collection<OrderItemDoc>;
  payments: Collection<PaymentDoc>;
  webhookEvents: Collection<WebhookEventDoc>;
  reviews: Collection<ReviewDoc>;
  reviewSnoozes: Collection<ReviewSnoozeDoc>;
  cartItems: Collection<CartItemDoc>;
  adminAuditLogs: Collection<AdminAuditLogDoc>;
  storeSettings: Collection<StoreSettingsDoc>;
  rateLimits: Collection<RateLimitDoc>;
  operationLocks: Collection<OperationLockDoc>;
  cleanupRuns: Collection<CleanupRunDoc>;
  systemStorageSnapshots: Collection<SystemStorageSnapshotDoc>;
  systemAlerts: Collection<SystemAlertDoc>;
  backupRecords: Collection<BackupRecordDoc>;
  storeVisits: Collection<StoreVisitDoc>;
  categories: Collection<CategoryDoc>;
  mediaAssets: Collection<MediaAssetDoc>;
  stockHistory: Collection<StockHistoryDoc>;
  scheduledEmails: Collection<ScheduledEmailDoc>;
  analyticsDailyVisitors: Collection<AnalyticsDailyVisitorDoc>;
  analyticsDailySummary: Collection<AnalyticsDailySummaryDoc>;
  analyticsMetricBatches: Collection<AnalyticsMetricBatchDoc>;
}

export function getMongoCollections(db: Db): MongoCollections {
  return {
    users: db.collection<UserDoc>(COLLECTION_NAMES.users),
    sessions: db.collection<SessionDoc>(COLLECTION_NAMES.sessions),
    emailOtps: db.collection<EmailOtpDoc>(COLLECTION_NAMES.emailOtps),
    addresses: db.collection<AddressDoc>(COLLECTION_NAMES.addresses),
    products: db.collection<ProductDoc>(COLLECTION_NAMES.products),
    productVariants: db.collection<ProductVariantDoc>(COLLECTION_NAMES.productVariants),
    orders: db.collection<OrderDoc>(COLLECTION_NAMES.orders),
    orderItems: db.collection<OrderItemDoc>(COLLECTION_NAMES.orderItems),
    payments: db.collection<PaymentDoc>(COLLECTION_NAMES.payments),
    webhookEvents: db.collection<WebhookEventDoc>(COLLECTION_NAMES.webhookEvents),
    reviews: db.collection<ReviewDoc>(COLLECTION_NAMES.reviews),
    reviewSnoozes: db.collection<ReviewSnoozeDoc>(COLLECTION_NAMES.reviewSnoozes),
    cartItems: db.collection<CartItemDoc>(COLLECTION_NAMES.cartItems),
    adminAuditLogs: db.collection<AdminAuditLogDoc>(COLLECTION_NAMES.adminAuditLogs),
    storeSettings: db.collection<StoreSettingsDoc>(COLLECTION_NAMES.storeSettings),
    rateLimits: db.collection<RateLimitDoc>(COLLECTION_NAMES.rateLimits),
    operationLocks: db.collection<OperationLockDoc>(COLLECTION_NAMES.operationLocks),
    cleanupRuns: db.collection<CleanupRunDoc>(COLLECTION_NAMES.cleanupRuns),
    systemStorageSnapshots: db.collection<SystemStorageSnapshotDoc>(
      COLLECTION_NAMES.systemStorageSnapshots
    ),
    systemAlerts: db.collection<SystemAlertDoc>(COLLECTION_NAMES.systemAlerts),
    backupRecords: db.collection<BackupRecordDoc>(COLLECTION_NAMES.backupRecords),
    storeVisits: db.collection<StoreVisitDoc>(COLLECTION_NAMES.storeVisits),
    categories: db.collection<CategoryDoc>(COLLECTION_NAMES.categories),
    mediaAssets: db.collection<MediaAssetDoc>(COLLECTION_NAMES.mediaAssets),
    stockHistory: db.collection<StockHistoryDoc>(COLLECTION_NAMES.stockHistory),
    scheduledEmails: db.collection<ScheduledEmailDoc>(COLLECTION_NAMES.scheduledEmails),
    analyticsDailyVisitors: db.collection<AnalyticsDailyVisitorDoc>(
      COLLECTION_NAMES.analyticsDailyVisitors
    ),
    analyticsDailySummary: db.collection<AnalyticsDailySummaryDoc>(
      COLLECTION_NAMES.analyticsDailySummary
    ),
    analyticsMetricBatches: db.collection<AnalyticsMetricBatchDoc>(
      COLLECTION_NAMES.analyticsMetricBatches
    ),
  };
}
