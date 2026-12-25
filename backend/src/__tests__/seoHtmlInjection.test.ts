import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../../server.ts';
import {
  escapeHtml,
  injectSeoIntoHtml,
  resolvePublicOrigin,
  resolveServerRouteSeo,
  serializeSafeJsonLd,
  type ResolvedServerSeo,
} from '../services/seoHtml.ts';
import {
  buildRobotsTxt,
  generateSitemapResponse,
  ROBOTS_CACHE_CONTROL,
  SITEMAP_CACHE_CONTROL_FALLBACK,
  SITEMAP_CACHE_CONTROL_LIVE,
} from '../services/sitemap.ts';

const WORKSPACE_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

const ORIGINAL_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  APP_URL: process.env.APP_URL,
  MONGODB_URI: process.env.MONGODB_URI,
  VITE_GOOGLE_SITE_VERIFICATION: process.env.VITE_GOOGLE_SITE_VERIFICATION,
  VITE_BING_SITE_VERIFICATION: process.env.VITE_BING_SITE_VERIFICATION,
  INDEXNOW_KEY: process.env.INDEXNOW_KEY,
  ADMIN_PANEL_PATH: process.env.ADMIN_PANEL_PATH,
};

afterEach(() => {
  for (const [key, val] of Object.entries(ORIGINAL_ENV)) {
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
});

async function withServer(fn: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

function countOccurrences(haystack: string, pattern: RegExp): number {
  return (haystack.match(pattern) ?? []).length;
}

function extractJsonLd(html: string): unknown {
  const match = html.match(
    /<script\s+type="application\/ld\+json"\s+id="barely-junk-jsonld"[^>]*>([\s\S]*?)<\/script>/
  );
  assert.ok(match, 'Expected barely-junk-jsonld script tag in HTML');
  return JSON.parse(match[1]);
}

describe('Server-side HTML SEO metadata injection', () => {
  it('injects homepage SEO metadata and Organization + WebSite JSON-LD without duplicate tags', async () => {
    delete process.env.MONGODB_URI;
    process.env.APP_URL = 'https://barelyjunk.in';

    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') || '', /text\/html/i);
      assert.equal(res.headers.get('x-robots-tag'), null);

      const html = await res.text();
      assert.equal(countOccurrences(html, /<title>/gi), 1);
      assert.equal(countOccurrences(html, /<meta\s+name="description"/gi), 1);
      assert.equal(countOccurrences(html, /<meta\s+name="robots"/gi), 1);
      assert.equal(countOccurrences(html, /<link\s+rel="canonical"/gi), 1);
      assert.equal(countOccurrences(html, /id="barely-junk-jsonld"/gi), 1);

      assert.match(
        html,
        /<title>Barely Junk — Roasted Makhana Chips, Namkeen &amp; Guilt-Free Snacks<\/title>/
      );
      assert.match(html, /<meta name="robots" content="index, follow" \/>/);
      assert.match(html, /<link rel="canonical" href="https:\/\/barelyjunk\.in\/" \/>/);
      assert.match(html, /<meta property="og:url" content="https:\/\/barelyjunk\.in\/" \/>/);

      const ld = extractJsonLd(html) as Array<Record<string, unknown>>;
      assert.equal(Array.isArray(ld), true);
      assert.equal(ld[0]?.['@type'], 'Organization');
      assert.equal(ld[1]?.['@type'], 'WebSite');
    });
  });

  it('injects shop & category SEO metadata and marks search query URLs noindex', async () => {
    delete process.env.MONGODB_URI;
    process.env.APP_URL = 'https://barelyjunk.in';

    await withServer(async (baseUrl) => {
      const shopRes = await fetch(`${baseUrl}/shop`);
      const shopHtml = await shopRes.text();
      assert.equal(shopRes.status, 200);
      assert.match(shopHtml, /<title>Shop Healthy Snacks \| Roasted Makhana, Namkeen &amp; Chips — Barely Junk<\/title>/);
      assert.match(shopHtml, /<link rel="canonical" href="https:\/\/barelyjunk\.in\/shop" \/>/);

      const catRes = await fetch(`${baseUrl}/shop?category=Makhana`);
      const catHtml = await catRes.text();
      assert.equal(catRes.status, 200);
      assert.match(catHtml, /<title>Makhana Snacks Online \| Clean Ingredients — Barely Junk<\/title>/);
      assert.match(
        catHtml,
        /<link rel="canonical" href="https:\/\/barelyjunk\.in\/shop\?category=Makhana" \/>/
      );
      assert.match(catHtml, /<meta name="robots" content="index, follow" \/>/);
      const catLd = extractJsonLd(catHtml) as Array<Record<string, unknown>>;
      assert.equal(catLd.some((item) => item['@type'] === 'BreadcrumbList'), true);

      const searchRes = await fetch(`${baseUrl}/shop?q=spicy`);
      const searchHtml = await searchRes.text();
      assert.equal(searchRes.status, 200);
      assert.equal(searchRes.headers.get('x-robots-tag'), 'noindex, nofollow');
      assert.match(searchHtml, /<meta name="robots" content="noindex, nofollow" \/>/);
      assert.equal(countOccurrences(searchHtml, /id="barely-junk-jsonld"/gi), 0);
    });
  });

  it('injects active product metadata and Product JSON-LD on /product/:slug and blocks unknown slugs with noindex', async () => {
    delete process.env.MONGODB_URI;
    process.env.APP_URL = 'https://barelyjunk.in';

    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/product/makhana-chips-sour-cream-onion`);
      assert.equal(res.status, 200);
      const html = await res.text();

      assert.equal(countOccurrences(html, /<title>/gi), 1);
      assert.match(
        html,
        /<title>Makhana Chips \(Sour Cream &amp; Onion\) \| Makhana — Barely Junk<\/title>/
      );
      assert.match(
        html,
        /<link rel="canonical" href="https:\/\/barelyjunk\.in\/product\/makhana-chips-sour-cream-onion" \/>/
      );
      assert.match(html, /<meta property="og:type" content="product" \/>/);

      const ld = extractJsonLd(html) as Array<Record<string, unknown>>;
      const productLd = ld.find((item) => item['@type'] === 'Product');
      assert.ok(productLd, 'Expected Product JSON-LD schema');
      assert.equal(productLd.name, 'Makhana Chips (Sour Cream & Onion)');
      assert.deepEqual(productLd.offers, {
        '@type': 'AggregateOffer',
        url: 'https://barelyjunk.in/product/makhana-chips-sour-cream-onion',
        priceCurrency: 'INR',
        lowPrice: 59,
        highPrice: 185,
        offerCount: 3,
        availability: 'https://schema.org/InStock',
      });

      const unknownRes = await fetch(`${baseUrl}/product/non-existent-snack-slug`);
      assert.equal(unknownRes.status, 200);
      assert.equal(unknownRes.headers.get('x-robots-tag'), 'noindex, nofollow');
      const unknownHtml = await unknownRes.text();
      assert.match(unknownHtml, /<title>Product Not Found — Barely Junk<\/title>/);
      assert.match(unknownHtml, /<meta name="robots" content="noindex, nofollow" \/>/);
      assert.equal(countOccurrences(unknownHtml, /id="barely-junk-jsonld"/gi), 0);
    });
  });

  it('injects Help & Support FAQPage SEO metadata on /support', async () => {
    delete process.env.MONGODB_URI;
    process.env.APP_URL = 'https://barelyjunk.in';

    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/support`);
      assert.equal(res.status, 200);
      const html = await res.text();
      assert.match(html, /<title>Help &amp; Support \| Barely Junk<\/title>/);
      assert.match(html, /<link rel="canonical" href="https:\/\/barelyjunk\.in\/support" \/>/);
      const ld = extractJsonLd(html) as Array<Record<string, unknown>>;
      assert.equal(ld.some((item) => item['@type'] === 'FAQPage'), true);
    });
  });

  it('preserves strict noindex, nofollow and removes JSON-LD across all private routes', async () => {
    delete process.env.MONGODB_URI;
    process.env.APP_URL = 'https://barelyjunk.in';

    const privatePaths = [
      '/cart',
      '/auth',
      '/checkout',
      '/order-success',
      '/orders',
      '/addresses',
      '/reviews',
      '/account',
    ];

    await withServer(async (baseUrl) => {
      for (const routePath of privatePaths) {
        const res = await fetch(`${baseUrl}${routePath}`);
        assert.equal(res.status, 200, `Expected HTTP 200 for ${routePath}`);
        assert.equal(
          res.headers.get('x-robots-tag'),
          'noindex, nofollow',
          `Expected X-Robots-Tag on ${routePath}`
        );
        const html = await res.text();
        assert.equal(countOccurrences(html, /<title>/gi), 1);
        assert.match(
          html,
          /<meta name="robots" content="noindex, nofollow" \/>/,
          `Expected meta robots noindex on ${routePath}`
        );
        assert.equal(
          countOccurrences(html, /id="barely-junk-jsonld"/gi),
          0,
          `Did not expect JSON-LD on private route ${routePath}`
        );
      }

      // Guessing /admin directly must return real HTTP 404 with noindex/no-store
      for (const probePath of ['/admin', '/admin/', '/admin/orders', '/ADMIN', '/%61dmin']) {
        const probeRes = await fetch(`${baseUrl}${probePath}`, {
          headers: { Accept: 'text/html' },
        });
        assert.equal(probeRes.status, 404, `Expected HTTP 404 for ${probePath}`);
        assert.equal(probeRes.headers.get('x-robots-tag'), 'noindex, nofollow');
        assert.match(probeRes.headers.get('cache-control') || '', /no-store/);
      }
    });
  });

  it('returns 404 for missing static asset paths instead of serving SPA HTML', async () => {
    delete process.env.MONGODB_URI;

    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/assets/non-existent-bundle.js`);
      assert.equal(res.status, 404);
    });
  });

  it('serves Google & Bing verification meta tags, llms.txt, llms-full.txt, IndexNow key, and enriched sitemap/robots', async () => {
    delete process.env.MONGODB_URI;
    process.env.APP_URL = 'https://barelyjunk.in';
    process.env.VITE_GOOGLE_SITE_VERIFICATION = 'gsc-verify-token-123';
    process.env.VITE_BING_SITE_VERIFICATION = 'bing-verify-token-456';
    process.env.INDEXNOW_KEY = 'barelyjunkindexnowkey99';

    await withServer(async (baseUrl) => {
      const homeRes = await fetch(`${baseUrl}/`);
      assert.equal(homeRes.status, 200);
      const html = await homeRes.text();
      assert.match(html, /<meta name="google-site-verification" content="gsc-verify-token-123" \/>/);
      assert.match(html, /<meta name="msvalidate\.01" content="bing-verify-token-456" \/>/);
      assert.match(html, /<meta property="og:locale" content="en_IN" \/>/);
      assert.match(html, /<meta property="og:image:alt"/);
      assert.match(html, /<link rel="alternate" type="text\/markdown" title="Barely Junk LLMs Guide" href="https:\/\/barelyjunk\.in\/llms\.txt" \/>/);

      const llmsRes = await fetch(`${baseUrl}/llms.txt`);
      assert.equal(llmsRes.status, 200);
      const llmsText = await llmsRes.text();
      assert.match(llmsText, /^# Barely Junk/m);
      assert.match(llmsText, /https:\/\/barelyjunk\.in\/llms-full\.txt/);
      assert.match(llmsText, /Makhana/);

      const llmsFullRes = await fetch(`${baseUrl}/llms-full.txt`);
      assert.equal(llmsFullRes.status, 200);
      const llmsFullText = await llmsFullRes.text();
      assert.match(llmsFullText, /Full Product Catalog/);
      assert.match(llmsFullText, /Ingredients:/);

      const indexNowRes = await fetch(`${baseUrl}/barelyjunkindexnowkey99.txt`);
      assert.equal(indexNowRes.status, 200);
      assert.equal(await indexNowRes.text(), 'barelyjunkindexnowkey99');

      const robotsRes = await fetch(`${baseUrl}/robots.txt`);
      assert.equal(robotsRes.status, 200);
      const robotsTxt = await robotsRes.text();
      assert.match(robotsTxt, /User-agent: OAI-SearchBot/);
      assert.match(robotsTxt, /User-agent: Google-Extended/);
      assert.match(robotsTxt, /User-agent: Bingbot/);

      const sitemapRes = await fetch(`${baseUrl}/sitemap.xml`);
      assert.equal(sitemapRes.status, 200);
      assert.equal(sitemapRes.headers.get('cache-control'), SITEMAP_CACHE_CONTROL_FALLBACK);
      const sitemapXml = await sitemapRes.text();
      assert.match(sitemapXml, /https:\/\/barelyjunk\.in\/shop\?category=Popcorn<\/loc>/);
      assert.equal(sitemapXml.includes('Popcorns'), false);
      assert.match(sitemapXml, /https:\/\/barelyjunk\.in\/shop\?category=Cookies/);
      assert.match(sitemapXml, /https:\/\/barelyjunk\.in\/shop\?category=Namkeen/);

      const gscRes = await fetch(`${baseUrl}/google77045d154f5d4dbd.html`);
      assert.equal(gscRes.status, 200);
      assert.match(gscRes.headers.get('content-type') || '', /text\/html/i);
      assert.equal(
        (await gscRes.text()).trim(),
        'google-site-verification: google77045d154f5d4dbd.html'
      );
    });
  });
});

describe('HTML and JSON-LD XSS escaping & origin hardening', () => {
  it('escapes script breakout and HTML attribute payloads safely', () => {
    const evilTitle = `Chips " onmouseover="alert(1)" <script>alert(1)</script>`;
    const escaped = escapeHtml(evilTitle);
    assert.equal(escaped.includes('<'), false);
    assert.equal(escaped.includes('>'), false);
    assert.equal(escaped.includes('"'), false);

    const payload = {
      name: 'Makhana </script><script>alert("xss")</script>',
      description: 'Clean & Crisp > Fresh',
    };
    const safeJson = serializeSafeJsonLd(payload);
    assert.equal(safeJson.includes('</script>'), false);
    assert.equal(safeJson.includes('<'), false);
    assert.equal(safeJson.includes('>'), false);
    assert.equal(safeJson.includes('&'), false);
    assert.deepEqual(JSON.parse(safeJson), payload);

    const resolved: ResolvedServerSeo = {
      storeName: 'Barely "Junk"',
      descriptor: {
        title: evilTitle,
        description: 'Line1\r\nLine2 <script>bad()</script>',
        robots: 'index, follow',
        canonicalUrl: 'https://barelyjunk.in/product/test',
        ogType: 'product',
        ogImageUrl: 'https://barelyjunk.in/assets/aistudio/image_c9fa93eb.png',
        jsonLd: [payload],
      },
    };

    const templateWithoutMarkers =
      '<html><head><title>Old</title><meta name="description" content="Old" /></head><body><div id="root"></div></body></html>';
    const injected = injectSeoIntoHtml(templateWithoutMarkers, resolved);
    assert.equal(countOccurrences(injected, /<title>/gi), 1);
    assert.equal(countOccurrences(injected, /<meta\s+name="description"/gi), 1);
    assert.equal(injected.includes('<script>alert(1)</script>'), false);
    assert.equal(injected.includes('</script><script>'), false);
  });

  it('rejects malicious Host headers when APP_URL is unset', () => {
    delete process.env.APP_URL;
    const origin = resolvePublicOrigin({
      protocol: 'https',
      get: () => 'evil.com"><script>alert(1)</script>',
    });
    assert.equal(origin, 'https://barelyjunk.tech');
  });
});

