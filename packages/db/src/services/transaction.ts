import {
  D,
  round,
  endOfMonth,
  isValidDay,
  defaultTransactionAccount,
  Decimal,
  isTransactionActive,
  newId,
  parseFixedOperatingCost,
  refundAppliedAmount,
  assertTransactionShape,
  transactionReportingEffect,
  normalizeOccurrence,
  DEFAULT_ENABLED_CATEGORY_IDS,
  systemCategory,
  type Category,
  type FixedAssetCashflowLink,
  type FixedAssetConsumable,
  type FixedAssetEvent,
  type Transaction,
  type TransactionCategory,
  type TransactionSplit,
  type TransactionType,
  type RefundAllocation,
} from '@zichan/core';
import { ConcurrencyError, type SqlLedgerStore } from '../repository.js';
import { DomainValidationError } from '../domain-errors.js';
import { amountPrecision, categoryPath, requireAccount, requireAsset, validation } from './shared.js';
import { previewMasterDataChange } from './master-data.js';

// ─────────────────────────── transaction lifecycle ───────────────────────────

function activeRefunds(rows: Transaction[], originalId: string, excludingId?: string): Transaction[] {
  return rows.filter((row) => row.id !== excludingId
    && row.type === 'refund'
    && row.refundForId === originalId
    && isTransactionActive(row));
}

function transactionFinancialChanged(before: Transaction, after: Transaction): boolean {
  const financial = [
    'date', 'time', 'timezone', 'balanceTiming', 'balanceTimingAccountId', 'type', 'amount', 'assetId', 'accountId', 'transferAssetId', 'transferAccountId',
    'transferAmount', 'refundForId', 'refundAppliedAmount', 'refundAppliedAssetId', 'recordState',
    'adjustmentDirection', 'reconciliationSessionId', 'reportingTreatment',
  ];
  for (const key of financial) {
    const a = (before as unknown as Record<string, unknown>)[key];
    const b = (after as unknown as Record<string, unknown>)[key];
    if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) return true;
  }
  return false;
}

export async function isTransactionReconciled(store: SqlLedgerStore, transactionId: string): Promise<boolean> {
  const items = await store.reconciliationItems.list({ where: { transactionId } });
  for (const item of items) {
    const session = await store.reconciliationSessions.get(item.reconciliationId);
    if (session && !session.isDeleted && session.status === 'closed') return true;
  }
  return false;
}

export interface SaveTransactionAggregateInput {
  transaction: Transaction;
  splits?: TransactionSplit[];
  refundAllocations?: RefundAllocationDraft[];
  expectedVersion?: number;
}

export interface RefundAllocationDraft {
  sourceSplitId?: string;
  amount: string;
}

export interface SavedTransactionAggregate {
  transaction: Transaction;
  splits: TransactionSplit[];
  refundAllocations: RefundAllocation[];
}


// 已发布账本里存着这个字面量（`categories.archive_reason`），改名需要迁移旧数据，
// 因此内部标记保留原值；它不面向用户展示，UI 文案统一叫「扩展包」。
const SYSTEM_CATEGORY_PACK_DISABLED_REASON = '系统分类包停用';

export async function enableSystemCategory(
  store: SqlLedgerStore,
  id: string,
  options: { restorePackDisabled?: boolean; makeVisible?: boolean } = {},
): Promise<Category> {
  const existing = await store.categories.get(id);
  if (existing) {
    if (existing.isDeleted || existing.mergedIntoId) {
      validation(`分类已归档，不能由系统目录自动启用：${id}`, 'category');
    }
    if (existing.isActive) {
      // 已启用的分类保留用户自己选的可见性：启用扩展包只负责补齐目录项，
      // 不应该把用户在「快捷显示与排序」里主动隐藏的分类重新拉回常用列表。
      return existing;
    }
    if (!options.restorePackDisabled || existing.archiveReason !== SYSTEM_CATEGORY_PACK_DISABLED_REASON) {
      validation(`分类已归档，不能由系统目录自动启用：${id}`, 'category');
    }
    return store.categories.put({
      ...existing,
      isActive: true,
      isHidden: options.makeVisible ? false : existing.isHidden,
      archivedAt: undefined,
      archiveReason: undefined,
    });
  }
  const catalog = systemCategory(id, false);
  if (!catalog) validation(`系统分类目录中不存在：${id}`, 'category');
  if (catalog.parentId) await enableSystemCategory(store, catalog.parentId, options);
  return store.categories.put({ ...catalog, isHidden: options.makeVisible ? false : catalog.isHidden });
}

/** 启用扩展包：补齐包内扩展分类，并恢复此前被扩展包停用的项。 */
export async function enableSystemCategories(
  store: SqlLedgerStore,
  ids: readonly string[],
): Promise<Category[]> {
  return store.runInAuditBatch(`启用扩展包 ${ids.length} 项`, async (transactionStore) => {
    const rows: Category[] = [];
    for (const id of [...new Set(ids)]) {
      rows.push(await enableSystemCategory(transactionStore, id, { restorePackDisabled: true, makeVisible: true }));
    }
    return rows;
  });
}

