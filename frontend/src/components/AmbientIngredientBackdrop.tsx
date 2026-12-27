import React, { useEffect, useRef } from 'react';

const SNACK_DOODLE_TILE_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="460" height="460" viewBox="0 0 460 460" fill="none">
  <style>
    .ink-a { stroke: #1A2D1F; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; stroke-opacity: 0.6; }
    .ink-b { stroke: #4D5E51; stroke-width: 1.25; stroke-linecap: round; stroke-linejoin: round; stroke-opacity: 0.42; }
    .dot-a { fill: #1A2D1F; fill-opacity: 0.5; }
    .dot-b { fill: #4D5E51; fill-opacity: 0.36; }
    .dash { stroke: #314436; stroke-width: 1.15; stroke-linecap: round; stroke-dasharray: 4 5.5; stroke-opacity: 0.36; }
  </style>

  <!-- 1. MAKAHANA (Popped Fox Nut with natural cleft dimple) -->
  <g transform="translate(66 64) rotate(-14)" class="ink-a">
    <path d="M -15,3 C -17,-10 -8,-17 0,-13 C 8,-17 17,-10 15,3 C 14,13 5,17 0,15 C -5,17 -14,13 -15,3 Z"/>
    <path d="M -5,-9 C -1,-5 1,-5 5,-9"/>
    <path d="M -6,4 C -2,8 3,7 7,2" stroke-opacity="0.45"/>
  </g>

  <!-- 2. POTATO CHIPS (Ridge-Cut Kettle Chip) -->
  <g transform="translate(184 56) rotate(18)" class="ink-b">
    <path d="M -20,-4 C -15,-14 2,-16 16,-9 C 22,-4 22,8 12,12 C -2,17 -18,12 -20,-4 Z"/>
    <path d="M -12,-7 L -10,9"/>
    <path d="M -4,-10 L -2,11"/>
    <path d="M 4,-9 L 6,11"/>
    <path d="M 12,-6 L 13,8"/>
  </g>

  <!-- 3. WAFER (Crosshatched Layered Cream Wafer Biscuit) -->
  <g transform="translate(314 66) rotate(-18)">
    <polygon points="-20,-9 14,-15 20,1 -14,7" class="ink-a"/>
    <path d="M -14,7 L -14,14 L 20,8 L 20,1" class="ink-a"/>
    <path d="M -20,-9 L -20,-2 L -14,14" class="ink-a"/>
    <line x1="-17" y1="-5.5" x2="-14" y2="10.5" class="ink-b"/>
    <line x1="-14" y1="10.5" x2="20" y2="4.5" class="ink-b"/>
    <line x1="-11" y1="-10.5" x2="-5" y2="5.5" class="ink-b"/>
    <line x1="-1" y1="-12" x2="5" y2="4" class="ink-b"/>
    <line x1="9" y1="-14" x2="15" y2="2" class="ink-b"/>
    <line x1="-17" y1="-1" x2="17" y2="-7" class="ink-b"/>
  </g>

  <!-- 4. NUTS (Almond + Half-Open Pistachio, wrapped across X edge) -->
  <g transform="translate(436 52) rotate(22)" class="ink-b">
    <path d="M 0,-15 C 8,-7 9,6 0,14 C -9,6 -8,-7 0,-15 Z"/>
    <path d="M 0,-10 C 1,-2 1,5 0,11" stroke-opacity="0.4"/>
  </g>
  <g transform="translate(-24 52) rotate(22)" class="ink-b">
    <path d="M 0,-15 C 8,-7 9,6 0,14 C -9,6 -8,-7 0,-15 Z"/>
    <path d="M 0,-10 C 1,-2 1,5 0,11" stroke-opacity="0.4"/>
  </g>

  <!-- 5. COOKIE (Scalloped Choco-Chip Cookie) -->
  <g transform="translate(88 176) rotate(12)">
    <circle cx="0" cy="0" r="19" class="ink-a" stroke-dasharray="4.5 2"/>
    <circle cx="0" cy="0" r="15.5" class="ink-b"/>
    <circle cx="-6" cy="-5" r="2.1" class="dot-a"/>
    <circle cx="6" cy="-6" r="1.8" class="dot-a"/>
    <circle cx="1" cy="3" r="2.2" class="dot-a"/>
    <circle cx="-7" cy="6" r="1.6" class="dot-a"/>
    <circle cx="8" cy="5" r="1.9" class="dot-a"/>
  </g>

  <!-- 6. NAMKEEN (Spiral Crispy Chakli / Murukku Coil) -->
  <g transform="translate(226 168) rotate(-10)" class="ink-a">
    <path d="M 0,0 C 4,-4 8,0 6,5 C 3,11 -6,11 -10,5 C -15,-3 -11,-14 -1,-16 C 11,-18 20,-7 18,5 C 16,16 5,22 -7,20 C -17,18 -22,10 -22,2"/>
  </g>

  <!-- 7. NUTS (Almond & Curved Crescent Cashew Duo) -->
  <g transform="translate(362 174) rotate(-14)">
    <g transform="translate(-11 -4) rotate(-20)" class="ink-a">
      <path d="M 0,-14 C 7,-7 9,5 0,13 C -9,5 -7,-7 0,-14 Z"/>
      <path d="M 0,-9 C 1,-2 1,4 0,10" stroke-opacity="0.4"/>
    </g>
    <g transform="translate(12 7) rotate(22)" class="ink-a">
      <path d="M -5,-12 C 4,-14 11,-5 9,5 C 7,12 -1,14 -6,10 C -9,7 -4,3 -1,4 C 2,5 3,0 1,-4 C -1,-7 -8,-6 -5,-12 Z"/>
    </g>
  </g>

  <!-- 8. WAFER ROLLS (Crispy Rolled Wafer Sticks) -->
  <g transform="translate(64 294) rotate(26)" class="ink-b">
    <rect x="-12" y="-19" width="10" height="38" rx="3.5"/>
    <line x1="-12" y1="-8" x2="-2" y2="-13"/>
    <line x1="-12" y1="3" x2="-2" y2="-2"/>
    <line x1="-12" y1="13" x2="-2" y2="8"/>
    <rect x="2" y="-15" width="10" height="36" rx="3.5" transform="rotate(10 7 3)"/>
    <line x1="2" y1="-5" x2="12" y2="-10" transform="rotate(10 7 3)"/>
    <line x1="2" y1="6" x2="12" y2="1" transform="rotate(10 7 3)"/>
  </g>

  <!-- 9. MAKHANA PAIR (Two Puffed Lotus Seeds) -->
  <g transform="translate(192 292) rotate(14)" class="ink-a">
    <g transform="translate(-9 -2) rotate(-12)">
      <circle cx="0" cy="0" r="11.5"/>
      <path d="M -5,-5 C -1,-1 2,-1 5,-5"/>
    </g>
    <g transform="translate(12 7) rotate(20)">
      <circle cx="0" cy="0" r="9.5"/>
      <path d="M -4,-4 C -1,-1 1,-1 4,-4"/>
    </g>
  </g>

  <!-- 10. CHIPS (Saddle-Curved Kettle Crisp + Salt Specks) -->
  <g transform="translate(324 288) rotate(-22)" class="ink-a">
    <path d="M -21,-2 C -17,-14 0,-18 15,-10 C 23,-5 24,7 14,12 C 1,18 -17,13 -21,-2 Z"/>
    <path d="M -13,-1 C -5,-8 6,-8 14,-2" stroke-opacity="0.4"/>
    <path d="M -11,5 C -3,10 6,9 12,4" stroke-opacity="0.35"/>
    <circle cx="-4" cy="1" r="1.1" class="dot-a"/>
    <circle cx="6" cy="-1" r="1.1" class="dot-a"/>
  </g>

  <!-- 11. COOKIE (Bitten Choco-Chip Cookie with Crumbs) -->
  <g transform="translate(114 398) rotate(-14)">
    <path class="ink-b" d="M 11,-15 A 18.5,18.5 0 1,0 16,10 C 11,8 9,3 12,-1 C 9,-5 9,-11 11,-15 Z"/>
    <circle cx="-6" cy="-6" r="1.9" class="dot-b"/>
    <circle cx="-8" cy="5" r="1.7" class="dot-b"/>
    <circle cx="2" cy="8" r="2" class="dot-b"/>
    <circle cx="-1" cy="-1" r="1.5" class="dot-b"/>
    <circle cx="19" cy="-4" r="1.8" class="dot-b"/>
    <circle cx="23" cy="2" r="1.4" class="dot-b"/>
  </g>

  <!-- 12. NAMKEEN (Crispy Besan Sev Strands & Boondi Pearls) -->
  <g transform="translate(254 402) rotate(12)" class="ink-a">
    <path d="M -21,-6 C -11,-14 -3,2 6,-6 C 14,-13 20,-2 23,-5"/>
    <path d="M -19,4 C -9,-4 0,11 9,2 C 16,-4 21,6 24,3"/>
    <circle cx="-13" cy="12" r="2.2"/>
    <circle cx="12" cy="-12" r="2.1"/>
    <circle cx="2" cy="12" r="1.8"/>
  </g>

  <!-- 13. PISTACHIO NUT (Cracked Shell + Kernel) -->
  <g transform="translate(384 392) rotate(24)" class="ink-b">
    <path d="M -9,-12 C 3,-14 14,-4 12,9 C 4,15 -8,11 -11,1 C -13,-5 -12,-9 -9,-12 Z"/>
    <path d="M -9,-12 C -2,-4 3,4 12,9"/>
    <path d="M -4,-7 C 2,-8 7,-3 6,4"/>
  </g>

  <!-- 14. Seamless Edge Makhana + Nut Accent (wrapped across X edge) -->
  <g transform="translate(442 292) rotate(10)" class="ink-b">
    <circle cx="0" cy="0" r="11"/>
    <path d="M -4,-4 C -1,-1 1,-1 4,-4"/>
  </g>
  <g transform="translate(-18 292) rotate(10)" class="ink-b">
    <circle cx="0" cy="0" r="11"/>
    <path d="M -4,-4 C -1,-1 1,-1 4,-4"/>
  </g>
</svg>
`.trim();

const SECONDARY_CRUMB_TRAIL_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="460" height="460" viewBox="0 0 460 460" fill="none">
  <style>
    .dash { stroke: #394C3D; stroke-width: 1.1; stroke-linecap: round; stroke-dasharray: 3.5 5.5; stroke-opacity: 0.34; }
    .dot { fill: #394C3D; fill-opacity: 0.28; }
    .line { stroke: #394C3D; stroke-width: 1.1; stroke-linecap: round; stroke-opacity: 0.3; }
  </style>

  <!-- Subtle sweeping dotted snack trails + tiny crumbs / sesame seeds (no large overlapping icons) -->
  <path class="dash" d="M 104,116 C 134,88 164,124 142,140 C 128,148 118,128 140,118 C 158,110 176,114 190,104"/>
  <path class="dash" d="M 276,228 C 304,206 336,230 320,248 C 308,260 294,240 316,226 C 334,214 352,216 368,204"/>
  <path class="dash" d="M 142,338 C 168,314 198,334 184,352 C 172,364 158,346 178,334 C 194,324 214,328 228,318"/>

  <!-- Tiny mini puffed makhana / sesame seeds / crispy salt crumbs -->
  <circle cx="52" cy="128" r="2.2" class="dot"/>
  <circle cx="254" cy="96" r="2" class="dot"/>
  <circle cx="394" cy="112" r="2.3" class="dot"/>
  <circle cx="48" cy="242" r="1.9" class="dot"/>
  <circle cx="152" cy="232" r="2.4" class="dot"/>
  <circle cx="412" cy="238" r="2" class="dot"/>
  <circle cx="72" cy="356" r="2.1" class="dot"/>
  <circle cx="294" cy="354" r="2.2" class="dot"/>
  <circle cx="426" cy="414" r="1.9" class="dot"/>

  <!-- Tiny toasted sesame seeds -->
  <ellipse cx="292" cy="128" rx="3.4" ry="1.8" transform="rotate(-24 292 128)" class="line"/>
  <ellipse cx="228" cy="236" rx="3.2" ry="1.7" transform="rotate(28 228 236)" class="line"/>
  <ellipse cx="348" cy="348" rx="3.4" ry="1.8" transform="rotate(-18 348 348)" class="line"/>
</svg>
`.trim();

export const SNACK_DOODLE_PRIMARY_URI = `url("data:image/svg+xml,${encodeURIComponent(
  SNACK_DOODLE_TILE_SVG
)}")`;
export const SNACK_DOODLE_SECONDARY_URI = `url("data:image/svg+xml,${encodeURIComponent(
  SECONDARY_CRUMB_TRAIL_SVG
)}")`;

/**
 * Container-scoped authentic Barely Junk snack doodle layers (makhana, chips,
 * wafers, cookies, chakli, nuts, sev, and dotted crumb trails).
 */
export const BarelyJunkSnackDoodles: React.FC<{ className?: string }> = ({
  className = '',
}) => (
  <div
    aria-hidden="true"
    className={`bj-showcase-doodles ${className}`.trim()}
  >
    <div
      className="bj-doodle-layer-primary absolute top-0 left-0 w-[calc(100%+460px)] h-[calc(100%+460px)]"
      style={{
        backgroundImage: SNACK_DOODLE_PRIMARY_URI,
        backgroundRepeat: 'repeat',
        backgroundSize: '460px 460px',
      }}
    />
    <div
      className="bj-doodle-layer-secondary absolute top-0 left-0 w-[calc(100%+460px)] h-[calc(100%+460px)]"
      style={{
        backgroundImage: SNACK_DOODLE_SECONDARY_URI,
        backgroundRepeat: 'repeat',
        backgroundSize: '460px 460px',
      }}
    />
  </div>
);

export const AmbientIngredientBackdrop: React.FC = () => {
  const parallaxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = parallaxRef.current;
    if (!el) return;

    const reducedMotionQuery = window.matchMedia(
      '(prefers-reduced-motion: reduce)'
    );
    if (reducedMotionQuery.matches) return;

    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;
    let rafId = 0;

    const step = () => {
      rafId = 0;
      currentX += (targetX - currentX) * 0.08;
      currentY += (targetY - currentY) * 0.08;
      el.style.transform = `translate3d(${currentX.toFixed(2)}px, ${currentY.toFixed(2)}px, 0)`;

      if (
        Math.abs(targetX - currentX) > 0.08 ||
        Math.abs(targetY - currentY) > 0.08
      ) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    const scheduleStep = () => {
      if (rafId === 0) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    const handlePointerMove = (e: PointerEvent) => {
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      targetX = -(e.clientX / w - 0.5) * 14;
      targetY = -(e.clientY / h - 0.5) * 14;
      scheduleStep();
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-[1] pointer-events-none select-none overflow-hidden opacity-[0.22] dark:invert dark:grayscale dark:opacity-[0.20]"
    >
      <div
        ref={parallaxRef}
        className="w-full h-full will-change-transform"
      >
        {/* Layer 1: Pure Barely Junk snack doodles (Makhana, Chips, Nuts, Cookies, Namkeen, Popcorns) */}
        <div
          className="bj-doodle-layer-primary absolute top-0 left-0 w-[calc(100vw+460px)] h-[calc(100vh+460px)]"
          style={{
            backgroundImage: SNACK_DOODLE_PRIMARY_URI,
            backgroundRepeat: 'repeat',
            backgroundSize: '460px 460px',
          }}
        />
        {/* Layer 2: Subtle dotted motion trails & sesame/crumb accents drifting smoothly without overlapping snacks */}
        <div
          className="bj-doodle-layer-secondary absolute top-0 left-0 w-[calc(100vw+460px)] h-[calc(100vh+460px)]"
          style={{
            backgroundImage: SNACK_DOODLE_SECONDARY_URI,
            backgroundRepeat: 'repeat',
            backgroundSize: '460px 460px',
          }}
        />
      </div>
    </div>
  );
};
