export function parsePackWeightGrams(raw: string): number {
  const normalized = raw.trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)\s*(kg|g|gm|gms|l|ml|pcs|pc|pack|packs)?$/i.exec(
    normalized
  );
  if (!match) return Number.MAX_SAFE_INTEGER;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return Number.MAX_SAFE_INTEGER;
  const unit = (match[2] ?? 'g').toLowerCase();
  if (unit === 'kg' || unit === 'l') {
    return num * 1000;
  }
  return num;
}

export function comparePackSizes(a: string, b: string): number {
  const diff = parsePackWeightGrams(a) - parsePackWeightGrams(b);
  if (diff !== 0) return diff;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export function normalizePackSizeLabel(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}
