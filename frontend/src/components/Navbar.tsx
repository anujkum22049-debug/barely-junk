import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  HelpCircle,
  LayoutDashboard,
  LogOut,
  Package,
  Search,
  ShoppingCart,
  User,
  X,
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { EASE_OUT_EXPO, SPRING_TACTILE } from './MotionPrimitives';
import { useStore } from '../context/StoreContext';
import { BRAND_IMAGES } from '../data/products';
import { PageRoute, Product } from '../types';
import { searchProductsByIdentity } from '../../../shared/productSearch.ts';
import { getPackPricing, sortProductsInStockFirst } from '../utils/catalog';
import { preloadMascotAssets } from '../utils/mascotAssets';
import { ProductImage } from './ProductImage';
import { PWAInstallButton } from './PWAInstallButton';
import { ThemeToggle } from './ThemeToggle';
import { InteractiveBunnyLogo } from './InteractiveBunnyLogo';
import { BlurText } from './reactbits/BlurText';

const ACCOUNT_ROUTES: PageRoute[] = [
  'orders',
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
    products,
  } = useStore();

  const [accountDropdownOpen, setAccountDropdownOpen] = useState(false);
  const [localSearch, setLocalSearch] = useState(searchQuery);
  const [headerVisible, setHeaderVisible] = useState(true);
  const [searchFocused, setSearchFocused] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(-1);
  const prefersReducedMotion = Boolean(useReducedMotion());

  const accountDropdownRef = useRef<HTMLDivElement>(null);
  const desktopSearchContainerRef = useRef<HTMLDivElement>(null);
  const mobileSearchContainerRef = useRef<HTMLDivElement>(null);
  const lastScrollYRef = useRef(0);

  useEffect(() => {
    setLocalSearch(searchQuery);
  }, [searchQuery]);

  const liveSearchResults = useMemo(() => {
    const trimmed = localSearch.trim();
    if (trimmed.length < 2) {
      return { items: [] as Product[], totalCount: 0, hasFuzzyOnlyResults: false };
    }
    const activeProducts = products.filter((p) => p.isActive !== false);
    const outcome = searchProductsByIdentity(activeProducts, trimmed);
    const orderedMatches = sortProductsInStockFirst(outcome.matches.map((m) => m.item));
    return {
      items: orderedMatches.slice(0, 5),
      totalCount: outcome.matches.length,
      hasFuzzyOnlyResults: outcome.hasFuzzyOnlyResults,
    };
  }, [localSearch, products]);

  const showSearchSuggestions = searchFocused && localSearch.trim().length >= 2;

  useEffect(() => {
    setActiveSuggestionIdx(-1);
  }, [localSearch]);

  useEffect(() => {
    if (!searchFocused) return;
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      const inDesktop = desktopSearchContainerRef.current?.contains(target);
      const inMobile = mobileSearchContainerRef.current?.contains(target);
      if (!inDesktop && !inMobile) {
        setSearchFocused(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [searchFocused]);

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
    if (
      showSearchSuggestions &&
      activeSuggestionIdx >= 0 &&
      activeSuggestionIdx < liveSearchResults.items.length
    ) {
      const picked = liveSearchResults.items[activeSuggestionIdx];
      setSearchFocused(false);
      navigate('product', { productId: picked.id });
      return;
    }
    const trimmed = localSearch.trim();
    setSearchFocused(false);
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
    if (currentPage === 'shop') {
      setSearchQuery(value);
    } else if (value === '' && searchQuery !== '') {
      setSearchQuery('');
    }
  };

  const handleClearSearch = () => {
    setLocalSearch('');
    setActiveSuggestionIdx(-1);
    if (currentPage === 'shop' && searchQuery !== '') {
      setSearchQuery('');
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (showSearchSuggestions) {
        e.preventDefault();
        setSearchFocused(false);
      } else if (localSearch) {
        e.preventDefault();
        handleClearSearch();
      }
      return;
    }
    if (!showSearchSuggestions || liveSearchResults.items.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveSuggestionIdx((prev) =>
        prev < liveSearchResults.items.length - 1 ? prev + 1 : 0
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveSuggestionIdx((prev) =>
        prev > 0 ? prev - 1 : liveSearchResults.items.length - 1
      );
    }
  };

  const renderSearchSuggestionsPanel = (listboxId: string) => {
    if (!showSearchSuggestions) return null;
    const trimmed = localSearch.trim();
    return (
      <div
        id={listboxId}
        role="listbox"
        aria-label="Matching snacks"
        className="absolute left-0 right-0 top-full mt-1.5 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#DCE6CF] dark:border-[#353A41] shadow-[0_18px_40px_-14px_rgba(8,72,45,0.22)] dark:shadow-[0_18px_40px_-14px_rgba(0,0,0,0.65)] overflow-hidden z-50"
      >
        {liveSearchResults.items.length === 0 ? (
          <div className="px-4 py-3 text-xs text-[#5E5E61] dark:text-[#B8C0C8]">
            No snacks matching <strong className="text-[#101410] dark:text-[#F4F6F4]">“{trimmed}”</strong>
          </div>
        ) : (
          <>
            {liveSearchResults.hasFuzzyOnlyResults && (
              <div className="px-3.5 py-1.5 bg-[#F5F8EF] dark:bg-[#2F343B] border-b border-[#EAE6DC] dark:border-[#353A41] text-[11px] font-medium text-[#08482D] dark:text-[#8FE09F]">
                Closest matches for “{trimmed}”
              </div>
            )}
            <div className="divide-y divide-[#F2EFE8] dark:divide-[#383F47]">
              {liveSearchResults.items.map((prod, idx) => {
                const pricing = getPackPricing(prod, prod.defaultSize);
                const highlighted = idx === activeSuggestionIdx;
                return (
                  <button
                    key={prod.id}
                    type="button"
                    role="option"
                    aria-selected={highlighted}
                    onMouseDown={(ev) => ev.preventDefault()}
                    onClick={() => {
                      setSearchFocused(false);
                      navigate('product', { productId: prod.id });
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                      highlighted
                        ? 'bg-[#F5F8EF] dark:bg-[#343A42]'
                        : 'hover:bg-[#FBF9F4] dark:hover:bg-[#2E3339]'
                    }`}
                  >
                    <div className="w-10 h-10 rounded-lg bg-[#FBF9F4] dark:bg-white border border-[#EAE5D9] dark:border-[#454C56] p-1 shrink-0">
                      <ProductImage
                        src={prod.image}
                        alt={prod.name}
                        className="w-full h-full object-contain mix-blend-multiply dark:mix-blend-normal"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-display text-xs sm:text-sm font-semibold text-[#101410] dark:text-[#F4F6F4] truncate">
                        {prod.name}
                      </p>
                      <p className="text-[11px] text-[#5E5E61] dark:text-[#B8C0C8] truncate">
                        {prod.category}
                        {prod.subcategory ? ` · ${prod.subcategory}` : ''}
                      </p>
                    </div>
                    <span className="text-xs font-bold text-[#08482D] dark:text-[#8FE09F] tabular-nums shrink-0">
                      ₹{pricing?.price ?? 0}
                    </span>
                  </button>
                );
              })}
            </div>
            {liveSearchResults.totalCount > liveSearchResults.items.length && (
              <button
                type="button"
                onMouseDown={(ev) => ev.preventDefault()}
                onClick={() => {
                  setSearchFocused(false);
                  setSearchQuery(trimmed);
                  navigate('shop', { category: 'All', search: trimmed });
                }}
                className="w-full px-3.5 py-2 bg-[#FBF9F4] dark:bg-[#2E3339] hover:bg-[#F5F8EF] dark:hover:bg-[#363C44] border-t border-[#EAE6DC] dark:border-[#353A41] text-xs font-display font-semibold text-[#08482D] dark:text-[#8FE09F] text-center cursor-pointer transition-colors"
              >
                View all {liveSearchResults.totalCount} results for “{trimmed}”
              </button>
            )}
          </>
        )}
      </div>
    );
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
          className="absolute right-0 mt-2 w-60 max-w-[calc(100vw-2rem)] bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] shadow-[0_20px_44px_-16px_rgba(21,40,21,0.2)] dark:shadow-[0_20px_44px_-16px_rgba(0,0,0,0.68)] py-2 z-50 origin-top-right"
        >
          <div className="px-4 py-2.5 border-b border-[#EAE6DC]/80 dark:border-[#353A41] mb-1">
            <p className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
              {user.name}
            </p>
            <p className="text-xs text-neutral-500 dark:text-[#B8C0C8] truncate">{user.email}</p>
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
                      ? 'bg-[#f1f6ef] dark:bg-[#343B43] text-[#2c5228] dark:text-[#8FE09F] font-semibold'
                      : 'text-neutral-800 dark:text-[#E2E6EA] hover:bg-[#FBF9F4] dark:hover:bg-[#243329] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4]'
                  }`}
                >
                  <span className={active ? 'text-[#3a6b35] dark:text-[#6DD184]' : 'text-neutral-500 dark:text-[#9AA3AD]'}>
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
              onClick={handleLogoutClick}
              className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors text-left cursor-pointer"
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
    <div className="flex items-center gap-2.5 sm:gap-4 md:gap-5 shrink-0">
      <ThemeToggle />
      <PWAInstallButton />
      {isAuthenticated ? (
        <div className="relative hidden md:block" ref={accountDropdownRef}>
          <button
            type="button"
            onClick={() => setAccountDropdownOpen((prev) => !prev)}
            aria-haspopup="menu"
            aria-expanded={accountDropdownOpen}
            aria-label="Account menu"
            className={`relative inline-flex items-center gap-1.5 py-1.5 px-1 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] ${
              accountDropdownOpen || isAccountActive
                ? 'font-bold text-[#08482D] dark:text-[#8FE09F]'
                : 'font-medium text-[#5E5E61] dark:text-[#CCD3DA] hover:text-[#08482D] dark:hover:text-[#8FE09F]'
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
              <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D] dark:bg-[#6DD184]" />
            )}
          </button>

          {accountDropdownMenu}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => handleNavClick('auth')}
          onPointerEnter={() => void preloadMascotAssets(false)}
          onFocus={() => void preloadMascotAssets(false)}
          aria-label="Sign in"
          className={`relative hidden md:inline-flex items-center gap-1.5 py-1.5 px-1 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] ${
            currentPage === 'auth'
              ? 'font-bold text-[#08482D] dark:text-[#8FE09F]'
              : 'font-medium text-[#5E5E61] dark:text-[#CCD3DA] hover:text-[#08482D] dark:hover:text-[#8FE09F]'
          }`}
        >
          <User className="w-4 h-4 shrink-0" />
          <span className="hidden sm:inline">Sign In</span>
          {currentPage === 'auth' && (
            <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D] dark:bg-[#6DD184]" />
          )}
        </button>
      )}

      <button
        type="button"
        onClick={openCartDrawer}
        aria-label={`Shopping cart with ${itemCount} items`}
        className={`relative inline-flex items-center gap-1.5 py-1.5 px-1 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] ${
          currentPage === 'cart' || currentPage === 'checkout'
            ? 'font-bold text-[#08482D] dark:text-[#8FE09F]'
            : 'font-medium text-[#5E5E61] dark:text-[#CCD3DA] hover:text-[#08482D] dark:hover:text-[#8FE09F]'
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
              className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#08482D] dark:bg-[#2E8B57] text-white text-[10.5px] font-bold flex items-center justify-center tabular-nums leading-none"
            >
              {itemCount}
            </motion.span>
          )}
        </AnimatePresence>
        {(currentPage === 'cart' || currentPage === 'checkout') && (
          <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D] dark:bg-[#6DD184]" />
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
      <header className="md:border-b md:border-[#DCE6CF] dark:md:border-white/[0.08] bg-[#F5F8EF]/88 dark:bg-[#1F2327]/88 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-14 sm:h-16 flex items-center justify-between gap-3 lg:gap-4">
          {/* Left: Circular Crest protruding ~10% left of category margin + ~15% wider Barely Junk wordmark */}
          <div className="flex items-center shrink-0 md:-ml-2 lg:-ml-5 xl:-ml-5 min-[1360px]:-ml-11 min-[1420px]:-ml-14">
            <button
              type="button"
              onClick={() => handleNavClick('home')}
              aria-label="Barely Junk home"
              className="group flex items-center gap-2.5 md:gap-3 lg:gap-3.5 text-left whitespace-nowrap shrink-0 cursor-pointer rounded-full pr-1 transition-transform duration-150 active:scale-[0.97] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184]"
            >
              <span
                className={`relative w-10 h-10 sm:w-11 sm:h-11 rounded-full bg-[radial-gradient(circle_at_30%_25%,#ffffff_0%,#f7faf2_85%,#eaf2de_100%)] dark:bg-[radial-gradient(circle_at_30%_25%,#343940_0%,#262A2F_85%,#1E2125_100%)] border border-[#BBD0A1] dark:border-white/15 shadow-[0_6px_14px_-6px_rgba(8,72,45,0.38),inset_0_1px_1px_rgba(255,255,255,0.9)] dark:shadow-[0_6px_16px_-6px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.12)] flex items-center justify-center overflow-hidden shrink-0 ${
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
                  className="w-[94%] h-[94%] translate-y-[1%] object-contain mix-blend-multiply dark:mix-blend-screen dark:invert brightness-[1.04] contrast-[1.08] dark:brightness-[1.08] dark:contrast-[1.15] transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105"
                />
              </span>
              <span className="font-display font-extrabold text-[17px] sm:text-lg md:text-[21px] lg:text-[22.5px] xl:text-[23px] tracking-[-0.025em] md:tracking-[0.015em] lg:tracking-[0.022em] text-[#101410] dark:text-[#F4F6F4] whitespace-nowrap leading-none inline-flex items-center">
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
                  className="relative text-sm whitespace-nowrap shrink-0 cursor-pointer py-1.5 px-0.5 transition-colors duration-150 font-medium text-[#5E5E61] dark:text-[#CCD3DA] hover:text-[#08482D] dark:hover:text-[#8FE09F]"
                >
                  Home
                </button>
                <button
                  type="button"
                  onClick={() => handleNavClick('shop')}
                  className={`relative text-sm whitespace-nowrap shrink-0 cursor-pointer py-1.5 px-0.5 transition-colors duration-150 ${
                    isShopActive
                      ? 'font-bold text-[#08482D] dark:text-[#8FE09F]'
                      : 'font-medium text-[#5E5E61] dark:text-[#CCD3DA] hover:text-[#08482D] dark:hover:text-[#8FE09F]'
                  }`}
                >
                  Categories
                  {isShopActive && (
                    <motion.span
                      layoutId="navbar-active-indicator"
                      transition={SPRING_TACTILE}
                      className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D] dark:bg-[#6DD184]"
                    />
                  )}
                </button>
              </nav>

              <div
                ref={desktopSearchContainerRef}
                className="relative flex-1 min-w-[155px] lg:min-w-[220px] max-w-[230px] lg:max-w-[345px] xl:max-w-[368px]"
              >
                <form
                  onSubmit={handleSearchSubmit}
                  onFocus={() => setSearchFocused(true)}
                  className="w-full h-10 flex items-center bg-white dark:bg-[#212529] border border-[#D6E1C8] dark:border-white/[0.1] rounded-full overflow-hidden focus-within:border-[#08482D] dark:focus-within:border-[#6DD184]/65 focus-within:shadow-[0_0_0_3px_rgba(8,72,45,0.08)] dark:focus-within:shadow-[0_0_0_3px_rgba(109,209,132,0.14)] transition-all duration-150"
                >
                  <input
                    type="text"
                    role="combobox"
                    aria-expanded={showSearchSuggestions}
                    aria-controls="desktop-search-suggestions"
                    aria-autocomplete="list"
                    value={localSearch}
                    onChange={(e) => handleSearchChange(e.target.value)}
                    onKeyDown={handleSearchKeyDown}
                    placeholder="Search makhana, chips..."
                    aria-label="Search Barely Junk products"
                    className="flex-1 pl-4 pr-1 py-2 text-sm text-[#101410] dark:text-[#F4F6F4] placeholder:text-[#5E5E61]/75 dark:placeholder:text-[#9AA3AD] bg-transparent focus:outline-none min-w-0"
                  />
                  {localSearch && (
                    <button
                      type="button"
                      onClick={handleClearSearch}
                      aria-label="Clear search"
                      className="p-1.5 mr-0.5 text-[#5E5E61] dark:text-[#B8C0C8] hover:text-[#101410] dark:hover:text-[#F4F6F4] cursor-pointer shrink-0 flex items-center justify-center rounded-full"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <motion.button
                    type="submit"
                    aria-label="Submit search"
                    whileTap={{ scale: 0.94 }}
                    className="h-full px-3.5 bg-[#08482D] dark:bg-[#2E8B57] hover:bg-[#063822] dark:hover:bg-[#369D63] text-white transition-colors cursor-pointer shrink-0 flex items-center justify-center"
                  >
                    <Search className="w-4 h-4" />
                  </motion.button>
                </form>
                {renderSearchSuggestionsPanel('desktop-search-suggestions')}
              </div>
            </div>
          </div>

          {/* Right: Desktop has ThemeToggle left of Install App + Account + Cart; Mobile replaces Account with ThemeToggle */}
          <div className="flex items-center gap-2.5 sm:gap-4 md:gap-5 shrink-0">
            <ThemeToggle />
            <PWAInstallButton />
            {isAuthenticated ? (
              <div className="relative hidden md:block" ref={accountDropdownRef}>
                <button
                  type="button"
                  onClick={() => setAccountDropdownOpen((prev) => !prev)}
                  aria-haspopup="menu"
                  aria-expanded={accountDropdownOpen}
                  aria-label="Account menu"
                  className={`relative inline-flex items-center gap-1.5 py-1.5 px-1 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] ${
                    accountDropdownOpen || isAccountActive
                      ? 'font-bold text-[#08482D] dark:text-[#8FE09F]'
                      : 'font-medium text-[#5E5E61] dark:text-[#CCD3DA] hover:text-[#08482D] dark:hover:text-[#8FE09F]'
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
                    <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D] dark:bg-[#6DD184]" />
                  )}
                </button>

                {accountDropdownMenu}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => handleNavClick('auth')}
                onPointerEnter={() => void preloadMascotAssets(false)}
                onFocus={() => void preloadMascotAssets(false)}
                aria-label="Sign in"
                className={`relative hidden md:inline-flex items-center gap-1.5 py-1.5 px-1 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] ${
                  currentPage === 'auth'
                    ? 'font-bold text-[#08482D] dark:text-[#8FE09F]'
                    : 'font-medium text-[#5E5E61] dark:text-[#CCD3DA] hover:text-[#08482D] dark:hover:text-[#8FE09F]'
                }`}
              >
                <User className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">Sign In</span>
                {currentPage === 'auth' && (
                  <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D] dark:bg-[#6DD184]" />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={openCartDrawer}
              aria-label={`Shopping cart with ${itemCount} items`}
              className={`relative inline-flex items-center gap-1.5 py-1.5 px-1 text-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] ${
                currentPage === 'cart' || currentPage === 'checkout'
                  ? 'font-bold text-[#08482D] dark:text-[#8FE09F]'
                  : 'font-medium text-[#5E5E61] dark:text-[#CCD3DA] hover:text-[#08482D] dark:hover:text-[#8FE09F]'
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
                    className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#08482D] dark:bg-[#2E8B57] text-white text-[10.5px] font-bold flex items-center justify-center tabular-nums leading-none"
                  >
                    {itemCount}
                  </motion.span>
                )}
              </AnimatePresence>
              {(currentPage === 'cart' || currentPage === 'checkout') && (
                <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#08482D] dark:bg-[#6DD184]" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Search Bar (Inline quick search slides with header cleanly) */}
      <div className="md:hidden border-b border-[#DCE6CF] dark:border-[#353A41] bg-[#F5F8EF]/88 dark:bg-[#1F2327]/92 backdrop-blur-md px-4 pb-2.5 pt-0.5">
        <div ref={mobileSearchContainerRef} className="relative">
          <form
            onSubmit={handleSearchSubmit}
            onFocus={() => setSearchFocused(true)}
            className="h-10 flex items-center bg-white dark:bg-[#22262B] border border-[#D6E1C8] dark:border-[#454C56] rounded-full overflow-hidden focus-within:border-[#08482D] dark:focus-within:border-[#6DD184] transition-colors shadow-[0_4px_12px_-8px_rgba(8,72,45,0.12)] dark:shadow-none"
          >
            <span className="pl-3.5 text-[#5E5E61] dark:text-[#9AA3AD] shrink-0">
              <Search className="w-4 h-4" />
            </span>
            <input
              type="text"
              role="combobox"
              aria-expanded={showSearchSuggestions}
              aria-controls="mobile-search-suggestions"
              aria-autocomplete="list"
              value={localSearch}
              onChange={(e) => handleSearchChange(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="Search makhana, chips, cookies..."
              aria-label="Search Barely Junk products"
              className="flex-1 px-2.5 py-2 text-sm text-[#101410] dark:text-[#F4F6F4] placeholder:text-[#5E5E61]/75 dark:placeholder:text-[#9AA3AD] bg-transparent focus:outline-none min-w-0"
            />
            {localSearch && (
              <button
                type="button"
                onClick={handleClearSearch}
                aria-label="Clear mobile search"
                className="p-1.5 mr-0.5 text-[#5E5E61] dark:text-[#B8C0C8] hover:text-[#101410] dark:hover:text-[#F4F6F4] cursor-pointer shrink-0 flex items-center justify-center rounded-full"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
            {localSearch.trim() && (
              <button
                type="submit"
                className="h-full px-4 bg-[#08482D] dark:bg-[#2E8B57] text-white text-xs font-display font-semibold cursor-pointer shrink-0"
              >
                Go
              </button>
            )}
          </form>
          {renderSearchSuggestionsPanel('mobile-search-suggestions')}
        </div>
      </div>
    </div>
  );
};