export interface DisabledSystemCategoriesResult {
  disabledIds: string[];
  retainedUsedIds: string[];
  /** 默认分类不受扩展包控制，被跳过的项（正常情况下不会出现）。 */
  retainedDefaultIds: string[];
  /** 仍被其他已启用扩展包引用的共享成员，保留可用。 */
  retainedSharedIds: string[];
  /** 账本里根本不存在的成员：不会为了停用而先创建它。 */
  missingIds: string[];
}

/**
 * 停用扩展包。
 *
 * 只处理包内的扩展分类，并且：
 * - 默认分类永远不停用（它们不属于任何扩展包）；
 * - 仍被其他已启用扩展包引用的共享成员不停用（`options.retainIds`）；
 * - 未落库的成员直接跳过，不为“停用”写一行幽灵数据。
 */
export async function disableSystemCategories(
  store: SqlLedgerStore,
  ids: readonly string[],
  options: { retainIds?: readonly string[] } = {},
): Promise<DisabledSystemCategoriesResult> {
  const retain = new Set(options.retainIds ?? []);
  return store.runInAuditBatch(`停用扩展包 ${ids.length} 项`, async (transactionStore) => {
    const result: DisabledSystemCategoriesResult = {
      disabledIds: [], retainedUsedIds: [], retainedDefaultIds: [], retainedSharedIds: [], missingIds: [],
    };
    const archivedAt = new Date().toISOString();
    for (const id of [...new Set(ids)]) {
      if (DEFAULT_ENABLED_CATEGORY_IDS.has(id)) {
        result.retainedDefaultIds.push(id);
        continue;
      }
      const category = await transactionStore.categories.get(id);
      if (!category || category.isDeleted || category.mergedIntoId) {
        result.missingIds.push(id);
        continue;
      }
      if (!category.isActive) {
        if (category.archiveReason === SYSTEM_CATEGORY_PACK_DISABLED_REASON) result.disabledIds.push(id);
        continue;
      }
      if (retain.has(id)) {
        result.retainedSharedIds.push(id);
        continue;
      }
      const impact = await previewMasterDataChange(transactionStore, 'category', id);
      if (impact.total > 0) result.retainedUsedIds.push(id);
      await transactionStore.categories.put({
        ...category,
        isActive: false,
        isHidden: true,
        archivedAt,
        archiveReason: SYSTEM_CATEGORY_PACK_DISABLED_REASON,
      });
      result.disabledIds.push(id);
    }
    return result;
  });
}

/**
 * 修复历史缺陷：早期版本的分类包把默认分类也当作成员，「停用」会把它们一起停用，
 * 且没有任何记录说明这件事是分类包做的。默认分类被停用后既不出现在新增记账，也不在
 * 「快捷显示与排序」里，用户只能到结构管理逐个找回。
 *
 * 只恢复「默认分类 + 停用原因正好是分类包停用」的行：用户自己归档（原因是「用户归档」）
 * 或已合并的分类不受影响，所以重复执行是安全的。
 */
export async function restoreMisdisabledDefaultCategories(store: SqlLedgerStore): Promise<string[]> {
  const rows = await store.categories.list();
  const damaged = rows.filter((category) =>
    !category.isDeleted
    && !category.mergedIntoId
    && category.isActive === false
    && category.archiveReason === SYSTEM_CATEGORY_PACK_DISABLED_REASON
    && DEFAULT_ENABLED_CATEGORY_IDS.has(category.id));
  if (!damaged.length) return [];
  return store.runInAuditBatch(`恢复被分类包误停用的默认分类 ${damaged.length} 项`, async (transactionStore) => {
    for (const category of damaged) {
      const catalog = systemCategory(category.id, false);
      await transactionStore.categories.put({
        ...category,
        isActive: true,
        isHidden: catalog ? catalog.isHidden : false,
        archivedAt: undefined,
        archiveReason: undefined,
      });
    }
    return damaged.map((category) => category.id);
  });
}


export async function requireLeafCategory(
  store: SqlLedgerStore,
  id: string,
  expectedType: Category['type'],
  field = 'category',
): Promise<Category> {
  const category = await store.categories.get(id) ?? await enableSystemCategory(store, id);
  if (!category || category.isDeleted || !category.isActive || category.mergedIntoId) validation(`分类不存在或已归档：${id}`, field);
  if (!category.parentId) validation('请选择二级分类，不能直接选择一级分类', field);
  if (category.type !== expectedType) validation('分类与收支类型不匹配', field);
  const parent = await store.categories.get(category.parentId);
  if (!parent || parent.isDeleted || !parent.isActive || parent.type !== expectedType || parent.parentId) {
    validation('二级分类的一级分类无效或类型不一致', field);
  }
  const children = await store.categories.list({ where: { parentId: category.id } });
  if (children.some((row) => row.isActive && !row.isDeleted)) validation('流水分类必须是分类树的叶子节点', field);
  return category;
}

