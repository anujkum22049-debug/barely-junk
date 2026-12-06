import {
  ensureMongoIndexes,
  getCols,
  isDatabaseConfigured,
  runMongoTransaction,
} from './mongodb.ts';
import { DEFAULT_STORE_SETTINGS } from '../services/storeSettings.ts';

interface SeedProduct {
  id: string;
  slug: string;
  name: string;
  shortName: string;
  category: string;
  subcategory: string;
  inStock: boolean;
  isActive: boolean;
  shortDescription: string;
  fullDescription: string;
  ingredients: string;
  imageKey: string;
  galleryKeys: string[];
  defaultSize: '50g' | '100g' | '200g';
  isBestSeller: boolean;
  popularityScore: number;
  isNew: boolean;
  dietary: string[];
  nutrition: { label: string; per100g: string }[];
  prices: Record<'50g' | '100g' | '200g', { price: number; mrp: number }>;
}

const SEED_PRODUCTS: SeedProduct[] = [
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
    imageKey: 'makhana-sour-cream-onion',
    galleryKeys: ['makhana-sour-cream-onion', 'brand-makhana-bowl', 'peri-peri-makhana'],
    defaultSize: '100g',
    isBestSeller: true,
    popularityScore: 99,
    isNew: false,
    dietary: ['Vegetarian', 'Gluten Free', 'High Protein'],
    nutrition: [
      { label: 'Energy', per100g: '412 kcal' },
      { label: 'Protein', per100g: '9.8 g' },
      { label: 'Carbohydrates', per100g: '64.0 g' },
      { label: 'Dietary Fibre', per100g: '7.4 g' },
      { label: 'Total Fat', per100g: '12.5 g' },
      { label: 'Added Sugar', per100g: '0.0 g' },
    ],
    prices: {
      '50g': { price: 59, mrp: 75 },
      '100g': { price: 99, mrp: 120 },
      '200g': { price: 185, mrp: 230 },
    },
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
    imageKey: 'makhana-tangy-masala',
    galleryKeys: ['makhana-tangy-masala', 'brand-makhana-bowl', 'makhana-sour-cream-onion'],
    defaultSize: '100g',
    isBestSeller: true,
    popularityScore: 95,
    isNew: false,
    dietary: ['Vegetarian', 'Gluten Free'],
    nutrition: [
      { label: 'Energy', per100g: '405 kcal' },
      { label: 'Protein', per100g: '9.4 g' },
      { label: 'Carbohydrates', per100g: '65.2 g' },
      { label: 'Dietary Fibre', per100g: '7.8 g' },
      { label: 'Total Fat', per100g: '11.4 g' },
      { label: 'Added Sugar', per100g: '0.5 g' },
    ],
    prices: {
      '50g': { price: 59, mrp: 75 },
      '100g': { price: 99, mrp: 120 },
      '200g': { price: 185, mrp: 230 },
    },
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
    imageKey: 'namkeen-chatpata-mix',
    galleryKeys: ['namkeen-chatpata-mix', 'namkeen-masala-magic', 'brand-makhana-bowl'],
    defaultSize: '100g',
    isBestSeller: true,
    popularityScore: 89,
    isNew: false,
    dietary: ['Vegetarian', 'High Protein'],
    nutrition: [
      { label: 'Energy', per100g: '448 kcal' },
      { label: 'Protein', per100g: '14.2 g' },
      { label: 'Carbohydrates', per100g: '52.0 g' },
      { label: 'Dietary Fibre', per100g: '8.1 g' },
      { label: 'Total Fat', per100g: '19.5 g' },
      { label: 'Added Sugar', per100g: '0.0 g' },
    ],
    prices: {
      '50g': { price: 45, mrp: 55 },
      '100g': { price: 79, mrp: 99 },
      '200g': { price: 149, mrp: 189 },
    },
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
    imageKey: 'potato-chips-classic-salted',
    galleryKeys: ['potato-chips-classic-salted', 'makhana-sour-cream-onion', 'brand-makhana-bowl'],
    defaultSize: '100g',
    isBestSeller: true,
    popularityScore: 91,
    isNew: false,
    dietary: ['Vegetarian', 'Gluten Free'],
    nutrition: [
      { label: 'Energy', per100g: '490 kcal' },
      { label: 'Protein', per100g: '6.5 g' },
      { label: 'Carbohydrates', per100g: '56.0 g' },
      { label: 'Dietary Fibre', per100g: '4.8 g' },
      { label: 'Total Fat', per100g: '26.0 g' },
      { label: 'Added Sugar', per100g: '0.0 g' },
    ],
    prices: {
      '50g': { price: 40, mrp: 50 },
      '100g': { price: 69, mrp: 89 },
      '200g': { price: 129, mrp: 165 },
    },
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
    imageKey: 'peri-peri-makhana',
    galleryKeys: ['peri-peri-makhana', 'brand-makhana-bowl', 'makhana-sour-cream-onion'],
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
    prices: {
      '50g': { price: 59, mrp: 75 },
      '100g': { price: 99, mrp: 120 },
      '200g': { price: 189, mrp: 235 },
    },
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
    imageKey: 'namkeen-masala-magic',
    galleryKeys: ['namkeen-masala-magic', 'namkeen-chatpata-mix', 'brand-makhana-bowl'],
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
    prices: {
      '50g': { price: 45, mrp: 55 },
      '100g': { price: 79, mrp: 99 },
      '200g': { price: 149, mrp: 189 },
    },
  },
];

