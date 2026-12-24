import dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import {
  SEO_STATIC_PRODUCTS,
  toStaticSeoProducts,
} from '../shared/seoCatalog.ts';
import {
  checkDatabaseHealth,
  closeDatabasePool,
  DatabaseNotConfiguredError,
  getCols,
  isDatabaseConfigured,
  MongoTransactionRequiredError,
} from './src/db/mongodb.ts';
import { seedDatabaseIfEmpty } from './src/db/seed.ts';
import {
  assertProductionTransportConfig,
  getPositiveIntEnv,
  getSessionSecret,
  isLegacyAdminPath,
  isOriginAllowed,
  isProductionEnv,
  isSecretAdminPath,
  isSmtpConfigured,
  logStartupReadinessWarnings,
  resolveTrustProxySetting,
} from './src/services/config.ts';
import {
  createDbRateLimitMiddleware,
  OperationLockUnavailableError,
} from './src/services/dbRateLimitAndLocks.ts';
import {
  buildLlmsFullTxt,
  buildLlmsTxt,
} from './src/services/llmsContent.ts';
import {
  logError,
  logInfo,
  logSecurityEvent,
  logWarn,
  requestLoggingMiddleware,
  type RequestWithId,
} from './src/services/logger.ts';
import { getMaintenanceScheduler } from './src/services/maintenance.ts';
import {
  runDueDispatchEmailSweepNow,
  waitForActiveDispatchEmailSweep,
} from './src/services/emailNotifications.ts';
import {
  hasSessionCookieAttempt,
  resolveAuthenticatedAdminFromRequest,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  injectSeoIntoHtml,
  resolvePublicOrigin,
  resolveServerRouteSeo,
} from './src/services/seoHtml.ts';
import { serializeProduct } from './src/services/serializers.ts';
import {
  DEFAULT_STORE_SETTINGS,
  getActiveStoreSettings,
} from './src/services/storeSettings.ts';
import adminRoutes from './src/routes/adminRoutes.ts';
import authRoutes from './src/routes/authRoutes.ts';
import orderRoutes, {
  cashfreeWebhookHandler,
  runOnlineCheckoutExpirySweepNow,
  waitForActiveOnlineCheckoutExpirySweep,
} from './src/routes/orderRoutes.ts';
import reviewRoutes from './src/routes/reviewRoutes.ts';
import storeRoutes from './src/routes/storeRoutes.ts';

const CANDIDATE_WORKSPACE_ROOTS = [
  process.cwd(),
  path.resolve(import.meta.dirname, '..'),
  path.resolve(import.meta.dirname, '..', '..'),
];
const WORKSPACE_ROOT =
  CANDIDATE_WORKSPACE_ROOTS.find(
    (dir) =>
      existsSync(path.join(dir, 'frontend', 'index.html')) ||
      existsSync(path.join(dir, 'frontend', 'dist', 'index.html'))
  ) || path.resolve(import.meta.dirname, '..');

// Load env from current directory first, then fill any missing keys from workspace root .env
dotenv.config();
dotenv.config({ path: path.join(WORKSPACE_ROOT, '.env') });

const FRONTEND_DIR = path.join(WORKSPACE_ROOT, 'frontend');
const FRONTEND_DIST_DIR = path.join(FRONTEND_DIR, 'dist');

function hasDangerousPrototypeKeys(value: unknown, depth = 0): boolean {
  if (depth > 20 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasDangerousPrototypeKeys(item, depth + 1));
  }
  if (
    Object.prototype.hasOwnProperty.call(value, '__proto__') ||
    Object.prototype.hasOwnProperty.call(value, 'constructor') ||
    Object.prototype.hasOwnProperty.call(value, 'prototype')
  ) {
    return true;
  }
  for (const key of Object.keys(value)) {
    if (hasDangerousPrototypeKeys((value as Record<string, unknown>)[key], depth + 1)) {
      return true;
    }
  }
  return false;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const STATIC_ASSET_EXTENSION_RE =
  /\.(?:js|mjs|cjs|ts|tsx|jsx|mts|cts|css|map|png|jpe?g|webp|gif|svg|ico|json|webmanifest|txt|xml|woff2?|ttf|eot|env|pem|key|log|bak|sql|lock|ya?ml|toml|sh)$/i;

