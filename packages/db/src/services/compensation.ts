import {
  D,
  prepareFixedOperatingEvent,
  parseFixedOperatingCost,
  newId,
  canonicalJson,
  type ConversionStep,
  type BudgetCategory,
  type ScheduledTransaction,
  type TransactionSavedView,
  type FixedAssetGoal,
  type FixedAssetUsageLog,
  type FixedAssetUsageMetric,
  type BaseEntity,
  type Collection,
} from '@zichan/core';
import { ConcurrencyError, type SqlLedgerStore } from '../repository.js';
import type { BusinessCompensationRecord, CompensationEntityState } from '../business-compensation.js';
import { DomainValidationError } from '../domain-errors.js';
import { validation } from './shared.js';

// ─────────────────────────── operational record compensation ───────────────────────────

type CompensationCollection = Collection<BaseEntity>;

function collectionForCompensation(store: SqlLedgerStore, entityType: string): CompensationCollection | null {
  const collections: Record<string, unknown> = {
    conversion_operation: store.conversionOperations,
    cost_basis_opening: store.costBasisOpenings,
    asset: store.assets,
    account: store.accounts,
    setting: store.settings,
    conversion_chain: store.conversionChains,
    lot: store.lots,
    lot_consumption: store.lotConsumptions,
    price_mark: store.priceMarks,
    dca_plan: store.dcaPlans,
    dca_execution: store.dcaExecutions,
    game: store.games,
    game_account: store.gameAccounts,
    game_season: store.gameSeasons,
    game_record: store.gameRecords,
    game_cashflow_link: store.gameCashflowLinks,
    fixed_asset: store.fixedAssets,
    fixed_asset_category: store.fixedAssetCategories,
    fixed_asset_event: store.fixedAssetEvents,
    fixed_asset_cashflow_link: store.fixedAssetCashflowLinks,
    fixed_asset_usage_metric: store.fixedAssetUsageMetrics,
    fixed_asset_usage_log: store.fixedAssetUsageLogs,
    fixed_asset_consumable: store.fixedAssetConsumables,
    fixed_asset_goal: store.fixedAssetGoals,
    attachment: store.attachments,
    category: store.categories,
    transaction_tag: store.transactionTags,
    transaction_location: store.transactionLocations,
    payee: store.payees,
    transaction: store.transactions,
    transaction_split: store.transactionSplits,
    refund_allocation: store.refundAllocations,
    budget_category: store.budgetCategories,
    scheduled_transaction: store.scheduledTransactions,
    scheduled_execution: store.scheduledExecutions,
    calendar_entry: store.calendarEntries, calendar_occurrence_state: store.calendarOccurrenceStates,
    transaction_template: store.transactionTemplates,
    transaction_saved_view: store.transactionSavedViews,
    reconciliation_session: store.reconciliationSessions,
    reconciliation_item: store.reconciliationItems,
  };
  return (collections[entityType] as CompensationCollection | undefined) ?? null;
}

// canonicalJson is imported from @zichan/core (crypto.ts) — both implementations
// filter undefined values and sort keys, so they are functionally identical.

function aggregateKeysForCompensation(states: CompensationEntityState[]): Set<string> {
  const keys = new Set<string>();
  for (const state of states) {
    if (state.entityType === 'fixed_asset_event' && (state.before?.['type'] === 'operating_cost' || state.after?.['type'] === 'operating_cost')) {
      const id = state.before?.['fixedAssetId'] ?? state.after?.['fixedAssetId'];
      if (typeof id === 'string') keys.add(`fixed_operating:${id}`);
    }
    if (state.entityType === 'transaction') keys.add(`transaction:${state.entityId}`);
    if (state.entityType === 'transaction_split') {
      const id = state.before?.['transactionId'] ?? state.after?.['transactionId'];
      if (typeof id === 'string') keys.add(`transaction:${id}`);
    }
    if (state.entityType === 'refund_allocation') {
      const id = state.before?.['refundTransactionId'] ?? state.after?.['refundTransactionId'];
      if (typeof id === 'string') keys.add(`transaction:${id}`);
    }
    if (state.entityType === 'reconciliation_session') keys.add(`reconciliation:${state.entityId}`);
    if (state.entityType === 'reconciliation_item') {
      const id = state.before?.['reconciliationId'] ?? state.after?.['reconciliationId'];
      if (typeof id === 'string') keys.add(`reconciliation:${id}`);
    }
  }
  return keys;
}

