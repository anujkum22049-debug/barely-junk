import React, { useEffect, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import {
  applyPendingAppUpdate,
  isAppUpdateAvailable,
  subscribeToAppUpdate,
} from '../utils/pwaUpdate';
import { EASE_OUT_EXPO } from './MotionPrimitives';

export const AppUpdateToast: React.FC = () => {
  const [available, setAvailable] = useState<boolean>(() => isAppUpdateAvailable());
  const [dismissed, setDismissed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    return subscribeToAppUpdate((nextAvailable) => {
      setAvailable(nextAvailable);
      if (nextAvailable) {
        setDismissed(false);
      }
    });
  }, []);

  const visible = available && !dismissed;

  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    void applyPendingAppUpdate();
  };

  return (
    <AnimatePresence>
      {visible && (
        <motion.aside
          role="status"
          aria-live="polite"
          aria-label="App update available"
          initial={{ opacity: 0, y: 16, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 12, scale: 0.97 }}
          transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
          className="fixed bottom-[calc(70px+env(safe-area-inset-bottom))] md:bottom-5 left-3 right-3 sm:left-auto sm:right-5 sm:w-[356px] z-[55] rounded-2xl border border-[#D6E1C8] bg-white p-3.5 shadow-[0_14px_34px_-12px_rgba(8,72,45,0.24)]"
        >
          <div className="flex items-start gap-3">
            <div
              aria-hidden="true"
              className="w-9 h-9 rounded-xl bg-[#ECF2E3] border border-[#D6E1C8] text-[#08482D] flex items-center justify-center shrink-0"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </div>

            <div className="flex-1 min-w-0">
              <div className="flex items-start justify-between gap-2">
                <p className="font-display text-sm font-bold text-[#101410] leading-snug">
                  New version available
                </p>
                <button
                  type="button"
                  onClick={() => setDismissed(true)}
                  aria-label="Dismiss update notification"
                  className="p-1 -mr-1 -mt-1 rounded-lg text-[#5E5E61] hover:text-[#101410] hover:bg-[#F5F8EF] transition-colors cursor-pointer shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-[#5E5E61] mt-0.5 leading-snug">
                Refresh to get the latest Barely Junk update.
              </p>

              <div className="mt-2.5 flex items-center gap-2">
                <button
                  type="button"
                  disabled={refreshing}
                  onClick={handleRefresh}
                  className="h-8 px-3.5 rounded-full bg-[#08482D] hover:bg-[#063822] text-white text-xs font-display font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-70"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                  <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
                </button>
                <button
                  type="button"
                  disabled={refreshing}
                  onClick={() => setDismissed(true)}
                  className="h-8 px-3 rounded-full border border-[#D6E1C8] bg-[#F5F8EF] hover:bg-[#ECF2E3] text-[#101410] text-xs font-display font-semibold transition-colors cursor-pointer disabled:opacity-60"
                >
                  Later
                </button>
              </div>
            </div>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
};
