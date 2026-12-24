import type { Product, StoreSettings } from '../types.ts';
import {
  isProductAvailable,
  sortProductsInStockFirst,
} from '../../../shared/catalogInterleave.ts';
import { sanitizeSafeImageValue } from '../utils/imageValidation.ts';

export const PUBLIC_CATALOG_CACHE_KEY = 'barely_junk_public_catalog_v1';
export const PUBLIC_CATALOG_CACHE_VERSION = 1;
export const PUBLIC_CATALOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const PUBLIC_CATALOG_STALE_MS = 15 * 60 * 1000;

export interface PublicCatalogSnapshot {
  version: number;
  updatedAt: number;
  products: Product[];
  storeSettings?: StoreSettings;
  cashfreeConfigured?: boolean;
}

function getSafeStorage(storage?: Storage): Storage | null {
  if (storage) return storage;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function sanitizeCachedProduct(raw: unknown): Product | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as Product;
  if (
    typeof candidate.id !== 'string' ||
    !candidate.id.trim() ||
    typeof candidate.name !== 'string' ||
    !candidate.name.trim() ||
    typeof candidate.category !== 'string' ||
    !candidate.prices ||
    typeof candidate.prices !== 'object' ||
    !Array.isArray(candidate.availableSizes) ||
    candidate.availableSizes.length === 0
  ) {
    return null;
  }
  if (candidate.isActive === false) {
    return null;
  }

  const safeImage = sanitizeSafeImageValue(
    typeof candidate.image === 'string' ? candidate.image : '',
    '/assets/products/makhana-bowl.jpg'
  );
  const safeGallery = Array.isArray(candidate.gallery)
    ? candidate.gallery.map((g) => sanitizeSafeImageValue(String(g ?? ''), safeImage))
    : [safeImage];

  const rawProductLineImage =
    typeof candidate.productLineImage === 'string' ? candidate.productLineImage.trim() : '';
  const safeProductLineImage = rawProductLineImage
    ? sanitizeSafeImageValue(rawProductLineImage, '')
    : '';

  return {
    id: candidate.id,
    slug: candidate.slug || candidate.id,
    name: candidate.name,
    shortName: candidate.shortName || candidate.name,
    category: candidate.category,
    subcategory: candidate.subcategory,
    inStock: isProductAvailable(candidate),
    isActive: true,
    shortDescription: typeof candidate.shortDescription === 'string' ? candidate.shortDescription : '',
    fullDescription: typeof candidate.fullDescription === 'string' ? candidate.fullDescription : '',
    ingredients: typeof candidate.ingredients === 'string' ? candidate.ingredients : '',
    image: safeImage,
    ...(safeProductLineImage ? { productLineImage: safeProductLineImage } : {}),
    gallery: safeGallery,
    prices: candidate.prices,
    availableSizes: candidate.availableSizes,
    defaultSize: candidate.defaultSize || candidate.availableSizes[0],
    isBestSeller: Boolean(candidate.isBestSeller),
    isNew: Boolean(candidate.isNew),
    popularityScore:
      typeof candidate.popularityScore === 'number' ? candidate.popularityScore : 0,
    dietary: Array.isArray(candidate.dietary) ? candidate.dietary : [],
    nutrition: Array.isArray(candidate.nutrition) ? candidate.nutrition : [],
    variantStock: candidate.variantStock,
    variantAvailability: candidate.variantAvailability,
    averageRating:
      typeof candidate.averageRating === 'number' && Number.isFinite(candidate.averageRating)
        ? Math.max(0, Math.min(5, candidate.averageRating))
        : 0,
    reviewCount:
      typeof candidate.reviewCount === 'number' && Number.isFinite(candidate.reviewCount)
        ? Math.max(0, Math.floor(candidate.reviewCount))
        : 0,
  };
}

