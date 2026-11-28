import crypto from 'node:crypto';
import { Router } from 'express';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  addresses,
  cartItems,
  products,
  productVariants,
  reviews,
  users,
} from '../../db/schema.ts';
import { calculateProductReviewSummary } from '../../services/reviewService.ts';
import type { CartItem, PackSize } from '../../types.ts';
import { type AuthRequest, requireAuth } from '../middleware/auth.ts';
import { getRazorpayServerConfig } from '../config.ts';
import { createDbRateLimitMiddleware } from '../dbRateLimitAndLocks.ts';
import { logError, logWarn } from '../logger.ts';
import { serializeAddress, serializeProduct, serializeReview } from '../serializers.ts';
import { getActiveStoreSettings } from '../storeSettings.ts';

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
  message: 'Too many location detection requests. Please enter your address manually or retry shortly.',
  keyGenerator: (req) => (req as AuthRequest).auth?.user?.id || req.ip || 'unknown',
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
          'User-Agent': 'BarelyJunkStorefront/1.0 (+https://barelyjunk.in)',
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
// Public Store Settings, Catalog & Approved Reviews
// ---------------------------------------------------------------------------

router.get('/store/settings', async (_req, res) => {
  try {
    const active = await getActiveStoreSettings();
    res.json({
      settings: active.settings,
      razorpayConfigured: getRazorpayServerConfig().liveConfigured,
    });
  } catch (error) {
    logError('store.settings_fetch_failed', error);
    res.status(500).json({
      code: 'STORE_SETTINGS_FETCH_ERROR',
      message: 'Unable to load store configuration.',
    });
  }
});