async function assertCompensationCurrent(
  store: SqlLedgerStore,
  state: CompensationEntityState,
): Promise<void> {
  if (state.entityType === 'conversion_chain_steps') {
    const expected = Array.isArray(state.after?.['steps']) ? state.after['steps'] : [];
    const current = await store.listStepsByChain(state.entityId);
    if (canonicalJson(current) !== canonicalJson(expected)) {
      validation(`资产转换 ${state.entityId} 的步骤后来发生了变化，不能整批撤销`);
    }
    return;
  }
  const collection = collectionForCompensation(store, state.entityType);
  if (!collection) validation(`撤销记录包含不支持的实体类型：${state.entityType}`);
  const current = await collection.get(state.entityId);
  const expectedVersion = Number(state.after?.['version']);
  if (!current || !Number.isSafeInteger(expectedVersion) || current.version !== expectedVersion) {
    validation(`${state.entityType} ${state.entityId} 后来发生了变化，不能整批撤销`);
  }
}

async function applyCompensationState(
  store: SqlLedgerStore,
  state: CompensationEntityState,
): Promise<void> {
  if (state.entityType === 'conversion_chain_steps') {
    if (!state.before) return;
    const chain = await store.conversionChains.get(state.entityId);
    if (!chain || chain.isDeleted) return;
    const steps = Array.isArray(state.before['steps'])
      ? state.before['steps'].map((row) => ({ ...(row as ConversionStep), chainId: state.entityId }))
      : [];
    await store.saveChainWithSteps({ ...chain, version: chain.version }, steps);
    return;
  }
  const collection = collectionForCompensation(store, state.entityType);
  if (!collection) validation(`撤销记录包含不支持的实体类型：${state.entityType}`);
  const current = await collection.get(state.entityId);
  if (!current) validation(`${state.entityType} ${state.entityId} 不存在，不能撤销`);
  if (!state.before) {
    if (!current.isDeleted) await collection.remove(current.id, current.version);
    return;
  }
  await collection.put({
    ...(state.before as unknown as BaseEntity),
    id: state.entityId,
    version: current.version,
  });
}

async function assertCompensationAggregates(
  store: SqlLedgerStore,
  keys: Set<string>,
): Promise<void> {
  for (const key of keys) {
    const separator = key.indexOf(':');
    const type = key.slice(0, separator);
    const id = key.slice(separator + 1);
    if (type === 'fixed_operating') {
      const asset = await store.fixedAssets.get(id);
      const currency = asset ? await store.assets.get(asset.baseCurrencyAssetId) : null;
      const events = await store.fixedAssetEvents.list({ where: { fixedAssetId: id } });
      for (const event of events.filter((row) => !row.isDeleted && row.type === 'operating_cost')) {
        try {
          const prepared = prepareFixedOperatingEvent(event, events, currency?.decimals ?? 2);
          const data = parseFixedOperatingCost(event.operatingCostJson)!;
          if (!D(prepared.amountBase).eq(event.amountBase) || parseFixedOperatingCost(prepared.operatingCostJson)!.quantity !== data.quantity) throw new Error('后续用量会改变');
        } catch (error) { validation(`后续计量记录依赖此操作，不能直接撤销：${error instanceof Error ? error.message : '计量历史无效'}`); }
      }
    } else if (type === 'transaction') {
      const transaction = await store.transactions.get(id);
      const splits = await store.transactionSplits.list({ where: { transactionId: id } });
      const refundAllocations = await store.refundAllocations.list({ where: { refundTransactionId: id } });
      if (transaction && !transaction.isDeleted) {
        await store.assertTransactionAggregate({ transaction, splits, refundAllocations });
      } else if (splits.length || refundAllocations.length) {
        validation(`流水 ${id} 已删除但仍保留活动拆分或退款分配`);
      }
    } else if (type === 'reconciliation') {
      const session = await store.reconciliationSessions.get(id);
      const items = await store.reconciliationItems.list({ where: { reconciliationId: id } });
      if (session && !session.isDeleted) await store.assertReconciliationAggregate(session, items);
      else if (items.length) validation(`对账批次 ${id} 已删除但仍保留活动项目`);
    }
  }
}

