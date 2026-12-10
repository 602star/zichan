import {
  type Account,
  type Asset,
  type Category,
  type FixedAsset,
  type FixedAssetCategory,
  type Game,
  type GameAccount,
  type GameSeason,
  type Payee,
  type ReconciliationItem,
  type ReconciliationSession,
  type Transaction,
  type TransactionLocation,
  type TransactionTag,
} from '@zichan/core';
import { type SqlLedgerStore } from '../repository.js';
import { categoryPath, reconcileFixedAssetStatus, validation } from './shared.js';

// ─────────────────────────── master-data lifecycle ───────────────────────────

export type MasterDataKind =
  | 'category'
  | 'account'
  | 'payee'
  | 'fixed_category'
  | 'tag'
  | 'location'
  | 'asset'
  | 'game'
  | 'game_account'
  | 'game_season'
  | 'fixed_asset';

export interface MasterDataImpact {
  kind: MasterDataKind;
  sourceId: string;
  targetId?: string;
  references: Record<string, number>;
  total: number;
  blockedReasons: string[];
}

export interface ArchivedMasterDataCompensation {
  kind: MasterDataKind;
  source: import('@zichan/core').BaseEntity;
  archivedVersion: number;
}

function transactionDependenciesFirst(left: Transaction, right: Transaction): number {
  return Number(left.type === 'refund') - Number(right.type === 'refund');
}

async function migrateReconciliations(
  store: SqlLedgerStore,
  dimension: 'account' | 'asset',
  sourceId: string,
  targetId: string,
): Promise<void> {
  const sessions = (await store.reconciliationSessions.list()).filter((session) =>
    dimension === 'account' ? session.accountId === sourceId : session.assetId === sourceId);
  for (const session of sessions) {
    const items = await store.reconciliationItems.list({ where: { reconciliationId: session.id } });
    const nextSession: ReconciliationSession = dimension === 'account'
      ? { ...session, accountId: targetId }
      : { ...session, assetId: targetId };
    const nextItems: ReconciliationItem[] = items.map((item) => dimension === 'account'
      ? { ...item, accountId: targetId }
      : { ...item, assetId: targetId });
    await store.assertReconciliationAggregate(nextSession, nextItems);
    await store.withPrevalidatedAggregates([`reconciliation:${session.id}`], async (aggregateStore) => {
      await aggregateStore.reconciliationSessions.put(nextSession);
      for (const item of nextItems) await aggregateStore.reconciliationItems.put(item);
    });
  }
}

function count(rows: unknown[]): number {
  return rows.length;
}

