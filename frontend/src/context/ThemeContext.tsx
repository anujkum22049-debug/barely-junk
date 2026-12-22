import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';

export type ThemeMode = 'light' | 'dark';

export interface ThemeTransitionOrigin {
  x: number;
  y: number;
}

export const THEME_STORAGE_KEY = 'barely_junk_theme';

// Smooth synchronized full-screen celestial timeline (~1440ms):
// - Holds the starting theme crisp while the orb glides smoothly in from outside the right edge
// - Sweeps through a delicate, airy Evening Amber / Soft Dawn atmospheric glow
// - Uses a brisk-through-midpoint S-curve so text never lingers in muddy low-contrast gray
// - Settles into pure destination theme right as the orb shrinks and vanishes inside the toggle
// Per-mode synchronized timelines derived from previous 1440ms baseline:
// - Moon (sunset, Light -> Dark): 10% slower speed -> 1440 / 0.90 = 1600ms
// - Sun (sunrise, Dark -> Light): 5% slower speed  -> 1440 / 0.95 ≈ 1516ms
const SUNSET_DURATION_MS = 1600;
const SUNRISE_DURATION_MS = 1516;

function getModeDurationMs(mode: CelestialMode): number {
  return mode === 'sunset' ? SUNSET_DURATION_MS : SUNRISE_DURATION_MS;
}
// Compact orb box so both Sun & Full Moon stay crisp, small, and never obscure content
const ORB_BOX_SIZE = 108;
const ORB_HALF = ORB_BOX_SIZE / 2;
// Actual rendered disc radius inside the 80x80 SVG (diameter = 29px)
const ORB_DISC_RADIUS = 14.5;
const KEYFRAME_STEPS = 36;

type CelestialMode = 'sunrise' | 'sunset';

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition: () => void;
}

interface ArcPoint {
  x: number;
  y: number;
}

interface ThemeContextValue {
  theme: ThemeMode;
  isDark: boolean;
  isTransitioning: boolean;
  setTheme: (next: ThemeMode, origin?: ThemeTransitionOrigin) => void;
  toggleTheme: (origin?: ThemeTransitionOrigin) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored === 'dark' ? 'dark' : 'light';
  } catch {
    return document.documentElement.classList.contains('dark') ? 'dark' : 'light';
  }
}

function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;

  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  if (themeColorMeta) {
    themeColorMeta.setAttribute(
      'content',
      theme === 'dark' ? '#1B1E21' : '#1D3F1E'
    );
  }

  const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');
  if (colorSchemeMeta) {
    colorSchemeMeta.setAttribute('content', theme);
  }
}

function persistTheme(theme: ThemeMode): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors (private browsing / quota exceeded)
  }
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Gentle sine-blended ease-in-out curve so the orb crosses the right viewport boundary
 * slowly and naturally without accelerating abruptly into frame, then settles softly into the toggle.
 */
function easeGentleInOut(p: number): number {
  const c = clamp01(p);
  const sine = 0.5 - 0.5 * Math.cos(Math.PI * c);
  const quad = c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) / 2;
  return sine * 0.65 + quad * 0.35;
}

/** Measures the true visible viewport width (excluding vertical scrollbar when present) */
function getViewportWidth(): number {
  if (typeof window === 'undefined') return 1280;
  return document.documentElement.clientWidth || window.innerWidth || 1280;
}

function getViewportHeight(): number {
  if (typeof window === 'undefined') return 720;
  return document.documentElement.clientHeight || window.innerHeight || 720;
}

/**
 * Resolves the live screen-space center coordinates of the actual theme toggle button.
 */
function resolveToggleCenter(
  explicit: ThemeTransitionOrigin | undefined,
  w: number,
  h: number
): ArcPoint {
  if (
    explicit &&
    Number.isFinite(explicit.x) &&
    Number.isFinite(explicit.y)
  ) {
    return {
      x: Math.max(20, Math.min(w - 20, explicit.x)),
      y: Math.max(20, Math.min(h - 20, explicit.y)),
    };
  }

  if (typeof document !== 'undefined') {
    const btn = document.querySelector<HTMLElement>(
      'button[aria-label*="dark mode" i], button[aria-label*="light mode" i]'
    );
    if (btn) {
      const rect = btn.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        };
      }
    }
  }

  return { x: Math.max(32, w - 52), y: Math.min(h * 0.08, 42) };
}

