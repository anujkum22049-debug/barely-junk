import { apiRequest } from './apiClient';
import {
  AdminAnalysisReport,
  AdminAuditLogItem,
  AdminBackupRecordItem,
  AdminCategoryItem,
  AdminCleanupRunItem,
  AdminCustomerDetail,
  AdminCustomerSummary,
  AdminInventoryVariantItem,
  AdminOverviewMetrics,
  AdminPaginationMeta,
  AdminRefundOrderSummary,
  AdminStockHistoryItem,
  AdminSystemAlertItem,
  AdminSystemHealthSnapshot,
  BackupProvider,
  CleanupScopeOption,
  DietaryTag,
  NutritionRow,
  Order,
  OrderStatus,
  PackSize,
  Product,
  ProductRatingSnapshot,
  ProductReview,
  ProductReviewSummary,
  RepeatCustomersResponse,
  ReviewStatus,
  StoreSettings,
} from '../types';

export interface AdminReviewItem extends ProductReview {
  productName?: string;
}

export interface CreateAdminProductVariantInput {
  price: number;
  mrp: number;
  stockCount?: number;
  isAvailable?: boolean;
}

export interface CreateAdminProductRequest {
  name: string;
  shortName: string;
  category: string;
  subcategory?: string;
  shortDescription: string;
  fullDescription: string;
  ingredients: string;
  image: string;
  gallery?: string[];
  defaultSize?: PackSize;
  inStock: boolean;
  isActive: boolean;
  isBestSeller: boolean;
  isNew: boolean;
  popularityScore: number;
  dietary: DietaryTag[];
  nutrition: NutritionRow[];
  variants: Record<PackSize, CreateAdminProductVariantInput>;
}

export interface AdminOverviewQueryOptions {
  range?: 'today' | 'yesterday' | '7d' | '30d' | '90d' | 'custom';
  startDate?: string;
  endDate?: string;
  month?: string;
}

export function fetchAdminOverview(
  optionsOrSignal?: AbortSignal | AdminOverviewQueryOptions,
  maybeSignal?: AbortSignal
): Promise<{ metrics: AdminOverviewMetrics; analysis?: AdminAnalysisReport }> {
  const isSignal =
    optionsOrSignal &&
    typeof optionsOrSignal === 'object' &&
    'aborted' in optionsOrSignal;
  const opts = isSignal ? undefined : optionsOrSignal;
  const signal = isSignal ? (optionsOrSignal as AbortSignal) : maybeSignal;
  const params = new URLSearchParams();
  if (opts?.range) params.set('range', opts.range);
  if (opts?.range === 'custom') {
    if (opts.startDate) params.set('startDate', opts.startDate);
    if (opts.endDate) params.set('endDate', opts.endDate);
  }
  if (opts?.month) params.set('month', opts.month);
  const qs = params.toString();

  return apiRequest<{ metrics: AdminOverviewMetrics; analysis?: AdminAnalysisReport }>(
    `/api/admin/overview${qs ? `?${qs}` : ''}`,
    {
      method: 'GET',
      signal,
    }
  );
}

export function fetchAdminOrders(
  optionsOrSignal?:
    | AbortSignal
    | { page?: number; limit?: number; status?: string; search?: string },
  maybeSignal?: AbortSignal
): Promise<{ orders: Order[]; pagination?: AdminPaginationMeta }> {
  const isSignal =
    optionsOrSignal &&
    typeof optionsOrSignal === 'object' &&
    'aborted' in optionsOrSignal;
  const opts = isSignal ? undefined : optionsOrSignal;
  const signal = isSignal ? (optionsOrSignal as AbortSignal) : maybeSignal;
  const params = new URLSearchParams();
  if (opts?.page) params.set('page', String(opts.page));
  if (opts?.limit) params.set('limit', String(opts.limit));
  if (opts?.status && opts.status !== 'All') params.set('status', opts.status);
  if (opts?.search?.trim()) params.set('search', opts.search.trim());
  const qs = params.toString();

  return apiRequest<{ orders: Order[]; pagination?: AdminPaginationMeta }>(
    `/api/admin/orders${qs ? `?${qs}` : ''}`,
    {
      method: 'GET',
      signal,
    }
  );
}

