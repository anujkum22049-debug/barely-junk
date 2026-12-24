import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import {
  getCanonicalCategoryKey,
  isProductAvailable,
  PRODUCT_LINE_CARD_HEIGHT,
  PRODUCT_LINE_CARD_WIDTH,
  PRODUCT_LINE_MAX_PER_CATEGORY,
  resolveProductLineImage,
  selectProductLineItems,
} from '../../../shared/catalogInterleave.ts';
import canisterChocolateImg from '../assets/images/bj_canister_chocolate_1797265329331.jpg';
import canisterWafersImg from '../assets/images/bj_canister_wafers_1797265329141.jpg';
import { HERO_CANISTER_IMAGES } from '../data/products';
import type { Product } from '../types';

export interface CylindricalSnackCard {
  key: string;
  id: string;
  product: Product;
  name: string;
  subtitle?: string;
  category: string;
  image: string;
  inStock: boolean;
  isClone: boolean;
}

function matchCanisterKeyword(text: string): string | null {
  const normalized = text.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized.includes('makhana') || normalized.includes('fox nut')) {
    return HERO_CANISTER_IMAGES.makhana;
  }
  if (normalized.includes('namkeen') || normalized.includes('mixture') || normalized.includes('sev')) {
    return HERO_CANISTER_IMAGES.namkeen;
  }
  if (normalized.includes('chip') || normalized.includes('potato')) {
    return HERO_CANISTER_IMAGES.chips;
  }
  if (normalized.includes('cookie') || normalized.includes('biscuit')) {
    return HERO_CANISTER_IMAGES.cookies;
  }
  if (
    normalized.includes('nut') ||
    normalized.includes('almond') ||
    normalized.includes('cashew')
  ) {
    return HERO_CANISTER_IMAGES.nuts;
  }
  if (normalized.includes('popcorn')) {
    return HERO_CANISTER_IMAGES.popcorns;
  }
  if (normalized.includes('chocolat') || normalized.includes('cocoa') || normalized.includes('cacao')) {
    return canisterChocolateImg;
  }
  if (normalized.includes('wafer')) {
    return canisterWafersImg;
  }
  return null;
}

function resolveBestSellerSubtitle(
  categoryLabel: string,
  product: Product
): string | undefined {
  const categoryLower = categoryLabel.toLowerCase();
  const candidates = [product.subcategory, product.shortName, product.name];

  for (const raw of candidates) {
    const cleaned = (raw ?? '').trim();
    if (!cleaned) continue;
    const cleanedLower = cleaned.toLowerCase();
    if (cleanedLower === categoryLower) continue;

    if (categoryLabel && cleanedLower.startsWith(`${categoryLower} `)) {
      const stripped = cleaned.slice(categoryLabel.length).trim();
      if (stripped) return stripped;
      continue;
    }

    return cleaned;
  }

  return undefined;
}

function resolveCarouselCardPresentation(product: Product): {
  image: string;
  label: string;
  subtitle?: string;
} {
  const hasCustomLineImage =
    typeof product.productLineImage === 'string' &&
    product.productLineImage.trim().length > 0;

  const originalCanister = hasCustomLineImage
    ? null
    : matchCanisterKeyword(product.category || '') ||
      matchCanisterKeyword(product.name || '');

  const image = hasCustomLineImage
    ? resolveProductLineImage(product)
    : originalCanister || resolveProductLineImage(product);

  const categoryLabel = product.category?.trim() || '';

  if (product.isBestSeller === true) {
    const label = categoryLabel || product.shortName?.trim() || product.name;
    const subtitle = resolveBestSellerSubtitle(label, product);
    return {
      image,
      label,
      subtitle,
    };
  }

  return {
    image,
    label: categoryLabel || product.shortName || product.name,
  };
}

interface CylindricalHeroCarouselProps {
  products: Product[];
  onSelectProduct: (product: Product) => void;
}

interface StageMetrics {
  stageWidth: number;
  u: number;
  centerX: number;
  halfSpan: number;
  pitch: number;
  cardW: number;
  cardH: number;
  bandH: number;
  baseTopPx: number;
  autoSpeed: number;
  maxRotateY: number;
  scaleBoost: number;
  arcLiftU: number;
}

