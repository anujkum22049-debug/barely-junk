declare const __APP_BUILD_ID__: string | undefined;

export const APP_BUILD_ID =
  typeof __APP_BUILD_ID__ === 'string' && __APP_BUILD_ID__.length > 0
    ? __APP_BUILD_ID__
    : 'dev';

const VERSION_CHECK_THROTTLE_MS = 20_000;
const AUTO_RELOAD_PREFIX = 'barely_junk_auto_reloaded_';
const CACHE_BUST_PARAM = '_v';
const APP_CACHE_PREFIXES = ['workbox-precache-', 'workbox-runtime', 'barely-junk-'] as const;
const SENSITIVE_ROUTES_PREFIXES = ['/checkout', '/auth'];

type UpdateListener = (available: boolean) => void;

interface VersionManifest {
  buildId?: string;
  builtAt?: string;
}

let updateAvailable = false;
let pendingApplyUpdate: (() => void | Promise<void>) | null = null;
let detectedServerBuildId: string | null = null;
let lastVersionCheckMs = 0;
let updateInProgress = false;
const listeners = new Set<UpdateListener>();

export function isAppUpdateAvailable(): boolean {
  return updateAvailable;
}

export function notifyAppUpdateAvailable(applyUpdate?: () => void | Promise<void>): void {
  if (applyUpdate) {
    pendingApplyUpdate = applyUpdate;
  }
  if (updateAvailable) return;
  updateAvailable = true;
  listeners.forEach((listener) => listener(true));
}

export function subscribeToAppUpdate(listener: UpdateListener): () => void {
  listeners.add(listener);
  listener(updateAvailable);
  return () => {
    listeners.delete(listener);
  };
}

/** Removes the temporary cache-busting query param added during an automatic PWA update reload. */
export function stripVersionCacheBustParam(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has(CACHE_BUST_PARAM)) return;
    url.searchParams.delete(CACHE_BUST_PARAM);
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`
    );
  } catch {
    // Ignore history API errors in restricted contexts.
  }
}

function isSensitiveUserFlow(): boolean {
  if (typeof window === 'undefined') return false;
  const pathname = window.location.pathname || '/';
  return SENSITIVE_ROUTES_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

function getAutoReloadStorageKey(targetBuildId: string): string {
  return `${AUTO_RELOAD_PREFIX}${targetBuildId}`;
}

function hasAutoReloadedForBuild(targetBuildId: string): boolean {
  try {
    return window.sessionStorage.getItem(getAutoReloadStorageKey(targetBuildId)) === '1';
  } catch {
    return false;
  }
}

function markAutoReloadedForBuild(targetBuildId: string): void {
  try {
    window.sessionStorage.setItem(getAutoReloadStorageKey(targetBuildId), '1');
  } catch {
    // Ignore sessionStorage errors (private browsing / quota).
  }
}

/** Deletes old Workbox and app caches without touching localStorage, cart, theme, or auth cookies. */
export async function clearAppCaches(): Promise<void> {
  if (typeof caches === 'undefined' || typeof caches.keys !== 'function') return;
  try {
    const cacheNames = await caches.keys();
    await Promise.allSettled(
      cacheNames
        .filter((name) => APP_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix)))
        .map((name) => caches.delete(name))
    );
  } catch {
    // Ignore CacheStorage access errors.
  }
}

async function activateWaitingServiceWorkers(): Promise<void> {
  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    typeof navigator.serviceWorker.getRegistrations !== 'function'
  ) {
    return;
  }
  try {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.allSettled(
      registrations.map(async (registration) => {
        try {
          await registration.update();
        } catch {
          // Non-fatal: continue with waiting check / reload.
        }
        if (registration.waiting) {
          registration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
      })
    );
  } catch {
    // Ignore restricted Service Worker APIs.
  }
}

function reloadFreshFromNetwork(targetBuildId?: string): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    const stamp = (targetBuildId || String(Date.now())).slice(-10);
    url.searchParams.set(CACHE_BUST_PARAM, stamp);
    // location.replace forces iOS Safari standalone PWAs to fetch fresh HTML instead of replaying cached memory
    window.location.replace(url.toString());
  } catch {
    window.location.reload();
  }
}

export async function applyPendingAppUpdate(targetBuildId?: string): Promise<void> {
  if (updateInProgress) return;
  updateInProgress = true;
  const resolvedBuildId = targetBuildId || detectedServerBuildId || undefined;
  if (resolvedBuildId) {
    markAutoReloadedForBuild(resolvedBuildId);
  }

  try {
    await Promise.allSettled([
      clearAppCaches(),
      activateWaitingServiceWorkers(),
    ]);
    if (pendingApplyUpdate) {
      await Promise.race([
        Promise.resolve(pendingApplyUpdate()),
        new Promise((resolve) => window.setTimeout(resolve, 1200)),
      ]);
    }
  } catch {
    // Fall through to hard cache-busted navigation.
  }

  reloadFreshFromNetwork(resolvedBuildId);
}

/**
 * Checks live /version.json (bypassing HTTP and Service Worker caches) against APP_BUILD_ID.
 * Automatically clears stale caches and reloads once on safe pages so installed PWA users
 * always receive every new deploy without deleting or reinstalling the app.
 */
export async function checkServerVersionAndUpdate(force = false): Promise<boolean> {
  if (typeof window === 'undefined' || !import.meta.env.PROD) return false;
  if (APP_BUILD_ID === 'dev') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

  const now = Date.now();
  if (!force && now - lastVersionCheckMs < VERSION_CHECK_THROTTLE_MS) return false;
  lastVersionCheckMs = now;

  try {
    const response = await fetch(`/version.json?t=${now}`, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
      },
    });
    if (!response.ok) return false;

    const manifest = (await response.json()) as VersionManifest;
    const serverBuildId =
      typeof manifest?.buildId === 'string' ? manifest.buildId.trim() : '';

    if (!serverBuildId || serverBuildId === APP_BUILD_ID) {
      return false;
    }

    detectedServerBuildId = serverBuildId;
    notifyAppUpdateAvailable();

    // Auto-update silently on safe browsing routes once per buildId; prompt instead during checkout/OTP
    if (!isSensitiveUserFlow() && !hasAutoReloadedForBuild(serverBuildId)) {
      await applyPendingAppUpdate(serverBuildId);
    }
    return true;
  } catch {
    return false;
  }
}
