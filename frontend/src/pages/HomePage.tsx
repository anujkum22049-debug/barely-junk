import React, { useCallback, useEffect, useRef } from 'react';
import { ArrowRight } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { CylindricalHeroCarousel } from '../components/CylindricalHeroCarousel';
import { Footer } from '../components/Footer';
import { HomeCategoryShowcase } from '../components/HomeCategoryShowcase';
import { EASE_OUT_EXPO } from '../components/MotionPrimitives';
import { OfflineCatalogBanner } from '../components/OfflineIndicator';
import { Magnet } from '../components/reactbits/Magnet';
import { Button } from '../components/ui/button';
import { useStore } from '../context/StoreContext';
import { useTheme } from '../context/ThemeContext';
import { BRAND_IMAGES } from '../data/products';

interface InteractiveWordmarkProps {
  prefersReducedMotion: boolean;
}

const InteractiveBrushWordmark: React.FC<InteractiveWordmarkProps> = ({
  prefersReducedMotion,
}) => {
  const orbRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number>(0);
  const pointerPosRef = useRef<{ x: number; y: number; active: boolean }>({
    x: 320,
    y: 72,
    active: false,
  });

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const syncOrb = useCallback((x: number, y: number, active: boolean) => {
    pointerPosRef.current.x = x;
    pointerPosRef.current.y = y;
    pointerPosRef.current.active = active;

    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const orb = orbRef.current;
      if (!orb) return;
      orb.style.transform = `translate3d(${pointerPosRef.current.x}px, ${pointerPosRef.current.y}px, 0)`;
      orb.style.opacity = pointerPosRef.current.active ? '1' : '0';
    });
  }, []);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      syncOrb(e.clientX - rect.left, e.clientY - rect.top, true);
    },
    [syncOrb]
  );

  const handlePointerLeave = useCallback(() => {
    syncOrb(pointerPosRef.current.x, pointerPosRef.current.y, false);
  }, [syncOrb]);

  const maskStyle: React.CSSProperties = {
    WebkitMaskImage: `url(${BRAND_IMAGES.wordmarkMask})`,
    maskImage: `url(${BRAND_IMAGES.wordmarkMask})`,
    WebkitMaskRepeat: 'no-repeat',
    maskRepeat: 'no-repeat',
    WebkitMaskPosition: 'center',
    maskPosition: 'center',
    WebkitMaskSize: 'contain',
    maskSize: 'contain',
  };

  return (
    <div className="relative z-10 w-full flex justify-center">
      <motion.h1
        initial={prefersReducedMotion ? false : { opacity: 0, y: 10, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.5, ease: EASE_OUT_EXPO }}
        className="relative m-0 flex justify-center"
      >
        <span className="sr-only">Barely Junk</span>

        {/* Gentle Inverted-U Higher Jump dry-brush wordmark with single static GPU mask & zero-lag pointer spotlight orb */}
        <div
          onPointerEnter={handlePointerMove}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          className="relative w-[min(92vw,362px)] sm:w-[535px] lg:w-[638px] xl:w-[684px] aspect-[1108/231] select-none cursor-default overflow-hidden"
          style={maskStyle}
          aria-hidden="true"
        >
          {/* Base matte editorial ink (crisp ivory on smoky graphite in dark mode) */}
          <div className="absolute inset-0 bg-[linear-gradient(180deg,#646964_0%,#4E534E_52%,#5E635E_100%)] dark:bg-[linear-gradient(180deg,#F7F8F5_0%,#E2E7E0_55%,#ECEFE9_100%)] pointer-events-none" />

          {/* Subtle chalky matte top sheen inside dry-brush strokes */}
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_18%,rgba(255,255,255,0.22)_0%,transparent_72%)] dark:bg-[radial-gradient(ellipse_at_50%_18%,rgba(255,255,255,0.24)_0%,transparent_70%)] pointer-events-none" />

          {/* Soft feathered 4-color spotlight (+5% radius) illuminating only the exact pointed stroke */}
          <div
            ref={orbRef}
            className="pointer-events-none absolute top-0 left-0 w-[68px] h-[68px] -ml-[34px] -mt-[34px] opacity-0 transition-opacity duration-150 will-change-transform blur-[3px]"
            style={{
              transform: 'translate3d(320px, 72px, 0)',
              background:
                'linear-gradient(135deg, #F59E0B 0%, #EA580C 30%, #22C55E 66%, #0D9488 100%)',
              WebkitMaskImage:
                'radial-gradient(circle closest-side, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0.78) 38%, rgba(0,0,0,0.34) 68%, rgba(0,0,0,0.08) 86%, rgba(0,0,0,0) 100%)',
              maskImage:
                'radial-gradient(circle closest-side, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0.78) 38%, rgba(0,0,0,0.34) 68%, rgba(0,0,0,0.08) 86%, rgba(0,0,0,0) 100%)',
            }}
          />
        </div>
      </motion.h1>
    </div>
  );
};

