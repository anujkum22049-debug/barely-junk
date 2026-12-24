import type { Product } from './types.ts';

/**
 * Authoritative availability check for customer-facing product listings.
 * - Does not conflate active/paused visibility (`isActive`) with stock availability.
 * - A product is in stock only when its product flag is not false AND, when variant
 *   stock/availability maps are present, at least one enabled purchasable variant has stock > 0.
 */
export function isProductAvailable(product: Product): boolean {
  if (product.inStock === false) return false;

  const sizes = Array.isArray(product.availableSizes) ? product.availableSizes : [];
  const hasStockMap = Boolean(product.variantStock && typeof product.variantStock === 'object');
  const hasAvailMap = Boolean(
    product.variantAvailability && typeof product.variantAvailability === 'object'
  );

  if (sizes.length > 0 && (hasStockMap || hasAvailMap)) {
    return sizes.some((size) => {
      const enabled = !hasAvailMap || product.variantAvailability![size] !== false;
      if (!enabled) return false;
      const priceEntry = product.prices?.[size];
      if (priceEntry && typeof priceEntry.price === 'number' && priceEntry.price <= 0) {
        return false;
      }
      if (hasStockMap && typeof product.variantStock![size] === 'number') {
        return product.variantStock![size] > 0;
      }
      return true;
    });
  }

  return true;
}

/**
 * Stable availability partition: always places in-stock products before out-of-stock
 * products while preserving the exact relative order within each group.
 * Apply before pagination so available products are prioritized across all pages.
 */
export function sortProductsInStockFirst<T extends Product>(products: readonly T[]): T[] {
  const inStock: T[] = [];
  const outOfStock: T[] = [];

  for (const product of products) {
    if (isProductAvailable(product)) {
      inStock.push(product);
    } else {
      outOfStock.push(product);
    }
  }

  return inStock.length === 0 || outOfStock.length === 0
    ? products.slice()
    : inStock.concat(outOfStock);
}

export const PRODUCT_LINE_CARD_WIDTH = 176;
export const PRODUCT_LINE_CARD_HEIGHT = 242;

/**
 * Returns active, deduplicated Best Seller products for the homepage moving product line.
 * - Filters strictly to `isActive !== false` and `isBestSeller === true`.
 * - Deduplicates by product `id` so the same product never appears twice.
 * - Applies stable in-stock-first sorting while preserving relative order inside each group.
 */
export function getBestSellerLineProducts<T extends Product>(products: readonly T[]): T[] {
  const seen = new Set<string>();
  const eligible: T[] = [];

  for (const product of products) {
    if (product.isActive === false) continue;
    if (product.isBestSeller !== true) continue;
    if (seen.has(product.id)) continue;
    seen.add(product.id);
    eligible.push(product);
  }

  return sortProductsInStockFirst(eligible);
}

/**
 * Returns the dedicated Product Line image if configured, falling back to the original product image.
 */
export function resolveProductLineImage(
  product: Pick<Product, 'image' | 'productLineImage'>
): string {
  const special =
    typeof product.productLineImage === 'string' ? product.productLineImage.trim() : '';
  return special || product.image;
}