async function validateTransactionReferences(store: SqlLedgerStore, transaction: Transaction): Promise<void> {
  try {
    assertTransactionShape(transaction);
  } catch (error) {
    validation(error instanceof Error ? error.message : '流水枚举值无效');
  }
  const asset = await requireAsset(store, transaction.assetId, 'assetId');
  if (amountPrecision(transaction.amount) > asset.decimals) validation(`金额最多支持 ${asset.decimals} 位小数`, 'amount');
  const setting = (await store.settings.list())[0];
  const accountRequired = (setting?.ledgerMode ?? 'spending') !== 'spending';

  if (transaction.type === 'transfer') {
    await requireAccount(store, transaction.accountId, 'accountId', true);
    await requireAccount(store, transaction.transferAccountId, 'transferAccountId', true);
    if (transaction.accountId === transaction.transferAccountId) validation('转出和转入账户不能相同', 'transferAccountId');
    const targetAsset = await requireAsset(store, transaction.transferAssetId ?? '', 'transferAssetId');
    const transferAmount = D(transaction.transferAmount ?? 0);
    if (!transferAmount.gt(0)) validation('转入金额必须大于 0', 'transferAmount');
    if (amountPrecision(transferAmount.toString()) > targetAsset.decimals) validation(`转入金额最多支持 ${targetAsset.decimals} 位小数`, 'transferAmount');
  } else {
    await requireAccount(store, transaction.accountId, 'accountId', accountRequired || transaction.type === 'adjustment');
  }

  if (transaction.payeeId) {
    const payee = await store.payees.get(transaction.payeeId);
    if (!payee || payee.isDeleted || !payee.isActive || payee.mergedIntoId) validation('商户不存在或已归档', 'payeeId');
  }
  if (transaction.locationId) {
    const location = await store.transactionLocations.get(transaction.locationId);
    if (!location || location.isDeleted || !location.isActive) validation('地点不存在或已停用', 'locationId');
  }
  for (const tagId of transaction.tagIds ?? []) {
    const tag = await store.transactionTags.get(tagId);
    if (!tag || tag.isDeleted || !tag.isActive) validation(`标签不存在或已停用：${tagId}`, 'tagIds');
  }
}

async function normalizeSplits(
  store: SqlLedgerStore,
  transaction: Transaction,
  input: TransactionSplit[],
  current: TransactionSplit[],
): Promise<TransactionSplit[]> {
  if (transaction.type === 'transfer' || transaction.type === 'adjustment' || transaction.type === 'refund') return [];
  const manual = input.filter((row) => !row.isDeleted && !row.isRemainder);
  if (!manual.length) return [];
  const ids = new Set<string>();
  let total = D(0);
  for (const split of manual) {
    if (ids.has(split.id)) validation('拆分项目 ID 重复', 'splits');
    ids.add(split.id);
    const amount = D(split.amount);
    if (!amount.gt(0)) validation('拆分金额必须大于 0', 'splits');
    if (amountPrecision(amount.toString()) > (await requireAsset(store, transaction.assetId, 'assetId')).decimals) {
      validation('拆分金额精度超过交易币种精度', 'splits');
    }
    await requireLeafCategory(store, split.category, transaction.type, 'splits');
    total = total.plus(amount);
  }
  if (total.gt(transaction.amount)) validation('拆分金额合计不能超过流水金额', 'splits');
  const normalized = manual.map((row) => ({ ...row, transactionId: transaction.id, amount: D(row.amount).toString(), isRemainder: false }));
  const remainder = D(transaction.amount).minus(total);
  if (remainder.gt(0)) {
    const existing = current.find((row) => row.isRemainder);
    normalized.push({
      id: existing?.id ?? newId(),
      createdAt: existing?.createdAt ?? '',
      updatedAt: existing?.updatedAt ?? '',
      version: existing?.version ?? 1,
      isDeleted: false,
      transactionId: transaction.id,
      category: transaction.category,
      amount: remainder.toString(),
      isRemainder: true,
      note: '未拆分余额',
    });
  }
  const exact = normalized.reduce((sum, row) => sum.plus(row.amount), D(0));
  if (!exact.eq(transaction.amount)) validation('拆分金额合计必须等于流水金额', 'splits');
  return normalized;
}

interface RefundSourceRow {
  sourceSplitId?: string;
  category: Category;
  amount: Decimal;
  available: Decimal;
}

async function refundSourceRows(
  store: SqlLedgerStore,
  original: Transaction,
  excludingRefundId: string,
): Promise<RefundSourceRow[]> {
  const splits = await store.transactionSplits.list({ where: { transactionId: original.id } });
  const source: Omit<RefundSourceRow, 'available'>[] = splits.length
    ? await Promise.all(splits.map(async (split) => ({
      sourceSplitId: split.id,
      category: await requireLeafCategory(store, split.category, 'expense'),
      amount: D(split.amount),
    })))
    : [{ category: await requireLeafCategory(store, original.category, 'expense'), amount: D(original.amount) }];
  const allAllocations = await store.refundAllocations.list({ where: { sourceTransactionId: original.id } });
  const refunds = new Map((await store.transactions.list({ includeDeleted: true })).map((row) => [row.id, row]));
  return source.map((row) => {
    const used = allAllocations
      .filter((allocation) => {
        const refund = refunds.get(allocation.refundTransactionId);
        return allocation.refundTransactionId !== excludingRefundId
          && (allocation.sourceSplitId ?? '') === (row.sourceSplitId ?? '')
          && !!refund
          && isTransactionActive(refund);
      })
      .reduce((sum, allocation) => sum.plus(allocation.amount), D(0));
    const available = row.amount.minus(used);
    if (available.lt(0)) validation('原支出的退款分配已经超过对应拆分项目');
    return { ...row, available };
  });
}

