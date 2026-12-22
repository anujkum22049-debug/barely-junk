import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const MIN_SESSION_SECRET_LENGTH = 32;
const INSECURE_SESSION_SECRETS = new Set([
  'changeme',
  'changeme_in_production',
  'secret',
  'session_secret',
  'session-secret',
  'session_secret_here',
  'your-session-secret',
  'your_session_secret',
  'replace_me',
  'replace-me',
  'default-secret',
  'default_secret',
]);

export function isProductionEnv(): boolean {
  return process.env.NODE_ENV === 'production';
}

export function isSecureSessionSecret(secret: string): boolean {
  const trimmed = secret.trim();
  if (trimmed.length < MIN_SESSION_SECRET_LENGTH) return false;
  if (INSECURE_SESSION_SECRETS.has(trimmed.toLowerCase())) return false;
  if (new Set(trimmed).size < 4) return false;
  return true;
}

export function getSessionSecret(): string {
  const configured = (process.env.SESSION_SECRET ?? '').trim();
  if (isSecureSessionSecret(configured)) {
    return configured;
  }

  if (isProductionEnv()) {
    throw new Error(
      `SESSION_SECRET is missing or insecure in production (must be at least ${MIN_SESSION_SECRET_LENGTH} non-trivial characters).`
    );
  }

  return EPHEMERAL_SESSION_SECRET;
}

const RESERVED_ADMIN_PATH_PREFIXES = new Set([
  '/admin',
  '/api',
  '/shop',
  '/product',
  '/cart',
  '/auth',
  '/checkout',
  '/order-success',
  '/orders',
  '/reorder',
  '/addresses',
  '/reviews',
  '/support',
  '/privacy-policy',
  '/terms',
  '/refund-policy',
  '/shipping-policy',
  '/account',
  '/assets',
  '/healthz',
  '/robots.txt',
  '/sitemap.xml',
]);

function normalizeCandidatePathname(rawPath: string): string {
  const withoutQuery = rawPath.split('?')[0]?.split('#')[0] ?? '';
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    decoded = withoutQuery;
  }
  const collapsed = decoded.replace(/\/{2,}/g, '/').trim().toLowerCase();
  if (!collapsed) return '/';
  const withLeadingSlash = collapsed.startsWith('/') ? collapsed : `/${collapsed}`;
  const trimmed = withLeadingSlash.replace(/\/+$/, '');
  return trimmed || '/';
}

function isValidConfiguredAdminPanelPath(candidate: string): boolean {
  if (!candidate.startsWith('/')) return false;
  if (candidate.length < 13 || candidate.length > 80) return false;
  if (!/^\/[a-z0-9][a-z0-9/_-]*[a-z0-9]$/.test(candidate)) return false;
  if (candidate.includes('..') || candidate.includes('//')) return false;
  for (const reserved of RESERVED_ADMIN_PATH_PREFIXES) {
    if (candidate === reserved || candidate.startsWith(`${reserved}/`)) {
      return false;
    }
  }
  // Reject obvious guessable words at the exact root
  if (
    /^\/(admin|administrator|panel|dashboard|console|manage|manager|backend|wp-admin|cp|ops|root)$/.test(
      candidate
    )
  ) {
    return false;
  }
  return true;
}

/**
 * Returns the active unguessable admin URL path (server-side only; NEVER bundled into client JS).
 * Reads `ADMIN_PANEL_PATH` if configured and valid; otherwise derives a strong, stable
 * 132-bit secret path via HMAC-SHA256 from the server session secret.
 */
export function getAdminPanelPath(): string {
  const rawConfigured = (process.env.ADMIN_PANEL_PATH ?? '').trim();
  if (rawConfigured) {
    const normalized = normalizeCandidatePathname(rawConfigured);
    if (isValidConfiguredAdminPanelPath(normalized)) {
      return normalized;
    }
  }
  const digest = crypto
    .createHmac('sha256', getSessionSecret())
    .update('barely-junk:secret-admin-panel-path:v1')
    .digest('base64url')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 22);
  return `/bj-${digest}`;
}

export function isLegacyAdminPath(rawPath: string): boolean {
  const normalized = normalizeCandidatePathname(rawPath);
  return normalized === '/admin' || normalized.startsWith('/admin/');
}