export function updateAdminOrderStatus(
  orderId: string,
  status: OrderStatus,
  tracking?: {
    trackingCourier?: string;
    trackingNumber?: string;
    trackingUrl?: string;
  }
): Promise<{ order: Order }> {
  return apiRequest<{ order: Order }>(
    `/api/admin/orders/${encodeURIComponent(orderId)}/status`,
    {
      method: 'PATCH',
      body: {
        status,
        ...(tracking?.trackingCourier !== undefined
          ? { trackingCourier: tracking.trackingCourier }
          : {}),
        ...(tracking?.trackingNumber !== undefined
          ? { trackingNumber: tracking.trackingNumber }
          : {}),
        ...(tracking?.trackingUrl !== undefined
          ? { trackingUrl: tracking.trackingUrl }
          : {}),
      },
    }
  );
}

export function resolveAdminOrderShortage(
  orderId: string
): Promise<{ order: Order }> {
  return apiRequest<{ order: Order }>(
    `/api/admin/orders/${encodeURIComponent(orderId)}/resolve-shortage`,
    {
      method: 'POST',
    }
  );
}

export function cancelAdminOrder(
  orderId: string,
  reason: string,
  refundRemaining = true
): Promise<{ order: Order; restoredUnits: number; refundId?: string }> {
  return apiRequest<{ order: Order; restoredUnits: number; refundId?: string }>(
    `/api/admin/orders/${encodeURIComponent(orderId)}/cancel`,
    {
      method: 'POST',
      body: { reason, refundRemaining },
    }
  );
}

export function issueAdminOrderRefund(
  orderId: string,
  payload:
    | number
    | { mode: 'full'; reason?: string }
    | { mode: 'partial'; amountRupees: number; reason?: string },
  legacyReason?: string
): Promise<{
  order: Order;
  refundId?: string;
  refundMode?: 'full' | 'partial';
  ledgerStatus?: 'PENDING' | 'ONHOLD' | 'SUCCESS' | 'FAILED' | 'CANCELLED';
  displayStatus?: string | null;
  reconciled?: boolean;
}> {
  const body =
    typeof payload === 'number'
      ? { mode: 'partial' as const, amountRupees: payload, reason: legacyReason }
      : payload.mode === 'full'
        ? { mode: 'full' as const, reason: payload.reason }
        : { mode: 'partial' as const, amountRupees: payload.amountRupees, reason: payload.reason };
  return apiRequest(
    `/api/admin/orders/${encodeURIComponent(orderId)}/refund`,
    {
      method: 'POST',
      body,
    }
  );
}

export function reconcileAdminOrderRefund(
  orderId: string,
  refundId?: string
): Promise<{ order: Order; refundId: string; gatewayStatus: string }> {
  return apiRequest<{ order: Order; refundId: string; gatewayStatus: string }>(
    `/api/admin/orders/${encodeURIComponent(orderId)}/refund/reconcile`,
    {
      method: 'POST',
      body: refundId ? { refundId } : {},
    }
  );
}

export function fetchAdminRefunds(
  optionsOrSignal?:
    | AbortSignal
    | { page?: number; limit?: number; filter?: string; search?: string },
  maybeSignal?: AbortSignal
): Promise<{ refunds: AdminRefundOrderSummary[]; pagination?: AdminPaginationMeta }> {
  const isSignal =
    optionsOrSignal &&
    typeof optionsOrSignal === 'object' &&
    'aborted' in optionsOrSignal;
  const opts = isSignal ? undefined : optionsOrSignal;
  const signal = isSignal ? (optionsOrSignal as AbortSignal) : maybeSignal;
  const params = new URLSearchParams();
  if (opts?.page) params.set('page', String(opts.page));
  if (opts?.limit) params.set('limit', String(opts.limit));
  if (opts?.filter && opts.filter !== 'All') params.set('filter', opts.filter);
  if (opts?.search?.trim()) params.set('search', opts.search.trim());
  const qs = params.toString();

  return apiRequest<{ refunds: AdminRefundOrderSummary[]; pagination?: AdminPaginationMeta }>(
    `/api/admin/refunds${qs ? `?${qs}` : ''}`,
    {
      method: 'GET',
      signal,
    }
  );
}

