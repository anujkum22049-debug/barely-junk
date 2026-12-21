import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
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

const WAVE_DURATION_MS = 920;
const WAVE_SAMPLES = 28;
const KEYFRAME_COUNT = 30;

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition?: () => void;
}

interface WaterWaveState {
  id: number;
  x: number;
  y: number;
  oxNorm: number;
  direction: 'to-dark' | 'to-light';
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
    // Ignore storage errors (private mode / quota exceeded)
  }
}

function easeWaterFlow(p: number): number {
  return p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
}

/** Computes undulating horizontal water crest points (in viewport % coordinates) */
function computeWavePoints(
  p: number,
  oxNorm: number,
  samples = WAVE_SAMPLES
): Array<[number, number]> {
  const e = easeWaterFlow(p);
  const yBase = -8 + 122 * e;
  const envelope = Math.sin(Math.PI * p);
  const bulgeEnv = Math.sin(Math.PI * Math.min(1, e * 1.15));

  const points: Array<[number, number]> = [];
  for (let i = 0; i <= samples; i += 1) {
    const u = i / samples;
    // Droplet lead dip directly below the clicked Sun/Moon toggle
    const bulge = Math.exp(-Math.pow((u - oxNorm) / 0.28, 2)) * 9.5 * bulgeEnv;
    const wave1 = Math.sin(u * Math.PI * 3.1 + p * Math.PI * 3.6) * 3.9 * envelope;
    const wave2 =
      Math.sin(u * Math.PI * 5.8 - p * Math.PI * 2.8 + 1.15) * 1.9 * envelope;
    const yPct = yBase + bulge + wave1 + wave2;
    points.push([u * 100, yPct]);
  }
  return points;
}

function buildWaterClipPath(points: Array<[number, number]>): string {
  const tail = points
    .slice()
    .reverse()
    .map(([x, y]) => `${x.toFixed(2)}% ${y.toFixed(2)}%`)
    .join(', ');
  return `polygon(0% 0%, 100% 0%, ${tail})`;
}

function buildWaterCrestPath(points: Array<[number, number]>): string {
  if (points.length === 0) return '';
  let d = `M ${points[0][0].toFixed(2)} ${points[0][1].toFixed(2)}`;
  for (let i = 1; i < points.length; i += 1) {
    const [x, y] = points[i];
    d += ` L ${x.toFixed(2)} ${y.toFixed(2)}`;
  }
  return d;
}

function buildWaterTrailPath(
  points: Array<[number, number]>,
  trailDepth = 10
): string {
  if (points.length === 0) return '';
  let d = `M ${points[0][0].toFixed(2)} ${points[0][1].toFixed(2)}`;
  for (let i = 1; i < points.length; i += 1) {
    d += ` L ${points[i][0].toFixed(2)} ${points[i][1].toFixed(2)}`;
  }
  for (let i = points.length - 1; i >= 0; i -= 1) {
    d += ` L ${points[i][0].toFixed(2)} ${(points[i][1] - trailDepth).toFixed(2)}`;
  }
  d += ' Z';
  return d;
}

