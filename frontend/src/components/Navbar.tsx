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
  Star,
  User,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { EASE_OUT_EXPO, SPRING_TACTILE } from './MotionPrimitives';
import { useStore } from '../context/StoreContext';
import { BRAND_IMAGES } from '../data/products';
import { PageRoute } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

const ACCOUNT_ROUTES: PageRoute[] = [
  'orders',
  'reorder',
  'addresses',
  'reviews',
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
    { label: 'My Ratings', route: 'reviews', icon: <Star className="w-4 h-4" /> },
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

  return (
    <>
      <header className="sticky top-0 z-40 bg-[#FBF9F4]/92 backdrop-blur-md border-b border-[#EAE5D9]">
        <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 h-14 md:h-16 flex items-center justify-between gap-2 sm:gap-3 lg:gap-4">
          {/* Left: Brand Logo */}
          <div className="flex items-center shrink-0">
            <motion.button
              type="button"
              whileTap={{ scale: 0.97 }}
              onClick={() => handleNavClick('home')}
              className="group flex items-center gap-2 text-left whitespace-nowrap shrink-0 cursor-pointer rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3a6b35]"
            >
              <img
                src={BRAND_IMAGES.logo}
                alt="Barely Junk logo"
                width={40}
                height={40}
                loading="eager"
                decoding="async"
                className="w-8 h-8 sm:w-9 sm:h-9 md:w-10 md:h-10 object-contain mix-blend-multiply transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-105 shrink-0"
              />
              <span className="font-display font-extrabold text-[16px] sm:text-lg md:text-xl tracking-tight text-[#152815] whitespace-nowrap leading-none">
                Barely Junk
              </span>
            </motion.button>
          </div>

          {/* Center-Right (Desktop): Home, Categories & Compact Search Bar */}
          <div className="hidden md:flex items-center justify-end flex-1 min-w-0 pr-1 lg:pr-2">
            <div className="flex items-center justify-end gap-5 lg:gap-7 w-full">
              <nav className="flex items-center gap-5 lg:gap-7 shrink-0" aria-label="Main navigation">
                <button
                  type="button"
                  onClick={() => handleNavClick('home')}
                  className={`relative text-sm whitespace-nowrap shrink-0 cursor-pointer py-1.5 transition-colors duration-150 ${
                    isHomeActive
                      ? 'font-bold text-[#1D3F1E]'
                      : 'font-medium text-neutral-600 hover:text-[#1D3F1E]'
                  }`}
                >
                  Home
                  {isHomeActive && (
                    <motion.span
                      layoutId="navbar-active-indicator"
                      transition={SPRING_TACTILE}
                      className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#3a6b35]"
                    />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => handleNavClick('shop')}
                  className={`relative text-sm whitespace-nowrap shrink-0 cursor-pointer py-1.5 transition-colors duration-150 ${
                    isShopActive
                      ? 'font-bold text-[#1D3F1E]'
                      : 'font-medium text-neutral-600 hover:text-[#1D3F1E]'
                  }`}
                >
                  Categories
                  {isShopActive && (
                    <motion.span
                      layoutId="navbar-active-indicator"
                      transition={SPRING_TACTILE}
                      className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[#3a6b35]"
                    />
                  )}
                </button>
              </nav>

              <form
                onSubmit={handleSearchSubmit}
                className="w-full max-w-[200px] lg:max-w-[260px] xl:max-w-[280px] flex items-center bg-white border border-[#E5DEC9] rounded-xl overflow-hidden focus-within:border-[#3a6b35] focus-within:shadow-[0_0_0_3px_rgba(58,107,53,0.09)] transition-all duration-150"
              >
                <input
                  type="search"
                  value={localSearch}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  placeholder="Search makhana, chips..."
                  aria-label="Search Barely Junk products"
                  className="flex-1 px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 bg-transparent focus:outline-none min-w-0"
                />
                <motion.button
                  type="submit"
                  aria-label="Submit search"
                  whileTap={{ scale: 0.94 }}
                  className="px-3 py-2 bg-[#3a6b35] hover:bg-[#2c5228] text-white transition-colors cursor-pointer shrink-0"
                >
                  <Search className="w-4 h-4" />
                </motion.button>
              </form>
            </div>
          </div>

          {/* Right: PWA Install, Sign In / Account Dropdown & Cart */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <PWAInstallButton />
            {isAuthenticated ? (
              <div className="relative" ref={accountDropdownRef}>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.97 }}
                  onClick={() => setAccountDropdownOpen((prev) => !prev)}
                  aria-haspopup="menu"
                  aria-expanded={accountDropdownOpen}
                  aria-label="Account menu"
                  className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    accountDropdownOpen || isAccountActive
                      ? 'bg-[#e8f0e6] text-[#234d1d]'
                      : 'text-[#152815] hover:bg-[#EFEAE0]'
                  }`}
                >
                  <User className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">Account</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform duration-200 ${
                      accountDropdownOpen ? 'rotate-180' : ''
                    }`}
                  />
                </motion.button>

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
              </div>
            ) : (
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={() => handleNavClick('auth')}
                className={`inline-flex items-center gap-2 px-3 py-2 rounded-xl text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  currentPage === 'auth'
                    ? 'bg-[#e8f0e6] text-[#234d1d]'
                    : 'text-[#152815] hover:bg-[#EFEAE0]'
                }`}
              >
                <User className="w-4 h-4" />
                <span className="hidden sm:inline">Sign In</span>
              </motion.button>
            )}

            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={openCartDrawer}
              aria-label={`Shopping cart with ${itemCount} items`}
              className={`relative inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-3.5 py-2 rounded-xl text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                currentPage === 'cart' || currentPage === 'checkout'
                  ? 'bg-[#1D3F1E] text-white'
                  : 'bg-[#EFE9DA] hover:bg-[#E5DEC9] text-[#1D3F1E]'
              }`}
            >
              <ShoppingCart className="w-4 h-4" />
              <span className="hidden sm:inline">Cart</span>
              <AnimatePresence mode="popLayout" initial={false}>
                {itemCount > 0 && (
                  <motion.span
                    key={itemCount}
                    initial={{ scale: 0.7, opacity: 0.6 }}
                    animate={{ scale: 1, opacity: 1 }}
                    transition={SPRING_TACTILE}
                    className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#3a6b35] text-white text-[11px] font-bold flex items-center justify-center tabular-nums leading-none"
                  >
                    {itemCount}
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>
          </div>
        </div>
      </header>

      {/* Mobile Search Bar (Inline quick search without hamburger drawer) */}
      <div className="md:hidden bg-[#FBF9F4] border-b border-[#EAE5D9] px-4 py-2">
        <form
          onSubmit={handleSearchSubmit}
          className="flex items-center bg-white border border-[#E5DEC9] rounded-xl overflow-hidden focus-within:border-[#3a6b35] transition-colors"
        >
          <span className="pl-3 text-neutral-500 shrink-0">
            <Search className="w-4 h-4" />
          </span>
          <input
            type="search"
            value={localSearch}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder="Search makhana, chips, namkeen..."
            aria-label="Search Barely Junk products"
            className="flex-1 px-2.5 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 bg-transparent focus:outline-none min-w-0"
          />
          {localSearch.trim() && (
            <button
              type="submit"
              className="px-3 py-2 bg-[#3a6b35] text-white text-xs font-semibold cursor-pointer shrink-0"
            >
              Go
            </button>
          )}
        </form>
      </div>
    </>
  );
};
