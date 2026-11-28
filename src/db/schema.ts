import { relations } from 'drizzle-orm';
import {
  bigint,
  boolean,
  index,
  integer,
  pgTable,
  serial,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. users
export const users = pgTable('users', {
  id: text('id').primaryKey(),
  uid: text('uid').unique(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  phone: text('phone').notNull().default(''),
  role: text('role').notNull().default('customer'), // 'customer' | 'admin'
  providersJson: text('providers_json').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// 2. sessions
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    authMethod: text('auth_method').notNull(), // 'email-otp' | 'google'
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    revokedAt: bigint('revoked_at', { mode: 'number' }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_sessions_user_id').on(table.userId),
    index('idx_sessions_expires_at').on(table.expiresAt),
  ]
);

// 3. email_otps
export const emailOtps = pgTable(
  'email_otps',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    codeHash: text('code_hash').notNull(),
    purpose: text('purpose').notNull(), // 'signin' | 'signup'
    pendingName: text('pending_name'),
    attempts: integer('attempts').notNull().default(0),
    usedAt: bigint('used_at', { mode: 'number' }),
    expiresAt: bigint('expires_at', { mode: 'number' }).notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('idx_email_otps_email').on(table.email),
    index('idx_email_otps_expires_at').on(table.expiresAt),
  ]
);

// 4. addresses
export const addresses = pgTable(
  'addresses',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fullName: text('full_name').notNull(),
    phone: text('phone').notNull(),
    pincode: text('pincode').notNull(),
    houseBuilding: text('house_building').notNull(),
    streetArea: text('street_area').notNull(),
    landmark: text('landmark'),
    city: text('city').notNull(),
    state: text('state').notNull(),
    label: text('label').notNull().default('Home'), // 'Home' | 'Work' | 'Other'
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_addresses_user_id').on(table.userId)]
);

// 5. products
export const products = pgTable('products', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  shortName: text('short_name').notNull(),
  category: text('category').notNull(),
  subcategory: text('subcategory'),
  inStock: boolean('in_stock').notNull().default(true),
  isActive: boolean('is_active').notNull().default(true),
  shortDescription: text('short_description').notNull(),
  fullDescription: text('full_description').notNull(),
  ingredients: text('ingredients').notNull(),
  imageKey: text('image_key').notNull(),
  galleryKeysJson: text('gallery_keys_json').notNull().default('[]'),
  defaultSize: text('default_size').notNull().default('100g'),
  isBestSeller: boolean('is_best_seller').notNull().default(false),
  popularityScore: integer('popularity_score').notNull().default(80),
  isNew: boolean('is_new').notNull().default(false),
  dietaryJson: text('dietary_json').notNull().default('[]'),
  nutritionJson: text('nutrition_json').notNull().default('[]'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// 6. product_variants
export const productVariants = pgTable(
  'product_variants',
  {
    id: text('id').primaryKey(),
    productId: text('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    packSize: text('pack_size').notNull(), // '50g' | '100g' | '200g'
    pricePaise: integer('price_paise').notNull(),
    mrpPaise: integer('mrp_paise').notNull(),
    stockCount: integer('stock_count').notNull().default(100),
    isAvailable: boolean('is_available').notNull().default(true),
  },
  (table) => [
    uniqueIndex('idx_product_variants_product_pack').on(table.productId, table.packSize),
  ]
);

// 7. orders
export const orders = pgTable(
  'orders',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    idempotencyKey: text('idempotency_key').notNull(),
    status: text('status').notNull().default('Order Placed'), // 'Order Placed' | 'Dispatched' | 'Completed'
    inventoryStatus: text('inventory_status').notNull().default('reserved'), // 'reserved' | 'released' | 'shortage'
    reservationExpiresAt: text('reservation_expires_at'),
    stockShortageJson: text('stock_shortage_json'),
    paymentMethod: text('payment_method').notNull(), // 'Online Payment' | 'Cash on Delivery'
    paymentStatus: text('payment_status').notNull().default('Pending'),
    subtotalPaise: integer('subtotal_paise').notNull(),
    deliveryFeePaise: integer('delivery_fee_paise').notNull(),
    handlingFeePaise: integer('handling_fee_paise').notNull(),
    taxPaise: integer('tax_paise').notNull().default(0),
    gstRateBps: integer('gst_rate_bps').notNull().default(0),
    hsnCode: text('hsn_code').notNull().default(''),
    gstMode: text('gst_mode').notNull().default('disabled'), // 'disabled' | 'inclusive' | 'exclusive'
    totalPaise: integer('total_paise').notNull(),
    currency: text('currency').notNull().default('INR'),
    shippingAddressJson: text('shipping_address_json').notNull(),
    trackingCourier: text('tracking_courier'),
    trackingNumber: text('tracking_number'),
    trackingUrl: text('tracking_url'),
    dispatchedAt: text('dispatched_at'),
    placedAt: text('placed_at').notNull(),
    completedAt: text('completed_at'),
    cancelledAt: text('cancelled_at'),
    cancellationReason: text('cancellation_reason'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_orders_user_idempotency').on(table.userId, table.idempotencyKey),
    index('idx_orders_user_id').on(table.userId),
    index('idx_orders_payment_status').on(table.paymentStatus),
    index('idx_orders_online_expiry').on(
      table.paymentMethod,
      table.inventoryStatus,
      table.reservationExpiresAt
    ),
  ]
);

// 8. order_items
export const orderItems = pgTable(
  'order_items',
  {
    id: serial('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    productId: text('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    variantId: text('variant_id').references(() => productVariants.id, {
      onDelete: 'set null',
    }),
    productNameSnapshot: text('product_name_snapshot').notNull(),
    productImageSnapshot: text('product_image_snapshot').notNull(),
    packSize: text('pack_size').notNull(),
    quantity: integer('quantity').notNull(),
    unitPricePaise: integer('unit_price_paise').notNull(),
    lineTotalPaise: integer('line_total_paise').notNull(),
  },
  (table) => [index('idx_order_items_order_id').on(table.orderId)]
);

// 9. payments
export const payments = pgTable(
  'payments',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .unique()
      .references(() => orders.id, { onDelete: 'cascade' }),
    razorpayOrderId: text('razorpay_order_id').unique(),
    razorpayPaymentId: text('razorpay_payment_id').unique(),
    paymentMethod: text('payment_method').notNull(),
    paymentChannel: text('payment_channel'),
    gatewayStatus: text('gateway_status'),
    paymentStatus: text('payment_status').notNull().default('Pending'),
    refundStatus: text('refund_status').notNull().default('None'),
    refundType: text('refund_type').notNull().default('None'),
    refundedAmountPaise: integer('refunded_amount_paise').notNull().default(0),
    lastRefundId: text('last_refund_id'),
    lastWebhookEventId: text('last_webhook_event_id'),
    lastEventCreatedAt: bigint('last_event_created_at', { mode: 'number' }),
    verifiedAt: text('verified_at'),
    amountPaise: integer('amount_paise').notNull(),
    currency: text('currency').notNull().default('INR'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [index('idx_payments_payment_status').on(table.paymentStatus)]
);

// 10. webhook_events
export const webhookEvents = pgTable('webhook_events', {
  id: serial('id').primaryKey(),
  eventId: text('event_id').notNull().unique(),
  eventName: text('event_name').notNull(),
  razorpayOrderId: text('razorpay_order_id'),
  razorpayPaymentId: text('razorpay_payment_id'),
  eventCreatedAt: bigint('event_created_at', { mode: 'number' }),
  processedAt: text('processed_at').notNull(),
});

// 11. reviews
export const reviews = pgTable(
  'reviews',
  {
    id: text('id').primaryKey(),
    productId: text('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    rating: integer('rating').notNull(),
    title: text('title'),
    comment: text('comment').notNull(),
    status: text('status').notNull().default('Pending'), // 'Pending' | 'Approved' | 'Rejected'
    verifiedPurchase: boolean('verified_purchase').notNull().default(true),
    moderationNote: text('moderation_note'),
    moderatedByUserId: text('moderated_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    moderatedAt: text('moderated_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_reviews_user_product').on(table.userId, table.productId),
    index('idx_reviews_product_status').on(table.productId, table.status),
    index('idx_reviews_user_id').on(table.userId),
  ]
);

// 12. review_snoozes
export const reviewSnoozes = pgTable(
  'review_snoozes',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    productId: text('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    snoozedUntilMs: bigint('snoozed_until_ms', { mode: 'number' }).notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_review_snoozes_user_product').on(table.userId, table.productId),
  ]
);

// 13. cart_items (persistent backend cart for authenticated customers)
export const cartItems = pgTable(
  'cart_items',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    productId: text('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    packSize: text('pack_size').notNull(),
    quantity: integer('quantity').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('idx_cart_items_user_product_pack').on(
      table.userId,
      table.productId,
      table.packSize
    ),
    index('idx_cart_items_user_id').on(table.userId),
  ]
);

// 14. admin_audit_logs (immutable operational audit trail for sensitive admin mutations)
export const adminAuditLogs = pgTable(
  'admin_audit_logs',
  {
    id: text('id').primaryKey(),
    adminUserId: text('admin_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    adminEmail: text('admin_email').notNull(),
    action: text('action').notNull(),
    targetType: text('target_type').notNull(),
    targetId: text('target_id').notNull(),
    detailsJson: text('details_json').notNull().default('{}'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_admin_audit_logs_created_at').on(table.createdAt),
    index('idx_admin_audit_logs_target').on(table.targetType, table.targetId),
  ]
);

// 15. store_settings (singleton store configuration persisted in PostgreSQL)
export const storeSettings = pgTable('store_settings', {
  id: text('id').primaryKey(), // 'default'
  storeName: text('store_name').notNull().default('Barely Junk'),
  supportEmail: text('support_email').notNull().default('Info.barelyjunk.co@gmail.com'),
  supportPhone: text('support_phone').notNull().default('+91 8320462841'),
  supportHours: text('support_hours').notNull().default('Everyday · 9:00 AM – 9:00 PM'),
  deliveryFeePaise: integer('delivery_fee_paise').notNull().default(4000),
  freeDeliveryThresholdPaise: integer('free_delivery_threshold_paise')
    .notNull()
    .default(29900),
  handlingFeePaise: integer('handling_fee_paise').notNull().default(200),
  minOrderValuePaise: integer('min_order_value_paise').notNull().default(0),
  onlineReservationTtlMinutes: integer('online_reservation_ttl_minutes')
    .notNull()
    .default(15),
  lowStockThreshold: integer('low_stock_threshold').notNull().default(10),
  estimatedDispatchHours: integer('estimated_dispatch_hours').notNull().default(24),
  enableOnlinePayment: boolean('enable_online_payment').notNull().default(true),
  enableCod: boolean('enable_cod').notNull().default(true),
  isStoreOpen: boolean('is_store_open').notNull().default(true),
  closureNotice: text('closure_notice')
    .notNull()
    .default('We are temporarily paused for restocking. Fresh batches return shortly!'),
  legalEntityName: text('legal_entity_name').notNull().default(''),
  businessAddress: text('business_address').notNull().default(''),
  gstin: text('gstin').notNull().default(''),
  fssaiLicense: text('fssai_license').notNull().default(''),
  grievanceOfficerName: text('grievance_officer_name').notNull().default(''),
  grievanceOfficerEmail: text('grievance_officer_email').notNull().default(''),
  gstEnabled: boolean('gst_enabled').notNull().default(false),
  gstRateBps: integer('gst_rate_bps').notNull().default(0),
  hsnCode: text('hsn_code').notNull().default(''),
  pricesIncludeGst: boolean('prices_include_gst').notNull().default(true),
  serviceabilityMode: text('serviceability_mode').notNull().default('all'),
  serviceablePincodesText: text('serviceable_pincodes_text').notNull().default(''),
  updatedByEmail: text('updated_by_email'),
  updatedAt: text('updated_at').notNull(),
});

// 16. rate_limits (DB-backed multi-instance sliding window counters)
export const rateLimits = pgTable(
  'rate_limits',
  {
    key: text('key').primaryKey(),
    count: integer('count').notNull(),
    resetAtMs: bigint('reset_at_ms', { mode: 'number' }).notNull(),
  },
  (table) => [index('idx_rate_limits_reset_at').on(table.resetAtMs)]
);

// 17. operation_locks (DB-backed short-lived distributed mutex locks for refund/cancel safety)
export const operationLocks = pgTable(
  'operation_locks',
  {
    lockKey: text('lock_key').primaryKey(),
    ownerId: text('owner_id').notNull(),
    expiresAtMs: bigint('expires_at_ms', { mode: 'number' }).notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('idx_operation_locks_expires_at').on(table.expiresAtMs)]
);

// ---------------------------------------------------------------------------
// Drizzle Relational Definitions (All 14 Tables)
// ---------------------------------------------------------------------------

export const usersRelations = relations(users, ({ many }) => ({
  sessions: many(sessions),
  addresses: many(addresses),
  cartItems: many(cartItems),
  orders: many(orders),
  reviews: many(reviews, { relationName: 'reviewAuthor' }),
  moderatedReviews: many(reviews, { relationName: 'reviewModerator' }),
  reviewSnoozes: many(reviewSnoozes),
  adminAuditLogs: many(adminAuditLogs),
}));

export const sessionsRelations = relations(sessions, ({ one }) => ({
  user: one(users, {
    fields: [sessions.userId],
    references: [users.id],
  }),
}));

export const addressesRelations = relations(addresses, ({ one }) => ({
  user: one(users, {
    fields: [addresses.userId],
    references: [users.id],
  }),
}));

export const productsRelations = relations(products, ({ many }) => ({
  variants: many(productVariants),
  orderItems: many(orderItems),
  reviews: many(reviews),
  reviewSnoozes: many(reviewSnoozes),
}));

export const productVariantsRelations = relations(productVariants, ({ one, many }) => ({
  product: one(products, {
    fields: [productVariants.productId],
    references: [products.id],
  }),
  orderItems: many(orderItems),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
  user: one(users, {
    fields: [orders.userId],
    references: [users.id],
  }),
  items: many(orderItems),
  payment: one(payments, {
    fields: [orders.id],
    references: [payments.orderId],
  }),
  reviews: many(reviews),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
  order: one(orders, {
    fields: [orderItems.orderId],
    references: [orders.id],
  }),
  product: one(products, {
    fields: [orderItems.productId],
    references: [products.id],
  }),
  variant: one(productVariants, {
    fields: [orderItems.variantId],
    references: [productVariants.id],
  }),
}));

export const paymentsRelations = relations(payments, ({ one }) => ({
  order: one(orders, {
    fields: [payments.orderId],
    references: [orders.id],
  }),
}));

export const reviewsRelations = relations(reviews, ({ one }) => ({
  product: one(products, {
    fields: [reviews.productId],
    references: [products.id],
  }),
  author: one(users, {
    fields: [reviews.userId],
    references: [users.id],
    relationName: 'reviewAuthor',
  }),
  order: one(orders, {
    fields: [reviews.orderId],
    references: [orders.id],
  }),
  moderator: one(users, {
    fields: [reviews.moderatedByUserId],
    references: [users.id],
    relationName: 'reviewModerator',
  }),
}));

export const reviewSnoozesRelations = relations(reviewSnoozes, ({ one }) => ({
  user: one(users, {
    fields: [reviewSnoozes.userId],
    references: [users.id],
  }),
  product: one(products, {
    fields: [reviewSnoozes.productId],
    references: [products.id],
  }),
}));

export const cartItemsRelations = relations(cartItems, ({ one }) => ({
  user: one(users, {
    fields: [cartItems.userId],
    references: [users.id],
  }),
  product: one(products, {
    fields: [cartItems.productId],
    references: [products.id],
  }),
}));

export const adminAuditLogsRelations = relations(adminAuditLogs, ({ one }) => ({
  adminUser: one(users, {
    fields: [adminAuditLogs.adminUserId],
    references: [users.id],
  }),
}));