function allocationUnits(total: Decimal, rows: RefundSourceRow[], decimals: number): bigint[] {
  const scale = D(10).pow(decimals);
  const totalUnitsDecimal = total.times(scale);
  if (!totalUnitsDecimal.isInteger()) validation(`退款冲减金额最多支持 ${decimals} 位小数`, 'refundAppliedAmount');
  const totalAvailable = rows.reduce((sum, row) => sum.plus(row.available), D(0));
  if (totalAvailable.lt(total)) validation('指定退款项目的可退余额不足', 'refundAllocations');
  const totalUnits = BigInt(totalUnitsDecimal.toFixed(0));
  const parts = rows.map((row, index) => {
    const raw = D(totalUnits.toString()).times(row.available).div(totalAvailable);
    const floor = raw.floor();
    return { index, units: BigInt(floor.toFixed(0)), fraction: raw.minus(floor) };
  });
  let remaining = totalUnits - parts.reduce((sum, part) => sum + part.units, 0n);
  for (const part of [...parts].sort((a, b) => b.fraction.comparedTo(a.fraction) || a.index - b.index)) {
    if (remaining <= 0n) break;
    part.units += 1n;
    remaining -= 1n;
  }
  return parts.sort((a, b) => a.index - b.index).map((part) => part.units);
}

async function buildRefundAllocations(
  store: SqlLedgerStore,
  refund: Transaction,
  original: Transaction,
  requested: RefundAllocationDraft[] | undefined,
  current: RefundAllocation[],
): Promise<RefundAllocation[]> {
  const rows = await refundSourceRows(store, original, refund.id);
  const amount = D(refund.refundAppliedAmount ?? refund.amount);
  const asset = await requireAsset(store, original.assetId, 'refundAppliedAssetId');
  const mode = refund.refundAllocationMode ?? 'proportional';
  const currentBySource = new Map(current.map((row) => [row.sourceSplitId ?? '', row]));
  const base = async (row: RefundSourceRow, value: Decimal): Promise<RefundAllocation> => {
    const existing = currentBySource.get(row.sourceSplitId ?? '');
    return {
      id: existing?.id ?? newId(), createdAt: existing?.createdAt ?? '', updatedAt: existing?.updatedAt ?? '',
      version: existing?.version ?? 1, isDeleted: false, refundTransactionId: refund.id,
      sourceTransactionId: original.id, sourceSplitId: row.sourceSplitId,
      categoryId: row.category.id, categoryPathSnapshot: await categoryPath(store, row.category),
      amount: value.toString(), assetId: original.assetId,
    };
  };

  if (mode === 'specified') {
    if (!requested?.length) validation('指定退款项目模式必须填写退款分配', 'refundAllocations');
    const requestedBySource = new Map<string, Decimal>();
    for (const allocation of requested) {
      const key = allocation.sourceSplitId ?? '';
      if (requestedBySource.has(key)) validation('同一退款项目不能重复分配', 'refundAllocations');
      requestedBySource.set(key, D(allocation.amount));
    }
    const out: RefundAllocation[] = [];
    for (const row of rows) {
      const value = requestedBySource.get(row.sourceSplitId ?? '');
      if (value == null || value.isZero()) continue;
      if (!value.gt(0) || value.gt(row.available)) validation('指定退款金额无效或超过项目可退余额', 'refundAllocations');
      out.push(await base(row, value));
    }
    if (!out.reduce((sum, row) => sum.plus(row.amount), D(0)).eq(amount)) validation('退款分配合计必须等于退款冲减金额', 'refundAllocations');
    if ([...requestedBySource.keys()].some((key) => !rows.some((row) => (row.sourceSplitId ?? '') === key))) {
      validation('指定退款项目不属于原支出', 'refundAllocations');
    }
    return out;
  }

  const availableRows = rows.filter((row) => row.available.gt(0));
  const units = allocationUnits(amount, availableRows, asset.decimals);
  const scale = D(10).pow(asset.decimals);
  const out: RefundAllocation[] = [];
  for (let index = 0; index < availableRows.length; index += 1) {
    const value = D(units[index]!.toString()).div(scale);
    if (value.gt(0)) out.push(await base(availableRows[index]!, value));
  }
  return out;
}

async function replaceTransactionChildren<T extends { id: string; version: number; isDeleted: boolean }>(
  current: T[],
  next: T[],
  put: (row: T) => Promise<T>,
  remove: (id: string, expectedVersion: number) => Promise<void>,
): Promise<T[]> {
  const currentById = new Map(current.map((row) => [row.id, row]));
  const nextIds = new Set(next.map((row) => row.id));
  const saved: T[] = [];
  for (const row of next) {
    const before = currentById.get(row.id);
    saved.push(await put(before ? { ...row, version: row.version } : row));
  }
  for (const row of current) if (!row.isDeleted && !nextIds.has(row.id)) await remove(row.id, row.version);
  return saved;
}

