import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Product } from '../../../shared/types.ts';
import {
  interleaveProductsByCategory,
  isProductAvailable,
  sortProductsInStockFirst,
} from '../../../shared/catalogInterleave.ts';
import { searchProductsByIdentity } from '../../../shared/productSearch.ts';

function makeProduct(
  id: string,
  category: string,
  popularityScore = 80,
  inStock = true
): Product {
  return {
    id,
    slug: id,
    name: `${category} ${id}`,
    shortName: id,
    category,
    inStock,
    isActive: true,
    shortDescription: 'Clean snack',
    fullDescription: 'Clean snack full description',
    ingredients: 'Natural ingredients',
    image: '/assets/products/makhana-bowl.jpg',
    gallery: ['/assets/products/makhana-bowl.jpg'],
    prices: { '100g': { price: 99, mrp: 120 } },
    availableSizes: ['100g'],
    defaultSize: '100g',
    isBestSeller: false,
    popularityScore,
    dietary: ['Vegetarian'],
    nutrition: [{ label: 'Energy', per100g: '400 kcal' }],
  };
}

describe('All-Categories Product Interleaving', () => {
  it('interleaves grouped category runs cleanly so all categories appear up front without clumping', () => {
    const grouped: Product[] = [
      ...Array.from({ length: 10 }, (_, i) => makeProduct(`makhana-${i + 1}`, 'Makhana', 90 - i)),
      ...Array.from({ length: 5 }, (_, i) => makeProduct(`chips-${i + 1}`, 'Chips', 88 - i)),
      ...Array.from({ length: 4 }, (_, i) => makeProduct(`nuts-${i + 1}`, 'Nuts', 86 - i)),
      ...Array.from({ length: 3 }, (_, i) => makeProduct(`cookies-${i + 1}`, 'Cookies', 84 - i)),
      ...Array.from({ length: 2 }, (_, i) => makeProduct(`popcorn-${i + 1}`, 'Popcorn', 82 - i)),
      ...Array.from({ length: 2 }, (_, i) => makeProduct(`namkeen-${i + 1}`, 'Namkeen', 80 - i)),
    ];

    const mixed = interleaveProductsByCategory(grouped);

    assert.equal(mixed.length, grouped.length);
    assert.deepEqual(
      mixed.map((p) => p.id).sort(),
      grouped.map((p) => p.id).sort()
    );

    // First 6 products must cover all 6 categories in Round 1
    const topSixCategories = new Set(mixed.slice(0, 6).map((p) => p.category));
    assert.deepEqual(
      Array.from(topSixCategories).sort(),
      ['Chips', 'Cookies', 'Makhana', 'Namkeen', 'Nuts', 'Popcorn']
    );

    // No two adjacent products share a category across the entire balanced range (first 22 items)
    for (let i = 1; i < 20; i += 1) {
      assert.notEqual(
        mixed[i].category,
        mixed[i - 1].category,
        `Unexpected adjacent duplicate category ${mixed[i].category} at index ${i}`
      );
    }
  });

  it('automatically gives newly added future categories fair top visibility without code changes', () => {
    const catalog: Product[] = [
      ...Array.from({ length: 6 }, (_, i) => makeProduct(`makhana-${i + 1}`, 'Makhana', 95)),
      ...Array.from({ length: 4 }, (_, i) => makeProduct(`chips-${i + 1}`, 'Chips', 90)),
      makeProduct('protein-bar-1', 'Protein Bars', 80),
      makeProduct('trail-mix-1', 'Trail Mix', 80),
    ];

    const mixed = interleaveProductsByCategory(catalog);
    const firstFourCategories = new Set(mixed.slice(0, 4).map((p) => p.category));
    assert.equal(firstFourCategories.has('Protein Bars'), true);
    assert.equal(firstFourCategories.has('Trail Mix'), true);
  });

  it('produces a deterministic, stable order across repeated evaluations', () => {
    const input = [
      makeProduct('m-2', 'Makhana', 80),
      makeProduct('m-1', 'Makhana', 80),
      makeProduct('c-1', 'Chips', 80),
      makeProduct('c-2', 'Chips', 80),
      makeProduct('n-1', 'Nuts', 80),
    ];

    const first = interleaveProductsByCategory(input).map((p) => p.id);
    const second = interleaveProductsByCategory(input).map((p) => p.id);
    assert.deepEqual(first, second);
  });

  it('places all 10 in-stock products before all 90 out-of-stock products (pre-pagination and All interleaving)', () => {
    const inStockIndices = new Set([5, 12, 23, 34, 41, 55, 67, 78, 88, 99]);
    const categories = ['Makhana', 'Chips', 'Nuts', 'Cookies', 'Popcorn', 'Namkeen'];
    const catalog = Array.from({ length: 100 }, (_, idx) =>
      makeProduct(
        `prod-${String(idx).padStart(3, '0')}`,
        categories[idx % categories.length],
        100 - idx,
        inStockIndices.has(idx)
      )
    );

    const sorted = sortProductsInStockFirst(catalog);
    assert.equal(sorted.length, 100);
    assert.equal(sorted.slice(0, 10).every((p) => p.inStock === true), true);
    assert.equal(sorted.slice(10).every((p) => p.inStock === false), true);
    // Relative popularity order preserved inside each availability group
    assert.deepEqual(
      sorted.slice(0, 10).map((p) => p.id),
      catalog.filter((p) => p.inStock).map((p) => p.id)
    );
    assert.deepEqual(
      sorted.slice(10).map((p) => p.id),
      catalog.filter((p) => !p.inStock).map((p) => p.id)
    );
    // Pre-pagination slice (page 1 of 10 items) gets all 10 available products
    assert.equal(sorted.slice(0, 10).every((p) => isProductAvailable(p)), true);

    // Interleaved "All" view also keeps ALL in-stock products ahead of ALL out-of-stock products
    const interleaved = interleaveProductsByCategory(catalog);
    assert.equal(interleaved.length, 100);
    assert.equal(interleaved.slice(0, 10).every((p) => isProductAvailable(p)), true);
    assert.equal(interleaved.slice(10).every((p) => !isProductAvailable(p)), true);
  });

  it('moves products to the bottom when stock hits zero and restores them when restocked', () => {
    const initial: Product[] = [
      makeProduct('top-1', 'Makhana', 95, true),
      makeProduct('top-2', 'Makhana', 90, true),
      makeProduct('top-3', 'Makhana', 85, true),
    ];

    // top-1 drops to zero stock -> moves below top-2 and top-3
    const afterDepletion = initial.map((p) =>
      p.id === 'top-1' ? { ...p, inStock: false } : p
    );
    assert.deepEqual(
      interleaveProductsByCategory(afterDepletion).map((p) => p.id),
      ['top-2', 'top-3', 'top-1']
    );
    assert.deepEqual(
      sortProductsInStockFirst(afterDepletion).map((p) => p.id),
      ['top-2', 'top-3', 'top-1']
    );

    // top-1 is restocked -> returns to its original top position
    const afterRestock = afterDepletion.map((p) =>
      p.id === 'top-1' ? { ...p, inStock: true } : p
    );
    assert.deepEqual(
      sortProductsInStockFirst(afterRestock).map((p) => p.id),
      ['top-1', 'top-2', 'top-3']
    );
  });

  it('computes availability accurately from enabled purchasable variants without confusing isActive', () => {
    const partialAvailable: Product = {
      ...makeProduct('multi-ok', 'Chips', 90, true),
      availableSizes: ['50g', '100g'],
      prices: {
        '50g': { price: 59, mrp: 69 },
        '100g': { price: 99, mrp: 119 },
      },
      variantStock: { '50g': 0, '100g': 4 },
      variantAvailability: { '50g': true, '100g': true },
    };
    const allZero: Product = {
      ...makeProduct('multi-zero', 'Chips', 95, true),
      availableSizes: ['50g', '100g'],
      prices: {
        '50g': { price: 59, mrp: 69 },
        '100g': { price: 99, mrp: 119 },
      },
      variantStock: { '50g': 0, '100g': 0 },
      variantAvailability: { '50g': true, '100g': true },
    };
    const onlyDisabledHasStock: Product = {
      ...makeProduct('multi-disabled', 'Chips', 99, true),
      availableSizes: ['50g', '100g'],
      prices: {
        '50g': { price: 59, mrp: 69 },
        '100g': { price: 99, mrp: 119 },
      },
      variantStock: { '50g': 0, '100g': 12 },
      variantAvailability: { '50g': true, '100g': false },
    };
    const zeroPricedStocked: Product = {
      ...makeProduct('multi-free', 'Chips', 88, true),
      availableSizes: ['50g'],
      prices: { '50g': { price: 0, mrp: 0 } },
      variantStock: { '50g': 10 },
      variantAvailability: { '50g': true },
    };
    const pausedButStocked: Product = {
      ...makeProduct('paused-ok', 'Chips', 80, true),
      isActive: false,
    };

    assert.equal(isProductAvailable(partialAvailable), true);
    assert.equal(isProductAvailable(allZero), false);
    assert.equal(isProductAvailable(onlyDisabledHasStock), false);
    assert.equal(isProductAvailable(zeroPricedStocked), false);
    // Availability helper does not conflate isActive with stock status
    assert.equal(isProductAvailable(pausedButStocked), true);

    const ordered = sortProductsInStockFirst([
      onlyDisabledHasStock,
      allZero,
      zeroPricedStocked,
      partialAvailable,
    ]);
    assert.deepEqual(
      ordered.map((p) => p.id),
      ['multi-ok', 'multi-disabled', 'multi-zero', 'multi-free']
    );
  });

  it('preserves search relevance order inside each availability group with in-stock matches first', () => {
    const searchable = [
      { ...makeProduct('o-exact', 'Makhana', 99, false), name: 'Makhana Peri Peri' },
      { ...makeProduct('i-partial', 'Makhana', 70, true), name: 'Roasted Makhana Classic' },
      { ...makeProduct('o-partial', 'Makhana', 80, false), name: 'Tangy Makhana Mix' },
      { ...makeProduct('i-exact', 'Makhana', 90, true), name: 'Makhana' },
    ];

    const rawMatches = searchProductsByIdentity(searchable, 'Makhana').matches.map(
      (m) => m.item
    );
    const ordered = sortProductsInStockFirst(rawMatches);

    assert.deepEqual(
      ordered.map((p) => p.id),
      ['i-exact', 'i-partial', 'o-exact', 'o-partial']
    );
  });
});
