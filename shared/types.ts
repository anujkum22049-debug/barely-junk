export type PageRoute =
  | 'home'
  | 'shop'
  | 'product'
  | 'cart'
  | 'auth'
  | 'checkout'
  | 'order-success'
  | 'orders'
  | 'addresses'
  | 'reviews'
  | 'support'
  | 'privacy-policy'
  | 'terms'
  | 'refund-policy'
  | 'shipping-policy'
  | 'account'
  | 'admin';

export type ProductCategory = string;

export type PackSize = string;

export type DietaryTag = 'Vegetarian' | 'Gluten Free' | 'High Protein';

export interface NutritionRow {
  label: string;
  per100g: string;
}

export interface Product {
  id: string;
  slug: string;
  name: string;
  shortName: string;
  category: ProductCategory;
  subcategory?: string;
  inStock?: boolean;
  isActive?: boolean;
  shortDescription: string;
  fullDescription: string;
  ingredients: string;
  image: string;
  productLineImage?: string;
  gallery: string[];
  prices: Record<PackSize, { price: number; mrp: number }>;
  availableSizes: PackSize[];
  defaultSize: PackSize;
  isBestSeller: boolean;
  popularityScore: number;
  isNew?: boolean;
  dietary: DietaryTag[];
  nutrition: NutritionRow[];
  variantStock?: Record<PackSize, number>;
  variantAvailability?: Record<PackSize, boolean>;
  averageRating?: number;
  reviewCount?: number;
}

export interface CartItem {
  productId: string;
  packSize: PackSize;
  quantity: number;
}

export interface Address {
  id: string;
  fullName: string;
  phone: string;
  pincode: string;
  houseBuilding: string;
  streetArea: string;
  landmark?: string;
  city: string;
  state: string;
  label: 'Home' | 'Work' | 'Other';
  isDefault?: boolean;
  line1?: string;
}

export type PaymentMethod = 'Online Payment';
/** Preserves backward-compatible read support for any pre-existing historical COD orders */
export type OrderPaymentMethod = 'Online Payment' | 'Cash on Delivery';

export type OrderStatus =
  | 'Order Placed'
  | 'Processing'
  | 'Dispatched'
  | 'Completed'
  | 'Cancelled';

export type InventoryStatus = 'reserved' | 'released' | 'shortage' | 'not_deducted';

export interface OrderStockShortageItem {
  productId: string;
  variantId?: string | null;
  name: string;
  packSize: PackSize;
  requestedQty: number;
  reservedQty: number;
  shortageQty: number;
}

export type PaymentStatus =
  | 'Pending'
  | 'Paid'
  | 'Failed'
  | 'Partially Refunded'
  | 'Refunded'
  | 'NOT CHARGED';

export type RefundStatus =
  | 'None'
  | 'Initiated'
  | 'Partially Processed'
  | 'Processed'
  | 'Failed';

export type RefundType = 'None' | 'Partial' | 'Full';

export type RefundLedgerStatus =
  | 'PENDING'
  | 'ONHOLD'
  | 'SUCCESS'
  | 'FAILED'
  | 'CANCELLED';

export type RefundLedgerSource =
  | 'admin'
  | 'admin_cancel'
  | 'customer_cancel'
  | 'webhook';

export interface RefundLedgerEntry {
  refundId: string;
  cfRefundId?: string | null;
  amountPaise: number;
  status: RefundLedgerStatus;
  source: RefundLedgerSource;
  reason?: string | null;
  arn?: string | null;
  actorEmail?: string | null;
  createdAt: string;
  updatedAt: string;
  settledAt?: string | null;
  lastEventCreatedAt?: number | null;
}

export type GatewayLifecycleStatus =
  | 'created'
  | 'ACTIVE'
  | 'PAID'
  | 'SUCCESS'
  | 'PENDING'
  | 'FAILED'
  | 'USER_DROPPED'
  | 'CANCELLED'
  | 'authorized'
  | 'captured'
  | 'failed'
  | 'refunded';

export type PaymentGatewayProvider = 'cashfree' | 'razorpay';

export type PaymentCurrency = 'INR';

