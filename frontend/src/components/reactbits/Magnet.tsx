import React, { useCallback } from 'react';
import { motion, useMotionValue, useReducedMotion, useSpring } from 'motion/react';

interface MagnetProps {
  children: React.ReactNode;
  className?: string;
  strength?: number;
}

/**
 * React Bits Magnet pattern — subtle cursor-following magnetic pull
 * on primary CTAs with smooth spring settle and touch/reduced-motion bypass.
 */
export const Magnet: React.FC<MagnetProps> = ({
  children,
  className = '',
  strength = 0.24,
}) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const rawX = useMotionValue(0);
  const rawY = useMotionValue(0);
  const x = useSpring(rawX, { stiffness: 220, damping: 18, mass: 0.4 });
  const y = useSpring(rawY, { stiffness: 220, damping: 18, mass: 0.4 });

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (prefersReducedMotion || e.pointerType === 'touch') return;
      const rect = e.currentTarget.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      rawX.set((e.clientX - centerX) * strength);
      rawY.set((e.clientY - centerY) * strength);
    },
    [prefersReducedMotion, rawX, rawY, strength]
  );

  const handlePointerLeave = useCallback(() => {
    rawX.set(0);
    rawY.set(0);
  }, [rawX, rawY]);

  return (
    <motion.div
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      style={prefersReducedMotion ? undefined : { x, y }}
      className={className}
    >
      {children}
    </motion.div>
  );
};
