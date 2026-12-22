import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { HERO_CANISTER_IMAGES } from '../data/products';

export interface CylindricalSnackCard {
  id: string;
  slotKey: string;
  category: string;
  flavor: string;
  image: string;
  fallbackSearch: string;
}

const CANISTER_CATALOG: Omit<CylindricalSnackCard, 'slotKey'>[] = [
  {
    id: 'makhana-tangy-masala',
    category: 'Makhana',
    flavor: 'Tangy Masala',
    image: HERO_CANISTER_IMAGES.makhana,
    fallbackSearch: 'Tangy Masala',
  },
  {
    id: 'chips-classic-salted',
    category: 'Chips',
    flavor: 'Classic Salted',
    image: HERO_CANISTER_IMAGES.chips,
    fallbackSearch: 'Potato Chips',
  },
  {
    id: 'cookies-choco-chip',
    category: 'Cookies',
    flavor: 'Choco Chip',
    image: HERO_CANISTER_IMAGES.cookies,
    fallbackSearch: 'Cookies',
  },
  {
    id: 'nuts-almond-cashew',
    category: 'Nuts',
    flavor: 'Almond & Cashew',
    image: HERO_CANISTER_IMAGES.nuts,
    fallbackSearch: 'Nuts',
  },
  {
    id: 'popcorns-sea-salt',
    category: 'Popcorns',
    flavor: 'Himalayan Sea Salt',
    image: HERO_CANISTER_IMAGES.popcorns,
    fallbackSearch: 'Popcorn',
  },
  {
    id: 'namkeen-chatpata-mix',
    category: 'Namkeen',
    flavor: 'Chatpata Mix',
    image: HERO_CANISTER_IMAGES.namkeen,
    fallbackSearch: 'Namkeen',
  },
];

// 12-slot seamless cylindrical loop with 6-card separation so identical flavors never neighbor
export const CYLINDRICAL_SNACK_CARDS: CylindricalSnackCard[] = [
  ...CANISTER_CATALOG.map((item) => ({ ...item, slotKey: `${item.id}-a` })),
  ...CANISTER_CATALOG.map((item) => ({ ...item, slotKey: `${item.id}-b` })),
];