function computeMetrics(widthPx: number, heightPx: number): StageMetrics {
  const isMobile = widthPx <= 820;
  if (isMobile) {
    const u = Math.max(0.46, Math.min(widthPx / 640, heightPx / 1020));
    const cardW = 164;
    const cardH = 231;
    const baseTopPx = 80 * u;
    const bandH = Math.round((80 + cardH + 22) * u);
    return {
      stageWidth: widthPx,
      u,
      centerX: 320,
      halfSpan: 318,
      pitch: 192,
      cardW,
      cardH,
      bandH,
      baseTopPx,
      autoSpeed: 40,
      maxRotateY: 26,
      scaleBoost: 0.19,
      arcLiftU: 33,
    };
  }

  const u = Math.max(0.68, Math.min(widthPx / 1440, heightPx / 880, 1.08));
  const cardW = PRODUCT_LINE_CARD_WIDTH;
  const cardH = PRODUCT_LINE_CARD_HEIGHT;
  const baseTopPx = 98 * u;
  const bandH = Math.round((98 + cardH + 24) * u);
  return {
    stageWidth: widthPx,
    u,
    centerX: 720,
    halfSpan: 706,
    pitch: 204,
    cardW,
    cardH,
    bandH,
    baseTopPx,
    autoSpeed: 48,
    maxRotateY: 29,
    scaleBoost: 0.21,
    arcLiftU: 44,
  };
}

const MAX_IMAGE_RETRIES = 2;

