export const SAFE_DATA_IMAGE_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/i;
export const SAFE_CATALOG_KEY_RE = /^[a-z0-9-]+$/i;
export const SAFE_LOCAL_ASSET_RE = /^\/assets\/[a-zA-Z0-9/_.-]+$/;
export const SAFE_UPLOADED_MEDIA_RE = /^\/api\/media\/[a-zA-Z0-9_-]{6,128}$/;

export function isBlockedInternalHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) {
    return true;
  }
  if (/^169\.254\./.test(host)) {
    return true;
  }
  const match172 = /^172\.(\d{1,3})\./.exec(host);
  if (match172) {
    const secondOctet = Number(match172[1]);
    if (secondOctet >= 16 && secondOctet <= 31) return true;
  }
  return false;
}

export function isSafeProductImageValue(raw: string): boolean {
  const value = raw.trim();
  if (!value || value.length > 500) return false;
  if (SAFE_CATALOG_KEY_RE.test(value)) return true;
  if (SAFE_LOCAL_ASSET_RE.test(value) && !value.includes('..')) return true;
  if (SAFE_UPLOADED_MEDIA_RE.test(value)) return true;
  if (SAFE_DATA_IMAGE_RE.test(value)) return true;
  if (value.startsWith('https://')) {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'https:' && !isBlockedInternalHost(parsed.hostname);
    } catch {
      return false;
    }
  }
  return false;
}

export function sanitizeSafeImageValue(imageOrKey: string, fallback: string): string {
  const value = (imageOrKey ?? '').trim();
  if (!value) {
    return fallback;
  }
  if (SAFE_LOCAL_ASSET_RE.test(value) && !value.includes('..')) {
    return value;
  }
  if (SAFE_UPLOADED_MEDIA_RE.test(value)) {
    return value;
  }
  if (SAFE_DATA_IMAGE_RE.test(value)) {
    return value;
  }
  if (value.startsWith('https://') && isSafeProductImageValue(value)) {
    return value;
  }
  return fallback;
}