describe('SEO audit remediation checks (robots, sitemap, admin SSR, 404, categories, social meta)', () => {
  it('keeps dynamic and static robots.txt aligned in a single RFC 9309 group with Cache-Control', async () => {
    delete process.env.MONGODB_URI;
    process.env.APP_URL = 'https://barelyjunk.tech';

    const staticRobots = await fs.readFile(
      path.join(WORKSPACE_ROOT, 'frontend', 'public', 'robots.txt'),
      'utf-8'
    );
    const generated = buildRobotsTxt({ baseUrl: 'https://barelyjunk.tech' });
    assert.equal(staticRobots, generated);

    // Ensure no bot-specific Allow-only block breaks inheritance of Disallow rules
    const blocks = staticRobots
      .trim()
      .split(/\n\s*\n/)
      .filter((b) => /User-agent:/i.test(b));
    assert.equal(blocks.length, 1, 'All crawlers must share one RFC 9309 group');

    for (const bot of [
      '*',
      'Googlebot',
      'Bingbot',
      'OAI-SearchBot',
      'GPTBot',
      'Google-Extended',
      'ClaudeBot',
      'PerplexityBot',
    ]) {
      assert.match(blocks[0], new RegExp(`^User-agent: ${bot.replace('*', '\\*')}$`, 'm'));
    }
    for (const disallowed of [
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
    ]) {
      assert.match(blocks[0], new RegExp(`^Disallow: ${disallowed}$`, 'm'));
    }

    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/robots.txt`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), ROBOTS_CACHE_CONTROL);
      assert.equal(await res.text(), staticRobots);
    });
  });

  it('produces strict noindex neutral SSR HTML without canonical or JSON-LD for secret admin paths', async () => {
    delete process.env.MONGODB_URI;
    process.env.APP_URL = 'https://barelyjunk.tech';
    process.env.ADMIN_PANEL_PATH = '/ops-portal-secret-7391';

    for (const adminRoute of ['/ops-portal-secret-7391', '/ops-portal-secret-7391/orders']) {
      const resolved = await resolveServerRouteSeo({
        originalUrl: adminRoute,
        path: adminRoute,
        protocol: 'https',
        get: () => 'barelyjunk.tech',
      });
      assert.equal(resolved.descriptor.robots, 'noindex, nofollow');
      assert.equal(resolved.descriptor.canonicalUrl, '');
      assert.deepEqual(resolved.descriptor.jsonLd, []);

      const html = injectSeoIntoHtml(
        '<!doctype html><html><head><!-- BARELY_JUNK_SEO_HEAD_START --><meta name="robots" content="index, follow" /><link rel="canonical" href="https://barelyjunk.tech/" /><!-- BARELY_JUNK_SEO_HEAD_END --></head><body></body></html>',
        resolved
      );
      assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/);
      assert.equal(html.includes('index, follow'), false);
      assert.equal(/<link\s+rel="canonical"/i.test(html), false);
      assert.equal(/property="og:url"/i.test(html), false);
      assert.equal(html.includes('barely-junk-jsonld'), false);
      assert.equal(/admin console/i.test(html), false);
      assert.equal(html.includes('ops-portal-secret-7391'), false);
    }
  });

  it('returns HTTP 404 with noindex, nofollow, no canonical, and no JSON-LD for unknown frontend routes', async () => {
    delete process.env.MONGODB_URI;
    process.env.APP_URL = 'https://barelyjunk.tech';

    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/this-page-does-not-exist-987`);
      assert.equal(res.status, 404);
      assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
      const html = await res.text();
      assert.match(html, /<title>Page Not Found \| Barely Junk<\/title>/);
      assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/);
      assert.equal(html.includes('index, follow'), false);
      assert.equal(/<link\s+rel="canonical"/i.test(html), false);
      assert.equal(/property="og:url"/i.test(html), false);
      assert.equal(html.includes('barely-junk-jsonld'), false);
    });
  });

  it('validates /shop?category=... against known active categories and noindexes invalid categories', async () => {
    delete process.env.MONGODB_URI;
    process.env.APP_URL = 'https://barelyjunk.in';

    await withServer(async (baseUrl) => {
      const validPopcorn = await fetch(`${baseUrl}/shop?category=popcorn`);
      assert.equal(validPopcorn.status, 200);
      assert.equal(validPopcorn.headers.get('x-robots-tag'), null);
      const validHtml = await validPopcorn.text();
      assert.match(validHtml, /<meta name="robots" content="index, follow" \/>/);
      assert.match(
        validHtml,
        /<link rel="canonical" href="https:\/\/barelyjunk\.in\/shop\?category=Popcorn" \/>/
      );

      const invalidRes = await fetch(`${baseUrl}/shop?category=FakeSpamCategory999`);
      assert.equal(invalidRes.status, 200);
      assert.equal(invalidRes.headers.get('x-robots-tag'), 'noindex, nofollow');
      const invalidHtml = await invalidRes.text();
      assert.match(invalidHtml, /<meta name="robots" content="noindex, nofollow" \/>/);
      assert.match(invalidHtml, /<link rel="canonical" href="https:\/\/barelyjunk\.in\/shop" \/>/);
      assert.equal(invalidHtml.includes('FakeSpamCategory999'), false);
      assert.equal(countOccurrences(invalidHtml, /id="barely-junk-jsonld"/gi), 0);
    });
  });

  it('handles sitemap active products, zero active products, DB error, and prod unconfigured without stale sample URLs', async () => {
    // 1. Live active products (including Popcorn deduplication and custom category)
    const live = await generateSitemapResponse({
      baseUrl: 'https://barelyjunk.tech',
      dbConfigured: true,
      isProduction: true,
      fetchActiveProducts: async () => [
        { slug: 'classic-salted-popcorn', category: 'Popcorn', updatedAt: '2026-12-20T10:00:00.000Z' },
        { slug: 'cheese-popcorn', category: 'popcorn', updatedAt: '2026-12-21T10:00:00.000Z' },
        { slug: 'roasted-almond-mix', category: 'Nuts', updatedAt: '2026-12-22T10:00:00.000Z' },
      ],
    });
    assert.equal(live.source, 'database');
    assert.equal(live.cacheControl, SITEMAP_CACHE_CONTROL_LIVE);
    assert.match(live.xml, /<loc>https:\/\/barelyjunk\.tech\/product\/classic-salted-popcorn<\/loc>/);
    assert.match(live.xml, /<lastmod>2026-12-20<\/lastmod>/);
    assert.match(live.xml, /<loc>https:\/\/barelyjunk\.tech\/shop\?category=Popcorn<\/loc>/);
    assert.equal(live.xml.includes('category=popcorn'), false);
    assert.equal(live.xml.includes('Popcorns'), false);
    assert.equal(live.xml.includes('makhana-chips-sour-cream-onion'), false);

    // 2. DB succeeds with zero active products -> NO stale sample products or empty categories
    const empty = await generateSitemapResponse({
      baseUrl: 'https://barelyjunk.tech',
      dbConfigured: true,
      isProduction: true,
      fetchActiveProducts: async () => [],
    });
    assert.equal(empty.source, 'database');
    assert.equal(empty.cacheControl, SITEMAP_CACHE_CONTROL_LIVE);
    assert.match(empty.xml, /<loc>https:\/\/barelyjunk\.tech\/<\/loc>/);
    assert.match(empty.xml, /<loc>https:\/\/barelyjunk\.tech\/shop<\/loc>/);
    assert.equal(empty.xml.includes('/product/'), false);
    assert.equal(empty.xml.includes('?category='), false);

    // 3. DB throws error -> NO stale sample products, no-store cache
    let loggedError = false;
    const outage = await generateSitemapResponse({
      baseUrl: 'https://barelyjunk.tech',
      dbConfigured: true,
      isProduction: true,
      fetchActiveProducts: async () => {
        throw new Error('Replica set unreachable');
      },
      onDbError: () => {
        loggedError = true;
      },
    });
    assert.equal(loggedError, true);
    assert.equal(outage.source, 'fallback_static_only');
    assert.equal(outage.cacheControl, SITEMAP_CACHE_CONTROL_FALLBACK);
    assert.equal(outage.xml.includes('/product/'), false);
    assert.equal(outage.xml.includes('?category='), false);

    // 4. Production with DB unconfigured -> NO misleading sample product URLs
    const prodUnconfigured = await generateSitemapResponse({
      baseUrl: 'https://barelyjunk.tech',
      dbConfigured: false,
      isProduction: true,
      fetchActiveProducts: async () => [],
    });
    assert.equal(prodUnconfigured.source, 'fallback_static_only');
    assert.equal(prodUnconfigured.cacheControl, SITEMAP_CACHE_CONTROL_FALLBACK);
    assert.equal(prodUnconfigured.xml.includes('/product/'), false);
    assert.equal(prodUnconfigured.xml.includes('?category='), false);
  });

  it('masks og:* and twitter:* metadata in SeoHead.tsx on unauthorized admin paths and uses Popcorn in static SEO files', async () => {
    const seoHeadSource = await fs.readFile(
      path.join(WORKSPACE_ROOT, 'frontend', 'src', 'components', 'SeoHead.tsx'),
      'utf-8'
    );
    assert.match(seoHeadSource, /upsertMetaTag\('property', 'og:title', resolvedTitle\)/);
    assert.match(seoHeadSource, /upsertMetaTag\('property', 'og:description', resolvedDescription\)/);
    assert.match(seoHeadSource, /upsertMetaTag\('name', 'twitter:title', resolvedTitle\)/);
    assert.match(seoHeadSource, /upsertMetaTag\('name', 'twitter:description', resolvedDescription\)/);
    assert.match(seoHeadSource, /upsertMetaTag\('property', 'og:image:alt', resolvedTitle\)/);
    assert.match(seoHeadSource, /upsertMetaTag\('name', 'twitter:image:alt', resolvedTitle\)/);
    assert.match(seoHeadSource, /removeCanonicalLink\(\)/);
    assert.match(seoHeadSource, /removeMetaTag\('property', 'og:url'\)/);
    assert.match(seoHeadSource, /syncJsonLdScript\(isUnauthorizedAdminPath \? \[\] : descriptor\.jsonLd\)/);

    const staticSitemap = await fs.readFile(
      path.join(WORKSPACE_ROOT, 'frontend', 'public', 'sitemap.xml'),
      'utf-8'
    );
    assert.match(staticSitemap, /shop\?category=Popcorn<\/loc>/);
    assert.equal(staticSitemap.includes('Popcorns'), false);

    const staticLlms = await fs.readFile(
      path.join(WORKSPACE_ROOT, 'frontend', 'public', 'llms.txt'),
      'utf-8'
    );
    assert.match(staticLlms, /shop\?category=Popcorn\)/);
    assert.equal(staticLlms.includes('shop?category=Popcorns'), false);
  });
});
