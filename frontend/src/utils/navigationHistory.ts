import { PageRoute } from '../types';

export interface ManagedHistoryState {
  bjManaged: true;
  bjTrail: PageRoute[];
  bjScrollY?: number;
}

export interface HistoryTransitionPlan {
  action: 'noop' | 'push' | 'replace' | 'go';
  /** Negative integer when action === 'go' (e.g. -1 for back, -2 for returning to Home) */
  delta?: number;
  /** Next trail stored in history.state when action === 'push' | 'replace' */
  nextTrail: PageRoute[];
}

export function readManagedHistoryState(
  rawState: unknown,
  fallbackPage: PageRoute
): ManagedHistoryState {
  if (
    rawState &&
    typeof rawState === 'object' &&
    (rawState as { bjManaged?: unknown }).bjManaged === true &&
    Array.isArray((rawState as { bjTrail?: unknown }).bjTrail)
  ) {
    const rawTrail = (rawState as { bjTrail: unknown[] }).bjTrail.filter(
      (entry): entry is PageRoute => typeof entry === 'string'
    );
    const rawScrollY = (rawState as { bjScrollY?: unknown }).bjScrollY;
    return {
      bjManaged: true,
      bjTrail: rawTrail.length > 0 ? rawTrail : [fallbackPage],
      ...(typeof rawScrollY === 'number' && Number.isFinite(rawScrollY) && rawScrollY >= 0
        ? { bjScrollY: rawScrollY }
        : {}),
    };
  }

  return {
    bjManaged: true,
    bjTrail: [fallbackPage],
  };
}

export function buildManagedHistoryState(
  existingState: unknown,
  trail: PageRoute[],
  scrollY?: number
): Record<string, unknown> & ManagedHistoryState {
  const base =
    existingState && typeof existingState === 'object' && !Array.isArray(existingState)
      ? { ...(existingState as Record<string, unknown>) }
      : {};
  const next: Record<string, unknown> & ManagedHistoryState = {
    ...base,
    bjManaged: true,
    bjTrail: trail.slice(-30),
  };
  if (typeof scrollY === 'number' && Number.isFinite(scrollY) && scrollY >= 0) {
    next.bjScrollY = scrollY;
  } else {
    delete next.bjScrollY;
  }
  return next;
}

export function planHistoryTransition(params: {
  currentPage: PageRoute;
  targetPage: PageRoute;
  currentPath: string;
  nextPath: string;
  currentState: unknown;
  forceReplace?: boolean;
}): HistoryTransitionPlan {
  const { currentPage, targetPage, currentPath, nextPath, currentState, forceReplace } = params;
  const state = readManagedHistoryState(currentState, currentPage);
  const trail = state.bjTrail;

  if (nextPath === currentPath) {
    return { action: 'noop', nextTrail: trail };
  }

  // 1. Explicit replacement requested
  if (forceReplace) {
    return {
      action: 'replace',
      nextTrail: [...trail.slice(0, -1), targetPage],
    };
  }

  // 2. Navigating between Product Detail Pages or refining Shop filters never stacks extra entries
  if (
    (currentPage === 'product' && targetPage === 'product') ||
    (currentPage === 'shop' && targetPage === 'shop')
  ) {
    return {
      action: 'replace',
      nextTrail: [...trail.slice(0, -1), targetPage],
    };
  }

  // 3. Returning from Product Detail Page to Categories/Shop:
  //    - Pop back to the preceding 'shop' history entry instead of pushing a duplicate '/shop'
  //    - Otherwise replace the product entry in-place so visited products don't accumulate behind '/shop'
  if (currentPage === 'product' && targetPage === 'shop') {
    if (trail.length >= 2 && trail[trail.length - 2] === 'shop') {
      return {
        action: 'go',
        delta: -1,
        nextTrail: trail.slice(0, -1),
      };
    }
    return {
      action: 'replace',
      nextTrail: [...trail.slice(0, -1), 'shop'],
    };
  }

  // 4. Returning to Home from browsing routes ('shop' or 'product') unwinds to the existing Home
  //    root entry in the trail instead of creating a Home -> Shop -> Product -> Home loop
  if (targetPage === 'home' && (currentPage === 'shop' || currentPage === 'product')) {
    const lastHomeIdx = trail.lastIndexOf('home');
    if (lastHomeIdx >= 0 && lastHomeIdx < trail.length - 1) {
      return {
        action: 'go',
        delta: lastHomeIdx - (trail.length - 1),
        nextTrail: trail.slice(0, lastHomeIdx + 1),
      };
    }
  }

  // 5. Standard forward push
  return {
    action: 'push',
    nextTrail: [...trail, targetPage].slice(-30),
  };
}
