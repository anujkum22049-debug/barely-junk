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

// Tuned for a natural, unhurried yet responsive liquid tide
const WAVE_DURATION_MS = 1180;
const WAVE_SAMPLES = 20;
const KEYFRAME_COUNT = 18;
const CREST_BAND_HEIGHT_PX = 160;
const CREST_BAND_HALF_PX = CREST_BAND_HEIGHT_PX / 2;
const WAVE_AMPLITUDE_PX = 20;
const WAVE_OFFSCREEN_PAD_PX = 96;
const WAVE_HORIZONTAL_TRAVEL = 0.55;
const SVG_VIEWBOX_W = 1000;
const SVG_PERIOD_W = 500; // 1 full wavelength spans 100vw inside a 200%-wide SVG

interface ViewTransitionLike {
  ready: Promise<void>;
  finished: Promise<void>;
  skipTransition?: () => void;
}

interface WaterWaveState {
  id: number;
  x: number;
  y: number;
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

function buildSineWaveLinePath(
  amplitude: number,
  phaseRad: number,
  yOffset = 0,
  steps = 48
): string {
  const parts: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const x = (i / steps) * SVG_VIEWBOX_W;
    const y =
      CREST_BAND_HALF_PX +
      yOffset +
      amplitude * Math.sin((2 * Math.PI * x) / SVG_PERIOD_W + phaseRad);
    parts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  return parts.join(' ');
}

function buildSineWaveAreaPath(
  amplitude: number,
  phaseRad: number,
  yOffset: number,
  fillEdge: 'top' | 'bottom'
): string {
  const line = buildSineWaveLinePath(amplitude, phaseRad, yOffset);
  const edgeY = fillEdge === 'top' ? 0 : CREST_BAND_HEIGHT_PX;
  return `${line} L${SVG_VIEWBOX_W} ${edgeY} L0 ${edgeY} Z`;
}

// Precomputed once at module load for zero runtime cost and pixel-locked sync with clip-path
const MAIN_CREST_LINE = buildSineWaveLinePath(WAVE_AMPLITUDE_PX, 0, 0);
const DARK_BACK_SWELL_AREA = buildSineWaveAreaPath(WAVE_AMPLITUDE_PX + 5, 1.15, -14, 'top');
const DARK_MID_BODY_AREA = buildSineWaveAreaPath(WAVE_AMPLITUDE_PX, 0, -2, 'top');
const DARK_CAUSTIC_LINE = buildSineWaveLinePath(WAVE_AMPLITUDE_PX * 0.85, 0.45, -12);
const LIGHT_BACK_SWELL_AREA = buildSineWaveAreaPath(WAVE_AMPLITUDE_PX + 5, 1.15, 14, 'bottom');
const LIGHT_MID_BODY_AREA = buildSineWaveAreaPath(WAVE_AMPLITUDE_PX, 0, 2, 'bottom');
const LIGHT_CAUSTIC_LINE = buildSineWaveLinePath(WAVE_AMPLITUDE_PX * 0.85, 0.45, 12);

// Small specular droplets riding organically along the wave peaks (pure SVG, zero extra timers)
const WATER_DROPLETS = [
  { x: 96, rx: 1.0, ry: 2.3, dy: -6, o: 0.72 },
  { x: 245, rx: 0.75, ry: 1.6, dy: 5, o: 0.58 },
  { x: 372, rx: 1.15, ry: 2.7, dy: -8, o: 0.66 },
  { x: 596, rx: 0.95, ry: 2.1, dy: -5, o: 0.68 },
  { x: 745, rx: 0.8, ry: 1.7, dy: 6, o: 0.55 },
  { x: 872, rx: 1.1, ry: 2.5, dy: -7, o: 0.7 },
].map((drop) => ({
  ...drop,
  y:
    CREST_BAND_HALF_PX +
    WAVE_AMPLITUDE_PX * Math.sin((2 * Math.PI * drop.x) / SVG_PERIOD_W) +
    drop.dy,
}));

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

/** Smooth fluid tide easing with calm entry, generous mid-screen glide, and soft settle */
function easeFluidTide(p: number): number {
  return 0.5 - 0.5 * Math.cos(Math.PI * p);
}

function computeWaveBaseYPx(
  p: number,
  direction: 'to-dark' | 'to-light',
  viewportHeight: number
): number {
  const e = easeFluidTide(p);
  const startY =
    direction === 'to-dark'
      ? -WAVE_OFFSCREEN_PAD_PX
      : viewportHeight + WAVE_OFFSCREEN_PAD_PX;
  const endY =
    direction === 'to-dark'
      ? viewportHeight + WAVE_OFFSCREEN_PAD_PX
      : -WAVE_OFFSCREEN_PAD_PX;
  return startY + (endY - startY) * e;
}

function computeHorizontalShift(
  p: number,
  direction: 'to-dark' | 'to-light'
): number {
  // Forward drift on dark pour (top->bottom), natural rollback on light retreat (bottom->top)
  return direction === 'to-dark'
    ? p * WAVE_HORIZONTAL_TRAVEL
    : (1 - p) * WAVE_HORIZONTAL_TRAVEL;
}

function buildDirectionalWaveKeyframes(
  direction: 'to-dark' | 'to-light',
  viewportHeight: number
): Keyframe[] {
  const keyframes: Keyframe[] = [];
  for (let step = 0; step <= KEYFRAME_COUNT; step += 1) {
    const p = step / KEYFRAME_COUNT;
    const yBasePx = computeWaveBaseYPx(p, direction, viewportHeight);
    const shift = computeHorizontalShift(p, direction);
    const pts: string[] = [];

    for (let i = WAVE_SAMPLES; i >= 0; i -= 1) {
      const u = i / WAVE_SAMPLES;
      // Sub-pixel locked to the SVG MAIN_CREST_LINE shifted by -(shift * 50)%
      const yPx = yBasePx + WAVE_AMPLITUDE_PX * Math.sin(2 * Math.PI * (u + shift));
      pts.push(`${(u * 100).toFixed(2)}% ${yPx.toFixed(1)}px`);
    }

    const clipPath =
      direction === 'to-dark'
        ? `polygon(0% 0%, 100% 0%, ${pts.join(', ')})`
        : `polygon(0% 100%, 100% 100%, ${pts.join(', ')})`;

    keyframes.push({ clipPath });
  }
  return keyframes;
}

function buildCrestVerticalKeyframes(
  direction: 'to-dark' | 'to-light',
  viewportHeight: number
): Keyframe[] {
  const keyframes: Keyframe[] = [];
  for (let step = 0; step <= KEYFRAME_COUNT; step += 1) {
    const p = step / KEYFRAME_COUNT;
    const yBasePx = computeWaveBaseYPx(p, direction, viewportHeight);
    const yTopPx = yBasePx - CREST_BAND_HALF_PX;
    const opacity =
      p < 0.05
        ? p / 0.05
        : p > 0.92
          ? Math.max(0, (1 - p) / 0.08)
          : 1;
    keyframes.push({
      transform: `translate3d(0, ${yTopPx.toFixed(1)}px, 0)`,
      opacity: Number(opacity.toFixed(3)),
    });
  }
  return keyframes;
}

function buildCrestHorizontalKeyframes(
  direction: 'to-dark' | 'to-light'
): Keyframe[] {
  const startShift = computeHorizontalShift(0, direction);
  const endShift = computeHorizontalShift(1, direction);
  return [
    { transform: `translate3d(${-(startShift * 50).toFixed(2)}%, 0, 0)` },
    { transform: `translate3d(${-(endShift * 50).toFixed(2)}%, 0, 0)` },
  ];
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
  const crestYAnimationRef = useRef<Animation | null>(null);
  const crestXAnimationRef = useRef<Animation | null>(null);
  const fallbackTimerRef = useRef<number | null>(null);
  const waveCleanupTimerRef = useRef<number | null>(null);
  const waveIdRef = useRef(0);

  const overlayRef = useRef<HTMLDivElement | null>(null);
  const crestTrackRef = useRef<HTMLDivElement | null>(null);
  const crestSvgRef = useRef<SVGSVGElement | null>(null);

  const cleanupWaveOverlay = useCallback(() => {
    crestYAnimationRef.current?.cancel();
    crestYAnimationRef.current = null;
    crestXAnimationRef.current?.cancel();
    crestXAnimationRef.current = null;
    if (waveCleanupTimerRef.current !== null) {
      window.clearTimeout(waveCleanupTimerRef.current);
      waveCleanupTimerRef.current = null;
    }
    const overlay = overlayRef.current;
    if (overlay && typeof overlay.hidePopover === 'function') {
      try {
        overlay.hidePopover();
      } catch {
        // Ignore if already hidden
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
      cleanupWaveOverlay();
    };
  }, [cleanupWaveOverlay]);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const next: ThemeMode = event.newValue === 'dark' ? 'dark' : 'light';
      setThemeState(next);
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const animateCrestTrack = useCallback(
    (wave: WaterWaveState, viewportHeight: number) => {
      const overlay = overlayRef.current;
      if (overlay && typeof overlay.showPopover === 'function') {
        try {
          overlay.hidePopover?.();
          overlay.showPopover();
        } catch {
          // Graceful fallback to fixed positioning
        }
      }

      const track = crestTrackRef.current;
      if (track && typeof track.animate === 'function') {
        crestYAnimationRef.current = track.animate(
          buildCrestVerticalKeyframes(wave.direction, viewportHeight),
          {
            duration: WAVE_DURATION_MS,
            easing: 'linear',
            fill: 'forwards',
          }
        );
      }

      const svg = crestSvgRef.current;
      if (svg && typeof svg.animate === 'function') {
        crestXAnimationRef.current = svg.animate(
          buildCrestHorizontalKeyframes(wave.direction),
          {
            duration: WAVE_DURATION_MS,
            easing: 'linear',
            fill: 'forwards',
          }
        );
      }

      waveCleanupTimerRef.current = window.setTimeout(() => {
        if (waveIdRef.current === wave.id) {
          cleanupWaveOverlay();
          setWaterWave(null);
        }
      }, WAVE_DURATION_MS + 120);
    },
    [cleanupWaveOverlay]
  );

  const createWaveState = useCallback(
    (
      direction: 'to-dark' | 'to-light',
      origin?: ThemeTransitionOrigin
    ): WaterWaveState => {
      cleanupWaveOverlay();
      waveIdRef.current += 1;
      return {
        id: waveIdRef.current,
        x: origin?.x ?? window.innerWidth / 2,
        y: origin?.y ?? 28,
        direction,
      };
    },
    [cleanupWaveOverlay]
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
      const viewportHeight = window.innerHeight || 800;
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

        const wave = createWaveState(direction, origin);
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
            clipAnimationRef.current = root.animate(
              buildDirectionalWaveKeyframes(direction, viewportHeight),
              {
                duration: WAVE_DURATION_MS,
                easing: 'linear',
                fill: 'forwards',
                pseudoElement: '::view-transition-new(root)',
              }
            );
            // Sub-pixel locked multi-layer SVG water crest rides on the compositor top layer
            animateCrestTrack(wave, viewportHeight);
          })
          .catch(() => {
            // Aborted by a subsequent rapid toggle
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

      // Smooth fallback cross-fade + GPU directional water wave crest
      if (fallbackTimerRef.current !== null) {
        window.clearTimeout(fallbackTimerRef.current);
      }
      const wave = createWaveState(direction, origin);
      root.classList.add('theme-fallback-transition');
      setIsTransitioning(true);
      flushSync(() => {
        applyThemeToDocument(next);
        persistTheme(next);
        themeRef.current = next;
        setThemeState(next);
        setWaterWave(wave);
      });
      animateCrestTrack(wave, viewportHeight);

      fallbackTimerRef.current = window.setTimeout(() => {
        root.classList.remove('theme-fallback-transition');
        setIsTransitioning(false);
        fallbackTimerRef.current = null;
      }, 700);
    },
    [animateCrestTrack, createWaveState]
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
          {/* Two lightweight GPU-only concentric droplet ripples from the toggle point */}
          {[0, 120].map((delayMs, idx) => (
            <span
              key={idx}
              style={{
                left: `${waterWave.x}px`,
                top: `${waterWave.y}px`,
                animationDelay: `${delayMs}ms`,
                border: isToDark
                  ? `${idx === 0 ? 1.75 : 1.1}px solid rgba(154, 232, 174, ${0.72 - idx * 0.22})`
                  : `${idx === 0 ? 1.75 : 1.1}px solid rgba(255, 255, 255, ${0.86 - idx * 0.24})`,
              }}
              className="bj-water-ripple-ring"
            />
          ))}

          {/* Multi-layered translucent liquid wave crest locked pixel-for-pixel to the reveal boundary */}
          <div ref={crestTrackRef} style={{ opacity: 0 }} className="bj-water-crest-track">
            <svg
              ref={crestSvgRef}
              viewBox={`0 0 ${SVG_VIEWBOX_W} ${CREST_BAND_HEIGHT_PX}`}
              preserveAspectRatio="none"
              className="bj-water-crest-svg"
            >
              <defs>
                <linearGradient id="bj-dark-back-swell" x1="0%" y1="100%" x2="0%" y2="0%">
                  <stop offset="0%" stopColor="rgba(46, 139, 87, 0.26)" />
                  <stop offset="60%" stopColor="rgba(27, 42, 34, 0.12)" />
                  <stop offset="100%" stopColor="rgba(27, 30, 33, 0)" />
                </linearGradient>
                <linearGradient id="bj-dark-mid-body" x1="0%" y1="100%" x2="0%" y2="0%">
                  <stop offset="0%" stopColor="rgba(122, 224, 149, 0.36)" />
                  <stop offset="32%" stopColor="rgba(46, 139, 87, 0.2)" />
                  <stop offset="100%" stopColor="rgba(27, 30, 33, 0)" />
                </linearGradient>
                <linearGradient id="bj-light-back-swell" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="rgba(166, 232, 182, 0.28)" />
                  <stop offset="60%" stopColor="rgba(245, 248, 239, 0.16)" />
                  <stop offset="100%" stopColor="rgba(245, 248, 239, 0)" />
                </linearGradient>
                <linearGradient id="bj-light-mid-body" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="rgba(255, 255, 255, 0.62)" />
                  <stop offset="36%" stopColor="rgba(190, 238, 198, 0.24)" />
                  <stop offset="100%" stopColor="rgba(245, 248, 239, 0)" />
                </linearGradient>
              </defs>

              {isToDark ? (
                <>
                  {/* Layer 1: deep trailing emerald-slate swell */}
                  <path d={DARK_BACK_SWELL_AREA} fill="url(#bj-dark-back-swell)" />
                  {/* Layer 2: mid translucent liquid body */}
                  <path d={DARK_MID_BODY_AREA} fill="url(#bj-dark-mid-body)" />
                  {/* Layer 3: subtle interior caustic shimmer line */}
                  <path
                    d={DARK_CAUSTIC_LINE}
                    fill="none"
                    stroke="rgba(143, 224, 159, 0.28)"
                    strokeWidth="2.5"
                    vectorEffect="non-scaling-stroke"
                  />
                  {/* Layer 4: glassy rounded meniscus cushion */}
                  <path
                    d={MAIN_CREST_LINE}
                    fill="none"
                    stroke="rgba(46, 139, 87, 0.52)"
                    strokeWidth="7"
                    vectorEffect="non-scaling-stroke"
                  />
                  {/* Layer 5: razor-thin specular mint highlight lip */}
                  <path
                    d={MAIN_CREST_LINE}
                    fill="none"
                    stroke="rgba(198, 248, 210, 0.9)"
                    strokeWidth="1.8"
                    vectorEffect="non-scaling-stroke"
                  />
                </>
              ) : (
                <>
                  {/* Layer 1: deep trailing bright morning swell */}
                  <path d={LIGHT_BACK_SWELL_AREA} fill="url(#bj-light-back-swell)" />
                  {/* Layer 2: mid translucent fresh water body */}
                  <path d={LIGHT_MID_BODY_AREA} fill="url(#bj-light-mid-body)" />
                  {/* Layer 3: subtle interior caustic highlight line */}
                  <path
                    d={LIGHT_CAUSTIC_LINE}
                    fill="none"
                    stroke="rgba(255, 255, 255, 0.42)"
                    strokeWidth="2.5"
                    vectorEffect="non-scaling-stroke"
                  />
                  {/* Layer 4: glassy aqua cushion lip */}
                  <path
                    d={MAIN_CREST_LINE}
                    fill="none"
                    stroke="rgba(109, 209, 132, 0.46)"
                    strokeWidth="7"
                    vectorEffect="non-scaling-stroke"
                  />
                  {/* Layer 5: razor-thin sunlit white highlight lip */}
                  <path
                    d={MAIN_CREST_LINE}
                    fill="none"
                    stroke="rgba(255, 255, 255, 0.96)"
                    strokeWidth="1.8"
                    vectorEffect="non-scaling-stroke"
                  />
                </>
              )}

              {/* Subtle glossy water micro-droplets riding along the crest peaks */}
              {WATER_DROPLETS.map((drop, index) => (
                <ellipse
                  key={index}
                  cx={drop.x}
                  cy={drop.y}
                  rx={drop.rx}
                  ry={drop.ry}
                  fill={isToDark ? 'rgba(205, 250, 216, 0.85)' : 'rgba(255, 255, 255, 0.95)'}
                  opacity={drop.o}
                />
              ))}
            </svg>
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
