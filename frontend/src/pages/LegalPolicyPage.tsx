import React from 'react';
import { ArrowLeft, FileText, Mail, Phone, ShieldCheck, Truck, RefreshCw } from 'lucide-react';
import { Footer } from '../components/Footer';
import { useStore } from '../context/StoreContext';
import type { PageRoute } from '../types';

export type LegalPolicyRoute =
  | 'privacy-policy'
  | 'terms'
  | 'refund-policy'
  | 'shipping-policy';

interface LegalPolicyPageProps {
  policyRoute: LegalPolicyRoute;
}

const POLICY_TABS: Array<{ route: LegalPolicyRoute; label: string }> = [
  { route: 'privacy-policy', label: 'Privacy Policy' },
  { route: 'terms', label: 'Terms & Conditions' },
  { route: 'refund-policy', label: 'Refund & Cancellation' },
  { route: 'shipping-policy', label: 'Shipping & Delivery' },
];

export const LegalPolicyPage: React.FC<LegalPolicyPageProps> = ({ policyRoute }) => {
  const { navigate, storeSettings } = useStore();
  const storeName = storeSettings.storeName || 'Barely Junk';
  const supportEmail = storeSettings.supportEmail || 'Info.barelyjunk.co@gmail.com';
  const supportPhone = storeSettings.supportPhone || '+91 8320462841';

  const legalEntity =
    storeSettings.legalEntityName?.trim() || 'Not configured yet (update in Admin Store Settings)';
  const operatorEntity = storeSettings.legalEntityName?.trim() || storeName;
  const businessAddress =
    storeSettings.businessAddress?.trim() || 'Not configured yet (update in Admin Store Settings)';
  const gstin = storeSettings.gstin?.trim() || 'Not configured yet';
  const fssai = storeSettings.fssaiLicense?.trim() || 'Not configured yet';
  const grievanceOfficer =
    storeSettings.grievanceOfficerName?.trim() || `${storeName} Grievance Desk`;
  const grievanceEmail = storeSettings.grievanceOfficerEmail?.trim() || supportEmail;

  const renderPolicyContent = () => {
    switch (policyRoute) {
      case 'privacy-policy':
        return {
          icon: ShieldCheck,
          title: 'Privacy Policy',
          subtitle: `How ${storeName} collects, protects, and uses your account and order information.`,
          sections: [
            {
              heading: '1. Information We Collect',
              paragraphs: [
                `When you browse, create an account, or place a prepaid order with ${storeName}, we collect only the details required to fulfill your order and maintain your account: your name, email address, phone number, delivery addresses, and order history.`,
                'Online payments are processed directly through Cashfree Payments. We never store your full debit/credit card numbers, CVV, UPI PIN, or net-banking credentials on our servers.',
              ],
            },
            {
              heading: '2. How We Use Your Data',
              paragraphs: [
                'We use your information to authenticate your session (via Email OTP or Google Sign-In), calculate delivery fees and applicable taxes, fulfill and ship your snack orders, issue refunds when applicable, and send transactional updates.',
                'Customer review submissions are moderated before publication and linked only to verified completed purchases.',
              ],
            },
            {
              heading: '3. Cookies & Session Security',
              paragraphs: [
                'We use secure, signed HttpOnly session cookies to keep you logged in safely and maintain your shopping cart across visits. Essential authentication cookies are strictly necessary for checkout and account access.',
              ],
            },
            {
              heading: '4. Data Sharing & Retention',
              paragraphs: [
                'We share necessary shipping information (recipient name, phone, and delivery address) only with our logistics partners and payment verification references with Cashfree Payments. We do not sell customer data to third parties.',
                `To request account deletion, correction of personal details, or privacy assistance, email ${grievanceEmail}.`,
              ],
            },
          ],
        };

      case 'terms':
        return {
          icon: FileText,
          title: 'Terms & Conditions',
          subtitle: `Terms governing purchases, pricing, and use of the ${storeName} storefront.`,
          sections: [
            {
              heading: '1. Storefront & Eligibility',
              paragraphs: [
                `This website is operated by ${operatorEntity}${operatorEntity !== storeName ? ` ("${storeName}")` : ''}. By accessing the store or placing an order, you confirm that you are at least 18 years old or ordering under adult supervision and agree to provide accurate delivery and contact information.`,
              ],
            },
            {
              heading: '2. Products, Allergens & Pricing',
              paragraphs: [
                'All snacks are packed in food-grade packaging with ingredients and nutritional tables listed on each product page. Please review ingredient labels carefully if you have nut, dairy, soy, or spice sensitivities.',
                'Product prices, pack sizes (50g, 100g, 200g), delivery fees, and handling charges are displayed in Indian Rupees (INR). Promotional availability and inventory counts are subject to stock on hand at order reservation time.',
              ],
            },
            {
              heading: '3. Prepaid Orders & Payment Verification',
              paragraphs: [
                `${storeName} accepts online prepaid orders only via Cashfree Payments (UPI, cards, net banking, and supported wallets). Orders are confirmed only after Cashfree payment success is verified by our backend.`,
                `Unpaid checkout reservations automatically release reserved stock after ${storeSettings.onlineReservationTtlMinutes} minutes.`,
              ],
            },
            {
              heading: '4. Intellectual Property & Governing Law',
              paragraphs: [
                `All trademarks, product photography, descriptions, and storefront designs belong to ${storeName}. Any disputes arising from orders or website use are governed by the laws of India.`,
              ],
            },
          ],
        };

      case 'refund-policy':
        return {
          icon: RefreshCw,
          title: 'Refund & Cancellation Policy',
          subtitle: `Transparent rules for cancelling orders and receiving refunds from ${storeName}.`,
          sections: [
            {
              heading: '1. Order Cancellation Before Dispatch',
              paragraphs: [
                'You can cancel a paid order directly from the My Orders page at any time before it moves to Dispatched or Completed status.',
                'When an order is cancelled prior to dispatch, reserved inventory is released immediately and a full refund of the paid order amount is initiated back to your original Cashfree payment method.',
              ],
            },
            {
              heading: '2. Damaged, Spoiled, or Incorrect Items',
              paragraphs: [
                `Because food snacks are perishable consumables, opened packs cannot be returned once delivered unless defective. If you receive a damaged seal, wrong flavor/pack size, or missing item, contact ${supportEmail} or ${supportPhone} within 48 hours of delivery with your Order ID and photos.`,
                'After verification, we will issue a replacement dispatch or refund to your original payment method.',
              ],
            },
            {
              heading: '3. Refund Processing Timelines',
              paragraphs: [
                'Once initiated by us or triggered via eligible self-cancellation, refunds are processed through Cashfree Payments and typically reflect in your UPI account, card statement, or bank account within 5–7 business days depending on your issuing bank.',
              ],
            },
          ],
        };

      case 'shipping-policy':
        return {
          icon: Truck,
          title: 'Shipping & Delivery Policy',
          subtitle: `Dispatch timelines, shipping fees, and serviceability across India.`,
          sections: [
            {
              heading: '1. Dispatch & Transit Timelines',
              paragraphs: [
                `Orders are packed fresh and usually dispatched within ${storeSettings.estimatedDispatchHours} hours of payment confirmation (excluding major public holidays).`,
                'Standard domestic delivery typically takes 2–5 business days after dispatch depending on destination city and pincode connectivity.',
              ],
            },
            {
              heading: '2. Shipping & Handling Charges',
              paragraphs: [
                `Standard shipping fee is ₹${storeSettings.deliveryFeeRupees} per order, with free shipping automatically applied on cart subtotals of ₹${storeSettings.freeDeliveryThresholdRupees} or above${storeSettings.handlingFeeRupees > 0 ? ` (a ₹${storeSettings.handlingFeeRupees} packaging/handling charge applies per order)` : ''}.`,
              ],
            },
            {
              heading: '3. Serviceability & Tracking',
              paragraphs: [
                'Pincode serviceability is validated during checkout. Once dispatched, courier name and tracking details (when assigned) appear on your My Orders page and are sent via order update email.',
                `If a parcel is delayed or undeliverable due to an incorrect address or repeated missed delivery attempts, reach out to ${supportEmail} with your Order ID.`,
              ],
            },
          ],
        };
    }
  };

  const policy = renderPolicyContent();
  const Icon = policy.icon;

  return (
    <div className="min-h-screen flex flex-col">
      <div className="flex-1 max-w-4xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-7 sm:py-10">
        <button
          type="button"
          onClick={() => navigate('shop')}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:text-[#1D3F1E] dark:hover:text-[#B9E8AF] mb-4 cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Storefront
        </button>

        {/* Policy Switcher Tabs */}
        <div
          className="flex flex-wrap gap-2 mb-6"
          role="navigation"
          aria-label="Legal and Store Policies"
        >
          {POLICY_TABS.map((tab) => {
            const active = tab.route === policyRoute;
            return (
              <button
                key={tab.route}
                type="button"
                onClick={() => navigate(tab.route as PageRoute)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white border-[#1D3F1E] dark:border-[#6DD184]'
                    : 'bg-white dark:bg-[#262A2F] text-neutral-700 dark:text-[#E2E6EA] border-[#EAE5D9] dark:border-[#353A41] hover:border-[#3a6b35] dark:hover:border-[#6DD184] hover:text-[#1D3F1E] dark:hover:text-[#8FE09F]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Policy Document Card */}
        <article className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-6 sm:p-8 shadow-sm">
          <div className="flex items-start gap-3 pb-5 border-b border-[#EAE5D9] dark:border-[#353A41]">
            <div className="w-10 h-10 rounded-xl bg-[#F6F3EA] dark:bg-[#223A2C] text-[#1D3F1E] dark:text-[#8FE09F] flex items-center justify-center shrink-0">
              <Icon className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tracking-tight">
                {policy.title}
              </h1>
              <p className="text-xs sm:text-sm text-neutral-600 dark:text-[#B8C0C8] mt-1">{policy.subtitle}</p>
            </div>
          </div>

          <div className="mt-6 space-y-6">
            {policy.sections.map((section) => (
              <section key={section.heading}>
                <h2 className="font-display text-base sm:text-lg font-bold text-[#1D3F1E] dark:text-[#F4F6F4] mb-2">
                  {section.heading}
                </h2>
                <div className="space-y-2.5 text-xs sm:text-sm text-neutral-700 dark:text-[#E2E6EA] leading-relaxed">
                  {section.paragraphs.map((p, idx) => (
                    <p key={idx}>{p}</p>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </article>

        {/* Business & Regulatory Disclosure Box */}
        <section className="mt-6 bg-[#F6F3EA] dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 sm:p-6">
          <h2 className="font-display text-sm sm:text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4] mb-3">
            Business &amp; Grievance Contact Disclosures
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs text-neutral-700 dark:text-[#E2E6EA]">
            <div>
              <p className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">Legal Entity Name</p>
              <p className="mt-0.5">{legalEntity}</p>
            </div>
            <div>
              <p className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">Registered Address</p>
              <p className="mt-0.5">{businessAddress}</p>
            </div>
            <div>
              <p className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">Tax / GSTIN</p>
              <p className="mt-0.5">{gstin}</p>
            </div>
            <div>
              <p className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">FSSAI License</p>
              <p className="mt-0.5">{fssai}</p>
            </div>
            <div>
              <p className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">Grievance &amp; Support Desk</p>
              <p className="mt-0.5">{grievanceOfficer}</p>
            </div>
            <div className="flex flex-col gap-1">
              <p className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">Direct Contact</p>
              <a
                href={`mailto:${grievanceEmail}`}
                className="inline-flex items-center gap-1.5 text-[#3a6b35] dark:text-[#8FE09F] hover:underline break-all"
              >
                <Mail className="w-3.5 h-3.5 shrink-0" />
                {grievanceEmail}
              </a>
              <a
                href={`tel:${supportPhone.replace(/[^+\d]/g, '')}`}
                className="inline-flex items-center gap-1.5 text-[#3a6b35] dark:text-[#8FE09F] hover:underline"
              >
                <Phone className="w-3.5 h-3.5 shrink-0" />
                {supportPhone}
              </a>
            </div>
          </div>
        </section>
      </div>
      <Footer tone="warm" />
    </div>
  );
};