/**
 * Initial starting position with ~80% of the celestial disc outside the RIGHT viewport edge
 * and ~20% visible inside the right boundary at ~40% viewport height.
 * (Disc width is 29px -> 23.2px outside, 5.8px visible -> center at w + 8.7px.)
 */
function resolveRightEdgeStart(
  w: number,
  h: number,
  togglePoint: ArcPoint
): ArcPoint {
  const isMobile = w < 640;
  const minClearY = togglePoint.y + (isMobile ? 124 : 144);
  const desiredY = Math.round(h * 0.4);
  const maxSafeY = Math.round(h * 0.46);
  const startY = Math.max(minClearY, Math.min(maxSafeY, desiredY));

  return {
    x: w + ORB_DISC_RADIUS * 0.6,
    y: startY,
  };
}

interface ArcLengthPath {
  points: ArcPoint[];
  cumLen: number[];
  totalLen: number;
}

/**
 * Builds one continuous, tangent-matched trajectory connecting:
 * - Stage 1 (horizontal outside-to-inside entrance): translates straight left from
 *   80% offscreen (start.x) until the full celestial body is cleanly inside the viewport.
 * - Stage 2 (existing curved upward trajectory): cubic Bezier starting with a horizontal
 *   tangent at the exact handoff point (zero kink, zero pause, zero jump) and ending
 *   at the exact center of the theme toggle button.
 *
 * Parameterized by cumulative arc length so speed flows continuously across both stages.
 */
function buildSeamlessPath(
  start: ArcPoint,
  target: ArcPoint,
  w: number
): ArcLengthPath {
  const isMobile = w < 640;
  const entryClearX = w - (isMobile ? 29 : 34);
  const handoff: ArcPoint = {
    x: Math.max(target.x + 10, Math.min(start.x - 16, entryClearX)),
    y: start.y,
  };

  // Horizontal tangent at handoff (p1.y === handoff.y) guarantees C1 continuity with Stage 1
  const p0 = handoff;
  const p1: ArcPoint = {
    x: Math.max(target.x, handoff.x - (isMobile ? 22 : 36)),
    y: start.y,
  };
  const p2: ArcPoint = {
    x: Math.min(
      w - (isMobile ? 20 : 32),
      Math.max(target.x + 8, target.x + (handoff.x - target.x) * 0.45)
    ),
    y: target.y + (start.y - target.y) * 0.42,
  };
  const p3 = target;

  const points: ArcPoint[] = [];
  const stage1Steps = 16;
  const stage2Steps = 48;

  for (let i = 0; i <= stage1Steps; i += 1) {
    const u = i / stage1Steps;
    points.push({
      x: start.x + (handoff.x - start.x) * u,
      y: start.y,
    });
  }

  for (let i = 1; i <= stage2Steps; i += 1) {
    const u = i / stage2Steps;
    const inv = 1 - u;
    const inv2 = inv * inv;
    const u2 = u * u;
    points.push({
      x:
        inv2 * inv * p0.x +
        3 * inv2 * u * p1.x +
        3 * inv * u2 * p2.x +
        u2 * u * p3.x,
      y:
        inv2 * inv * p0.y +
        3 * inv2 * u * p1.y +
        3 * inv * u2 * p2.y +
        u2 * u * p3.y,
    });
  }

  const cumLen: number[] = [0];
  let totalLen = 0;
  for (let i = 1; i < points.length; i += 1) {
    totalLen += Math.hypot(
      points[i].x - points[i - 1].x,
      points[i].y - points[i - 1].y
    );
    cumLen.push(totalLen);
  }

  return { points, cumLen, totalLen };
}

function samplePathAtProgress(path: ArcLengthPath, t: number): ArcPoint {
  const { points, cumLen, totalLen } = path;
  if (t <= 0 || totalLen <= 0) return points[0];
  if (t >= 1) return points[points.length - 1];

  const targetDist = t * totalLen;
  let lo = 0;
  let hi = cumLen.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cumLen[mid] <= targetDist) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const segLen = cumLen[hi] - cumLen[lo];
  const localT = segLen > 0 ? (targetDist - cumLen[lo]) / segLen : 0;
  return {
    x: points[lo].x + (points[hi].x - points[lo].x) * localT,
    y: points[lo].y + (points[hi].y - points[lo].y) * localT,
  };
}

interface SynchronizedKeyframes {
  rootFrames: Keyframe[];
  skyFrames: Keyframe[];
  orbFrames: Keyframe[];
  auraFrames: Keyframe[];
}

