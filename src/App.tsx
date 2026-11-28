import React, { Component, Suspense, lazy } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { CartDrawer } from './components/CartDrawer';
import { MobileBottomNav } from './components/MobileBottomNav';
import { Navbar } from './components/Navbar';
import { OfflineIndicator } from './components/OfflineIndicator';
import { ReviewReminderBanner } from './components/ReviewReminderBanner';
import { SeoHead } from './components/SeoHead';
import { StoreProvider, useStore } from './context/StoreContext';
import { HomePage } from './pages/HomePage';

const ShopPage = lazy(() =>
  import('./pages/ShopPage').then((m) => ({ default: m.ShopPage }))
);
const ProductDetailsPage = lazy(() =>
  import('./pages/ProductDetailsPage').then((m) => ({ default: m.ProductDetailsPage }))
);
const CartPage = lazy(() =>
  import('./pages/CartPage').then((m) => ({ default: m.CartPage }))
);
const AuthPage = lazy(() =>
  import('./pages/AuthPage').then((m) => ({ default: m.AuthPage }))
);
const CheckoutPage = lazy(() =>
  import('./pages/CheckoutPage').then((m) => ({ default: m.CheckoutPage }))
);
const OrderSuccessPage = lazy(() =>
  import('./pages/OrderSuccessPage').then((m) => ({ default: m.OrderSuccessPage }))
);
const OrdersPage = lazy(() =>
  import('./pages/OrdersPage').then((m) => ({ default: m.OrdersPage }))
);
const ReorderPage = lazy(() =>
  import('./pages/ReorderPage').then((m) => ({ default: m.ReorderPage }))
);
const AddressesPage = lazy(() =>
  import('./pages/AddressesPage').then((m) => ({ default: m.AddressesPage }))
);
const MyReviewsPage = lazy(() =>
  import('./pages/MyReviewsPage').then((m) => ({ default: m.MyReviewsPage }))
);
const SupportPage = lazy(() =>
  import('./pages/SupportPage').then((m) => ({ default: m.SupportPage }))
);
const LegalPolicyPage = lazy(() =>
  import('./pages/LegalPolicyPage').then((m) => ({ default: m.LegalPolicyPage }))
);
const AccountPage = lazy(() =>
  import('./pages/AccountPage').then((m) => ({ default: m.AccountPage }))
);
const AdminPage = lazy(() =>
  import('./pages/AdminPage').then((m) => ({ default: m.AdminPage }))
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

const PageFallback: React.FC = () => (
  <div
    className="min-h-[60vh] flex items-center justify-center bg-[#FBF9F4]"
    aria-busy="true"
  >
    <div className="w-7 h-7 rounded-full border-2 border-[#EAE5D9] border-t-[#3a6b35] animate-spin" />
  </div>
);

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
      case 'support':
        return <SupportPage />;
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
