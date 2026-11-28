import { paiseToRupees, rupeesToPaise } from '../services/paymentService.ts';
import type { StoreSettings } from '../types.ts';

export type GstMode = 'disabled' | 'inclusive' | 'exclusive';
export type ServiceabilityMode = 'all' | 'allowlist' | 'blocklist';

export interface GstBreakdownResult {
  taxPaise: number;
  gstRateBps: number;
  gstMode: GstMode;
}

export function calculateOrderGstBreakdown(input: {
  subtotalPaise: number;
  gstEnabled: boolean;
  gstRateBps: number;
  pricesIncludeGst: boolean;
}): GstBreakdownResult {
  const safeSubtotal = Math.max(0, Math.round(input.subtotalPaise));
  const safeBps = Math.min(2800, Math.max(0, Math.round(input.gstRateBps)));

  if (!input.gstEnabled || safeBps <= 0 || safeSubtotal <= 0) {
    return {
      taxPaise: 0,
      gstRateBps: 0,
      gstMode: 'disabled',
    };
  }

  if (input.pricesIncludeGst) {
    const taxPaise = Math.round(
      safeSubtotal - (safeSubtotal * 10000) / (10000 + safeBps)
    );
    return {
      taxPaise,
      gstRateBps: safeBps,
      gstMode: 'inclusive',
    };
  }

  const taxPaise = Math.round((safeSubtotal * safeBps) / 10000);
  return {
    taxPaise,
    gstRateBps: safeBps,
    gstMode: 'exclusive',
  };
}

export function computeClientCartPricing(
  subtotalRupees: number,
  hasItems: boolean,
  settings: StoreSettings
): {
  subtotal: number;
  deliveryFee: number;
  handlingFee: number;
  tax: number;
  gstRatePercent: number;
  gstMode: GstMode;
  hsnCode: string;
  total: number;
} {
  if (!hasItems) {
    return {
      subtotal: 0,
      deliveryFee: 0,
      handlingFee: 0,
      tax: 0,
      gstRatePercent: 0,
      gstMode: 'disabled',
      hsnCode: settings.hsnCode?.trim() || '',
      total: 0,
    };
  }

  const subtotalPaise = rupeesToPaise(Math.max(0, subtotalRupees));
  const deliveryFeePaise =
    subtotalRupees >= settings.freeDeliveryThresholdRupees
      ? 0
      : rupeesToPaise(Math.max(0, settings.deliveryFeeRupees));
  const handlingFeePaise = rupeesToPaise(Math.max(0, settings.handlingFeeRupees));

  const gst = calculateOrderGstBreakdown({
    subtotalPaise,
    gstEnabled: Boolean(settings.gstEnabled),
    gstRateBps: Math.round((settings.gstRatePercent ?? 0) * 100),
    pricesIncludeGst: settings.pricesIncludeGst !== false,
  });

  const totalPaise =
    subtotalPaise +
    (gst.gstMode === 'exclusive' ? gst.taxPaise : 0) +
    deliveryFeePaise +
    handlingFeePaise;

  return {
    subtotal: paiseToRupees(subtotalPaise),
    deliveryFee: paiseToRupees(deliveryFeePaise),
    handlingFee: paiseToRupees(handlingFeePaise),
    tax: paiseToRupees(gst.taxPaise),
    gstRatePercent: gst.gstRateBps / 100,
    gstMode: gst.gstMode,
    hsnCode: settings.hsnCode?.trim() || '',
    total: paiseToRupees(totalPaise),
  };
}

export function parsePincodeRuleTokens(pincodesText: string): string[] {
  return pincodesText
    .split(/[\s,;]+/)
    .map((token) => token.trim())
    .filter((token) => /^\d{6}$/.test(token) || /^\d{3}\*?$/.test(token));
}

export function matchesPincodeRule(pincode: string, token: string): boolean {
  if (/^\d{6}$/.test(token)) {
    return pincode === token;
  }
  const prefix = token.replace(/\*$/, '');
  if (/^\d{3}$/.test(prefix)) {
    return pincode.startsWith(prefix);
  }
  return false;
}

export function checkPincodeServiceability(
  pincode: string,
  config: {
    mode?: ServiceabilityMode | string | null;
    pincodesText?: string | null;
  }
): { serviceable: boolean; reason?: string } {
  const cleanPincode = pincode.trim();
  if (!/^\d{6}$/.test(cleanPincode)) {
    return {
      serviceable: false,
      reason: 'Please enter a valid 6-digit Indian pincode.',
    };
  }

  const mode: ServiceabilityMode =
    config.mode === 'allowlist' || config.mode === 'blocklist' ? config.mode : 'all';

  if (mode === 'all') {
    return { serviceable: true };
  }

  const tokens = parsePincodeRuleTokens(config.pincodesText ?? '');

  if (mode === 'allowlist') {
    if (tokens.length === 0) {
      return {
        serviceable: false,
        reason: `Delivery is currently not available for pincode ${cleanPincode}.`,
      };
    }
    const matched = tokens.some((token) => matchesPincodeRule(cleanPincode, token));
    return matched
      ? { serviceable: true }
      : {
          serviceable: false,
          reason: `Sorry, we do not deliver to pincode ${cleanPincode} yet.`,
        };
  }

  const blocked = tokens.some((token) => matchesPincodeRule(cleanPincode, token));
  return blocked
    ? {
        serviceable: false,
        reason: `Delivery is currently unavailable for pincode ${cleanPincode}.`,
      }
    : { serviceable: true };
}
