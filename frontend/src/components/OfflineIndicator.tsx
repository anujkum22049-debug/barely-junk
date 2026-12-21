import React, { useEffect, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { useStore } from '../context/StoreContext';
import { formatCachedTimestamp } from '../services/publicCatalogCache';

export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-[calc(70px+env(safe-area-inset-bottom))] md:bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-[#7A4F0B] text-[#FDF5E4] border border-[#EED9AF]/40 px-3.5 py-2 text-xs font-semibold shadow-lg max-w-[calc(100vw-2rem)]"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>You are offline — showing cached storefront catalog. Reconnect to sign in or pay.</span>
    </div>
  );
};

export const OfflineCatalogBanner: React.FC<{ compact?: boolean }> = ({
  compact = false,
}) => {
  const { isOnline, catalogCachedAt, catalogRefreshing, refreshCatalog, refreshStoreSettings } =
    useStore();

  if (isOnline) return null;

  const syncedTimeLabel = formatCachedTimestamp(catalogCachedAt);

  return (
    <div
      role="status"
      className={`rounded-xl bg-[#FDF5E4] dark:bg-amber-950/45 border border-[#EED9AF] dark:border-amber-800/60 text-[#7A4F0B] dark:text-amber-200 flex flex-wrap items-center justify-between gap-2.5 ${
        compact ? 'px-3.5 py-2 text-xs mb-4' : 'px-4 py-2.5 text-xs sm:text-sm mb-5'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0">
        <WifiOff className="w-4 h-4 shrink-0" />
        <span>
          <strong>Offline mode:</strong> Showing cached Barely Junk catalog
          {syncedTimeLabel ? ` (synced at ${syncedTimeLabel})` : ''}. Login and checkout require internet access.
        </span>
      </div>
      <button
        type="button"
        disabled={catalogRefreshing}
        onClick={() => {
          void refreshCatalog({ forceDbCheck: true });
          void refreshStoreSettings({ forceDbCheck: true });
        }}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/80 dark:bg-amber-900/50 hover:bg-white dark:hover:bg-amber-900/70 border border-[#EED9AF] dark:border-amber-700/60 text-[#1D3F1E] dark:text-amber-100 text-xs font-semibold cursor-pointer shrink-0 disabled:opacity-60"
      >
        <RefreshCw className={`w-3 h-3 ${catalogRefreshing ? 'animate-spin' : ''}`} />
        <span>Retry</span>
      </button>
    </div>
  );
};
