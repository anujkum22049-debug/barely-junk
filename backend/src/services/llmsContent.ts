import type { Product, StoreSettings } from '../../../shared/types.ts';

export interface LlmsContext {
  baseUrl: string;
  settings: StoreSettings;
  products: Product[];
}

const MAJOR_CATEGORIES = [
  {
    name: 'Makhana',
    summary: 'Roasted fox nuts (lotus seeds) in herb and masala seasonings',
  },
  {
    name: 'Chips',
    summary: 'Kettle-cooked potato chips in cold-pressed oil with pink salt',
  },
  {
    name: 'Nuts',
    summary: 'Roasted almonds, cashews, and clean trail blends',
  },
  {
    name: 'Popcorns',
    summary: 'Air-popped golden kernels tossed in Himalayan salt and clean spices',
  },
  {
    name: 'Cookies',
    summary: 'Small-batch oatmeal and choco-chip cookies with zero maida',
  },
  {
    name: 'Namkeen',
    summary: 'Roasted chickpea sev, peanuts, and lentil chaat mixtures',
  },
  {
    name: 'Healthy Snacks',
    summary: 'Everyday guilt-free roasted Indian snacks',
  },
];

function formatPriceRange(product: Product): string {
  const prices = Object.values(product.prices)
    .map((v) => v?.price)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (prices.length === 0) return 'INR pricing on product page';
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  return min === max ? `₹${min}` : `₹${min} – ₹${max}`;
}

export function buildLlmsTxt(ctx: LlmsContext): string {
  const storeName = ctx.settings.storeName || 'Barely Junk';
  const supportEmail = ctx.settings.supportEmail || 'Info.barelyjunk.co@gmail.com';
  const supportPhone = ctx.settings.supportPhone || '+91 8320462841';
  const legalEntity = ctx.settings.legalEntityName?.trim() || '';
  const entityLabel = legalEntity && legalEntity !== storeName ? ` (${legalEntity})` : '';

  const activeProducts = ctx.products.filter((p) => p.isActive !== false);
  const categorySet = new Set<string>(MAJOR_CATEGORIES.map((c) => c.name));
  for (const p of activeProducts) {
    if (p.category) categorySet.add(p.category);
  }

  const lines: string[] = [
    `# ${storeName}`,
    '',
    `> ${storeName}${entityLabel} is an Indian better-for-you snack brand offering roasted makhana, kettle-cooked chips, roasted nuts, cookies, air-popped popcorns, and roasted namkeen mixes made with clean ingredients, zero maida, and zero palm oil.`,
    '',
    `- Website: ${ctx.baseUrl}/`,
    `- Full Catalog Guide for LLMs: ${ctx.baseUrl}/llms-full.txt`,
    `- XML Sitemap: ${ctx.baseUrl}/sitemap.xml`,
    `- Support Email: ${supportEmail}`,
    `- Support Phone: ${supportPhone}`,
    `- Currency & Shipping: INR (₹), delivery across serviceable Indian pincodes`,
    '',
    '## Storefront & Shopping',
    '',
    `- [Home](${ctx.baseUrl}/): Brand overview, hero showcase, and major snack categories`,
    `- [Shop All Snacks](${ctx.baseUrl}/shop): Full browsable snack catalog filtered by category and pack size`,
    `- [Help & Support](${ctx.baseUrl}/support): Shipping, ingredients, allergen FAQs, and customer care`,
    '',
    '## Snack Categories',
    '',
  ];

  for (const cat of categorySet) {
    const known = MAJOR_CATEGORIES.find(
      (entry) => entry.name.toLowerCase() === cat.toLowerCase()
    );
    const desc = known ? known.summary : `Explore ${cat} snacks at ${storeName}`;
    lines.push(
      `- [${cat}](${ctx.baseUrl}/shop?category=${encodeURIComponent(cat)}): ${desc}`
    );
  }

  lines.push('', '## Products', '');

  for (const p of activeProducts) {
    const slugUrl = `${ctx.baseUrl}/product/${encodeURIComponent(p.slug || p.id)}`;
    lines.push(
      `- [${p.name}](${slugUrl}) (${p.category} · ${formatPriceRange(p)}): ${p.shortDescription}`
    );
  }

  lines.push(
    '',
    '## Policies & Trust',
    '',
    `- [Privacy Policy](${ctx.baseUrl}/privacy-policy): Data privacy and account practices`,
    `- [Terms of Service](${ctx.baseUrl}/terms): Storefront terms and conditions`,
    `- [Refund Policy](${ctx.baseUrl}/refund-policy): Returns, damaged-order replacements, and refunds`,
    `- [Shipping Policy](${ctx.baseUrl}/shipping-policy): Dispatch timelines and delivery fees across India`,
    ''
  );

  return lines.join('\n');
}

export function buildLlmsFullTxt(ctx: LlmsContext): string {
  const storeName = ctx.settings.storeName || 'Barely Junk';
  const supportEmail = ctx.settings.supportEmail || 'Info.barelyjunk.co@gmail.com';
  const supportPhone = ctx.settings.supportPhone || '+91 8320462841';
  const legalEntity = ctx.settings.legalEntityName?.trim() || storeName;
  const activeProducts = ctx.products.filter((p) => p.isActive !== false);

  const lines: string[] = [
    `# ${storeName} — Complete Brand & Product Reference`,
    '',
    `> Crafted clean. Zero compromise. Official structured product reference for AI search assistants (ChatGPT, Gemini, Perplexity, Claude) and indexing engines.`,
    '',
    '## Brand Summary',
    `- Brand Name: ${storeName}`,
    `- Legal Entity: ${legalEntity}`,
    `- Canonical Domain: ${ctx.baseUrl}/`,
    `- Core Promise: Clean ingredients, zero maida, zero palm oil, roasted and small-batch seasoned Indian snacks sealed in freshness tubes/canisters.`,
    `- Customer Support: ${supportEmail} | ${supportPhone}`,
    '',
    '## Core FAQs',
    '- Are Barely Junk snacks free from palm oil and maida? Yes, all snacks prioritize clean oils (such as cold-pressed sunflower, rice bran, groundnut, or olive oil) and avoid refined maida and palm oil.',
    '- What pack sizes are available? Most snacks are offered in 50g, 100g, and 200g freshness packs.',
    '- Where does Barely Junk ship? Across serviceable pin codes throughout India with live shipping calculation at checkout.',
    '',
    '## Full Product Catalog',
    '',
  ];

  for (const p of activeProducts) {
    const slugUrl = `${ctx.baseUrl}/product/${encodeURIComponent(p.slug || p.id)}`;
    const packDetails = p.availableSizes
      .map((size) => {
        const tier = p.prices[size];
        return tier ? `${size}: ₹${tier.price} (MRP ₹${tier.mrp})` : size;
      })
      .join(' | ');

    lines.push(
      `### ${p.name}`,
      `- URL: ${slugUrl}`,
      `- Category: ${p.category}${p.subcategory ? ` (${p.subcategory})` : ''}`,
      `- Availability: ${p.inStock ? 'In Stock' : 'Out of Stock'}`,
      `- Pack Sizes & Pricing: ${packDetails}`,
      `- Dietary Tags: ${p.dietary?.join(', ') || 'Vegetarian'}`,
      `- Summary: ${p.fullDescription || p.shortDescription}`,
      `- Ingredients: ${p.ingredients}`,
      ''
    );
  }

  return lines.join('\n');
}
