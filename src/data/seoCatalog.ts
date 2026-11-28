import type { Product, ProductCategory } from '../types.ts';

export const DEFAULT_PUBLIC_OG_IMAGE_PATH = '/assets/products/hero-banner.webp';
export const DEFAULT_PUBLIC_LOGO_PATH = '/assets/products/barely-junk-logo.webp';

export const PUBLIC_PRODUCT_OG_IMAGE_BY_KEY: Record<string, string> = {
  'makhana-sour-cream-onion': '/assets/products/sour-cream-onion.jpg',
  'makhana-tangy-masala': '/assets/products/tangy-masala.jpg',
  'namkeen-chatpata-mix': '/assets/products/chatpata-mix.jpg',
  'potato-chips-classic-salted': '/assets/products/classic-salted.jpg',
  'peri-peri-makhana': '/assets/products/peri-peri.jpg',
  'namkeen-masala-magic': '/assets/products/masala-magic.jpg',
  'brand-makhana-bowl': '/assets/products/makhana-bowl.jpg',
};

export function resolvePublicProductOgImage(
  imageOrKey: string | undefined,
  productId?: string
): string {
  const key = (imageOrKey || '').trim();
  if (key && PUBLIC_PRODUCT_OG_IMAGE_BY_KEY[key]) {
    return PUBLIC_PRODUCT_OG_IMAGE_BY_KEY[key];
  }
  if (key.startsWith('http://') || key.startsWith('https://') || key.startsWith('/')) {
    return key;
  }
  if (productId && PUBLIC_PRODUCT_OG_IMAGE_BY_KEY[productId]) {
    return PUBLIC_PRODUCT_OG_IMAGE_BY_KEY[productId];
  }
  return DEFAULT_PUBLIC_OG_IMAGE_PATH;
}

export interface StaticSeoProductEntry {
  id: string;
  slug: string;
  name: string;
  shortName: string;
  category: ProductCategory;
  subcategory?: string;
  inStock: boolean;
  isActive: boolean;
  shortDescription: string;
  fullDescription: string;
  ingredients: string;
  image: string;
  prices: Product['prices'];
  availableSizes: Product['availableSizes'];
  defaultSize: Product['defaultSize'];
  isBestSeller?: boolean;
  popularityScore?: number;
  isNew?: boolean;
  dietary: Product['dietary'];
}

