export const MASCOT_HEAD_URLS = [
  '/assets/mascot/bunny_fhead_ear_left.png',
  '/assets/mascot/bunny_fhead_ear_right.png',
  '/assets/mascot/bunny_fhead_core.png',
] as const;

export const MASCOT_PAW_URL = '/assets/mascot/bunny_peek_paw.png';

const readyUrls = new Set<string>();
const inFlight = new Map<string, Promise<void>>();
// Keep strong references to decoded Image objects so browsers retain bitmaps in memory.
const imageCache = new Map<string, HTMLImageElement>();

export function isMascotAssetReady(url: string): boolean {
  return readyUrls.has(url);
}

export function areMascotHeadAssetsReady(): boolean {
  return MASCOT_HEAD_URLS.every((url) => readyUrls.has(url));
}

export function isMascotPawReady(): boolean {
  return readyUrls.has(MASCOT_PAW_URL);
}

export function preloadMascotAsset(url: string): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (readyUrls.has(url)) return Promise.resolve();

  const existing = inFlight.get(url);
  if (existing) return existing;

  const promise = new Promise<void>((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.referrerPolicy = 'no-referrer';
    imageCache.set(url, img);

    const finalize = () => {
      readyUrls.add(url);
      inFlight.delete(url);
      resolve();
    };

    const decodeAndFinalize = () => {
      if (typeof img.decode === 'function') {
        img.decode().then(finalize, finalize);
      } else {
        finalize();
      }
    };

    img.addEventListener('load', decodeAndFinalize, { once: true });
    img.addEventListener(
      'error',
      () => {
        imageCache.delete(url);
        inFlight.delete(url);
        // Resolve (without caching in readyUrls) so UI never stays permanently hidden on transient error.
        resolve();
      },
      { once: true }
    );

    img.src = url;

    if (img.complete && img.naturalWidth > 0) {
      decodeAndFinalize();
    }
  });

  inFlight.set(url, promise);
  return promise;
}

export function preloadMascotHeadAssets(): Promise<void> {
  return Promise.all(MASCOT_HEAD_URLS.map((url) => preloadMascotAsset(url))).then(() => undefined);
}

export function preloadMascotAssets(includePaw = false): Promise<void> {
  const urls: string[] = [...MASCOT_HEAD_URLS];
  if (includePaw) urls.push(MASCOT_PAW_URL);
  return Promise.all(urls.map((url) => preloadMascotAsset(url))).then(() => undefined);
}