router.get('/products', async (_req, res) => {
  try {
    const productRows = await db
      .select()
      .from(products)
      .where(eq(products.isActive, true))
      .orderBy(desc(products.popularityScore));

    const variantRows = await db.select().from(productVariants);
    const variantsByProduct = new Map<string, typeof variantRows>();
    for (const v of variantRows) {
      const list = variantsByProduct.get(v.productId) ?? [];
      list.push(v);
      variantsByProduct.set(v.productId, list);
    }

    const serialized = productRows.map((p) =>
      serializeProduct(p, variantsByProduct.get(p.id) ?? [])
    );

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
    // STRICT SECURITY: Public product endpoint ONLY reads Approved reviews and strips PII
    const rows = await db
      .select({
        review: reviews,
        authorName: users.name,
      })
      .from(reviews)
      .innerJoin(users, eq(reviews.userId, users.id))
      .where(and(eq(reviews.productId, productId), eq(reviews.status, 'Approved')))
      .orderBy(desc(reviews.createdAt));

    const publicReviews = rows.map(({ review, authorName }) =>
      serializeReview(
        review,
        { name: authorName },
        { includePrivateFields: false }
      )
    );

    const summary = calculateProductReviewSummary(productId, publicReviews);
    res.json({ summary });
  } catch (error) {
    logError('store.reviews_fetch_failed', error);
    res.status(500).json({
      code: 'REVIEWS_FETCH_ERROR',
      message: 'Unable to load product reviews.',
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
      message: 'Address lookup is temporarily unavailable. Please enter your address manually.',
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
    const rows = await db
      .select()
      .from(addresses)
      .where(eq(addresses.userId, req.auth!.user.id))
      .orderBy(desc(addresses.isDefault), desc(addresses.updatedAt));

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

    const created = await db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: addresses.id })
        .from(addresses)
        .where(eq(addresses.userId, userId));

      const shouldBeDefault = Boolean(parsed.data.isDefault) || existing.length === 0;
      if (shouldBeDefault) {
        await tx
          .update(addresses)
          .set({ isDefault: false, updatedAt: nowIso })
          .where(eq(addresses.userId, userId));
      }

      const [inserted] = await tx
        .insert(addresses)
        .values({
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
        })
        .returning();

      return inserted;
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

    const userId = req.auth!.user.id;
    const [existing] = await db
      .select()
      .from(addresses)
      .where(and(eq(addresses.id, addressId), eq(addresses.userId, userId)))
      .limit(1);

    if (!existing) {
      res.status(404).json({
        code: 'ADDRESS_NOT_FOUND',
        message: 'Address not found.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const updated = await db.transaction(async (tx) => {
      if (parsed.data.isDefault) {
        await tx
          .update(addresses)
          .set({ isDefault: false, updatedAt: nowIso })
          .where(eq(addresses.userId, userId));
      }

      const [row] = await tx
        .update(addresses)
        .set({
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
        })
        .where(and(eq(addresses.id, addressId), eq(addresses.userId, userId)))
        .returning();

      return row;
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

    const [existing] = await db
      .select()
      .from(addresses)
      .where(and(eq(addresses.id, addressId), eq(addresses.userId, userId)))
      .limit(1);

    if (!existing) {
      res.status(404).json({ code: 'ADDRESS_NOT_FOUND', message: 'Address not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx
        .update(addresses)
        .set({ isDefault: false, updatedAt: nowIso })
        .where(eq(addresses.userId, userId));
      await tx
        .update(addresses)
        .set({ isDefault: true, updatedAt: nowIso })
        .where(and(eq(addresses.id, addressId), eq(addresses.userId, userId)));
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

    const [existing] = await db
      .select()
      .from(addresses)
      .where(and(eq(addresses.id, addressId), eq(addresses.userId, userId)))
      .limit(1);

    if (!existing) {
      res.status(404).json({ code: 'ADDRESS_NOT_FOUND', message: 'Address not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx
        .delete(addresses)
        .where(and(eq(addresses.id, addressId), eq(addresses.userId, userId)));

      if (existing.isDefault) {
        const [nextFallback] = await tx
          .select()
          .from(addresses)
          .where(eq(addresses.userId, userId))
          .limit(1);
        if (nextFallback) {
          await tx
            .update(addresses)
            .set({ isDefault: true, updatedAt: nowIso })
            .where(eq(addresses.id, nextFallback.id));
        }
      }
    });

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------------------
// Authenticated Customer Cart Persistence (PostgreSQL cart_items)
// ---------------------------------------------------------------------------

const cartItemInputSchema = z.object({
  productId: z.string().trim().min(1).max(128),
  packSize: z.enum(['50g', '100g', '200g']),
  quantity: z.number().int().min(1).max(25),
});

const putCartSchema = z.object({
  items: z.array(cartItemInputSchema).max(50),
});

async function loadValidatedCartItems(userId: string): Promise<CartItem[]> {
  const rows = await db
    .select({
      productId: cartItems.productId,
      packSize: cartItems.packSize,
      quantity: cartItems.quantity,
      isActive: products.isActive,
      inStock: products.inStock,
      variantAvailable: productVariants.isAvailable,
      stockCount: productVariants.stockCount,
    })
    .from(cartItems)
    .innerJoin(products, eq(cartItems.productId, products.id))
    .innerJoin(
      productVariants,
      and(
        eq(productVariants.productId, cartItems.productId),
        eq(productVariants.packSize, cartItems.packSize)
      )
    )
    .where(eq(cartItems.userId, userId));

  return rows
    .filter((r) => r.isActive && r.inStock && r.variantAvailable && r.stockCount > 0)
    .map((r) => ({
      productId: r.productId,
      packSize: r.packSize as PackSize,
      quantity: Math.min(25, Math.min(r.stockCount, Math.max(1, r.quantity))),
    }));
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

  const productRows = await db.select().from(products).where(eq(products.isActive, true));
  const variantRows = await db.select().from(productVariants);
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

    await db.transaction(async (tx) => {
      await tx.delete(cartItems).where(eq(cartItems.userId, userId));
      for (const item of sanitized) {
        await tx.insert(cartItems).values({
          userId,
          productId: item.productId,
          packSize: item.packSize,
          quantity: item.quantity,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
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

    await db.transaction(async (tx) => {
      await tx.delete(cartItems).where(eq(cartItems.userId, userId));
      for (const item of sanitized) {
        await tx.insert(cartItems).values({
          userId,
          productId: item.productId,
          packSize: item.packSize,
          quantity: item.quantity,
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }
    });

    res.json({ items: sanitized });
  } catch (err) {
    next(err);
  }
});

router.delete('/cart', requireAuth, async (req: AuthRequest, res, next) => {
  try {
    await db.delete(cartItems).where(eq(cartItems.userId, req.auth!.user.id));
    res.json({ ok: true, items: [] });
  } catch (err) {
    next(err);
  }
});

export default router;
