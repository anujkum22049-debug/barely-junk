import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Archive,
  Boxes,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Edit3,
  Eye,
  IndianRupee,
  LayoutDashboard,
  Loader2,
  Lock,
  MessageSquare,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import { AdminSystemHealthTab } from '../components/AdminSystemHealthTab';
import { ProductImage } from '../components/ProductImage';
import { StarRatingDisplay } from '../components/StarRating';
import { useStore } from '../context/StoreContext';
import { auth, googleAuthProvider } from '../lib/firebase';
import { formatFirebaseAuthError } from '../lib/firebaseAuthErrors';
import { ApiError } from '../services/apiClient';
import { requestEmailOtp, stepUpAdminAuth } from '../services/authService';
import {
  AdminReviewItem,
  adjustAdminInventoryVariant,
  cancelAdminOrder,
  createAdminProduct,
  deleteAdminProduct,
  fetchAdminAuditLogs,
  fetchAdminCustomerDetail,
  fetchAdminCustomers,
  fetchAdminInventory,
  fetchAdminOrders,
  fetchAdminOverview,
  fetchAdminProducts,
  fetchAdminRefunds,
  fetchAdminReviews,
  fetchAdminStoreSettings,
  issueAdminOrderRefund,
  moderateAdminReview,
  resolveAdminOrderShortage,
  updateAdminOrderStatus,
  updateAdminProduct,
  updateAdminStoreSettings,
} from '../services/adminService';
import { paiseToRupees, rupeesToPaise } from '../services/paymentService';
import {
  formatReviewDate,
  invalidatePublicProductReviewsCache,
} from '../services/reviewService';
import {
  AdminAuditLogItem,
  AdminCustomerDetail,
  AdminCustomerSummary,
  AdminInventoryVariantItem,
  AdminOverviewMetrics,
  AdminPaginationMeta,
  AdminRefundOrderSummary,
  DietaryTag,
  NutritionRow,
  Order,
  OrderStatus,
  PackSize,
  Product,
  ReviewStatus,
  StoreSettings,
} from '../types';
import {
  hydrateBackendOrderImages,
  hydrateBackendProduct,
  resolveCatalogImage,
} from '../utils/catalog';
import { getOrderStatusMeta, getPaymentStatusMeta } from '../utils/orderStatus';

type AdminTab =
  | 'overview'
  | 'orders'
  | 'inventory'
  | 'products'
  | 'customers'
  | 'refunds'
  | 'reviews'
  | 'audit'
  | 'settings'
  | 'system-health';

const ADMIN_NAV_ITEMS: { id: AdminTab; label: string; icon: React.ReactNode }[] = [
  { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="w-4 h-4" /> },
  { id: 'orders', label: 'Orders', icon: <Package className="w-4 h-4" /> },
  { id: 'inventory', label: 'Inventory', icon: <Boxes className="w-4 h-4" /> },
  { id: 'products', label: 'Products & Stock', icon: <ShoppingBag className="w-4 h-4" /> },
  { id: 'customers', label: 'Customers', icon: <Users className="w-4 h-4" /> },
  { id: 'refunds', label: 'Refunds', icon: <RotateCcw className="w-4 h-4" /> },
  { id: 'reviews', label: 'Rating Moderation', icon: <MessageSquare className="w-4 h-4" /> },
  { id: 'audit', label: 'Audit Logs', icon: <ClipboardList className="w-4 h-4" /> },
  { id: 'settings', label: 'Store Settings', icon: <Settings className="w-4 h-4" /> },
  { id: 'system-health', label: 'System Health', icon: <Activity className="w-4 h-4" /> },
];

const BUILTIN_IMAGE_KEYS = [
  { key: 'makhana-sour-cream-onion', label: 'Sour Cream & Onion Makhana' },
  { key: 'makhana-tangy-masala', label: 'Tangy Masala Makhana' },
  { key: 'namkeen-chatpata-mix', label: 'Chatpata Mix Namkeen' },
  { key: 'potato-chips-classic-salted', label: 'Classic Salted Potato Chips' },
  { key: 'peri-peri-makhana', label: 'Peri Peri Makhana' },
  { key: 'namkeen-masala-magic', label: 'Masala Magic Namkeen' },
  { key: 'brand-makhana-bowl', label: 'Barely Junk Makhana Bowl' },
];

const CATEGORY_SUGGESTIONS = ['Makhana', 'Namkeen', 'Chips', 'Healthy Snacks'];
const DIETARY_OPTIONS: DietaryTag[] = ['Vegetarian', 'Gluten Free', 'High Protein'];

interface ProductDetailsDraft {
  name: string;
  shortName: string;
  category: string;
  subcategory: string;
  shortDescription: string;
  fullDescription: string;
  ingredients: string;
  image: string;
  galleryText: string;
  defaultSize: PackSize;
  popularityScore: string;
  isBestSeller: boolean;
  isNew: boolean;
  inStock: boolean;
  isActive: boolean;
  dietary: DietaryTag[];
  nutrition: NutritionRow[];
}

interface NewProductVariantDraft {
  price: string;
  mrp: string;
  stockCount: string;
  isAvailable: boolean;
}

interface InventoryAdjustDraft {
  mode: 'adjust' | 'set';
  quantity: string;
  isAvailable: boolean;
  reason: string;
}

function createEmptyProductDetailsDraft(): ProductDetailsDraft {
  return {
    name: '',
    shortName: '',
    category: 'Makhana',
    subcategory: '',
    shortDescription: '',
    fullDescription: '',
    ingredients: '',
    image: 'brand-makhana-bowl',
    galleryText: 'brand-makhana-bowl',
    defaultSize: '100g',
    popularityScore: '85',
    isBestSeller: false,
    isNew: true,
    inStock: true,
    isActive: true,
    dietary: ['Vegetarian'],
    nutrition: [
      { label: 'Energy', per100g: '410 kcal' },
      { label: 'Protein', per100g: '9.5 g' },
    ],
  };
}

function createDefaultVariantDrafts(): Record<PackSize, NewProductVariantDraft> {
  return {
    '50g': { price: '59', mrp: '75', stockCount: '100', isAvailable: true },
    '100g': { price: '99', mrp: '120', stockCount: '100', isAvailable: true },
    '200g': { price: '185', mrp: '230', stockCount: '100', isAvailable: true },
  };
}

function productToDetailsDraft(
  product: Product,
  rawImage?: string,
  rawGallery?: string[]
): ProductDetailsDraft {
  const imageVal = rawImage ?? product.image;
  const galleryVal = rawGallery && rawGallery.length > 0 ? rawGallery : product.gallery;
  return {
    name: product.name,
    shortName: product.shortName,
    category: product.category,
    subcategory: product.subcategory ?? '',
    shortDescription: product.shortDescription,
    fullDescription: product.fullDescription,
    ingredients: product.ingredients,
    image: imageVal,
    galleryText: galleryVal.join(', '),
    defaultSize: product.defaultSize,
    popularityScore: String(product.popularityScore ?? 80),
    isBestSeller: Boolean(product.isBestSeller),
    isNew: Boolean(product.isNew),
    inStock: product.inStock !== false,
    isActive: product.isActive !== false,
    dietary: [...product.dietary],
    nutrition:
      product.nutrition.length > 0
        ? product.nutrition.map((n) => ({ ...n }))
        : [{ label: 'Energy', per100g: '400 kcal' }],
  };
}

