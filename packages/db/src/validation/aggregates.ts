import {
  D,
  isLegacyExternalAccount,
  accountBalanceTiming,
  accountTransactionPostings,
  assertConversionShape,
  normalizeOccurrence,
  type Account,
  type BaseEntity,
  type Category,
  type ConversionChain,
  type ConversionStep,
  type ReconciliationItem,
  type ReconciliationSession,
  type Transaction,
  type TransactionSplit,
  type RefundAllocation,
} from '@zichan/core';
import type { SqlDriver } from '../driver.js';
import { TABLES } from '../tables.js';
import {
  activeAccount,
  activeAsset,
  decimal,
  decimalPlaces,
  fail,
  getEntity,
  leafCategory,
  listEntities,
  normalizeDomainEntity,
} from './helpers.js';
import { validateTransactionWrite } from './entities.js';

function activeReplacement<T extends BaseEntity>(rows: T[], candidate: T): T[] {
  const next = rows.filter((row) => row.id !== candidate.id);
  if (!candidate.isDeleted) next.push(candidate);
  return next;
}

async function transactionAggregateFromDriver(
  driver: SqlDriver,
  transactionId: string,
  mutation?: { entityType: string; candidate: BaseEntity },
): Promise<TransactionAggregateSnapshot | undefined> {
  let transaction = await getEntity<Transaction>(driver, TABLES.transactions, transactionId);
  let splits = (await listEntities<TransactionSplit>(driver, TABLES.transactionSplits))
    .filter((row) => row.transactionId === transactionId);
  let allocations = (await listEntities<RefundAllocation>(driver, TABLES.refundAllocations))
    .filter((row) => row.refundTransactionId === transactionId);
  if (mutation?.entityType === 'transaction') transaction = mutation.candidate as Transaction;
  if (mutation?.entityType === 'transaction_split') {
    splits = activeReplacement(splits, mutation.candidate as TransactionSplit);
  }
  if (mutation?.entityType === 'refund_allocation') {
    allocations = activeReplacement(allocations, mutation.candidate as RefundAllocation);
  }
  if (!transaction || transaction.isDeleted) {
    if (splits.some((row) => !row.isDeleted) || allocations.some((row) => !row.isDeleted)) {
      fail('删除流水前必须在同一聚合命令中删除拆分和退款分配');
    }
    return undefined;
  }
  return { transaction, splits, refundAllocations: allocations };
}

async function reconciliationAggregateFromDriver(
  driver: SqlDriver,
  reconciliationId: string,
  mutation?: { entityType: string; candidate: BaseEntity },
): Promise<{ session: ReconciliationSession; items: ReconciliationItem[] } | undefined> {
  let session = await getEntity<ReconciliationSession>(driver, TABLES.reconciliationSessions, reconciliationId);
  let items = (await listEntities<ReconciliationItem>(driver, TABLES.reconciliationItems))
    .filter((row) => row.reconciliationId === reconciliationId);
  if (mutation?.entityType === 'reconciliation_session') session = mutation.candidate as ReconciliationSession;
  if (mutation?.entityType === 'reconciliation_item') {
    items = activeReplacement(items, mutation.candidate as ReconciliationItem);
  }
  if (!session || session.isDeleted) {
    if (items.some((row) => !row.isDeleted)) fail('删除对账批次前必须在同一聚合命令中删除对账项目');
    return undefined;
  }
  return { session, items };
}

export function aggregateValidationKeys(
  entityType: string,
  candidate: BaseEntity & Record<string, unknown>,
  current?: BaseEntity & Record<string, unknown>,
): string[] {
  if (entityType === 'transaction') return [`transaction:${candidate.id}`];
  if (entityType === 'transaction_split') {
    return [...new Set([candidate['transactionId'], current?.['transactionId']]
      .filter((id): id is string => typeof id === 'string' && Boolean(id))
      .map((id) => `transaction:${id}`))];
  }
  if (entityType === 'refund_allocation') {
    return [...new Set([candidate['refundTransactionId'], current?.['refundTransactionId']]
      .filter((id): id is string => typeof id === 'string' && Boolean(id))
      .map((id) => `transaction:${id}`))];
  }
  if (entityType === 'reconciliation_session') return [`reconciliation:${candidate.id}`];
  if (entityType === 'reconciliation_item') {
    return [...new Set([candidate['reconciliationId'], current?.['reconciliationId']]
      .filter((id): id is string => typeof id === 'string' && Boolean(id))
      .map((id) => `reconciliation:${id}`))];
  }
  return [];
}

