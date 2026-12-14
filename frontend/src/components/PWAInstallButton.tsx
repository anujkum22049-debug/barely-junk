import React, { useState } from 'react';
import { Download, MonitorDown, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { Button } from './ui/button';

interface PWAInstallButtonProps {
  variant?: 'default' | 'landing';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'default',
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleInstallClick = () => {
    if (isInstallable) {
      void install();
      return;
    }
    setShowGuide(true);
  };

  if (variant === 'landing') {
    return (
      <>
        <Button
          type="button"
          variant="secondary"
          size="pill"
          onClick={handleInstallClick}
          aria-label="Install Barely Junk app"
          className="h-9 sm:h-10 px-3.5 sm:px-4 text-xs sm:text-sm border border-[#BFD3A7] bg-[#DAE7C7]/95 hover:bg-[#cde0b4] text-[#08482D] shadow-[0_8px_20px_-10px_rgba(8,72,45,0.22)] backdrop-blur-md active:scale-[0.97]"
        >
          <Download className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#08482D] shrink-0" />
          <span>Install App</span>
        </Button>

        {showGuide && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-install-guide-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
            onClick={() => setShowGuide(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl bg-white border border-[#EAE5D9] p-6 shadow-xl space-y-4 text-left"
            >
              <div className="flex items-start justify-between gap-3">
                <h3
                  id="pwa-install-guide-title"
                  className="font-display text-lg font-extrabold text-[#08482D]"
                >
                  Install Barely Junk App
                </h3>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Close install instructions"
                  className="p-1 rounded-lg text-neutral-500 hover:bg-neutral-100 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {isIOS ? (
                <ol className="space-y-2 text-sm text-neutral-700 list-decimal pl-5">
                  <li>
                    Tap the{' '}
                    <span className="inline-flex items-center gap-1 font-semibold text-[#08482D]">
                      <Share className="w-3.5 h-3.5" /> Share
                    </span>{' '}
                    button in Safari&apos;s toolbar.
                  </li>
                  <li>
                    Scroll down and tap{' '}
                    <strong className="text-[#08482D]">Add to Home Screen</strong>.
                  </li>
                </ol>
              ) : (
                <ol className="space-y-2 text-sm text-neutral-700 list-decimal pl-5">
                  <li>
                    Open your browser&apos;s{' '}
                    <span className="inline-flex items-center gap-1 font-semibold text-[#08482D]">
                      <MonitorDown className="w-3.5 h-3.5" /> Install / Menu
                    </span>{' '}
                    icon in the address bar.
                  </li>
                  <li>
                    Select{' '}
                    <strong className="text-[#08482D]">
                      Install Barely Junk
                    </strong>{' '}
                    or <strong className="text-[#08482D]">Add to Home Screen</strong>.
                  </li>
                </ol>
              )}

              <Button
                type="button"
                variant="default"
                onClick={() => setShowGuide(false)}
                className="w-full"
              >
                Got it
              </Button>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={handleInstallClick}
        aria-label="Install Barely Junk app"
        className="relative inline-flex items-center gap-1.5 py-1.5 px-1.5 text-sm font-medium text-[#5E5E61] hover:text-[#08482D] transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D]"
      >
        <Download className="w-4 h-4 shrink-0" />
        <span className="hidden sm:inline">Install App</span>
      </button>

      {showGuide && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-guide-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-white border border-[#D6E1C8] p-6 shadow-xl space-y-4 text-left"
          >
            <div className="flex items-start justify-between gap-3">
              <h3
                id="pwa-install-guide-title"
                className="font-display text-lg font-extrabold text-[#08482D]"
              >
                Install Barely Junk App
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="p-1 rounded-lg text-[#5E5E61] hover:bg-[#ECF2E3] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <ol className="space-y-2 text-sm text-[#5E5E61] list-decimal pl-5">
                <li>
                  Tap the{' '}
                  <span className="inline-flex items-center gap-1 font-semibold text-[#08482D]">
                    <Share className="w-3.5 h-3.5" /> Share
                  </span>{' '}
                  button in Safari&apos;s toolbar.
                </li>
                <li>
                  Scroll down and tap{' '}
                  <strong className="text-[#08482D]">Add to Home Screen</strong>.
                </li>
              </ol>
            ) : (
              <ol className="space-y-2 text-sm text-[#5E5E61] list-decimal pl-5">
                <li>
                  Open your browser&apos;s{' '}
                  <span className="inline-flex items-center gap-1 font-semibold text-[#08482D]">
                    <MonitorDown className="w-3.5 h-3.5" /> Install / Menu
                  </span>{' '}
                  icon in the address bar.
                </li>
                <li>
                  Select{' '}
                  <strong className="text-[#08482D]">Install Barely Junk</strong>{' '}
                  or <strong className="text-[#08482D]">Add to Home Screen</strong>.
                </li>
              </ol>
            )}

            <Button
              type="button"
              variant="default"
              onClick={() => setShowGuide(false)}
              className="w-full"
            >
              Got it
            </Button>
          </div>
        </div>
      )}
    </>
  );
};