export const SEO_STATIC_PRODUCTS: StaticSeoProductEntry[] = [
  {
    id: 'makhana-sour-cream-onion',
    slug: 'makhana-chips-sour-cream-onion',
    name: 'Makhana Chips (Sour Cream & Onion)',
    shortName: 'Sour Cream & Onion',
    category: 'Makhana',
    subcategory: 'Flavoured Makhana',
    inStock: true,
    isActive: true,
    shortDescription:
      'Light, crunchy and full of flavour — our Makhana Chips are the perfect guilt-free snack!',
    fullDescription:
      'A perfect blend of taste and crunch. Made with roasted makhana (fox nuts) and herb seasonings, these chips are light, crisp, and satisfying.',
    ingredients:
      'Roasted Fox Nuts (Makhana 68%), Cold-Pressed Sunflower Oil, Milk Solids, Dehydrated Onion Powder, Parsley, Chives, Rock Salt, Black Pepper.',
    image: '/assets/products/sour-cream-onion.jpg',
    prices: {
      '50g': { price: 59, mrp: 75 },
      '100g': { price: 99, mrp: 120 },
      '200g': { price: 185, mrp: 230 },
    },
    availableSizes: ['50g', '100g', '200g'],
    defaultSize: '100g',
    isBestSeller: true,
    popularityScore: 99,
    dietary: ['Vegetarian', 'Gluten Free', 'High Protein'],
  },
  {
    id: 'makhana-tangy-masala',
    slug: 'makhana-chips-tangy-masala',
    name: 'Makhana Chips (Tangy Masala)',
    shortName: 'Tangy Masala',
    category: 'Makhana',
    subcategory: 'Flavoured Makhana',
    inStock: true,
    isActive: true,
    shortDescription:
      'Zesty Indian spices tossed over crisp roasted fox nuts for bold crunch without the oil crash.',
    fullDescription:
      'Crafted for masala lovers who want real crunch without deep-fried heaviness. Roasted lotus seeds coated with sun-dried tomato, amchur, cumin, and mild red chilli.',
    ingredients:
      'Roasted Fox Nuts (Makhana 66%), Rice Bran Oil, Tomato Powder, Dry Mango Powder (Amchur), Roasted Cumin, Black Salt, Kashmiri Chilli.',
    image: '/assets/products/tangy-masala.jpg',
    prices: {
      '50g': { price: 59, mrp: 75 },
      '100g': { price: 99, mrp: 120 },
      '200g': { price: 185, mrp: 230 },
    },
    availableSizes: ['50g', '100g', '200g'],
    defaultSize: '100g',
    isBestSeller: true,
    popularityScore: 95,
    dietary: ['Vegetarian', 'Gluten Free'],
  },
  {
    id: 'namkeen-chatpata-mix',
    slug: 'namkeen-chatpata-mix',
    name: 'Namkeen Mix (Chatpata Mix)',
    shortName: 'Chatpata Mix',
    category: 'Namkeen',
    subcategory: 'Mixtures',
    inStock: true,
    isActive: true,
    shortDescription:
      'Crunchy roasted chickpea sev, peanuts, and moong dal tossed in classic street-style chaat spices.',
    fullDescription:
      'Our modern take on classic Indian namkeen — roasted rather than heavy-fried, balanced with protein-rich lentils, crunchy peanuts, and bright chaat masala.',
    ingredients:
      'Chickpea Flour Sev (42%), Roasted Peanuts, Split Moong Dal, Puffed Rice, Cold-Pressed Groundnut Oil, Chaat Masala, Turmeric, Pink Salt.',
    image: '/assets/products/chatpata-mix.jpg',
    prices: {
      '50g': { price: 45, mrp: 55 },
      '100g': { price: 79, mrp: 99 },
      '200g': { price: 149, mrp: 189 },
    },
    availableSizes: ['50g', '100g', '200g'],
    defaultSize: '100g',
    isBestSeller: true,
    popularityScore: 89,
    dietary: ['Vegetarian', 'High Protein'],
  },
  {
    id: 'potato-chips-classic-salted',
    slug: 'potato-chips-classic-salted',
    name: 'Potato Chips (Classic Salted)',
    shortName: 'Classic Salted',
    category: 'Chips',
    subcategory: 'Potato Chips',
    inStock: true,
    isActive: true,
    shortDescription:
      'Thinly sliced farm-grown potatoes cooked in small batches with pure Himalayan pink salt.',
    fullDescription:
      'Clean-label potato chips done right: only three real ingredients — selected low-sugar potatoes, cold-pressed sunflower oil, and mineral-rich Himalayan pink salt.',
    ingredients:
      'Selected Potatoes (84%), Cold-Pressed High-Oleic Sunflower Oil, Himalayan Pink Salt.',
    image: '/assets/products/classic-salted.jpg',
    prices: {
      '50g': { price: 40, mrp: 50 },
      '100g': { price: 69, mrp: 89 },
      '200g': { price: 129, mrp: 165 },
    },
    availableSizes: ['50g', '100g', '200g'],
    defaultSize: '100g',
    isBestSeller: true,
    popularityScore: 91,
    dietary: ['Vegetarian', 'Gluten Free'],
  },
  {
    id: 'peri-peri-makhana',
    slug: 'peri-peri-makhana',
    name: 'Peri Peri Makhana',
    shortName: 'Peri Peri',
    category: 'Healthy Snacks',
    subcategory: 'Spiced Makhana',
    inStock: true,
    isActive: true,
    shortDescription:
      'Fiery smoked paprika, bird’s eye chilli, and citrus zest roasted onto jumbo lotus seeds.',
    fullDescription:
      'Our boldest flavour yet. Jumbo grade-A Bihar makhana roasted to airy crispness and dusted with a bold peri peri spice blend.',
    ingredients:
      'Jumbo Roasted Makhana (70%), Olive Oil, Smoked Paprika, Bird’s Eye Chilli, Garlic Powder, Oregano, Lemon Zest, Sea Salt.',
    image: '/assets/products/peri-peri.jpg',
    prices: {
      '50g': { price: 59, mrp: 75 },
      '100g': { price: 99, mrp: 120 },
      '200g': { price: 189, mrp: 235 },
    },
    availableSizes: ['50g', '100g', '200g'],
    defaultSize: '100g',
    isBestSeller: false,
    popularityScore: 93,
    isNew: true,
    dietary: ['Vegetarian', 'Gluten Free', 'High Protein'],
  },
  {
    id: 'namkeen-masala-magic',
    slug: 'namkeen-masala-magic',
    name: 'Namkeen Mix (Masala Magic)',
    shortName: 'Masala Magic',
    category: 'Healthy Snacks',
    subcategory: 'Roasted Mixtures',
    inStock: true,
    isActive: true,
    shortDescription:
      'Wholesome roasted cashews, curry leaves, crisp sev, and spiced seeds for everyday snacking.',
    fullDescription:
      'A comforting bowl of crunchy sev, whole roasted cashews, peanuts, and aromatic curry leaves — seasoned with freshly ground coriander, fennel, and black pepper.',
    ingredients:
      'Roasted Besan Sev, Cashews (12%), Peanuts, Curry Leaves, Whole Coriander, Fennel, Black Pepper, Cold-Pressed Sunflower Oil, Rock Salt.',
    image: '/assets/products/masala-magic.jpg',
    prices: {
      '50g': { price: 45, mrp: 55 },
      '100g': { price: 79, mrp: 99 },
      '200g': { price: 149, mrp: 189 },
    },
    availableSizes: ['50g', '100g', '200g'],
    defaultSize: '100g',
    isBestSeller: false,
    popularityScore: 84,
    isNew: true,
    dietary: ['Vegetarian', 'High Protein'],
  },
];

export function toStaticSeoProducts(): Product[] {
  return SEO_STATIC_PRODUCTS.map((item) => ({
    ...item,
    isBestSeller: Boolean(item.isBestSeller),
    popularityScore: item.popularityScore ?? 0,
    gallery: [item.image],
    nutrition: [],
  }));
}
