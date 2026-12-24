import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  getBestSellerLineProducts,
  getCanonicalCategoryKey,
  PRODUCT_LINE_CARD_HEIGHT,
  PRODUCT_LINE_CARD_WIDTH,
  PRODUCT_LINE_MAX_PER_CATEGORY,
  resolveProductLineImage,
  selectProductLineItems,
} from '../../../shared/catalogInterleave.ts';
import type { Product } from '../../../shared/types.ts';
import { createAdminProductSchema, patchProductSchema } from '../routes/adminRoutes.ts';
import { serializeProduct } from '../services/serializers.ts';

function makeProduct(overrides: Partial<Product> = {}): Product {
  const id = overrides.id ?? 'p-1';
  return {
    id,
    slug: id,
    name: `Snack ${id}`,
    shortName: `Snack ${id}`,
    category: 'Makhana',
    inStock: true,
    isActive: true,
    shortDescription: 'Clean roasted snack',
    fullDescription: 'Clean roasted snack full description',
    ingredients: 'Natural ingredients',
    image: `/assets/products/${id}.jpg`,
    gallery: [`/assets/products/${id}.jpg`],
    prices: { '100g': { price: 99, mrp: 119 } },
    availableSizes: ['100g'],
    defaultSize: '100g',
    isBestSeller: false,
    popularityScore: 80,
    dietary: ['Vegetarian'],
    nutrition: [{ label: 'Energy', per100g: '400 kcal' }],
    ...overrides,
  };
}

