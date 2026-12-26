import { buildApiUrl, checkBackendDatabaseReady } from './apiClient.ts';

export type ClientTrackableEventType =
  | 'page_view'
  | 'home_visit'
  | 'category_explore'
  | 'product_view'
  | 'add_to_cart'
  | 'checkout_started';

export const SESSION_TIMEOUT_MS = 30 * 60 * 1000;

const VISITOR_ID_KEY = 'bj_visitor_id';
const SESSION_STATE_KEY = 'bj_session_state';
const LEGACY_SESSION_ID_KEY = 'bj_session_id';
const LEGACY_VISIT_RECORDED_KEY = 'bj_visit_recorded';

const VISITOR_ID_RE = /^[a-zA-Z0-9_-]{12,64}$/;
const SESSION_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface AnalyticsSessionState {
  id: string;
  lastActivityAt: number;
  visitRecorded?: boolean;
  stagesSent?: Record<string, 1>;
}

function generateRandomId(prefix: string): string {
  try {
    if (typeof window !== 'undefined' && typeof window.crypto?.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
  } catch {
    // Fallback below
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function parseSessionState(raw: string | null): AnalyticsSessionState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<AnalyticsSessionState>;
    if (
      typeof parsed?.id !== 'string' ||
      !SESSION_ID_RE.test(parsed.id) ||
      typeof parsed?.lastActivityAt !== 'number' ||
      !Number.isFinite(parsed.lastActivityAt)
    ) {
      return null;
    }
    const stagesSent: Record<string, 1> = {};
    if (parsed.stagesSent && typeof parsed.stagesSent === 'object') {
      for (const [k, v] of Object.entries(parsed.stagesSent)) {
        if (v === 1) stagesSent[k] = 1;
      }
    }
    return {
      id: parsed.id,
      lastActivityAt: parsed.lastActivityAt,
      ...(parsed.visitRecorded ? { visitRecorded: true } : {}),
      ...(Object.keys(stagesSent).length > 0 ? { stagesSent } : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Resolves or rotates the cross-tab shared analytics session stored in localStorage
 * with a 30-minute inactivity timeout.
 * Re-reads storage after writing a newly minted session so simultaneous tabs converge
 * on a single session ID without browser fingerprinting or personal information.
 */
export function resolveOrRotateSession(
  storage: StorageLike,
  nowMs: number = Date.now(),
  idFactory: (prefix: string) => string = generateRandomId
): AnalyticsSessionState {
  const existing = parseSessionState(storage.getItem(SESSION_STATE_KEY));
  if (existing && nowMs - existing.lastActivityAt < SESSION_TIMEOUT_MS && nowMs >= existing.lastActivityAt - 60_000) {
    const refreshed: AnalyticsSessionState = {
      ...existing,
      lastActivityAt: Math.max(existing.lastActivityAt, nowMs),
    };
    storage.setItem(SESSION_STATE_KEY, JSON.stringify(refreshed));
    return refreshed;
  }

  const candidate: AnalyticsSessionState = {
    id: idFactory('bjs'),
    lastActivityAt: nowMs,
  };
  storage.setItem(SESSION_STATE_KEY, JSON.stringify(candidate));

  // Re-read immediately to reduce concurrent multi-tab startup races:
  // if another tab won the write slot during initialization, adopt its active session.
  const settled = parseSessionState(storage.getItem(SESSION_STATE_KEY));
  if (settled && settled.id !== candidate.id && nowMs - settled.lastActivityAt < SESSION_TIMEOUT_MS) {
    return settled;
  }
  return candidate;
}

export interface WebLocksLike {
  request<T>(
    name: string,
    options: { mode: 'exclusive' | 'shared' },
    callback: () => Promise<T> | T
  ): Promise<T>;
}

const SESSION_LOCK_NAME = 'barely_junk_analytics_session';

function getBrowserWebLocks(): WebLocksLike | null {
  if (typeof navigator === 'undefined') return null;
  const candidate = (navigator as Navigator & { locks?: Partial<WebLocksLike> }).locks;
  if (candidate && typeof candidate.request === 'function') {
    return candidate as WebLocksLike;
  }
  return null;
}

async function withSessionLock<T>(
  operation: () => Promise<T> | T,
  locksOverride?: WebLocksLike | null
): Promise<T> {
  const locks = locksOverride === undefined ? getBrowserWebLocks() : locksOverride;
  if (!locks) {
    return await operation();
  }
  try {
    return await locks.request(SESSION_LOCK_NAME, { mode: 'exclusive' }, operation);
  } catch {
    // Fall back safely if the browser denies/throws on Web Locks (e.g. restricted sandbox)
    return await operation();
  }
}

/**
 * Resolves or rotates the cross-tab shared analytics session under an exclusive
 * Web Lock when supported, falling back to read-after-write arbitration when unavailable.
 */
export async function resolveOrRotateSessionLocked(
  storage: StorageLike,
  nowMs: number = Date.now(),
  idFactory: (prefix: string) => string = generateRandomId,
  locksOverride?: WebLocksLike | null
): Promise<AnalyticsSessionState> {
  return withSessionLock(
    () => resolveOrRotateSession(storage, nowMs, idFactory),
    locksOverride
  );
}

function updateSharedSessionState(
  storage: StorageLike,
  updater: (current: AnalyticsSessionState) => AnalyticsSessionState,
  nowMs: number = Date.now()
): AnalyticsSessionState {
  const current = resolveOrRotateSession(storage, nowMs);
  const updated = updater(current);
  storage.setItem(SESSION_STATE_KEY, JSON.stringify(updated));
  return updated;
}

async function updateSharedSessionStateLocked(
  storage: StorageLike,
  updater: (current: AnalyticsSessionState) => AnalyticsSessionState,
  nowMs: number = Date.now(),
  locksOverride?: WebLocksLike | null
): Promise<AnalyticsSessionState> {
  return withSessionLock(
    () => updateSharedSessionState(storage, updater, nowMs),
    locksOverride
  );
}

function cleanupLegacySessionStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(LEGACY_SESSION_ID_KEY);
    window.sessionStorage.removeItem(LEGACY_VISIT_RECORDED_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function getAnalyticsVisitorId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    let visitorId = window.localStorage.getItem(VISITOR_ID_KEY) || '';
    if (!VISITOR_ID_RE.test(visitorId)) {
      visitorId = generateRandomId('bjv');
      window.localStorage.setItem(VISITOR_ID_KEY, visitorId);
    }
    return visitorId;
  } catch {
    return null;
  }
}

export function getAnalyticsSessionId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    cleanupLegacySessionStorage();
    return resolveOrRotateSession(window.localStorage).id;
  } catch {
    return null;
  }
}

async function getAnalyticsSessionStateLocked(): Promise<AnalyticsSessionState | null> {
  if (typeof window === 'undefined') return null;
  try {
    cleanupLegacySessionStorage();
    return await resolveOrRotateSessionLocked(window.localStorage);
  } catch {
    return null;
  }
}

async function markVisitRecordedThisSessionLocked(sessionId: string): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    await updateSharedSessionStateLocked(window.localStorage, (current) =>
      current.id === sessionId ? { ...current, visitRecorded: true } : current
    );
  } catch {
    // Ignore storage quota errors
  }
}

