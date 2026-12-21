import React, { useEffect, useRef, useState } from 'react';
import {
  HelpCircle,
  Home,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  Package,
  User,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useStore } from '../context/StoreContext';
import { PageRoute } from '../types';
import { EASE_OUT_EXPO, SPRING_TACTILE } from './MotionPrimitives';

const TOP_VISIBLE_OFFSET = 16;
const SCROLL_DOWN_THRESHOLD = 12;
const SCROLL_UP_THRESHOLD = 8;

const ACCOUNT_TAB_ROUTES: PageRoute[] = [
  'account',
  'addresses',
  'reviews',
  'support',
  'auth',
  'admin',
];

export const MobileBottomNav: React.FC = () => {
  const { currentPage, isAuthenticated, user, logout, navigate } = useStore();
  const [isVisible, setIsVisible] = useState(true);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const anchorYRef = useRef(0);
  const visibleRef = useRef(true);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const accountButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setAccountMenuOpen(false);
    const initialY = Math.max(0, window.scrollY || 0);
    anchorYRef.current = initialY;
    visibleRef.current = true;
    setIsVisible(true);
  }, [currentPage, isAuthenticated]);

  useEffect(() => {
    if (!accountMenuOpen) return;
    visibleRef.current = true;
    setIsVisible(true);

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node;
      if (
        accountMenuRef.current?.contains(target) ||
        accountButtonRef.current?.contains(target)
      ) {
        return;
      }
      setAccountMenuOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAccountMenuOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [accountMenuOpen]);

  useEffect(() => {
    anchorYRef.current = Math.max(0, window.scrollY || 0);
    let rafId = 0;

    const updateVisibility = () => {
      rafId = 0;
      if (accountMenuOpen) {
        if (!visibleRef.current) {
          visibleRef.current = true;
          setIsVisible(true);
        }
        return;
      }
      const currentY = Math.max(0, window.scrollY || 0);
      const maxScroll = Math.max(
        0,
        document.documentElement.scrollHeight - window.innerHeight
      );

      if (currentY <= TOP_VISIBLE_OFFSET) {
        anchorYRef.current = currentY;
        if (!visibleRef.current) {
          visibleRef.current = true;
          setIsVisible(true);
        }
        return;
      }

      const delta = currentY - anchorYRef.current;

      if (visibleRef.current) {
        if (delta < 0) {
          // Follow upward scroll while already visible so the next downward scroll hides smoothly
          anchorYRef.current = currentY;
        } else if (delta >= SCROLL_DOWN_THRESHOLD && currentY > 56) {
          visibleRef.current = false;
          anchorYRef.current = currentY;
          setIsVisible(false);
        }
      } else {
        if (delta > 0) {
          // Follow downward scroll while hidden so reversing upward reveals immediately
          anchorYRef.current = currentY;
        } else if (-delta >= SCROLL_UP_THRESHOLD) {
          // Ignore tiny rubber-band bounce at the very bottom edge
          const nearBottomBounce = maxScroll > 0 && currentY >= maxScroll - 2;
          if (!nearBottomBounce) {
            visibleRef.current = true;
            anchorYRef.current = currentY;
            setIsVisible(true);
          }
        }
      }
    };

    const handleScroll = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(updateVisibility);
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [accountMenuOpen]);

  const handleAccountMenuNavigate = (route: PageRoute) => {
    setAccountMenuOpen(false);
    navigate(route);
  };

  const handleAccountLogout = () => {
    setAccountMenuOpen(false);
    logout();
  };

  const accountMenuItems: {
    label: string;
    route: PageRoute;
    icon: React.ReactNode;
  }[] = [
    ...(user.role === 'admin'
      ? [
          {
            label: 'Admin Console',
            route: 'admin' as PageRoute,
            icon: <LayoutDashboard className="w-4 h-4" />,
          },
        ]
      : []),
    { label: 'My Orders', route: 'orders', icon: <Package className="w-4 h-4" /> },
    {
      label: 'Help & Support',
      route: 'support',
      icon: <HelpCircle className="w-4 h-4" />,
    },
    { label: 'Profile / Address', route: 'account', icon: <User className="w-4 h-4" /> },
  ];

  const items: {
    id: string;
    label: string;
    icon: React.ReactNode;
    isActive: boolean;
    onClick: () => void;
    isAccountButton?: boolean;
  }[] = [
    {
      id: 'home',
      label: 'Home',
      icon: <Home className="w-5 h-5" />,
      isActive: currentPage === 'home' && !accountMenuOpen,
      onClick: () => {
        setAccountMenuOpen(false);
        navigate('home');
      },
    },
    {
      id: 'shop',
      label: 'Category',
      icon: <LayoutGrid className="w-5 h-5" />,
      isActive: (currentPage === 'shop' || currentPage === 'product') && !accountMenuOpen,
      onClick: () => {
        setAccountMenuOpen(false);
        navigate('shop', { category: 'All', search: '' });
      },
    },
    {
      id: 'orders',
      label: 'My Orders',
      icon: <Package className="w-5 h-5" />,
      isActive: currentPage === 'orders' && !accountMenuOpen,
      onClick: () => {
        setAccountMenuOpen(false);
        navigate('orders');
      },
    },
    {
      id: 'account',
      label: 'Account',
      icon: <User className="w-5 h-5" />,
      isActive: accountMenuOpen || ACCOUNT_TAB_ROUTES.includes(currentPage),
      isAccountButton: true,
      onClick: () => {
        if (isAuthenticated) {
          setAccountMenuOpen((prev) => !prev);
        } else {
          navigate('auth');
        }
      },
    },
  ];

  const navVisible = isVisible || accountMenuOpen;
  const activeIndex = items.findIndex((item) => item.isActive);
  const lastActiveIndexRef = useRef(0);
  if (activeIndex >= 0) {
    lastActiveIndexRef.current = activeIndex;
  }
  const indicatorIndex = activeIndex >= 0 ? activeIndex : lastActiveIndexRef.current;

  return (
    <>
      <AnimatePresence>
        {accountMenuOpen && isAuthenticated && (
          <>
            <motion.div
              key="mobile-account-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16, ease: 'easeOut' }}
              aria-hidden="true"
              onClick={() => setAccountMenuOpen(false)}
              className="md:hidden fixed inset-0 z-40 bg-black/15 dark:bg-black/40 backdrop-blur-[1px]"
            />
            <motion.div
              key="mobile-account-menu"
              ref={accountMenuRef}
              role="menu"
              aria-label="Account navigation"
              initial={{ opacity: 0, y: 10, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.96 }}
              transition={{ duration: 0.18, ease: EASE_OUT_EXPO }}
              className="md:hidden fixed right-3 bottom-[calc(66px+env(safe-area-inset-bottom))] w-60 max-w-[calc(100vw-1.5rem)] bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] shadow-[0_20px_44px_-14px_rgba(21,40,21,0.26)] dark:shadow-[0_20px_44px_-14px_rgba(0,0,0,0.72)] py-2 z-50 origin-bottom-right"
            >
              <div className="px-4 py-2.5 border-b border-[#EAE6DC]/80 dark:border-[#353A41] mb-1">
                <p className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
                  {user.name}
                </p>
                <p className="text-xs text-neutral-500 dark:text-[#B8C0C8] truncate">
                  {user.email}
                </p>
              </div>

              <div className="px-1.5 space-y-0.5">
                {accountMenuItems.map((item) => {
                  const active = currentPage === item.route;
                  return (
                    <button
                      key={item.route}
                      type="button"
                      role="menuitem"
                      onClick={() => handleAccountMenuNavigate(item.route)}
                      className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-medium transition-colors text-left cursor-pointer ${
                        active
                          ? 'bg-[#f1f6ef] dark:bg-[#343B43] text-[#2c5228] dark:text-[#8FE09F] font-semibold'
                          : 'text-neutral-800 dark:text-[#E2E6EA] hover:bg-[#FBF9F4] dark:hover:bg-[#243329] active:bg-[#F2F6EE] dark:active:bg-[#2B3B31] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4]'
                      }`}
                    >
                      <span
                        className={
                          active
                            ? 'text-[#3a6b35] dark:text-[#6DD184]'
                            : 'text-neutral-500 dark:text-[#9AA3AD]'
                        }
                      >
                        {item.icon}
                      </span>
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>

              <div className="border-t border-neutral-100 dark:border-[#353A41] mt-1.5 pt-1.5 px-1.5">
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleAccountLogout}
                  className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 active:bg-red-100/80 dark:active:bg-red-950/60 transition-colors text-left cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Logout</span>
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>

      <nav
        aria-label="Mobile bottom navigation"
        aria-hidden={!navVisible}
        className={`md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#F5F8EF]/96 dark:bg-[#1F2327]/92 backdrop-blur-md border-t border-[#DCE6CF] dark:border-white/[0.08] shadow-[0_-2px_10px_rgba(8,72,45,0.06)] dark:shadow-[0_-10px_28px_rgba(0,0,0,0.45)] pb-[env(safe-area-inset-bottom)] transition-transform duration-250 ease-out will-change-transform motion-reduce:transition-none ${
          navVisible
            ? 'translate-y-0 pointer-events-auto'
            : 'translate-y-full pointer-events-none'
        }`}
      >
        <div className="relative grid grid-cols-4 h-[60px]">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-[3px]"
          >
            <motion.div
              initial={false}
              animate={{
                x: `${indicatorIndex * 100}%`,
                opacity: activeIndex >= 0 ? 1 : 0,
              }}
              transition={SPRING_TACTILE}
              className="w-1/4 h-full flex justify-center"
            >
              <span className="w-9 h-full rounded-b-full bg-[#08482D] dark:bg-[#6DD184]" />
            </motion.div>
          </div>

          {items.map((item) => (
            <button
              key={item.id}
              ref={item.isAccountButton ? accountButtonRef : undefined}
              type="button"
              tabIndex={navVisible ? 0 : -1}
              onClick={item.onClick}
              aria-haspopup={item.isAccountButton && isAuthenticated ? 'menu' : undefined}
              aria-expanded={item.isAccountButton && isAuthenticated ? accountMenuOpen : undefined}
              aria-current={item.isActive ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                item.isActive
                  ? 'text-[#08482D] dark:text-[#8FE09F] font-bold'
                  : 'text-[#5E5E61] dark:text-[#AEB6BE] hover:text-[#101410] dark:hover:text-[#F4F6F4] font-medium'
              }`}
            >
              <span
                className={`flex items-center justify-center px-3.5 py-0.5 rounded-full transition-colors duration-200 ${
                  item.isActive
                    ? 'bg-[#08482D]/[0.09] dark:bg-[#6DD184]/[0.14] text-[#08482D] dark:text-[#8FE09F]'
                    : 'text-[#5E5E61] dark:text-[#AEB6BE]'
                }`}
              >
                {item.icon}
              </span>
              <span className="text-[11px] leading-none whitespace-nowrap">
                {item.label}
              </span>
            </button>
          ))}
        </div>
      </nav>
    </>
  );
};
