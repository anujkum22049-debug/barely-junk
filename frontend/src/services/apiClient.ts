export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: unknown;

  constructor(message: string, status = 500, code?: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const RAW_API_BASE_URL = (import.meta.env?.VITE_API_BASE_URL ?? '')
  .trim()
  .replace(/\/+$/, '');

const DB_STATUS_TIMEOUT_MS = 12_000;
const DB_READY_TRUE_TTL_MS = 120_000;
const DB_READY_FALSE_TTL_MS = 15_000;
const DEFAULT_API_TIMEOUT_MS = 10_000;
const DEFAULT_GET_RETRIES = 2;

let authTokenProvider: (() => Promise<string | null>) | null = null;

export function registerAuthTokenProvider(
  provider: (() => Promise<string | null>) | null
): void {
  authTokenProvider = provider;
}

export function isApiConfigured(): boolean {
  // Same-origin Express backend serves /api/* directly when running in browser
  if (typeof window !== 'undefined') return true;
  return RAW_API_BASE_URL.length > 0;
}

export function getApiBaseUrl(): string {
  return RAW_API_BASE_URL;
}

export function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return RAW_API_BASE_URL ? `${RAW_API_BASE_URL}${normalizedPath}` : normalizedPath;
}

export function isBrowserOnline(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (typeof navigator.onLine !== 'boolean') return true;
  return navigator.onLine;
}

export interface BackendStatusResult {
  reachable: boolean;
  offline: boolean;
  databaseConfigured: boolean;
  smtpConfigured: boolean;
  emailOtpReady: boolean;
  reason?: string;
}

interface DbReadyCacheEntry {
  status: BackendStatusResult;
  checkedAtMs: number;
}

let inFlightDbReadyPromise: Promise<BackendStatusResult> | null = null;
let cachedDbReadyEntry: DbReadyCacheEntry | null = null;
let onlineResetRegistered = false;

export function resetBackendDatabaseReadyCache(): void {
  inFlightDbReadyPromise = null;
  cachedDbReadyEntry = null;
}

function ensureOnlineCacheInvalidationListener(): void {
  if (
    onlineResetRegistered ||
    typeof window === 'undefined' ||
    typeof window.addEventListener !== 'function'
  ) {
    return;
  }
  onlineResetRegistered = true;
  window.addEventListener('online', () => {
    resetBackendDatabaseReadyCache();
  });
}

function createLinkedTimeoutController(
  timeoutMs: number,
  externalSignal?: AbortSignal
): {
  signal: AbortSignal;
  didTimeout: () => boolean;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? globalThis.setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer !== null) {
        globalThis.clearTimeout(timer);
      }
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

export interface CheckDbReadyOptions {
  force?: boolean;
  timeoutMs?: number;
}