describe('Best Sellers Feature', () => {
  it('shows only active, deduplicated Best Seller=Yes products in homepage moving line with in-stock first', () => {
    const prodA = makeProduct({ id: 'a', isBestSeller: true, inStock: false, popularityScore: 95 });
    const prodB = makeProduct({ id: 'b', isBestSeller: false, inStock: true, popularityScore: 99 });
    const prodC = makeProduct({ id: 'c', isBestSeller: true, inStock: true, popularityScore: 85 });
    const prodD = makeProduct({ id: 'd', isBestSeller: true, isActive: false, inStock: true });
    const prodCDup = makeProduct({ id: 'c', isBestSeller: true, inStock: true, popularityScore: 85 });

    const line = getBestSellerLineProducts([prodA, prodB, prodC, prodD, prodCDup]);
    assert.deepEqual(
      line.map((p) => p.id),
      ['c', 'a']
    );

    // Turning Yes -> No removes it immediately
    const removed = getBestSellerLineProducts([
      { ...prodA, isBestSeller: false },
      prodB,
      prodC,
    ]);
    assert.deepEqual(
      removed.map((p) => p.id),
      ['c']
    );

    // Turning No -> Yes adds it back immediately
    const added = getBestSellerLineProducts([
      prodA,
      { ...prodB, isBestSeller: true },
      prodC,
    ]);
    assert.deepEqual(
      added.map((p) => p.id),
      ['b', 'c', 'a']
    );
  });

  it('uses special productLineImage only for the moving line and falls back to original product image', () => {
    const withSpecial = makeProduct({
      id: 'special',
      isBestSeller: true,
      image: '/api/media/med_original_1',
      productLineImage: '/api/media/med_line_special_1',
    });
    const withoutSpecial = makeProduct({
      id: 'fallback',
      isBestSeller: true,
      image: '/api/media/med_original_2',
    });
    const blankSpecial = makeProduct({
      id: 'blank',
      isBestSeller: true,
      image: '/api/media/med_original_3',
      productLineImage: '   ',
    });

    assert.equal(resolveProductLineImage(withSpecial), '/api/media/med_line_special_1');
    // Original product image remains completely untouched
    assert.equal(withSpecial.image, '/api/media/med_original_1');
    assert.equal(resolveProductLineImage(withoutSpecial), '/api/media/med_original_2');
    assert.equal(resolveProductLineImage(blankSpecial), '/api/media/med_original_3');
    assert.equal(PRODUCT_LINE_CARD_WIDTH, 176);
    assert.equal(PRODUCT_LINE_CARD_HEIGHT, 242);
  });

  it('serializes and validates productLineImage separately from original product image', () => {
    const serialized = serializeProduct(
      {
        id: 'makhana-1',
        slug: 'makhana-1',
        name: 'Peri Peri Makhana',
        shortName: 'Peri Peri',
        category: 'Makhana',
        subcategory: 'Roasted',
        inStock: true,
        isActive: true,
        shortDescription: 'Spicy roasted makhana',
        fullDescription: 'Spicy roasted fox nuts',
        ingredients: 'Fox nuts, spices',
        imageKey: '/api/media/med_orig_001',
        productLineImage: '/api/media/med_line_001',
        galleryKeysJson: JSON.stringify(['/api/media/med_orig_001']),
        defaultSize: '100g',
        isBestSeller: true,
        popularityScore: 90,
        isNew: false,
        dietaryJson: '["Vegetarian"]',
        nutritionJson: '[]',
      },
      [
        {
          packSize: '100g',
          pricePaise: 14900,
          mrpPaise: 17900,
          stockCount: 10,
          isAvailable: true,
        },
      ]
    );

    assert.equal(serialized.image, '/api/media/med_orig_001');
    assert.equal(serialized.productLineImage, '/api/media/med_line_001');
    assert.equal(serialized.isBestSeller, true);

    const withoutLineImg = serializeProduct(
      {
        id: 'makhana-2',
        slug: 'makhana-2',
        name: 'Salted Makhana',
        shortName: 'Salted',
        category: 'Makhana',
        subcategory: null,
        inStock: true,
        isActive: true,
        shortDescription: 'Classic salted makhana',
        fullDescription: 'Classic salted fox nuts',
        ingredients: 'Fox nuts, salt',
        imageKey: '/api/media/med_orig_002',
        productLineImage: null,
        galleryKeysJson: JSON.stringify(['/api/media/med_orig_002']),
        defaultSize: '100g',
        isBestSeller: false,
        popularityScore: 70,
        isNew: false,
        dietaryJson: '["Vegetarian"]',
        nutritionJson: '[]',
      },
      []
    );
    assert.equal('productLineImage' in withoutLineImg, false);
    assert.equal(withoutLineImg.isBestSeller, false);

    // Patch schema allows valid URLs and null reset, rejects unsafe URLs
    assert.equal(
      patchProductSchema.safeParse({ productLineImage: '/api/media/med_abc123' }).success,
      true
    );
    assert.equal(
      patchProductSchema.safeParse({ productLineImage: null }).success,
      true
    );
    assert.equal(
      patchProductSchema.safeParse({ productLineImage: 'javascript:alert(1)' }).success,
      false
    );
    assert.equal(
      patchProductSchema.safeParse({ isBestSeller: true }).success,
      true
    );
    assert.equal(
      createAdminProductSchema.safeParse({
        name: 'Test Snack',
        shortName: 'Test',
        category: 'Makhana',
        shortDescription: 'Tasty roasted snack',
        fullDescription: 'Longer description for snack',
        ingredients: 'Fox nuts',
        productLineImage: '/api/media/med_line_xyz',
        isBestSeller: true,
        variants: { '100g': { price: 99, mrp: 120, stockCount: 5, isAvailable: true } },
      }).success,
      true
    );
  });

  it('places Best Sellers in Admin sidebar between Inventory and Customers and gates card badge strictly on isBestSeller', async () => {
    const adminPageSrc = await fs.readFile(
      path.resolve(process.cwd(), 'frontend/src/pages/AdminPage.tsx'),
      'utf-8'
    );
    const invIdx = adminPageSrc.indexOf("id: 'inventory'");
    const bestIdx = adminPageSrc.indexOf("id: 'best-sellers'");
    const custIdx = adminPageSrc.indexOf("id: 'customers'");
    assert.ok(invIdx > 0 && bestIdx > invIdx && custIdx > bestIdx, 'Expected Best Sellers between Inventory and Customers');

    const cardSrc = await fs.readFile(
      path.resolve(process.cwd(), 'frontend/src/components/ProductCard.tsx'),
      'utf-8'
    );
    assert.match(cardSrc, /product\.isBestSeller === true/);
    assert.match(cardSrc, /Best Seller/);

    const carouselSrc = await fs.readFile(
      path.resolve(process.cwd(), 'frontend/src/components/CylindricalHeroCarousel.tsx'),
      'utf-8'
    );
    assert.match(carouselSrc, /selectProductLineItems/);
    assert.match(carouselSrc, /resolveProductLineImage/);
    assert.equal(carouselSrc.includes('CANISTER_CATALOG'), false);
    assert.match(carouselSrc, /HERO_CANISTER_IMAGES/);
    assert.match(carouselSrc, /resolveCarouselCardPresentation/);
    assert.match(carouselSrc, /MIN_BELT_SLOTS = 12/);
    assert.match(carouselSrc, /computeRequiredBeltCount/);
    assert.match(carouselSrc, /if \(uniqueCount === 1\) return 1;/);
    assert.match(carouselSrc, /card\.product\.isBestSeller === true/);
    assert.match(carouselSrc, /BEST SELLER/);
    assert.equal(carouselSrc.includes('shouldWrapLoop'), false);
    assert.equal(carouselSrc.includes('halfGroupU'), false);

    assert.match(carouselSrc, /fallbackToActiveWhenNoInStock: true/);
    assert.match(carouselSrc, /const beltKey = useMemo/);
    assert.match(carouselSrc, /\[beltKey, cards\.length, uniqueBestSellers\.length\]/);
    assert.match(carouselSrc, /width: initialCardWidthPx/);
    assert.match(carouselSrc, /height: initialCardHeightPx/);
    assert.match(carouselSrc, /function resolveBestSellerSubtitle/);
    assert.match(carouselSrc, /data-best-seller-label="true"/);

    const homePageSrc = await fs.readFile(
      path.resolve(process.cwd(), 'frontend/src/pages/HomePage.tsx'),
      'utf-8'
    );
    assert.match(homePageSrc, /className="font-brush"/);
    assert.match(homePageSrc, /fontSize="26"/);
    assert.match(homePageSrc, /M -35,80 Q 300,24 635,80/);
    assert.match(homePageSrc, /if \(product\.isBestSeller === true\)/);
    assert.match(homePageSrc, /navigate\('shop',/);
  });

  it('implements Best Seller Priority + Automatic Category Fallback across all 6 selection scenarios', () => {
    function makeSeededRng(seed: number): () => number {
      let state = seed >>> 0;
      return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    const baseCatalog: Product[] = [
      // Makhana (4 active + 1 inactive + 1 out-of-stock)
      makeProduct({ id: 'm1', name: 'Makhana 1', category: 'Makhana', popularityScore: 95 }),
      makeProduct({ id: 'm2', name: 'Makhana 2', category: ' makhana ', popularityScore: 80 }),
      makeProduct({ id: 'm3', name: 'Makhana 3', category: 'MAKHANA', popularityScore: 70 }),
      makeProduct({ id: 'm4', name: 'Makhana 4', category: 'Makhana', popularityScore: 60 }),
      makeProduct({ id: 'm-inactive', category: 'Makhana', isActive: false, isBestSeller: true }),
      makeProduct({ id: 'm-oos', category: 'Makhana', inStock: false, isBestSeller: true }),
      // Chips (4 active)
      makeProduct({ id: 'c1', name: 'Chips 1', category: 'Chips', popularityScore: 90 }),
      makeProduct({ id: 'c2', name: 'Chips 2', category: 'Chips', popularityScore: 85 }),
      makeProduct({ id: 'c3', name: 'Chips 3', category: 'Chips', popularityScore: 75 }),
      makeProduct({ id: 'c4', name: 'Chips 4', category: 'Chips', popularityScore: 65 }),
      // Namkeen (2 active — fewer than 3)
      makeProduct({ id: 'n1', name: 'Namkeen 1', category: 'Namkeen', popularityScore: 88 }),
      makeProduct({ id: 'n2', name: 'Namkeen 2', category: 'Namkeen', popularityScore: 72 }),
      // Nuts (3 active)
      makeProduct({ id: 'u1', name: 'Nuts 1', category: 'Nuts', popularityScore: 92 }),
      makeProduct({ id: 'u2', name: 'Nuts 2', category: 'Nuts', popularityScore: 78 }),
      makeProduct({ id: 'u3', name: 'Nuts 3', category: 'Nuts', popularityScore: 68 }),
    ];

    assert.equal(PRODUCT_LINE_MAX_PER_CATEGORY, 3);
    assert.equal(getCanonicalCategoryKey('  Makhana '), 'makhana');
    assert.equal(getCanonicalCategoryKey('MAKHANA'), 'makhana');
    assert.equal(getCanonicalCategoryKey('Roasted Nuts'), 'roasted-nuts');

    // Scenario 1: Zero Best Sellers -> max 3 random eligible per category, no empty line
    const s1 = selectProductLineItems(baseCatalog, { rng: makeSeededRng(42) });
    assert.equal(s1.length, 11); // 3 Makhana + 3 Chips + 2 Namkeen + 3 Nuts
    assert.equal(new Set(s1.map((p) => p.id)).size, s1.length);
    assert.equal(s1.some((p) => p.id === 'm-inactive' || p.id === 'm-oos'), false);
    assert.equal(s1.filter((p) => getCanonicalCategoryKey(p.category) === 'makhana').length, 3);
    assert.equal(s1.filter((p) => getCanonicalCategoryKey(p.category) === 'chips').length, 3);
    assert.equal(s1.filter((p) => getCanonicalCategoryKey(p.category) === 'namkeen').length, 2);
    assert.equal(s1.filter((p) => getCanonicalCategoryKey(p.category) === 'nuts').length, 3);
    assert.equal(s1.some((p) => p.isBestSeller === true), false);

    // Determinism check for identical seed
    const s1Again = selectProductLineItems(baseCatalog, { rng: makeSeededRng(42) });
    assert.deepEqual(
      s1Again.map((p) => p.id),
      s1.map((p) => p.id)
    );

    // Scenario 2: One Makhana Best Seller -> replaces one Makhana slot, other categories stay populated
    const s2Catalog = baseCatalog.map((p) => (p.id === 'm4' ? { ...p, isBestSeller: true } : p));
    const s2 = selectProductLineItems(s2Catalog, { rng: makeSeededRng(42) });
    assert.equal(s2.length, 11);
    assert.equal(s2[0].id, 'm4');
    assert.equal(s2.filter((p) => getCanonicalCategoryKey(p.category) === 'makhana').length, 3);
    assert.equal(s2.filter((p) => getCanonicalCategoryKey(p.category) === 'chips').length, 3);
    assert.equal(s2.filter((p) => getCanonicalCategoryKey(p.category) === 'namkeen').length, 2);
    assert.equal(s2.filter((p) => getCanonicalCategoryKey(p.category) === 'nuts').length, 3);
    assert.deepEqual(
      s2.filter((p) => p.isBestSeller === true).map((p) => p.id),
      ['m4']
    );

    // Scenario 3: One Best Seller in multiple categories -> each gets priority in its own category
    const s3Catalog = baseCatalog.map((p) =>
      p.id === 'm3' || p.id === 'c4' || p.id === 'n2'
        ? { ...p, isBestSeller: true }
        : p
    );
    const s3 = selectProductLineItems(s3Catalog, { rng: makeSeededRng(7) });
    assert.equal(s3.length, 11);
    assert.deepEqual(
      s3.slice(0, 3).map((p) => p.id),
      ['m3', 'c4', 'n2']
    );
    assert.deepEqual(
      s3.filter((p) => p.isBestSeller === true).map((p) => p.id),
      ['m3', 'c4', 'n2']
    );

    // Scenario 4: More than 3 Best Sellers in one category -> capped at 3 stably (popularity desc, then id asc)
    const s4Catalog = baseCatalog.map((p) =>
      ['m1', 'm2', 'm3', 'm4'].includes(p.id) ? { ...p, isBestSeller: true } : p
    );
    const s4 = selectProductLineItems(s4Catalog, { rng: makeSeededRng(99) });
    const makhanaIds = s4
      .filter((p) => getCanonicalCategoryKey(p.category) === 'makhana')
      .map((p) => p.id);
    assert.deepEqual(makhanaIds, ['m1', 'm2', 'm3']);
    assert.equal(s4.length, 11);

    // Scenario 5: Duplicate product IDs in input never produce repeated IDs
    const s5Catalog = [...s3Catalog, { ...s3Catalog[0] }, { ...s3Catalog[6] }];
    const s5 = selectProductLineItems(s5Catalog, { rng: makeSeededRng(11) });
    assert.equal(new Set(s5.map((p) => p.id)).size, s5.length);

    // Scenario 6: Empty, ineligible-only, all-out-of-stock active fallback, and single-product catalogs
    assert.deepEqual(selectProductLineItems([]), []);
    assert.deepEqual(
      selectProductLineItems([
        makeProduct({ id: 'off-1', isActive: false, isBestSeller: true }),
        makeProduct({ id: 'oos-1', inStock: false, isBestSeller: true }),
      ]),
      []
    );
    const activeFallback = selectProductLineItems(
      [
        makeProduct({ id: 'off-1', category: 'Makhana', isActive: false, inStock: false }),
        makeProduct({ id: 'm-oos-1', category: 'Makhana', inStock: false }),
        makeProduct({ id: 'm-oos-2', category: 'Makhana', inStock: false }),
        makeProduct({ id: 'm-oos-3', category: 'Makhana', inStock: false }),
        makeProduct({ id: 'm-oos-4', category: 'Makhana', inStock: false }),
        makeProduct({ id: 'c-oos-1', category: 'Chips', inStock: false, isBestSeller: true }),
        makeProduct({ id: 'c-oos-2', category: 'Chips', inStock: false }),
      ],
      { rng: makeSeededRng(17), fallbackToActiveWhenNoInStock: true }
    );
    assert.equal(activeFallback.length, 5); // 3 Makhana + 2 Chips, inactive excluded
    assert.equal(activeFallback.some((p) => p.id === 'off-1'), false);
    assert.equal(activeFallback.filter((p) => getCanonicalCategoryKey(p.category) === 'makhana').length, 3);
    assert.equal(activeFallback.filter((p) => getCanonicalCategoryKey(p.category) === 'chips').length, 2);
    assert.equal(activeFallback[1].id, 'c-oos-1'); // Best Seller still leads its category
    const singleOnly = selectProductLineItems([
      makeProduct({ id: 'solo-1', category: 'Makhana', isBestSeller: true }),
    ]);
    assert.deepEqual(
      singleOnly.map((p) => p.id),
      ['solo-1']
    );

    console.log(
      '[BestSellersTestSequences]',
      JSON.stringify({
        scenario1_zeroBestSellers: s1.map((p) => `${p.id}(${p.category.trim().toLowerCase()}${p.isBestSeller ? ':BS' : ''})`),
        scenario2_oneMakhanaBS: s2.map((p) => `${p.id}(${p.category.trim().toLowerCase()}${p.isBestSeller ? ':BS' : ''})`),
        scenario3_multiCategoryBS: s3.map((p) => `${p.id}(${p.category.trim().toLowerCase()}${p.isBestSeller ? ':BS' : ''})`),
        scenario4_fourMakhanaBS_capped3: s4.map((p) => `${p.id}(${p.category.trim().toLowerCase()}${p.isBestSeller ? ':BS' : ''})`),
        scenario5_dedupedUniqueCount: s5.length,
        scenario6_singleEligible: singleOnly.map((p) => p.id),
      })
    );
  });
});
