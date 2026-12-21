import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle2, Download, Loader2, MonitorDown, Share, X } from 'lucide-react';
import { motion } from 'motion/react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { Button } from './ui/button';

interface PWAInstallButtonProps {
  variant?: 'default' | 'landing';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'default',
}) => {
  const { isInstallable, isInstalled, isIOS, installState, install, resetInstallState } =
    usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  useEffect(() => {
    if (!showGuide && installState !== 'installed') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowGuide(false);
        if (installState === 'installed') resetInstallState();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showGuide, installState, resetInstallState]);

  useEffect(() => {
    if (installState !== 'installed') return;
    const timer = window.setTimeout(() => {
      resetInstallState();
    }, 4500);
    return () => window.clearTimeout(timer);
  }, [installState, resetInstallState]);

  const showStatusOverlay =
    installState === 'installing' || installState === 'installed';

  if (isInstalled && !showStatusOverlay) {
    return null;
  }

  const isBusy = installState === 'prompting' || installState === 'installing';

  const handleInstallClick = () => {
    if (isBusy) return;
    if (isInstallable) {
      void install();
      return;
    }
    setShowGuide(true);
  };

  const isLanding = variant === 'landing';

  const statusOverlay =
    showStatusOverlay && typeof document !== 'undefined'
      ? createPortal(
          <div
            role="status"
            aria-live="polite"
            aria-label={
              installState === 'installed'
                ? 'Barely Junk app installed'
                : 'Installing Barely Junk app'
            }
            className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 dark:bg-black/70 p-4 overflow-y-auto"
          >
            <div className="w-full max-w-xs rounded-2xl bg-white dark:bg-[#262A2F] border border-[#D6E1C8] dark:border-[#353A41] p-6 shadow-xl text-center space-y-4">
              {installState === 'installing' ? (
                <>
                  <div className="w-12 h-12 mx-auto rounded-2xl bg-[#ECF2E3] dark:bg-[#343B43] border border-[#D6E1C8] dark:border-[#454C56] flex items-center justify-center text-[#08482D] dark:text-[#8FE09F]">
                    <Loader2 className="w-6 h-6 animate-spin" />
                  </div>
                  <div>
                    <h3 className="font-display text-lg font-extrabold text-[#08482D] dark:text-[#F4F6F4]">
                      Installing Barely Junk...
                    </h3>
                    <p className="text-xs text-[#5E5E61] dark:text-[#B8C0C8] mt-1 leading-relaxed">
                      Downloading the app (~1.8 MB) and adding it to your home screen.
                    </p>
                  </div>
                  <div
                    aria-hidden="true"
                    className="relative h-2 w-full rounded-full bg-[#ECF2E3] dark:bg-[#363C44] overflow-hidden"
                  >
                    <motion.div
                      initial={{ x: '-100%' }}
                      animate={{ x: '220%' }}
                      transition={{
                        duration: 1.25,
                        repeat: Infinity,
                        ease: 'easeInOut',
                      }}
                      className="h-full w-1/2 rounded-full bg-[#08482D] dark:bg-[#56BD72]"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div className="w-12 h-12 mx-auto rounded-2xl bg-[#ECF2E3] dark:bg-[#343B43] border border-[#D6E1C8] dark:border-[#454C56] flex items-center justify-center text-[#08482D] dark:text-[#8FE09F]">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="font-display text-lg font-extrabold text-[#08482D] dark:text-[#F4F6F4]">
                      App Installed!
                    </h3>
                    <p className="text-xs text-[#5E5E61] dark:text-[#B8C0C8] mt-1 leading-relaxed">
                      Barely Junk (~1.8 MB) is ready on your home screen.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="default"
                    onClick={resetInstallState}
                    className="w-full"
                  >
                    Done
                  </Button>
                </>
              )}
            </div>
          </div>,
          document.body
        )
      : null;

  const guideModal =
    showGuide && !showStatusOverlay && typeof document !== 'undefined'
      ? createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-install-guide-title"
            className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 dark:bg-black/70 p-4 overflow-y-auto"
            onClick={() => setShowGuide(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className={`w-full max-w-sm rounded-2xl bg-white dark:bg-[#262A2F] border p-6 shadow-xl space-y-4 text-left ${
                isLanding
                  ? 'border-[#EAE5D9] dark:border-[#353A41]'
                  : 'border-[#D6E1C8] dark:border-[#353A41]'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3
                    id="pwa-install-guide-title"
                    className="font-display text-lg font-extrabold text-[#08482D] dark:text-[#F4F6F4]"
                  >
                    Install Barely Junk App
                  </h3>
                  <p className="text-xs text-[#5E5E61] dark:text-[#B8C0C8] mt-0.5">
                    Lightweight app · ~1.8 MB download
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Close install instructions"
                  className={`p-1 rounded-lg cursor-pointer ${
                    isLanding
                      ? 'text-neutral-500 dark:text-[#B8C0C8] hover:bg-neutral-100 dark:hover:bg-[#343A42]'
                      : 'text-[#5E5E61] dark:text-[#B8C0C8] hover:bg-[#ECF2E3] dark:hover:bg-[#343A42]'
                  }`}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {isIOS ? (
                <ol
                  className={`space-y-2 text-sm list-decimal pl-5 ${
                    isLanding
                      ? 'text-neutral-700 dark:text-[#CCD3DA]'
                      : 'text-[#5E5E61] dark:text-[#CCD3DA]'
                  }`}
                >
                  <li>
                    Tap the{' '}
                    <span className="inline-flex items-center gap-1 font-semibold text-[#08482D] dark:text-[#8FE09F]">
                      <Share className="w-3.5 h-3.5" /> Share
                    </span>{' '}
                    button in Safari&apos;s toolbar.
                  </li>
                  <li>
                    Scroll down and tap{' '}
                    <strong className="text-[#08482D] dark:text-[#F4F6F4]">Add to Home Screen</strong>.
                  </li>
                </ol>
              ) : (
                <ol
                  className={`space-y-2 text-sm list-decimal pl-5 ${
                    isLanding
                      ? 'text-neutral-700 dark:text-[#CCD3DA]'
                      : 'text-[#5E5E61] dark:text-[#CCD3DA]'
                  }`}
                >
                  <li>
                    Open your browser&apos;s{' '}
                    <span className="inline-flex items-center gap-1 font-semibold text-[#08482D] dark:text-[#8FE09F]">
                      <MonitorDown className="w-3.5 h-3.5" /> Install / Menu
                    </span>{' '}
                    icon in the address bar.
                  </li>
                  <li>
                    Select{' '}
                    <strong className="text-[#08482D] dark:text-[#F4F6F4]">Install Barely Junk</strong>{' '}
                    or <strong className="text-[#08482D] dark:text-[#F4F6F4]">Add to Home Screen</strong>.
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
          </div>,
          document.body
        )
      : null;

  if (isLanding) {
    return (
      <>
        <Button
          type="button"
          variant="secondary"
          size="pill"
          disabled={isBusy}
          onClick={handleInstallClick}
          aria-label="Install Barely Junk app"
          className="h-9 sm:h-10 px-3.5 sm:px-4 text-xs sm:text-sm border border-[#BFD3A7] dark:border-[#515863] bg-[#DAE7C7]/95 dark:bg-[#30363D]/95 hover:bg-[#cde0b4] dark:hover:bg-[#273D2D] text-[#08482D] dark:text-[#8FE09F] shadow-[0_8px_20px_-10px_rgba(8,72,45,0.22)] backdrop-blur-md active:scale-[0.97] disabled:opacity-80"
        >
          {isBusy ? (
            <Loader2 className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#08482D] dark:text-[#8FE09F] shrink-0 animate-spin" />
          ) : (
            <Download className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[#08482D] dark:text-[#8FE09F] shrink-0" />
          )}
          <span>{isBusy ? 'Installing...' : 'Install App'}</span>
        </Button>
        {statusOverlay}
        {guideModal}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        disabled={isBusy}
        onClick={handleInstallClick}
        aria-label="Install Barely Junk app"
        className="relative inline-flex items-center gap-1.5 py-1.5 px-1.5 text-sm font-medium text-[#5E5E61] dark:text-[#CCD3DA] hover:text-[#08482D] dark:hover:text-[#8FE09F] transition-colors whitespace-nowrap shrink-0 cursor-pointer rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] disabled:opacity-70"
      >
        {isBusy ? (
          <Loader2 className="w-4 h-4 shrink-0 animate-spin text-[#08482D] dark:text-[#8FE09F]" />
        ) : (
          <Download className="w-4 h-4 shrink-0" />
        )}
        <span className="hidden sm:inline">
          {isBusy ? 'Installing...' : 'Install App'}
        </span>
      </button>
      {statusOverlay}
      {guideModal}
    </>
  );
};
