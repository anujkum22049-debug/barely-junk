import { DEFAULT_PUBLIC_LOGO_PATH, DEFAULT_PUBLIC_OG_IMAGE_PATH } from './seoCatalog.ts';
import type {
  PageRoute,
  Product,
  ProductCategory,
  ProductReviewSummary,
  StoreSettings,
} from './types.ts';

export interface ParsedRouteLocation {
  page: PageRoute;
  productId?: string;
  productSlug?: string;
  category?: ProductCategory | 'All';
  search?: string;
  isNotFound?: boolean;
}

const STATIC_ROUTE_TO_PATH: Record<Exclude<PageRoute, 'product'>, string> = {
  home: '/',
  shop: '/shop',
  cart: '/cart',
  auth: '/auth',
  checkout: '/checkout',
  'order-success': '/order-success',
  orders: '/orders',
  addresses: '/addresses',
  reviews: '/reviews',
  support: '/support',
  'privacy-policy': '/privacy-policy',
  terms: '/terms',
  'refund-policy': '/refund-policy',
  'shipping-policy': '/shipping-policy',
  account: '/account',
  admin: '/',
};

const PRIVATE_NOINDEX_ROUTES = new Set<PageRoute>([
  'cart',
  'auth',
  'checkout',
  'order-success',
  'orders',
  'addresses',
  'reviews',
  'account',
  'admin',
]);

export function isPrivateRoute(page: PageRoute): boolean {
  return PRIVATE_NOINDEX_ROUTES.has(page);
}

export function buildRoutePath(
  page: PageRoute,
  options: {
    products: Product[];
    productId?: string;
    category?: ProductCategory | 'All';
    search?: string;
    adminPath?: string;
  }
): string {
  if (page === 'admin') {
    const cleanAdminPath = options.adminPath?.trim().replace(/\/+$/, '');
    if (cleanAdminPath && cleanAdminPath.startsWith('/') && cleanAdminPath !== '/admin') {
      return cleanAdminPath;
    }
    return '/';
  }
  if (page === 'product') {
    const prod =
      options.products.find((p) => p.id === options.productId) ??
      options.products[0];
    if (prod?.slug) {
      return `/product/${encodeURIComponent(prod.slug)}`;
    }
    return '/shop';
  }

  if (page === 'shop') {
    const params = new URLSearchParams();
    if (options.category && options.category !== 'All') {
      params.set('category', options.category);
    }
    if (options.search && options.search.trim()) {
      params.set('q', options.search.trim());
    }
    const qs = params.toString();
    return qs ? `/shop?${qs}` : '/shop';
  }

  return STATIC_ROUTE_TO_PATH[page] ?? '/';
}

function safeDecodeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseLocationToRouteState(
  pathname: string,
  search: string,
  products: Product[],
  options?: { strictProductMatch?: boolean; adminPath?: string }
): ParsedRouteLocation {
  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  const params = new URLSearchParams(search);

  const normalizedAdminPath = options?.adminPath?.trim().replace(/\/+$/, '').toLowerCase();
  if (
    normalizedAdminPath &&
    normalizedAdminPath.startsWith('/') &&
    normalizedAdminPath !== '/admin' &&
    (cleanPath.toLowerCase() === normalizedAdminPath ||
      cleanPath.toLowerCase().startsWith(`${normalizedAdminPath}/`))
  ) {
    return { page: 'admin' };
  }

  if (cleanPath === '/') {
    return { page: 'home' };
  }

  if (cleanPath === '/shop') {
    const categoryParam = params.get('category')?.trim();
    const searchParam = params.get('q')?.trim() ?? '';
    return {
      page: 'shop',
      category: categoryParam && categoryParam.length > 0 ? categoryParam : 'All',
      search: searchParam,
    };
  }

  if (cleanPath.startsWith('/product/')) {
    const rawSlug = safeDecodeUriComponent(cleanPath.slice('/product/'.length)).trim();
    const matched = products.find(
      (p) => p.slug === rawSlug || p.id === rawSlug
    );
    return {
      page: 'product',
      productSlug: rawSlug,
      productId: options?.strictProductMatch
        ? matched?.id
        : matched?.id ?? products[0]?.id,
    };
  }

  for (const [route, routePath] of Object.entries(STATIC_ROUTE_TO_PATH)) {
    if (route !== 'home' && route !== 'shop' && route !== 'admin' && cleanPath === routePath) {
      return { page: route as PageRoute };
    }
  }

  return { page: 'home', isNotFound: true };
}