export async function getBackendStatus(
  options: CheckDbReadyOptions = {}
): Promise<BackendStatusResult> {
  if (!isApiConfigured()) {
    return {
      reachable: false,
      offline: false,
      databaseConfigured: false,
      smtpConfigured: false,
      emailOtpReady: false,
      reason: 'API base URL not configured',
    };
  }
  if (typeof window === 'undefined') {
    return {
      reachable: true,
      offline: false,
      databaseConfigured: true,
      smtpConfigured: true,
      emailOtpReady: true,
    };
  }

  ensureOnlineCacheInvalidationListener();

  if (!isBrowserOnline()) {
    return {
      reachable: false,
      offline: true,
      databaseConfigured: false,
      smtpConfigured: false,
      emailOtpReady: false,
      reason: 'Browser is offline',
    };
  }

  const now = Date.now();
  if (!options.force && cachedDbReadyEntry) {
    const ttl = cachedDbReadyEntry.status.databaseConfigured
      ? DB_READY_TRUE_TTL_MS
      : DB_READY_FALSE_TTL_MS;
    if (now - cachedDbReadyEntry.checkedAtMs < ttl) {
      return cachedDbReadyEntry.status;
    }
    cachedDbReadyEntry = null;
  }

  if (options.force) {
    cachedDbReadyEntry = null;
  }

  if (!inFlightDbReadyPromise) {
    const timeoutMs = options.timeoutMs ?? DB_STATUS_TIMEOUT_MS;
    let probePromise: Promise<BackendStatusResult> | null = null;
    const probeOnce = async (): Promise<{
      status: BackendStatusResult;
      retryable: boolean;
    }> => {
      const { signal, didTimeout, cleanup } = createLinkedTimeoutController(timeoutMs);
      try {
        const response = await fetch(buildApiUrl('/api/status'), {
          method: 'GET',
          credentials: 'include',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
          signal,
        });
        if (!response.ok) {
          return {
            retryable:
              response.status === 502 ||
              response.status === 503 ||
              response.status === 504,
            status: {
              reachable: false,
              offline: false,
              databaseConfigured: false,
              smtpConfigured: false,
              emailOtpReady: false,
              reason: `HTTP ${response.status}`,
            },
          };
        }
        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        if (
          !contentType.includes('application/json') &&
          !contentType.includes('+json')
        ) {
          return {
            retryable: false,
            status: {
              reachable: false,
              offline: false,
              databaseConfigured: false,
              smtpConfigured: false,
              emailOtpReady: false,
              reason: `Unexpected content-type: ${contentType || 'unknown'}`,
            },
          };
        }
        const data = (await response.json()) as {
          databaseConfigured?: unknown;
          smtpConfigured?: unknown;
          emailOtpReady?: unknown;
        };
        if (typeof data?.databaseConfigured === 'boolean') {
          const statusResult: BackendStatusResult = {
            reachable: true,
            offline: false,
            databaseConfigured: data.databaseConfigured,
            smtpConfigured:
              typeof data.smtpConfigured === 'boolean' ? data.smtpConfigured : true,
            emailOtpReady:
              typeof data.emailOtpReady === 'boolean'
                ? data.emailOtpReady
                : data.databaseConfigured,
          };
          cachedDbReadyEntry = {
            status: statusResult,
            checkedAtMs: Date.now(),
          };
          return { status: statusResult, retryable: false };
        }
        return {
          retryable: false,
          status: {
            reachable: false,
            offline: false,
            databaseConfigured: false,
            smtpConfigured: false,
            emailOtpReady: false,
            reason: 'Invalid status JSON payload',
          },
        };
      } catch (err) {
        const reason = didTimeout()
          ? `Timed out after ${Math.round(timeoutMs / 1000)}s`
          : err instanceof Error && err.message
            ? err.message
            : 'Network error';
        return {
          retryable: true,
          status: {
            reachable: false,
            offline: false,
            databaseConfigured: false,
            smtpConfigured: false,
            emailOtpReady: false,
            reason,
          },
        };
      } finally {
        cleanup();
      }
    };

    probePromise = (async () => {
      try {
        const first = await probeOnce();
        if (!first.status.reachable && first.retryable && isBrowserOnline()) {
          await sleep(300);
          const second = await probeOnce();
          return second.status;
        }
        return first.status;
      } finally {
        if (inFlightDbReadyPromise === probePromise) {
          inFlightDbReadyPromise = null;
        }
      }
    })();
    inFlightDbReadyPromise = probePromise;
  }

  return inFlightDbReadyPromise;
}

export async function checkBackendDatabaseReady(
  options: CheckDbReadyOptions = {}
): Promise<boolean> {
  const status = await getBackendStatus(options);
  return status.databaseConfigured;
}

