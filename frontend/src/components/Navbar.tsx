import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  HelpCircle,
  LayoutDashboard,
  LogOut,
  MapPin,
  Package,
  RotateCcw,
  Search,
  ShoppingCart,
  Star,
  User,
} from 'lucide-react';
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
    { label: 'My Addresses', route: 'addresses', icon: <MapPin className="w-4 h-4" /> },
    { label: 'My Reviews', route: 'reviews', icon: <Star className="w-4 h-4" /> },
    {
      label: 'Help & Support',
      route: 'support',
      icon: <HelpCircle className="w-4 h-4" />,
    },
    { label: 'Profile', route: 'account', icon: <User className="w-4 h-4" /> },
  ];

  const isAccountActive =
    ACCOUNT_ROUTES.includes(currentPage) || (!isAuthenticated && currentPage === 'auth');

  return (
    <>
      <header className="sticky top-0 z-40 bg-white border-b border-[#EAE5D9]">
        <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 h-14 md:h-16 flex items-center justify-between gap-2 sm:gap-3 lg:gap-4">
          {/* Left: Brand Logo */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => handleNavClick('home')}
              className="flex items-center gap-1.5 sm:gap-2 text-left whitespace-nowrap shrink-0 cursor-pointer group"
            >
              <img
                src={BRAND_IMAGES.logo}
                alt="Barely Junk logo"
                width={40}
                height={40}
                loading="eager"
                decoding="async"
                className="w-8 h-8 sm:w-9 sm:h-9 md:w-10 md:h-10 object-contain mix-blend-multiply transition-transform duration-200 group-hover:scale-105 shrink-0"
              />
              <span className="font-display font-extrabold text-[16px] sm:text-lg md:text-[20px] tracking-tight text-neutral-950 whitespace-nowrap leading-none">
                Barely Junk
              </span>
            </button>
          </div>

          {/* Center-Right (Desktop): Home, Categories & Compact Search Bar */}
          <div className="hidden md:flex items-center justify-end flex-1 min-w-0 pr-1 lg:pr-2">
            <div className="flex items-center justify-end gap-4 lg:gap-7 w-full">
              <nav className="flex items-center gap-4 lg:gap-7 shrink-0" aria-label="Main navigation">
                <button
                  type="button"
                  onClick={() => handleNavClick('home')}
                  className={`text-sm whitespace-nowrap shrink-0 cursor-pointer pb-0.5 transition-colors ${
                    currentPage === 'home'
                      ? 'font-semibold text-neutral-950 border-b-2 border-[#3a6b35]'
                      : 'font-medium text-neutral-700 hover:text-neutral-950'
                  }`}
                >
                  Home
                </button>
                <button
                  type="button"
                  onClick={() => handleNavClick('shop')}
                  className={`text-sm whitespace-nowrap shrink-0 cursor-pointer pb-0.5 transition-colors ${
                    currentPage === 'shop' || currentPage === 'product'
                      ? 'font-semibold text-neutral-950 border-b-2 border-[#3a6b35]'
                      : 'font-medium text-neutral-700 hover:text-neutral-950'
                  }`}
                >
                  Categories
                </button>
              </nav>

              <form
                onSubmit={handleSearchSubmit}
                className="w-full max-w-[190px] lg:max-w-[250px] xl:max-w-[270px] flex items-center bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl overflow-hidden focus-within:border-[#3a6b35] focus-within:bg-white transition-colors"
              >
                <input
                  type="search"
                  value={localSearch}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  placeholder="Search makhana, chips..."
                  aria-label="Search Barely Junk products"
                  className="flex-1 px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 bg-transparent focus:outline-none min-w-0"
                />
                <button
                  type="submit"
                  aria-label="Submit search"
                  className="px-3 py-2 bg-[#3a6b35] hover:bg-[#2c5228] text-white transition-colors cursor-pointer shrink-0"
                >
                  <Search className="w-4 h-4" />
                </button>
              </form>
            </div>
          </div>

          {/* Right: PWA Install, Sign In / Account Dropdown & Cart */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <PWAInstallButton />
            {isAuthenticated ? (
              <div className="relative" ref={accountDropdownRef}>
                <button
                  type="button"
                  onClick={() => setAccountDropdownOpen((prev) => !prev)}
                  aria-haspopup="menu"
                  aria-expanded={accountDropdownOpen}
                  aria-label="Account menu"
                  className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-2 rounded-xl text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    accountDropdownOpen || isAccountActive
                      ? 'bg-[#e8f0e6] text-[#2c5228]'
                      : 'text-neutral-800 hover:bg-neutral-100'
                  }`}
                >
                  <User className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">Account</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform duration-200 ${
                      accountDropdownOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                {accountDropdownOpen && (
                  <div
                    role="menu"
                    aria-label="Account navigation"
                    className="absolute right-0 mt-2 w-60 max-w-[calc(100vw-2rem)] bg-white rounded-2xl border border-[#EAE5D9] shadow-xl py-2 z-50"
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
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => handleNavClick('auth')}
                className={`inline-flex items-center gap-2 px-2.5 sm:px-3 py-2 rounded-xl text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  currentPage === 'auth'
                    ? 'bg-[#e8f0e6] text-[#2c5228]'
                    : 'text-neutral-800 hover:bg-neutral-100'
                }`}
              >
                <User className="w-4 h-4" />
                <span className="hidden sm:inline">Sign In</span>
              </button>
            )}

            <button
              type="button"
              onClick={openCartDrawer}
              aria-label={`Shopping cart with ${itemCount} items`}
              className={`relative inline-flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-2 rounded-xl text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                currentPage === 'cart' || currentPage === 'checkout'
                  ? 'bg-[#e8f0e6] text-[#2c5228]'
                  : 'bg-[#F6F3EA] hover:bg-[#ECE7DA] text-[#1D3F1E]'
              }`}
            >
              <ShoppingCart className="w-4 h-4" />
              <span className="hidden sm:inline">Cart</span>
              {itemCount > 0 && (
                <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#3a6b35] text-white text-[11px] font-bold flex items-center justify-center tabular-nums leading-none">
                  {itemCount}
                </span>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Search Bar (Blinkit-style inline search without hamburger drawer) */}
      <div className="md:hidden bg-white border-b border-[#EAE5D9] px-4 py-2">
        <form
          onSubmit={handleSearchSubmit}
          className="flex items-center bg-[#FBF9F4] border border-[#EAE5D9] rounded-xl overflow-hidden focus-within:border-[#3a6b35] focus-within:bg-white transition-colors"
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
