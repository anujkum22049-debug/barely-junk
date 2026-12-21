import React, { useId, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { useTheme } from '../context/ThemeContext';

interface ThemeToggleProps {
  className?: string;
}

const SUN_RAYS = [
  { x1: 12, y1: 2.3, x2: 12, y2: 4.5 },
  { x1: 18.86, y1: 5.14, x2: 17.3, y2: 6.7 },
  { x1: 21.7, y1: 12, x2: 19.5, y2: 12 },
  { x1: 18.86, y1: 18.86, x2: 17.3, y2: 17.3 },
  { x1: 12, y1: 21.7, x2: 12, y2: 19.5 },
  { x1: 5.14, y1: 18.86, x2: 6.7, y2: 17.3 },
  { x1: 2.3, y1: 12, x2: 4.5, y2: 12 },
  { x1: 5.14, y1: 5.14, x2: 6.7, y2: 6.7 },
];

export const ThemeToggle: React.FC<ThemeToggleProps> = ({ className = '' }) => {
  const { isDark, toggleTheme } = useTheme();
  const prefersReducedMotion = Boolean(useReducedMotion());
  const maskId = `bj-moon-mask-${useId().replace(/:/g, '')}`;
  const [burstKey, setBurstKey] = useState(0);

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const origin = {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
    setBurstKey((k) => k + 1);
    toggleTheme(origin);
  };

  const transitionSpring = prefersReducedMotion
    ? { duration: 0 }
    : { type: 'spring' as const, stiffness: 280, damping: 24, mass: 0.9 };

  return (
    <motion.button
      type="button"
      onClick={handleClick}
      whileTap={prefersReducedMotion ? undefined : { scale: 0.88 }}
      whileHover={prefersReducedMotion ? undefined : { scale: 1.04 }}
      transition={{ type: 'spring', stiffness: 460, damping: 26 }}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
      aria-pressed={isDark}
      title={isDark ? 'Light mode' : 'Dark mode'}
      className={`group relative inline-flex items-center justify-center w-8 h-8 rounded-full border border-[#D6E1C8] bg-white/90 hover:bg-[#F1F6EA] hover:border-[#08482D]/35 text-[#08482D] shadow-[0_1px_2px_rgba(8,72,45,0.06)] dark:border-white/12 dark:bg-[#262A2F]/90 dark:hover:bg-[#30363E] dark:hover:border-[#8FE09F]/40 dark:text-[#F4D37C] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.07),0_2px_8px_rgba(0,0,0,0.3)] transition-[background-color,border-color,color,box-shadow] duration-300 cursor-pointer shrink-0 overflow-visible focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#08482D] dark:focus-visible:outline-[#6DD184] ${className}`}
    >
      {/* Soft ambient hover glow */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -inset-1 rounded-full bg-[radial-gradient(circle,rgba(8,72,45,0.14)_0%,transparent_72%)] dark:bg-[radial-gradient(circle,rgba(244,211,124,0.2)_0%,transparent_72%)] opacity-0 group-hover:opacity-100 transition-opacity duration-300"
      />

      {/* Glossy water droplet ripple feedback on press */}
      {!prefersReducedMotion && burstKey > 0 && (
        <motion.span
          key={burstKey}
          aria-hidden="true"
          initial={{ scale: 0.72, opacity: 0.8 }}
          animate={{ scale: 2.15, opacity: 0 }}
          transition={{ duration: 0.62, ease: [0.16, 1, 0.3, 1] }}
          className={`pointer-events-none absolute inset-0 rounded-full ${
            isDark
              ? 'border border-[#8FE09F]/70 shadow-[0_0_10px_rgba(109,209,132,0.45)]'
              : 'border border-[#08482D]/45 shadow-[0_0_10px_rgba(8,72,45,0.22)]'
          }`}
        />
      )}

      {/* Sculpted celestial SVG morph: crescent Moon ↔ radiant Sun */}
      <motion.svg
        viewBox="0 0 24 24"
        fill="none"
        className="relative w-[17px] h-[17px] shrink-0 overflow-visible"
        animate={{ rotate: isDark ? 0 : 40 }}
        transition={transitionSpring}
        aria-hidden="true"
      >
        <defs>
          <mask id={maskId}>
            <rect x="0" y="0" width="24" height="24" fill="white" />
            <motion.circle
              fill="black"
              initial={false}
              animate={{
                cx: isDark ? 26 : 16.4,
                cy: isDark ? -2 : 8.2,
                r: isDark ? 2 : 7.1,
              }}
              transition={transitionSpring}
            />
          </mask>
        </defs>

        {/* Central celestial body (solid Sun disk / masked crescent Moon) */}
        <motion.circle
          cx="12"
          cy="12"
          fill="currentColor"
          mask={`url(#${maskId})`}
          initial={false}
          animate={{
            r: isDark ? 4.8 : 7.8,
          }}
          transition={transitionSpring}
        />

        {/* Radiant sunbeams that smoothly unfurl when switching to dark (showing Sun option) */}
        <motion.g
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          initial={false}
          animate={{
            opacity: isDark ? 1 : 0,
            scale: isDark ? 1 : 0.35,
            rotate: isDark ? 0 : -45,
          }}
          style={{ transformOrigin: '12px 12px' }}
          transition={transitionSpring}
        >
          {SUN_RAYS.map((ray, index) => (
            <line
              key={index}
              x1={ray.x1}
              y1={ray.y1}
              x2={ray.x2}
              y2={ray.y2}
            />
          ))}
        </motion.g>

        {/* Delicate night star accent visible softly in Light Mode beside the Moon */}
        <motion.circle
          cx="18.6"
          cy="6.1"
          r="1.05"
          fill="currentColor"
          initial={false}
          animate={{
            opacity: isDark ? 0 : 0.85,
            scale: isDark ? 0 : 1,
          }}
          style={{ transformOrigin: '18.6px 6.1px' }}
          transition={transitionSpring}
        />
      </motion.svg>
    </motion.button>
  );
};