/**
 * Admin authorization is strictly derived from process.env.ADMIN_EMAILS.
 * No hardcoded owner or demo email addresses are ever authorized.
 */
export function getConfiguredAdminEmails(): Set<string> {
  const configured = (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return new Set(configured);
}

export async function syncConfiguredAdminRoles(): Promise<void> {
  const adminEmails = Array.from(getConfiguredAdminEmails());
  const cols = await getCols();
  const nowIso = new Date().toISOString();

  if (adminEmails.length > 0) {
    await cols.users.updateMany(
      { email: { $in: adminEmails } },
      { $set: { role: 'admin', updatedAt: nowIso } }
    );
    await cols.users.updateMany(
      { email: { $nin: adminEmails } },
      { $set: { role: 'customer', updatedAt: nowIso } }
    );
  } else {
    await cols.users.updateMany(
      { role: 'admin' },
      { $set: { role: 'customer', updatedAt: nowIso } }
    );
  }
}

let seededOnce = false;

export async function seedDatabaseIfEmpty(): Promise<void> {
  if (!isDatabaseConfigured()) return;
  if (seededOnce) return;

  if (process.env.RUN_DB_MIGRATIONS_ON_BOOT !== 'false') {
    await ensureMongoIndexes();
  }

  const cols = await getCols();
  const nowIso = new Date().toISOString();

  const existingProductCount = await cols.products.countDocuments();
  if (existingProductCount === 0) {
    await runMongoTransaction(async (session) => {
      const opts = session ? { session } : {};
      for (const item of SEED_PRODUCTS) {
        await cols.products.updateOne(
          { id: item.id },
          {
            $setOnInsert: {
              id: item.id,
              slug: item.slug,
              name: item.name,
              shortName: item.shortName,
              category: item.category,
              subcategory: item.subcategory,
              inStock: item.inStock,
              isActive: item.isActive,
              shortDescription: item.shortDescription,
              fullDescription: item.fullDescription,
              ingredients: item.ingredients,
              imageKey: item.imageKey,
              galleryKeysJson: JSON.stringify(item.galleryKeys),
              defaultSize: item.defaultSize,
              isBestSeller: item.isBestSeller,
              popularityScore: item.popularityScore,
              isNew: item.isNew,
              dietaryJson: JSON.stringify(item.dietary),
              nutritionJson: JSON.stringify(item.nutrition),
              createdAt: nowIso,
              updatedAt: nowIso,
            },
          },
          { upsert: true, ...opts }
        );

        for (const packSize of ['50g', '100g', '200g'] as const) {
          const pricing = item.prices[packSize];
          await cols.productVariants.updateOne(
            { id: `${item.id}__${packSize}` },
            {
              $setOnInsert: {
                id: `${item.id}__${packSize}`,
                productId: item.id,
                packSize,
                pricePaise: pricing.price * 100,
                mrpPaise: pricing.mrp * 100,
                stockCount: 100,
                isAvailable: true,
              },
            },
            { upsert: true, ...opts }
          );
        }
      }
    });
  }

  // Ensure singleton default store_settings document exists idempotently
  await cols.storeSettings.updateOne(
    { id: 'default' },
    {
      $setOnInsert: {
        id: 'default',
        storeName: DEFAULT_STORE_SETTINGS.storeName,
        supportEmail: DEFAULT_STORE_SETTINGS.supportEmail,
        supportPhone: DEFAULT_STORE_SETTINGS.supportPhone,
        supportHours: DEFAULT_STORE_SETTINGS.supportHours,
        deliveryFeePaise: DEFAULT_STORE_SETTINGS.deliveryFeeRupees * 100,
        freeDeliveryThresholdPaise: DEFAULT_STORE_SETTINGS.freeDeliveryThresholdRupees * 100,
        handlingFeePaise: DEFAULT_STORE_SETTINGS.handlingFeeRupees * 100,
        minOrderValuePaise: DEFAULT_STORE_SETTINGS.minOrderValueRupees * 100,
        onlineReservationTtlMinutes: DEFAULT_STORE_SETTINGS.onlineReservationTtlMinutes,
        lowStockThreshold: DEFAULT_STORE_SETTINGS.lowStockThreshold,
        estimatedDispatchHours: DEFAULT_STORE_SETTINGS.estimatedDispatchHours,
        enableOnlinePayment: DEFAULT_STORE_SETTINGS.enableOnlinePayment,
        enableCod: false,
        isStoreOpen: DEFAULT_STORE_SETTINGS.isStoreOpen,
        closureNotice: DEFAULT_STORE_SETTINGS.closureNotice,
        legalEntityName: '',
        businessAddress: '',
        gstin: '',
        fssaiLicense: '',
        grievanceOfficerName: '',
        grievanceOfficerEmail: '',
        gstEnabled: false,
        gstRateBps: 0,
        hsnCode: '',
        pricesIncludeGst: true,
        serviceabilityMode: 'all',
        serviceablePincodesText: '',
        updatedByEmail: null,
        updatedAt: nowIso,
      },
    },
    { upsert: true }
  );

  await syncConfiguredAdminRoles();
  seededOnce = true;
}
