import React, { memo, useMemo } from 'react';
import { Mail } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { BRAND_IMAGES } from '../data/products';
import { buildCategoryTree } from '../utils/catalog';

const INSTAGRAM_URL =
  'https://www.instagram.com/barelyjunk.co?cplk=ODRrazlpNDBvc3hm';
const LINKEDIN_URL =
  'https://www.linkedin.com/company/barely-junk-and-company/';
const SUPPORT_EMAIL = 'Info.barelyjunk.co@gmail.com';
const SUPPORT_PHONE = '+91 8320462841';

interface FooterProps {
  tone?: 'default' | 'warm';
}

export const Footer: React.FC<FooterProps> = memo(() => {
  const { products, navigate, storeSettings } = useStore();
  const storeName = storeSettings.storeName || 'Barely Junk';
  const supportEmail = storeSettings.supportEmail || SUPPORT_EMAIL;
  const supportPhone = storeSettings.supportPhone || SUPPORT_PHONE;
  const legalEntity =
    storeSettings.legalEntityName?.trim() ||
    'Barely Junk And Company Private Limited';
  const businessAddress = storeSettings.businessAddress?.trim();

  const categories = useMemo(
    () => buildCategoryTree(products).map((node) => node.name),
    [products]
  );

  const linkClass =
    'text-left text-sm text-neutral-300 hover:text-white transition-colors duration-150 cursor-pointer';

  return (
    <footer className="relative z-10 bg-[#141413] text-neutral-300 border-t border-white/10">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-14">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-10 lg:gap-12">
          {/* Brand Column */}
          <div className="lg:col-span-4 min-w-0">
            <button
              type="button"
              onClick={() => navigate('home')}
              className="group inline-flex flex-col items-center text-center cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#7CC46F] rounded-lg"
            >
              <img
                src={BRAND_IMAGES.logo}
                alt="Barely Junk logo"
                width={48}
                height={48}
                loading="lazy"
                className="w-12 h-12 object-contain invert mix-blend-screen contrast-125 transition-transform duration-200 group-hover:scale-105"
              />
              <span className="mt-1.5 font-display text-xs font-bold tracking-wide text-white max-w-[230px] leading-snug">
                {legalEntity}
              </span>
            </button>

            <p className="mt-4 font-display text-lg font-extrabold text-[#7CC46F] tracking-tight">
              Crafted clean. Zero compromise.
            </p>
            <p className="mt-2.5 text-sm text-neutral-400 leading-relaxed max-w-xs">
              Slow-roasted makhana chips, wholesome namkeen mixes &amp; guilt-free snacks. Clean ingredients, zero maida, no palm oil.
            </p>

            <div className="mt-6">
              <p className="font-display text-sm font-bold text-white">
                Join our community
              </p>
              <div className="mt-3 flex items-center gap-3">
                <a
                  href={INSTAGRAM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Barely Junk on Instagram"
                  className="w-10 h-10 rounded-full border border-white/15 bg-white/[0.03] hover:border-[#7CC46F] hover:bg-[#7CC46F]/10 hover:text-white text-neutral-300 flex items-center justify-center transition-all duration-200 hover:-translate-y-0.5"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="w-4 h-4"
                    aria-hidden="true"
                  >
                    <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
                    <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
                    <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
                  </svg>
                </a>

                <a
                  href={LINKEDIN_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Barely Junk on LinkedIn"
                  className="w-10 h-10 rounded-full border border-white/15 bg-white/[0.03] hover:border-[#7CC46F] hover:bg-[#7CC46F]/10 hover:text-white text-neutral-300 flex items-center justify-center transition-all duration-200 hover:-translate-y-0.5"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    className="w-4 h-4"
                    aria-hidden="true"
                  >
                    <path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77z" />
                  </svg>
                </a>

                <a
                  href={`mailto:${supportEmail}`}
                  aria-label="Email Barely Junk support"
                  className="w-10 h-10 rounded-full border border-white/15 bg-white/[0.03] hover:border-[#7CC46F] hover:bg-[#7CC46F]/10 hover:text-white text-neutral-300 flex items-center justify-center transition-all duration-200 hover:-translate-y-0.5"
                >
                  <Mail className="w-4 h-4" />
                </a>
              </div>
            </div>
          </div>

          {/* Shop Column */}
          <div className="lg:col-span-2 min-w-0">
            <h2 className="font-display text-sm font-bold text-white mb-4">
              Shop
            </h2>
            <div className="flex flex-col gap-2.5 items-start">
              <button
                type="button"
                onClick={() => navigate('shop', { category: 'All', search: '' })}
                className={linkClass}
              >
                All products
              </button>
              {categories.map((categoryName) => (
                <button
                  key={categoryName}
                  type="button"
                  onClick={() =>
                    navigate('shop', { category: categoryName, search: '' })
                  }
                  className={linkClass}
                >
                  {categoryName}
                </button>
              ))}
              <button
                type="button"
                onClick={() => navigate('reorder')}
                className={linkClass}
              >
                Reorder
              </button>
            </div>
          </div>

          {/* Policies & Account Column */}
          <div className="lg:col-span-3 min-w-0">
            <h2 className="font-display text-sm font-bold text-white mb-4">
              Policies &amp; Account
            </h2>
            <div className="flex flex-col gap-2.5 items-start">
              <button
                type="button"
                onClick={() => navigate('support')}
                className={linkClass}
              >
                Help &amp; Support
              </button>
              <button
                type="button"
                onClick={() => navigate('privacy-policy')}
                className={linkClass}
              >
                Privacy Policies
              </button>
              <button
                type="button"
                onClick={() => navigate('terms')}
                className={linkClass}
              >
                Terms of Service
              </button>
              <button
                type="button"
                onClick={() => navigate('refund-policy')}
                className={linkClass}
              >
                Return and Refund Policy
              </button>
              <button
                type="button"
                onClick={() => navigate('shipping-policy')}
                className={linkClass}
              >
                Shipping &amp; Delivery
              </button>
              <button
                type="button"
                onClick={() => navigate('orders')}
                className={linkClass}
              >
                My Orders
              </button>
              <button
                type="button"
                onClick={() => navigate('account')}
                className={linkClass}
              >
                Your account
              </button>
            </div>
          </div>

          {/* Get in touch Column */}
          <div className="lg:col-span-3 min-w-0">
            <h2 className="font-display text-sm font-bold text-white mb-4">
              Get in touch
            </h2>
            <div className="space-y-2.5 text-sm text-neutral-300 leading-relaxed">
              <p className="font-medium text-white">{legalEntity}</p>
              {businessAddress && (
                <p className="text-neutral-400">{businessAddress}</p>
              )}
              <a
                href={`mailto:${supportEmail}`}
                className="block text-neutral-300 hover:text-[#7CC46F] transition-colors break-words"
              >
                {supportEmail}
              </a>
              <a
                href={`tel:${supportPhone.replace(/[^+\d]/g, '')}`}
                className="block text-neutral-300 hover:text-[#7CC46F] transition-colors tabular-nums"
              >
                {supportPhone}
              </a>
              <p className="text-xs text-neutral-500 pt-0.5">
                {storeSettings.supportHours || 'Mon–Sat, 10 AM – 6 PM'}
              </p>
            </div>
          </div>
        </div>

      </div>
    </footer>
  );
});