interface FixedCashflowSyncPlan {
  link: FixedAssetCashflowLink;
  event?: FixedAssetEvent;
  consumable?: FixedAssetConsumable;
}

async function planFixedCashflowSync(
  store: SqlLedgerStore,
  existing: Transaction | null | undefined,
  next: Transaction,
): Promise<FixedCashflowSyncPlan | undefined> {
  if (!existing) return undefined;
  const fixedLinks = (await store.fixedAssetCashflowLinks.list({ where: { transactionId: next.id } }))
    .filter((row) => !row.isDeleted);
  if (!fixedLinks.length) return undefined;

  if (existing.type !== next.type) {
    validation('该流水已关联物品资产，请先在物品资产中解除关联后再修改类型', 'type');
  }
  if (existing.assetId !== next.assetId) {
    validation('该流水已关联物品资产，请先在物品资产中解除关联后再修改币种', 'assetId');
  }
  if (D(existing.amount).eq(next.amount)) return undefined;

  const link = fixedLinks.length === 1 ? fixedLinks[0] : undefined;
  const isSingleFullLink = !!link && D(link.sourceAmount).eq(existing.amount);
  if (!isSingleFullLink || !link) {
    const totalAllocated = fixedLinks.reduce((sum, row) => sum.plus(row.sourceAmount), D(0));
    if (D(next.amount).lt(totalAllocated)) {
      validation(`该流水已向物品资产分配 ${totalAllocated.toString()}，修改后的金额不能低于已分配合计，请先在物品资产中调整关联金额`, 'amount');
    }
    return undefined;
  }

  const nextSourceAmount = D(next.amount);
  let nextAmountBase: Decimal;
  let nextFxRateSnapshot: string;
  if (link.sourceAssetId === link.baseAssetId) {
    nextAmountBase = nextSourceAmount;
    nextFxRateSnapshot = '1';
  } else {
    const baseAsset = await store.assets.get(link.baseAssetId);
    const decimals = baseAsset?.decimals ?? 2;
    const oldRate = D(link.fxRateSnapshot ?? D(link.amountBase).div(link.sourceAmount));
    const exactBase = nextSourceAmount.times(oldRate);
    nextAmountBase = D(round(exactBase, decimals));
    if (!nextAmountBase.gt(0)) {
      validation('修改后的流水金额换算为物品记账币种后必须大于 0', 'amount');
    }
    nextFxRateSnapshot = exactBase.eq(nextAmountBase)
      ? oldRate.toString()
      : nextAmountBase.div(nextSourceAmount).toString();
  }

  const nextAmountBaseText = nextAmountBase.toString();
  const nextExpression = link.sourceAssetId === link.baseAssetId ? next.amountExpression : undefined;
  const nextLink: FixedAssetCashflowLink = {
    ...link,
    sourceAmount: nextSourceAmount.toString(),
    amountBase: nextAmountBaseText,
    fxRateSnapshot: nextFxRateSnapshot,
  };

  if (link.sourceType === 'event') {
    const event = await store.fixedAssetEvents.get(link.sourceId);
    if (!event || event.isDeleted) return { link: nextLink };
    let operatingCostJson = event.operatingCostJson;
    if (event.type === 'operating_cost') {
      const parsed = parseFixedOperatingCost(event.operatingCostJson);
      if (parsed) {
        operatingCostJson = JSON.stringify({
          ...parsed,
          billedAmount: nextAmountBaseText,
          costKnown: true,
        });
      }
    }
    return {
      link: nextLink,
      event: {
        ...event,
        amountBase: nextAmountBaseText,
        amountExpression: nextExpression,
        operatingCostJson,
      },
    };
  }

  const consumable = await store.fixedAssetConsumables.get(link.sourceId);
  if (!consumable || consumable.isDeleted) return { link: nextLink };
  return {
    link: nextLink,
    consumable: {
      ...consumable,
      amountBase: nextAmountBaseText,
      amountExpression: nextExpression,
    },
  };
}

