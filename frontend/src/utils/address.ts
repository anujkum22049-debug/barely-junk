import { Address } from '../types';

export function formatAddressStreet(addr: Address): string {
  const parts = [addr.houseBuilding, addr.streetArea].filter((v) => v && v.trim());
  if (parts.length > 0) {
    const base = parts.join(', ');
    return addr.landmark?.trim() ? `${base} (Near ${addr.landmark.trim()})` : base;
  }
  return addr.line1?.trim() ?? '';
}

export function formatFullAddress(addr: Address): string {
  const street = formatAddressStreet(addr);
  const region = [addr.city, addr.state].filter((v) => v && v.trim()).join(', ');
  const pin = addr.pincode?.trim() ? ` - ${addr.pincode.trim()}` : '';
  return [street, region].filter(Boolean).join(', ') + pin;
}

export function extractMobileDigits(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  return digits;
}

export function isValidAddress(addr?: Address | null): boolean {
  if (!addr) return false;
  const mobileDigits = extractMobileDigits(addr.phone || '');
  const pinValid = /^\d{6}$/.test((addr.pincode || '').trim());
  const hasHouse = Boolean(addr.houseBuilding?.trim() || addr.line1?.trim());
  const hasStreet = Boolean(addr.streetArea?.trim() || addr.line1?.trim());
  return (
    addr.fullName.trim().length >= 2 &&
    mobileDigits.length >= 10 &&
    pinValid &&
    hasHouse &&
    hasStreet &&
    addr.city.trim().length >= 2 &&
    addr.state.trim().length >= 2
  );
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim().toLowerCase());
}