export async function previewMasterDataChange(
  store: SqlLedgerStore,
  kind: MasterDataKind,
  sourceId: string,
  targetId?: string,
): Promise<MasterDataImpact> {
  const references: Record<string, number> = {};
  const blockedReasons: string[] = [];
  if (targetId === sourceId) blockedReasons.push('合并目标不能是原记录本身');

  if (kind === 'category') {
    const source = await store.categories.get(sourceId);
    const target = targetId ? await store.categories.get(targetId) : null;
    if (!source || source.isDeleted) blockedReasons.push('原分类不存在');
    if (targetId && (!target || target.isDeleted || !target.isActive)) blockedReasons.push('目标分类不存在或已归档');
    if (source && target) {
      if (source.type !== target.type) blockedReasons.push('分类合并必须保持收入/支出类型一致');
      if (!!source.parentId !== !!target.parentId) blockedReasons.push('一级分类和二级分类不能互相合并');
    }
    references.children = await store.categories.count({ where: { parentId: sourceId } });
    references.transactions = await store.transactions.count({ where: { category: sourceId } });
    references.splits = await store.transactionSplits.count({ where: { category: sourceId } });
    references.refundAllocations = await store.refundAllocations.count({ where: { categoryId: sourceId } });
    references.budgets = await store.budgetCategories.count({ where: { category: sourceId } });
    references.schedules = await store.scheduledTransactions.count({ where: { category: sourceId } });
    references.templates = await store.transactionTemplates.count({ where: { category: sourceId } });
    references.payeeDefaults = await store.payees.count({ where: { defaultCategory: sourceId } });
    const children = await store.categories.list({ where: { parentId: sourceId } });
    if (!targetId && children.some((row) => row.isActive)) blockedReasons.push('一级分类仍有启用的二级分类，请先归档子分类');
    if (source?.parentId && target?.parentId && source.parentId !== target.parentId) {
      const duplicate = await store.categories.list({ where: { parentId: target.parentId } });
      if (duplicate.some((row) => row.id !== source.id && row.name.trim().toLowerCase() === source.name.trim().toLowerCase())) {
        blockedReasons.push('目标一级分类下已有同名二级分类');
      }
    }
  } else if (kind === 'account') {
    const source = await store.accounts.get(sourceId);
    const target = targetId ? await store.accounts.get(targetId) : null;
    if (!source || source.isDeleted) blockedReasons.push('原账户不存在');
    if (targetId && (!target || target.isDeleted || target.isActive === false)) blockedReasons.push('目标账户不存在或已归档');
    references.transactions = count((await store.transactions.list()).filter((row) => row.accountId === sourceId || row.transferAccountId === sourceId));
    references.schedules = count((await store.scheduledTransactions.list()).filter((row) => row.accountId === sourceId || row.transferAccountId === sourceId));
    references.templates = await store.transactionTemplates.count({ where: { accountId: sourceId } });
    references.payeeDefaults = await store.payees.count({ where: { defaultAccountId: sourceId } });
    references.reconciliations = await store.reconciliationSessions.count({ where: { accountId: sourceId } });
    // 需要额外加载 closed 状态判断，但 count 不支持 status 过滤，改用 list 加载带 where
    const closedSessions = (await store.reconciliationSessions.list({ where: { accountId: sourceId } })).filter((row) => row.status === 'closed');
    if (targetId && closedSessions.length) blockedReasons.push(`账户包含 ${closedSessions.length} 个已关闭对账批次，只能归档，不能普通合并`);
    let conversionRefs = 0;
    const previewChains = await store.conversionChains.list();
    const previewStepsByChain = await store.listStepsByChains(previewChains.map((c) => c.id));
    for (const chain of previewChains) {
      const steps = previewStepsByChain.get(chain.id) ?? [];
      conversionRefs += steps.filter((step) => step.accountFromId === sourceId || step.accountToId === sourceId || step.fees?.some((fee) => fee.accountId === sourceId)).length;
    }
    references.conversionSteps = conversionRefs;
    references.gameCashflows = await store.gameCashflowLinks.count({ where: { accountId: sourceId } });
  } else if (kind === 'payee') {
    const source = await store.payees.get(sourceId);
    const target = targetId ? await store.payees.get(targetId) : null;
    if (!source || source.isDeleted) blockedReasons.push('原商户不存在');
    if (targetId && (!target || target.isDeleted || !target.isActive)) blockedReasons.push('目标商户不存在或已归档');
    references.transactions = await store.transactions.count({ where: { payeeId: sourceId } });
    references.schedules = await store.scheduledTransactions.count({ where: { payeeId: sourceId } });
    references.templates = await store.transactionTemplates.count({ where: { payeeId: sourceId } });
  } else if (kind === 'fixed_category') {
    const source = await store.fixedAssetCategories.get(sourceId);
    const target = targetId ? await store.fixedAssetCategories.get(targetId) : null;
    if (!source || source.isDeleted) blockedReasons.push('原物品分类不存在');
    if (targetId && (!target || target.isDeleted || !target.isActive)) blockedReasons.push('目标物品分类不存在或已归档');
    if (source && target && !!source.parentId !== !!target.parentId) blockedReasons.push('一级分类和二级分类不能互相合并');
    references.children = await store.fixedAssetCategories.count({ where: { parentId: sourceId } });
    references.fixedAssets = await store.fixedAssets.count({ where: { categoryId: sourceId } });
    if (!targetId && references.children > 0) blockedReasons.push('一级分类仍有二级分类，请先归档子分类');
  } else if (kind === 'tag') {
    const source = await store.transactionTags.get(sourceId);
    const target = targetId ? await store.transactionTags.get(targetId) : null;
    if (!source || source.isDeleted) blockedReasons.push('原标签不存在');
    if (targetId && (!target || target.isDeleted || !target.isActive)) blockedReasons.push('目标标签不存在或已归档');
    references.transactions = count((await store.transactions.list()).filter((row) => row.tagIds?.includes(sourceId)));
    references.templates = count((await store.transactionTemplates.list()).filter((row) => row.tagIds?.includes(sourceId)));
  } else if (kind === 'location') {
    const source = await store.transactionLocations.get(sourceId);
    const target = targetId ? await store.transactionLocations.get(targetId) : null;
    if (!source || source.isDeleted) blockedReasons.push('原地点不存在');
    if (targetId && (!target || target.isDeleted || !target.isActive)) blockedReasons.push('目标地点不存在或已归档');
    references.transactions = await store.transactions.count({ where: { locationId: sourceId } });
    references.templates = await store.transactionTemplates.count({ where: { locationId: sourceId } });
  } else if (kind === 'asset') {
    const source = await store.assets.get(sourceId);
    const target = targetId ? await store.assets.get(targetId) : null;
    if (!source || source.isDeleted) blockedReasons.push('原资产不存在');
    if (targetId && (!target || target.isDeleted || !target.isActive)) blockedReasons.push('目标资产不存在或已归档');
    if (source && target && (source.type !== target.type || source.decimals !== target.decimals)) {
      blockedReasons.push('资产合并必须保持资产类型和小数精度一致');
    }
    if (targetId) {
      const activeFrozenRefunds = (await store.transactions.list()).filter((row) =>
        row.type === 'refund'
        && row.recordState !== 'voided'
        && row.refundAppliedAssetId === sourceId);
      if (activeFrozenRefunds.length) {
        blockedReasons.push(`资产包含 ${activeFrozenRefunds.length} 笔有效退款冻结关系，请先作废关联退款再合并`);
      }
    }
    const settings = await store.settings.list();
    references.settings = count(settings.filter((row) => [
      row.baseCurrencyAssetId, row.transactionDefaultAssetId, row.investmentCostAssetId,
      row.fixedAssetDefaultCurrencyAssetId, row.gameDefaultSettlementAssetId,
    ].includes(sourceId)));
    references.transactions = count((await store.transactions.list()).filter((row) =>
      row.assetId === sourceId || row.transferAssetId === sourceId || row.refundAppliedAssetId === sourceId));
    references.schedules = count((await store.scheduledTransactions.list()).filter((row) => row.assetId === sourceId || row.transferAssetId === sourceId));
    references.templates = await store.transactionTemplates.count({ where: { assetId: sourceId } });
    references.budgets = await store.budgetCategories.count({ where: { assetId: sourceId } });
    references.reconciliations = await store.reconciliationSessions.count({ where: { assetId: sourceId } });
    references.priceMarks = count((await store.priceMarks.list()).filter((row) => row.assetId === sourceId || row.quoteAssetId === sourceId));
    references.lots = count((await store.lots.list()).filter((row) =>
      row.assetId === sourceId || row.baseCurrencyAssetId === sourceId || row.nativeCostAssetId === sourceId));
    references.dca = count((await store.dcaPlans.list()).filter((row) => row.targetAssetId === sourceId || row.baseCurrencyAssetId === sourceId))
      + count((await store.dcaExecutions.list()).filter((row) => row.baseCurrencyAssetId === sourceId || row.finalAssetId === sourceId));
    references.games = count((await store.gameRecords.list()).filter((row) => row.settlementAssetId === sourceId || row.feeAssetId === sourceId));
    references.fixedAssets = await store.fixedAssets.count({ where: { baseCurrencyAssetId: sourceId } });
    let conversionRefs = 0;
    const chains = await store.conversionChains.list();
    const stepsByChain = await store.listStepsByChains(chains.map((c) => c.id));
    for (const chain of chains) {
      if (chain.baseCurrencyAssetId === sourceId || chain.finalAssetId === sourceId) conversionRefs += 1;
      const steps = stepsByChain.get(chain.id) ?? [];
      for (const step of steps) {
        const from = step.fromAssetId === sourceId ? targetId : step.fromAssetId;
        const to = step.toAssetId === sourceId ? targetId : step.toAssetId;
        if (step.fromAssetId === sourceId || step.toAssetId === sourceId || step.fees?.some((fee) => fee.assetId === sourceId)) conversionRefs += 1;
        if (targetId && from === to && !(step.accountFromId && step.accountToId && step.accountFromId !== step.accountToId)) {
          blockedReasons.push(`合并会使转换链 ${chain.id} 出现同币种成交步骤`);
        }
      }
    }
    references.conversions = conversionRefs;
  } else if (kind === 'game') {
    const source = await store.games.get(sourceId);
    const target = targetId ? await store.games.get(targetId) : null;
    if (!source || source.isDeleted) blockedReasons.push('原游戏不存在');
    if (targetId && (!target || target.isDeleted || target.isActive === false)) blockedReasons.push('目标游戏不存在或已归档');
    references.accounts = await store.gameAccounts.count({ where: { gameId: sourceId } });
    references.seasons = await store.gameSeasons.count({ where: { gameId: sourceId } });
    references.records = await store.gameRecords.count({ where: { gameId: sourceId } });
  } else if (kind === 'game_account') {
    const source = await store.gameAccounts.get(sourceId);
    const target = targetId ? await store.gameAccounts.get(targetId) : null;
    if (!source || source.isDeleted) blockedReasons.push('原游戏账号不存在');
    if (targetId && (!target || target.isDeleted || target.status !== 'active')) blockedReasons.push('目标游戏账号不存在或不可用');
    if (source && target && source.gameId !== target.gameId) blockedReasons.push('只能合并同一游戏下的账号');
    references.records = await store.gameRecords.count({ where: { gameAccountId: sourceId } });
  } else if (kind === 'game_season') {
    const source = await store.gameSeasons.get(sourceId);
    const target = targetId ? await store.gameSeasons.get(targetId) : null;
    if (!source || source.isDeleted) blockedReasons.push('原赛季不存在');
    if (targetId && (!target || target.isDeleted || !!target.archivedAt || !!target.mergedIntoId)) blockedReasons.push('目标赛季不存在或已归档');
    if (source && target && source.gameId !== target.gameId) blockedReasons.push('只能合并同一游戏下的赛季');
    references.records = await store.gameRecords.count({ where: { seasonId: sourceId } });
  } else {
    const source = await store.fixedAssets.get(sourceId);
    const target = targetId ? await store.fixedAssets.get(targetId) : null;
    if (!source || source.isDeleted) blockedReasons.push('原物品资产不存在');
    if (targetId && (!target || target.isDeleted || target.archivedAt)) blockedReasons.push('目标物品资产不存在或已归档');
    if (source && target && source.baseCurrencyAssetId !== target.baseCurrencyAssetId) blockedReasons.push('只能合并记账币种相同的物品');
    if (source && target && (source.role ?? 'item') !== (target.role ?? 'item')) blockedReasons.push('整件物品与配件不能互相合并');
    references.events = await store.fixedAssetEvents.count({ where: { fixedAssetId: sourceId } });
    references.hostedComponents = await store.fixedAssetEvents.count({ where: { hostAssetId: sourceId } });
    references.bundledComponents = await store.fixedAssets.count({ where: { bundledFromAssetId: sourceId } });
    references.cashflows = await store.fixedAssetCashflowLinks.count({ where: { fixedAssetId: sourceId } });
    references.metrics = await store.fixedAssetUsageMetrics.count({ where: { fixedAssetId: sourceId } });
    references.logs = await store.fixedAssetUsageLogs.count({ where: { fixedAssetId: sourceId } });
    references.consumables = await store.fixedAssetConsumables.count({ where: { fixedAssetId: sourceId } });
    references.goals = await store.fixedAssetGoals.count({ where: { fixedAssetId: sourceId } });
    references.attachments = count((await store.attachments.list()).filter((row) => row.entityType === 'fixed_asset' && row.entityId === sourceId));
    const events = await store.fixedAssetEvents.list();
    if (targetId && events.some((row) => row.fixedAssetId === sourceId && row.type === 'purchase')
      && events.some((row) => row.fixedAssetId === targetId && row.type === 'purchase')) {
      blockedReasons.push('原物品和目标物品都包含购买事件，合并会产生两个购买基准');
    }
  }
  return {
    kind, sourceId, targetId, references,
    total: Object.values(references).reduce((sum, value) => sum + value, 0),
    blockedReasons,
  };
}

