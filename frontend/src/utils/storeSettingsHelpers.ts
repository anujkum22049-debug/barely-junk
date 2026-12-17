import type { StoreSettings } from '../types.ts';

function parseTimestampMs(value?: string | null): number | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Ensures older or stale responses (such as out-of-order network responses or
 * stale local cache snapshots) never overwrite newer StoreSettings already in state.
 */
export function isIncomingStoreSettingsNewer(
  current: StoreSettings | null | undefined,
  incoming: StoreSettings | null | undefined
): boolean {
  if (!incoming) return false;
  if (!current) return true;

  const currentMs = parseTimestampMs(current.updatedAt);
  const incomingMs = parseTimestampMs(incoming.updatedAt);

  if (currentMs !== null && incomingMs !== null) {
    return incomingMs >= currentMs;
  }
  if (incomingMs !== null && currentMs === null) {
    return true;
  }
  if (currentMs !== null && incomingMs === null) {
    return false;
  }
  return true;
}

export function normalizeStoreSettingsForComparison(
  settings: StoreSettings
): Record<string, unknown> {
  return {
    storeName: settings.storeName ?? '',
    supportEmail: settings.supportEmail ?? '',
    supportPhone: settings.supportPhone ?? '',
    supportHours: settings.supportHours ?? '',
    deliveryFeeRupees: Number(settings.deliveryFeeRupees ?? 0),
    freeDeliveryThresholdRupees: Number(settings.freeDeliveryThresholdRupees ?? 0),
    handlingFeeRupees: Number(settings.handlingFeeRupees ?? 0),
    minOrderValueRupees: Number(settings.minOrderValueRupees ?? 0),
    onlineReservationTtlMinutes: Number(settings.onlineReservationTtlMinutes ?? 15),
    lowStockThreshold: Number(settings.lowStockThreshold ?? 10),
    estimatedDispatchHours: Number(settings.estimatedDispatchHours ?? 24),
    enableOnlinePayment: Boolean(settings.enableOnlinePayment),
    isStoreOpen: Boolean(settings.isStoreOpen),
    closureNotice: settings.closureNotice ?? '',
    legalEntityName: settings.legalEntityName ?? '',
    businessAddress: settings.businessAddress ?? '',
    gstin: settings.gstin ?? '',
    fssaiLicense: settings.fssaiLicense ?? '',
    grievanceOfficerName: settings.grievanceOfficerName ?? '',
    grievanceOfficerEmail: settings.grievanceOfficerEmail ?? '',
    gstEnabled: Boolean(settings.gstEnabled),
    gstRatePercent: Number(settings.gstRatePercent ?? 0),
    hsnCode: settings.hsnCode ?? '',
    pricesIncludeGst: settings.pricesIncludeGst !== false,
    serviceabilityMode:
      settings.serviceabilityMode === 'allowlist' || settings.serviceabilityMode === 'blocklist'
        ? settings.serviceabilityMode
        : 'all',
    serviceablePincodesText: settings.serviceablePincodesText ?? '',
  };
}

export function areStoreSettingsEqual(
  a: StoreSettings | null | undefined,
  b: StoreSettings | null | undefined
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    JSON.stringify(normalizeStoreSettingsForComparison(a)) ===
    JSON.stringify(normalizeStoreSettingsForComparison(b))
  );
}