const CanisterCardImage: React.FC<{
  card: CylindricalSnackCard;
  priorityHigh: boolean;
}> = ({ card, priorityHigh }) => {
  const imgRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    setLoaded(false);
    setFailed(false);
    setRetryCount(0);
  }, [card.image]);

  useLayoutEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setLoaded(true);
    }
  }, [card.image, retryCount]);

  useEffect(() => {
    if (!failed || retryCount >= MAX_IMAGE_RETRIES || !card.image) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const delayMs = retryCount === 0 ? 450 : 1400;
    const timer = window.setTimeout(() => {
      setFailed(false);
      setRetryCount((count) => count + 1);
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [failed, retryCount, card.image]);

  useEffect(() => {
    if (!failed || typeof window === 'undefined') return;
    const handleOnline = () => {
      setFailed(false);
      setRetryCount((count) => count + 1);
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [failed]);

  if ((failed && retryCount >= MAX_IMAGE_RETRIES) || !card.image) {
    return (
      <div className="w-full h-full bg-gradient-to-br from-[#DAE7C7] to-[#B7CFA1] dark:from-[#30353C] dark:to-[#294434] flex flex-col items-center justify-center p-4 text-center">
        <span className="font-display text-sm sm:text-base font-bold text-[#08482D] dark:text-[#8FE09F]">
          {card.name}
        </span>
        <span className="mt-1 text-xs text-[#08482D]/80 dark:text-[#B8C0C8]">{card.category}</span>
      </div>
    );
  }

  const effectiveSrc =
    retryCount > 0
      ? `${card.image}${card.image.includes('?') ? '&' : '?'}r=${retryCount}`
      : card.image;

  return (
    <div className="relative w-full h-full bg-[#E4ECDA] dark:bg-[#2E3339]">
      {!loaded && (
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-br from-[#EDF3E4] via-[#E1ECD4] to-[#D4E2C3] dark:from-[#23272C] dark:via-[#23272C] dark:to-[#3B424B] animate-pulse"
        />
      )}
      <img
        ref={imgRef}
        src={effectiveSrc}
        alt={`Barely Junk ${card.name}`}
        width={PRODUCT_LINE_CARD_WIDTH * 3}
        height={PRODUCT_LINE_CARD_HEIGHT * 3}
        draggable={false}
        referrerPolicy="no-referrer"
        loading="eager"
        fetchPriority={priorityHigh ? 'high' : 'auto'}
        decoding="async"
        onLoad={() => {
          setLoaded(true);
          setFailed(false);
        }}
        onError={() => {
          setFailed(true);
        }}
        className={`w-full h-full object-cover object-center pointer-events-none select-none transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:scale-[1.03] ${
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </div>
  );
};

const MIN_BELT_SLOTS = 12;

function hashStringToSeed(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function computeRequiredBeltCount(
  uniqueCount: number,
  metrics: StageMetrics
): number {
  if (uniqueCount <= 0) return 0;
  // Never repeat a single eligible product just to fill the carousel
  if (uniqueCount === 1) return 1;
  const visibleWithBufferPx = metrics.stageWidth / metrics.u + metrics.cardW * 4;
  const minSlots = Math.max(
    MIN_BELT_SLOTS,
    Math.ceil(visibleWithBufferPx / metrics.pitch)
  );
  const cycles = Math.max(1, Math.ceil(minSlots / uniqueCount));
  return uniqueCount * cycles;
}

export const CylindricalHeroCarousel: React.FC<CylindricalHeroCarouselProps> = ({
  products,
  onSelectProduct,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const scrollURef = useRef<number>(0);
  // Generated once per session so random category fallback stays stable across renders & frames
  const sessionSeedRef = useRef<number>(
    Math.floor(Math.random() * 0xffffffff) >>> 0
  );
  const [bandHeightPx, setBandHeightPx] = useState<number>(356);
  const [viewportMetrics, setViewportMetrics] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth || 1440 : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight || 900 : 900,
  }));

  const onSelectRef = useRef(onSelectProduct);
  onSelectRef.current = onSelectProduct;

  const catalogSignature = useMemo(() => {
    return products
      .map(
        (p) =>
          `${p.id}|${getCanonicalCategoryKey(p.category)}|${(p.subcategory ?? '').trim()}|${(p.shortName ?? '').trim()}|${p.isActive === false ? 0 : 1}|${isProductAvailable(p) ? 1 : 0}|${p.isBestSeller === true ? 1 : 0}|${p.popularityScore ?? 0}|${(p.productLineImage ?? '').trim()}|${p.image ?? ''}`
      )
      .sort()
      .join(';;');
  }, [products]);

  const uniqueBestSellers = useMemo<Product[]>(() => {
    const seed = (sessionSeedRef.current ^ hashStringToSeed(catalogSignature)) >>> 0;
    return selectProductLineItems(products, {
      maxPerCategory: PRODUCT_LINE_MAX_PER_CATEGORY,
      rng: createSeededRng(seed),
      fallbackToActiveWhenNoInStock: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogSignature]);

  const beltCount = useMemo(() => {
    if (uniqueBestSellers.length === 0) return 0;
    const metrics = computeMetrics(viewportMetrics.width, viewportMetrics.height);
    return computeRequiredBeltCount(uniqueBestSellers.length, metrics);
  }, [uniqueBestSellers.length, viewportMetrics.width, viewportMetrics.height]);

  const cards = useMemo<CylindricalSnackCard[]>(() => {
    if (uniqueBestSellers.length === 0 || beltCount === 0) return [];
    const baseItems = uniqueBestSellers.map((product) => {
      const presentation = resolveCarouselCardPresentation(product);
      return {
        id: product.id,
        product,
        name: presentation.label,
        subtitle: presentation.subtitle,
        category: product.category,
        image: presentation.image,
        inStock: product.inStock !== false,
      };
    });

    return Array.from({ length: beltCount }, (_, slotIndex) => {
      const base = baseItems[slotIndex % baseItems.length];
      return {
        ...base,
        key: `${base.id}-${slotIndex}`,
        isClone: slotIndex >= baseItems.length,
      };
    });
  }, [uniqueBestSellers, beltCount]);

  const beltKey = useMemo(() => cards.map((c) => c.key).join('|'), [cards]);
  const initialCardMetrics = useMemo(
    () => computeMetrics(viewportMetrics.width, viewportMetrics.height),
    [viewportMetrics.width, viewportMetrics.height]
  );
  const initialCardWidthPx = `${(initialCardMetrics.cardW * initialCardMetrics.u).toFixed(2)}px`;
  const initialCardHeightPx = `${(initialCardMetrics.cardH * initialCardMetrics.u).toFixed(2)}px`;

  const cardsRef = useRef<CylindricalSnackCard[]>(cards);
  cardsRef.current = cards;

  useEffect(() => {
    if (typeof window === 'undefined' || uniqueBestSellers.length === 0) return;
    const preloaded = uniqueBestSellers.map((product) => {
      const img = new window.Image();
      img.decoding = 'async';
      img.src = resolveCarouselCardPresentation(product).image;
      return img;
    });
    return () => {
      preloaded.length = 0;
    };
  }, [uniqueBestSellers]);

  useEffect(() => {
    const stage = stageRef.current;
    const cardCount = cards.length;
    if (!stage || cardCount === 0) return;

    cardRefs.current.length = cardCount;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const prevOpacity = new Array<number>(cardCount).fill(-1);
    const prevZ = new Array<number>(cardCount).fill(-1);

    let metrics = computeMetrics(
      stage.clientWidth || window.innerWidth || 1280,
      window.innerHeight || 900
    );
    let scrollU = scrollURef.current;
    let velocityU = 0;
    let currentAutoSpeed = prefersReducedMotion ? 0 : metrics.autoSpeed;
    let hovered = false;
    let dragging = false;
    let downX = 0;
    let downY = 0;
    let lastX = 0;
    let dragMovedPx = 0;
    let activeCardIndex: number | null = null;
    let lastDragTimeMs = 0;
    let lastFrameMs = performance.now();
    let rafId = 0;

    const applyStaticCardSizes = () => {
      const wPx = `${(metrics.cardW * metrics.u).toFixed(2)}px`;
      const hPx = `${(metrics.cardH * metrics.u).toFixed(2)}px`;
      for (let i = 0; i < cardCount; i += 1) {
        const el = cardRefs.current[i];
        if (!el) continue;
        el.style.width = wPx;
        el.style.height = hPx;
      }
      setBandHeightPx((prev) =>
        Math.abs(prev - metrics.bandH) > 1 ? metrics.bandH : prev
      );
    };

    const layoutCards = () => {
      const m = metrics;
      const belt = cardCount * m.pitch;
      const halfBelt = belt / 2;
      const centerOffsetPx = (m.stageWidth - m.centerX * 2 * m.u) / 2;
      const halfCardWU = m.cardW / 2;
      const cardWPx = m.cardW * m.u;

      for (let i = 0; i < cardCount; i += 1) {
        const el = cardRefs.current[i];
        if (!el) continue;

        let t = 0;
        if (cardCount > 1) {
          t = ((i * m.pitch - scrollU) % belt + belt) % belt;
          if (t > halfBelt) t -= belt;
        }

        const qCenter = t / m.halfSpan;
        const xU = m.centerX + t * (1 + 0.052 * qCenter * qCenter);
        const q = (xU - m.centerX) / m.halfSpan;
        const absQ = Math.abs(q);
        const d = absQ <= 1 ? absQ : 1 + Math.tanh((absQ - 1) * 1.15) * 0.42;
        const d2 = d * d;

        const leftPx = (xU - halfCardWU) * m.u + centerOffsetPx;
        const offscreen =
          leftPx + cardWPx * 1.45 < -110 || leftPx - cardWPx * 0.45 > m.stageWidth + 110;

        if (offscreen) {
          if (prevOpacity[i] !== 0) {
            el.style.opacity = '0';
            el.style.pointerEvents = 'none';
            prevOpacity[i] = 0;
          }
          continue;
        }

        const topPx = m.baseTopPx - m.arcLiftU * d2 * m.u;
        const rotateY = -Math.max(-1.28, Math.min(1.28, q)) * m.maxRotateY;
        const scale = 1 + m.scaleBoost * d2;

        el.style.transform = `translate3d(${leftPx.toFixed(2)}px, ${topPx.toFixed(2)}px, 0) perspective(1100px) rotateY(${rotateY.toFixed(2)}deg) scale(${scale.toFixed(4)})`;

        if (prevOpacity[i] !== 1) {
          el.style.opacity = '1';
          el.style.pointerEvents = 'auto';
          prevOpacity[i] = 1;
        }

        const zIdx = 40 - Math.round(d * 25);
        if (prevZ[i] !== zIdx) {
          el.style.zIndex = String(zIdx);
          prevZ[i] = zIdx;
        }
      }
    };

    const syncMetrics = () => {
      const nextW = stage.clientWidth || window.innerWidth || 1280;
      const nextH = window.innerHeight || 900;
      metrics = computeMetrics(nextW, nextH);
      applyStaticCardSizes();
      layoutCards();

      // Only notify React when required seamless belt slot count actually changes (prevents jitter on resize)
      const needed = computeRequiredBeltCount(uniqueBestSellers.length, metrics);
      if (needed !== cardCount) {
        setViewportMetrics({ width: nextW, height: nextH });
      }
    };

    syncMetrics();

    const tick = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      const themeTransitionActive = Boolean(
        document.documentElement.dataset.celestialMode
      );

      if (cardCount <= 1) {
        scrollU = 0;
        velocityU = 0;
        scrollURef.current = 0;
      } else if (!dragging && !themeTransitionActive) {
        const targetAuto = prefersReducedMotion
          ? 0
          : hovered
            ? metrics.autoSpeed * 0.28
            : metrics.autoSpeed;

        currentAutoSpeed +=
          (targetAuto - currentAutoSpeed) * (1 - Math.exp(-3.4 * dt));

        scrollU += currentAutoSpeed * dt;

        if (Math.abs(velocityU) > 0.35) {
          scrollU += velocityU * dt;
          velocityU *= Math.exp(-2.65 * dt);
        } else {
          velocityU = 0;
        }

        scrollURef.current = scrollU;
      }

      if (!themeTransitionActive) {
        layoutCards();
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(syncMetrics)
        : null;
    resizeObserver?.observe(stage);
    window.addEventListener('resize', syncMetrics, { passive: true });

    const handlePointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      const now = performance.now();
      const dt = Math.max(0.004, (now - lastDragTimeMs) / 1000);
      const dxPx = e.clientX - lastX;
      dragMovedPx = Math.max(
        dragMovedPx,
        Math.hypot(e.clientX - downX, e.clientY - downY)
      );

      if (cardCount > 1) {
        const deltaU = -dxPx / metrics.u;
        scrollU += deltaU;
        scrollURef.current = scrollU;

        const instVelocity = Math.max(-2400, Math.min(2400, deltaU / dt));
        const alpha = 1 - Math.exp(-18 * dt);
        velocityU = velocityU * (1 - alpha) + instVelocity * alpha;
      }

      lastX = e.clientX;
      lastDragTimeMs = now;
      layoutCards();
    };

    const handlePointerEnd = () => {
      if (!dragging) return;
      const sinceLastMove = performance.now() - lastDragTimeMs;
      if (sinceLastMove > 85) {
        velocityU *= Math.exp(-(sinceLastMove - 85) / 70);
      }

      const clickedIndex = dragMovedPx < 7 ? activeCardIndex : null;
      dragging = false;
      activeCardIndex = null;
      stage.style.cursor = cardCount > 1 ? 'grab' : 'default';

      if (clickedIndex !== null) {
        velocityU = 0;
        const card = cardsRef.current[clickedIndex];
        if (card) {
          onSelectRef.current(card.product);
        }
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const target = e.target as HTMLElement | null;
      const cardBtn = target?.closest<HTMLButtonElement>('[data-carousel-index]');
      activeCardIndex = cardBtn
        ? Number.parseInt(cardBtn.dataset.carouselIndex || '', 10)
        : null;
      if (Number.isNaN(activeCardIndex)) activeCardIndex = null;

      dragging = true;
      currentAutoSpeed = 0;
      downX = e.clientX;
      downY = e.clientY;
      lastX = e.clientX;
      dragMovedPx = 0;
      velocityU = 0;
      lastDragTimeMs = performance.now();
      stage.style.cursor = cardCount > 1 ? 'grabbing' : 'default';
    };

    const handleWheel = (e: WheelEvent) => {
      if (cardCount <= 1) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 1) {
        e.preventDefault();
        const impulse = (e.deltaX / metrics.u) * 3.2;
        velocityU = Math.max(-1800, Math.min(1800, velocityU * 0.65 + impulse));
      }
    };

    const handleMouseEnter = () => {
      hovered = true;
    };
    const handleMouseLeave = () => {
      hovered = false;
    };

    stage.style.cursor = cardCount > 1 ? 'grab' : 'default';
    stage.addEventListener('pointerdown', handlePointerDown);
    stage.addEventListener('wheel', handleWheel, { passive: false });
    stage.addEventListener('mouseenter', handleMouseEnter);
    stage.addEventListener('mouseleave', handleMouseLeave);
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);

    return () => {
      scrollURef.current = scrollU;
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncMetrics);
      stage.removeEventListener('pointerdown', handlePointerDown);
      stage.removeEventListener('wheel', handleWheel);
      stage.removeEventListener('mouseenter', handleMouseEnter);
      stage.removeEventListener('mouseleave', handleMouseLeave);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerEnd);
      window.removeEventListener('pointercancel', handlePointerEnd);
    };
  }, [beltKey, cards.length, uniqueBestSellers.length]);

  if (cards.length === 0) {
    return null;
  }

  return (
    <div
      ref={stageRef}
      style={{
        height: `${bandHeightPx}px`,
        touchAction: 'pan-y',
      }}
      className="isolate relative z-0 w-full overflow-x-clip overflow-y-visible select-none"
      aria-label="Barely Junk best sellers product showcase carousel"
    >
      {cards.map((card, index) => (
        <button
          key={card.key}
          ref={(el) => {
            cardRefs.current[index] = el;
          }}
          type="button"
          tabIndex={card.isClone ? -1 : 0}
          aria-hidden={card.isClone ? true : undefined}
          data-carousel-index={index}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelectProduct(card.product);
            }
          }}
          aria-label={
            card.isClone
              ? undefined
              : card.product.isBestSeller === true
                ? `View ${card.product.name} (Best Seller)`
                : `Browse ${card.category || card.name} category`
          }
          style={{
            width: initialCardWidthPx,
            height: initialCardHeightPx,
          }}
          className="group absolute top-0 left-0 rounded-[16px] bg-[#E4ECDA] dark:bg-[#2E3339] overflow-hidden backface-hidden shadow-[0_14px_30px_-18px_rgba(8,72,45,0.28)] dark:shadow-[0_16px_34px_-16px_rgba(0,0,0,0.68)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] will-change-transform text-left"
        >
          <CanisterCardImage card={card} priorityHigh={index < 6} />

          {card.product.isBestSeller === true && (
            <span
              data-best-seller-badge="true"
              className="pointer-events-none absolute top-2 right-2 sm:top-2.5 sm:right-2.5 z-10 inline-flex items-center px-1.5 sm:px-2 py-0.5 rounded-[6px] bg-[#08482D]/95 dark:bg-[#0B5E3A]/95 border border-white/30 text-white font-display text-[8.5px] sm:text-[9.5px] font-extrabold uppercase tracking-[0.05em] leading-none shadow-[0_2px_8px_rgba(6,44,28,0.35)]"
            >
              BEST SELLER
            </span>
          )}

          {/* Sleek contrast scrim preserving product line artwork */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#062C1C]/90 via-[#08482D]/40 to-transparent ${
              card.subtitle ? 'h-[40%] sm:h-[36%]' : 'h-[34%] sm:h-[30%]'
            }`}
          />

          <div
            className={`pointer-events-none absolute inset-x-2 bottom-2 sm:inset-x-3 sm:bottom-3 flex justify-between gap-1 sm:gap-2 ${
              card.subtitle ? 'items-end' : 'items-center'
            }`}
          >
            {card.subtitle ? (
              <div className="min-w-0 leading-[1.08]" data-best-seller-label="true">
                <p className="font-display text-[11px] sm:text-[13px] font-bold tracking-tight text-white truncate">
                  {card.name}
                </p>
                <p className="font-display text-[9.5px] sm:text-[11px] font-semibold tracking-tight text-[#C7F2CE] truncate mt-0.5">
                  {card.subtitle}
                </p>
              </div>
            ) : (
              <p className="font-display text-[11px] sm:text-[14px] font-bold tracking-tight text-white leading-tight truncate">
                {card.name}
              </p>
            )}
            <span
              aria-hidden="true"
              className="w-5 h-5 sm:w-6 sm:h-6 rounded-full bg-white/24 backdrop-blur-md border border-white/35 text-white flex items-center justify-center shrink-0 transition-transform duration-200 group-hover:scale-105"
            >
              <ArrowUpRight className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
            </span>
          </div>
        </button>
      ))}
    </div>
  );
};