export async function validateAggregateMutation(
  driver: SqlDriver,
  entityType: string,
  candidate: BaseEntity & Record<string, unknown>,
  current?: BaseEntity & Record<string, unknown>,
  options: { allowInactiveReferences?: boolean } = {},
): Promise<void> {
  const mutation = { entityType, candidate };
  for (const key of aggregateValidationKeys(entityType, candidate, current)) {
    const separator = key.indexOf(':');
    const kind = key.slice(0, separator);
    const id = key.slice(separator + 1);
    if (kind === 'transaction') {
      const snapshot = await transactionAggregateFromDriver(driver, id, mutation);
      if (snapshot) await validateTransactionAggregateSnapshot(driver, snapshot, options);
    } else if (kind === 'reconciliation') {
      const snapshot = await reconciliationAggregateFromDriver(driver, id, mutation);
      if (snapshot) await validateReconciliationAggregateSnapshot(driver, snapshot.session, snapshot.items, options);
    }
  }
}

export interface TransactionAggregateSnapshot {
  transaction: Transaction;
  splits: TransactionSplit[];
  refundAllocations: RefundAllocation[];
}

export async function validateTransactionAggregateSnapshot(
  driver: SqlDriver,
  snapshot: TransactionAggregateSnapshot,
  options: { allowInactiveReferences?: boolean } = {},
): Promise<void> {
  await validateTransactionWrite(driver, snapshot.transaction, false, options.allowInactiveReferences);
  const activeSplits = snapshot.splits.filter((row) => !row.isDeleted);
  const activeAllocations = snapshot.refundAllocations.filter((row) => !row.isDeleted);
  if (snapshot.transaction.type === 'transfer' || snapshot.transaction.type === 'adjustment' || snapshot.transaction.type === 'refund') {
    if (activeSplits.length) fail('转账、调整和退款不能保存普通拆分', 'splits');
  } else if (activeSplits.length) {
    const ids = new Set<string>();
    let total = D(0);
    let remainders = 0;
    for (const split of activeSplits) {
      if (split.transactionId !== snapshot.transaction.id) fail('拆分不属于当前流水', 'splits');
      if (ids.has(split.id)) fail('拆分项目 ID 重复', 'splits');
      ids.add(split.id);
      await leafCategory(driver, split.category, snapshot.transaction.type, 'splits', options.allowInactiveReferences);
      const value = decimal(split.amount, '拆分金额', 'splits');
      if (!value.gt(0)) fail('拆分金额必须大于 0', 'splits');
      total = total.plus(value);
      if (split.isRemainder) remainders += 1;
    }
    if (!total.eq(snapshot.transaction.amount)) fail('拆分金额合计必须精确等于流水金额', 'splits');
    if (remainders > 1) fail('同一流水最多只能有一个未拆分余项', 'splits');
  }

  if (snapshot.transaction.type !== 'refund') {
    if (activeAllocations.length) fail('非退款流水不能保存退款冻结分配', 'refundAllocations');
    return;
  }
  const original = await getEntity<Transaction>(driver, TABLES.transactions, snapshot.transaction.refundForId ?? '');
  if (!original || original.isDeleted || original.type !== 'expense') fail('退款原支出不存在', 'refundForId');
  const sourceSplits = await listEntities<TransactionSplit>(driver, TABLES.transactionSplits);
  const sourceSplitById = new Map(sourceSplits.filter((row) => !row.isDeleted && row.transactionId === original.id).map((row) => [row.id, row]));
  let total = D(0);
  const ids = new Set<string>();
  for (const allocation of activeAllocations) {
    if (allocation.refundTransactionId !== snapshot.transaction.id || allocation.sourceTransactionId !== original.id) {
      fail('退款分配与退款流水或原支出不一致', 'refundAllocations');
    }
    if (ids.has(allocation.id)) fail('退款分配 ID 重复', 'refundAllocations');
    ids.add(allocation.id);
    if (allocation.sourceSplitId && !sourceSplitById.has(allocation.sourceSplitId)) {
      fail('退款分配引用的拆分不属于原支出', 'refundAllocations');
    }
    if (allocation.assetId !== original.assetId) fail('退款分配冻结币种与原支出不一致', 'refundAllocations');
    if (!allocation.categoryPathSnapshot.trim()) fail('退款分配缺少冻结分类路径', 'refundAllocations');
    const category = await getEntity<Category>(driver, TABLES.categories, allocation.categoryId);
    if (!category || category.isDeleted) fail('退款分配引用的冻结分类不存在', 'refundAllocations');
    const value = decimal(allocation.amount, '退款分配金额', 'refundAllocations');
    if (!value.gt(0)) fail('退款分配金额必须大于 0', 'refundAllocations');
    total = total.plus(value);
  }
  if (!total.eq(snapshot.transaction.refundAppliedAmount ?? snapshot.transaction.amount)) {
    fail('退款分配合计必须等于退款冲减金额', 'refundAllocations');
  }
}

