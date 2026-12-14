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
 * React Bits BlurText pattern — staggered per-word blur + 3D tilt-rise entrance
 * plus optional continuous staggered 3D wave motion on compositor properties only.
 */
export const BlurText: React.FC<BlurTextProps> = ({
  text,
  className = '',
  delayStep = 0.065,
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
            initial={{
              opacity: 0,
              y: 22,
              filter: 'blur(10px)',
              rotateX: 38,
              scale: 0.92,
            }}
            animate={{
              opacity: 1,
              y: 0,
              filter: 'blur(0px)',
              rotateX: 0,
              scale: 1,
            }}
            transition={{
              duration: 0.58,
              delay: baseDelay + index * delayStep,
              ease: EASE_OUT_EXPO,
            }}
            style={{ transformOrigin: '50% 100%', transformStyle: 'preserve-3d' }}
            className="inline-block will-change-transform"
          >
            <motion.span
              animate={
                continuousWave
                  ? {
                      y: [0, -4, 0, 2, 0],
                      rotateX: [0, 8, 0, -5, 0],
                      rotateY: [-2.5, 2.5, -2.5],
                    }
                  : undefined
              }
              transition={
                continuousWave
                  ? {
                      duration: 4.2,
                      delay: 0.55 + waveOffset + index * 0.22,
                      repeat: Infinity,
                      ease: 'easeInOut',
                    }
                  : undefined
              }
              whileHover={{
                y: -4,
                scale: 1.05,
                rotateZ: index % 2 === 0 ? -1.5 : 1.5,
                transition: { type: 'spring', stiffness: 420, damping: 18 },
              }}
              style={{ transformStyle: 'preserve-3d' }}
              className="inline-block will-change-transform"
            >
              {word}
            </motion.span>
          </motion.span>
          {index < words.length - 1 ? ' ' : ''}
        </React.Fragment>
      ))}
    </span>
  );
};