export function isSecretAdminPath(rawPath: string): boolean {
  const normalized = normalizeCandidatePathname(rawPath);
  const secretPath = getAdminPanelPath();
  const baseSegmentMatch =
    normalized === secretPath || normalized.startsWith(`${secretPath}/`);
  if (!baseSegmentMatch) return false;

  const candidateBuf = Buffer.from(normalized.slice(0, secretPath.length), 'utf8');
  const secretBuf = Buffer.from(secretPath, 'utf8');
  if (candidateBuf.length !== secretBuf.length) return false;
  return crypto.timingSafeEqual(candidateBuf, secretBuf);
}

export function getAllowedOrigins(): string[] {
  const raw = [process.env.ALLOWED_ORIGINS ?? '', process.env.APP_URL ?? '']
    .join(',')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

  const normalized = new Set<string>();
  for (const item of raw) {
    try {
      normalized.add(new URL(item).origin);
    } catch {
      // Ignore malformed origin entries cleanly
    }
  }
  return Array.from(normalized);
}

export function isOriginAllowed(
  origin: string | undefined,
  requestHost?: string
): boolean {
  if (!origin) return true;
  let parsedOrigin: string;
  try {
    parsedOrigin = new URL(origin).origin;
  } catch {
    return false;
  }

  if (requestHost) {
    try {
      const hostName = new URL(parsedOrigin).host;
      if (hostName === requestHost) return true;
    } catch {
      // Fall through to explicit allowlist check
    }
  }

  const allowed = getAllowedOrigins();
  if (allowed.includes(parsedOrigin)) {
    return true;
  }

  if (!isProductionEnv()) {
    try {
      const host = new URL(parsedOrigin).hostname;
      if (host === 'localhost' || host === '127.0.0.1') return true;
    } catch {
      return false;
    }
  }

  return false;
}

