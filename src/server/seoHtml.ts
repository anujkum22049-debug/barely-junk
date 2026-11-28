import { and, eq, or } from 'drizzle-orm';
import {
  DEFAULT_PUBLIC_LOGO_PATH,
  DEFAULT_PUBLIC_OG_IMAGE_PATH,
  resolvePublicProductOgImage,
  toStaticSeoProducts,
} from '../data/seoCatalog.ts';
import { db, isDatabaseConfigured } from '../db/index.ts';
import { products, productVariants, reviews } from '../db/schema.ts';
import type {
  Product,
  ProductReviewSummary,
  ReviewRating,
  StoreSettings,
} from '../types.ts';
import {
  buildCorePageSeoDescriptor,
  parseLocationToRouteState,
  type PageSeoDescriptor,
} from '../utils/seoDescriptor.ts';
import { serializeProduct } from './serializers.ts';
import { DEFAULT_STORE_SETTINGS, getActiveStoreSettings } from './storeSettings.ts';

const SEO_START_MARKER = '<!-- BARELY_JUNK_SEO_HEAD_START -->';
const SEO_END_MARKER = '<!-- BARELY_JUNK_SEO_HEAD_END -->';
const SAFE_HOST_PATTERN = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/;

export function stripControlChars(value: string): string {
  // Replace newlines/control characters with spaces so attribute or header breakouts cannot occur
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
}

export function escapeHtml(value: string): string {
  return stripControlChars(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function serializeSafeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export interface SeoRequestContext {
  originalUrl?: string;
  path?: string;
  protocol: string;
  get(name: string): string | string[] | undefined;
}

export function resolvePublicOrigin(req: Pick<SeoRequestContext, 'get' | 'protocol'>): string {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // Ignore invalid APP_URL and fall back safely
    }
  }

  const hostHeader = req.get('host');
  const rawHost = stripControlChars(
    Array.isArray(hostHeader) ? hostHeader[0] || '' : hostHeader || ''
  );
  const safeHost = SAFE_HOST_PATTERN.test(rawHost) ? rawHost : 'barelyjunk.in';
  const protocol = req.protocol === 'https' ? 'https' : 'http';
  return `${protocol}://${safeHost}`;
}

function splitUrlPathAndSearch(rawUrl: string): { pathname: string; search: string } {
  const qIndex = rawUrl.indexOf('?');
  const hashIndex = rawUrl.indexOf('#');
  const cleanUrl = hashIndex >= 0 ? rawUrl.slice(0, hashIndex) : rawUrl;
  if (qIndex < 0) {
    return { pathname: cleanUrl || '/', search: '' };
  }
  return {
    pathname: cleanUrl.slice(0, qIndex) || '/',
    search: cleanUrl.slice(qIndex),
  };
}

type DbProductLookupResult =
  | { status: 'found'; product: Product; reviewSummary: ProductReviewSummary | null }
  | { status: 'not_found' }
  | { status: 'unavailable' };

async function fetchActiveProductFromDb(
  slugOrId: string
): Promise<DbProductLookupResult> {
  if (!isDatabaseConfigured()) return { status: 'unavailable' };

  try {
    const [row] = await db
      .select()
      .from(products)
      .where(
        and(
          eq(products.isActive, true),
          or(eq(products.slug, slugOrId), eq(products.id, slugOrId))
        )
      )
      .limit(1);

    if (!row) {
      return { status: 'not_found' };
    }

    const variantRows = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.productId, row.id));

    const rawSerialized = serializeProduct(row, variantRows);
    const serialized: Product = {
      ...rawSerialized,
      image: resolvePublicProductOgImage(rawSerialized.image, rawSerialized.id),
      gallery: rawSerialized.gallery.map((g) =>
        resolvePublicProductOgImage(g, rawSerialized.id)
      ),
    };

    const approvedRatings = await db
      .select({ rating: reviews.rating })
      .from(reviews)
      .where(and(eq(reviews.productId, row.id), eq(reviews.status, 'Approved')));

    const distribution: Record<ReviewRating, number> = {
      5: 0,
      4: 0,
      3: 0,
      2: 0,
      1: 0,
    };
    let ratingSum = 0;
    for (const r of approvedRatings) {
      const star = Math.min(5, Math.max(1, Math.round(r.rating))) as ReviewRating;
      distribution[star] += 1;
      ratingSum += star;
    }

    const totalReviews = approvedRatings.length;
    const reviewSummary: ProductReviewSummary | null =
      totalReviews > 0
        ? {
            productId: row.id,
            averageRating: Math.round((ratingSum / totalReviews) * 10) / 10,
            totalReviews,
            distribution,
            reviews: [],
          }
        : null;

    return { status: 'found', product: serialized, reviewSummary };
  } catch (err) {
    console.warn('[seo] Failed loading live product from PostgreSQL; using fallback:', err);
    return { status: 'unavailable' };
  }
}

export interface ResolvedServerSeo {
  descriptor: PageSeoDescriptor;
  storeName: string;
  googleSiteVerification?: string;
}

