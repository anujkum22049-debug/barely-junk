import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { sortProductsInStockFirst } from '../../../shared/catalogInterleave.ts';
import { aggregateApprovedReviewStatsByProduct } from '../../../shared/reviewLogic.ts';
import type { CartItem, PackSize } from '../../../shared/types.ts';
import { getCols, isDatabaseConfigured, runMongoTransaction } from '../db/mongodb.ts';
import {
  type AuthRequest,
  requireAuth,
  resolveAuthenticatedAdminFromRequest,
} from '../middleware/auth.ts';
import {
  getCashfreeServerConfig,
  isLegacyAdminPath,
  isSecretAdminPath,
} from '../services/config.ts';
import { createDbRateLimitMiddleware } from '../services/dbRateLimitAndLocks.ts';
import { logError, logWarn } from '../services/logger.ts';
import { computeLiveProductRatingSummary } from '../services/reviewStats.ts';
import { serializeAddress, serializeProduct } from '../services/serializers.ts';
import { getActiveStoreSettings } from '../services/storeSettings.ts';
import {
  PUBLIC_TRACKABLE_EVENT_TYPES,
  recordStorefrontEvent,
  recordVisitorSession,
} from '../services/analytics.ts';

const router = Router();

export interface ReverseGeocodeLocation {
  houseBuilding: string;
  streetArea: string;
  city: string;
  state: string;
  pincode: string;
  fullAddress: string;
  lat: number;
  lng: number;
}

const GEOCODE_CACHE_TTL_MS = 15 * 60 * 1000;
const GEOCODE_CACHE_MAX_ENTRIES = 500;
const geocodeMemoryCache = new Map<
  string,
  { expiresAt: number; location: ReverseGeocodeLocation }
>();

const geocodeLimiter = createDbRateLimitMiddleware({
  prefix: 'geocode_reverse',
  windowMs: 15 * 60 * 1000,
  max: 40,
  code: 'RATE_LIMITED',
  message:
    'Too many location detection requests. Please enter your address manually or retry shortly.',
  keyGenerator: (req) => (req as AuthRequest).auth?.user?.id || req.ip || 'unknown',
});

const storeVisitLimiter = createDbRateLimitMiddleware({
  prefix: 'store_visit',
  windowMs: 15 * 60 * 1000,
  max: 60,
  code: 'RATE_LIMITED',
  message: 'Too many visit telemetry requests.',
  keyGenerator: (req) => req.ip || 'unknown',
});

const storeEventLimiter = createDbRateLimitMiddleware({
  prefix: 'store_event',
  windowMs: 15 * 60 * 1000,
  max: 240,
  code: 'RATE_LIMITED',
  message: 'Too many analytics telemetry requests.',
  keyGenerator: (req) => req.ip || 'unknown',
});

const storeVisitSchema = z.object({
  visitorId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{12,64}$/, 'Invalid visitor identifier.'),
  sessionId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{8,64}$/, 'Invalid session identifier.')
    .optional(),
  path: z.string().trim().max(180).optional(),
});

const storeEventSchema = z.object({
  visitorId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{12,64}$/, 'Invalid visitor identifier.'),
  sessionId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{8,64}$/, 'Invalid session identifier.')
    .optional(),
  eventType: z.enum(PUBLIC_TRACKABLE_EVENT_TYPES, {
    message: 'Unsupported or restricted analytics event type.',
  }),
  path: z.string().trim().max(180).optional(),
  category: z.string().trim().max(80).optional(),
});

function cleanIndianPincode(raw?: string): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 6 ? digits.slice(0, 6) : '';
}

export function clearGeocodeCacheForTests(): void {
  geocodeMemoryCache.clear();
}

