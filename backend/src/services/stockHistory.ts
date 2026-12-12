import crypto from 'node:crypto';
import type { ClientSession } from 'mongodb';
import type {
  AdminStockHistoryItem,
  StockHistoryActionType,
} from '../../../shared/types.ts';
import type { MongoCollections, StockHistoryDoc } from '../db/collections.ts';
import { getCols } from '../db/mongodb.ts';

export interface RecordStockHistoryInput {
  productId: string;
  productName: string;
  subcategory?: string | null;
  variantId: string;
  packSize: string;
  previousStock: number;
  newStock: number;
  actionType: StockHistoryActionType;
  reason: string;
  actorEmail?: string | null;
  orderId?: string | null;
  createdAt?: string;
}

export function serializeStockHistoryRow(row: StockHistoryDoc): AdminStockHistoryItem {
  return {
    id: row.id,
    productId: row.productId,
    productName: row.productName,
    subcategory: row.subcategory ?? undefined,
    variantId: row.variantId,
    packSize: row.packSize,
    previousStock: Math.max(0, row.previousStock),
    changeAmount: row.changeAmount,
    newStock: Math.max(0, row.newStock),
    actionType: (row.actionType as StockHistoryActionType) || 'set',
    reason: row.reason,
    actorEmail: row.actorEmail ?? undefined,
    orderId: row.orderId ?? undefined,
    createdAt: row.createdAt,
  };
}

export async function recordStockHistoryEntry(
  session: ClientSession | undefined,
  input: RecordStockHistoryInput,
  colsOverride?: MongoCollections
): Promise<void> {
  const prev = Math.max(0, Math.floor(input.previousStock));
  const next = Math.max(0, Math.floor(input.newStock));
  const changeAmount = next - prev;
  if (changeAmount === 0 && input.actionType !== 'availability') {
    return;
  }

  const cols = colsOverride ?? (await getCols());
  if (!cols?.stockHistory) return;
  await cols.stockHistory.insertOne(
    {
      id: `stk_${crypto.randomUUID()}`,
      productId: input.productId,
      productName: input.productName,
      subcategory: input.subcategory?.trim() || null,
      variantId: input.variantId,
      packSize: input.packSize,
      previousStock: prev,
      changeAmount,
      newStock: next,
      actionType: input.actionType,
      reason: input.reason.trim() || 'Stock updated',
      actorEmail: input.actorEmail?.trim() || null,
      orderId: input.orderId?.trim() || null,
      createdAt: input.createdAt ?? new Date().toISOString(),
    },
    { session }
  );
}

export async function listRecentStockHistory(
  limit = 150,
  colsOverride?: MongoCollections
): Promise<AdminStockHistoryItem[]> {
  const cols = colsOverride ?? (await getCols());
  const rows = await cols.stockHistory
    .find({}, { sort: { createdAt: -1 }, limit, projection: { _id: 0 } })
    .toArray();
  return rows.map(serializeStockHistoryRow);
}
