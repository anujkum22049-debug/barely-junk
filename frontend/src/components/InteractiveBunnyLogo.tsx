import React, { useEffect, useRef } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { EASE_OUT_EXPO } from './MotionPrimitives';
import { BRAND_IMAGES } from '../data/products';

interface InteractiveBunnyLogoProps {
  onClick: () => void;
  className?: string;
}

export const InteractiveBunnyLogo: React.FC<InteractiveBunnyLogoProps> = ({
  onClick,
  className = 'w-12 h-12 sm:w-14 sm:h-14',
}) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const orbRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number>(0);
  const posRef = useRef<{ x: number; y: number }>({ x: 28, y: 28 });

  useEffect(() => {
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const scheduleOrbMove = (x: number, y: number, show: boolean) => {
    posRef.current.x = x;
    posRef.current.y = y;
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const orb = orbRef.current;
      if (!orb) return;
      orb.style.transform = `translate3d(${posRef.current.x}px, ${posRef.current.y}px, 0)`;
      orb.style.opacity = show ? '1' : '0';
    });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    scheduleOrbMove(e.clientX - rect.left, e.clientY - rect.top, true);
  };

  const handlePointerLeave = () => {
    scheduleOrbMove(posRef.current.x, posRef.current.y, false);
  };

  const maskStyle: React.CSSProperties = {
    WebkitMaskImage: `url(${BRAND_IMAGES.bunnyMask})`,
    maskImage: `url(${BRAND_IMAGES.bunnyMask})`,
    WebkitMaskRepeat: 'no-repeat',
    maskRepeat: 'no-repeat',
    WebkitMaskPosition: 'center',
    maskPosition: 'center',
    WebkitMaskSize: 'contain',
    maskSize: 'contain',
  };

  return (
    <motion.button
      type="button"
      onClick={onClick}
      onPointerEnter={handlePointerMove}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      aria-label="Explore Barely Junk snacks"
      initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.92 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.45, ease: EASE_OUT_EXPO }}
      whileHover={prefersReducedMotion ? undefined : { scale: 1.07 }}
      whileTap={{ scale: 0.95 }}
      className={`group relative cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] rounded-xl select-none shrink-0 ${className}`}
    >
      <div
        className="relative w-full h-full overflow-hidden drop-shadow-[0_6px_12px_rgba(8,72,45,0.12)] dark:drop-shadow-[0_6px_14px_rgba(0,0,0,0.45)]"
        style={maskStyle}
      >
        {/* Base crisp ink bunny */}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-[#101410] dark:bg-[#F4F6F4] pointer-events-none"
        />

        {/* Soft feathered 4-color pointer spotlight (+5% radius) clipped cleanly to bunny mark */}
        <div
          ref={orbRef}
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-0 w-[40px] h-[40px] -ml-[20px] -mt-[20px] opacity-0 transition-opacity duration-150 will-change-transform blur-[2px]"
          style={{
            transform: 'translate3d(28px, 28px, 0)',
            background:
              'linear-gradient(135deg, #F59E0B 0%, #EA580C 30%, #22C55E 66%, #0D9488 100%)',
            WebkitMaskImage:
              'radial-gradient(circle closest-side, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0.78) 38%, rgba(0,0,0,0.34) 66%, rgba(0,0,0,0.08) 86%, rgba(0,0,0,0) 100%)',
            maskImage:
              'radial-gradient(circle closest-side, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0.78) 38%, rgba(0,0,0,0.34) 66%, rgba(0,0,0,0.08) 86%, rgba(0,0,0,0) 100%)',
          }}
        />
      </div>
    </motion.button>
  );
};
