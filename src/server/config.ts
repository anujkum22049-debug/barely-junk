import crypto from 'node:crypto';
import nodemailer from 'nodemailer';

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const MIN_SESSION_SECRET_LENGTH = 16;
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

export function getSessionCookieOptions(): {
  httpOnly: true;
  sameSite: 'lax' | 'none';
  secure: boolean;
  signed: true;
  path: '/';
} {
  const crossSite = process.env.CROSS_SITE_COOKIES === 'true';
  return {
    httpOnly: true,
    sameSite: crossSite ? 'none' : 'lax',
    secure: crossSite ? true : isProductionEnv(),
    signed: true,
    path: '/',
  };
}

export function isSmtpConfigured(): boolean {
  return Boolean(
    process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.trim()
  );
}

export function logStartupReadinessWarnings(): void {
  if (!isProductionEnv()) return;

  if (!process.env.ADMIN_EMAILS?.trim()) {
    console.warn(
      '[startup] ADMIN_EMAILS is not configured in production; Admin Panel access will remain forbidden for all accounts.'
    );
  }
  const hasFirebaseCreds = Boolean(
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ||
      (process.env.FIREBASE_CLIENT_EMAIL?.trim() && process.env.FIREBASE_PRIVATE_KEY?.trim()) ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()
  );
  if (!hasFirebaseCreds) {
    console.warn(
      '[startup] Firebase Admin service account credentials are not configured; ID token revocation checking is disabled.'
    );
  }
  if (!isSmtpConfigured()) {
    console.warn(
      '[startup] SMTP credentials are not configured in production; Email OTP and order emails will fail.'
    );
  }
  const rzp = getRazorpayServerConfig();
  if (!rzp.liveConfigured) {
    console.warn(
      '[startup] Razorpay live keys are not configured in production; online checkout will return 503.'
    );
  }
  if (!rzp.webhookSecret) {
    console.warn(
      '[startup] RAZORPAY_WEBHOOK_SECRET is not configured in production; webhook endpoint will return 503.'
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
}): { subject: string; text: string; html: string } {
  const cleanName = params.username ? sanitizeHeaderText(params.username) : '';
  const greetingText = cleanName ? `Hi ${cleanName},` : 'Hello,';
  const greetingHtml = cleanName ? `Hi ${escapeEmailHtml(cleanName)},` : 'Hello,';
  const actionText =
    params.purpose === 'signup'
      ? 'completing your Barely Junk account registration'
      : 'signing in to your Barely Junk account';
  const safeCode = escapeEmailHtml(params.code);

  return {
    subject: `Your Barely Junk Verification Code: ${sanitizeHeaderText(params.code)}`,
    text: `${greetingText}\n\nYour 6-digit verification code for ${actionText} is: ${params.code}\n\nThis code expires in 10 minutes. Never share this code with anyone.\n\n— Barely Junk`,
    html: `
      <div style="font-family: 'Plus Jakarta Sans', Arial, sans-serif; background:#FBF9F4; padding:24px; color:#1D3F1E;">
        <div style="max-width:480px; margin:0 auto; background:#FFFFFF; border:1px solid #EAE5D9; border-radius:16px; padding:28px;">
          <h2 style="margin:0 0 12px; color:#1D3F1E;">Barely Junk</h2>
          <p style="margin:0 0 16px; color:#374151; font-size:14px;">${greetingHtml}</p>
          <p style="margin:0 0 18px; color:#374151; font-size:14px;">Use this verification code for ${escapeEmailHtml(actionText)}:</p>
          <div style="background:#F6F3EA; border:1px solid #EAE5D9; border-radius:12px; padding:16px; text-align:center; font-size:28px; font-weight:800; letter-spacing:8px; color:#1D3F1E;">
            ${safeCode}
          </div>
          <p style="margin:18px 0 0; color:#6B7280; font-size:12px;">Valid for 10 minutes. If you did not request this code, you can ignore this email.</p>
        </div>
      </div>
    `,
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
      auth: {
        user: process.env.SMTP_USER!.trim(),
        pass: process.env.SMTP_PASS!.trim(),
      },
    });

    const content = buildOtpEmailContent({ code, username, purpose });

    await transporter.sendMail({
      from: process.env.SMTP_FROM?.trim() || 'Barely Junk <no-reply@barelyjunk.in>',
      to,
      subject: content.subject,
      text: content.text,
      html: content.html,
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

export function getRazorpayServerConfig(): {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  liveConfigured: boolean;
} {
  const keyId = (process.env.RAZORPAY_KEY_ID ?? '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET ?? '').trim();
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET ?? '').trim();

  return {
    keyId,
    keySecret,
    webhookSecret,
    liveConfigured: Boolean(keyId && keySecret),
  };
}

export function timingSafeHmacVerify(
  payload: string | Buffer,
  providedSignature: string,
  secret: string
): boolean {
  if (!providedSignature || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const providedBuf = Buffer.from(providedSignature.trim(), 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

export async function razorpayApiRequest<T>(
  path: string,
  options: { method?: 'GET' | 'POST'; body?: unknown } = {}
): Promise<T> {
  const { keyId, keySecret, liveConfigured } = getRazorpayServerConfig();
  if (!liveConfigured) {
    throw new Error('Razorpay server keys are not configured.');
  }

  const credentials = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  const response = await fetch(`https://api.razorpay.com/v1${path}`, {
    method: options.method ?? 'GET',
    headers: {
      Authorization: `Basic ${credentials}`,
      Accept: 'application/json',
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const data = (await response.json().catch(() => null)) as
    | { error?: { description?: string; code?: string } }
    | null;

  if (!response.ok) {
    throw new Error(
      data?.error?.description || `Razorpay API error (${response.status})`
    );
  }

  return data as T;
}
