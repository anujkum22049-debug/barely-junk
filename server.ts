import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import { eq } from 'drizzle-orm';
import express, { type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { SEO_STATIC_PRODUCTS } from './src/data/seoCatalog.ts';
import {
  checkDatabaseHealth,
  closeDatabasePool,
  DatabaseNotConfiguredError,
  db,
  isDatabaseConfigured,
} from './src/db/index.ts';
import { products } from './src/db/schema.ts';
import { seedDatabaseIfEmpty } from './src/db/seed.ts';
import {
  getSessionSecret,
  isOriginAllowed,
  logStartupReadinessWarnings,
} from './src/server/config.ts';
import {
  logError,
  logInfo,
  logWarn,
  requestLoggingMiddleware,
  type RequestWithId,
} from './src/server/logger.ts';
import { runSafeMaintenanceCleanup } from './src/server/maintenance.ts';
import { injectSeoIntoHtml, resolveServerRouteSeo } from './src/server/seoHtml.ts';
import adminRoutes from './src/server/routes/adminRoutes.ts';
import authRoutes from './src/server/routes/authRoutes.ts';
import orderRoutes, {
  razorpayWebhookHandler,
  runOnlineCheckoutExpirySweepNow,
  waitForActiveOnlineCheckoutExpirySweep,
} from './src/server/routes/orderRoutes.ts';
import reviewRoutes from './src/server/routes/reviewRoutes.ts';
import storeRoutes from './src/server/routes/storeRoutes.ts';

function resolvePublicBaseUrl(req: Request): string {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const host = (req.get('host') || 'barelyjunk.in').trim();
  const protocol = req.protocol === 'https' ? 'https' : 'http';
  return `${protocol}://${host}`;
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
  /\.(?:js|mjs|cjs|css|map|png|jpe?g|webp|gif|svg|ico|json|webmanifest|txt|xml|woff2?|ttf|eot)$/i;

async function readHtmlTemplate(preferDist: boolean): Promise<string> {
  if (preferDist) {
    const distTemplate = path.resolve(process.cwd(), 'dist', 'index.html');
    try {
      return await fs.readFile(distTemplate, 'utf-8');
    } catch {
      // Fall back to root index.html if dist/index.html is absent
    }
  }
  const rootTemplate = path.resolve(process.cwd(), 'index.html');
  return fs.readFile(rootTemplate, 'utf-8');
}

async function sendSeoHtmlResponse(
  req: Request,
  res: Response,
  rawHtml: string
): Promise<void> {
  const resolved = await resolveServerRouteSeo(req);
  if (resolved.descriptor.robots === 'noindex, nofollow') {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }
  const html = injectSeoIntoHtml(rawHtml, resolved);
  res.status(200).setHeader('Content-Type', 'text/html; charset=utf-8').send(html);
}

function globalErrorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
) {
  logError('http.unhandled_error', err, {
    requestId: (req as RequestWithId).requestId,
    method: req.method,
    path: req.path,
  });
  if (res.headersSent) return;
  if (err instanceof DatabaseNotConfiguredError) {
    res.status(503).json({
      code: err.code,
      message: err.message,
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
  const app = express();

  app.set('trust proxy', 1);

  app.use(requestLoggingMiddleware);

  // Security headers with explicit CSP compatible with Razorpay checkout & Firebase Google popup auth
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: [
            "'self'",
            "'unsafe-inline'",
            'https://checkout.razorpay.com',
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
            'https://api.razorpay.com',
            'https://checkout.razorpay.com',
            'https://lumberjack.razorpay.com',
            'https://*.googleapis.com',
            'https://*.firebaseapp.com',
            'https://identitytoolkit.googleapis.com',
            'https://securetoken.googleapis.com',
            'https://accounts.google.com',
          ],
          frameSrc: [
            "'self'",
            'https://api.razorpay.com',
            'https://checkout.razorpay.com',
            'https://*.firebaseapp.com',
            'https://accounts.google.com',
          ],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: [
            "'self'",
            'https://api.razorpay.com',
            'https://checkout.razorpay.com',
          ],
          frameAncestors: isProdRuntime
            ? ["'self'"]
            : ["'self'", 'https://aistudio.google.com', 'https://*.googleusercontent.com'],
        },
      },
      frameguard: isProdRuntime ? { action: 'sameorigin' } : false,
      crossOriginEmbedderPolicy: false,
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    })
  );

  // CRITICAL: Mount Razorpay webhook BEFORE express.json() so HMAC verifies raw request bytes
  app.post(
    '/api/webhooks/razorpay',
    express.raw({ type: 'application/json', limit: '512kb' }),
    razorpayWebhookHandler
  );

  // DB-independent liveness check for AWS ALB / target group health checks
  app.get('/healthz', (_req, res) => {
    res.status(200).json({
      ok: true,
      service: 'barely-junk',
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  // Dynamic Search Engine Crawling Endpoints (override static fallback with live domain & DB products)
  app.get('/robots.txt', (req, res) => {
    const baseUrl = resolvePublicBaseUrl(req);
    const lines = [
      'User-agent: *',
      'Allow: /',
      'Allow: /shop',
      'Allow: /product/',
      'Allow: /support',
      'Disallow: /cart',
      'Disallow: /auth',
      'Disallow: /checkout',
      'Disallow: /order-success',
      'Disallow: /orders',
      'Disallow: /reorder',
      'Disallow: /addresses',
      'Disallow: /reviews',
      'Disallow: /account',
      'Disallow: /admin',
      'Disallow: /api/',
      '',
      `Sitemap: ${baseUrl}/sitemap.xml`,
    ];
    res.type('text/plain; charset=utf-8').send(`${lines.join('\n')}\n`);
  });

  app.get('/sitemap.xml', async (req, res) => {
    const baseUrl = resolvePublicBaseUrl(req);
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

    let catalogItems: Array<{ slug: string; category: string; updatedAt?: string }> =
      SEO_STATIC_PRODUCTS.map((p) => ({ slug: p.slug, category: p.category }));

    if (isDatabaseConfigured()) {
      try {
        const dbProducts = await db
          .select({
            slug: products.slug,
            category: products.category,
            updatedAt: products.updatedAt,
          })
          .from(products)
          .where(eq(products.isActive, true));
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

  // Strict origin/CORS enforcement and noindex header for browser/crawler API calls
  app.use('/api', (req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    const origin = req.headers.origin;
    if (origin) {
      if (!isOriginAllowed(origin, req.headers.host)) {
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
        'Content-Type, Authorization'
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

  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please slow down and retry shortly.',
    },
  });

  app.use('/api', apiLimiter);

  app.get('/api/health', async (_req, res) => {
    try {
      const dbHealth = await checkDatabaseHealth();
      res.status(dbHealth.connected ? 200 : 503).json({
        ok: dbHealth.connected,
        service: 'barely-junk-api',
        database: dbHealth.dialect,
        databaseConnected: dbHealth.connected,
      });
    } catch {
      res.status(503).json({
        ok: false,
        service: 'barely-junk-api',
        database: 'postgresql',
        databaseConnected: false,
      });
    }
  });

  // Require DATABASE_URL for data-backed API endpoints
  app.use('/api', (req, res, next) => {
    if (req.path === '/health' || req.path === '/geocode/reverse') {
      next();
      return;
    }
    if (!isDatabaseConfigured()) {
      res.status(503).json({
        code: 'DATABASE_NOT_CONFIGURED',
        message: 'PostgreSQL DATABASE_URL is not configured on the server.',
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

  if (options.enableStaticHtmlFallback !== false) {
    const isProd = process.env.NODE_ENV === 'production';
    if (isProd) {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(
        express.static(distDir, {
          index: false,
          setHeaders: (res, filePath) => {
            if (filePath.endsWith(`${path.sep}sw.js`)) {
              res.setHeader('Cache-Control', 'no-cache');
            }
          },
        })
      );
    }

    app.get('*', async (req, res, next) => {
      if (STATIC_ASSET_EXTENSION_RE.test(req.path)) {
        res.status(404).end();
        return;
      }
      try {
        const rawHtml = await readHtmlTemplate(isProd);
        await sendSeoHtmlResponse(req, res, rawHtml);
      } catch (err) {
        next(err);
      }
    });
  }

  // Global sanitized JSON error handler (never expose SQL or internal stack traces)
  if (!options.skipErrorHandler) {
    app.use(globalErrorHandler);
  }

  return app;
}

export async function startServer() {
  // Fail fast in production if SESSION_SECRET is missing or insecure
  getSessionSecret();
  logStartupReadinessWarnings();

  const dbConfigured = isDatabaseConfigured();
  if (dbConfigured) {
    await seedDatabaseIfEmpty();
  } else {
    logWarn('db.not_configured', {
      message:
        'DATABASE_URL is not configured yet. PostgreSQL migrations and API data routes await DATABASE_URL.',
    });
  }

  const isProd = process.env.NODE_ENV === 'production';
  const port = Number(process.env.PORT || '3000');

  const app = createApp(
    isProd
      ? { enableStaticHtmlFallback: true }
      : { enableStaticHtmlFallback: false, skipErrorHandler: true }
  );

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    app.get('*', async (req, res, next) => {
      if (STATIC_ASSET_EXTENSION_RE.test(req.path)) {
        res.status(404).end();
        return;
      }
      try {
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
  let maintenanceTimer: ReturnType<typeof setInterval> | null = null;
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

    void runSafeMaintenanceCleanup().catch((err) => {
      logWarn('maintenance.startup_failed', {
        message: err instanceof Error ? err.message : 'Cleanup warning',
      });
    });
    maintenanceTimer = setInterval(() => {
      void runSafeMaintenanceCleanup().catch((err) => {
        logWarn('maintenance.scheduled_failed', {
          message: err instanceof Error ? err.message : 'Cleanup warning',
        });
      });
    }, 30 * 60 * 1000);
    maintenanceTimer.unref();
  }

  const server = app.listen(port, '0.0.0.0', () => {
    logInfo('server.started', {
      port,
      nodeEnv: process.env.NODE_ENV || 'development',
      dbConfigured,
    });
  });

  const shutdown = () => {
    if (expiryTimer) {
      clearInterval(expiryTimer);
      expiryTimer = null;
    }
    if (maintenanceTimer) {
      clearInterval(maintenanceTimer);
      maintenanceTimer = null;
    }
    const forceTimer = setTimeout(() => {
      process.exit(0);
    }, 10000);
    forceTimer.unref();

    server.close(() => {
      void waitForActiveOnlineCheckoutExpirySweep(5000)
        .then(() => closeDatabasePool())
        .finally(() => process.exit(0));
    });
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