export interface PaymentInfo {
  paymentId: string;
  orderId: string;
  paymentGateway?: PaymentGatewayProvider;
  cashfreeOrderId?: string | null;
  cfOrderId?: string | null;
  cashfreePaymentId?: string | null;
  /** Historical read-only fields retained only for legacy pre-migration orders */
  razorpayOrderId?: string | null;
  razorpayPaymentId?: string | null;
  paymentMethod: OrderPaymentMethod;
  /** Optional channel reported by Cashfree / backend (e.g. upi, card, netbanking) */
  paymentChannel?: string;
  /** Gateway lifecycle state reported by backend; Paid requires verified capture */
  gatewayStatus?: GatewayLifecycleStatus;
  paymentStatus: PaymentStatus;
  refundStatus?: RefundStatus;
  refundType?: RefundType;
  /** Cumulative refunded amount stored in integer paise */
  refundedAmount?: number;
  lastRefundId?: string | null;
  pendingRefundId?: string | null;
  pendingRefundAmountPaise?: number | null;
  pendingRefundReason?: string | null;
  pendingRefundCreatedAt?: string | null;
  /** Durable per-refund ledger independent of admin audit logs */
  refundRecords?: RefundLedgerEntry[];
  /** Last processed webhook idempotency/event ID & epoch timestamp (seconds) for monotonic safety */
  lastWebhookEventId?: string;
  lastEventCreatedAt?: number;
  verifiedAt?: string;
  /** Monetary amount stored in integer paise (e.g., 33900 = ₹339.00) */
  amount: number;
  currency: PaymentCurrency;
  createdAt: string;
  updatedAt: string;
  isDemoPayment?: boolean;
  /** Historical read-only flag retained for legacy test orders */
  isTestPayment?: boolean;
}

export interface OrderItemSnapshot {
  productId: string;
  name: string;
  image: string;
  packSize: PackSize;
  quantity: number;
  unitPrice: number;
}

export interface Order {
  id: string;
  userId?: string;
  customerName?: string;
  customerEmail?: string;
  customerPhone?: string;
  placedAt: string;
  createdAt?: string;
  updatedAt?: string;
  completedAt?: string;
  cancelledAt?: string;
  cancellationReason?: string;
  status: OrderStatus;
  inventoryStatus?: InventoryStatus;
  reservationExpiresAt?: string;
  stockShortage?: OrderStockShortageItem[];
  items: OrderItemSnapshot[];
  subtotal: number;
  tax?: number;
  gstRatePercent?: number;
  hsnCode?: string;
  gstMode?: 'disabled' | 'inclusive' | 'exclusive';
  deliveryFee: number;
  handlingFee?: number;
  total: number;
  currency?: PaymentCurrency;
  address: Address;
  paymentMethod: OrderPaymentMethod;
  paymentStatus?: PaymentStatus;
  payment?: PaymentInfo;
  trackingCourier?: string;
  trackingNumber?: string;
  trackingUrl?: string;
  dispatchedAt?: string;
  isDemoOrder?: boolean;
  isTestOrder?: boolean;
}

export type UserRole = 'customer' | 'admin';

export type AuthProviderType = 'email-otp' | 'google';

export interface UserProfile {
  id?: string;
  name: string;
  phone: string;
  email: string;
  role?: UserRole;
  providers?: AuthProviderType[];
  adminPanelPath?: string;
}

export interface RegisteredUser {
  id: string;
  name: string;
  email: string;
  phone: string;
  role?: UserRole;
  providers: AuthProviderType[];
  adminPanelPath?: string;
}

export type ReviewStatus = 'Pending' | 'Approved' | 'Rejected';

export type ReviewRating = 1 | 2 | 3 | 4 | 5;

