import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { signInWithPopup } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  Boxes,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ClipboardList,
  Eye,
  IndianRupee,
  LayoutDashboard,
  Loader2,
  MessageSquare,
  Package,
  Pencil,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  Star,
  Trash2,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import { AdminBestSellersTab } from '../components/AdminBestSellersTab';
import { AdminInventoryTab } from '../components/AdminInventoryTab';
import { AdminProductsTab } from '../components/AdminProductsTab';
import { AdminSystemHealthTab } from '../components/AdminSystemHealthTab';
import { StarRatingDisplay } from '../components/StarRating';
import { useStore } from '../context/StoreContext';
import { auth, googleAuthProvider } from '../lib/firebase';
import { formatFirebaseAuthError } from '../lib/firebaseAuthErrors';
import { ApiError } from '../services/apiClient';
import { requestEmailOtp, stepUpAdminAuth } from '../services/authService';
import {
  AdminReviewItem,
  cancelAdminOrder,
  clearAllAdminAuditLogs,
  deleteAdminAuditLog,
  fetchAdminAuditLogs,
  fetchAdminCategories,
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
  reconcileAdminOrderRefund,
  moderateAdminReview,
  resolveAdminOrderShortage,
  updateAdminOrderStatus,
  updateAdminStoreSettings,
} from '../services/adminService';
import {
  getRefundBalanceBreakdown,
  getRefundDisplayStatus,
  paiseToRupees,
  rupeesToPaise,
} from '../services/paymentService';
import {
  formatReviewDate,
  invalidatePublicProductReviewsCache,
} from '../services/reviewService';
import {
  AdminAuditLogItem,
  AdminCategoryItem,
  AdminCustomerDetail,
  AdminCustomerSummary,
  AdminInventoryVariantItem,
  AdminOverviewMetrics,
  AdminPaginationMeta,
  AdminRefundOrderSummary,
  AdminStockHistoryItem,
  Order,
  OrderStatus,
  Product,
  ReviewStatus,
  StoreSettings,
} from '../types';
import {
  hydrateBackendOrderImages,
  hydrateBackendProduct,
} from '../utils/catalog';
import { getOrderStatusMeta, getPaymentStatusMeta } from '../utils/orderStatus';
import { areStoreSettingsEqual } from '../utils/storeSettingsHelpers';

type AdminTab =
  | 'overview'
  | 'orders'
  | 'inventory'
  | 'best-sellers'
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
  { id: 'products', label: 'Products', icon: <ShoppingBag className="w-4 h-4" /> },
  { id: 'inventory', label: 'Inventory', icon: <Boxes className="w-4 h-4" /> },
  { id: 'best-sellers', label: 'Best Sellers', icon: <Star className="w-4 h-4" /> },
  { id: 'customers', label: 'Customers', icon: <Users className="w-4 h-4" /> },
  { id: 'refunds', label: 'Refunds', icon: <RotateCcw className="w-4 h-4" /> },
  { id: 'reviews', label: 'Rating Moderation', icon: <MessageSquare className="w-4 h-4" /> },
  { id: 'audit', label: 'Audit Logs', icon: <ClipboardList className="w-4 h-4" /> },
  { id: 'settings', label: 'Store Settings', icon: <Settings className="w-4 h-4" /> },
  { id: 'system-health', label: 'System Health', icon: <Activity className="w-4 h-4" /> },
];



