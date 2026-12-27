import React, { useEffect, useRef, useState } from 'react';
import { areMascotHeadAssetsReady, preloadMascotHeadAssets } from '../utils/mascotAssets';

/**
 * Matches desktop breakpoint (`min-width: 768px`) so AuthPage mounts
 * only ONE mascot rig at a time (never two parallel animation loops).
 */
export function useIsDesktop(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return true;
    }
    return window.matchMedia('(min-width: 768px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(min-width: 768px)');
    const handleChange = (event: MediaQueryListEvent) => {
      setIsDesktop(event.matches);
    };
    setIsDesktop(mq.matches);
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  return isDesktop;
}

interface SpringState {
  value: number;
  velocity: number;
}

function stepSpring(state: SpringState, target: number, stiffness: number, damping: number, dt: number): number {
  const force = (target - state.value) * stiffness;
  state.velocity += (force - state.velocity * damping) * dt;
  state.value += state.velocity * dt;
  return state.value;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface FloatingBunnyMascotProps {
  /** Renders the floating chin shadow beneath the head (true on desktop, false on mobile peek). */
  showChinShadow?: boolean;
  /** Optional wrapper class name. */
  className?: string;
}

/**
 * Pure DOM/CSS 3D floating bunny head driven by a single requestAnimationFrame loop.
 * All motion writes directly to element refs — zero React re-renders per frame.
 */
export const FloatingBunnyMascot: React.FC<FloatingBunnyMascotProps> = ({
  showChinShadow = true,
  className = '',
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const rigRef = useRef<HTMLDivElement>(null);
  const earLeftRef = useRef<HTMLImageElement>(null);
  const earRightRef = useRef<HTMLImageElement>(null);
  const shadingRef = useRef<HTMLDivElement>(null);
  const pupilLeftRef = useRef<HTMLDivElement>(null);
  const pupilRightRef = useRef<HTMLDivElement>(null);
  const lidLeftRef = useRef<HTMLDivElement>(null);
  const lidRightRef = useRef<HTMLDivElement>(null);
  const shadowRef = useRef<HTMLDivElement>(null);
  const [assetsReady, setAssetsReady] = useState<boolean>(() => areMascotHeadAssetsReady());

  useEffect(() => {
    if (assetsReady) return;
    let cancelled = false;
    let rafId = 0;
    void preloadMascotHeadAssets().then(() => {
      if (cancelled) return;
      rafId = window.requestAnimationFrame(() => {
        if (!cancelled) setAssetsReady(true);
      });
    });
    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [assetsReady]);

  useEffect(() => {
    const stageEl = stageRef.current;
    const rigEl = rigRef.current;
    if (!stageEl || !rigEl) return;

    const earLeftEl = earLeftRef.current;
    const earRightEl = earRightRef.current;
    const shadingEl = shadingRef.current;
    const pupilLeftEl = pupilLeftRef.current;
    const pupilRightEl = pupilRightRef.current;
    const lidLeftEl = lidLeftRef.current;
    const lidRightEl = lidRightRef.current;
    const shadowEl = shadowRef.current;

    const staticMode = prefersReducedMotion();

    const applyNeutral = () => {
      rigEl.style.transform = 'perspective(1150px) translate3d(0px, 0px, 0px) rotateX(0deg) rotateY(0deg) rotateZ(0deg)';
      if (earLeftEl) earLeftEl.style.transform = 'rotateZ(0deg) rotateX(0deg) scale(1, 1)';
      if (earRightEl) earRightEl.style.transform = 'rotateZ(0deg) rotateX(0deg) scale(1, 1)';
      if (pupilLeftEl) pupilLeftEl.style.transform = 'translate3d(0%, 0%, 0px) scale(1, 1)';
      if (pupilRightEl) pupilRightEl.style.transform = 'translate3d(0%, 0%, 0px) scale(1, 1)';
      if (lidLeftEl) lidLeftEl.style.transform = 'translate3d(0px, -104%, 0px)';
      if (lidRightEl) lidRightEl.style.transform = 'translate3d(0px, -104%, 0px)';
      if (shadingEl) {
        shadingEl.style.background =
          'radial-gradient(ellipse 68% 68% at 46% 36%, rgba(255,255,255,0.22) 0%, rgba(255,255,255,0) 58%, rgba(26,38,24,0.12) 100%)';
      }
      if (shadowEl) {
        shadowEl.style.transform = 'translate3d(-50%, 0px, 0px) scale(1)';
        shadowEl.style.opacity = '0.82';
      }
    };

    if (staticMode) {
      applyNeutral();
      return;
    }

    // Target normalized pointer direction (-1..1), anchored at midpoint between the two eyes.
    let targetX = 0;
    let targetY = 0;
    let smoothTargetX = 0;
    let smoothTargetY = 0;
    let lastRawPointerX = 0;
    let lastRawPointerY = 0;
    let pointerActive = false;
    let lastMoveMs = performance.now() - 2000;
    let touchResetTimer: number | null = null;

    // Eye tracking (critically-damped micro-springs for silky zero-jitter 3D tracking)
    const eyeSpringX: SpringState = { value: 0, velocity: 0 };
    const eyeSpringY: SpringState = { value: 0, velocity: 0 };

    // Head spring (stiffness: 96, damping: 16.5)
    const headX: SpringState = { value: 0, velocity: 0 };
    const headY: SpringState = { value: 0, velocity: 0 };

    // Asynchronous ear springs (rotation & depth/pitch flex)
    const earLRot: SpringState = { value: 0, velocity: 0 };
    const earLFlex: SpringState = { value: 0, velocity: 0 };
    const earRRot: SpringState = { value: 0, velocity: 0 };
    const earRFlex: SpringState = { value: 0, velocity: 0 };

    // Idle sway blend (0.35 moving -> 1.0 after 1400ms idle)
    let idleBlend = 1;

    // Natural 3–4s blink cadence (145ms duration + occasional natural double-blink)
    const BLINK_DURATION = 145;
    let blinkActive = false;
    let blinkStartMs = 0;
    let lastBlinkEndMs = performance.now() - 3000;
    let pendingDoubleBlink = false;
    let nextBlinkMs = performance.now() + 3000 + Math.random() * 1000;

    const scheduleNextBlink = (now: number, isMoving: boolean) => {
      if (pendingDoubleBlink) {
        pendingDoubleBlink = false;
        nextBlinkMs = now + 150 + Math.random() * 60;
        return;
      }
      if (!isMoving) {
        // Occasional natural double-blink while idle
        pendingDoubleBlink = Math.random() < 0.14;
      }
      // Consistent 3–4s blink interval
      nextBlinkMs = now + 3000 + Math.random() * 1000;
    };

    const clearTouchResetTimer = () => {
      if (touchResetTimer !== null) {
        window.clearTimeout(touchResetTimer);
        touchResetTimer = null;
      }
    };

    const updateGazePoint = (clientX: number, clientY: number) => {
      const rect = stageEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      // Anchor at exact measured midpoint between left and right eyes (48.13%, 56.47%)
      const anchorX = rect.left + rect.width * 0.4813;
      const anchorY = rect.top + rect.height * 0.5647;
      const radiusX = Math.max(180, window.innerWidth * 0.42);
      const radiusY = Math.max(200, window.innerHeight * 0.42);
      const dx = (clientX - anchorX) / radiusX;
      const dy = (clientY - anchorY) / radiusY;
      // Smooth soft-saturation curve so extreme viewport edges feel natural
      const nextX = clamp(Math.tanh(dx * 1.15), -1, 1);
      const nextY = clamp(Math.tanh(dy * 1.15), -1, 1);

      const now = performance.now();
      const jump = Math.hypot(nextX - lastRawPointerX, nextY - lastRawPointerY);
      lastRawPointerX = nextX;
      lastRawPointerY = nextY;

      targetX = nextX;
      targetY = nextY;
      pointerActive = true;
      lastMoveMs = now;

      // Subtle attentive blink reflex on large rapid gaze shifts (throttled >= 1.8s apart)
      if (!blinkActive && jump > 0.72 && now - lastBlinkEndMs > 1800) {
        blinkActive = true;
        blinkStartMs = now;
        pendingDoubleBlink = false;
      } else if (!blinkActive && nextBlinkMs - now > 4000) {
        // Keep upcoming blink inside the 3–4s window when the user starts moving/tapping
        nextBlinkMs = now + 3000 + Math.random() * 1000;
      }
    };

    const handleReturnNeutral = () => {
      clearTouchResetTimer();
      targetX = 0;
      targetY = 0;
      lastRawPointerX = 0;
      lastRawPointerY = 0;
      pointerActive = false;
    };

    const handlePointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      clearTouchResetTimer();
      updateGazePoint(e.clientX, e.clientY);
    };

    const handleTouchStart = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!touch) return;
      clearTouchResetTimer();
      updateGazePoint(touch.clientX, touch.clientY);
    };

    const handleTouchMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!touch) return;
      clearTouchResetTimer();
      updateGazePoint(touch.clientX, touch.clientY);
    };

    const handleTouchEnd = () => {
      clearTouchResetTimer();
      // Hold curious glance briefly after a tap/swipe, then glide smoothly back to center
      touchResetTimer = window.setTimeout(() => {
        touchResetTimer = null;
        targetX = 0;
        targetY = 0;
        lastRawPointerX = 0;
        lastRawPointerY = 0;
        pointerActive = false;
      }, 1200);
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('touchstart', handleTouchStart, { passive: true });
    window.addEventListener('touchmove', handleTouchMove, { passive: true });
    window.addEventListener('touchend', handleTouchEnd, { passive: true });
    window.addEventListener('touchcancel', handleTouchEnd, { passive: true });
    window.addEventListener('blur', handleReturnNeutral);
    document.documentElement.addEventListener('pointerleave', handleReturnNeutral);

    let rafId = 0;
    let lastFrameMs = performance.now();
    let running = !document.hidden;
    const startMs = lastFrameMs;

    const renderFrame = (nowMs: number) => {
      if (!running) {
        rafId = 0;
        return;
      }

      const rawDt = (nowMs - lastFrameMs) / 1000;
      lastFrameMs = nowMs;
      // Clamp dt to keep springs stable across frame drops or tab resumes
      const dt = clamp(rawDt, 0.001, 0.05);
      const elapsedSec = (nowMs - startMs) / 1000;
      const idleSinceMs = nowMs - lastMoveMs;
      const isActivelyTracking = pointerActive && idleSinceMs < 1400;

      // 1. Silky 2-stage eye tracking: pre-filtered target + critically-damped micro-springs
      const targetFilterAlpha = 1 - Math.exp(-26 * dt);
      smoothTargetX += (targetX - smoothTargetX) * targetFilterAlpha;
      smoothTargetY += (targetY - smoothTargetY) * targetFilterAlpha;

      const eyeX = stepSpring(eyeSpringX, smoothTargetX, 290, 32, dt);
      const eyeY = stepSpring(eyeSpringY, smoothTargetY, 290, 32, dt);

      // Soft radial clamp inside oval socket with spherical foreshortening
      const eyeMag = Math.hypot(eyeX, eyeY);
      const clampedMag = eyeMag > 1 ? 1 : eyeMag;
      const eyeNormX = eyeMag > 0.0001 ? (eyeX / eyeMag) * clampedMag : 0;
      const eyeNormY = eyeMag > 0.0001 ? (eyeY / eyeMag) * clampedMag : 0;
      const pShiftX = eyeNormX * 38;
      const pShiftY = eyeNormY * 31;
      const pScaleX = 1 - clampedMag * 0.1 * Math.abs(eyeNormX);
      const pScaleY = 1 - clampedMag * 0.08 * Math.abs(eyeNormY);
      const pupilTransform = `translate3d(${pShiftX.toFixed(2)}%, ${pShiftY.toFixed(2)}%, 0px) scale(${pScaleX.toFixed(3)}, ${pScaleY.toFixed(3)})`;
      if (pupilLeftEl) pupilLeftEl.style.transform = pupilTransform;
      if (pupilRightEl) pupilRightEl.style.transform = pupilTransform;

      // 2. Natural activity-aware blink (145ms duration, smooth sine close / cosine open)
      let lidProgress = 0;
      if (!blinkActive && nowMs >= nextBlinkMs) {
        blinkActive = true;
        blinkStartMs = nowMs;
      }
      if (blinkActive) {
        const bp = (nowMs - blinkStartMs) / BLINK_DURATION;
        if (bp >= 1) {
          blinkActive = false;
          lidProgress = 0;
          lastBlinkEndMs = nowMs;
          scheduleNextBlink(nowMs, isActivelyTracking);
        } else if (bp < 0.44) {
          lidProgress = Math.sin((bp / 0.44) * (Math.PI / 2));
        } else {
          lidProgress = Math.cos(((bp - 0.44) / 0.56) * (Math.PI / 2));
        }
      }
      const lidY = -104 + lidProgress * 106;
      const lidTransform = `translate3d(0px, ${lidY.toFixed(2)}%, 0px)`;
      if (lidLeftEl) lidLeftEl.style.transform = lidTransform;
      if (lidRightEl) lidRightEl.style.transform = lidTransform;

      // 3. Subtle 3D head spring (stiffness: 96, damping: 16.5)
      const hX = stepSpring(headX, smoothTargetX, 96, 16.5, dt);
      const hY = stepSpring(headY, smoothTargetY, 96, 16.5, dt);

      // Gentle breathing levitation on desktop showcase only (zero bounce behind mobile card)
      const targetIdleBlend = isActivelyTracking ? 0.35 : 1.0;
      idleBlend += (targetIdleBlend - idleBlend) * (1 - Math.exp(-3.2 * dt));
      const floatY = showChinShadow ? Math.sin(elapsedSec * 1.35) * 3.2 * idleBlend : 0;

      const rotY = hX * 5.5;
      const rotX = -hY * 3.8; // Cursor up (negative y) -> tilt head up (+rotateX)
      const rotZ = hX * 0.9 + hX * hY * 0.35;
      const tx = hX * 3.4;
      const ty = hY * 2.4 + floatY;
      rigEl.style.transform = `perspective(1150px) translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) rotateZ(${rotZ.toFixed(2)}deg)`;

      // Dynamic spherical skull lighting overlay (soft-light)
      if (shadingEl) {
        const lightX = clamp(46 + hX * 16, 24, 76);
        const lightY = clamp(36 + hY * 14, 18, 66);
        shadingEl.style.background = `radial-gradient(ellipse 68% 68% at ${lightX.toFixed(1)}% ${lightY.toFixed(1)}%, rgba(255,255,255,0.26) 0%, rgba(255,255,255,0) 58%, rgba(24,36,22,0.13) 100%)`;
      }

      // Subtle floating chin shadow on desktop
      if (shadowEl) {
        const floatNorm = clamp(floatY / 3.2, -1, 1);
        const sDrift = -hX * 4.5;
        const sScale = clamp(1.0 + floatNorm * 0.1 + hY * 0.04, 0.88, 1.12);
        const sOpacity = clamp(0.84 + floatNorm * 0.14 - Math.abs(hX) * 0.05, 0.65, 1.0);
        shadowEl.style.transform = `translate3d(calc(-50% + ${sDrift.toFixed(2)}px), 0px, 0px) scale(${sScale.toFixed(3)})`;
        shadowEl.style.opacity = sOpacity.toFixed(3);
      }

      // 4. Asynchronous soft ear springs with dual-frequency calm idle sway & velocity lag
      const swayL =
        (Math.sin(elapsedSec * 1.15) * 1.15 + Math.sin(elapsedSec * 1.93 + 0.7) * 0.6) *
        idleBlend;
      const swayR =
        (Math.sin(elapsedSec * 0.97 + 1.4) * 1.2 + Math.sin(elapsedSec * 1.67 + 2.1) * 0.55) *
        idleBlend;
      const lagX = clamp(-headX.velocity * 0.72, -3.2, 3.2);
      const lagY = clamp(headY.velocity * 0.55, -2.5, 2.5);

      const earLTargetRot = clamp(swayL + lagX - hX * 1.6, -6.2, 6.2);
      const earRTargetRot = clamp(swayR + lagX * 1.08 - hX * 1.45, -6.2, 6.2);
      const earLTargetFlex = clamp(lagY - hY * 1.5 + Math.sin(elapsedSec * 1.32) * 0.45 * idleBlend, -5.0, 5.0);
      const earRTargetFlex = clamp(lagY - hY * 1.4 + Math.sin(elapsedSec * 1.11 + 1.9) * 0.45 * idleBlend, -5.0, 5.0);

      const lRot = clamp(stepSpring(earLRot, earLTargetRot, 56, 7.4, dt), -6.2, 6.2);
      const lFlex = clamp(stepSpring(earLFlex, earLTargetFlex, 62, 8.2, dt), -5.5, 5.5);
      const rRot = clamp(stepSpring(earRRot, earRTargetRot, 47, 6.7, dt), -6.2, 6.2);
      const rFlex = clamp(stepSpring(earRFlex, earRTargetFlex, 54, 7.5, dt), -5.5, 5.5);

      const lScaleX = 1 + clamp(lFlex * 0.0032, -0.02, 0.02);
      const lScaleY = 1 - clamp(lFlex * 0.0036, -0.02, 0.02);
      const rScaleX = 1 + clamp(rFlex * 0.0032, -0.02, 0.02);
      const rScaleY = 1 - clamp(rFlex * 0.0036, -0.02, 0.02);

      if (earLeftEl) {
        earLeftEl.style.transform = `perspective(900px) rotateZ(${lRot.toFixed(2)}deg) rotateX(${(lFlex * 0.85).toFixed(2)}deg) scale(${lScaleX.toFixed(3)}, ${lScaleY.toFixed(3)})`;
      }
      if (earRightEl) {
        earRightEl.style.transform = `perspective(900px) rotateZ(${rRot.toFixed(2)}deg) rotateX(${(rFlex * 0.85).toFixed(2)}deg) scale(${rScaleX.toFixed(3)}, ${rScaleY.toFixed(3)})`;
      }

      rafId = window.requestAnimationFrame(renderFrame);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        running = false;
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        running = true;
        lastFrameMs = performance.now();
        if (!rafId) {
          rafId = window.requestAnimationFrame(renderFrame);
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    if (running) {
      rafId = window.requestAnimationFrame(renderFrame);
    }

    return () => {
      running = false;
      clearTouchResetTimer();
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('touchstart', handleTouchStart);
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
      window.removeEventListener('touchcancel', handleTouchEnd);
      window.removeEventListener('blur', handleReturnNeutral);
      document.documentElement.removeEventListener('pointerleave', handleReturnNeutral);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [showChinShadow]);

  return (
    <div
      ref={stageRef}
      className={`bj-fhead-stage ${className}`.trim()}
      role="img"
      aria-label="Barely Junk 3D mascot bunny head"
    >
      <div
        ref={rigRef}
        className={`bj-fhead-rig${assetsReady ? '' : ' bj-fhead-rig--loading'}`}
      >
        {/* Layer 1: Dedicated flat stacking context keeps ears & root tabs strictly behind skull */}
        <div className="bj-fhead-ears-layer" aria-hidden="true">
          <img
            ref={earLeftRef}
            src="/assets/mascot/bunny_fhead_ear_left.png"
            alt=""
            draggable={false}
            decoding="sync"
            fetchPriority="high"
            referrerPolicy="no-referrer"
            className="bj-fhead-layer bj-fhead-ear-left"
          />
          <img
            ref={earRightRef}
            src="/assets/mascot/bunny_fhead_ear_right.png"
            alt=""
            draggable={false}
            decoding="sync"
            fetchPriority="high"
            referrerPolicy="no-referrer"
            className="bj-fhead-layer bj-fhead-ear-right"
          />
        </div>

        {/* Layer 3: Flocked white skull core with native sculpted porcelain sclera */}
        <img
          src="/assets/mascot/bunny_fhead_core.png"
          alt=""
          aria-hidden="true"
          draggable={false}
          decoding="sync"
          fetchPriority="high"
          referrerPolicy="no-referrer"
          className="bj-fhead-layer bj-fhead-core"
        />

        {/* Layer 3.5: Silhouette-masked flocked plush micro-texture */}
        <div className="bj-fhead-core-texture" aria-hidden="true" />

        {/* Layer 4: Dynamic spherical soft-light shading overlay */}
        <div ref={shadingRef} className="bj-fhead-shading" aria-hidden="true" />

        {/* Layer 5: Clipped oval eye sockets with live glossy pupils & blinking lids */}
        <div className="bj-fhead-eyes" aria-hidden="true">
          <div className="bj-fhead-socket bj-fhead-socket--left">
            <div className="bj-fhead-socket-ao" />
            <div ref={pupilLeftRef} className="bj-fhead-pupil">
              <span className="bj-fhead-catchlight-main" />
              <span className="bj-fhead-catchlight-ambient" />
            </div>
            <div ref={lidLeftRef} className="bj-fhead-lid" />
          </div>

          <div className="bj-fhead-socket bj-fhead-socket--right">
            <div className="bj-fhead-socket-ao" />
            <div ref={pupilRightRef} className="bj-fhead-pupil">
              <span className="bj-fhead-catchlight-main" />
              <span className="bj-fhead-catchlight-ambient" />
            </div>
            <div ref={lidRightRef} className="bj-fhead-lid" />
          </div>
        </div>
      </div>

      {showChinShadow && (
        <div
          ref={shadowRef}
          className={`bj-fhead-shadow${assetsReady ? '' : ' bj-fhead-shadow--loading'}`}
          aria-hidden="true"
        />
      )}
    </div>
  );
};
