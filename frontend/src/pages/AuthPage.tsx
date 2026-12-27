import React, { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, Loader2, Mail, User, WifiOff } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { BarelyJunkSnackDoodles } from '../components/AmbientIngredientBackdrop';
import { FloatingBunnyMascot, useIsDesktop } from '../components/FloatingBunnyMascot';
import { EASE_OUT_EXPO } from '../components/MotionPrimitives';
import { useStore } from '../context/StoreContext';
import { isValidEmail } from '../utils/address';
import {
  isMascotPawReady,
  MASCOT_PAW_URL,
  preloadMascotAsset,
} from '../utils/mascotAssets';

export const AuthPage: React.FC = () => {
  const {
    isOnline,
    authMode,
    setAuthMode,
    requestEmailOtpLogin,
    verifyEmailOtpLogin,
    completeOtpRegistrationLogin,
    signInWithGoogle,
    googleRedirectError,
    clearGoogleRedirectError,
  } = useStore();

  const isDesktop = useIsDesktop();
  const [pawReady, setPawReady] = useState<boolean>(() => isMascotPawReady());

  useEffect(() => {
    if (isDesktop || pawReady) return;
    let cancelled = false;
    void preloadMascotAsset(MASCOT_PAW_URL).then(() => {
      if (!cancelled) setPawReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [isDesktop, pawReady]);
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [otpStep, setOtpStep] = useState<'email' | 'verify' | 'complete-name'>('email');
  const [otp, setOtp] = useState('');
  const [registrationToken, setRegistrationToken] = useState('');
  const [error, setError] = useState('');
  const [infoBanner, setInfoBanner] = useState('');
  const [devOtpPreview, setDevOtpPreview] = useState<string | null>(null);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [verifyingOtp, setVerifyingOtp] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [otpExpiresAtMs, setOtpExpiresAtMs] = useState<number | null>(null);
  const [resendAvailableAtMs, setResendAvailableAtMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (googleRedirectError) {
      setError(googleRedirectError);
      clearGoogleRedirectError();
    }
  }, [clearGoogleRedirectError, googleRedirectError]);

  useEffect(() => {
    if (otpStep !== 'verify' && !resendAvailableAtMs) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [otpStep, resendAvailableAtMs]);

  const otpSecondsLeft = otpExpiresAtMs
    ? Math.max(0, Math.ceil((otpExpiresAtMs - nowMs) / 1000))
    : null;
  const resendSecondsLeft = resendAvailableAtMs
    ? Math.max(0, Math.ceil((resendAvailableAtMs - nowMs) / 1000))
    : 0;
  const isOtpExpired = otpStep === 'verify' && otpSecondsLeft === 0;

  const busy = sendingOtp || verifyingOtp || googleLoading;

  const switchMode = (nextMode: 'signin' | 'signup') => {
    if (busy) return;
    setAuthMode(nextMode);
    setOtpStep('email');
    setOtp('');
    setRegistrationToken('');
    setError('');
    setInfoBanner('');
    setDevOtpPreview(null);
    setOtpExpiresAtMs(null);
    setResendAvailableAtMs(null);
  };

  const handleSingleClickGoogle = async () => {
    if (busy) return;
    if (!isOnline) {
      setError('Internet connection is required to sign in with Google.');
      return;
    }
    setError('');
    setInfoBanner('');
    setGoogleLoading(true);
    let stayLoadingForRedirect = false;
    try {
      const res = await signInWithGoogle();
      if (res?.redirecting) {
        stayLoadingForRedirect = true;
        return;
      }
      if (!res || !res.ok) {
        setError(
          res?.message || 'Google Sign-In could not be completed. Please try again.'
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Google Sign-In could not be completed. Please try again.'
      );
    } finally {
      if (!stayLoadingForRedirect) {
        setGoogleLoading(false);
      }
    }
  };

  const triggerOtpRequest = async () => {
    if (!isOnline) {
      setError('Internet connection is required to send an Email OTP.');
      return;
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (!isValidEmail(normalizedEmail)) {
      setError('Please enter a valid email address.');
      return;
    }

    const trimmedUsername = username.trim();
    if (authMode === 'signup' && trimmedUsername.length < 2) {
      setError('Please enter a username / full name (at least 2 characters).');
      return;
    }

    setError('');
    setInfoBanner('');
    setSendingOtp(true);
    try {
      const res = await requestEmailOtpLogin({
        email: normalizedEmail,
        username: authMode === 'signup' && trimmedUsername.length >= 2 ? trimmedUsername : undefined,
        mode: authMode,
      });

      if (!res || typeof res !== 'object') {
        setError('Unable to reach the authentication service. Please try again.');
        return;
      }

      if (res.ok !== true) {
        setError(
          res.message || 'Unable to send verification code. Please try again.'
        );
        return;
      }

      setDevOtpPreview(res.devOtpPreview ?? null);
      setOtp('');
      setRegistrationToken('');
      const currentMs = Date.now();
      const ttlSeconds =
        typeof res.expiresInSeconds === 'number' && res.expiresInSeconds > 0
          ? res.expiresInSeconds
          : 300;
      setOtpExpiresAtMs(currentMs + ttlSeconds * 1000);
      setResendAvailableAtMs(currentMs + 60 * 1000);
      setNowMs(currentMs);
      setOtpStep('verify');
    } catch (err) {
      const apiErrData = (
        err as { data?: { code?: string; retryAfterSeconds?: number } }
      )?.data;
      if (
        apiErrData?.code === 'OTP_COOLDOWN' &&
        typeof apiErrData.retryAfterSeconds === 'number' &&
        apiErrData.retryAfterSeconds > 0
      ) {
        const currentMs = Date.now();
        setResendAvailableAtMs(currentMs + apiErrData.retryAfterSeconds * 1000);
        setNowMs(currentMs);
      }
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to send verification code. Please try again.'
      );
    } finally {
      setSendingOtp(false);
    }
  };

  const handleSendEmailOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    await triggerOtpRequest();
  };

  const handleVerifyEmailOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!isOnline) {
      setError('Internet connection is required to verify your OTP.');
      return;
    }
    setError('');

    const sanitizedOtp = otp.replace(/\D/g, '');
    if (sanitizedOtp.length !== 6) {
      setError('Enter the 6-digit verification code sent to your email.');
      return;
    }

    setVerifyingOtp(true);
    try {
      const res = await verifyEmailOtpLogin({
        email: email.trim().toLowerCase(),
        otp: sanitizedOtp,
        username: authMode === 'signup' && username.trim().length >= 2 ? username.trim() : undefined,
      });
      if (res?.needsUsernameCompletion && res.registrationToken) {
        setRegistrationToken(res.registrationToken);
        setInfoBanner(res.message);
        setError('');
        setDevOtpPreview(null);
        setOtpStep('complete-name');
        return;
      }
      if (!res || !res.ok) {
        setError(
          res?.message || 'Unable to verify OTP code. Please check and try again.'
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to verify OTP code. Please try again.'
      );
    } finally {
      setVerifyingOtp(false);
    }
  };

  const handleCompleteRegistration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!isOnline) {
      setError('Internet connection is required to complete account setup.');
      return;
    }
    setError('');

    const trimmedName = username.trim();
    if (trimmedName.length < 2) {
      setError('Please enter your full name (at least 2 characters).');
      return;
    }

    setVerifyingOtp(true);
    try {
      const res = await completeOtpRegistrationLogin({
        registrationToken,
        username: trimmedName,
      });
      if (!res || !res.ok) {
        setError(
          res?.message || 'Unable to complete registration. Please try again.'
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to complete registration. Please try again.'
      );
    } finally {
      setVerifyingOtp(false);
    }
  };

  const authCardContent = (
    <>
      {/* Flow Header */}
      <div className={isDesktop ? 'mb-6' : 'mb-5'}>
        {otpStep === 'complete-name' && (
          <p className="text-xs font-semibold uppercase tracking-wider text-[#33612b] dark:text-[#245132] mb-1">
            Finish Account Setup
          </p>
        )}
        <h1 className="bj-auth-font-display text-[1.75rem] sm:text-3xl font-bold text-[#1f3c1a] dark:text-[#193321] tracking-tight leading-tight">
          {otpStep === 'complete-name'
            ? 'One Last Step'
            : authMode === 'signin'
              ? isDesktop
                ? 'Welcome Back'
                : 'Welcome!'
              : 'Create Account'}
        </h1>
        {otpStep === 'complete-name' ? (
          <p className="text-sm text-[#5c6658] dark:text-[#5c6556] mt-1">
            Your email is verified. Enter your full name to finish creating your account.
          </p>
        ) : isDesktop && authMode === 'signin' ? (
          <p className="text-sm text-[#5c6658] dark:text-[#5c6556] mt-1">
            Sign in to continue to Barely Junk
          </p>
        ) : isDesktop && authMode === 'signup' ? (
          <p className="text-sm text-[#5c6658] dark:text-[#5c6556] mt-1">
            Join Barely Junk for clean, guilt-free snacks
          </p>
        ) : null}
      </div>

      {!isOnline && (
        <div
          role="alert"
          className="mb-5 p-3.5 rounded-xl bg-[#FDF5E4] dark:bg-[#fdf5e4] border border-[#EED9AF] dark:border-[#e6d1a5] text-xs text-[#7A4F0B] dark:text-[#7a4f0b] flex items-start gap-2.5"
        >
          <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            <strong>Internet connection required:</strong> Sign in and account creation require an active connection for OTP and session security.
          </span>
        </div>
      )}

      {/* Single-Click Continue with Google Button */}
      <motion.button
        type="button"
        disabled={busy || !isOnline}
        onClick={handleSingleClickGoogle}
        whileTap={{ scale: 0.985 }}
        className="w-full py-3 px-4 rounded-xl bg-white dark:bg-[#fcf9f2] hover:bg-[#eaf2e4]/60 dark:hover:bg-[#f6f1e4] border border-[#c2ccba] dark:border-[#cfc8b4] text-[#1e241c] dark:text-[#193321] text-sm font-semibold inline-flex items-center justify-center gap-3 shadow-[0_1px_2px_rgba(31,60,26,0.04)] transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-[#33612b]/40 dark:focus-visible:ring-[#245132]/35"
      >
        {googleLoading ? (
          <Loader2 className="w-5 h-5 animate-spin text-[#284c22] dark:text-[#245132]" />
        ) : (
          <svg className="w-5 h-5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
            <path
              fill="#4285F4"
              d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
            />
            <path
              fill="#34A853"
              d="M12 24c3.3 0 6.08-1.09 8.1-2.96l-3.88-3.05c-1.1.74-2.5 1.18-4.22 1.18-3.24 0-5.99-2.19-6.97-5.13H1.03v3.14C3.04 21.18 7.21 24 12 24Z"
            />
            <path
              fill="#FBBC05"
              d="M5.03 14.04A7.18 7.18 0 0 1 4.65 12c0-.71.13-1.4.38-2.04V6.82H1.03A11.99 11.99 0 0 0 0 12c0 1.94.46 3.77 1.03 5.18l4-3.14Z"
            />
            <path
              fill="#EA4335"
              d="M12 4.75c1.8 0 3.41.62 4.68 1.83l3.51-3.51C18.07 1.19 15.3 0 12 0 7.21 0 3.04 2.82 1.03 6.82l4 3.14c.98-2.94 3.73-5.21 6.97-5.21Z"
            />
          </svg>
        )}
        <span>
          {googleLoading ? 'Connecting to Google...' : 'Continue with Google'}
        </span>
      </motion.button>

      <div className="my-4 sm:my-5 flex items-center gap-3">
        <div className="flex-1 h-px bg-[#d8dfd2] dark:bg-[#d5ceb9]" />
        <span className="text-xs font-medium text-[#5c6658] dark:text-[#616b5c]">
          {isDesktop ? 'or continue with Email OTP' : 'or'}
        </span>
        <div className="flex-1 h-px bg-[#d8dfd2] dark:bg-[#d5ceb9]" />
      </div>

      {infoBanner && (
        <div className="mb-4 p-3 rounded-xl bg-[#eaf2e4] dark:bg-[#e4ecdc] border border-[#c2ccba] dark:border-[#bfc9b4] text-xs text-[#1f3c1a] dark:text-[#193321] flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#284c22] dark:text-[#245132] shrink-0 mt-0.5" />
          <span>{infoBanner}</span>
        </div>
      )}

      {/* Email OTP Flow (Zero Phone OTP) */}
      <AnimatePresence mode="wait" initial={false}>
        {otpStep === 'email' ? (
          <motion.form
            key="otp-email"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
            onSubmit={handleSendEmailOtp}
            className="space-y-4"
          >
            {authMode === 'signup' && (
              <div>
                <label
                  htmlFor="auth-username"
                  className="block text-xs font-semibold text-[#1e241c] dark:text-[#1d2b20] mb-1.5"
                >
                  Username (Full Name)
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-[#5c6658] dark:text-[#616b5c] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="auth-username"
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="Enter your name"
                    autoComplete="name"
                    disabled={busy}
                    className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-white dark:bg-[#fcf9f2] border border-[#c2ccba] dark:border-[#cfc8b4] rounded-xl text-[#1e241c] dark:text-[#193321] placeholder:text-[#5c6658]/65 dark:placeholder:text-[#888a7a] focus:outline-none focus:border-[#33612b] focus:ring-2 focus:ring-[#33612b]/20 dark:focus:border-[#245132] dark:focus:ring-[#245132]/20 transition-colors"
                  />
                </div>
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="block text-xs font-semibold text-[#1e241c] dark:text-[#1d2b20] mb-1.5"
              >
                Email Address
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-[#5c6658] dark:text-[#616b5c] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="auth-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  autoComplete="email"
                  disabled={busy}
                  className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-white dark:bg-[#fcf9f2] border border-[#c2ccba] dark:border-[#cfc8b4] rounded-xl text-[#1e241c] dark:text-[#193321] placeholder:text-[#5c6658]/65 dark:placeholder:text-[#888a7a] focus:outline-none focus:border-[#33612b] focus:ring-2 focus:ring-[#33612b]/20 dark:focus:border-[#245132] dark:focus:ring-[#245132]/20 transition-colors"
                />
              </div>
            </div>

            {error && (
              <p role="alert" className="p-3 rounded-xl bg-red-50 dark:bg-red-50 border border-red-200 dark:border-red-200 text-xs font-medium text-red-700 dark:text-red-700">
                {error}
              </p>
            )}

            <motion.button
              type="submit"
              disabled={busy || !isOnline}
              whileTap={{ scale: 0.985 }}
              className="w-full py-3.5 px-5 rounded-xl bg-[#284c22] dark:bg-[#245132] hover:bg-[#1f3c1a] dark:hover:bg-[#193321] dark:shadow-[0_10px_22px_-10px_rgba(25,51,33,0.5)] disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#33612b]/50 dark:focus-visible:ring-[#245132]/40"
            >
              {sendingOtp && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{sendingOtp ? 'Sending Code...' : 'Send Email OTP'}</span>
              {!sendingOtp && !isDesktop && <ArrowRight className="w-4 h-4" aria-hidden="true" />}
            </motion.button>
          </motion.form>
        ) : otpStep === 'complete-name' ? (
          <motion.form
            key="otp-complete-name"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
            onSubmit={handleCompleteRegistration}
            className="space-y-4"
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setOtpStep('email');
                setOtp('');
                setRegistrationToken('');
                setError('');
                setInfoBanner('');
              }}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#5c6658] dark:text-[#5c6556] hover:text-[#1f3c1a] dark:hover:text-[#193321] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Use another email ({email})</span>
            </button>

            <div>
              <label
                htmlFor="auth-complete-username"
                className="block text-xs font-semibold text-[#1e241c] dark:text-[#1d2b20] mb-1.5"
              >
                Full Name
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-[#5c6658] dark:text-[#616b5c] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  id="auth-complete-username"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Enter your full name"
                  autoComplete="name"
                  autoFocus
                  disabled={busy}
                  className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-white dark:bg-[#fcf9f2] border border-[#c2ccba] dark:border-[#cfc8b4] rounded-xl text-[#1e241c] dark:text-[#193321] placeholder:text-[#5c6658]/65 dark:placeholder:text-[#888a7a] focus:outline-none focus:border-[#33612b] focus:ring-2 focus:ring-[#33612b]/20 dark:focus:border-[#245132] dark:focus:ring-[#245132]/20 transition-colors"
                />
              </div>
            </div>

            {error && (
              <p role="alert" className="p-3 rounded-xl bg-red-50 dark:bg-red-50 border border-red-200 dark:border-red-200 text-xs font-medium text-red-700 dark:text-red-700">
                {error}
              </p>
            )}

            <motion.button
              type="submit"
              disabled={busy || !isOnline}
              whileTap={{ scale: 0.985 }}
              className="w-full py-3.5 px-5 rounded-xl bg-[#284c22] dark:bg-[#245132] hover:bg-[#1f3c1a] dark:hover:bg-[#193321] dark:shadow-[0_10px_22px_-10px_rgba(25,51,33,0.5)] disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#33612b]/50 dark:focus-visible:ring-[#245132]/40"
            >
              {verifyingOtp && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{verifyingOtp ? 'Creating Account...' : 'Complete Account Setup'}</span>
            </motion.button>
          </motion.form>
        ) : (
          <motion.form
            key="otp-verify"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2, ease: EASE_OUT_EXPO }}
            onSubmit={handleVerifyEmailOtp}
            className="space-y-4"
          >
            <div>
              <label
                htmlFor="auth-otp"
                className="block text-xs font-semibold text-[#1e241c] dark:text-[#1d2b20] mb-1.5"
              >
                Enter 6-Digit Email OTP
              </label>
              <input
                id="auth-otp"
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                placeholder="000000"
                autoFocus
                disabled={busy}
                className="w-full px-4 py-2.5 text-center tracking-[0.45em] bj-auth-font-display text-lg font-bold bg-white dark:bg-[#fcf9f2] border border-[#c2ccba] dark:border-[#cfc8b4] rounded-xl text-[#1e241c] dark:text-[#193321] placeholder:text-[#5c6658]/50 dark:placeholder:text-[#888a7a] focus:outline-none focus:border-[#33612b] focus:ring-2 focus:ring-[#33612b]/20 dark:focus:border-[#245132] dark:focus:ring-[#245132]/20 tabular-nums transition-colors"
              />
              {otpSecondsLeft !== null && (
                <p
                  className={`mt-2 text-xs text-center tabular-nums font-medium ${
                    otpSecondsLeft === 0
                      ? 'text-red-600 dark:text-red-700'
                      : otpSecondsLeft <= 60
                        ? 'text-amber-700 dark:text-amber-800'
                        : 'text-[#5c6658] dark:text-[#5c6556]'
                  }`}
                >
                  {otpSecondsLeft === 0
                    ? 'This code has expired. Please request a new verification code.'
                    : `Code expires in ${Math.floor(otpSecondsLeft / 60)}:${String(otpSecondsLeft % 60).padStart(2, '0')}`}
                </p>
              )}
              <p className="mt-2 text-[11.5px] text-center text-[#5c6658] dark:text-[#616b5c] leading-snug">
                Can&apos;t find the email? Check your <span className="font-semibold text-[#1e241c] dark:text-[#193321]">Spam</span> or <span className="font-semibold text-[#1e241c] dark:text-[#193321]">Promotions</span> folder and mark it as <span className="font-semibold text-[#1e241c] dark:text-[#193321]">Not spam</span>.
              </p>
              {devOtpPreview && (
                <div className="mt-2.5 p-2.5 rounded-xl bg-[#FDF5E4] dark:bg-[#fdf5e4] border border-[#EED9AF] dark:border-[#e6d1a5] text-xs text-[#7A4F0B] dark:text-[#7a4f0b] flex items-center justify-between gap-2">
                  <span>Development Email Preview Code:</span>
                  <span className="font-mono font-extrabold text-sm tracking-widest text-[#1f3c1a] dark:text-[#193321]">
                    {devOtpPreview}
                  </span>
                </div>
              )}
            </div>

            {error && (
              <p role="alert" className="text-xs font-medium text-red-600 dark:text-red-700">
                {error}
              </p>
            )}

            <motion.button
              type="submit"
              disabled={busy || !isOnline || isOtpExpired}
              whileTap={{ scale: 0.985 }}
              className="w-full py-3.5 px-5 rounded-xl bg-[#284c22] dark:bg-[#245132] hover:bg-[#1f3c1a] dark:hover:bg-[#193321] dark:shadow-[0_10px_22px_-10px_rgba(25,51,33,0.5)] disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#33612b]/50 dark:focus-visible:ring-[#245132]/40"
            >
              {verifyingOtp && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>
                {verifyingOtp
                  ? 'Verifying...'
                  : authMode === 'signup'
                    ? 'Verify OTP & Create Account'
                    : 'Verify OTP & Sign In'}
              </span>
            </motion.button>

            <div className="text-center">
              <button
                type="button"
                disabled={busy || resendSecondsLeft > 0}
                onClick={triggerOtpRequest}
                className="text-xs font-semibold text-[#284c22] dark:text-[#245132] hover:text-[#1f3c1a] dark:hover:text-[#193321] underline underline-offset-4 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:no-underline tabular-nums"
              >
                {resendSecondsLeft > 0
                  ? `Resend verification code in ${resendSecondsLeft}s`
                  : 'Resend verification code'}
              </button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      {/* Switch Between Sign In & Create Account */}
      <div className="mt-5 pt-4 border-t border-[#d8dfd2] dark:border-[#d5ceb9] text-center">
        {authMode === 'signin' ? (
          <p className="text-sm text-[#5c6658] dark:text-[#5c6556]">
            New to Barely Junk?{' '}
            <button
              type="button"
              disabled={busy}
              onClick={() => switchMode('signup')}
              className="font-bold text-[#284c22] dark:text-[#245132] hover:text-[#1f3c1a] dark:hover:text-[#193321] underline underline-offset-2 cursor-pointer"
            >
              Create Account
            </button>
          </p>
        ) : (
          <p className="text-sm text-[#5c6658] dark:text-[#5c6556]">
            Already have an account?{' '}
            <button
              type="button"
              disabled={busy}
              onClick={() => switchMode('signin')}
              className="font-bold text-[#284c22] dark:text-[#245132] hover:text-[#1f3c1a] dark:hover:text-[#193321] underline underline-offset-2 cursor-pointer"
            >
              Sign In
            </button>
          </p>
        )}
      </div>
    </>
  );

  return (
    <div className="bj-auth-shell">
      <BarelyJunkSnackDoodles className={isDesktop ? '' : 'bj-showcase-doodles--mobile'} />
      {isDesktop ? (
        <>
          {/* Desktop Left Showcase — Heading Copy + Floating 3D Bunny Head Only (No Paws) */}
          <div className="bj-auth-showcase">
            <div className="bj-showcase-intro">
              <p className="bj-showcase-eyebrow">WELCOME TO BARELY JUNK</p>
              <h2 className="bj-showcase-heading">A World of Healthy Snacking</h2>
              <p className="bj-showcase-subtitle">Tasty moments. Better choices.</p>
            </div>
            <div className="bj-desktop-bunny-wrap">
              <FloatingBunnyMascot showChinShadow />
            </div>
            <p className="bj-auth-tagline">Tasty. Healthy. Guilt-Free Snacks.</p>
          </div>

          {/* Desktop Right Auth Card Floating Over Continuous Background */}
          <div className="bj-auth-form-pane">
            <motion.div
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: EASE_OUT_EXPO }}
              className="bj-auth-box"
            >
              {authCardContent}
            </motion.div>
          </div>
        </>
      ) : (
        /* Mobile Peeking Bunny Behind Rounded Cream Card with Curled Overhanging Paws */
        <div className="bj-mobile-peek-scene relative z-[2]">
          <div className="bj-showcase-intro bj-showcase-intro--mobile">
            <p className="bj-showcase-eyebrow">WELCOME TO BARELY JUNK</p>
            <h2 className="bj-showcase-heading">A World of Healthy Snacking</h2>
            <p className="bj-showcase-subtitle">Tasty moments. Better choices.</p>
          </div>
          <div className="bj-mobile-bunny-wrap">
            <FloatingBunnyMascot showChinShadow={false} />
          </div>

          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: EASE_OUT_EXPO }}
            className="bj-auth-box"
          >
            {/* Overhanging curled cream bunny paws gripping top edge of card */}
            <div
              className={`bj-peek-paws${pawReady ? '' : ' bj-peek-paws--loading'}`}
              aria-hidden="true"
            >
              <img
                src="/assets/mascot/bunny_peek_paw.png"
                alt=""
                draggable={false}
                decoding="sync"
                fetchPriority="high"
                referrerPolicy="no-referrer"
                className="bj-peek-paw bj-peek-paw--left"
              />
              <img
                src="/assets/mascot/bunny_peek_paw.png"
                alt=""
                draggable={false}
                decoding="sync"
                fetchPriority="high"
                referrerPolicy="no-referrer"
                className="bj-peek-paw bj-peek-paw--right"
              />
            </div>

            {authCardContent}
          </motion.div>
        </div>
      )}
    </div>
  );
};