async function markStageSentThisSessionLocked(
  sessionId: string,
  eventType: ClientTrackableEventType
): Promise<void> {
  if (eventType === 'page_view' || typeof window === 'undefined') return;
  try {
    await updateSharedSessionStateLocked(window.localStorage, (current) => {
      if (current.id !== sessionId) return current;
      return {
        ...current,
        stagesSent: {
          ...(current.stagesSent ?? {}),
          [eventType]: 1,
        },
      };
    });
  } catch {
    // Ignore storage quota errors
  }
}

let analyticsAuthLoading = false;
let analyticsExcludedForAdmin = false;

/**
 * Updates whether storefront visitor/traffic telemetry is permitted for the
 * current auth state. Tracking is paused while auth is still resolving and
 * suppressed entirely when an admin is signed in.
 */
export function setAnalyticsAuthState(state: {
  loading: boolean;
  isAdmin: boolean;
}): void {
  analyticsAuthLoading = Boolean(state.loading);
  analyticsExcludedForAdmin = Boolean(state.isAdmin);
}

export function isAnalyticsTrackingAllowed(): boolean {
  return !analyticsAuthLoading && !analyticsExcludedForAdmin;
}

async function isResponseSkippedAsAdmin(response: Response): Promise<boolean> {
  try {
    const contentType = response.headers?.get?.('content-type') || '';
    if (!contentType.includes('application/json')) return false;
    const payload = (await response.json()) as { skipped?: boolean; reason?: string };
    return Boolean(payload?.skipped && payload?.reason === 'admin_excluded');
  } catch {
    return false;
  }
}

