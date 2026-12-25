import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Calendar,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Globe,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  TrendingUp,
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

function formatInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return `₹${safe.toLocaleString('en-IN', {
    maximumFractionDigits: safe % 1 === 0 ? 0 : 2,
  })}`;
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
  const [showCalendarGrid, setShowCalendarGrid] = useState<boolean>(false);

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

  // Never fall back to all-time metrics.ordersByStatus inside period-filtered cards.
  const placedCount = business?.placedOrdersCount;
  const processingCount = business?.processingOrdersCount;
  const dispatchedCount = business?.dispatchedOrdersCount;
  const completedCount = business?.completedOrdersCount;
  const cancelledCount = business?.cancelledOrdersCount;
  const pendingOrdersCount = business?.pendingOrdersCount;
  const businessUnavailable = !business;
  const unavailableLabel = analysisError ? 'Period data unavailable' : 'Loading period data…';

  const monthlyPoints =
    monthlyRevenue?.recentSixMonths ?? metrics?.monthlyRevenues ?? [];
  const maxMonthlyRevenue = Math.max(
    1,
    ...monthlyPoints.map((point) => point.revenueRupees)
  );
  const maxDailyRevenue = Math.max(
    1,
    ...(selectedMonth?.dailyBreakdown ?? []).map((d) => d.netRupees)
  );
  const maxStageVisitors = Math.max(
    1,
    ...(journey?.stages ?? []).map((s) => s.visitors)
  );
  const maxTopPageViews = Math.max(
    1,
    ...(traffic?.topPages ?? []).map((p) => p.views)
  );

  const canNavigateNextMonth = !isFutureIstMonth(shiftMonthKey(selectedMonthKey, 1));
  const earliestAllowedYear = 2024;
  const canNavigatePrevCalendarYear = calendarYear > earliestAllowedYear;
  const canNavigateNextCalendarYear = calendarYear < currentIstYear;

  const handleOpenCalendar = () => {
    setCalendarYear(Number(selectedMonthKey.split('-')[0]) || currentIstYear);
    setShowCalendarGrid((prev) => !prev);
  };

  return (
    <div className="space-y-5">
      {/* COMMON DATE FILTER BAR */}
      <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <Calendar className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F] shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Analysis Period
              </p>
              <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] truncate">
                {analysis?.dateRange.label ?? 'Last 30 days'} · Asia/Kolkata (IST) · All-time totals remain unfiltered
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {DATE_PRESET_BUTTONS.map((btn) => {
              const active = datePreset === btn.id;
              return (
                <button
                  key={btn.id}
                  type="button"
                  onClick={() => onSelectPreset(btn.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] border-[#1D3F1E] dark:border-[#2E8B57] text-white'
                      : 'bg-[#FBF9F4] dark:bg-[#212529] border-[#EAE5D9] dark:border-[#353A41] text-neutral-700 dark:text-[#D5DCE2] hover:border-[#3a6b35] dark:hover:border-[#6DD184]'
                  }`}
                >
                  {btn.label}
                </button>
              );
            })}
          </div>
        </div>

        {datePreset === 'custom' && (
          <div className="flex flex-wrap items-end gap-3 pt-3 border-t border-[#EAE6DC]/70 dark:border-[#353A41]/70">
            <label className="space-y-1">
              <span className="block text-[11px] font-semibold text-neutral-600 dark:text-[#B8C0C8]">
                Start Date (IST)
              </span>
              <input
                type="date"
                value={customStart}
                max={currentIstDate}
                onChange={(e) => onChangeCustomStart(e.target.value)}
                className="px-3 py-1.5 rounded-lg bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] text-xs text-[#1D3F1E] dark:text-[#F4F6F4] focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] font-semibold text-neutral-600 dark:text-[#B8C0C8]">
                End Date (IST)
              </span>
              <input
                type="date"
                value={customEnd}
                min={customStart || undefined}
                max={currentIstDate}
                onChange={(e) => onChangeCustomEnd(e.target.value)}
                className="px-3 py-1.5 rounded-lg bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] text-xs text-[#1D3F1E] dark:text-[#F4F6F4] focus:outline-none focus:border-[#3a6b35] dark:focus:border-[#6DD184]"
              />
            </label>
            <button
              type="button"
              disabled={Boolean(customRangeValidationError) || analysisLoading}
              onClick={onApplyCustomRange}
              className="px-4 py-1.5 rounded-lg bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Apply Range
            </button>
            {customRangeValidationError && (
              <p className="text-[11px] font-medium text-red-600 dark:text-red-400">
                {customRangeValidationError}
              </p>
            )}
          </div>
        )}
      </div>

      {analysisError && (
        <div className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/45 border border-red-200 dark:border-red-900/60 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-3">
          <span>{analysisError}</span>
          <button
            type="button"
            onClick={onRetryAnalysis}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white dark:bg-[#262A2F] border border-red-200 dark:border-red-900/60 font-semibold text-xs cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            Retry
          </button>
        </div>
      )}

      {/* Shortage Alert Banner (Preserved from Overview) */}
      {(metrics?.shortageOrdersCount ?? 0) > 0 && (
        <div className="rounded-2xl bg-[#FDF5E4] dark:bg-amber-950/55 border border-[#EED9AF] dark:border-amber-800/60 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs sm:text-sm text-[#7A4F0B] dark:text-amber-300">
            <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {metrics!.shortageOrdersCount} Paid Order
                {metrics!.shortageOrdersCount === 1 ? '' : 's'} with Inventory Shortage
              </p>
              <p className="text-xs mt-0.5">
                Late online payment succeeded after stock reservation expired. Allocate stock or
                refund the customer before dispatch.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOpenOrders('Shortages')}
            className="px-4 py-2 rounded-xl bg-[#1D3F1E] dark:bg-[#2E8B57] hover:bg-[#3a6b35] dark:hover:bg-[#38A169] text-white text-xs font-semibold cursor-pointer"
          >
            Resolve Shortages
          </button>
        </div>
      )}

      {/* SECTION A — WEBSITE TRAFFIC */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] flex items-center gap-2">
            <Globe className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
            <span>Website Traffic &amp; Visitors</span>
          </h2>
          <span className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
            Public storefront only · Admin excluded
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
            <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Total Visitors (All-Time)
            </p>
            <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
              {isBusy
                ? '—'
                : (traffic?.totalVisitorsAllTime ?? metrics?.totalVisitorsCount ?? 0).toLocaleString('en-IN')}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
              {(traffic?.totalVisitsAllTime ?? metrics?.totalVisitsCount ?? 0).toLocaleString('en-IN')} total sessions
            </p>
          </div>

          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
            <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Monthly Visitors
            </p>
            <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
              {isBusy ? '—' : (traffic?.monthlyVisitors ?? 0).toLocaleString('en-IN')}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] truncate">
              {traffic?.selectedMonthLabel ?? selectedMonthKey}
            </p>
          </div>

          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
            <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Returning Visitors
            </p>
            <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
              {isBusy ? '—' : (traffic?.returningVisitorsAllTime ?? 0).toLocaleString('en-IN')}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
              {(traffic?.returningVisitorsInPeriod ?? 0).toLocaleString('en-IN')} in period · &gt;1 session
            </p>
          </div>

          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
            <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Repeat Customers
            </p>
            <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
              {isBusy ? '—' : (traffic?.repeatCustomersAllTime ?? 0).toLocaleString('en-IN')}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
              {(traffic?.repeatCustomersInPeriod ?? 0).toLocaleString('en-IN')} in period · &gt;1 paid order
            </p>
          </div>

          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
            <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Page Views (Period)
            </p>
            <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
              {isBusy ? '—' : (traffic?.pageViewsInPeriod ?? 0).toLocaleString('en-IN')}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
              {(traffic?.periodVisitors ?? 0).toLocaleString('en-IN')} unique in period
            </p>
          </div>
        </div>

        {/* Most Visited Public Pages */}
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
              Most Visited Public Pages
            </p>
            <span className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
              {analysis?.dateRange.label ?? 'Selected period'}
            </span>
          </div>
          {!traffic || traffic.topPages.length === 0 ? (
            <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] py-4 text-center">
              Page view breakdown will appear automatically as shoppers browse public storefront pages.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2.5">
              {traffic.topPages.slice(0, 8).map((page) => {
                const widthPct = Math.max(4, Math.round((page.views / maxTopPageViews) * 100));
                return (
                  <div key={page.path} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-neutral-700 dark:text-[#D5DCE2] truncate">
                        {page.path}
                      </span>
                      <span className="font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums shrink-0">
                        {page.views.toLocaleString('en-IN')}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-[#F2EDE2] dark:bg-[#212529] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#3a6b35] dark:bg-[#38A169]"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* SECTION B — CUSTOMER JOURNEY & FUNNEL DROP-OFF */}
      <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4] flex items-center gap-2">
              <GitBranch className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
              <span>Customer Journey Funnel</span>
            </h2>
            <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] mt-0.5">
              Monthly cohort: {journey?.cohortMonthLabel ?? selectedMonthKey} ·{' '}
              {(journey?.cohortVisitors ?? 0).toLocaleString('en-IN')} unique visitors ·
              Funnel drop-off based on last recorded stage (not guaranteed browser exits)
            </p>
          </div>
          <span className="px-2.5 py-1 rounded-lg bg-[#e8f0e6] dark:bg-[#253A2E] text-[11px] font-semibold text-[#1D3F1E] dark:text-[#8FE09F] tabular-nums">
            {journey?.verifiedCompletedOrdersInMonth ?? 0} verified completed orders
          </span>
        </div>

        {!journey || journey.stages.length === 0 ? (
          analysisError ? (
            <div className="rounded-xl border border-dashed border-[#EAE5D9] dark:border-[#353A41] py-8 px-4 text-center text-xs text-neutral-500 dark:text-[#9AA3AD]">
              Customer journey data is temporarily unavailable. Use Retry above to reload.
            </div>
          ) : (
            <div className="h-36 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] animate-pulse" />
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs min-w-[640px]">
              <thead>
                <tr className="text-left text-neutral-500 dark:text-[#9AA3AD] border-b border-[#EAE6DC] dark:border-[#353A41]">
                  <th className="py-2 pr-3 font-semibold">Journey Stage</th>
                  <th className="py-2 px-3 font-semibold w-44">Volume</th>
                  <th className="py-2 px-2 font-semibold text-right">Visitors</th>
                  <th className="py-2 px-2 font-semibold text-right">% of Cohort</th>
                  <th className="py-2 px-2 font-semibold text-right">Step Conv.</th>
                  <th className="py-2 px-2 font-semibold text-right">Not Progressed</th>
                  <th className="py-2 pl-2 font-semibold text-right">Stage Drop-off</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE6DC]/60 dark:divide-[#353A41]/60 tabular-nums">
                {journey.stages.map((stage, idx) => {
                  const barPct =
                    stage.visitors > 0
                      ? Math.max(5, Math.round((stage.visitors / maxStageVisitors) * 100))
                      : 0;
                  return (
                    <tr key={stage.key} className="text-neutral-700 dark:text-[#D5DCE2]">
                      <td className="py-2.5 pr-3">
                        <div className="flex items-center gap-2">
                          <span className="w-5 h-5 rounded-md bg-[#F2EDE2] dark:bg-[#212529] text-[10px] font-bold text-[#1D3F1E] dark:text-[#8FE09F] flex items-center justify-center shrink-0">
                            {idx + 1}
                          </span>
                          <span className="font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
                            {stage.label}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="h-2 rounded-full bg-[#F2EDE2] dark:bg-[#212529] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              stage.key === 'order_completed'
                                ? 'bg-[#1D3F1E] dark:bg-[#6DD184]'
                                : 'bg-[#3a6b35] dark:bg-[#38A169]'
                            }`}
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                        {stage.visitors.toLocaleString('en-IN')}
                      </td>
                      <td className="py-2.5 px-2 text-right">{stage.percentOfCohort}%</td>
                      <td className="py-2.5 px-2 text-right">
                        {idx === 0 ? '—' : `${stage.conversionFromPrevious}%`}
                      </td>
                      <td className="py-2.5 px-2 text-right text-neutral-500 dark:text-[#9AA3AD]">
                        {stage.notProgressedFromStage.toLocaleString('en-IN')}
                      </td>
                      <td className="py-2.5 pl-2 text-right">
                        {stage.key === 'order_completed' ? (
                          <span className="text-[#3a6b35] dark:text-[#8FE09F] font-semibold">
                            Completed
                          </span>
                        ) : (
                          <span className="text-amber-700 dark:text-amber-300 font-semibold">
                            {stage.droppedAtStage.toLocaleString('en-IN')}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* SECTION C — BUSINESS PERFORMANCE (SALES, ORDERS & REVENUE) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-sm font-bold text-[#1D3F1E] dark:text-[#F4F6F4] flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
            <span>Business Performance ({analysis?.dateRange.label ?? 'Selected period'})</span>
          </h2>
          <span className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
            Verified payments &amp; refunds · Test orders excluded
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
            <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Total Sales (Units)
            </p>
            <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
              {businessUnavailable ? '—' : business.totalUnitsSold.toLocaleString('en-IN')}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
              {businessUnavailable
                ? unavailableLabel
                : `${business.qualifyingPaidOrdersCount.toLocaleString('en-IN')} paid orders · ${(metrics?.totalUnitsSold ?? 0).toLocaleString('en-IN')} all-time units`}
            </p>
          </div>

          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
            <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Total Orders
            </p>
            <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
              {businessUnavailable ? '—' : business.totalOrdersCount.toLocaleString('en-IN')}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
              {businessUnavailable
                ? unavailableLabel
                : `${completedCount ?? 0} completed · ${cancelledCount ?? 0} cancelled`}
            </p>
          </div>

          <button
            type="button"
            onClick={() => onOpenOrders((placedCount ?? 0) > 0 ? 'Order Placed' : 'All')}
            className="text-left bg-white dark:bg-[#262A2F] hover:border-[#3a6b35] dark:hover:border-[#6DD184] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4 transition-colors cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
                Pending Orders
              </p>
              <span className="text-[11px] font-semibold text-[#3a6b35] dark:text-[#8FE09F]">
                View
              </span>
            </div>
            <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
              {businessUnavailable ? '—' : (pendingOrdersCount ?? 0).toLocaleString('en-IN')}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
              {businessUnavailable
                ? unavailableLabel
                : `${placedCount ?? 0} placed · ${processingCount ?? 0} processing · ${dispatchedCount ?? 0} dispatched`}
            </p>
          </button>

          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
            <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Refunded Orders
            </p>
            <p className="mt-2 font-display text-2xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
              {businessUnavailable ? '—' : business.refundedOrdersCount.toLocaleString('en-IN')}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
              {businessUnavailable
                ? unavailableLabel
                : `${formatInr(business.refundedAmountRupees)} refunded in period`}
            </p>
          </div>
        </div>

        {/* Revenue Trio */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
            <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Gross Sales (Period)
            </p>
            <p className="mt-1.5 font-display text-xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
              {businessUnavailable ? '—' : formatInr(business.grossSalesRupees)}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
              All-time gross: {formatInr(metrics?.grossRevenueRupees ?? 0)}
            </p>
          </div>
          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-4">
            <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Total Refunded (Period)
            </p>
            <p className="mt-1.5 font-display text-xl font-extrabold text-amber-700 dark:text-amber-300 tabular-nums">
              {businessUnavailable ? '—' : formatInr(business.refundedAmountRupees)}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
              All-time refunded: {formatInr(metrics?.totalRefundedRupees ?? 0)}
            </p>
          </div>
          <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#3a6b35]/35 dark:border-[#2E8B57]/60 p-4">
            <p className="text-xs font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Net Collected Revenue (Period)
            </p>
            <p className="mt-1.5 font-display text-xl font-extrabold text-[#1D3F1E] dark:text-[#8FE09F] tabular-nums">
              {businessUnavailable ? '—' : formatInr(business.netCollectedRevenueRupees)}
            </p>
            <p className="mt-1 text-[11px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
              All-time net: {formatInr(metrics?.netRevenueRupees ?? metrics?.totalRevenueRupees ?? 0)}
            </p>
          </div>
        </div>
      </section>

      {/* SECTION D — MONTHLY REVENUE CALENDAR & TREND */}
      <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4] flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
              <span>Monthly Revenue Calendar</span>
            </h2>
            <p className="text-xs text-neutral-500 dark:text-[#9AA3AD]">
              Select any past or current month (IST) · Future months are disabled
            </p>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onSelectMonth(shiftMonthKey(selectedMonthKey, -1))}
              disabled={analysisLoading}
              aria-label="Previous month"
              className="p-2 rounded-lg bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] text-[#1D3F1E] dark:text-[#F4F6F4] hover:border-[#3a6b35] dark:hover:border-[#6DD184] cursor-pointer disabled:opacity-50"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={handleOpenCalendar}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] hover:border-[#3a6b35] dark:hover:border-[#6DD184] cursor-pointer min-w-[132px] justify-center"
            >
              <Calendar className="w-3.5 h-3.5 text-[#3a6b35] dark:text-[#8FE09F]" />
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
              className="p-2 rounded-lg bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] text-[#1D3F1E] dark:text-[#F4F6F4] hover:border-[#3a6b35] dark:hover:border-[#6DD184] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Interactive Month/Year Picker Grid */}
        {showCalendarGrid && (
          <div className="p-3.5 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] space-y-3">
            <div className="flex items-center justify-between">
              <button
                type="button"
                disabled={!canNavigatePrevCalendarYear}
                onClick={() => setCalendarYear((y) => y - 1)}
                className="p-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-sm font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums">
                {calendarYear}
              </span>
              <button
                type="button"
                disabled={!canNavigateNextCalendarYear}
                onClick={() => setCalendarYear((y) => y + 1)}
                className="p-1.5 rounded-lg border border-[#EAE5D9] dark:border-[#353A41] text-[#1D3F1E] dark:text-[#F4F6F4] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
              {MONTH_SHORT.map((label, idx) => {
                const mk = formatMonthKey(calendarYear, idx + 1);
                const disabled = isFutureIstMonth(mk);
                const isSelected = mk === selectedMonthKey;
                return (
                  <button
                    key={mk}
                    type="button"
                    disabled={disabled}
                    onClick={() => {
                      onSelectMonth(mk);
                      setShowCalendarGrid(false);
                    }}
                    className={`py-2 px-2 rounded-lg text-xs font-semibold border transition-colors ${
                      isSelected
                        ? 'bg-[#1D3F1E] dark:bg-[#2E8B57] border-[#1D3F1E] dark:border-[#2E8B57] text-white cursor-pointer'
                        : disabled
                          ? 'bg-transparent border-[#EAE6DC]/50 dark:border-[#353A41]/50 text-neutral-400 dark:text-[#5F6770] cursor-not-allowed'
                          : 'bg-white dark:bg-[#262A2F] border-[#EAE5D9] dark:border-[#353A41] text-[#1D3F1E] dark:text-[#F4F6F4] hover:border-[#3a6b35] dark:hover:border-[#6DD184] cursor-pointer'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Selected Month Summary Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 tabular-nums">
          <div className="p-3 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41]">
            <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">Month</p>
            <p className="mt-1 text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
              {selectedMonth?.label ?? selectedMonthKey}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41]">
            <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Units Sold
            </p>
            <p className="mt-1 text-sm font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
              {(selectedMonth?.unitsSold ?? 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41]">
            <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">Orders</p>
            <p className="mt-1 text-sm font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
              {(selectedMonth?.ordersCount ?? 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41]">
            <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Gross Sales
            </p>
            <p className="mt-1 text-sm font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
              {formatInr(selectedMonth?.grossRevenueRupees ?? 0)}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41]">
            <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Refunded
            </p>
            <p className="mt-1 text-sm font-extrabold text-amber-700 dark:text-amber-300">
              {formatInr(selectedMonth?.refundedRupees ?? 0)}
            </p>
          </div>
          <div className="p-3 rounded-xl bg-[#e8f0e6] dark:bg-[#253A2E] border border-[#3a6b35]/30 dark:border-[#2E8B57]/50">
            <p className="text-[11px] font-semibold text-[#1D3F1E] dark:text-[#8FE09F]">
              Net Revenue
            </p>
            <p className="mt-1 text-sm font-extrabold text-[#1D3F1E] dark:text-[#8FE09F]">
              {formatInr(selectedMonth?.netRevenueRupees ?? 0)}
            </p>
          </div>
        </div>

        {/* Daily Breakdown for Selected Month */}
        {selectedMonth && selectedMonth.ordersCount === 0 ? (
          <div className="rounded-xl border border-dashed border-[#EAE5D9] dark:border-[#353A41] py-7 px-4 text-center">
            <p className="text-xs font-semibold text-[#1D3F1E] dark:text-[#F4F6F4]">
              No qualifying paid orders recorded in {selectedMonth.label}.
            </p>
            <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD] mt-1">
              Net collected revenue for this month is ₹0. Future dates are never estimated.
            </p>
          </div>
        ) : selectedMonth && selectedMonth.dailyBreakdown.length > 0 ? (
          <div className="pt-2 border-t border-[#EAE6DC]/70 dark:border-[#353A41]/70 space-y-2">
            <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Daily Net Collected Revenue · {selectedMonth.label} (IST)
            </p>
            <div className="flex items-end gap-1 h-24 overflow-x-auto pb-1">
              {selectedMonth.dailyBreakdown.map((dayPoint) => {
                const heightPct =
                  dayPoint.netRupees > 0
                    ? Math.max(10, Math.round((dayPoint.netRupees / maxDailyRevenue) * 100))
                    : 0;
                return (
                  <div
                    key={dayPoint.dateKey}
                    className="flex flex-col items-center gap-1 flex-1 min-w-[14px]"
                    title={`${dayPoint.label}: ${formatInr(dayPoint.netRupees)} (${dayPoint.ordersCount} orders, ${dayPoint.unitsSold} units)`}
                  >
                    <div className="w-full h-16 flex items-end justify-center">
                      <div
                        className={`w-full max-w-[18px] rounded-t ${
                          heightPct > 0
                            ? 'bg-[#3a6b35] dark:bg-[#38A169]'
                            : 'bg-[#EAE5D9]/60 dark:bg-[#353A41]/70'
                        }`}
                        style={{ height: heightPct > 0 ? `${heightPct}%` : '3px' }}
                      />
                    </div>
                    <span className="text-[9px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                      {dayPoint.day}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* 6-Month Bar Trend + Ledger Ending at Selected Month */}
        {monthlyPoints.length > 0 && (
          <div className="pt-3 border-t border-[#EAE6DC]/70 dark:border-[#353A41]/70 space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                6-Month Trend ending {selectedMonth?.label ?? selectedMonthKey}
              </p>
              <span className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
                Click a month to inspect
              </span>
            </div>
            <div className="grid grid-cols-6 gap-2 sm:gap-3 items-end">
              {monthlyPoints.map((point) => {
                const pct =
                  point.revenueRupees > 0
                    ? Math.max(10, Math.round((point.revenueRupees / maxMonthlyRevenue) * 100))
                    : 0;
                const shortMonth = point.label.split(' ')[0] || point.monthKey;
                const isSelected = point.monthKey === selectedMonthKey;
                return (
                  <button
                    key={point.monthKey}
                    type="button"
                    onClick={() => onSelectMonth(point.monthKey)}
                    className={`flex flex-col items-center gap-1.5 min-w-0 p-1.5 rounded-xl transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#e8f0e6]/70 dark:bg-[#253A2E]/70'
                        : 'hover:bg-[#FBF9F4] dark:hover:bg-[#212529]'
                    }`}
                  >
                    <span className="text-[11px] font-bold text-[#1D3F1E] dark:text-[#F4F6F4] tabular-nums truncate max-w-full">
                      {formatInr(point.revenueRupees)}
                    </span>
                    <div className="w-full h-24 flex items-end justify-center px-1">
                      <div
                        className={`w-full max-w-[38px] rounded-t-md transition-all ${
                          pct > 0
                            ? isSelected
                              ? 'bg-[#1D3F1E] dark:bg-[#6DD184]'
                              : 'bg-[#3a6b35] dark:bg-[#38A169]'
                            : 'bg-[#EAE5D9] dark:bg-[#353A41]'
                        }`}
                        style={{ height: pct > 0 ? `${pct}%` : '4px' }}
                      />
                    </div>
                    <div className="text-center leading-tight">
                      <p className="text-[11px] font-semibold text-neutral-700 dark:text-[#D5DCE2]">
                        {shortMonth}
                      </p>
                      <p className="text-[10px] text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                        {point.ordersCount} {point.ordersCount === 1 ? 'sale' : 'sales'}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-neutral-500 dark:text-[#9AA3AD] border-b border-[#EAE6DC]/70 dark:border-[#353A41]/70">
                    <th className="py-1.5 font-semibold">Month</th>
                    <th className="py-1.5 font-semibold text-right">Orders</th>
                    <th className="py-1.5 font-semibold text-right">Gross</th>
                    <th className="py-1.5 font-semibold text-right">Refunded</th>
                    <th className="py-1.5 font-semibold text-right">Net Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE6DC]/60 dark:divide-[#353A41]/60 tabular-nums">
                  {[...monthlyPoints].reverse().map((point) => (
                    <tr
                      key={point.monthKey}
                      onClick={() => onSelectMonth(point.monthKey)}
                      className={`cursor-pointer ${
                        point.monthKey === selectedMonthKey
                          ? 'bg-[#e8f0e6]/50 dark:bg-[#253A2E]/50 text-[#1D3F1E] dark:text-[#F4F6F4]'
                          : 'text-neutral-700 dark:text-[#D5DCE2] hover:bg-[#FBF9F4] dark:hover:bg-[#212529]'
                      }`}
                    >
                      <td className="py-1.5 font-medium">{point.label}</td>
                      <td className="py-1.5 text-right">{point.ordersCount}</td>
                      <td className="py-1.5 text-right">{formatInr(point.grossRupees)}</td>
                      <td className="py-1.5 text-right">{formatInr(point.refundedRupees)}</td>
                      <td className="py-1.5 text-right font-bold">
                        {formatInr(point.revenueRupees)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* SECTION E — TOP 5 SELLING PRODUCTS + RECENT ORDERS */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-6 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4] flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
                <span>Top 5 Selling Products</span>
              </h2>
              <p className="text-xs text-neutral-500 dark:text-[#9AA3AD]">
                {analysis?.dateRange.label ?? 'Selected period'} · Paid non-test orders
              </p>
            </div>
          </div>

          {!business || business.topSellingProducts.length === 0 ? (
            <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] py-8 text-center">
              No product sales recorded in this date range yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-neutral-500 dark:text-[#9AA3AD] border-b border-[#EAE6DC] dark:border-[#353A41]">
                    <th className="py-2 font-semibold">#</th>
                    <th className="py-2 font-semibold">Product</th>
                    <th className="py-2 font-semibold text-right">Units</th>
                    <th className="py-2 font-semibold text-right">Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAE6DC]/60 dark:divide-[#353A41]/60 tabular-nums">
                  {business.topSellingProducts.slice(0, 5).map((prod, idx) => (
                    <tr key={prod.productId} className="text-neutral-700 dark:text-[#D5DCE2]">
                      <td className="py-2.5 font-bold text-[#3a6b35] dark:text-[#8FE09F] w-7">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 pr-2 font-medium text-[#1D3F1E] dark:text-[#F4F6F4]">
                        {prod.productName}
                      </td>
                      <td className="py-2.5 text-right">{prod.unitsSold.toLocaleString('en-IN')}</td>
                      <td className="py-2.5 text-right font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                        {formatInr(prod.revenueRupees)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Recent / Latest Orders (Preserved from Overview) */}
        <div className="lg:col-span-6 bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Recent / Latest Orders
              </h2>
              <p className="text-xs text-neutral-500 dark:text-[#9AA3AD]">
                Latest orders placed across storefront
              </p>
            </div>
            <button
              type="button"
              onClick={() => onOpenOrders('All')}
              className="text-xs font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4] underline underline-offset-4 cursor-pointer whitespace-nowrap shrink-0"
            >
              View All
            </button>
          </div>

          {recentOrders.length === 0 ? (
            <p className="text-xs text-neutral-600 dark:text-[#B8C0C8] py-6 text-center">
              No orders recorded yet.
            </p>
          ) : (
            <div className="divide-y divide-[#EAE6DC] dark:divide-[#353A41]">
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
                    className="w-full text-left flex items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-1 hover:bg-[#FBF9F4] dark:hover:bg-[#2D3238] rounded-lg px-1.5 -mx-1.5 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate tabular-nums">
                        #{order.id} · {order.customerName || order.address.fullName}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1">
                        {isTestOrder && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/45 border border-amber-300 dark:border-amber-700/70 text-amber-800 dark:text-amber-300 text-[10px] font-bold uppercase tracking-wider">
                            TEST ORDER
                          </span>
                        )}
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${sMeta.badgeClass}`}
                        >
                          {sMeta.label}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${pMeta.badgeClass}`}
                        >
                          {pMeta.label}
                        </span>
                      </div>
                    </div>
                    <div className="text-right tabular-nums shrink-0">
                      <p className="text-xs font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
                        {formatInr(order.total)}
                      </p>
                      <p className="text-[10px] text-neutral-500 dark:text-[#9AA3AD]">
                        {order.placedAt}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Compact Low & Out-of-Stock Alerts (Preserved from Overview) */}
      {(metrics?.lowStockAlerts ?? []).length > 0 && (
        <div className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4]">
                Low &amp; Out-of-Stock Alerts
              </h2>
              <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] tabular-nums">
                {metrics?.outOfStockVariantsCount ?? 0} out of stock ·{' '}
                {metrics?.lowStockVariantsCount ?? 0} at or below{' '}
                {metrics?.lowStockThreshold ?? lowStockThreshold} units
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenInventory}
              className="text-xs font-semibold text-[#3a6b35] dark:text-[#8FE09F] hover:text-[#1D3F1E] dark:hover:text-[#F4F6F4] underline underline-offset-4 cursor-pointer whitespace-nowrap shrink-0"
            >
              Manage Inventory
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {metrics!.lowStockAlerts.slice(0, 6).map((alert) => (
              <div
                key={alert.variantId}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41]"
              >
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#1D3F1E] dark:text-[#F4F6F4] truncate">
                    {alert.productName} ({alert.packSize})
                  </p>
                  <p className="text-[11px] text-neutral-500 dark:text-[#9AA3AD]">
                    {alert.isActive ? 'Active on storefront' : 'Archived product'}
                  </p>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-md text-xs font-bold tabular-nums shrink-0 ${
                    alert.stockCount <= 0
                      ? 'bg-red-50 dark:bg-red-950/45 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-900/60'
                      : 'bg-[#FDF5E4] dark:bg-amber-950/55 text-[#7A4F0B] dark:text-amber-300 border border-[#EED9AF] dark:border-amber-800/60'
                  }`}
                >
                  {alert.stockCount <= 0 ? 'Out of Stock' : `${alert.stockCount} left`}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SECTION F — WEBSITE / API HEALTH */}
      <section className="bg-white dark:bg-[#262A2F] rounded-2xl border border-[#EAE5D9] dark:border-[#353A41] p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-bold text-[#1D3F1E] dark:text-[#F4F6F4] flex items-center gap-2">
              <Activity className="w-4 h-4 text-[#3a6b35] dark:text-[#8FE09F]" />
              <span>Website &amp; API Health</span>
            </h2>
            <p className="text-xs text-neutral-500 dark:text-[#9AA3AD]">
              Scope: /api/* requests only ({analysis?.dateRange.label ?? 'Selected period'}) ·
              Static assets &amp; bodies excluded
              {apiHealth?.monitoringSinceDateKey
                ? ` · Monitoring since ${apiHealth.monitoringSinceDateKey}`
                : ''}
            </p>
          </div>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE5D9] dark:border-[#353A41] text-[11px] font-semibold text-neutral-600 dark:text-[#B8C0C8] tabular-nums">
            <ShieldCheck className="w-3.5 h-3.5 text-[#3a6b35] dark:text-[#8FE09F]" />
            Health checks (separate): {(apiHealth?.healthCheckRequests ?? 0).toLocaleString('en-IN')}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 tabular-nums">
          <div className="p-3.5 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41]">
            <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Total API Requests
            </p>
            <p className="mt-1.5 font-display text-xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
              {(apiHealth?.totalRequests ?? 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41]">
            <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Successful (2xx/3xx)
            </p>
            <p className="mt-1.5 font-display text-xl font-extrabold text-[#3a6b35] dark:text-[#8FE09F]">
              {(apiHealth?.successRequests ?? 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41]">
            <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Client Errors (4xx)
            </p>
            <p className="mt-1.5 font-display text-xl font-extrabold text-amber-700 dark:text-amber-300">
              {(apiHealth?.error4xxRequests ?? 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41]">
            <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Server Errors (5xx)
            </p>
            <p className="mt-1.5 font-display text-xl font-extrabold text-red-600 dark:text-red-400">
              {(apiHealth?.error5xxRequests ?? 0).toLocaleString('en-IN')}
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-[#FBF9F4] dark:bg-[#212529] border border-[#EAE6DC] dark:border-[#353A41] col-span-2 sm:col-span-1">
            <p className="text-[11px] font-semibold text-neutral-500 dark:text-[#9AA3AD]">
              Avg Response Time
            </p>
            <p className="mt-1.5 font-display text-xl font-extrabold text-[#1D3F1E] dark:text-[#F4F6F4]">
              {Math.round(apiHealth?.avgResponseMs ?? 0)} ms
            </p>
          </div>
        </div>

        {!apiHealth || apiHealth.topEndpoints.length === 0 ? (
          <p className="text-xs text-neutral-500 dark:text-[#9AA3AD] py-4 text-center">
            Normalized API endpoint metrics accumulate automatically as traffic arrives.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-neutral-500 dark:text-[#9AA3AD] border-b border-[#EAE6DC] dark:border-[#353A41]">
                  <th className="py-2 font-semibold">Endpoint Pattern</th>
                  <th className="py-2 font-semibold text-right">Requests</th>
                  <th className="py-2 font-semibold text-right">Errors (4xx/5xx)</th>
                  <th className="py-2 font-semibold text-right">Avg ms</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE6DC]/60 dark:divide-[#353A41]/60 tabular-nums">
                {apiHealth.topEndpoints.slice(0, 8).map((ep) => (
                  <tr key={ep.endpoint} className="text-neutral-700 dark:text-[#D5DCE2]">
                    <td className="py-2 pr-3 font-mono text-[11px] text-[#1D3F1E] dark:text-[#F4F6F4]">
                      {ep.endpoint}
                    </td>
                    <td className="py-2 text-right font-semibold">
                      {ep.count.toLocaleString('en-IN')}
                    </td>
                    <td className="py-2 text-right">
                      {ep.errors > 0 ? (
                        <span className="text-amber-700 dark:text-amber-300 font-semibold">
                          {ep.errors.toLocaleString('en-IN')}
                        </span>
                      ) : (
                        '0'
                      )}
                    </td>
                    <td className="py-2 text-right">{Math.round(ep.avgResponseMs)} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
