import { apiRequest } from './apiClient';
import {
  AdminAuditLogItem,
  AdminCustomerDetail,
  AdminCustomerSummary,
  AdminInventoryVariantItem,
  AdminOverviewMetrics,
  AdminRefundOrderSummary,
  DietaryTag,
  NutritionRow,
  Order,
  OrderStatus,
  PackSize,
  Product,
  ProductReview,
  ReviewStatus,
  StoreSettings,
} from '../types';

export interface AdminReviewItem extends ProductReview {
  productName?: string;
}

export interface CreateAdminProductVariantInput {
  price: number;
  mrp: number;
  stockCount: number;
  isAvailable: boolean;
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
  defaultSize: PackSize;
  inStock: boolean;
  isActive: boolean;
  isBestSeller: boolean;
  isNew: boolean;
  popularityScore: number;
  dietary: DietaryTag[];
  nutrition: NutritionRow[];
  variants: Record<PackSize, CreateAdminProductVariantInput>;
}

export function fetchAdminOverview(
  signal?: AbortSignal
): Promise<{ metrics: AdminOverviewMetrics }> {
  return apiRequest<{ metrics: AdminOverviewMetrics }>('/api/admin/overview', {
    method: 'GET',
    signal,
  });
}

export function fetchAdminOrders(
  signal?: AbortSignal
): Promise<{ orders: Order[] }> {
  return apiRequest<{ orders: Order[] }>('/api/admin/orders', {
    method: 'GET',
    signal,
  });
}

export function updateAdminOrderStatus(
  orderId: string,
  status: OrderStatus
): Promise<{ order: Order }> {
  return apiRequest<{ order: Order }>(
    `/api/admin/orders/${encodeURIComponent(orderId)}/status`,
    {
      method: 'PATCH',
      body: { status },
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
  amountRupees: number,
  reason?: string
): Promise<{ order: Order }> {
  return apiRequest<{ order: Order }>(
    `/api/admin/orders/${encodeURIComponent(orderId)}/refund`,
    {
      method: 'POST',
      body: { amountRupees, reason },
    }
  );
}

export function fetchAdminRefunds(
  signal?: AbortSignal
): Promise<{ refunds: AdminRefundOrderSummary[] }> {
  return apiRequest<{ refunds: AdminRefundOrderSummary[] }>('/api/admin/refunds', {
    method: 'GET',
    signal,
  });
}

export function fetchAdminProducts(
  signal?: AbortSignal
): Promise<{ products: Product[] }> {
  return apiRequest<{ products: Product[] }>('/api/admin/products', {
    method: 'GET',
    signal,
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
): Promise<{ review: ProductReview }> {
  return apiRequest<{ review: ProductReview }>(
    `/api/admin/reviews/${encodeURIComponent(reviewId)}`,
    {
      method: 'PATCH',
      body: { status, moderationNote },
    }
  );
}

export function fetchAdminInventory(
  signal?: AbortSignal
): Promise<{ variants: AdminInventoryVariantItem[]; lowStockThreshold: number }> {
  return apiRequest<{ variants: AdminInventoryVariantItem[]; lowStockThreshold: number }>(
    '/api/admin/inventory',
    {
      method: 'GET',
      signal,
    }
  );
}

export function adjustAdminInventoryVariant(
  variantId: string,
  payload: {
    mode: 'set' | 'adjust';
    quantity: number;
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
  signal?: AbortSignal
): Promise<{ customers: AdminCustomerSummary[] }> {
  return apiRequest<{ customers: AdminCustomerSummary[] }>('/api/admin/customers', {
    method: 'GET',
    signal,
  });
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

export function fetchAdminStoreSettings(
  signal?: AbortSignal
): Promise<{ settings: StoreSettings; razorpayConfigured?: boolean }> {
  return apiRequest<{ settings: StoreSettings; razorpayConfigured?: boolean }>(
    '/api/admin/settings',
    {
      method: 'GET',
      signal,
    }
  );
}

export function updateAdminStoreSettings(
  settings: StoreSettings
): Promise<{ settings: StoreSettings; razorpayConfigured?: boolean }> {
  return apiRequest<{ settings: StoreSettings; razorpayConfigured?: boolean }>(
    '/api/admin/settings',
    {
      method: 'PATCH',
      body: settings,
    }
  );
}