interface CylindricalHeroCarouselProps {
  onSelectCard: (card: CylindricalSnackCard) => void;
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
  const cardW = 176;
  const cardH = 242;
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
          {card.category}
        </span>
        <span className="mt-1 text-xs text-[#08482D]/80 dark:text-[#B8C0C8]">{card.flavor}</span>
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
        alt={`Barely Junk ${card.category} cylindrical canister — ${card.flavor}`}
        width={540}
        height={723}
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

export const CylindricalHeroCarousel: React.FC<CylindricalHeroCarouselProps> = ({
  onSelectCard,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [bandHeightPx, setBandHeightPx] = useState<number>(356);

  const onSelectRef = useRef(onSelectCard);
  onSelectRef.current = onSelectCard;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Pre-warm unique canister assets once so all 12 carousel slots render from cache immediately
    const preloaded = CANISTER_CATALOG.map((item) => {
      const img = new window.Image();
      img.decoding = 'async';
      img.src = item.image;
      return img;
    });
    return () => {
      preloaded.length = 0;
    };
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const cardCount = CYLINDRICAL_SNACK_CARDS.length;
    const prevOpacity = new Array<number>(cardCount).fill(-1);
    const prevZ = new Array<number>(cardCount).fill(-1);

    let metrics = computeMetrics(
      stage.clientWidth || window.innerWidth || 1280,
      window.innerHeight || 900
    );
    let scrollU = 0;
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

        let t = ((i * m.pitch - scrollU) % belt + belt) % belt;
        if (t > halfBelt) t -= belt;

        const qCenter = t / m.halfSpan;
        const xU = m.centerX + t * (1 + 0.052 * qCenter * qCenter);
        const q = (xU - m.centerX) / m.halfSpan;
        const absQ = Math.abs(q);
        // Smooth continuous arc past |q| = 1 so ultrawide outer cards keep curving instead of flattening
        const d = absQ <= 1 ? absQ : 1 + Math.tanh((absQ - 1) * 1.15) * 0.42;
        const d2 = d * d;

        const leftPx = (xU - halfCardWU) * m.u + centerOffsetPx;
        const offscreen = leftPx + cardWPx * 1.45 < -110 || leftPx - cardWPx * 0.45 > m.stageWidth + 110;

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

        // Pure compositor transform — zero layout reflow or SVG clipPath re-rasterization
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
    };

    syncMetrics();

    const tick = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      const themeTransitionActive = Boolean(
        document.documentElement.dataset.celestialMode
      );

      if (!dragging && !themeTransitionActive) {
        const targetAuto = prefersReducedMotion
          ? 0
          : hovered
            ? metrics.autoSpeed * 0.28
            : metrics.autoSpeed;

        // Ease auto-drift smoothly instead of snapping after momentum release
        currentAutoSpeed +=
          (targetAuto - currentAutoSpeed) * (1 - Math.exp(-3.4 * dt));

        scrollU += currentAutoSpeed * dt;

        if (Math.abs(velocityU) > 0.35) {
          scrollU += velocityU * dt;
          velocityU *= Math.exp(-2.65 * dt);
        } else {
          velocityU = 0;
        }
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

      const deltaU = -dxPx / metrics.u;
      scrollU += deltaU;

      // Exponentially smoothed release velocity clamped against pointer jitter spikes
      const instVelocity = Math.max(-2400, Math.min(2400, deltaU / dt));
      const alpha = 1 - Math.exp(-18 * dt);
      velocityU = velocityU * (1 - alpha) + instVelocity * alpha;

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
      stage.style.cursor = 'grab';

      if (clickedIndex !== null) {
        velocityU = 0;
        const card = CYLINDRICAL_SNACK_CARDS[clickedIndex];
        if (card) {
          onSelectRef.current(card);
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
      stage.style.cursor = 'grabbing';
    };

    const handleWheel = (e: WheelEvent) => {
      // Smoothly respond to horizontal trackpad/wheel swipes without blocking vertical page scroll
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

    stage.style.cursor = 'grab';
    stage.addEventListener('pointerdown', handlePointerDown);
    stage.addEventListener('wheel', handleWheel, { passive: false });
    stage.addEventListener('mouseenter', handleMouseEnter);
    stage.addEventListener('mouseleave', handleMouseLeave);
    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerup', handlePointerEnd);
    window.addEventListener('pointercancel', handlePointerEnd);

    return () => {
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
  }, []);

  return (
    <div
      ref={stageRef}
      style={{
        height: `${bandHeightPx}px`,
        touchAction: 'pan-y',
      }}
      className="isolate relative z-0 w-full overflow-x-clip overflow-y-visible select-none"
      aria-label="Barely Junk cylindrical snack canister showcase carousel"
    >
      {CYLINDRICAL_SNACK_CARDS.map((card, index) => (
        <button
          key={card.slotKey}
          ref={(el) => {
            cardRefs.current[index] = el;
          }}
          type="button"
          data-carousel-index={index}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onSelectCard(card);
            }
          }}
          aria-label={`Shop ${card.category} snacks`}
          className="group absolute top-0 left-0 rounded-[16px] bg-[#E4ECDA] dark:bg-[#2E3339] overflow-hidden backface-hidden shadow-[0_14px_30px_-18px_rgba(8,72,45,0.28)] dark:shadow-[0_16px_34px_-16px_rgba(0,0,0,0.68)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] will-change-transform text-left"
        >
          <CanisterCardImage card={card} priorityHigh={index < 6} />

          {/* Sleek contrast scrim preserving canister artwork */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-[34%] sm:h-[30%] bg-gradient-to-t from-[#062C1C]/88 via-[#08482D]/36 to-transparent"
          />

          <div className="pointer-events-none absolute inset-x-2 bottom-2 sm:inset-x-3 sm:bottom-3 flex items-center justify-between gap-1 sm:gap-2">
            <p className="font-display text-[11px] sm:text-[14px] font-bold tracking-tight text-white leading-tight truncate">
              {card.category}
            </p>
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
