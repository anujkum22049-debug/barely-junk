import { SEO_STATIC_PRODUCTS } from '../../../shared/seoCatalog.ts';

export const STATIC_SITEMAP_ROUTES: ReadonlyArray<{
  path: string;
  changefreq: string;
  priority: string;
}> = [
  { path: '/', changefreq: 'weekly', priority: '1.0' },
  { path: '/shop', changefreq: 'daily', priority: '0.9' },
  { path: '/support', changefreq: 'monthly', priority: '0.6' },
  { path: '/privacy-policy', changefreq: 'monthly', priority: '0.5' },
  { path: '/terms', changefreq: 'monthly', priority: '0.5' },
  { path: '/refund-policy', changefreq: 'monthly', priority: '0.5' },
  { path: '/shipping-policy', changefreq: 'monthly', priority: '0.5' },
];

export const FALLBACK_CORE_CATEGORIES: readonly string[] = [
  'Makhana',
  'Chips',
  'Nuts',
  'Popcorn',
  'Cookies',
  'Namkeen',
];

export interface SitemapProductItem {
  slug?: string | null;
  category?: string | null;
  updatedAt?: string | null;
}

export interface BuildRobotsTxtOptions {
  baseUrl: string;
}

export const ROBOTS_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';
export const SITEMAP_CACHE_CONTROL_LIVE = 'public, max-age=300, stale-while-revalidate=600';
export const SITEMAP_CACHE_CONTROL_FALLBACK = 'no-store';

export const ROBOTS_USER_AGENTS: readonly string[] = [
  '*',
  'Googlebot',
  'Bingbot',
  'OAI-SearchBot',
  'GPTBot',
  'Google-Extended',
  'ClaudeBot',
  'PerplexityBot',
];

export const ROBOTS_ALLOW_PATHS: readonly string[] = [
  '/',
  '/shop',
  '/product/',
  '/support',
  '/llms.txt',
  '/llms-full.txt',
];

export const ROBOTS_DISALLOW_PATHS: readonly string[] = [
  '/cart',
  '/auth',
  '/checkout',
  '/order-success',
  '/orders',
  '/reorder',
  '/addresses',
  '/reviews',
  '/account',
  '/api/',
];

/**
 * Generates RFC 9309 compliant robots.txt where all listed user agents share
 * a single group so crawler-specific sections cannot bypass Disallow rules.
 */
export function buildRobotsTxt(options: BuildRobotsTxtOptions): string {
  const cleanBase = options.baseUrl.replace(/\/+$/, '');
  const lines = [
    ...ROBOTS_USER_AGENTS.map((ua) => `User-agent: ${ua}`),
    ...ROBOTS_ALLOW_PATHS.map((p) => `Allow: ${p}`),
    ...ROBOTS_DISALLOW_PATHS.map((p) => `Disallow: ${p}`),
    '',
    `Sitemap: ${cleanBase}/sitemap.xml`,
  ];
  return `${lines.join('\n')}\n`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeLastModDate(raw: string | null | undefined): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const candidate = raw.trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(candidate) ? candidate : undefined;
}

export interface GenerateSitemapResult {
  xml: string;
  cacheControl: string;
  source: 'database' | 'fallback_static_only' | 'fallback_dev_sample';
}

export interface LoadSitemapParams {
  baseUrl: string;
  dbConfigured: boolean;
  isProduction: boolean;
  fetchActiveProducts: () => Promise<SitemapProductItem[]>;
  onDbError?: (err: unknown) => void;
}

export function buildSitemapXml(
  baseUrl: string,
  catalogItems: readonly SitemapProductItem[],
  categories: readonly string[] = []
): string {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const entries = new Map<
    string,
    { loc: string; changefreq: string; priority: string; lastmod?: string }
  >();
  const seenCategoryKeys = new Set<string>();

  const addEntry = (routePath: string, changefreq: string, priority: string, lastmod?: string) => {
    const loc = `${cleanBase}${routePath}`;
    if (!entries.has(loc)) {
      entries.set(loc, { loc, changefreq, priority, lastmod });
    }
  };

  const addCategoryEntry = (rawCategory: string | null | undefined, priority: string) => {
    const trimmed = typeof rawCategory === 'string' ? rawCategory.trim() : '';
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seenCategoryKeys.has(key)) return;
    seenCategoryKeys.add(key);
    addEntry(`/shop?category=${encodeURIComponent(trimmed)}`, 'weekly', priority);
  };

  for (const staticRoute of STATIC_SITEMAP_ROUTES) {
    addEntry(staticRoute.path, staticRoute.changefreq, staticRoute.priority);
  }

  for (const category of categories) {
    addCategoryEntry(category, '0.8');
  }

  for (const item of catalogItems) {
    if (item.category) {
      addCategoryEntry(item.category, '0.75');
    }
    const slug = typeof item.slug === 'string' ? item.slug.trim() : '';
    if (slug) {
      addEntry(
        `/product/${encodeURIComponent(slug)}`,
        'weekly',
        '0.8',
        normalizeLastModDate(item.updatedAt)
      );
    }
  }

  const urlBlocks = Array.from(entries.values())
    .map((entry) => {
      const lastmodTag = entry.lastmod ? `\n    <lastmod>${escapeXml(entry.lastmod)}</lastmod>` : '';
      return `  <url>\n    <loc>${escapeXml(entry.loc)}</loc>${lastmodTag}\n    <changefreq>${entry.changefreq}</changefreq>\n    <priority>${entry.priority}</priority>\n  </url>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urlBlocks}\n</urlset>\n`;
}

/**
 * Generates sitemap.xml with strict fallback discipline:
 * - When DB is configured and responds (even with 0 active products), uses DB records ONLY.
 * - When DB is configured and errors, or in production without DB, emits only guaranteed static routes.
 * - In non-production without DB configured, emits static core categories (Popcorn, not Popcorns) and sample products.
 */
export async function generateSitemapResponse(
  params: LoadSitemapParams
): Promise<GenerateSitemapResult> {
  if (params.dbConfigured) {
    try {
      const dbProducts = await params.fetchActiveProducts();
      return {
        xml: buildSitemapXml(params.baseUrl, dbProducts, []),
        cacheControl: SITEMAP_CACHE_CONTROL_LIVE,
        source: 'database',
      };
    } catch (err) {
      params.onDbError?.(err);
      return {
        xml: buildSitemapXml(params.baseUrl, [], []),
        cacheControl: SITEMAP_CACHE_CONTROL_FALLBACK,
        source: 'fallback_static_only',
      };
    }
  }

  if (params.isProduction) {
    return {
      xml: buildSitemapXml(params.baseUrl, [], []),
      cacheControl: SITEMAP_CACHE_CONTROL_FALLBACK,
      source: 'fallback_static_only',
    };
  }

  const fallbackProducts = SEO_STATIC_PRODUCTS.map((p) => ({
    slug: p.slug,
    category: p.category,
  }));
  return {
    xml: buildSitemapXml(params.baseUrl, fallbackProducts, FALLBACK_CORE_CATEGORIES),
    cacheControl: SITEMAP_CACHE_CONTROL_FALLBACK,
    source: 'fallback_dev_sample',
  };
}
