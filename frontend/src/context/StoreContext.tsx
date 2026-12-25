import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { getProductById, PRODUCTS } from '../data/products';
import { formatFirebaseAuthError } from '../lib/firebaseAuthErrors';
import {
  apiRequest,
  assertBackendReadyForAuth,
  checkBackendDatabaseReady,
  isBrowserOnline,
  registerAuthTokenProvider,
  resetBackendDatabaseReadyCache,
} from '../services/apiClient';
import {
  PUBLIC_CATALOG_STALE_MS,
  readPublicCatalogCache,
  writePublicCatalogCache,
} from '../services/publicCatalogCache';
import { trackStoreEvent } from '../services/analyticsClient';
import {
  authenticateGoogleToken,
  completeOtpRegistration,
  fetchCurrentSession,
  logoutAllSessions,
  logoutSession,
  OtpRequestResponse,
  requestEmailOtp,
  updateProfileRequest,
  verifyEmailOtp,
} from '../services/authService';
import { isVerifiedCapturedOnlinePayment } from '../services/paymentService';
import {
  calculateProductReviewSummary,
  computeSnoozeUntil,
  createReviewRequest,
  getEligibleProductsForReview,
  getNextReminderCandidate,
  ReviewFormInput,
  updateReviewRequest,
  validateReviewInput,
} from '../services/reviewService';
import {
  Address,
  CartItem,
  Order,
  PackSize,
  PageRoute,
  Product,
  ProductCategory,
  ProductRatingSnapshot,
  ProductReview,
  ProductReviewSummary,
  ReviewEligibilityItem,
  StoreSettings,
  UserProfile,
} from '../types';
import {
  getPackPricing,
  getVariantMaxOrderableQty,
  hydrateBackendOrderImages,
  hydrateBackendProduct,
  isProductInStock,
  isVariantInStock,
} from '../utils/catalog';
import { sanitizeStoredCartItems } from '../utils/cartStorage';
import { computeClientCartPricing } from '../utils/commerceRules';
import { normalizeStoredOrder } from '../utils/orderStatus';
import {
  buildManagedHistoryState,
  planHistoryTransition,
  readManagedHistoryState,
} from '../utils/navigationHistory';
import { buildRoutePath, parseLocationToRouteState } from '../utils/seo';
import { isIncomingStoreSettingsNewer } from '../utils/storeSettingsHelpers';

const STORAGE_KEYS = {
  cart: 'barely_junk_cart_v1',
};

const DEFAULT_CLIENT_STORE_SETTINGS: StoreSettings = {
  storeName: 'Barely Junk',
  supportEmail: 'Info.barelyjunk.co@gmail.com',
  supportPhone: '+91 8320462841',
  supportHours: 'Everyday · 9:00 AM – 9:00 PM',
  deliveryFeeRupees: 40,
  freeDeliveryThresholdRupees: 299,
  handlingFeeRupees: 2,
  minOrderValueRupees: 0,
  onlineReservationTtlMinutes: 15,
  lowStockThreshold: 10,
  estimatedDispatchHours: 24,
  enableOnlinePayment: true,
  isStoreOpen: true,
  closureNotice:
    'We are temporarily paused for restocking. Fresh batches return shortly!',
  legalEntityName: '',
  businessAddress: '',
  gstin: '',
  fssaiLicense: '',
  grievanceOfficerName: '',
  grievanceOfficerEmail: '',
  gstEnabled: false,
  gstRatePercent: 0,
  hsnCode: '',
  pricesIncludeGst: true,
  serviceabilityMode: 'all',
  serviceablePincodesText: '',
};

const EMPTY_USER: UserProfile = {
  id: '',
  name: '',
  email: '',
  phone: '',
  role: 'customer',
  providers: [],
};

interface NavigateOptions {
  productId?: string;
  category?: ProductCategory | 'All';
  search?: string;
  sectionId?: string;
  keepCartOpen?: boolean;
  replace?: boolean;
}

export interface AuthActionResult {
  ok: boolean;
  message: string;
  redirecting?: boolean;
  isReturningUser?: boolean;
  linked?: boolean;
  needsUsernameCompletion?: boolean;
  registrationToken?: string;
}

interface StoreContextValue {
  products: Product[];
  storeSettings: StoreSettings;
  cashfreeConfigured: boolean;
  cashfreeEnvironment: 'production' | 'unconfigured';
  isOnline: boolean;
  catalogCachedAt: number | null;
  isCatalogStale: boolean;
  catalogSyncedThisSession: boolean;
  catalogRefreshing: boolean;
  refreshStoreSettings: (options?: { forceDbCheck?: boolean }) => Promise<void>;
  applyStoreSettings: (
    nextSettings: StoreSettings,
    meta?: {
      cashfreeConfigured?: boolean;
      cashfreeEnvironment?: 'production' | 'unconfigured';
    }
  ) => void;
  refreshCatalog: (options?: { forceDbCheck?: boolean }) => Promise<void>;
  setProducts: React.Dispatch<React.SetStateAction<Product[]>>;
  currentPage: PageRoute;
  selectedProductId: string;
  shopCategory: ProductCategory | 'All';
  searchQuery: string;
  setShopCategory: (category: ProductCategory | 'All') => void;
  setSearchQuery: (query: string) => void;
  navigate: (page: PageRoute, options?: NavigateOptions) => void;

  isCartDrawerOpen: boolean;
  openCartDrawer: () => void;
  closeCartDrawer: () => void;
  startLoginFromCart: () => void;

  cart: CartItem[];
  cartQuantityMap: Map<string, number>;
  itemCount: number;
  subtotal: number;
  tax: number;
  deliveryFee: number;
  handlingFee: number;
  total: number;
  addToCart: (productId: string, packSize?: PackSize, quantity?: number) => void;
  updateQuantity: (productId: string, packSize: PackSize, quantity: number) => void;
  removeFromCart: (productId: string, packSize: PackSize) => void;
  clearCart: () => void;

  authLoading: boolean;
  isAuthenticated: boolean;
  user: UserProfile;
  authMode: 'signin' | 'signup';
  setAuthMode: (mode: 'signin' | 'signup') => void;
  requestEmailOtpLogin: (payload: {
    email: string;
    username?: string;
    mode: 'signin' | 'signup';
  }) => Promise<OtpRequestResponse>;
  verifyEmailOtpLogin: (payload: {
    email: string;
    otp: string;
    username?: string;
  }) => Promise<AuthActionResult>;
  completeOtpRegistrationLogin: (payload: {
    registrationToken: string;
    username: string;
  }) => Promise<AuthActionResult>;
  signInWithGoogle: () => Promise<AuthActionResult>;
  googleRedirectError: string | null;
  clearGoogleRedirectError: () => void;
  logout: () => Promise<void>;
  logoutAll: () => Promise<{ ok: boolean; message: string }>;
  updateUserProfile: (profile: {
    name: string;
    phone: string;
  }) => Promise<AuthActionResult>;

  addresses: Address[];
  selectedAddressId: string;
  setSelectedAddressId: (id: string) => void;
  refreshAddresses: () => Promise<void>;
  addAddress: (address: Omit<Address, 'id'>) => Promise<Address>;
  updateAddress: (address: Address) => Promise<Address>;
  deleteAddress: (id: string) => Promise<void>;
  setDefaultAddress: (id: string) => Promise<void>;

  orders: Order[];
  lastPlacedOrder: Order | null;
  refreshOrders: () => Promise<void>;
  recordOrderSuccess: (order: Order) => void;
  cancelCustomerOrder: (
    orderId: string,
    reason?: string
  ) => Promise<{ ok: boolean; message: string; order?: Order }>;

  reviews: ProductReview[];
  userReviews: ProductReview[];
  eligibleReviewItems: ReviewEligibilityItem[];
  activeReviewReminder: ReviewEligibilityItem | null;
  myReviewsLoading: boolean;
  refreshMyReviews: (options?: { silent?: boolean }) => Promise<void>;
  syncProductRatingStats: (snapshot: ProductRatingSnapshot) => void;
  getProductReviewSummary: (productId: string) => ProductReviewSummary;
  getCustomerReviewForProduct: (productId: string) => ProductReview | undefined;
  submitProductReview: (
    productId: string,
    input: ReviewFormInput
  ) => Promise<{
    ok: boolean;
    message: string;
    code?:
      | 'AUTH_REQUIRED'
      | 'VALIDATION_ERROR'
      | 'NOT_PURCHASED'
      | 'ALREADY_RATED'
      | 'API_ERROR';
    review?: ProductReview;
    summary?: ProductReviewSummary;
    productRating?: ProductRatingSnapshot;
  }>;
  editProductReview: (
    reviewId: string,
    input: ReviewFormInput
  ) => Promise<{
    ok: boolean;
    message: string;
    review?: ProductReview;
    summary?: ProductReviewSummary;
    productRating?: ProductRatingSnapshot;
  }>;
  snoozeProductReviewReminder: (productId: string) => void;
  dismissReviewReminderSession: () => void;