export interface PageSeoDescriptor {
  title: string;
  description: string;
  robots: 'index, follow' | 'noindex, nofollow';
  canonicalUrl: string;
  ogType: 'website' | 'product';
  ogImageUrl: string;
  jsonLd: Record<string, unknown>[];
}

export function isResolvablePublicImage(assetOrPath: string | undefined): boolean {
  if (!assetOrPath) return false;
  const trimmed = assetOrPath.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return true;
  }
  return trimmed.startsWith('/');
}

function toAbsoluteUrl(
  assetOrPath: string | undefined,
  origin: string,
  fallbackPath: string
): string {
  const candidate = isResolvablePublicImage(assetOrPath) ? assetOrPath!.trim() : fallbackPath;
  try {
    const parsed = new URL(candidate, origin);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return new URL(fallbackPath, origin).toString();
  } catch {
    return origin;
  }
}

function truncateDescription(text: string, maxLen = 158): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

export function buildNeutralAdminSeoDescriptor(
  storeName: string,
  origin: string,
  defaultOgImageAsset: string = DEFAULT_PUBLIC_OG_IMAGE_PATH
): PageSeoDescriptor {
  const defaultOgImage = toAbsoluteUrl(
    defaultOgImageAsset,
    origin,
    DEFAULT_PUBLIC_OG_IMAGE_PATH
  );
  return {
    title: storeName || 'Barely Junk',
    description: '',
    robots: 'noindex, nofollow',
    canonicalUrl: '',
    ogType: 'website',
    ogImageUrl: defaultOgImage,
    jsonLd: [],
  };
}

export function buildNotFoundSeoDescriptor(
  storeName: string,
  origin: string,
  defaultOgImageAsset: string = DEFAULT_PUBLIC_OG_IMAGE_PATH
): PageSeoDescriptor {
  const defaultOgImage = toAbsoluteUrl(
    defaultOgImageAsset,
    origin,
    DEFAULT_PUBLIC_OG_IMAGE_PATH
  );
  return {
    title: `Page Not Found | ${storeName || 'Barely Junk'}`,
    description: '',
    robots: 'noindex, nofollow',
    canonicalUrl: '',
    ogType: 'website',
    ogImageUrl: defaultOgImage,
    jsonLd: [],
  };
}

