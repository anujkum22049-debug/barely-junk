import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import {
  applyPendingAppUpdate,
  checkServerVersionAndUpdate,
  notifyAppUpdateAvailable,
  stripVersionCacheBustParam,
} from './utils/pwaUpdate';

const DEV_WORKBOX_CACHE_PREFIXES = [
  'workbox-precache-',
  'workbox-runtime',
  'barely-junk-',
] as const;

const DEV_SW_EXACT_CACHE_NAMES = new Set([
  'google-fonts-stylesheets',
  'google-fonts-webfonts',
]);

function isBarelyJunkDevServiceWorker(registration: ServiceWorkerRegistration): boolean {
  const candidates = [
    registration.active?.scriptURL,
    registration.waiting?.scriptURL,
    registration.installing?.scriptURL,
  ];

  return candidates.some((scriptUrl) => {
    if (!scriptUrl) return false;
    try {
      const parsed = new URL(scriptUrl, window.location.origin);
      if (parsed.origin !== window.location.origin) {
        return false;
      }
      return (
        parsed.pathname === '/dev-sw.js' ||
        (parsed.pathname === '/sw.js' && parsed.searchParams.has('dev-sw'))
      );
    } catch {
      return false;
    }
  });
}

function isBarelyJunkDevCache(cacheName: string): boolean {
  return (
    DEV_WORKBOX_CACHE_PREFIXES.some((prefix) => cacheName.startsWith(prefix)) ||
    DEV_SW_EXACT_CACHE_NAMES.has(cacheName)
  );
}

async function cleanupDevServiceWorker(): Promise<void> {
  if ('serviceWorker' in navigator && typeof navigator.serviceWorker.getRegistrations === 'function') {
    try {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.allSettled(
        registrations
          .filter(isBarelyJunkDevServiceWorker)
          .map((registration) => registration.unregister())
      );
    } catch {
      // Ignore browser/iframe restrictions on Service Worker cleanup in development.
    }
  }

  if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
    try {
      const cacheNames = await caches.keys();
      await Promise.allSettled(
        cacheNames.filter(isBarelyJunkDevCache).map((cacheName) => caches.delete(cacheName))
      );
    } catch {
      // Ignore CacheStorage access errors in restricted contexts.
    }
  }
}

if (typeof window !== 'undefined') {
  stripVersionCacheBustParam();

  window.addEventListener('vite:preloadError', () => {
    const reloadKey = 'barely_junk_preload_reloaded';
    try {
      if (!window.sessionStorage.getItem(reloadKey)) {
        window.sessionStorage.setItem(reloadKey, '1');
        void applyPendingAppUpdate();
      }
    } catch {
      void applyPendingAppUpdate();
    }
  });

  if (import.meta.env.PROD) {
    // Authoritative server version check runs immediately (even if iOS caches sw.js)
    void checkServerVersionAndUpdate(true);

    let lastUpdateCheckMs = 0;
    let swRegistration: ServiceWorkerRegistration | undefined;

    const runUpdateChecks = (force = false) => {
      if (!navigator.onLine) return;
      const now = Date.now();
      if (!force && now - lastUpdateCheckMs < 20_000) return;
      lastUpdateCheckMs = now;
      void checkServerVersionAndUpdate(force);
      if (swRegistration) {
        void swRegistration.update().catch(() => {});
      }
    };

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        runUpdateChecks();
      }
    });
    // Handles iOS Safari Home Screen BFCache resumes where visibilitychange may not fire
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) {
        runUpdateChecks(true);
      }
    });
    window.addEventListener('focus', () => runUpdateChecks());
    window.addEventListener('online', () => runUpdateChecks(true));
    window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        runUpdateChecks();
      }
    }, 5 * 60 * 1000);

    if ('serviceWorker' in navigator) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let updateSW: ((reloadPage?: boolean) => Promise<void>) | undefined;
      let handledControllerChange = false;

      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || handledControllerChange) return;
        handledControllerChange = true;
        // Verify live build ID and auto-reload on safe pages so users always run the latest bundle
        void checkServerVersionAndUpdate(true).then((didCheckDetectMismatch) => {
          if (!didCheckDetectMismatch) {
            notifyAppUpdateAvailable(updateSW ? () => updateSW?.(true) : undefined);
          }
        });
      });

      // Register with updateViaCache: 'none' so browsers never serve sw.js update checks from HTTP cache
      void navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .then((registration) => {
          swRegistration = registration;
          void registration.update().catch(() => {});
        })
        .catch(() => {
          // Non-fatal: fall through to vite-plugin-pwa registration.
        });

      void import('virtual:pwa-register')
        .then(({ registerSW }) => {
          updateSW = registerSW({
            immediate: true,
            onNeedRefresh() {
              notifyAppUpdateAvailable(updateSW ? () => updateSW?.(true) : undefined);
              void checkServerVersionAndUpdate(true);
            },
            onRegisteredSW(_swUrl, registration) {
              if (!registration) return;
              swRegistration = registration;
              void registration.update().catch(() => {});
            },
          });
        })
        .catch(() => {
          // Non-fatal: storefront continues normally if Service Worker registration fails.
        });
    }
  } else {
    void cleanupDevServiceWorker().catch(() => {});
  }
}

createRoot(document.getElementById('root')!).render(<App />);
