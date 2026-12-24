import { BRAND_IMAGES, getProductById, PRODUCTS } from '../data/products';
import { Order, PackSize, Product } from '../types';
import { comparePackSizes } from '../../../shared/packSize.ts';
import { isProductAvailable } from '../../../shared/catalogInterleave.ts';
import {
  isSafeProductImageValue,
  sanitizeSafeImageValue,
} from './imageValidation';

export { isSafeProductImageValue };

const PRODUCT_IMAGE_MAP = new Map<string, string>(
  PRODUCTS.map((p) => [p.id, p.image])
);

export function resolveCatalogImage(imageOrKey: string, fallbackProductId?: string): string {
  const fallback = fallbackProductId
    ? getProductById(fallbackProductId).image
    : BRAND_IMAGES.makhanaBowl;
  const value = (imageOrKey ?? '').trim();
  if (!value) {
    return fallback;
  }
  if (value === 'brand-makhana-bowl') {
    return BRAND_IMAGES.makhanaBowl;
  }
  if (PRODUCT_IMAGE_MAP.has(value)) {
    return PRODUCT_IMAGE_MAP.get(value)!;
  }
  return sanitizeSafeImageValue(value, fallback);
}

export function hydrateBackendProduct(raw: Product): Product {
  const rawLineImage =
    typeof raw.productLineImage === 'string' ? raw.productLineImage.trim() : '';
  return {
    ...raw,
    image: resolveCatalogImage(raw.image, raw.id),
    productLineImage: rawLineImage
      ? resolveCatalogImage(rawLineImage, raw.id)
      : undefined,
    gallery: raw.gallery.map((g) => resolveCatalogImage(g, raw.id)),
  };
}

export function hydrateBackendOrderImages(raw: Order): Order {
  return {
    ...raw,
    items: raw.items.map((item) => ({
      ...item,
      image: resolveCatalogImage(item.image, item.productId),
    })),
  };
}

export interface SubcategoryNode {
  name: string;
  count: number;
}

export interface CategoryNode {
  name: string;
  count: number;
  image: string;
  subcategories: SubcategoryNode[];
}

export function buildCategoryTree(products: Product[]): CategoryNode[] {
  const categoryMap = new Map<
    string,
    {
      count: number;
      image: string;
      subMap: Map<string, number>;
    }
  >();

  for (const product of products) {
    if (product.isActive === false) {
      continue;
    }
    const categoryName = product.category.trim();
    if (!categoryName) continue;

    let entry = categoryMap.get(categoryName);
    if (!entry) {
      entry = {
        count: 0,
        image: product.image,
        subMap: new Map<string, number>(),
      };
      categoryMap.set(categoryName, entry);
    }

    entry.count += 1;

    const subName = product.subcategory?.trim();
    if (subName) {
      entry.subMap.set(subName, (entry.subMap.get(subName) ?? 0) + 1);
    }
  }

  return Array.from(categoryMap.entries()).map(([name, info]) => ({
    name,
    count: info.count,
    image: info.image,
    subcategories: Array.from(info.subMap.entries()).map(([subName, count]) => ({
      name: subName,
      count,
    })),
  }));
}

export function extractPackSizes(products: Product[]): PackSize[] {
  const sizeSet = new Set<PackSize>();
  for (const product of products) {
    for (const size of product.availableSizes) {
      sizeSet.add(size);
    }
  }
  return Array.from(sizeSet).sort(comparePackSizes);
}

export function isProductInStock(product: Product): boolean {
  return isProductAvailable(product);
}

export function isVariantInStock(product: Product, packSize: PackSize): boolean {
  if (!isProductInStock(product)) return false;
  if (product.variantAvailability && product.variantAvailability[packSize] === false) {
    return false;
  }
  if (product.variantStock && typeof product.variantStock[packSize] === 'number') {
    return product.variantStock[packSize] > 0;
  }
  return true;
}

export function getVariantMaxOrderableQty(product: Product, packSize: PackSize): number {
  if (!isVariantInStock(product, packSize)) return 0;
  const stock = product.variantStock?.[packSize];
  if (typeof stock === 'number' && Number.isFinite(stock)) {
    return Math.min(25, Math.max(0, Math.floor(stock)));
  }
  return 25;
}

export function resolveProductById(products: Product[], productId: string): Product {
  return products.find((item) => item.id === productId) ?? getProductById(productId);
}

export function getPackPricing(
  product: Product,
  packSize: PackSize
): { price: number; mrp: number } {
  return product.prices[packSize] ?? product.prices[product.defaultSize];
}

export {
  getBestSellerLineProducts,
  interleaveProductsByCategory,
  resolveProductLineImage,
  sortProductsInStockFirst,
} from '../../../shared/catalogInterleave.ts';