function interleaveCategoryGroup<T extends Product>(products: T[]): T[] {
  if (products.length <= 1) {
    return products.slice();
  }

  interface CategoryBucket {
    key: string;
    firstSeenIndex: number;
    maxPopularity: number;
    hasInStock: boolean;
    items: T[];
    cursor: number;
    weight: number;
    score: number;
  }

  const bucketMap = new Map<string, CategoryBucket>();

  products.forEach((product, idx) => {
    const rawCategory = (product.category ?? '').trim();
    const key = rawCategory ? rawCategory.toLowerCase() : '__uncategorized__';
    const popularity = Number.isFinite(product.popularityScore) ? product.popularityScore : 0;
    const inStock = isProductAvailable(product);

    let bucket = bucketMap.get(key);
    if (!bucket) {
      bucket = {
        key,
        firstSeenIndex: idx,
        maxPopularity: popularity,
        hasInStock: inStock,
        items: [],
        cursor: 0,
        weight: 0,
        score: 0,
      };
      bucketMap.set(key, bucket);
    } else {
      if (popularity > bucket.maxPopularity) bucket.maxPopularity = popularity;
      if (inStock) bucket.hasInStock = true;
    }

    bucket.items.push(product);
  });

  if (bucketMap.size <= 1) {
    return products.slice();
  }

  const buckets = Array.from(bucketMap.values());

  // Sort items deterministically inside each category bucket
  for (const bucket of buckets) {
    bucket.items.sort((a, b) => {
      const aPop = Number.isFinite(a.popularityScore) ? a.popularityScore : 0;
      const bPop = Number.isFinite(b.popularityScore) ? b.popularityScore : 0;
      if (bPop !== aPop) return bPop - aPop;

      return a.id.localeCompare(b.id);
    });
  }

  // Order category buckets deterministically (highest category popularity first, preserving catalog discovery order)
  buckets.sort((a, b) => {
    if (b.maxPopularity !== a.maxPopularity) return b.maxPopularity - a.maxPopularity;
    if (a.firstSeenIndex !== b.firstSeenIndex) return a.firstSeenIndex - b.firstSeenIndex;
    return a.key.localeCompare(b.key);
  });

  const result: T[] = [];
  let lastCategoryKey: string | null = null;

  // Phase 1: Fair top visibility — take 1 product from every category first
  for (const bucket of buckets) {
    if (bucket.cursor < bucket.items.length) {
      result.push(bucket.items[bucket.cursor++]);
      lastCategoryKey = bucket.key;
    }
  }

  // Snapshot remaining counts as smooth-WRR weights so larger categories spread evenly across all rows
  for (const bucket of buckets) {
    bucket.weight = bucket.items.length - bucket.cursor;
    bucket.score = 0;
  }

  // Phase 2: Smooth weighted round-robin with anti-repeat guard
  while (result.length < products.length) {
    const activeBuckets = buckets.filter((b) => b.cursor < b.items.length);
    if (activeBuckets.length === 0) break;

    if (activeBuckets.length === 1) {
      const only = activeBuckets[0];
      while (only.cursor < only.items.length) {
        result.push(only.items[only.cursor++]);
      }
      break;
    }

    let activeTotalWeight = 0;
    for (const bucket of activeBuckets) {
      activeTotalWeight += bucket.weight;
      bucket.score += bucket.weight;
    }

    // Prefer a category different from the immediately preceding item whenever alternatives remain
    let chosen: CategoryBucket | null = null;
    for (const bucket of activeBuckets) {
      if (bucket.key === lastCategoryKey) continue;
      if (!chosen || bucket.score > chosen.score) {
        chosen = bucket;
      }
    }

    if (!chosen) {
      chosen = activeBuckets[0];
    }

    chosen.score -= activeTotalWeight;
    result.push(chosen.items[chosen.cursor++]);
    lastCategoryKey = chosen.key;
  }

  return result;
}

/**
 * Produces a deterministic, category-balanced product ordering for the "All" view.
 * - Always places all in-stock products before all out-of-stock products.
 * - Within each availability group:
 *   - Round 1 gives every category (including newly added ones) immediate top visibility.
 *   - Remaining items use smooth weighted round-robin with an anti-repeat guard so no single
 *     category clusters together even when category sizes differ substantially.
 *   - Deterministic sorting inside each category and across buckets ensures stability on refresh.
 */
export function interleaveProductsByCategory<T extends Product>(products: T[]): T[] {
  if (products.length <= 1) {
    return products.slice();
  }

  const inStock: T[] = [];
  const outOfStock: T[] = [];

  for (const product of products) {
    if (isProductAvailable(product)) {
      inStock.push(product);
    } else {
      outOfStock.push(product);
    }
  }

  if (inStock.length === 0 || outOfStock.length === 0) {
    return interleaveCategoryGroup(products);
  }

  return interleaveCategoryGroup(inStock).concat(interleaveCategoryGroup(outOfStock));
}
