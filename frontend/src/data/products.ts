import heroBannerImg from '../assets/images/hero_banner.webp';
import logoImg from '../assets/images/barely_junk_logo.webp';
import bunnyMaskImg from '../assets/images/barely_junk_bunny_mask.webp';
import wordmarkMaskImg from '../assets/images/barely_junk_wordmark_mask.webp';
import canisterMakhanaImg from '../assets/images/bj_canister_makhana_1797265327647.jpg';
import canisterChipsImg from '../assets/images/bj_canister_chips_1797265327111.jpg';
import canisterCookiesImg from '../assets/images/bj_canister_cookies_1797265326502.jpg';
import canisterNutsImg from '../assets/images/bj_canister_nuts_1797265329281.jpg';
import canisterWafersImg from '../assets/images/bj_canister_wafers_1797265329141.jpg';
import canisterChocolateImg from '../assets/images/bj_canister_chocolate_1797265329331.jpg';
import sourCreamImg from '../assets/images/product_sour_cream_onion_1794508253532.jpg';
import tangyMasalaImg from '../assets/images/product_tangy_masala_1794508253909.jpg';
import chatpataMixImg from '../assets/images/product_chatpata_mix_1794508254630.jpg';
import classicSaltedImg from '../assets/images/product_classic_salted_1794508254913.jpg';
import periPeriImg from '../assets/images/product_peri_peri_1794508255035.jpg';
import masalaMagicImg from '../assets/images/product_masala_magic_1794508255787.jpg';
import makhanaBowlImg from '../assets/images/login_makhana_bowl_1794508256213.jpg';
import { Product } from '../types';

export const BRAND_IMAGES = {
  heroBanner: heroBannerImg,
  logo: logoImg,
  bunnyMask: bunnyMaskImg,
  wordmarkMask: wordmarkMaskImg,
  makhanaBowl: makhanaBowlImg,
};

export const HERO_CANISTER_IMAGES = {
  makhana: canisterMakhanaImg,
  chips: canisterChipsImg,
  cookies: canisterCookiesImg,
  nuts: canisterNutsImg,
  wafers: canisterWafersImg,
  chocolate: canisterChocolateImg,
};

