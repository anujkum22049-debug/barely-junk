import React from 'react';
import { CartContent } from '../components/CartContent';

export const CartPage: React.FC = () => {
  return (
    <div className="max-w-2xl mx-auto px-0 sm:px-6 py-0 sm:py-8">
      <div className="sm:rounded-2xl sm:border sm:border-[#EAE5D9] dark:sm:border-[#353A41] sm:overflow-hidden sm:shadow-sm min-h-[calc(100dvh-7.5rem)] sm:min-h-[600px] flex flex-col bg-[#FBF9F4] dark:bg-[#1B1E21]">
        <CartContent mode="page" />
      </div>
    </div>
  );
};