/**
 * Polished full-screen synchronized progress timeline p in [0..1] governing:
 * - Slow, natural entrance from strictly outside the right viewport edge into the toggle button
 * - Crisp-midpoint full-screen opacity crossfade (minimizes dwell time in low-contrast gray)
 * - Delicate, airy Evening Amber (sunset) or Soft Dawn (sunrise) atmospheric tint (never foggy)
 * - Smooth scale-down absorption and fade dead-center inside the theme toggle button
 */
function buildSynchronizedKeyframes(
  mode: CelestialMode,
  startPoint: ArcPoint,
  togglePoint: ArcPoint,
  w: number,
  auraSizePx: number
): SynchronizedKeyframes {
  const isSunset = mode === 'sunset';
  const auraHalf = auraSizePx / 2;

  const rootFrames: Keyframe[] = [];
  const skyFrames: Keyframe[] = [];
  const orbFrames: Keyframe[] = [];
  const auraFrames: Keyframe[] = [];

  const seamlessPath = buildSeamlessPath(startPoint, togglePoint, w);

  for (let i = 0; i <= KEYFRAME_STEPS; i += 1) {
    const p = i / KEYFRAME_STEPS;
    const pathT = easeGentleInOut(p);
    const pt = samplePathAtProgress(seamlessPath, pathT);

    // Restored full-screen theme crossfade locked to the orb's full travel timeline:
    // holds starting theme intact as the orb enters from offscreen, glides smoothly yet
    // cleanly through the midpoint, and reaches final theme exactly as the orb vanishes
    // inside the toggle button (0.98 -> 1.00).
    const raw = smoothstep(0.08, 0.98, p);
    const shaped = 0.5 + (0.5 * Math.tanh(2.55 * (raw - 0.5))) / Math.tanh(1.275);
    const rootOpacity = i === 0 ? 0 : i === KEYFRAME_STEPS ? 1 : clamp01(shaped);

    rootFrames.push({
      offset: p,
      opacity: Number(rootOpacity.toFixed(3)),
    });

    // Delicate, airy Stage 2 Evening Amber / Soft Dawn atmospheric glow:
    // Warm & cohesive on the right side without washing out text, cards, or background.
    const skyRise = smoothstep(0.08, 0.38, p);
    const skySettle = 1 - smoothstep(0.58, 0.98, p);
    const skyOpacity =
      i === 0 || i === KEYFRAME_STEPS
        ? 0
        : skyRise * skySettle * (isSunset ? 0.62 : 0.54);
    skyFrames.push({
      offset: p,
      opacity: Number(skyOpacity.toFixed(3)),
    });

    // Physical outside-to-inside entrance (NO sudden opacity pop or scale jump at the edge):
    // Enters at full scale & opacity from strictly outside the right boundary,
    // then smoothly shrinks down (1.0 -> 0.12) and fades cleanly into the toggle button center.
    const absorbScale = 1 - 0.88 * smoothstep(0.7, 1.0, p);
    const absorbFade = 1 - smoothstep(0.78, 0.99, p);
    const orbScale = Math.max(0.12, absorbScale);
    const orbOpacity = i === KEYFRAME_STEPS ? 0 : Math.max(0, absorbFade * 0.98);

    // Gentle living rotation on the rising Sun rays (Full Moon remains serenely upright)
    const rotDeg = isSunset ? 0 : pathT * 28;

    const tx = Math.round((pt.x - ORB_HALF) * 10) / 10;
    const ty = Math.round((pt.y - ORB_HALF) * 10) / 10;

    orbFrames.push({
      offset: p,
      opacity: Number(orbOpacity.toFixed(3)),
      transform: `translate3d(${tx}px, ${ty}px, 0) scale(${orbScale.toFixed(3)}) rotate(${rotDeg.toFixed(1)}deg)`,
    });

    // Soft compact radial glow hugging tightly behind the moving orb
    const auraOpacity =
      i === 0 || i === KEYFRAME_STEPS
        ? 0
        : smoothstep(0.08, 0.3, p) *
          (1 - smoothstep(0.7, 0.98, p)) *
          (isSunset ? 0.52 : 0.42);
    const auraScale = 0.78 + Math.sin(p * Math.PI) * 0.18;
    const ax = Math.round((pt.x - auraHalf) * 10) / 10;
    const ay = Math.round((pt.y - auraHalf) * 10) / 10;

    auraFrames.push({
      offset: p,
      opacity: Number(Math.max(0, auraOpacity).toFixed(3)),
      transform: `translate3d(${ax}px, ${ay}px, 0) scale(${auraScale.toFixed(3)})`,
    });
  }

  return { rootFrames, skyFrames, orbFrames, auraFrames };
}

