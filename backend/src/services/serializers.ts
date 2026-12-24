import { comparePackSizes } from '../../../shared/packSize.ts';
import { paiseToRupees } from '../../../shared/paymentMath.ts';
import type {
  Address,
  AuthProviderType,
  DietaryTag,
  GatewayLifecycleStatus,
  InventoryStatus,
  NutritionRow,
  Order,
  OrderItemSnapshot,
  OrderStatus,
  OrderStockShortageItem,
  PackSize,
  PaymentGatewayProvider,
  PaymentInfo,
  PaymentMethod,
  PaymentStatus,
  Product,
  ProductReview,
  RefundLedgerEntry,
  RefundStatus,
  RefundType,
  ReviewRating,
  ReviewStatus,
  UserRole,
} from '../../../shared/types.ts';

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface DbUserRow {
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

export function serializeUser(row: DbUserRow) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    role: (row.role === 'admin' ? 'admin' : 'customer') as UserRole,
    providers: safeParseJson<AuthProviderType[]>(row.providersJson, []),
  };
}

export function serializeAddress(row: {
  id: string;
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
}): Address {
  return {
    id: row.id,
    fullName: row.fullName,
    phone: row.phone,
    pincode: row.pincode,
    houseBuilding: row.houseBuilding,
    streetArea: row.streetArea,
    landmark: row.landmark ?? undefined,
    city: row.city,
    state: row.state,
    label: (row.label === 'Work' || row.label === 'Other' ? row.label : 'Home') as Address['label'],
    isDefault: Boolean(row.isDefault),
  };
}

export function serializeProduct(
  productRow: {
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
  },
  variantRows: Array<{
    packSize: string;
    pricePaise: number;
    mrpPaise: number;
    stockCount: number;
    isAvailable: boolean;
  }>
): Product {
  const prices: Record<PackSize, { price: number; mrp: number }> = {};
  const variantStock: Record<PackSize, number> = {};
  const variantAvailability: Record<PackSize, boolean> = {};
  const configuredSizes: PackSize[] = [];
  const inStockSizes: PackSize[] = [];

  for (const variant of variantRows) {
    const size = (variant.packSize ?? '').trim() as PackSize;
    if (!size) continue;
    prices[size] = {
      price: paiseToRupees(variant.pricePaise),
      mrp: paiseToRupees(variant.mrpPaise),
    };
    variantStock[size] = Math.max(0, variant.stockCount);
    variantAvailability[size] = Boolean(variant.isAvailable);
    if (variant.isAvailable && variant.pricePaise > 0) {
      if (!configuredSizes.includes(size)) configuredSizes.push(size);
      if (variant.stockCount > 0 && !inStockSizes.includes(size)) {
        inStockSizes.push(size);
      }
    }
  }

  configuredSizes.sort(comparePackSizes);
  inStockSizes.sort(comparePackSizes);

  const allVariantSizes = Object.keys(prices).sort(comparePackSizes);
  const fallbackSize = (productRow.defaultSize || allVariantSizes[0] || '100g') as PackSize;
  if (!prices[fallbackSize]) {
    prices[fallbackSize] = { price: 0, mrp: 0 };
  }

  const availableSizes: PackSize[] =
    configuredSizes.length > 0
      ? configuredSizes
      : allVariantSizes.length > 0
        ? allVariantSizes
        : [fallbackSize];

  const hasVariantStock =
    variantRows.length === 0 ||
    variantRows.some((v) => v.isAvailable && v.pricePaise > 0 && v.stockCount > 0);

  const defaultSize = inStockSizes.includes(productRow.defaultSize as PackSize)
    ? (productRow.defaultSize as PackSize)
    : inStockSizes.length > 0
      ? inStockSizes[0]
      : availableSizes.includes(productRow.defaultSize as PackSize)
        ? (productRow.defaultSize as PackSize)
        : availableSizes[0];

  return {
    id: productRow.id,
    slug: productRow.slug,
    name: productRow.name,
    shortName: productRow.shortName,
    category: productRow.category,
    subcategory: productRow.subcategory ?? undefined,
    inStock: Boolean(productRow.inStock) && hasVariantStock,
    isActive: Boolean(productRow.isActive),
    shortDescription: productRow.shortDescription,
    fullDescription: productRow.fullDescription,
    ingredients: productRow.ingredients,
    image: productRow.imageKey,
    ...(typeof productRow.productLineImage === 'string' && productRow.productLineImage.trim()
      ? { productLineImage: productRow.productLineImage.trim() }
      : {}),
    gallery: safeParseJson<string[]>(productRow.galleryKeysJson, [productRow.imageKey]),
    prices,
    availableSizes,
    defaultSize,
    isBestSeller: Boolean(productRow.isBestSeller),
    popularityScore: productRow.popularityScore,
    isNew: Boolean(productRow.isNew),
    dietary: safeParseJson<DietaryTag[]>(productRow.dietaryJson, []),
    nutrition: safeParseJson<NutritionRow[]>(productRow.nutritionJson, []),
    variantStock,
    variantAvailability,
  };
}