async function applyBusinessCompensationStates(
  store: SqlLedgerStore,
  compensation: BusinessCompensationRecord,
): Promise<void> {
  for (const state of compensation.payload.states) await assertCompensationCurrent(store, state);
  const writeKeys = compensation.payload.states
    .filter((state) => state.entityType !== 'conversion_chain_steps')
    .map((state) => `${state.entityType}:${state.entityId}`);
  const deleteKeys = compensation.payload.states
    .filter((state) => !state.before || state.before['isDeleted'] === true)
    .map((state) => `${state.entityType}:${state.entityId}`);
  const aggregateKeys = aggregateKeysForCompensation(compensation.payload.states);
  await store.withValidatedRestore(writeKeys, deleteKeys, (restoreStore) =>
    restoreStore.withPrevalidatedAggregates(aggregateKeys, async (aggregateStore) => {
      const ordered = [...compensation.payload.states].sort((left, right) => right.sequence - left.sequence);
      for (const state of ordered) await applyCompensationState(aggregateStore, state);
      await assertCompensationAggregates(aggregateStore, aggregateKeys);
    }));
}

export interface BusinessCompensationInspection {
  reversible: boolean;
  affectedEntities: { entityType: string; entityId: string }[];
  blocker?: string;
}

class CompensationInspectionRollback extends Error {}

/** Run the complete compensation in a rollback-only transaction without changing its status. */
export async function inspectBusinessCompensation(
  store: SqlLedgerStore,
  compensationId: string,
): Promise<BusinessCompensationInspection> {
  const compensation = await store.getBusinessCompensation(compensationId);
  if (!compensation) return { reversible: false, affectedEntities: [], blocker: '撤销记录不存在' };
  if (compensation.status !== 'pending') {
    return {
      reversible: false,
      affectedEntities: compensation.affectedEntities,
      blocker: compensation.status === 'applied' ? '该操作已经撤销' : compensation.error ?? '该操作已不可撤销',
    };
  }
  try {
    await store.transaction(async (transactionStore) => {
      await applyBusinessCompensationStates(transactionStore, compensation);
      throw new CompensationInspectionRollback();
    });
  } catch (error) {
    if (error instanceof CompensationInspectionRollback) {
      return { reversible: true, affectedEntities: compensation.affectedEntities };
    }
    return {
      reversible: false,
      affectedEntities: compensation.affectedEntities,
      blocker: error instanceof Error ? error.message : String(error),
    };
  }
  return { reversible: false, affectedEntities: compensation.affectedEntities, blocker: '撤销预检没有完成' };
}

export async function undoBusinessCompensation(
  store: SqlLedgerStore,
  compensationId: string,
): Promise<BusinessCompensationRecord> {
  const compensation = await store.getBusinessCompensation(compensationId);
  if (!compensation) validation('撤销记录不存在');
  if (compensation.status !== 'pending') validation(compensation.status === 'applied' ? '该操作已经撤销' : '该操作已不可撤销');
  const batchId = newId();
  await store.createAuditBatch({
    id: batchId,
    type: 'user',
    label: `撤销：${compensation.label}`,
    entityCount: compensation.payload.states.length,
    summary: `补偿 ${compensation.affectedEntities.length} 个对象`,
  });
  let transactionCommitted = false;
  try {
    await store.withAuditContext(
      { batchId, source: 'local' },
      (scoped) => scoped.transaction(async (transactionStore) => {
        await applyBusinessCompensationStates(transactionStore, compensation);
        await transactionStore.markBusinessCompensation(compensation.id, 'applied', {
          appliedAt: new Date().toISOString(),
          appliedBatchId: batchId,
        });
      }),
    );
    transactionCommitted = true;
    const entityCount = (await store.operationLog({ batchId })).length;
    await store.finishAuditBatch(batchId, { entityCount, appliedCount: entityCount, outcome: 'applied' });
  } catch (error) {
    // The status changes to `applied` in the same transaction as the inverse
    // writes. `withAuditContext` can still fail while sealing the sync commit
    // after SQLite has committed, so confirm the durable status before ever
    // writing `pending` again. Otherwise a retry could apply the inverse twice.
    if (!transactionCommitted) {
      try {
        transactionCommitted = (await store.getBusinessCompensation(compensation.id))?.status === 'applied';
      } catch {
        // If durable state cannot be read, leave it untouched. Retrying the
        // status write under uncertainty is less safe than surfacing the error.
        throw error;
      }
    }
    if (transactionCommitted) throw error;
    const message = error instanceof Error ? error.message : String(error);
    const deterministic = error instanceof DomainValidationError || error instanceof ConcurrencyError;
    await store.markBusinessCompensation(compensation.id, deterministic ? 'blocked' : 'pending', { error: message });
    await store.finishAuditBatch(batchId, {
      entityCount: 0,
      appliedCount: 0,
      outcome: 'invalid',
      summary: message,
    });
    throw error;
  }
  return (await store.getBusinessCompensation(compensation.id))!;
}