/** Save a transaction, its exact split set, and immutable refund allocation as one command. */
export async function saveTransactionAggregate(
  store: SqlLedgerStore,
  input: SaveTransactionAggregateInput,
): Promise<SavedTransactionAggregate> {
  const existedBeforeSave = await store.transactions.get(input.transaction.id);
  if (!input.transaction.accountId && ['expense', 'income', 'refund'].includes(input.transaction.type)) {
    const original = input.transaction.refundForId ? await store.transactions.get(input.transaction.refundForId) : undefined;
    input = { ...input, transaction: { ...input.transaction, accountId: existedBeforeSave?.accountId ?? original?.accountId ??
      defaultTransactionAccount(await store.accounts.list(), (await store.settings.list())[0], input.transaction.type) } };
  }
  return store.runInAuditBatch(existedBeforeSave ? '保存流水' : '新增流水', async (store) => {
    const existing = await store.transactions.get(input.transaction.id);
    if (existing && transactionFinancialChanged(existing, input.transaction) && await isTransactionReconciled(store, existing.id)) {
      validation('已对账流水不能直接修改，请先解除对账');
    }
    if (existing) {
      const expectedVersion = input.expectedVersion ?? input.transaction.version;
      if (expectedVersion !== input.transaction.version) validation('编辑版本与提交版本不一致，请刷新后重试');
      if (expectedVersion !== existing.version) {
        throw new ConcurrencyError('transaction', input.transaction.id, expectedVersion, existing.version);
      }
    }
    if (!D(input.transaction.amount).gt(0)) validation('金额必须大于 0', 'amount');
    const occurrence = normalizeOccurrence(input.transaction);
    const all = await store.transactions.list({ includeDeleted: true });
    const currentSplits = await store.transactionSplits.list({ where: { transactionId: input.transaction.id }, includeDeleted: true });
    const currentAllocations = await store.refundAllocations.list({ where: { refundTransactionId: input.transaction.id }, includeDeleted: true });
    let next: Transaction = {
      ...input.transaction,
      ...occurrence,
      amount: D(input.transaction.amount).abs().toString(),
      recordState: input.transaction.recordState ?? 'active',
    };

    if (next.type === 'adjustment') {
      if (!next.accountId || !next.reconciliationSessionId || !next.adjustmentDirection) {
        validation('余额调整必须关联账户、对账批次和调整方向');
      }
      next = {
        ...next, category: 'reconciliation_adjustment', transferAssetId: undefined,
        transferAccountId: undefined, transferAmount: undefined, refundForId: undefined,
        refundAppliedAmount: undefined, refundAppliedAssetId: undefined,
        refundAttributionMode: undefined, refundEffectDate: undefined, refundAllocationMode: undefined,
        originalDateSnapshot: undefined, originalAmountSnapshot: undefined,
      };
    } else if (next.type === 'refund') {
      if (!next.refundForId || next.refundForId === next.id) validation('退款必须关联一笔原支出', 'refundForId');
      const original = all.find((row) => row.id === next.refundForId);
      if (!original || !isTransactionActive(original) || original.type !== 'expense') validation('退款只能关联有效的原支出', 'refundForId');
      const applied = D(next.refundAppliedAmount ?? next.amount).abs();
      if (!applied.gt(0)) validation('退款冲减金额必须大于 0', 'refundAppliedAmount');
      // Same asset means the cash that arrived and the amount taken off the
      // original expense are the same number: with no exchange rate between them
      // the two fields can only diverge by mistake, and silently keeping them
      // apart over-offsets the original spending. Only a refund settling in a
      // different asset needs its own 冲减 figure.
      if (next.assetId === original.assetId && !applied.eq(D(next.amount).abs())) {
        validation(
          `退款金额与冲减金额必须一致：两者同为原支出币种时只能填一个数（当前 ${D(next.amount).abs().toString()} 对 ${applied.toString()}）`,
          'refundAppliedAmount',
        );
      }
      const already = activeRefunds(all, original.id, next.id).reduce((total, row) => total.plus(refundAppliedAmount(row)), D(0));
      if (already.plus(applied).gt(original.amount)) {
        validation(`退款冲减超过原支出，最多还可冲减 ${D(original.amount).minus(already).toString()}`, 'refundAppliedAmount');
      }
      const setting = (await store.settings.list())[0];
      const attribution = next.refundAttributionMode ?? existing?.refundAttributionMode ?? setting?.refundAttributionMode ?? 'original_date';
      next = {
        ...next,
        category: original.category,
        refundAppliedAmount: applied.toString(),
        refundAppliedAssetId: original.assetId,
        refundAttributionMode: attribution,
        refundEffectDate: attribution === 'original_date' ? original.date : next.date,
        refundAllocationMode: next.refundAllocationMode ?? existing?.refundAllocationMode ?? 'proportional',
        originalDateSnapshot: original.date,
        originalAmountSnapshot: original.amount,
        transferAssetId: undefined,
        transferAccountId: undefined,
        transferAmount: undefined,
      };
    } else {
      next = {
        ...next,
        adjustmentDirection: undefined,
        reconciliationSessionId: undefined,
        refundForId: undefined,
        refundAppliedAmount: undefined,
        refundAppliedAssetId: undefined,
        refundAttributionMode: undefined,
        refundEffectDate: undefined,
        refundAllocationMode: undefined,
        originalDateSnapshot: undefined,
        originalAmountSnapshot: undefined,
      };
      if (next.type === 'transfer') {
        next = {
          ...next,
          category: 'transfer',
          transferAssetId: next.transferAssetId || next.assetId,
          transferAmount: D(next.transferAmount ?? next.amount).abs().toString(),
        };
      } else {
        next.transferAssetId = undefined;
        next.transferAccountId = undefined;
        next.transferAmount = undefined;
      }
    }

    if (next.type === 'income' || next.type === 'expense') await requireLeafCategory(store, next.category, next.type);
    if (next.type === 'refund') await requireLeafCategory(store, next.category, 'expense');
    await validateTransactionReferences(store, next);

    if (next.type === 'expense') {
      const refunds = activeRefunds(all, next.id);
      if (refunds.length) {
        const refunded = refunds.reduce((total, row) => total.plus(refundAppliedAmount(row)), D(0));
        if (D(next.amount).lt(refunded)) validation(`支出金额不能低于已退款金额 ${refunded.toString()}`, 'amount');
        if (existing?.assetId !== next.assetId) validation('已有退款的支出不能修改币种，请先作废关联退款', 'assetId');
      }
    }

    const splitInput = input.splits ?? currentSplits.filter((row) => !row.isDeleted);
    const nextSplits = await normalizeSplits(store, next, splitInput, currentSplits);
    let nextAllocations: RefundAllocation[] = [];
    if (next.type === 'refund') {
      const original = all.find((row) => row.id === next.refundForId)!;
      const allocationChanged = !existing
        || existing.refundForId !== next.refundForId
        || refundAppliedAmount(existing) !== refundAppliedAmount(next)
        || existing.refundAllocationMode !== next.refundAllocationMode;
      nextAllocations = !allocationChanged && input.refundAllocations === undefined && currentAllocations.some((row) => !row.isDeleted)
        ? currentAllocations.filter((row) => !row.isDeleted)
        : await buildRefundAllocations(store, next, original, input.refundAllocations, currentAllocations);
      const allocationTotal = nextAllocations.reduce((sum, row) => sum.plus(row.amount), D(0));
      if (!allocationTotal.eq(next.refundAppliedAmount!)) validation('退款分配合计与退款冲减金额不一致');
    }

    const fixedCashflowSync = await planFixedCashflowSync(store, existing, next);

    await store.assertTransactionAggregate({
      transaction: next,
      splits: nextSplits,
      refundAllocations: nextAllocations,
    });
    return store.withPrevalidatedAggregates([`transaction:${next.id}`], async (aggregateStore) => {
      const savedTransaction = await aggregateStore.transactions.put(next);
      const savedSplits = await replaceTransactionChildren(
        currentSplits,
        nextSplits,
        (row) => aggregateStore.transactionSplits.put(row),
        (id, version) => aggregateStore.transactionSplits.remove(id, version),
      );
      const savedAllocations = await replaceTransactionChildren(
        currentAllocations,
        nextAllocations,
        (row) => aggregateStore.refundAllocations.put(row),
        (id, version) => aggregateStore.refundAllocations.remove(id, version),
      );
      if (fixedCashflowSync) {
        if (fixedCashflowSync.event) await aggregateStore.fixedAssetEvents.put(fixedCashflowSync.event);
        if (fixedCashflowSync.consumable) await aggregateStore.fixedAssetConsumables.put(fixedCashflowSync.consumable);
        await aggregateStore.fixedAssetCashflowLinks.put(fixedCashflowSync.link);
      }
      return { transaction: savedTransaction, splits: savedSplits, refundAllocations: savedAllocations };
    });
  });
}