  toastMessage: string | null;
  showToast: (message: string) => void;
}

const StoreContext = createContext<StoreContextValue | undefined>(undefined);

function readCartStorage(): CartItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.cart);
    if (!raw) return [];
    return sanitizeStoredCartItems(JSON.parse(raw));
  } catch {
    return [];
  }
}

const GOOGLE_REDIRECT_PENDING_KEY = 'barely_junk_google_redirect_pending';
const GOOGLE_REDIRECT_TARGET_KEY = 'barely_junk_google_redirect_target';

interface FirebaseAuthRuntime {
  auth: Awaited<typeof import('../lib/firebase')>['auth'];
  googleAuthProvider: Awaited<typeof import('../lib/firebase')>['googleAuthProvider'];
  onAuthStateChanged: typeof import('firebase/auth').onAuthStateChanged;
  signInWithPopup: typeof import('firebase/auth').signInWithPopup;
  signInWithRedirect: typeof import('firebase/auth').signInWithRedirect;
  getRedirectResult: typeof import('firebase/auth').getRedirectResult;
  signOut: typeof import('firebase/auth').signOut;
}

let cachedFirebaseAuthRuntime: FirebaseAuthRuntime | null = null;
let firebaseAuthRuntimePromise: Promise<FirebaseAuthRuntime> | null = null;

function loadFirebaseAuthRuntime(): Promise<FirebaseAuthRuntime> {
  if (cachedFirebaseAuthRuntime) {
    return Promise.resolve(cachedFirebaseAuthRuntime);
  }
  if (!firebaseAuthRuntimePromise) {
    firebaseAuthRuntimePromise = Promise.all([
      import('../lib/firebase'),
      import('firebase/auth'),
    ])
      .then(([firebaseModule, authModule]) => {
        const runtime: FirebaseAuthRuntime = {
          auth: firebaseModule.auth,
          googleAuthProvider: firebaseModule.googleAuthProvider,
          onAuthStateChanged: authModule.onAuthStateChanged,
          signInWithPopup: authModule.signInWithPopup,
          signInWithRedirect: authModule.signInWithRedirect,
          getRedirectResult: authModule.getRedirectResult,
          signOut: authModule.signOut,
        };
        cachedFirebaseAuthRuntime = runtime;
        return runtime;
      })
      .catch((err) => {
        firebaseAuthRuntimePromise = null;
        throw err;
      });
  }
  return firebaseAuthRuntimePromise;
}

