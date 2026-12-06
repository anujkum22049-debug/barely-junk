import React, { useEffect } from 'react';
import { useStore } from '../context/StoreContext';
import { CartContent } from './CartContent';

export const CartDrawer: React.FC = () => {
  const { isCartDrawerOpen, closeCartDrawer } = useStore();

  useEffect(() => {
    if (!isCartDrawerOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeCartDrawer();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isCartDrawerOpen, closeCartDrawer]);

  if (!isCartDrawerOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="My Cart">
      <div
        onClick={closeCartDrawer}
        className="fixed inset-0 bg-black/45 backdrop-blur-xs transition-opacity"
      />
      <aside className="relative z-10 w-full max-w-md h-full bg-[#FBF9F4] shadow-2xl flex flex-col">
        <CartContent mode="drawer" onClose={closeCartDrawer} />
      </aside>
    </div>
  );
};
