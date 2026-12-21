import React, { useState } from 'react';
import { ChevronDown, Clock, Mail, Package, Phone } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { Footer } from '../components/Footer';
import { EASE_OUT_EXPO } from '../components/MotionPrimitives';
import { useStore } from '../context/StoreContext';

const FAQS = [
  {
    q: 'How fast does Barely Junk deliver?',
    a: 'Orders are freshly packed and dispatched within 24 hours, with standard pan-India delivery in 2–4 business days.',
  },
  {
    q: 'Are Barely Junk snacks fried or baked?',
    a: 'Our makhana chips and namkeen mixes are slow-roasted in cold-pressed oil with zero maida, no palm oil, and no artificial preservatives.',
  },
  {
    q: 'What if I receive a damaged or incorrect pack?',
    a: 'Reach out to Info.barelyjunk.co@gmail.com or +91 8320462841 with your Order ID within 48 hours of delivery and we will issue an instant replacement or full refund.',
  },
];

export const SupportPage: React.FC = () => {
  const { navigate, storeSettings } = useStore();
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const faqs = [
    {
      q: `How fast does ${storeSettings.storeName} deliver?`,
      a: `Orders are freshly packed and dispatched within ${storeSettings.estimatedDispatchHours} hours, with standard pan-India delivery in 2–4 business days.`,
    },
    FAQS[1],
    {
      q: FAQS[2].q,
      a: `Reach out to ${storeSettings.supportEmail} or ${storeSettings.supportPhone} with your Order ID within 48 hours of delivery and we will issue an instant replacement or full refund.`,
    },
  ];

  return (
    <div className="bg-transparent flex flex-col min-h-[calc(100vh-4rem)]">
      <div className="flex-1 w-full max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-7 sm:py-10">
        <div className="mb-7">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tracking-tight">
            Help &amp; Support
          </h1>
          <p className="text-xs sm:text-sm text-neutral-600 dark:text-[#B8C0C8] mt-0.5">
            Need help with an order, delivery pincode, or ingredients? Reach out anytime.
          </p>
        </div>

        {/* Contact & Quick Help Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
          <motion.button
            type="button"
            whileTap={{ scale: 0.98 }}
            onClick={() => navigate('orders')}
            className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 text-left hover:border-[#3a6b35] dark:hover:border-[#6DD184] transition-colors cursor-pointer"
          >
            <Package className="w-5 h-5 text-[#3a6b35] dark:text-[#6DD184] mb-2" />
            <p className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">Track My Orders</p>
            <p className="text-xs text-neutral-500 dark:text-[#B8C0C8] mt-0.5">Check status of active deliveries</p>
          </motion.button>

          <a
            href={`mailto:${storeSettings.supportEmail}`}
            className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 hover:border-[#3a6b35] dark:hover:border-[#6DD184] transition-colors block"
          >
            <Mail className="w-5 h-5 text-[#3a6b35] dark:text-[#6DD184] mb-2" />
            <p className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">Email Support</p>
            <p className="text-[11.5px] sm:text-xs text-neutral-700 dark:text-[#E2E6EA] mt-0.5 break-words">
              {storeSettings.supportEmail}
            </p>
          </a>

          <a
            href={`tel:${storeSettings.supportPhone.replace(/[^+\d]/g, '')}`}
            className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 hover:border-[#3a6b35] dark:hover:border-[#6DD184] transition-colors block"
          >
            <Phone className="w-5 h-5 text-[#3a6b35] dark:text-[#6DD184] mb-2" />
            <p className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">Contact Number</p>
            <p className="text-xs text-neutral-700 dark:text-[#E2E6EA] mt-0.5 tabular-nums">
              {storeSettings.supportPhone}
            </p>
          </a>

          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
            <Clock className="w-5 h-5 text-[#3a6b35] dark:text-[#6DD184] mb-2" />
            <p className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">Support Hours</p>
            <p className="text-xs text-neutral-700 dark:text-[#E2E6EA] mt-0.5">{storeSettings.supportHours}</p>
          </div>
        </div>

        {/* FAQ Accordion */}
        <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-6">
          <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4] mb-4">
            Frequently Asked Questions
          </h2>
          <div className="divide-y divide-[#EAE6DC]/70 dark:divide-[#353A41]">
            {faqs.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q} className="py-3.5 first:pt-0 last:pb-0">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="w-full flex items-center justify-between gap-3 text-left py-1 cursor-pointer"
                  >
                    <span className="text-sm font-semibold text-neutral-900 dark:text-[#F4F6F4]">{item.q}</span>
                    <ChevronDown
                      className={`w-4 h-4 text-neutral-500 dark:text-[#B8C0C8] shrink-0 transition-transform duration-200 ${
                        isOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                  <AnimatePresence initial={false}>
                    {isOpen && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
                        className="overflow-hidden"
                      >
                        <p className="text-xs sm:text-sm text-neutral-600 dark:text-[#B8C0C8] leading-relaxed mt-2 pr-4">
                          {item.a}
                        </p>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              );
            })}
          </div>
        </section>

        {/* Store Policies & Legal Disclosures */}
        <section className="mt-6 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-6">
          <h2 className="font-display text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4] mb-3">
            Store Policies &amp; Legal Disclosures
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {[
              { route: 'privacy-policy' as const, label: 'Privacy Policy', desc: 'Data collection & cookies' },
              { route: 'terms' as const, label: 'Terms & Conditions', desc: 'Storefront usage & orders' },
              { route: 'refund-policy' as const, label: 'Refund & Cancellation', desc: 'Pre-dispatch cancel & refunds' },
              { route: 'shipping-policy' as const, label: 'Shipping & Delivery', desc: 'Dispatch SLA & tracking' },
            ].map((item) => (
              <motion.button
                key={item.route}
                type="button"
                whileTap={{ scale: 0.98 }}
                onClick={() => navigate(item.route)}
                className="rounded-xl border border-[#EAE5D9] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#1F2327] hover:border-[#3a6b35] dark:hover:border-[#6DD184] p-3.5 text-left transition-colors cursor-pointer"
              >
                <p className="font-display text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">{item.label}</p>
                <p className="text-[11px] text-neutral-600 dark:text-[#B8C0C8] mt-0.5">{item.desc}</p>
              </motion.button>
            ))}
          </div>
        </section>
      </div>

      <Footer />
    </div>
  );
};