export function fetchAdminProducts(
  signal?: AbortSignal
): Promise<{ products: Product[] }> {
  return apiRequest<{ products: Product[] }>('/api/admin/products', {
    method: 'GET',
    signal,
    cache: 'no-store',
  });
}

export function createAdminProduct(
  payload: CreateAdminProductRequest
): Promise<{ product: Product }> {
  return apiRequest<{ product: Product }>('/api/admin/products', {
    method: 'POST',
    body: payload,
  });
}

export function updateAdminProduct(
  productId: string,
  patch: {
    inStock?: boolean;
    isActive?: boolean;
    name?: string;
    shortName?: string;
    category?: string;
    subcategory?: string | null;
    shortDescription?: string;
    fullDescription?: string;
    ingredients?: string;
    image?: string;
    productLineImage?: string | null;
    gallery?: string[];
    defaultSize?: PackSize;
    isBestSeller?: boolean;
    isNew?: boolean;
    popularityScore?: number;
    dietary?: DietaryTag[];
    nutrition?: NutritionRow[];
    prices?: Partial<Product['prices']>;
    variantStock?: Partial<Record<PackSize, number>>;
    variantAvailability?: Partial<Record<PackSize, boolean>>;
    removePackSizes?: PackSize[];
  }
): Promise<{ product: Product }> {
  return apiRequest<{ product: Product }>(
    `/api/admin/products/${encodeURIComponent(productId)}`,
    {
      method: 'PATCH',
      body: patch,
    }
  );
}

export function deleteAdminProduct(
  productId: string
): Promise<{ deleted: true; productId: string }> {
  return apiRequest<{ deleted: true; productId: string }>(
    `/api/admin/products/${encodeURIComponent(productId)}`,
    {
      method: 'DELETE',
    }
  );
}

export function uploadAdminMedia(payload: {
  mimeType: string;
  dataBase64: string;
}): Promise<{
  id: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  deduplicated: boolean;
}> {
  return apiRequest('/api/admin/media', {
    method: 'POST',
    body: payload,
  });
}

export function fetchAdminCategories(
  signal?: AbortSignal
): Promise<{ categories: AdminCategoryItem[] }> {
  return apiRequest<{ categories: AdminCategoryItem[] }>('/api/admin/categories', {
    method: 'GET',
    signal,
    cache: 'no-store',
  });
}

export function createAdminCategory(payload: {
  name: string;
  subcategories?: string[];
}): Promise<{ category: AdminCategoryItem }> {
  return apiRequest<{ category: AdminCategoryItem }>('/api/admin/categories', {
    method: 'POST',
    body: payload,
  });
}

export function renameAdminCategory(
  categoryId: string,
  name: string
): Promise<{ category: AdminCategoryItem }> {
  return apiRequest<{ category: AdminCategoryItem }>(
    `/api/admin/categories/${encodeURIComponent(categoryId)}`,
    {
      method: 'PATCH',
      body: { name },
    }
  );
}

export function deleteAdminCategory(
  categoryId: string
): Promise<{ deleted: true; categoryId: string }> {
  return apiRequest<{ deleted: true; categoryId: string }>(
    `/api/admin/categories/${encodeURIComponent(categoryId)}`,
    {
      method: 'DELETE',
    }
  );
}

export function addAdminSubcategory(
  categoryId: string,
  name: string
): Promise<{ category: AdminCategoryItem }> {
  return apiRequest<{ category: AdminCategoryItem }>(
    `/api/admin/categories/${encodeURIComponent(categoryId)}/subcategories`,
    {
      method: 'POST',
      body: { name },
    }
  );
}

export function renameAdminSubcategory(
  categoryId: string,
  oldName: string,
  newName: string
): Promise<{ category: AdminCategoryItem }> {
  return apiRequest<{ category: AdminCategoryItem }>(
    `/api/admin/categories/${encodeURIComponent(categoryId)}/subcategories`,
    {
      method: 'PATCH',
      body: { oldName, newName },
    }
  );
}