function isAbortError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      'name' in err &&
      (err as { name?: string }).name === 'AbortError'
  );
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
    applyStoreSettings,
    syncProductRatingStats,
  } = useStore();

  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [metrics, setMetrics] = useState<AdminOverviewMetrics | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [inventoryVariants, setInventoryVariants] = useState<AdminInventoryVariantItem[]>([]);
  const [lowStockThreshold, setLowStockThreshold] = useState<number>(10);
  const [stockHistory, setStockHistory] = useState<AdminStockHistoryItem[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<AdminCategoryItem[]>([]);
  const [refundSummaries, setRefundSummaries] = useState<AdminRefundOrderSummary[]>([]);
  const [reviews, setReviews] = useState<AdminReviewItem[]>([]);
  const [customers, setCustomers] = useState<AdminCustomerSummary[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogItem[]>([]);
  const [storeSettingsDraft, setStoreSettingsDraft] = useState<StoreSettings | null>(null);
  const [savedStoreSettings, setSavedStoreSettings] = useState<StoreSettings | null>(null);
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
  const [ordersError, setOrdersError] = useState('');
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

  // Refund filter, pagination & inline 2-step confirmation state
  const [refundFilter, setRefundFilter] = useState<'All' | 'Refundable' | 'Refunded' | 'InFlight'>('All');
  const [refundSearch, setRefundSearch] = useState('');
  const [refundsPage, setRefundsPage] = useState(1);
  const [refundsPagination, setRefundsPagination] = useState<AdminPaginationMeta | null>(null);
  const [refundsPageLoading, setRefundsPageLoading] = useState(false);
  const [refundsError, setRefundsError] = useState('');
  const [refundOrderId, setRefundOrderId] = useState<string | null>(null);
  const [refundMode, setRefundMode] = useState<'full' | 'partial'>('full');
  const [refundAmountInput, setRefundAmountInput] = useState('');
  const [refundReasonInput, setRefundReasonInput] = useState('');
  const [refundConfirmStep, setRefundConfirmStep] = useState(false);
  const [refundBusy, setRefundBusy] = useState(false);
  const [reconcilingRefundOrderId, setReconcilingRefundOrderId] = useState<string | null>(null);

  const [rawProductMedia, setRawProductMedia] = useState<
    Record<string, { image: string; gallery: string[] }>
  >({});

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
  const [customersError, setCustomersError] = useState('');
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
  const [auditClearConfirmOpen, setAuditClearConfirmOpen] = useState(false);
  const [auditClearingAll, setAuditClearingAll] = useState(false);
  const [deletingAuditLogId, setDeletingAuditLogId] = useState<string | null>(null);

  // Store settings edit-mode, save & pause confirmation state
  const [isEditingSettings, setIsEditingSettings] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsSaveError, setSettingsSaveError] = useState('');
  const [savedStoreOpenState, setSavedStoreOpenState] = useState<boolean>(true);
  const [confirmPauseStore, setConfirmPauseStore] = useState(false);
  const [pendingTabSwitch, setPendingTabSwitch] = useState<AdminTab | null>(null);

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

  const handleClearAllAuditLogs = async () => {
    if (auditClearingAll) return;
    setAuditClearingAll(true);
    try {
      const res = await clearAllAdminAuditLogs();
      setAuditLogs([]);
      setAuditTargetFilter('All');
      setAuditActionFilter('All');
      setAuditSearch('');
      setAuditClearConfirmOpen(false);
      showToast(
        res.deletedCount > 0
          ? `Deleted ${res.deletedCount} admin audit log${res.deletedCount === 1 ? '' : 's'}.`
          : 'Admin audit logs are already clean.'
      );
    } catch (err) {
      if (openStepUpModalIfRequired(err)) return;
      showToast(err instanceof Error ? err.message : 'Unable to clear admin audit logs.');
    } finally {
      setAuditClearingAll(false);
    }
  };

  const handleDeleteAuditLog = async (logId: string) => {
    if (deletingAuditLogId || auditClearingAll) return;
    setDeletingAuditLogId(logId);
    try {
      await deleteAdminAuditLog(logId);
      setAuditLogs((prev) => prev.filter((item) => item.id !== logId));
      showToast('Audit log entry deleted.');
    } catch (err) {
      if (openStepUpModalIfRequired(err)) return;
      showToast(err instanceof Error ? err.message : 'Unable to delete audit log entry.');
    } finally {
      setDeletingAuditLogId(null);
    }
  };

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
    for (const raw of rawList) {
      rawMedia[raw.id] = {
        image: raw.image,
        gallery: Array.isArray(raw.gallery) ? [...raw.gallery] : [raw.image],
      };
    }
    setRawProductMedia(rawMedia);
  }, []);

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
        categoriesRes,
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
        fetchAdminCategories(),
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
      setStockHistory(inventoryRes.stockHistory ?? []);
      syncProductDraftsFromList(productsRes.products);
      setProducts(productsRes.products.map(hydrateBackendProduct));
      setCategories(categoriesRes.categories);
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
      setSavedStoreSettings(settingsRes.settings);
      setIsEditingSettings(false);
      setSettingsSaveError('');
      setOrdersError('');
      setRefundsError('');
      setCustomersError('');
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
  }, [isAdmin, syncProductDraftsFromList]);

  useEffect(() => {
    void loadAllAdminData();
  }, [loadAllAdminData]);

  const fetchOrdersNow = useCallback(
    async (signal?: AbortSignal) => {
      if (!isAdmin) return;
      setOrdersPageLoading(true);
      setOrdersError('');
      try {
        const res = await fetchAdminOrders(
          {
            page: ordersPage,
            limit: 50,
            status: orderFilter,
            search: orderSearch,
          },
          signal
        );
        setOrders(res.orders.map(hydrateBackendOrderImages));
        setOrdersPagination(res.pagination ?? null);
        setOrdersError('');
      } catch (err) {
        if (!isAbortError(err)) {
          setOrdersError(
            err instanceof Error ? err.message : 'Unable to load orders.'
          );
        }
      } finally {
        if (!signal?.aborted) {
          setOrdersPageLoading(false);
        }
      }
    },
    [isAdmin, orderFilter, orderSearch, ordersPage]
  );

  useEffect(() => {
    if (!isAdmin || !initialLoadDoneRef.current) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetchOrdersNow(controller.signal);
    }, orderSearch.trim() ? 220 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [fetchOrdersNow, isAdmin, orderSearch]);

  const fetchRefundsNow = useCallback(
    async (signal?: AbortSignal) => {
      if (!isAdmin) return;
      setRefundsPageLoading(true);
      setRefundsError('');
      try {
        const res = await fetchAdminRefunds(
          {
            page: refundsPage,
            limit: 50,
            filter: refundFilter,
            search: refundSearch,
          },
          signal
        );
        setRefundSummaries(
          res.refunds.map((entry) => ({
            ...entry,
            order: hydrateBackendOrderImages(entry.order),
          }))
        );
        setRefundsPagination(res.pagination ?? null);
        setRefundsError('');
      } catch (err) {
        if (!isAbortError(err)) {
          setRefundsError(
            err instanceof Error ? err.message : 'Unable to load refund records.'
          );
        }
      } finally {
        if (!signal?.aborted) {
          setRefundsPageLoading(false);
        }
      }
    },
    [isAdmin, refundFilter, refundSearch, refundsPage]
  );

  useEffect(() => {
    if (!isAdmin || !initialLoadDoneRef.current) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetchRefundsNow(controller.signal);
    }, refundSearch.trim() ? 220 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [fetchRefundsNow, isAdmin, refundSearch]);

  const fetchCustomersNow = useCallback(
    async (signal?: AbortSignal) => {
      if (!isAdmin) return;
      setCustomersPageLoading(true);
      setCustomersError('');
      try {
        const res = await fetchAdminCustomers(
          {
            page: customersPage,
            limit: 50,
            filter: customerFilter,
            search: customerSearch,
          },
          signal
        );
        setCustomers(res.customers);
        setCustomersPagination(res.pagination ?? null);
        setCustomersError('');
      } catch (err) {
        if (!isAbortError(err)) {
          setCustomersError(
            err instanceof Error ? err.message : 'Unable to load customer directory.'
          );
        }
      } finally {
        if (!signal?.aborted) {
          setCustomersPageLoading(false);
        }
      }
    },
    [customerFilter, customerSearch, customersPage, isAdmin]
  );

  useEffect(() => {
    if (!isAdmin || !initialLoadDoneRef.current) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetchCustomersNow(controller.signal);
    }, customerSearch.trim() ? 220 : 0);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [customerSearch, fetchCustomersNow, isAdmin]);

  const refreshAuditTrail = useCallback(() => {
    void fetchAdminAuditLogs()
      .then((res) => setAuditLogs(res.auditLogs))
      .catch(() => {});
  }, []);

  const refreshInventoryAndOverview = useCallback(() => {
    void Promise.all([
      fetchAdminInventory(),
      fetchAdminOverview(),
      fetchAdminProducts(),
      fetchAdminCategories(),
    ])
      .then(([invRes, ovRes, prodRes, catRes]) => {
        setInventoryVariants(invRes.variants);
        setLowStockThreshold(invRes.lowStockThreshold);
        setStockHistory(invRes.stockHistory ?? []);
        setMetrics(ovRes.metrics);
        syncProductDraftsFromList(prodRes.products);
        setProducts(prodRes.products.map(hydrateBackendProduct));
        setCategories(catRes.categories);
      })
      .catch(() => {});
  }, [syncProductDraftsFromList]);

  const refreshAdminOrdersList = useCallback(() => {
    void fetchAdminOrders({
      page: ordersPage,
      limit: 50,
      status: orderFilter,
      search: orderSearch,
    })
      .then((res) => {
        setOrders(res.orders.map(hydrateBackendOrderImages));
        setOrdersPagination(res.pagination ?? null);
        setOrdersError('');
      })
      .catch((err) => {
        setOrdersError(
          err instanceof Error ? err.message : 'Unable to refresh orders.'
        );
      });
  }, [orderFilter, orderSearch, ordersPage]);

  const refreshAdminOrdersListRef = useRef(refreshAdminOrdersList);
  useEffect(() => {
    refreshAdminOrdersListRef.current = refreshAdminOrdersList;
  }, [refreshAdminOrdersList]);

  useEffect(() => {
    if (!isAdmin || !initialLoadDoneRef.current) return;
    if (
      activeTab !== 'inventory' &&
      activeTab !== 'overview' &&
      activeTab !== 'orders'
    ) {
      return;
    }

    const syncLiveTab = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      if (activeTab === 'orders') {
        refreshAdminOrdersListRef.current();
        void fetchAdminOverview()
          .then((ovRes) => setMetrics(ovRes.metrics))
          .catch(() => {});
        return;
      }
      void Promise.all([fetchAdminInventory(), fetchAdminOverview()])
        .then(([invRes, ovRes]) => {
          setInventoryVariants(invRes.variants);
          setLowStockThreshold(invRes.lowStockThreshold);
          setStockHistory(invRes.stockHistory ?? []);
          setMetrics(ovRes.metrics);
        })
        .catch(() => {});
    };

    syncLiveTab();
    const intervalId = window.setInterval(syncLiveTab, 15000);
    window.addEventListener('focus', syncLiveTab);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', syncLiveTab);
    };
  }, [activeTab, isAdmin]);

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
        setRefundsError('');
      })
      .catch((err) => {
        setRefundsError(
          err instanceof Error ? err.message : 'Unable to refresh refund records.'
        );
      });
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
      const refundBreakdown = getRefundBalanceBreakdown({
        amountPaise: totalPaise,
        refundedAmountPaise: order.payment?.refundedAmount ?? 0,
        refundStatus: order.payment?.refundStatus,
        refundType: order.payment?.refundType,
        pendingRefundId: order.payment?.pendingRefundId,
        pendingRefundAmountPaise: order.payment?.pendingRefundAmountPaise,
        refundRecords: order.payment?.refundRecords,
      });
      const remainingPaise = refundBreakdown.remainingRefundablePaise;

      if (refundFilter === 'Refundable' && (remainingPaise <= 0 || refundBreakdown.hasInFlightRefund)) return false;
      if (
        refundFilter === 'Refunded' &&
        refundBreakdown.settledPaise <= 0 &&
        !(order.payment?.refundRecords && order.payment.refundRecords.length > 0)
      ) {
        return false;
      }
      if (refundFilter === 'InFlight') {
        const hasPending = Boolean(order.payment?.pendingRefundId);
        const isInitiatedOrFailed =
          order.payment?.refundStatus === 'Initiated' ||
          order.payment?.refundStatus === 'Failed';
        const hasInFlightLedger = Boolean(
          order.payment?.refundRecords?.some(
            (r) => r.status === 'PENDING' || r.status === 'ONHOLD'
          )
        );
        if (!hasPending && !isInitiatedOrFailed && !hasInFlightLedger) return false;
      }

      if (!query) return true;
      return (
        order.id.toLowerCase().includes(query) ||
        (order.customerName ?? '').toLowerCase().includes(query) ||
        (order.customerEmail ?? '').toLowerCase().includes(query) ||
        (order.payment?.cashfreePaymentId ?? '').toLowerCase().includes(query) ||
        (order.payment?.cashfreeOrderId ?? '').toLowerCase().includes(query) ||
        (order.payment?.razorpayPaymentId ?? '').toLowerCase().includes(query) ||
        (order.payment?.lastRefundId ?? '').toLowerCase().includes(query) ||
        (order.payment?.pendingRefundId ?? '').toLowerCase().includes(query) ||
        Boolean(
          order.payment?.refundRecords?.some(
            (r) =>
              r.refundId.toLowerCase().includes(query) ||
              (r.arn ?? '').toLowerCase().includes(query)
          )
        )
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

  const isSettingsDirty = useMemo(
    () =>
      Boolean(
        isEditingSettings &&
          savedStoreSettings &&
          storeSettingsDraft &&
          !areStoreSettingsEqual(savedStoreSettings, storeSettingsDraft)
      ),
    [isEditingSettings, savedStoreSettings, storeSettingsDraft]
  );

  useEffect(() => {
    if (!isSettingsDirty) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isSettingsDirty]);

  if (authLoading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center bg-transparent">
        <Loader2 className="w-7 h-7 animate-spin text-[#3a6b35] dark:text-[#8FE09F]" />
      </div>
    );
  }

  if (!isAuthenticated || !isAdmin) {
    return (
      <div className="max-w-lg mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 text-center space-y-4 shadow-xs">
          <p className="font-display text-4xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
            404
          </p>
          <h1 className="font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
            Page Not Found
          </h1>
          <p className="text-sm text-neutral-600 dark:text-[#B8C0C8]">
            The page you are looking for does not exist or may have been moved.
          </p>
          <div className="pt-1">
            <button
              type="button"
              onClick={() => navigate('home')}
              className="px-6 py-3 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              Return to Storefront
            </button>
          </div>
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
      refreshAdminOrdersList();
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
      refreshAdminOrdersList();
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
      refreshAdminOrdersList();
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

  const getOrderRefundSnapshot = (order: Order) => {
    const totalPaise = order.payment?.amount ?? rupeesToPaise(order.total);
    const input = {
      amountPaise: totalPaise,
      refundedAmountPaise: order.payment?.refundedAmount ?? 0,
      refundStatus: order.payment?.refundStatus,
      refundType: order.payment?.refundType,
      pendingRefundId: order.payment?.pendingRefundId,
      pendingRefundAmountPaise: order.payment?.pendingRefundAmountPaise,
      refundRecords: order.payment?.refundRecords,
    };
    return {
      breakdown: getRefundBalanceBreakdown(input),
      display: getRefundDisplayStatus(input),
    };
  };

  const handleOpenRefundForm = (order: Order, mode: 'full' | 'partial' = 'full') => {
    const { breakdown } = getOrderRefundSnapshot(order);
    if (breakdown.hasInFlightRefund) {
      showToast(
        `A refund (${breakdown.inFlightRefundId || 'in-flight'}) is already pending with Cashfree. Sync its status first.`
      );
      return;
    }
    const remainingRupees = paiseToRupees(breakdown.remainingRefundablePaise);
    setRefundOrderId(order.id);
    setRefundMode(mode);
    setRefundAmountInput(String(remainingRupees));
    setRefundReasonInput('');
    // Full Refund opens ready to confirm in one click; Partial opens review first
    setRefundConfirmStep(mode === 'full');
  };

  const handleIssueRefund = async (e: React.FormEvent, orderId: string) => {
    e.preventDefault();
    if (refundMode === 'partial') {
      const amountNum = Number(refundAmountInput);
      if (!Number.isFinite(amountNum) || amountNum <= 0) {
        showToast('Enter a valid positive partial refund amount in rupees.');
        return;
      }
      if (!refundConfirmStep) {
        setRefundConfirmStep(true);
        return;
      }
    } else if (!refundConfirmStep) {
      setRefundConfirmStep(true);
      return;
    }

    setRefundBusy(true);
    try {
      const res =
        refundMode === 'full'
          ? await issueAdminOrderRefund(orderId, {
              mode: 'full',
              reason: refundReasonInput.trim() || undefined,
            })
          : await issueAdminOrderRefund(orderId, {
              mode: 'partial',
              amountRupees: Number(refundAmountInput),
              reason: refundReasonInput.trim() || undefined,
            });
      const updated = hydrateBackendOrderImages(res.order);
      setOrders((prev) => prev.map((o) => (o.id === orderId ? updated : o)));
      setRefundOrderId(null);
      setRefundMode('full');
      setRefundAmountInput('');
      setRefundReasonInput('');
      setRefundConfirmStep(false);
      void refreshOrders();
      refreshInventoryAndOverview();
      refreshRefundSummaries();
      refreshAuditTrail();

      const confirmedDisplay =
        res.displayStatus ?? getOrderRefundSnapshot(updated).display?.label;
      if (res.ledgerStatus === 'SUCCESS') {
        showToast(
          `${confirmedDisplay || 'Refund Processed'} (${res.refundId ?? 'Confirmed'}) for #${orderId}`
        );
      } else {
        showToast(
          `${confirmedDisplay || 'Refund Initiated'} (${res.refundId ?? 'Pending'}) — awaiting Cashfree confirmation for #${orderId}`
        );
      }
    } catch (err) {
      if (!openStepUpModalIfRequired(err)) {
        showToast(err instanceof Error ? err.message : 'Refund failed.');
      }
    } finally {
      setRefundBusy(false);
    }
  };

  const handleReconcilePendingRefund = async (order: Order, specificRefundId?: string) => {
    const { breakdown } = getOrderRefundSnapshot(order);
    const targetRefundId = specificRefundId || breakdown.inFlightRefundId;
    if (!targetRefundId || reconcilingRefundOrderId) return;

    setReconcilingRefundOrderId(order.id);
    try {
      const res = await reconcileAdminOrderRefund(order.id, targetRefundId);
      const updated = hydrateBackendOrderImages(res.order);
      setOrders((prev) => prev.map((o) => (o.id === order.id ? updated : o)));
      void refreshOrders();
      refreshInventoryAndOverview();
      refreshRefundSummaries();
      refreshAuditTrail();
      const updatedLabel = getOrderRefundSnapshot(updated).display?.label;
      showToast(
        updatedLabel
          ? `Synced ${res.refundId}: ${updatedLabel} (#${order.id})`
          : `Synced refund ${res.refundId} (${res.gatewayStatus}) for #${order.id}`
      );
    } catch (err) {
      if (!openStepUpModalIfRequired(err)) {
        showToast(
          err instanceof Error ? err.message : 'Unable to sync pending refund.'
        );
      }
    } finally {
      setReconcilingRefundOrderId(null);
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

  const handleSelectTab = (nextTab: AdminTab) => {
    if (nextTab === activeTab) return;
    if (activeTab === 'settings' && isSettingsDirty) {
      setPendingTabSwitch(nextTab);
      return;
    }
    setActiveTab(nextTab);
  };

  const handleEnableSettingsEditing = () => {
    setSettingsSaveError('');
    setConfirmPauseStore(false);
    setIsEditingSettings(true);
  };

  const handleCancelSettingsEditing = () => {
    if (savedStoreSettings) {
      setStoreSettingsDraft(savedStoreSettings);
      setSavedStoreOpenState(savedStoreSettings.isStoreOpen);
    }
    setConfirmPauseStore(false);
    setSettingsSaveError('');
    setIsEditingSettings(false);
    showToast('Unsaved store settings discarded.');
  };

  const handleSaveStoreSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!storeSettingsDraft || !isEditingSettings) return;
    if (savedStoreOpenState && !storeSettingsDraft.isStoreOpen && !confirmPauseStore) {
      setConfirmPauseStore(true);
      return;
    }

    setSettingsBusy(true);
    setSettingsSaveError('');
    try {
      const res = await updateAdminStoreSettings(storeSettingsDraft);
      setStoreSettingsDraft(res.settings);
      setSavedStoreSettings(res.settings);
      const nextCfConfigured =
        typeof res.cashfreeConfigured === 'boolean'
          ? res.cashfreeConfigured
          : cashfreeConfigured;
      const nextCfEnv =
        res.cashfreeEnvironment ??
        (nextCfConfigured ? 'production' : 'unconfigured');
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
      setIsEditingSettings(false);
      applyStoreSettings(res.settings, {
        cashfreeConfigured: nextCfConfigured,
        cashfreeEnvironment: nextCfEnv,
      });
      await refreshStoreSettings({ forceDbCheck: true });
      refreshInventoryAndOverview();
      refreshAuditTrail();
      showToast('Store settings saved and live across storefront.');
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to save store settings.';
      setSettingsSaveError(msg);
      if (!openStepUpModalIfRequired(err)) {
        showToast(msg);
      }
    } finally {
      setSettingsBusy(false);
    }
  };

  const activeNavLabel =
    ADMIN_NAV_ITEMS.find((item) => item.id === activeTab)?.label ?? 'Overview';

  return (
    <div className="bg-transparent min-h-[calc(100vh-4rem)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {/* Top Breadcrumb & Refresh Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
          <div>
            <nav
              aria-label="Breadcrumb"
              className="flex items-center gap-1.5 text-xs text-neutral-500 dark:text-[#9AA3AD] mb-1"
            >
              <button
                type="button"
                onClick={() => navigate('home')}
                className="hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4] cursor-pointer"
              >
                Storefront
              </button>
              <ChevronRight className="w-3.5 h-3.5" />
              <span className="font-medium text-neutral-700 dark:text-[#D5DCE2]">Admin Console</span>
              <ChevronRight className="w-3.5 h-3.5" />
              <span className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">{activeNavLabel}</span>
            </nav>
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tracking-tight">
              Operations Console
            </h1>
          </div>

          <div className="flex items-center gap-2">
            {storeSettingsDraft && !storeSettingsDraft.isStoreOpen && (
              <span className="px-3 py-1.5 rounded-xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 text-xs font-bold text-red-700 dark:text-red-300">
                Store Paused
              </span>
            )}
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAllAdminData()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white dark:bg-[#262A2F] hover:bg-[#F6F3EA] dark:hover:bg-[#31363D] border border-[#EAE5D9] dark:border-[#353A41] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] transition-colors cursor-pointer disabled:opacity-60"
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
                onClick={() => handleSelectTab(item.id)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  active
                    ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] border-[#1D3F1E] dark:border-[#2E8B57] text-white'
                    : 'bg-white dark:bg-[#262A2F] border-[#EAE5D9] dark:border-[#353A41] text-neutral-700 dark:text-[#D5DCE2] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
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
          <aside className="hidden lg:block lg:col-span-3 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-3 space-y-1 sticky top-20">
            <div className="px-3 py-2.5 border-b border-[#EAE6DC] dark:border-[#353A41] mb-1">
              <p className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
                {user.name}
              </p>
              <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] truncate">{user.email}</p>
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
                  onClick={() => handleSelectTab(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#e8f0e6] dark:bg-[#253A2E] text-[#1D3F1E] dark:text-[#8FE09F]'
                      : 'text-neutral-700 dark:text-[#D5DCE2] hover:bg-[#FBF9F4] dark:hover:bg-[#2D3238] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <span className={active ? 'text-[#3a6b35] dark:text-[#8FE09F]' : 'text-neutral-500 dark:text-[#9AA3AD]'}>
                      {item.icon}
                    </span>
                    <span>{item.label}</span>
                  </span>
                  {shortageOrPending > 0 && (
                    <span className="text-xs font-bold text-[#7A4F0B] dark:text-amber-300 tabular-nums">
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
              <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 text-xs sm:text-sm text-red-700 dark:text-red-300 flex items-center justify-between gap-3">
                <span>{loadError}</span>
                <button
                  type="button"
                  onClick={() => void loadAllAdminData()}
                  className="px-3 py-1.5 rounded-lg bg-white dark:bg-[#262A2F] border border-red-200 dark:border-red-900/60 font-semibold text-xs cursor-pointer"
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
                    <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5">
                      <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">Total Visitors</p>
                      <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                        {(metrics?.totalVisitorsCount ?? 0).toLocaleString('en-IN')}
                      </p>
                      <p className="mt-1 text-xs text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                        {(metrics?.totalVisitsCount ?? 0).toLocaleString('en-IN')} storefront visits
                      </p>
                    </div>

                    <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5">
                      <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">Total Sales</p>
                      <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                        {(metrics?.totalSalesCount ?? metrics?.paidOrdersCount ?? 0).toLocaleString(
                          'en-IN'
                        )}
                      </p>
                      <p className="mt-1 text-xs text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                        {(metrics?.totalUnitsSold ?? 0).toLocaleString('en-IN')} units · Settled paid
                      </p>
                    </div>

                    <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5">
                      <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">Total Orders</p>
                      <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                        {(metrics?.totalOrdersCount ?? 0).toLocaleString('en-IN')}
                      </p>
                      <p className="mt-1 text-xs text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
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
                      className="text-left bg-white dark:bg-[#262A2F] hover:border-[#3a6b35] dark:hover:border-[#6DD184] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">Pending Orders</p>
                        <span className="text-[11px] font-semibold text-[#3a6b35] dark:text-[#8FE09F]">
                          View
                        </span>
                      </div>
                      <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                        {pendingOrdersCount.toLocaleString('en-IN')}
                      </p>
                      <p className="mt-1 text-xs text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                        {placedCount} placed · {processingCount} processing · {dispatchedCount}{' '}
                        dispatched
                      </p>
                    </button>

                    <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 sm:col-span-2 lg:col-span-1">
                      <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">Total Revenue</p>
                      <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                        ₹{(metrics?.netRevenueRupees ?? metrics?.totalRevenueRupees ?? 0).toLocaleString(
                          'en-IN'
                        )}
                      </p>
                      <p className="mt-1 text-xs text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                        Gross ₹{(metrics?.grossRevenueRupees ?? 0).toLocaleString('en-IN')} · Refunded
                        ₹{(metrics?.totalRefundedRupees ?? 0).toLocaleString('en-IN')}
                      </p>
                    </div>
                  </div>

                  {(metrics?.shortageOrdersCount ?? 0) > 0 && (
                    <div className="rounded-2xl bg-[#FDF5E4] dark:bg-amber-950/55 border border-[#EED9AF] dark:border-amber-800/60 p-4 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-start gap-2.5 text-xs sm:text-sm text-[#7A4F0B] dark:text-amber-300">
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
                        className="px-4 py-2 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold cursor-pointer"
                      >
                        Resolve Shortages
                      </button>
                    </div>
                  )}

                  {/* Monthly Revenues + Recent / Latest Orders */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
                    {/* Monthly Revenues */}
                    <div className="lg:col-span-7 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 flex flex-col justify-between gap-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h2 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                            Monthly Revenues
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-[#9AA3AD]">
                            Net collected revenue for the last 6 months (excludes test orders)
                          </p>
                        </div>
                        <div className="text-right tabular-nums">
                          <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">
                            {currentMonthPoint ? currentMonthPoint.label : 'This Month'}
                          </p>
                          <p className="font-display text-base font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
                            ₹{(currentMonthPoint?.revenueRupees ?? 0).toLocaleString('en-IN')}
                          </p>
                        </div>
                      </div>

                      {loading && !metrics ? (
                        <div className="h-44 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] animate-pulse" />
                      ) : monthlyPoints.length === 0 ? (
                        <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] py-8 text-center">
                          Monthly revenue breakdown will appear as paid orders settle.
                        </p>
                      ) : (
                        <>
                          {/* 6-Month Bar Strip */}
                          <div className="grid grid-cols-6 gap-2 sm:gap-3 items-end pt-3 border-t border-[#EAE6DC]/70 dark:border-[#353A41]/70">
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
                                  <span className="text-[11px] font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums truncate max-w-full">
                                    ₹{point.revenueRupees.toLocaleString('en-IN')}
                                  </span>
                                  <div className="w-full h-28 flex items-end justify-center px-1">
                                    <div
                                      className={`w-full max-w-[38px] rounded-t-md transition-all ${
                                        pct > 0 ? 'bg-[#3a6b35] dark:bg-[#38A169]' : 'bg-[#EAE5D9] dark:bg-[#353A41]'
                                      }`}
                                      style={{ height: pct > 0 ? `${pct}%` : '4px' }}
                                      title={`${point.label}: ₹${point.revenueRupees.toLocaleString('en-IN')} (${point.ordersCount} paid orders)`}
                                    />
                                  </div>
                                  <div className="text-center leading-tight">
                                    <p className="text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2]">
                                      {shortMonth}
                                    </p>
                                    <p className="text-[10px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                                      {point.ordersCount} {point.ordersCount === 1 ? 'sale' : 'sales'}
                                    </p>
                                  </div>
                                </div>
                              );
                            })}
                          </div>

                          {/* Compact Monthly Ledger Table */}
                          <div className="border-t border-[#EAE6DC] dark:border-[#353A41] pt-3 overflow-x-auto">
                            <table className="w-full text-xs">
                              <thead>
                                <tr className="text-left text-neutral-500 dark:text-[#9AA3AD] border-b border-[#EAE6DC]/70 dark:border-[#353A41]/70">
                                  <th className="py-1.5 font-semibold">Month</th>
                                  <th className="py-1.5 font-semibold text-right">Sales</th>
                                  <th className="py-1.5 font-semibold text-right">Gross</th>
                                  <th className="py-1.5 font-semibold text-right">Refunded</th>
                                  <th className="py-1.5 font-semibold text-right">Net Revenue</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#EAE6DC]/60 dark:divide-[#353A41]/60 tabular-nums">
                                {[...monthlyPoints].reverse().map((point) => (
                                  <tr key={point.monthKey} className="text-neutral-700 dark:text-[#D5DCE2]">
                                    <td className="py-1.5 font-medium text-[#1D3F1E] dark:text-[#F4F6F4]">
                                      {point.label}
                                    </td>
                                    <td className="py-1.5 text-right">{point.ordersCount}</td>
                                    <td className="py-1.5 text-right">
                                      ₹{point.grossRupees.toLocaleString('en-IN')}
                                    </td>
                                    <td className="py-1.5 text-right">
                                      ₹{point.refundedRupees.toLocaleString('en-IN')}
                                    </td>
                                    <td className="py-1.5 text-right font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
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
                    <div className="lg:col-span-5 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h2 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                            Recent / Latest Orders
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-[#9AA3AD]">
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
                          className="text-xs font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4] underline underline-offset-4 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          View All
                        </button>
                      </div>

                      {recentOrders.length === 0 ? (
                        <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] py-6 text-center">
                          No orders recorded yet.
                        </p>
                      ) : (
                        <div className="divide-y divide-[#EAE6DC] dark:divide-[#353A41]">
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
                                className="w-full text-left flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-1 hover:bg-[#FBF9F4] dark:hover:bg-[#2D3238] rounded-lg px-1.5 -mx-1.5 transition-colors cursor-pointer"
                              >
                                <div className="min-w-0">
                                  <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate tabular-nums">
                                    #{order.id} · {order.customerName || order.address.fullName}
                                  </p>
                                  <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                    {isTestOrder && (
                                      <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/45 border border-amber-300 dark:border-amber-700/70 text-amber-800 dark:text-amber-300 text-[10px] font-bold uppercase tracking-wider">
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
                                  <p className="text-xs font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                    ₹{order.total.toLocaleString('en-IN')}
                                  </p>
                                  <p className="text-[10px] text-neutral-500 dark:text-[#9AA3AD]">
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
                    <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h2 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                            Low &amp; Out-of-Stock Alerts
                          </h2>
                          <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                            {metrics?.outOfStockVariantsCount ?? 0} out of stock ·{' '}
                            {metrics?.lowStockVariantsCount ?? 0} at or below{' '}
                            {metrics?.lowStockThreshold ?? lowStockThreshold} units
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setActiveTab('inventory');
                          }}
                          className="text-xs font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4] underline underline-offset-4 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          Manage Inventory
                        </button>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {metrics!.lowStockAlerts.slice(0, 6).map((alert) => (
                          <div
                            key={alert.variantId}
                            className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41]"
                          >
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
                                {alert.productName} ({alert.packSize})
                              </p>
                              <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
                                {alert.isActive ? 'Active on storefront' : 'Archived product'}
                              </p>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded-md text-xs font-bold tabular-nums shrink-0 ${
                                alert.stockCount <= 0
                                  ? 'bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900/60'
                                  : 'bg-[#FDF5E4] dark:bg-amber-950/55 text-[#7A4F0B] dark:text-amber-300 border border-[#EED9AF] dark:border-amber-800/60'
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
                {ordersError && (
                  <div
                    role="alert"
                    className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 text-xs text-red-800 dark:text-red-300 flex items-center justify-between gap-3"
                  >
                    <span>{ordersError}</span>
                    <button
                      type="button"
                      onClick={() => void fetchOrdersNow()}
                      className="px-3 py-1.5 rounded-lg bg-white dark:bg-[#262A2F] border border-red-200 dark:border-red-900/60 font-semibold text-xs text-red-800 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/80 cursor-pointer shrink-0"
                    >
                      Retry
                    </button>
                  </div>
                )}
                <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-3">
                  {/* Single clean row of all 7 status filters on desktop */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { value: 'All', label: 'All' },
                        { value: 'Order Placed', label: 'Order Placed' },
                        { value: 'Processing', label: 'Processing' },
                        { value: 'Dispatched', label: 'Dispatched' },
                        { value: 'Completed', label: 'Completed' },
                        { value: 'Cancelled', label: 'Cancelled' },
                        { value: 'Shortages', label: 'Shortage' },
                      ] as const
                    ).map((statusTab) => {
                      const active = orderFilter === statusTab.value;
                      return (
                        <button
                          key={statusTab.value}
                          type="button"
                          onClick={() => {
                            setOrderFilter(statusTab.value);
                            setOrdersPage(1);
                          }}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                            active
                              ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] border-[#1D3F1E] dark:border-[#2E8B57] text-white'
                              : 'bg-[#FBF9F4] dark:bg-[#212529] border-[#EAE5D9] dark:border-[#353A41] text-neutral-700 dark:text-[#D5DCE2] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
                          }`}
                        >
                          {statusTab.label}
                        </button>
                      );
                    })}
                  </div>

                  {/* Clean search box below status filters */}
                  <div className="relative max-w-md">
                    <Search className="w-3.5 h-3.5 text-neutral-400 dark:text-[#7E8791] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={orderSearch}
                      onChange={(e) => {
                        setOrderSearch(e.target.value);
                        setOrdersPage(1);
                      }}
                      placeholder="Search Order ID, customer name, email, or Cashfree ID..."
                      className="w-full pl-9 pr-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                    />
                  </div>
                </div>

                {filteredOrders.length === 0 ? (
                  <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 text-center text-sm text-neutral-600 dark:text-[#B8C0C8]">
                    No matching orders found.
                  </div>
                ) : (
                  <div className="space-y-3.5">
                    {filteredOrders.map((order) => {
                      const statusMeta = getOrderStatusMeta(order.status);
                      const paymentStatus =
                        order.payment?.paymentStatus ?? order.paymentStatus ?? 'Pending';
                      const paymentMeta = getPaymentStatusMeta(paymentStatus);
                      const { breakdown: orderRefundBreakdown, display: orderRefundDisplay } =
                        getOrderRefundSnapshot(order);
                      const orderHidesSettledRefunded =
                        paymentStatus === 'Refunded' &&
                        Boolean(orderRefundDisplay?.hideSettledPaymentBadge);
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
                      const canInitiateOrderRefund =
                        !isTestOrder &&
                        order.paymentMethod === 'Online Payment' &&
                        (paymentStatus === 'Paid' || paymentStatus === 'Partially Refunded') &&
                        !orderRefundBreakdown.hasInFlightRefund &&
                        orderRefundBreakdown.remainingRefundablePaise > 0;
                      const showOrderRefundForm = refundOrderId === order.id;
                      const isCancellingThis = cancelOrderId === order.id;
                      const totalItemCount = order.items.reduce(
                        (sum, item) => sum + item.quantity,
                        0
                      );
                      const formattedDateTime = order.createdAt
                        ? formatDateTimeDisplay(order.createdAt)
                        : order.placedAt;

                      const currentTracking = {
                        trackingCourier:
                          trackingDrafts[order.id]?.trackingCourier ??
                          order.trackingCourier ??
                          '',
                        trackingNumber:
                          trackingDrafts[order.id]?.trackingNumber ??
                          order.trackingNumber ??
                          '',
                        trackingUrl:
                          trackingDrafts[order.id]?.trackingUrl ??
                          order.trackingUrl ??
                          '',
                      };

                      return (
                        <article
                          key={order.id}
                          className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden"
                        >
                          {/* Header Row: Order ID + Status + Customer/Email/Date-Time | Amount */}
                          <div className="px-4 sm:px-5 py-3.5 bg-[#FBF9F4]/80 dark:bg-[#212529]/80 border-b border-[#EAE5D9] dark:border-[#353A41] flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-display text-sm sm:text-base font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                                  Order #{order.id}
                                </span>
                                {isTestOrder && (
                                  <span className="text-[11px] font-bold text-amber-800 dark:text-amber-300">
                                    · TEST ORDER
                                  </span>
                                )}
                                <span
                                  className={`px-2 py-0.5 rounded-md text-xs font-semibold ${statusMeta.badgeClass}`}
                                >
                                  {statusMeta.label}
                                </span>
                                {orderHidesSettledRefunded && orderRefundDisplay ? (
                                  <span
                                    className={`px-2 py-0.5 rounded-md text-xs font-semibold ${
                                      orderRefundDisplay.tone === 'pending'
                                        ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60'
                                        : 'bg-red-100 dark:bg-red-950/70 text-red-800 dark:text-red-300 border border-red-200 dark:border-red-900/60'
                                    }`}
                                  >
                                    {orderRefundDisplay.label}
                                  </span>
                                ) : (
                                  <>
                                    <span
                                      className={`px-2 py-0.5 rounded-md text-xs font-semibold ${paymentMeta.badgeClass}`}
                                    >
                                      {paymentMeta.label}
                                    </span>
                                    {orderRefundDisplay && (
                                      <span
                                        className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                                          orderRefundDisplay.tone === 'pending'
                                            ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60'
                                            : orderRefundDisplay.tone === 'failed'
                                              ? 'bg-red-100 dark:bg-red-950/70 text-red-800 dark:text-red-300 border border-red-200 dark:border-red-900/60'
                                              : 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                                        }`}
                                      >
                                        {orderRefundDisplay.label}
                                      </span>
                                    )}
                                  </>
                                )}
                                {order.inventoryStatus === 'released' && (
                                  <span className="text-[11px] font-medium text-neutral-500 dark:text-[#9AA3AD]">
                                    · Stock Released
                                  </span>
                                )}
                                {order.inventoryStatus === 'not_deducted' && (
                                  <span className="text-[11px] font-medium text-neutral-500 dark:text-[#9AA3AD]">
                                    · Stock Not Deducted
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] tabular-nums">
                                {order.customerName || order.address.fullName} ·{' '}
                                {order.customerEmail || 'Customer'} · {formattedDateTime}
                              </p>
                            </div>

                            <div className="text-right tabular-nums shrink-0">
                              <p className="font-display text-base sm:text-lg font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                ₹{order.total}
                              </p>
                              <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
                                {isTestOrder
                                  ? 'Test Checkout (Not Charged)'
                                  : order.paymentMethod}
                              </p>
                            </div>
                          </div>

                          {/* Middle Row: Ordered Items Preview on Left | Order Details Toggle & Total Item Count on Right */}
                          <div className="px-4 sm:px-5 py-3.5 space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                              <div className="space-y-1 text-xs sm:text-[13px] font-medium text-[#1D3F1E] dark:text-[#F4F6F4]">
                                {order.items.map((item, idx) => (
                                  <div
                                    key={`${order.id}-preview-${idx}`}
                                    className="tabular-nums"
                                  >
                                    {item.name} ({item.packSize}){' '}
                                    <span className="text-neutral-500 dark:text-[#9AA3AD] font-semibold">
                                      × {item.quantity}
                                    </span>
                                  </div>
                                ))}
                              </div>

                              <div className="flex sm:flex-col items-center sm:items-end justify-between gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedOrderId(isExpanded ? null : order.id)
                                  }
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] transition-colors cursor-pointer"
                                >
                                  <span>
                                    {isExpanded ? 'Hide Details' : 'Order Details'}
                                  </span>
                                  {isExpanded ? (
                                    <ChevronUp className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                <span className="text-xs font-semibold text-neutral-600 dark:text-[#B8C0C8] tabular-nums">
                                  Total item{totalItemCount === 1 ? '' : 's'}:{' '}
                                  <strong className="text-[#1D3F1E] dark:text-[#F4F6F4]">{totalItemCount}</strong>
                                </span>
                              </div>
                            </div>

                            {/* Fulfillment Controls */}
                            <div className="flex flex-wrap items-center justify-between gap-3 pt-2.5 border-t border-[#EAE6DC]/70 dark:border-[#353A41]/70">
                              <div className="flex flex-wrap items-center gap-2">
                                <label
                                  htmlFor={`status-${order.id}`}
                                  className="text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2]"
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
                                  className="px-2.5 py-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184] disabled:opacity-60"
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
                                    className="px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-950/80 text-red-700 dark:text-red-300 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                                  >
                                    {isCancellingThis ? 'Close Cancel' : 'Cancel Order'}
                                  </button>
                                )}

                                {canInitiateOrderRefund && !showOrderRefundForm && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleOpenRefundForm(order, 'full')}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                                  >
                                    <IndianRupee className="w-3 h-3" />
                                    <span>
                                      Full Refund (₹
                                      {paiseToRupees(
                                        orderRefundBreakdown.remainingRefundablePaise
                                      )}
                                      )
                                    </span>
                                  </button>
                                )}
                              </div>

                              {order.trackingNumber && (
                                <span className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                                  Tracking: {order.trackingCourier ? `${order.trackingCourier} · ` : ''}
                                  <strong className="text-[#1D3F1E] dark:text-[#F4F6F4]">
                                    {order.trackingNumber}
                                  </strong>
                                </span>
                              )}
                            </div>

                            {isCancelled && order.cancellationReason && (
                              <div className="rounded-xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 px-3.5 py-2 text-xs text-red-700 dark:text-red-300">
                                <span className="font-bold">Cancelled:</span>{' '}
                                {order.cancellationReason}
                                {order.cancelledAt
                                  ? ` · ${formatDateTimeDisplay(order.cancelledAt)}`
                                  : ''}
                              </div>
                            )}

                            {isCancellingThis && (
                              <form
                                onSubmit={(e) => void handleConfirmCancelOrder(e, order.id)}
                                className="rounded-xl bg-red-50/70 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 p-3.5 space-y-2.5"
                              >
                                <p className="text-xs font-bold text-red-800 dark:text-red-300">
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
                                  className="w-full px-3 py-1.5 text-xs bg-white dark:bg-[#262A2F] border border-red-200 dark:border-red-900/60 rounded-lg focus:outline-none focus:border-red-400"
                                />
                                {!isTestOrder &&
                                  order.paymentMethod === 'Online Payment' &&
                                  (paymentStatus === 'Paid' ||
                                    paymentStatus === 'Partially Refunded') && (
                                    <label className="inline-flex items-center gap-2 text-xs text-red-900 dark:text-red-200 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={cancelRefundRemaining}
                                        onChange={(e) =>
                                          setCancelRefundRemaining(e.target.checked)
                                        }
                                      />
                                      <span>
                                        Automatically refund remaining online payment balance via
                                        Cashfree
                                      </span>
                                    </label>
                                  )}
                                <div className="flex items-center gap-2">
                                  <button
                                    type="submit"
                                    disabled={cancelBusy}
                                    className="px-3.5 py-1.5 rounded-lg bg-red-700 dark:bg-red-600 hover:bg-red-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                                  >
                                    {cancelBusy ? 'Cancelling...' : 'Confirm Cancel Order'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={cancelBusy}
                                    onClick={() => setCancelOrderId(null)}
                                    className="px-3 py-1.5 rounded-lg bg-white dark:bg-[#262A2F] border border-red-200 dark:border-red-900/60 text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2] cursor-pointer"
                                  >
                                    Dismiss
                                  </button>
                                </div>
                              </form>
                            )}

                            {order.inventoryStatus === 'shortage' && !isCancelled && (
                              <div className="rounded-xl bg-[#FDF5E4] dark:bg-amber-950/55 border border-[#EED9AF] dark:border-amber-800/60 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
                                <div className="text-xs text-[#7A4F0B] dark:text-amber-300 space-y-0.5">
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
                                  className="px-3 py-1.5 rounded-lg bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  Allocate Stock
                                </button>
                              </div>
                            )}

                            {showOrderRefundForm && !orderRefundBreakdown.hasInFlightRefund && (
                              <form
                                onSubmit={(e) => void handleIssueRefund(e, order.id)}
                                className="rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] p-3.5 space-y-2.5"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                                    {refundMode === 'full'
                                      ? `Full Refund — ₹${paiseToRupees(orderRefundBreakdown.remainingRefundablePaise)}`
                                      : `Optional Partial Refund (Max ₹${paiseToRupees(orderRefundBreakdown.remainingRefundablePaise)})`}
                                  </p>
                                  <button
                                    type="button"
                                    disabled={refundBusy}
                                    onClick={() => {
                                      const next = refundMode === 'full' ? 'partial' : 'full';
                                      setRefundMode(next);
                                      setRefundAmountInput(
                                        String(
                                          paiseToRupees(
                                            orderRefundBreakdown.remainingRefundablePaise
                                          )
                                        )
                                      );
                                      setRefundConfirmStep(next === 'full');
                                    }}
                                    className="text-[11px] font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:underline cursor-pointer"
                                  >
                                    {refundMode === 'full'
                                      ? 'Partial Refund (optional)'
                                      : 'Switch to Full Refund'}
                                  </button>
                                </div>
                                <p className="text-[11px] text-neutral-600 dark:text-[#B8C0C8] tabular-nums">
                                  Paid ₹{paiseToRupees(orderRefundBreakdown.totalPaise)} ·
                                  Settled ₹{paiseToRupees(orderRefundBreakdown.settledPaise)} ·
                                  Remaining ₹
                                  {paiseToRupees(orderRefundBreakdown.remainingRefundablePaise)}
                                </p>
                                <div className="flex flex-wrap items-end gap-2">
                                  {refundMode === 'partial' && (
                                    <input
                                      type="number"
                                      min="1"
                                      max={paiseToRupees(
                                        orderRefundBreakdown.remainingRefundablePaise
                                      )}
                                      step="0.01"
                                      value={refundAmountInput}
                                      onChange={(e) => {
                                        setRefundAmountInput(e.target.value);
                                        setRefundConfirmStep(false);
                                      }}
                                      placeholder="Amount (₹)"
                                      className="w-32 px-3 py-1.5 text-xs bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                                    />
                                  )}
                                  <input
                                    type="text"
                                    value={refundReasonInput}
                                    onChange={(e) => setRefundReasonInput(e.target.value)}
                                    placeholder="Reason (optional)"
                                    className="flex-1 min-w-[180px] px-3 py-1.5 text-xs bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                                  />
                                  <button
                                    type="submit"
                                    disabled={refundBusy}
                                    className={`px-3.5 py-1.5 rounded-lg text-white text-xs font-semibold cursor-pointer disabled:opacity-60 ${
                                      refundConfirmStep
                                        ? 'bg-red-700 dark:bg-red-600 hover:bg-red-800'
                                        : 'bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169]'
                                    }`}
                                  >
                                    {refundBusy
                                      ? 'Initiating...'
                                      : refundMode === 'full'
                                        ? `Confirm Full Refund (₹${paiseToRupees(orderRefundBreakdown.remainingRefundablePaise)})`
                                        : refundConfirmStep
                                          ? `Confirm ₹${refundAmountInput} Partial Refund`
                                          : 'Review Partial Refund'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={refundBusy}
                                    onClick={() => {
                                      setRefundOrderId(null);
                                      setRefundConfirmStep(false);
                                    }}
                                    className="px-3 py-1.5 rounded-lg bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41] text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2] cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </form>
                            )}

                            {orderRefundBreakdown.hasInFlightRefund && (
                              <div
                                role="status"
                                className="rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-300 dark:border-amber-700/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
                              >
                                <div className="text-xs text-amber-900 dark:text-amber-200 space-y-0.5">
                                  <p className="font-bold">
                                    {orderRefundDisplay?.label ?? 'Refund Initiated'}
                                    {orderRefundBreakdown.inFlightRefundId
                                      ? ` (${orderRefundBreakdown.inFlightRefundId})`
                                      : ''}
                                  </p>
                                  <p className="tabular-nums">
                                    Awaiting Cashfree confirmation · Amount: ₹
                                    {paiseToRupees(orderRefundBreakdown.inFlightAmountPaise)}
                                    {order.payment?.pendingRefundReason
                                      ? ` · ${order.payment.pendingRefundReason}`
                                      : ''}
                                    . New refunds are blocked until this refund is synced.
                                  </p>
                                </div>
                                {orderRefundBreakdown.inFlightRefundId && (
                                  <button
                                    type="button"
                                    disabled={reconcilingRefundOrderId === order.id}
                                    onClick={() =>
                                      void handleReconcilePendingRefund(
                                        order,
                                        orderRefundBreakdown.inFlightRefundId ?? undefined
                                      )
                                    }
                                    className="px-3 py-1.5 rounded-lg bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                                  >
                                    {reconcilingRefundOrderId === order.id
                                      ? 'Syncing...'
                                      : 'Sync Refund Status'}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>

                          {/* Expanded Order Details + Shipment Tracking */}
                          {isExpanded && (
                            <div className="px-4 sm:px-5 py-4 bg-[#FBF9F4]/60 dark:bg-[#212529]/60 border-t border-[#EAE5D9] dark:border-[#353A41] space-y-4 text-xs text-neutral-700 dark:text-[#D5DCE2]">
                              {/* Itemized Price Breakdown */}
                              <div className="space-y-1.5">
                                {order.items.map((item, idx) => (
                                  <div
                                    key={`${order.id}-item-${idx}`}
                                    className="flex flex-wrap items-center justify-between gap-2"
                                  >
                                    <span className="font-medium text-[#1D3F1E] dark:text-[#F4F6F4]">
                                      {item.name} ({item.packSize})
                                    </span>
                                    <span className="tabular-nums text-neutral-600 dark:text-[#B8C0C8]">
                                      ₹{item.unitPrice} × {item.quantity} ={' '}
                                      <strong className="text-[#1D3F1E] dark:text-[#F4F6F4]">
                                        ₹{item.unitPrice * item.quantity}
                                      </strong>
                                    </span>
                                  </div>
                                ))}

                                <div className="pt-2 border-t border-[#EAE5D9] dark:border-[#353A41] flex flex-wrap items-center justify-between gap-2 text-neutral-600 dark:text-[#B8C0C8] tabular-nums">
                                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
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
                                  </div>
                                  <span className="text-sm font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                    Total: ₹{order.total}
                                  </span>
                                </div>
                              </div>

                              {/* Shipping Address & Payment IDs */}
                              <div className="pt-2 border-t border-[#EAE5D9]/70 dark:border-[#353A41]/70 space-y-1 text-[11px] text-neutral-600 dark:text-[#B8C0C8]">
                                <p>
                                  <strong className="text-[#1D3F1E] dark:text-[#F4F6F4]">Ship to:</strong>{' '}
                                  {order.address.houseBuilding}, {order.address.streetArea},{' '}
                                  {order.address.city}, {order.address.state} -{' '}
                                  {order.address.pincode} ({order.address.phone})
                                </p>
                                {isTestOrder && (
                                  <p className="font-semibold text-amber-800 dark:text-amber-300">
                                    Historical Test Order · Payment Status: NOT CHARGED ·
                                    Inventory: Not deducted
                                  </p>
                                )}
                                {(order.payment?.cashfreeOrderId ||
                                  order.payment?.cashfreePaymentId) && (
                                  <p className="tabular-nums">
                                    Cashfree Order: {order.payment?.cashfreeOrderId || '—'} ·
                                    Payment: {order.payment?.cashfreePaymentId || '—'}
                                  </p>
                                )}
                                {(order.payment?.razorpayOrderId ||
                                  order.payment?.razorpayPaymentId) && (
                                  <p className="tabular-nums">
                                    Legacy Order Ref: {order.payment?.razorpayOrderId || '—'}{' '}
                                    · Payment: {order.payment?.razorpayPaymentId || '—'}
                                  </p>
                                )}
                              </div>

                              {/* Shipment Tracking Box */}
                              {!isCancelled && (
                                <div className="pt-3 border-t border-[#EAE5D9] dark:border-[#353A41] space-y-2.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                      Shipment Tracking
                                    </span>
                                    {order.dispatchedAt && (
                                      <span className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                                        Dispatched: {formatDateTimeDisplay(order.dispatchedAt)}
                                      </span>
                                    )}
                                  </div>

                                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                                    <div>
                                      <label
                                        htmlFor={`track-courier-${order.id}`}
                                        className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1"
                                      >
                                        Courier Name <span className="text-red-600 dark:text-red-400">*</span>
                                      </label>
                                      <input
                                        id={`track-courier-${order.id}`}
                                        type="text"
                                        maxLength={80}
                                        placeholder="e.g. Delhivery"
                                        value={currentTracking.trackingCourier}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          setTrackingDrafts((prev) => ({
                                            ...prev,
                                            [order.id]: {
                                              ...currentTracking,
                                              trackingCourier: val,
                                            },
                                          }));
                                        }}
                                        className="w-full px-3 py-2 text-xs bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                                      />
                                    </div>

                                    <div>
                                      <label
                                        htmlFor={`track-no-${order.id}`}
                                        className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1"
                                      >
                                        Tracking No. <span className="text-red-600 dark:text-red-400">*</span>
                                      </label>
                                      <input
                                        id={`track-no-${order.id}`}
                                        type="text"
                                        maxLength={80}
                                        placeholder="Tracking / AWB number"
                                        value={currentTracking.trackingNumber}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          setTrackingDrafts((prev) => ({
                                            ...prev,
                                            [order.id]: {
                                              ...currentTracking,
                                              trackingNumber: val,
                                            },
                                          }));
                                        }}
                                        className="w-full px-3 py-2 text-xs bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                                      />
                                    </div>

                                    <div>
                                      <label
                                        htmlFor={`track-url-${order.id}`}
                                        className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1"
                                      >
                                        Tracking URL
                                      </label>
                                      <input
                                        id={`track-url-${order.id}`}
                                        type="url"
                                        maxLength={300}
                                        placeholder="https://..."
                                        value={currentTracking.trackingUrl}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          setTrackingDrafts((prev) => ({
                                            ...prev,
                                            [order.id]: {
                                              ...currentTracking,
                                              trackingUrl: val,
                                            },
                                          }));
                                        }}
                                        className="w-full px-3 py-2 text-xs bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                                      />
                                    </div>
                                  </div>

                                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                    <span className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
                                      {!canFulfill
                                        ? 'Payment must be verified and stock reserved before dispatch.'
                                        : order.status === 'Dispatched' ||
                                            order.status === 'Completed'
                                          ? 'Updates tracking info for this order.'
                                          : 'Updates tracking info and marks order as Dispatched.'}
                                    </span>
                                    <button
                                      type="button"
                                      disabled={isBusy || !canFulfill}
                                      onClick={() => {
                                        const courier =
                                          currentTracking.trackingCourier.trim();
                                        const number = currentTracking.trackingNumber.trim();
                                        const url = currentTracking.trackingUrl.trim();
                                        if (!courier || !number) {
                                          showToast(
                                            'Enter both Courier Name and Tracking No. before updating.'
                                          );
                                          return;
                                        }
                                        if (url && !/^https?:\/\/\S+/i.test(url)) {
                                          showToast(
                                            'Tracking URL must start with http:// or https://'
                                          );
                                          return;
                                        }
                                        const targetStatus: OrderStatus =
                                          order.status === 'Completed'
                                            ? 'Completed'
                                            : 'Dispatched';
                                        void handleOrderStatusChange(order.id, targetStatus, {
                                          trackingCourier: courier,
                                          trackingNumber: number,
                                          trackingUrl: url,
                                        });
                                      }}
                                      className="px-5 py-2 rounded-lg bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                                    >
                                      {isBusy ? 'Updating...' : 'Update'}
                                    </button>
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
                  <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <span className="text-neutral-600 dark:text-[#B8C0C8] tabular-nums">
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
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F6F3EA] dark:hover:bg-[#31363D] font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-50"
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
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F6F3EA] dark:hover:bg-[#31363D] font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-50"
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
              <AdminInventoryTab
                variants={inventoryVariants}
                lowStockThreshold={lowStockThreshold}
                stockHistory={stockHistory}
                onVariantsChange={setInventoryVariants}
                onThresholdChange={setLowStockThreshold}
                onInventoryMutated={() => {
                  void refreshCatalog();
                  refreshInventoryAndOverview();
                  refreshAuditTrail();
                }}
                showToast={showToast}
              />
            )}

            {/* BEST SELLERS MANAGEMENT MODULE */}
            {activeTab === 'best-sellers' && (
              <AdminBestSellersTab
                products={products}
                onProductsChange={setProducts}
                onCatalogMutated={() => {
                  void refreshCatalog({ forceDbCheck: true });
                  refreshAuditTrail();
                }}
                onReauthRequired={openStepUpModalIfRequired}
                showToast={showToast}
              />
            )}

            {/* REFUNDS MODULE */}
            {activeTab === 'refunds' && (
              <div className="space-y-4">
                {refundsError && (
                  <div
                    role="alert"
                    className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 text-xs text-red-800 dark:text-red-300 flex items-center justify-between gap-3"
                  >
                    <span>{refundsError}</span>
                    <button
                      type="button"
                      onClick={() => void fetchRefundsNow()}
                      className="px-3 py-1.5 rounded-lg bg-white dark:bg-[#262A2F] border border-red-200 dark:border-red-900/60 font-semibold text-xs text-red-800 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/80 cursor-pointer shrink-0"
                    >
                      Retry
                    </button>
                  </div>
                )}
                <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                        Online Payment Refunds &amp; Ledger
                      </h2>
                      <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
                        Full Refund is the primary one-transaction flow using the remaining ledger balance. Partial Refund remains available as an optional exception. Pending refunds must be synced before retrying.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[#EAE6DC] dark:border-[#353A41]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          { id: 'All', label: 'All Paid Orders' },
                          { id: 'Refundable', label: 'Refundable Balance' },
                          { id: 'Refunded', label: 'Has Refunds' },
                          { id: 'InFlight', label: 'In-Flight / Failed' },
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
                                ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] border-[#1D3F1E] dark:border-[#2E8B57] text-white'
                                : 'bg-[#FBF9F4] dark:bg-[#212529] border-[#EAE5D9] dark:border-[#353A41] text-neutral-700 dark:text-[#D5DCE2] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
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
                      className="w-full sm:w-64 px-3 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                    />
                  </div>
                </div>

                {filteredRefundSummaries.length === 0 ? (
                  <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 text-center text-sm text-neutral-600 dark:text-[#B8C0C8]">
                    No matching online payment orders found.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredRefundSummaries.map(({ order, history }) => {
                      const { breakdown: rb, display: refundDisplay } =
                        getOrderRefundSnapshot(order);
                      const totalPaise = rb.totalPaise;
                      const settledPaise = rb.settledPaise;
                      const pendingPaise = rb.pendingPaise;
                      const remainingPaise = rb.remainingRefundablePaise;
                      const paymentStatus =
                        order.payment?.paymentStatus ?? order.paymentStatus ?? 'Paid';
                      const meta = getPaymentStatusMeta(paymentStatus);
                      const hidesSettledBadge =
                        paymentStatus === 'Refunded' &&
                        Boolean(refundDisplay?.hideSettledPaymentBadge);
                      const showForm = refundOrderId === order.id;

                      return (
                        <article
                          key={order.id}
                          className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-display text-sm sm:text-base font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                                  Order #{order.id}
                                </span>
                                {hidesSettledBadge && refundDisplay ? (
                                  <span
                                    className={`px-2 py-0.5 rounded-md text-xs font-semibold ${
                                      refundDisplay.tone === 'pending'
                                        ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60'
                                        : 'bg-red-100 dark:bg-red-950/70 text-red-800 dark:text-red-300 border border-red-200 dark:border-red-900/60'
                                    }`}
                                  >
                                    {refundDisplay.label}
                                  </span>
                                ) : (
                                  <>
                                    <span
                                      className={`px-2 py-0.5 rounded-md text-xs font-semibold ${meta.badgeClass}`}
                                    >
                                      {meta.label}
                                    </span>
                                    {refundDisplay && (
                                      <span
                                        className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                                          refundDisplay.tone === 'pending'
                                            ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800/60'
                                            : refundDisplay.tone === 'failed'
                                              ? 'bg-red-100 dark:bg-red-950/70 text-red-800 dark:text-red-300 border border-red-200 dark:border-red-900/60'
                                              : 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                                        }`}
                                      >
                                        {refundDisplay.label}
                                      </span>
                                    )}
                                  </>
                                )}
                                <span className="text-xs text-neutral-500 dark:text-[#9AA3AD]">
                                  ({order.status})
                                </span>
                              </div>
                              <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] mt-1 tabular-nums">
                                {order.customerEmail || order.customerName} · Paid ₹
                                {paiseToRupees(totalPaise)} · Settled ₹
                                {paiseToRupees(settledPaise)}
                                {pendingPaise > 0 ? ` · Pending ₹${paiseToRupees(pendingPaise)}` : ''}
                                {' · '}Remaining ₹{paiseToRupees(remainingPaise)}
                              </p>
                              <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] mt-0.5 tabular-nums">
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

                            {remainingPaise > 0 && !rb.hasInFlightRefund && !showForm && (
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleOpenRefundForm(order, 'full')}
                                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors cursor-pointer"
                                >
                                  <IndianRupee className="w-3.5 h-3.5" />
                                  <span>Full Refund (₹{paiseToRupees(remainingPaise)})</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleOpenRefundForm(order, 'partial')}
                                  className="px-3 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:border-[#3a6b35] dark:hover:border-[#6DD184] text-neutral-700 dark:text-[#D5DCE2] text-xs font-semibold transition-colors cursor-pointer"
                                >
                                  Partial (Optional)
                                </button>
                              </div>
                            )}
                          </div>

                          {rb.hasInFlightRefund && (
                            <div
                              role="status"
                              className="rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-300 dark:border-amber-700/70 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
                            >
                              <div className="text-xs text-amber-900 dark:text-amber-200 space-y-0.5">
                                <p className="font-bold">
                                  {refundDisplay?.label ?? 'Refund Initiated'}
                                  {rb.inFlightRefundId ? ` (${rb.inFlightRefundId})` : ''}
                                </p>
                                <p className="tabular-nums">
                                  Amount: ₹{paiseToRupees(rb.inFlightAmountPaise || remainingPaise)}
                                  {order.payment?.pendingRefundReason
                                    ? ` · ${order.payment.pendingRefundReason}`
                                    : ''}
                                  . Sync status with Cashfree before starting another refund.
                                </p>
                              </div>
                              {rb.inFlightRefundId && (
                                <button
                                  type="button"
                                  disabled={reconcilingRefundOrderId === order.id}
                                  onClick={() =>
                                    void handleReconcilePendingRefund(
                                      order,
                                      rb.inFlightRefundId ?? undefined
                                    )
                                  }
                                  className="px-3 py-1.5 rounded-lg bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                                >
                                  {reconcilingRefundOrderId === order.id
                                    ? 'Syncing...'
                                    : 'Sync Refund Status'}
                                </button>
                              )}
                            </div>
                          )}

                          {showForm && !rb.hasInFlightRefund && (
                            <form
                              onSubmit={(e) => void handleIssueRefund(e, order.id)}
                              className="pt-3 border-t border-[#EAE6DC] dark:border-[#353A41] space-y-3"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                  {refundMode === 'full'
                                    ? `Full Refund — Remaining Balance ₹${paiseToRupees(remainingPaise)}`
                                    : `Optional Partial Refund (Max ₹${paiseToRupees(remainingPaise)})`}
                                </p>
                                <button
                                  type="button"
                                  disabled={refundBusy}
                                  onClick={() => {
                                    const next = refundMode === 'full' ? 'partial' : 'full';
                                    setRefundMode(next);
                                    setRefundAmountInput(String(paiseToRupees(remainingPaise)));
                                    setRefundConfirmStep(next === 'full');
                                  }}
                                  className="text-xs font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:underline cursor-pointer"
                                >
                                  {refundMode === 'full'
                                    ? 'Need a partial refund instead?'
                                    : 'Switch to Full Refund'}
                                </button>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                                <div className="sm:col-span-3">
                                  <label
                                    htmlFor={`refund-amt-${order.id}`}
                                    className="block text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1"
                                  >
                                    {refundMode === 'full'
                                      ? 'Full Refund Amount (₹)'
                                      : 'Partial Amount (₹)'}
                                  </label>
                                  {refundMode === 'full' ? (
                                    <div
                                      id={`refund-amt-${order.id}`}
                                      className="w-full px-3 py-2 text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] bg-[#F1F5EF] dark:bg-[#232D27] border border-[#D4DFD0] dark:border-[#3A5A46] rounded-lg tabular-nums"
                                    >
                                      ₹{paiseToRupees(remainingPaise)}
                                    </div>
                                  ) : (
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
                                      className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                                    />
                                  )}
                                </div>
                                <div className="sm:col-span-5">
                                  <label
                                    htmlFor={`refund-reason-${order.id}`}
                                    className="block text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1"
                                  >
                                    Reason (Optional)
                                  </label>
                                  <input
                                    id={`refund-reason-${order.id}`}
                                    type="text"
                                    value={refundReasonInput}
                                    onChange={(e) => setRefundReasonInput(e.target.value)}
                                    placeholder="Damaged pack / shortage / customer request"
                                    className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                                  />
                                </div>
                                <div className="sm:col-span-4 flex items-center gap-2">
                                  <button
                                    type="submit"
                                    disabled={refundBusy}
                                    className={`px-4 py-2 rounded-lg text-white text-xs font-semibold cursor-pointer disabled:opacity-60 ${
                                      refundConfirmStep
                                        ? 'bg-red-700 dark:bg-red-600 hover:bg-red-800'
                                        : 'bg-[#3a6b35] dark:bg-[#38A169] hover:bg-[#2c5228] dark:hover:bg-[#287B4C]'
                                    }`}
                                  >
                                    {refundBusy
                                      ? 'Initiating...'
                                      : refundMode === 'full'
                                        ? `Confirm Full Refund (₹${paiseToRupees(remainingPaise)})`
                                        : refundConfirmStep
                                          ? `Confirm ₹${refundAmountInput} Refund`
                                          : 'Review Partial Refund'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={refundBusy}
                                    onClick={() => {
                                      setRefundOrderId(null);
                                      setRefundConfirmStep(false);
                                    }}
                                    className="px-3 py-2 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2] cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              </div>

                              {refundConfirmStep && (
                                <p className="text-xs font-semibold text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 rounded-lg px-3 py-2">
                                  {refundMode === 'full'
                                    ? `Confirm initiating a single Full Refund of ₹${paiseToRupees(remainingPaise)} for Order #${order.id} via Cashfree. Status will show "Full Refund Initiated" until Cashfree confirms SUCCESS.`
                                    : `Confirm initiating an optional Partial Refund of ₹${refundAmountInput} for Order #${order.id} via Cashfree.`}
                                </p>
                              )}
                            </form>
                          )}

                          {history.length > 0 && (
                            <div className="pt-2 border-t border-[#EAE6DC]/60 dark:border-[#353A41]/60 space-y-1.5">
                              <p className="text-[11px] font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                Recorded Refund Ledger
                              </p>
                              {history.map((entry) => {
                                const isInFlight =
                                  entry.status === 'PENDING' || entry.status === 'ONHOLD';
                                const isFailed =
                                  entry.status === 'FAILED' || entry.status === 'CANCELLED';
                                const statusBadgeClass = isInFlight
                                  ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300'
                                  : isFailed
                                    ? 'bg-red-100 dark:bg-red-950/70 text-red-800 dark:text-red-300'
                                    : entry.status === 'SUCCESS'
                                      ? 'bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300'
                                      : 'bg-neutral-200 dark:bg-[#353A41] text-neutral-700 dark:text-[#D5DCE2]';

                                return (
                                  <div
                                    key={entry.id}
                                    className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41] rounded-lg px-2.5 py-1.5"
                                  >
                                    <div className="flex flex-wrap items-center gap-1.5 text-neutral-700 dark:text-[#D5DCE2] tabular-nums">
                                      <strong>{entry.refundId || entry.action}</strong>
                                      {entry.status && (
                                        <span
                                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${statusBadgeClass}`}
                                        >
                                          {entry.status}
                                        </span>
                                      )}
                                      {entry.amountRupees !== undefined
                                        ? ` · ₹${entry.amountRupees}`
                                        : ''}
                                      {entry.arn ? ` · ARN ${entry.arn}` : ''}
                                      {entry.reason ? ` · "${entry.reason}"` : ''}
                                    </div>
                                    <div className="flex items-center gap-2 text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                                      <span>
                                        {entry.adminEmail} ·{' '}
                                        {formatDateTimeDisplay(entry.createdAt)}
                                      </span>
                                      {isInFlight && entry.refundId && (
                                        <button
                                          type="button"
                                          disabled={reconcilingRefundOrderId === order.id}
                                          onClick={() =>
                                            void handleReconcilePendingRefund(
                                              order,
                                              entry.refundId
                                            )
                                          }
                                          className="px-2 py-0.5 rounded bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-[10px] font-semibold cursor-pointer disabled:opacity-50"
                                        >
                                          {reconcilingRefundOrderId === order.id
                                            ? 'Syncing...'
                                            : 'Sync Status'}
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </article>
                      );
                    })}
                  </div>
                )}

                {refundsPagination && (
                  <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <span className="text-neutral-600 dark:text-[#B8C0C8] tabular-nums">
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
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F6F3EA] dark:hover:bg-[#31363D] font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-50"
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
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F6F3EA] dark:hover:bg-[#31363D] font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-50"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* PRODUCTS & CATEGORIES MODULE */}
            {activeTab === 'products' && (
              <AdminProductsTab
                products={products}
                rawProductMedia={rawProductMedia}
                categories={categories}
                onCategoriesChange={setCategories}
                onProductsChange={setProducts}
                onRawMediaUpdate={(productId, image, gallery) =>
                  setRawProductMedia((prev) => ({
                    ...prev,
                    [productId]: { image, gallery },
                  }))
                }
                onCatalogMutated={() => {
                  void refreshCatalog({ forceDbCheck: true });
                  refreshInventoryAndOverview();
                  refreshAuditTrail();
                }}
                onReauthRequired={openStepUpModalIfRequired}
                showToast={showToast}
              />
            )}

            {/* CUSTOMERS DIRECTORY MODULE */}
            {activeTab === 'customers' && (
              <div className="space-y-4">
                {customersError && (
                  <div
                    role="alert"
                    className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 text-xs text-red-800 dark:text-red-300 flex items-center justify-between gap-3"
                  >
                    <span>{customersError}</span>
                    <button
                      type="button"
                      onClick={() => void fetchCustomersNow()}
                      className="px-3 py-1.5 rounded-lg bg-white dark:bg-[#262A2F] border border-red-200 dark:border-red-900/60 font-semibold text-xs text-red-800 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/80 cursor-pointer shrink-0"
                    >
                      Retry
                    </button>
                  </div>
                )}
                <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 flex flex-wrap items-center justify-between gap-3">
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
                              ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] border-[#1D3F1E] dark:border-[#2E8B57] text-white'
                              : 'bg-[#FBF9F4] dark:bg-[#212529] border-[#EAE5D9] dark:border-[#353A41] text-neutral-700 dark:text-[#D5DCE2] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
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
                    className="w-full sm:w-64 px-3 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                  />
                </div>

                {filteredCustomers.length === 0 ? (
                  <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 text-center text-sm text-neutral-600 dark:text-[#B8C0C8]">
                    No matching registered customers found.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredCustomers.map((customer) => {
                      const isOpen = selectedCustomerId === customer.id;
                      return (
                        <article
                          key={customer.id}
                          className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-4">
                            <div className="min-w-0 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="font-display text-sm sm:text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                  {customer.name}
                                </h3>
                                <span
                                  className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                                    customer.role === 'admin'
                                      ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white'
                                      : 'bg-[#F6F3EA] dark:bg-[#2B3036] text-[#1D3F1E] dark:text-[#F4F6F4]'
                                  }`}
                                >
                                  {customer.role === 'admin' ? 'Admin' : 'Customer'}
                                </span>
                                {customer.providers.map((provider) => (
                                  <span
                                    key={provider}
                                    className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-[#e8f0e6] dark:bg-[#253A2E] text-[#2c5228] dark:text-[#8FE09F]"
                                  >
                                    {provider === 'google' ? 'Google' : 'Email OTP'}
                                  </span>
                                ))}
                              </div>
                              <p className="text-xs text-neutral-600 dark:text-[#B8C0C8]">
                                {customer.email}
                                {customer.phone ? ` · ${customer.phone}` : ' · No phone saved'}
                              </p>
                              <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
                                Registered: {formatReviewDate(customer.createdAt)}
                                {customer.lastOrderAt
                                  ? ` · Last order: ${formatReviewDate(customer.lastOrderAt)}`
                                  : ''}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-4">
                              <div className="text-left sm:text-right tabular-nums space-y-0.5">
                                <p className="font-display text-base font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                  ₹{customer.totalPaidSpendRupees}
                                </p>
                                <p className="text-xs text-neutral-600 dark:text-[#B8C0C8]">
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
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F6F3EA] dark:hover:bg-[#31363D] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span>{isOpen ? 'Hide Orders' : 'View Orders'}</span>
                              </button>
                            </div>
                          </div>

                          {isOpen && (
                            <div className="pt-3 border-t border-[#EAE6DC]/80 dark:border-[#353A41]/80 space-y-2">
                              {loadingCustomerDetail ? (
                                <div className="flex items-center gap-2 text-xs text-neutral-600 dark:text-[#B8C0C8] py-2">
                                  <Loader2 className="w-4 h-4 animate-spin text-[#3a6b35] dark:text-[#8FE09F]" />
                                  <span>Loading customer order history...</span>
                                </div>
                              ) : customerDetailError ? (
                                <p className="text-xs text-red-700 dark:text-red-300">{customerDetailError}</p>
                              ) : customerDetail && customerDetail.orders.length === 0 ? (
                                <p className="text-xs text-neutral-600 dark:text-[#B8C0C8]">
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
                                      className="rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41] p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                                    >
                                      <div className="space-y-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                          <span className="font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                                            Order #{ord.id}
                                          </span>
                                          {isTestOrd && (
                                            <span className="px-2 py-0.5 rounded bg-amber-50 dark:bg-amber-950/45 border border-amber-300 dark:border-amber-700/70 text-amber-800 dark:text-amber-300 text-[10px] font-bold uppercase tracking-wider">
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
                                        <p className="text-[11px] text-neutral-600 dark:text-[#B8C0C8]">
                                          {ord.items
                                            .map((i) => `${i.name} (${i.packSize}) × ${i.quantity}`)
                                            .join(', ')}{' '}
                                          · {ord.placedAt}
                                        </p>
                                      </div>
                                      <div className="text-right tabular-nums">
                                        <p className="font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">₹{ord.total}</p>
                                        <p className="text-[10px] text-neutral-500 dark:text-[#9AA3AD]">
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
                  <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <span className="text-neutral-600 dark:text-[#B8C0C8] tabular-nums">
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
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F6F3EA] dark:hover:bg-[#31363D] font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-50"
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
                        className="px-3 py-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F6F3EA] dark:hover:bg-[#31363D] font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-50"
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
                <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 flex flex-wrap items-center justify-between gap-3">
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
                              ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] border-[#1D3F1E] dark:border-[#2E8B57] text-white'
                              : 'bg-[#FBF9F4] dark:bg-[#212529] border-[#EAE5D9] dark:border-[#353A41] text-neutral-700 dark:text-[#D5DCE2] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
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
                    className="w-full sm:w-64 px-3 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                  />
                </div>

                {filteredReviews.length === 0 ? (
                  <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 text-center text-sm text-neutral-600 dark:text-[#B8C0C8]">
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
                          className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 sm:p-5 space-y-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                  {review.productName || review.productId}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-md text-xs font-semibold ${
                                    review.status === 'Approved'
                                      ? 'bg-[#E3F2DF] dark:bg-[#253A2E] text-[#1D3F1E] dark:text-[#F4F6F4]'
                                      : review.status === 'Rejected'
                                        ? 'bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300'
                                        : 'bg-[#FDF5E4] dark:bg-amber-950/55 text-[#7A4F0B] dark:text-amber-300'
                                  }`}
                                >
                                  {statusLabel}
                                </span>
                                {review.verifiedPurchase && (
                                  <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[#e8f0e6] dark:bg-[#253A2E] text-[#2c5228] dark:text-[#8FE09F]">
                                    Verified Purchase
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] mt-1">
                                By {review.customerName} ({review.customerEmail || review.userId}) ·
                                Order #{review.orderId} ·{' '}
                                {formatReviewDate(review.updatedAt || review.createdAt)}
                              </p>
                            </div>

                            <div className="inline-flex items-center gap-2">
                              <StarRatingDisplay rating={review.rating} size="sm" />
                              <span className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                                {review.rating}/5
                              </span>
                            </div>
                          </div>

                          <div className="pt-2 border-t border-[#EAE6DC]/70 dark:border-[#353A41]/70 flex flex-wrap items-center justify-between gap-2.5">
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
                              className="flex-1 min-w-[200px] px-3 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                            />

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy || review.status === 'Approved'}
                                onClick={() => void handleModerateReview(review.id, 'Approved')}
                                className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg bg-[#3a6b35] dark:bg-[#38A169] hover:bg-[#2c5228] dark:hover:bg-[#287B4C] disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Restore Rating</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy || review.status === 'Rejected'}
                                onClick={() => void handleModerateReview(review.id, 'Rejected')}
                                className="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/45 hover:bg-red-100 dark:hover:bg-red-950/80 disabled:opacity-50 text-red-700 dark:text-red-300 text-xs font-semibold cursor-pointer"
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
                <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 flex flex-wrap items-center justify-between gap-3">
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
                              ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] border-[#1D3F1E] dark:border-[#2E8B57] text-white'
                              : 'bg-[#FBF9F4] dark:bg-[#212529] border-[#EAE5D9] dark:border-[#353A41] text-neutral-700 dark:text-[#D5DCE2] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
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
                      className="px-2.5 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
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
                      className="flex-1 sm:w-56 px-3 py-1.5 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:bg-white dark:focus:bg-[#262A2F] focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                    />

                    <button
                      type="button"
                      disabled={auditLogs.length === 0 || auditClearingAll}
                      onClick={() => setAuditClearConfirmOpen(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-950/80 hover:border-red-300 dark:hover:border-red-700/80 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
                    >
                      {auditClearingAll ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                      <span>Clean All Logs</span>
                    </button>
                  </div>
                </div>

                {auditClearConfirmOpen && (
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="clean-audit-logs-title"
                    className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
                  >
                    <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41] shadow-xl p-5 space-y-4">
                      <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 flex items-center justify-center shrink-0">
                          <Trash2 className="w-4 h-4 text-red-600 dark:text-red-400" />
                        </div>
                        <div className="space-y-1">
                          <h3
                            id="clean-audit-logs-title"
                            className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]"
                          >
                            Clean all admin audit logs?
                          </h3>
                          <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] leading-relaxed">
                            This will permanently delete all {auditLogs.length} loaded log
                            {auditLogs.length === 1 ? ' entry' : ' entries'} (and any older
                            records) from your database so the Audit Logs page is completely
                            empty. This action cannot be undone.
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#EAE6DC] dark:border-[#353A41]">
                        <button
                          type="button"
                          disabled={auditClearingAll}
                          onClick={() => setAuditClearConfirmOpen(false)}
                          className="px-3.5 py-1.5 rounded-lg text-xs font-semibold border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] text-neutral-700 dark:text-[#D5DCE2] hover:bg-[#F3EFE4] dark:hover:bg-[#31363D] disabled:opacity-50 cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={auditClearingAll}
                          onClick={() => void handleClearAllAuditLogs()}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-red-600 hover:bg-red-700 text-white disabled:opacity-60 cursor-pointer"
                        >
                          {auditClearingAll && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>Delete All Logs</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {filteredAuditLogs.length === 0 ? (
                  <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 text-center text-sm text-neutral-600 dark:text-[#B8C0C8]">
                    {auditLogs.length === 0
                      ? 'Audit logs are clean. No entries recorded.'
                      : 'No matching audit log entries recorded.'}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {filteredAuditLogs.map((log) => (
                      <article
                        key={log.id}
                        className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="px-2.5 py-0.5 rounded-md bg-[#e8f0e6] dark:bg-[#253A2E] text-[#1D3F1E] dark:text-[#F4F6F4] text-xs font-bold">
                              {log.action}
                            </span>
                            <span className="text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2]">
                              {log.targetType} #{log.targetId}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                              {formatDateTimeDisplay(log.createdAt)}
                            </span>
                            <button
                              type="button"
                              disabled={deletingAuditLogId === log.id || auditClearingAll}
                              onClick={() => void handleDeleteAuditLog(log.id)}
                              aria-label={`Delete audit log ${log.action}`}
                              title="Delete log entry"
                              className="inline-flex items-center justify-center w-7 h-7 rounded-lg border border-transparent hover:border-red-200 dark:hover:border-red-800/70 hover:bg-red-50 dark:hover:bg-red-950/60 text-neutral-400 dark:text-[#7E8791] hover:text-red-600 dark:hover:text-red-400 disabled:opacity-40 transition-colors cursor-pointer"
                            >
                              {deletingAuditLogId === log.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>

                        <p className="text-xs text-neutral-600 dark:text-[#B8C0C8]">
                          Admin: <span className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">{log.adminEmail}</span>
                        </p>

                        {Object.keys(log.details).length > 0 && (
                          <pre className="text-[11px] leading-relaxed bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41] rounded-xl p-2.5 text-neutral-700 dark:text-[#D5DCE2] overflow-x-auto whitespace-pre-wrap break-words">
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
                  <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 text-center text-sm text-neutral-600 dark:text-[#B8C0C8]">
                    Loading store settings...
                  </div>
                ) : (
                  <form
                    onSubmit={(e) => void handleSaveStoreSettings(e)}
                    className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6 space-y-6"
                  >
                    <div className="border-b border-[#EAE6DC] dark:border-[#353A41] pb-4 flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="font-display text-lg font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
                            Store Configuration &amp; Checkout Rules
                          </h2>
                          <span
                            className={`px-2 py-0.5 rounded-md text-[11px] font-semibold ${
                              isEditingSettings
                                ? 'bg-[#FDF5E4] dark:bg-amber-950/55 text-[#7A4F0B] dark:text-amber-300 border border-[#EED9AF] dark:border-amber-800/60'
                                : 'bg-[#F6F3EA] dark:bg-[#2B3036] text-[#1D3F1E] dark:text-[#F4F6F4] border border-[#EAE5D9] dark:border-[#353A41]'
                            }`}
                          >
                            {isEditingSettings ? 'Editing Mode' : 'View Mode (Read-Only)'}
                          </span>
                          {isSettingsDirty && (
                            <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-100 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700/70">
                              Unsaved changes
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
                          Settings are persisted in MongoDB Atlas and enforced live across cart totals, checkout validation, support page, and admin alerts.
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {!isEditingSettings ? (
                          <button
                            type="button"
                            onClick={handleEnableSettingsEditing}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Enable Editing</span>
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={settingsBusy}
                              onClick={handleCancelSettingsEditing}
                              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F1ECE0] dark:hover:bg-[#31363D] text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2] transition-colors cursor-pointer disabled:opacity-60"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Cancel</span>
                            </button>
                            <button
                              type="submit"
                              disabled={settingsBusy}
                              className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                                confirmPauseStore
                                  ? 'bg-red-700 dark:bg-red-600 hover:bg-red-800'
                                  : 'bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169]'
                              }`}
                            >
                              <Save className="w-3.5 h-3.5" />
                              <span>
                                {settingsBusy
                                  ? 'Saving...'
                                  : confirmPauseStore
                                    ? 'Confirm Pause & Save'
                                    : 'Save Changes'}
                              </span>
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {settingsSaveError && (
                      <div
                        role="alert"
                        className="rounded-xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-300 flex items-start gap-2"
                      >
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
                        <span>{settingsSaveError}</span>
                      </div>
                    )}

                    <fieldset
                      disabled={!isEditingSettings || settingsBusy}
                      className="space-y-6 disabled:opacity-90"
                    >
                    {/* Brand & Support Details */}
                    <div className="space-y-3">
                      <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                        Storefront Identity &amp; Customer Support
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Fees, Thresholds & Inventory */}
                    <div className="space-y-3 pt-4 border-t border-[#EAE6DC] dark:border-[#353A41]">
                      <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                        Pricing, Delivery &amp; Inventory Thresholds
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Payment Methods & Storefront Status */}
                    <div className="space-y-3 pt-4 border-t border-[#EAE6DC] dark:border-[#353A41]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          Prepaid Online Payment &amp; Storefront Availability
                        </h3>
                        <span
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                            !cashfreeConfigured || cashfreeEnvironment !== 'production'
                              ? 'bg-[#FDF5E4] dark:bg-amber-950/55 text-[#7A4F0B] dark:text-amber-300 border border-[#EED9AF] dark:border-amber-800/60'
                              : 'bg-[#e8f0e6] dark:bg-[#253A2E] text-[#1D3F1E] dark:text-[#F4F6F4]'
                          }`}
                        >
                          {!cashfreeConfigured || cashfreeEnvironment !== 'production'
                            ? 'Cashfree Production Not Configured — Payments Blocked'
                            : 'Cashfree Production Mode Active'}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-6 text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2]">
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
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                      )}

                      {confirmPauseStore && (
                        <div className="rounded-xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 px-3.5 py-2.5 text-xs text-red-800 dark:text-red-300 font-semibold">
                          Warning: Saving with &ldquo;Store Open&rdquo; unchecked will pause all new online checkouts across the storefront. Click &ldquo;Confirm Pause &amp; Save Settings&rdquo; to apply.
                        </div>
                      )}
                    </div>

                    {/* GST & Tax Invoice Settings */}
                    <div className="space-y-3 pt-4 border-t border-[#EAE6DC] dark:border-[#353A41]">
                      <div>
                        <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          GST &amp; Tax Invoice Configuration
                        </h3>
                        <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] mt-0.5">
                          Configure GST rate, HSN code, and inclusive/exclusive calculation shown on checkout and customer tax invoices.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-6 text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2]">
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
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Delivery Pincode Serviceability */}
                    <div className="space-y-3 pt-4 border-t border-[#EAE6DC] dark:border-[#353A41]">
                      <div>
                        <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          Delivery Pincode Serviceability
                        </h3>
                        <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] mt-0.5">
                          Control which delivery pincodes can check out. Supports 6-digit pincodes (e.g. 400001) or 3-digit prefixes (e.g. 380*).
                        </p>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          >
                            <option value="all">All Pincodes (Pan-India)</option>
                            <option value="allowlist">Only Listed Pincodes / Prefixes</option>
                            <option value="blocklist">Exclude Listed Pincodes / Prefixes</option>
                          </select>
                        </div>
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                      </div>
                    </div>

                    {/* Legal & Regulatory Disclosures */}
                    <div className="space-y-3 pt-4 border-t border-[#EAE6DC] dark:border-[#353A41]">
                      <div>
                        <h3 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          Legal Entity, Compliance &amp; Grievance Officer Disclosures
                        </h3>
                        <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] mt-0.5">
                          Displayed on Legal Policy pages and printed GST invoices when configured by the store owner.
                        </p>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
                            GSTIN (Optional)
                          </label>
                          <input
                            type="text"
                            maxLength={30}
                            placeholder="15-character GSTIN"
                            value={storeSettingsDraft.gstin ?? ''}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, gstin: e.target.value.toUpperCase() } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
                            FSSAI License No. (Optional)
                          </label>
                          <input
                            type="text"
                            maxLength={30}
                            placeholder="14-digit FSSAI license number"
                            value={storeSettingsDraft.fssaiLicense ?? ''}
                            onChange={(e) =>
                              setStoreSettingsDraft((p) =>
                                p ? { ...p, fssaiLicense: e.target.value } : p
                              )
                            }
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                        <div className="sm:col-span-2 lg:col-span-3">
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2] mb-1">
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
                            className="w-full px-3 py-2 text-xs bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-lg focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                          />
                        </div>
                      </div>
                    </div>

                    </fieldset>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#EAE6DC] dark:border-[#353A41]">
                      <span className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
                        {storeSettingsDraft.updatedAt
                          ? `Last updated: ${formatDateTimeDisplay(storeSettingsDraft.updatedAt)}`
                          : 'Using default store configuration'}
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {!isEditingSettings ? (
                          <button
                            type="button"
                            onClick={handleEnableSettingsEditing}
                            className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Enable Editing</span>
                          </button>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={settingsBusy}
                              onClick={handleCancelSettingsEditing}
                              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F1ECE0] dark:hover:bg-[#31363D] text-xs font-semibold text-neutral-700 dark:text-[#D5DCE2] cursor-pointer disabled:opacity-60"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Cancel</span>
                            </button>
                            <button
                              type="submit"
                              disabled={settingsBusy}
                              className={`inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-white text-xs font-semibold cursor-pointer disabled:opacity-60 ${
                                confirmPauseStore
                                  ? 'bg-red-700 dark:bg-red-600 hover:bg-red-800'
                                  : 'bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169]'
                              }`}
                            >
                              <Save className="w-3.5 h-3.5" />
                              <span>
                                {settingsBusy
                                  ? 'Saving Changes...'
                                  : confirmPauseStore
                                    ? 'Confirm Pause & Save Settings'
                                    : 'Save Changes'}
                              </span>
                            </button>
                          </>
                        )}
                      </div>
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
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41] shadow-xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#eef4eb] dark:bg-[#253A2E] flex items-center justify-center text-[#1D3F1E] dark:text-[#F4F6F4]">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2
                    id="admin-step-up-title"
                    className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]"
                  >
                    Admin Verification Required
                  </h2>
                  <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">{user.email}</p>
                </div>
              </div>
              <button
                type="button"
                disabled={reauthBusy || reauthSendingOtp}
                onClick={() => setReauthModalOpen(false)}
                className="text-xs text-neutral-500 dark:text-[#9AA3AD] hover:text-neutral-800 dark:hover:text-[#F4F6F4] cursor-pointer"
              >
                Close
              </button>
            </div>

            {reauthInfo && (
              <p className="text-xs text-neutral-700 dark:text-[#D5DCE2] bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] rounded-xl p-3">
                {reauthInfo}
              </p>
            )}

            {reauthError && (
              <p
                role="alert"
                className="text-xs text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 rounded-xl p-3"
              >
                {reauthError}
              </p>
            )}

            <button
              type="button"
              disabled={reauthBusy || reauthSendingOtp}
              onClick={handleGoogleStepUp}
              className="w-full py-2.5 px-4 rounded-xl bg-[#f4f7fe] dark:bg-blue-950/45 hover:bg-[#e8effc] dark:hover:bg-blue-950/70 border border-[#d2e0fb] dark:border-blue-800/60 text-xs font-semibold text-neutral-800 dark:text-[#F4F6F4] cursor-pointer disabled:opacity-60"
            >
              Verify with Google Sign-In
            </button>

            <div className="flex items-center gap-2 text-[11px] text-neutral-400 dark:text-[#7E8791]">
              <div className="flex-1 h-px bg-neutral-200 dark:bg-[#353A41]" />
              <span>or verify via Email OTP</span>
              <div className="flex-1 h-px bg-neutral-200 dark:bg-[#353A41]" />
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
                  className="flex-1 px-3 py-2 text-sm text-center tracking-[0.35em] font-bold bg-white dark:bg-[#262A2F] border border-neutral-300 dark:border-[#424952] rounded-xl focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
                />
                <button
                  type="button"
                  disabled={reauthSendingOtp || reauthBusy}
                  onClick={handleRequestStepUpOtp}
                  className="px-3 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F1ECE0] dark:hover:bg-[#31363D] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-60"
                >
                  {reauthSendingOtp ? 'Sending...' : 'Send Code'}
                </button>
              </div>

              {reauthDevPreview && (
                <div className="p-2.5 rounded-xl bg-[#FDF5E4] dark:bg-amber-950/55 border border-[#EED9AF] dark:border-amber-800/60 text-xs text-[#7A4F0B] dark:text-amber-300 flex items-center justify-between">
                  <span>Dev Preview Code:</span>
                  <span className="font-mono font-bold tracking-widest text-[#1D3F1E] dark:text-[#F4F6F4]">
                    {reauthDevPreview}
                  </span>
                </div>
              )}

              <button
                type="submit"
                disabled={reauthBusy || reauthSendingOtp}
                className="w-full py-2.5 px-4 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
              >
                {reauthBusy ? 'Verifying...' : 'Confirm Identity'}
              </button>
            </form>
          </div>
        </div>
      )}

      {pendingTabSwitch && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="unsaved-settings-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41] shadow-xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-xl bg-amber-50 dark:bg-amber-950/45 border border-amber-200 dark:border-amber-800/60 flex items-center justify-center text-amber-700 dark:text-amber-300 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h2
                  id="unsaved-settings-dialog-title"
                  className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]"
                >
                  Discard Unsaved Store Settings?
                </h2>
                <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] leading-relaxed">
                  You have unsaved changes in Store Configuration. Leaving this tab now will discard your draft edits and restore the last saved values.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingTabSwitch(null)}
                className="px-4 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#212529] hover:bg-[#F1ECE0] dark:hover:bg-[#31363D] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer"
              >
                Keep Editing
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = pendingTabSwitch;
                  if (savedStoreSettings) {
                    setStoreSettingsDraft(savedStoreSettings);
                    setSavedStoreOpenState(savedStoreSettings.isStoreOpen);
                  }
                  setConfirmPauseStore(false);
                  setSettingsSaveError('');
                  setIsEditingSettings(false);
                  setPendingTabSwitch(null);
                  setActiveTab(target);
                }}
                className="px-4 py-2 rounded-xl bg-red-700 dark:bg-red-600 hover:bg-red-800 text-white text-xs font-semibold cursor-pointer"
              >
                Discard &amp; Switch Tab
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