export function getPositiveIntEnv(
  name: string,
  fallback: number,
  min: number,
  max: number
): number {
  const raw = (process.env[name] ?? '').trim();
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function getOtpTtlMinutes(): number {
  return getPositiveIntEnv('OTP_TTL_MINUTES', 5, 2, 15);
}

export function getOtpTtlMs(): number {
  return getOtpTtlMinutes() * 60 * 1000;
}

export function getCustomerSessionTtlMs(): number {
  return getPositiveIntEnv('SESSION_TTL_DAYS', 7, 1, 30) * 24 * 60 * 60 * 1000;
}

export function getAdminSessionTtlMs(): number {
  return getPositiveIntEnv('ADMIN_SESSION_TTL_HOURS', 12, 1, 72) * 60 * 60 * 1000;
}

export function getCustomerIdleTimeoutMs(): number {
  return getPositiveIntEnv('SESSION_IDLE_TTL_MINUTES', 1440, 5, 10080) * 60 * 1000;
}

export function getAdminIdleTimeoutMs(): number {
  return getPositiveIntEnv('ADMIN_SESSION_IDLE_TTL_MINUTES', 30, 5, 720) * 60 * 1000;
}

export function getAdminReauthWindowMs(): number {
  return getPositiveIntEnv('ADMIN_REAUTH_WINDOW_MINUTES', 30, 1, 120) * 60 * 1000;
}

export function resolveTrustProxySetting(
  rawValue: string | undefined = process.env.TRUST_PROXY
): boolean | number | string | string[] {
  const raw = (rawValue ?? '').trim();
  if (!raw) return 'loopback';
  const lower = raw.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off') return false;
  if (lower === 'true') return 1;
  if (/^\d+$/.test(raw)) {
    const hops = Number.parseInt(raw, 10);
    return hops <= 0 ? false : Math.min(10, hops);
  }
  if (lower === 'loopback' || lower === 'linklocal' || lower === 'uniquelocal') {
    return lower;
  }
  const parts = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.length <= 1 ? parts[0] || 'loopback' : parts;
}

export function isInsecureHttpProdAllowed(
  env: Record<string, string | undefined> = process.env
): boolean {
  return (env.ALLOW_INSECURE_HTTP_PROD ?? '').trim().toLowerCase() === 'true';
}

export function assertProductionTransportConfig(
  env: Record<string, string | undefined> = process.env
): void {
  if (env.NODE_ENV !== 'production') return;
  const appUrl = (env.APP_URL ?? '').trim().toLowerCase();
  if (appUrl.startsWith('http://') && !isInsecureHttpProdAllowed(env)) {
    throw new Error(
      'APP_URL starts with http:// in production, which would downgrade Secure cookies and HSTS. Set APP_URL=https://... (or explicitly set ALLOW_INSECURE_HTTP_PROD=true only for temporary non-HTTPS testing).'
    );
  }
}

export function getSessionCookieOptions(): {
  httpOnly: true;
  sameSite: 'lax' | 'none';
  secure: boolean;
  signed: true;
  path: '/';
  domain?: string;
  partitioned?: true;
} {
  const crossSite = process.env.CROSS_SITE_COOKIES === 'true';
  const domain = (process.env.COOKIE_DOMAIN ?? '').trim();
  const isExplicitPlainHttp = (process.env.APP_URL ?? '').trim().toLowerCase().startsWith('http://');
  const allowInsecureDowngrade = isExplicitPlainHttp && isInsecureHttpProdAllowed();
  return {
    httpOnly: true,
    sameSite: crossSite ? 'none' : 'lax',
    secure: crossSite ? true : isProductionEnv() && !allowInsecureDowngrade,
    signed: true,
    path: '/',
    ...(crossSite ? { partitioned: true as const } : {}),
    ...(domain ? { domain } : {}),
  };
}

export function isSmtpConfigured(): boolean {
  return Boolean(
    process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.trim()
  );
}

export function extractEmailAddress(value: string): string {
  const angleMatch = value.match(/<([^<>]+)>/);
  const candidate = (angleMatch ? angleMatch[1] : value).trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? candidate : '';
}

export function resolveSmtpFromAddress(): string {
  const configuredFrom = process.env.SMTP_FROM?.trim();
  if (configuredFrom) return configuredFrom;
  const smtpUser = process.env.SMTP_USER?.trim();
  if (smtpUser) return `Barely Junk <${smtpUser}>`;
  return 'Barely Junk <no-reply@barelyjunk.tech>';
}

export function resolveSmtpReplyToAddress(): string {
  const configuredReplyTo = process.env.SMTP_REPLY_TO?.trim();
  if (configuredReplyTo) return configuredReplyTo;
  const fromEmail = extractEmailAddress(resolveSmtpFromAddress());
  if (fromEmail && !/^no-?reply@/i.test(fromEmail)) return fromEmail;
  const smtpUser = extractEmailAddress(process.env.SMTP_USER?.trim() || '');
  if (smtpUser) return smtpUser;
  return 'support@barelyjunk.tech';
}

export function logStartupReadinessWarnings(): void {
  if (!isProductionEnv()) return;

  const appUrl = (process.env.APP_URL ?? '').trim();
  if (!appUrl) {
    console.warn(
      '[startup] APP_URL is not configured in production; set APP_URL=https://barelyjunk.tech for canonical URLs and CORS.'
    );
  } else if (appUrl.toLowerCase().startsWith('http://')) {
    console.warn(
      '[startup] APP_URL starts with http:// in production; HTTPS-only headers (HSTS, Secure cookies) are downgraded. Switch APP_URL to https://barelyjunk.tech.'
    );
  }

  if (!process.env.TRUST_PROXY?.trim()) {
    console.warn(
      '[startup] TRUST_PROXY is not explicitly set; defaulting to "loopback". Set TRUST_PROXY=1 if behind an external ALB/CloudFront/Nginx proxy.'
    );
  }
  if (!process.env.ADMIN_EMAILS?.trim()) {
    console.warn(
      '[startup] ADMIN_EMAILS is not configured in production; Admin Panel access will remain forbidden for all accounts.'
    );
  }
  if (!process.env.ADMIN_PANEL_PATH?.trim()) {
    console.warn(
      '[startup] ADMIN_PANEL_PATH is not explicitly set; using a derived secret admin path (sign in as admin to access). Set ADMIN_PANEL_PATH in .env for a custom bookmarkable path.'
    );
  } else if (!isValidConfiguredAdminPanelPath(normalizeCandidatePathname(process.env.ADMIN_PANEL_PATH))) {
    console.warn(
      '[startup] ADMIN_PANEL_PATH is invalid or too short (min 12 chars, non-reserved); falling back to a derived secret admin path.'
    );
  }
  const hasFirebaseCreds = Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ||
      (process.env.FIREBASE_CLIENT_EMAIL?.trim() && process.env.FIREBASE_PRIVATE_KEY?.trim()) ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()
  );
  if (!hasFirebaseCreds) {
    console.warn(
      '[startup] Firebase Admin service account credentials are not configured; Google ID token revocation checking (checkRevoked: true) is disabled. Set FIREBASE_SERVICE_ACCOUNT_JSON, or FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY, or GOOGLE_APPLICATION_CREDENTIALS in production .env.'
    );
  }
  if (!isSmtpConfigured()) {
    console.warn(
      '[startup] SMTP credentials are not configured in production; Email OTP and order emails will fail.'
    );
  } else {
    const smtpHost = (process.env.SMTP_HOST ?? '').trim().toLowerCase();
    const smtpUserEmail = extractEmailAddress(process.env.SMTP_USER ?? '');
    const smtpFromEmail = extractEmailAddress(resolveSmtpFromAddress());
    const userDomain = smtpUserEmail.split('@')[1]?.toLowerCase() ?? '';
    const fromDomain = smtpFromEmail.split('@')[1]?.toLowerCase() ?? '';
    if (
      smtpHost.includes('gmail.com') &&
      userDomain &&
      fromDomain &&
      userDomain !== fromDomain
    ) {
      console.warn(
        `[startup] SMTP_FROM domain (${fromDomain}) does not match SMTP_USER domain (${userDomain}) while using Gmail SMTP. Gmail marks mismatched senders as spam—set SMTP_FROM to "Barely Junk <${smtpUserEmail}>" or switch to a transactional provider (AWS SES / Brevo / Resend) with SPF, DKIM, and DMARC configured for ${fromDomain}.`
      );
    }
  }
  const cf = getCashfreeServerConfig();
  if (!cf.liveConfigured) {
    console.warn(
      cf.sandboxRejected
        ? '[startup] Cashfree Sandbox mode is rejected; configure Cashfree Production credentials only.'
        : '[startup] Cashfree Production credentials (CASHFREE_APP_ID / CASHFREE_SECRET_KEY) are not configured; online checkout will return 503.'
    );
  }
  if (!cf.webhookSecret) {
    console.warn(
      '[startup] CASHFREE_WEBHOOK_SECRET is not configured in production; webhook endpoint will return 503.'
    );
  }
}