export function serializeOrder(
  orderRow: {
    id: string;
    userId: string;
    status: string;
    inventoryStatus?: string | null;
    reservationExpiresAt?: string | null;
    stockShortageJson?: string | null;
    paymentMethod: string;
    paymentStatus: string;
    isTestOrder?: boolean | null;
    subtotalPaise: number;
    taxPaise?: number | null;
    gstRateBps?: number | null;
    hsnCode?: string | null;
    gstMode?: string | null;
    deliveryFeePaise: number;
    handlingFeePaise: number;
    totalPaise: number;
    currency: string;
    shippingAddressJson: string;
    trackingCourier?: string | null;
    trackingNumber?: string | null;
    trackingUrl?: string | null;
    dispatchedAt?: string | null;
    placedAt: string;
    completedAt: string | null;
    cancelledAt?: string | null;
    cancellationReason?: string | null;
    createdAt: string;
    updatedAt: string;
  },
  itemRows: Array<{
    productId: string;
    productNameSnapshot: string;
    productImageSnapshot: string;
    packSize: string;
    quantity: number;
    unitPricePaise: number;
  }>,
  paymentRow: {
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
    isTestPayment?: boolean | null;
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
  } | null,
  owner?: { name: string; email: string; phone: string } | null
): Order {
  const address = safeParseJson<Address>(orderRow.shippingAddressJson, {
    id: 'snapshot',
    fullName: owner?.name || 'Customer',
    phone: owner?.phone || '',
    pincode: '',
    houseBuilding: '',
    streetArea: '',
    city: '',
    state: '',
    label: 'Home',
  });

  const items: OrderItemSnapshot[] = itemRows.map((item) => ({
    productId: item.productId,
    name: item.productNameSnapshot,
    image: item.productImageSnapshot,
    packSize: item.packSize as PackSize,
    quantity: item.quantity,
    unitPrice: paiseToRupees(item.unitPricePaise),
  }));

  const resolvedGateway: PaymentGatewayProvider | undefined =
    paymentRow?.paymentGateway === 'cashfree' || paymentRow?.paymentGateway === 'razorpay'
      ? paymentRow.paymentGateway
      : paymentRow?.cashfreeOrderId || paymentRow?.cashfreePaymentId
        ? 'cashfree'
        : paymentRow?.razorpayOrderId || paymentRow?.razorpayPaymentId
          ? 'razorpay'
          : undefined;

  const payment: PaymentInfo | undefined = paymentRow
    ? {
        paymentId: paymentRow.id,
        orderId: paymentRow.orderId,
        ...(resolvedGateway ? { paymentGateway: resolvedGateway } : {}),
        cashfreeOrderId: paymentRow.cashfreeOrderId ?? null,
        cfOrderId: paymentRow.cfOrderId ?? null,
        cashfreePaymentId: paymentRow.cashfreePaymentId ?? null,
        razorpayOrderId: paymentRow.razorpayOrderId ?? null,
        razorpayPaymentId: paymentRow.razorpayPaymentId ?? null,
        paymentMethod: paymentRow.paymentMethod as PaymentMethod,
        paymentChannel: paymentRow.paymentChannel ?? undefined,
        gatewayStatus: (paymentRow.gatewayStatus ?? undefined) as
          | GatewayLifecycleStatus
          | undefined,
        paymentStatus: paymentRow.paymentStatus as PaymentStatus,
        refundStatus: paymentRow.refundStatus as RefundStatus,
        refundType: paymentRow.refundType as RefundType,
        refundedAmount: paymentRow.refundedAmountPaise,
        lastRefundId: paymentRow.lastRefundId,
        ...(paymentRow.pendingRefundId
          ? {
              pendingRefundId: paymentRow.pendingRefundId,
              pendingRefundAmountPaise: paymentRow.pendingRefundAmountPaise ?? null,
              pendingRefundReason: paymentRow.pendingRefundReason ?? null,
              pendingRefundCreatedAt: paymentRow.pendingRefundCreatedAt ?? null,
            }
          : {}),
        ...(Array.isArray(paymentRow.refundRecords) && paymentRow.refundRecords.length > 0
          ? { refundRecords: paymentRow.refundRecords }
          : {}),
        lastWebhookEventId: paymentRow.lastWebhookEventId ?? undefined,
        lastEventCreatedAt: paymentRow.lastEventCreatedAt ?? undefined,
        verifiedAt: paymentRow.verifiedAt ?? undefined,
        amount: paymentRow.amountPaise,
        currency: 'INR',
        createdAt: paymentRow.createdAt,
        updatedAt: paymentRow.updatedAt,
        ...(paymentRow.isTestPayment ? { isTestPayment: true } : {}),
      }
    : undefined;

  const inventoryStatus: InventoryStatus =
    orderRow.inventoryStatus === 'released' ||
    orderRow.inventoryStatus === 'shortage' ||
    orderRow.inventoryStatus === 'not_deducted'
      ? orderRow.inventoryStatus
      : 'reserved';
  const parsedShortage = safeParseJson<OrderStockShortageItem[] | undefined>(
    orderRow.stockShortageJson,
    undefined
  );

  return {
    id: orderRow.id,
    userId: orderRow.userId,
    customerName: owner?.name ?? address.fullName,
    customerEmail: owner?.email,
    customerPhone: address.phone || owner?.phone,
    placedAt: orderRow.placedAt,
    createdAt: orderRow.createdAt,
    updatedAt: orderRow.updatedAt,
    completedAt: orderRow.completedAt ?? undefined,
    cancelledAt: orderRow.cancelledAt ?? undefined,
    cancellationReason: orderRow.cancellationReason ?? undefined,
    status: orderRow.status as OrderStatus,
    inventoryStatus,
    reservationExpiresAt: orderRow.reservationExpiresAt ?? undefined,
    stockShortage:
      parsedShortage && parsedShortage.length > 0 ? parsedShortage : undefined,
    items,
    subtotal: paiseToRupees(orderRow.subtotalPaise),
    tax: paiseToRupees(orderRow.taxPaise ?? 0),
    gstRatePercent: (orderRow.gstRateBps ?? 0) / 100,
    hsnCode: orderRow.hsnCode || undefined,
    gstMode:
      orderRow.gstMode === 'inclusive' || orderRow.gstMode === 'exclusive'
        ? orderRow.gstMode
        : 'disabled',
    deliveryFee: paiseToRupees(orderRow.deliveryFeePaise),
    handlingFee: paiseToRupees(orderRow.handlingFeePaise),
    total: paiseToRupees(orderRow.totalPaise),
    currency: 'INR',
    address,
    paymentMethod: orderRow.paymentMethod as PaymentMethod,
    paymentStatus: orderRow.paymentStatus as PaymentStatus,
    payment,
    trackingCourier: orderRow.trackingCourier ?? undefined,
    trackingNumber: orderRow.trackingNumber ?? undefined,
    trackingUrl: orderRow.trackingUrl ?? undefined,
    dispatchedAt: orderRow.dispatchedAt ?? undefined,
    isDemoOrder: false,
    ...(orderRow.isTestOrder ? { isTestOrder: true } : {}),
  };
}

export function serializeReview(
  row: {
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
    createdAt: string;
    updatedAt: string;
  },
  author: { name: string; email?: string },
  options: { includePrivateFields: boolean }
): ProductReview {
  return {
    id: row.id,
    productId: row.productId,
    userId: options.includePrivateFields ? row.userId : 'verified-customer',
    customerEmail: options.includePrivateFields ? author.email : undefined,
    customerName: author.name?.trim() || 'Verified Customer',
    orderId: options.includePrivateFields ? row.orderId : '',
    rating: row.rating as ReviewRating,
    title: options.includePrivateFields ? row.title ?? undefined : undefined,
    comment: options.includePrivateFields ? row.comment || undefined : undefined,
    status: row.status as ReviewStatus,
    verifiedPurchase: Boolean(row.verifiedPurchase),
    moderationNote: options.includePrivateFields
      ? row.moderationNote ?? undefined
      : undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