function sanitizeCachedStoreSettings(raw: unknown): StoreSettings | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const s = raw as Record<string, unknown>;
  if (typeof s.storeName !== 'string' || !s.storeName.trim()) {
    return undefined;
  }
  return {
    storeName: s.storeName,
    supportEmail: typeof s.supportEmail === 'string' ? s.supportEmail : 'Info.barelyjunk.co@gmail.com',
    supportPhone: typeof s.supportPhone === 'string' ? s.supportPhone : '+91 8320462841',
    supportHours: typeof s.supportHours === 'string' ? s.supportHours : 'Everyday · 9:00 AM – 9:00 PM',
    deliveryFeeRupees: typeof s.deliveryFeeRupees === 'number' ? s.deliveryFeeRupees : 40,
    freeDeliveryThresholdRupees:
      typeof s.freeDeliveryThresholdRupees === 'number' ? s.freeDeliveryThresholdRupees : 299,
    handlingFeeRupees: typeof s.handlingFeeRupees === 'number' ? s.handlingFeeRupees : 2,
    minOrderValueRupees: typeof s.minOrderValueRupees === 'number' ? s.minOrderValueRupees : 0,
    onlineReservationTtlMinutes:
      typeof s.onlineReservationTtlMinutes === 'number' ? s.onlineReservationTtlMinutes : 15,
    lowStockThreshold: typeof s.lowStockThreshold === 'number' ? s.lowStockThreshold : 10,
    estimatedDispatchHours:
      typeof s.estimatedDispatchHours === 'number' ? s.estimatedDispatchHours : 24,
    enableOnlinePayment: typeof s.enableOnlinePayment === 'boolean' ? s.enableOnlinePayment : true,
    isStoreOpen: typeof s.isStoreOpen === 'boolean' ? s.isStoreOpen : true,
    closureNotice: typeof s.closureNotice === 'string' ? s.closureNotice : '',
    legalEntityName: typeof s.legalEntityName === 'string' ? s.legalEntityName : '',
    businessAddress: typeof s.businessAddress === 'string' ? s.businessAddress : '',
    gstin: typeof s.gstin === 'string' ? s.gstin : '',
    fssaiLicense: typeof s.fssaiLicense === 'string' ? s.fssaiLicense : '',
    grievanceOfficerName:
      typeof s.grievanceOfficerName === 'string' ? s.grievanceOfficerName : '',
    grievanceOfficerEmail:
      typeof s.grievanceOfficerEmail === 'string' ? s.grievanceOfficerEmail : '',
    gstEnabled: typeof s.gstEnabled === 'boolean' ? s.gstEnabled : false,
    gstRatePercent: typeof s.gstRatePercent === 'number' ? s.gstRatePercent : 0,
    hsnCode: typeof s.hsnCode === 'string' ? s.hsnCode : '',
    pricesIncludeGst: typeof s.pricesIncludeGst === 'boolean' ? s.pricesIncludeGst : true,
    serviceabilityMode:
      s.serviceabilityMode === 'allowlist' || s.serviceabilityMode === 'blocklist'
        ? s.serviceabilityMode
        : 'all',
    serviceablePincodesText:
      typeof s.serviceablePincodesText === 'string' ? s.serviceablePincodesText : '',
    updatedAt: typeof s.updatedAt === 'string' ? s.updatedAt : undefined,
  };
}

export function readPublicCatalogCache(
  storage?: Storage,
  nowMs: number = Date.now()
): PublicCatalogSnapshot | null {
  const store = getSafeStorage(storage);
  if (!store) return null;

  try {
    const raw = store.getItem(PUBLIC_CATALOG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PublicCatalogSnapshot> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== PUBLIC_CATALOG_CACHE_VERSION ||
      typeof parsed.updatedAt !== 'number' ||
      !Number.isFinite(parsed.updatedAt)
    ) {
      store.removeItem(PUBLIC_CATALOG_CACHE_KEY);
      return null;
    }

    if (nowMs - parsed.updatedAt > PUBLIC_CATALOG_MAX_AGE_MS || parsed.updatedAt > nowMs + 60_000) {
      store.removeItem(PUBLIC_CATALOG_CACHE_KEY);
      return null;
    }

    const sanitizedProducts = Array.isArray(parsed.products)
      ? sortProductsInStockFirst(
          parsed.products
            .map(sanitizeCachedProduct)
            .filter((item): item is Product => item !== null)
        )
      : [];

    if (sanitizedProducts.length === 0 && !parsed.storeSettings) {
      return null;
    }

    return {
      version: PUBLIC_CATALOG_CACHE_VERSION,
      updatedAt: parsed.updatedAt,
      products: sanitizedProducts,
      storeSettings: sanitizeCachedStoreSettings(parsed.storeSettings),
      cashfreeConfigured:
        typeof parsed.cashfreeConfigured === 'boolean'
          ? parsed.cashfreeConfigured
          : undefined,
    };
  } catch {
    return null;
  }
}

export function writePublicCatalogCache(
  patch: {
    products?: Product[];
    storeSettings?: StoreSettings;
    cashfreeConfigured?: boolean;
  },
  storage?: Storage,
  nowMs: number = Date.now()
): PublicCatalogSnapshot | null {
  const store = getSafeStorage(storage);
  if (!store) return null;

  try {
    const existing = readPublicCatalogCache(store, nowMs);
    const nextProducts = patch.products
      ? sortProductsInStockFirst(
          patch.products
            .map(sanitizeCachedProduct)
            .filter((item): item is Product => item !== null)
        )
      : existing?.products ?? [];

    const nextSettings = patch.storeSettings
      ? sanitizeCachedStoreSettings(patch.storeSettings)
      : existing?.storeSettings;

    const snapshot: PublicCatalogSnapshot = {
      version: PUBLIC_CATALOG_CACHE_VERSION,
      updatedAt: nowMs,
      products: nextProducts,
      storeSettings: nextSettings,
      cashfreeConfigured:
        typeof patch.cashfreeConfigured === 'boolean'
          ? patch.cashfreeConfigured
          : existing?.cashfreeConfigured,
    };

    store.setItem(PUBLIC_CATALOG_CACHE_KEY, JSON.stringify(snapshot));
    return snapshot;
  } catch {
    return null;
  }
}

export function formatCachedTimestamp(timestampMs: number | null): string {
  if (!timestampMs || !Number.isFinite(timestampMs)) return '';
  try {
    return new Date(timestampMs).toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}