export async function validateConversionAggregateSnapshot(
  driver: SqlDriver,
  chain: ConversionChain,
  steps: ConversionStep[],
  options: { allowInactiveReferences?: boolean } = {},
): Promise<ConversionChain> {
  const normalized = normalizeDomainEntity('conversion_chain', chain);
  const previous = await getEntity<ConversionChain>(driver, TABLES.conversionChains, chain.id);
  const oldSteps = previous ? await driver.all<Record<string, unknown>>('SELECT * FROM conversion_steps WHERE chain_id = ?', [chain.id]) : [];
  try {
    assertConversionShape(normalized, steps);
  } catch (error) {
    fail(error instanceof Error ? error.message : '资产转换链路无效', 'steps');
  }
  await activeAsset(driver, normalized.baseCurrencyAssetId, 'baseCurrencyAssetId', options.allowInactiveReferences || previous?.baseCurrencyAssetId === normalized.baseCurrencyAssetId);
  const referencedIds = new Set(steps.flatMap((s) => [s.accountFromId, s.accountToId, ...(s.fees ?? []).map((f) => f.accountId)]).filter(Boolean));
  for (const id of referencedIds) {
    const account = await getEntity<Account>(driver, TABLES.accounts, id!);
    if (account && steps.some((s) => (s.accountFromId === id && s.fromAssetId === account.openingAssetId) || (s.accountToId === id && s.toAssetId === account.openingAssetId) || (s.fees ?? []).some((f) => f.accountId === id && f.assetId === account.openingAssetId)) && accountBalanceTiming(account, normalized) === 'unknown') fail('请补充准确的转换时间，以确认与账户余额起点的先后顺序', 'time');
  }
  const orderedSteps = [...steps].sort((left, right) => left.order - right.order);
  for (const [index, step] of orderedSteps.entries()) {
    const old = oldSteps.find((row) => row['id'] === step.id);
    const from = await activeAsset(driver, step.fromAssetId, `steps.${index}.fromAssetId`, options.allowInactiveReferences || old?.['from_asset_id'] === step.fromAssetId);
    const to = await activeAsset(driver, step.toAssetId, `steps.${index}.toAssetId`, options.allowInactiveReferences || old?.['to_asset_id'] === step.toAssetId);
    if (decimalPlaces(step.fromAmount) > from.decimals || decimalPlaces(step.toAmount) > to.decimals) {
      fail(`步骤 ${index + 1} 的金额精度超过资产限制`, 'steps');
    }
    if (step.accountFromId) {
      await activeAccount(driver, step.accountFromId, `steps.${index}.accountFromId`, options.allowInactiveReferences || old?.['account_from_id'] === step.accountFromId);
    }
    if (step.accountToId) {
      await activeAccount(driver, step.accountToId, `steps.${index}.accountToId`, options.allowInactiveReferences || old?.['account_to_id'] === step.accountToId);
    }
    for (const fee of step.fees ?? []) {
      const oldFees = JSON.parse(String(old?.['fees_json'] ?? '[]')) as NonNullable<ConversionStep['fees']>;
      const oldFee = oldFees.find((row) => row.id === fee.id);
      const asset = await activeAsset(driver, fee.assetId, `steps.${index}.fees`, options.allowInactiveReferences || oldFee?.assetId === fee.assetId);
      if (!decimal(fee.amount, '手续费', `steps.${index}.fees`).gt(0) || decimalPlaces(fee.amount) > asset.decimals) {
        fail(`步骤 ${index + 1} 手续费金额无效`, `steps.${index}.fees`);
      }
      if (fee.accountId) {
        await activeAccount(driver, fee.accountId, `steps.${index}.fees.accountId`, options.allowInactiveReferences || oldFee?.accountId === fee.accountId);
      }
    }
  }
  return normalized;
}