function formatDateTimeDisplay(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatAuditTargetLabel(target: string): string {
  switch (target) {
    case 'All':
      return 'All Targets';
    case 'order':
      return 'Orders';
    case 'product':
      return 'Products';
    case 'inventory':
      return 'Inventory';
    case 'review':
      return 'Ratings';
    case 'settings':
      return 'Settings';
    default:
      return target;
  }
}

export const AdminPage: React.FC = () => {
  const {
    isAuthenticated,
    authLoading,
    user,
    navigate,
    showToast,
    refreshCatalog,
    refreshOrders,
    refreshMyReviews,
    refreshStoreSettings,
    syncProductRatingStats,
  } = useStore();

  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [metrics, setMetrics] = useState<AdminOverviewMetrics | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [inventoryVariants, setInventoryVariants] = useState<AdminInventoryVariantItem[]>([]);
  const [lowStockThreshold, setLowStockThreshold] = useState<number>(10);
  const [products, setProducts] = useState<Product[]>([]);
  const [refundSummaries, setRefundSummaries] = useState<AdminRefundOrderSummary[]>([]);
  const [reviews, setReviews] = useState<AdminReviewItem[]>([]);
  const [customers, setCustomers] = useState<AdminCustomerSummary[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [storeSettingsDraft, setStoreSettingsDraft] = useState<StoreSettings | null>(null);
  const [cashfreeConfigured, setCashfreeConfigured] = useState<boolean>(false);
  const [cashfreeEnvironment, setCashfreeEnvironment] = useState<'production' | 'unconfigured'>(
    'unconfigured'
  );

  // Orders filter, search, pagination & cancellation state
  const [orderFilter, setOrderFilter] = useState<'All' | OrderStatus | 'Shortages'>('All');
  const [orderSearch, setOrderSearch] = useState('');
  const [ordersPage, setOrdersPage] = useState(1);
  const [ordersPagination, setOrdersPagination] = useState<AdminPaginationMeta | null>(null);
  const [ordersPageLoading, setOrdersPageLoading] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [cancelOrderId, setCancelOrderId] = useState<string | null>(null);
  const [cancelReasonInput, setCancelReasonInput] = useState('');
  const [cancelRefundRemaining, setCancelRefundRemaining] = useState(true);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [trackingDrafts, setTrackingDrafts] = useState<
    Record<
      string,
      { trackingCourier: string; trackingNumber: string; trackingUrl: string }
    >
  >({});

  // Inventory filter, search & per-variant draft state
  const [inventoryFilter, setInventoryFilter] = useState<
    'All' | 'LowStock' | 'OutOfStock' | 'Disabled'
  >('All');
  const [inventoryCategoryFilter, setInventoryCategoryFilter] = useState('All');
  const [inventorySearch, setInventorySearch] = useState('');
  const [inventoryDrafts, setInventoryDrafts] = useState<Record<string, InventoryAdjustDraft>>(
    {}
  );
  const [busyVariantId, setBusyVariantId] = useState<string | null>(null);

  // Refund filter, pagination & inline 2-step confirmation state
  const [refundFilter, setRefundFilter] = useState<'All' | 'Refundable' | 'Refunded'>('All');
  const [refundSearch, setRefundSearch] = useState('');
  const [refundsPage, setRefundsPage] = useState(1);
  const [refundsPagination, setRefundsPagination] = useState<AdminPaginationMeta | null>(null);
  const [refundsPageLoading, setRefundsPageLoading] = useState(false);
  const [refundOrderId, setRefundOrderId] = useState<string | null>(null);
  const [refundAmountInput, setRefundAmountInput] = useState('');
  const [refundReasonInput, setRefundReasonInput] = useState('');
  const [refundConfirmStep, setRefundConfirmStep] = useState(false);
  const [refundBusy, setRefundBusy] = useState(false);

  // Product editing, filtering, creation & deletion state
  const [productSearch, setProductSearch] = useState('');
  const [productCategoryFilter, setProductCategoryFilter] = useState('All');
  const [productActiveFilter, setProductActiveFilter] = useState<'All' | 'Active' | 'Archived'>(
    'All'
  );
  const [priceDrafts, setPriceDrafts] = useState<
    Record<string, Record<PackSize, { price: string; mrp: string }>>
  >({});
  const [stockDrafts, setStockDrafts] = useState<
    Record<string, Record<PackSize, string>>
  >({});
  const [availabilityDrafts, setAvailabilityDrafts] = useState<
    Record<string, Record<PackSize, boolean>>
  >({});
  const [rawProductMedia, setRawProductMedia] = useState<
    Record<string, { image: string; gallery: string[] }>
  >({});
  const [busyProductId, setBusyProductId] = useState<string | null>(null);
  const [showCreateProduct, setShowCreateProduct] = useState(false);
  const [createDraft, setCreateDraft] = useState<ProductDetailsDraft>(
    createEmptyProductDetailsDraft
  );
  const [createVariantDrafts, setCreateVariantDrafts] = useState<
    Record<PackSize, NewProductVariantDraft>
  >(createDefaultVariantDrafts);
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [editingProductId, setEditingProductId] = useState<string | null>(null);
  const [editDetailsDraft, setEditDetailsDraft] = useState<ProductDetailsDraft | null>(null);
  const [confirmDeleteProductId, setConfirmDeleteProductId] = useState<string | null>(null);

  // Rating moderation filter & search state
  const [reviewFilter, setReviewFilter] = useState<'All' | ReviewStatus>('All');
  const [reviewSearch, setReviewSearch] = useState('');
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [busyReviewId, setBusyReviewId] = useState<string | null>(null);

  // Customer directory, pagination & order history drawer state
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerFilter, setCustomerFilter] = useState<
    'All' | 'PaidOrders' | 'NoOrders' | 'CustomersOnly' | 'Admins'
  >('All');
  const [customersPage, setCustomersPage] = useState(1);
  const [customersPagination, setCustomersPagination] = useState<AdminPaginationMeta | null>(null);
  const [customersPageLoading, setCustomersPageLoading] = useState(false);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [customerDetail, setCustomerDetail] = useState<AdminCustomerDetail | null>(null);
  const [loadingCustomerDetail, setLoadingCustomerDetail] = useState(false);
  const [customerDetailError, setCustomerDetailError] = useState('');

  // Audit log filter & search state
  const [auditTargetFilter, setAuditTargetFilter] = useState<
    'All' | 'order' | 'product' | 'inventory' | 'review' | 'settings'
  >('All');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('All');
  const [auditSearch, setAuditSearch] = useState('');

  // Store settings save & pause confirmation state
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [savedStoreOpenState, setSavedStoreOpenState] = useState<boolean>(true);
  const [confirmPauseStore, setConfirmPauseStore] = useState(false);

  // Admin step-up re-authentication modal state
  const [reauthModalOpen, setReauthModalOpen] = useState(false);
  const [reauthOtp, setReauthOtp] = useState('');
  const [reauthSendingOtp, setReauthSendingOtp] = useState(false);
  const [reauthBusy, setReauthBusy] = useState(false);
  const [reauthError, setReauthError] = useState('');
  const [reauthInfo, setReauthInfo] = useState('');
  const [reauthDevPreview, setReauthDevPreview] = useState<string | null>(null);

  const isAdmin = isAuthenticated && user.role === 'admin';

  const openStepUpModalIfRequired = useCallback((err: unknown): boolean => {
    if (err instanceof ApiError && err.code === 'ADMIN_REAUTH_REQUIRED') {
      setReauthError('');
      setReauthInfo(err.message);
      setReauthOtp('');
      setReauthDevPreview(null);
      setReauthModalOpen(true);
      return true;
    }
    return false;
  }, []);

  const handleRequestStepUpOtp = async () => {
    if (!user.email || reauthSendingOtp || reauthBusy) return;
    setReauthError('');
    setReauthSendingOtp(true);
    try {
      const res = await requestEmailOtp({
        email: user.email,
        mode: 'signin',
      });
      setReauthInfo(res.message);
      setReauthDevPreview(res.devOtpPreview ?? null);
    } catch (err) {
      setReauthError(
        err instanceof Error ? err.message : 'Unable to send verification code.'
      );
    } finally {
      setReauthSendingOtp(false);
    }
  };

  const handleVerifyStepUpOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reauthBusy || reauthSendingOtp) return;
    const sanitized = reauthOtp.replace(/\D/g, '');
    if (sanitized.length !== 6) {
      setReauthError('Enter the 6-digit verification code sent to your email.');
      return;
    }
    setReauthError('');
    setReauthBusy(true);
    try {
      await stepUpAdminAuth({ method: 'otp', otp: sanitized });
      setReauthModalOpen(false);
      setReauthOtp('');
      setReauthDevPreview(null);
      showToast('Admin identity verified. You can now retry your action.');
    } catch (err) {
      setReauthError(
        err instanceof Error ? err.message : 'Unable to verify OTP code.'
      );
    } finally {
      setReauthBusy(false);
    }
  };

  const handleGoogleStepUp = async () => {
    if (reauthBusy || reauthSendingOtp) return;
    setReauthError('');
    setReauthBusy(true);
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      const idToken = await cred.user.getIdToken(true);
      await stepUpAdminAuth({ method: 'google', idToken });
      setReauthModalOpen(false);
      setReauthOtp('');
      showToast('Admin identity verified with Google. You can now retry your action.');
    } catch (err) {
      setReauthError(
        formatFirebaseAuthError(err, 'Google re-verification failed.')
      );
    } finally {
      setReauthBusy(false);
    }
  };

  const syncProductDraftsFromList = useCallback((rawList: Product[]) => {
    const rawMedia: Record<string, { image: string; gallery: string[] }> = {};
    const drafts: Record<string, Record<PackSize, { price: string; mrp: string }>> = {};
    const nextStockDrafts: Record<string, Record<PackSize, string>> = {};
    const nextAvailabilityDrafts: Record<string, Record<PackSize, boolean>> = {};

    for (const raw of rawList) {
      rawMedia[raw.id] = {
        image: raw.image,
        gallery: Array.isArray(raw.gallery) ? [...raw.gallery] : [raw.image],
      };
      drafts[raw.id] = {
        '50g': {
          price: String(raw.prices['50g']?.price ?? ''),
          mrp: String(raw.prices['50g']?.mrp ?? ''),
        },
        '100g': {
          price: String(raw.prices['100g']?.price ?? ''),
          mrp: String(raw.prices['100g']?.mrp ?? ''),
        },
        '200g': {
          price: String(raw.prices['200g']?.price ?? ''),
          mrp: String(raw.prices['200g']?.mrp ?? ''),
        },
      };
      nextStockDrafts[raw.id] = {
        '50g': String(raw.variantStock?.['50g'] ?? 100),
        '100g': String(raw.variantStock?.['100g'] ?? 100),
        '200g': String(raw.variantStock?.['200g'] ?? 100),
      };
      nextAvailabilityDrafts[raw.id] = {
        '50g': raw.variantAvailability?.['50g'] ?? true,
        '100g': raw.variantAvailability?.['100g'] ?? true,
        '200g': raw.variantAvailability?.['200g'] ?? true,
      };
    }

    setRawProductMedia(rawMedia);
    setPriceDrafts(drafts);
    setStockDrafts(nextStockDrafts);
    setAvailabilityDrafts(nextAvailabilityDrafts);
  }, []);

  const syncInventoryDraftsFromList = useCallback(
    (variants: AdminInventoryVariantItem[]) => {
      setInventoryDrafts((prev) => {
        const next: Record<string, InventoryAdjustDraft> = {};
        for (const item of variants) {
          const prior = prev[item.variantId];
          next[item.variantId] = {
            mode: prior?.mode ?? 'adjust',
            quantity: prior?.quantity ?? '0',
            isAvailable: item.isAvailable,
            reason: prior?.reason ?? '',
          };
        }
        return next;
      });
    },
    []
  );

  const initialLoadDoneRef = useRef(false);

  const loadAllAdminData = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setLoadError('');
    try {
      const [
        overviewRes,
        ordersRes,
        inventoryRes,
        productsRes,
        refundsRes,
        reviewsRes,
        customersRes,
        auditRes,
        settingsRes,
      ] = await Promise.all([
        fetchAdminOverview(),
        fetchAdminOrders({ page: 1, limit: 50 }),
        fetchAdminInventory(),
        fetchAdminProducts(),
        fetchAdminRefunds({ page: 1, limit: 50 }),
        fetchAdminReviews(),
        fetchAdminCustomers({ page: 1, limit: 50 }),
        fetchAdminAuditLogs(),
        fetchAdminStoreSettings(),
      ]);

      setMetrics(overviewRes.metrics);
      setOrders(ordersRes.orders.map(hydrateBackendOrderImages));
      setOrdersPage(ordersRes.pagination?.page ?? 1);
      setOrdersPagination(ordersRes.pagination ?? null);
      setInventoryVariants(inventoryRes.variants);
      setLowStockThreshold(inventoryRes.lowStockThreshold);
      syncInventoryDraftsFromList(inventoryRes.variants);
      syncProductDraftsFromList(productsRes.products);
      setProducts(productsRes.products.map(hydrateBackendProduct));
      setRefundSummaries(
        refundsRes.refunds.map((entry) => ({
          ...entry,
          order: hydrateBackendOrderImages(entry.order),
        }))
      );
      setRefundsPage(refundsRes.pagination?.page ?? 1);
      setRefundsPagination(refundsRes.pagination ?? null);
      setReviews(reviewsRes.reviews);
      setCustomers(customersRes.customers);
      setCustomersPage(customersRes.pagination?.page ?? 1);
      setCustomersPagination(customersRes.pagination ?? null);
      setAuditLogs(auditRes.auditLogs);
      setStoreSettingsDraft(settingsRes.settings);
      setCashfreeConfigured(Boolean(settingsRes.cashfreeConfigured));
      setCashfreeEnvironment(
        settingsRes.cashfreeEnvironment ??
          (settingsRes.cashfreeConfigured ? 'production' : 'unconfigured')
      );
      setSavedStoreOpenState(settingsRes.settings.isStoreOpen);
      setConfirmPauseStore(false);
      initialLoadDoneRef.current = true;
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Unable to load admin console data.'
      );
    } finally {
      setLoading(false);
    }
  }, [isAdmin, syncInventoryDraftsFromList, syncProductDraftsFromList]);

  useEffect(() => {
    void loadAllAdminData();
  }, [loadAllAdminData]);

  useEffect(() => {
    if (!isAdmin || !initialLoadDoneRef.current) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setOrdersPageLoading(true);
      void fetchAdminOrders(
        {
          page: ordersPage,
          limit: 50,
          status: orderFilter,
          search: orderSearch,
        },
        controller.signal
      )
        .then((res) => {
          setOrders(res.orders.map(hydrateBackendOrderImages));
          setOrdersPagination(res.pagination ?? null);
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) {
            setOrdersPageLoading(false);
          }
        });
    }, orderSearch.trim() ? 220 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [isAdmin, ordersPage, orderFilter, orderSearch]);

  useEffect(() => {
    if (!isAdmin || !initialLoadDoneRef.current) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setRefundsPageLoading(true);
      void fetchAdminRefunds(
        {
          page: refundsPage,
          limit: 50,
          filter: refundFilter,
          search: refundSearch,
        },
        controller.signal
      )
        .then((res) => {
          setRefundSummaries(
            res.refunds.map((entry) => ({
              ...entry,
              order: hydrateBackendOrderImages(entry.order),
            }))
          );
          setRefundsPagination(res.pagination ?? null);
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) {
            setRefundsPageLoading(false);
          }
        });
    }, refundSearch.trim() ? 220 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [isAdmin, refundsPage, refundFilter, refundSearch]);

  useEffect(() => {
    if (!isAdmin || !initialLoadDoneRef.current) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setCustomersPageLoading(true);
      void fetchAdminCustomers(
        {
          page: customersPage,
          limit: 50,
          filter: customerFilter,
          search: customerSearch,
        },
        controller.signal
      )
        .then((res) => {
          setCustomers(res.customers);
          setCustomersPagination(res.pagination ?? null);
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) {
            setCustomersPageLoading(false);
          }
        });
    }, customerSearch.trim() ? 220 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [isAdmin, customersPage, customerFilter, customerSearch]);

  const refreshAuditTrail = useCallback(() => {
    void fetchAdminAuditLogs()
      .then((res) => setAuditLogs(res.auditLogs))
      .catch(() => {});
  }, []);

  const refreshInventoryAndOverview = useCallback(() => {
    void Promise.all([fetchAdminInventory(), fetchAdminOverview(), fetchAdminProducts()])
      .then(([invRes, ovRes, prodRes]) => {
        setInventoryVariants(invRes.variants);
        setLowStockThreshold(invRes.lowStockThreshold);
        syncInventoryDraftsFromList(invRes.variants);
        setMetrics(ovRes.metrics);
        syncProductDraftsFromList(prodRes.products);
        setProducts(prodRes.products.map(hydrateBackendProduct));
      })
      .catch(() => {});
  }, [syncInventoryDraftsFromList, syncProductDraftsFromList]);

  const refreshRefundSummaries = useCallback(() => {
    void fetchAdminRefunds({
      page: refundsPage,
      limit: 50,
      filter: refundFilter,
      search: refundSearch,
    })
      .then((res) => {
        setRefundSummaries(
          res.refunds.map((entry) => ({
            ...entry,
            order: hydrateBackendOrderImages(entry.order),
          }))
        );
        setRefundsPagination(res.pagination ?? null);
      })
      .catch(() => {});
  }, [refundFilter, refundSearch, refundsPage]);

  const filteredOrders = useMemo(() => {
    if (ordersPagination !== null) {
      return orders;
    }
    const query = orderSearch.trim().toLowerCase();
    return orders.filter((order) => {
      if (orderFilter === 'Shortages') {
        if (order.inventoryStatus !== 'shortage' || order.status === 'Cancelled') {
          return false;
        }
      } else if (orderFilter !== 'All' && order.status !== orderFilter) {
        return false;
      }

      if (!query) return true;
      return (
        order.id.toLowerCase().includes(query) ||
        (order.customerName ?? '').toLowerCase().includes(query) ||
        (order.customerEmail ?? '').toLowerCase().includes(query) ||
        (order.payment?.cashfreePaymentId ?? '').toLowerCase().includes(query) ||
        (order.payment?.cashfreeOrderId ?? '').toLowerCase().includes(query) ||
        (order.payment?.cfOrderId ?? '').toLowerCase().includes(query) ||
        (order.payment?.razorpayPaymentId ?? '').toLowerCase().includes(query) ||
        (order.payment?.razorpayOrderId ?? '').toLowerCase().includes(query)
      );
    });
  }, [orderFilter, orderSearch, orders, ordersPagination]);

  const inventoryCategories = useMemo(() => {
    return Array.from(new Set(inventoryVariants.map((v) => v.category))).sort();
  }, [inventoryVariants]);

  const filteredInventory = useMemo(() => {
    const query = inventorySearch.trim().toLowerCase();
    return inventoryVariants.filter((item) => {
      if (inventoryFilter === 'OutOfStock' && item.stockCount > 0) return false;
      if (
        inventoryFilter === 'LowStock' &&
        (item.stockCount <= 0 || item.stockCount > lowStockThreshold)
      ) {
        return false;
      }
      if (inventoryFilter === 'Disabled' && item.isAvailable) return false;
      if (inventoryCategoryFilter !== 'All' && item.category !== inventoryCategoryFilter) {
        return false;
      }
      if (!query) return true;
      return (
        item.productName.toLowerCase().includes(query) ||
        item.shortName.toLowerCase().includes(query) ||
        item.packSize.toLowerCase().includes(query) ||
        item.category.toLowerCase().includes(query)
      );
    });
  }, [
    inventoryCategoryFilter,
    inventoryFilter,
    inventorySearch,
    inventoryVariants,
    lowStockThreshold,
  ]);

  const productCategories = useMemo(() => {
    return Array.from(new Set(products.map((p) => p.category))).sort();
  }, [products]);

  const filteredProducts = useMemo(() => {
    const query = productSearch.trim().toLowerCase();
    return products.filter((p) => {
      const isActive = p.isActive !== false;
      if (productActiveFilter === 'Active' && !isActive) return false;
      if (productActiveFilter === 'Archived' && isActive) return false;
      if (productCategoryFilter !== 'All' && p.category !== productCategoryFilter) {
        return false;
      }
      if (!query) return true;
      return (
        p.name.toLowerCase().includes(query) ||
        p.shortName.toLowerCase().includes(query) ||
        p.slug.toLowerCase().includes(query) ||
        p.ingredients.toLowerCase().includes(query)
      );
    });
  }, [productActiveFilter, productCategoryFilter, productSearch, products]);

  const filteredRefundSummaries = useMemo(() => {
    if (refundsPagination !== null) {
      return refundSummaries;
    }
    const query = refundSearch.trim().toLowerCase();
    const list =
      refundSummaries.length > 0
        ? refundSummaries
        : orders
            .filter(
              (order) =>
                order.paymentMethod === 'Online Payment' &&
                (order.paymentStatus === 'Paid' ||
                  order.paymentStatus === 'Partially Refunded' ||
                  order.paymentStatus === 'Refunded')
            )
            .map((order) => ({ order, history: [] }));

    return list.filter(({ order }) => {
      const totalPaise = order.payment?.amount ?? rupeesToPaise(order.total);
      const refundedPaise = order.payment?.refundedAmount ?? 0;
      const remainingPaise = Math.max(0, totalPaise - refundedPaise);

      if (refundFilter === 'Refundable' && remainingPaise <= 0) return false;
      if (refundFilter === 'Refunded' && refundedPaise <= 0) return false;

      if (!query) return true;
      return (
        order.id.toLowerCase().includes(query) ||
        (order.customerName ?? '').toLowerCase().includes(query) ||
        (order.customerEmail ?? '').toLowerCase().includes(query) ||
        (order.payment?.cashfreePaymentId ?? '').toLowerCase().includes(query) ||
        (order.payment?.cashfreeOrderId ?? '').toLowerCase().includes(query) ||
        (order.payment?.razorpayPaymentId ?? '').toLowerCase().includes(query) ||
        (order.payment?.lastRefundId ?? '').toLowerCase().includes(query)
      );
    });
  }, [orders, refundFilter, refundSearch, refundSummaries, refundsPagination]);

  const reviewCounts = useMemo(() => {
    const counts = { All: reviews.length, Pending: 0, Approved: 0, Rejected: 0 };
    for (const r of reviews) {
      if (r.status === 'Pending') counts.Pending += 1;
      else if (r.status === 'Approved') counts.Approved += 1;
      else if (r.status === 'Rejected') counts.Rejected += 1;
    }
    return counts;
  }, [reviews]);

  const filteredReviews = useMemo(() => {
    const query = reviewSearch.trim().toLowerCase();
    return reviews.filter((r) => {
      if (reviewFilter !== 'All' && r.status !== reviewFilter) return false;
      if (!query) return true;
      return (
        (r.productName ?? r.productId).toLowerCase().includes(query) ||
        r.customerName.toLowerCase().includes(query) ||
        (r.customerEmail ?? '').toLowerCase().includes(query) ||
        r.orderId.toLowerCase().includes(query) ||
        `${r.rating}`.includes(query)
      );
    });
  }, [reviewFilter, reviewSearch, reviews]);

  const filteredCustomers = useMemo(() => {
    if (customersPagination !== null) {
      return customers;
    }
    const query = customerSearch.trim().toLowerCase();
    return customers.filter((c) => {
      if (customerFilter === 'PaidOrders' && c.paidOrderCount === 0) return false;
      if (customerFilter === 'NoOrders' && c.orderCount > 0) return false;
      if (customerFilter === 'CustomersOnly' && c.role !== 'customer') return false;
      if (customerFilter === 'Admins' && c.role !== 'admin') return false;

      if (!query) return true;
      return (
        c.name.toLowerCase().includes(query) ||
        c.email.toLowerCase().includes(query) ||
        (c.phone ?? '').toLowerCase().includes(query) ||
        c.id.toLowerCase().includes(query)
      );
    });
  }, [customerFilter, customerSearch, customers, customersPagination]);

  const availableAuditActions = useMemo(() => {
    return Array.from(new Set(auditLogs.map((log) => log.action))).sort();
  }, [auditLogs]);

  const filteredAuditLogs = useMemo(() => {
    const query = auditSearch.trim().toLowerCase();
    return auditLogs.filter((log) => {
      if (auditTargetFilter !== 'All' && log.targetType !== auditTargetFilter) {
        return false;
      }
      if (auditActionFilter !== 'All' && log.action !== auditActionFilter) {
        return false;
      }
      if (!query) return true;
      return (
        log.adminEmail.toLowerCase().includes(query) ||
        log.action.toLowerCase().includes(query) ||
        log.targetId.toLowerCase().includes(query) ||
        log.targetType.toLowerCase().includes(query) ||
        JSON.stringify(log.details).toLowerCase().includes(query)
      );
    });
  }, [auditActionFilter, auditLogs, auditSearch, auditTargetFilter]);

  const recentOrders = useMemo(() => orders.slice(0, 5), [orders]);

  if (authLoading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center bg-[#FBF9F4]">
        <Loader2 className="w-7 h-7 animate-spin text-[#3a6b35]" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="max-w-xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[#e8f0e6] text-[#3a6b35] flex items-center justify-center">
            <Lock className="w-7 h-7" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-[#1D3F1E]">
            Admin Sign-In Required
          </h1>
          <p className="text-sm text-neutral-600">
            Please sign in with an authorized administrator account to access the Barely Junk Admin Console.
          </p>
          <button
            type="button"
            onClick={() => navigate('auth')}
            className="px-6 py-3 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            Go to Sign In
          </button>
        </div>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="max-w-xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center space-y-4">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-red-50 text-red-600 flex items-center justify-center">
            <AlertCircle className="w-7 h-7" />
          </div>
          <h1 className="font-display text-2xl font-extrabold text-[#1D3F1E]">
            Access Restricted
          </h1>
          <p className="text-sm text-neutral-600">
            Signed in as <span className="font-semibold text-[#1D3F1E]">{user.email}</span>.
            Administrator privileges are required to open this console.
          </p>
          <button
            type="button"
            onClick={() => navigate('home')}
            className="px-6 py-3 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            Return to Storefront
          </button>
        </div>
      </div>
    );
  }

  const handleOrderStatusChange = async (
    orderId: string,
    status: OrderStatus,
    explicitTracking?: {
      trackingCourier?: string;
      trackingNumber?: string;
      trackingUrl?: string;
    }
  ) => {
    setBusyOrderId(orderId);
    try {
      const draft = explicitTracking ?? trackingDrafts[orderId];
      const hasTrackingDraft =
        draft &&
        (draft.trackingCourier !== undefined ||
          draft.trackingNumber !== undefined ||
          draft.trackingUrl !== undefined);
      const res = await updateAdminOrderStatus(
        orderId,
        status,
        hasTrackingDraft ? draft : undefined
      );
      const updated = hydrateBackendOrderImages(res.order);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      setTrackingDrafts((prev) => ({
        ...prev,
        [orderId]: {
          trackingCourier: updated.trackingCourier ?? '',
          trackingNumber: updated.trackingNumber ?? '',
          trackingUrl: updated.trackingUrl ?? '',
        },
      }));
      void refreshOrders();
      void refreshMyReviews();
      void fetchAdminOverview().then((r) => setMetrics(r.metrics));
      refreshAuditTrail();
      showToast(`Order #${orderId} updated to ${status}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update order status.');
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleResolveOrderShortage = async (orderId: string) => {
    setBusyOrderId(orderId);
    try {
      const res = await resolveAdminOrderShortage(orderId);
      const updated = hydrateBackendOrderImages(res.order);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      refreshInventoryAndOverview();
      refreshAuditTrail();
      void refreshOrders();
      showToast(`Allocated inventory for Order #${orderId}`);
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to allocate shortage stock.'
      );
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleOpenCancelOrder = (order: Order) => {
    setCancelOrderId(order.id);
    setCancelReasonInput('');
    setCancelRefundRemaining(true);
  };

  const handleConfirmCancelOrder = async (e: React.FormEvent, orderId: string) => {
    e.preventDefault();
    const reason = cancelReasonInput.trim();
    if (reason.length < 3) {
      showToast('Enter a cancellation reason (at least 3 characters).');
      return;
    }

    setCancelBusy(true);
    try {
      const res = await cancelAdminOrder(orderId, reason, cancelRefundRemaining);
      const updated = hydrateBackendOrderImages(res.order);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      setCancelOrderId(null);
      setCancelReasonInput('');
      void refreshOrders();
      void refreshCatalog();
      refreshInventoryAndOverview();
      refreshRefundSummaries();
      refreshAuditTrail();
      showToast(
        `Order #${orderId} cancelled${
          res.restoredUnits > 0 ? ` · ${res.restoredUnits} units restored` : ''
        }${res.refundId ? ` · Refund ${res.refundId}` : ''}`
      );
    } catch (err) {
      if (!openStepUpModalIfRequired(err)) {
        showToast(err instanceof Error ? err.message : 'Unable to cancel order.');
      }
    } finally {
      setCancelBusy(false);
    }
  };

  const handleOpenRefundForm = (order: Order) => {
    const totalPaise = order.payment?.amount ?? rupeesToPaise(order.total);
    const refundedPaise = order.payment?.refundedAmount ?? 0;
    const remainingRupees = paiseToRupees(Math.max(0, totalPaise - refundedPaise));
    setRefundOrderId(order.id);
    setRefundAmountInput(String(remainingRupees));
    setRefundReasonInput('');
    setRefundConfirmStep(false);
  };

  const handleIssueRefund = async (e: React.FormEvent, orderId: string) => {
    e.preventDefault();
    const amountNum = Number(refundAmountInput);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      showToast('Enter a valid positive refund amount in rupees.');
      return;
    }

    if (!refundConfirmStep) {
      setRefundConfirmStep(true);
      return;
    }

    setRefundBusy(true);
    try {
      const res = await issueAdminOrderRefund(
        orderId,
        amountNum,
        refundReasonInput.trim() || undefined
      );
      const updated = hydrateBackendOrderImages(res.order);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      setRefundOrderId(null);
      setRefundAmountInput('');
      setRefundReasonInput('');
      setRefundConfirmStep(false);
      void refreshOrders();
      refreshInventoryAndOverview();
      refreshRefundSummaries();
      refreshAuditTrail();
      showToast(
        `Refund processed (${updated.payment?.paymentStatus ?? 'Updated'}) for #${orderId}`
      );
    } catch (err) {
      if (!openStepUpModalIfRequired(err)) {
        showToast(err instanceof Error ? err.message : 'Refund failed.');
      }
    } finally {
      setRefundBusy(false);
    }
  };

  const handleSaveInventoryVariant = async (variant: AdminInventoryVariantItem) => {
    const draft = inventoryDrafts[variant.variantId];
    if (!draft) return;

    const quantityNum = Math.floor(Number(draft.quantity));
    if (!Number.isFinite(quantityNum)) {
      showToast('Enter a valid whole number for stock adjustment.');
      return;
    }
    if (draft.mode === 'set' && quantityNum < 0) {
      showToast('Exact stock count cannot be negative.');
      return;
    }
    if (draft.mode === 'adjust' && variant.stockCount + quantityNum < 0) {
      showToast(
        `Cannot remove ${Math.abs(quantityNum)} units; only ${variant.stockCount} available.`
      );
      return;
    }

    setBusyVariantId(variant.variantId);
    try {
      const res = await adjustAdminInventoryVariant(variant.variantId, {
        mode: draft.mode,
        quantity: quantityNum,
        isAvailable: draft.isAvailable,
        reason: draft.reason.trim() || undefined,
      });

      setInventoryVariants((prev) =>
        prev.map((v) => (v.variantId === variant.variantId ? res.variant : v))
      );
      setInventoryDrafts((prev) => ({
        ...prev,
        [variant.variantId]: {
          mode: 'adjust',
          quantity: '0',
          isAvailable: res.variant.isAvailable,
          reason: '',
        },
      }));
      void refreshCatalog();
      refreshInventoryAndOverview();
      refreshAuditTrail();
      showToast(
        `${variant.shortName} (${variant.packSize}) stock updated: ${res.adjustment.previousStock} → ${res.adjustment.newStockCount}`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to adjust inventory.');
    } finally {
      setBusyVariantId(null);
    }
  };

  const handleToggleProductField = async (
    product: Product,
    patch: { inStock?: boolean; isActive?: boolean }
  ) => {
    setBusyProductId(product.id);
    try {
      const res = await updateAdminProduct(product.id, patch);
      const rawUpdated = res.product;
      const updated = hydrateBackendProduct(rawUpdated);
      setProducts((prev) => prev.map((p) => (p.id === product.id ? updated : p)));
      void refreshCatalog();
      refreshInventoryAndOverview();
      refreshAuditTrail();
      showToast(
        patch.isActive === false
          ? `Archived ${updated.shortName} (hidden from storefront)`
          : patch.isActive === true
            ? `Restored ${updated.shortName} to storefront`
            : patch.inStock === false
              ? `Marked ${updated.shortName} Out of Stock on storefront`
              : patch.inStock === true
                ? `Marked ${updated.shortName} In Stock`
                : `Updated ${updated.shortName}`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update product.');
    } finally {
      setBusyProductId(null);
    }
  };

  const handleSaveProductPrices = async (productId: string) => {
    const draft = priceDrafts[productId];
    const stockDraft = stockDrafts[productId];
    const availDraft = availabilityDrafts[productId];
    if (!draft) return;

    const pricesPatch: Partial<Product['prices']> = {};
    const variantStockPatch: Partial<Record<PackSize, number>> = {};
    const variantAvailPatch: Partial<Record<PackSize, boolean>> = {};

    for (const size of ['50g', '100g', '200g'] as const) {
      const price = Number(draft[size]?.price);
      const mrp = Number(draft[size]?.mrp);
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(mrp) || mrp <= 0) {
        showToast(`Enter valid positive prices for ${size}.`);
        return;
      }
      pricesPatch[size] = { price, mrp: Math.max(price, mrp) };

      if (stockDraft && stockDraft[size] !== undefined && stockDraft[size] !== '') {
        const stockVal = Math.floor(Number(stockDraft[size]));
        if (!Number.isFinite(stockVal) || stockVal < 0) {
          showToast(`Enter a valid non-negative stock count for ${size}.`);
          return;
        }
        variantStockPatch[size] = stockVal;
      }

      if (availDraft && availDraft[size] !== undefined) {
        variantAvailPatch[size] = availDraft[size];
      }
    }

    setBusyProductId(productId);
    try {
      const res = await updateAdminProduct(productId, {
        prices: pricesPatch,
        variantStock: variantStockPatch,
        variantAvailability: variantAvailPatch,
      });
      const updated = hydrateBackendProduct(res.product);
      setProducts((prev) => prev.map((p) => (p.id === productId ? updated : p)));
      void refreshCatalog();
      refreshInventoryAndOverview();
      refreshAuditTrail();
      showToast(`Saved pricing, stock & availability for ${updated.shortName}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save prices.');
    } finally {
      setBusyProductId(null);
    }
  };

  const handleOpenEditDetails = (product: Product) => {
    if (editingProductId === product.id) {
      setEditingProductId(null);
      setEditDetailsDraft(null);
      return;
    }
    const rawMedia = rawProductMedia[product.id];
    setEditingProductId(product.id);
    setEditDetailsDraft(productToDetailsDraft(product, rawMedia?.image, rawMedia?.gallery));
  };

  const handleSaveProductDetails = async (productId: string) => {
    if (!editDetailsDraft) return;
    if (editDetailsDraft.name.trim().length < 2 || editDetailsDraft.shortName.trim().length < 2) {
      showToast('Product name and short name must each be at least 2 characters.');
      return;
    }
    if (editDetailsDraft.category.trim().length < 2) {
      showToast('Please enter a valid product category.');
      return;
    }
    if (
      editDetailsDraft.shortDescription.trim().length < 5 ||
      editDetailsDraft.fullDescription.trim().length < 5
    ) {
      showToast('Short and full descriptions must be at least 5 characters.');
      return;
    }
    if (editDetailsDraft.ingredients.trim().length < 2) {
      showToast('Please list product ingredients.');
      return;
    }

    const imageKey = editDetailsDraft.image.trim() || 'brand-makhana-bowl';
    const galleryList = editDetailsDraft.galleryText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const cleanedNutrition = editDetailsDraft.nutrition
      .map((row) => ({ label: row.label.trim(), per100g: row.per100g.trim() }))
      .filter((row) => row.label && row.per100g);

    const score = Math.min(
      1000,
      Math.max(0, Math.round(Number(editDetailsDraft.popularityScore) || 80))
    );

    setBusyProductId(productId);
    try {
      const res = await updateAdminProduct(productId, {
        name: editDetailsDraft.name.trim(),
        shortName: editDetailsDraft.shortName.trim(),
        category: editDetailsDraft.category.trim(),
        subcategory: editDetailsDraft.subcategory.trim() || null,
        shortDescription: editDetailsDraft.shortDescription.trim(),
        fullDescription: editDetailsDraft.fullDescription.trim(),
        ingredients: editDetailsDraft.ingredients.trim(),
        image: imageKey,
        gallery: galleryList.length > 0 ? galleryList : [imageKey],
        defaultSize: editDetailsDraft.defaultSize,
        popularityScore: score,
        isBestSeller: editDetailsDraft.isBestSeller,
        isNew: editDetailsDraft.isNew,
        dietary: editDetailsDraft.dietary,
        nutrition: cleanedNutrition,
      });

      const rawUpdated = res.product;
      setRawProductMedia((prev) => ({
        ...prev,
        [productId]: { image: rawUpdated.image, gallery: [...rawUpdated.gallery] },
      }));
      const updated = hydrateBackendProduct(rawUpdated);
      setProducts((prev) => prev.map((p) => (p.id === productId ? updated : p)));
      setEditingProductId(null);
      setEditDetailsDraft(null);
      void refreshCatalog();
      refreshInventoryAndOverview();
      refreshAuditTrail();
      showToast(`Saved full details for ${updated.shortName}`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save product details.');
    } finally {
      setBusyProductId(null);
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createDraft.name.trim().length < 2 || createDraft.shortName.trim().length < 2) {
      showToast('Enter product name and short name (at least 2 characters).');
      return;
    }
    if (createDraft.category.trim().length < 2) {
      showToast('Please provide a category.');
      return;
    }
    if (
      createDraft.shortDescription.trim().length < 5 ||
      createDraft.fullDescription.trim().length < 5
    ) {
      showToast('Enter short and full descriptions (at least 5 characters).');
      return;
    }
    if (createDraft.ingredients.trim().length < 2) {
      showToast('Please enter ingredients.');
      return;
    }

    const variantsPayload = {} as Record<
      PackSize,
      { price: number; mrp: number; stockCount: number; isAvailable: boolean }
    >;

    for (const size of ['50g', '100g', '200g'] as const) {
      const vd = createVariantDrafts[size];
      const price = Number(vd.price);
      const mrp = Number(vd.mrp);
      const stockCount = Math.floor(Number(vd.stockCount));
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(mrp) || mrp <= 0) {
        showToast(`Enter valid positive prices for ${size}.`);
        return;
      }
      if (!Number.isFinite(stockCount) || stockCount < 0) {
        showToast(`Enter valid non-negative stock for ${size}.`);
        return;
      }
      variantsPayload[size] = {
        price,
        mrp: Math.max(price, mrp),
        stockCount,
        isAvailable: vd.isAvailable,
      };
    }

    const imageKey = createDraft.image.trim() || 'brand-makhana-bowl';
    const galleryList = createDraft.galleryText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const cleanedNutrition = createDraft.nutrition
      .map((row) => ({ label: row.label.trim(), per100g: row.per100g.trim() }))
      .filter((row) => row.label && row.per100g);

    setCreatingProduct(true);
    try {
      const res = await createAdminProduct({
        name: createDraft.name.trim(),
        shortName: createDraft.shortName.trim(),
        category: createDraft.category.trim(),
        subcategory: createDraft.subcategory.trim() || undefined,
        shortDescription: createDraft.shortDescription.trim(),
        fullDescription: createDraft.fullDescription.trim(),
        ingredients: createDraft.ingredients.trim(),
        image: imageKey,
        gallery: galleryList.length > 0 ? galleryList : [imageKey],
        defaultSize: createDraft.defaultSize,
        inStock: createDraft.inStock,
        isActive: createDraft.isActive,
        isBestSeller: createDraft.isBestSeller,
        isNew: createDraft.isNew,
        popularityScore: Math.min(
          1000,
          Math.max(0, Math.round(Number(createDraft.popularityScore) || 80))
        ),
        dietary: createDraft.dietary,
        nutrition: cleanedNutrition,
        variants: variantsPayload,
      });

      const createdRaw = res.product;
      const nextRawList = [
        createdRaw,
        ...products.map((p) => {
          const media = rawProductMedia[p.id];
          return media ? { ...p, image: media.image, gallery: media.gallery } : p;
        }),
      ];
      syncProductDraftsFromList(nextRawList);
      setProducts((prev) => [hydrateBackendProduct(createdRaw), ...prev]);
      setShowCreateProduct(false);
      setCreateDraft(createEmptyProductDetailsDraft());
      setCreateVariantDrafts(createDefaultVariantDrafts());
      void refreshCatalog();
      refreshInventoryAndOverview();
      refreshAuditTrail();
      showToast(`Added ${createdRaw.shortName} to catalog`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create product.');
    } finally {
      setCreatingProduct(false);
    }
  };

  const handleDeleteProduct = async (product: Product) => {
    setBusyProductId(product.id);
    try {
      await deleteAdminProduct(product.id);
      setProducts((prev) => prev.filter((p) => p.id !== product.id));
      setConfirmDeleteProductId(null);
      if (editingProductId === product.id) {
        setEditingProductId(null);
        setEditDetailsDraft(null);
      }
      void refreshCatalog();
      refreshInventoryAndOverview();
      refreshAuditTrail();
      showToast(`Permanently deleted ${product.shortName}`);
    } catch (err) {
      setConfirmDeleteProductId(null);
      if (!openStepUpModalIfRequired(err)) {
        showToast(
          err instanceof Error
            ? err.message
            : 'Unable to delete product. Archive it instead if referenced by orders.'
        );
      }
    } finally {
      setBusyProductId(null);
    }
  };

  const handleViewCustomerOrders = async (customerId: string) => {
    if (selectedCustomerId === customerId) {
      setSelectedCustomerId(null);
      setCustomerDetail(null);
      setCustomerDetailError('');
      return;
    }

    setSelectedCustomerId(customerId);
    setCustomerDetail(null);
    setCustomerDetailError('');
    setLoadingCustomerDetail(true);
    try {
      const detail = await fetchAdminCustomerDetail(customerId);
      setCustomerDetail({
        customer: detail.customer,
        orders: detail.orders.map(hydrateBackendOrderImages),
      });
    } catch (err) {
      setCustomerDetailError(
        err instanceof Error ? err.message : 'Unable to load customer order history.'
      );
    } finally {
      setLoadingCustomerDetail(false);
    }
  };

  const handleModerateReview = async (reviewId: string, status: ReviewStatus) => {
    setBusyReviewId(reviewId);
    try {
      const note = noteDrafts[reviewId]?.trim();
      const res = await moderateAdminReview(reviewId, status, note || undefined);
      setReviews((prev) =>
        prev.map((item) =>
          item.id === reviewId ? { ...item, ...res.review } : item
        )
      );
      invalidatePublicProductReviewsCache(res.review.productId);
      if (res.productRating) {
        syncProductRatingStats(res.productRating);
      }
      void refreshCatalog({ forceDbCheck: true });
      void refreshMyReviews();
      void fetchAdminOverview().then((r) => setMetrics(r.metrics));
      refreshAuditTrail();
      showToast(
        status === 'Rejected'
          ? 'Rating hidden from public product display.'
          : 'Rating is visible on the product page.'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update rating visibility.');
    } finally {
      setBusyReviewId(null);
    }
  };

  const handleSaveStoreSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!storeSettingsDraft) return;
    if (savedStoreOpenState && !storeSettingsDraft.isStoreOpen && !confirmPauseStore) {
      setConfirmPauseStore(true);
      return;
    }

    setSettingsBusy(true);
    try {
      const res = await updateAdminStoreSettings(storeSettingsDraft);
      setStoreSettingsDraft(res.settings);
      if (typeof res.cashfreeConfigured === 'boolean') {
        setCashfreeConfigured(res.cashfreeConfigured);
      }
      if (res.cashfreeEnvironment) {
        setCashfreeEnvironment(res.cashfreeEnvironment);
      } else if (typeof res.cashfreeConfigured === 'boolean') {
        setCashfreeEnvironment(res.cashfreeConfigured ? 'production' : 'unconfigured');
      }
      setSavedStoreOpenState(res.settings.isStoreOpen);
      setConfirmPauseStore(false);
      await refreshStoreSettings();
      refreshInventoryAndOverview();
      refreshAuditTrail();
      showToast('Store settings saved and live across storefront.');
    } catch (err) {
      if (!openStepUpModalIfRequired(err)) {
        showToast(err instanceof Error ? err.message : 'Unable to save store settings.');
      }
    } finally {
      setSettingsBusy(false);
    }
  };

  const activeNavLabel =
    ADMIN_NAV_ITEMS.find((item) => item.id === activeTab)?.label ?? 'Overview';

  return (
    <div className="bg-[#FBF9F4] min-h-[calc(100vh-4rem)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {/* Top Breadcrumb & Refresh Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div>
            <nav
              aria-label="Breadcrumb"
              className="flex items-center gap-1.5 text-xs text-neutral-500 mb-1"
            >
              <button
                type="button"
                onClick={() => navigate('home')}
                className="hover:text-[#1D3F1E] cursor-pointer"
              >
                Storefront
              </button>
              <ChevronRight className="w-3.5 h-3.5" />
              <span className="font-medium text-neutral-700">Admin Console</span>
              <ChevronRight className="w-3.5 h-3.5" />
              <span className="font-semibold text-[#1D3F1E]">{activeNavLabel}</span>
            </nav>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] tracking-tight">
              Operations Console
            </h1>
          </div>

          <div className="flex items-center gap-2">
            {storeSettingsDraft && !storeSettingsDraft.isStoreOpen && (
              <span className="px-3 py-1.5 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
                Store Paused
              </span>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAllAdminData()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white hover:bg-[#F6F3EA] border border-[#EAE5D9] text-xs font-semibold text-[#1D3F1E] transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh Data</span>
            </button>
          </div>
        </div>

        {/* Mobile Horizontal Tabs */}
        <div className="lg:hidden flex items-center gap-2 overflow-x-auto pb-3 mb-5">
          {ADMIN_NAV_ITEMS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  active
                    ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white'
                    : 'bg-white border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Desktop Sidebar */}
          <aside className="hidden lg:block lg:col-span-3 bg-white rounded-2xl border border-[#EAE5D9] p-3 space-y-1 sticky top-20">
            <div className="px-3 py-2.5 border-b border-[#EAE6DC] mb-1">
              <p className="font-display text-sm font-bold text-[#1D3F1E] truncate">
                {user.name}
              </p>
              <p className="text-xs text-neutral-500 truncate">{user.email}</p>
            </div>
            {ADMIN_NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              const shortageOrPending =
                item.id === 'orders'
                  ? (metrics?.ordersByStatus['Order Placed'] ?? 0) +
                    (metrics?.shortageOrdersCount ?? 0)
                  : item.id === 'inventory'
                    ? (metrics?.lowStockVariantsCount ?? 0) +
                      (metrics?.outOfStockVariantsCount ?? 0)
                    : item.id === 'reviews'
                      ? metrics?.pendingReviewsCount ?? 0
                      : 0;

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#e8f0e6] text-[#1D3F1E]'
                      : 'text-neutral-700 hover:bg-[#FBF9F4] hover:text-[#1D3F1E]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <span className={active ? 'text-[#3a6b35]' : 'text-neutral-500'}>
                      {item.icon}
                    </span>
                    <span>{item.label}</span>
                  </span>
                  {shortageOrPending > 0 && (
                    <span className="text-xs font-bold text-[#7A4F0B] tabular-nums">
                      {shortageOrPending}
                    </span>
                  )}
                </button>
              );
            })}
          </aside>

          {/* Main Workspace */}
          <div className="lg:col-span-9 space-y-6">
            {loadError && (
              <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700 flex items-center justify-between gap-3">
                <span>{loadError}</span>
                <button
                  type="button"
                  onClick={() => void loadAllAdminData()}
                  className="px-3 py-1.5 rounded-lg bg-white border border-red-200 font-semibold text-xs cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}

            {/* OVERVIEW MODULE */}
            {activeTab === 'overview' && (() => {
              const placedCount = metrics?.ordersByStatus['Order Placed'] ?? 0;
              const processingCount = metrics?.ordersByStatus.Processing ?? 0;
              const dispatchedCount = metrics?.ordersByStatus.Dispatched ?? 0;
              const completedCount = metrics?.ordersByStatus.Completed ?? 0;
              const cancelledCount = metrics?.ordersByStatus.Cancelled ?? 0;
              const pendingOrdersCount =
                metrics?.pendingOrdersCount ??
                placedCount + processingCount + dispatchedCount;
              const monthlyPoints = metrics?.monthlyRevenues ?? [];
              const maxMonthlyRevenue = Math.max(
                1,
                ...monthlyPoints.map((m) => m.revenueRupees)
              );
              const currentMonthPoint = monthlyPoints[monthlyPoints.length - 1];

              return (
                <div className="space-y-5">
                  {/* 5 Core Overview KPIs */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5">
                    <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5">
                      <p className="text-xs font-semibold text-neutral-500">Total Visitors</p>
                      <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] tabular-nums">
                        {(metrics?.totalVisitorsCount ?? 0).toLocaleString('en-IN')}
                      </p>
                      <p className="mt-1 text-xs text-neutral-500 tabular-nums">
                        {(metrics?.totalVisitsCount ?? 0).toLocaleString('en-IN')} storefront visits
                      </p>
                    </div>

                    <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5">
                      <p className="text-xs font-semibold text-neutral-500">Total Sales</p>
                      <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] tabular-nums">
                        {(metrics?.totalSalesCount ?? metrics?.paidOrdersCount ?? 0).toLocaleString(
                          'en-IN'
                        )}
                      </p>
                      <p className="mt-1 text-xs text-neutral-500 tabular-nums">
                        {(metrics?.totalUnitsSold ?? 0).toLocaleString('en-IN')} units · Settled paid
                      </p>
                    </div>

                    <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5">
                      <p className="text-xs font-semibold text-neutral-500">Total Orders</p>
                      <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] tabular-nums">
                        {(metrics?.totalOrdersCount ?? 0).toLocaleString('en-IN')}
                      </p>
                      <p className="mt-1 text-xs text-neutral-500 tabular-nums">
                        {completedCount} completed · {cancelledCount} cancelled
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setOrderFilter(placedCount > 0 ? 'Order Placed' : 'All');
                        setOrdersPage(1);
                        setActiveTab('orders');
                      }}
                      className="text-left bg-white hover:border-[#3a6b35] rounded-2xl border border-[#EAE5D9] p-4 sm:p-5 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-neutral-500">Pending Orders</p>
                        <span className="text-[11px] font-semibold text-[#3a6b35]">
                          View
                        </span>
                      </div>
                      <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] tabular-nums">
                        {pendingOrdersCount.toLocaleString('en-IN')}
                      </p>
                      <p className="mt-1 text-xs text-neutral-500 tabular-nums">
                        {placedCount} placed · {processingCount} processing · {dispatchedCount}{' '}
                        dispatched
                      </p>
                    </button>

                    <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5 sm:col-span-2 lg:col-span-1">
                      <p className="text-xs font-semibold text-neutral-500">Total Revenue</p>
                      <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] tabular-nums">
                        ₹{(metrics?.netRevenueRupees ?? metrics?.totalRevenueRupees ?? 0).toLocaleString(
                          'en-IN'
                        )}
                      </p>
                      <p className="mt-1 text-xs text-neutral-500 tabular-nums">
                        Gross ₹{(metrics?.grossRevenueRupees ?? 0).toLocaleString('en-IN')} · Refunded
                        ₹{(metrics?.totalRefundedRupees ?? 0).toLocaleString('en-IN')}
                      </p>
                    </div>
                  </div>

                  {(metrics?.shortageOrdersCount ?? 0) > 0 && (
                    <div className="rounded-2xl bg-[#FDF5E4] border border-[#EED9AF] p-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-start gap-2.5 text-xs sm:text-sm text-[#7A4F0B]">
                        <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-bold">
                            {metrics!.shortageOrdersCount} Paid Order
                            {metrics!.shortageOrdersCount === 1 ? '' : 's'} with Inventory Shortage
                          </p>
                          <p className="text-xs mt-0.5">
                            Late online payment succeeded after stock reservation expired. Allocate
                            stock or refund the customer before dispatch.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setOrderFilter('Shortages');
                          setOrdersPage(1);
                          setActiveTab('orders');
                        }}
                        className="px-4 py-2 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold cursor-pointer"
                      >
                        Resolve Shortages
                      </button>
                    </div>
                  )}

                  {/* Monthly Revenues + Recent / Latest Orders */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
                    {/* Monthly Revenues */}
                    <div className="lg:col-span-7 bg-white rounded-2xl border border-[#EAE5D9] p-5 flex flex-col justify-between gap-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h2 className="font-display text-base font-bold text-[#1D3F1E]">
                            Monthly Revenues
                          </h2>
                          <p className="text-xs text-neutral-500">
                            Net collected revenue for the last 6 months (excludes test orders)
                          </p>
                        </div>
                        <div className="text-right tabular-nums">
                          <p className="text-[11px] font-semibold text-neutral-500">
                            {currentMonthPoint ? currentMonthPoint.label : 'This Month'}
                          </p>
                          <p className="font-display text-base font-extrabold text-[#1D3F1E]">
                            ₹{(currentMonthPoint?.revenueRupees ?? 0).toLocaleString('en-IN')}
                          </p>
                        </div>
                      </div>

                      {loading && !metrics ? (
                        <div className="h-44 rounded-xl bg-[#FBF9F4] animate-pulse" />
                      ) : monthlyPoints.length === 0 ? (
                        <p className="text-xs text-neutral-500 py-8 text-center">
                          Monthly revenue breakdown will appear as paid orders settle.
                        </p>
                      ) : (
                        <>
                          {/* 6-Month Bar Strip */}
                          <div className="grid grid-cols-6 gap-2 sm:gap-3 items-end pt-3 border-t border-[#EAE6DC]/70">
                            {monthlyPoints.map((point) => {
                              const pct =
                                point.revenueRupees > 0
                                  ? Math.max(10, Math.round((point.revenueRupees / maxMonthlyRevenue) * 100))
                                  : 0;
                              const shortMonth = point.label.split(' ')[0] || point.monthKey;
                              return (
                                <div
                                  key={point.monthKey}
                                  className="flex flex-col items-center gap-1.5 min-w-0"
                                >
                                  <span className="text-[11px] font-bold text-[#1D3F1E] tabular-nums truncate max-w-full">
                                    ₹{point.revenueRupees.toLocaleString('en-IN')}
                                  </span>
                                  <div className="w-full h-28 flex items-end justify-center px-1">
                                    <div
                                      className={`w-full max-w-[38px] rounded-t-md transition-all ${
                                        pct > 0 ? 'bg-[#3a6b35]' : 'bg-[#EAE5D9]'
                                      }`}
                                      style={{ height: pct > 0 ? `${pct}%` : '4px' }}
                                      title={`${point.label}: ₹${point.revenueRupees.toLocaleString('en-IN')} (${point.ordersCount} paid orders)`}
                                    />
                                  </div>
                                  <div className="text-center leading-tight">
                                    <p className="text-[11px] font-semibold text-neutral-700">
                                      {shortMonth}
                                    </p>
                                    <p className="text-[10px] text-neutral-500 tabular-nums">
                                      {point.ordersCount} {point.ordersCount === 1 ? 'sale' : 'sales'}
                                    </p>
                                  </div>
                                </div>
                              );
                            })}
                          </div>

                          {/* Compact Monthly Ledger Table */}
                          <div className="border-t border-[#EAE6DC] pt-3 overflow-x-auto">
                            <table className="w-full text-xs">
                              <thead>
                                <tr className="text-left text-neutral-500 border-b border-[#EAE6DC]/70">
                                  <th className="py-1.5 font-semibold">Month</th>
                                  <th className="py-1.5 font-semibold text-right">Sales</th>
                                  <th className="py-1.5 font-semibold text-right">Gross</th>
                                  <th className="py-1.5 font-semibold text-right">Refunded</th>
                                  <th className="py-1.5 font-semibold text-right">Net Revenue</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#EAE6DC]/60 tabular-nums">
                                {[...monthlyPoints].reverse().map((point) => (
                                  <tr key={point.monthKey} className="text-neutral-700">
                                    <td className="py-1.5 font-medium text-[#1D3F1E]">
                                      {point.label}
                                    </td>
                                    <td className="py-1.5 text-right">{point.ordersCount}</td>
                                    <td className="py-1.5 text-right">
                                      ₹{point.grossRupees.toLocaleString('en-IN')}
                                    </td>
                                    <td className="py-1.5 text-right">
                                      ₹{point.refundedRupees.toLocaleString('en-IN')}
                                    </td>
                                    <td className="py-1.5 text-right font-bold text-[#1D3F1E]">
                                      ₹{point.revenueRupees.toLocaleString('en-IN')}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </>
                      )}
                    </div>

                    {/* Recent / Latest Orders */}
                    <div className="lg:col-span-5 bg-white rounded-2xl border border-[#EAE5D9] p-5 flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h2 className="font-display text-base font-bold text-[#1D3F1E]">
                            Recent / Latest Orders
                          </h2>
                          <p className="text-xs text-neutral-500">
                            Latest orders placed across storefront
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setOrderFilter('All');
                            setOrdersPage(1);
                            setActiveTab('orders');
                          }}
                          className="text-xs font-semibold text-[#3a6b35] hover:text-[#1D3F1E] underline underline-offset-4 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          View All
                        </button>
                      </div>

                      {recentOrders.length === 0 ? (
                        <p className="text-xs text-neutral-600 py-6 text-center">
                          No orders recorded yet.
                        </p>
                      ) : (
                        <div className="divide-y divide-[#EAE6DC]">
                          {recentOrders.map((order) => {
                            const sMeta = getOrderStatusMeta(order.status);
                            const pStatus =
                              order.payment?.paymentStatus ?? order.paymentStatus ?? 'Pending';
                            const pMeta = getPaymentStatusMeta(pStatus);
                            const isTestOrder = Boolean(
                              order.isTestOrder ||
                                order.payment?.isTestPayment ||
                                pStatus === 'NOT CHARGED'
                            );
                            return (
                              <button
                                key={order.id}
                                type="button"
                                onClick={() => {
                                  setOrderFilter('All');
                                  setOrdersPage(1);
                                  setExpandedOrderId(order.id);
                                  setActiveTab('orders');
                                }}
                                className="w-full text-left flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-1 hover:bg-[#FBF9F4] rounded-lg px-1.5 -mx-1.5 transition-colors cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <p className="text-xs font-bold text-[#1D3F1E] truncate tabular-nums">
                                    #{order.id} · {order.customerName || order.address.fullName}
                                  </p>
                                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                    {isTestOrder && (
                                      <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-300 text-amber-800 text-[10px] font-bold uppercase tracking-wider">
                                        TEST ORDER
                                      </span>
                                    )}
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${sMeta.badgeClass}`}
                                    >
                                      {sMeta.label}
                                    </span>
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${pMeta.badgeClass}`}
                                    >
                                      {pMeta.label}
                                    </span>
                                  </div>
                                </div>
                                <div className="text-right tabular-nums shrink-0">
                                  <p className="text-xs font-extrabold text-[#1D3F1E]">
                                    ₹{order.total.toLocaleString('en-IN')}
                                  </p>
                                  <p className="text-[10px] text-neutral-500">
                                    {order.placedAt}
                                  </p>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Compact Low & Out-of-Stock Alerts */}
                  {(metrics?.lowStockAlerts ?? []).length > 0 && (
                    <div className="bg-white rounded-2xl border border-[#EAE5D9] p-5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h2 className="font-display text-base font-bold text-[#1D3F1E]">
                            Low &amp; Out-of-Stock Alerts
                          </h2>
                          <p className="text-xs text-neutral-500 tabular-nums">
                            {metrics?.outOfStockVariantsCount ?? 0} out of stock ·{' '}
                            {metrics?.lowStockVariantsCount ?? 0} at or below{' '}
                            {metrics?.lowStockThreshold ?? lowStockThreshold} units
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setInventoryFilter('LowStock');
                            setActiveTab('inventory');
                          }}
                          className="text-xs font-semibold text-[#3a6b35] hover:text-[#1D3F1E] underline underline-offset-4 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          Manage Inventory
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {metrics!.lowStockAlerts.slice(0, 6).map((alert) => (
                          <div
                            key={alert.variantId}
                            className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-[#FBF9F4] border border-[#EAE6DC]"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-[#1D3F1E] truncate">
                                {alert.productName} ({alert.packSize})
                              </p>
                              <p className="text-[11px] text-neutral-500">
                                {alert.isActive ? 'Active on storefront' : 'Archived product'}
                              </p>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded-md text-xs font-bold tabular-nums shrink-0 ${
                                alert.stockCount <= 0
                                  ? 'bg-red-50 text-red-700 border border-red-200'
                                  : 'bg-[#FDF5E4] text-[#7A4F0B] border border-[#EED9AF]'
                              }`}
                            >
                              {alert.stockCount <= 0 ? 'Out of Stock' : `${alert.stockCount} left`}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* ORDERS MODULE */}
            {activeTab === 'orders' && (
              <div className="space-y-4">
                <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        'All',
                        'Order Placed',
                        'Processing',
                        'Dispatched',
                        'Completed',
                        'Cancelled',
                        'Shortages',
                      ] as const
                    ).map((statusTab) => {
                      const active = orderFilter === statusTab;
                      return (
                        <button
                          key={statusTab}
                          type="button"
                          onClick={() => {
                            setOrderFilter(statusTab);
                            setOrdersPage(1);
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white'
                              : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
                          }`}
                        >
                          {statusTab}
                        </button>
                      );
                    })}
                  </div>

                  <input
                    type="search"
                    value={orderSearch}
                    onChange={(e) => {
                      setOrderSearch(e.target.value);
                      setOrdersPage(1);
                    }}
                    placeholder="Search Order ID, email, or Cashfree ID..."
                    className="w-full sm:w-72 px-3 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                  />
                </div>

                {filteredOrders.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center text-sm text-neutral-600">
                    No matching orders found.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredOrders.map((order) => {
                      const statusMeta = getOrderStatusMeta(order.status);
                      const paymentStatus =
                        order.payment?.paymentStatus ?? order.paymentStatus ?? 'Pending';
                      const paymentMeta = getPaymentStatusMeta(paymentStatus);
                      const isBusy = busyOrderId === order.id;
                      const isExpanded = expandedOrderId === order.id;
                      const isCancelled = order.status === 'Cancelled';
                      const isTestOrder = Boolean(
                        order.isTestOrder ||
                          order.payment?.isTestPayment ||
                          paymentStatus === 'NOT CHARGED'
                      );
                      const canFulfill =
                        !isCancelled &&
                        !isTestOrder &&
                        order.inventoryStatus === 'reserved' &&
                        (paymentStatus === 'Paid' || paymentStatus === 'Partially Refunded');
                      const isCancellingThis = cancelOrderId === order.id;

                      return (
                        <article
                          key={order.id}
                          className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5 space-y-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-display text-sm sm:text-base font-extrabold text-[#1D3F1E] tabular-nums">
                                  Order #{order.id}
                                </span>
                                {isTestOrder && (
                                  <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-300 text-amber-800 text-[10.5px] font-bold uppercase tracking-wider">
                                    TEST ORDER
                                  </span>
                                )}
                                <span
                                  className={`px-2 py-0.5 rounded-md text-xs font-semibold ${statusMeta.badgeClass}`}
                                >
                                  {statusMeta.label}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-md text-xs font-semibold ${paymentMeta.badgeClass}`}
                                >
                                  {paymentMeta.label}
                                </span>
                                {order.inventoryStatus === 'released' && (
                                  <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-neutral-100 text-neutral-600">
                                    Stock Released
                                  </span>
                                )}
                                {order.inventoryStatus === 'not_deducted' && (
                                  <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-neutral-100 text-neutral-600">
                                    Stock Not Deducted
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-neutral-600 mt-1">
                                {order.customerName || order.address.fullName} ·{' '}
                                {order.customerEmail || 'Customer'} · {order.placedAt}
                              </p>
                            </div>

                            <div className="text-right tabular-nums">
                              <p className="font-display text-base font-extrabold text-[#1D3F1E]">
                                ₹{order.total}
                              </p>
                              <p className="text-[11px] text-neutral-500">
                                {isTestOrder ? 'Test Checkout (Not Charged)' : order.paymentMethod}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#EAE6DC]/70">
                            <div className="flex flex-wrap items-center gap-2">
                              <label
                                htmlFor={`status-${order.id}`}
                                className="text-xs font-semibold text-neutral-700"
                              >
                                Fulfillment:
                              </label>
                              <select
                                id={`status-${order.id}`}
                                value={order.status}
                                disabled={isBusy || isCancelled}
                                onChange={(e) =>
                                  void handleOrderStatusChange(
                                    order.id,
                                    e.target.value as OrderStatus
                                  )
                                }
                                className="px-2.5 py-1.5 rounded-lg border border-[#EAE5D9] bg-[#FBF9F4] text-xs font-semibold text-[#1D3F1E] focus:outline-none focus:border-[#3a6b35] disabled:opacity-60"
                              >
                                <option value="Order Placed">Order Placed</option>
                                <option value="Processing" disabled={!canFulfill}>
                                  Processing
                                </option>
                                <option value="Dispatched" disabled={!canFulfill}>
                                  Dispatched
                                </option>
                                <option value="Completed" disabled={!canFulfill}>
                                  Completed
                                </option>
                                {isCancelled && <option value="Cancelled">Cancelled</option>}
                              </select>

                              {!isCancelled && order.status !== 'Completed' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    isCancellingThis
                                      ? setCancelOrderId(null)
                                      : handleOpenCancelOrder(order)
                                  }
                                  className="px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  {isCancellingThis ? 'Close Cancel' : 'Cancel Order'}
                                </button>
                              )}
                            </div>

                            <button
                              type="button"
                              onClick={() =>
                                setExpandedOrderId(isExpanded ? null : order.id)
                              }
                              className="text-xs font-semibold text-[#3a6b35] hover:text-[#1D3F1E] underline underline-offset-4 cursor-pointer"
                            >
                              {isExpanded
                                ? 'Hide Details'
                                : `View Details (${order.items.length})`}
                            </button>
                          </div>

                          {isCancelled && order.cancellationReason && (
                            <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2 text-xs text-red-700">
                              <span className="font-bold">Cancelled:</span> {order.cancellationReason}
                              {order.cancelledAt ? ` · ${formatDateTimeDisplay(order.cancelledAt)}` : ''}
                            </div>
                          )}

                          {isCancellingThis && (
                            <form
                              onSubmit={(e) => void handleConfirmCancelOrder(e, order.id)}
                              className="rounded-xl bg-red-50/70 border border-red-200 p-3.5 space-y-2.5"
                            >
                              <p className="text-xs font-bold text-red-800">
                                {isTestOrder
                                  ? `Cancel Test Order #${order.id} (No Inventory Deducted)`
                                  : `Cancel Order #${order.id} & Restore Reserved Inventory`}
                              </p>
                              <input
                                type="text"
                                required
                                value={cancelReasonInput}
                                onChange={(e) => setCancelReasonInput(e.target.value)}
                                placeholder="Reason for cancellation (required, min 3 chars)..."
                                className="w-full px-3 py-1.5 text-xs bg-white border border-red-200 rounded-lg focus:outline-none focus:border-red-400"
                              />
                              {!isTestOrder &&
                                order.paymentMethod === 'Online Payment' &&
                                (paymentStatus === 'Paid' ||
                                  paymentStatus === 'Partially Refunded') && (
                                  <label className="inline-flex items-center gap-2 text-xs text-red-900 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={cancelRefundRemaining}
                                      onChange={(e) => setCancelRefundRemaining(e.target.checked)}
                                    />
                                    <span>
                                      Automatically refund remaining online payment balance via Cashfree
                                    </span>
                                  </label>
                                )}
                              <div className="flex items-center gap-2">
                                <button
                                  type="submit"
                                  disabled={cancelBusy}
                                  className="px-3.5 py-1.5 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                                >
                                  {cancelBusy ? 'Cancelling...' : 'Confirm Cancel Order'}
                                </button>
                                <button
                                  type="button"
                                  disabled={cancelBusy}
                                  onClick={() => setCancelOrderId(null)}
                                  className="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-semibold text-neutral-700 cursor-pointer"
                                >
                                  Dismiss
                                </button>
                              </div>
                            </form>
                          )}

                          {order.inventoryStatus === 'shortage' && !isCancelled && (
                            <div className="rounded-xl bg-[#FDF5E4] border border-[#EED9AF] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
                              <div className="text-xs text-[#7A4F0B] space-y-0.5">
                                <p className="font-bold">
                                  Late Payment Inventory Shortage — Dispatch Blocked
                                </p>
                                <p>
                                  {(order.stockShortage ?? [])
                                    .map(
                                      (s) =>
                                        `${s.name} (${s.packSize}): short ${s.shortageQty} of ${s.requestedQty}`
                                    )
                                    .join(' · ') ||
                                    'Restock product variants and click Allocate Stock to fulfill.'}
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleResolveOrderShortage(order.id)}
                                className="px-3 py-1.5 rounded-lg bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                              >
                                Allocate Stock
                              </button>
                            </div>
                          )}

                          {isExpanded && (
                            <div className="pt-2 border-t border-[#EAE6DC]/60 space-y-2 text-xs text-neutral-700">
                              {order.items.map((item, idx) => (
                                <div
                                  key={`${order.id}-item-${idx}`}
                                  className="flex items-center justify-between gap-3"
                                >
                                  <span>
                                    {item.name} ({item.packSize}) × {item.quantity}
                                  </span>
                                  <span className="font-semibold tabular-nums">
                                    ₹{item.unitPrice * item.quantity}
                                  </span>
                                </div>
                              ))}
                              <div className="pt-1.5 border-t border-[#EAE6DC]/50 flex flex-wrap gap-x-5 gap-y-1 text-[11px] text-neutral-600 tabular-nums">
                                <span>Subtotal: ₹{order.subtotal}</span>
                                {(order.tax ?? 0) > 0 && (
                                  <span>
                                    GST ({order.gstRatePercent ?? 0}%{' '}
                                    {order.gstMode === 'inclusive' ? 'incl.' : 'excl.'}): ₹
                                    {order.tax}
                                  </span>
                                )}
                                <span>Handling: ₹{order.handlingFee ?? 0}</span>
                                <span>Delivery: ₹{order.deliveryFee}</span>
                                <span className="font-bold text-[#1D3F1E]">Total: ₹{order.total}</span>
                              </div>
                              {isTestOrder && (
                                <p className="text-[11px] font-semibold text-amber-800">
                                  Historical Test Order · Payment Status: NOT CHARGED · Inventory: Not deducted
                                </p>
                              )}
                              {(order.payment?.cashfreeOrderId || order.payment?.cashfreePaymentId) && (
                                <p className="text-[11px] text-neutral-500 tabular-nums">
                                  Cashfree Order: {order.payment?.cashfreeOrderId || '—'} · Payment:{' '}
                                  {order.payment?.cashfreePaymentId || '—'}
                                </p>
                              )}
                              {(order.payment?.razorpayOrderId || order.payment?.razorpayPaymentId) && (
                                <p className="text-[11px] text-neutral-500 tabular-nums">
                                  Legacy Order Ref: {order.payment?.razorpayOrderId || '—'} · Payment:{' '}
                                  {order.payment?.razorpayPaymentId || '—'}
                                </p>
                              )}
                              <p className="text-[11px] text-neutral-500">
                                Ship to: {order.address.houseBuilding}, {order.address.streetArea},{' '}
                                {order.address.city}, {order.address.state} - {order.address.pincode}{' '}
                                ({order.address.phone})
                              </p>

                              {!isCancelled && (
                                <div className="mt-2 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] p-3 space-y-2">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#1D3F1E]">
                                      Shipment Tracking &amp; Dispatch Details
                                    </span>
                                    {order.dispatchedAt && (
                                      <span className="text-[11px] text-neutral-500">
                                        Dispatched: {formatDateTimeDisplay(order.dispatchedAt)}
                                      </span>
                                    )}
                                  </div>
                                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                    <input
                                      type="text"
                                      maxLength={80}
                                      placeholder="Courier (e.g. Delhivery)"
                                      value={
                                        trackingDrafts[order.id]?.trackingCourier ??
                                        order.trackingCourier ??
                                        ''
                                      }
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setTrackingDrafts((prev) => ({
                                          ...prev,
                                          [order.id]: {
                                            trackingCourier: val,
                                            trackingNumber:
                                              prev[order.id]?.trackingNumber ??
                                              order.trackingNumber ??
                                              '',
                                            trackingUrl:
                                              prev[order.id]?.trackingUrl ??
                                              order.trackingUrl ??
                                              '',
                                          },
                                        }));
                                      }}
                                      className="px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                                    />
                                    <input
                                      type="text"
                                      maxLength={80}
                                      placeholder="Tracking / AWB Number"
                                      value={
                                        trackingDrafts[order.id]?.trackingNumber ??
                                        order.trackingNumber ??
                                        ''
                                      }
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setTrackingDrafts((prev) => ({
                                          ...prev,
                                          [order.id]: {
                                            trackingCourier:
                                              prev[order.id]?.trackingCourier ??
                                              order.trackingCourier ??
                                              '',
                                            trackingNumber: val,
                                            trackingUrl:
                                              prev[order.id]?.trackingUrl ??
                                              order.trackingUrl ??
                                              '',
                                          },
                                        }));
                                      }}
                                      className="px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                                    />
                                    <input
                                      type="url"
                                      maxLength={300}
                                      placeholder="Tracking URL (https://...)"
                                      value={
                                        trackingDrafts[order.id]?.trackingUrl ??
                                        order.trackingUrl ??
                                        ''
                                      }
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        setTrackingDrafts((prev) => ({
                                          ...prev,
                                          [order.id]: {
                                            trackingCourier:
                                              prev[order.id]?.trackingCourier ??
                                              order.trackingCourier ??
                                              '',
                                            trackingNumber:
                                              prev[order.id]?.trackingNumber ??
                                              order.trackingNumber ??
                                              '',
                                            trackingUrl: val,
                                          },
                                        }));
                                      }}
                                      className="px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                                    />
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <button
                                      type="button"
                                      disabled={isBusy || !canFulfill}
                                      onClick={() => {
                                        const draft = trackingDrafts[order.id] ?? {
                                          trackingCourier: order.trackingCourier ?? '',
                                          trackingNumber: order.trackingNumber ?? '',
                                          trackingUrl: order.trackingUrl ?? '',
                                        };
                                        const targetStatus: OrderStatus =
                                          order.status === 'Completed' ? 'Completed' : 'Dispatched';
                                        void handleOrderStatusChange(
                                          order.id,
                                          targetStatus,
                                          draft
                                        );
                                      }}
                                      className="px-3 py-1.5 rounded-lg bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                                    >
                                      {order.status === 'Dispatched' || order.status === 'Completed'
                                        ? 'Update Tracking Info'
                                        : 'Save Tracking & Mark Dispatched'}
                                    </button>
                                    {!canFulfill && (
                                      <span className="text-[11px] text-neutral-500">
                                        Order must have verified payment &amp; reserved stock before dispatch.
                                      </span>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}

                {ordersPagination && (
                  <div className="bg-white rounded-2xl border border-[#EAE5D9] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <span className="text-neutral-600 tabular-nums">
                      Page <strong>{ordersPagination.page}</strong> of{' '}
                      <strong>{ordersPagination.totalPages}</strong> ·{' '}
                      {ordersPagination.totalCount} total order
                      {ordersPagination.totalCount === 1 ? '' : 's'}
                      {ordersPageLoading ? ' · Loading...' : ''}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={ordersPageLoading || ordersPagination.page <= 1}
                        onClick={() => setOrdersPage((p) => Math.max(1, p - 1))}
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] font-semibold text-[#1D3F1E] cursor-pointer disabled:opacity-50"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={
                          ordersPageLoading ||
                          ordersPagination.page >= ordersPagination.totalPages
                        }
                        onClick={() =>
                          setOrdersPage((p) =>
                            Math.min(ordersPagination.totalPages, p + 1)
                          )
                        }
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] font-semibold text-[#1D3F1E] cursor-pointer disabled:opacity-50"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* INVENTORY MANAGEMENT MODULE */}
            {activeTab === 'inventory' && (
              <div className="space-y-4">
                <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display text-base font-bold text-[#1D3F1E]">
                        Variant Inventory Control ({inventoryVariants.length} variants across {products.length} products)
                      </h2>
                      <p className="text-xs text-neutral-600 mt-0.5">
                        Each product has 3 pack sizes (50g, 100g, 200g). Low-stock alert threshold is configured at {lowStockThreshold} units. Negative stock is blocked atomically.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
                      <span className="px-2.5 py-1 rounded-lg bg-red-50 text-red-700 font-semibold">
                        Out of Stock: {inventoryVariants.filter((v) => v.stockCount <= 0).length}
                      </span>
                      <span className="px-2.5 py-1 rounded-lg bg-[#FDF5E4] text-[#7A4F0B] font-semibold">
                        Low Stock:{' '}
                        {
                          inventoryVariants.filter(
                            (v) => v.stockCount > 0 && v.stockCount <= lowStockThreshold
                          ).length
                        }
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[#EAE6DC]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: 'All', label: 'All Variants' },
                          { id: 'LowStock', label: 'Low Stock' },
                          { id: 'OutOfStock', label: 'Out of Stock' },
                          { id: 'Disabled', label: 'Disabled' },
                        ] as const
                      ).map((tab) => {
                        const active = inventoryFilter === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setInventoryFilter(tab.id)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                              active
                                ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white'
                                : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
                            }`}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                      <select
                        aria-label="Filter inventory by category"
                        value={inventoryCategoryFilter}
                        onChange={(e) => setInventoryCategoryFilter(e.target.value)}
                        className="px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                      >
                        <option value="All">All Categories</option>
                        {inventoryCategories.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>

                      <input
                        type="search"
                        value={inventorySearch}
                        onChange={(e) => setInventorySearch(e.target.value)}
                        placeholder="Search SKU, product, pack..."
                        className="flex-1 sm:w-56 px-3 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                      />
                    </div>
                  </div>
                </div>

                {filteredInventory.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center text-sm text-neutral-600">
                    No matching inventory variants found.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredInventory.map((variant) => {
                      const draft = inventoryDrafts[variant.variantId] ?? {
                        mode: 'adjust' as const,
                        quantity: '0',
                        isAvailable: variant.isAvailable,
                        reason: '',
                      };
                      const isBusy = busyVariantId === variant.variantId;
                      const isOos = variant.stockCount <= 0;
                      const isLow = !isOos && variant.stockCount <= lowStockThreshold;

                      return (
                        <article
                          key={variant.variantId}
                          className="bg-white rounded-2xl border border-[#EAE5D9] p-4 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="w-11 h-11 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] p-1 shrink-0">
                                <ProductImage
                                  src={resolveCatalogImage(variant.image, variant.productId)}
                                  alt={variant.productName}
                                  className="w-full h-full object-contain mix-blend-multiply"
                                />
                              </div>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <h3 className="font-display text-sm font-bold text-[#1D3F1E] truncate">
                                    {variant.productName}
                                  </h3>
                                  <span className="px-2 py-0.5 rounded-md bg-[#F6F3EA] text-[#1D3F1E] text-[11px] font-bold">
                                    {variant.packSize}
                                  </span>
                                  {!variant.productIsActive && (
                                    <span className="px-2 py-0.5 rounded-md bg-neutral-100 text-neutral-600 text-[10px] font-semibold">
                                      Archived Product
                                    </span>
                                  )}
                                  {!variant.productInStock && (
                                    <span className="px-2 py-0.5 rounded-md bg-[#FDF5E4] border border-[#EED9AF] text-[#7A4F0B] text-[10px] font-semibold">
                                      Product Paused (Out of Stock)
                                    </span>
                                  )}
                                </div>
                                <p className="text-xs text-neutral-500 tabular-nums">
                                  {variant.category} · Price ₹{variant.priceRupees} (MRP ₹
                                  {variant.mrpRupees})
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 tabular-nums">
                              <span
                                className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
                                  isOos
                                    ? 'bg-red-50 text-red-700 border border-red-200'
                                    : isLow
                                      ? 'bg-[#FDF5E4] text-[#7A4F0B] border border-[#EED9AF]'
                                      : 'bg-[#E3F2DF] text-[#1D3F1E] border border-[#BADBB2]'
                                }`}
                              >
                                On hand: {variant.stockCount}
                              </span>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end pt-2 border-t border-[#EAE6DC]/70">
                            <div className="sm:col-span-2">
                              <label className="block text-[10px] font-semibold text-neutral-600 mb-1">
                                Action
                              </label>
                              <select
                                value={draft.mode}
                                onChange={(e) =>
                                  setInventoryDrafts((prev) => ({
                                    ...prev,
                                    [variant.variantId]: {
                                      ...draft,
                                      mode: e.target.value as 'adjust' | 'set',
                                      quantity:
                                        e.target.value === 'set'
                                          ? String(variant.stockCount)
                                          : '0',
                                    },
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg"
                              >
                                <option value="adjust">Adjust (+/-)</option>
                                <option value="set">Set Exact</option>
                              </select>
                            </div>

                            <div className="sm:col-span-2">
                              <label className="block text-[10px] font-semibold text-neutral-600 mb-1">
                                {draft.mode === 'set' ? 'Exact Units' : 'Delta (+/-)'}
                              </label>
                              <input
                                type="number"
                                min={draft.mode === 'set' ? 0 : undefined}
                                value={draft.quantity}
                                onChange={(e) =>
                                  setInventoryDrafts((prev) => ({
                                    ...prev,
                                    [variant.variantId]: { ...draft, quantity: e.target.value },
                                  }))
                                }
                                className="w-full px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums"
                              />
                            </div>

                            <div className="sm:col-span-4">
                              <label className="block text-[10px] font-semibold text-neutral-600 mb-1">
                                Adjustment Reason (Optional)
                              </label>
                              <input
                                type="text"
                                value={draft.reason}
                                onChange={(e) =>
                                  setInventoryDrafts((prev) => ({
                                    ...prev,
                                    [variant.variantId]: { ...draft, reason: e.target.value },
                                  }))
                                }
                                placeholder="Fresh batch received / recount"
                                className="w-full px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg"
                              />
                            </div>

                            <div className="sm:col-span-2 flex items-center h-8">
                              <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-700 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={draft.isAvailable}
                                  onChange={(e) =>
                                    setInventoryDrafts((prev) => ({
                                      ...prev,
                                      [variant.variantId]: {
                                        ...draft,
                                        isAvailable: e.target.checked,
                                      },
                                    }))
                                  }
                                />
                                <span>Enabled</span>
                              </label>
                            </div>

                            <div className="sm:col-span-2 flex justify-end">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleSaveInventoryVariant(variant)}
                                className="w-full sm:w-auto px-3.5 py-1.5 rounded-lg bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                              >
                                {isBusy ? 'Saving...' : 'Update'}
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* REFUNDS MODULE */}
            {activeTab === 'refunds' && (
              <div className="space-y-4">
                <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="font-display text-base font-bold text-[#1D3F1E]">
                        Online Payment Refunds &amp; Ledger
                      </h2>
                      <p className="text-xs text-neutral-600 mt-0.5">
                        Partial refunds keep status Partially Refunded; full balance refunds transition to Refunded with idempotency protection.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[#EAE6DC]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: 'All', label: 'All Paid Orders' },
                          { id: 'Refundable', label: 'Refundable Balance' },
                          { id: 'Refunded', label: 'Has Refunds' },
                        ] as const
                      ).map((tab) => {
                        const active = refundFilter === tab.id;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => {
                              setRefundFilter(tab.id);
                              setRefundsPage(1);
                            }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                              active
                                ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white'
                                : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
                            }`}
                          >
                            {tab.label}
                          </button>
                        );
                      })}
                    </div>

                    <input
                      type="search"
                      value={refundSearch}
                      onChange={(e) => {
                        setRefundSearch(e.target.value);
                        setRefundsPage(1);
                      }}
                      placeholder="Search order ID, email, refund/payment ID..."
                      className="w-full sm:w-64 px-3 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                    />
                  </div>
                </div>

                {filteredRefundSummaries.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center text-sm text-neutral-600">
                    No matching online payment orders found.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredRefundSummaries.map(({ order, history }) => {
                      const totalPaise = order.payment?.amount ?? rupeesToPaise(order.total);
                      const refundedPaise = order.payment?.refundedAmount ?? 0;
                      const remainingPaise = Math.max(0, totalPaise - refundedPaise);
                      const paymentStatus =
                        order.payment?.paymentStatus ?? order.paymentStatus ?? 'Paid';
                      const meta = getPaymentStatusMeta(paymentStatus);
                      const showForm = refundOrderId === order.id;

                      return (
                        <article
                          key={order.id}
                          className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5 space-y-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-display text-sm sm:text-base font-extrabold text-[#1D3F1E] tabular-nums">
                                  Order #{order.id}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-md text-xs font-semibold ${meta.badgeClass}`}
                                >
                                  {meta.label}
                                </span>
                                <span className="text-xs text-neutral-500">
                                  ({order.status})
                                </span>
                              </div>
                              <p className="text-xs text-neutral-600 mt-1 tabular-nums">
                                {order.customerEmail || order.customerName} · Paid ₹
                                {paiseToRupees(totalPaise)} · Refunded ₹
                                {paiseToRupees(refundedPaise)} · Remaining ₹
                                {paiseToRupees(remainingPaise)}
                              </p>
                              <p className="text-[11px] text-neutral-500 mt-0.5 tabular-nums">
                                {order.payment?.cashfreePaymentId
                                  ? `Cashfree Payment: ${order.payment.cashfreePaymentId}`
                                  : order.payment?.razorpayPaymentId
                                    ? `Legacy Payment: ${order.payment.razorpayPaymentId}`
                                    : 'Payment Ref: —'}
                                {order.payment?.lastRefundId
                                  ? ` · Latest Refund ID: ${order.payment.lastRefundId}`
                                  : ''}
                              </p>
                            </div>

                            {remainingPaise > 0 && !showForm && (
                              <button
                                type="button"
                                onClick={() => handleOpenRefundForm(order)}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold transition-colors cursor-pointer"
                              >
                                <IndianRupee className="w-3.5 h-3.5" />
                                <span>Issue Refund</span>
                              </button>
                            )}
                          </div>

                          {showForm && (
                            <form
                              onSubmit={(e) => void handleIssueRefund(e, order.id)}
                              className="pt-3 border-t border-[#EAE6DC] space-y-3"
                            >
                              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                                <div className="sm:col-span-3">
                                  <label
                                    htmlFor={`refund-amt-${order.id}`}
                                    className="block text-xs font-semibold text-neutral-700 mb-1"
                                  >
                                    Amount (₹)
                                  </label>
                                  <input
                                    id={`refund-amt-${order.id}`}
                                    type="number"
                                    min="1"
                                    max={paiseToRupees(remainingPaise)}
                                    step="0.01"
                                    value={refundAmountInput}
                                    onChange={(e) => {
                                      setRefundAmountInput(e.target.value);
                                      setRefundConfirmStep(false);
                                    }}
                                    className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums focus:outline-none focus:border-[#3a6b35]"
                                  />
                                </div>
                                <div className="sm:col-span-5">
                                  <label
                                    htmlFor={`refund-reason-${order.id}`}
                                    className="block text-xs font-semibold text-neutral-700 mb-1"
                                  >
                                    Reason (Optional)
                                  </label>
                                  <input
                                    id={`refund-reason-${order.id}`}
                                    type="text"
                                    value={refundReasonInput}
                                    onChange={(e) => {
                                      setRefundReasonInput(e.target.value);
                                      setRefundConfirmStep(false);
                                    }}
                                    placeholder="Damaged pack / shortage / customer request"
                                    className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                                  />
                                </div>
                                <div className="sm:col-span-4 flex items-center gap-2">
                                  <button
                                    type="submit"
                                    disabled={refundBusy}
                                    className={`px-4 py-2 rounded-lg text-white text-xs font-semibold cursor-pointer disabled:opacity-60 ${
                                      refundConfirmStep
                                        ? 'bg-red-700 hover:bg-red-800'
                                        : 'bg-[#3a6b35] hover:bg-[#2c5228]'
                                    }`}
                                  >
                                    {refundBusy
                                      ? 'Refunding...'
                                      : refundConfirmStep
                                        ? `Confirm ₹${refundAmountInput} Refund`
                                        : 'Review Refund'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={refundBusy}
                                    onClick={() => {
                                      setRefundOrderId(null);
                                      setRefundConfirmStep(false);
                                    }}
                                    className="px-3 py-2 rounded-lg border border-[#EAE5D9] text-xs font-semibold text-neutral-700 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>

                              {refundConfirmStep && (
                                <p className="text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                                  Please confirm initiating a ₹{refundAmountInput} refund for Order #
                                  {order.id} (
                                  {order.payment?.cashfreePaymentId ||
                                    order.payment?.razorpayPaymentId ||
                                    'Online Payment'}
                                  ). Click "Confirm ₹{refundAmountInput} Refund" to execute.
                                </p>
                              )}
                            </form>
                          )}

                          {history.length > 0 && (
                            <div className="pt-2 border-t border-[#EAE6DC]/60 space-y-1.5">
                              <p className="text-[11px] font-bold text-[#1D3F1E]">
                                Recorded Refund History
                              </p>
                              {history.map((entry) => (
                                <div
                                  key={entry.id}
                                  className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-[#FBF9F4] border border-[#EAE6DC] rounded-lg px-2.5 py-1.5"
                                >
                                  <span className="text-neutral-700 tabular-nums">
                                    <strong>{entry.refundId || entry.action}</strong>
                                    {entry.amountRupees !== undefined
                                      ? ` · ₹${entry.amountRupees}`
                                      : ''}
                                    {entry.reason ? ` · "${entry.reason}"` : ''}
                                  </span>
                                  <span className="text-neutral-500 tabular-nums">
                                    {entry.adminEmail} · {formatDateTimeDisplay(entry.createdAt)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}

                {refundsPagination && (
                  <div className="bg-white rounded-2xl border border-[#EAE5D9] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <span className="text-neutral-600 tabular-nums">
                      Page <strong>{refundsPagination.page}</strong> of{' '}
                      <strong>{refundsPagination.totalPages}</strong> ·{' '}
                      {refundsPagination.totalCount} total paid order
                      {refundsPagination.totalCount === 1 ? '' : 's'}
                      {refundsPageLoading ? ' · Loading...' : ''}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={refundsPageLoading || refundsPagination.page <= 1}
                        onClick={() => setRefundsPage((p) => Math.max(1, p - 1))}
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] font-semibold text-[#1D3F1E] cursor-pointer disabled:opacity-50"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={
                          refundsPageLoading ||
                          refundsPagination.page >= refundsPagination.totalPages
                        }
                        onClick={() =>
                          setRefundsPage((p) =>
                            Math.min(refundsPagination.totalPages, p + 1)
                          )
                        }
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] font-semibold text-[#1D3F1E] cursor-pointer disabled:opacity-50"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* PRODUCTS & STOCK MODULE */}
            {activeTab === 'products' && (
              <div className="space-y-4">
                <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="font-display text-base font-bold text-[#1D3F1E]">
                        Catalog &amp; Variants ({filteredProducts.length} of {products.length} products)
                      </h2>
                      <p className="text-xs text-neutral-600 mt-0.5">
                        Add products, edit details &amp; variants, archive hidden SKUs, or delete unused drafts.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowCreateProduct((prev) => !prev)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{showCreateProduct ? 'Close Form' : 'Add Product'}</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[#EAE6DC]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(['All', 'Active', 'Archived'] as const).map((statusTab) => {
                        const active = productActiveFilter === statusTab;
                        return (
                          <button
                            key={statusTab}
                            type="button"
                            onClick={() => setProductActiveFilter(statusTab)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                              active
                                ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white'
                                : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
                            }`}
                          >
                            {statusTab}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                      <select
                        aria-label="Filter products by category"
                        value={productCategoryFilter}
                        onChange={(e) => setProductCategoryFilter(e.target.value)}
                        className="px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                      >
                        <option value="All">All Categories</option>
                        {productCategories.map((cat) => (
                          <option key={cat} value={cat}>
                            {cat}
                          </option>
                        ))}
                      </select>

                      <input
                        type="search"
                        value={productSearch}
                        onChange={(e) => setProductSearch(e.target.value)}
                        placeholder="Search products, ingredients..."
                        className="flex-1 sm:w-60 px-3 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                      />
                    </div>
                  </div>
                </div>

                {showCreateProduct && (
                  <form
                    onSubmit={(e) => void handleCreateProduct(e)}
                    className="bg-white rounded-2xl border border-[#3a6b35] p-5 space-y-4"
                  >
                    <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#EAE6DC]">
                      <h3 className="font-display text-base font-bold text-[#1D3F1E]">
                        Create New Product
                      </h3>
                      <button
                        type="button"
                        onClick={() => setShowCreateProduct(false)}
                        className="text-xs font-semibold text-neutral-600 hover:text-[#1D3F1E] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                          Product Name *
                        </label>
                        <input
                          type="text"
                          required
                          value={createDraft.name}
                          onChange={(e) =>
                            setCreateDraft((p) => ({ ...p, name: e.target.value }))
                          }
                          placeholder="Roasted Makhana (Mint Pudina)"
                          className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                          Short Name *
                        </label>
                        <input
                          type="text"
                          required
                          value={createDraft.shortName}
                          onChange={(e) =>
                            setCreateDraft((p) => ({ ...p, shortName: e.target.value }))
                          }
                          placeholder="Mint Pudina"
                          className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                          Category *
                        </label>
                        <input
                          type="text"
                          list="admin-category-suggestions"
                          required
                          value={createDraft.category}
                          onChange={(e) =>
                            setCreateDraft((p) => ({ ...p, category: e.target.value }))
                          }
                          className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                          Subcategory
                        </label>
                        <input
                          type="text"
                          value={createDraft.subcategory}
                          onChange={(e) =>
                            setCreateDraft((p) => ({ ...p, subcategory: e.target.value }))
                          }
                          placeholder="Flavoured Makhana"
                          className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                          Primary Image Key or URL *
                        </label>
                        <div className="flex items-center gap-2">
                          <div className="w-9 h-9 rounded-lg bg-[#FBF9F4] border border-[#EAE5D9] p-0.5 shrink-0">
                            <ProductImage
                              src={resolveCatalogImage(createDraft.image)}
                              alt="Preview"
                              className="w-full h-full object-contain mix-blend-multiply"
                            />
                          </div>
                          <input
                            type="text"
                            list="admin-image-keys"
                            value={createDraft.image}
                            onChange={(e) =>
                              setCreateDraft((p) => ({ ...p, image: e.target.value }))
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                          Gallery Keys / URLs (comma-separated)
                        </label>
                        <input
                          type="text"
                          value={createDraft.galleryText}
                          onChange={(e) =>
                            setCreateDraft((p) => ({ ...p, galleryText: e.target.value }))
                          }
                          placeholder="brand-makhana-bowl, peri-peri-makhana"
                          className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                          Short Description *
                        </label>
                        <textarea
                          rows={2}
                          required
                          value={createDraft.shortDescription}
                          onChange={(e) =>
                            setCreateDraft((p) => ({
                              ...p,
                              shortDescription: e.target.value,
                            }))
                          }
                          className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                          Ingredients *
                        </label>
                        <textarea
                          rows={2}
                          required
                          value={createDraft.ingredients}
                          onChange={(e) =>
                            setCreateDraft((p) => ({ ...p, ingredients: e.target.value }))
                          }
                          className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                          Full Description *
                        </label>
                        <textarea
                          rows={2}
                          required
                          value={createDraft.fullDescription}
                          onChange={(e) =>
                            setCreateDraft((p) => ({
                              ...p,
                              fullDescription: e.target.value,
                            }))
                          }
                          className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                        />
                      </div>
                    </div>

                    {/* Pack Variants for New Product */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-[#EAE6DC]/70">
                      {(['50g', '100g', '200g'] as const).map((size) => (
                        <div
                          key={size}
                          className="p-3 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] space-y-2"
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-[#1D3F1E]">
                              {size} Variant
                            </span>
                            <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-neutral-700 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={createVariantDrafts[size].isAvailable}
                                onChange={(e) =>
                                  setCreateVariantDrafts((prev) => ({
                                    ...prev,
                                    [size]: { ...prev[size], isAvailable: e.target.checked },
                                  }))
                                }
                              />
                              <span>Enabled</span>
                            </label>
                          </div>
                          <div className="grid grid-cols-3 gap-1.5">
                            <div>
                              <span className="block text-[10px] text-neutral-500">Price ₹</span>
                              <input
                                type="number"
                                min="1"
                                value={createVariantDrafts[size].price}
                                onChange={(e) =>
                                  setCreateVariantDrafts((prev) => ({
                                    ...prev,
                                    [size]: { ...prev[size], price: e.target.value },
                                  }))
                                }
                                className="w-full px-2 py-1 text-xs bg-white border border-[#EAE5D9] rounded-lg tabular-nums"
                              />
                            </div>
                            <div>
                              <span className="block text-[10px] text-neutral-500">MRP ₹</span>
                              <input
                                type="number"
                                min="1"
                                value={createVariantDrafts[size].mrp}
                                onChange={(e) =>
                                  setCreateVariantDrafts((prev) => ({
                                    ...prev,
                                    [size]: { ...prev[size], mrp: e.target.value },
                                  }))
                                }
                                className="w-full px-2 py-1 text-xs bg-white border border-[#EAE5D9] rounded-lg tabular-nums"
                              />
                            </div>
                            <div>
                              <span className="block text-[10px] text-neutral-500">Stock</span>
                              <input
                                type="number"
                                min="0"
                                value={createVariantDrafts[size].stockCount}
                                onChange={(e) =>
                                  setCreateVariantDrafts((prev) => ({
                                    ...prev,
                                    [size]: { ...prev[size], stockCount: e.target.value },
                                  }))
                                }
                                className="w-full px-2 py-1 text-xs bg-white border border-[#EAE5D9] rounded-lg tabular-nums"
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Flags, Dietary Tags & Nutrition */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-[#EAE6DC]/70">
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-neutral-700">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={createDraft.isActive}
                              onChange={(e) =>
                                setCreateDraft((p) => ({ ...p, isActive: e.target.checked }))
                              }
                            />
                            <span>Active on Store</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={createDraft.inStock}
                              onChange={(e) =>
                                setCreateDraft((p) => ({ ...p, inStock: e.target.checked }))
                              }
                            />
                            <span>In Stock</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={createDraft.isBestSeller}
                              onChange={(e) =>
                                setCreateDraft((p) => ({
                                  ...p,
                                  isBestSeller: e.target.checked,
                                }))
                              }
                            />
                            <span>Best Seller</span>
                          </label>
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={createDraft.isNew}
                              onChange={(e) =>
                                setCreateDraft((p) => ({ ...p, isNew: e.target.checked }))
                              }
                            />
                            <span>New Arrival</span>
                          </label>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                          <div>
                            <label className="block text-[10px] font-semibold text-neutral-600 mb-0.5">
                              Default Pack
                            </label>
                            <select
                              value={createDraft.defaultSize}
                              onChange={(e) =>
                                setCreateDraft((p) => ({
                                  ...p,
                                  defaultSize: e.target.value as PackSize,
                                }))
                              }
                              className="px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg"
                            >
                              <option value="50g">50g</option>
                              <option value="100g">100g</option>
                              <option value="200g">200g</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-semibold text-neutral-600 mb-0.5">
                              Popularity Score
                            </label>
                            <input
                              type="number"
                              min="0"
                              max="1000"
                              value={createDraft.popularityScore}
                              onChange={(e) =>
                                setCreateDraft((p) => ({
                                  ...p,
                                  popularityScore: e.target.value,
                                }))
                              }
                              className="w-24 px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums"
                            />
                          </div>
                        </div>

                        <div>
                          <span className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Dietary Tags
                          </span>
                          <div className="flex flex-wrap gap-3 text-xs">
                            {DIETARY_OPTIONS.map((tag) => {
                              const checked = createDraft.dietary.includes(tag);
                              return (
                                <label
                                  key={tag}
                                  className="inline-flex items-center gap-1.5 cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) =>
                                      setCreateDraft((p) => ({
                                        ...p,
                                        dietary: e.target.checked
                                          ? [...p.dietary, tag]
                                          : p.dietary.filter((t) => t !== tag),
                                      }))
                                    }
                                  />
                                  <span>{tag}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-semibold text-neutral-700">
                            Nutrition Facts (Per 100g)
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setCreateDraft((p) => ({
                                ...p,
                                nutrition: [...p.nutrition, { label: '', per100g: '' }],
                              }))
                            }
                            className="text-xs font-semibold text-[#3a6b35] hover:text-[#1D3F1E] cursor-pointer"
                          >
                            + Add Row
                          </button>
                        </div>
                        <div className="space-y-1.5">
                          {createDraft.nutrition.map((row, idx) => (
                            <div key={idx} className="flex items-center gap-2">
                              <input
                                type="text"
                                placeholder="Label (e.g. Energy)"
                                value={row.label}
                                onChange={(e) =>
                                  setCreateDraft((p) => ({
                                    ...p,
                                    nutrition: p.nutrition.map((r, i) =>
                                      i === idx ? { ...r, label: e.target.value } : r
                                    ),
                                  }))
                                }
                                className="flex-1 px-2.5 py-1 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg"
                              />
                              <input
                                type="text"
                                placeholder="Value (e.g. 412 kcal)"
                                value={row.per100g}
                                onChange={(e) =>
                                  setCreateDraft((p) => ({
                                    ...p,
                                    nutrition: p.nutrition.map((r, i) =>
                                      i === idx ? { ...r, per100g: e.target.value } : r
                                    ),
                                  }))
                                }
                                className="flex-1 px-2.5 py-1 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setCreateDraft((p) => ({
                                    ...p,
                                    nutrition: p.nutrition.filter((_, i) => i !== idx),
                                  }))
                                }
                                className="text-xs text-red-600 hover:text-red-800 px-1.5 cursor-pointer"
                              >
                                ×
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="flex justify-end gap-2 pt-2">
                      <button
                        type="submit"
                        disabled={creatingProduct}
                        className="px-5 py-2.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                      >
                        {creatingProduct ? 'Creating Product...' : 'Create Product'}
                      </button>
                    </div>
                  </form>
                )}

                <datalist id="admin-category-suggestions">
                  {CATEGORY_SUGGESTIONS.map((cat) => (
                    <option key={cat} value={cat} />
                  ))}
                </datalist>
                <datalist id="admin-image-keys">
                  {BUILTIN_IMAGE_KEYS.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))}
                </datalist>

                {filteredProducts.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center text-sm text-neutral-600">
                    No matching products found.
                  </div>
                ) : (
                  filteredProducts.map((product) => {
                    const draft = priceDrafts[product.id];
                    const isBusy = busyProductId === product.id;
                    const inStock = product.inStock !== false;
                    const isActive = product.isActive !== false;
                    const hasVariantStock = (['50g', '100g', '200g'] as const).some(
                      (size) =>
                        (product.variantAvailability?.[size] ?? true) &&
                        (product.prices[size]?.price ?? 0) > 0 &&
                        (product.variantStock?.[size] ?? 0) > 0
                    );
                    const totalVariantUnits = (['50g', '100g', '200g'] as const).reduce(
                      (sum, size) =>
                        (product.variantAvailability?.[size] ?? true)
                          ? sum + Math.max(0, product.variantStock?.[size] ?? 0)
                          : sum,
                      0
                    );
                    const isManuallyPausedWithStock = !inStock && hasVariantStock;
                    const isEditingDetails =
                      editingProductId === product.id && editDetailsDraft !== null;
                    const isConfirmingDelete = confirmDeleteProductId === product.id;

                    return (
                      <article
                        key={product.id}
                        className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5 space-y-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-12 h-12 rounded-xl bg-[#FBF9F4] border border-[#EAE5D9] p-1 shrink-0">
                              <ProductImage
                                src={product.image}
                                alt={product.name}
                                className="w-full h-full object-contain mix-blend-multiply"
                              />
                            </div>
                            <div className="min-w-0">
                              <h3 className="font-display text-sm sm:text-base font-bold text-[#1D3F1E] truncate">
                                {product.name}
                              </h3>
                              <p className="text-xs text-neutral-500">
                                {product.category}
                                {product.subcategory ? ` · ${product.subcategory}` : ''}
                                {product.isBestSeller ? ' · Best Seller' : ''}
                                {product.isNew ? ' · New' : ''}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                if (!inStock && !hasVariantStock) {
                                  showToast(
                                    'All enabled pack sizes have 0 stock. Increase stock below and click Save Variants.'
                                  );
                                  return;
                                }
                                void handleToggleProductField(product, { inStock: !inStock });
                              }}
                              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                                inStock
                                  ? 'bg-[#E3F2DF] text-[#1D3F1E] border-[#BADBB2]'
                                  : isManuallyPausedWithStock
                                    ? 'bg-[#FDF5E4] text-[#7A4F0B] border-[#EED9AF]'
                                    : 'bg-red-50 text-red-700 border-red-200'
                              }`}
                            >
                              {inStock
                                ? 'In Stock'
                                : isManuallyPausedWithStock
                                  ? 'Out of Stock (Paused)'
                                  : 'Out of Stock (0 units)'}
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleToggleProductField(product, { isActive: !isActive })
                              }
                              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                                isActive
                                  ? 'bg-[#FBF9F4] text-[#1D3F1E] border-[#EAE5D9]'
                                  : 'bg-neutral-100 text-neutral-600 border-neutral-300'
                              }`}
                            >
                              <Archive className="w-3.5 h-3.5" />
                              <span>{isActive ? 'Archive' : 'Restore'}</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleOpenEditDetails(product)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[#EAE5D9] bg-white hover:bg-[#FBF9F4] text-[#1D3F1E] transition-colors cursor-pointer"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>{isEditingDetails ? 'Close Editor' : 'Edit Details'}</span>
                            </button>

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                setConfirmDeleteProductId(isConfirmingDelete ? null : product.id)
                              }
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete</span>
                            </button>
                          </div>
                        </div>

                        {isManuallyPausedWithStock && (
                          <div className="rounded-xl bg-[#FDF5E4] border border-[#EED9AF] px-3.5 py-2.5 text-xs text-[#7A4F0B] flex flex-wrap items-center justify-between gap-2">
                            <span>
                              <strong>{totalVariantUnits} units</strong> are available in enabled pack sizes, but this product is manually paused as <strong>Out of Stock</strong> on the storefront.
                            </span>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                void handleToggleProductField(product, { inStock: true })
                              }
                              className="px-2.5 py-1 rounded-lg bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-[11px] font-semibold cursor-pointer disabled:opacity-60"
                            >
                              Mark In Stock Now
                            </button>
                          </div>
                        )}

                        {isConfirmingDelete && (
                          <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
                            <p className="text-xs text-red-800">
                              Permanently delete <strong>{product.name}</strong>? Products referenced by customer order history cannot be deleted and must be archived instead.
                            </p>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDeleteProduct(product)}
                                className="px-3 py-1.5 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Confirm Delete
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmDeleteProductId(null)}
                                className="px-3 py-1.5 rounded-lg bg-white border border-red-200 text-xs font-semibold text-neutral-700 cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}

                        {isEditingDetails && editDetailsDraft && (
                          <div className="pt-3 border-t border-[#EAE6DC]/70 bg-[#FBF9F4] rounded-xl p-4 space-y-3">
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                              <div className="sm:col-span-2">
                                <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                                  Product Name
                                </label>
                                <input
                                  type="text"
                                  value={editDetailsDraft.name}
                                  onChange={(e) =>
                                    setEditDetailsDraft((prev) =>
                                      prev ? { ...prev, name: e.target.value } : prev
                                    )
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                                  Short Name
                                </label>
                                <input
                                  type="text"
                                  value={editDetailsDraft.shortName}
                                  onChange={(e) =>
                                    setEditDetailsDraft((prev) =>
                                      prev ? { ...prev, shortName: e.target.value } : prev
                                    )
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                                  Category
                                </label>
                                <input
                                  type="text"
                                  list="admin-category-suggestions"
                                  value={editDetailsDraft.category}
                                  onChange={(e) =>
                                    setEditDetailsDraft((prev) =>
                                      prev ? { ...prev, category: e.target.value } : prev
                                    )
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                                  Subcategory
                                </label>
                                <input
                                  type="text"
                                  value={editDetailsDraft.subcategory}
                                  onChange={(e) =>
                                    setEditDetailsDraft((prev) =>
                                      prev ? { ...prev, subcategory: e.target.value } : prev
                                    )
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                                  Primary Image Key / URL
                                </label>
                                <div className="flex items-center gap-2">
                                  <div className="w-8 h-8 rounded-lg bg-white border border-[#EAE5D9] p-0.5 shrink-0">
                                    <ProductImage
                                      src={resolveCatalogImage(editDetailsDraft.image, product.id)}
                                      alt="Preview"
                                      className="w-full h-full object-contain mix-blend-multiply"
                                    />
                                  </div>
                                  <input
                                    type="text"
                                    list="admin-image-keys"
                                    value={editDetailsDraft.image}
                                    onChange={(e) =>
                                      setEditDetailsDraft((prev) =>
                                        prev ? { ...prev, image: e.target.value } : prev
                                      )
                                    }
                                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                  />
                                </div>
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                                  Gallery Keys / URLs (comma-separated)
                                </label>
                                <input
                                  type="text"
                                  value={editDetailsDraft.galleryText}
                                  onChange={(e) =>
                                    setEditDetailsDraft((prev) =>
                                      prev ? { ...prev, galleryText: e.target.value } : prev
                                    )
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                />
                              </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <div>
                                <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                                  Short Description
                                </label>
                                <textarea
                                  rows={2}
                                  value={editDetailsDraft.shortDescription}
                                  onChange={(e) =>
                                    setEditDetailsDraft((prev) =>
                                      prev
                                        ? { ...prev, shortDescription: e.target.value }
                                        : prev
                                    )
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                />
                              </div>
                              <div>
                                <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                                  Ingredients
                                </label>
                                <textarea
                                  rows={2}
                                  value={editDetailsDraft.ingredients}
                                  onChange={(e) =>
                                    setEditDetailsDraft((prev) =>
                                      prev ? { ...prev, ingredients: e.target.value } : prev
                                    )
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                                  Full Description
                                </label>
                                <textarea
                                  rows={2}
                                  value={editDetailsDraft.fullDescription}
                                  onChange={(e) =>
                                    setEditDetailsDraft((prev) =>
                                      prev
                                        ? { ...prev, fullDescription: e.target.value }
                                        : prev
                                    )
                                  }
                                  className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                />
                              </div>
                            </div>

                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                              <div className="space-y-2.5">
                                <div className="flex flex-wrap items-center gap-4 text-xs font-medium text-neutral-700">
                                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={editDetailsDraft.isBestSeller}
                                      onChange={(e) =>
                                        setEditDetailsDraft((prev) =>
                                          prev
                                            ? { ...prev, isBestSeller: e.target.checked }
                                            : prev
                                        )
                                      }
                                    />
                                    <span>Best Seller</span>
                                  </label>
                                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={editDetailsDraft.isNew}
                                      onChange={(e) =>
                                        setEditDetailsDraft((prev) =>
                                          prev ? { ...prev, isNew: e.target.checked } : prev
                                        )
                                      }
                                    />
                                    <span>New Arrival</span>
                                  </label>
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-[11px] text-neutral-600">
                                      Default Pack:
                                    </span>
                                    <select
                                      value={editDetailsDraft.defaultSize}
                                      onChange={(e) =>
                                        setEditDetailsDraft((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                defaultSize: e.target.value as PackSize,
                                              }
                                            : prev
                                        )
                                      }
                                      className="px-2 py-1 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                    >
                                      <option value="50g">50g</option>
                                      <option value="100g">100g</option>
                                      <option value="200g">200g</option>
                                    </select>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <span className="text-[11px] text-neutral-600">Score:</span>
                                    <input
                                      type="number"
                                      min="0"
                                      max="1000"
                                      value={editDetailsDraft.popularityScore}
                                      onChange={(e) =>
                                        setEditDetailsDraft((prev) =>
                                          prev
                                            ? { ...prev, popularityScore: e.target.value }
                                            : prev
                                        )
                                      }
                                      className="w-16 px-2 py-1 text-xs bg-white border border-[#EAE5D9] rounded-lg tabular-nums"
                                    />
                                  </div>
                                </div>

                                <div>
                                  <span className="block text-[11px] font-semibold text-neutral-700 mb-1">
                                    Dietary Tags
                                  </span>
                                  <div className="flex flex-wrap gap-3 text-xs">
                                    {DIETARY_OPTIONS.map((tag) => {
                                      const checked = editDetailsDraft.dietary.includes(tag);
                                      return (
                                        <label
                                          key={tag}
                                          className="inline-flex items-center gap-1.5 cursor-pointer"
                                        >
                                          <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={(e) =>
                                              setEditDetailsDraft((prev) =>
                                                prev
                                                  ? {
                                                      ...prev,
                                                      dietary: e.target.checked
                                                        ? [...prev.dietary, tag]
                                                        : prev.dietary.filter((t) => t !== tag),
                                                    }
                                                  : prev
                                              )
                                            }
                                          />
                                          <span>{tag}</span>
                                        </label>
                                      );
                                    })}
                                  </div>
                                </div>
                              </div>

                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between">
                                  <span className="text-[11px] font-semibold text-neutral-700">
                                    Nutrition Facts (Per 100g)
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setEditDetailsDraft((prev) =>
                                        prev
                                          ? {
                                              ...prev,
                                              nutrition: [
                                                ...prev.nutrition,
                                                { label: '', per100g: '' },
                                              ],
                                            }
                                          : prev
                                      )
                                    }
                                    className="text-xs font-semibold text-[#3a6b35] hover:text-[#1D3F1E] cursor-pointer"
                                  >
                                    + Add Row
                                  </button>
                                </div>
                                {editDetailsDraft.nutrition.map((row, idx) => (
                                  <div key={idx} className="flex items-center gap-2">
                                    <input
                                      type="text"
                                      value={row.label}
                                      onChange={(e) =>
                                        setEditDetailsDraft((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                nutrition: prev.nutrition.map((r, i) =>
                                                  i === idx ? { ...r, label: e.target.value } : r
                                                ),
                                              }
                                            : prev
                                        )
                                      }
                                      className="flex-1 px-2 py-1 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                    />
                                    <input
                                      type="text"
                                      value={row.per100g}
                                      onChange={(e) =>
                                        setEditDetailsDraft((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                nutrition: prev.nutrition.map((r, i) =>
                                                  i === idx
                                                    ? { ...r, per100g: e.target.value }
                                                    : r
                                                ),
                                              }
                                            : prev
                                        )
                                      }
                                      className="flex-1 px-2 py-1 text-xs bg-white border border-[#EAE5D9] rounded-lg"
                                    />
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditDetailsDraft((prev) =>
                                          prev
                                            ? {
                                                ...prev,
                                                nutrition: prev.nutrition.filter(
                                                  (_, i) => i !== idx
                                                ),
                                              }
                                            : prev
                                        )
                                      }
                                      className="text-xs text-red-600 px-1.5 cursor-pointer"
                                    >
                                      ×
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>

                            <div className="flex justify-end gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingProductId(null);
                                  setEditDetailsDraft(null);
                                }}
                                className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] bg-white text-xs font-semibold text-neutral-700 cursor-pointer"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleSaveProductDetails(product.id)}
                                className="px-4 py-1.5 rounded-lg bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                              >
                                Save Product Details
                              </button>
                            </div>
                          </div>
                        )}

                        {draft && (
                          <div className="pt-3 border-t border-[#EAE6DC]/70 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                            {(['50g', '100g', '200g'] as const).map((size) => {
                              const variantEnabled =
                                availabilityDrafts[product.id]?.[size] ?? true;
                              return (
                                <div key={size} className="space-y-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-[11px] font-bold text-[#1D3F1E]">
                                      {size} Pack
                                    </span>
                                    <label className="inline-flex items-center gap-1 text-[10px] font-semibold text-neutral-600 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={variantEnabled}
                                        onChange={(e) =>
                                          setAvailabilityDrafts((prev) => ({
                                            ...prev,
                                            [product.id]: {
                                              ...(prev[product.id] ?? {
                                                '50g': true,
                                                '100g': true,
                                                '200g': true,
                                              }),
                                              [size]: e.target.checked,
                                            },
                                          }))
                                        }
                                      />
                                      <span>Enabled</span>
                                    </label>
                                  </div>
                                  <div className="grid grid-cols-3 gap-1.5">
                                    <div>
                                      <span className="block text-[10px] text-neutral-500">
                                        Price ₹
                                      </span>
                                      <input
                                        type="number"
                                        min="1"
                                        aria-label={`${product.shortName} ${size} selling price`}
                                        value={draft[size].price}
                                        onChange={(e) =>
                                          setPriceDrafts((prev) => ({
                                            ...prev,
                                            [product.id]: {
                                              ...prev[product.id],
                                              [size]: {
                                                ...prev[product.id][size],
                                                price: e.target.value,
                                              },
                                            },
                                          }))
                                        }
                                        className="w-full px-2 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums focus:outline-none focus:border-[#3a6b35]"
                                      />
                                    </div>
                                    <div>
                                      <span className="block text-[10px] text-neutral-500">
                                        MRP ₹
                                      </span>
                                      <input
                                        type="number"
                                        min="1"
                                        aria-label={`${product.shortName} ${size} MRP`}
                                        value={draft[size].mrp}
                                        onChange={(e) =>
                                          setPriceDrafts((prev) => ({
                                            ...prev,
                                            [product.id]: {
                                              ...prev[product.id],
                                              [size]: {
                                                ...prev[product.id][size],
                                                mrp: e.target.value,
                                              },
                                            },
                                          }))
                                        }
                                        className="w-full px-2 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums text-neutral-500 focus:outline-none focus:border-[#3a6b35]"
                                      />
                                    </div>
                                    <div>
                                      <span className="block text-[10px] text-neutral-500">
                                        Stock
                                      </span>
                                      <input
                                        type="number"
                                        min="0"
                                        aria-label={`${product.shortName} ${size} stock count`}
                                        value={stockDrafts[product.id]?.[size] ?? '0'}
                                        onChange={(e) =>
                                          setStockDrafts((prev) => ({
                                            ...prev,
                                            [product.id]: {
                                              ...(prev[product.id] ?? {
                                                '50g': '0',
                                                '100g': '0',
                                                '200g': '0',
                                              }),
                                              [size]: e.target.value,
                                            },
                                          }))
                                        }
                                        className="w-full px-2 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums text-[#1D3F1E] focus:outline-none focus:border-[#3a6b35]"
                                      />
                                    </div>
                                  </div>
                                </div>
                              );
                            })}

                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleSaveProductPrices(product.id)}
                              className="px-4 py-2 rounded-lg bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60"
                            >
                              Save Variants
                            </button>
                          </div>
                        )}
                      </article>
                    );
                  })
                )}
              </div>
            )}

            {/* CUSTOMERS DIRECTORY MODULE */}
            {activeTab === 'customers' && (
              <div className="space-y-4">
                <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { id: 'All', label: 'All' },
                        { id: 'PaidOrders', label: 'With Paid Orders' },
                        { id: 'NoOrders', label: 'No Orders' },
                        { id: 'CustomersOnly', label: 'Customers' },
                        { id: 'Admins', label: 'Admins' },
                      ] as const
                    ).map((tab) => {
                      const active = customerFilter === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => {
                            setCustomerFilter(tab.id);
                            setCustomersPage(1);
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white'
                              : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
                          }`}
                        >
                          {tab.label}
                        </button>
                      );
                    })}
                  </div>

                  <input
                    type="search"
                    value={customerSearch}
                    onChange={(e) => {
                      setCustomerSearch(e.target.value);
                      setCustomersPage(1);
                    }}
                    placeholder="Search name, email, or phone..."
                    className="w-full sm:w-64 px-3 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                  />
                </div>

                {filteredCustomers.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center text-sm text-neutral-600">
                    No matching registered customers found.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredCustomers.map((customer) => {
                      const isOpen = selectedCustomerId === customer.id;
                      return (
                        <article
                          key={customer.id}
                          className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-4">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="font-display text-sm sm:text-base font-bold text-[#1D3F1E]">
                                  {customer.name}
                                </h3>
                                <span
                                  className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                                    customer.role === 'admin'
                                      ? 'bg-[#1D3F1E] text-white'
                                      : 'bg-[#F6F3EA] text-[#1D3F1E]'
                                  }`}
                                >
                                  {customer.role === 'admin' ? 'Admin' : 'Customer'}
                                </span>
                                {customer.providers.map((provider) => (
                                  <span
                                    key={provider}
                                    className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#e8f0e6] text-[#2c5228]"
                                  >
                                    {provider === 'google' ? 'Google' : 'Email OTP'}
                                  </span>
                                ))}
                              </div>
                              <p className="text-xs text-neutral-600">
                                {customer.email}
                                {customer.phone ? ` · ${customer.phone}` : ' · No phone saved'}
                              </p>
                              <p className="text-[11px] text-neutral-500">
                                Registered: {formatReviewDate(customer.createdAt)}
                                {customer.lastOrderAt
                                  ? ` · Last order: ${formatReviewDate(customer.lastOrderAt)}`
                                  : ''}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-4">
                              <div className="text-left sm:text-right tabular-nums space-y-0.5">
                                <p className="font-display text-base font-extrabold text-[#1D3F1E]">
                                  ₹{customer.totalPaidSpendRupees}
                                </p>
                                <p className="text-xs text-neutral-600">
                                  {customer.orderCount} total order
                                  {customer.orderCount === 1 ? '' : 's'} ·{' '}
                                  {customer.paidOrderCount} paid
                                  {customer.totalRefundedRupees > 0
                                    ? ` · ₹${customer.totalRefundedRupees} refunded`
                                    : ''}
                                </p>
                              </div>

                              <button
                                type="button"
                                onClick={() => void handleViewCustomerOrders(customer.id)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] text-xs font-semibold text-[#1D3F1E] cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>{isOpen ? 'Hide Orders' : 'View Orders'}</span>
                              </button>
                            </div>
                          </div>

                          {isOpen && (
                            <div className="pt-3 border-t border-[#EAE6DC]/80 space-y-2">
                              {loadingCustomerDetail ? (
                                <div className="flex items-center gap-2 text-xs text-neutral-600 py-2">
                                  <Loader2 className="w-4 h-4 animate-spin text-[#3a6b35]" />
                                  <span>Loading customer order history...</span>
                                </div>
                              ) : customerDetailError ? (
                                <p className="text-xs text-red-700">{customerDetailError}</p>
                              ) : customerDetail && customerDetail.orders.length === 0 ? (
                                <p className="text-xs text-neutral-600">
                                  This customer has not placed any orders yet.
                                </p>
                              ) : (
                                customerDetail?.orders.map((ord) => {
                                  const pStatus =
                                    ord.payment?.paymentStatus ?? ord.paymentStatus ?? 'Pending';
                                  const isTestOrd = Boolean(
                                    ord.isTestOrder ||
                                      ord.payment?.isTestPayment ||
                                      pStatus === 'NOT CHARGED'
                                  );
                                  const sMeta = getOrderStatusMeta(ord.status);
                                  const pMeta = getPaymentStatusMeta(pStatus);
                                  return (
                                    <div
                                      key={ord.id}
                                      className="rounded-xl bg-[#FBF9F4] border border-[#EAE6DC] p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                                    >
                                      <div className="space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span className="font-bold text-[#1D3F1E] tabular-nums">
                                            Order #{ord.id}
                                          </span>
                                          {isTestOrd && (
                                            <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-300 text-amber-800 text-[10px] font-bold uppercase tracking-wider">
                                              TEST ORDER
                                            </span>
                                          )}
                                          <span
                                            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${sMeta.badgeClass}`}
                                          >
                                            {sMeta.label}
                                          </span>
                                          <span
                                            className={`px-2 py-0.5 rounded text-[10px] font-semibold ${pMeta.badgeClass}`}
                                          >
                                            {pMeta.label}
                                          </span>
                                        </div>
                                        <p className="text-[11px] text-neutral-600">
                                          {ord.items
                                            .map((i) => `${i.name} (${i.packSize}) × ${i.quantity}`)
                                            .join(', ')}{' '}
                                          · {ord.placedAt}
                                        </p>
                                      </div>
                                      <div className="text-right tabular-nums">
                                        <p className="font-bold text-[#1D3F1E]">₹{ord.total}</p>
                                        <p className="text-[10px] text-neutral-500">
                                          {isTestOrd ? 'Test Order (Not Charged)' : ord.paymentMethod}
                                        </p>
                                      </div>
                                    </div>
                                  );
                                })
                              )}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}

                {customersPagination && (
                  <div className="bg-white rounded-2xl border border-[#EAE5D9] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <span className="text-neutral-600 tabular-nums">
                      Page <strong>{customersPagination.page}</strong> of{' '}
                      <strong>{customersPagination.totalPages}</strong> ·{' '}
                      {customersPagination.totalCount} total user
                      {customersPagination.totalCount === 1 ? '' : 's'}
                      {customersPageLoading ? ' · Loading...' : ''}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={customersPageLoading || customersPagination.page <= 1}
                        onClick={() => setCustomersPage((p) => Math.max(1, p - 1))}
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] font-semibold text-[#1D3F1E] cursor-pointer disabled:opacity-50"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={
                          customersPageLoading ||
                          customersPagination.page >= customersPagination.totalPages
                        }
                        onClick={() =>
                          setCustomersPage((p) =>
                            Math.min(customersPagination.totalPages, p + 1)
                          )
                        }
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F6F3EA] font-semibold text-[#1D3F1E] cursor-pointer disabled:opacity-50"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* STAR RATING MODERATION MODULE */}
            {activeTab === 'reviews' && (
              <div className="space-y-4">
                <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { key: 'All', label: 'All Ratings' },
                        { key: 'Approved', label: 'Visible' },
                        { key: 'Rejected', label: 'Hidden' },
                        ...(reviewCounts.Pending > 0
                          ? [{ key: 'Pending' as const, label: 'Pending' }]
                          : []),
                      ] as const
                    ).map((tab) => {
                      const active = reviewFilter === tab.key;
                      return (
                        <button
                          key={tab.key}
                          type="button"
                          onClick={() => setReviewFilter(tab.key)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer tabular-nums ${
                            active
                              ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white'
                              : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
                          }`}
                        >
                          {tab.label} ({reviewCounts[tab.key]})
                        </button>
                      );
                    })}
                  </div>

                  <input
                    type="search"
                    value={reviewSearch}
                    onChange={(e) => setReviewSearch(e.target.value)}
                    placeholder="Search product, customer, order ID..."
                    className="w-full sm:w-64 px-3 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                  />
                </div>

                {filteredReviews.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center text-sm text-neutral-600">
                    No {reviewFilter === 'All' ? '' : reviewFilter === 'Approved' ? 'visible ' : reviewFilter === 'Rejected' ? 'hidden ' : 'pending '}
                    product ratings found.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredReviews.map((review) => {
                      const isBusy = busyReviewId === review.id;
                      const statusLabel =
                        review.status === 'Approved'
                          ? 'Visible'
                          : review.status === 'Rejected'
                            ? 'Hidden'
                            : 'Pending';
                      return (
                        <article
                          key={review.id}
                          className="bg-white rounded-2xl border border-[#EAE5D9] p-4 sm:p-5 space-y-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-display text-sm font-bold text-[#1D3F1E]">
                                  {review.productName || review.productId}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-md text-xs font-semibold ${
                                    review.status === 'Approved'
                                      ? 'bg-[#E3F2DF] text-[#1D3F1E]'
                                      : review.status === 'Rejected'
                                        ? 'bg-red-50 text-red-700'
                                        : 'bg-[#FDF5E4] text-[#7A4F0B]'
                                  }`}
                                >
                                  {statusLabel}
                                </span>
                                {review.verifiedPurchase && (
                                  <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[#e8f0e6] text-[#2c5228]">
                                    Verified Purchase
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-neutral-500 mt-1">
                                By {review.customerName} ({review.customerEmail || review.userId}) ·
                                Order #{review.orderId} ·{' '}
                                {formatReviewDate(review.updatedAt || review.createdAt)}
                              </p>
                            </div>

                            <div className="inline-flex items-center gap-2">
                              <StarRatingDisplay rating={review.rating} size="sm" />
                              <span className="text-xs font-bold text-[#1D3F1E] tabular-nums">
                                {review.rating}/5
                              </span>
                            </div>
                          </div>

                          <div className="pt-2 border-t border-[#EAE6DC]/70 flex flex-wrap items-center justify-between gap-2.5">
                            <input
                              type="text"
                              value={noteDrafts[review.id] ?? review.moderationNote ?? ''}
                              onChange={(e) =>
                                setNoteDrafts((prev) => ({
                                  ...prev,
                                  [review.id]: e.target.value,
                                }))
                              }
                              placeholder="Optional moderation reason (e.g. suspicious activity)..."
                              className="flex-1 min-w-[200px] px-3 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                            />

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy || review.status === 'Approved'}
                                onClick={() => void handleModerateReview(review.id, 'Approved')}
                                className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-[#3a6b35] hover:bg-[#2c5228] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Restore Rating</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy || review.status === 'Rejected'}
                                onClick={() => void handleModerateReview(review.id, 'Rejected')}
                                className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 disabled:opacity-50 text-red-700 text-xs font-semibold cursor-pointer"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                <span>Hide Rating</span>
                              </button>
                            </div>
                          </div>
                        </article>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* AUDIT LOGS MODULE */}
            {activeTab === 'audit' && (
              <div className="space-y-4">
                <div className="bg-white rounded-2xl border border-[#EAE5D9] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      ['All', 'order', 'product', 'inventory', 'review', 'settings'] as const
                    ).map((target) => {
                      const active = auditTargetFilter === target;
                      return (
                        <button
                          key={target}
                          type="button"
                          onClick={() => setAuditTargetFilter(target)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#1D3F1E] border-[#1D3F1E] text-white'
                              : 'bg-[#FBF9F4] border-[#EAE5D9] text-neutral-700 hover:border-[#3a6b35]'
                          }`}
                        >
                          {formatAuditTargetLabel(target)}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                    <select
                      aria-label="Filter by audit action"
                      value={auditActionFilter}
                      onChange={(e) => setAuditActionFilter(e.target.value)}
                      className="px-2.5 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                    >
                      <option value="All">All Actions</option>
                      {availableAuditActions.map((act) => (
                        <option key={act} value={act}>
                          {act}
                        </option>
                      ))}
                    </select>

                    <input
                      type="search"
                      value={auditSearch}
                      onChange={(e) => setAuditSearch(e.target.value)}
                      placeholder="Search admin, target ID, or details..."
                      className="flex-1 sm:w-60 px-3 py-1.5 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:bg-white focus:border-[#3a6b35]"
                    />
                  </div>
                </div>

                {filteredAuditLogs.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center text-sm text-neutral-600">
                    No matching audit log entries recorded.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {filteredAuditLogs.map((log) => (
                      <article
                        key={log.id}
                        className="bg-white rounded-2xl border border-[#EAE5D9] p-4 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="px-2.5 py-0.5 rounded-md bg-[#e8f0e6] text-[#1D3F1E] text-xs font-bold">
                              {log.action}
                            </span>
                            <span className="text-xs font-semibold text-neutral-700">
                              {log.targetType} #{log.targetId}
                            </span>
                          </div>
                          <span className="text-[11px] text-neutral-500 tabular-nums">
                            {formatDateTimeDisplay(log.createdAt)}
                          </span>
                        </div>

                        <p className="text-xs text-neutral-600">
                          Admin: <span className="font-semibold text-[#1D3F1E]">{log.adminEmail}</span>
                        </p>

                        {Object.keys(log.details).length > 0 && (
                          <pre className="text-[11px] leading-relaxed bg-[#FBF9F4] border border-[#EAE6DC] rounded-xl p-2.5 text-neutral-700 overflow-x-auto whitespace-pre-wrap break-words">
                            {JSON.stringify(log.details, null, 2)}
                          </pre>
                        )}
                      </article>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* STORE SETTINGS MODULE */}
            {activeTab === 'settings' && (
              <div className="space-y-4">
                {!storeSettingsDraft ? (
                  <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 text-center text-sm text-neutral-600">
                    Loading store settings...
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => void handleSaveStoreSettings(e)}
                    className="bg-white rounded-2xl border border-[#EAE5D9] p-5 sm:p-6 space-y-6"
                  >
                    <div className="border-b border-[#EAE6DC] pb-4">
                      <h2 className="font-display text-lg font-extrabold text-[#1D3F1E]">
                        Store Configuration &amp; Checkout Rules
                      </h2>
                      <p className="text-xs text-neutral-600 mt-0.5">
                        Settings are persisted in MongoDB Atlas and enforced live across cart totals, checkout validation, support page, and admin alerts.
                      </p>
                    </div>

                    {/* Brand & Support Details */}
                    <div className="space-y-3">
                      <h3 className="font-display text-sm font-bold text-[#1D3F1E]">
                        Storefront Identity &amp; Customer Support
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Store Name
                          </label>
                          <input
                            type="text"
                            required
                            value={storeSettingsDraft.storeName}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, storeName: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Support Email
                          </label>
                          <input
                            type="email"
                            required
                            value={storeSettingsDraft.supportEmail}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, supportEmail: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Support Phone
                          </label>
                          <input
                            type="text"
                            required
                            value={storeSettingsDraft.supportPhone}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, supportPhone: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Support Hours
                          </label>
                          <input
                            type="text"
                            required
                            value={storeSettingsDraft.supportHours}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, supportHours: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Est. Dispatch Window (Hours)
                          </label>
                          <input
                            type="number"
                            min="1"
                            max="168"
                            required
                            value={storeSettingsDraft.estimatedDispatchHours}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p
                                  ? {
                                      ...p,
                                      estimatedDispatchHours: Math.max(
                                        1,
                                        Math.round(Number(e.target.value) || 24)
                                      ),
                                    }
                                  : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Fees, Thresholds & Inventory */}
                    <div className="space-y-3 pt-4 border-t border-[#EAE6DC]">
                      <h3 className="font-display text-sm font-bold text-[#1D3F1E]">
                        Pricing, Delivery &amp; Inventory Thresholds
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Delivery Fee (₹)
                          </label>
                          <input
                            type="number"
                            min="0"
                            max="500"
                            required
                            value={storeSettingsDraft.deliveryFeeRupees}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p
                                  ? {
                                      ...p,
                                      deliveryFeeRupees: Math.max(0, Number(e.target.value) || 0),
                                    }
                                  : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Free Delivery Threshold (₹)
                          </label>
                          <input
                            type="number"
                            min="0"
                            max="10000"
                            required
                            value={storeSettingsDraft.freeDeliveryThresholdRupees}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p
                                  ? {
                                      ...p,
                                      freeDeliveryThresholdRupees: Math.max(
                                        0,
                                        Number(e.target.value) || 0
                                      ),
                                    }
                                  : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Handling Fee (₹)
                          </label>
                          <input
                            type="number"
                            min="0"
                            max="200"
                            required
                            value={storeSettingsDraft.handlingFeeRupees}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p
                                  ? {
                                      ...p,
                                      handlingFeeRupees: Math.max(0, Number(e.target.value) || 0),
                                    }
                                  : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Minimum Order Value (₹, 0 = none)
                          </label>
                          <input
                            type="number"
                            min="0"
                            max="10000"
                            required
                            value={storeSettingsDraft.minOrderValueRupees}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p
                                  ? {
                                      ...p,
                                      minOrderValueRupees: Math.max(
                                        0,
                                        Number(e.target.value) || 0
                                      ),
                                    }
                                  : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Low-Stock Alert Threshold (Units)
                          </label>
                          <input
                            type="number"
                            min="1"
                            max="100"
                            required
                            value={storeSettingsDraft.lowStockThreshold}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p
                                  ? {
                                      ...p,
                                      lowStockThreshold: Math.min(
                                        100,
                                        Math.max(1, Math.round(Number(e.target.value) || 10))
                                      ),
                                    }
                                  : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Online Stock Hold Window (Minutes)
                          </label>
                          <input
                            type="number"
                            min="5"
                            max="60"
                            required
                            value={storeSettingsDraft.onlineReservationTtlMinutes}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p
                                  ? {
                                      ...p,
                                      onlineReservationTtlMinutes: Math.min(
                                        60,
                                        Math.max(5, Math.round(Number(e.target.value) || 15))
                                      ),
                                    }
                                  : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Payment Methods & Storefront Status */}
                    <div className="space-y-3 pt-4 border-t border-[#EAE6DC]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-display text-sm font-bold text-[#1D3F1E]">
                          Prepaid Online Payment &amp; Storefront Availability
                        </h3>
                        <span
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                            !cashfreeConfigured || cashfreeEnvironment !== 'production'
                              ? 'bg-[#FDF5E4] text-[#7A4F0B] border border-[#EED9AF]'
                              : 'bg-[#e8f0e6] text-[#1D3F1E]'
                          }`}
                        >
                          {!cashfreeConfigured || cashfreeEnvironment !== 'production'
                            ? 'Cashfree Production Not Configured — Payments Blocked'
                            : 'Cashfree Production Mode Active'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-6 text-xs font-semibold text-neutral-700">
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={storeSettingsDraft.enableOnlinePayment}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, enableOnlinePayment: e.target.checked } : p
                              )
                            }
                          />
                          <span>Enable Online Payment (Cashfree Production Only)</span>
                        </label>
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={storeSettingsDraft.isStoreOpen}
                            onChange={(e) => {
                              setConfirmPauseStore(false);
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, isStoreOpen: e.target.checked } : p
                              );
                            }}
                          />
                          <span>Store Open for New Orders</span>
                        </label>
                      </div>

                      {!storeSettingsDraft.isStoreOpen && (
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Store Paused Banner Notice (shown on checkout)
                          </label>
                          <textarea
                            rows={2}
                            required
                            value={storeSettingsDraft.closureNotice}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, closureNotice: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                      )}

                      {confirmPauseStore && (
                        <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-800 font-semibold">
                          Warning: Saving with &ldquo;Store Open&rdquo; unchecked will pause all new online checkouts across the storefront. Click &ldquo;Confirm Pause &amp; Save Settings&rdquo; to apply.
                        </div>
                      )}
                    </div>

                    {/* GST & Tax Invoice Settings */}
                    <div className="space-y-3 pt-4 border-t border-[#EAE6DC]">
                      <div>
                        <h3 className="font-display text-sm font-bold text-[#1D3F1E]">
                          GST &amp; Tax Invoice Configuration
                        </h3>
                        <p className="text-[11px] text-neutral-500 mt-0.5">
                          Configure GST rate, HSN code, and inclusive/exclusive calculation shown on checkout and customer tax invoices.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-6 text-xs font-semibold text-neutral-700">
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(storeSettingsDraft.gstEnabled)}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, gstEnabled: e.target.checked } : p
                              )
                            }
                          />
                          <span>Enable GST Calculation &amp; Breakdown</span>
                        </label>
                        <label className="inline-flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            disabled={!storeSettingsDraft.gstEnabled}
                            checked={Boolean(storeSettingsDraft.pricesIncludeGst)}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, pricesIncludeGst: e.target.checked } : p
                              )
                            }
                          />
                          <span>Catalog Prices Include GST (Tax-Inclusive)</span>
                        </label>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            GST Rate (%)
                          </label>
                          <input
                            type="number"
                            min="0"
                            max="28"
                            step="0.5"
                            value={storeSettingsDraft.gstRatePercent ?? 0}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p
                                  ? {
                                      ...p,
                                      gstRatePercent: Math.min(
                                        28,
                                        Math.max(0, Number(e.target.value) || 0)
                                      ),
                                    }
                                  : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Default HSN Code
                          </label>
                          <input
                            type="text"
                            maxLength={20}
                            placeholder="e.g. 21069099"
                            value={storeSettingsDraft.hsnCode ?? ''}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, hsnCode: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Delivery Pincode Serviceability */}
                    <div className="space-y-3 pt-4 border-t border-[#EAE6DC]">
                      <div>
                        <h3 className="font-display text-sm font-bold text-[#1D3F1E]">
                          Delivery Pincode Serviceability
                        </h3>
                        <p className="text-[11px] text-neutral-500 mt-0.5">
                          Control which delivery pincodes can check out. Supports 6-digit pincodes (e.g. 400001) or 3-digit prefixes (e.g. 380*).
                        </p>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Serviceability Mode
                          </label>
                          <select
                            value={storeSettingsDraft.serviceabilityMode ?? 'all'}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p
                                  ? {
                                      ...p,
                                      serviceabilityMode: e.target.value as
                                        | 'all'
                                        | 'allowlist'
                                        | 'blocklist',
                                    }
                                  : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          >
                            <option value="all">All Pincodes (Pan-India)</option>
                            <option value="allowlist">Only Listed Pincodes / Prefixes</option>
                            <option value="blocklist">Exclude Listed Pincodes / Prefixes</option>
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Pincode Rules (comma or newline separated)
                          </label>
                          <textarea
                            rows={2}
                            maxLength={4000}
                            placeholder="e.g. 400001, 400002, 560*, 110*"
                            value={storeSettingsDraft.serviceablePincodesText ?? ''}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, serviceablePincodesText: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Legal & Regulatory Disclosures */}
                    <div className="space-y-3 pt-4 border-t border-[#EAE6DC]">
                      <div>
                        <h3 className="font-display text-sm font-bold text-[#1D3F1E]">
                          Legal Entity, Compliance &amp; Grievance Officer Disclosures
                        </h3>
                        <p className="text-[11px] text-neutral-500 mt-0.5">
                          Displayed on Legal Policy pages and printed GST invoices when configured by the store owner.
                        </p>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Registered Legal Entity Name
                          </label>
                          <input
                            type="text"
                            maxLength={160}
                            placeholder="Registered company / proprietor name"
                            value={storeSettingsDraft.legalEntityName ?? ''}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, legalEntityName: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            GSTIN (Optional)
                          </label>
                          <input
                            type="text"
                            maxLength={32}
                            placeholder="15-character GSTIN"
                            value={storeSettingsDraft.gstin ?? ''}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, gstin: e.target.value.toUpperCase() } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            FSSAI License No. (Optional)
                          </label>
                          <input
                            type="text"
                            maxLength={32}
                            placeholder="14-digit FSSAI license number"
                            value={storeSettingsDraft.fssaiLicense ?? ''}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, fssaiLicense: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                        <div className="sm:col-span-2 lg:col-span-3">
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Registered Business Address
                          </label>
                          <input
                            type="text"
                            maxLength={400}
                            placeholder="Registered office / dispatch address"
                            value={storeSettingsDraft.businessAddress ?? ''}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, businessAddress: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Grievance Officer Name
                          </label>
                          <input
                            type="text"
                            maxLength={120}
                            placeholder="Designated officer name"
                            value={storeSettingsDraft.grievanceOfficerName ?? ''}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, grievanceOfficerName: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 mb-1">
                            Grievance Officer Email
                          </label>
                          <input
                            type="email"
                            maxLength={120}
                            placeholder="grievance@domain.com"
                            value={storeSettingsDraft.grievanceOfficerEmail ?? ''}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, grievanceOfficerEmail: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] border border-[#EAE5D9] rounded-lg focus:outline-none focus:border-[#3a6b35]"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                      <span className="text-[11px] text-neutral-500">
                        {storeSettingsDraft.updatedAt
                          ? `Last updated: ${formatDateTimeDisplay(storeSettingsDraft.updatedAt)}`
                          : 'Using default store configuration'}
                      </span>
                      <button
                        type="submit"
                        disabled={settingsBusy}
                        className={`px-5 py-2.5 rounded-xl text-white text-xs font-semibold cursor-pointer disabled:opacity-60 ${
                          confirmPauseStore
                            ? 'bg-red-700 hover:bg-red-800'
                            : 'bg-[#1D3F1E] hover:bg-[#3a6b35]'
                        }`}
                      >
                        {settingsBusy
                          ? 'Saving Settings...'
                          : confirmPauseStore
                            ? 'Confirm Pause & Save Settings'
                            : 'Save Store Settings'}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {activeTab === 'system-health' && (
              <AdminSystemHealthTab
                onReauthRequired={openStepUpModalIfRequired}
                showToast={showToast}
              />
            )}
          </div>
        </div>
      </div>

      {reauthModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-step-up-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white border border-[#EAE5D9] shadow-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#eef4eb] flex items-center justify-center text-[#1D3F1E]">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2
                    id="admin-step-up-title"
                    className="font-display text-base font-bold text-[#1D3F1E]"
                  >
                    Admin Verification Required
                  </h2>
                  <p className="text-[11px] text-neutral-500">{user.email}</p>
                </div>
              </div>
              <button
                type="button"
                disabled={reauthBusy || reauthSendingOtp}
                onClick={() => setReauthModalOpen(false)}
                className="text-xs text-neutral-500 hover:text-neutral-800 cursor-pointer"
              >
                Close
              </button>
            </div>

            {reauthInfo && (
              <p className="text-xs text-neutral-700 bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl p-3">
                {reauthInfo}
              </p>
            )}

            {reauthError && (
              <p
                role="alert"
                className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl p-3"
              >
                {reauthError}
              </p>
            )}

            <button
              type="button"
              disabled={reauthBusy || reauthSendingOtp}
              onClick={handleGoogleStepUp}
              className="w-full py-2.5 px-4 rounded-xl bg-[#f4f7fe] hover:bg-[#e8effc] border border-[#d2e0fb] text-xs font-semibold text-neutral-800 cursor-pointer disabled:opacity-60"
            >
              Verify with Google Sign-In
            </button>

            <div className="flex items-center gap-2 text-[11px] text-neutral-400">
              <div className="flex-1 h-px bg-neutral-200" />
              <span>or verify via Email OTP</span>
              <div className="flex-1 h-px bg-neutral-200" />
            </div>

            <form onSubmit={handleVerifyStepUpOtp} className="space-y-3">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={reauthOtp}
                  onChange={(e) => setReauthOtp(e.target.value.replace(/\D/g, ''))}
                  placeholder="6-digit OTP"
                  disabled={reauthBusy}
                  className="flex-1 px-3 py-2 text-sm text-center tracking-[0.35em] font-bold bg-white border border-neutral-300 rounded-xl focus:outline-none focus:border-[#3a6b35]"
                />
                <button
                  type="button"
                  disabled={reauthSendingOtp || reauthBusy}
                  onClick={handleRequestStepUpOtp}
                  className="px-3 py-2 rounded-xl border border-[#EAE5D9] bg-[#FBF9F4] hover:bg-[#F1ECE0] text-xs font-semibold text-[#1D3F1E] cursor-pointer disabled:opacity-60"
                >
                  {reauthSendingOtp ? 'Sending...' : 'Send Code'}
                </button>
              </div>

              {reauthDevPreview && (
                <div className="p-2.5 rounded-xl bg-[#FDF5E4] border border-[#EED9AF] text-xs text-[#7A4F0B] flex items-center justify-between">
                  <span>Dev Preview Code:</span>
                  <span className="font-mono font-bold tracking-widest text-[#1D3F1E]">
                    {reauthDevPreview}
                  </span>
                </div>
              )}

              <button
                type="submit"
                disabled={reauthBusy || reauthSendingOtp}
                className="w-full py-2.5 px-4 rounded-xl bg-[#1D3F1E] hover:bg-[#3a6b35] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {reauthBusy ? 'Verifying...' : 'Confirm Identity'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
