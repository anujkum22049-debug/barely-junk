import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { notifyAppUpdateAvailable } from './utils/pwaUpdate';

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
  window.addEventListener('vite:preloadError', () => {
    const reloadKey = 'barely_junk_preload_reloaded';
    try {
      if (!window.sessionStorage.getItem(reloadKey)) {
        window.sessionStorage.setItem(reloadKey, '1');
        window.location.reload();
      }
    } catch {
      window.location.reload();
    }
  });

  if (import.meta.env.PROD) {
    if ('serviceWorker' in navigator) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let updateSW: ((reloadPage?: boolean) => Promise<void>) | undefined;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController) return;
        notifyAppUpdateAvailable(updateSW ? () => updateSW?.(true) : undefined);
      });

      void import('virtual:pwa-register')
        .then(({ registerSW }) => {
          updateSW = registerSW({
            immediate: true,
            onNeedRefresh() {
              notifyAppUpdateAvailable(updateSW ? () => updateSW?.(true) : undefined);
            },
            onRegisteredSW(_swUrl, registration) {
              if (!registration) return;
              let lastUpdateCheckMs = 0;
              const checkForUpdate = (force = false) => {
                if (!navigator.onLine) return;
                const now = Date.now();
                if (!force && now - lastUpdateCheckMs < 30_000) return;
                lastUpdateCheckMs = now;
                void registration.update().catch(() => {});
              };

              checkForUpdate(true);

              document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible') {
                  checkForUpdate();
                }
              });
              window.addEventListener('focus', () => checkForUpdate());
              window.addEventListener('online', () => checkForUpdate(true));
              window.setInterval(() => checkForUpdate(), 15 * 60 * 1000);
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

