import React, { useCallback } from 'react';
import { ArrowRight } from 'lucide-react';
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
  type MotionValue,
} from 'motion/react';
import { CylindricalHeroCarousel } from '../components/CylindricalHeroCarousel';
import { Footer } from '../components/Footer';
import { EASE_OUT_EXPO } from '../components/MotionPrimitives';
import { OfflineCatalogBanner } from '../components/OfflineIndicator';
import { BlurText } from '../components/reactbits/BlurText';
import { GlareHover } from '../components/reactbits/GlareHover';
import { Magnet } from '../components/reactbits/Magnet';
import { Button } from '../components/ui/button';
import { useStore } from '../context/StoreContext';
import { BRAND_IMAGES } from '../data/products';

interface BarelyJunk3DLogoProps {
  tiltX: MotionValue<number>;
  tiltY: MotionValue<number>;
  prefersReducedMotion: boolean;
  onClick: () => void;
  sizeClassName?: string;
}

const BarelyJunk3DLogo: React.FC<BarelyJunk3DLogoProps> = ({
  tiltX,
  tiltY,
  prefersReducedMotion,
  onClick,
  sizeClassName = 'w-28 h-28 lg:w-32 lg:h-32 xl:w-36 xl:h-36',
}) => {
  const logoTiltX = useTransform(tiltX, (v) => v * 2.4);
  const logoTiltY = useTransform(tiltY, (v) => v * 2.6);

  return (
    <motion.button
      type="button"
      onClick={onClick}
      aria-label="Explore Barely Junk snacks"
      initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.86, y: 10 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ duration: 0.6, ease: EASE_OUT_EXPO }}
      whileHover={prefersReducedMotion ? undefined : { scale: 1.05 }}
      whileTap={{ scale: 0.96 }}
      className={`group relative cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#08482D] rounded-full ${sizeClassName}`}
      style={{ perspective: 950 }}
    >
      <motion.div
        className="relative w-full h-full"
        style={{
          transformStyle: 'preserve-3d',
          rotateX: prefersReducedMotion ? 0 : logoTiltX,
          rotateY: prefersReducedMotion ? 0 : logoTiltY,
        }}
      >
        {/* Soft ambient shadow on studio floor */}
        <motion.div
          aria-hidden="true"
          animate={
            prefersReducedMotion
              ? undefined
              : { scale: [0.9, 1.04, 0.9], opacity: [0.16, 0.28, 0.16] }
          }
          transition={{ duration: 6.4, repeat: Infinity, ease: 'easeInOut' }}
          className="absolute inset-x-3 -bottom-2.5 h-3.5 rounded-full bg-[#08482D]/30 blur-md pointer-events-none"
        />

        {/* Continuous subtle 3D gyroscopic tilt */}
        <motion.div
          animate={
            prefersReducedMotion
              ? undefined
              : {
                  rotateY: [-9, 9, -9],
                  rotateX: [4.5, -4.5, 4.5],
                  y: [-3.5, 3.5, -3.5],
                }
          }
          transition={{ duration: 6.4, repeat: Infinity, ease: 'easeInOut' }}
          className="relative w-full h-full"
          style={{ transformStyle: 'preserve-3d' }}
        >
          {/* Balanced extruded circular coin rims without harsh edge overhang */}
          <div
            aria-hidden="true"
            className="absolute inset-0 rounded-full bg-[#08482D]"
            style={{ transform: 'translateZ(-6px)' }}
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 rounded-full bg-[#C7D8B2]"
            style={{ transform: 'translateZ(-3px)' }}
          />

          {/* Pure white porcelain disc sized so the bunny artwork touches the circular line */}
          <GlareHover className="relative w-full h-full rounded-full bg-white border-2 border-[#C7D8B2] shadow-[0_14px_28px_-14px_rgba(8,72,45,0.34)] flex items-center justify-center p-0 overflow-hidden">
            <div
              className="w-full h-full flex items-center justify-center"
              style={{ transform: 'translateZ(8px)' }}
            >
              <img
                src={BRAND_IMAGES.logo}
                alt="Barely Junk 3D Emblem"
                width={150}
                height={150}
                loading="eager"
                decoding="async"
                className="w-[92%] h-[92%] translate-y-[1%] object-contain mix-blend-multiply brightness-[1.04] contrast-[1.08] select-none pointer-events-none"
              />
            </div>
          </GlareHover>
        </motion.div>
      </motion.div>
    </motion.button>
  );
};