export async function assertBackendReadyForAuth(options?: {
  requireOtpDelivery?: boolean;
}): Promise<void> {
  const status = await getBackendStatus({ force: true });
  if (status.offline || !isBrowserOnline()) {
    throw new ApiError(
      'You are currently offline. Please reconnect to the internet and try again.',
      0,
      'OFFLINE'
    );
  }
  if (!status.reachable) {
    const detail = status.reason ? ` (${status.reason})` : '';
    throw new ApiError(
      `Authentication server is currently starting or unavailable${detail}. Please ensure the backend server is running and try again.`,
      503,
      'BACKEND_UNAVAILABLE'
    );
  }
  if (!status.databaseConfigured) {
    throw new ApiError(
      'Authentication is unavailable because MongoDB Atlas MONGODB_URI is not configured on the server.',
      503,
      'DATABASE_NOT_CONFIGURED'
    );
  }
  if (options?.requireOtpDelivery && !status.emailOtpReady) {
    throw new ApiError(
      'Email OTP cannot be sent because server SMTP settings (SMTP_HOST, SMTP_USER, SMTP_PASS) are not configured.',
      424,
      'SMTP_NOT_CONFIGURED'
    );
  }
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  skipAuthHeader?: boolean;
  timeoutMs?: number;
  retries?: number;
  cache?: RequestCache;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError('Request cancelled.', 0, 'REQUEST_ABORTED'));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(new ApiError('Request cancelled.', 0, 'REQUEST_ABORTED'));
    };
    const cleanup = () => {
      globalThis.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isTransientRetryableStatus(status: number, code?: string): boolean {
  if (code === 'DATABASE_NOT_CONFIGURED' || code === 'BACKEND_NOT_CONFIGURED') {
    return false;
  }
  return status === 502 || status === 503 || status === 504;
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  if (!isApiConfigured()) {
    throw new ApiError(
      'Backend API is not configured.',
      503,
      'BACKEND_NOT_CONFIGURED'
    );
  }

  if (!isBrowserOnline()) {
    throw new ApiError(
      'You are currently offline. Please reconnect to the internet and try again.',
      0,
      'OFFLINE'
    );
  }

  const {
    method = 'GET',
    body,
    headers = {},
    signal,
    skipAuthHeader = false,
    timeoutMs = DEFAULT_API_TIMEOUT_MS,
    retries,
    cache,
  } = options;

  const maxRetries =
    retries !== undefined
      ? Math.max(0, retries)
      : method === 'GET'
        ? DEFAULT_GET_RETRIES
        : 0;

  const authHeaders: Record<string, string> = {};
  if (!skipAuthHeader && authTokenProvider && !headers.Authorization) {
    try {
      const token = await authTokenProvider();
      if (token) {
        authHeaders.Authorization = `Bearer ${token}`;
      }
    } catch {
      // Fallback to signed HttpOnly session cookie if ID token refresh fails
    }
  }

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (signal?.aborted) {
      throw new ApiError('Request cancelled.', 0, 'REQUEST_ABORTED');
    }

    if (!isBrowserOnline()) {
      throw new ApiError(
        'You are currently offline. Please reconnect to the internet and try again.',
        0,
        'OFFLINE'
      );
    }

    const timeoutCtrl = createLinkedTimeoutController(timeoutMs, signal);

    try {
      const response = await fetch(buildApiUrl(path), {
        method,
        credentials: 'include',
        signal: timeoutCtrl.signal,
        ...(cache ? { cache } : {}),
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'fetch',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...authHeaders,
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

      const rawText = await response.text().catch(() => '');
      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
      const isJson =
        contentType.includes('application/json') || contentType.includes('+json');

      let parsed: unknown = null;
      let jsonParseFailed = false;
      if (isJson && rawText.trim().length > 0) {
        try {
          parsed = JSON.parse(rawText);
        } catch {
          jsonParseFailed = true;
          parsed = null;
        }
      }

      if (!response.ok) {
        const record =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;

        const message =
          (record && typeof record.message === 'string' && record.message) ||
          (record && typeof record.error === 'string' && record.error) ||
          `Request failed with status ${response.status}`;

        const code =
          record && typeof record.code === 'string' ? record.code : undefined;

        if (attempt < maxRetries && isTransientRetryableStatus(response.status, code)) {
          await sleep(250 * (attempt + 1), signal);
          continue;
        }

        throw new ApiError(message, response.status, code, parsed);
      }

      if (response.status === 204 || response.status === 205) {
        return undefined as T;
      }

      if (!isJson) {
        if (rawText.includes('<title>Starting Server...</title>')) {
          throw new ApiError(
            'The backend service is unavailable or starting up (proxy returned warmup HTML instead of JSON).',
            503,
            'BACKEND_UNAVAILABLE',
            { contentType }
          );
        }
        throw new ApiError(
          'Authentication or API service returned an unexpected response instead of JSON. Please ensure the backend server is running and try again.',
          response.status || 502,
          'INVALID_API_RESPONSE',
          { contentType }
        );
      }

      if (
        jsonParseFailed ||
        parsed === null ||
        parsed === undefined ||
        typeof parsed !== 'object'
      ) {
        throw new ApiError(
          'Server returned an empty or invalid JSON response. Please try again.',
          response.status || 502,
          'INVALID_API_RESPONSE',
          { rawLength: rawText.length }
        );
      }

      return parsed as T;
    } catch (err) {
      if (err instanceof ApiError) {
        throw err;
      }

      if (signal?.aborted) {
        throw new ApiError('Request cancelled.', 0, 'REQUEST_ABORTED');
      }

      const timedOut = timeoutCtrl.didTimeout();
      const canRetry = attempt < maxRetries && isBrowserOnline();
      if (canRetry) {
        await sleep(250 * (attempt + 1), signal);
        continue;
      }

      if (timedOut) {
        throw new ApiError(
          'The server took too long to respond. Please check your connection and try again.',
          504,
          'REQUEST_TIMEOUT'
        );
      }

      throw new ApiError(
        err instanceof Error && err.message
          ? err.message
          : 'Unable to reach the server. Please check your connection and try again.',
        0,
        'NETWORK_ERROR'
      );
    } finally {
      timeoutCtrl.cleanup();
    }
  }

  throw new ApiError(
    'Unable to complete request. Please try again.',
    503,
    'NETWORK_ERROR'
  );
}
