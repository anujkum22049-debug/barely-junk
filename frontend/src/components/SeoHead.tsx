import React, { useEffect, useState } from 'react';
import { useStore } from '../context/StoreContext';
import { checkBackendDatabaseReady } from '../services/apiClient';
import {
  fetchPublicProductReviews,
  isLiveReviewApiConfigured,
} from '../services/reviewService';
import type { ProductReviewSummary } from '../types';
import { buildPageSeoDescriptor } from '../utils/seo';

function upsertMetaTag(
  attributeName: 'name' | 'property',
  attributeValue: string,
  content: string
): void {
  if (typeof document === 'undefined') return;
  const selector = `meta[${attributeName}="${attributeValue}"]`;
  const matches = Array.from(document.head.querySelectorAll<HTMLMetaElement>(selector));
  let el = matches[0] ?? null;
  for (let i = 1; i < matches.length; i += 1) {
    matches[i].remove();
  }
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attributeName, attributeValue);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function removeMetaTag(
  attributeName: 'name' | 'property',
  attributeValue: string
): void {
  if (typeof document === 'undefined') return;
  document.head
    .querySelectorAll<HTMLMetaElement>(`meta[${attributeName}="${attributeValue}"]`)
    .forEach((el) => el.remove());
}

function upsertCanonicalLink(href: string): void {
  if (typeof document === 'undefined') return;
  const matches = Array.from(
    document.head.querySelectorAll<HTMLLinkElement>('link[rel="canonical"]')
  );
  let link = matches[0] ?? null;
  for (let i = 1; i < matches.length; i += 1) {
    matches[i].remove();
  }
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'canonical');
    document.head.appendChild(link);
  }
  link.setAttribute('href', href);
}

function removeCanonicalLink(): void {
  if (typeof document === 'undefined') return;
  document.head
    .querySelectorAll<HTMLLinkElement>('link[rel="canonical"]')
    .forEach((el) => el.remove());
}

function upsertAlternateLlmsLink(href: string, title: string): void {
  if (typeof document === 'undefined') return;
  const selector = 'link[rel="alternate"][type="text/markdown"]';
  const matches = Array.from(document.head.querySelectorAll<HTMLLinkElement>(selector));
  let link = matches[0] ?? null;
  for (let i = 1; i < matches.length; i += 1) {
    matches[i].remove();
  }
  if (!link) {
    link = document.createElement('link');
    link.setAttribute('rel', 'alternate');
    link.setAttribute('type', 'text/markdown');
    document.head.appendChild(link);
  }
  link.setAttribute('title', title);
  link.setAttribute('href', href);
}

function syncJsonLdScript(schemas: Record<string, unknown>[]): void {
  if (typeof document === 'undefined') return;
  const scriptId = 'barely-junk-jsonld';
  const existingScripts = Array.from(
    document.head.querySelectorAll<HTMLScriptElement>(
      `script#${scriptId}, script[type="application/ld+json"][data-seo="barely-junk"]`
    )
  );
  const existing = existingScripts[0] ?? null;
  for (let i = 1; i < existingScripts.length; i += 1) {
    existingScripts[i].remove();
  }

  if (schemas.length === 0) {
    if (existing) existing.remove();
    return;
  }

  let scriptEl = existing;
  if (!scriptEl) {
    scriptEl = document.createElement('script');
    scriptEl.id = scriptId;
    scriptEl.type = 'application/ld+json';
    scriptEl.setAttribute('data-seo', 'barely-junk');
    document.head.appendChild(scriptEl);
  }
  scriptEl.textContent = JSON.stringify(
    schemas.length === 1 ? schemas[0] : schemas
  );
}

