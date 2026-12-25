export const STORE_TIMEZONE = 'Asia/Kolkata';
export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
export const MAX_CUSTOM_RANGE_DAYS = 366;

export type AnalyticsDatePreset =
  | 'today'
  | 'yesterday'
  | '7d'
  | '30d'
  | '90d'
  | 'custom';

export const ANALYTICS_DATE_PRESETS: readonly AnalyticsDatePreset[] = [
  'today',
  'yesterday',
  '7d',
  '30d',
  '90d',
  'custom',
];

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_KEY_RE = /^(\d{4})-(\d{2})$/;
const MONTH_SHORT_NAMES = [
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

const MONTH_FULL_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function getDaysInYearMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

export function isValidDateKey(value: string): boolean {
  const m = DATE_KEY_RE.exec(value.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1) return false;
  return day <= getDaysInYearMonth(year, month);
}

export function isValidMonthKey(value: string): boolean {
  const m = MONTH_KEY_RE.exec(value.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  return year >= 2000 && year <= 2100 && month >= 1 && month <= 12;
}

export function toIstDateKey(input: Date | string | number): string {
  const ms = input instanceof Date ? input.getTime() : typeof input === 'number' ? input : Date.parse(input);
  if (!Number.isFinite(ms)) return '';
  const shifted = new Date(ms + IST_OFFSET_MS);
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

export function toIstMonthKey(input: Date | string | number): string {
  const dateKey = toIstDateKey(input);
  return dateKey ? dateKey.slice(0, 7) : '';
}

export function getCurrentIstDateKey(now: Date = new Date()): string {
  return toIstDateKey(now);
}

export function getCurrentIstMonthKey(now: Date = new Date()): string {
  return toIstMonthKey(now);
}

export function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const m = DATE_KEY_RE.exec(dateKey);
  if (!m) return dateKey;
  const utcMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays);
  const d = new Date(utcMs);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function addMonthsToMonthKey(monthKey: string, deltaMonths: number): string {
  const m = MONTH_KEY_RE.exec(monthKey);
  if (!m) return monthKey;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + deltaMonths, 1));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}`;
}

export function diffDaysInclusive(startDateKey: string, endDateKey: string): number {
  const sm = DATE_KEY_RE.exec(startDateKey);
  const em = DATE_KEY_RE.exec(endDateKey);
  if (!sm || !em) return 0;
  const startUtc = Date.UTC(Number(sm[1]), Number(sm[2]) - 1, Number(sm[3]));
  const endUtc = Date.UTC(Number(em[1]), Number(em[2]) - 1, Number(em[3]));
  return Math.floor((endUtc - startUtc) / (24 * 60 * 60 * 1000)) + 1;
}

export function getIstDayBoundsUtc(dateKey: string): {
  startMs: number;
  endMs: number;
  startUtcIso: string;
  endUtcIso: string;
} {
  const m = DATE_KEY_RE.exec(dateKey);
  if (!m) {
    throw new Error(`Invalid IST date key: ${dateKey}`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const startMs = Date.UTC(year, month, day, 0, 0, 0, 0) - IST_OFFSET_MS;
  const endMs = Date.UTC(year, month, day, 23, 59, 59, 999) - IST_OFFSET_MS;
  return {
    startMs,
    endMs,
    startUtcIso: new Date(startMs).toISOString(),
    endUtcIso: new Date(endMs).toISOString(),
  };
}

export function getIstRangeBoundsUtc(
  startDateKey: string,
  endDateKey: string
): {
  startMs: number;
  endMs: number;
  startUtcIso: string;
  endUtcIso: string;
} {
  const start = getIstDayBoundsUtc(startDateKey);
  const end = getIstDayBoundsUtc(endDateKey);
  return {
    startMs: start.startMs,
    endMs: end.endMs,
    startUtcIso: start.startUtcIso,
    endUtcIso: end.endUtcIso,
  };
}

export function formatIstMonthLabel(monthKey: string, style: 'short' | 'long' = 'short'): string {
  const m = MONTH_KEY_RE.exec(monthKey);
  if (!m) return monthKey;
  const year = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const names = style === 'long' ? MONTH_FULL_NAMES : MONTH_SHORT_NAMES;
  const name = names[monthIdx];
  return name ? `${name} ${year}` : monthKey;
}

export function formatIstShortDateLabel(dateKey: string): string {
  const m = DATE_KEY_RE.exec(dateKey);
  if (!m) return dateKey;
  const day = Number(m[3]);
  const monthName = MONTH_SHORT_NAMES[Number(m[2]) - 1] ?? '';
  return `${day} ${monthName} ${m[1]}`;
}

export function getIstMonthBoundsUtc(monthKey: string): {
  monthKey: string;
  year: number;
  month: number;
  label: string;
  shortLabel: string;
  daysInMonth: number;
  startDateKey: string;
  endDateKey: string;
  startMs: number;
  endMs: number;
  startUtcIso: string;
  endUtcIso: string;
} {
  if (!isValidMonthKey(monthKey)) {
    throw new Error(`Invalid month key: ${monthKey}`);
  }
  const [yearStr, monthStr] = monthKey.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  const daysInMonth = getDaysInYearMonth(year, month);
  const startDateKey = `${yearStr}-${monthStr}-01`;
  const endDateKey = `${yearStr}-${monthStr}-${pad2(daysInMonth)}`;
  const bounds = getIstRangeBoundsUtc(startDateKey, endDateKey);
  return {
    monthKey,
    year,
    month,
    label: formatIstMonthLabel(monthKey, 'long'),
    shortLabel: formatIstMonthLabel(monthKey, 'short'),
    daysInMonth,
    startDateKey,
    endDateKey,
    ...bounds,
  };
}

export function isFutureIstMonth(monthKey: string, now: Date = new Date()): boolean {
  if (!isValidMonthKey(monthKey)) return false;
  return monthKey > getCurrentIstMonthKey(now);
}

export function buildEnding6IstMonthKeys(endMonthKey: string): string[] {
  const keys: string[] = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    keys.push(addMonthsToMonthKey(endMonthKey, -offset));
  }
  return keys;
}

export interface ResolvedAnalyticsDateRange {
  preset: AnalyticsDatePreset;
  startDateKey: string;
  endDateKey: string;
  startUtcIso: string;
  endUtcIso: string;
  label: string;
  daysCount: number;
  timezone: typeof STORE_TIMEZONE;
}

export type ResolveDateRangeResult =
  | { ok: true; range: ResolvedAnalyticsDateRange }
  | { ok: false; code: string; message: string };

export function resolveAnalyticsDateRange(params: {
  preset?: string;
  startDate?: string;
  endDate?: string;
  now?: Date;
}): ResolveDateRangeResult {
  const now = params.now ?? new Date();
  const todayKey = getCurrentIstDateKey(now);
  const rawPreset = (params.preset ?? '30d').trim().toLowerCase();

  if (!ANALYTICS_DATE_PRESETS.includes(rawPreset as AnalyticsDatePreset)) {
    return {
      ok: false,
      code: 'INVALID_DATE_RANGE',
      message: 'Unsupported date range preset. Use today, yesterday, 7d, 30d, 90d, or custom.',
    };
  }

  const preset = rawPreset as AnalyticsDatePreset;
  let startDateKey = todayKey;
  let endDateKey = todayKey;

  if (preset === 'today') {
    startDateKey = todayKey;
    endDateKey = todayKey;
  } else if (preset === 'yesterday') {
    const yesterday = addDaysToDateKey(todayKey, -1);
    startDateKey = yesterday;
    endDateKey = yesterday;
  } else if (preset === '7d') {
    startDateKey = addDaysToDateKey(todayKey, -6);
    endDateKey = todayKey;
  } else if (preset === '30d') {
    startDateKey = addDaysToDateKey(todayKey, -29);
    endDateKey = todayKey;
  } else if (preset === '90d') {
    startDateKey = addDaysToDateKey(todayKey, -89);
    endDateKey = todayKey;
  } else {
    const customStart = (params.startDate ?? '').trim();
    const customEnd = (params.endDate ?? '').trim();
    if (!isValidDateKey(customStart) || !isValidDateKey(customEnd)) {
      return {
        ok: false,
        code: 'INVALID_DATE_RANGE',
        message: 'Custom date range requires valid startDate and endDate in YYYY-MM-DD format.',
      };
    }
    if (customStart > customEnd) {
      return {
        ok: false,
        code: 'INVALID_DATE_RANGE',
        message: 'Start date cannot be after end date.',
      };
    }
    if (customEnd > todayKey) {
      return {
        ok: false,
        code: 'FUTURE_DATE_NOT_ALLOWED',
        message: 'Future dates cannot be selected in analytics.',
      };
    }
    const days = diffDaysInclusive(customStart, customEnd);
    if (days > MAX_CUSTOM_RANGE_DAYS) {
      return {
        ok: false,
        code: 'DATE_RANGE_TOO_LARGE',
        message: `Custom date range cannot exceed ${MAX_CUSTOM_RANGE_DAYS} days.`,
      };
    }
    startDateKey = customStart;
    endDateKey = customEnd;
  }

  const bounds = getIstRangeBoundsUtc(startDateKey, endDateKey);
  const daysCount = diffDaysInclusive(startDateKey, endDateKey);
  const label =
    startDateKey === endDateKey
      ? `${formatIstShortDateLabel(startDateKey)} (IST)`
      : `${formatIstShortDateLabel(startDateKey)} – ${formatIstShortDateLabel(endDateKey)} (IST)`;

  return {
    ok: true,
    range: {
      preset,
      startDateKey,
      endDateKey,
      startUtcIso: bounds.startUtcIso,
      endUtcIso: bounds.endUtcIso,
      label,
      daysCount,
      timezone: STORE_TIMEZONE,
    },
  };
}