const BLOCKED_OR_STATIC_PREFIXES = [
  '/assets/',
  '/src/',
  '/@vite/',
  '/@fs/',
  '/@id/',
  '/node_modules/',
  '/.git/',
  '/.env',
];

const BLOCKED_EXACT_PATHS = new Set([
  '/assets',
  '/src',
  '/@vite',
  '/@vite/client',
  '/@react-refresh',
  '/.git',
]);

export function isBlockedOrStaticAssetPath(pathname: string): boolean {
  const normalized = pathname.trim().toLowerCase();
  if (!normalized) return false;
  if (STATIC_ASSET_EXTENSION_RE.test(normalized)) return true;
  if (BLOCKED_EXACT_PATHS.has(normalized)) return true;
  return BLOCKED_OR_STATIC_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

async function readHtmlTemplate(preferDist: boolean): Promise<string> {
  if (preferDist) {
    const distTemplate = path.join(FRONTEND_DIST_DIR, 'index.html');
    try {
      return await fs.readFile(distTemplate, 'utf-8');
    } catch (err) {
      // Never serve raw /src/main.tsx dev HTML in live production runtime
      if (process.env.NODE_ENV === 'production' && process.env.NODE_TEST_CONTEXT === undefined) {
        throw err;
      }
      // In unit tests when dist/ has not been compiled yet, allow fallback to source template
    }
  }
  const sourceTemplate = path.join(FRONTEND_DIR, 'index.html');
  return fs.readFile(sourceTemplate, 'utf-8');
}

const NEUTRAL_NOT_FOUND_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>Page Not Found | Barely Junk</title>
    <style>
      body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F5F8EF;color:#1D3F1E;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px;box-sizing:border-box}
      main{max-width:440px;width:100%;background:#fff;border:1px solid #EAE5D9;border-radius:18px;padding:36px 28px;text-align:center;box-shadow:0 8px 24px -16px rgba(29,63,30,.2)}
      .code{font-size:42px;font-weight:800;margin:0 0 8px;letter-spacing:-.02em}
      h1{font-size:22px;font-weight:700;margin:0 0 10px}
      p{font-size:14px;color:#525252;line-height:1.5;margin:0 0 22px}
      a{display:inline-block;padding:12px 22px;border-radius:12px;background:#1D3F1E;color:#fff;text-decoration:none;font-size:14px;font-weight:600}
      a:hover{background:#3a6b35}
    </style>
  </head>
  <body>
    <main>
      <p class="code">404</p>
      <h1>Page Not Found</h1>
      <p>The page you are looking for does not exist or may have been moved.</p>
      <a href="/">Return to Storefront</a>
    </main>
  </body>
</html>`;

function sendNeutralNotFound(req: Request, res: Response): void {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const accept = String(req.headers.accept || '');
  if (accept.includes('text/html')) {
    res.status(404).setHeader('Content-Type', 'text/html; charset=utf-8').send(NEUTRAL_NOT_FOUND_HTML);
    return;
  }
  res.status(404).json({ code: 'NOT_FOUND', message: 'Not found.' });
}

/**
 * Blocks legacy /admin probes and hides the secret admin panel URL behind a real
 * server-side session + ADMIN_EMAILS check, returning HTTP 404 for everyone else.
 */
async function enforceAdminPageGate(req: Request, res: Response): Promise<boolean> {
  if (isLegacyAdminPath(req.path)) {
    logSecurityEvent('security.admin_path_probe', req, { path: req.path });
    sendNeutralNotFound(req, res);
    return false;
  }

  if (isSecretAdminPath(req.path)) {
    const isAdmin = await resolveAuthenticatedAdminFromRequest(req as AuthRequest, res);
    if (!isAdmin) {
      logSecurityEvent('security.secret_admin_path_denied', req, { path: '[redacted]' });
      sendNeutralNotFound(req, res);
      return false;
    }
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }

  return true;
}

async function sendSeoHtmlResponse(
  req: Request,
  res: Response,
  rawHtml: string
): Promise<void> {
  const resolved = await resolveServerRouteSeo(req);
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  if (resolved.descriptor.robots === 'noindex, nofollow' || isSecretAdminPath(req.path)) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }
  const html = injectSeoIntoHtml(rawHtml, resolved);
  res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(html);
}

const MONGO_ERROR_NAMES = new Set([
  'MongoServerError',
  'MongoNetworkError',
  'MongoServerSelectionError',
  'MongoAPIError',
  'MongoTopologyClosedError',
]);

export function globalErrorHandler(
  err: Error & { type?: string; status?: number; code?: unknown },
  req: Request,
  res: Response,
  _next: NextFunction
) {
  if (res.headersSent) return;
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({
      code: 'INVALID_JSON',
      message: 'Malformed JSON request body.',
    });
    return;
  }
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    res.status(413).json({
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request payload exceeds maximum allowed size.',
    });
    return;
  }
  logError('http.unhandled_error', err, {
    requestId: (req as RequestWithId).requestId,
    method: req.method,
    path: req.path,
  });
  if (
    err instanceof DatabaseNotConfiguredError ||
    err instanceof OperationLockUnavailableError ||
    err instanceof MongoTransactionRequiredError
  ) {
    res.status(503).json({
      code: err.code,
      message: err.message,
    });
    return;
  }
  const errCode = err?.code;
  if (
    MONGO_ERROR_NAMES.has(err?.name || '') ||
    (typeof errCode === 'string' &&
      ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET'].includes(errCode))
  ) {
    res.status(500).json({
      code: 'DATABASE_UNAVAILABLE',
      message:
        'Unable to connect to MongoDB Atlas database. Please verify MONGODB_URI and cluster network access.',
    });
    return;
  }
  res.status(500).json({
    code: 'INTERNAL_ERROR',
    message: 'An unexpected server error occurred. Please try again.',
  });
}

export interface CreateAppOptions {
  enableStaticHtmlFallback?: boolean;
  skipErrorHandler?: boolean;
}

export function createApp(options: CreateAppOptions = {}) {
  const secret = getSessionSecret();
  const isProdRuntime = process.env.NODE_ENV === 'production';
  const appUrlLower = (process.env.APP_URL ?? '').trim().toLowerCase();
  const isExplicitPlainHttp = appUrlLower.startsWith('http://');
  const shouldServeFrontend =
    options.enableStaticHtmlFallback ?? process.env.SERVE_FRONTEND !== 'false';
  const app = express();

  app.set('trust proxy', resolveTrustProxySetting());

  app.use(requestLoggingMiddleware);

  // Security headers with explicit CSP compatible with Cashfree Production checkout & Firebase Google popup auth
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: [
            "'self'",
            "'unsafe-inline'",
            'https://sdk.cashfree.com',
            'https://*.cashfree.com',
            'https://apis.google.com',
            'https://www.gstatic.com',
          ],
          styleSrc: [
            "'self'",
            "'unsafe-inline'",
            'https://fonts.googleapis.com',
          ],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
          connectSrc: [
            "'self'",
            'https://api.cashfree.com',
            'https://sdk.cashfree.com',
            'https://payments.cashfree.com',
            'https://*.cashfree.com',
            'https://*.googleapis.com',
            'https://*.firebaseapp.com',
            'https://identitytoolkit.googleapis.com',
            'https://securetoken.googleapis.com',
            'https://accounts.google.com',
          ],
          frameSrc: [
            "'self'",
            'https://sdk.cashfree.com',
            'https://payments.cashfree.com',
            'https://api.cashfree.com',
            'https://*.cashfree.com',
            'https://*.firebaseapp.com',
            'https://accounts.google.com',
          ],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: [
            "'self'",
            'https://payments.cashfree.com',
            'https://api.cashfree.com',
            'https://*.cashfree.com',
          ],
          frameAncestors: isProdRuntime
            ? ["'self'"]
            : ["'self'", 'https://aistudio.google.com', 'https://*.googleusercontent.com'],
          ...(isExplicitPlainHttp ? { upgradeInsecureRequests: null } : {}),
        },
      },
      frameguard: isProdRuntime ? { action: 'sameorigin' } : false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: isExplicitPlainHttp
        ? false
        : { policy: 'same-origin-allow-popups' },
      originAgentCluster: !isExplicitPlainHttp,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      strictTransportSecurity:
        isProdRuntime && !isExplicitPlainHttp
          ? { maxAge: 31536000, includeSubDomains: true }
          : false,
    })
  );

  app.use((_req, res, next) => {
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(self), payment=(self)'
    );
    next();
  });

  // Canonical host redirect in production (e.g. www.barelyjunk.tech -> https://barelyjunk.tech)
  if (isProdRuntime && appUrlLower.startsWith('https://')) {
    try {
      const canonicalUrl = new URL((process.env.APP_URL ?? '').trim());
      const canonicalHost = canonicalUrl.hostname.toLowerCase();
      if (!canonicalHost.startsWith('www.')) {
        const wwwHost = `www.${canonicalHost}`;
        app.use((req, res, next) => {
          if (
            req.path === '/healthz' ||
            req.path === '/api/health' ||
            req.path === '/api/status' ||
            req.path === '/api/webhooks/cashfree' ||
            req.path === '/google77045d154f5d4dbd.html'
          ) {
            next();
            return;
          }
          const incomingHost = String(req.get('host') || '')
            .split(':')[0]
            .trim()
            .toLowerCase();
          if (incomingHost === wwwHost) {
            res.redirect(301, `${canonicalUrl.origin}${req.originalUrl}`);
            return;
          }
          next();
        });
      }
    } catch {
      // Ignore malformed APP_URL
    }
  }

  const webhookLimiter = createDbRateLimitMiddleware({
    prefix: 'cashfree_webhook',
    windowMs: 60 * 1000,
    max: 120,
    code: 'RATE_LIMITED',
    message: 'Too many webhook requests.',
  });

  // CRITICAL: Mount Cashfree webhook BEFORE express.json() so HMAC verifies raw request bytes
  app.post(
    '/api/webhooks/cashfree',
    webhookLimiter,
    express.raw({ type: 'application/json', limit: '512kb' }),
    cashfreeWebhookHandler
  );

  // DB-independent liveness check for AWS ALB / Nginx / EC2 health checks
  app.get('/healthz', (_req, res) => {
    res.status(200).json({
      ok: true,
      service: 'barely-junk',
      uptimeSeconds: Math.round(process.uptime()),
      databaseConfigured: isDatabaseConfigured(),
    });
  });

  // Dynamic Search Engine & AI Discovery Endpoints (override static fallback with live domain & DB products)
  app.get('/robots.txt', (req, res) => {
    const baseUrl = resolvePublicOrigin(req);
    const lines = [
      'User-agent: *',
      'Allow: /',
      'Allow: /shop',
      'Allow: /product/',
      'Allow: /support',
      'Allow: /llms.txt',
      'Allow: /llms-full.txt',
      'Disallow: /cart',
      'Disallow: /auth',
      'Disallow: /checkout',
      'Disallow: /order-success',
      'Disallow: /orders',
      'Disallow: /reorder',
      'Disallow: /addresses',
      'Disallow: /reviews',
      'Disallow: /account',
      'Disallow: /api/',
      '',
      'User-agent: Googlebot',
      'Allow: /',
      '',
      'User-agent: Bingbot',
      'Allow: /',
      '',
      'User-agent: OAI-SearchBot',
      'Allow: /',
      '',
      'User-agent: GPTBot',
      'Allow: /',
      '',
      'User-agent: Google-Extended',
      'Allow: /',
      '',
      'User-agent: ClaudeBot',
      'Allow: /',
      '',
      'User-agent: PerplexityBot',
      'Allow: /',
      '',
      `Sitemap: ${baseUrl}/sitemap.xml`,
    ];
    res.type('text/plain; charset=utf-8').send(`${lines.join('\n')}\n`);
  });

  app.get('/sitemap.xml', async (req, res) => {
    const baseUrl = resolvePublicOrigin(req);
    const entries = new Map<string, { loc: string; changefreq: string; priority: string; lastmod?: string }>();
    const addEntry = (routePath: string, changefreq: string, priority: string, lastmod?: string) => {
      const loc = `${baseUrl}${routePath}`;
      if (!entries.has(loc)) {
        entries.set(loc, { loc, changefreq, priority, lastmod });
      }
    };

    addEntry('/', 'weekly', '1.0');
    addEntry('/shop', 'daily', '0.9');
    addEntry('/support', 'monthly', '0.6');
    addEntry('/privacy-policy', 'monthly', '0.5');
    addEntry('/terms', 'monthly', '0.5');
    addEntry('/refund-policy', 'monthly', '0.5');
    addEntry('/shipping-policy', 'monthly', '0.5');

    for (const coreCategory of ['Makhana', 'Chips', 'Nuts', 'Popcorns', 'Cookies', 'Namkeen']) {
      addEntry(`/shop?category=${encodeURIComponent(coreCategory)}`, 'weekly', '0.8');
    }

    let catalogItems: Array<{ slug: string; category: string; updatedAt?: string }> =
      SEO_STATIC_PRODUCTS.map((p) => ({ slug: p.slug, category: p.category }));

    if (isDatabaseConfigured()) {
      try {
        const cols = await getCols();
        const dbProducts = await cols.products
          .find(
            { isActive: true },
            { projection: { _id: 0, slug: 1, category: 1, updatedAt: 1 } }
          )
          .toArray();
        if (dbProducts.length > 0) {
          catalogItems = dbProducts;
        }
      } catch (err) {
        logWarn('sitemap.catalog_fallback', {
          message: err instanceof Error ? err.message : 'Unable to query catalog for sitemap',
        });
      }
    }

    for (const item of catalogItems) {
      if (item.category) {
        addEntry(`/shop?category=${encodeURIComponent(item.category)}`, 'weekly', '0.75');
      }
      if (item.slug) {
        const lastmodDate = item.updatedAt ? item.updatedAt.slice(0, 10) : undefined;
        addEntry(
          `/product/${encodeURIComponent(item.slug)}`,
          'weekly',
          '0.8',
          lastmodDate
        );
      }
    }

    const urlBlocks = Array.from(entries.values())
      .map((entry) => {
        const lastmodTag = entry.lastmod ? `\n    <lastmod>${escapeXml(entry.lastmod)}</lastmod>` : '';
        return `  <url>\n    <loc>${escapeXml(entry.loc)}</loc>${lastmodTag}\n    <changefreq>${entry.changefreq}</changefreq>\n    <priority>${entry.priority}</priority>\n  </url>`;
      })
      .join('\n');

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urlBlocks}\n</urlset>\n`;
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.send(xml);
  });

  const loadLiveLlmsData = async () => {
    let settings = DEFAULT_STORE_SETTINGS;
    let products = toStaticSeoProducts();

    if (isDatabaseConfigured()) {
      try {
        const [settingsRecord, cols] = await Promise.all([
          getActiveStoreSettings(),
          getCols(),
        ]);
        settings = settingsRecord.settings;
        const dbRows = await cols.products
          .find({ isActive: true }, { projection: { _id: 0 } })
          .toArray();
        if (dbRows.length > 0) {
          const allVariants = await cols.productVariants
            .find({}, { projection: { _id: 0 } })
            .toArray();
          const variantsByProduct = new Map<string, typeof allVariants>();
          for (const v of allVariants) {
            const list = variantsByProduct.get(v.productId) ?? [];
            list.push(v);
            variantsByProduct.set(v.productId, list);
          }
          products = dbRows.map((row) =>
            serializeProduct(row, variantsByProduct.get(row.id) ?? [])
          );
        }
      } catch (err) {
        logWarn('llms.catalog_fallback', {
          message: err instanceof Error ? err.message : 'Unable to query catalog for llms.txt',
        });
      }
    }

    return { settings, products };
  };

  app.get('/llms.txt', async (req, res) => {
    const baseUrl = resolvePublicOrigin(req);
    const { settings, products } = await loadLiveLlmsData();
    const markdown = buildLlmsTxt({ baseUrl, settings, products });
    res.type('text/plain; charset=utf-8').send(markdown);
  });

  app.get('/llms-full.txt', async (req, res) => {
    const baseUrl = resolvePublicOrigin(req);
    const { settings, products } = await loadLiveLlmsData();
    const markdown = buildLlmsFullTxt({ baseUrl, settings, products });
    res.type('text/plain; charset=utf-8').send(markdown);
  });

  // Optional Bing / IndexNow key verification endpoint (/<INDEXNOW_KEY>.txt)
  app.get(/^\/([a-zA-Z0-9-]{8,128})\.txt$/, (req, res, next) => {
    const indexNowKey = (process.env.INDEXNOW_KEY || '').trim();
    if (indexNowKey && req.params[0] === indexNowKey) {
      res.type('text/plain; charset=utf-8').send(indexNowKey);
      return;
    }
    next();
  });

  // Google Search Console HTML file verification (must return exact file content with 200 OK, never SPA HTML)
  app.get('/google77045d154f5d4dbd.html', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res
      .status(200)
      .type('text/html; charset=utf-8')
      .send('google-site-verification: google77045d154f5d4dbd.html');
  });

  // Strict origin/CORS enforcement and noindex/no-store headers for browser/crawler API calls
  app.use('/api', (req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Cache-Control', 'no-store');
    const origin = req.headers.origin;
    if (origin) {
      if (!isOriginAllowed(origin, req.headers.host)) {
        logSecurityEvent('security.cors_origin_forbidden', req, { origin });
        res.status(403).json({
          code: 'CORS_ORIGIN_FORBIDDEN',
          message: 'Origin is not permitted to access this API.',
        });
        return;
      }
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader(
        'Access-Control-Allow-Methods',
        'GET,POST,PUT,PATCH,DELETE,OPTIONS'
      );
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Requested-With'
      );
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser(secret));

  // Prototype pollution guard & HTTP Parameter Pollution (HPP) normalization
  app.use('/api', (req, res, next) => {
    if (
      hasDangerousPrototypeKeys(req.body) ||
      hasDangerousPrototypeKeys(req.query)
    ) {
      logSecurityEvent('security.prototype_pollution_blocked', req);
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: 'Invalid request payload keys.',
      });
      return;
    }
    if (req.query && typeof req.query === 'object') {
      for (const [key, val] of Object.entries(req.query)) {
        if (Array.isArray(val) && val.length > 0) {
          (req.query as Record<string, unknown>)[key] = val[val.length - 1];
        }
      }
    }
    next();
  });

  // Defense-in-depth CSRF verification on state-changing API routes
  app.use('/api', (req, res, next) => {
    if (
      req.method === 'GET' ||
      req.method === 'HEAD' ||
      req.method === 'OPTIONS' ||
      req.path === '/webhooks/cashfree'
    ) {
      next();
      return;
    }

    const origin = req.headers.origin;
    if (origin && !isOriginAllowed(origin, req.headers.host)) {
      logSecurityEvent('security.csrf_blocked', req, { reason: 'disallowed_origin' });
      res.status(403).json({
        code: 'CSRF_ORIGIN_FORBIDDEN',
        message: 'Origin is not permitted for state-changing requests.',
      });
      return;
    }

    if (!origin && typeof req.headers.referer === 'string' && req.headers.referer.trim()) {
      let refererOrigin: string | undefined;
      try {
        refererOrigin = new URL(req.headers.referer).origin;
      } catch {
        refererOrigin = 'invalid://origin';
      }
      if (!isOriginAllowed(refererOrigin, req.headers.host)) {
        logSecurityEvent('security.csrf_blocked', req, { reason: 'disallowed_referer' });
        res.status(403).json({
          code: 'CSRF_ORIGIN_FORBIDDEN',
          message: 'Referer origin is not permitted for state-changing requests.',
        });
        return;
      }
    }

    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (
      secFetchSite === 'cross-site' &&
      !(origin && isOriginAllowed(origin, req.headers.host))
    ) {
      logSecurityEvent('security.csrf_blocked', req, { reason: 'cross_site_fetch' });
      res.status(403).json({
        code: 'CSRF_CROSS_SITE_FORBIDDEN',
        message: 'Cross-site state-changing requests are forbidden.',
      });
      return;
    }

    if (hasSessionCookieAttempt(req)) {
      const requestedWith = String(req.headers['x-requested-with'] || '').trim();
      if (!requestedWith) {
        logSecurityEvent('security.csrf_blocked', req, {
          reason: 'missing_x_requested_with',
        });
        res.status(403).json({
          code: 'CSRF_HEADER_REQUIRED',
          message: 'Missing required CSRF protection header.',
        });
        return;
      }
    }

    next();
  });

  const apiLimiter = createDbRateLimitMiddleware({
    prefix: 'api_global',
    windowMs: 60 * 1000,
    max: getPositiveIntEnv('API_RATE_LIMIT_MAX', 100, 20, 1000),
    code: 'RATE_LIMITED',
    message: 'Too many requests. Please slow down and retry shortly.',
    skip: (req) =>
      req.path === '/health' || req.path === '/healthz' || req.path === '/status',
  });

  app.use('/api', apiLimiter);

  app.get('/api/status', (_req, res) => {
    const databaseConfigured = isDatabaseConfigured();
    const smtpConfigured = isSmtpConfigured();
    const emailOtpReady = databaseConfigured && (!isProductionEnv() || smtpConfigured);
    res.status(200).json({
      ok: true,
      service: 'barely-junk-api',
      database: 'mongodb',
      databaseConfigured,
      smtpConfigured,
      emailOtpReady,
    });
  });

  app.get('/api/health', async (_req, res) => {
    try {
      const dbHealth = await checkDatabaseHealth();
      res.status(dbHealth.connected ? 200 : 503).json({
        ok: dbHealth.connected,
        service: 'barely-junk-api',
        database: dbHealth.dialect,
        databaseConnected: dbHealth.connected,
        ...(!isProductionEnv() && dbHealth.serverVersion
          ? { serverVersion: dbHealth.serverVersion }
          : {}),
      });
    } catch {
      res.status(503).json({
        ok: false,
        service: 'barely-junk-api',
        database: 'mongodb',
        databaseConnected: false,
      });
    }
  });

  // Require MONGODB_URI for data-backed API endpoints
  app.use('/api', (req, res, next) => {
    if (
      req.path === '/health' ||
      req.path === '/status' ||
      req.path === '/geocode/reverse' ||
      req.path === '/store/visit'
    ) {
      next();
      return;
    }
    if (!isDatabaseConfigured()) {
      res.status(503).json({
        code: 'DATABASE_NOT_CONFIGURED',
        message: 'MongoDB Atlas MONGODB_URI is not configured on the server.',
      });
      return;
    }
    next();
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/reviews', reviewRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api', storeRoutes);
  app.use('/api', orderRoutes);

  // 404 for unmatched API endpoints
  app.use('/api', (_req, res) => {
    res.status(404).json({ code: 'NOT_FOUND', message: 'API endpoint not found.' });
  });

  if (shouldServeFrontend) {
    const isProd = process.env.NODE_ENV === 'production';
    if (isProd) {
      const assetsPrefix = `${path.sep}assets${path.sep}`;
      app.use(
        express.static(FRONTEND_DIST_DIR, {
          index: false,
          maxAge: '1h',
          setHeaders: (res, filePath) => {
            const fileName = path.basename(filePath);
            if (
              fileName === 'sw.js' ||
              fileName === 'version.json' ||
              fileName === 'manifest.webmanifest' ||
              fileName === 'offline.html' ||
              fileName === 'index.html' ||
              /^workbox-.+\.js$/.test(fileName)
            ) {
              res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
              res.setHeader('Pragma', 'no-cache');
              res.setHeader('Expires', '0');
            } else if (filePath.includes(assetsPrefix)) {
              res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            }
          },
        })
      );
    }

    app.get('*', async (req, res, next) => {
      if (isBlockedOrStaticAssetPath(req.path)) {
        res.setHeader('Cache-Control', 'no-store');
        res.status(404).end();
        return;
      }
      try {
        const allowed = await enforceAdminPageGate(req, res);
        if (!allowed) return;
        const rawHtml = await readHtmlTemplate(isProd);
        await sendSeoHtmlResponse(req, res, rawHtml);
      } catch (err) {
        next(err);
      }
    });
  } else if (!options.skipErrorHandler) {
    app.use(async (req, res) => {
      const allowed = await enforceAdminPageGate(req, res);
      if (!allowed) return;
      res.status(404).json({
        code: 'NOT_FOUND',
        message: 'Route not found on API server.',
      });
    });
  }

  // Global sanitized JSON error handler (never expose DB details or internal stack traces)
  if (!options.skipErrorHandler) {
    app.use(globalErrorHandler);
  }

  return app;
}

export async function startServer() {
  // Fail fast in production if SESSION_SECRET is missing/insecure or APP_URL accidentally uses plain http://
  getSessionSecret();
  assertProductionTransportConfig();
  logStartupReadinessWarnings();

  const dbConfigured = isDatabaseConfigured();
  if (dbConfigured) {
    try {
      await seedDatabaseIfEmpty();
    } catch (err) {
      logError('db.startup_seed_failed', err, {
        message:
          'Unable to reach MongoDB Atlas during startup seeding. Check MONGODB_URI password and Atlas Network Access IP allowlist.',
      });
    }
  } else {
    logWarn('db.not_configured', {
      message:
        'MONGODB_URI is not configured yet (or still contains a <db_password> placeholder). MongoDB Atlas index setup and API data routes await a valid MONGODB_URI.',
    });
  }

  const isProd = process.env.NODE_ENV === 'production';
  if (
    isProd &&
    process.env.SERVE_FRONTEND !== 'false' &&
    !existsSync(path.join(FRONTEND_DIST_DIR, 'index.html'))
  ) {
    logWarn('frontend.dist_missing_in_production', {
      message:
        'frontend/dist/index.html is missing while NODE_ENV=production. Run npm run build before starting the server.',
    });
  }

  const port = Number(process.env.PORT || '3000');

  const app = createApp(
    isProd
      ? undefined
      : { enableStaticHtmlFallback: false, skipErrorHandler: true }
  );

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      configFile: path.join(FRONTEND_DIR, 'vite.config.ts'),
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    app.get('*', async (req, res, next) => {
      if (isBlockedOrStaticAssetPath(req.path)) {
        res.setHeader('Cache-Control', 'no-store');
        res.status(404).end();
        return;
      }
      try {
        const allowed = await enforceAdminPageGate(req, res);
        if (!allowed) return;
        const rawHtml = await readHtmlTemplate(false);
        const transformedHtml = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        await sendSeoHtmlResponse(req, res, transformedHtml);
      } catch (err) {
        next(err);
      }
    });

    app.use(globalErrorHandler);
  }

  let expiryTimer: ReturnType<typeof setInterval> | null = null;
  let dispatchEmailTimer: ReturnType<typeof setInterval> | null = null;
  const maintenanceScheduler = getMaintenanceScheduler();
  if (dbConfigured) {
    void runOnlineCheckoutExpirySweepNow().catch((err) => {
      logWarn('expiry_sweep.startup_failed', {
        message: err instanceof Error ? err.message : 'Sweep warning',
      });
    });
    expiryTimer = setInterval(() => {
      void runOnlineCheckoutExpirySweepNow().catch((err) => {
        logWarn('expiry_sweep.scheduled_failed', {
          message: err instanceof Error ? err.message : 'Sweep warning',
        });
      });
    }, 2 * 60 * 1000);
    expiryTimer.unref();

    void runDueDispatchEmailSweepNow().catch((err) => {
      logWarn('dispatch_email_sweep.startup_failed', {
        message: err instanceof Error ? err.message : 'Dispatch email sweep warning',
      });
    });
    dispatchEmailTimer = setInterval(() => {
      void runDueDispatchEmailSweepNow().catch((err) => {
        logWarn('dispatch_email_sweep.scheduled_failed', {
          message: err instanceof Error ? err.message : 'Dispatch email sweep warning',
        });
      });
    }, 60 * 1000);
    dispatchEmailTimer.unref();

    maintenanceScheduler.start();
  }

  const server = app.listen(port, '0.0.0.0', () => {
    logInfo('server.started', {
      port,
      nodeEnv: process.env.NODE_ENV || 'development',
      dbConfigured,
      serveFrontend: isProd ? process.env.SERVE_FRONTEND !== 'false' : true,
    });
    // Notify PM2 (wait_ready: true) only after port 3000 is bound and ready to accept traffic
    if (typeof process.send === 'function') {
      process.send('ready');
    }
  });
  // Keep Node idle timeouts strictly above Nginx upstream keepalive_timeout (60s)
  // so Nginx closes pooled sockets first instead of hitting closed connections (502).
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  const shutdown = () => {
    if (expiryTimer) {
      clearInterval(expiryTimer);
      expiryTimer = null;
    }
    if (dispatchEmailTimer) {
      clearInterval(dispatchEmailTimer);
      dispatchEmailTimer = null;
    }
    const forceTimer = setTimeout(() => {
      process.exit(0);
    }, 10000);
    forceTimer.unref();

    server.close(() => {
      void Promise.allSettled([
        waitForActiveOnlineCheckoutExpirySweep(4500),
        waitForActiveDispatchEmailSweep(4500),
        maintenanceScheduler.stop(4500),
      ])
        .then(() => closeDatabasePool())
        .finally(() => process.exit(0));
    });
    // Release idle Nginx keepalive connections immediately so graceful reload finishes promptly
    server.closeIdleConnections?.();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (
  process.env.BARELY_JUNK_NO_AUTOSTART !== '1' &&
  process.env.NODE_TEST_CONTEXT === undefined
) {
  startServer().catch((err) => {
    logError('server.fatal_startup_error', err);
    process.exit(1);
  });
}
