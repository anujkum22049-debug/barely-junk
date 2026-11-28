import { apiRequest } from './apiClient';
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

export function requestEmailOtp(payload: {
  email: string;
  username?: string;
  mode: 'signin' | 'signup';
}): Promise<OtpRequestResponse> {
  return apiRequest<OtpRequestResponse>('/api/auth/otp/request', {
    method: 'POST',
    body: payload,
    skipAuthHeader: true,
  });
}

export function verifyEmailOtp(payload: {
  email: string;
  otp: string;
  username?: string;
}): Promise<AuthSessionResponse> {
  return apiRequest<AuthSessionResponse>('/api/auth/otp/verify', {
    method: 'POST',
    body: payload,
    skipAuthHeader: true,
  });
}

export function authenticateGoogleToken(idToken: string): Promise<AuthSessionResponse> {
  return apiRequest<AuthSessionResponse>('/api/auth/google', {
    method: 'POST',
    body: { idToken },
    headers: { Authorization: `Bearer ${idToken}` },
    skipAuthHeader: true,
  });
}

export function fetchCurrentSession(): Promise<SessionMeResponse> {
  return apiRequest<SessionMeResponse>('/api/auth/me', { method: 'GET' });
}

export function logoutSession(): Promise<{ ok: boolean }> {
  return apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
}

export function updateProfileRequest(payload: {
  name: string;
  phone: string;
}): Promise<{ ok: boolean; user: UserProfile }> {
  return apiRequest<{ ok: boolean; user: UserProfile }>('/api/auth/profile', {
    method: 'PATCH',
    body: payload,
  });
}