export const HomePage: React.FC = () => {
  const { products, navigate } = useStore();
  const { isDark } = useTheme();
  const prefersReducedMotion = Boolean(useReducedMotion());

  const handleHeroCardSelect = useCallback(() => {
    navigate('shop', { category: 'All', search: '' });
  }, [navigate]);

  const handleBestSellerSelect = useCallback(
    (product: { id: string; category?: string; isBestSeller?: boolean }) => {
      if (product.isBestSeller === true) {
        navigate('product', { productId: product.id });
        return;
      }
      navigate('shop', {
        category: product.category && product.category.trim() ? product.category : 'All',
        search: '',
      });
    },
    [navigate]
  );

  return (
    <div className="bg-transparent">
      <section className="relative md:min-h-dvh bg-transparent pt-[88px] sm:pt-[104px] lg:pt-[120px] xl:pt-[134px] pb-2 sm:pb-8 flex flex-col justify-start overflow-x-clip">
        {isDark && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-[560px] bg-[radial-gradient(ellipse_70%_55%_at_50%_20%,rgba(56,142,88,0.16),rgba(38,68,52,0.06)_48%,transparent_75%)]"
          />
        )}
        <div className="relative z-10 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8">
          <OfflineCatalogBanner compact />

          {/* Centered Hero Stack */}
          <div className="relative max-w-4xl mx-auto text-center flex flex-col items-center">
            {/* 1. Gentle Inverted-U Dry-Brush Display Wordmark */}
            <InteractiveBrushWordmark prefersReducedMotion={prefersReducedMotion} />

            {/* 2. Hand-Painted Brush Tagline with Organic Paint Splatter Effect (shifted 15% upward) */}
            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.48, delay: 0.12, ease: EASE_OUT_EXPO }}
              className="relative z-20 -mt-2.5 sm:-mt-3.5 lg:-mt-4 w-full flex justify-center pointer-events-none select-none"
            >
              <svg
                viewBox="0 0 600 108"
                className="w-full max-w-[355px] sm:max-w-[495px] lg:max-w-[580px] h-auto overflow-visible"
                role="img"
                aria-label="Your cravings won't wait. Why should you?"
              >
                <defs>
                  <path id="bj-craving-arc" d="M -35,80 Q 300,24 635,80" />
                  <linearGradient id="bj-craving-emerald" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor={isDark ? '#7CC46F' : '#08482D'} />
                    <stop offset="55%" stopColor={isDark ? '#A6E099' : '#15803D'} />
                    <stop offset="100%" stopColor={isDark ? '#65B87A' : '#0A5C38'} />
                  </linearGradient>
                  <filter id="bj-paint-brush" x="-15%" y="-20%" width="130%" height="140%">
                    <feTurbulence
                      type="fractalNoise"
                      baseFrequency="0.16 0.24"
                      numOctaves="2"
                      seed="7"
                      result="noise"
                    />
                    <feDisplacementMap
                      in="SourceGraphic"
                      in2="noise"
                      scale="1.4"
                      xChannelSelector="R"
                      yChannelSelector="G"
                    />
                  </filter>
                </defs>

                {/* Dark charcoal paint splatter droplets & flicks around left phrase */}
                <g fill={isDark ? '#9BA89C' : '#2A2E2A'} filter="url(#bj-paint-brush)" aria-hidden="true">
                  <circle cx="48" cy="40" r="2.2" opacity="0.65" />
                  <circle cx="57" cy="34" r="1.1" opacity="0.55" />
                  <path d="M 79,30 Q 84,26 87,32 Q 83,36 79,30 Z" opacity="0.72" />
                  <circle cx="94" cy="27" r="1.4" opacity="0.5" />
                  <circle cx="136" cy="79" r="2.5" opacity="0.6" />
                  <circle cx="145" cy="84" r="1.2" opacity="0.5" />
                  <path d="M 192,26 C 197,23 201,27 197,31 C 193,33 190,29 192,26 Z" opacity="0.65" />
                  <circle cx="242" cy="77" r="1.8" opacity="0.55" />
                  <circle cx="250" cy="82" r="0.9" opacity="0.45" />
                  <path d="M 288,24 Q 292,20 295,25 Q 290,28 288,24 Z" opacity="0.58" />
                </g>

                {/* Emerald paint splatter droplets, flicks & brush underline around right phrase */}
                <g fill={isDark ? '#7CC46F' : '#0E5E3B'} filter="url(#bj-paint-brush)" aria-hidden="true">
                  <circle cx="348" cy="27" r="1.9" opacity="0.68" />
                  <circle cx="358" cy="23" r="1.1" opacity="0.52" />
                  <path d="M 384,78 Q 390,75 393,81 Q 386,84 384,78 Z" opacity="0.66" />
                  <circle cx="426" cy="25" r="2.3" opacity="0.72" />
                  <circle cx="436" cy="20" r="1.2" opacity="0.55" />
                  <circle cx="472" cy="80" r="1.6" opacity="0.62" />
                  <path d="M 520,38 Q 527,33 531,40 Q 524,44 520,38 Z" opacity="0.74" />
                  <circle cx="538" cy="33" r="1.8" opacity="0.65" />
                  <circle cx="546" cy="39" r="1.0" opacity="0.5" />
                  <circle cx="534" cy="77" r="2.1" opacity="0.68" />
                  <circle cx="543" cy="82" r="1.1" opacity="0.5" />
                  <path
                    d="M 326,84 Q 428,74 518,86"
                    fill="none"
                    stroke="url(#bj-craving-emerald)"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeDasharray="110 8 24 6 42"
                    opacity="0.52"
                  />
                </g>

                <text
                  className="font-brush"
                  fontSize="26"
                  letterSpacing="0.35"
                  filter="url(#bj-paint-brush)"
                  paintOrder="stroke"
                  stroke={isDark ? '#1B1E21' : '#F5F8EF'}
                  strokeWidth="4.5"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                >
                  <textPath href="#bj-craving-arc" startOffset="50%" textAnchor="middle">
                    <tspan fill={isDark ? '#ECF2E6' : '#202420'}>Your cravings won&apos;t wait. </tspan>
                    <tspan fill="url(#bj-craving-emerald)">Why should you?</tspan>
                  </textPath>
                </text>
              </svg>
            </motion.div>

            {/* 3. Hero Content Copy with parallel right-side "Fresh in every tube" callout clear of carousel */}
            <div className="relative w-full -mt-1.5 sm:-mt-2 flex justify-center">
              <motion.div
                initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, delay: 0.18, ease: EASE_OUT_EXPO }}
                className="max-w-md lg:max-w-xl mx-auto"
              >
                <p className="text-[13.5px] sm:text-[15.5px] lg:text-[16px] leading-[1.54] text-[#4A504A] dark:text-[#CCD3DA] text-balance">
                  Real ingredients, unapologetic seasoning, and cheat-day flavor
                  you can eat every single day without your nutritionist judging
                  you.
                </p>
              </motion.div>

              {/* Handwritten note positioned parallel to content text so curved arrow stays clear above carousel canisters */}
              <motion.div
                aria-hidden="true"
                initial={prefersReducedMotion ? false : { opacity: 0, y: 10, scale: 0.94 }}
                animate={
                  prefersReducedMotion
                    ? { opacity: 1 }
                    : {
                        opacity: 1,
                        y: [0, -5, 0],
                        rotate: [0, 1.6, -1, 0],
                      }
                }
                transition={
                  prefersReducedMotion
                    ? { duration: 0.3 }
                    : {
                        opacity: { duration: 0.55, delay: 0.25, ease: EASE_OUT_EXPO },
                        y: { duration: 4.2, repeat: Infinity, ease: 'easeInOut' },
                        rotate: { duration: 5.4, repeat: Infinity, ease: 'easeInOut' },
                      }
                }
                className="hidden md:flex flex-col items-center pointer-events-none absolute right-0 lg:-right-10 xl:-right-24 min-[1380px]:-right-32 top-1/2 -translate-y-[42%] select-none z-10 will-change-transform"
              >
                <span className="font-note font-bold text-[24px] lg:text-[28px] xl:text-[30px] leading-[1.02] text-[#08482D] dark:text-[#8FE09F] rotate-[10deg] inline-block text-center">
                  Fresh in
                  <br />
                  every tube
                </span>
                <motion.svg
                  viewBox="0 0 76 58"
                  fill="none"
                  animate={
                    prefersReducedMotion
                      ? undefined
                      : {
                          y: [0, 4, 0],
                          x: [0, -1.5, 0],
                        }
                  }
                  transition={
                    prefersReducedMotion
                      ? undefined
                      : {
                          duration: 2.6,
                          repeat: Infinity,
                          ease: 'easeInOut',
                        }
                  }
                  className="w-[60px] h-[44px] lg:w-[68px] lg:h-[50px] mt-0.5 text-[#08482D] dark:text-[#8FE09F] will-change-transform"
                >
                  <path
                    pathLength="1"
                    d="M8 7C31 6 58 14 55 32C53 41 44 45 36 47"
                    stroke="currentColor"
                    strokeWidth="2.3"
                    strokeLinecap="round"
                    className="bj-draw-path"
                  />
                  <path
                    pathLength="1"
                    d="M44 39L35 47.5L46.5 52"
                    stroke="currentColor"
                    strokeWidth="2.3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="bj-draw-path"
                  />
                </motion.svg>
              </motion.div>
            </div>

            {/* 4. Compact Shop Now Button (10% tighter vertical gap above curved product line) */}
            <div className="relative z-20 w-full mt-5 sm:mt-6 mb-0 sm:mb-0.5 flex items-center justify-center">
              <Magnet strength={0.2}>
                <div className="inline-flex items-center justify-center rounded-full border border-dashed border-[#08482D]/45 dark:border-[#6DD184]/35 bg-[#F5F8EF]/85 dark:bg-[#1B1E21]/70 backdrop-blur-xs p-1">
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    onClick={() => navigate('shop', { category: 'All', search: '' })}
                    className="h-8 sm:h-9 px-4 sm:px-5 text-[12.5px] sm:text-[13.5px] gap-1.5 active:scale-[0.97] dark:shadow-[0_10px_26px_-8px_rgba(46,139,87,0.52),inset_0_1px_0_rgba(255,255,255,0.2)]"
                  >
                    <span>Shop Now</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </Magnet>
            </div>
          </div>
        </div>

        {/* 5. Full-Width Curved Best Sellers Product Line */}
        <div className="mt-0">
          <CylindricalHeroCarousel
            products={products}
            onSelectProduct={handleBestSellerSelect}
          />
        </div>
      </section>

      {/* 6. Major Categories Showcase Section (Browse Only -> Main Categories Page) */}
      <HomeCategoryShowcase onSelectCategory={handleHeroCardSelect} />

      <Footer />
    </div>
  );
};