export const SeoHead: React.FC = () => {
  const {
    currentPage,
    products,
    selectedProductId,
    shopCategory,
    searchQuery,
    storeSettings,
    isOnline,
    isAuthenticated,
    user,
  } = useStore();

  const [productReviewSummary, setProductReviewSummary] =
    useState<ProductReviewSummary | null>(null);

  useEffect(() => {
    if (!isOnline || currentPage !== 'product' || !selectedProductId || !isLiveReviewApiConfigured()) {
      setProductReviewSummary(null);
      return;
    }

    const controller = new AbortController();
    let active = true;

    void checkBackendDatabaseReady().then((ready) => {
      if (!active || !ready || controller.signal.aborted) {
        return;
      }
      fetchPublicProductReviews(selectedProductId, controller.signal)
        .then((res) => {
          if (active && !controller.signal.aborted) {
            setProductReviewSummary(res.summary);
          }
        })
        .catch(() => {
          if (active && !controller.signal.aborted) {
            setProductReviewSummary(null);
          }
        });
    });

    return () => {
      active = false;
      controller.abort();
    };
  }, [currentPage, isOnline, selectedProductId]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const origin = window.location.origin;
    const knownCategories =
      products.length > 0
        ? Array.from(
            new Set(
              products
                .filter((p) => p.isActive !== false)
                .map((p) => p.category?.trim())
                .filter((c): c is string => Boolean(c))
            )
          )
        : undefined;
    const descriptor = buildPageSeoDescriptor({
      page: currentPage,
      origin,
      products,
      selectedProductId,
      shopCategory,
      searchQuery,
      storeSettings,
      activeProductReviewSummary: productReviewSummary,
      knownCategories,
    });

    const storeName = storeSettings.storeName || 'Barely Junk';
    const isUnauthorizedAdminPath =
      currentPage === 'admin' && (!isAuthenticated || user.role !== 'admin');
    const resolvedTitle = isUnauthorizedAdminPath
      ? `Page Not Found | ${storeName}`
      : descriptor.title;
    const resolvedDescription = isUnauthorizedAdminPath ? '' : descriptor.description;
    const resolvedRobots = isUnauthorizedAdminPath ? 'noindex, nofollow' : descriptor.robots;
    const shouldEmitCanonical =
      !isUnauthorizedAdminPath && Boolean(descriptor.canonicalUrl && descriptor.canonicalUrl.trim());

    document.title = resolvedTitle;
    upsertMetaTag('name', 'description', resolvedDescription);
    upsertMetaTag('name', 'robots', resolvedRobots);
    if (shouldEmitCanonical) {
      upsertCanonicalLink(descriptor.canonicalUrl);
    } else {
      removeCanonicalLink();
    }
    upsertAlternateLlmsLink(`${origin}/llms.txt`, `${storeName} LLMs Guide`);
    upsertMetaTag('property', 'og:site_name', storeName);
    upsertMetaTag('property', 'og:locale', 'en_IN');
    upsertMetaTag('property', 'og:type', descriptor.ogType);
    upsertMetaTag('property', 'og:title', resolvedTitle);
    upsertMetaTag('property', 'og:description', resolvedDescription);
    if (shouldEmitCanonical) {
      upsertMetaTag('property', 'og:url', descriptor.canonicalUrl);
    } else {
      removeMetaTag('property', 'og:url');
    }
    upsertMetaTag('property', 'og:image', descriptor.ogImageUrl);
    upsertMetaTag('property', 'og:image:alt', resolvedTitle);

    upsertMetaTag('name', 'twitter:card', 'summary_large_image');
    upsertMetaTag('name', 'twitter:title', resolvedTitle);
    upsertMetaTag('name', 'twitter:description', resolvedDescription);
    upsertMetaTag('name', 'twitter:image', descriptor.ogImageUrl);
    upsertMetaTag('name', 'twitter:image:alt', resolvedTitle);

    const googleSiteVerification = (
      import.meta.env.VITE_GOOGLE_SITE_VERIFICATION as string | undefined
    )?.trim();
    if (googleSiteVerification) {
      upsertMetaTag('name', 'google-site-verification', googleSiteVerification);
    } else {
      removeMetaTag('name', 'google-site-verification');
    }

    const bingSiteVerification = (
      import.meta.env.VITE_BING_SITE_VERIFICATION as string | undefined
    )?.trim();
    if (bingSiteVerification) {
      upsertMetaTag('name', 'msvalidate.01', bingSiteVerification);
    } else {
      removeMetaTag('name', 'msvalidate.01');
    }

    syncJsonLdScript(isUnauthorizedAdminPath ? [] : descriptor.jsonLd);
  }, [
    currentPage,
    products,
    selectedProductId,
    shopCategory,
    searchQuery,
    storeSettings,
    productReviewSummary,
    isAuthenticated,
    user.role,
  ]);

  return null;
};