export async function trackStoreVisit(
  path: string,
  signal?: AbortSignal
): Promise<void> {
  if (typeof window === 'undefined' || !isAnalyticsTrackingAllowed()) return;
  try {
    const initialState = await getAnalyticsSessionStateLocked();
    if (initialState?.visitRecorded || !isAnalyticsTrackingAllowed()) return;

    const dbReady = await checkBackendDatabaseReady();
    if (!dbReady || signal?.aborted || !isAnalyticsTrackingAllowed()) return;

    const visitorId = getAnalyticsVisitorId();
    const settledState = await getAnalyticsSessionStateLocked();
    if (
      !visitorId ||
      !settledState ||
      settledState.visitRecorded ||
      !isAnalyticsTrackingAllowed()
    ) {
      return;
    }

    const response = await fetch(buildApiUrl('/api/store/visit'), {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({
        visitorId,
        sessionId: settledState.id,
        path: path || '/',
      }),
      keepalive: true,
      signal,
    });

    if (response.ok && !(await isResponseSkippedAsAdmin(response))) {
      await markVisitRecordedThisSessionLocked(settledState.id);
    }
  } catch {
    // Ignore storage, abort, or telemetry errors cleanly
  }
}

export async function trackStoreEvent(
  eventType: ClientTrackableEventType,
  options: {
    path?: string;
    category?: string;
    signal?: AbortSignal;
  } = {}
): Promise<void> {
  if (typeof window === 'undefined' || !isAnalyticsTrackingAllowed()) return;
  try {
    if (eventType !== 'page_view') {
      const initialState = await getAnalyticsSessionStateLocked();
      if (initialState?.stagesSent?.[eventType] === 1 || !isAnalyticsTrackingAllowed()) {
        return;
      }
    }

    const dbReady = await checkBackendDatabaseReady();
    if (!dbReady || options.signal?.aborted || !isAnalyticsTrackingAllowed()) return;

    const visitorId = getAnalyticsVisitorId();
    const settledState = await getAnalyticsSessionStateLocked();
    if (!visitorId || !settledState || !isAnalyticsTrackingAllowed()) return;
    if (eventType !== 'page_view' && settledState.stagesSent?.[eventType] === 1) return;

    const currentPath =
      options.path ||
      `${window.location.pathname || '/'}${window.location.search || ''}`;

    const response = await fetch(buildApiUrl('/api/store/event'), {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'fetch',
      },
      body: JSON.stringify({
        visitorId,
        sessionId: settledState.id,
        eventType,
        path: currentPath.slice(0, 180),
        ...(options.category ? { category: options.category.slice(0, 80) } : {}),
      }),
      keepalive: true,
      signal: options.signal,
    });

    if (response.ok && !(await isResponseSkippedAsAdmin(response))) {
      await markStageSentThisSessionLocked(settledState.id, eventType);
    }
  } catch {
    // Never interrupt storefront shopping UX on telemetry errors
  }
}
