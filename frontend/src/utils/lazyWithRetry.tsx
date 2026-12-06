import React, { ComponentType, lazy } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { isBrowserOnline } from '../services/apiClient';

const DEFAULT_CHUNK_TIMEOUT_MS = 10_000;

export interface ChunkFallbackProps {
  pageLabel: string;
  offline: boolean;
  onRetry: () => void;
  onGoHome: () => void;
}

const ChunkLoadFallbackCard: React.FC<ChunkFallbackProps> = ({
  pageLabel,
  offline,
  onRetry,
  onGoHome,
}) => (
  <div className="min-h-[60vh] flex items-center justify-center bg-[#FBF9F4] px-4 py-12">
    <div className="bg-white rounded-2xl border border-[#EAE5D9] p-7 sm:p-9 max-w-md w-full text-center space-y-4 shadow-xs">
      <div className="w-12 h-12 mx-auto rounded-2xl bg-[#FDF5E4] text-[#7A4F0B] border border-[#EED9AF] flex items-center justify-center">
        <WifiOff className="w-6 h-6" />
      </div>
      <h1 className="font-display text-xl font-bold text-[#1D3F1E]">
        {offline ? `${pageLabel} needs an internet connection` : `Unable to open ${pageLabel}`}
      </h1>
      <p className="text-sm text-neutral-600 leading-relaxed">
        {offline
          ? 'You are currently offline and this page was not cached for offline use. You can keep browsing the storefront catalog and cart safely.'
          : 'This page took too long to load or failed to download. Retry loading or return to the storefront.'}
      </p>
      <div className="flex flex-col sm:flex-row gap-2.5 justify-center pt-1">
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] text-white text-sm font-semibold transition-colors cursor-pointer"
        >
          <RefreshCw className="w-4 h-4" />
          <span>Retry</span>
        </button>
        <button
          type="button"
          onClick={onGoHome}
          className="inline-flex items-center justify-center px-5 py-2.5 rounded-xl border border-[#EAE5D9] bg-white hover:bg-[#F6F3EA] text-[#1D3F1E] text-sm font-semibold transition-colors cursor-pointer"
        >
          Back to Storefront
        </button>
      </div>
    </div>
  </div>
);

function importWithTimeout<T>(
  importer: () => Promise<T>,
  timeoutMs: number
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = globalThis.setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Chunk import timed out'));
      }
    }, timeoutMs);

    importer()
      .then((mod) => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(timer);
          resolve(mod);
        }
      })
      .catch((err) => {
        if (!settled) {
          settled = true;
          globalThis.clearTimeout(timer);
          reject(err);
        }
      });
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRetry<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
  pageLabel: string,
  timeoutMs: number = DEFAULT_CHUNK_TIMEOUT_MS
): React.LazyExoticComponent<T> {
  return lazy<T>(async () => {
    try {
      return await importWithTimeout(importer, timeoutMs);
    } catch {
      if (isBrowserOnline()) {
        await new Promise<void>((r) => globalThis.setTimeout(r, 450));
        try {
          return await importWithTimeout(importer, timeoutMs);
        } catch {
          // Fall through to graceful recovery component instead of infinite spinner
        }
      }

      const RecoveryComponent = (() => (
        <ChunkLoadFallbackCard
          pageLabel={pageLabel}
          offline={!isBrowserOnline()}
          onRetry={() => window.location.reload()}
          onGoHome={() => {
            if (window.location.pathname !== '/') {
              window.location.assign('/');
            } else {
              window.location.reload();
            }
          }}
        />
      )) as unknown as T;

      return { default: RecoveryComponent };
    }
  });
}
