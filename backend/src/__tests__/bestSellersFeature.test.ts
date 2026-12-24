import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  getBestSellerLineProducts,
  PRODUCT_LINE_CARD_HEIGHT,
  PRODUCT_LINE_CARD_WIDTH,
  resolveProductLineImage,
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
    assert.match(carouselSrc, /getBestSellerLineProducts/);
    assert.match(carouselSrc, /resolveProductLineImage/);
    assert.equal(carouselSrc.includes('CANISTER_CATALOG'), false);
    assert.match(carouselSrc, /HERO_CANISTER_IMAGES/);
    assert.match(carouselSrc, /resolveCarouselCardPresentation/);
    assert.match(carouselSrc, /MIN_BELT_SLOTS = 12/);
    assert.match(carouselSrc, /computeRequiredBeltCount/);
    assert.equal(carouselSrc.includes('shouldWrapLoop'), false);
    assert.equal(carouselSrc.includes('halfGroupU'), false);

    const homePageSrc = await fs.readFile(
      path.resolve(process.cwd(), 'frontend/src/pages/HomePage.tsx'),
      'utf-8'
    );
    assert.match(homePageSrc, /className="font-note"/);
    assert.equal(homePageSrc.includes('className="font-brush"'), false);
  });
});