export async function archiveMasterData(
  store: SqlLedgerStore,
  kind: MasterDataKind,
  sourceId: string,
  expectedVersion: number,
  reason = '用户归档',
): Promise<ArchivedMasterDataCompensation> {
  const impact = await previewMasterDataChange(store, kind, sourceId);
  if (impact.blockedReasons.length) validation(impact.blockedReasons.join('；'));
  const result = await store.runInAuditBatch(`归档${kind}`, async (store) => {
    const archivedAt = new Date().toISOString();
    if (kind === 'category') {
      const source = await store.categories.get(sourceId);
      if (!source) validation('分类不存在');
      const archived = await store.categories.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: reason });
      return { source, archived };
    } else if (kind === 'account') {
      const source = await store.accounts.get(sourceId);
      if (!source) validation('账户不存在');
      const archived = await store.accounts.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: reason });
      return { source, archived };
    } else if (kind === 'payee') {
      const source = await store.payees.get(sourceId);
      if (!source) validation('商户不存在');
      const archived = await store.payees.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: reason });
      return { source, archived };
    } else if (kind === 'fixed_category') {
      const source = await store.fixedAssetCategories.get(sourceId);
      if (!source) validation('物品分类不存在');
      const archived = await store.fixedAssetCategories.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: reason });
      return { source, archived };
    } else if (kind === 'tag') {
      const source = await store.transactionTags.get(sourceId);
      if (!source) validation('标签不存在');
      const archived = await store.transactionTags.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: reason });
      return { source, archived };
    } else if (kind === 'location') {
      const source = await store.transactionLocations.get(sourceId);
      if (!source) validation('地点不存在');
      const archived = await store.transactionLocations.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: reason });
      return { source, archived };
    } else if (kind === 'asset') {
      const source = await store.assets.get(sourceId);
      if (!source) validation('资产不存在');
      const archived = await store.assets.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: reason });
      return { source, archived };
    } else if (kind === 'game') {
      const source = await store.games.get(sourceId);
      if (!source) validation('游戏不存在');
      const archived = await store.games.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: reason });
      return { source, archived };
    } else if (kind === 'game_account') {
      const source = await store.gameAccounts.get(sourceId);
      if (!source) validation('游戏账号不存在');
      const archived = await store.gameAccounts.put({ ...source, version: expectedVersion, status: 'inactive', archivedAt, archiveReason: reason });
      return { source, archived };
    } else if (kind === 'game_season') {
      const source = await store.gameSeasons.get(sourceId);
      if (!source) validation('赛季不存在');
      const archived = await store.gameSeasons.put({ ...source, version: expectedVersion, status: 'ended', archivedAt, archiveReason: reason });
      return { source, archived };
    } else {
      const source = await store.fixedAssets.get(sourceId);
      if (!source) validation('物品资产不存在');
      const archived = await store.fixedAssets.put({ ...source, version: expectedVersion, archivedAt, archiveReason: reason });
      return { source, archived };
    }
  });
  return { kind, source: result.source, archivedVersion: result.archived.version };
}

