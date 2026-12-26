import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from 'lucide-react';
import {
  type AnalyticsDatePreset,
  getCurrentIstDateKey,
  getCurrentIstMonthKey,
  isFutureIstMonth,
} from '../../../shared/analyticsDates.ts';
import type {
  AdminAnalysisReport,
  AdminOverviewMetrics,
  Order,
  OrderStatus,
} from '../types';
import { getOrderStatusMeta, getPaymentStatusMeta } from '../utils/orderStatus';
import { RepeatCustomersModal } from './RepeatCustomersModal';

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const DATE_PRESET_BUTTONS: { id: AnalyticsDatePreset; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'yesterday', label: 'Yesterday' },
  { id: '7d', label: 'Last 7 days' },
  { id: '30d', label: 'Last 30 days' },
  { id: '90d', label: 'Last 90 days' },
  { id: 'custom', label: 'Custom' },
];

const JOURNEY_STAGE_HINTS: Record<string, string> = {
  home_visit: 'Opened the homepage',
  category_explore: 'Browsed a category',
  product_view: 'Opened a product page',
  add_to_cart: 'Added an item to cart',
  checkout_started: 'Started checkout',
  order_completed: 'Paid order verified',
};

const FRIENDLY_PAGE_LABELS: Record<string, string> = {
  '/': 'Homepage',
  '/shop': 'Shop catalog',
  '/cart': 'Cart',
  '/checkout': 'Checkout',
  '/orders': 'Orders',
  '/account': 'Account',
  '/auth': 'Sign in',
  '/support': 'Support',
  '/reviews': 'Reviews',
  '/order-success': 'Order confirmation',
  '/privacy-policy': 'Privacy policy',
  '/terms': 'Terms',
  '/refund-policy': 'Refund policy',
  '/shipping-policy': 'Shipping policy',
};

function formatInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `₹${safe.toLocaleString('en-IN', {
    maximumFractionDigits: safe % 1 === 0 ? 0 : 2,
  })}`;
}

function formatCount(value: number | undefined | null): string {
  const safe = Number.isFinite(Number(value)) ? Number(value) : 0;
  return safe.toLocaleString('en-IN');
}

function formatMonthKey(year: number, month1To12: number): string {
  return `${year}-${String(month1To12).padStart(2, '0')}`;
}

function shiftMonthKey(monthKey: string, deltaMonths: number): string {
  const [yStr, mStr] = monthKey.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  return formatMonthKey(d.getUTCFullYear(), d.getUTCMonth() + 1);
}

function getFriendlyPageLabel(rawPath: string): { label: string; sub?: string } {
  if (FRIENDLY_PAGE_LABELS[rawPath]) {
    return { label: FRIENDLY_PAGE_LABELS[rawPath], sub: rawPath };
  }
  if (rawPath.startsWith('/shop?category=')) {
    const category = rawPath.slice('/shop?category='.length);
    return { label: `Category: ${category}`, sub: rawPath };
  }
  if (rawPath.startsWith('/product/')) {
    const slug = rawPath.slice('/product/'.length).replace(/-/g, ' ');
    const title = slug.replace(/\b\w/g, (ch) => ch.toUpperCase());
    return { label: title || 'Product page', sub: rawPath };
  }
  return { label: rawPath };
}

interface SectionHeaderProps {
  title: string;
  description: string;
  aside?: React.ReactNode;
}

const SectionHeader: React.FC<SectionHeaderProps> = ({ title, description, aside }) => (
  <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1.5">
    <div className="min-w-0">
      <h2 className="font-display text-[17px] font-bold tracking-tight text-[#1D3F1E] dark:text-[#F4F6F4] leading-snug">
        {title}
      </h2>
      <p className="text-xs text-[#5E685F] dark:text-[#9AA3AD] mt-0.5 leading-relaxed">
        {description}
      </p>
    </div>
    {aside ? (
      <div className="text-xs text-[#5E685F] dark:text-[#9AA3AD] shrink-0">{aside}</div>
    ) : null}
  </div>
);

interface MetricCellProps {
  label: string;
  scope: string;
  value: string;
  detail: string;
  valueTone?: 'default' | 'positive' | 'warning' | 'danger';
  large?: boolean;
  onClick?: () => void;
  actionLabel?: string;
}

const MetricCell: React.FC<MetricCellProps> = ({
  label,
  scope,
  value,
  detail,
  valueTone = 'default',
  large = false,
  onClick,
  actionLabel,
}) => {
  const toneClass =
    valueTone === 'positive'
      ? 'text-[#1D3F1E] dark:text-[#8FE09F]'
      : valueTone === 'warning'
        ? 'text-[#9A5B06] dark:text-amber-300'
        : valueTone === 'danger'
          ? 'text-[#B91C1C] dark:text-red-400'
          : 'text-[#1D3F1E] dark:text-[#F4F6F4]';

  const content = (
    <>
      <div className="flex items-center justify-between gap-2 min-h-[16px]">
        <span className="text-[11px] font-medium text-[#6B756C] dark:text-[#8A949E] leading-none">
          {scope}
        </span>
        {onClick && actionLabel ? (
          <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[#3a6b35] dark:text-[#8FE09F] whitespace-nowrap shrink-0 leading-none">
            {actionLabel}
            <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
          </span>
        ) : null}
      </div>
      <p className="mt-1.5 text-xs font-semibold text-[#3C463D] dark:text-[#D5DCE2] leading-snug">
        {label}
      </p>
      <p
        className={`mt-2 font-display font-bold tracking-tight tabular-nums leading-none ${
          large ? 'text-[28px]' : 'text-2xl'
        } ${toneClass}`}
      >
        {value}
      </p>
      <p className="mt-2 text-[11px] text-[#6B756C] dark:text-[#9AA3AD] leading-snug tabular-nums">
        {detail}
      </p>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="w-full h-full text-left p-4 sm:p-5 transition-colors hover:bg-[#F7F4EC] dark:hover:bg-[#2C3137] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#3a6b35]/60 cursor-pointer"
      >
        {content}
      </button>
    );
  }

  return <div className="p-4 sm:p-5">{content}</div>;
};

interface AdminAnalysisSectionProps {
  metrics: AdminOverviewMetrics | null;
  analysis: AdminAnalysisReport | null;
  loading: boolean;
  analysisLoading: boolean;
  analysisError: string;
  datePreset: AnalyticsDatePreset;
  customStart: string;
  customEnd: string;
  selectedMonthKey: string;
  recentOrders: Order[];
  lowStockThreshold: number;
  onSelectPreset: (preset: AnalyticsDatePreset) => void;
  onChangeCustomStart: (value: string) => void;
  onChangeCustomEnd: (value: string) => void;
  onApplyCustomRange: () => void;
  onSelectMonth: (monthKey: string) => void;
  onRetryAnalysis: () => void;
  onOpenOrders: (filter: 'All' | OrderStatus | 'Shortages', expandOrderId?: string) => void;
  onOpenInventory: () => void;
}

