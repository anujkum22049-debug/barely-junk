import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Mail,
  Phone,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import type { RepeatCustomerRankingItem, RepeatCustomersResponse } from '../types';
import { fetchAdminRepeatCustomers } from '../services/adminService';

const EASE_OUT_EXPO: [number, number, number, number] = [0.22, 1, 0.36, 1];

function formatInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `₹${safe.toLocaleString('en-IN', {
    maximumFractionDigits: safe % 1 === 0 ? 0 : 2,
  })}`;
}

function formatIstShortDate(iso: string): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return parsed.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function buildDiscountMailto(customer: RepeatCustomerRankingItem): string {
  const firstName = customer.name.trim().split(/\s+/)[0] || 'there';
  const subject = 'A thank-you discount from Barely Junk';
  const body = `Hi ${firstName},\n\nThank you for ordering from Barely Junk (${customer.paidOrderCount} orders so far). As a valued customer, here is a special discount on your next order:\n\nCode: [ADD-YOUR-CODE]\n\nWarm regards,\nTeam Barely Junk`;
  return `mailto:${encodeURIComponent(customer.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

interface RepeatCustomersModalProps {
  open: boolean;
  onClose: () => void;
}

export const RepeatCustomersModal: React.FC<RepeatCustomersModalProps> = ({
  open,
  onClose,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const [minOrders, setMinOrders] = useState<1 | 2>(2);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);

  const [data, setData] = useState<RepeatCustomersResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  // Debounce search input to avoid excessive Atlas queries
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Body scroll lock, Escape dismiss, and focus restoration (matching Add Product modal)
  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = window.setTimeout(() => {
      dialogRef.current?.focus();
    }, 20);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      previousFocusRef.current?.focus?.();
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError('');

    fetchAdminRepeatCustomers(
      {
        page,
        limit: 25,
        minOrders,
        search: debouncedSearch || undefined,
      },
      controller.signal
    )
      .then((res) => {
        if (!controller.signal.aborted) {
          setData(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to load repeat customers right now.'
        );
        setLoading(false);
      });

    return () => controller.abort();
  }, [open, page, minOrders, debouncedSearch, reloadTick]);

  const customers = useMemo(() => data?.customers ?? [], [data?.customers]);
  const summary = data?.summary;
  const pagination = data?.pagination;

  const copyableEmails = useMemo(
    () =>
      Array.from(
        new Set(customers.map((c) => c.email.trim()).filter((e) => e.length > 0))
      ),
    [customers]
  );

  const handleCopyText = useCallback(async (text: string, key: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 1800);
    } catch {
      // Clipboard may be unavailable in restricted browsers
    }
  }, []);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6"
          role="presentation"
        >
          {/* Dimmed backdrop matching Product Add modal */}
          <motion.div
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReducedMotion ? 0 : 0.2 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/50 backdrop-blur-[4px]"
          />

          {/* Centered Repeat Customers Dialog */}
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="repeat-customers-modal-title"
            tabIndex={-1}
            initial={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
            animate={prefersReducedMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
            transition={{
              duration: prefersReducedMotion ? 0.08 : 0.22,
              ease: EASE_OUT_EXPO,
            }}
            className="relative z-10 w-full max-w-4xl max-h-[90dvh] bg-white dark:bg-[#262A2F] rounded-2xl border border-[#D8E3CA] dark:border-[#3A5A46] shadow-2xl flex flex-col overflow-hidden focus:outline-none"
          >
            {/* Fixed Header */}
            <header className="shrink-0 flex items-start justify-between gap-4 px-5 sm:px-6 py-4 border-b border-[#EAE6DC] dark:border-[#353A41] bg-white dark:bg-[#262A2F]">
              <div className="min-w-0 space-y-0.5">
                <h3
                  id="repeat-customers-modal-title"
                  className="font-display text-lg sm:text-xl font-bold text-[#1D3F1E] dark:text-[#F4F6F4] leading-snug"
                >
                  Repeat Customers
                </h3>
                <p className="text-xs text-[#5E685F] dark:text-[#9AA3AD]">
                  Ranked from most repeat paid orders at the top to lowest. Test orders and unpaid orders are excluded.
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close repeat customers dialog"
                className="shrink-0 p-2 -mr-1 rounded-xl text-[#5E685F] hover:text-[#1D3F1E] hover:bg-[#F5F2EA] dark:text-[#9AA3AD] dark:hover:text-[#F4F6F4] dark:hover:bg-[#32373E] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </header>

            {/* Summary Strip */}
            <div className="shrink-0 grid grid-cols-3 divide-x divide-[#EAE6DC] dark:divide-[#353A41] border-b border-[#EAE6DC] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#1E2226]">
              <div className="px-4 sm:px-6 py-3">
                <p className="text-[11px] font-medium text-[#6B756C] dark:text-[#9AA3AD]">
                  Repeat Customers (2+)
                </p>
                <p className="mt-0.5 font-display text-lg sm:text-xl font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                  {summary ? summary.repeatCustomersAllTime.toLocaleString('en-IN') : '—'}
                </p>
              </div>
              <div className="px-4 sm:px-6 py-3">
                <p className="text-[11px] font-medium text-[#6B756C] dark:text-[#9AA3AD]">
                  Paid Orders (List)
                </p>
                <p className="mt-0.5 font-display text-lg sm:text-xl font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                  {summary ? summary.totalPaidOrdersCount.toLocaleString('en-IN') : '—'}
                </p>
              </div>
              <div className="px-4 sm:px-6 py-3">
                <p className="text-[11px] font-medium text-[#6B756C] dark:text-[#9AA3AD]">
                  Top Order Count
                </p>
                <p className="mt-0.5 font-display text-lg sm:text-xl font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                  {summary ? summary.topPaidOrderCount.toLocaleString('en-IN') : '—'}
                </p>
              </div>
            </div>

            {/* Filter & Campaign Toolbar */}
            <div className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-5 sm:px-6 py-3 border-b border-[#EAE6DC] dark:border-[#353A41] bg-white dark:bg-[#262A2F]">
              <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                <label className="relative min-w-[200px] flex-1 max-w-xs">
                  <Search
                    className="w-3.5 h-3.5 text-[#7A847B] dark:text-[#8A949E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search name, email, phone, order ID..."
                    className="w-full pl-8 pr-3 py-2 min-h-[36px] rounded-lg bg-[#FBF9F4] dark:bg-[#1E2226] border border-[#DDD7C8] dark:border-[#3D434B] text-xs text-[#1D3F1E] dark:text-[#F4F6F4] placeholder:text-[#8A949E] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/50"
                  />
                </label>

                <div
                  role="group"
                  aria-label="Minimum paid orders filter"
                  className="inline-flex rounded-lg border border-[#DDD7C8] dark:border-[#3D434B] bg-[#FBF9F4] dark:bg-[#1E2226] p-0.5"
                >
                  <button
                    type="button"
                    aria-pressed={minOrders === 2}
                    onClick={() => {
                      setMinOrders(2);
                      setPage(1);
                    }}
                    className={`px-3 py-1.5 min-h-[32px] rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60 ${
                      minOrders === 2
                        ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white'
                        : 'text-[#4A544B] dark:text-[#B8C0C8] hover:text-[#1D3F1E] dark:hover:text-white'
                    }`}
                  >
                    Repeat (2+ orders)
                  </button>
                  <button
                    type="button"
                    aria-pressed={minOrders === 1}
                    onClick={() => {
                      setMinOrders(1);
                      setPage(1);
                    }}
                    className={`px-3 py-1.5 min-h-[32px] rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60 ${
                      minOrders === 1
                        ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white'
                        : 'text-[#4A544B] dark:text-[#B8C0C8] hover:text-[#1D3F1E] dark:hover:text-white'
                    }`}
                  >
                    All buyers (1+)
                  </button>
                </div>
              </div>

              <button
                type="button"
                disabled={copyableEmails.length === 0}
                onClick={() =>
                  void handleCopyText(copyableEmails.join(', '), '__all_emails__')
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[36px] rounded-lg border border-[#D8E3CA] dark:border-[#3A5A46] bg-[#F4F8EF] dark:bg-[#223528] text-xs font-semibold text-[#1D3F1E] dark:text-[#8FE09F] hover:bg-[#E7F1DC] dark:hover:bg-[#2B4333] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60"
              >
                {copiedKey === '__all_emails__' ? (
                  <>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    Copied {copyableEmails.length} emails
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    Copy all emails
                  </>
                )}
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 min-h-0 overflow-y-auto">
              {error ? (
                <div className="p-8 text-center space-y-3">
                  <p className="text-xs sm:text-sm text-[#B91C1C] dark:text-red-400">
                    {error}
                  </p>
                  <button
                    type="button"
                    onClick={() => setReloadTick((n) => n + 1)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#DDD7C8] dark:border-[#3D434B] text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] hover:bg-[#F5F2EA] dark:hover:bg-[#32373E] cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    Retry
                  </button>
                </div>
              ) : loading && !data ? (
                <div className="p-10 text-center text-xs text-[#6B756C] dark:text-[#9AA3AD]">
                  Loading ranked customers...
                </div>
              ) : customers.length === 0 ? (
                <div className="p-10 text-center space-y-2.5">
                  <p className="text-sm font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                    {debouncedSearch
                      ? 'No customers match your search.'
                      : minOrders === 2
                        ? 'No repeat customers yet (2+ paid orders).'
                        : 'No paid customer orders recorded yet.'}
                  </p>
                  <p className="text-xs text-[#6B756C] dark:text-[#9AA3AD] max-w-md mx-auto leading-relaxed">
                    {debouncedSearch
                      ? 'Try searching by a different name, email, phone number, or order ID.'
                      : minOrders === 2
                        ? 'As soon as a customer completes a second paid order, they appear here ranked from most repeated to lowest so you can email personal discounts.'
                        : 'Customers appear here automatically after completing a verified paid order.'}
                  </p>
                  {!debouncedSearch && minOrders === 2 && (summary?.topPaidOrderCount ?? 0) === 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        setMinOrders(1);
                        setPage(1);
                      }}
                      className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      View all buyers (1+ orders)
                    </button>
                  )}
                </div>
              ) : (
                <div className={`transition-opacity ${loading ? 'opacity-60' : 'opacity-100'}`}>
                  {/* Desktop Table */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead>
                        <tr className="sticky top-0 bg-[#FAF8F3] dark:bg-[#1E2226] border-b border-[#EAE5D9] dark:border-[#353A41] text-[11px] font-semibold text-[#5E685F] dark:text-[#9AA3AD]">
                          <th className="py-2.5 pl-6 pr-2 w-14">Rank</th>
                          <th className="py-2.5 px-3">Customer &amp; Contact</th>
                          <th className="py-2.5 px-3 text-right">Orders / Repeats</th>
                          <th className="py-2.5 px-3 text-right">Net Spent</th>
                          <th className="py-2.5 px-3">Last Order</th>
                          <th className="py-2.5 pl-3 pr-6 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#EAE5D9]/80 dark:divide-[#353A41]/80">
                        {customers.map((customer) => (
                          <tr
                            key={customer.userId}
                            className={`transition-colors hover:bg-[#FAF8F3]/80 dark:hover:bg-[#2C3137]/60 ${
                              customer.rank === 1 && minOrders === 2
                                ? 'bg-[#F4F8EF]/65 dark:bg-[#223528]/35'
                                : ''
                            }`}
                          >
                            <td className="py-3.5 pl-6 pr-2 align-top font-display font-bold text-[#1D3F1E] dark:text-[#8FE09F] tabular-nums">
                              #{customer.rank}
                            </td>
                            <td className="py-3.5 px-3 align-top min-w-[220px]">
                              <p className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] leading-snug">
                                {customer.name}
                              </p>
                              {customer.email ? (
                                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#5E685F] dark:text-[#B8C0C8]">
                                  <span className="truncate max-w-[230px]" title={customer.email}>
                                    {customer.email}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleCopyText(customer.email, customer.userId)
                                    }
                                    aria-label={`Copy email for ${customer.name}`}
                                    className="p-0.5 rounded text-[#6B756C] hover:text-[#1D3F1E] dark:hover:text-[#8FE09F] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60"
                                  >
                                    {copiedKey === customer.userId ? (
                                      <Check className="w-3 h-3 text-[#2E8B57]" aria-hidden="true" />
                                    ) : (
                                      <Copy className="w-3 h-3" aria-hidden="true" />
                                    )}
                                  </button>
                                </div>
                              ) : null}
                              {customer.phone ? (
                                <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-[#6B756C] dark:text-[#9AA3AD] tabular-nums">
                                  <Phone className="w-3 h-3" aria-hidden="true" />
                                  {customer.phone}
                                </p>
                              ) : null}
                            </td>
                            <td className="py-3.5 px-3 align-top text-right tabular-nums whitespace-nowrap">
                              <p className="font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                {customer.paidOrderCount}{' '}
                                {customer.paidOrderCount === 1 ? 'order' : 'orders'}
                              </p>
                              <p className="mt-0.5 text-[11px] text-[#6B756C] dark:text-[#9AA3AD]">
                                {customer.repeatTimes === 0
                                  ? 'First-time buyer'
                                  : `${customer.repeatTimes} ${
                                      customer.repeatTimes === 1 ? 'repeat' : 'repeats'
                                    }`}
                              </p>
                            </td>
                            <td className="py-3.5 px-3 align-top text-right tabular-nums whitespace-nowrap">
                              <p className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                                {formatInr(customer.totalNetSpendRupees)}
                              </p>
                              {customer.totalRefundedRupees > 0 ? (
                                <p className="mt-0.5 text-[11px] text-[#9A5B06] dark:text-amber-300">
                                  {formatInr(customer.totalRefundedRupees)} refunded
                                </p>
                              ) : null}
                            </td>
                            <td className="py-3.5 px-3 align-top whitespace-nowrap">
                              <p className="text-[#3C463D] dark:text-[#D5DCE2] tabular-nums">
                                {formatIstShortDate(customer.lastOrderAt)}
                              </p>
                              {customer.recentOrderIds[0] ? (
                                <p className="mt-0.5 font-mono text-[10px] text-[#7A847B] dark:text-[#8A949E]">
                                  #{customer.recentOrderIds[0]}
                                </p>
                              ) : null}
                            </td>
                            <td className="py-3.5 pl-3 pr-6 align-top text-right whitespace-nowrap">
                              {customer.email ? (
                                <a
                                  href={buildDiscountMailto(customer)}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60"
                                >
                                  <Mail className="w-3 h-3" aria-hidden="true" />
                                  Email
                                </a>
                              ) : (
                                <span className="text-[11px] text-[#8A949E]">No email</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile Stacked List */}
                  <ul className="md:hidden divide-y divide-[#EAE5D9] dark:divide-[#353A41]">
                    {customers.map((customer) => (
                      <li key={customer.userId} className="px-4 py-4 space-y-2.5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] leading-snug">
                              <span className="text-[#3a6b35] dark:text-[#8FE09F] mr-1.5 tabular-nums">
                                #{customer.rank}
                              </span>
                              {customer.name}
                            </p>
                            {customer.email ? (
                              <p className="mt-0.5 text-[11px] text-[#5E685F] dark:text-[#B8C0C8] break-all">
                                {customer.email}
                              </p>
                            ) : null}
                            {customer.phone ? (
                              <p className="mt-0.5 text-[11px] text-[#6B756C] dark:text-[#9AA3AD] tabular-nums">
                                {customer.phone}
                              </p>
                            ) : null}
                          </div>
                          <div className="text-right shrink-0 tabular-nums">
                            <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                              {customer.paidOrderCount}{' '}
                              {customer.paidOrderCount === 1 ? 'order' : 'orders'}
                            </p>
                            <p className="text-[11px] text-[#6B756C] dark:text-[#9AA3AD]">
                              {formatInr(customer.totalNetSpendRupees)}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[11px] text-[#6B756C] dark:text-[#9AA3AD]">
                          <span className="tabular-nums">
                            {customer.repeatTimes === 0
                              ? 'First-time buyer'
                              : `${customer.repeatTimes} ${
                                  customer.repeatTimes === 1 ? 'repeat' : 'repeats'
                                }`}{' '}
                            · Last {formatIstShortDate(customer.lastOrderAt)}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {customer.email ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleCopyText(customer.email, customer.userId)
                                  }
                                  className="px-2.5 py-1.5 rounded-lg border border-[#DDD7C8] dark:border-[#3D434B] text-[#1D3F1E] dark:text-[#F4F6F4] font-semibold cursor-pointer"
                                >
                                  {copiedKey === customer.userId ? 'Copied' : 'Copy'}
                                </button>
                                <a
                                  href={buildDiscountMailto(customer)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1D3F1E] dark:bg-[#2E8B57] text-white font-semibold"
                                >
                                  <Mail className="w-3 h-3" aria-hidden="true" />
                                  Email
                                </a>
                              </>
                            ) : null}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Footer / Pagination */}
            <footer className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-5 sm:px-6 py-3 border-t border-[#EAE6DC] dark:border-[#353A41] bg-[#FBF9F4] dark:bg-[#1E2226] text-xs">
              <span className="text-[#6B756C] dark:text-[#9AA3AD] tabular-nums">
                {pagination
                  ? `Showing ${customers.length} of ${pagination.totalCount} ${
                      minOrders === 2 ? 'repeat' : 'paying'
                    } ${pagination.totalCount === 1 ? 'customer' : 'customers'}`
                  : ''}
              </span>

              <div className="flex items-center gap-2">
                {pagination && pagination.totalPages > 1 && (
                  <>
                    <button
                      type="button"
                      disabled={pagination.page <= 1 || loading}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#DDD7C8] dark:border-[#3D434B] bg-white dark:bg-[#262A2F] text-[#1D3F1E] dark:text-[#F4F6F4] font-semibold disabled:opacity-40 cursor-pointer"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                      Prev
                    </button>
                    <span className="text-[#5E685F] dark:text-[#9AA3AD] tabular-nums">
                      Page {pagination.page} of {pagination.totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={pagination.page >= pagination.totalPages || loading}
                      onClick={() =>
                        setPage((p) => Math.min(pagination.totalPages, p + 1))
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#DDD7C8] dark:border-[#3D434B] bg-white dark:bg-[#262A2F] text-[#1D3F1E] dark:text-[#F4F6F4] font-semibold disabled:opacity-40 cursor-pointer"
                    >
                      Next
                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-1.5 rounded-lg border border-[#DDD7C8] dark:border-[#3D434B] bg-white dark:bg-[#262A2F] hover:bg-[#F5F2EA] dark:hover:bg-[#32373E] text-[#1D3F1E] dark:text-[#F4F6F4] font-semibold transition-colors cursor-pointer"
                >
                  Close
                </button>
              </div>
            </footer>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
};
