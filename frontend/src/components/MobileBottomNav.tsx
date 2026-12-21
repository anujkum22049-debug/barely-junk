import React, { useEffect, useRef, useState } from 'react';
import { Home, LayoutGrid, Package, User } from 'lucide-react';
import { motion } from 'motion/react';
import { useStore } from '../context/StoreContext';
import { PageRoute } from '../types';
import { SPRING_TACTILE } from './MotionPrimitives';

const TOP_VISIBLE_OFFSET = 16;
const SCROLL_DOWN_THRESHOLD = 12;
const SCROLL_UP_THRESHOLD = 8;

const ACCOUNT_TAB_ROUTES: PageRoute[] = [
  'account',
  'addresses',
  'reviews',
  'support',
  'auth',
];

export const MobileBottomNav: React.FC = () => {
  const { currentPage, isAuthenticated, navigate } = useStore();
  const [isVisible, setIsVisible] = useState(true);
  const anchorYRef = useRef(0);
  const visibleRef = useRef(true);

  useEffect(() => {
    const initialY = Math.max(0, window.scrollY || 0);
    anchorYRef.current = initialY;
    visibleRef.current = true;
    setIsVisible(true);
  }, [currentPage]);

  useEffect(() => {
    anchorYRef.current = Math.max(0, window.scrollY || 0);
    let rafId = 0;

    const updateVisibility = () => {
      rafId = 0;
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
  }, []);

  const items: {
    id: string;
    label: string;
    icon: React.ReactNode;
    isActive: boolean;
    onClick: () => void;
  }[] = [
    {
      id: 'home',
      label: 'Home',
      icon: <Home className="w-5 h-5" />,
      isActive: currentPage === 'home',
      onClick: () => navigate('home'),
    },
    {
      id: 'shop',
      label: 'Category',
      icon: <LayoutGrid className="w-5 h-5" />,
      isActive: currentPage === 'shop' || currentPage === 'product',
      onClick: () => navigate('shop', { category: 'All', search: '' }),
    },
    {
      id: 'orders',
      label: 'My Orders',
      icon: <Package className="w-5 h-5" />,
      isActive: currentPage === 'orders',
      onClick: () => navigate('orders'),
    },
    {
      id: 'account',
      label: 'Account',
      icon: <User className="w-5 h-5" />,
      isActive: ACCOUNT_TAB_ROUTES.includes(currentPage),
      onClick: () => navigate(isAuthenticated ? 'account' : 'auth'),
    },
  ];

  return (
    <nav
      aria-label="Mobile bottom navigation"
      aria-hidden={!isVisible}
      className={`md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#F5F8EF]/96 dark:bg-[#1F2327]/92 backdrop-blur-md border-t border-[#DCE6CF] dark:border-white/[0.08] shadow-[0_-2px_10px_rgba(8,72,45,0.06)] dark:shadow-[0_-10px_28px_rgba(0,0,0,0.45)] pb-[env(safe-area-inset-bottom)] transition-transform duration-250 ease-out will-change-transform motion-reduce:transition-none ${
        isVisible
          ? 'translate-y-0 pointer-events-auto'
          : 'translate-y-full pointer-events-none'
      }`}
    >
      <div className="grid grid-cols-4 h-[58px]">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            tabIndex={isVisible ? 0 : -1}
            onClick={item.onClick}
            aria-current={item.isActive ? 'page' : undefined}
            className={`relative flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
              item.isActive
                ? 'text-[#08482D] dark:text-[#8FE09F] font-bold'
                : 'text-[#5E5E61] dark:text-[#AEB6BE] hover:text-[#101410] dark:hover:text-[#F4F6F4] font-medium'
            }`}
          >
            {item.isActive && (
              <motion.span
                layoutId="mobile-bottom-active-bar"
                transition={SPRING_TACTILE}
                aria-hidden="true"
                className="absolute top-0 w-10 h-[3px] rounded-b-full bg-[#08482D] dark:bg-[#6DD184]"
              />
            )}
            <span className={item.isActive ? 'text-[#08482D] dark:text-[#8FE09F]' : 'text-[#5E5E61] dark:text-[#AEB6BE]'}>
              {item.icon}
            </span>
            <span className="text-[11px] leading-none whitespace-nowrap">
              {item.label}
            </span>
          </button>
        ))}
      </div>
    </nav>
  );
};
