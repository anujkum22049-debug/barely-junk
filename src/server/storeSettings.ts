import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { type AppDatabase, db } from '../db/index.ts';
import { storeSettings } from '../db/schema.ts';
import { paiseToRupees, rupeesToPaise } from '../services/paymentService.ts';
import type { StoreSettings } from '../types.ts';

export const STORE_SETTINGS_ROW_ID = 'default';

export const DEFAULT_STORE_SETTINGS: StoreSettings = {
  storeName: 'Barely Junk',
  supportEmail: 'Info.barelyjunk.co@gmail.com',
  supportPhone: '+91 8320462841',
  supportHours: 'Everyday · 9:00 AM – 9:00 PM',
  deliveryFeeRupees: 40,
  freeDeliveryThresholdRupees: 299,
  handlingFeeRupees: 2,
  minOrderValueRupees: 0,
  onlineReservationTtlMinutes: 15,
  lowStockThreshold: 10,
  estimatedDispatchHours: 24,
  enableOnlinePayment: true,
  isStoreOpen: true,
  closureNotice:
    'We are temporarily paused for restocking. Fresh batches return shortly!',
  legalEntityName: '',
  businessAddress: '',
  gstin: '',
  fssaiLicense: '',
  grievanceOfficerName: '',
  grievanceOfficerEmail: '',
  gstEnabled: false,
  gstRatePercent: 0,
  hsnCode: '',
  pricesIncludeGst: true,
  serviceabilityMode: 'all',
  serviceablePincodesText: '',
};

export interface StoreSettingsRecord {
  settings: StoreSettings;
  deliveryFeePaise: number;
  freeDeliveryThresholdPaise: number;
  handlingFeePaise: number;
  minOrderValuePaise: number;
  gstEnabled: boolean;
  gstRateBps: number;
  hsnCode: string;
  pricesIncludeGst: boolean;
  serviceabilityMode: 'all' | 'allowlist' | 'blocklist';
  serviceablePincodesText: string;
}

type DbOrTx = Pick<AppDatabase, 'select' | 'insert' | 'update'>;

export function serializeStoreSettingsRow(
  row?: Partial<typeof storeSettings.$inferSelect> | null
): StoreSettingsRecord {
  const deliveryFeePaise = Math.max(
    0,
    row?.deliveryFeePaise ?? rupeesToPaise(DEFAULT_STORE_SETTINGS.deliveryFeeRupees)
  );
  const freeDeliveryThresholdPaise = Math.max(
    0,
    row?.freeDeliveryThresholdPaise ??
      rupeesToPaise(DEFAULT_STORE_SETTINGS.freeDeliveryThresholdRupees)
  );
  const handlingFeePaise = Math.max(
    0,
    row?.handlingFeePaise ?? rupeesToPaise(DEFAULT_STORE_SETTINGS.handlingFeeRupees)
  );
  const minOrderValuePaise = Math.max(
    0,
    row?.minOrderValuePaise ?? rupeesToPaise(DEFAULT_STORE_SETTINGS.minOrderValueRupees)
  );
  const gstEnabled = Boolean(row?.gstEnabled ?? DEFAULT_STORE_SETTINGS.gstEnabled);
  const gstRateBps = Math.min(2800, Math.max(0, row?.gstRateBps ?? 0));
  const hsnCode = row?.hsnCode?.trim() || '';
  const pricesIncludeGst =
    row?.pricesIncludeGst ?? Boolean(DEFAULT_STORE_SETTINGS.pricesIncludeGst);
  const serviceabilityMode: 'all' | 'allowlist' | 'blocklist' =
    row?.serviceabilityMode === 'allowlist' || row?.serviceabilityMode === 'blocklist'
      ? row.serviceabilityMode
      : 'all';
  const serviceablePincodesText = row?.serviceablePincodesText?.trim() || '';

  const settings: StoreSettings = {
    storeName: row?.storeName?.trim() || DEFAULT_STORE_SETTINGS.storeName,
    supportEmail: row?.supportEmail?.trim() || DEFAULT_STORE_SETTINGS.supportEmail,
    supportPhone: row?.supportPhone?.trim() || DEFAULT_STORE_SETTINGS.supportPhone,
    supportHours: row?.supportHours?.trim() || DEFAULT_STORE_SETTINGS.supportHours,
    deliveryFeeRupees: paiseToRupees(deliveryFeePaise),
    freeDeliveryThresholdRupees: paiseToRupees(freeDeliveryThresholdPaise),
    handlingFeeRupees: paiseToRupees(handlingFeePaise),
    minOrderValueRupees: paiseToRupees(minOrderValuePaise),
    onlineReservationTtlMinutes: Math.min(
      60,
      Math.max(
        5,
        row?.onlineReservationTtlMinutes ??
          DEFAULT_STORE_SETTINGS.onlineReservationTtlMinutes
      )
    ),
    lowStockThreshold: Math.min(
      100,
      Math.max(1, row?.lowStockThreshold ?? DEFAULT_STORE_SETTINGS.lowStockThreshold)
    ),
    estimatedDispatchHours: Math.min(
      168,
      Math.max(
        1,
        row?.estimatedDispatchHours ?? DEFAULT_STORE_SETTINGS.estimatedDispatchHours
      )
    ),
    enableOnlinePayment:
      row?.enableOnlinePayment ?? DEFAULT_STORE_SETTINGS.enableOnlinePayment,
    isStoreOpen: row?.isStoreOpen ?? DEFAULT_STORE_SETTINGS.isStoreOpen,
    closureNotice:
      row?.closureNotice?.trim() || DEFAULT_STORE_SETTINGS.closureNotice,
    legalEntityName: row?.legalEntityName?.trim() || '',
    businessAddress: row?.businessAddress?.trim() || '',
    gstin: row?.gstin?.trim() || '',
    fssaiLicense: row?.fssaiLicense?.trim() || '',
    grievanceOfficerName: row?.grievanceOfficerName?.trim() || '',
    grievanceOfficerEmail: row?.grievanceOfficerEmail?.trim() || '',
    gstEnabled,
    gstRatePercent: gstRateBps / 100,
    hsnCode,
    pricesIncludeGst,
    serviceabilityMode,
    serviceablePincodesText,
    updatedAt: row?.updatedAt,
  };

  return {
    settings,
    deliveryFeePaise,
    freeDeliveryThresholdPaise,
    handlingFeePaise,
    minOrderValuePaise,
    gstEnabled,
    gstRateBps,
    hsnCode,
    pricesIncludeGst,
    serviceabilityMode,
    serviceablePincodesText,
  };
}

