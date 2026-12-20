import { useEffect, useRef, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export type PWAInstallState = 'idle' | 'prompting' | 'installing' | 'installed';

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    null
  );
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [installState, setInstallState] = useState<PWAInstallState>('idle');
  const installFallbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const userAgent = window.navigator.userAgent.toLowerCase();
    const isIOSDevice = /iphone|ipad|ipod/.test(userAgent);
    setIsIOS(isIOSDevice);

    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredPrompt(event as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      if (installFallbackTimerRef.current !== null) {
        window.clearTimeout(installFallbackTimerRef.current);
        installFallbackTimerRef.current = null;
      }
      setIsInstalled(true);
      setDeferredPrompt(null);
      setInstallState('installed');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      if (installFallbackTimerRef.current !== null) {
        window.clearTimeout(installFallbackTimerRef.current);
      }
    };
  }, []);

  const resetInstallState = () => {
    setInstallState('idle');
  };

  const install = async (): Promise<boolean> => {
    if (!deferredPrompt || installState === 'prompting' || installState === 'installing') {
      return false;
    }
    setInstallState('prompting');
    try {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setDeferredPrompt(null);
        setInstallState('installing');
        // Fallback in case a mobile browser skips firing appinstalled after acceptance.
        installFallbackTimerRef.current = window.setTimeout(() => {
          installFallbackTimerRef.current = null;
          setIsInstalled(true);
          setInstallState('installed');
        }, 6000);
        return true;
      }
      setInstallState('idle');
      return false;
    } catch {
      setInstallState('idle');
      return false;
    }
  };

  return {
    isInstallable: Boolean(deferredPrompt),
    isInstalled,
    isIOS,
    installState,
    install,
    resetInstallState,
  };
}
