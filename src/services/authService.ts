import { ApiError, apiRequest } from './apiClient';
import { UserProfile } from '../types';

export interface OtpRequestResponse {
  ok: boolean;
  needsRegistration?: boolean;
  isReturningUser?: boolean;
  resolvedMode?: 'signin' | 'signup';
  returningName?: string;
  deliveredVia?: 'smtp' | 'dev-preview';
  devOtpPreview?: string;
  message: string;
}

export interface AuthSessionResponse {
  ok: boolean;
  user: UserProfile;
  isReturningUser?: boolean;
  linked?: boolean;
  message?: string;
}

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
}): Promise<OtpRequestResponse> {
  const data = await apiRequest<OtpRequestResponse>('/api/auth/otp/request', {
    method: 'POST',
    body: payload,
    skipAuthHeader: true,
  });
  return assertValidOtpRequestResponse(data);
}

export async function verifyEmailOtp(payload: {
  email: string;
  otp: string;
  username?: string;
}): Promise<AuthSessionResponse> {
  const data = await apiRequest<AuthSessionResponse>('/api/auth/otp/verify', {
    method: 'POST',
    body: payload,
    skipAuthHeader: true,
  });
  return assertValidAuthSessionResponse(data);
}

export async function authenticateGoogleToken(
  idToken: string
): Promise<AuthSessionResponse> {
  const data = await apiRequest<AuthSessionResponse>('/api/auth/google', {
    method: 'POST',
    body: { idToken },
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
