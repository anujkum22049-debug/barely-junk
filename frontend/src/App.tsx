import React, { Component, Suspense, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw } from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { AmbientIngredientBackdrop } from './components/AmbientIngredientBackdrop';
import { AppUpdateToast } from './components/AppUpdateToast';
import { CartDrawer } from './components/CartDrawer';
import { MobileBottomNav } from './components/MobileBottomNav';
import { AnimatedBrandCrest } from './components/MotionPrimitives';
import { Navbar } from './components/Navbar';
import { OfflineIndicator } from './components/OfflineIndicator';
import { ReviewReminderBanner } from './components/ReviewReminderBanner';
import { SeoHead } from './components/SeoHead';
import { StoreProvider, useStore } from './context/StoreContext';
import { ThemeProvider } from './context/ThemeContext';
import { AuthPage } from './pages/AuthPage';
import { HomePage } from './pages/HomePage';
import {
  setAnalyticsAuthState,
  trackStoreEvent,
  trackStoreVisit,
} from './services/analyticsClient';
import { lazyWithRetry } from './utils/lazyWithRetry';

const ShopPage = lazyWithRetry(
  () => import('./pages/ShopPage').then((m) => ({ default: m.ShopPage })),
  'Categories'
);
const ProductDetailsPage = lazyWithRetry(
  () => import('./pages/ProductDetailsPage').then((m) => ({ default: m.ProductDetailsPage })),
  'Product Details'
);
const CartPage = lazyWithRetry(
  () => import('./pages/CartPage').then((m) => ({ default: m.CartPage })),
  'Cart'
);
const SupportPage = lazyWithRetry(
  () => import('./pages/SupportPage').then((m) => ({ default: m.SupportPage })),
  'Support'
);
const CheckoutPage = lazyWithRetry(
  () => import('./pages/CheckoutPage').then((m) => ({ default: m.CheckoutPage })),
  'Checkout'
);
const OrderSuccessPage = lazyWithRetry(
  () => import('./pages/OrderSuccessPage').then((m) => ({ default: m.OrderSuccessPage })),
  'Order Confirmation'
);
const OrdersPage = lazyWithRetry(
  () => import('./pages/OrdersPage').then((m) => ({ default: m.OrdersPage })),
  'My Orders'
);
const AccountPage = lazyWithRetry(
  () => import('./pages/AccountPage').then((m) => ({ default: m.AccountPage })),
  'My Account'
);
const MyReviewsPage = lazyWithRetry(
  () => import('./pages/MyReviewsPage').then((m) => ({ default: m.MyReviewsPage })),
  'My Reviews'
);
const LegalPolicyPage = lazyWithRetry(
  () => import('./pages/LegalPolicyPage').then((m) => ({ default: m.LegalPolicyPage })),
  'Store Policies'
);

const loadAdminPage = () =>
  import('./pages/AdminPage').then((m) => ({ default: m.AdminPage }));

const AdminPage = lazyWithRetry(loadAdminPage, 'Admin Console');

interface ErrorBoundaryState {
  hasError: boolean;
}

class AppErrorBoundary extends Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    const message = error?.message || '';
    const isStaleReactChunk =
      /Invalid hook call|Cannot read properties of null \(reading '(useState|useEffect|useMemo|useRef|useCallback|useContext|useLayoutEffect)'\)/i.test(
        message
      );
    if (!isStaleReactChunk || typeof window === 'undefined') return;
    try {
      const key = 'barely_junk_chunk_resynced';
      if (!window.sessionStorage.getItem(key)) {
        window.sessionStorage.setItem(key, '1');
        window.location.reload();
      }
    } catch {
      // Ignore storage errors and keep fallback UI visible
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#FBF9F4] dark:bg-[#1B1E21] px-4">
          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 max-w-md w-full text-center space-y-4">
            <h1 className="font-display text-xl font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
              Something went wrong
            </h1>
            <p className="text-sm text-neutral-600 dark:text-[#B8C0C8]">
              Please reload the page to restore your session safely.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-5 py-2.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold cursor-pointer"
            >
              Reload Page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const PageFallback: React.FC = () => {
  const { isOnline, navigate } = useStore();
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setTimedOut(true), 15_000);
    return () => window.clearTimeout(timer);
  }, []);

  if (timedOut || !isOnline) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center bg-[#FBF9F4] dark:bg-[#1B1E21] px-4 py-12">
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-7 max-w-md w-full text-center space-y-3.5 shadow-xs">
          <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
            {!isOnline
              ? 'Page unavailable while offline'
              : 'Taking longer than expected'}
          </h2>
          <p className="text-sm text-neutral-600 dark:text-[#B8C0C8]">
            {!isOnline
              ? 'This section requires an internet connection to load. Browse cached products on Home or Categories anytime.'
              : 'Your connection seems slow. You can return to the storefront or reload the page.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-xs sm:text-sm font-semibold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Reload Page</span>
            </button>
            <button
              type="button"
              onClick={() => navigate('shop', { category: 'All', search: '' })}
              className="px-4 py-2 rounded-xl border border-[#EAE5D9] dark:border-[#454C56] bg-white dark:bg-[#2E3339] hover:bg-[#F6F3EA] dark:hover:bg-[#363C44] text-[#1D3F1E] dark:text-[#F4F6F4] text-xs sm:text-sm font-semibold cursor-pointer"
            >
              Browse Categories
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="min-h-[calc(100vh-4rem)] flex items-center justify-center bg-gradient-to-br from-[#dce6d5] via-[#ebf0e3] to-[#f7f4ec] dark:from-[#1B1E21] dark:via-[#22262B] dark:to-[#23272C] px-4 py-8"
      aria-busy="true"
      aria-label="Loading Barely Junk"
    >
      <AnimatedBrandCrest compact />
    </div>
  );
};