export const PRODUCTS: Product[] = [
  {
    id: 'makhana-sour-cream-onion',
    slug: 'makhana-chips-sour-cream-onion',
    name: 'Makhana Chips (Sour Cream & Onion)',
    shortName: 'Sour Cream & Onion',
    category: 'Makhana',
    subcategory: 'Flavoured Makhana',
    inStock: true,
    shortDescription:
      'Light, crunchy and full of flavour — our Makhana Chips are the perfect guilt-free snack!',
    fullDescription:
      'A perfect blend of taste and crunch. Made with roasted makhana (fox nuts) and herb seasonings, these chips are light, crisp, and satisfying.',
    ingredients:
      'Roasted Fox Nuts (Makhana 68%), Cold-Pressed Sunflower Oil, Milk Solids, Dehydrated Onion Powder, Parsley, Chives, Rock Salt, Black Pepper.',
    image: sourCreamImg,
    gallery: [sourCreamImg, makhanaBowlImg, periPeriImg],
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
    nutrition: [
      { label: 'Energy', per100g: '412 kcal' },
      { label: 'Protein', per100g: '9.8 g' },
      { label: 'Carbohydrates', per100g: '64.0 g' },
      { label: 'Dietary Fibre', per100g: '7.4 g' },
      { label: 'Total Fat', per100g: '12.5 g' },
      { label: 'Added Sugar', per100g: '0.0 g' },
    ],
  },
  {
    id: 'makhana-tangy-masala',
    slug: 'makhana-chips-tangy-masala',
    name: 'Makhana Chips (Tangy Masala)',
    shortName: 'Tangy Masala',
    category: 'Makhana',
    subcategory: 'Flavoured Makhana',
    inStock: true,
    shortDescription:
      'Zesty Indian spices tossed over crisp roasted fox nuts for bold crunch without the oil crash.',
    fullDescription:
      'Crafted for masala lovers who want real crunch without deep-fried heaviness. Roasted lotus seeds coated with sun-dried tomato, amchur, cumin, and mild red chilli.',
    ingredients:
      'Roasted Fox Nuts (Makhana 66%), Rice Bran Oil, Tomato Powder, Dry Mango Powder (Amchur), Roasted Cumin, Black Salt, Kashmiri Chilli.',
    image: tangyMasalaImg,
    gallery: [tangyMasalaImg, makhanaBowlImg, sourCreamImg],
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
    nutrition: [
      { label: 'Energy', per100g: '405 kcal' },
      { label: 'Protein', per100g: '9.4 g' },
      { label: 'Carbohydrates', per100g: '65.2 g' },
      { label: 'Dietary Fibre', per100g: '7.8 g' },
      { label: 'Total Fat', per100g: '11.4 g' },
      { label: 'Added Sugar', per100g: '0.5 g' },
    ],
  },
  {
    id: 'namkeen-chatpata-mix',
    slug: 'namkeen-chatpata-mix',
    name: 'Namkeen Mix (Chatpata Mix)',
    shortName: 'Chatpata Mix',
    category: 'Namkeen',
    subcategory: 'Mixtures',
    inStock: true,
    shortDescription:
      'Crunchy roasted chickpea sev, peanuts, and moong dal tossed in classic street-style chaat spices.',
    fullDescription:
      'Our modern take on classic Indian namkeen — roasted rather than heavy-fried, balanced with protein-rich lentils, crunchy peanuts, and bright chaat masala.',
    ingredients:
      'Chickpea Flour Sev (42%), Roasted Peanuts, Split Moong Dal, Puffed Rice, Cold-Pressed Groundnut Oil, Chaat Masala, Turmeric, Pink Salt.',
    image: chatpataMixImg,
    gallery: [chatpataMixImg, masalaMagicImg, makhanaBowlImg],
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
    nutrition: [
      { label: 'Energy', per100g: '448 kcal' },
      { label: 'Protein', per100g: '14.2 g' },
      { label: 'Carbohydrates', per100g: '52.0 g' },
      { label: 'Dietary Fibre', per100g: '8.1 g' },
      { label: 'Total Fat', per100g: '19.5 g' },
      { label: 'Added Sugar', per100g: '0.0 g' },
    ],
  },
  {
    id: 'potato-chips-classic-salted',
    slug: 'potato-chips-classic-salted',
    name: 'Potato Chips (Classic Salted)',
    shortName: 'Classic Salted',
    category: 'Chips',
    subcategory: 'Potato Chips',
    inStock: true,
    shortDescription:
      'Thinly sliced farm-grown potatoes cooked in small batches with pure Himalayan pink salt.',
    fullDescription:
      'Clean-label potato chips done right: only three real ingredients — selected low-sugar potatoes, cold-pressed sunflower oil, and mineral-rich Himalayan pink salt.',
    ingredients:
      'Selected Potatoes (84%), Cold-Pressed High-Oleic Sunflower Oil, Himalayan Pink Salt.',
    image: classicSaltedImg,
    gallery: [classicSaltedImg, sourCreamImg, makhanaBowlImg],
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
    nutrition: [
      { label: 'Energy', per100g: '490 kcal' },
      { label: 'Protein', per100g: '6.5 g' },
      { label: 'Carbohydrates', per100g: '56.0 g' },
      { label: 'Dietary Fibre', per100g: '4.8 g' },
      { label: 'Total Fat', per100g: '26.0 g' },
      { label: 'Added Sugar', per100g: '0.0 g' },
    ],
  },
  {
    id: 'peri-peri-makhana',
    slug: 'peri-peri-makhana',
    name: 'Peri Peri Makhana',
    shortName: 'Peri Peri',
    category: 'Healthy Snacks',
    subcategory: 'Spiced Makhana',
    inStock: true,
    shortDescription:
      'Fiery smoked paprika, bird’s eye chilli, and citrus zest roasted onto jumbo lotus seeds.',
    fullDescription:
      'Our boldest flavour yet. Jumbo grade-A Bihar makhana roasted to airy crispness and dusted with a bold peri peri spice blend.',
    ingredients:
      'Jumbo Roasted Makhana (70%), Olive Oil, Smoked Paprika, Bird’s Eye Chilli, Garlic Powder, Oregano, Lemon Zest, Sea Salt.',
    image: periPeriImg,
    gallery: [periPeriImg, makhanaBowlImg, sourCreamImg],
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
    nutrition: [
      { label: 'Energy', per100g: '398 kcal' },
      { label: 'Protein', per100g: '10.1 g' },
      { label: 'Carbohydrates', per100g: '63.4 g' },
      { label: 'Dietary Fibre', per100g: '8.0 g' },
      { label: 'Total Fat', per100g: '10.8 g' },
      { label: 'Added Sugar', per100g: '0.0 g' },
    ],
  },
  {
    id: 'namkeen-masala-magic',
    slug: 'namkeen-masala-magic',
    name: 'Namkeen Mix (Masala Magic)',
    shortName: 'Masala Magic',
    category: 'Healthy Snacks',
    subcategory: 'Roasted Mixtures',
    inStock: true,
    shortDescription:
      'Wholesome roasted cashews, curry leaves, crisp sev, and spiced seeds for everyday snacking.',
    fullDescription:
      'A comforting bowl of crunchy sev, whole roasted cashews, peanuts, and aromatic curry leaves — seasoned with freshly ground coriander, fennel, and black pepper.',
    ingredients:
      'Roasted Besan Sev, Cashews (12%), Peanuts, Curry Leaves, Whole Coriander, Fennel, Black Pepper, Cold-Pressed Sunflower Oil, Rock Salt.',
    image: masalaMagicImg,
    gallery: [masalaMagicImg, chatpataMixImg, makhanaBowlImg],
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
    nutrition: [
      { label: 'Energy', per100g: '456 kcal' },
      { label: 'Protein', per100g: '15.0 g' },
      { label: 'Carbohydrates', per100g: '49.8 g' },
      { label: 'Dietary Fibre', per100g: '7.6 g' },
      { label: 'Total Fat', per100g: '21.0 g' },
      { label: 'Added Sugar', per100g: '0.0 g' },
    ],
  },
];

export function getProductById(id: string): Product {
  return PRODUCTS.find((p) => p.id === id) ?? PRODUCTS[0];
}