export function deleteAdminSubcategory(
  categoryId: string,
  name: string
): Promise<{ category: AdminCategoryItem }> {
  return apiRequest<{ category: AdminCategoryItem }>(
    `/api/admin/categories/${encodeURIComponent(categoryId)}/subcategories`,
    {
      method: 'DELETE',
      body: { name },
    }
  );
}

export function fetchAdminReviews(
  signal?: AbortSignal
): Promise<{ reviews: AdminReviewItem[] }> {
  return apiRequest<{ reviews: AdminReviewItem[] }>('/api/admin/reviews', {
    method: 'GET',
    signal,
  });
}

export function moderateAdminReview(
  reviewId: string,
  status: ReviewStatus,
  moderationNote?: string
): Promise<{
  review: ProductReview;
  summary?: ProductReviewSummary;
  productRating?: ProductRatingSnapshot;
}> {
  return apiRequest<{
    review: ProductReview;
    summary?: ProductReviewSummary;
    productRating?: ProductRatingSnapshot;
  }>(
    `/api/admin/reviews/${encodeURIComponent(reviewId)}`,
    {
      method: 'PATCH',
      body: { status, moderationNote },
    }
  );
}

export function fetchAdminInventory(
  signal?: AbortSignal
): Promise<{
  variants: AdminInventoryVariantItem[];
  lowStockThreshold: number;
  stockHistory: AdminStockHistoryItem[];
}> {
  return apiRequest<{
    variants: AdminInventoryVariantItem[];
    lowStockThreshold: number;
    stockHistory: AdminStockHistoryItem[];
  }>('/api/admin/inventory', {
    method: 'GET',
    signal,
  });
}

export function updateAdminInventoryThreshold(
  lowStockThreshold: number
): Promise<{ lowStockThreshold: number }> {
  return apiRequest<{ lowStockThreshold: number }>('/api/admin/inventory/threshold', {
    method: 'PATCH',
    body: { lowStockThreshold },
  });
}

export function adjustAdminInventoryVariant(
  variantId: string,
  payload: {
    mode: 'set' | 'adjust' | 'availability';
    quantity?: number;
    isAvailable?: boolean;
    reason?: string;
  }
): Promise<{
  variant: AdminInventoryVariantItem;
  adjustment: { variantId: string; previousStock: number; newStockCount: number };
}> {
  return apiRequest(
    `/api/admin/inventory/${encodeURIComponent(variantId)}`,
    {
      method: 'PATCH',
      body: payload,
    }
  );
}

export function fetchAdminCustomers(
  optionsOrSignal?:
    | AbortSignal
    | { page?: number; limit?: number; filter?: string; search?: string },
  maybeSignal?: AbortSignal
): Promise<{ customers: AdminCustomerSummary[]; pagination?: AdminPaginationMeta }> {
  const isSignal =
    optionsOrSignal &&
    typeof optionsOrSignal === 'object' &&
    'aborted' in optionsOrSignal;
  const opts = isSignal ? undefined : optionsOrSignal;
  const signal = isSignal ? (optionsOrSignal as AbortSignal) : maybeSignal;
  const params = new URLSearchParams();
  if (opts?.page) params.set('page', String(opts.page));
  if (opts?.limit) params.set('limit', String(opts.limit));
  if (opts?.filter && opts.filter !== 'All') params.set('filter', opts.filter);
  if (opts?.search?.trim()) params.set('search', opts.search.trim());
  const qs = params.toString();

  return apiRequest<{ customers: AdminCustomerSummary[]; pagination?: AdminPaginationMeta }>(
    `/api/admin/customers${qs ? `?${qs}` : ''}`,
    {
      method: 'GET',
      signal,
    }
  );
}

export function fetchAdminCustomerDetail(
  customerId: string,
  signal?: AbortSignal
): Promise<AdminCustomerDetail> {
  return apiRequest<AdminCustomerDetail>(
    `/api/admin/customers/${encodeURIComponent(customerId)}`,
    {
      method: 'GET',
      signal,
    }
  );
}

export function fetchAdminAuditLogs(
  signal?: AbortSignal
): Promise<{ auditLogs: AdminAuditLogItem[] }> {
  return apiRequest<{ auditLogs: AdminAuditLogItem[] }>('/api/admin/audit-logs', {
    method: 'GET',
    signal,
  });
}

