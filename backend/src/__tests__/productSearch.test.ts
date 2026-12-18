import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  damerauLevenshteinDistance,
  searchProductsByIdentity,
} from '../../../shared/productSearch.ts';

interface MockSearchProduct {
  id: string;
  name: string;
  shortName: string;
  category: string;
  subcategory: string;
  shortDescription: string;
  ingredients: string;
  availableSizes: string[];
}

const CATALOG: MockSearchProduct[] = [
  {
    id: 'chips-caramel',
    name: 'Chips caramel',
    shortName: 'Chips caramel',
    category: 'Chips',
    subcategory: 'Flavour',
    shortDescription:
      'Crisp potato chips drizzled with sweet, buttery amber caramel and a subtle hint of sea salt.',
    ingredients: 'Potatoes, Sunflower Oil, Amber Caramel, Sea Salt',
    availableSizes: ['50g', '100g'],
  },
  {
    id: 'makhana-tomato',
    name: 'Makhana Tomato',
    shortName: 'Makhana Tomato',
    category: 'Makhana',
    subcategory: 'Tomato',
    shortDescription:
      'Brings your favorite classic tomato chips flavor to healthy makhana.',
    ingredients: 'Fox Nuts, Tomato Seasoning, Spices',
    availableSizes: ['50g', '100g'],
  },
  {
    id: 'makhana-achaari',
    name: 'Makhana Achaari',
    shortName: 'Makhana Achaari',
    category: 'Makhana',
    subcategory: 'Achaari',
    shortDescription: 'Bursting with bold Indian spice pickles.',
    ingredients: 'Fox Nuts, Mustard, Fennel',
    availableSizes: ['50g', '100g'],
  },
  {
    id: 'namkeen-peri-peri-trail-mix',
    name: 'Namkeen Peri-Peri Trail Mix',
    shortName: 'Peri-Peri Trail Mix',
    category: 'Namkeen',
    subcategory: 'Flavours',
    shortDescription:
      'A fiery blend of roasted peanuts, makhana, and crunchy lentils dusted with zesty peri-peri spice.',
    ingredients: 'Peanuts, Makhana, Lentils, Peri-Peri Spice',
    availableSizes: ['50g', '100g'],
  },
  {
    id: 'popcorn-salted-caramel',
    name: 'Popcorn Salted Caramel',
    shortName: 'Salted Caramel',
    category: 'Popcorns',
    subcategory: 'Flavours',
    shortDescription: 'Crisp popped corn glazed in rich buttery caramel.',
    ingredients: 'Corn Kernels, Caramel, Sea Salt',
    availableSizes: ['50g', '100g'],
  },
  {
    id: 'chili-roasted-nuts',
    name: 'Chili Roasted Nuts',
    shortName: 'Chili Nuts',
    category: 'Nuts',
    subcategory: 'Spicy',
    shortDescription: 'Crunchy nuts tossed in red chili.',
    ingredients: 'Almonds, Peanuts, Red Chili',
    availableSizes: ['50g', '100g'],
  },
];

describe('Product Identity & Typo-Tolerant Fuzzy Search', () => {
  it('excludes unrelated products whose descriptions or ingredients contain the search term', () => {
    const chipsResult = searchProductsByIdentity(CATALOG, 'Chips');
    assert.deepEqual(
      chipsResult.matches.map((m) => m.item.id),
      ['chips-caramel']
    );
    assert.equal(chipsResult.hasFuzzyOnlyResults, false);

    const makhanaResult = searchProductsByIdentity(CATALOG, 'Makhana');
    assert.deepEqual(
      makhanaResult.matches.map((m) => m.item.id),
      ['makhana-achaari', 'makhana-tomato']
    );
    assert.equal(makhanaResult.hasFuzzyOnlyResults, false);
  });

  it('recovers common spelling mistakes and transpositions cleanly (fuzzy search)', () => {
    assert.equal(damerauLevenshteinDistance('makahna', 'makhana', 2), 1);

    const makhanaTypo = searchProductsByIdentity(CATALOG, 'makahna');
    assert.deepEqual(
      makhanaTypo.matches.map((m) => m.item.id),
      ['makhana-achaari', 'makhana-tomato']
    );
    assert.equal(makhanaTypo.hasFuzzyOnlyResults, true);

    const achariTypo = searchProductsByIdentity(CATALOG, 'makhna achari');
    assert.deepEqual(
      achariTypo.matches.map((m) => m.item.id),
      ['makhana-achaari']
    );
    assert.equal(achariTypo.hasFuzzyOnlyResults, true);

    const caramelTypo = searchProductsByIdentity(CATALOG, 'salted carmel');
    assert.deepEqual(
      caramelTypo.matches.map((m) => m.item.id),
      ['popcorn-salted-caramel']
    );

    const chipsTypo = searchProductsByIdentity(CATALOG, 'chpis');
    assert.deepEqual(
      chipsTypo.matches.map((m) => m.item.id),
      ['chips-caramel']
    );

    const namkeenTypo = searchProductsByIdentity(CATALOG, 'namken');
    assert.deepEqual(
      namkeenTypo.matches.map((m) => m.item.id),
      ['namkeen-peri-peri-trail-mix']
    );

    const popcornSpaced = searchProductsByIdentity(CATALOG, 'pop crn');
    assert.deepEqual(
      popcornSpaced.matches.map((m) => m.item.id),
      ['popcorn-salted-caramel']
    );
  });

  it('does not fuzzy-match short words against unrelated terms (e.g. chips != chili)', () => {
    const chipsResult = searchProductsByIdentity(CATALOG, 'chips');
    assert.equal(
      chipsResult.matches.some((m) => m.item.id === 'chili-roasted-nuts'),
      false
    );
  });

  it('ranks exact/prefix name matches ahead of category/subcategory and fuzzy matches', () => {
    const customCatalog: MockSearchProduct[] = [
      {
        id: 'cat-match',
        name: 'Fiery Peri-Peri Rings',
        shortName: 'Peri Rings',
        category: 'Chips',
        subcategory: 'Spicy',
        shortDescription: '',
        ingredients: '',
        availableSizes: ['50g'],
      },
      {
        id: 'exact-name',
        name: 'Chips Classic',
        shortName: 'Chips Classic',
        category: 'Chips',
        subcategory: 'Classic',
        shortDescription: '',
        ingredients: '',
        availableSizes: ['50g'],
      },
    ];

    const res = searchProductsByIdentity(customCatalog, 'chips');
    assert.deepEqual(
      res.matches.map((m) => m.item.id),
      ['exact-name', 'cat-match']
    );
  });
});
