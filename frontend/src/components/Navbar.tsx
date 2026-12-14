import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  HelpCircle,
  LayoutDashboard,
  LogOut,
  Package,
  RotateCcw,
  Search,
  ShoppingCart,
  User,
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { EASE_OUT_EXPO, SPRING_TACTILE } from './MotionPrimitives';
import { useStore } from '../context/StoreContext';
import { BRAND_IMAGES } from '../data/products';
import { PageRoute } from '../types';
import { PWAInstallButton } from './PWAInstallButton';
import { BlurText } from './reactbits/BlurText';
import { Button } from './ui/button';

const ACCOUNT_ROUTES: PageRoute[] = [
  'orders',
  'reorder',
  'addresses',
  'support',
  'account',
  'admin',
];

export const Navbar: React.FC = () => {
  const {
    currentPage,
    navigate,
    itemCount,
    isAuthenticated,
    user,
    logout,
    searchQuery,
    setSearchQuery,
    openCartDrawer,
  } = useStore();

  const [accountDropdownOpen, setAccountDropdownOpen] = useState(false);
  const [localSearch, setLocalSearch] = useState(searchQuery);
  const prefersReducedMotion = Boolean(useReducedMotion());

  const accountDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setLocalSearch(searchQuery);
  }, [searchQuery]);

  useEffect(() => {
    if (!accountDropdownOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (
        accountDropdownRef.current &&
        !accountDropdownRef.current.contains(event.target as Node)
      ) {
        setAccountDropdownOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setAccountDropdownOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [accountDropdownOpen]);

  useEffect(() => {
    setAccountDropdownOpen(false);
  }, [isAuthenticated, currentPage]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = localSearch.trim();
    setSearchQuery(trimmed);
    navigate('shop', { category: 'All', search: trimmed });
  };

  const handleNavClick = (page: PageRoute) => {
    setAccountDropdownOpen(false);
    if (page === 'shop') {
      navigate('shop', { category: 'All', search: '' });
      return;
    }
    navigate(page);
  };

  const handleSearchChange = (value: string) => {
    setLocalSearch(value);
    if (value === '' && currentPage === 'shop' && searchQuery !== '') {
      setSearchQuery('');
    }
  };

  const handleLogoutClick = () => {
    setAccountDropdownOpen(false);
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
    { label: 'Reorder', route: 'reorder', icon: <RotateCcw className="w-4 h-4" /> },
    {
      label: 'Help & Support',
      route: 'support',
      icon: <HelpCircle className="w-4 h-4" />,
    },
    { label: 'Profile / Address', route: 'account', icon: <User className="w-4 h-4" /> },
  ];

  const isAccountActive =
    ACCOUNT_ROUTES.includes(currentPage) || (!isAuthenticated && currentPage === 'auth');

  const isHomeActive = currentPage === 'home';
  const isShopActive = currentPage === 'shop' || currentPage === 'product';

  const accountDropdownMenu = (
    <AnimatePresence>
      {accountDropdownOpen && (
        <motion.div
          role="menu"
          aria-label="Account navigation"
          initial={{ opacity: 0, y: -6, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.97 }}
          transition={{ duration: 0.16, ease: EASE_OUT_EXPO }}
          className="absolute right-0 mt-2 w-60 max-w-[calc(100vw-2rem)] bg-white rounded-2xl border border-[#EAE5D9] shadow-[0_20px_44px_-16px_rgba(21,40,21,0.2)] py-2 z-50 origin-top-right"
        >
          <div className="px-4 py-2.5 border-b border-[#EAE6DC]/80 mb-1">
            <p className="font-display text-sm font-bold text-[#1D3F1E] truncate">
              {user.name}
            </p>
            <p className="text-xs text-neutral-500 truncate">{user.email}</p>
          </div>

          <div className="px-1.5 space-y-0.5">
            {accountMenuItems.map((item) => {
              const active = currentPage === item.route;
              return (
                <button
                  key={item.route}
                  type="button"
                  role="menuitem"
                  onClick={() => handleNavClick(item.route)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-medium transition-colors text-left cursor-pointer ${
                    active
                      ? 'bg-[#f1f6ef] text-[#2c5228] font-semibold'
                      : 'text-neutral-800 hover:bg-[#FBF9F4] hover:text-[#1D3F1E]'
                  }`}
                >
                  <span className={active ? 'text-[#3a6b35]' : 'text-neutral-500'}>
                    {item.icon}
                  </span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="border-t border-neutral-100 mt-1.5 pt-1.5 px-1.5">
            <button
              type="button"
              role="menuitem"
              onClick={handleLogoutClick}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-semibold text-red-600 hover:bg-red-50 transition-colors text-left cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Logout</span>
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  // Minimal landing-page top bar: only Install App pill in top-right corner, scrolling with the page
  if (isHomeActive) {
    return (
      <header className="absolute top-3.5 right-4 sm:top-5 sm:right-6 lg:right-8 z-30 flex items-center pointer-events-auto">
        <PWAInstallButton variant="landing" />
      </header>
    );
  }

  return (
    <>
      <header className="sticky top-0 z-40 backdrop-blur-md md:border-b md:border-[#DCE6CF] bg-[#F5F8EF]/95 transition-colors">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-14 sm:h-16 flex items-center justify-between gap-3 lg:gap-6">
          {/* Left: 3D Mini Medallion Crest + Animated Wordmark */}
          <div className="flex items-center shrink-0">
            <motion.button
              type="button"
              whileHover={prefersReducedMotion ? undefined : { scale: 1.02 }}
              whileTap={{ scale: 0.97 }}
              onClick={() => handleNavClick('home')}
              className="group flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 cursor-pointer rounded-full pr-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D]"
            >
              <motion.span
                animate={
                  prefersReducedMotion
                    ? undefined
                    : { rotateY: [-8, 8, -8], y: [-1, 1, -1] }
                }
                transition={{ duration: 5.5, repeat: Infinity, ease: 'easeInOut' }}
                style={{ perspective: 400 }}
                className="relative w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[radial-gradient(circle_at_30%_25%,#ffffff_0%,#f7faf2_85%,#eaf2de_100%)] border border-[#BBD0A1] shadow-[0_6px_14px_-6px_rgba(8,72,45,0.38),inset_0_1px_1px_rgba(255,255,255,0.9)] flex items-center justify-center overflow-hidden shrink-0"
              >
                <img
                  src={BRAND_IMAGES.logo}
                  alt="Barely Junk logo"
                  width={44}
                  height={44}
                  loading="eager"
                  decoding="async"
                  className="w-[94%] h-[94%] translate-y-[1%] object-contain mix-blend-multiply brightness-[1.04] contrast-[1.08] transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105"
                />
              </motion.span>
              <span className="font-display font-extrabold text-[17px] sm:text-lg md:text-[20px] tracking-[-0.025em] text-[#101410] whitespace-nowrap leading-none">
                <BlurText
                  text="Barely Junk"
                  baseDelay={0}
                  delayStep={0.07}
                  continuousWave
                  waveOffset={0}
                />
              </span>
            </motion.button>
          </div>

          {/* Center-Left (Desktop): Shifted ~45% leftward into vacant space beside Barely Junk */}
          <div className="hidden md:flex items-center justify-start flex-1 min-w-0 pl-5 lg:pl-12 pr-2 lg:pr-4">
            <div className="flex items-center justify-start gap-5 lg:gap-7 w-full max-w-xl">
              <nav className="flex items-center gap-5 lg:gap-6 shrink-0" aria-label="Main navigation">
                <button
                  type="button"
                  onClick={() => handleNavClick('home')}
                  className="relative text-sm whitespace-nowrap shrink-0 cursor-pointer py-1.5 transition-colors duration-150 font-medium text-[#5E5E61] hover:text-[#08482D]"
                >
                  Home
                </button>
                <button
                  type="button"
                  onClick={() => handleNavClick('shop')}
                  className={`relative text-sm whitespace-nowrap shrink-0 cursor-pointer py-1.5 transition-colors duration-150 ${
                    isShopActive
                      ? 'font-bold text-[#08482D]'
                      : 'font-medium text-[#5E5E61] hover:text-[#08482D]'
                  }`}
                >
                  Categories
                  {isShopActive && (
                    <motion.span
                      layoutId="navbar-active-indicator"
                      transition={SPRING_TACTILE}
                      className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D]"
                    />
                  )}
                </button>
              </nav>

              <form
                onSubmit={handleSearchSubmit}
                className="flex-1 min-w-[190px] max-w-[290px] lg:max-w-[330px] h-10 flex items-center bg-white border border-[#D6E1C8] rounded-full overflow-hidden focus-within:border-[#08482D] focus-within:shadow-[0_0_0_3px_rgba(8,72,45,0.08)] transition-all duration-150"
              >
                <input
                  type="search"
                  value={localSearch}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  placeholder="Search makhana, chips..."
                  aria-label="Search Barely Junk products"
                  className="flex-1 pl-4 pr-2 py-2 text-sm text-[#101410] placeholder:text-[#5E5E61]/75 bg-transparent focus:outline-none min-w-0"
                />
                <motion.button
                  type="submit"
                  aria-label="Submit search"
                  whileTap={{ scale: 0.94 }}
                  className="h-full px-3.5 bg-[#08482D] hover:bg-[#063822] text-white transition-colors cursor-pointer shrink-0 flex items-center justify-center"
                >
                  <Search className="w-4 h-4" />
                </motion.button>
              </form>
            </div>
          </div>

          {/* Right: Clean Text Actions matching Home & Categories (Install App, Sign In / Account & Cart) */}
          <div className="flex items-center gap-3 sm:gap-5 shrink-0">
            <PWAInstallButton />
            {isAuthenticated ? (
              <div className="relative" ref={accountDropdownRef}>
                <button
                  type="button"
                  onClick={() => setAccountDropdownOpen((prev) => !prev)}
                  aria-haspopup="menu"
                  aria-expanded={accountDropdownOpen}
                  aria-label="Account menu"
                  className={`relative inline-flex items-center gap-1.5 py-1.5 px-1 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] ${
                    accountDropdownOpen || isAccountActive
                      ? 'font-bold text-[#08482D]'
                      : 'font-medium text-[#5E5E61] hover:text-[#08482D]'
                  }`}
                >
                  <User className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">Account</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform duration-200 ${
                      accountDropdownOpen ? 'rotate-180' : ''
                    }`}
                  />
                  {isAccountActive && (
                    <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D]" />
                  )}
                </button>

                {accountDropdownMenu}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => handleNavClick('auth')}
                aria-label="Sign in"
                className={`relative inline-flex items-center gap-1.5 py-1.5 px-1 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] ${
                  currentPage === 'auth'
                    ? 'font-bold text-[#08482D]'
                    : 'font-medium text-[#5E5E61] hover:text-[#08482D]'
                }`}
              >
                <User className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">Sign In</span>
                {currentPage === 'auth' && (
                  <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D]" />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={openCartDrawer}
              aria-label={`Shopping cart with ${itemCount} items`}
              className={`relative inline-flex items-center gap-1.5 py-1.5 px-1 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] ${
                currentPage === 'cart' || currentPage === 'checkout'
                  ? 'font-bold text-[#08482D]'
                  : 'font-medium text-[#5E5E61] hover:text-[#08482D]'
              }`}
            >
              <ShoppingCart className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">Cart</span>
              <AnimatePresence mode="popLayout" initial={false}>
                {itemCount > 0 && (
                  <motion.span
                    key={itemCount}
                    initial={{ scale: 0.7, opacity: 0.6 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={SPRING_TACTILE}
                    className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#08482D] text-white text-[10.5px] font-bold flex items-center justify-center tabular-nums leading-none"
                  >
                    {itemCount}
                  </motion.span>
                )}
              </AnimatePresence>
              {(currentPage === 'cart' || currentPage === 'checkout') && (
                <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D]" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Search Bar (Inline quick search matching Mint Studio surface) */}
      <div className="md:hidden border-b border-[#DCE6CF] bg-[#F5F8EF] px-4 pb-3 pt-0.5">
        <form
          onSubmit={handleSearchSubmit}
          className="h-10 flex items-center bg-white border border-[#D6E1C8] rounded-full overflow-hidden focus-within:border-[#08482D] transition-colors shadow-[0_4px_12px_-8px_rgba(8,72,45,0.12)]"
        >
          <span className="pl-3.5 text-[#5E5E61] shrink-0">
            <Search className="w-4 h-4" />
          </span>
          <input
            type="search"
            value={localSearch}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Search makhana, chips, cookies..."
            aria-label="Search Barely Junk products"
            className="flex-1 px-2.5 py-2 text-sm text-[#101410] placeholder:text-[#5E5E61]/75 bg-transparent focus:outline-none min-w-0"
          />
          {localSearch.trim() && (
            <button
              type="submit"
              className="h-full px-4 bg-[#08482D] text-white text-xs font-display font-semibold cursor-pointer shrink-0"
            >
              Go
            </button>
          )}
        </form>
      </div>
    </>
  );
};