export interface DeletedBudgetCategoryCompensation {
  entity: BudgetCategory;
  deletedVersion: number;
}

export interface DeletedSavedViewCompensation {
  entity: TransactionSavedView;
  deletedVersion: number;
}

export interface DeletedFixedUsageLogCompensation {
  entity: FixedAssetUsageLog;
  deletedVersion: number;
}

export interface EntityStateCompensation<T> {
  before: T;
  changedVersion: number;
}

export async function deleteBudgetCategory(
  store: SqlLedgerStore,
  id: string,
  expectedVersion: number,
): Promise<DeletedBudgetCategoryCompensation> {
  const entity = await store.budgetCategories.get(id);
  if (!entity || entity.isDeleted) validation('预算不存在');
  if (entity.version !== expectedVersion) validation('预算已在其他窗口被修改，请刷新后重试');
  await store.runInAuditBatch('删除预算并生成撤销点', (transactionStore) =>
    transactionStore.budgetCategories.remove(id, expectedVersion));
  const deleted = await store.budgetCategories.get(id);
  return { entity, deletedVersion: deleted?.version ?? expectedVersion + 1 };
}

export async function restoreDeletedBudgetCategory(
  store: SqlLedgerStore,
  compensation: DeletedBudgetCategoryCompensation,
): Promise<BudgetCategory> {
  return store.runInAuditBatch('撤销删除预算', async (transactionStore) => {
    const current = await transactionStore.budgetCategories.get(compensation.entity.id);
    if (!current?.isDeleted || current.version !== compensation.deletedVersion) {
      validation('预算删除后又发生了变化，不能直接撤销');
    }
    return transactionStore.budgetCategories.put({
      ...compensation.entity,
      version: current.version,
      isDeleted: false,
    });
  });
}

export async function deleteTransactionSavedView(
  store: SqlLedgerStore,
  id: string,
  expectedVersion: number,
): Promise<DeletedSavedViewCompensation> {
  const entity = await store.transactionSavedViews.get(id);
  if (!entity || entity.isDeleted) validation('保存筛选不存在');
  if (entity.version !== expectedVersion) validation('保存筛选已在其他窗口被修改，请刷新后重试');
  await store.runInAuditBatch('删除保存筛选并生成撤销点', (transactionStore) =>
    transactionStore.transactionSavedViews.remove(id, expectedVersion));
  const deleted = await store.transactionSavedViews.get(id);
  return { entity, deletedVersion: deleted?.version ?? expectedVersion + 1 };
}

export async function restoreDeletedTransactionSavedView(
  store: SqlLedgerStore,
  compensation: DeletedSavedViewCompensation,
): Promise<TransactionSavedView> {
  return store.runInAuditBatch('撤销删除保存筛选', async (transactionStore) => {
    const current = await transactionStore.transactionSavedViews.get(compensation.entity.id);
    if (!current?.isDeleted || current.version !== compensation.deletedVersion) {
      validation('保存筛选删除后又发生了变化，不能直接撤销');
    }
    return transactionStore.transactionSavedViews.put({
      ...compensation.entity,
      version: current.version,
      isDeleted: false,
    });
  });
}

export async function archiveScheduledTransaction(
  store: SqlLedgerStore,
  id: string,
  expectedVersion: number,
): Promise<EntityStateCompensation<ScheduledTransaction>> {
  const before = await store.scheduledTransactions.get(id);
  if (!before || before.isDeleted) validation('定期交易不存在');
  if (before.version !== expectedVersion) validation('定期交易已在其他窗口被修改，请刷新后重试');
  const changed = await store.runInAuditBatch('停用定期交易', (transactionStore) =>
    transactionStore.scheduledTransactions.put({
      ...before,
      status: 'paused',
      autoCreate: false,
    }));
  return { before, changedVersion: changed.version };
}