export async function getActiveStoreSettings(
  executor: DbOrTx = db
): Promise<StoreSettingsRecord> {
  const [existing] = await executor
    .select()
    .from(storeSettings)
    .where(eq(storeSettings.id, STORE_SETTINGS_ROW_ID))
    .limit(1);

  if (existing) {
    return serializeStoreSettingsRow(existing);
  }

  return serializeStoreSettingsRow(null);
}

export const updateStoreSettingsSchema = z.object({
  storeName: z.string().trim().min(2, 'Store name is required.').max(80),
  supportEmail: z.string().trim().email('Enter a valid support email.').max(120),
  supportPhone: z.string().trim().min(7, 'Enter a valid support phone.').max(30),
  supportHours: z.string().trim().min(2, 'Support hours are required.').max(80),
  deliveryFeeRupees: z.number().min(0).max(500),
  freeDeliveryThresholdRupees: z.number().min(0).max(10000),
  handlingFeeRupees: z.number().min(0).max(200),
  minOrderValueRupees: z.number().min(0).max(10000),
  onlineReservationTtlMinutes: z.number().int().min(5).max(60),
  lowStockThreshold: z.number().int().min(1).max(100),
  estimatedDispatchHours: z.number().int().min(1).max(168),
  enableOnlinePayment: z.boolean(),
  isStoreOpen: z.boolean(),
  closureNotice: z
    .string()
    .trim()
    .max(300)
    .optional()
    .default(DEFAULT_STORE_SETTINGS.closureNotice),
  legalEntityName: z.string().trim().max(160).optional().default(''),
  businessAddress: z.string().trim().max(400).optional().default(''),
  gstin: z.string().trim().max(30).optional().default(''),
  fssaiLicense: z.string().trim().max(30).optional().default(''),
  grievanceOfficerName: z.string().trim().max(120).optional().default(''),
  grievanceOfficerEmail: z
    .string()
    .trim()
    .max(120)
    .refine((v) => v === '' || z.string().email().safeParse(v).success, {
      message: 'Enter a valid grievance officer email.',
    })
    .optional()
    .default(''),
  gstEnabled: z.boolean().optional().default(false),
  gstRatePercent: z.number().min(0).max(28).optional().default(0),
  hsnCode: z.string().trim().max(20).optional().default(''),
  pricesIncludeGst: z.boolean().optional().default(true),
  serviceabilityMode: z.enum(['all', 'allowlist', 'blocklist']).optional().default('all'),
  serviceablePincodesText: z.string().trim().max(4000).optional().default(''),
}).superRefine((val, ctx) => {
  if (!val.isStoreOpen && val.closureNotice.trim().length < 5) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['closureNotice'],
      message: 'Store paused notice must be at least 5 characters when store is closed.',
    });
  }
});
