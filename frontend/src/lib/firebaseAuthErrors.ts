export function formatFirebaseAuthError(
  err: unknown,
  fallback = 'Google Sign-In could not be completed. Please try again.'
): string {
  const code =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : '';
  const msg = err instanceof Error ? err.message : '';
  const detectedCode =
    code ||
    (msg.match(/\b(auth\/[a-z0-9-]+)\b/i)?.[1] ?? '').toLowerCase();

  const currentHost =
    typeof window !== 'undefined' && window.location?.hostname
      ? window.location.hostname
      : 'this domain';

  switch (detectedCode) {
    case 'auth/unauthorized-domain':
      return `Google Sign-In is not enabled for "${currentHost}" yet. Add "${currentHost}" in Firebase Console -> Authentication -> Settings -> Authorized domains, or sign in with Email OTP.`;
    case 'auth/popup-closed-by-user':
      return 'Google Sign-In window was closed before completing sign-in.';
    case 'auth/cancelled-popup-request':
      return 'Google Sign-In was interrupted by another sign-in request. Please try again.';
    case 'auth/popup-blocked': {
      let inIframe: boolean;
      try {
        inIframe = typeof window !== 'undefined' && window.self !== window.top;
      } catch {
        inIframe = true;
      }
      return inIframe
        ? 'Browser popup was blocked inside preview. Allow popups or open the app in a new tab to continue with Google Sign-In.'
        : 'Browser blocked the Google Sign-In popup. Please allow popups for this site in your browser address bar and try again.';
    }
    case 'auth/operation-not-allowed':
      return 'Google Sign-In is not enabled in Firebase Authentication -> Sign-in method yet.';
    case 'auth/network-request-failed':
      return 'Unable to reach Google Sign-In. Please check your internet connection and try again.';
    case 'auth/user-disabled':
      return 'This Google account has been disabled.';
    default:
      return msg || fallback;
  }
}
