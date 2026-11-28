export type PageRoute =
  | 'home'
  | 'shop'
  | 'product'
  | 'cart'
  | 'auth'
  | 'checkout'
  | 'order-success'
  | 'orders'
  | 'reorder'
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

export type PackSize = '50g' | '100g' | '200g';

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
/** Preserves backward-compatible read support for any pre-existing historical COD orders in PostgreSQL */
export type OrderPaymentMethod = 'Online Payment' | 'Cash on Delivery';

export type OrderStatus =
  | 'Order Placed'
  | 'Processing'
  | 'Dispatched'
  | 'Completed'
  | 'Cancelled';

export type InventoryStatus = 'reserved' | 'released' | 'shortage';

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
  | 'Refunded';

export type RefundStatus =
  | 'None'
  | 'Initiated'
  | 'Partially Processed'
  | 'Processed'
  | 'Failed';

export type RefundType = 'None' | 'Partial' | 'Full';

export type RazorpayGatewayStatus =
  | 'created'
  | 'authorized'
  | 'captured'
  | 'failed'
  | 'refunded';

export type PaymentCurrency = 'INR';

export interface PaymentInfo {
  paymentId: string;
  orderId: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  paymentMethod: OrderPaymentMethod;
  /** Optional channel reported by Razorpay / backend (e.g. upi, card, netbanking) */
  paymentChannel?: string;
  /** Gateway lifecycle state reported by backend; Paid requires 'captured' */
  gatewayStatus?: RazorpayGatewayStatus;
  paymentStatus: PaymentStatus;
  refundStatus?: RefundStatus;
  refundType?: RefundType;
  /** Cumulative refunded amount stored in integer paise */
  refundedAmount?: number;
  lastRefundId?: string | null;
  /** Last processed Razorpay webhook event ID & epoch timestamp (seconds) for monotonic safety */
  lastWebhookEventId?: string;
  lastEventCreatedAt?: number;
  verifiedAt?: string;
  /** Monetary amount stored in integer paise (e.g., 33900 = ₹339.00) */
  amount: number;
  currency: PaymentCurrency;
  createdAt: string;
  updatedAt: string;
  isDemoPayment?: boolean;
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
}

export interface RegisteredUser {
  id: string;
  name: string;
  email: string;
  phone: string;
  role?: UserRole;
  providers: AuthProviderType[];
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
  comment: string;
  status: ReviewStatus;
  /** Verified purchase flag MUST only be set by the backend after checking Completed order ownership */
  verifiedPurchase: boolean;
  isDemoReview?: boolean;
  moderationNote?: string;
  createdAt: string;
  updatedAt: string;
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

export interface AdminOverviewMetrics {
  totalRevenueRupees: number;
  netRevenueRupees: number;
  grossRevenueRupees: number;
  totalRefundedRupees: number;
  paidOrdersCount: number;
  totalOrdersCount: number;
  ordersByStatus: Record<OrderStatus, number>;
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

export interface AdminInventoryVariantItem {
  variantId: string;
  productId: string;
  productName: string;
  shortName: string;
  slug: string;
  category: string;
  image: string;
  productInStock: boolean;
  productIsActive: boolean;
  packSize: PackSize;
  priceRupees: number;
  mrpRupees: number;
  stockCount: number;
  isAvailable: boolean;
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

export interface AdminRefundLogEntry {
  id: string;
  orderId: string;
  adminEmail: string;
  action: string;
  refundId?: string;
  amountRupees?: number;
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
