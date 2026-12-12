import crypto from 'node:crypto';
import type { ClientSession } from 'mongodb';
import type { AdminCategoryItem } from '../../../shared/types.ts';
import type { CategoryDoc, MongoCollections } from '../db/collections.ts';
import { getCols } from '../db/mongodb.ts';

function slugifyCategoryId(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `cat_${base || crypto.randomBytes(4).toString('hex')}`;
}

export function normalizeSubcategoryList(list: string[]): string[] {
  const seen = new Map<string, string>();
  for (const raw of list) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, trimmed);
    }
  }
  return Array.from(seen.values());
}

/**
 * Non-destructively ensures every category and subcategory present in `products`
 * has a corresponding document in `categories`, without overwriting or removing
 * existing category documents.
 */
export async function syncCategoriesFromProducts(
  colsOverride?: MongoCollections,
  session?: ClientSession,
  nowIso: string = new Date().toISOString()
): Promise<void> {
  const cols = colsOverride ?? (await getCols());
  const [productRows, existingCats] = await Promise.all([
    cols.products
      .find({}, { session, projection: { _id: 0, category: 1, subcategory: 1 } })
      .toArray(),
    cols.categories.find({}, { session, projection: { _id: 0 } }).toArray(),
  ]);

  const seenCategoryIds = new Set(existingCats.map((c) => c.id));
  const byLowerName = new Map<string, CategoryDoc>();
  for (const cat of existingCats) {
    byLowerName.set(cat.name.trim().toLowerCase(), cat);
  }

  const catalogSubsByCategory = new Map<string, { displayName: string; subs: string[] }>();
  for (const p of productRows) {
    const catName = p.category?.trim();
    if (!catName) continue;
    const key = catName.toLowerCase();
    let entry = catalogSubsByCategory.get(key);
    if (!entry) {
      entry = { displayName: catName, subs: [] };
      catalogSubsByCategory.set(key, entry);
    }
    const sub = p.subcategory?.trim();
    if (sub) {
      entry.subs.push(sub);
    }
  }

  for (const [lowerKey, info] of catalogSubsByCategory.entries()) {
    const existing = byLowerName.get(lowerKey);
    if (!existing) {
      const idBase = slugifyCategoryId(info.displayName);
      const id = seenCategoryIds.has(idBase)
        ? `${idBase}_${crypto.randomBytes(2).toString('hex')}`
        : idBase;
      const doc: CategoryDoc = {
        id,
        name: info.displayName,
        subcategories: normalizeSubcategoryList(info.subs),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await cols.categories.insertOne(doc, { session });
      seenCategoryIds.add(id);
      byLowerName.set(lowerKey, doc);
    } else if (info.subs.length > 0) {
      const mergedSubs = normalizeSubcategoryList([...existing.subcategories, ...info.subs]);
      if (mergedSubs.length !== existing.subcategories.length) {
        await cols.categories.updateOne(
          { id: existing.id },
          { $set: { subcategories: mergedSubs, updatedAt: nowIso } },
          { session }
        );
        existing.subcategories = mergedSubs;
      }
    }
  }
}

export async function listAdminCategories(
  colsOverride?: MongoCollections
): Promise<AdminCategoryItem[]> {
  const cols = colsOverride ?? (await getCols());
  await syncCategoriesFromProducts(cols);

  const [catRows, productRows] = await Promise.all([
    cols.categories.find({}, { projection: { _id: 0 } }).toArray(),
    cols.products.find({}, { projection: { _id: 0, category: 1 } }).toArray(),
  ]);

  const counts = new Map<string, number>();
  for (const p of productRows) {
    const key = p.category.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return catRows
    .map((c) => ({
      id: c.id,
      name: c.name,
      subcategories: normalizeSubcategoryList(c.subcategories),
      productCount: counts.get(c.name.trim().toLowerCase()) ?? 0,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function ensureCategoryAndSubcategoryExist(
  session: ClientSession | undefined,
  categoryName: string,
  subcategoryName?: string | null,
  colsOverride?: MongoCollections,
  nowIso: string = new Date().toISOString()
): Promise<void> {
  const cleanCat = categoryName.trim();
  if (!cleanCat) return;
  const cleanSub = subcategoryName?.trim() || '';
  const cols = colsOverride ?? (await getCols());

  const existingCats = await cols.categories
    .find({}, { session, projection: { _id: 0 } })
    .toArray();
  const matched = existingCats.find(
    (c) => c.name.trim().toLowerCase() === cleanCat.toLowerCase()
  );

  if (!matched) {
    const idBase = slugifyCategoryId(cleanCat);
    const idExists = existingCats.some((c) => c.id === idBase);
    await cols.categories.insertOne(
      {
        id: idExists ? `${idBase}_${crypto.randomBytes(2).toString('hex')}` : idBase,
        name: cleanCat,
        subcategories: cleanSub ? [cleanSub] : [],
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      { session }
    );
    return;
  }

  if (cleanSub) {
    const nextSubs = normalizeSubcategoryList([...matched.subcategories, cleanSub]);
    if (nextSubs.length !== matched.subcategories.length) {
      await cols.categories.updateOne(
        { id: matched.id },
        { $set: { subcategories: nextSubs, updatedAt: nowIso } },
        { session }
      );
    }
  }
}