const SUN_RAY_ANGLES = [0, 45, 90, 135, 180, 225, 270, 315];

/** Soft golden-yellow & warm orange Sun with gentle amber rays (no harsh white or neon glare) */
const GoldenSunArtwork: React.FC<{ gradId: string }> = ({ gradId }) => (
  <svg viewBox="0 0 80 80" className="bj-celestial-svg bj-sun-svg" fill="none" aria-hidden="true">
    <defs>
      <radialGradient id={gradId} cx="45%" cy="42%" r="60%">
        <stop offset="0%" stopColor="#F7D27E" />
        <stop offset="45%" stopColor="#EEAC44" />
        <stop offset="84%" stopColor="#DB8028" />
        <stop offset="100%" stopColor="#C0651A" />
      </radialGradient>
    </defs>

    {/* Delicate warm amber rays */}
    <g stroke="#DF9636" strokeWidth="1.7" strokeLinecap="round" opacity="0.56">
      {SUN_RAY_ANGLES.map((angle) => (
        <line
          key={angle}
          x1="40"
          y1="15.8"
          x2="40"
          y2="19.8"
          transform={`rotate(${angle} 40 40)`}
        />
      ))}
    </g>

    {/* Soft warm golden-orange circular sun disc */}
    <circle cx="40" cy="40" r="14.5" fill={`url(#${gradId})`} />
  </svg>
);

