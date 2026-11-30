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

const RAW_API_BASE_URL = (import.meta.env?.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');

let authTokenProvider: (() => Promise<string | null>) | null = null;

export function registerAuthTokenProvider(provider: (() => Promise<string | null>) | null): void {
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

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  skipAuthHeader?: boolean;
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

  const { method = 'GET', body, headers = {}, signal, skipAuthHeader = false } = options;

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

  const response = await fetch(buildApiUrl(path), {
    method,
    credentials: 'include',
    signal,
    headers: {
      Accept: 'application/json',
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

    throw new ApiError(message, response.status, code, parsed);
  }

  if (response.status === 204 || response.status === 205) {
    return undefined as T;
  }

  if (!isJson) {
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
}