/** Convenience entry point; all writes still pass through the aggregate command. */
export async function saveTransaction(store: SqlLedgerStore, input: Transaction): Promise<Transaction> {
  return (await saveTransactionAggregate(store, { transaction: input, expectedVersion: input.version })).transaction;
}

export async function voidTransaction(store: SqlLedgerStore, transactionId: string, reason = '用户撤销'): Promise<Transaction> {
  return store.runInAuditBatch('作废流水', async (transactionStore) => {
    const current = await transactionStore.transactions.get(transactionId);
    if (!current || current.isDeleted) throw new Error('流水不存在');
    if (current.recordState === 'voided') return current;
    if (await isTransactionReconciled(transactionStore, current.id)) throw new Error('已对账流水不能直接作废，请先解除对账');
    if (current.type === 'expense') {
      const rows = await transactionStore.transactions.list();
      if (activeRefunds(rows, current.id).length) throw new Error('该支出已有退款，请先作废关联退款');
    }
    return transactionStore.transactions.put({
      ...current,
      recordState: 'voided',
      voidedAt: new Date().toISOString(),
      voidReason: reason,
    });
  });
}

export async function restoreTransaction(store: SqlLedgerStore, transactionId: string): Promise<Transaction> {
  return store.runInAuditBatch('恢复流水', async (transactionStore) => {
    const current = await transactionStore.transactions.get(transactionId);
    if (!current || current.isDeleted) throw new Error('流水不存在');
    return saveTransaction(transactionStore, {
      ...current,
      recordState: 'active',
      voidedAt: undefined,
      voidReason: undefined,
    });
  });
}


// ─────────────────────────── daily transaction services ───────────────────────────

export interface ImportTransactionsInput {
  transactions: Transaction[];
  /** Default true: skip same date/time/type/category/amount/asset/account/description/merchant rows. */
  skipDuplicates?: boolean;
}

export interface ImportTransactionsResult {
  imported: number;
  skipped: number;
  duplicateIds: string[];
}

export interface MonthlyTransactionCategorySummary {
  category: TransactionCategory;
  type: TransactionType;
  totalAmount: string;
  count: number;
}

export interface MonthlyTransactionSummary {
  month: string;
  income: string;
  expense: string;
  net: string;
  transactionCount: number;
  byCategory: MonthlyTransactionCategorySummary[];
}