export const StoreProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const initialPublicSnapshot = useMemo(
    () => (typeof window !== 'undefined' ? readPublicCatalogCache() : null),
    []
  );

  const initialProducts =
    initialPublicSnapshot && initialPublicSnapshot.products.length > 0
      ? initialPublicSnapshot.products
      : PRODUCTS;

  const initialRoute = useMemo(() => {
    if (typeof window === 'undefined') {
      return { page: 'home' as PageRoute };
    }
    return parseLocationToRouteState(
      window.location.pathname,
      window.location.search,
      initialProducts
    );
  }, [initialProducts]);

  const [products, setProducts] = useState<Product[]>(initialProducts);
  const [storeSettings, setStoreSettings] = useState<StoreSettings>(
    initialPublicSnapshot?.storeSettings ?? DEFAULT_CLIENT_STORE_SETTINGS
  );
  const [cashfreeConfigured, setCashfreeConfigured] = useState<boolean>(
    initialPublicSnapshot?.cashfreeConfigured ?? false
  );
  const [cashfreeEnvironment, setCashfreeEnvironment] = useState<'production' | 'unconfigured'>(
    initialPublicSnapshot?.cashfreeConfigured ? 'production' : 'unconfigured'
  );
  const [isOnline, setIsOnline] = useState<boolean>(() => isBrowserOnline());
  const [catalogCachedAt, setCatalogCachedAt] = useState<number | null>(
    initialPublicSnapshot?.updatedAt ?? null
  );
  const [catalogSyncedThisSession, setCatalogSyncedThisSession] = useState<boolean>(false);
  const [catalogRefreshing, setCatalogRefreshing] = useState<boolean>(false);
  const [currentPage, setCurrentPage] = useState<PageRoute>(initialRoute.page);
  const [selectedProductId, setSelectedProductId] = useState<string>(
    initialRoute.productId ?? 'makhana-sour-cream-onion'
  );
  const [shopCategory, setShopCategory] = useState<ProductCategory | 'All'>(
    initialRoute.category ?? 'All'
  );
  const [searchQuery, setSearchQuery] = useState<string>(initialRoute.search ?? '');

  const [isCartDrawerOpen, setIsCartDrawerOpen] = useState(false);
  const [postAuthRedirect, setPostAuthRedirect] = useState<PageRoute | null>(null);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');

  const [cart, setCart] = useState<CartItem[]>(() => readCartStorage());

  const [authLoading, setAuthLoading] = useState<boolean>(true);
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [user, setUser] = useState<UserProfile>(EMPTY_USER);
  const [addresses, setAddresses] = useState<Address[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string>('');
  const [orders, setOrders] = useState<Order[]>([]);
  const [lastPlacedOrder, setLastPlacedOrder] = useState<Order | null>(null);
  const [userReviews, setUserReviews] = useState<ProductReview[]>([]);
  const [serverEligibleItems, setServerEligibleItems] = useState<ReviewEligibilityItem[] | null>(
    null
  );
  const [myReviewsLoading, setMyReviewsLoading] = useState<boolean>(false);
  const [snoozedUntilByProduct, setSnoozedUntilByProduct] = useState<Record<string, number>>({});
  const [reminderDismissedThisSession, setReminderDismissedThisSession] = useState(false);
  const [googleRedirectError, setGoogleRedirectError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const productsRef = useRef<Product[]>(PRODUCTS);
  productsRef.current = products;
  const cartRef = useRef<CartItem[]>(cart);
  cartRef.current = cart;
  const guestTouchedCartRef = useRef(false);
  const serverCartReadyRef = useRef(false);
  const activeSessionUserIdRef = useRef('');
  const inFlightOrdersRefreshRef = useRef<Promise<void> | null>(null);
  const inFlightMyReviewsRefreshRef = useRef<Promise<{
    reviews: ProductReview[];
    eligibleItems: ReviewEligibilityItem[];
  } | null> | null>(null);
  const lastCustomerSyncAtRef = useRef<number>(0);
  const lastSettingsSyncAtRef = useRef<number>(0);
  const storeSettingsRef = useRef<StoreSettings>(storeSettings);
  storeSettingsRef.current = storeSettings;
  const currentPageRef = useRef<PageRoute>(currentPage);
  currentPageRef.current = currentPage;
  const adminPanelPathRef = useRef<string | undefined>(undefined);
  adminPanelPathRef.current =
    isAuthenticated && user.role === 'admin' ? user.adminPanelPath : undefined;
  const pendingPopOverridesRef = useRef<{
    category?: ProductCategory | 'All';
    search?: string;
    sectionId?: string;
    keepCartOpen?: boolean;
  } | null>(null);
  const navigateRef = useRef<(page: PageRoute, options?: NavigateOptions) => void>(() => {});

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
  }, []);

  const clearGoogleRedirectError = useCallback(() => {
    setGoogleRedirectError(null);
  }, []);

  const applyStoreSettings = useCallback(
    (
      nextSettings: StoreSettings,
      meta?: {
        cashfreeConfigured?: boolean;
        cashfreeEnvironment?: 'production' | 'unconfigured';
      }
    ) => {
      if (!isIncomingStoreSettingsNewer(storeSettingsRef.current, nextSettings)) {
        return;
      }
      storeSettingsRef.current = nextSettings;
      setStoreSettings(nextSettings);

      if (typeof meta?.cashfreeConfigured === 'boolean') {
        setCashfreeConfigured(meta.cashfreeConfigured);
      }
      if (meta?.cashfreeEnvironment) {
        setCashfreeEnvironment(meta.cashfreeEnvironment);
      } else if (typeof meta?.cashfreeConfigured === 'boolean') {
        setCashfreeEnvironment(meta.cashfreeConfigured ? 'production' : 'unconfigured');
      }

      const saved = writePublicCatalogCache({
        storeSettings: nextSettings,
        cashfreeConfigured: meta?.cashfreeConfigured,
      });
      if (saved) {
        setCatalogCachedAt(saved.updatedAt);
      }
    },
    []
  );

  const refreshStoreSettings = useCallback(
    async (options?: { forceDbCheck?: boolean }) => {
      if (!isBrowserOnline()) return;
      try {
        if (!(await checkBackendDatabaseReady({ force: options?.forceDbCheck }))) {
          return;
        }
        const res = await apiRequest<{
          settings: StoreSettings;
          cashfreeConfigured?: boolean;
          cashfreeEnvironment?: 'production' | 'unconfigured';
        }>('/api/store/settings', {
          method: 'GET',
          skipAuthHeader: true,
          cache: 'no-store',
        });
        lastSettingsSyncAtRef.current = Date.now();
        if (res.settings) {
          applyStoreSettings(res.settings, {
            cashfreeConfigured: res.cashfreeConfigured,
            cashfreeEnvironment: res.cashfreeEnvironment,
          });
        }
      } catch {
        // Keep safe/cached defaults if public settings endpoint is transiently unreachable
      }
    },
    [applyStoreSettings]
  );

  const refreshCatalog = useCallback(
    async (options?: { forceDbCheck?: boolean }) => {
      if (!isBrowserOnline()) return;
      setCatalogRefreshing(true);
      try {
        if (!(await checkBackendDatabaseReady({ force: options?.forceDbCheck }))) {
          return;
        }
        const res = await apiRequest<{ products: Product[] }>('/api/products', {
          method: 'GET',
          skipAuthHeader: true,
          cache: options?.forceDbCheck ? 'no-store' : undefined,
        });
        if (Array.isArray(res.products)) {
          const hydrated = res.products.map(hydrateBackendProduct);
          setProducts(hydrated);
          setCatalogSyncedThisSession(true);
          const saved = writePublicCatalogCache({ products: hydrated });
          if (saved) {
            setCatalogCachedAt(saved.updatedAt);
          }
          if (
            typeof window !== 'undefined' &&
            window.location.pathname.startsWith('/product/')
          ) {
            const parsed = parseLocationToRouteState(
              window.location.pathname,
              window.location.search,
              hydrated
            );
            if (parsed.page === 'product' && parsed.productId) {
              setSelectedProductId(parsed.productId);
            }
          }
        }
      } catch {
        // Keep local/cached catalog if request fails transiently
      } finally {
        setCatalogRefreshing(false);
      }
    },
    []
  );

  const refreshAddresses = useCallback(async () => {
    try {
      const res = await apiRequest<{ addresses: Address[] }>('/api/addresses', {
        method: 'GET',
      });
      const list = Array.isArray(res.addresses) ? res.addresses : [];
      setAddresses(list);
      setSelectedAddressId((prev) => {
        if (prev && list.some((a) => a.id === prev)) return prev;
        return (list.find((a) => a.isDefault) ?? list[0])?.id ?? '';
      });
    } catch {
      // Ignore transient errors
    }
  }, []);

  const refreshOrders = useCallback(async () => {
    if (inFlightOrdersRefreshRef.current) {
      return inFlightOrdersRefreshRef.current;
    }
    const task = (async () => {
      try {
        const res = await apiRequest<{ orders: Order[] }>('/api/orders', {
          method: 'GET',
          cache: 'no-store',
        });
        const list = Array.isArray(res.orders)
          ? res.orders.map((o) => hydrateBackendOrderImages(normalizeStoredOrder(o)))
          : [];
        setOrders(list);
      } catch {
        // Ignore transient errors
      } finally {
        inFlightOrdersRefreshRef.current = null;
      }
    })();
    inFlightOrdersRefreshRef.current = task;
    return task;
  }, []);

  const fetchAndSyncMyReviews = useCallback(
    async (options?: { silent?: boolean }): Promise<{
      reviews: ProductReview[];
      eligibleItems: ReviewEligibilityItem[];
    } | null> => {
      if (inFlightMyReviewsRefreshRef.current) {
        return inFlightMyReviewsRefreshRef.current;
      }
      if (!options?.silent) {
        setMyReviewsLoading(true);
      }
      const task = (async () => {
        try {
          const res = await apiRequest<{
            reviews: ProductReview[];
            eligibleItems: ReviewEligibilityItem[];
            snoozedUntilByProduct?: Record<string, number>;
          }>('/api/reviews/my', { method: 'GET', cache: 'no-store' });

          const reviews = Array.isArray(res.reviews) ? res.reviews : [];
          const eligibleItems = Array.isArray(res.eligibleItems)
            ? res.eligibleItems.map((item) => ({
                ...item,
                productImage:
                  productsRef.current.find((p) => p.id === item.productId)?.image ||
                  item.productImage,
              }))
            : [];

          setUserReviews(reviews);
          setServerEligibleItems(eligibleItems);
          if (res.snoozedUntilByProduct) {
            setSnoozedUntilByProduct(res.snoozedUntilByProduct);
          }
          lastCustomerSyncAtRef.current = Date.now();
          return { reviews, eligibleItems };
        } catch {
          return null;
        } finally {
          inFlightMyReviewsRefreshRef.current = null;
          setMyReviewsLoading(false);
        }
      })();
      inFlightMyReviewsRefreshRef.current = task;
      return task;
    },
    []
  );

  const refreshMyReviews = useCallback(
    async (options?: { silent?: boolean }) => {
      await fetchAndSyncMyReviews(options);
    },
    [fetchAndSyncMyReviews]
  );

  const syncProductRatingStats = useCallback((snapshot: ProductRatingSnapshot) => {
    if (!snapshot?.productId) return;
    setProducts((prev) => {
      const next = prev.map((item) =>
        item.id === snapshot.productId
          ? {
              ...item,
              averageRating: snapshot.averageRating,
              reviewCount: snapshot.reviewCount,
            }
          : item
      );
      const saved = writePublicCatalogCache({ products: next });
      if (saved) {
        setCatalogCachedAt(saved.updatedAt);
      }
      return next;
    });
  }, []);

  const hydrateServerCart = useCallback(async (mergeGuestCart: boolean) => {
    try {
      const localItems = sanitizeStoredCartItems(cartRef.current);
      if (mergeGuestCart && (guestTouchedCartRef.current || localItems.length > 0)) {
        const merged = await apiRequest<{ items: CartItem[] }>('/api/cart/merge', {
          method: 'POST',
          body: { items: localItems },
        });
        if (Array.isArray(merged.items)) {
          setCart(merged.items);
        }
      } else {
        const remote = await apiRequest<{ items: CartItem[] }>('/api/cart', {
          method: 'GET',
        });
        if (Array.isArray(remote.items)) {
          setCart(remote.items);
        }
      }
      guestTouchedCartRef.current = false;
      serverCartReadyRef.current = true;
    } catch {
      // Keep local cart intact if cart endpoint fails transiently
    }
  }, []);

  const hydrateAuthenticatedUserData = useCallback(
    async (options?: { mergeGuestCart?: boolean }) => {
      await Promise.all([
        refreshAddresses(),
        refreshOrders(),
        refreshMyReviews(),
        hydrateServerCart(Boolean(options?.mergeGuestCart)),
      ]);
    },
    [hydrateServerCart, refreshAddresses, refreshMyReviews, refreshOrders]
  );

  useEffect(() => {
    registerAuthTokenProvider(async () => {
      if (!firebaseAuthRuntimePromise) return null;
      try {
        const { auth } = await firebaseAuthRuntimePromise;
        if (!auth.currentUser) return null;
        return auth.currentUser.getIdToken();
      } catch {
        return null;
      }
    });
    return () => registerAuthTokenProvider(null);
  }, []);

  useEffect(() => {
    void refreshCatalog();
    void refreshStoreSettings();
  }, [refreshCatalog, refreshStoreSettings]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleOnline = () => {
      setIsOnline(true);
      resetBackendDatabaseReadyCache();
      void refreshCatalog({ forceDbCheck: true });
      void refreshStoreSettings({ forceDbCheck: true });
    };

    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const handleVisibilityOrFocusSettings = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      if (Date.now() - lastSettingsSyncAtRef.current < 5_000) {
        return;
      }
      void refreshStoreSettings({ forceDbCheck: true });
    };

    window.addEventListener('focus', handleVisibilityOrFocusSettings);
    document.addEventListener('visibilitychange', handleVisibilityOrFocusSettings);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleVisibilityOrFocusSettings);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocusSettings);
    };
  }, [refreshCatalog, refreshStoreSettings]);

  useEffect(() => {
    if (!isOnline) return;
    if (Date.now() - lastSettingsSyncAtRef.current < 5_000) return;
    void refreshStoreSettings();
  }, [currentPage, isOnline, refreshStoreSettings]);

  useEffect(() => {
    let active = true;
    let initialDone = false;
    let unsubscribeFirebase: (() => void) | null = null;

    const attachFirebaseAuthListener = () => {
      if (!active || !isBrowserOnline()) return;
      void loadFirebaseAuthRuntime()
        .then(({ auth, onAuthStateChanged }) => {
          if (!active) return;
          unsubscribeFirebase = onAuthStateChanged(auth, async (firebaseUser) => {
            if (!active || !firebaseUser || !initialDone || !isBrowserOnline()) return;
            try {
              if (!(await checkBackendDatabaseReady())) return;
              const session = await fetchCurrentSession();
              if (!active) return;
              if (session.authenticated && session.user) {
                const sessionUserId = session.user.id ?? '';
                if (sessionUserId && activeSessionUserIdRef.current === sessionUserId) {
                  return;
                }
                activeSessionUserIdRef.current = sessionUserId;
                setIsAuthenticated(true);
                setUser(session.user);
                await hydrateAuthenticatedUserData({ mergeGuestCart: false });
              }
            } catch {
              // Session restoration handled safely
            }
          });
        })
        .catch(() => {
          // Ignore lazy Firebase runtime initialization errors when offline
        });
    };

    const scheduleDeferredFirebaseListener = () => {
      if (!active) return;
      const w = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (typeof w.requestIdleCallback === 'function') {
        const idleId = w.requestIdleCallback(() => attachFirebaseAuthListener(), {
          timeout: 2500,
        });
        cancelDeferredListener = () => w.cancelIdleCallback?.(idleId);
      } else {
        const timerId = window.setTimeout(attachFirebaseAuthListener, 1500);
        cancelDeferredListener = () => window.clearTimeout(timerId);
      }
    };

    let cancelDeferredListener: (() => void) | null = null;

    const bootstrapAuth = async () => {
      let hasPendingGoogleRedirect: boolean;
      let redirectTarget: PageRoute = 'home';
      try {
        hasPendingGoogleRedirect =
          typeof window !== 'undefined' &&
          sessionStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY) === '1';
        const storedTarget =
          typeof window !== 'undefined'
            ? sessionStorage.getItem(GOOGLE_REDIRECT_TARGET_KEY)
            : null;
        if (storedTarget === 'checkout') {
          redirectTarget = 'checkout';
        }
        if (hasPendingGoogleRedirect) {
          sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
          sessionStorage.removeItem(GOOGLE_REDIRECT_TARGET_KEY);
        }
      } catch {
        hasPendingGoogleRedirect = false;
      }

      try {
        if (!isBrowserOnline() || !(await checkBackendDatabaseReady())) {
          if (!active) return;
          activeSessionUserIdRef.current = '';
          serverCartReadyRef.current = false;
          setIsAuthenticated(false);
          setUser(EMPTY_USER);
          return;
        }

        if (hasPendingGoogleRedirect) {
          try {
            const { auth, getRedirectResult } = await loadFirebaseAuthRuntime();
            const redirectCredential = await getRedirectResult(auth);
            if (!active) return;
            if (redirectCredential?.user) {
              const idToken = await redirectCredential.user.getIdToken(true);
              const res = await authenticateGoogleToken(idToken);
              if (!active) return;
              if (res && res.ok && res.user && res.user.id) {
                activeSessionUserIdRef.current = res.user.id;
                setIsAuthenticated(true);
                setReminderDismissedThisSession(false);
                setUser(res.user);
                await hydrateAuthenticatedUserData({ mergeGuestCart: true });
                if (!active) return;
                showToast(
                  res.message || `Signed in with Google as ${res.user.name}`
                );
                setPostAuthRedirect(null);
                navigateRef.current(redirectTarget);
                return;
              }
              setGoogleRedirectError(
                res?.message || 'Google Sign-In returned an invalid session.'
              );
            }
          } catch (redirectErr) {
            if (!active) return;
            setGoogleRedirectError(
              formatFirebaseAuthError(
                redirectErr,
                'Google Sign-In could not be completed. Please try again.'
              )
            );
          }
        }

        const session = await fetchCurrentSession();
        if (!active) return;
        if (session.authenticated && session.user) {
          activeSessionUserIdRef.current = session.user.id ?? '';
          setIsAuthenticated(true);
          setUser(session.user);
          await hydrateAuthenticatedUserData({ mergeGuestCart: false });
        } else {
          activeSessionUserIdRef.current = '';
          serverCartReadyRef.current = false;
          setIsAuthenticated(false);
          setUser(EMPTY_USER);
        }
      } catch {
        if (!active) return;
        activeSessionUserIdRef.current = '';
        serverCartReadyRef.current = false;
        setIsAuthenticated(false);
        setUser(EMPTY_USER);
      } finally {
        initialDone = true;
        if (active) {
          setAuthLoading(false);
          // Defer heavy Firebase runtime until browser is idle after banner/product images load
          scheduleDeferredFirebaseListener();
        }
      }
    };

    void bootstrapAuth();

    return () => {
      active = false;
      if (cancelDeferredListener) {
        cancelDeferredListener();
      }
      if (unsubscribeFirebase) {
        unsubscribeFirebase();
      }
    };
  }, [hydrateAuthenticatedUserData, showToast]);

  // Sync secret admin route once server session confirms verified admin status;
  // immediately exit admin route if user signs out or lacks a verified admin path.
  useEffect(() => {
    if (typeof window === 'undefined' || authLoading) return;
    if (isAuthenticated && user.role === 'admin' && user.adminPanelPath) {
      const parsed = parseLocationToRouteState(
        window.location.pathname,
        window.location.search,
        productsRef.current,
        { adminPath: user.adminPanelPath }
      );
      if (parsed.page === 'admin' && currentPageRef.current !== 'admin') {
        setCurrentPage('admin');
      }
      return;
    }

    if (currentPageRef.current === 'admin') {
      setCurrentPage('home');
      window.history.replaceState(null, '', '/');
    }
  }, [authLoading, isAuthenticated, user.adminPanelPath, user.role]);

  useEffect(() => {
    // Preload Firebase Auth runtime as soon as user opens /auth so clicking
    // "Continue with Google" invokes signInWithPopup synchronously in the click turn.
    if (currentPage === 'auth' && isOnline) {
      void loadFirebaseAuthRuntime().catch(() => {
        // Retry cleanly on explicit button click if preload fails transiently
      });
    }
  }, [currentPage, isOnline]);

  useEffect(() => {
    if (typeof window === 'undefined' || !isAuthenticated || !isOnline) return;
    const isOrderOrRatingRoute =
      currentPage === 'product' || currentPage === 'orders' || currentPage === 'reviews';
    if (!isOrderOrRatingRoute) return;

    const syncIfNeeded = (force = false) => {
      if (!force && Date.now() - lastCustomerSyncAtRef.current < 5_000) return;
      void Promise.all([
        refreshOrders(),
        fetchAndSyncMyReviews({ silent: serverEligibleItems !== null }),
      ]);
    };

    syncIfNeeded(serverEligibleItems === null);

    const handleVisibilityOrFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      syncIfNeeded(false);
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    return () => {
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [
    currentPage,
    fetchAndSyncMyReviews,
    isAuthenticated,
    isOnline,
    refreshOrders,
    serverEligibleItems,
  ]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.cart, JSON.stringify(cart));
  }, [cart]);

  useEffect(() => {
    if (addresses.length === 0) {
      if (selectedAddressId !== '') setSelectedAddressId('');
      return;
    }
    if (!addresses.some((a) => a.id === selectedAddressId)) {
      const preferred = addresses.find((a) => a.isDefault) ?? addresses[0];
      setSelectedAddressId(preferred.id);
    }
  }, [addresses, selectedAddressId]);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const productMap = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const findProductById = useCallback(
    (id: string): Product => productMap.get(id) ?? getProductById(id),
    [productMap]
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;

    try {
      if ('scrollRestoration' in window.history) {
        window.history.scrollRestoration = 'manual';
      }
    } catch {
      // Ignore if browser blocks scrollRestoration assignment
    }

    if ((window.history.state as { bjManaged?: unknown } | null)?.bjManaged !== true) {
      const initialManaged = readManagedHistoryState(
        window.history.state,
        currentPageRef.current
      );
      window.history.replaceState(
        buildManagedHistoryState(window.history.state, initialManaged.bjTrail),
        '',
        `${window.location.pathname}${window.location.search}${window.location.hash}`
      );
    }

    const handlePopState = (event: PopStateEvent) => {
      const overrides = pendingPopOverridesRef.current;
      pendingPopOverridesRef.current = null;

      if (!overrides?.keepCartOpen) {
        setIsCartDrawerOpen(false);
      }

      const parsed = parseLocationToRouteState(
        window.location.pathname,
        window.location.search,
        productsRef.current,
        { adminPath: adminPanelPathRef.current }
      );
      setCurrentPage(parsed.page);
      if (parsed.productId) setSelectedProductId(parsed.productId);

      const resolvedCategory =
        overrides?.category !== undefined ? overrides.category : parsed.category;
      const resolvedSearch =
        overrides?.search !== undefined ? overrides.search : parsed.search;

      if (resolvedCategory !== undefined) setShopCategory(resolvedCategory);
      if (resolvedSearch !== undefined) setSearchQuery(resolvedSearch);

      if (overrides?.sectionId) {
        window.setTimeout(() => {
          const el = document.getElementById(overrides.sectionId!);
          if (el) {
            el.scrollIntoView({ behavior: 'smooth' });
          } else {
            window.scrollTo(0, 0);
          }
        }, 60);
        return;
      }

      const hasCategoryOrSearchOverride =
        overrides?.category !== undefined || overrides?.search !== undefined;
      const managedState = readManagedHistoryState(event.state, parsed.page);
      const savedScrollY = managedState.bjScrollY;
      if (
        !hasCategoryOrSearchOverride &&
        (parsed.page === 'home' || parsed.page === 'shop') &&
        typeof savedScrollY === 'number' &&
        savedScrollY > 0
      ) {
        window.requestAnimationFrame(() => {
          window.scrollTo({ top: savedScrollY });
        });
      } else {
        window.scrollTo({ top: 0 });
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || currentPage !== 'shop') return;
    const desiredPath = buildRoutePath('shop', {
      products: productsRef.current,
      category: shopCategory,
      search: searchQuery,
    });
    const currentPath = `${window.location.pathname}${window.location.search}`;
    if (desiredPath !== currentPath) {
      const currentManaged = readManagedHistoryState(window.history.state, 'shop');
      window.history.replaceState(
        buildManagedHistoryState(
          window.history.state,
          currentManaged.bjTrail,
          currentManaged.bjScrollY
        ),
        '',
        desiredPath
      );
    }
  }, [currentPage, searchQuery, shopCategory]);

  const navigate = useCallback((page: PageRoute, options?: NavigateOptions) => {
    if (page === 'admin' && !adminPanelPathRef.current) {
      return;
    }
    const nextProductId = options?.productId ?? selectedProductId;
    const nextCategory = options?.category !== undefined ? options.category : shopCategory;
    const nextSearch = options?.search !== undefined ? options.search : searchQuery;

    if (typeof window !== 'undefined') {
      const nextPath = buildRoutePath(page, {
        products: productsRef.current,
        productId: nextProductId,
        category: nextCategory,
        search: nextSearch,
        adminPath: adminPanelPathRef.current,
      });
      const currentPath = `${window.location.pathname}${window.location.search}`;
      const plan = planHistoryTransition({
        currentPage: currentPageRef.current,
        targetPage: page,
        currentPath,
        nextPath,
        currentState: window.history.state,
        forceReplace: options?.replace,
      });

      if (plan.action === 'go' && typeof plan.delta === 'number' && plan.delta < 0) {
        pendingPopOverridesRef.current = {
          category: options?.category,
          search: options?.search,
          sectionId: options?.sectionId,
          keepCartOpen: options?.keepCartOpen,
        };
        window.history.go(plan.delta);
        return;
      }

      pendingPopOverridesRef.current = null;

      if (plan.action === 'push') {
        const activePage = currentPageRef.current;
        if ((activePage === 'home' || activePage === 'shop') && window.scrollY > 0) {
          const currentManaged = readManagedHistoryState(window.history.state, activePage);
          window.history.replaceState(
            buildManagedHistoryState(window.history.state, currentManaged.bjTrail, window.scrollY),
            '',
            currentPath
          );
        }
        window.history.pushState(buildManagedHistoryState(null, plan.nextTrail), '', nextPath);
      } else if (plan.action === 'replace') {
        window.history.replaceState(
          buildManagedHistoryState(window.history.state, plan.nextTrail),
          '',
          nextPath
        );
      }
    }

    if (!options?.keepCartOpen) {
      setIsCartDrawerOpen(false);
    }
    if (options?.productId) {
      setSelectedProductId(options.productId);
    }
    if (options?.category !== undefined) {
      setShopCategory(options.category);
    }
    if (options?.search !== undefined) {
      setSearchQuery(options.search);
    }
    setCurrentPage(page);

    if (options?.sectionId) {
      window.setTimeout(() => {
        const el = document.getElementById(options.sectionId!);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth' });
        } else {
          window.scrollTo(0, 0);
        }
      }, 60);
    } else {
      window.scrollTo(0, 0);
    }
  }, [searchQuery, selectedProductId, shopCategory]);
  navigateRef.current = navigate;

  const openCartDrawer = useCallback(() => {
    if (currentPage === 'home') {
      navigate('shop', { category: 'All', search: '', keepCartOpen: true });
    }
    setIsCartDrawerOpen(true);
  }, [currentPage, navigate]);
  const closeCartDrawer = useCallback(() => setIsCartDrawerOpen(false), []);

  const startLoginFromCart = useCallback(() => {
    setIsCartDrawerOpen(false);
    setPostAuthRedirect('checkout');
    setAuthMode('signin');
    setCurrentPage('auth');
    if (typeof window !== 'undefined' && window.location.pathname !== '/auth') {
      const currentManaged = readManagedHistoryState(
        window.history.state,
        currentPageRef.current
      );
      window.history.pushState(
        buildManagedHistoryState(null, [...currentManaged.bjTrail, 'auth']),
        '',
        '/auth'
      );
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const persistAuthenticatedCart = useCallback(
    (nextCart: CartItem[]) => {
      if (!isAuthenticated || !serverCartReadyRef.current) return;
      if (nextCart.length === 0) {
        void apiRequest('/api/cart', { method: 'DELETE' }).catch(() => {});
      } else {
        void apiRequest('/api/cart', {
          method: 'PUT',
          body: { items: nextCart },
        }).catch(() => {});
      }
    },
    [isAuthenticated]
  );

  const addToCart = useCallback(
    (productId: string, packSize?: PackSize, quantity = 1) => {
      const product = findProductById(productId);
      const size = packSize ?? product.defaultSize;
      if (!isProductInStock(product) || !isVariantInStock(product, size)) {
        showToast(`${product.shortName} (${size}) is currently out of stock`);
        return;
      }
      const maxQty = getVariantMaxOrderableQty(product, size);
      if (maxQty <= 0) {
        showToast(`${product.shortName} (${size}) is currently out of stock`);
        return;
      }
      const safeAddQty = Math.min(maxQty, Math.max(1, Math.round(quantity)));
      guestTouchedCartRef.current = true;
      setCart((prev) => {
        const existing = prev.find(
          (item) => item.productId === productId && item.packSize === size
        );
        const targetQty = existing
          ? Math.min(maxQty, existing.quantity + safeAddQty)
          : safeAddQty;
        const nextCart = existing
          ? prev.map((item) =>
              item.productId === productId && item.packSize === size
                ? { ...item, quantity: targetQty }
                : item
            )
          : [...prev, { productId, packSize: size, quantity: targetQty }];
        persistAuthenticatedCart(nextCart);
        return nextCart;
      });
      void trackStoreEvent('add_to_cart', { path: window.location.pathname || '/' });
      showToast(`Added ${product.shortName} (${size}) to cart`);
    },
    [findProductById, persistAuthenticatedCart, showToast]
  );

  const removeFromCart = useCallback(
    (productId: string, packSize: PackSize) => {
      guestTouchedCartRef.current = true;
      setCart((prev) => {
        const nextCart = prev.filter(
          (item) => !(item.productId === productId && item.packSize === packSize)
        );
        persistAuthenticatedCart(nextCart);
        return nextCart;
      });
    },
    [persistAuthenticatedCart]
  );

  const updateQuantity = useCallback(
    (productId: string, packSize: PackSize, quantity: number) => {
      if (quantity <= 0) {
        removeFromCart(productId, packSize);
        return;
      }
      const product = findProductById(productId);
      const maxQty = Math.max(1, getVariantMaxOrderableQty(product, packSize));
      const clampedQty = Math.min(maxQty, Math.max(1, Math.round(quantity)));
      if (quantity > maxQty) {
        showToast(
          maxQty < 25
            ? `Only ${maxQty} packs of ${product.shortName} (${packSize}) available`
            : 'Maximum 25 packs per variant allowed in an order'
        );
      }
      guestTouchedCartRef.current = true;
      setCart((prev) => {
        const nextCart = prev.map((item) =>
          item.productId === productId && item.packSize === packSize
            ? { ...item, quantity: clampedQty }
            : item
        );
        persistAuthenticatedCart(nextCart);
        return nextCart;
      });
    },
    [findProductById, persistAuthenticatedCart, removeFromCart, showToast]
  );

  const clearCart = useCallback(() => {
    guestTouchedCartRef.current = true;
    setCart([]);
    persistAuthenticatedCart([]);
  }, [persistAuthenticatedCart]);

  const subtotal = useMemo(() => {
    return cart.reduce((sum, item) => {
      const product = findProductById(item.productId);
      const unitPrice = getPackPricing(product, item.packSize)?.price ?? 0;
      return sum + unitPrice * item.quantity;
    }, 0);
  }, [cart, findProductById]);

  const itemCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart]
  );

  const cartQuantityMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of cart) {
      map.set(`${item.productId}::${item.packSize}`, item.quantity);
    }
    return map;
  }, [cart]);

  const pricingSummary = useMemo(
    () => computeClientCartPricing(subtotal, cart.length > 0, storeSettings),
    [cart.length, storeSettings, subtotal]
  );

  const tax = pricingSummary.tax;
  const deliveryFee = pricingSummary.deliveryFee;
  const handlingFee = pricingSummary.handlingFee;
  const total = pricingSummary.total;

  const applyAuthenticatedSession = useCallback(
    async (nextUser: UserProfile, toastText: string) => {
      activeSessionUserIdRef.current = nextUser.id ?? '';
      setIsAuthenticated(true);
      setReminderDismissedThisSession(false);
      setUser(nextUser);
      await hydrateAuthenticatedUserData({ mergeGuestCart: true });
      showToast(toastText);
      const target = postAuthRedirect ?? 'home';
      setPostAuthRedirect(null);
      navigate(target);
    },
    [hydrateAuthenticatedUserData, navigate, postAuthRedirect, showToast]
  );

  const requestEmailOtpLogin = useCallback(
    async (payload: {
      email: string;
      username?: string;
      mode: 'signin' | 'signup';
    }) => {
      await assertBackendReadyForAuth({ requireOtpDelivery: true });
      return requestEmailOtp(payload);
    },
    []
  );

  const verifyEmailOtpLogin = useCallback(
    async (payload: {
      email: string;
      otp: string;
      username?: string;
    }): Promise<AuthActionResult> => {
      try {
        await assertBackendReadyForAuth();
        const res = await verifyEmailOtp(payload);
        if (!res) {
          return {
            ok: false,
            message: 'Unable to verify OTP code. Please try again.',
          };
        }
        if ('needsUsernameCompletion' in res && res.needsUsernameCompletion) {
          return {
            ok: false,
            needsUsernameCompletion: true,
            registrationToken: res.registrationToken,
            message: res.message,
          };
        }
        if (!res.ok || !res.user || !res.user.id) {
          return {
            ok: false,
            message:
              res?.message || 'Unable to verify OTP code. Please try again.',
          };
        }
        await applyAuthenticatedSession(
          res.user,
          res.message || `Signed in as ${res.user.name}`
        );
        return {
          ok: true,
          isReturningUser: res.isReturningUser,
          message: res.message || 'Signed in successfully.',
        };
      } catch (err) {
        return {
          ok: false,
          message:
            err instanceof Error ? err.message : 'Unable to verify OTP code.',
        };
      }
    },
    [applyAuthenticatedSession]
  );

  const completeOtpRegistrationLogin = useCallback(
    async (payload: {
      registrationToken: string;
      username: string;
    }): Promise<AuthActionResult> => {
      try {
        await assertBackendReadyForAuth();
        const res = await completeOtpRegistration(payload);
        if (!res || !res.ok || !res.user || !res.user.id) {
          return {
            ok: false,
            message:
              res?.message || 'Unable to complete registration. Please try again.',
          };
        }
        await applyAuthenticatedSession(
          res.user,
          res.message || `Welcome, ${res.user.name}`
        );
        return {
          ok: true,
          isReturningUser: res.isReturningUser,
          message: res.message || 'Account created successfully.',
        };
      } catch (err) {
        return {
          ok: false,
          message:
            err instanceof Error
              ? err.message
              : 'Unable to complete account registration.',
        };
      }
    },
    [applyAuthenticatedSession]
  );

  const signInWithGoogle = useCallback(async (): Promise<AuthActionResult> => {
    if (!isBrowserOnline()) {
      return {
        ok: false,
        message: 'Internet connection is required to sign in with Google.',
      };
    }

    setGoogleRedirectError(null);

    // Start backend health check in parallel so Chrome's transient user-activation
    // gesture does NOT expire waiting on GET /api/status before opening the popup.
    const backendReadyPromise = assertBackendReadyForAuth();
    backendReadyPromise.catch(() => {
      // Prevent unhandled promise rejection if user closes popup before check finishes
    });

    try {
      const runtime =
        cachedFirebaseAuthRuntime ?? (await loadFirebaseAuthRuntime());

      let credential;
      try {
        credential = await runtime.signInWithPopup(
          runtime.auth,
          runtime.googleAuthProvider
        );
      } catch (popupErr) {
        const popupCode =
          popupErr &&
          typeof popupErr === 'object' &&
          'code' in popupErr &&
          typeof (popupErr as { code?: unknown }).code === 'string'
            ? (popupErr as { code: string }).code
            : '';

        let isTopLevelWindow = false;
        try {
          isTopLevelWindow =
            typeof window !== 'undefined' && window.self === window.top;
        } catch {
          isTopLevelWindow = false;
        }

        // In normal browser tabs, seamlessly fall back to full-page Google redirect
        // if browser settings still block popups.
        if (popupCode === 'auth/popup-blocked' && isTopLevelWindow) {
          await backendReadyPromise;
          try {
            sessionStorage.setItem(GOOGLE_REDIRECT_PENDING_KEY, '1');
            if (postAuthRedirect) {
              sessionStorage.setItem(
                GOOGLE_REDIRECT_TARGET_KEY,
                postAuthRedirect
              );
            }
          } catch {
            // Ignore restricted storage environments
          }
          await runtime.signInWithRedirect(
            runtime.auth,
            runtime.googleAuthProvider
          );
          return {
            ok: true,
            redirecting: true,
            message: 'Redirecting to Google Sign-In...',
          };
        }

        throw popupErr;
      }

      await backendReadyPromise;
      const idToken = await credential.user.getIdToken(true);
      const res = await authenticateGoogleToken(idToken);
      if (!res || !res.ok || !res.user || !res.user.id) {
        return {
          ok: false,
          message:
            res?.message || 'Google Sign-In returned an invalid session.',
        };
      }
      await applyAuthenticatedSession(
        res.user,
        res.message || `Signed in with Google as ${res.user.name}`
      );
      return {
        ok: true,
        isReturningUser: res.isReturningUser,
        linked: res.linked,
        message: res.message || 'Signed in with Google.',
      };
    } catch (err) {
      try {
        sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
        sessionStorage.removeItem(GOOGLE_REDIRECT_TARGET_KEY);
      } catch {
        // Ignore storage errors
      }
      return {
        ok: false,
        message: formatFirebaseAuthError(
          err,
          'Google Sign-In could not be completed. Please try again.'
        ),
      };
    }
  }, [applyAuthenticatedSession, postAuthRedirect]);

  const signOutFirebaseSafely = useCallback(
    async (hasGoogleProvider: boolean) => {
      if (!firebaseAuthRuntimePromise && !hasGoogleProvider) return;
      const signOutTask = (firebaseAuthRuntimePromise ?? loadFirebaseAuthRuntime()).then(
        ({ auth, signOut }) => signOut(auth)
      );
      await Promise.race([
        signOutTask.catch(() => undefined),
        new Promise<void>((resolve) => setTimeout(resolve, 2500)),
      ]);
    },
    []
  );

  const clearClientAuthState = useCallback(
    (toastText: string) => {
      activeSessionUserIdRef.current = '';
      lastCustomerSyncAtRef.current = 0;
      inFlightOrdersRefreshRef.current = null;
      inFlightMyReviewsRefreshRef.current = null;
      setMyReviewsLoading(false);
      serverCartReadyRef.current = false;
      guestTouchedCartRef.current = false;
      setCart([]);
      try {
        localStorage.removeItem(STORAGE_KEYS.cart);
      } catch {
        // Ignore storage access errors
      }
      setIsAuthenticated(false);
      setUser(EMPTY_USER);
      setAddresses([]);
      setSelectedAddressId('');
      setOrders([]);
      setLastPlacedOrder(null);
      setUserReviews([]);
      setServerEligibleItems(null);
      setSnoozedUntilByProduct({});
      setReminderDismissedThisSession(false);
      setAuthMode('signin');
      showToast(toastText);
      navigate('auth');
    },
    [navigate, showToast]
  );

  const logout = useCallback(async () => {
    const hasGoogleProvider = Array.isArray(user.providers) && user.providers.includes('google');
    await Promise.allSettled([
      signOutFirebaseSafely(hasGoogleProvider),
      logoutSession(),
    ]);
    clearClientAuthState('Logged out successfully');
  }, [clearClientAuthState, signOutFirebaseSafely, user.providers]);

  const logoutAll = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    try {
      const hasGoogleProvider = Array.isArray(user.providers) && user.providers.includes('google');
      const [res] = await Promise.all([
        logoutAllSessions(),
        signOutFirebaseSafely(hasGoogleProvider),
      ]);
      const msg = res?.message || 'Signed out from all devices.';
      clearClientAuthState(msg);
      return { ok: true, message: msg };
    } catch (err) {
      return {
        ok: false,
        message:
          err instanceof Error
            ? err.message
            : 'Could not sign out from all devices. Please try again.',
      };
    }
  }, [clearClientAuthState, signOutFirebaseSafely, user.providers]);

  const updateUserProfile = useCallback(
    async (profile: { name: string; phone: string }): Promise<AuthActionResult> => {
      try {
        const res = await updateProfileRequest(profile);
        if (!res || !res.ok || !res.user || !res.user.id) {
          return {
            ok: false,
            message: 'Unable to verify updated profile response.',
          };
        }
        setUser(res.user);
        showToast('Profile updated');
        return { ok: true, message: 'Profile updated.' };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : 'Unable to update profile.',
        };
      }
    },
    [showToast]
  );

  const addAddress = useCallback(
    async (addressInput: Omit<Address, 'id'>): Promise<Address> => {
      const res = await apiRequest<{ address: Address }>('/api/addresses', {
        method: 'POST',
        body: addressInput,
      });
      const created = res.address;
      setAddresses((prev) => {
        const cleaned = created.isDefault
          ? prev.map((a) => ({ ...a, isDefault: false }))
          : prev;
        return [created, ...cleaned];
      });
      setSelectedAddressId(created.id);
      showToast('Address saved');
      return created;
    },
    [showToast]
  );

  const updateAddress = useCallback(
    async (address: Address): Promise<Address> => {
      const res = await apiRequest<{ address: Address }>(
        `/api/addresses/${encodeURIComponent(address.id)}`,
        {
          method: 'PATCH',
          body: address,
        }
      );
      const updated = res.address;
      setAddresses((prev) =>
        prev.map((item) => {
          if (item.id === updated.id) return updated;
          return updated.isDefault ? { ...item, isDefault: false } : item;
        })
      );
      showToast('Address updated');
      return updated;
    },
    [showToast]
  );

  const deleteAddress = useCallback(
    async (id: string): Promise<void> => {
      await apiRequest<{ ok: boolean }>(`/api/addresses/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      await refreshAddresses();
      showToast('Address removed');
    },
    [refreshAddresses, showToast]
  );

  const setDefaultAddress = useCallback(
    async (id: string): Promise<void> => {
      await apiRequest<{ ok: boolean }>(
        `/api/addresses/${encodeURIComponent(id)}/default`,
        {
          method: 'POST',
        }
      );
      setAddresses((prev) =>
        prev.map((item) => ({
          ...item,
          isDefault: item.id === id,
        }))
      );
      setSelectedAddressId(id);
      showToast('Default address updated');
    },
    [showToast]
  );

  const recordOrderSuccess = useCallback(
    (confirmedOrder: Order) => {
      if (!confirmedOrder || !confirmedOrder.id || confirmedOrder.items.length === 0) {
        throw new Error('Cannot record an invalid or empty order confirmation.');
      }
      if (!confirmedOrder.payment) {
        throw new Error('Backend payment record is required to confirm order.');
      }

      if (
        confirmedOrder.paymentMethod !== 'Online Payment' ||
        !isVerifiedCapturedOnlinePayment({
          verified: true,
          paymentStatus: confirmedOrder.payment.paymentStatus,
          gatewayStatus: confirmedOrder.payment.gatewayStatus,
          payment: confirmedOrder.payment,
        })
      ) {
        throw new Error(
          'Online payment cannot be confirmed until backend verification confirms capture.'
        );
      }

      const normalizedOrder = hydrateBackendOrderImages(
        normalizeStoredOrder(confirmedOrder)
      );
      setOrders((prev) => {
        const exists = prev.some((item) => item.id === normalizedOrder.id);
        return exists
          ? prev.map((item) => (item.id === normalizedOrder.id ? normalizedOrder : item))
          : [normalizedOrder, ...prev];
      });
      setLastPlacedOrder(normalizedOrder);
      clearCart();
    },
    [clearCart]
  );

  const cancelCustomerOrder = useCallback(
    async (
      orderId: string,
      reason?: string
    ): Promise<{ ok: boolean; message: string; order?: Order }> => {
      try {
        const res = await apiRequest<{
          order: Order;
          restoredUnits: number;
          refundId?: string;
        }>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
          method: 'POST',
          body: reason?.trim() ? { reason: reason.trim() } : {},
        });
        const normalized = hydrateBackendOrderImages(normalizeStoredOrder(res.order));
        setOrders((prev) =>
          prev.map((item) => (item.id === normalized.id ? normalized : item))
        );
        void refreshCatalog();
        showToast(
          res.refundId
            ? `Order #${orderId} cancelled & refund initiated`
            : `Order #${orderId} cancelled`
        );
        return {
          ok: true,
          message: res.refundId
            ? `Order cancelled and refund (${res.refundId}) initiated.`
            : 'Order cancelled.',
          order: normalized,
        };
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Unable to cancel this order.';
        showToast(msg);
        return { ok: false, message: msg };
      }
    },
    [refreshCatalog, showToast]
  );

  const eligibleReviewItems = useMemo(() => {
    if (!isAuthenticated) return [];
    const fromOrders = getEligibleProductsForReview(
      orders,
      userReviews,
      products,
      user.email
    );
    if (!serverEligibleItems) {
      return fromOrders;
    }
    const mergedByProduct = new Map<string, ReviewEligibilityItem>();
    for (const item of serverEligibleItems) {
      mergedByProduct.set(item.productId, item);
    }
    for (const fallbackItem of fromOrders) {
      if (!mergedByProduct.has(fallbackItem.productId)) {
        mergedByProduct.set(fallbackItem.productId, fallbackItem);
      }
    }
    return Array.from(mergedByProduct.values()).sort((a, b) => {
      const aTime = Date.parse(a.completedAt) || 0;
      const bTime = Date.parse(b.completedAt) || 0;
      return bTime - aTime;
    });
  }, [isAuthenticated, orders, products, serverEligibleItems, user.email, userReviews]);

  const activeReviewReminder = useMemo(() => {
    if (!isAuthenticated || reminderDismissedThisSession) return null;
    return getNextReminderCandidate(eligibleReviewItems, snoozedUntilByProduct);
  }, [
    eligibleReviewItems,
    isAuthenticated,
    reminderDismissedThisSession,
    snoozedUntilByProduct,
  ]);

  const getProductReviewSummary = useCallback(
    (productId: string) => calculateProductReviewSummary(productId, userReviews),
    [userReviews]
  );

  const getCustomerReviewForProduct = useCallback(
    (productId: string) => userReviews.find((rev) => rev.productId === productId),
    [userReviews]
  );

  const submitProductReview = useCallback(
    async (
      productId: string,
      input: ReviewFormInput
    ): Promise<{
      ok: boolean;
      message: string;
      code?:
        | 'AUTH_REQUIRED'
        | 'VALIDATION_ERROR'
        | 'NOT_PURCHASED'
        | 'ALREADY_RATED'
        | 'API_ERROR';
      review?: ProductReview;
      summary?: ProductReviewSummary;
      productRating?: ProductRatingSnapshot;
    }> => {
      if (!isAuthenticated) {
        return {
          ok: false,
          code: 'AUTH_REQUIRED',
          message: 'Please sign in to submit a product rating.',
        };
      }

      const validation = validateReviewInput(input);
      if (!validation.valid || !validation.sanitized) {
        return {
          ok: false,
          code: 'VALIDATION_ERROR',
          message: validation.errors.rating || 'Please select a star rating from 1 to 5.',
        };
      }

      let eligibleItem = eligibleReviewItems.find(
        (item) => item.productId === productId
      );
      let existingForProduct =
        eligibleItem?.existingReview ||
        userReviews.find((rev) => rev.productId === productId);

      if (!eligibleItem && isOnline) {
        const synced = await fetchAndSyncMyReviews({ silent: true });
        if (synced) {
          eligibleItem = synced.eligibleItems.find(
            (item) => item.productId === productId
          );
          existingForProduct =
            eligibleItem?.existingReview ||
            synced.reviews.find((rev) => rev.productId === productId);
        }
      }

      if (!eligibleItem) {
        return {
          ok: false,
          code: 'NOT_PURCHASED',
          message:
            'You have not purchased this product in a completed order yet.',
        };
      }
      if (existingForProduct) {
        return {
          ok: false,
          code: 'ALREADY_RATED',
          message: 'You have already rated this product. You can update your rating instead.',
        };
      }

      try {
        const response = await createReviewRequest({
          productId,
          orderId: eligibleItem.orderId,
          rating: validation.sanitized.rating,
        });
        if (response.productRating) {
          syncProductRatingStats(response.productRating);
        }
        setUserReviews((prev) => [
          response.review,
          ...prev.filter((r) => r.id !== response.review.id),
        ]);
        await refreshMyReviews({ silent: true });
        void refreshOrders();
        void refreshCatalog({ forceDbCheck: true });
        showToast(
          `Thank you! Your ${validation.sanitized.rating}-star rating is now live.`
        );
        return {
          ok: true,
          message: `Your ${validation.sanitized.rating}-star rating has been submitted.`,
          review: response.review,
          summary: response.summary,
          productRating: response.productRating,
        };
      } catch (err) {
        return {
          ok: false,
          code: 'API_ERROR',
          message:
            err instanceof Error
              ? err.message
              : 'Unable to submit rating. Please try again.',
        };
      }
    },
    [
      eligibleReviewItems,
      fetchAndSyncMyReviews,
      isAuthenticated,
      isOnline,
      refreshCatalog,
      refreshMyReviews,
      refreshOrders,
      showToast,
      syncProductRatingStats,
      userReviews,
    ]
  );

  const editProductReview = useCallback(
    async (
      reviewId: string,
      input: ReviewFormInput
    ): Promise<{
      ok: boolean;
      message: string;
      review?: ProductReview;
      summary?: ProductReviewSummary;
      productRating?: ProductRatingSnapshot;
    }> => {
      if (!isAuthenticated) {
        return { ok: false, message: 'Please sign in to update your rating.' };
      }

      const validation = validateReviewInput(input);
      if (!validation.valid || !validation.sanitized) {
        return {
          ok: false,
          message: validation.errors.rating || 'Please select a star rating from 1 to 5.',
        };
      }

      try {
        const response = await updateReviewRequest(reviewId, {
          rating: validation.sanitized.rating,
        });
        if (response.productRating) {
          syncProductRatingStats(response.productRating);
        }
        setUserReviews((prev) =>
          prev.map((item) => (item.id === response.review.id ? response.review : item))
        );
        await refreshMyReviews({ silent: true });
        void refreshCatalog({ forceDbCheck: true });
        showToast(`Rating updated to ${validation.sanitized.rating} stars.`);
        return {
          ok: true,
          message: `Your rating has been updated to ${validation.sanitized.rating} stars.`,
          review: response.review,
          summary: response.summary,
          productRating: response.productRating,
        };
      } catch (err) {
        return {
          ok: false,
          message:
            err instanceof Error
              ? err.message
              : 'Unable to update rating. Please try again.',
        };
      }
    },
    [isAuthenticated, refreshCatalog, refreshMyReviews, showToast, syncProductRatingStats]
  );

  const snoozeProductReviewReminder = useCallback(
    (productId: string) => {
      if (!isAuthenticated) return;
      const snoozeUntil = computeSnoozeUntil();
      setSnoozedUntilByProduct((prev) => ({
        ...prev,
        [productId]: snoozeUntil,
      }));
      setReminderDismissedThisSession(true);
      void apiRequest('/api/reviews/snooze', {
        method: 'POST',
        body: { productId },
      }).catch(() => {
        // Non-blocking snooze sync
      });
    },
    [isAuthenticated]
  );

  const dismissReviewReminderSession = useCallback(() => {
    setReminderDismissedThisSession(true);
  }, []);

  const isCatalogStale = useMemo(() => {
    if (!isOnline) return true;
    if (!catalogSyncedThisSession && catalogCachedAt !== null) {
      return Date.now() - catalogCachedAt > PUBLIC_CATALOG_STALE_MS;
    }
    return false;
  }, [catalogCachedAt, catalogSyncedThisSession, isOnline]);

  const contextValue = useMemo<StoreContextValue>(
    () => ({
      products,
      storeSettings,
      cashfreeConfigured,
      cashfreeEnvironment,
      isOnline,
      catalogCachedAt,
      isCatalogStale,
      catalogSyncedThisSession,
      catalogRefreshing,
      refreshStoreSettings,
      applyStoreSettings,
      refreshCatalog,
      setProducts,
      currentPage,
      selectedProductId,
      shopCategory,
      searchQuery,
      setShopCategory,
      setSearchQuery,
      navigate,
      isCartDrawerOpen,
      openCartDrawer,
      closeCartDrawer,
      startLoginFromCart,
      cart,
      cartQuantityMap,
      itemCount,
      subtotal,
      tax,
      deliveryFee,
      handlingFee,
      total,
      addToCart,
      updateQuantity,
      removeFromCart,
      clearCart,
      authLoading,
      isAuthenticated,
      user,
      authMode,
      setAuthMode,
      requestEmailOtpLogin,
      verifyEmailOtpLogin,
      completeOtpRegistrationLogin,
      signInWithGoogle,
      googleRedirectError,
      clearGoogleRedirectError,
      logout,
      logoutAll,
      updateUserProfile,
      addresses,
      selectedAddressId,
      setSelectedAddressId,
      refreshAddresses,
      addAddress,
      updateAddress,
      deleteAddress,
      setDefaultAddress,
      orders,
      lastPlacedOrder,
      refreshOrders,
      recordOrderSuccess,
      cancelCustomerOrder,
      reviews: userReviews,
      userReviews,
      eligibleReviewItems,
      activeReviewReminder,
      myReviewsLoading,
      refreshMyReviews,
      syncProductRatingStats,
      getProductReviewSummary,
      getCustomerReviewForProduct,
      submitProductReview,
      editProductReview,
      snoozeProductReviewReminder,
      dismissReviewReminderSession,
      toastMessage,
      showToast,
    }),
    [
      products,
      storeSettings,
      cashfreeConfigured,
      cashfreeEnvironment,
      isOnline,
      catalogCachedAt,
      isCatalogStale,
      catalogSyncedThisSession,
      catalogRefreshing,
      refreshStoreSettings,
      applyStoreSettings,
      refreshCatalog,
      currentPage,
      selectedProductId,
      shopCategory,
      searchQuery,
      navigate,
      isCartDrawerOpen,
      openCartDrawer,
      closeCartDrawer,
      startLoginFromCart,
      cart,
      cartQuantityMap,
      itemCount,
      subtotal,
      tax,
      deliveryFee,
      handlingFee,
      total,
      addToCart,
      updateQuantity,
      removeFromCart,
      clearCart,
      authLoading,
      isAuthenticated,
      user,
      authMode,
      requestEmailOtpLogin,
      verifyEmailOtpLogin,
      completeOtpRegistrationLogin,
      signInWithGoogle,
      googleRedirectError,
      clearGoogleRedirectError,
      logout,
      logoutAll,
      updateUserProfile,
      addresses,
      selectedAddressId,
      refreshAddresses,
      addAddress,
      updateAddress,
      deleteAddress,
      setDefaultAddress,
      orders,
      lastPlacedOrder,
      refreshOrders,
      recordOrderSuccess,
      cancelCustomerOrder,
      userReviews,
      eligibleReviewItems,
      activeReviewReminder,
      myReviewsLoading,
      refreshMyReviews,
      syncProductRatingStats,
      getProductReviewSummary,
      getCustomerReviewForProduct,
      submitProductReview,
      editProductReview,
      snoozeProductReviewReminder,
      dismissReviewReminderSession,
      toastMessage,
      showToast,
    ]
  );

  return (
    <StoreContext.Provider value={contextValue}>
      {children}
    </StoreContext.Provider>
  );
};

export function useStore(): StoreContextValue {
  const ctx = useContext(StoreContext);
  if (!ctx) {
    throw new Error('useStore must be used inside StoreProvider');
  }
  return ctx;
}
