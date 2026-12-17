import type { Product } from './types.ts';

function isProductAvailable(product: Product): boolean {
  return product.inStock !== false;
}

/**
 * Produces a deterministic, category-balanced product ordering for the "All" view.
 * - Round 1 gives every category (including newly added ones) immediate top visibility.
 * - Remaining items use smooth weighted round-robin with an anti-repeat guard so no single
 *   category clusters together even when category sizes differ substantially.
 * - Deterministic sorting inside each category and across buckets ensures stability on refresh.
 */
export function interleaveProductsByCategory<T extends Product>(products: T[]): T[] {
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
      const aInStock = isProductAvailable(a) ? 1 : 0;
      const bInStock = isProductAvailable(b) ? 1 : 0;
      if (bInStock !== aInStock) return bInStock - aInStock;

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
