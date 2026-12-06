import React, { Component, Suspense, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw } from 'lucide-react';
import { CartDrawer } from './components/CartDrawer';
import { MobileBottomNav } from './components/MobileBottomNav';
import { Navbar } from './components/Navbar';
import { OfflineIndicator } from './components/OfflineIndicator';
import { ReviewReminderBanner } from './components/ReviewReminderBanner';
import { SeoHead } from './components/SeoHead';
import { StoreProvider, useStore } from './context/StoreContext';
import { CartPage } from './pages/CartPage';
import { HomePage } from './pages/HomePage';
import { ProductDetailsPage } from './pages/ProductDetailsPage';
import { ShopPage } from './pages/ShopPage';
import { SupportPage } from './pages/SupportPage';
import { lazyWithRetry } from './utils/lazyWithRetry';

const AuthPage = lazyWithRetry(
  () => import('./pages/AuthPage').then((m) => ({ default: m.AuthPage })),
  'Sign In'
);
const CheckoutPage = lazyWithRetry(
  () => import('./pages/CheckoutPage').then((m) => ({ default: m.CheckoutPage })),
  'Checkout'
);
const OrderSuccessPage = lazyWithRetry(
  () =>
    import('./pages/OrderSuccessPage').then((m) => ({ default: m.OrderSuccessPage })),
  'Order Confirmation'
);
const OrdersPage = lazyWithRetry(
  () => import('./pages/OrdersPage').then((m) => ({ default: m.OrdersPage })),
  'My Orders'
);
const ReorderPage = lazyWithRetry(
  () => import('./pages/ReorderPage').then((m) => ({ default: m.ReorderPage })),
  'Reorder'
);
const AddressesPage = lazyWithRetry(
  () => import('./pages/AddressesPage').then((m) => ({ default: m.AddressesPage })),
  'My Addresses'
);
const MyReviewsPage = lazyWithRetry(
  () => import('./pages/MyReviewsPage').then((m) => ({ default: m.MyReviewsPage })),
  'My Reviews'
);
const LegalPolicyPage = lazyWithRetry(
  () =>
    import('./pages/LegalPolicyPage').then((m) => ({ default: m.LegalPolicyPage })),
  'Store Policy'
);
const AccountPage = lazyWithRetry(
  () => import('./pages/AccountPage').then((m) => ({ default: m.AccountPage })),
  'Profile'
);
const AdminPage = lazyWithRetry(
  () => import('./pages/AdminPage').then((m) => ({ default: m.AdminPage })),
  'Admin Console'
);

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

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#FBF9F4] px-4">
          <div className="bg-white rounded-2xl border border-[#EAE5D9] p-8 max-w-md w-full text-center space-y-4">
            <h1 className="font-display text-xl font-bold text-[#1D3F1E]">
              Something went wrong
            </h1>
            <p className="text-sm text-neutral-600">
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
    const timer = window.setTimeout(() => setTimedOut(true), 5000);
    return () => window.clearTimeout(timer);
  }, []);

  if (timedOut || !isOnline) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center bg-[#FBF9F4] px-4 py-12">
        <div className="bg-white rounded-2xl border border-[#EAE5D9] p-7 max-w-md w-full text-center space-y-3.5 shadow-xs">
          <h2 className="font-display text-lg font-bold text-[#1D3F1E]">
            {!isOnline
              ? 'Page unavailable while offline'
              : 'Taking longer than expected'}
          </h2>
          <p className="text-sm text-neutral-600">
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
              className="px-4 py-2 rounded-xl border border-[#EAE5D9] bg-white hover:bg-[#F6F3EA] text-[#1D3F1E] text-xs sm:text-sm font-semibold cursor-pointer"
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
      className="min-h-[60vh] flex items-center justify-center bg-[#FBF9F4]"
      aria-busy="true"
    >
      <div className="w-7 h-7 rounded-full border-2 border-[#EAE5D9] border-t-[#3a6b35] animate-spin" />
    </div>
  );
};

const AppShell: React.FC = () => {
  const { currentPage, toastMessage } = useStore();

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
      case 'reorder':
        return <ReorderPage />;
      case 'addresses':
        return <AddressesPage />;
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
        return <AdminPage />;
      default:
        return <HomePage />;
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#FBF9F4] text-neutral-900">
      <SeoHead />
      <Navbar />
      <main className="flex-1 pb-[calc(58px+env(safe-area-inset-bottom))] md:pb-0">
        <Suspense fallback={<PageFallback />}>{renderPage()}</Suspense>
      </main>
      <MobileBottomNav />
      <CartDrawer />
      <ReviewReminderBanner />
      <OfflineIndicator />

      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-[calc(74px+env(safe-area-inset-bottom))] md:bottom-5 right-4 sm:right-5 z-50 flex items-center gap-2 px-4 py-3 rounded-xl bg-[#1D3F1E] text-white text-xs sm:text-sm font-medium shadow-lg"
        >
          <CheckCircle2 className="w-4 h-4 text-[#7cd174] shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}
    </div>
  );
};

export default function App() {
  return (
    <AppErrorBoundary>
      <StoreProvider>
        <AppShell />
      </StoreProvider>
    </AppErrorBoundary>
  );
}