export const HomePage: React.FC = () => {
  const { navigate } = useStore();
  const prefersReducedMotion = Boolean(useReducedMotion());

  const pointerNormX = useMotionValue(0);
  const pointerNormY = useMotionValue(0);
  const springX = useSpring(pointerNormX, { stiffness: 120, damping: 22 });
  const springY = useSpring(pointerNormY, { stiffness: 120, damping: 22 });

  const heroRotateY = useTransform(springX, [-1, 1], [-4, 4]);
  const heroRotateX = useTransform(springY, [-1, 1], [3, -3]);

  const handleHeroPointerMove = useCallback(
    (e: React.PointerEvent<HTMLElement>) => {
      if (prefersReducedMotion || e.pointerType === 'touch') return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
      pointerNormX.set(Math.max(-1, Math.min(1, nx)));
      pointerNormY.set(Math.max(-1, Math.min(1, ny)));
    },
    [prefersReducedMotion, pointerNormX, pointerNormY]
  );

  const handleHeroPointerLeave = useCallback(() => {
    pointerNormX.set(0);
    pointerNormY.set(0);
  }, [pointerNormX, pointerNormY]);

  const handleHeroCardSelect = useCallback(() => {
    navigate('shop', { category: 'All', search: '' });
  }, [navigate]);

  return (
    <div className="bg-[#F5F8EF]">
      <section
        onPointerMove={handleHeroPointerMove}
        onPointerLeave={handleHeroPointerLeave}
        className="relative min-h-[calc(100dvh-58px)] md:min-h-dvh bg-[#F5F8EF] pt-12 sm:pt-12 lg:pt-6 pb-8 sm:pb-10 flex flex-col justify-center overflow-x-clip"
      >
      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8">
        <OfflineCatalogBanner compact />

        {/* Hero Header Stage: 3D Medallion Left + 3D BlurText Center + Handwritten Note Right */}
        <div className="relative max-w-6xl mx-auto text-center">
          {/* Generous, balanced 3D Logo Crest on Mobile */}
          <div className="flex justify-center mb-3 md:hidden">
            <BarelyJunk3DLogo
              tiltX={heroRotateX}
              tiltY={heroRotateY}
              prefersReducedMotion={prefersReducedMotion}
              onClick={() => navigate('shop', { category: 'All', search: '' })}
              sizeClassName="w-[88px] h-[88px] sm:w-24 sm:h-24"
            />
          </div>

          {/* 3D Barely Junk Logo in Left Vacant Space (Tablet & Desktop) */}
          <div className="hidden md:flex items-center justify-center absolute left-2 lg:left-6 xl:left-10 top-1 lg:top-2 z-10">
            <BarelyJunk3DLogo
              tiltX={heroRotateX}
              tiltY={heroRotateY}
              prefersReducedMotion={prefersReducedMotion}
              onClick={() => navigate('shop', { category: 'All', search: '' })}
            />
          </div>

          {/* Right handwritten note + curved arrow pointing down to carousel with gentle motion */}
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
            className="hidden md:flex flex-col items-center pointer-events-none absolute right-0 lg:right-3 xl:right-6 top-[50px] lg:top-[62px] select-none z-10 will-change-transform"
          >
            <span className="font-note font-bold text-[27px] lg:text-[31px] xl:text-[33px] leading-[1.02] text-[#08482D] rotate-[11deg] inline-block text-center">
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
                      y: [0, 4.5, 0],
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
              className="w-20 h-[60px] lg:w-[88px] lg:h-[66px] mt-1.5 text-[#08482D] will-change-transform"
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

          {/* Centered 3D Headline + Tight Editorial Copy */}
          <div className="max-w-3xl mx-auto" style={{ perspective: 1000 }}>
            <motion.div
              style={{
                transformStyle: 'preserve-3d',
                rotateX: prefersReducedMotion ? 0 : heroRotateX,
                rotateY: prefersReducedMotion ? 0 : heroRotateY,
              }}
            >
              <motion.h1
                animate={
                  prefersReducedMotion
                    ? undefined
                    : {
                        rotateX: [0, 4.5, 0, -3.5, 0],
                        rotateY: [-3, 3, -3],
                        y: [0, -2, 0],
                      }
                }
                transition={{ duration: 6.2, repeat: Infinity, ease: 'easeInOut' }}
                style={{ transformStyle: 'preserve-3d' }}
                className="font-display font-extrabold text-[#101410] tracking-[-0.035em] text-[clamp(2.05rem,8vw,3.15rem)] lg:text-[3.9rem] xl:text-[4.35rem] leading-[1.02] text-balance"
              >
                <BlurText
                  text="Crunch Boldly"
                  className="block"
                  baseDelay={0}
                  continuousWave
                  waveOffset={0}
                />
                <BlurText
                  text="with BJ & CO."
                  className="block tracking-[-0.022em]"
                  baseDelay={0.14}
                  continuousWave
                  waveOffset={0.45}
                />
              </motion.h1>
            </motion.div>

            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, delay: 0.18, ease: EASE_OUT_EXPO }}
              className="mt-2.5 sm:mt-3.5 max-w-xl mx-auto space-y-1.5"
            >
              <p className="font-display font-semibold text-[15px] sm:text-[17px] tracking-tight bj-shiny-text">
                Not a salad. Still a win.
              </p>
              <p className="text-[13.5px] sm:text-[15.5px] lg:text-[16.5px] leading-[1.54] text-[#4A504A] text-balance">
                Real ingredients, unapologetic seasoning, and cheat-day flavor
                you can eat every single day without your nutritionist judging
                you.
              </p>
              <p className="font-display font-semibold text-[13px] sm:text-[14.5px] tracking-tight text-[#101410]">
                Classic snacks, upgraded.
              </p>
            </motion.div>
          </div>
        </div>
      </div>

      {/* Full-Width Curved Cylindrical Carousel */}
      <div className="mt-0.5 sm:mt-1">
        <CylindricalHeroCarousel onSelectCard={handleHeroCardSelect} />
      </div>

      {/* Marketing Bridge Line + Centered Magnetic CTA + Dashed Ring + Handwritten Note */}
      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 mt-2.5 sm:mt-3.5 flex flex-col items-center gap-3 sm:gap-3.5">
        <p className="font-display font-semibold text-[14px] sm:text-[15.5px] lg:text-[16px] tracking-tight text-[#101410] text-center text-balance">
          Your cravings won&apos;t wait. Why should you?
        </p>

        <div className="relative inline-flex items-center justify-center">
          <div
            aria-hidden="true"
            className="hidden sm:flex items-center gap-1.5 pointer-events-none absolute right-full mr-3.5 top-2 select-none"
          >
            <span className="font-note font-semibold text-[21px] leading-none text-[#08482D] rotate-[14deg] whitespace-nowrap translate-y-2.5">
              Zero maida
            </span>
            <svg
              viewBox="0 0 42 26"
              fill="none"
              className="w-9 h-6 text-[#08482D] -translate-y-1"
            >
              <path
                pathLength="1"
                d="M3 16C13 18 24 17 36 11"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                className="bj-draw-path"
              />
              <path
                pathLength="1"
                d="M29 6L37 10.5L31 18"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="bj-draw-path"
              />
            </svg>
          </div>

          <Magnet strength={0.2}>
            <div className="inline-flex items-center justify-center rounded-full border-[1.5px] border-dashed border-[#08482D]/45 p-1.5">
              <Button
                type="button"
                variant="default"
                size="pillLg"
                onClick={() => navigate('shop', { category: 'All', search: '' })}
                className="active:scale-[0.97]"
              >
                <span>Shop Now</span>
                <ArrowRight className="w-4 h-4" />
              </Button>
            </div>
          </Magnet>
        </div>
      </div>
      </section>
      <Footer />
    </div>
  );
};