export const AdminAnalysisSection: React.FC<AdminAnalysisSectionProps> = ({
  metrics,
  analysis,
  loading,
  analysisLoading,
  analysisError,
  datePreset,
  customStart,
  customEnd,
  selectedMonthKey,
  recentOrders,
  lowStockThreshold,
  onSelectPreset,
  onChangeCustomStart,
  onChangeCustomEnd,
  onApplyCustomRange,
  onSelectMonth,
  onRetryAnalysis,
  onOpenOrders,
  onOpenInventory,
}) => {
  const currentIstDate = useMemo(() => getCurrentIstDateKey(), []);
  const currentIstMonth =
    analysis?.monthlyRevenue.currentMonthKey || getCurrentIstMonthKey();
  const currentIstYear = Number(currentIstMonth.split('-')[0]);
  const selectedYear = Number(selectedMonthKey.split('-')[0]) || currentIstYear;

  const [calendarYear, setCalendarYear] = useState<number>(selectedYear);
  const [repeatModalOpen, setRepeatModalOpen] = useState(false);
  const [showCalendarGrid, setShowCalendarGrid] = useState<boolean>(false);
  const [hoveredDayKey, setHoveredDayKey] = useState<string | null>(null);

  const isBusy = (loading && !metrics) || analysisLoading;

  const customRangeValidationError = useMemo(() => {
    if (datePreset !== 'custom') return '';
    if (!customStart || !customEnd) return 'Select both start and end dates.';
    if (customStart > customEnd) return 'Start date cannot be after end date.';
    if (customEnd > currentIstDate) return 'End date cannot be in the future (IST).';
    return '';
  }, [datePreset, customStart, customEnd, currentIstDate]);

  const traffic = analysis?.traffic;
  const journey = analysis?.journey;
  const business = analysis?.business;
  const monthlyRevenue = analysis?.monthlyRevenue;
  const selectedMonth = monthlyRevenue?.selectedMonth;
  const apiHealth = analysis?.apiHealth;

  // Period-filtered counts come strictly from `analysis.business` (never all-time fallbacks).
  const placedCount = business?.placedOrdersCount;
  const processingCount = business?.processingOrdersCount;
  const dispatchedCount = business?.dispatchedOrdersCount;
  const completedCount = business?.completedOrdersCount;
  const cancelledCount = business?.cancelledOrdersCount;
  const pendingOrdersCount = business?.pendingOrdersCount;
  const businessUnavailable = !business;
  const unavailableLabel = analysisError ? 'Period data unavailable' : 'Loading period data…';

  const periodShortLabel = useMemo(() => {
    if (datePreset === 'today') return 'Today';
    if (datePreset === 'yesterday') return 'Yesterday';
    if (datePreset === '7d') return '7 days';
    if (datePreset === '30d') return '30 days';
    if (datePreset === '90d') return '90 days';
    return 'Period';
  }, [datePreset]);

  const monthlyPoints = useMemo(
    () => monthlyRevenue?.recentSixMonths ?? metrics?.monthlyRevenues ?? [],
    [monthlyRevenue?.recentSixMonths, metrics?.monthlyRevenues]
  );

  const reversedMonthlyPoints = useMemo(
    () => [...monthlyPoints].reverse(),
    [monthlyPoints]
  );

  const maxMonthlyRevenue = useMemo(
    () => Math.max(1, ...monthlyPoints.map((point) => point.revenueRupees)),
    [monthlyPoints]
  );

  const maxDailyRevenue = useMemo(
    () => Math.max(1, ...(selectedMonth?.dailyBreakdown ?? []).map((d) => d.netRupees)),
    [selectedMonth?.dailyBreakdown]
  );

  const maxStageVisitors = useMemo(
    () => Math.max(1, ...(journey?.stages ?? []).map((s) => s.visitors)),
    [journey?.stages]
  );

  const maxTopPageViews = useMemo(
    () => Math.max(1, ...(traffic?.topPages ?? []).map((p) => p.views)),
    [traffic?.topPages]
  );

  const hoveredDay = useMemo(() => {
    if (!hoveredDayKey || !selectedMonth?.dailyBreakdown) return null;
    return selectedMonth.dailyBreakdown.find((d) => d.dateKey === hoveredDayKey) ?? null;
  }, [hoveredDayKey, selectedMonth?.dailyBreakdown]);

  const canNavigateNextMonth = !isFutureIstMonth(shiftMonthKey(selectedMonthKey, 1));
  const earliestAllowedYear = 2024;
  const canNavigatePrevCalendarYear = calendarYear > earliestAllowedYear;
  const canNavigateNextCalendarYear = calendarYear < currentIstYear;

  const handleOpenCalendar = () => {
    setCalendarYear(Number(selectedMonthKey.split('-')[0]) || currentIstYear);
    setShowCalendarGrid((prev) => !prev);
  };

  const monthLabel = traffic?.selectedMonthLabel ?? selectedMonth?.label ?? selectedMonthKey;
  const rangeLabel = analysis?.dateRange.label ?? 'Last 30 days';

  return (
    <div className="space-y-6 pb-4">
      {/* DATE RANGE CONTROL BAR */}
      <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] px-4 py-3.5 sm:px-5 sm:py-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Date Range
              </span>
              <span className="text-xs font-medium text-[#3a6b35] dark:text-[#8FE09F] tabular-nums">
                {rangeLabel}
              </span>
            </div>
            <p className="text-[11px] text-[#6B756C] dark:text-[#9AA3AD] mt-0.5">
              Updates period numbers below. All-time and monthly sections keep their own scope labeled clearly.
            </p>
          </div>

          <div
            role="group"
            aria-label="Select analysis date range"
            className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#F4F1E9] dark:bg-[#1E2226] self-start lg:self-auto"
          >
            {DATE_PRESET_BUTTONS.map((btn) => {
              const active = datePreset === btn.id;
              return (
                <button
                  key={btn.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectPreset(btn.id)}
                  className={`px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60 ${
                    active
                      ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white'
                      : 'text-[#4A544B] dark:text-[#C5CDD5] hover:text-[#1D3F1E] dark:hover:text-white hover:bg-white/70 dark:hover:bg-[#2A2F35]'
                  }`}
                >
                  {btn.label}
                </button>
              );
            })}
          </div>
        </div>

        {datePreset === 'custom' && (
          <div className="flex flex-wrap items-end gap-3 pt-3 border-t border-[#EAE5D9] dark:border-[#353A41]">
            <label className="space-y-1">
              <span className="block text-[11px] font-semibold text-[#4A544B] dark:text-[#B8C0C8]">
                Start date (IST)
              </span>
              <input
                type="date"
                value={customStart}
                max={currentIstDate}
                onChange={(e) => onChangeCustomStart(e.target.value)}
                className="px-3 py-2 min-h-[38px] rounded-lg bg-[#FBF9F4] dark:bg-[#1E2226] border border-[#DDD7C8] dark:border-[#3D434B] text-xs text-[#1D3F1E] dark:text-[#F4F6F4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/50 tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] font-semibold text-[#4A544B] dark:text-[#B8C0C8]">
                End date (IST)
              </span>
              <input
                type="date"
                value={customEnd}
                min={customStart || undefined}
                max={currentIstDate}
                onChange={(e) => onChangeCustomEnd(e.target.value)}
                className="px-3 py-2 min-h-[38px] rounded-lg bg-[#FBF9F4] dark:bg-[#1E2226] border border-[#DDD7C8] dark:border-[#3D434B] text-xs text-[#1D3F1E] dark:text-[#F4F6F4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/50 tabular-nums"
              />
            </label>
            <button
              type="button"
              disabled={Boolean(customRangeValidationError) || analysisLoading}
              onClick={onApplyCustomRange}
              className="px-4 py-2 min-h-[38px] rounded-lg bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60"
            >
              Apply range
            </button>
            {customRangeValidationError && (
              <p className="text-xs font-medium text-[#B91C1C] dark:text-red-400">
                {customRangeValidationError}
              </p>
            )}
          </div>
        )}
      </div>

      {/* ERROR BANNER */}
      {analysisError && (
        <div
          role="alert"
          className="px-4 py-3.5 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-xs text-[#B91C1C] dark:text-red-300 flex flex-wrap items-center justify-between gap-3"
        >
          <span>{analysisError}</span>
          <button
            type="button"
            onClick={onRetryAnalysis}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-lg bg-white dark:bg-[#262A2F] border border-red-200 dark:border-red-900/60 font-semibold text-xs cursor-pointer hover:bg-red-50 dark:hover:bg-red-950/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {/* SHORTAGE ALERT BANNER (PRESERVED) */}
      {(metrics?.shortageOrdersCount ?? 0) > 0 && (
        <div className="rounded-2xl bg-[#FDF5E4] dark:bg-amber-950/50 border border-[#EED9AF] dark:border-amber-800/60 px-4 py-4 sm:px-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-3 text-xs sm:text-sm text-[#7A4F0B] dark:text-amber-200">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="font-bold">
                {metrics!.shortageOrdersCount} paid order
                {metrics!.shortageOrdersCount === 1 ? '' : 's'} with inventory shortage
              </p>
              <p className="text-xs mt-0.5 text-[#7A4F0B]/90 dark:text-amber-300">
                A late online payment completed after the stock hold expired. Allocate stock or refund before shipping.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOpenOrders('Shortages')}
            className="px-4 py-2 min-h-[38px] rounded-lg bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60"
          >
            Resolve shortages
          </button>
        </div>
      )}

      {/* 1. VISITORS & TRAFFIC */}
      <section className="space-y-3" aria-labelledby="analysis-traffic-heading">
        <div id="analysis-traffic-heading">
          <SectionHeader
            title="Visitors & Traffic"
            description="Customer storefront visits only. Admin console pages and signed-in admin activity are excluded."
          />
        </div>

        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 divide-y sm:divide-y-0 lg:divide-x divide-[#EAE5D9] dark:divide-[#353A41]">
            <MetricCell
              label="Total Visitors"
              scope="All-time"
              value={
                isBusy
                  ? '—'
                  : formatCount(traffic?.totalVisitorsAllTime ?? metrics?.totalVisitorsCount ?? 0)
              }
              detail={`${formatCount(traffic?.totalVisitsAllTime ?? metrics?.totalVisitsCount ?? 0)} total sessions`}
            />
            <MetricCell
              label="Monthly Visitors"
              scope={monthLabel.split(' ')[0]}
              value={isBusy ? '—' : formatCount(traffic?.monthlyVisitors ?? 0)}
              detail={`Unique in ${monthLabel}`}
            />
            <MetricCell
              label="Returning Visitors"
              scope="All-time"
              value={isBusy ? '—' : formatCount(traffic?.returningVisitorsAllTime ?? 0)}
              detail={`${formatCount(traffic?.returningVisitorsInPeriod ?? 0)} in period · 2+ sessions`}
            />
            <MetricCell
              label="Repeat Customers"
              scope="All-time"
              value={isBusy ? '—' : formatCount(traffic?.repeatCustomersAllTime ?? 0)}
              detail={`${formatCount(traffic?.repeatCustomersInPeriod ?? 0)} in period · 2+ paid orders`}
              onClick={() => setRepeatModalOpen(true)}
              actionLabel="Details"
            />
            <MetricCell
              label="Page Views"
              scope={periodShortLabel}
              value={isBusy ? '—' : formatCount(traffic?.pageViewsInPeriod ?? 0)}
              detail={`${formatCount(traffic?.periodVisitors ?? 0)} unique in period`}
            />
          </div>

          {/* Most Visited Pages */}
          <div className="border-t border-[#EAE5D9] dark:border-[#353A41] px-4 py-4 sm:px-5">
            <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
              <p className="text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Most Visited Pages
              </p>
              <span className="text-[11px] text-[#6B756C] dark:text-[#9AA3AD] tabular-nums">
                {rangeLabel}
              </span>
            </div>
            {!traffic || traffic.topPages.length === 0 ? (
              <p className="text-xs text-[#6B756C] dark:text-[#9AA3AD] py-3">
                No page views recorded in this date range yet. Views appear automatically as shoppers browse the store.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-3">
                {traffic.topPages.slice(0, 8).map((page) => {
                  const widthPct = Math.max(4, Math.round((page.views / maxTopPageViews) * 100));
                  const friendly = getFriendlyPageLabel(page.path);
                  return (
                    <div key={page.path} className="space-y-1.5">
                      <div className="flex items-baseline justify-between gap-3 text-xs">
                        <div className="min-w-0 truncate">
                          <span className="font-medium text-[#1D3F1E] dark:text-[#F4F6F4]">
                            {friendly.label}
                          </span>
                          {friendly.sub && (
                            <span className="ml-1.5 text-[11px] text-[#7A847B] dark:text-[#8A949E]">
                              {friendly.sub}
                            </span>
                          )}
                        </div>
                        <span className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums shrink-0">
                          {formatCount(page.views)}
                        </span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[#EFECE3] dark:bg-[#1E2226] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#3a6b35] dark:bg-[#52B788]"
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 2. SALES & REVENUE */}
      <section className="space-y-3" aria-labelledby="analysis-business-heading">
        <div id="analysis-business-heading">
          <SectionHeader
            title="Sales & Revenue"
            description="Only verified payments and refunds are counted. Test orders are excluded."
            aside={<span className="tabular-nums">{rangeLabel}</span>}
          />
        </div>

        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden">
          {/* Revenue row (primary focus) */}
          <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#EAE5D9] dark:divide-[#353A41]">
            <MetricCell
              label="Net Revenue"
              scope={periodShortLabel}
              large
              valueTone="positive"
              value={businessUnavailable ? '—' : formatInr(business.netCollectedRevenueRupees)}
              detail={`All-time net: ${formatInr(metrics?.netRevenueRupees ?? metrics?.totalRevenueRupees ?? 0)}`}
            />
            <MetricCell
              label="Gross Sales"
              scope={periodShortLabel}
              large
              value={businessUnavailable ? '—' : formatInr(business.grossSalesRupees)}
              detail={`All-time gross: ${formatInr(metrics?.grossRevenueRupees ?? 0)}`}
            />
            <MetricCell
              label="Refunded"
              scope={periodShortLabel}
              large
              valueTone={
                !businessUnavailable && business.refundedAmountRupees > 0 ? 'warning' : 'default'
              }
              value={businessUnavailable ? '—' : formatInr(business.refundedAmountRupees)}
              detail={`All-time refunded: ${formatInr(metrics?.totalRefundedRupees ?? 0)}`}
            />
          </div>

          {/* Order & unit breakdown row */}
          <div className="border-t border-[#EAE5D9] dark:border-[#353A41] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 lg:divide-x divide-[#EAE5D9] dark:divide-[#353A41]">
            <MetricCell
              label="Units Sold"
              scope={periodShortLabel}
              value={businessUnavailable ? '—' : formatCount(business.totalUnitsSold)}
              detail={
                businessUnavailable
                  ? unavailableLabel
                  : `${formatCount(business.qualifyingPaidOrdersCount)} paid orders · ${formatCount(metrics?.totalUnitsSold ?? 0)} all-time`
              }
            />
            <MetricCell
              label="Total Orders"
              scope={periodShortLabel}
              value={businessUnavailable ? '—' : formatCount(business.totalOrdersCount)}
              detail={
                businessUnavailable
                  ? unavailableLabel
                  : `${completedCount ?? 0} completed · ${cancelledCount ?? 0} cancelled`
              }
            />
            <MetricCell
              label="Pending Orders"
              scope={periodShortLabel}
              value={businessUnavailable ? '—' : formatCount(pendingOrdersCount ?? 0)}
              detail={
                businessUnavailable
                  ? unavailableLabel
                  : `${placedCount ?? 0} placed · ${processingCount ?? 0} processing · ${dispatchedCount ?? 0} dispatched`
              }
              onClick={() => onOpenOrders((placedCount ?? 0) > 0 ? 'Order Placed' : 'All')}
              actionLabel="View orders"
            />
            <MetricCell
              label="Refunded Orders"
              scope={periodShortLabel}
              value={businessUnavailable ? '—' : formatCount(business.refundedOrdersCount)}
              detail={
                businessUnavailable
                  ? unavailableLabel
                  : `${formatInr(business.refundedAmountRupees)} refunded in period`
              }
            />
          </div>
        </div>
      </section>

      {/* 3. CUSTOMER JOURNEY */}
      <section className="space-y-3" aria-labelledby="analysis-journey-heading">
        <div id="analysis-journey-heading">
          <SectionHeader
            title="Customer Journey"
            description={`How shoppers in ${journey?.cohortMonthLabel ?? monthLabel} moved from visiting your store to completing a paid order.`}
            aside={
              <span className="tabular-nums font-medium text-[#1D3F1E] dark:text-[#8FE09F]">
                {formatCount(journey?.cohortVisitors ?? 0)} visitors ·{' '}
                {formatCount(journey?.verifiedCompletedOrdersInMonth ?? 0)} verified orders
              </span>
            }
          />
        </div>

        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden">
          {!journey || journey.stages.length === 0 ? (
            analysisError ? (
              <div className="py-8 px-5 text-center text-xs text-[#6B756C] dark:text-[#9AA3AD]">
                Customer journey data is temporarily unavailable. Use Retry above to reload.
              </div>
            ) : (
              <div className="p-5 space-y-3" aria-busy="true" aria-label="Loading customer journey">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-7 rounded-lg bg-[#F4F1E9] dark:bg-[#1E2226] animate-pulse"
                  />
                ))}
              </div>
            )
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-xs min-w-[680px]">
                  <thead>
                    <tr className="text-left text-[#5E685F] dark:text-[#9AA3AD] border-b border-[#EAE5D9] dark:border-[#353A41] bg-[#FAF8F3] dark:bg-[#212529]">
                      <th className="py-2.5 pl-5 pr-3 font-semibold">Shopping Step</th>
                      <th className="py-2.5 px-3 font-semibold w-40">Volume</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Visitors</th>
                      <th className="py-2.5 px-3 font-semibold text-right">% of Month</th>
                      <th className="py-2.5 px-3 font-semibold text-right">From Prev. Step</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Did Not Continue</th>
                      <th className="py-2.5 pl-3 pr-5 font-semibold text-right">Stopped Here</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EAE5D9]/80 dark:divide-[#353A41]/80 tabular-nums">
                    {journey.stages.map((stage, idx) => {
                      const barPct =
                        stage.visitors > 0
                          ? Math.max(5, Math.round((stage.visitors / maxStageVisitors) * 100))
                          : 0;
                      const hint = JOURNEY_STAGE_HINTS[stage.key];
                      const isFinal = stage.key === 'order_completed';
                      return (
                        <tr
                          key={stage.key}
                          className="text-[#3C463D] dark:text-[#D5DCE2] hover:bg-[#FAF8F3]/70 dark:hover:bg-[#2C3137]/50 transition-colors"
                        >
                          <td className="py-3 pl-5 pr-3">
                            <div className="flex items-start gap-2.5">
                              <span className="text-[11px] font-semibold text-[#6B756C] dark:text-[#8A949E] w-4 pt-0.5 shrink-0">
                                {idx + 1}.
                              </span>
                              <div className="min-w-0">
                                <p className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] leading-tight">
                                  {stage.label}
                                </p>
                                {hint && (
                                  <p className="text-[11px] text-[#6B756C] dark:text-[#9AA3AD] mt-0.5">
                                    {hint}
                                  </p>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <div className="h-2 rounded-full bg-[#EFECE3] dark:bg-[#1E2226] overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  isFinal
                                    ? 'bg-[#1D3F1E] dark:bg-[#8FE09F]'
                                    : 'bg-[#3a6b35] dark:bg-[#52B788]'
                                }`}
                                style={{ width: `${barPct}%` }}
                              />
                            </div>
                          </td>
                          <td className="py-3 px-3 text-right font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                            {formatCount(stage.visitors)}
                          </td>
                          <td className="py-3 px-3 text-right">{stage.percentOfCohort}%</td>
                          <td className="py-3 px-3 text-right">
                            {idx === 0 ? '—' : `${stage.conversionFromPrevious}%`}
                          </td>
                          <td className="py-3 px-3 text-right text-[#6B756C] dark:text-[#9AA3AD]">
                            {formatCount(stage.notProgressedFromStage)}
                          </td>
                          <td className="py-3 pl-3 pr-5 text-right">
                            {isFinal ? (
                              <span className="font-semibold text-[#3a6b35] dark:text-[#8FE09F]">
                                Completed
                              </span>
                            ) : stage.droppedAtStage > 0 ? (
                              <span className="font-semibold text-[#9A5B06] dark:text-amber-300">
                                {formatCount(stage.droppedAtStage)}
                              </span>
                            ) : (
                              <span className="text-[#6B756C] dark:text-[#8A949E]">0</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="px-5 py-2.5 border-t border-[#EAE5D9] dark:border-[#353A41] bg-[#FAF8F3]/60 dark:bg-[#212529]/60 text-[11px] text-[#6B756C] dark:text-[#9AA3AD] leading-relaxed">
                Shoppers can skip steps (for example, opening a product link directly). &ldquo;Stopped Here&rdquo; shows the last recorded step, not a guaranteed browser exit. Completed orders count verified payments for this month.
              </p>
            </>
          )}
        </div>
      </section>

      {/* 4. MONTHLY REVENUE & 6-MONTH TREND */}
      <section className="space-y-3" aria-labelledby="analysis-monthly-heading">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div id="analysis-monthly-heading" className="min-w-0">
            <h2 className="font-display text-[17px] font-bold tracking-tight text-[#1D3F1E] dark:text-[#F4F6F4] leading-snug">
              Monthly Revenue
            </h2>
            <p className="text-xs text-[#5E685F] dark:text-[#9AA3AD] mt-0.5 leading-relaxed">
              Inspect daily sales for any past or current month (IST) and compare the last 6 months.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-xl bg-white dark:bg-[#262A2F] border border-[#EAE5D9] dark:border-[#353A41]">
            <button
              type="button"
              onClick={() => onSelectMonth(shiftMonthKey(selectedMonthKey, -1))}
              disabled={analysisLoading}
              aria-label="Previous month"
              className="p-1.5 min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-[#1D3F1E] dark:text-[#F4F6F4] hover:bg-[#F4F1E9] dark:hover:bg-[#32383F] transition-colors cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60"
            >
              <ChevronLeft className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={handleOpenCalendar}
              aria-expanded={showCalendarGrid}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[34px] rounded-lg text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] hover:bg-[#F4F1E9] dark:hover:bg-[#32383F] transition-colors cursor-pointer min-w-[136px] justify-center whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60"
            >
              <Calendar className="w-3.5 h-3.5 text-[#3a6b35] dark:text-[#8FE09F]" aria-hidden="true" />
              <span>{selectedMonth?.label ?? selectedMonthKey}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (canNavigateNextMonth) {
                  onSelectMonth(shiftMonthKey(selectedMonthKey, 1));
                }
              }}
              disabled={!canNavigateNextMonth || analysisLoading}
              aria-label="Next month"
              className="p-1.5 min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-[#1D3F1E] dark:text-[#F4F6F4] hover:bg-[#F4F1E9] dark:hover:bg-[#32383F] transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60"
            >
              <ChevronRight className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden">
          {/* Expandable Month/Year Picker */}
          {showCalendarGrid && (
            <div className="px-5 py-4 border-b border-[#EAE5D9] dark:border-[#353A41] bg-[#FAF8F3] dark:bg-[#212529] space-y-3">
              <div className="flex items-center justify-between max-w-md mx-auto">
                <button
                  type="button"
                  disabled={!canNavigatePrevCalendarYear}
                  aria-label="Previous year"
                  onClick={() => setCalendarYear((y) => y - 1)}
                  className="p-1.5 min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-[#1D3F1E] dark:text-[#F4F6F4] hover:bg-white dark:hover:bg-[#2C3137] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60"
                >
                  <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                </button>
                <span className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                  {calendarYear}
                </span>
                <button
                  type="button"
                  disabled={!canNavigateNextCalendarYear}
                  aria-label="Next year"
                  onClick={() => setCalendarYear((y) => y + 1)}
                  className="p-1.5 min-w-[34px] min-h-[34px] flex items-center justify-center rounded-lg text-[#1D3F1E] dark:text-[#F4F6F4] hover:bg-white dark:hover:bg-[#2C3137] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60"
                >
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
              <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5 max-w-2xl mx-auto">
                {MONTH_SHORT.map((label, idx) => {
                  const mk = formatMonthKey(calendarYear, idx + 1);
                  const disabled = isFutureIstMonth(mk);
                  const isSelected = mk === selectedMonthKey;
                  return (
                    <button
                      key={mk}
                      type="button"
                      disabled={disabled}
                      aria-pressed={isSelected}
                      onClick={() => {
                        onSelectMonth(mk);
                        setShowCalendarGrid(false);
                      }}
                      className={`py-2 px-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60 ${
                        isSelected
                          ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] text-white cursor-pointer'
                          : disabled
                            ? 'text-[#A8AFA9] dark:text-[#5F6770] cursor-not-allowed'
                            : 'text-[#1D3F1E] dark:text-[#F4F6F4] hover:bg-white dark:hover:bg-[#2C3137] cursor-pointer'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Selected Month Summary Strip (flat hairline dividers, no nested boxes) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 lg:divide-x divide-[#EAE5D9] dark:divide-[#353A41] tabular-nums">
            <div className="p-4">
              <p className="text-[11px] font-medium text-[#6B756C] dark:text-[#9AA3AD]">Month</p>
              <p className="mt-1 text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
                {selectedMonth?.label ?? selectedMonthKey}
              </p>
            </div>
            <div className="p-4">
              <p className="text-[11px] font-medium text-[#6B756C] dark:text-[#9AA3AD]">Units Sold</p>
              <p className="mt-1 text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {formatCount(selectedMonth?.unitsSold ?? 0)}
              </p>
            </div>
            <div className="p-4">
              <p className="text-[11px] font-medium text-[#6B756C] dark:text-[#9AA3AD]">Orders</p>
              <p className="mt-1 text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {formatCount(selectedMonth?.ordersCount ?? 0)}
              </p>
            </div>
            <div className="p-4">
              <p className="text-[11px] font-medium text-[#6B756C] dark:text-[#9AA3AD]">Gross Sales</p>
              <p className="mt-1 text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                {formatInr(selectedMonth?.grossRevenueRupees ?? 0)}
              </p>
            </div>
            <div className="p-4">
              <p className="text-[11px] font-medium text-[#6B756C] dark:text-[#9AA3AD]">Refunded</p>
              <p
                className={`mt-1 text-sm font-bold ${
                  (selectedMonth?.refundedRupees ?? 0) > 0
                    ? 'text-[#9A5B06] dark:text-amber-300'
                    : 'text-[#1D3F1E] dark:text-[#F4F6F4]'
                }`}
              >
                {formatInr(selectedMonth?.refundedRupees ?? 0)}
              </p>
            </div>
            <div className="p-4 bg-[#EEF4ED]/70 dark:bg-[#22352A]/70">
              <p className="text-[11px] font-semibold text-[#1D3F1E] dark:text-[#8FE09F]">
                Net Revenue
              </p>
              <p className="mt-1 text-sm font-extrabold text-[#1D3F1E] dark:text-[#8FE09F]">
                {formatInr(selectedMonth?.netRevenueRupees ?? 0)}
              </p>
            </div>
          </div>

          {/* Daily Net Revenue Chart */}
          <div className="border-t border-[#EAE5D9] dark:border-[#353A41] px-4 py-4 sm:px-5 space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Daily Net Revenue · {selectedMonth?.label ?? selectedMonthKey} (IST)
              </p>
              <span className="text-[11px] text-[#5E685F] dark:text-[#9AA3AD] tabular-nums">
                {hoveredDay
                  ? `${hoveredDay.label}: ${formatInr(hoveredDay.netRupees)} · ${hoveredDay.ordersCount} ${hoveredDay.ordersCount === 1 ? 'order' : 'orders'} · ${hoveredDay.unitsSold} units`
                  : 'Hover or tap a day bar to inspect'}
              </span>
            </div>

            {selectedMonth && selectedMonth.ordersCount === 0 ? (
              <p className="py-6 text-center text-xs text-[#6B756C] dark:text-[#9AA3AD]">
                No paid orders recorded in {selectedMonth.label}. Future dates are never estimated.
              </p>
            ) : selectedMonth && selectedMonth.dailyBreakdown.length > 0 ? (
              <div
                className="flex items-end gap-1 h-28 overflow-x-auto pb-1 border-b border-[#EFECE3] dark:border-[#353A41]"
                onMouseLeave={() => setHoveredDayKey(null)}
              >
                {selectedMonth.dailyBreakdown.map((dayPoint) => {
                  const heightPct =
                    dayPoint.netRupees > 0
                      ? Math.max(12, Math.round((dayPoint.netRupees / maxDailyRevenue) * 100))
                      : 0;
                  const isHovered = hoveredDayKey === dayPoint.dateKey;
                  return (
                    <button
                      key={dayPoint.dateKey}
                      type="button"
                      onMouseEnter={() => setHoveredDayKey(dayPoint.dateKey)}
                      onFocus={() => setHoveredDayKey(dayPoint.dateKey)}
                      onBlur={() => setHoveredDayKey(null)}
                      aria-label={`${dayPoint.label}: ${formatInr(dayPoint.netRupees)}, ${dayPoint.ordersCount} orders`}
                      title={`${dayPoint.label}: ${formatInr(dayPoint.netRupees)} (${dayPoint.ordersCount} orders, ${dayPoint.unitsSold} units)`}
                      className="flex flex-col items-center gap-1.5 flex-1 min-w-[16px] cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#3a6b35]/60 rounded"
                    >
                      <div className="w-full h-20 flex items-end justify-center">
                        <div
                          className={`w-full max-w-[18px] rounded-t transition-opacity ${
                            heightPct > 0
                              ? isHovered
                                ? 'bg-[#1D3F1E] dark:bg-[#8FE09F]'
                                : 'bg-[#3a6b35] dark:bg-[#52B788]'
                              : isHovered
                                ? 'bg-[#C9C2B2] dark:bg-[#4A525C]'
                                : 'bg-[#E9E4D8] dark:bg-[#32383F]'
                          }`}
                          style={{ height: heightPct > 0 ? `${heightPct}%` : '3px' }}
                        />
                      </div>
                      <span
                        className={`text-[10px] tabular-nums leading-none ${
                          isHovered || heightPct > 0
                            ? 'font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]'
                            : 'text-[#7A847B] dark:text-[#8A949E]'
                        }`}
                      >
                        {dayPoint.day}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>

          {/* 6-Month Comparison: Side-by-side Chart + Table on desktop */}
          {monthlyPoints.length > 0 && (
            <div className="border-t border-[#EAE5D9] dark:border-[#353A41] grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[#EAE5D9] dark:divide-[#353A41]">
              {/* Left: 6-Month Bar Chart */}
              <div className="lg:col-span-6 p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                    Last 6 Months
                  </p>
                  <span className="text-[11px] text-[#6B756C] dark:text-[#9AA3AD]">
                    Click a month to inspect
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-2 items-end">
                  {monthlyPoints.map((point) => {
                    const pct =
                      point.revenueRupees > 0
                        ? Math.max(12, Math.round((point.revenueRupees / maxMonthlyRevenue) * 100))
                        : 0;
                    const shortMonth = point.label.split(' ')[0] || point.monthKey;
                    const isSelected = point.monthKey === selectedMonthKey;
                    return (
                      <button
                        key={point.monthKey}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => onSelectMonth(point.monthKey)}
                        className={`flex flex-col items-center gap-1.5 min-w-0 p-2 rounded-xl transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60 ${
                          isSelected
                            ? 'bg-[#EEF4ED] dark:bg-[#22352A]'
                            : 'hover:bg-[#FAF8F3] dark:hover:bg-[#2C3137]'
                        }`}
                      >
                        <span className="text-[11px] font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums truncate max-w-full">
                          {formatInr(point.revenueRupees)}
                        </span>
                        <div className="w-full h-24 flex items-end justify-center px-0.5">
                          <div
                            className={`w-full max-w-[34px] rounded-t-md ${
                              pct > 0
                                ? isSelected
                                  ? 'bg-[#1D3F1E] dark:bg-[#8FE09F]'
                                  : 'bg-[#3a6b35] dark:bg-[#52B788]'
                                : 'bg-[#EAE5D9] dark:bg-[#353A41]'
                            }`}
                            style={{ height: pct > 0 ? `${pct}%` : '3px' }}
                          />
                        </div>
                        <div className="text-center leading-tight">
                          <p
                            className={`text-[11px] ${
                              isSelected
                                ? 'font-bold text-[#1D3F1E] dark:text-[#8FE09F]'
                                : 'font-medium text-[#4A544B] dark:text-[#C5CDD5]'
                            }`}
                          >
                            {shortMonth}
                          </p>
                          <p className="text-[10px] text-[#6B756C] dark:text-[#9AA3AD] tabular-nums mt-0.5">
                            {point.ordersCount} {point.ordersCount === 1 ? 'order' : 'orders'}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Right: Exact Monthly Ledger */}
              <div className="lg:col-span-6 p-4 sm:p-5 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[#5E685F] dark:text-[#9AA3AD] border-b border-[#EAE5D9] dark:border-[#353A41]">
                      <th className="py-2 pr-2 font-semibold">Month</th>
                      <th className="py-2 px-2 font-semibold text-right">Orders</th>
                      <th className="py-2 px-2 font-semibold text-right">Gross</th>
                      <th className="py-2 px-2 font-semibold text-right">Refunds</th>
                      <th className="py-2 pl-2 font-semibold text-right">Net Revenue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EAE5D9]/70 dark:divide-[#353A41]/70 tabular-nums">
                    {reversedMonthlyPoints.map((point) => {
                      const isSelected = point.monthKey === selectedMonthKey;
                      return (
                        <tr
                          key={point.monthKey}
                          onClick={() => onSelectMonth(point.monthKey)}
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-[#EEF4ED]/70 dark:bg-[#22352A]/60 text-[#1D3F1E] dark:text-[#F4F6F4]'
                              : 'text-[#3C463D] dark:text-[#D5DCE2] hover:bg-[#FAF8F3] dark:hover:bg-[#2C3137]'
                          }`}
                        >
                          <td className={`py-2.5 pr-2 ${isSelected ? 'font-bold' : 'font-medium'}`}>
                            {point.label}
                          </td>
                          <td className="py-2.5 px-2 text-right">{point.ordersCount}</td>
                          <td className="py-2.5 px-2 text-right">{formatInr(point.grossRupees)}</td>
                          <td className="py-2.5 px-2 text-right">
                            {formatInr(point.refundedRupees)}
                          </td>
                          <td className="py-2.5 pl-2 text-right font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                            {formatInr(point.revenueRupees)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 5. TOP SELLING PRODUCTS & RECENT ORDERS */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <section className="lg:col-span-6 flex flex-col gap-3">
          <SectionHeader
            title="Top 5 Products"
            description={`Best sellers in ${rangeLabel} (paid non-test orders).`}
          />
          <div className="flex-1 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden flex flex-col">
            {!business || business.topSellingProducts.length === 0 ? (
              <div className="flex-1 flex items-center justify-center px-5 py-10 text-center">
                <p className="text-xs text-[#6B756C] dark:text-[#9AA3AD] max-w-xs leading-relaxed">
                  No paid product sales in this date range yet. Choose a wider date range above to see top sellers.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[#5E685F] dark:text-[#9AA3AD] border-b border-[#EAE5D9] dark:border-[#353A41] bg-[#FAF8F3] dark:bg-[#212529]">
                      <th className="py-2.5 pl-5 pr-2 font-semibold w-8">#</th>
                      <th className="py-2.5 px-2 font-semibold">Product</th>
                      <th className="py-2.5 px-2 font-semibold text-right">Units</th>
                      <th className="py-2.5 pl-2 pr-5 font-semibold text-right">Revenue</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EAE5D9]/80 dark:divide-[#353A41]/80 tabular-nums">
                    {business.topSellingProducts.slice(0, 5).map((prod, idx) => (
                      <tr
                        key={prod.productId}
                        className="text-[#3C463D] dark:text-[#D5DCE2] hover:bg-[#FAF8F3]/70 dark:hover:bg-[#2C3137]/50 transition-colors"
                      >
                        <td className="py-3 pl-5 pr-2 font-semibold text-[#6B756C] dark:text-[#8A949E]">
                          {idx + 1}
                        </td>
                        <td className="py-3 px-2 font-medium text-[#1D3F1E] dark:text-[#F4F6F4]">
                          {prod.productName}
                        </td>
                        <td className="py-3 px-2 text-right">{formatCount(prod.unitsSold)}</td>
                        <td className="py-3 pl-2 pr-5 text-right font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          {formatInr(prod.revenueRupees)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        <section className="lg:col-span-6 flex flex-col gap-3">
          <SectionHeader
            title="Recent Orders"
            description="Latest orders placed across your storefront. Click any row to open details."
            aside={
              <button
                type="button"
                onClick={() => onOpenOrders('All')}
                className="font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:text-[#1D3F1E] dark:hover:text-white underline underline-offset-4 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60 rounded"
              >
                View all
              </button>
            }
          />
          <div className="flex-1 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden flex flex-col">
            {recentOrders.length === 0 ? (
              <div className="flex-1 flex items-center justify-center px-5 py-10 text-center">
                <p className="text-xs text-[#6B756C] dark:text-[#9AA3AD]">No orders recorded yet.</p>
              </div>
            ) : (
              <div className="divide-y divide-[#EAE5D9]/80 dark:divide-[#353A41]/80">
                {recentOrders.map((order) => {
                  const sMeta = getOrderStatusMeta(order.status);
                  const pStatus =
                    order.payment?.paymentStatus ?? order.paymentStatus ?? 'Pending';
                  const pMeta = getPaymentStatusMeta(pStatus);
                  const isTestOrder = Boolean(
                    order.isTestOrder ||
                      order.payment?.isTestPayment ||
                      pStatus === 'NOT CHARGED'
                  );
                  return (
                    <button
                      key={order.id}
                      type="button"
                      onClick={() => onOpenOrders('All', order.id)}
                      className="w-full text-left flex items-center justify-between gap-4 px-5 py-3.5 hover:bg-[#FAF8F3] dark:hover:bg-[#2C3137] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#3a6b35]/60"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate tabular-nums">
                          #{order.id} · {order.customerName || order.address.fullName}
                        </p>
                        <p className="text-[11px] text-[#5E685F] dark:text-[#9AA3AD] mt-0.5 flex flex-wrap items-center gap-x-1.5">
                          <span className="font-medium text-[#1D3F1E]/85 dark:text-[#D5DCE2]">
                            {sMeta.label}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={
                              pStatus === 'Paid'
                                ? 'font-medium text-[#3a6b35] dark:text-[#8FE09F]'
                                : pStatus === 'Failed' || pStatus === 'Refunded'
                                  ? 'font-medium text-[#9A5B06] dark:text-amber-300'
                                  : ''
                            }
                          >
                            {pMeta.label}
                          </span>
                          {isTestOrder && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-medium text-[#9A5B06] dark:text-amber-300">
                                Test order
                              </span>
                            </>
                          )}
                        </p>
                      </div>
                      <div className="text-right tabular-nums shrink-0">
                        <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                          {formatInr(order.total)}
                        </p>
                        <p className="text-[11px] text-[#6B756C] dark:text-[#9AA3AD] mt-0.5">
                          {order.placedAt}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 6. STOCK ALERTS (PRESERVED) */}
      {(metrics?.lowStockAlerts ?? []).length > 0 && (
        <section className="space-y-3" aria-labelledby="analysis-stock-heading">
          <div id="analysis-stock-heading">
            <SectionHeader
              title="Stock Alerts"
              description={`${formatCount(metrics?.outOfStockVariantsCount ?? 0)} out of stock · ${formatCount(metrics?.lowStockVariantsCount ?? 0)} at or below ${metrics?.lowStockThreshold ?? lowStockThreshold} units.`}
              aside={
                <button
                  type="button"
                  onClick={onOpenInventory}
                  className="font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:text-[#1D3F1E] dark:hover:text-white underline underline-offset-4 cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3a6b35]/60 rounded"
                >
                  Manage inventory
                </button>
              }
            />
          </div>

          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 divide-y sm:divide-y-0 divide-[#EAE5D9] dark:divide-[#353A41]">
              {metrics!.lowStockAlerts.slice(0, 6).map((alert, idx) => (
                <div
                  key={alert.variantId}
                  className={`flex items-center justify-between gap-3 px-4 py-3.5 sm:px-5 ${
                    idx >= 2 ? 'sm:border-t sm:border-[#EAE5D9] dark:sm:border-[#353A41]' : ''
                  } ${
                    idx >= 3
                      ? 'lg:border-t lg:border-[#EAE5D9] dark:lg:border-[#353A41]'
                      : 'lg:border-t-0'
                  } ${
                    idx % 2 === 1 ? 'sm:border-l sm:border-[#EAE5D9] dark:sm:border-[#353A41] lg:border-l-0' : ''
                  } ${
                    idx % 3 !== 0 ? 'lg:border-l lg:border-[#EAE5D9] dark:lg:border-[#353A41]' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
                      {alert.productName}{' '}
                      <span className="font-normal text-[#6B756C] dark:text-[#9AA3AD]">
                        ({alert.packSize})
                      </span>
                    </p>
                    <p className="text-[11px] text-[#6B756C] dark:text-[#9AA3AD] mt-0.5">
                      {alert.isActive ? 'Live on storefront' : 'Archived'}
                    </p>
                  </div>
                  <span
                    className={`text-xs font-semibold tabular-nums whitespace-nowrap shrink-0 ${
                      alert.stockCount <= 0
                        ? 'text-[#B91C1C] dark:text-red-400'
                        : 'text-[#9A5B06] dark:text-amber-300'
                    }`}
                  >
                    {alert.stockCount <= 0 ? 'Out of stock' : `${alert.stockCount} left`}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* 7. WEBSITE & SERVER HEALTH */}
      <section className="space-y-3" aria-labelledby="analysis-health-heading">
        <div id="analysis-health-heading">
          <SectionHeader
            title="Website & Server Health"
            description={`Monitors speed and errors across your store's server requests (images & CSS excluded).${
              apiHealth?.monitoringSinceDateKey
                ? ` Tracking since ${apiHealth.monitoringSinceDateKey}.`
                : ''
            }`}
            aside={
              <span className="tabular-nums">
                Health checks: {formatCount(apiHealth?.healthCheckRequests ?? 0)}
              </span>
            }
          />
        </div>

        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] overflow-hidden">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 divide-y sm:divide-y-0 lg:divide-x divide-[#EAE5D9] dark:divide-[#353A41]">
            <MetricCell
              label="Total Requests"
              scope={periodShortLabel}
              value={formatCount(apiHealth?.totalRequests ?? 0)}
              detail="All /api/* calls"
            />
            <MetricCell
              label="Successful"
              scope="2xx / 3xx"
              valueTone="positive"
              value={formatCount(apiHealth?.successRequests ?? 0)}
              detail="Completed normally"
            />
            <MetricCell
              label="Client Errors"
              scope="4xx"
              valueTone={(apiHealth?.error4xxRequests ?? 0) > 0 ? 'warning' : 'default'}
              value={formatCount(apiHealth?.error4xxRequests ?? 0)}
              detail="Auth, missing, or invalid"
            />
            <MetricCell
              label="Server Errors"
              scope="5xx"
              valueTone={(apiHealth?.error5xxRequests ?? 0) > 0 ? 'danger' : 'default'}
              value={formatCount(apiHealth?.error5xxRequests ?? 0)}
              detail="Needs immediate attention"
            />
            <div className="col-span-2 sm:col-span-1">
              <MetricCell
                label="Avg Response"
                scope="Speed"
                value={`${formatCount(Math.round(apiHealth?.avgResponseMs ?? 0))} ms`}
                detail="Average server reply time"
              />
            </div>
          </div>

          <div className="border-t border-[#EAE5D9] dark:border-[#353A41]">
            {!apiHealth || apiHealth.topEndpoints.length === 0 ? (
              <p className="text-xs text-[#6B756C] dark:text-[#9AA3AD] py-6 px-5 text-center">
                Server endpoint stats appear automatically as shoppers and admins use the site.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[#5E685F] dark:text-[#9AA3AD] border-b border-[#EAE5D9] dark:border-[#353A41] bg-[#FAF8F3] dark:bg-[#212529]">
                      <th className="py-2.5 pl-5 pr-3 font-semibold">Server Endpoint</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Requests</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Errors (4xx/5xx)</th>
                      <th className="py-2.5 pl-3 pr-5 font-semibold text-right">Avg Time</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EAE5D9]/80 dark:divide-[#353A41]/80 tabular-nums">
                    {apiHealth.topEndpoints.slice(0, 8).map((ep) => (
                      <tr
                        key={ep.endpoint}
                        className="text-[#3C463D] dark:text-[#D5DCE2] hover:bg-[#FAF8F3]/70 dark:hover:bg-[#2C3137]/50 transition-colors"
                      >
                        <td className="py-2.5 pl-5 pr-3 font-mono text-[11px] text-[#1D3F1E] dark:text-[#F4F6F4]">
                          {ep.endpoint}
                        </td>
                        <td className="py-2.5 px-3 text-right font-semibold">
                          {formatCount(ep.count)}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {ep.errors > 0 ? (
                            <span className="font-semibold text-[#9A5B06] dark:text-amber-300">
                              {formatCount(ep.errors)}
                            </span>
                          ) : (
                            <span className="text-[#6B756C] dark:text-[#8A949E]">0</span>
                          )}
                        </td>
                        <td className="py-2.5 pl-3 pr-5 text-right">
                          {formatCount(Math.round(ep.avgResponseMs))} ms
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </section>

      <RepeatCustomersModal
        open={repeatModalOpen}
        onClose={() => setRepeatModalOpen(false)}
      />
    </div>
  );
};
