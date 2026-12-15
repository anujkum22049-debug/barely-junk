import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { EASE_OUT_EXPO } from '../MotionPrimitives';

interface BlurTextProps {
  text: string;
  className?: string;
  delayStep?: number;
  baseDelay?: number;
  continuousWave?: boolean;
  waveOffset?: number;
}

/**
 * React Bits BlurText pattern optimized for compositor-only 60fps performance
 * (uses transform + opacity without expensive filter: blur repaints or JS infinite loops).
 */
export const BlurText: React.FC<BlurTextProps> = ({
  text,
  className = '',
  delayStep = 0.04,
  baseDelay = 0,
  continuousWave = false,
  waveOffset = 0,
}) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const words = text.trim().split(/\s+/);

  if (prefersReducedMotion) {
    return <span className={className}>{text}</span>;
  }

  return (
    <span className={className}>
      {words.map((word, index) => (
        <React.Fragment key={`${word}-${index}`}>
          <motion.span
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{
              duration: 0.34,
              delay: baseDelay + index * delayStep,
              ease: EASE_OUT_EXPO,
            }}
            className="inline-block"
          >
            <span
              style={
                continuousWave
                  ? { animationDelay: `${0.4 + waveOffset + index * 0.22}s` }
                  : undefined
              }
              className={`inline-block transition-transform duration-150 hover:-translate-y-0.5 ${
                continuousWave ? 'bj-word-wave' : ''
              }`}
            >
              {word}
            </span>
          </motion.span>
          {index < words.length - 1 ? ' ' : ''}
        </React.Fragment>
      ))}
    </span>
  );
};