export async function restoreScheduledTransactionState(
  store: SqlLedgerStore,
  compensation: EntityStateCompensation<ScheduledTransaction>,
): Promise<ScheduledTransaction> {
  return store.runInAuditBatch('撤销停用定期交易', async (transactionStore) => {
    const current = await transactionStore.scheduledTransactions.get(compensation.before.id);
    if (!current || current.isDeleted || current.version !== compensation.changedVersion) {
      validation('定期交易停用后又发生了变化，不能直接撤销');
    }
    return transactionStore.scheduledTransactions.put({
      ...compensation.before,
      version: current.version,
    });
  });
}

export async function archiveFixedUsageMetric(
  store: SqlLedgerStore,
  id: string,
  expectedVersion: number,
): Promise<EntityStateCompensation<FixedAssetUsageMetric>> {
  const before = await store.fixedAssetUsageMetrics.get(id);
  if (!before || before.isDeleted) validation('使用指标不存在');
  if (before.version !== expectedVersion) validation('使用指标已在其他窗口被修改，请刷新后重试');
  const changed = await store.runInAuditBatch('停用物品使用指标', (transactionStore) =>
    transactionStore.fixedAssetUsageMetrics.put({ ...before, isActive: false, isPrimary: false }));
  return { before, changedVersion: changed.version };
}

export async function restoreFixedUsageMetricState(
  store: SqlLedgerStore,
  compensation: EntityStateCompensation<FixedAssetUsageMetric>,
): Promise<FixedAssetUsageMetric> {
  return store.runInAuditBatch('撤销停用物品使用指标', async (transactionStore) => {
    const current = await transactionStore.fixedAssetUsageMetrics.get(compensation.before.id);
    if (!current || current.isDeleted || current.version !== compensation.changedVersion) {
      validation('使用指标停用后又发生了变化，不能直接撤销');
    }
    return transactionStore.fixedAssetUsageMetrics.put({
      ...compensation.before,
      version: current.version,
    });
  });
}

export async function deleteFixedUsageLog(
  store: SqlLedgerStore,
  id: string,
  expectedVersion: number,
): Promise<DeletedFixedUsageLogCompensation> {
  const entity = await store.fixedAssetUsageLogs.get(id);
  if (!entity || entity.isDeleted) validation('使用记录不存在');
  if (entity.version !== expectedVersion) validation('使用记录已在其他窗口被修改，请刷新后重试');
  await store.runInAuditBatch('删除物品使用记录并生成撤销点', (transactionStore) =>
    transactionStore.fixedAssetUsageLogs.remove(id, expectedVersion));
  const deleted = await store.fixedAssetUsageLogs.get(id);
  return { entity, deletedVersion: deleted?.version ?? expectedVersion + 1 };
}

export async function restoreDeletedFixedUsageLog(
  store: SqlLedgerStore,
  compensation: DeletedFixedUsageLogCompensation,
): Promise<FixedAssetUsageLog> {
  return store.runInAuditBatch('撤销删除物品使用记录', async (transactionStore) => {
    const current = await transactionStore.fixedAssetUsageLogs.get(compensation.entity.id);
    if (!current?.isDeleted || current.version !== compensation.deletedVersion) {
      validation('使用记录删除后又发生了变化，不能直接撤销');
    }
    return transactionStore.fixedAssetUsageLogs.put({
      ...compensation.entity,
      version: current.version,
      isDeleted: false,
    });
  });
}

export async function cancelFixedAssetGoal(
  store: SqlLedgerStore,
  id: string,
  expectedVersion: number,
): Promise<EntityStateCompensation<FixedAssetGoal>> {
  const before = await store.fixedAssetGoals.get(id);
  if (!before || before.isDeleted) validation('成本目标不存在');
  if (before.version !== expectedVersion) validation('成本目标已在其他窗口被修改，请刷新后重试');
  const changed = await store.runInAuditBatch('取消物品成本目标', (transactionStore) =>
    transactionStore.fixedAssetGoals.put({ ...before, status: 'cancelled' }));
  return { before, changedVersion: changed.version };
}

export async function restoreFixedAssetGoalState(
  store: SqlLedgerStore,
  compensation: EntityStateCompensation<FixedAssetGoal>,
): Promise<FixedAssetGoal> {
  return store.runInAuditBatch('撤销取消物品成本目标', async (transactionStore) => {
    const current = await transactionStore.fixedAssetGoals.get(compensation.before.id);
    if (!current || current.isDeleted || current.version !== compensation.changedVersion) {
      validation('成本目标取消后又发生了变化，不能直接撤销');
    }
    return transactionStore.fixedAssetGoals.put({
      ...compensation.before,
      version: current.version,
    });
  });
}

