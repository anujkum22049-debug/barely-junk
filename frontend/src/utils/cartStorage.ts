import type { CartItem, PackSize } from '../types.ts';

const VALID_PACK_SIZES = new Set<PackSize>(['50g', '100g', '200g']);

export function sanitizeStoredCartItems(raw: unknown): CartItem[] {
  if (!Array.isArray(raw)) return [];
  const merged = new Map<string, CartItem>();

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Partial<CartItem>;
    const productId = typeof item.productId === 'string' ? item.productId.trim() : '';
    const packSize = item.packSize;
    const qtyRaw = typeof item.quantity === 'number' ? item.quantity : Number(item.quantity);
    if (!productId || !packSize || !VALID_PACK_SIZES.has(packSize)) continue;
    if (!Number.isFinite(qtyRaw) || qtyRaw < 1) continue;

    const quantity = Math.min(25, Math.max(1, Math.round(qtyRaw)));
    const key = `${productId}::${packSize}`;
    const existing = merged.get(key);
    if (existing) {
      existing.quantity = Math.min(25, existing.quantity + quantity);
    } else {
      merged.set(key, { productId, packSize, quantity });
    }
  }

  return Array.from(merged.values());
}