export async function restoreArchivedMasterData(
  store: SqlLedgerStore,
  compensation: ArchivedMasterDataCompensation,
): Promise<void> {
  await store.runInAuditBatch(`撤销归档${compensation.kind}`, async (transactionStore) => {
    const assertCurrent = <T extends { version: number }>(current: T | null): T => {
      if (!current || current.version !== compensation.archivedVersion) {
        validation('该记录归档后又发生了变化，不能直接撤销');
      }
      return current;
    };
    if (compensation.kind === 'category') {
      const current = assertCurrent(await transactionStore.categories.get(compensation.source.id));
      await transactionStore.categories.put({ ...(compensation.source as Category), version: current.version });
    } else if (compensation.kind === 'account') {
      const current = assertCurrent(await transactionStore.accounts.get(compensation.source.id));
      await transactionStore.accounts.put({ ...(compensation.source as Account), version: current.version });
    } else if (compensation.kind === 'payee') {
      const current = assertCurrent(await transactionStore.payees.get(compensation.source.id));
      await transactionStore.payees.put({ ...(compensation.source as Payee), version: current.version });
    } else if (compensation.kind === 'fixed_category') {
      const current = assertCurrent(await transactionStore.fixedAssetCategories.get(compensation.source.id));
      await transactionStore.fixedAssetCategories.put({ ...(compensation.source as FixedAssetCategory), version: current.version });
    } else if (compensation.kind === 'tag') {
      const current = assertCurrent(await transactionStore.transactionTags.get(compensation.source.id));
      await transactionStore.transactionTags.put({ ...(compensation.source as TransactionTag), version: current.version });
    } else if (compensation.kind === 'location') {
      const current = assertCurrent(await transactionStore.transactionLocations.get(compensation.source.id));
      await transactionStore.transactionLocations.put({ ...(compensation.source as TransactionLocation), version: current.version });
    } else if (compensation.kind === 'asset') {
      const current = assertCurrent(await transactionStore.assets.get(compensation.source.id));
      await transactionStore.assets.put({ ...(compensation.source as Asset), version: current.version });
    } else if (compensation.kind === 'game') {
      const current = assertCurrent(await transactionStore.games.get(compensation.source.id));
      await transactionStore.games.put({ ...(compensation.source as Game), version: current.version });
    } else if (compensation.kind === 'game_account') {
      const current = assertCurrent(await transactionStore.gameAccounts.get(compensation.source.id));
      await transactionStore.gameAccounts.put({ ...(compensation.source as GameAccount), version: current.version });
    } else if (compensation.kind === 'game_season') {
      const current = assertCurrent(await transactionStore.gameSeasons.get(compensation.source.id));
      await transactionStore.gameSeasons.put({ ...(compensation.source as GameSeason), version: current.version });
    } else {
      const current = assertCurrent(await transactionStore.fixedAssets.get(compensation.source.id));
      await transactionStore.fixedAssets.put({ ...(compensation.source as FixedAsset), version: current.version });
    }
  });
}

