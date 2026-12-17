import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Product } from '../../../shared/types.ts';
import { interleaveProductsByCategory } from '../../../shared/catalogInterleave.ts';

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
});