export async function reverseGeocodeCoordinates(
  lat: number,
  lng: number,
  fetchImpl: typeof fetch = fetch
): Promise<ReverseGeocodeLocation | null> {
  const roundedKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const now = Date.now();
  const cached = geocodeMemoryCache.get(roundedKey);
  if (cached && cached.expiresAt > now) {
    return { ...cached.location, lat, lng };
  }
  if (cached) {
    geocodeMemoryCache.delete(roundedKey);
  }

  let resolved: ReverseGeocodeLocation | null = null;

  try {
    const nominatimRes = await fetchImpl(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        String(lat)
      )}&lon=${encodeURIComponent(String(lng))}&addressdetails=1`,
      {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'BarelyJunkStorefront/1.0 (+https://barelyjunk.tech)',
        },
        signal: AbortSignal.timeout(5000),
      }
    );

    if (nominatimRes.ok) {
      const data = (await nominatimRes.json()) as {
        display_name?: string;
        address?: {
          house_number?: string;
          building?: string;
          road?: string;
          neighbourhood?: string;
          suburb?: string;
          residential?: string;
          quarter?: string;
          city_district?: string;
          city?: string;
          town?: string;
          village?: string;
          county?: string;
          state_district?: string;
          state?: string;
          postcode?: string;
        };
      };
      const addr = data.address;
      if (addr) {
        const houseBuilding = [addr.house_number, addr.building]
          .filter(Boolean)
          .join(', ');
        const streetParts = [
          addr.road,
          addr.neighbourhood || addr.residential || addr.quarter,
          addr.suburb,
        ].filter(Boolean);
        const streetArea = streetParts.join(', ') || addr.city_district || '';
        const city =
          addr.city ||
          addr.town ||
          addr.village ||
          addr.state_district ||
          addr.county ||
          '';
        const state = addr.state || '';
        const pincode = cleanIndianPincode(addr.postcode);
        const fullAddress =
          [houseBuilding, streetArea, city, state, pincode]
            .filter(Boolean)
            .join(', ') ||
          data.display_name ||
          `${lat.toFixed(4)}, ${lng.toFixed(4)}`;

        resolved = {
          houseBuilding,
          streetArea,
          city,
          state,
          pincode,
          fullAddress,
          lat,
          lng,
        };
      }
    }
  } catch (err) {
    logWarn('geocode.nominatim_failed', {
      message: err instanceof Error ? err.message : 'Upstream error',
    });
  }

  if (!resolved) {
    try {
      const bdcRes = await fetchImpl(
        `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(
          String(lat)
        )}&longitude=${encodeURIComponent(String(lng))}&localityLanguage=en`,
        {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(5000),
        }
      );
      if (bdcRes.ok) {
        const data = (await bdcRes.json()) as {
          locality?: string;
          city?: string;
          principalSubdivision?: string;
          postcode?: string;
        };
        const city = data.city || data.locality || '';
        const streetArea =
          data.locality && data.locality !== city ? data.locality : '';
        const state = data.principalSubdivision || '';
        const pincode = cleanIndianPincode(data.postcode);
        const fullAddress = [streetArea, city, state, pincode]
          .filter(Boolean)
          .join(', ');
        resolved = {
          houseBuilding: '',
          streetArea,
          city,
          state,
          pincode,
          fullAddress: fullAddress || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
          lat,
          lng,
        };
      }
    } catch (err) {
      logWarn('geocode.bigdatacloud_failed', {
        message: err instanceof Error ? err.message : 'Upstream error',
      });
    }
  }

  if (resolved) {
    if (geocodeMemoryCache.size >= GEOCODE_CACHE_MAX_ENTRIES) {
      const oldestKey = geocodeMemoryCache.keys().next().value;
      if (oldestKey) geocodeMemoryCache.delete(oldestKey);
    }
    geocodeMemoryCache.set(roundedKey, {
      expiresAt: now + GEOCODE_CACHE_TTL_MS,
      location: resolved,
    });
  }

  return resolved;
}

// ---------------------------------------------------------------------------
// Public Compressed Media Asset Serving
// ---------------------------------------------------------------------------

const MEDIA_ID_RE = /^[a-zA-Z0-9_-]{6,128}$/;

router.get('/media/:id', async (req, res) => {
  const id = (req.params.id ?? '').trim();
  if (!MEDIA_ID_RE.test(id)) {
    res.status(400).json({ code: 'INVALID_MEDIA_ID', message: 'Invalid media ID.' });
    return;
  }

  try {
    const cols = await getCols();
    const asset = await cols.mediaAssets.findOne(
      { id },
      { projection: { _id: 0, mimeType: 1, dataBase64: 1 } }
    );
    if (!asset) {
      res.status(404).json({ code: 'MEDIA_NOT_FOUND', message: 'Image not found.' });
      return;
    }

    const buffer = Buffer.from(asset.dataBase64, 'base64');
    res.setHeader('Content-Type', asset.mimeType || 'image/webp');
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buffer);
  } catch (error) {
    logError('store.media_fetch_failed', error);
    res.status(500).json({ code: 'MEDIA_FETCH_ERROR', message: 'Unable to load image.' });
  }
});

// ---------------------------------------------------------------------------
// Public Store Settings, Catalog & Approved Reviews
// ---------------------------------------------------------------------------

router.get('/store/settings', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  try {
    const active = await getActiveStoreSettings();
    const cf = getCashfreeServerConfig();
    res.json({
      settings: active.settings,
      cashfreeConfigured: cf.liveConfigured,
      cashfreeEnvironment: cf.environment,
    });
  } catch (error) {
    logError('store.settings_fetch_failed', error);
    res.status(500).json({
      code: 'STORE_SETTINGS_FETCH_ERROR',
      message: 'Unable to load store configuration.',
    });
  }
});

router.post(
  '/store/visit',
  (_req, res, next) => {
    if (!isDatabaseConfigured()) {
      res.status(200).json({ ok: true, skipped: true });
      return;
    }
    next();
  },
  storeVisitLimiter,
  async (req, res) => {
  const parsed = storeVisitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      code: 'VALIDATION_ERROR',
      message: parsed.error.issues[0]?.message || 'Invalid visit payload.',
    });
    return;
  }

  const rawPath = parsed.data.path || '/';
  const safePath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  if (isLegacyAdminPath(safePath) || isSecretAdminPath(safePath)) {
    res.json({ ok: true, skipped: true });
    return;
  }

  try {
    if (await resolveAuthenticatedAdminFromRequest(req)) {
      res.json({ ok: true, skipped: true, reason: 'admin_excluded' });
      return;
    }
    const cols = await getCols();
    const result = await recordVisitorSession(cols, {
      visitorId: parsed.data.visitorId,
      sessionId: parsed.data.sessionId,
      path: safePath,
    });
    res.json({ ok: true, ...(result.skipped ? { skipped: true } : {}) });
  } catch (error) {
    logError('store.visit_track_failed', error);
    res.status(500).json({
      code: 'STORE_VISIT_TRACK_ERROR',
      message: 'Unable to record store visit.',
    });
  }
});

router.post(
  '/store/event',
  (_req, res, next) => {
    if (!isDatabaseConfigured()) {
      res.status(200).json({ ok: true, skipped: true });
      return;
    }
    next();
  },
  storeEventLimiter,
  async (req, res) => {
    const parsed = storeEventSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid analytics event payload.',
      });
      return;
    }

    const rawPath = parsed.data.path || '/';
    const safePath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
    if (isLegacyAdminPath(safePath) || isSecretAdminPath(safePath)) {
      res.json({ ok: true, skipped: true });
      return;
    }

    try {
      if (await resolveAuthenticatedAdminFromRequest(req)) {
        res.json({ ok: true, skipped: true, reason: 'admin_excluded' });
        return;
      }
      const cols = await getCols();
      const result = await recordStorefrontEvent(cols, {
        visitorId: parsed.data.visitorId,
        sessionId: parsed.data.sessionId,
        eventType: parsed.data.eventType,
        path: safePath,
        category: parsed.data.category,
      });
      res.json({ ok: true, ...(result.skipped ? { skipped: true } : {}) });
    } catch (error) {
      logError('store.event_track_failed', error);
      res.status(500).json({
        code: 'STORE_EVENT_TRACK_ERROR',
        message: 'Unable to record analytics event.',
      });
    }
  }
);

router.get('/products', async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    const cols = await getCols();
    const [productRows, variantRows, approvedReviewRows] = await Promise.all([
      cols.products
        .find({ isActive: true }, { projection: { _id: 0 } })
        .sort({ popularityScore: -1 })
        .toArray(),
      cols.productVariants.find({}, { projection: { _id: 0 } }).toArray(),
      cols.reviews
        .find(
          { status: 'Approved' },
          { projection: { _id: 0, productId: 1, userId: 1, rating: 1, status: 1 } }
        )
        .toArray(),
    ]);

    const variantsByProduct = new Map<string, typeof variantRows>();
    for (const v of variantRows) {
      const list = variantsByProduct.get(v.productId) ?? [];
      list.push(v);
      variantsByProduct.set(v.productId, list);
    }

    let validApprovedReviews = approvedReviewRows;
    if (approvedReviewRows.length > 0) {
      const reviewerIds = Array.from(new Set(approvedReviewRows.map((r) => r.userId)));
      const validUsers = await cols.users
        .find({ id: { $in: reviewerIds } }, { projection: { _id: 0, id: 1 } })
        .toArray();
      const validUserSet = new Set(validUsers.map((u) => u.id));
      validApprovedReviews = approvedReviewRows.filter((r) => validUserSet.has(r.userId));
    }

    const reviewStatsByProduct = aggregateApprovedReviewStatsByProduct(validApprovedReviews);

    const serialized = sortProductsInStockFirst(
      productRows.map((p) => {
        const base = serializeProduct(p, variantsByProduct.get(p.id) ?? []);
        const stats = reviewStatsByProduct[p.id];
        return {
          ...base,
          averageRating: stats?.averageRating ?? 0,
          reviewCount: stats?.reviewCount ?? 0,
        };
      })
    );

    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
    res.json({ products: serialized });
  } catch (error) {
    logError('store.products_fetch_failed', error);
    res.status(500).json({
      code: 'PRODUCTS_FETCH_ERROR',
      message: 'Unable to load product catalog.',
    });
  }
});

router.get('/products/:productId/reviews', async (req, res) => {
  const productId = (req.params.productId ?? '').trim();
  if (!productId || productId.length > 128) {
    res.status(400).json({
      code: 'INVALID_PRODUCT_ID',
      message: 'Valid product ID is required.',
    });
    return;
  }

  try {
    const { summary } = await computeLiveProductRatingSummary(productId);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ summary });
  } catch (error) {
    logError('store.reviews_fetch_failed', error);
    res.status(500).json({
      code: 'REVIEWS_FETCH_ERROR',
      message: 'Unable to load product ratings.',
    });
  }
});

router.get('/geocode/reverse', geocodeLimiter, async (req, res) => {
  const latRaw = typeof req.query.lat === 'string' ? Number(req.query.lat) : NaN;
  const lonRaw = typeof req.query.lon === 'string' ? Number(req.query.lon) : NaN;

  if (
    !Number.isFinite(latRaw) ||
    !Number.isFinite(lonRaw) ||
    latRaw < -90 ||
    latRaw > 90 ||
    lonRaw < -180 ||
    lonRaw > 180
  ) {
    res.status(400).json({
      code: 'INVALID_COORDINATES',
      message: 'Valid latitude (-90..90) and longitude (-180..180) are required.',
    });
    return;
  }

  const location = await reverseGeocodeCoordinates(latRaw, lonRaw);
  if (!location) {
    res.status(502).json({
      code: 'GEOCODE_UNAVAILABLE',
      message:
        'Address lookup is temporarily unavailable. Please enter your address manually.',
    });
    return;
  }

  res.json({ location });
});

// ---------------------------------------------------------------------------
// Authenticated Customer Address Book (Strictly Owner-Scoped)
// ---------------------------------------------------------------------------

const addressInputSchema = z.object({
  fullName: z.string().trim().min(2, 'Recipient name is required.').max(100),
  phone: z
    .string()
    .trim()
    .refine(
      (val) => val.replace(/\D/g, '').length >= 10,
      'Enter a valid 10-digit delivery mobile number.'
    ),
  pincode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter a valid 6-digit pincode.'),
  houseBuilding: z.string().trim().min(1, 'House / Building is required.').max(160),
  streetArea: z.string().trim().min(2, 'Street / Area is required.').max(200),
  landmark: z.string().trim().max(160).optional(),
  city: z.string().trim().min(2, 'City is required.').max(100),
  state: z.string().trim().min(2, 'State is required.').max(100),
  label: z.enum(['Home', 'Work', 'Other']).default('Home'),
  isDefault: z.boolean().optional(),
});

router.get('/addresses', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const cols = await getCols();
    const rows = await cols.addresses
      .find({ userId: req.auth!.user.id }, { projection: { _id: 0 } })
      .sort({ isDefault: -1, updatedAt: -1 })
      .toArray();

    res.json({ addresses: rows.map(serializeAddress) });
  } catch (err) {
    next(err);
  }
});

router.post('/addresses', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsed = addressInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid delivery address.',
      });
      return;
    }

    const userId = req.auth!.user.id;
    const nowIso = new Date().toISOString();
    const newId = `addr_${crypto.randomUUID()}`;
    const cols = await getCols();

    const created = await runMongoTransaction(async (session) => {
      const existingCount = await cols.addresses.countDocuments({ userId }, { session });
      const shouldBeDefault = Boolean(parsed.data.isDefault) || existingCount === 0;
      if (shouldBeDefault) {
        await cols.addresses.updateMany(
          { userId },
          { $set: { isDefault: false, updatedAt: nowIso } },
          { session }
        );
      }

      const newDoc = {
        id: newId,
        userId,
        fullName: parsed.data.fullName,
        phone: parsed.data.phone,
        pincode: parsed.data.pincode,
        houseBuilding: parsed.data.houseBuilding,
        streetArea: parsed.data.streetArea,
        landmark: parsed.data.landmark || null,
        city: parsed.data.city,
        state: parsed.data.state,
        label: parsed.data.label,
        isDefault: shouldBeDefault,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await cols.addresses.insertOne({ ...newDoc }, { session });
      return newDoc;
    });

    res.status(201).json({ address: serializeAddress(created) });
  } catch (err) {
    next(err);
  }
});

router.patch('/addresses/:id', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const addressId = (req.params.id ?? '').trim();
    const parsed = addressInputSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid delivery address.',
      });
      return;
    }

    const cols = await getCols();
    const userId = req.auth!.user.id;
    const existing = await cols.addresses.findOne(
      { id: addressId, userId },
      { projection: { _id: 0 } }
    );

    if (!existing) {
      res.status(404).json({
        code: 'ADDRESS_NOT_FOUND',
        message: 'Address not found.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const updated = await runMongoTransaction(async (session) => {
      if (parsed.data.isDefault) {
        await cols.addresses.updateMany(
          { userId },
          { $set: { isDefault: false, updatedAt: nowIso } },
          { session }
        );
      }

      const row = await cols.addresses.findOneAndUpdate(
        { id: addressId, userId },
        {
          $set: {
            fullName: parsed.data.fullName,
            phone: parsed.data.phone,
            pincode: parsed.data.pincode,
            houseBuilding: parsed.data.houseBuilding,
            streetArea: parsed.data.streetArea,
            landmark: parsed.data.landmark || null,
            city: parsed.data.city,
            state: parsed.data.state,
            label: parsed.data.label,
            isDefault: parsed.data.isDefault ?? existing.isDefault,
            updatedAt: nowIso,
          },
        },
        { session, returnDocument: 'after', projection: { _id: 0 } }
      );

      return row ?? existing;
    });

    res.json({ address: serializeAddress(updated) });
  } catch (err) {
    next(err);
  }
});

router.post('/addresses/:id/default', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const addressId = (req.params.id ?? '').trim();
    const userId = req.auth!.user.id;
    const cols = await getCols();

    const existing = await cols.addresses.findOne(
      { id: addressId, userId },
      { projection: { _id: 0, id: 1 } }
    );

    if (!existing) {
      res.status(404).json({ code: 'ADDRESS_NOT_FOUND', message: 'Address not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    await runMongoTransaction(async (session) => {
      await cols.addresses.updateMany(
        { userId },
        { $set: { isDefault: false, updatedAt: nowIso } },
        { session }
      );
      await cols.addresses.updateOne(
        { id: addressId, userId },
        { $set: { isDefault: true, updatedAt: nowIso } },
        { session }
      );
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/addresses/:id', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const addressId = (req.params.id ?? '').trim();
    const userId = req.auth!.user.id;
    const cols = await getCols();

    const existing = await cols.addresses.findOne(
      { id: addressId, userId },
      { projection: { _id: 0 } }
    );

    if (!existing) {
      res.status(404).json({ code: 'ADDRESS_NOT_FOUND', message: 'Address not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    await runMongoTransaction(async (session) => {
      await cols.addresses.deleteOne({ id: addressId, userId }, { session });

      if (existing.isDefault) {
        const nextFallback = await cols.addresses.findOne(
          { userId },
          { session, projection: { _id: 0, id: 1 } }
        );
        if (nextFallback) {
          await cols.addresses.updateOne(
            { id: nextFallback.id },
            { $set: { isDefault: true, updatedAt: nowIso } },
            { session }
          );
        }
      }
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Authenticated Customer Cart Persistence (MongoDB cart_items)
// ---------------------------------------------------------------------------

const cartItemInputSchema = z.object({
  productId: z.string().trim().min(1).max(128),
  packSize: z.string().trim().min(1).max(32),
  quantity: z.number().int().min(1).max(25),
});

const putCartSchema = z.object({
  items: z.array(cartItemInputSchema).max(50),
});

async function loadValidatedCartItems(userId: string): Promise<CartItem[]> {
  const cols = await getCols();
  const cartRows = await cols.cartItems
    .find({ userId }, { projection: { _id: 0 } })
    .toArray();
  if (cartRows.length === 0) return [];

  const productIds = Array.from(new Set(cartRows.map((c) => c.productId)));
  const [productRows, variantRows] = await Promise.all([
    cols.products
      .find({ id: { $in: productIds }, isActive: true }, { projection: { _id: 0 } })
      .toArray(),
    cols.productVariants
      .find({ productId: { $in: productIds } }, { projection: { _id: 0 } })
      .toArray(),
  ]);

  const activeProductMap = new Map(productRows.map((p) => [p.id, p]));
  const variantMap = new Map(
    variantRows.map((v) => [`${v.productId}::${v.packSize}`, v])
  );

  return cartRows
    .map((r) => {
      const prod = activeProductMap.get(r.productId);
      const variant = variantMap.get(`${r.productId}::${r.packSize}`);
      if (!prod || !prod.inStock || !variant || !variant.isAvailable || variant.stockCount <= 0) {
        return null;
      }
      return {
        productId: r.productId,
        packSize: r.packSize as PackSize,
        quantity: Math.min(25, Math.min(variant.stockCount, Math.max(1, r.quantity))),
      };
    })
    .filter((item): item is CartItem => item !== null);
}

async function sanitizeCartPayloadAgainstCatalog(
  rawItems: Array<{ productId: string; packSize: PackSize; quantity: number }>
): Promise<CartItem[]> {
  if (rawItems.length === 0) return [];
  const merged = new Map<string, CartItem>();
  for (const item of rawItems) {
    const key = `${item.productId}::${item.packSize}`;
    const existing = merged.get(key);
    const nextQty = Math.min(25, Math.max(1, (existing?.quantity ?? 0) + item.quantity));
    merged.set(key, {
      productId: item.productId,
      packSize: item.packSize,
      quantity: nextQty,
    });
  }

  const cols = await getCols();
  const [productRows, variantRows] = await Promise.all([
    cols.products.find({ isActive: true }, { projection: { _id: 0 } }).toArray(),
    cols.productVariants.find({}, { projection: { _id: 0 } }).toArray(),
  ]);
  const activeProductMap = new Map(productRows.map((p) => [p.id, p]));
  const variantMap = new Map(
    variantRows.map((v) => [`${v.productId}::${v.packSize}`, v])
  );

  const sanitized: CartItem[] = [];
  for (const item of merged.values()) {
    const prod = activeProductMap.get(item.productId);
    const variant = variantMap.get(`${item.productId}::${item.packSize}`);
    if (!prod || !prod.inStock || !variant || !variant.isAvailable || variant.stockCount <= 0) {
      continue;
    }
    sanitized.push({
      productId: item.productId,
      packSize: item.packSize,
      quantity: Math.min(25, Math.min(variant.stockCount, Math.max(1, item.quantity))),
    });
  }
  return sanitized;
}

router.get('/cart', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const items = await loadValidatedCartItems(req.auth!.user.id);
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

router.put('/cart', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsed = putCartSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid cart items payload.',
      });
      return;
    }

    const userId = req.auth!.user.id;
    const sanitized = await sanitizeCartPayloadAgainstCatalog(parsed.data.items);
    const nowIso = new Date().toISOString();
    const cols = await getCols();

    await runMongoTransaction(async (session) => {
      await cols.cartItems.deleteMany({ userId }, { session });
      if (sanitized.length > 0) {
        await cols.cartItems.insertMany(
          sanitized.map((item) => ({
            id: `cart_${crypto.randomUUID()}`,
            userId,
            productId: item.productId,
            packSize: item.packSize,
            quantity: item.quantity,
            createdAt: nowIso,
            updatedAt: nowIso,
          })),
          { session }
        );
      }
    });

    res.json({ items: sanitized });
  } catch (err) {
    next(err);
  }
});

router.post('/cart/merge', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const parsed = putCartSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        code: 'VALIDATION_ERROR',
        message: parsed.error.issues[0]?.message || 'Invalid cart merge payload.',
      });
      return;
    }

    const userId = req.auth!.user.id;
    const existing = await loadValidatedCartItems(userId);
    const mergedMap = new Map<string, CartItem>();

    for (const item of existing) {
      mergedMap.set(`${item.productId}::${item.packSize}`, { ...item });
    }
    for (const guestItem of parsed.data.items) {
      const key = `${guestItem.productId}::${guestItem.packSize}`;
      const prev = mergedMap.get(key);
      mergedMap.set(key, {
        productId: guestItem.productId,
        packSize: guestItem.packSize,
        quantity: Math.min(25, Math.max(prev?.quantity ?? 0, guestItem.quantity)),
      });
    }

    const sanitized = await sanitizeCartPayloadAgainstCatalog(Array.from(mergedMap.values()));
    const nowIso = new Date().toISOString();
    const cols = await getCols();

    await runMongoTransaction(async (session) => {
      await cols.cartItems.deleteMany({ userId }, { session });
      if (sanitized.length > 0) {
        await cols.cartItems.insertMany(
          sanitized.map((item) => ({
            id: `cart_${crypto.randomUUID()}`,
            userId,
            productId: item.productId,
            packSize: item.packSize,
            quantity: item.quantity,
            createdAt: nowIso,
            updatedAt: nowIso,
          })),
          { session }
        );
      }
    });

    res.json({ items: sanitized });
  } catch (err) {
    next(err);
  }
});

router.delete('/cart', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    const cols = await getCols();
    await cols.cartItems.deleteMany({ userId: req.auth!.user.id });
    res.json({ ok: true, items: [] });
  } catch (err) {
    next(err);
  }
});

export default router;
