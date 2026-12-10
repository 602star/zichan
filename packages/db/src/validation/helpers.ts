import {
  D,
  normalizeOccurrence,
  type Account,
  type Asset,
  type BaseEntity,
  type Category,
  type FixedAssetCategory,
} from '@zichan/core';
import type { SqlDriver } from '../driver.js';
import { DomainValidationError } from '../domain-errors.js';
import { TABLES, rowToEntity, type TableSpec } from '../tables.js';

export interface DomainValidationIssue {
  field?: string;
  message: string;
}

export const ASSET_TYPES = new Set([
  'fiat', 'stablecoin', 'crypto', 'stock', 'fund', 'bond', 'precious_metal', 'game', 'fixed',
]);
export const ACCOUNT_KINDS = new Set([
  'bank', 'cash', 'exchange', 'wallet', 'credit_card', 'loan', 'game_platform', 'other',
]);
export const SCHEDULE_FREQUENCIES = new Set(['daily', 'weekly', 'monthly', 'yearly']);
export const SCHEDULE_STATUSES = new Set(['active', 'paused']);
export const SCHEDULE_ANCHORS = new Set(['calendar_day', 'month_end']);
export const SCHEDULE_CATCH_UP = new Set(['all', 'latest']);
export const LOT_STATUSES = new Set(['open', 'closed']);
export const GAME_ACCOUNT_STATUSES = new Set(['active', 'inactive', 'sold', 'banned']);
export const GAME_SEASON_STATUSES = new Set(['upcoming', 'active', 'ended']);
export const GAME_RECORD_TYPES = new Set([
  'buy_currency', 'sell_currency', 'produce', 'consume', 'buy_equipment', 'buy_material', 'sell_equipment', 'sell_material',
  'topup', 'season_pass', 'withdraw', 'fee', 'account_cost', 'sell_account', 'boosting_cost', 'boosting_income', 'other_expense', 'other_income',
]);
export const FIXED_ASSET_STATUSES = new Set(['active', 'stored', 'sold', 'scrapped', 'retired', 'gifted']);
export const FIXED_EVENT_TYPES = new Set([
  'purchase', 'activate', 'store', 'repair', 'maintenance', 'upgrade', 'part_sale', 'install', 'detach', 'residual_update',
  'warranty_expire', 'sale', 'scrap', 'retire', 'gift', 'operating_cost',
]);

export function fail(message: string, field?: string): never {
  throw new DomainValidationError(message, field);
}