export function buildCorePageSeoDescriptor(params: {
  page: PageRoute;
  origin: string;
  products: Product[];
  selectedProductId?: string;
  shopCategory: ProductCategory | 'All';
  searchQuery: string;
  storeSettings: StoreSettings;
  activeProductReviewSummary?: ProductReviewSummary | null;
  defaultOgImageAsset?: string;
  logoAsset?: string;
  strictProductMatch?: boolean;
  knownCategories?: readonly string[];
}): PageSeoDescriptor {
  const {
    page,
    origin,
    products,
    selectedProductId,
    shopCategory,
    searchQuery,
    storeSettings,
    activeProductReviewSummary,
    defaultOgImageAsset = DEFAULT_PUBLIC_OG_IMAGE_PATH,
    logoAsset = DEFAULT_PUBLIC_LOGO_PATH,
    strictProductMatch = false,
    knownCategories,
  } = params;

  const storeName = storeSettings.storeName || 'Barely Junk';
  const defaultOgImage = toAbsoluteUrl(
    defaultOgImageAsset,
    origin,
    DEFAULT_PUBLIC_OG_IMAGE_PATH
  );
  const logoUrl = toAbsoluteUrl(logoAsset, origin, DEFAULT_PUBLIC_LOGO_PATH);

  const trimmedLegalName = storeSettings.legalEntityName?.trim();
  const trimmedBusinessAddress = storeSettings.businessAddress?.trim();

  const organizationLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: storeName,
    ...(trimmedLegalName ? { legalName: trimmedLegalName } : {}),
    ...(trimmedBusinessAddress
      ? {
          address: {
            '@type': 'PostalAddress',
            streetAddress: trimmedBusinessAddress,
            addressCountry: 'IN',
          },
        }
      : {}),
    url: `${origin}/`,
    logo: logoUrl,
    email: storeSettings.supportEmail || 'Info.barelyjunk.co@gmail.com',
    telephone: storeSettings.supportPhone || '+91 8320462841',
    sameAs: [
      'https://www.instagram.com/barelyjunk.co',
      'https://www.linkedin.com/company/barely-junk-and-company/',
    ],
  };

  const websiteLd: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: storeName,
    url: `${origin}/`,
    potentialAction: {
      '@type': 'SearchAction',
      target: `${origin}/shop?q={search_term_string}`,
      'query-input': 'required name=search_term_string',
    },
  };

  if (page === 'home') {
    return {
      title: `${storeName} — Roasted Makhana Chips, Namkeen & Guilt-Free Snacks`,
      description: truncateDescription(
        'Shop roasted makhana chips, fox nuts, protein-rich namkeen mix, and Himalayan pink salt potato chips at Barely Junk. Clean ingredients, zero maida, zero palm oil.'
      ),
      robots: 'index, follow',
      canonicalUrl: `${origin}/`,
      ogType: 'website',
      ogImageUrl: defaultOgImage,
      jsonLd: [organizationLd, websiteLd],
    };
  }

  if (page === 'shop') {
    const trimmedSearch = searchQuery.trim();
    const hasSearch = trimmedSearch.length > 0;
    const rawCategory = shopCategory.trim();
    const isFilteredCategory = rawCategory.length > 0 && rawCategory !== 'All';

    let matchedCategory: string | null = isFilteredCategory ? rawCategory : null;
    let isInvalidCategory = false;

    if (isFilteredCategory && knownCategories !== undefined) {
      const normalizedMap = new Map<string, string>();
      for (const candidate of knownCategories) {
        const clean = candidate.trim();
        if (clean && !normalizedMap.has(clean.toLowerCase())) {
          normalizedMap.set(clean.toLowerCase(), clean);
        }
      }
      const found = normalizedMap.get(rawCategory.toLowerCase());
      if (found) {
        matchedCategory = found;
      } else {
        matchedCategory = null;
        isInvalidCategory = true;
      }
    }

    const useCategorySeo = Boolean(matchedCategory);
    const canonicalPath = useCategorySeo
      ? `/shop?category=${encodeURIComponent(matchedCategory!)}`
      : '/shop';

    const title = hasSearch
      ? `Search: ${trimmedSearch} — ${storeName}`
      : useCategorySeo
        ? `${matchedCategory} Snacks Online | Clean Ingredients — ${storeName}`
        : `Shop Healthy Snacks | Roasted Makhana, Namkeen & Chips — ${storeName}`;

    const description = useCategorySeo
      ? `Browse ${matchedCategory} snacks crafted with clean ingredients at ${storeName}. Available in 50g, 100g, and 200g packs with prepaid online checkout.`
      : `Explore ${storeName} roasted makhana chips, fox nuts, chatpata namkeen mix, and classic salted potato chips with clean ingredients and high-protein options.`;

    const shouldNoIndex = hasSearch || isInvalidCategory;

    const breadcrumbLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${origin}/` },
        { '@type': 'ListItem', position: 2, name: 'Shop', item: `${origin}/shop` },
        ...(useCategorySeo
          ? [
              {
                '@type': 'ListItem',
                position: 3,
                name: matchedCategory!,
                item: `${origin}${canonicalPath}`,
              },
            ]
          : []),
      ],
    };

    return {
      title,
      description: truncateDescription(description),
      robots: shouldNoIndex ? 'noindex, nofollow' : 'index, follow',
      canonicalUrl: `${origin}${canonicalPath}`,
      ogType: 'website',
      ogImageUrl: defaultOgImage,
      jsonLd: shouldNoIndex ? [] : [organizationLd, websiteLd, breadcrumbLd],
    };
  }

  if (page === 'product') {
    const matched = selectedProductId
      ? products.find((p) => p.id === selectedProductId || p.slug === selectedProductId)
      : undefined;
    const product = strictProductMatch ? matched : matched ?? products[0];

    if (!product) {
      return {
        title: `Product Not Found — ${storeName}`,
        description: truncateDescription(
          `Discover clean-ingredient roasted snacks crafted by ${storeName}.`
        ),
        robots: 'noindex, nofollow',
        canonicalUrl: `${origin}/shop`,
        ogType: 'website',
        ogImageUrl: defaultOgImage,
        jsonLd: [],
      };
    }

    const canonicalUrl = `${origin}/product/${encodeURIComponent(product.slug)}`;
    const productImageUrl = toAbsoluteUrl(
      product.image,
      origin,
      DEFAULT_PUBLIC_OG_IMAGE_PATH
    );
    const activePrices = product.availableSizes
      .map((s) => product.prices[s]?.price ?? 0)
      .filter((p) => p > 0);
    const lowPrice =
      activePrices.length > 0 ? Math.min(...activePrices) : product.prices['100g']?.price ?? 0;
    const highPrice =
      activePrices.length > 0 ? Math.max(...activePrices) : lowPrice;
    const dietaryLabel =
      product.dietary.length > 0 ? ` (${product.dietary.join(', ')})` : '';
    const desc = truncateDescription(
      `${product.shortDescription} Available in ${product.availableSizes.join(', ')} packs${dietaryLabel}.`
    );

    const isInactiveProduct = product.isActive === false;

    const productLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: product.name,
      image: [productImageUrl],
      description: product.fullDescription || product.shortDescription,
      sku: product.id,
      category: product.category,
      brand: {
        '@type': 'Brand',
        name: storeName,
      },
      offers:
        lowPrice === highPrice
          ? {
              '@type': 'Offer',
              url: canonicalUrl,
              priceCurrency: 'INR',
              price: lowPrice,
              availability: product.inStock !== false
                ? 'https://schema.org/InStock'
                : 'https://schema.org/OutOfStock',
            }
          : {
              '@type': 'AggregateOffer',
              url: canonicalUrl,
              priceCurrency: 'INR',
              lowPrice,
              highPrice,
              offerCount: product.availableSizes.length || 1,
              availability: product.inStock !== false
                ? 'https://schema.org/InStock'
                : 'https://schema.org/OutOfStock',
            },
    };

    if (
      activeProductReviewSummary &&
      activeProductReviewSummary.totalReviews > 0 &&
      activeProductReviewSummary.averageRating > 0
    ) {
      productLd.aggregateRating = {
        '@type': 'AggregateRating',
        ratingValue: Number(activeProductReviewSummary.averageRating.toFixed(1)),
        reviewCount: activeProductReviewSummary.totalReviews,
      };
    }

    const breadcrumbLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${origin}/` },
        {
          '@type': 'ListItem',
          position: 2,
          name: product.category,
          item: `${origin}/shop?category=${encodeURIComponent(product.category)}`,
        },
        {
          '@type': 'ListItem',
          position: 3,
          name: product.name,
          item: canonicalUrl,
        },
      ],
    };

    return {
      title: `${product.name} | ${product.category} — ${storeName}`,
      description: desc,
      robots: isInactiveProduct ? 'noindex, nofollow' : 'index, follow',
      canonicalUrl,
      ogType: isInactiveProduct ? 'website' : 'product',
      ogImageUrl: productImageUrl,
      jsonLd: isInactiveProduct ? [] : [organizationLd, productLd, breadcrumbLd],
    };
  }

  if (page === 'support') {
    const canonicalUrl = `${origin}/support`;
    const faqLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: `How fast does ${storeName} deliver?`,
          acceptedAnswer: {
            '@type': 'Answer',
            text: `Orders are freshly packed and dispatched within ${storeSettings.estimatedDispatchHours} hours, with standard pan-India delivery in 2–4 business days.`,
          },
        },
        {
          '@type': 'Question',
          name: `Are ${storeName} snacks fried or baked?`,
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Our makhana chips and namkeen mixes are slow-roasted in cold-pressed oil with zero maida, no palm oil, and no artificial preservatives.',
          },
        },
      ],
    };

    return {
      title: `Help & Support | ${storeName}`,
      description: truncateDescription(
        `Get delivery timelines, ingredient answers, and order support for ${storeName} roasted makhana and healthy snacks.`
      ),
      robots: 'index, follow',
      canonicalUrl,
      ogType: 'website',
      ogImageUrl: defaultOgImage,
      jsonLd: [organizationLd, faqLd],
    };
  }

  if (
    page === 'privacy-policy' ||
    page === 'terms' ||
    page === 'refund-policy' ||
    page === 'shipping-policy'
  ) {
    const policyMeta: Record<
      'privacy-policy' | 'terms' | 'refund-policy' | 'shipping-policy',
      { name: string; desc: string }
    > = {
      'privacy-policy': {
        name: 'Privacy Policy',
        desc: `Read the ${storeName} Privacy Policy covering account, order, Cashfree payment security, and cookie practices.`,
      },
      terms: {
        name: 'Terms & Conditions',
        desc: `Review ${storeName} Terms & Conditions for online prepaid snack orders, product details, and storefront use.`,
      },
      'refund-policy': {
        name: 'Refund & Cancellation Policy',
        desc: `Learn how ${storeName} handles order cancellations prior to dispatch and Cashfree refund timelines.`,
      },
      'shipping-policy': {
        name: 'Shipping & Delivery Policy',
        desc: `View ${storeName} dispatch timelines, delivery charges, free shipping threshold, and tracking policies.`,
      },
    };
    const meta = policyMeta[page];
    const path = STATIC_ROUTE_TO_PATH[page];
    const canonicalUrl = `${origin}${path}`;
    const breadcrumbLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${origin}/` },
        { '@type': 'ListItem', position: 2, name: meta.name, item: canonicalUrl },
      ],
    };

    return {
      title: `${meta.name} | ${storeName}`,
      description: truncateDescription(meta.desc),
      robots: 'index, follow',
      canonicalUrl,
      ogType: 'website',
      ogImageUrl: defaultOgImage,
      jsonLd: [organizationLd, breadcrumbLd],
    };
  }

  const privateTitles: Partial<Record<PageRoute, string>> = {
    cart: `Your Shopping Cart — ${storeName}`,
    auth: `Sign In or Create Account — ${storeName}`,
    checkout: `Secure Prepaid Checkout — ${storeName}`,
    'order-success': `Order Status — ${storeName}`,
    orders: `My Orders — ${storeName}`,
    addresses: `My Delivery Addresses — ${storeName}`,
    reviews: `My Product Ratings — ${storeName}`,
    account: `My Account — ${storeName}`,
    admin: `Store Admin Console — ${storeName}`,
  };

  const path = STATIC_ROUTE_TO_PATH[page] ?? '/';
  return {
    title: privateTitles[page] ?? storeName,
    description: `Manage your ${storeName} snack orders, saved addresses, and account details.`,
    robots: 'noindex, nofollow',
    canonicalUrl: `${origin}${path}`,
    ogType: 'website',
    ogImageUrl: defaultOgImage,
    jsonLd: [],
  };
}
