import React, { memo, useMemo } from 'react';
import { useStore } from '../context/StoreContext';
import { buildCategoryTree } from '../utils/catalog';

const INSTAGRAM_URL =
  'https://www.instagram.com/barelyjunk.co?cplk=ODRrazlpNDBvc3hm';
const LINKEDIN_URL =
  'https://www.linkedin.com/company/barely-junk-and-company/';
const SUPPORT_EMAIL = 'Info.barelyjunk.co@gmail.com';

interface FooterProps {
  tone?: 'default' | 'warm';
}

function splitIntoColumns<T>(items: T[], columnCount: number): T[][] {
  const columns: T[][] = Array.from({ length: columnCount }, () => []);
  if (items.length === 0) return columns;

  const baseSize = Math.floor(items.length / columnCount);
  const remainder = items.length % columnCount;
  let offset = 0;

  for (let col = 0; col < columnCount; col += 1) {
    const size = baseSize + (col < remainder ? 1 : 0);
    columns[col] = items.slice(offset, offset + size);
    offset += size;
  }
  return columns;
}

export const Footer: React.FC<FooterProps> = memo(({ tone = 'default' }) => {
  const { products, navigate, storeSettings } = useStore();
  const supportEmail = storeSettings.supportEmail || SUPPORT_EMAIL;

  const categories = useMemo(
    () => buildCategoryTree(products).map((node) => node.name),
    [products]
  );

  const categoryColumns = useMemo(
    () => splitIntoColumns(categories, 3),
    [categories]
  );

  const isWarm = tone === 'warm';
  const linkClass = isWarm
    ? 'text-left text-sm text-neutral-700 hover:text-[#1D3F1E] transition-colors cursor-pointer'
    : 'text-left text-sm text-neutral-600 hover:text-neutral-950 transition-colors cursor-pointer';

  return (
    <footer
      className={
        isWarm
          ? 'bg-[#FBF9F4] border-t border-[#EAE6DC]'
          : 'bg-white border-t border-neutral-200/80'
      }
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-10 pb-8">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 md:gap-10">
          {/* Useful Links */}
          <div className="md:col-span-6 lg:col-span-5 min-w-0">
            <h2
              className={`font-display text-base sm:text-lg font-bold mb-4 ${
                isWarm ? 'text-[#1D3F1E]' : 'text-neutral-950'
              }`}
            >
              Useful Links
            </h2>

            <div className="flex flex-col sm:flex-row sm:items-start gap-x-6 lg:gap-x-10 gap-y-2.5">
              <div className="flex flex-col gap-2.5 items-start">
                <button
                  type="button"
                  onClick={() => navigate('orders')}
                  className={linkClass}
                >
                  My Orders
                </button>

                <button
                  type="button"
                  onClick={() => navigate('support')}
                  className={linkClass}
                >
                  Help &amp; Support
                </button>

                <a
                  href={`mailto:${supportEmail}`}
                  className={`${linkClass} break-words`}
                >
                  {supportEmail}
                </a>
              </div>

              <div className="flex flex-col gap-2.5 items-start">
                <a
                  href={INSTAGRAM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkClass}
                >
                  Instagram
                </a>

                <a
                  href={LINKEDIN_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkClass}
                >
                  LinkedIn
                </a>
              </div>

              <div className="flex flex-col gap-2.5 items-start">
                <button
                  type="button"
                  onClick={() => navigate('privacy-policy')}
                  className={linkClass}
                >
                  Privacy Policy
                </button>

                <button
                  type="button"
                  onClick={() => navigate('terms')}
                  className={linkClass}
                >
                  Terms &amp; Conditions
                </button>

                <button
                  type="button"
                  onClick={() => navigate('refund-policy')}
                  className={linkClass}
                >
                  Refund &amp; Cancellation
                </button>

                <button
                  type="button"
                  onClick={() => navigate('shipping-policy')}
                  className={linkClass}
                >
                  Shipping &amp; Delivery
                </button>
              </div>
            </div>
          </div>

          {/* Categories (Auto-updated from top-level product categories, Blinkit 3-column layout) */}
          <div className="md:col-span-6 lg:col-span-7 min-w-0">
            <div className="flex items-center gap-4 mb-4">
              <h2
                className={`font-display text-base sm:text-lg font-bold ${
                  isWarm ? 'text-[#1D3F1E]' : 'text-neutral-950'
                }`}
              >
                Categories
              </h2>
              <button
                type="button"
                onClick={() => navigate('shop', { category: 'All', search: '' })}
                className={`text-sm font-medium transition-colors cursor-pointer ${
                  isWarm
                    ? 'text-[#318616] hover:text-[#1D3F1E]'
                    : 'text-[#318616] hover:text-[#266b11]'
                }`}
              >
                see all
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 sm:gap-x-8 gap-y-2.5">
              {categoryColumns.map((columnItems, colIdx) =>
                columnItems.length > 0 ? (
                  <div key={`cat-col-${colIdx}`} className="flex flex-col gap-2.5 items-start">
                    {columnItems.map((categoryName) => (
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
                  </div>
                ) : null
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Copyright & Social Icons Strip */}
      <div
        className={
          isWarm
            ? 'bg-[#F6F3EA] border-t border-[#EAE6DC]'
            : 'bg-[#fcfcfc] border-t border-neutral-100'
        }
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row items-center justify-between gap-4">
          <p
            className={`text-xs ${
              isWarm ? 'text-neutral-700' : 'text-neutral-500'
            }`}
          >
            © {new Date().getFullYear()} {storeSettings.storeName}. All rights reserved.
          </p>

          <div className="flex items-center gap-3">
            <a
              href={INSTAGRAM_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Barely Junk on Instagram"
              className={`w-9 h-9 rounded-full hover:bg-[#318616] text-white flex items-center justify-center transition-colors ${
                isWarm ? 'bg-[#1D3F1E]' : 'bg-neutral-900'
              }`}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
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
              className={`w-9 h-9 rounded-full hover:bg-[#318616] text-white flex items-center justify-center transition-colors ${
                isWarm ? 'bg-[#1D3F1E]' : 'bg-neutral-900'
              }`}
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
          </div>
        </div>
      </div>
    </footer>
  );
});
