import { BRAND_IMAGES, getProductById, PRODUCTS } from '../data/products';
import { Order, PackSize, Product } from '../types';

const PRODUCT_IMAGE_MAP = new Map<string, string>(
  PRODUCTS.map((p) => [p.id, p.image])
);

export function resolveCatalogImage(imageOrKey: string, fallbackProductId?: string): string {
  if (!imageOrKey) {
    return fallbackProductId ? getProductById(fallbackProductId).image : BRAND_IMAGES.makhanaBowl;
  }
  if (imageOrKey === 'brand-makhana-bowl') {
    return BRAND_IMAGES.makhanaBowl;
  }
  if (PRODUCT_IMAGE_MAP.has(imageOrKey)) {
    return PRODUCT_IMAGE_MAP.get(imageOrKey)!;
  }
  if (
    imageOrKey.startsWith('http://') ||
    imageOrKey.startsWith('https://') ||
    imageOrKey.startsWith('data:') ||
    imageOrKey.startsWith('/assets/')
  ) {
    return imageOrKey;
  }
  return fallbackProductId ? getProductById(fallbackProductId).image : imageOrKey;
}

export function hydrateBackendProduct(raw: Product): Product {
  return {
    ...raw,
    image: resolveCatalogImage(raw.image, raw.id),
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
  return Array.from(sizeSet).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
}

export function isProductInStock(product: Product): boolean {
  return product.inStock !== false;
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