export function requireText(value: unknown, label: string, field: string): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${label}不能为空`, field);
  return value.trim();
}

export function normalizedName(value: string): string {
  return value.trim().normalize('NFKC').toLowerCase();
}

export function decimal(value: unknown, label: string, field: string) {
  let parsed;
  try {
    parsed = D(String(value));
  } catch {
    fail(`${label}不是有效数字`, field);
  }
  if (!parsed.isFinite()) fail(`${label}必须是有限数字`, field);
  return parsed;
}

export function decimalPlaces(value: unknown): number {
  try {
    return D(String(value)).decimalPlaces();
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function isActive(row: BaseEntity & { isActive?: boolean; mergedIntoId?: string }): boolean {
  return !row.isDeleted && row.isActive !== false && !row.mergedIntoId;
}

export function isAllowedReference<T extends BaseEntity & { isActive?: boolean; mergedIntoId?: string }>(
  row: T | undefined,
  allowInactiveReferences: boolean,
): row is T {
  return !!row && !row.isDeleted && (allowInactiveReferences || isActive(row));
}

export async function getEntity<T extends BaseEntity>(
  driver: SqlDriver,
  spec: TableSpec,
  id: string,
): Promise<T | undefined> {
  const row = await driver.get<Record<string, unknown>>(`SELECT * FROM ${spec.name} WHERE id = ?`, [id]);
  return row ? rowToEntity<T>(spec, row) : undefined;
}

export async function listEntities<T extends BaseEntity>(driver: SqlDriver, spec: TableSpec): Promise<T[]> {
  const rows = await driver.all<Record<string, unknown>>(`SELECT * FROM ${spec.name} WHERE is_deleted = 0`);
  return rows.map((row) => rowToEntity<T>(spec, row));
}

export async function scalarCount(driver: SqlDriver, sql: string, params: string[]): Promise<number> {
  const row = await driver.get<{ count: number }>(sql, params);
  return Number(row?.count ?? 0);
}

export async function activeCount(
  driver: SqlDriver,
  table: string,
  predicate: string,
  params: string[],
): Promise<number> {
  return scalarCount(driver, `SELECT COUNT(*) AS count FROM ${table} WHERE is_deleted = 0 AND (${predicate})`, params);
}

export async function attachmentReferenceCount(driver: SqlDriver, entityType: string, id: string): Promise<number> {
  return activeCount(driver, 'attachments', 'entity_type = ? AND entity_id = ?', [entityType, id]);
}

export async function arrayReferenceCount(
  driver: SqlDriver,
  spec: TableSpec,
  field: string,
  id: string,
): Promise<number> {
  const rows = await listEntities<BaseEntity & Record<string, unknown>>(driver, spec);
  return rows.filter((row) => !row.isDeleted && Array.isArray(row[field]) && row[field].includes(id)).length;
}

export async function activeAsset(
  driver: SqlDriver,
  id: string,
  field: string,
  allowInactiveReferences = false,
): Promise<Asset> {
  const asset = await getEntity<Asset>(driver, TABLES.assets, id);
  if (!isAllowedReference(asset, allowInactiveReferences)) fail(`引用的资产不存在或已停用：${id}`, field);
  return asset;
}

export async function activeAccount(
  driver: SqlDriver,
  id: string,
  field: string,
  allowInactiveReferences = false,
): Promise<Account> {
  const account = await getEntity<Account>(driver, TABLES.accounts, id);
  if (!isAllowedReference(account, allowInactiveReferences)) fail(`引用的账户不存在或已归档：${id}`, field);
  return account;
}

export async function leafCategory(
  driver: SqlDriver,
  id: string,
  expectedType: Category['type'],
  field: string,
  allowInactiveReferences = false,
): Promise<Category> {
  const category = await getEntity<Category>(driver, TABLES.categories, id);
  if (!isAllowedReference(category, allowInactiveReferences)) fail(`分类不存在或已归档：${id}`, field);
  if (!category.parentId) fail('请选择二级分类，不能直接选择一级分类', field);
  if (category.type !== expectedType) fail('分类与收支类型不匹配', field);
  const parent = await getEntity<Category>(driver, TABLES.categories, category.parentId);
  if (!isAllowedReference(parent, allowInactiveReferences) || parent.parentId || parent.type !== expectedType) {
    fail('二级分类的一级分类无效或类型不一致', field);
  }
  const children = await listEntities<Category>(driver, TABLES.categories);
  if (children.some((row) => isActive(row) && row.parentId === category.id)) {
    fail('流水分类必须是分类树的叶子节点', field);
  }
  return category;
}


export function throwIssues(issues: DomainValidationIssue[]): void {
  const issue = issues[0];
  if (issue) fail(issue.message, issue.field);
}

export function normalizedOccurrenceEntity<T extends Record<string, unknown>>(entity: T): T {
  let normalized;
  try {
    normalized = normalizeOccurrence({
      date: String(entity['date'] ?? ''),
      time: typeof entity['time'] === 'string' ? entity['time'] : undefined,
      timezone: typeof entity['timezone'] === 'string' ? entity['timezone'] : undefined,
      timePrecision: entity['timePrecision'] as 'day' | 'minute' | 'second' | undefined,
      timeDisambiguation: entity['timeDisambiguation'] as 'earlier' | 'later' | undefined,
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : '日期时间无效', 'date');
  }
  for (const key of ['timezone', 'timePrecision', 'occurredAtUtc', 'utcOffsetMinutes', 'timeDisambiguation'] as const) {
    const supplied = entity[key];
    const expected = normalized[key];
    if (supplied !== undefined && supplied !== expected) fail(`日期时间快照字段 ${key} 与本地时间不一致`, key);
  }
  return { ...entity, ...normalized };
}

export function normalizeDomainEntity<T extends BaseEntity>(entityType: string, entity: T): T {
  if (entityType !== 'transaction' && entityType !== 'conversion_chain') return entity;
  return normalizedOccurrenceEntity(entity as unknown as Record<string, unknown>) as unknown as T;
}


export async function fixedLeafCategory(
  driver: SqlDriver,
  id: string,
  field: string,
  allowInactiveReferences = false,
): Promise<FixedAssetCategory> {
  const category = await getEntity<FixedAssetCategory>(driver, TABLES.fixedAssetCategories, id);
  if (!isAllowedReference(category, allowInactiveReferences)) fail('物品二级分类不存在或已归档', field);
  if (!category.parentId) fail('物品必须选择二级分类', field);
  const parent = await getEntity<FixedAssetCategory>(driver, TABLES.fixedAssetCategories, category.parentId);
  if (!isAllowedReference(parent, allowInactiveReferences) || parent.parentId) fail('物品二级分类的一级分类无效', field);
  const categories = await listEntities<FixedAssetCategory>(driver, TABLES.fixedAssetCategories);
  if (categories.some((row) => isActive(row) && row.parentId === category.id)) {
    fail('物品必须选择分类树的叶子节点', field);
  }
  return category;
}


export function syncAggregateApplyPriority(type: string, op: 'put' | 'delete'): number {
  const order: Record<string, number> = {
    asset: 10,
    account: 11,
    category: 12,
    fixed_asset_category: 12,
    transaction_tag: 13,
    transaction_location: 13,
    payee: 14,
    game: 14,
    cost_basis_opening: 15,
    transaction: 20,
    conversion: 20,
    conversion_operation: 20,
    fixed_asset: 20,
    game_account: 21,
    game_season: 21,
    reconciliation: 22,
    price_mark: 25,
    dca_plan: 25,
    transaction_template: 25,
    budget_category: 25,
    scheduled_transaction: 25,
    calendar_entry: 26,
    calendar_occurrence_state: 27,
    attachment: 40,
  };
  const priority = order[type] ?? 30;
  return op === 'delete' ? 100 - priority : priority;
}

