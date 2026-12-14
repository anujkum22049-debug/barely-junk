import React, { useCallback, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { cn } from '../../lib/utils';

interface GlareHoverProps {
  children: React.ReactNode;
  className?: string;
}

/**
 * React Bits GlareHover pattern — smooth diagonal specular sheen sweep on hover.
 */
export const GlareHover: React.FC<GlareHoverProps> = ({ children, className }) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [hovered, setHovered] = useState(false);

  const handleEnter = useCallback(() => {
    if (!prefersReducedMotion) setHovered(true);
  }, [prefersReducedMotion]);

  const handleLeave = useCallback(() => {
    setHovered(false);
  }, []);

  return (
    <div
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      className={cn('relative overflow-hidden', className)}
    >
      {children}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 transition-transform duration-700 ease-[cubic-bezier(0.16,1,0.3,1)]"
        style={{
          background:
            'linear-gradient(115deg, transparent 28%, rgba(255,255,255,0.68) 48%, transparent 68%)',
          transform: hovered ? 'translateX(120%)' : 'translateX(-120%)',
        }}
      />
    </div>
  );
};