export function clearAllAdminAuditLogs(): Promise<{ deletedCount: number }> {
  return apiRequest<{ deletedCount: number }>('/api/admin/audit-logs', {
    method: 'DELETE',
  });
}

export function deleteAdminAuditLog(
  id: string
): Promise<{ deleted: boolean; id: string }> {
  return apiRequest<{ deleted: boolean; id: string }>(
    `/api/admin/audit-logs/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    }
  );
}

export function fetchAdminStoreSettings(
  signal?: AbortSignal
): Promise<{
  settings: StoreSettings;
  cashfreeConfigured?: boolean;
  cashfreeEnvironment?: 'production' | 'unconfigured';
}> {
  return apiRequest<{
    settings: StoreSettings;
    cashfreeConfigured?: boolean;
    cashfreeEnvironment?: 'production' | 'unconfigured';
  }>('/api/admin/settings', {
    method: 'GET',
    signal,
  });
}

export function updateAdminStoreSettings(settings: StoreSettings): Promise<{
  settings: StoreSettings;
  cashfreeConfigured?: boolean;
  cashfreeEnvironment?: 'production' | 'unconfigured';
}> {
  return apiRequest<{
    settings: StoreSettings;
    cashfreeConfigured?: boolean;
    cashfreeEnvironment?: 'production' | 'unconfigured';
  }>('/api/admin/settings', {
    method: 'PATCH',
    body: settings,
  });
}

export function fetchAdminSystemHealth(
  signal?: AbortSignal
): Promise<AdminSystemHealthSnapshot> {
  return apiRequest<AdminSystemHealthSnapshot>('/api/admin/system-health', {
    method: 'GET',
    signal,
  });
}

export function previewAdminCleanup(
  scope: CleanupScopeOption
): Promise<{ preview: AdminCleanupRunItem; stepResults: Record<string, unknown> }> {
  return apiRequest<{ preview: AdminCleanupRunItem; stepResults: Record<string, unknown> }>(
    '/api/admin/system-health/preview',
    {
      method: 'POST',
      body: { scope },
    }
  );
}

export function runAdminCleanup(
  scope: CleanupScopeOption
): Promise<{ run: AdminCleanupRunItem; stepResults: Record<string, unknown> }> {
  return apiRequest<{ run: AdminCleanupRunItem; stepResults: Record<string, unknown> }>(
    '/api/admin/system-health/run',
    {
      method: 'POST',
      body: { scope, confirm: true },
    }
  );
}

export function acknowledgeAdminSystemAlert(
  alertId: string
): Promise<{ alert: AdminSystemAlertItem }> {
  return apiRequest<{ alert: AdminSystemAlertItem }>(
    `/api/admin/system-health/alerts/${encodeURIComponent(alertId)}/acknowledge`,
    {
      method: 'POST',
    }
  );
}

export function recordAdminBackupCheckpoint(payload: {
  backupType: 'daily' | 'weekly' | 'monthly' | 'pitr_checkpoint';
  provider: BackupProvider;
  status: 'verified' | 'failed' | 'pending_setup';
  encryptedAtRest: boolean;
  sizeBytes: number;
  retentionDays?: number;
  locationHint: string;
  notes: string;
}): Promise<{ backup: AdminBackupRecordItem }> {
  return apiRequest<{ backup: AdminBackupRecordItem }>('/api/admin/system-health/backups', {
    method: 'POST',
    body: payload,
  });
}

export function fetchAdminRepeatCustomers(
  options: {
    page?: number;
    limit?: number;
    minOrders?: 1 | 2;
    search?: string;
  } = {},
  signal?: AbortSignal
): Promise<RepeatCustomersResponse> {
  const params = new URLSearchParams();
  if (options.page) params.set('page', String(options.page));
  if (options.limit) params.set('limit', String(options.limit));
  if (options.minOrders) params.set('minOrders', String(options.minOrders));
  if (options.search?.trim()) params.set('search', options.search.trim());
  const qs = params.toString();
  return apiRequest<RepeatCustomersResponse>(
    `/api/admin/repeat-customers${qs ? `?${qs}` : ''}`,
    { method: 'GET', signal }
  );
}
