import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { isDatabaseConfigured } from '../db/mongodb.ts';
import { recordApiRequestMetric } from './apiMetrics.ts';

const SENSITIVE_KEY_PATTERN =
  /password|passcode|secret|token|authorization|cookie|otp|codehash|apikey|api_key|privatekey|private_key|signature|smtp.*pass|session|mongodb_uri/i;
const SAFE_REQUEST_ID_PATTERN = /^[a-zA-Z0-9._-]{4,64}$/;

export interface RequestWithId extends Request {
  requestId?: string;
}

function sanitizeLogString(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/:\/\/([^:/@\s]+):([^@\s]+)@/g, '://$1:[REDACTED]@');
}

export function redactSensitiveObject(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeLogString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: sanitizeLogString(value.message),
    };
  }
  if (depth >= 6) {
    return '[TRUNCATED]';
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactSensitiveObject(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, rawVal] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = redactSensitiveObject(rawVal, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

function writeLogEntry(
  level: 'info' | 'warn' | 'error',
  event: string,
  fields?: Record<string, unknown>
): void {
  const safeFields =
    fields && Object.keys(fields).length > 0
      ? (redactSensitiveObject(fields) as Record<string, unknown>)
      : {};

  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...safeFields,
  });

  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export function logInfo(event: string, fields?: Record<string, unknown>): void {
  writeLogEntry('info', event, fields);
}

export function logWarn(event: string, fields?: Record<string, unknown>): void {
  writeLogEntry('warn', event, fields);
}

export function logError(
  event: string,
  error?: unknown,
  fields?: Record<string, unknown>
): void {
  writeLogEntry('error', event, {
    ...fields,
    ...(error !== undefined ? { error: redactSensitiveObject(error) } : {}),
  });
}

function hashLogIdentifier(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex').slice(0, 16);
}

export function logSecurityEvent(
  event: string,
  req?: Partial<Request>,
  details: Record<string, unknown> = {}
): void {
  const rawIp =
    (typeof req?.ip === 'string' && req.ip) ||
    (typeof req?.socket?.remoteAddress === 'string' && req.socket.remoteAddress) ||
    '';
  const rawUa =
    typeof req?.headers?.['user-agent'] === 'string'
      ? req.headers['user-agent'].slice(0, 120)
      : undefined;

  writeLogEntry('warn', event, {
    securityEvent: true,
    ...(req && typeof req.headers === 'object'
      ? { requestId: resolveRequestId(req as Request) }
      : {}),
    ...(req?.method ? { method: req.method } : {}),
    ...(req?.path ? { path: req.path } : {}),
    ...(rawIp ? { ipHash: hashLogIdentifier(rawIp) } : {}),
    ...(rawUa ? { userAgent: rawUa } : {}),
    ...details,
  });
}

export function resolveRequestId(req: Request): string {
  const existing = (req as RequestWithId).requestId;
  if (existing) return existing;

  const incoming = req.headers['x-request-id'];
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
  if (typeof candidate === 'string' && SAFE_REQUEST_ID_PATTERN.test(candidate.trim())) {
    return candidate.trim();
  }
  return crypto.randomUUID();
}

export function requestLoggingMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const requestId = resolveRequestId(req);
  (req as RequestWithId).requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  const startedAt = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs =
      Math.round((Number(process.hrtime.bigint() - startedAt) / 1_000_000) * 100) / 100;
    const rawFullUrl = req.originalUrl || `${req.baseUrl || ''}${req.path || ''}` || '/';
    const fullPath = rawFullUrl.split('?')[0].split('#')[0] || '/';
    recordApiRequestMetric({
      method: req.method,
      path: fullPath,
      statusCode: res.statusCode,
      durationMs,
    });
    // Skip noisy health checks and routine 2xx/3xx static/Vite dev module requests
    if (res.statusCode < 400) {
      if (fullPath === '/healthz') {
        return;
      }
      if (
        fullPath.startsWith('/src/') ||
        fullPath.startsWith('/@') ||
        fullPath.startsWith('/node_modules/') ||
        fullPath.startsWith('/assets/')
      ) {
        return;
      }
    }
    const isUnconfiguredHealthProbe =
      req.path === '/api/health' && res.statusCode === 503 && !isDatabaseConfigured();
    const level = isUnconfiguredHealthProbe
      ? 'warn'
      : res.statusCode >= 500
        ? 'error'
        : res.statusCode >= 400
          ? 'warn'
          : 'info';
    writeLogEntry(level, 'http.request.completed', {
      requestId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs,
      ip: req.ip,
    });
  });

  next();
}