const NotFoundView: React.FC<{ onBackHome: () => void }> = ({ onBackHome }) => (
  <div className="max-w-lg mx-auto px-4 sm:px-6 lg:px-8 py-16">
    <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-8 text-center space-y-4 shadow-xs">
      <p className="font-display text-4xl font-extrabold text-[#1D3F1E] dark:text-[#8FE09F] tabular-nums">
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
          onClick={onBackHome}
          className="px-6 py-3 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#369D63] text-white text-sm font-semibold transition-colors cursor-pointer"
        >
          Return to Storefront
        </button>
      </div>
    </div>
  </div>
);

const AppShell: React.FC = () => {
  const {
    currentPage,
    shopCategory,
    selectedProductId,
    toastMessage,
    authLoading,
    isAuthenticated,
    user,
    navigate,
  } = useStore();

  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      return Boolean(
        target.closest('input, textarea, select, [contenteditable="true"]')
      );
    };

    const preventNonEditableAction = (e: Event) => {
      if (
        isEditableTarget(e.target) ||
        isEditableTarget(document.activeElement)
      ) {
        return;
      }
      e.preventDefault();
    };

    const preventShortcutCopy = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      if (key !== 'a' && key !== 'c' && key !== 'x') return;
      if (
        isEditableTarget(e.target) ||
        isEditableTarget(document.activeElement)
      ) {
        return;
      }
      e.preventDefault();
    };

    document.addEventListener('copy', preventNonEditableAction);
    document.addEventListener('cut', preventNonEditableAction);
    document.addEventListener('selectstart', preventNonEditableAction);
    document.addEventListener('dragstart', preventNonEditableAction);
    document.addEventListener('keydown', preventShortcutCopy);

    return () => {
      document.removeEventListener('copy', preventNonEditableAction);
      document.removeEventListener('cut', preventNonEditableAction);
      document.removeEventListener('selectstart', preventNonEditableAction);
      document.removeEventListener('dragstart', preventNonEditableAction);
      document.removeEventListener('keydown', preventShortcutCopy);
    };
  }, []);

  useEffect(() => {
    if (!isAuthenticated || user.role !== 'admin') return;
    const timer = window.setTimeout(() => {
      void loadAdminPage().catch(() => {});
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [isAuthenticated, user.role]);

  // Warm the 3D bunny mascot assets in the background for signed-out visitors
  // so opening Sign In renders instantaneously with zero visual flash.
  useEffect(() => {
    if (authLoading || isAuthenticated || typeof window === 'undefined') return;
    const preloadAssets = () => {
      const assets = [
        '/assets/mascot/bunny_fhead_ear_left.png',
        '/assets/mascot/bunny_fhead_ear_right.png',
        '/assets/mascot/bunny_fhead_core.png',
      ];
      if (!window.matchMedia?.('(min-width: 768px)').matches) {
        assets.push('/assets/mascot/bunny_peek_paw.png');
      }
      for (const src of assets) {
        const img = new Image();
        img.decoding = 'async';
        img.src = src;
      }
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const idleId = w.requestIdleCallback(preloadAssets, { timeout: 2000 });
      return () => w.cancelIdleCallback?.(idleId);
    }
    const timer = window.setTimeout(preloadAssets, 900);
    return () => window.clearTimeout(timer);
  }, [authLoading, isAuthenticated]);

  const isAdminUser = isAuthenticated && user.role === 'admin';

  useEffect(() => {
    setAnalyticsAuthState({ loading: authLoading, isAdmin: isAdminUser });
  }, [authLoading, isAdminUser]);

  useEffect(() => {
    setAnalyticsAuthState({ loading: authLoading, isAdmin: isAdminUser });
    if (currentPage === 'admin' || authLoading || isAdminUser) return;
    const controller = new AbortController();
    const pathname = window.location.pathname || '/';
    const search = window.location.search || '';
    const fullPath = search ? `${pathname}${search}` : pathname;

    void trackStoreVisit(pathname, controller.signal);

    void trackStoreEvent('page_view', {
      path: fullPath,
      category:
        currentPage === 'shop' && shopCategory && shopCategory !== 'All'
          ? shopCategory
          : undefined,
      signal: controller.signal,
    });

    if (currentPage === 'shop' && shopCategory && shopCategory !== 'All') {
      void trackStoreEvent('category_explore', {
        path: fullPath,
        category: shopCategory,
        signal: controller.signal,
      });
    } else if (currentPage === 'product' && selectedProductId) {
      void trackStoreEvent('product_view', { path: pathname, signal: controller.signal });
    }

    return () => {
      controller.abort();
    };
  }, [authLoading, currentPage, isAdminUser, selectedProductId, shopCategory]);

  const renderPage = () => {
    switch (currentPage) {
      case 'home':
        return <HomePage />;
      case 'shop':
        return <ShopPage />;
      case 'product':
        return <ProductDetailsPage />;
      case 'cart':
        return <CartPage />;
      case 'support':
        return <SupportPage />;
      case 'auth':
        return <AuthPage />;
      case 'checkout':
        return <CheckoutPage />;
      case 'order-success':
        return <OrderSuccessPage />;
      case 'orders':
        return <OrdersPage />;
      case 'addresses':
        return <AccountPage />;
      case 'reviews':
        return <MyReviewsPage />;
      case 'privacy-policy':
      case 'terms':
      case 'refund-policy':
      case 'shipping-policy':
        return <LegalPolicyPage policyRoute={currentPage} />;
      case 'account':
        return <AccountPage />;
      case 'admin':
        if (authLoading) {
          return <PageFallback />;
        }
        if (!isAuthenticated || user.role !== 'admin' || !user.adminPanelPath) {
          return <NotFoundView onBackHome={() => navigate('home')} />;
        }
        return <AdminPage />;
      default:
        return <HomePage />;
    }
  };

  return (
    <div className="relative min-h-screen flex flex-col bg-[#F5F8EF] dark:bg-[#1B1E21] text-[#101410] dark:text-[#F4F6F4] transition-colors duration-200">
      <AmbientIngredientBackdrop />
      <SeoHead />
      <Navbar />
      <main className="relative z-10 flex-1 min-w-0 w-full pb-[calc(58px+env(safe-area-inset-bottom))] md:pb-0">
        <Suspense fallback={<PageFallback />}>
          <motion.div
            key={currentPage}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="min-w-0 w-full"
          >
            {renderPage()}
          </motion.div>
        </Suspense>
      </main>
      <MobileBottomNav />
      <CartDrawer />
      <ReviewReminderBanner />
      <OfflineIndicator />
      <AppUpdateToast />

      <AnimatePresence>
        {toastMessage && (
          <motion.div
            key={toastMessage}
            role="status"
            aria-live="polite"
            initial={{ opacity: 0, y: 14, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 440, damping: 32 }}
            className="fixed bottom-[calc(74px+env(safe-area-inset-bottom))] md:bottom-5 right-4 sm:right-5 z-[60] flex items-center gap-2 px-4 py-3 rounded-xl bg-[#1D3F1E] dark:bg-[#223A2C] dark:border dark:border-[#3B7A54] text-white text-xs sm:text-sm font-medium shadow-xl"
          >
            <CheckCircle2 className="w-4 h-4 text-[#7cd174] shrink-0" />
            <span>{toastMessage}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <AppErrorBoundary>
        <ThemeProvider>
          <StoreProvider>
            <AppShell />
          </StoreProvider>
        </ThemeProvider>
      </AppErrorBoundary>
    </MotionConfig>
  );
}
