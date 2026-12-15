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
import { InteractiveBunnyLogo } from './InteractiveBunnyLogo';
import { BlurText } from './reactbits/BlurText';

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
    selectedProductId,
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
  const [headerVisible, setHeaderVisible] = useState(true);
  const [searchFocused, setSearchFocused] = useState(false);
  const prefersReducedMotion = Boolean(useReducedMotion());

  const accountDropdownRef = useRef<HTMLDivElement>(null);
  const lastScrollYRef = useRef(0);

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
    setHeaderVisible(true);
    lastScrollYRef.current = typeof window !== 'undefined' ? window.scrollY : 0;
  }, [isAuthenticated, currentPage, selectedProductId]);

  useEffect(() => {
    if (currentPage === 'home' || typeof window === 'undefined') return;

    lastScrollYRef.current = window.scrollY;
    let rafId = 0;

    const updateHeaderOnScroll = () => {
      rafId = 0;
      const currentY = Math.max(0, window.scrollY);
      const delta = currentY - lastScrollYRef.current;

      if (currentY <= 20 || accountDropdownOpen || searchFocused) {
        setHeaderVisible(true);
        lastScrollYRef.current = currentY;
        return;
      }

      if (delta > 6 && currentY > 56) {
        setHeaderVisible(false);
        lastScrollYRef.current = currentY;
      } else if (delta < -6) {
        setHeaderVisible(true);
        lastScrollYRef.current = currentY;
      }
    };

    const handleScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(updateHeaderOnScroll);
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', handleScroll);
    };
  }, [currentPage, accountDropdownOpen, searchFocused]);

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

  const rightActions = (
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
  );

  // Landing-page top header line: interactive bunny logo in top-left corner matched horizontally with Install App, Sign In / Account, and Cart
  if (isHomeActive) {
    return (
      <header className="absolute top-3.5 sm:top-5 inset-x-0 px-4 sm:px-6 lg:px-8 z-30 flex items-center justify-between pointer-events-none">
        <div className="pointer-events-auto flex items-center">
          <InteractiveBunnyLogo
            onClick={() => handleNavClick('shop')}
            className="w-11 h-11 sm:w-12 sm:h-12 md:w-14 md:h-14"
          />
        </div>
        <div className="pointer-events-auto flex items-center">
          {rightActions}
        </div>
      </header>
    );
  }

  const isHeaderShown = headerVisible || accountDropdownOpen || searchFocused;

  return (
    <div
      className={`sticky top-0 z-40 will-change-transform transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        isHeaderShown ? 'translate-y-0' : '-translate-y-full pointer-events-none'
      }`}
    >
      <header className="md:border-b md:border-[#DCE6CF] bg-[#F5F8EF]/88 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-14 sm:h-16 flex items-center justify-between gap-3 lg:gap-4">
          {/* Left: Circular Crest protruding ~10% left of category margin + ~15% wider Barely Junk wordmark */}
          <div className="flex items-center shrink-0 md:-ml-2 lg:-ml-5 xl:-ml-5 min-[1360px]:-ml-11 min-[1420px]:-ml-14">
            <button
              type="button"
              onClick={() => handleNavClick('home')}
              aria-label="Barely Junk home"
              className="group flex items-center gap-2.5 md:gap-3 lg:gap-3.5 text-left whitespace-nowrap shrink-0 cursor-pointer rounded-full pr-1 transition-transform duration-150 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D]"
            >
              <span
                className={`relative w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[radial-gradient(circle_at_30%_25%,#ffffff_0%,#f7faf2_85%,#eaf2de_100%)] border border-[#BBD0A1] shadow-[0_6px_14px_-6px_rgba(8,72,45,0.38),inset_0_1px_1px_rgba(255,255,255,0.9)] flex items-center justify-center overflow-hidden shrink-0 ${
                  prefersReducedMotion ? '' : 'bj-crest-float'
                }`}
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
              </span>
              <span className="font-display font-extrabold text-[17px] sm:text-lg md:text-[21px] lg:text-[22.5px] xl:text-[23px] tracking-[-0.025em] md:tracking-[0.015em] lg:tracking-[0.022em] text-[#101410] whitespace-nowrap leading-none inline-flex items-center">
                <BlurText
                  text="Barely Junk"
                  baseDelay={0}
                  delayStep={0.07}
                  continuousWave
                  waveOffset={0}
                />
              </span>
            </button>
          </div>

          {/* Center-Right (Desktop): Shifted ~35% rightward with +10% wider search bar & balanced Home / Categories labels */}
          <div className="hidden md:flex items-center justify-end flex-1 min-w-0 md:pl-4 lg:pl-8 md:pr-2 lg:pr-6 xl:pr-12">
            <div className="flex items-center justify-end gap-4 lg:gap-6 xl:gap-7 w-full max-w-[600px] xl:max-w-[640px]">
              <nav className="flex items-center gap-4 lg:gap-6 xl:gap-7 shrink-0" aria-label="Main navigation">
                <button
                  type="button"
                  onClick={() => handleNavClick('home')}
                  className="relative text-sm whitespace-nowrap shrink-0 cursor-pointer py-1.5 px-0.5 transition-colors duration-150 font-medium text-[#5E5E61] hover:text-[#08482D]"
                >
                  Home
                </button>
                <button
                  type="button"
                  onClick={() => handleNavClick('shop')}
                  className={`relative text-sm whitespace-nowrap shrink-0 cursor-pointer py-1.5 px-0.5 transition-colors duration-150 ${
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
                onFocus={() => setSearchFocused(true)}
                onBlur={() => setSearchFocused(false)}
                className="flex-1 min-w-[155px] lg:min-w-[220px] max-w-[230px] lg:max-w-[345px] xl:max-w-[368px] h-10 flex items-center bg-white border border-[#D6E1C8] rounded-full overflow-hidden focus-within:border-[#08482D] focus-within:shadow-[0_0_0_3px_rgba(8,72,45,0.08)] transition-all duration-150"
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

      {/* Mobile Search Bar (Inline quick search slides with header cleanly) */}
      <div className="md:hidden border-b border-[#DCE6CF] bg-[#F5F8EF]/88 backdrop-blur-md px-4 pb-2.5 pt-0.5">
        <form
          onSubmit={handleSearchSubmit}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => setSearchFocused(false)}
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
    </div>
  );
};