export async function validateReconciliationAggregateSnapshot(
  driver: SqlDriver,
  session: ReconciliationSession,
  items: ReconciliationItem[],
  options: { allowInactiveReferences?: boolean } = {},
): Promise<void> {
  const account = await activeAccount(driver, session.accountId, 'accountId', options.allowInactiveReferences);
  if (isLegacyExternalAccount(account)) fail('请选择资金账户进行对账', 'accountId');
  const asset = await activeAsset(driver, session.assetId, 'assetId', options.allowInactiveReferences);
  normalizeOccurrence({ date: session.statementDate, timePrecision: 'day' });
  for (const field of ['statementBalance', 'openingBalance', 'selectedTotal', 'clearedBalance', 'difference'] as const) {
    decimal(session[field], '对账金额', field);
    if (decimalPlaces(session[field]) > asset.decimals) fail('对账金额超过币种精度', field);
  }
  if (session.conversionTotal !== undefined) {
    decimal(session.conversionTotal, '资产转换对账金额', 'conversionTotal');
    if (decimalPlaces(session.conversionTotal) > asset.decimals) fail('资产转换对账金额超过币种精度', 'conversionTotal');
  }
  if (session.status !== 'open' && session.status !== 'closed') fail('对账状态无效', 'status');
  if (session.status === 'closed' && !session.closedAt) fail('已关闭对账缺少关闭时间', 'closedAt');
  const seen = new Set<string>();
  let selectedTotal = D(0);
  let hasAdjustment = false;
  const activeItems = items.filter((row) => !row.isDeleted);
  for (const item of activeItems) {
    if (item.reconciliationId !== session.id || item.accountId !== session.accountId || item.assetId !== session.assetId) {
      fail('对账项目与对账批次的账户或币种不一致', 'items');
    }
    if (seen.has(item.transactionId)) fail('同一流水不能重复加入对账', 'items');
    seen.add(item.transactionId);
    if (item.previousStatus !== 'pending' && item.previousStatus !== 'cleared') {
      fail('对账项目的原流水状态无效', 'items');
    }
    const itemAmount = decimal(item.postingAmount, '对账项目金额', 'items');
    if (decimalPlaces(item.postingAmount) > asset.decimals) fail('对账项目金额超过币种精度', 'items');
    const transaction = await getEntity<Transaction>(driver, TABLES.transactions, item.transactionId);
    if (!transaction || transaction.isDeleted || transaction.recordState === 'voided') fail('对账项目引用的流水不存在或已作废', 'items');
    if (transaction.date > session.statementDate) fail('对账项目日期晚于账单截止日', 'items');
    const actualPosting = accountTransactionPostings(transaction, [account])
      .filter((posting) => posting.accountId === session.accountId && posting.assetId === session.assetId)
      .reduce((total, posting) => total.plus(posting.amount), D(0));
    if (!itemAmount.eq(actualPosting)) fail('对账项目金额与流水实际过账金额不一致', 'items');
    if (item.transactionId === session.adjustmentTransactionId) {
      hasAdjustment = true;
      if (transaction.type !== 'adjustment' || transaction.reconciliationSessionId !== session.id) {
        fail('对账调整流水与对账批次不一致', 'adjustmentTransactionId');
      }
    }
    selectedTotal = selectedTotal.plus(itemAmount);
  }
  if (session.adjustmentTransactionId && !hasAdjustment) fail('对账批次缺少对应的调整项目', 'adjustmentTransactionId');
  selectedTotal = selectedTotal.plus(session.conversionTotal ?? 0);
  if (!selectedTotal.eq(session.selectedTotal)) fail('已选流水合计（含资产转换）与对账项目不一致', 'selectedTotal');
  const expectedCleared = D(session.openingBalance).plus(selectedTotal);
  if (!expectedCleared.eq(session.clearedBalance)) fail('清算余额必须等于期初余额加已选流水合计', 'clearedBalance');
  const expectedDifference = D(session.statementBalance).minus(expectedCleared);
  if (!expectedDifference.eq(session.difference)) fail('对账差额必须等于账单余额减清算余额', 'difference');
  if (session.status === 'closed' && !expectedDifference.isZero()) fail('差额不为零时不能关闭对账', 'difference');
}

/** Validate one reconciliation from the database's current (final) state. */
export async function validateStoredReconciliationAggregate(
  driver: SqlDriver,
  reconciliationId: string,
  options: { allowInactiveReferences?: boolean } = {},
): Promise<void> {
  const snapshot = await reconciliationAggregateFromDriver(driver, reconciliationId);
  if (snapshot) {
    await validateReconciliationAggregateSnapshot(driver, snapshot.session, snapshot.items, options);
  }
}

