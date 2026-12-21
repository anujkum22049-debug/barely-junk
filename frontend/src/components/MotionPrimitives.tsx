import React from 'react';
import { motion } from 'motion/react';
import { BRAND_IMAGES } from '../data/products';

export const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];

export const SPRING_TACTILE = {
  type: 'spring' as const,
  stiffness: 440,
  damping: 30,
  mass: 0.75,
};

export const SPRING_DRAWER = {
  type: 'spring' as const,
  stiffness: 360,
  damping: 36,
  mass: 0.9,
};

interface AnimatedBrandCrestProps {
  compact?: boolean;
}

export const AnimatedBrandCrest: React.FC<AnimatedBrandCrestProps> = ({
  compact = false,
}) => {
  const stageClass = compact
    ? 'w-52 h-52 sm:w-60 sm:h-60'
    : 'w-72 h-72 sm:w-80 sm:h-80 lg:w-[340px] lg:h-[340px]';

  const logoSizeClass = compact
    ? 'w-36 h-36 sm:w-40 sm:h-40'
    : 'w-52 h-52 sm:w-60 sm:h-60 lg:w-64 lg:h-64';

  return (
    <div
      className={`relative flex flex-col items-center justify-center select-none ${
        compact ? 'py-4' : 'py-4 sm:py-6'
      }`}
    >
      {/* Prominent 3D Orbital Stage */}
      <div className={`relative flex items-center justify-center ${stageClass}`}>
        {/* Outer Breathing Botanical Ring */}
        <motion.div
          aria-hidden="true"
          animate={{ scale: [0.96, 1.04, 0.96], opacity: [0.4, 0.75, 0.4] }}
          transition={{ duration: 5.2, repeat: Infinity, ease: 'easeInOut' }}
          className="absolute inset-0 rounded-full border border-[#3a6b35]/22 dark:border-[#6DD184]/22"
        />

        {/* Tilted 3D Equatorial Orbit Ring */}
        <motion.div
          aria-hidden="true"
          style={{ transformPerspective: 800, rotateX: 66, rotateY: -12 }}
          animate={{ rotateZ: [0, 360] }}
          transition={{ duration: 22, repeat: Infinity, ease: 'linear' }}
          className="absolute inset-2 rounded-full border-2 border-transparent border-t-[#3a6b35]/45 dark:border-t-[#7CC46F]/55 border-r-[#3a6b35]/20 dark:border-r-[#7CC46F]/25"
        />

        {/* Counter-Rotating Precision Dashed Ring */}
        <motion.div
          aria-hidden="true"
          animate={{ rotate: -360 }}
          transition={{ duration: 30, repeat: Infinity, ease: 'linear' }}
          className="absolute inset-5 rounded-full border border-dashed border-[#3a6b35]/30 dark:border-[#6DD184]/30"
        />

        {/* Direct 3D Floating Logo (No White Card, Blends Directly on Light Green) */}
        <motion.img
          src={BRAND_IMAGES.logo}
          alt="Barely Junk company logo"
          loading="eager"
          decoding="async"
          style={{ transformPerspective: 850 }}
          initial={{ opacity: 0, scale: 0.85, rotateY: -18 }}
          animate={{
            opacity: 1,
            y: [0, -14, 0],
            rotateY: [-16, 16, -16],
            rotateX: [7, -7, 7],
            rotateZ: [-2.5, 2.5, -2.5],
            scale: [1, 1.035, 1],
          }}
          transition={{
            opacity: { duration: 0.5, ease: EASE_OUT_EXPO },
            y: { duration: 5.2, repeat: Infinity, ease: 'easeInOut' },
            rotateY: { duration: 6.4, repeat: Infinity, ease: 'easeInOut' },
            rotateX: { duration: 5.8, repeat: Infinity, ease: 'easeInOut' },
            rotateZ: { duration: 7, repeat: Infinity, ease: 'easeInOut' },
            scale: { duration: 5.2, repeat: Infinity, ease: 'easeInOut' },
          }}
          whileHover={{
            scale: 1.08,
            rotateY: 18,
            rotateX: -6,
            transition: SPRING_TACTILE,
          }}
          whileTap={{ scale: 0.96 }}
          className={`relative z-10 object-contain mix-blend-multiply dark:invert dark:mix-blend-screen dark:contrast-125 cursor-pointer will-change-transform ${logoSizeClass}`}
        />

        {/* Soft Levitation Ground Shadow */}
        <motion.div
          aria-hidden="true"
          animate={{ scale: [1, 0.8, 1], opacity: [0.45, 0.22, 0.45] }}
          transition={{ duration: 5.2, repeat: Infinity, ease: 'easeInOut' }}
          className={`absolute bottom-3 rounded-full bg-[#1D3F1E]/18 dark:bg-black/45 blur-md pointer-events-none ${
            compact ? 'w-24 h-3' : 'w-36 h-4'
          }`}
        />
      </div>

      {/* Company Wordmark Lockup */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, delay: 0.12, ease: EASE_OUT_EXPO }}
        className="mt-2 text-center"
      >
        <div
          className={`font-display font-extrabold tracking-tight text-[#152815] dark:text-[#F4F6F4] ${
            compact ? 'text-2xl sm:text-3xl' : 'text-3xl sm:text-4xl'
          }`}
        >
          Barely Junk
        </div>
      </motion.div>
    </div>
  );
};
