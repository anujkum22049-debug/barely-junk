import { BRAND_IMAGES } from '../data/products';
import type {
  PageRoute,
  Product,
  ProductCategory,
  ProductReviewSummary,
  StoreSettings,
} from '../types';
import {
  buildCorePageSeoDescriptor,
  buildRoutePath,
  isPrivateRoute,
  parseLocationToRouteState,
  type PageSeoDescriptor,
  type ParsedRouteLocation,
} from './seoDescriptor';

export {
  buildRoutePath,
  isPrivateRoute,
  parseLocationToRouteState,
  type PageSeoDescriptor,
  type ParsedRouteLocation,
};

export function buildPageSeoDescriptor(params: {
  page: PageRoute;
  origin: string;
  products: Product[];
  selectedProductId: string;
  shopCategory: ProductCategory | 'All';
  searchQuery: string;
  storeSettings: StoreSettings;
  activeProductReviewSummary?: ProductReviewSummary | null;
  knownCategories?: readonly string[];
}): PageSeoDescriptor {
  return buildCorePageSeoDescriptor({
    ...params,
    logoAsset: BRAND_IMAGES.logo,
    strictProductMatch: false,
  });
}
