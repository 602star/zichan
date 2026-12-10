import {
  D,
  type Category,
} from '@zichan/core';
import { type SqlLedgerStore } from '../repository.js';
import { DomainValidationError } from '../domain-errors.js';

export function validation(message: string, field?: string): never {
  throw new DomainValidationError(message, field);
}

export function amountPrecision(value: string): number {
  try {
    return D(value).decimalPlaces();
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export async function requireAsset(store: SqlLedgerStore, id: string, field: string, retained = false) {
  const asset = await store.assets.get(id);
  if (!asset || asset.isDeleted || (!retained && !asset.isActive)) validation(`引用的资产不存在或已停用：${id}`, field);
  return asset;
}

export async function requireAccount(store: SqlLedgerStore, id: string | undefined, field: string, required: boolean, retained = false) {
  if (!id) {
    if (required) validation('请选择账户', field);
    return undefined;
  }
  const account = await store.accounts.get(id);
  if (!account || account.isDeleted || (!retained && account.isActive === false)) validation(`引用的账户不存在或已归档：${id}`, field);
  return account;
}

export async function categoryPath(store: SqlLedgerStore, category: Category): Promise<string> {
  const parent = category.parentId ? await store.categories.get(category.parentId) : null;
  return parent ? `${parent.name} / ${category.name}` : category.name;
}

export async function reconcileFixedAssetStatus(store: SqlLedgerStore, assetId: string, resetIfNoTerminal = false): Promise<void> {
  const asset = await store.fixedAssets.get(assetId);
  if (!asset) throw new Error(`fixed asset not found: ${assetId}`);
  const events = (await store.fixedAssetEvents.list({ where: { fixedAssetId: assetId } }))
    .filter((event) => !event.isDeleted)
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const terminal = events.filter((event) => ['sale', 'scrap', 'retire', 'gift'].includes(event.type)).at(-1);
  const usage = events.filter((event) => ['activate', 'store'].includes(event.type)).at(-1);
  const status = terminal?.type === 'sale' ? 'sold'
    : terminal?.type === 'scrap' ? 'scrapped'
      : terminal?.type === 'retire' ? 'retired'
        : terminal?.type === 'gift' ? 'gifted'
          : usage ? usage.type === 'store' ? 'stored' : 'active'
            : resetIfNoTerminal ? 'active' : asset.status;
  if (status !== asset.status) await store.fixedAssets.put({ ...asset, status });
}