function buildWaterKeyframes(oxNorm: number): Keyframe[] {
  const keyframes: Keyframe[] = [];
  for (let step = 0; step <= KEYFRAME_COUNT; step += 1) {
    const p = step / KEYFRAME_COUNT;
    const pts = computeWavePoints(p, oxNorm);
    keyframes.push({
      clipPath: buildWaterClipPath(pts),
    });
  }
  return keyframes;
}

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [theme, setThemeState] = useState<ThemeMode>(readInitialTheme);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [waterWave, setWaterWave] = useState<WaterWaveState | null>(null);

  const themeRef = useRef<ThemeMode>(theme);
  const activeTransitionRef = useRef<ViewTransitionLike | null>(null);
  const clipAnimationRef = useRef<Animation | null>(null);
  const fallbackTimerRef = useRef<number | null>(null);
  const waveCleanupTimerRef = useRef<number | null>(null);
  const waveRafRef = useRef<number | null>(null);
  const waveIdRef = useRef(0);

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const crestGlowPathRef = useRef<SVGPathElement | null>(null);
  const crestLipPathRef = useRef<SVGPathElement | null>(null);
  const trailPathRef = useRef<SVGPathElement | null>(null);

  const stopWaterOverlayRaf = useCallback(() => {
    if (waveRafRef.current !== null) {
      window.cancelAnimationFrame(waveRafRef.current);
      waveRafRef.current = null;
    }
    if (waveCleanupTimerRef.current !== null) {
      window.clearTimeout(waveCleanupTimerRef.current);
      waveCleanupTimerRef.current = null;
    }
    const overlay = overlayRef.current;
    if (overlay && typeof overlay.hidePopover === 'function') {
      try {
        overlay.hidePopover();
      } catch {
        // Ignore if not currently open
      }
    }
  }, []);

  useEffect(() => {
    themeRef.current = theme;
    applyThemeToDocument(theme);
    persistTheme(theme);
  }, [theme]);

  useEffect(() => {
    return () => {
      if (fallbackTimerRef.current !== null) {
        window.clearTimeout(fallbackTimerRef.current);
      }
      clipAnimationRef.current?.cancel();
      activeTransitionRef.current?.skipTransition?.();
      stopWaterOverlayRaf();
    };
  }, [stopWaterOverlayRaf]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const next: ThemeMode = event.newValue === 'dark' ? 'dark' : 'light';
      setThemeState(next);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // Drive the top-layer glistening SVG water crest & sheen in locked sync with the View Transition wave
  const startWaterCrestOverlay = useCallback(
    (wave: WaterWaveState, startTimeMs: number) => {
      const overlay = overlayRef.current;
      if (overlay && typeof overlay.showPopover === 'function') {
        try {
          overlay.hidePopover?.();
          overlay.showPopover();
        } catch {
          // Graceful fallback to fixed positioning if popover is unsupported
        }
      }

      const tick = (nowMs: number) => {
        const elapsed = Math.max(0, nowMs - startTimeMs);
        const p = Math.min(1, elapsed / WAVE_DURATION_MS);
        const pts = computeWavePoints(p, wave.oxNorm);

        const crestD = buildWaterCrestPath(pts);
        const trailD = buildWaterTrailPath(pts, 11);

        crestGlowPathRef.current?.setAttribute('d', crestD);
        crestLipPathRef.current?.setAttribute('d', crestD);
        trailPathRef.current?.setAttribute('d', trailD);

        const fadeAlpha =
          p < 0.08
            ? p / 0.08
            : p > 0.86
              ? Math.max(0, (1 - p) / 0.14)
              : 1;
        const opacityStr = fadeAlpha.toFixed(3);
        crestGlowPathRef.current?.setAttribute('opacity', opacityStr);
        crestLipPathRef.current?.setAttribute('opacity', opacityStr);
        trailPathRef.current?.setAttribute('opacity', (fadeAlpha * 0.85).toFixed(3));

        if (p < 1) {
          waveRafRef.current = window.requestAnimationFrame(tick);
        } else {
          waveRafRef.current = null;
        }
      };

      waveRafRef.current = window.requestAnimationFrame(tick);

      waveCleanupTimerRef.current = window.setTimeout(() => {
        if (waveIdRef.current === wave.id) {
          stopWaterOverlayRaf();
          setWaterWave(null);
        }
      }, WAVE_DURATION_MS + 180);
    },
    [stopWaterOverlayRaf]
  );

  const launchWaterWave = useCallback(
    (
      direction: 'to-dark' | 'to-light',
      origin?: ThemeTransitionOrigin
    ): WaterWaveState => {
      stopWaterOverlayRaf();
      const x = origin?.x ?? window.innerWidth / 2;
      const y = origin?.y ?? 28;
      const oxNorm = Math.max(0.06, Math.min(0.94, x / Math.max(1, window.innerWidth)));
      waveIdRef.current += 1;

      const wave: WaterWaveState = {
        id: waveIdRef.current,
        x,
        y,
        oxNorm,
        direction,
      };
      return wave;
    },
    [stopWaterOverlayRaf]
  );

  const commitThemeWithAnimation = useCallback(
    (next: ThemeMode, origin?: ThemeTransitionOrigin) => {
      if (next === themeRef.current) return;

      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      const doc = typeof document !== 'undefined' ? document : null;

      if (!doc || prefersReducedMotion) {
        applyThemeToDocument(next);
        persistTheme(next);
        themeRef.current = next;
        setThemeState(next);
        return;
      }

      const direction: 'to-dark' | 'to-light' =
        next === 'dark' ? 'to-dark' : 'to-light';
      const root = doc.documentElement;
      const startViewTransition = (
        doc as unknown as {
          startViewTransition?: (cb: () => void) => ViewTransitionLike;
        }
      ).startViewTransition;

      if (typeof startViewTransition === 'function') {
        clipAnimationRef.current?.cancel();
        clipAnimationRef.current = null;
        if (activeTransitionRef.current) {
          activeTransitionRef.current.skipTransition?.();
          activeTransitionRef.current = null;
        }

        const wave = launchWaterWave(direction, origin);
        root.setAttribute('data-theme-transitioning', 'true');
        setIsTransitioning(true);

        let transition: ViewTransitionLike;
        try {
          transition = startViewTransition.call(doc, () => {
            applyThemeToDocument(next);
            persistTheme(next);
            themeRef.current = next;
            flushSync(() => {
              setThemeState(next);
              setWaterWave(wave);
            });
          });
        } catch {
          root.removeAttribute('data-theme-transitioning');
          setIsTransitioning(false);
          setWaterWave(null);
          applyThemeToDocument(next);
          persistTheme(next);
          themeRef.current = next;
          setThemeState(next);
          return;
        }

        activeTransitionRef.current = transition;

        transition.ready
          .then(() => {
            if (activeTransitionRef.current !== transition) return;
            const startTimeMs = performance.now();
            const keyframes = buildWaterKeyframes(wave.oxNorm);

            clipAnimationRef.current = root.animate(keyframes, {
              duration: WAVE_DURATION_MS,
              easing: 'linear',
              fill: 'forwards',
              pseudoElement: '::view-transition-new(root)',
            });

            // Re-open the transparent popover AFTER ::view-transition is promoted so crest shines on top
            startWaterCrestOverlay(wave, startTimeMs);
          })
          .catch(() => {
            // Transition was aborted by a rapid subsequent click
          });

        transition.finished
          .catch(() => {
            // Ignore aborted transition rejection
          })
          .finally(() => {
            if (activeTransitionRef.current === transition) {
              activeTransitionRef.current = null;
              clipAnimationRef.current = null;
              root.removeAttribute('data-theme-transitioning');
              setIsTransitioning(false);
            }
          });
        return;
      }

      // Smooth fallback cross-fade + live water wave overlay
      if (fallbackTimerRef.current !== null) {
        window.clearTimeout(fallbackTimerRef.current);
      }
      const wave = launchWaterWave(direction, origin);
      root.classList.add('theme-fallback-transition');
      setIsTransitioning(true);
      flushSync(() => {
        applyThemeToDocument(next);
        persistTheme(next);
        themeRef.current = next;
        setThemeState(next);
        setWaterWave(wave);
      });
      startWaterCrestOverlay(wave, performance.now());

      fallbackTimerRef.current = window.setTimeout(() => {
        root.classList.remove('theme-fallback-transition');
        setIsTransitioning(false);
        fallbackTimerRef.current = null;
      }, 520);
    },
    [launchWaterWave, startWaterCrestOverlay]
  );

  const setTheme = useCallback(
    (next: ThemeMode, origin?: ThemeTransitionOrigin) => {
      commitThemeWithAnimation(next, origin);
    },
    [commitThemeWithAnimation]
  );

  const toggleTheme = useCallback(
    (origin?: ThemeTransitionOrigin) => {
      const next: ThemeMode = themeRef.current === 'dark' ? 'light' : 'dark';
      commitThemeWithAnimation(next, origin);
    },
    [commitThemeWithAnimation]
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      isDark: theme === 'dark',
      isTransitioning,
      setTheme,
      toggleTheme,
    }),
    [theme, isTransitioning, setTheme, toggleTheme]
  );

  const isToDark = waterWave?.direction === 'to-dark';
  const trailGradientId = isToDark
    ? 'bj-water-trail-dark'
    : 'bj-water-trail-light';

  return (
    <ThemeContext.Provider value={value}>
      {children}

      {waterWave && (
        <div
          key={waterWave.id}
          ref={overlayRef}
          popover="manual"
          aria-hidden="true"
          className="bj-water-overlay"
        >
          {/* Three staggered glossy droplet ripple rings radiating from the toggle button */}
          {[0, 110, 220].map((delayMs, idx) => (
            <span
              key={idx}
              style={{
                left: `${waterWave.x}px`,
                top: `${waterWave.y}px`,
                animationDelay: `${delayMs}ms`,
                border: isToDark
                  ? `${idx === 0 ? 2 : 1.25}px solid rgba(143, 224, 159, ${0.72 - idx * 0.16})`
                  : `${idx === 0 ? 2 : 1.25}px solid rgba(255, 255, 255, ${0.85 - idx * 0.18})`,
                boxShadow: isToDark
                  ? '0 0 12px rgba(46, 139, 87, 0.35), inset 0 0 8px rgba(143, 224, 159, 0.18)'
                  : '0 0 14px rgba(109, 209, 132, 0.35), inset 0 0 8px rgba(255, 255, 255, 0.3)',
              }}
              className="bj-water-ripple-ring"
            />
          ))}

          {/* Undulating translucent liquid water wave sheen + glistening meniscus highlight */}
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="w-full h-full block"
          >
            <defs>
              <linearGradient
                id="bj-water-trail-dark"
                x1="0%"
                y1="100%"
                x2="0%"
                y2="0%"
              >
                <stop offset="0%" stopColor="rgba(109, 209, 132, 0.32)" />
                <stop offset="38%" stopColor="rgba(46, 139, 87, 0.16)" />
                <stop offset="100%" stopColor="rgba(27, 30, 33, 0)" />
              </linearGradient>
              <linearGradient
                id="bj-water-trail-light"
                x1="0%"
                y1="100%"
                x2="0%"
                y2="0%"
              >
                <stop offset="0%" stopColor="rgba(255, 255, 255, 0.56)" />
                <stop offset="40%" stopColor="rgba(166, 232, 182, 0.24)" />
                <stop offset="100%" stopColor="rgba(245, 248, 239, 0)" />
              </linearGradient>
            </defs>

            <path
              ref={trailPathRef}
              fill={`url(#${trailGradientId})`}
              opacity="0"
            />
            <path
              ref={crestGlowPathRef}
              fill="none"
              stroke={
                isToDark
                  ? 'rgba(46, 139, 87, 0.58)'
                  : 'rgba(109, 209, 132, 0.52)'
              }
              strokeWidth="6"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              opacity="0"
            />
            <path
              ref={crestLipPathRef}
              fill="none"
              stroke={
                isToDark
                  ? 'rgba(182, 242, 198, 0.88)'
                  : 'rgba(255, 255, 255, 0.94)'
              }
              strokeWidth="1.75"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
              opacity="0"
            />
          </svg>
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