/** Complete circular soft warm yellowish-creamy Full Moon with delicate silky lunar shading */
const FullMoonArtwork: React.FC<{ clipId: string; gradId: string }> = ({
  clipId,
  gradId,
}) => (
  <svg viewBox="0 0 80 80" className="bj-celestial-svg bj-moon-svg" fill="none" aria-hidden="true">
    <defs>
      <clipPath id={clipId}>
        <circle cx="40" cy="40" r="14.5" />
      </clipPath>
      <radialGradient id={gradId} cx="34%" cy="32%" r="76%">
        <stop offset="0%" stopColor="#FFF7D9" />
        <stop offset="44%" stopColor="#F3E2AE" />
        <stop offset="78%" stopColor="#DFC88B" />
        <stop offset="100%" stopColor="#C2A86C" />
      </radialGradient>
      <radialGradient id={`${gradId}-mare-a`} cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="rgba(148,128,86,0.2)" />
        <stop offset="100%" stopColor="rgba(148,128,86,0)" />
      </radialGradient>
      <radialGradient id={`${gradId}-mare-b`} cx="50%" cy="50%" r="50%">
        <stop offset="0%" stopColor="rgba(138,120,82,0.17)" />
        <stop offset="100%" stopColor="rgba(138,120,82,0)" />
      </radialGradient>
    </defs>
    <g clipPath={`url(#${clipId})`}>
      <circle cx="40" cy="40" r="14.5" fill={`url(#${gradId})`} />
      {/* Whisper-soft feathered lunar maria (no blotchy hard circles) */}
      <ellipse cx="34.4" cy="35.6" rx="7.2" ry="5.6" fill={`url(#${gradId}-mare-a)`} />
      <ellipse cx="46.2" cy="43.2" rx="6.8" ry="7.4" fill={`url(#${gradId}-mare-b)`} />
      <circle cx="43.4" cy="32.4" r="4.6" fill={`url(#${gradId}-mare-a)`} opacity="0.65" />
      <circle cx="35.6" cy="47.2" r="4.2" fill={`url(#${gradId}-mare-b)`} opacity="0.58" />
    </g>
  </svg>
);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [theme, setThemeState] = useState<ThemeMode>(readInitialTheme);
  const [celestialMode, setCelestialMode] = useState<CelestialMode | null>(null);

  const sunGradId = `bj-sun-grad-${useId().replace(/:/g, '')}`;
  const moonClipId = `bj-moon-clip-${useId().replace(/:/g, '')}`;
  const moonGradId = `bj-moon-grad-${useId().replace(/:/g, '')}`;

  const targetThemeRef = useRef<ThemeMode>(theme);
  const seqRef = useRef(0);
  const inFlightRef = useRef(false);
  const activeVtRef = useRef<ViewTransitionLike | null>(null);
  const animationsRef = useRef<Animation[]>([]);
  const fallbackTimerRef = useRef<number | null>(null);
  const fallbackRafRef = useRef<number | null>(null);

  const skyElRef = useRef<HTMLDivElement | null>(null);
  const auraElRef = useRef<HTMLDivElement | null>(null);
  const orbElRef = useRef<HTMLDivElement | null>(null);

  const clearAnimations = useCallback(() => {
    for (const anim of animationsRef.current) {
      try {
        anim.cancel();
      } catch {
        // Ignore already-finished animation cancellation errors
      }
    }
    animationsRef.current = [];
  }, []);

  const clearTimers = useCallback(() => {
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
    if (fallbackRafRef.current !== null) {
      window.cancelAnimationFrame(fallbackRafRef.current);
      fallbackRafRef.current = null;
    }
  }, []);

  const clearRootAttributes = useCallback(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    delete root.dataset.celestialMode;
    root.classList.remove('bj-celestial-fallback');
  }, []);

  const cancelActiveTransition = useCallback(() => {
    clearTimers();
    clearAnimations();
    inFlightRef.current = false;
    if (activeVtRef.current) {
      try {
        activeVtRef.current.skipTransition();
      } catch {
        // Ignore already-skipped view transitions
      }
      activeVtRef.current = null;
    }
    clearRootAttributes();
  }, [clearTimers, clearAnimations, clearRootAttributes]);

  useEffect(() => {
    applyThemeToDocument(theme);
    if (!inFlightRef.current) {
      persistTheme(theme);
    }
  }, [theme]);

  useEffect(() => {
    return () => {
      cancelActiveTransition();
    };
  }, [cancelActiveTransition]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const next: ThemeMode = event.newValue === 'dark' ? 'dark' : 'light';
      cancelActiveTransition();
      targetThemeRef.current = next;
      setCelestialMode(null);
      applyThemeToDocument(next);
      setThemeState(next);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [cancelActiveTransition]);

  const startFallbackTransition = useCallback(
    (
      next: ThemeMode,
      mode: CelestialMode,
      startPoint: ArcPoint,
      togglePoint: ArcPoint,
      w: number,
      h: number,
      id: number
    ) => {
      const root = document.documentElement;
      const auraSize = Math.max(w, h) * 0.26;

      root.classList.add('bj-celestial-fallback');
      root.dataset.celestialMode = mode;
      setCelestialMode(mode);

      fallbackRafRef.current = window.requestAnimationFrame(() => {
        fallbackRafRef.current = null;
        if (seqRef.current !== id) return;

        const { skyFrames, orbFrames, auraFrames } = buildSynchronizedKeyframes(
          mode,
          startPoint,
          togglePoint,
          w,
          auraSize
        );

        const durationMs = getModeDurationMs(mode);
        const timing: KeyframeAnimationOptions = {
          duration: durationMs,
          easing: 'linear',
          fill: 'forwards',
        };

        const anims: Animation[] = [];
        if (skyElRef.current) anims.push(skyElRef.current.animate(skyFrames, timing));
        if (auraElRef.current) anims.push(auraElRef.current.animate(auraFrames, timing));
        if (orbElRef.current) anims.push(orbElRef.current.animate(orbFrames, timing));
        animationsRef.current = anims;

        // Commit destination theme on the next animation frame after the transition class
        // and orb animation are live, so starting surfaces NEVER snap instantly on click.
        fallbackRafRef.current = window.requestAnimationFrame(() => {
          fallbackRafRef.current = null;
          if (seqRef.current !== id) return;
          applyThemeToDocument(next);
          setThemeState(next);
        });
      });

      fallbackTimerRef.current = window.setTimeout(() => {
        fallbackTimerRef.current = null;
        if (seqRef.current !== id) return;
        inFlightRef.current = false;
        persistTheme(next);
        clearAnimations();
        clearRootAttributes();
        setCelestialMode(null);
      }, getModeDurationMs(mode) + 60);
    },
    [clearAnimations, clearRootAttributes]
  );

  const commitTheme = useCallback(
    (next: ThemeMode, explicitOrigin?: ThemeTransitionOrigin) => {
      if (next === targetThemeRef.current) return;

      const previousTheme = targetThemeRef.current;
      targetThemeRef.current = next;

      cancelActiveTransition();
      seqRef.current += 1;
      const id = seqRef.current;

      if (prefersReducedMotion()) {
        inFlightRef.current = false;
        setCelestialMode(null);
        applyThemeToDocument(next);
        persistTheme(next);
        setThemeState(next);
        return;
      }

      const w = getViewportWidth();
      const h = getViewportHeight();
      const togglePoint = resolveToggleCenter(explicitOrigin, w, h);
      const startPoint = resolveRightEdgeStart(w, h, togglePoint);
      const auraSize = Math.max(w, h) * 0.28;
      const mode: CelestialMode = next === 'dark' ? 'sunset' : 'sunrise';

      inFlightRef.current = true;

      const docWithVt = document as Document & {
        startViewTransition?: (callback: () => void) => ViewTransitionLike;
      };

      if (typeof docWithVt.startViewTransition === 'function') {
        const root = document.documentElement;
        applyThemeToDocument(previousTheme);
        root.dataset.celestialMode = mode;

        let vt: ViewTransitionLike;
        try {
          vt = docWithVt.startViewTransition(() => {
            applyThemeToDocument(next);
            flushSync(() => {
              setThemeState(next);
              setCelestialMode(mode);
            });
          });
        } catch {
          startFallbackTransition(next, mode, startPoint, togglePoint, w, h, id);
          return;
        }

        activeVtRef.current = vt;

        vt.ready
          .then(() => {
            if (seqRef.current !== id) return;
            const { rootFrames, skyFrames, orbFrames, auraFrames } =
              buildSynchronizedKeyframes(mode, startPoint, togglePoint, w, auraSize);

            const timing: KeyframeAnimationOptions = {
              duration: getModeDurationMs(mode),
              easing: 'linear',
              fill: 'forwards',
            };

            const anims: Animation[] = [];
            try {
              anims.push(
                root.animate(rootFrames, {
                  ...timing,
                  pseudoElement: '::view-transition-new(root)',
                })
              );
              anims.push(
                root.animate(skyFrames, {
                  ...timing,
                  pseudoElement: '::view-transition-group(bj-sky-stage)',
                })
              );
              anims.push(
                root.animate(auraFrames, {
                  ...timing,
                  pseudoElement: '::view-transition-group(bj-celestial-aura)',
                })
              );
              anims.push(
                root.animate(orbFrames, {
                  ...timing,
                  pseudoElement: '::view-transition-group(bj-celestial-orb)',
                })
              );
            } catch {
              inFlightRef.current = false;
              persistTheme(next);
              clearRootAttributes();
              setCelestialMode(null);
              return;
            }
            animationsRef.current = anims;
          })
          .catch(() => {
            if (seqRef.current !== id) return;
            inFlightRef.current = false;
            persistTheme(next);
            clearRootAttributes();
            setCelestialMode(null);
          });

        vt.finished.finally(() => {
          if (seqRef.current !== id) return;
          activeVtRef.current = null;
          inFlightRef.current = false;
          persistTheme(next);
          clearAnimations();
          clearRootAttributes();
          setCelestialMode(null);
        });
        return;
      }

      startFallbackTransition(next, mode, startPoint, togglePoint, w, h, id);
    },
    [cancelActiveTransition, clearAnimations, clearRootAttributes, startFallbackTransition]
  );

  const setTheme = useCallback(
    (next: ThemeMode, origin?: ThemeTransitionOrigin) => {
      commitTheme(next, origin);
    },
    [commitTheme]
  );

  const toggleTheme = useCallback(
    (origin?: ThemeTransitionOrigin) => {
      const next: ThemeMode = targetThemeRef.current === 'dark' ? 'light' : 'dark';
      commitTheme(next, origin);
    },
    [commitTheme]
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      isDark: theme === 'dark',
      isTransitioning: celestialMode !== null,
      setTheme,
      toggleTheme,
    }),
    [theme, celestialMode, setTheme, toggleTheme]
  );

  return (
    <ThemeContext.Provider value={value}>
      {children}

      {celestialMode && (
        <div
          aria-hidden="true"
          className={`bj-celestial-layer bj-celestial-layer--${celestialMode}`}
        >
          {/* Subtle Stage 2 intermediate atmospheric sky tint (Evening / Dawn) */}
          <div ref={skyElRef} className="bj-sky-stage" />

          {/* Compact low-opacity halo aura tightly following the moving orb */}
          <div ref={auraElRef} className="bj-celestial-aura" />

          {/* Single distinct celestial body: Full Moon (Light -> Dark) or golden Sun (Dark -> Light) */}
          <div ref={orbElRef} className="bj-celestial-orb">
            <div className="bj-orb-halo" />
            {celestialMode === 'sunset' ? (
              <FullMoonArtwork clipId={moonClipId} gradId={moonGradId} />
            ) : (
              <GoldenSunArtwork gradId={sunGradId} />
            )}
          </div>
        </div>
      )}
    </ThemeContext.Provider>
  );
};

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return ctx;
}