export function escapeEmailHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeHeaderText(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function buildOtpEmailContent(params: {
  code: string;
  username?: string;
  purpose: 'signin' | 'signup';
  ttlMinutes?: number;
}): { subject: string; text: string; html: string } {
  const ttlMinutes = params.ttlMinutes ?? getOtpTtlMinutes();
  const cleanName = params.username ? sanitizeHeaderText(params.username) : '';
  const greetingText = cleanName ? `Hi ${cleanName},` : 'Hello,';
  const greetingHtml = cleanName ? `Hi ${escapeEmailHtml(cleanName)},` : 'Hello,';
  const actionText =
    params.purpose === 'signup'
      ? 'completing your Barely Junk account registration'
      : 'signing in to your Barely Junk account';
  const safeCode = escapeEmailHtml(params.code);
  const supportEmail = extractEmailAddress(resolveSmtpReplyToAddress()) || 'support@barelyjunk.tech';
  const safeSupportEmail = escapeEmailHtml(supportEmail);
  const preheader = `Use your verification code to continue ${actionText}. Valid for ${ttlMinutes} minutes.`;

  return {
    subject: 'Your Barely Junk Verification Code',
    text: [
      greetingText,
      '',
      `Use this 6-digit verification code for ${actionText}:`,
      '',
      params.code,
      '',
      `This code expires in ${ttlMinutes} minutes. Do not share it with anyone.`,
      '',
      'If you did not request this code, you can safely ignore this email.',
      '',
      'Barely Junk — https://barelyjunk.tech',
      `Questions? Contact ${supportEmail}`,
    ].join('\n'),
    html: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Your Barely Junk Verification Code</title>
</head>
<body style="margin:0; padding:0; background-color:#FBF9F4; font-family:Arial, Helvetica, sans-serif; color:#1D3F1E;">
  <div style="display:none; max-height:0; overflow:hidden; opacity:0; color:transparent;">${escapeEmailHtml(preheader)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#FBF9F4; padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px; background-color:#FFFFFF; border:1px solid #EAE5D9; border-radius:16px;">
          <tr>
            <td style="padding:28px;">
              <p style="margin:0 0 6px; font-size:12px; font-weight:700; letter-spacing:0.08em; text-transform:uppercase; color:#3A6B35;">Barely Junk</p>
              <h1 style="margin:0 0 14px; font-size:20px; line-height:1.3; color:#1D3F1E;">Verification Code</h1>
              <p style="margin:0 0 12px; font-size:14px; line-height:1.5; color:#374151;">${greetingHtml}</p>
              <p style="margin:0 0 20px; font-size:14px; line-height:1.5; color:#374151;">Use the verification code below for ${escapeEmailHtml(actionText)}:</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="center" style="background-color:#F6F3EA; border:1px solid #EAE5D9; border-radius:12px; padding:16px; font-size:28px; font-weight:800; letter-spacing:8px; color:#1D3F1E;">
                    ${safeCode}
                  </td>
                </tr>
              </table>
              <p style="margin:18px 0 0; font-size:13px; line-height:1.5; color:#4B5563;">This code is valid for <strong>${ttlMinutes} minutes</strong>. Never share it with anyone.</p>
              <p style="margin:10px 0 0; font-size:12px; line-height:1.5; color:#6B7280;">If you did not request this code, you can safely ignore this email.</p>
              <hr style="border:0; border-top:1px solid #EAE5D9; margin:22px 0 16px;" />
              <p style="margin:0; font-size:12px; line-height:1.5; color:#6B7280;">
                Sent by <strong>Barely Junk</strong> (<a href="https://barelyjunk.tech" style="color:#3A6B35; text-decoration:none;">barelyjunk.tech</a>)<br />
                Need help? Reply to this email or contact <a href="mailto:${safeSupportEmail}" style="color:#3A6B35; text-decoration:none;">${safeSupportEmail}</a>.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`,
  };
}

export async function sendOtpEmail(params: {
  to: string;
  code: string;
  username?: string;
  purpose: 'signin' | 'signup';
}): Promise<{ deliveredVia: 'smtp' | 'dev-preview'; previewCode?: string }> {
  const { to, code, username, purpose } = params;

  if (isSmtpConfigured()) {
    const port = Number(process.env.SMTP_PORT || '587');
    const secure = process.env.SMTP_SECURE === 'true' || port === 465;

    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST!.trim(),
      port,
      secure,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
      dnsTimeout: 5_000,
      auth: {
        user: process.env.SMTP_USER!.trim(),
        pass: process.env.SMTP_PASS!.trim(),
      },
    });

    const from = resolveSmtpFromAddress();
    const replyTo = resolveSmtpReplyToAddress();
    const fromEmail = extractEmailAddress(from);
    const fromDomain = fromEmail.split('@')[1] || 'barelyjunk.tech';
    const content = buildOtpEmailContent({ code, username, purpose });

    await transporter.sendMail({
      from,
      to,
      replyTo,
      subject: content.subject,
      text: content.text,
      html: content.html,
      messageId: `<otp-${crypto.randomUUID()}@${fromDomain}>`,
      headers: {
        'Auto-Submitted': 'auto-generated',
        'X-Auto-Response-Suppress': 'All',
      },
    });

    return { deliveredVia: 'smtp' };
  }

  if (isProductionEnv()) {
    throw new Error('SMTP mail configuration is missing in production environment.');
  }

  return {
    deliveredVia: 'dev-preview',
    previewCode: code,
  };
}

export type CashfreeEnvironmentMode = 'production' | 'unconfigured';

export const CASHFREE_PRODUCTION_BASE_URL = 'https://api.cashfree.com/pg';
export const DEFAULT_CASHFREE_API_VERSION = '2025-01-01';

export function getCashfreeServerConfig(): {
  appId: string;
  secretKey: string;
  webhookSecret: string;
  apiVersion: string;
  baseUrl: string;
  liveConfigured: boolean;
  environment: CashfreeEnvironmentMode;
  sandboxRejected: boolean;
} {
  const appId = (process.env.CASHFREE_APP_ID ?? '').trim();
  const secretKey = (process.env.CASHFREE_SECRET_KEY ?? '').trim();
  const explicitWebhookSecret = (process.env.CASHFREE_WEBHOOK_SECRET ?? '').trim();
  const webhookSecret = explicitWebhookSecret || secretKey;
  const apiVersion =
    (process.env.CASHFREE_API_VERSION ?? '').trim() || DEFAULT_CASHFREE_API_VERSION;

  const rawEnvFlag = (process.env.CASHFREE_ENV ?? process.env.CASHFREE_MODE ?? 'production')
    .trim()
    .toLowerCase();
  const sandboxRejected =
    Boolean(rawEnvFlag) &&
    rawEnvFlag !== 'production' &&
    rawEnvFlag !== 'prod';

  const liveConfigured = Boolean(appId && secretKey) && !sandboxRejected;
  const environment: CashfreeEnvironmentMode = liveConfigured ? 'production' : 'unconfigured';

  return {
    appId,
    secretKey,
    webhookSecret,
    apiVersion,
    baseUrl: CASHFREE_PRODUCTION_BASE_URL,
    liveConfigured,
    environment,
    sandboxRejected,
  };
}

export function verifyCashfreeWebhookSignature(params: {
  rawBody: string | Buffer;
  timestamp: string;
  signature: string;
  secret: string;
}): boolean {
  const ts = params.timestamp.trim();
  const sig = params.signature.trim();
  const secret = params.secret.trim();
  if (!ts || !sig || !secret) return false;

  const bodyBuf = Buffer.isBuffer(params.rawBody)
    ? params.rawBody
    : Buffer.from(params.rawBody, 'utf8');
  const signedPayload = Buffer.concat([Buffer.from(ts, 'utf8'), bodyBuf]);
  const expected = crypto.createHmac('sha256', secret).update(signedPayload).digest('base64');

  const providedBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export class CashfreeApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'CashfreeApiError';
    this.status = status;
    this.code = code;
  }
}

export const DEFAULT_CASHFREE_TIMEOUT_MS = 15_000;

export async function cashfreeApiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
    idempotencyKey?: string;
    timeoutMs?: number;
  } = {}
): Promise<T> {
  const { appId, secretKey, apiVersion, baseUrl, liveConfigured, sandboxRejected } =
    getCashfreeServerConfig();

  if (sandboxRejected) {
    throw new CashfreeApiError(
      'Cashfree Sandbox mode is prohibited; only Production mode is permitted.',
      503,
      'CASHFREE_SANDBOX_PROHIBITED'
    );
  }
  if (!liveConfigured) {
    throw new CashfreeApiError(
      'Cashfree Production credentials are not configured.',
      503,
      'CASHFREE_NOT_CONFIGURED'
    );
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const controller = new AbortController();
  const timeoutMs = Math.max(1_000, options.timeoutMs ?? DEFAULT_CASHFREE_TIMEOUT_MS);
  const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

  let response: globalThis.Response;
  try {
    response = await fetch(`${baseUrl}${normalizedPath}`, {
      method: options.method ?? 'GET',
      signal: controller.signal,
      headers: {
        'x-client-id': appId,
        'x-client-secret': secretKey,
        'x-api-version': apiVersion,
        Accept: 'application/json',
        ...(options.idempotencyKey ? { 'x-idempotency-key': options.idempotencyKey } : {}),
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new CashfreeApiError(
        'Cashfree API request timed out.',
        504,
        'CASHFREE_TIMEOUT'
      );
    }
    throw new CashfreeApiError(
      err instanceof Error ? err.message : 'Unable to reach Cashfree API.',
      502,
      'CASHFREE_NETWORK_ERROR'
    );
  } finally {
    clearTimeout(timeoutHandle);
  }

  const data = (await response.json().catch(() => null)) as
    | { message?: string; code?: string; type?: string }
    | null;

  if (!response.ok) {
    throw new CashfreeApiError(
      data?.message || `Cashfree API error (${response.status})`,
      response.status,
      data?.code
    );
  }

  return data as T;
}

export interface CashfreeRefundStatusResponse {
  cf_refund_id?: string | number;
  refund_id?: string;
  order_id?: string;
  refund_amount?: number;
  refund_currency?: string;
  refund_status?: string;
  refund_note?: string;
  refund_arn?: string;
}

export async function fetchCashfreeRefundStatus(
  cashfreeOrderId: string,
  refundId: string
): Promise<CashfreeRefundStatusResponse> {
  return cashfreeApiRequest<CashfreeRefundStatusResponse>(
    `/orders/${encodeURIComponent(cashfreeOrderId)}/refunds/${encodeURIComponent(refundId)}`,
    { method: 'GET' }
  );
}