function transactionFingerprint(t: Transaction): string {
  return [
    t.date, t.time ?? '', t.type, t.category, D(t.amount).abs().toString(), t.assetId, t.accountId ?? '',
    t.refundForId ?? '', t.refundAppliedAmount ?? '', t.refundAppliedAssetId ?? '',
    t.description?.trim() ?? '', t.merchant?.trim() ?? '',
  ].join('\u0001');
}

function normalizeTransaction(t: Transaction): Transaction {
  const amount = D(t.amount).abs();
  if (amount.isZero()) throw new Error('transaction amount must be positive');
  return {
    ...t,
    amount: amount.toString(),
  };
}

export async function importTransactions(
  store: SqlLedgerStore,
  input: ImportTransactionsInput,
): Promise<ImportTransactionsResult> {
  const skipDuplicates = input.skipDuplicates ?? true;
  const existing = skipDuplicates ? await store.transactions.list({ includeDeleted: true }) : [];
  const seen = new Set(existing.map(transactionFingerprint));
  const fingerprintOwner = new Map(existing.map((transaction) => [transactionFingerprint(transaction), transaction.id]));
  const idRemap = new Map<string, string>();
  const duplicateIds: string[] = [];
  let imported = 0;
  let skipped = 0;

  await store.transaction(async (store) => {
    const ordered = [...input.transactions].sort((a, b) => Number(a.type === 'refund') - Number(b.type === 'refund'));
    for (const raw of ordered) {
      const tx = normalizeTransaction({
        ...raw,
        refundForId: raw.refundForId ? idRemap.get(raw.refundForId) ?? raw.refundForId : undefined,
      });
      const fp = transactionFingerprint(tx);
      if (skipDuplicates && seen.has(fp)) {
        duplicateIds.push(raw.id);
        const ownerId = fingerprintOwner.get(fp);
        if (ownerId) idRemap.set(raw.id, ownerId);
        skipped += 1;
        continue;
      }
      const saved = await saveTransaction(store, tx);
      seen.add(fp);
      fingerprintOwner.set(fp, saved.id);
      idRemap.set(raw.id, saved.id);
      imported += 1;
    }
  });

  return { imported, skipped, duplicateIds };
}

export async function monthlyTransactionSummary(
  store: SqlLedgerStore,
  month: string,
  assetId?: string,
): Promise<MonthlyTransactionSummary> {
  const firstDay = `${month}-01`;
  if (!/^\d{4}-\d{2}$/.test(month) || !isValidDay(firstDay)) throw new DomainValidationError('月份无效');
  let income = D(0);
  let expense = D(0);
  let transactionCount = 0;
  const assetIds = new Set<string>();
  const byKey = new Map<string, MonthlyTransactionCategorySummary>();

  for await (const page of store.iterateTransactionReport({ from: firstDay, to: endOfMonth(firstDay), pageSize: 500 })) {
    const splitsByTransaction = new Map<string, TransactionSplit[]>();
    const allocationsByRefund = new Map<string, RefundAllocation[]>();
    for (const split of page.transactionSplits) {
      const rows = splitsByTransaction.get(split.transactionId) ?? [];
      rows.push(split);
      splitsByTransaction.set(split.transactionId, rows);
    }
    for (const allocation of page.refundAllocations) {
      const rows = allocationsByRefund.get(allocation.refundTransactionId) ?? [];
      rows.push(allocation);
      allocationsByRefund.set(allocation.refundTransactionId, rows);
    }
    for (const transaction of page.transactions) {
      const effect = transactionReportingEffect(transaction, {
        splits: splitsByTransaction.get(transaction.id),
        refundAllocations: allocationsByRefund.get(transaction.id),
      });
      if (assetId && effect.reportAssetId !== assetId) continue;
      if (D(effect.incomeDelta).isZero() && D(effect.expenseDelta).isZero()) continue;
      assetIds.add(effect.reportAssetId);
      transactionCount += 1;
      income = income.plus(effect.incomeDelta);
      expense = expense.plus(effect.expenseDelta);
      const summaryType: TransactionType = D(effect.incomeDelta).isZero() ? 'expense' : 'income';
      const direction = D(effect.expenseDelta).isNegative() ? -1 : 1;
      for (const categoryRow of effect.categoryRows) {
        const key = `${summaryType}:${categoryRow.categoryId}`;
        const row = byKey.get(key) ?? {
          category: categoryRow.categoryId,
          type: summaryType,
          totalAmount: '0',
          count: 0,
        };
        row.totalAmount = D(row.totalAmount).plus(D(categoryRow.amount).mul(direction)).toString();
        row.count += 1;
        byKey.set(key, row);
      }
    }
  }
  if (!assetId && assetIds.size > 1) {
    throw new DomainValidationError(`月度汇总必须指定币种，当前包含：${[...assetIds].sort().join('、')}`);
  }

  return {
    month,
    income: income.toString(),
    expense: expense.toString(),
    net: income.minus(expense).toString(),
    transactionCount,
    byCategory: [...byKey.values()].sort((a, b) => D(b.totalAmount).comparedTo(D(a.totalAmount))),
  };
}

