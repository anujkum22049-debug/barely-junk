import { ApiError, apiRequest } from './apiClient';
import { UserProfile } from '../types';

export interface OtpRequestResponse {
  ok: boolean;
  deliveredVia?: 'smtp' | 'dev-preview';
  expiresInSeconds?: number;
  devOtpPreview?: string;
  message: string;
}

export interface AuthSessionResponse {
  ok: true;
  user: UserProfile;
  isReturningUser?: boolean;
  linked?: boolean;
  message?: string;
}

export interface OtpNeedsUsernameResponse {
  ok: false;
  needsUsernameCompletion: true;
  registrationToken: string;
  message: string;
}

export type OtpVerifyResponse = AuthSessionResponse | OtpNeedsUsernameResponse;

export interface SessionMeResponse {
  authenticated: boolean;
  user: UserProfile | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidUserRecord(value: unknown): value is UserProfile {
  return (
    isPlainRecord(value) &&
    typeof value.id === 'string' &&
    value.id.trim().length > 0 &&
    typeof value.email === 'string' &&
    value.email.trim().length > 0
  );
}

export function assertValidOtpRequestResponse(data: unknown): OtpRequestResponse {
  if (
    !isPlainRecord(data) ||
    typeof data.ok !== 'boolean' ||
    typeof data.message !== 'string'
  ) {
    throw new ApiError(
      'Unable to process OTP response from server. Please try again.',
      502,
      'INVALID_AUTH_RESPONSE',
      data
    );
  }
  return data as unknown as OtpRequestResponse;
}

export function assertValidAuthSessionResponse(data: unknown): AuthSessionResponse {
  if (!isPlainRecord(data)) {
    throw new ApiError(
      'Authentication service returned an invalid response. Please try again.',
      502,
      'INVALID_AUTH_RESPONSE',
      data
    );
  }
  if (data.ok !== true) {
    const message =
      typeof data.message === 'string' && data.message.trim().length > 0
        ? data.message
        : 'Authentication could not be completed. Please try again.';
    throw new ApiError(message, 400, 'AUTH_FAILED', data);
  }
  if (!isValidUserRecord(data.user)) {
    throw new ApiError(
      'Authentication response did not include a valid user profile.',
      502,
      'INVALID_AUTH_RESPONSE',
      data
    );
  }
  return data as unknown as AuthSessionResponse;
}

export function assertValidOtpVerifyResponse(data: unknown): OtpVerifyResponse {
  if (!isPlainRecord(data)) {
    throw new ApiError(
      'Authentication service returned an invalid response. Please try again.',
      502,
      'INVALID_AUTH_RESPONSE',
      data
    );
  }
  if (
    data.ok === false &&
    data.needsUsernameCompletion === true &&
    typeof data.registrationToken === 'string' &&
    data.registrationToken.trim().length > 0 &&
    typeof data.message === 'string'
  ) {
    return data as unknown as OtpNeedsUsernameResponse;
  }
  return assertValidAuthSessionResponse(data);
}

export function assertValidSessionMeResponse(data: unknown): SessionMeResponse {
  if (!isPlainRecord(data) || typeof data.authenticated !== 'boolean') {
    throw new ApiError(
      'Session status response was invalid.',
      502,
      'INVALID_AUTH_RESPONSE',
      data
    );
  }
  if (data.authenticated && !isValidUserRecord(data.user)) {
    throw new ApiError(
      'Active session did not include a valid user profile.',
      502,
      'INVALID_AUTH_RESPONSE',
      data
    );
  }
  return data as unknown as SessionMeResponse;
}

export async function requestEmailOtp(payload: {
  email: string;
  username?: string;
  mode: 'signin' | 'signup';
  captchaToken?: string;
}): Promise<OtpRequestResponse> {
  const data = await apiRequest<OtpRequestResponse>('/api/auth/otp/request', {
    method: 'POST',
    body: payload,
    skipAuthHeader: true,
    timeoutMs: 25_000,
  });
  return assertValidOtpRequestResponse(data);
}

export async function verifyEmailOtp(payload: {
  email: string;
  otp: string;
  username?: string;
}): Promise<OtpVerifyResponse> {
  const data = await apiRequest<OtpVerifyResponse>('/api/auth/otp/verify', {
    method: 'POST',
    body: payload,
    skipAuthHeader: true,
  });
  return assertValidOtpVerifyResponse(data);
}

export async function completeOtpRegistration(payload: {
  registrationToken: string;
  username: string;
}): Promise<AuthSessionResponse> {
  const data = await apiRequest<AuthSessionResponse>(
    '/api/auth/otp/complete-registration',
    {
      method: 'POST',
      body: payload,
      skipAuthHeader: true,
    }
  );
  return assertValidAuthSessionResponse(data);
}

export async function stepUpAdminAuth(
  payload: { method: 'otp'; otp: string } | { method: 'google'; idToken: string }
): Promise<{ ok: boolean; reauthAt: number; message: string }> {
  return apiRequest<{ ok: boolean; reauthAt: number; message: string }>(
    '/api/auth/admin/step-up',
    {
      method: 'POST',
      body: payload,
    }
  );
}

export async function authenticateGoogleToken(
  idToken: string
): Promise<AuthSessionResponse> {
  const data = await apiRequest<AuthSessionResponse>('/api/auth/google', {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}` },
    skipAuthHeader: true,
  });
  return assertValidAuthSessionResponse(data);
}

export async function fetchCurrentSession(): Promise<SessionMeResponse> {
  const data = await apiRequest<SessionMeResponse>('/api/auth/me', { method: 'GET' });
  return assertValidSessionMeResponse(data);
}

export function logoutSession(): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
}

export function logoutAllSessions(): Promise<{
  ok: boolean;
  revokedCount?: number;
  message?: string;
}> {
  return apiRequest<{ ok: boolean; revokedCount?: number; message?: string }>(
    '/api/auth/logout-all',
    { method: 'POST' }
  );
}

export async function updateProfileRequest(payload: {
  name: string;
  phone: string;
}): Promise<{ ok: boolean; user: UserProfile }> {
  const data = await apiRequest<{ ok: boolean; user: UserProfile }>(
    '/api/auth/profile',
    {
      method: 'PATCH',
      body: payload,
    }
  );
  if (!isPlainRecord(data) || data.ok !== true || !isValidUserRecord(data.user)) {
    throw new ApiError(
      'Unable to verify updated profile response from server.',
      502,
      'INVALID_AUTH_RESPONSE',
      data
    );
  }
  return data as { ok: boolean; user: UserProfile };
}

export async function anonymizeAccountRequest(payload: {
  confirm: true;
  confirmEmail: string;
}): Promise<{ ok: boolean; message: string }> {
  return apiRequest<{ ok: boolean; message: string }>('/api/auth/account/anonymize', {
    method: 'POST',
    body: payload,
  });
}