export async function mergeMasterData(
  store: SqlLedgerStore,
  kind: MasterDataKind,
  sourceId: string,
  targetId: string,
  expectedVersion: number,
): Promise<MasterDataImpact> {
  const impact = await previewMasterDataChange(store, kind, sourceId, targetId);
  if (impact.blockedReasons.length) validation(impact.blockedReasons.join('；'));
  await store.runInAuditBatch(`合并${kind}并迁移 ${impact.total} 项引用`, async (store) => {
    const archivedAt = new Date().toISOString();
    if (kind === 'category') {
      const source = (await store.categories.get(sourceId))!;
      const target = (await store.categories.get(targetId))!;
      for (const row of await store.categories.list({ where: { parentId: sourceId } })) await store.categories.put({ ...row, parentId: targetId });
      // Publish the merge alias before migrating an expense that has refunds.
      // This gives both local validation and dependency-ordered sync replay a
      // valid transitional interpretation of the old frozen category.
      await store.categories.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: '已合并', mergedIntoId: targetId });
      const categoryTransactions = await store.transactions.list({ where: { category: sourceId } });
      for (const row of categoryTransactions.sort(transactionDependenciesFirst)) await store.transactions.put({ ...row, category: targetId });
      for (const row of await store.transactionSplits.list({ where: { category: sourceId } })) await store.transactionSplits.put({ ...row, category: targetId });
      for (const row of await store.refundAllocations.list({ where: { categoryId: sourceId } })) {
        await store.refundAllocations.put({ ...row, categoryId: targetId, categoryPathSnapshot: await categoryPath(store, target) });
      }
      for (const row of await store.budgetCategories.list({ where: { category: sourceId } })) await store.budgetCategories.put({ ...row, category: targetId });
      for (const row of await store.scheduledTransactions.list({ where: { category: sourceId } })) await store.scheduledTransactions.put({ ...row, category: targetId });
      for (const row of await store.transactionTemplates.list({ where: { category: sourceId } })) await store.transactionTemplates.put({ ...row, category: targetId });
      for (const row of await store.payees.list({ where: { defaultCategory: sourceId } })) await store.payees.put({ ...row, defaultCategory: targetId });
    } else if (kind === 'account') {
      const source = (await store.accounts.get(sourceId))!;
      // 账户引用涉及 OR 条件(accountId || transferAccountId),无法用单字段 where 过滤,
      // 保持 .list() + .filter() 模式,但数据量通常较小(仅关联特定账户的流水)。
      for (const row of (await store.transactions.list()).filter((item) => item.accountId === sourceId || item.transferAccountId === sourceId)) {
        const next = { ...row, accountId: row.accountId === sourceId ? targetId : row.accountId, transferAccountId: row.transferAccountId === sourceId ? targetId : row.transferAccountId };
        if (next.type === 'transfer' && next.accountId === next.transferAccountId) validation(`迁移会使转账 ${next.id} 的双方账户相同`);
        await store.transactions.put(next);
      }
      for (const row of (await store.scheduledTransactions.list()).filter((item) => item.accountId === sourceId || item.transferAccountId === sourceId)) {
        await store.scheduledTransactions.put({ ...row, accountId: row.accountId === sourceId ? targetId : row.accountId, transferAccountId: row.transferAccountId === sourceId ? targetId : row.transferAccountId });
      }
      for (const row of await store.transactionTemplates.list({ where: { accountId: sourceId } })) await store.transactionTemplates.put({ ...row, accountId: targetId });
      for (const row of await store.payees.list({ where: { defaultAccountId: sourceId } })) await store.payees.put({ ...row, defaultAccountId: targetId });
      await migrateReconciliations(store, 'account', sourceId, targetId);
      for (const row of await store.gameCashflowLinks.list({ where: { accountId: sourceId } })) await store.gameCashflowLinks.put({ ...row, accountId: targetId });
      const accountChains = await store.conversionChains.list();
      const accountStepsByChain = await store.listStepsByChains(accountChains.map((c) => c.id));
      for (const chain of accountChains) {
        const steps = accountStepsByChain.get(chain.id) ?? [];
        const affected = steps.some((step) => step.accountFromId === sourceId || step.accountToId === sourceId || step.fees?.some((fee) => fee.accountId === sourceId));
        if (!affected) continue;
        await store.saveChainWithSteps(chain, steps.map((step) => ({
          ...step,
          accountFromId: step.accountFromId === sourceId ? targetId : step.accountFromId,
          accountToId: step.accountToId === sourceId ? targetId : step.accountToId,
          fees: step.fees?.map((fee) => ({ ...fee, accountId: fee.accountId === sourceId ? targetId : fee.accountId })),
        })));
      }
      await store.accounts.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: '已合并', mergedIntoId: targetId });
    } else if (kind === 'payee') {
      const source = (await store.payees.get(sourceId))!;
      const target = (await store.payees.get(targetId))!;
      for (const row of await store.transactions.list({ where: { payeeId: sourceId } })) await store.transactions.put({ ...row, payeeId: targetId });
      for (const row of await store.scheduledTransactions.list({ where: { payeeId: sourceId } })) await store.scheduledTransactions.put({ ...row, payeeId: targetId });
      for (const row of await store.transactionTemplates.list({ where: { payeeId: sourceId } })) await store.transactionTemplates.put({ ...row, payeeId: targetId });
      const aliases = [...new Set([...(target.aliases ?? []), source.name, ...(source.aliases ?? [])])].filter((value) => value !== target.name);
      await store.payees.put({ ...target, aliases });
      await store.payees.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: '已合并', mergedIntoId: targetId });
    } else if (kind === 'fixed_category') {
      const source = (await store.fixedAssetCategories.get(sourceId))!;
      for (const row of await store.fixedAssetCategories.list({ where: { parentId: sourceId } })) await store.fixedAssetCategories.put({ ...row, parentId: targetId });
      for (const row of await store.fixedAssets.list({ where: { categoryId: sourceId } })) await store.fixedAssets.put({ ...row, categoryId: targetId });
      await store.fixedAssetCategories.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: '已合并', mergedIntoId: targetId });
    } else if (kind === 'tag') {
      const source = (await store.transactionTags.get(sourceId))!;
      const replace = (ids: string[] | undefined) => [...new Set((ids ?? []).map((id) => id === sourceId ? targetId : id))];
      // tagIds 是 JSON 数组字段,无法用单字段 where 过滤,保持 .list() + .filter() 模式
      for (const row of (await store.transactions.list()).filter((item) => item.tagIds?.includes(sourceId))) {
        await store.transactions.put({ ...row, tagIds: replace(row.tagIds) });
      }
      for (const row of (await store.transactionTemplates.list()).filter((item) => item.tagIds?.includes(sourceId))) {
        await store.transactionTemplates.put({ ...row, tagIds: replace(row.tagIds) });
      }
      await store.transactionTags.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: '已合并', mergedIntoId: targetId });
    } else if (kind === 'location') {
      const source = (await store.transactionLocations.get(sourceId))!;
      for (const row of await store.transactions.list({ where: { locationId: sourceId } })) {
        await store.transactions.put({ ...row, locationId: targetId });
      }
      for (const row of await store.transactionTemplates.list({ where: { locationId: sourceId } })) {
        await store.transactionTemplates.put({ ...row, locationId: targetId });
      }
      await store.transactionLocations.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: '已合并', mergedIntoId: targetId });
    } else if (kind === 'asset') {
      const source = (await store.assets.get(sourceId))!;
      for (const row of await store.settings.list()) {
        if (![row.baseCurrencyAssetId, row.transactionDefaultAssetId, row.investmentCostAssetId, row.fixedAssetDefaultCurrencyAssetId, row.gameDefaultSettlementAssetId].includes(sourceId)) continue;
        await store.settings.put({
          ...row,
          baseCurrencyAssetId: row.baseCurrencyAssetId === sourceId ? targetId : row.baseCurrencyAssetId,
          transactionDefaultAssetId: row.transactionDefaultAssetId === sourceId ? targetId : row.transactionDefaultAssetId,
          investmentCostAssetId: row.investmentCostAssetId === sourceId ? targetId : row.investmentCostAssetId,
          fixedAssetDefaultCurrencyAssetId: row.fixedAssetDefaultCurrencyAssetId === sourceId ? targetId : row.fixedAssetDefaultCurrencyAssetId,
          gameDefaultSettlementAssetId: row.gameDefaultSettlementAssetId === sourceId ? targetId : row.gameDefaultSettlementAssetId,
        });
      }
      // 以下 OR 条件过滤器无法用单字段 where 优化,保持 .list() + .filter() 模式
      for (const row of (await store.priceMarks.list()).filter((item) => item.assetId === sourceId || item.quoteAssetId === sourceId)) {
        await store.priceMarks.put({ ...row, assetId: row.assetId === sourceId ? targetId : row.assetId, quoteAssetId: row.quoteAssetId === sourceId ? targetId : row.quoteAssetId });
      }
      for (const row of (await store.lots.list()).filter((item) => item.assetId === sourceId || item.baseCurrencyAssetId === sourceId || item.nativeCostAssetId === sourceId)) {
        await store.lots.put({
          ...row,
          assetId: row.assetId === sourceId ? targetId : row.assetId,
          baseCurrencyAssetId: row.baseCurrencyAssetId === sourceId ? targetId : row.baseCurrencyAssetId,
          nativeCostAssetId: row.nativeCostAssetId === sourceId ? targetId : row.nativeCostAssetId,
        });
      }
      for (const row of (await store.dcaPlans.list()).filter((item) => item.targetAssetId === sourceId || item.baseCurrencyAssetId === sourceId)) {
        await store.dcaPlans.put({ ...row, targetAssetId: row.targetAssetId === sourceId ? targetId : row.targetAssetId, baseCurrencyAssetId: row.baseCurrencyAssetId === sourceId ? targetId : row.baseCurrencyAssetId });
      }
      for (const row of (await store.dcaExecutions.list()).filter((item) => item.baseCurrencyAssetId === sourceId || item.finalAssetId === sourceId)) {
        await store.dcaExecutions.put({ ...row, baseCurrencyAssetId: row.baseCurrencyAssetId === sourceId ? targetId : row.baseCurrencyAssetId, finalAssetId: row.finalAssetId === sourceId ? targetId : row.finalAssetId });
      }
      const assetTransactions = (await store.transactions.list())
        .filter((item) => item.assetId === sourceId || item.transferAssetId === sourceId || item.refundAppliedAssetId === sourceId)
        .sort(transactionDependenciesFirst);
      for (const row of assetTransactions) {
        await store.transactions.put({
          ...row,
          assetId: row.assetId === sourceId ? targetId : row.assetId,
          transferAssetId: row.transferAssetId === sourceId ? targetId : row.transferAssetId,
          refundAppliedAssetId: row.refundAppliedAssetId === sourceId ? targetId : row.refundAppliedAssetId,
        });
      }
      for (const row of await store.refundAllocations.list({ where: { assetId: sourceId } })) await store.refundAllocations.put({ ...row, assetId: targetId });
      for (const row of await store.budgetCategories.list({ where: { assetId: sourceId } })) await store.budgetCategories.put({ ...row, assetId: targetId });
      for (const row of (await store.scheduledTransactions.list()).filter((item) => item.assetId === sourceId || item.transferAssetId === sourceId)) {
        await store.scheduledTransactions.put({ ...row, assetId: row.assetId === sourceId ? targetId : row.assetId, transferAssetId: row.transferAssetId === sourceId ? targetId : row.transferAssetId });
      }
      for (const row of await store.transactionTemplates.list({ where: { assetId: sourceId } })) await store.transactionTemplates.put({ ...row, assetId: targetId });
      await migrateReconciliations(store, 'asset', sourceId, targetId);
      for (const row of (await store.gameRecords.list()).filter((item) => item.settlementAssetId === sourceId || item.feeAssetId === sourceId)) {
        await store.gameRecords.put({
          ...row,
          settlementAssetId: row.settlementAssetId === sourceId ? targetId : row.settlementAssetId,
          feeAssetId: row.feeAssetId === sourceId ? targetId : row.feeAssetId,
        });
      }
      for (const row of await store.gameCashflowLinks.list({ where: { sourceAssetId: sourceId } })) await store.gameCashflowLinks.put({ ...row, sourceAssetId: targetId });
      for (const row of await store.fixedAssets.list({ where: { baseCurrencyAssetId: sourceId } })) await store.fixedAssets.put({ ...row, baseCurrencyAssetId: targetId });
      for (const row of (await store.fixedAssetCashflowLinks.list()).filter((item) => item.sourceAssetId === sourceId || item.baseAssetId === sourceId)) {
        await store.fixedAssetCashflowLinks.put({
          ...row,
          sourceAssetId: row.sourceAssetId === sourceId ? targetId : row.sourceAssetId,
          baseAssetId: row.baseAssetId === sourceId ? targetId : row.baseAssetId,
        });
      }
      const mergeChains = await store.conversionChains.list();
      const mergeStepsByChain = await store.listStepsByChains(mergeChains.map((c) => c.id));
      for (const chain of mergeChains) {
        const steps = mergeStepsByChain.get(chain.id) ?? [];
        const affected = chain.baseCurrencyAssetId === sourceId || chain.finalAssetId === sourceId
          || steps.some((step) => step.fromAssetId === sourceId || step.toAssetId === sourceId || step.fees?.some((fee) => fee.assetId === sourceId));
        if (!affected) continue;
        await store.saveChainWithSteps({
          ...chain,
          baseCurrencyAssetId: chain.baseCurrencyAssetId === sourceId ? targetId : chain.baseCurrencyAssetId,
          finalAssetId: chain.finalAssetId === sourceId ? targetId : chain.finalAssetId,
        }, steps.map((step) => ({
          ...step,
          fromAssetId: step.fromAssetId === sourceId ? targetId : step.fromAssetId,
          toAssetId: step.toAssetId === sourceId ? targetId : step.toAssetId,
          fees: step.fees?.map((fee) => ({ ...fee, assetId: fee.assetId === sourceId ? targetId : fee.assetId })),
        })));
      }
      for (const row of (await store.attachments.list()).filter((item) => item.entityType === 'asset' && item.entityId === sourceId)) {
        await store.attachments.put({ ...row, entityId: targetId });
      }
      await store.assets.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: '已合并', mergedIntoId: targetId });
    } else if (kind === 'game') {
      const source = (await store.games.get(sourceId))!;
      for (const row of await store.gameAccounts.list({ where: { gameId: sourceId } })) await store.gameAccounts.put({ ...row, gameId: targetId });
      for (const row of await store.gameSeasons.list({ where: { gameId: sourceId } })) await store.gameSeasons.put({ ...row, gameId: targetId });
      for (const row of await store.gameRecords.list({ where: { gameId: sourceId } })) await store.gameRecords.put({ ...row, gameId: targetId });
      await store.games.put({ ...source, version: expectedVersion, isActive: false, archivedAt, archiveReason: '已合并', mergedIntoId: targetId });
    } else if (kind === 'game_account') {
      const source = (await store.gameAccounts.get(sourceId))!;
      for (const row of await store.gameRecords.list({ where: { gameAccountId: sourceId } })) await store.gameRecords.put({ ...row, gameAccountId: targetId });
      await store.gameAccounts.put({ ...source, version: expectedVersion, status: 'inactive', archivedAt, archiveReason: '已合并', mergedIntoId: targetId });
    } else if (kind === 'game_season') {
      const source = (await store.gameSeasons.get(sourceId))!;
      for (const row of await store.gameRecords.list({ where: { seasonId: sourceId } })) await store.gameRecords.put({ ...row, seasonId: targetId });
      await store.gameSeasons.put({ ...source, version: expectedVersion, status: 'ended', archivedAt, archiveReason: '已合并', mergedIntoId: targetId });
    } else {
      const source = (await store.fixedAssets.get(sourceId))!;
      for (const row of await store.fixedAssetEvents.list({ where: { fixedAssetId: sourceId } })) await store.fixedAssetEvents.put({ ...row, fixedAssetId: targetId });
      for (const row of await store.fixedAssetEvents.list({ where: { hostAssetId: sourceId } })) await store.fixedAssetEvents.put({ ...row, hostAssetId: targetId });
      for (const row of await store.fixedAssets.list({ where: { bundledFromAssetId: sourceId } })) await store.fixedAssets.put({ ...row, bundledFromAssetId: targetId });
      for (const row of await store.fixedAssetCashflowLinks.list({ where: { fixedAssetId: sourceId } })) await store.fixedAssetCashflowLinks.put({ ...row, fixedAssetId: targetId });
      for (const row of await store.fixedAssetUsageMetrics.list({ where: { fixedAssetId: sourceId } })) await store.fixedAssetUsageMetrics.put({ ...row, fixedAssetId: targetId });
      for (const row of await store.fixedAssetUsageLogs.list({ where: { fixedAssetId: sourceId } })) await store.fixedAssetUsageLogs.put({ ...row, fixedAssetId: targetId });
      for (const row of await store.fixedAssetConsumables.list({ where: { fixedAssetId: sourceId } })) await store.fixedAssetConsumables.put({ ...row, fixedAssetId: targetId });
      for (const row of await store.fixedAssetGoals.list({ where: { fixedAssetId: sourceId } })) await store.fixedAssetGoals.put({ ...row, fixedAssetId: targetId });
      for (const row of (await store.attachments.list()).filter((item) => item.entityType === 'fixed_asset' && item.entityId === sourceId)) await store.attachments.put({ ...row, entityId: targetId });
      await store.fixedAssets.put({ ...source, version: expectedVersion, status: 'retired', archivedAt, archiveReason: '已合并', mergedIntoId: targetId });
      await reconcileFixedAssetStatus(store, targetId, true);
    }
  }, 'bulk_update');
  return impact;
}