export async function resolveServerRouteSeo(
  req: SeoRequestContext
): Promise<ResolvedServerSeo> {
  const origin = resolvePublicOrigin(req);
  const { pathname, search } = splitUrlPathAndSearch(req.originalUrl || req.path || '/');

  let settings: StoreSettings = DEFAULT_STORE_SETTINGS;
  if (isDatabaseConfigured()) {
    try {
      const record = await getActiveStoreSettings();
      settings = record.settings;
    } catch (err) {
      console.warn('[seo] Failed loading store settings; using defaults:', err);
    }
  }

  const staticProducts = toStaticSeoProducts();
  const parsedRoute = parseLocationToRouteState(pathname, search, staticProducts, {
    strictProductMatch: true,
  });

  let routeProducts: Product[] = staticProducts;
  let selectedProductId = parsedRoute.productId;
  let reviewSummary: ProductReviewSummary | null = null;

  if (parsedRoute.page === 'product' && parsedRoute.productSlug) {
    if (isDatabaseConfigured()) {
      const dbMatch = await fetchActiveProductFromDb(parsedRoute.productSlug);
      if (dbMatch.status === 'not_found') {
        routeProducts = [];
        selectedProductId = undefined;
      } else if (dbMatch.status === 'found') {
        routeProducts = [dbMatch.product];
        selectedProductId = dbMatch.product.id;
        reviewSummary = dbMatch.reviewSummary;
      }
    }
  }

  const descriptor = buildCorePageSeoDescriptor({
    page: parsedRoute.page,
    origin,
    products: routeProducts,
    selectedProductId,
    shopCategory: parsedRoute.category ?? 'All',
    searchQuery: parsedRoute.search ?? '',
    storeSettings: settings,
    activeProductReviewSummary: reviewSummary,
    defaultOgImageAsset: DEFAULT_PUBLIC_OG_IMAGE_PATH,
    logoAsset: DEFAULT_PUBLIC_LOGO_PATH,
    strictProductMatch: true,
  });

  const googleSiteVerification =
    (process.env.VITE_GOOGLE_SITE_VERIFICATION || process.env.GOOGLE_SITE_VERIFICATION || '')
      .trim() || undefined;

  return {
    descriptor,
    storeName: settings.storeName || 'Barely Junk',
    googleSiteVerification,
  };
}

export function renderSeoHeadTags(resolved: ResolvedServerSeo): string {
  const { descriptor, storeName, googleSiteVerification } = resolved;

  const lines = [
    `<title>${escapeHtml(descriptor.title)}</title>`,
    `<meta name="description" content="${escapeHtml(descriptor.description)}" />`,
    `<meta name="robots" content="${escapeHtml(descriptor.robots)}" />`,
    `<link rel="canonical" href="${escapeHtml(descriptor.canonicalUrl)}" />`,
    `<meta property="og:site_name" content="${escapeHtml(storeName)}" />`,
    `<meta property="og:type" content="${escapeHtml(descriptor.ogType)}" />`,
    `<meta property="og:title" content="${escapeHtml(descriptor.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(descriptor.description)}" />`,
    `<meta property="og:url" content="${escapeHtml(descriptor.canonicalUrl)}" />`,
    `<meta property="og:image" content="${escapeHtml(descriptor.ogImageUrl)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(descriptor.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(descriptor.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(descriptor.ogImageUrl)}" />`,
  ];

  if (googleSiteVerification) {
    lines.push(
      `<meta name="google-site-verification" content="${escapeHtml(googleSiteVerification)}" />`
    );
  }

  if (descriptor.jsonLd.length > 0) {
    const payload =
      descriptor.jsonLd.length === 1 ? descriptor.jsonLd[0] : descriptor.jsonLd;
    lines.push(
      `<script type="application/ld+json" id="barely-junk-jsonld" data-seo="barely-junk">${serializeSafeJsonLd(payload)}</script>`
    );
  }

  return lines.map((line) => `    ${line}`).join('\n');
}

export function injectSeoIntoHtml(
  templateHtml: string,
  resolved: ResolvedServerSeo
): string {
  const renderedTags = renderSeoHeadTags(resolved);
  const replacementBlock = `${SEO_START_MARKER}\n${renderedTags}\n    ${SEO_END_MARKER}`;

  const markerRegex = new RegExp(
    `${SEO_START_MARKER}[\\s\\S]*?${SEO_END_MARKER}`
  );
  if (markerRegex.test(templateHtml)) {
    return templateHtml.replace(markerRegex, () => replacementBlock);
  }

  // Fallback path if markers are absent: strip prior SEO tags and insert cleanly before </head>
  const stripped = templateHtml
    .replace(/<title>[\s\S]*?<\/title>\s*/gi, '')
    .replace(/<meta\s+name="(?:description|robots|twitter:[^"]+|google-site-verification)"[^>]*>\s*/gi, '')
    .replace(/<meta\s+property="og:[^"]+"[^>]*>\s*/gi, '')
    .replace(/<link\s+rel="canonical"[^>]*>\s*/gi, '')
    .replace(/<script[^>]*id="barely-junk-jsonld"[^>]*>[\s\S]*?<\/script>\s*/gi, '');

  if (/<\/head>/i.test(stripped)) {
    return stripped.replace(/<\/head>/i, `${replacementBlock}\n  </head>`);
  }
  return `${replacementBlock}\n${stripped}`;
}
