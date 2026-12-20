import React, { useEffect, useState } from 'react';
import { ArrowLeft, CheckCircle2, Loader2, Mail, User, WifiOff } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { AnimatedBrandCrest, EASE_OUT_EXPO } from '../components/MotionPrimitives';
import { TurnstileWidget } from '../components/TurnstileWidget';
import { useStore } from '../context/StoreContext';
import { isValidEmail } from '../utils/address';

const TURNSTILE_SITE_KEY = (
  (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_TURNSTILE_SITE_KEY ?? ''
).trim();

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
  const [captchaToken, setCaptchaToken] = useState('');
  const [captchaResetCounter, setCaptchaResetCounter] = useState(0);
  const [captchaMessage, setCaptchaMessage] = useState('');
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
    setCaptchaToken('');
    setCaptchaMessage('');
    setCaptchaResetCounter((n) => n + 1);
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

    if (TURNSTILE_SITE_KEY && !captchaToken) {
      setError('Please complete the security check below before requesting a code.');
      return;
    }

    setError('');
    setInfoBanner('');
    setCaptchaMessage('');
    setSendingOtp(true);
    const tokenToSend = captchaToken || undefined;
    try {
      const res = await requestEmailOtpLogin({
        email: normalizedEmail,
        username: authMode === 'signup' && trimmedUsername.length >= 2 ? trimmedUsername : undefined,
        mode: authMode,
        captchaToken: tokenToSend,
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
      setInfoBanner(res.message);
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
      if (TURNSTILE_SITE_KEY) {
        setCaptchaToken('');
        setCaptchaResetCounter((n) => n + 1);
      }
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

  return (
    <div className="min-h-[calc(100vh-4rem)] flex items-center bg-gradient-to-br from-[#dce6d5]/70 via-[#ebf0e3]/60 to-[#f7f4ec]/65 py-8 sm:py-12">
      <div className="w-full max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-8 lg:gap-12 items-center">
          {/* Left Animated Brand Column */}
          <div className="md:col-span-5 flex items-center justify-center">
            <AnimatedBrandCrest />
          </div>

          {/* Right Auth Card */}
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: EASE_OUT_EXPO }}
            className="md:col-span-7 bg-white rounded-2xl border border-[#EAE5D9] shadow-[0_20px_50px_-24px_rgba(29,63,30,0.18)] p-7 sm:p-10 lg:p-12"
          >
            {/* Flow Header */}
            <div className="mb-6">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#3a6b35] mb-1">
                {otpStep === 'complete-name'
                  ? 'Finish Account Setup'
                  : authMode === 'signin'
                    ? 'Returning Customers'
                    : 'New Account'}
              </p>
              <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#1D3F1E] tracking-tight">
                {otpStep === 'complete-name'
                  ? 'One Last Step'
                  : authMode === 'signin'
                    ? 'Sign In'
                    : 'Create Account'}
              </h1>
              <p className="text-sm text-neutral-600 mt-1">
                {otpStep === 'complete-name'
                  ? 'Your email is verified. Enter your full name to finish creating your account.'
                  : authMode === 'signin'
                    ? 'Sign in with your Email OTP or continue with Google in one click.'
                    : 'Verify your email with a 6-digit OTP or continue with Google.'}
              </p>
            </div>

            {!isOnline && (
              <div
                role="alert"
                className="mb-5 p-3.5 rounded-xl bg-[#FDF5E4] border border-[#EED9AF] text-xs text-[#7A4F0B] flex items-start gap-2.5"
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
              className="w-full py-3 px-4 rounded-xl bg-[#f4f7fe] hover:bg-[#e8effc] border border-[#d2e0fb] text-neutral-800 text-sm font-semibold inline-flex items-center justify-center gap-3 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {googleLoading ? (
                <Loader2 className="w-5 h-5 animate-spin text-[#3a6b35]" />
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

            <div className="my-5 flex items-center gap-3">
              <div className="flex-1 h-px bg-neutral-200" />
              <span className="text-xs font-medium text-neutral-400">
                or continue with Email OTP
              </span>
              <div className="flex-1 h-px bg-neutral-200" />
            </div>

            {infoBanner && (
              <div className="mb-4 p-3 rounded-xl bg-[#eef4eb] border border-[#cde0c8] text-xs text-[#1D3F1E] flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#3a6b35] shrink-0 mt-0.5" />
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
                      className="block text-xs font-semibold text-neutral-800 mb-1.5"
                    >
                      Username (Full Name)
                    </label>
                    <div className="relative">
                      <User className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        id="auth-username"
                        type="text"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="Enter your name"
                        autoComplete="name"
                        disabled={busy}
                        className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-white border border-neutral-300 rounded-xl focus:outline-none focus:border-[#3a6b35] transition-colors"
                      />
                    </div>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="auth-email"
                    className="block text-xs font-semibold text-neutral-800 mb-1.5"
                  >
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      autoComplete="email"
                      disabled={busy}
                      className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-white border border-neutral-300 rounded-xl focus:outline-none focus:border-[#3a6b35] transition-colors"
                    />
                  </div>
                </div>

                {TURNSTILE_SITE_KEY && (
                  <div className="space-y-1.5">
                    <TurnstileWidget
                      siteKey={TURNSTILE_SITE_KEY}
                      resetCounter={captchaResetCounter}
                      onToken={(token) => {
                        setCaptchaToken(token);
                        setCaptchaMessage('');
                      }}
                      onExpire={() => {
                        setCaptchaToken('');
                        setCaptchaMessage('Security check expired. Please verify again.');
                      }}
                      onError={() => {
                        setCaptchaToken('');
                        setCaptchaMessage('Could not load security check. Please retry.');
                      }}
                    />
                    {captchaMessage && (
                      <p className="text-[11px] text-amber-700 text-center">{captchaMessage}</p>
                    )}
                  </div>
                )}

                {error && (
                  <p role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-700">
                    {error}
                  </p>
                )}

                <motion.button
                  type="submit"
                  disabled={busy || !isOnline}
                  whileTap={{ scale: 0.985 }}
                  className="w-full py-3.5 px-5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  {sendingOtp && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{sendingOtp ? 'Sending Code...' : 'Send Email OTP'}</span>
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
                  className="inline-flex items-center gap-1 text-xs font-semibold text-neutral-600 hover:text-neutral-950 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Use another email ({email})</span>
                </button>

                <div>
                  <label
                    htmlFor="auth-complete-username"
                    className="block text-xs font-semibold text-neutral-800 mb-1.5"
                  >
                    Full Name
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-neutral-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="auth-complete-username"
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Enter your full name"
                      autoComplete="name"
                      autoFocus
                      disabled={busy}
                      className="w-full pl-10 pr-3.5 py-2.5 text-sm bg-white border border-neutral-300 rounded-xl focus:outline-none focus:border-[#3a6b35] transition-colors"
                    />
                  </div>
                </div>

                {error && (
                  <p role="alert" className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-medium text-red-700">
                    {error}
                  </p>
                )}

                <motion.button
                  type="submit"
                  disabled={busy || !isOnline}
                  whileTap={{ scale: 0.985 }}
                  className="w-full py-3.5 px-5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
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
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setOtpStep('email');
                    setOtp('');
                    setError('');
                    setDevOtpPreview(null);
                  }}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-neutral-600 hover:text-neutral-950 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Change email ({email})</span>
                </button>

                <div>
                  <label
                    htmlFor="auth-otp"
                    className="block text-xs font-semibold text-neutral-800 mb-1.5"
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
                    className="w-full px-4 py-2.5 text-center tracking-[0.45em] font-display text-lg font-bold bg-white border border-neutral-300 rounded-xl focus:outline-none focus:border-[#3a6b35] tabular-nums transition-colors"
                  />
                  {otpSecondsLeft !== null && (
                    <p
                      className={`mt-2 text-xs text-center tabular-nums font-medium ${
                        otpSecondsLeft === 0
                          ? 'text-red-600'
                          : otpSecondsLeft <= 60
                            ? 'text-amber-700'
                            : 'text-neutral-600'
                      }`}
                    >
                      {otpSecondsLeft === 0
                        ? 'This code has expired. Please request a new verification code.'
                        : `Code expires in ${Math.floor(otpSecondsLeft / 60)}:${String(otpSecondsLeft % 60).padStart(2, '0')}`}
                    </p>
                  )}
                  {devOtpPreview && (
                    <div className="mt-2.5 p-2.5 rounded-xl bg-[#FDF5E4] border border-[#EED9AF] text-xs text-[#7A4F0B] flex items-center justify-between gap-2">
                      <span>Development Email Preview Code:</span>
                      <span className="font-mono font-extrabold text-sm tracking-widest text-[#1D3F1E]">
                        {devOtpPreview}
                      </span>
                    </div>
                  )}
                </div>

                {error && (
                  <p role="alert" className="text-xs font-medium text-red-600">
                    {error}
                  </p>
                )}

                <motion.button
                  type="submit"
                  disabled={busy || !isOnline || isOtpExpired}
                  whileTap={{ scale: 0.985 }}
                  className="w-full py-3.5 px-5 rounded-xl bg-[#3a6b35] hover:bg-[#2c5228] disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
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

                {TURNSTILE_SITE_KEY && (
                  <div className="space-y-1.5 pt-1">
                    <TurnstileWidget
                      siteKey={TURNSTILE_SITE_KEY}
                      resetCounter={captchaResetCounter}
                      onToken={(token) => {
                        setCaptchaToken(token);
                        setCaptchaMessage('');
                      }}
                      onExpire={() => {
                        setCaptchaToken('');
                        setCaptchaMessage('Security check expired. Please verify again before resending.');
                      }}
                      onError={() => {
                        setCaptchaToken('');
                        setCaptchaMessage('Could not load security check. Please retry.');
                      }}
                    />
                    {captchaMessage && (
                      <p className="text-[11px] text-amber-700 text-center">{captchaMessage}</p>
                    )}
                  </div>
                )}

                <div className="text-center">
                  <button
                    type="button"
                    disabled={busy || resendSecondsLeft > 0 || (Boolean(TURNSTILE_SITE_KEY) && !captchaToken)}
                    onClick={triggerOtpRequest}
                    className="text-xs font-semibold text-[#3a6b35] hover:text-[#1D3F1E] underline underline-offset-4 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:no-underline tabular-nums"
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
            <div className="mt-6 pt-5 border-t border-[#EAE6DC] text-center">
              {authMode === 'signin' ? (
                <p className="text-sm text-neutral-600">
                  New to Barely Junk?{' '}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => switchMode('signup')}
                    className="font-bold text-[#3a6b35] hover:text-[#2c5228] underline cursor-pointer"
                  >
                    Create Account
                  </button>
                </p>
              ) : (
                <p className="text-sm text-neutral-600">
                  Already have an account?{' '}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => switchMode('signin')}
                    className="font-bold text-[#3a6b35] hover:text-[#2c5228] underline cursor-pointer"
                  >
                    Sign In
                  </button>
                </p>
              )}
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  );
};