export interface ProductReview {
  id: string;
  productId: string;
  userId: string;
  customerEmail?: string;
  customerName: string;
  orderId: string;
  rating: ReviewRating;
  title?: string;
  comment?: string;
  status: ReviewStatus;
  /** Verified purchase flag MUST only be set by the backend after checking Completed order ownership */
  verifiedPurchase: boolean;
  isDemoReview?: boolean;
  moderationNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProductRatingSnapshot {
  productId: string;
  averageRating: number;
  reviewCount: number;
}

export interface ReviewEligibilityItem {
  productId: string;
  productName: string;
  productImage: string;
  orderId: string;
  orderPlacedAt: string;
  completedAt: string;
  existingReview?: ProductReview;
}

export interface ProductReviewSummary {
  productId: string;
  averageRating: number;
  totalReviews: number;
  distribution: Record<ReviewRating, number>;
  reviews: ProductReview[];
}

export interface StoreSettings {
  storeName: string;
  supportEmail: string;
  supportPhone: string;
  supportHours: string;
  deliveryFeeRupees: number;
  freeDeliveryThresholdRupees: number;
  handlingFeeRupees: number;
  minOrderValueRupees: number;
  onlineReservationTtlMinutes: number;
  lowStockThreshold: number;
  estimatedDispatchHours: number;
  enableOnlinePayment: boolean;
  isStoreOpen: boolean;
  closureNotice: string;
  legalEntityName?: string;
  businessAddress?: string;
  gstin?: string;
  fssaiLicense?: string;
  grievanceOfficerName?: string;
  grievanceOfficerEmail?: string;
  gstEnabled?: boolean;
  gstRatePercent?: number;
  hsnCode?: string;
  pricesIncludeGst?: boolean;
  serviceabilityMode?: 'all' | 'allowlist' | 'blocklist';
  serviceablePincodesText?: string;
  updatedAt?: string;
}

export interface AdminLowStockAlert {
  variantId: string;
  productId: string;
  productName: string;
  shortName: string;
  packSize: PackSize;
  stockCount: number;
  isAvailable: boolean;
  isActive: boolean;
}

export interface AdminMonthlyRevenuePoint {
  monthKey: string;
  label: string;
  revenueRupees: number;
  grossRupees: number;
  refundedRupees: number;
  ordersCount: number;
}

export interface AdminOverviewMetrics {
  totalVisitorsCount: number;
  totalVisitsCount: number;
  totalSalesCount: number;
  totalUnitsSold: number;
  pendingOrdersCount: number;
  totalRevenueRupees: number;
  netRevenueRupees: number;
  grossRevenueRupees: number;
  totalRefundedRupees: number;
  paidOrdersCount: number;
  totalOrdersCount: number;
  ordersByStatus: Record<OrderStatus, number>;
  monthlyRevenues: AdminMonthlyRevenuePoint[];
  pendingReviewsCount: number;
  approvedReviewsCount: number;
  lowStockVariantsCount: number;
  outOfStockVariantsCount: number;
  outOfStockProductsCount: number;
  shortageOrdersCount: number;
  totalCustomersCount: number;
  lowStockThreshold: number;
  lowStockAlerts: AdminLowStockAlert[];
}

export interface AnalyticsTopPageItem {
  path: string;
  views: number;
}

export interface AnalyticsFunnelStage {
  key:
    | 'home_visit'
    | 'category_explore'
    | 'product_view'
    | 'add_to_cart'
    | 'checkout_started'
    | 'order_completed';
  label: string;
  visitors: number;
  percentOfCohort: number;
  conversionFromPrevious: number;
  notProgressedFromStage: number;
  droppedAtStage: number;
}

export interface AnalyticsTopProductItem {
  productId: string;
  productName: string;
  unitsSold: number;
  revenueRupees: number;
}

export interface AnalyticsDailyRevenuePoint {
  day: number;
  dateKey: string;
  label: string;
  ordersCount: number;
  unitsSold: number;
  grossRupees: number;
  refundedRupees: number;
  netRupees: number;
}

export interface AnalyticsSelectedMonthSummary {
  monthKey: string;
  label: string;
  shortLabel: string;
  year: number;
  month: number;
  isCurrentMonth: boolean;
  startDateKey: string;
  endDateKey: string;
  unitsSold: number;
  ordersCount: number;
  refundedOrdersCount: number;
  grossRevenueRupees: number;
  refundedRupees: number;
  netRevenueRupees: number;
  dailyBreakdown: AnalyticsDailyRevenuePoint[];
}

export interface AnalyticsTopEndpointItem {
  endpoint: string;
  count: number;
  errors: number;
  avgResponseMs: number;
}

export interface AdminAnalysisReport {
  dateRange: {
    preset: 'today' | 'yesterday' | '7d' | '30d' | '90d' | 'custom';
    startDateKey: string;
    endDateKey: string;
    label: string;
    daysCount: number;
    timezone: 'Asia/Kolkata';
  };
  traffic: {
    totalVisitorsAllTime: number;
    totalVisitsAllTime: number;
    periodVisitors: number;
    monthlyVisitors: number;
    selectedMonthKey: string;
    selectedMonthLabel: string;
    returningVisitorsAllTime: number;
    returningVisitorsInPeriod: number;
    repeatCustomersAllTime: number;
    repeatCustomersInPeriod: number;
    pageViewsInPeriod: number;
    topPages: AnalyticsTopPageItem[];
  };
  journey: {
    cohortMonthKey: string;
    cohortMonthLabel: string;
    cohortVisitors: number;
    verifiedCompletedOrdersInMonth: number;
    stages: AnalyticsFunnelStage[];
  };
  business: {
    totalUnitsSold: number;
    totalOrdersCount: number;
    qualifyingPaidOrdersCount: number;
    pendingOrdersCount: number;
    placedOrdersCount: number;
    processingOrdersCount: number;
    dispatchedOrdersCount: number;
    completedOrdersCount: number;
    cancelledOrdersCount: number;
    refundedOrdersCount: number;
    grossSalesRupees: number;
    refundedAmountRupees: number;
    netCollectedRevenueRupees: number;
    topSellingProducts: AnalyticsTopProductItem[];
  };
  monthlyRevenue: {
    currentMonthKey: string;
    earliestMonthKey: string;
    selectedMonth: AnalyticsSelectedMonthSummary;
    recentSixMonths: AdminMonthlyRevenuePoint[];
  };
  apiHealth: {
    monitoringSinceDateKey: string | null;
    totalRequests: number;
    successRequests: number;
    error4xxRequests: number;
    error5xxRequests: number;
    failedRequests: number;
    healthCheckRequests: number;
    avgResponseMs: number;
    topEndpoints: AnalyticsTopEndpointItem[];
  };
}


export interface AdminInventoryVariantItem {
  variantId: string;
  productId: string;
  productName: string;
  shortName: string;
  slug: string;
  category: string;
  subcategory?: string;
  image: string;
  productInStock: boolean;
  productIsActive: boolean;
  packSize: PackSize;
  priceRupees: number;
  mrpRupees: number;
  stockCount: number;
  isAvailable: boolean;
}

export interface AdminCategoryItem {
  id: string;
  name: string;
  subcategories: string[];
  productCount: number;
  createdAt: string;
  updatedAt: string;
}

export type StockHistoryActionType =
  | 'add'
  | 'remove'
  | 'set'
  | 'order_deducted'
  | 'order_restored'
  | 'availability';

export interface AdminStockHistoryItem {
  id: string;
  productId: string;
  productName: string;
  subcategory?: string;
  variantId: string;
  packSize: PackSize;
  previousStock: number;
  changeAmount: number;
  newStock: number;
  actionType: StockHistoryActionType;
  reason: string;
  actorEmail?: string;
  orderId?: string;
  createdAt: string;
}

export interface AdminAuditLogItem {
  id: string;
  adminUserId: string;
  adminEmail: string;
  action: string;
  targetType: string;
  targetId: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface AdminCustomerSummary {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  providers: AuthProviderType[];
  createdAt: string;
  orderCount: number;
  paidOrderCount: number;
  totalPaidSpendRupees: number;
  totalRefundedRupees: number;
  lastOrderAt?: string;
}

export interface AdminCustomerDetail {
  customer: AdminCustomerSummary;
  orders: Order[];
}

export interface RepeatCustomerRankingItem {
  rank: number;
  userId: string;
  name: string;
  email: string;
  phone: string;
  paidOrderCount: number;
  repeatTimes: number;
  totalNetSpendRupees: number;
  totalRefundedRupees: number;
  firstOrderAt: string;
  lastOrderAt: string;
  recentOrderIds: string[];
}

export interface RepeatCustomersResponse {
  customers: RepeatCustomerRankingItem[];
  pagination: AdminPaginationMeta;
  summary: {
    matchingCustomersCount: number;
    repeatCustomersAllTime: number;
    totalPaidOrdersCount: number;
    topPaidOrderCount: number;
  };
  minOrders: number;
}

export interface AdminRefundLogEntry {
  id: string;
  orderId: string;
  adminEmail: string;
  action: string;
  refundId?: string;
  amountRupees?: number;
  status?: RefundLedgerStatus;
  source?: RefundLedgerSource;
  arn?: string;
  settledAt?: string;
  reason?: string;
  createdAt: string;
}

export interface AdminRefundOrderSummary {
  order: Order;
  history: AdminRefundLogEntry[];
}

export interface AdminPaginationMeta {
  page: number;
  limit: number;
  totalCount: number;
  totalPages: number;
}

export type CleanupJobStatus = 'success' | 'partial' | 'failed' | 'skipped_locked';

export type CleanupScopeOption =
  | 'all'
  | 'auth'
  | 'checkout'
  | 'logs_webhooks'
  | 'temp_files'
  | 'media_orphans';

export interface AdminCleanupRunItem {
  id: string;
  jobName: string;
  mode: 'execute' | 'dry-run';
  status: CleanupJobStatus;
  recordsScanned: number;
  recordsDeleted: number;
  recordsSkipped: number;
  recordsFailed: number;
  estimatedBytesReclaimed: number;
  durationMs: number;
  details: Record<string, unknown>;
  triggeredBy: string;
  startedAt: string;
  completedAt: string;
}

export interface AdminCleanupScheduleItem {
  jobName: string;
  cadence: 'checkout_2m' | 'hourly' | 'six_hourly' | 'daily' | 'weekly' | 'monthly';
  scope: CleanupScopeOption;
  description: string;
  intervalMs: number;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: CleanupJobStatus | string | null;
  nextRunAt: string | null;
}

export interface AdminDatabaseTableStat {
  tableName: string;
  liveTuples: number;
  deadTuples: number;
  totalBytes: number;
  lastAutovacuum: string | null;
  lastAutoanalyze: string | null;
}

export interface AdminDatabaseHealthSummary {
  connected: boolean;
  databaseSizeBytes: number;
  autovacuumEnabled: boolean;
  activeConnections: number;
  idleConnections: number;
  growthDeltaBytes24h: number | null;
  temporaryRowCounts: Record<string, number>;
  tableStats: AdminDatabaseTableStat[];
}

export interface AdminDiskUsageSummary {
  available: boolean;
  mountPath: string;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  usedPercent: number;
}

export interface AdminSystemAlertItem {
  id: string;
  alertType: string;
  severity: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  metadata: Record<string, unknown>;
  status: 'open' | 'acknowledged' | 'resolved';
  emailNotifiedAt: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export type BackupProvider = 'mongodb_atlas' | 'mongodump' | 'manual_checkpoint';

export interface AdminBackupRecordItem {
  id: string;
  backupType: 'daily' | 'weekly' | 'monthly' | 'pitr_checkpoint';
  provider: BackupProvider;
  status: 'verified' | 'failed' | 'pending_setup';
  encryptedAtRest: boolean;
  sizeBytes: number;
  retentionUntil: string;
  locationHint: string;
  notes: string;
  recordedAt: string;
  verifiedAt: string | null;
}

export interface AdminStorageSnapshotItem {
  id: string;
  dbSizeBytes: number;
  tableCounts: Record<string, number>;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  tempBytesReclaimed: number;
  createdAt: string;
}

export interface AdminProtectedDataCategory {
  tableOrAsset: string;
  description: string;
  policy: string;
}

export interface AdminRetentionPolicyView {
  auth: {
    expiredOtpGraceMinutes: number;
    consumedOtpRetentionMinutes: number;
    registrationTokenMaxAgeMinutes: number;
    expiredSessionGraceMinutes: number;
    revokedSessionRetentionDays: number;
    expiredRateLimitGraceMinutes: number;
    expiredOperationLockGraceMinutes: number;
  };
  checkout: {
    abandonedReservationDefaultMinutes: number;
    sweepIntervalMinutes: number;
  };
  logs: {
    debugLogRetentionDays: number;
    appLogRetentionDays: number;
    apiErrorLogRetentionDays: number;
    failedOtpSecurityEventRetentionDays: number;
    securityEventRetentionDays: number;
    webhookLogRetentionDays: number;
    adminAuditLogMinRetentionDays: number;
    cleanupRunHistoryRetentionDays: number;
    compressRotatedLogsAfterDays: number;
  };
  filesAndMedia: {
    tempUploadRetentionHours: number;
    failedUploadRetentionHours: number;
    tempExportRetentionHours: number;
    failedJobFileRetentionDays: number;
    orphanedMediaGraceHours: number;
  };
  backups: {
    dailyRetentionDays: number;
    weeklyRetentionWeeks: number;
    monthlyRetentionMonths: number;
    pitrMinDays: number;
  };
  deploymentAndThresholds: {
    keepRollbackReleases: number;
    dbSizeWarnMb: number;
    dbSizeCriticalMb: number;
    diskUsageWarnPercent: number;
    diskUsageCriticalPercent: number;
    maxTempAuthRowsWarning: number;
  };
  execution: {
    batchSize: number;
    maxDeletionsPerRun: number;
    maxRetries: number;
    retryBaseDelayMs: number;
    lockTtlMs: number;
    hourlyIntervalMinutes: number;
    sixHourIntervalMinutes: number;
    dailyIntervalHours: number;
    weeklyIntervalDays: number;
    monthlyIntervalDays: number;
  };
}

export interface AdminSystemHealthSnapshot {
  generatedAt: string;
  dbHealth: AdminDatabaseHealthSummary;
  diskUsage: AdminDiskUsageSummary;
  schedules: AdminCleanupScheduleItem[];
  lastRun: AdminCleanupRunItem | null;
  recentRuns: AdminCleanupRunItem[];
  alerts: AdminSystemAlertItem[];
  backups: AdminBackupRecordItem[];
  storageSnapshots: AdminStorageSnapshotItem[];
  retentionPolicy: AdminRetentionPolicyView;
  protectedCategories: AdminProtectedDataCategory[];
}
