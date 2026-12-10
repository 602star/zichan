import {
  D,
  isDefaultAccount,
  accountTransactionPostings,
  assertConversionShape,
  assertDcaExecutionShape,
  assertDcaPlanShape,
  assertTransactionShape,
  dcaOccurrenceDate,
  normalizeOccurrence,
  assertCostBasisOpening,
  type ConversionChain,
  type ConversionStep,
  type DcaExecution,
  type DcaPlan,
  type Lot,
  type LotConsumption,
  type Asset,
  type BudgetCategory,
  type Category,
  type FixedAsset,
  type Payee,
  type ReconciliationItem,
  type ReconciliationSession,
  type ScheduledExecution,
  type ScheduledTransaction,
  type Transaction,
  type TransactionLocation,
  type TransactionSavedView,
  type TransactionSplit,
  type TransactionTag,
  type TransactionTemplate,
  type FixedAssetCashflowLink,
  type FixedAssetEvent,
  type FixedEventType,
  type GameCashflowLink,
  type RefundAllocation,
} from '@zichan/core';
import { ensureDefaultAccounts } from '../account-onboarding.js';
import { type SqlLedgerStore } from '../repository.js';
import { validateAssetMutationSnapshot, validateCategoryHierarchySnapshot } from '../domain-validation.js';
import { FIXED_EVENT_CASHFLOW_DIRECTION } from './fixed-asset.js';

// ─────────────────────────── export / import ───────────────────────────

export interface LedgerBackup {
  version: 7 | 8;
  conversionOperations?: import('@zichan/core').ConversionOperation[];
  costBasisOpenings?: import('@zichan/core').CostBasisOpening[];
  exportedAt: string;
  chains: { chain: ConversionChain; steps: ConversionStep[] }[];
  assets: unknown[];
  accounts: unknown[];
  settings: unknown[];
  lots: Lot[];
  lotConsumptions: LotConsumption[];
  priceMarks: unknown[];
  dcaPlans: unknown[];
  dcaExecutions: unknown[];
  games: unknown[];
  gameAccounts: unknown[];
  gameSeasons: unknown[];
  gameRecords: unknown[];
  gameCashflowLinks: GameCashflowLink[];
  fixedAssets: unknown[];
  fixedAssetCategories: unknown[];
  fixedAssetEvents: unknown[];
  fixedAssetCashflowLinks: FixedAssetCashflowLink[];
  fixedAssetUsageMetrics: unknown[];
  fixedAssetUsageLogs: unknown[];
  fixedAssetConsumables: unknown[];
  fixedAssetGoals: unknown[];
  attachments: unknown[];
  categories: Category[];
  transactionTags: TransactionTag[];
  transactionLocations: TransactionLocation[];
  transactionTemplates: TransactionTemplate[];
  transactionSavedViews: TransactionSavedView[];
  payees: Payee[];
  transactions: Transaction[];
  transactionSplits: TransactionSplit[];
  refundAllocations: RefundAllocation[];
  budgetCategories: BudgetCategory[];
  calendarEntries?: import('@zichan/core').CalendarEntry[];
  calendarOccurrenceStates?: import('@zichan/core').CalendarOccurrenceState[];
  scheduledTransactions: ScheduledTransaction[];
  scheduledExecutions: ScheduledExecution[];
  reconciliationSessions: ReconciliationSession[];
  reconciliationItems: ReconciliationItem[];
}

export interface BackupSummary {
  exportedAt?: string;
  entities: number;
  chains: number;
  steps: number;
  byType: Record<string, number>;
}

export interface BackupCheckIssue {
  level: 'error' | 'warning';
  code: string;
  message: string;
  entityType?: string;
  entityId?: string;
}

export interface BackupPreflight {
  ok: boolean;
  summary: BackupSummary;
  issues: BackupCheckIssue[];
}

const ENTITY_ARRAYS: { key: keyof LedgerBackup; type: string }[] = [
  { key: 'conversionOperations', type: 'conversion_operation' },
  { key: 'costBasisOpenings', type: 'cost_basis_opening' },
  { key: 'assets', type: 'asset' },
  { key: 'accounts', type: 'account' },
  { key: 'settings', type: 'setting' },
  { key: 'lots', type: 'lot' },
  { key: 'lotConsumptions', type: 'lot_consumption' },
  { key: 'priceMarks', type: 'price_mark' },
  { key: 'dcaPlans', type: 'dca_plan' },
  { key: 'dcaExecutions', type: 'dca_execution' },
  { key: 'games', type: 'game' },
  { key: 'gameAccounts', type: 'game_account' },
  { key: 'gameSeasons', type: 'game_season' },
  { key: 'gameRecords', type: 'game_record' },
  { key: 'gameCashflowLinks', type: 'game_cashflow_link' },
  { key: 'fixedAssets', type: 'fixed_asset' },
  { key: 'fixedAssetCategories', type: 'fixed_asset_category' },
  { key: 'fixedAssetEvents', type: 'fixed_asset_event' },
  { key: 'fixedAssetCashflowLinks', type: 'fixed_asset_cashflow_link' },
  { key: 'fixedAssetUsageMetrics', type: 'fixed_asset_usage_metric' },
  { key: 'fixedAssetUsageLogs', type: 'fixed_asset_usage_log' },
  { key: 'fixedAssetConsumables', type: 'fixed_asset_consumable' },
  { key: 'fixedAssetGoals', type: 'fixed_asset_goal' },
  { key: 'attachments', type: 'attachment' },
  { key: 'categories', type: 'category' },
  { key: 'transactionTags', type: 'transaction_tag' },
  { key: 'transactionLocations', type: 'transaction_location' },
  { key: 'transactionTemplates', type: 'transaction_template' },
  { key: 'transactionSavedViews', type: 'transaction_saved_view' },
  { key: 'payees', type: 'payee' },
  { key: 'transactions', type: 'transaction' },
  { key: 'transactionSplits', type: 'transaction_split' },
  { key: 'refundAllocations', type: 'refund_allocation' },
  { key: 'budgetCategories', type: 'budget_category' },
  { key: 'calendarEntries', type: 'calendar_entry' },
  { key: 'calendarOccurrenceStates', type: 'calendar_occurrence_state' },
  { key: 'scheduledTransactions', type: 'scheduled_transaction' },
  { key: 'scheduledExecutions', type: 'scheduled_execution' },
  { key: 'reconciliationSessions', type: 'reconciliation_session' },
  { key: 'reconciliationItems', type: 'reconciliation_item' },
];

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

function rowId(row: unknown): string | undefined {
  const obj = asObj(row);
  return typeof obj?.['id'] === 'string' ? obj['id'] : undefined;
}

function rows(data: Partial<LedgerBackup>, key: keyof LedgerBackup): unknown[] {
  const value = data[key];
  return Array.isArray(value) ? value : [];
}

function pushIssue(
  issues: BackupCheckIssue[],
  level: BackupCheckIssue['level'],
  code: string,
  message: string,
  entityType?: string,
  entityId?: string,
): void {
  issues.push({ level, code, message, entityType, entityId });
}

function requireRef(
  issues: BackupCheckIssue[],
  refs: Set<string>,
  id: unknown,
  code: string,
  message: string,
  entityType: string,
  entityId?: string,
): void {
  if (typeof id === 'string' && id && !refs.has(id)) {
    pushIssue(issues, 'error', code, `${message}: ${id}`, entityType, entityId);
  }
}

function requireRefs(
  issues: BackupCheckIssue[],
  refs: Set<string>,
  value: unknown,
  code: string,
  message: string,
  entityType: string,
  entityId?: string,
): void {
  if (!Array.isArray(value)) return;
  for (const id of value) requireRef(issues, refs, id, code, message, entityType, entityId);
}

function checkOccurrenceSnapshot(
  issues: BackupCheckIssue[],
  row: Record<string, unknown> | null,
  entityType: string,
  entityId?: string,
): void {
  if (!row) return;
  const precision = row['timePrecision'];
  const timezone = row['timezone'];
  if (!['day', 'minute', 'second'].includes(String(precision)) || typeof timezone !== 'string' || !timezone.trim()) {
    pushIssue(issues, 'error', 'invalid_occurrence', '记录缺少有效的时间精度或 IANA 时区', entityType, entityId);
    return;
  }
  try {
    const normalized = normalizeOccurrence({
      date: String(row['date'] ?? ''),
      time: typeof row['time'] === 'string' ? row['time'] : undefined,
      timezone,
      timePrecision: precision as 'day' | 'minute' | 'second',
      timeDisambiguation: row['timeDisambiguation'] === 'earlier' || row['timeDisambiguation'] === 'later'
        ? row['timeDisambiguation']
        : undefined,
    });
    const mismatch = row['timezone'] !== normalized.timezone
      || row['timePrecision'] !== normalized.timePrecision
      || (row['occurredAtUtc'] ?? undefined) !== normalized.occurredAtUtc
      || (row['utcOffsetMinutes'] ?? undefined) !== normalized.utcOffsetMinutes
      || (row['timeDisambiguation'] ?? undefined) !== normalized.timeDisambiguation;
    if (mismatch) pushIssue(issues, 'error', 'occurrence_snapshot_mismatch', '本地时间、时区与 UTC 快照不一致', entityType, entityId);
  } catch (error) {
    pushIssue(issues, 'error', 'invalid_occurrence', error instanceof Error ? error.message : String(error), entityType, entityId);
  }
}

/** Validate a backup's structure and references without mutating a store. */
export function preflightImport(data: unknown): BackupPreflight {
  const issues: BackupCheckIssue[] = [];
  const obj = asObj(data);
  const summary: BackupSummary = { entities: 0, chains: 0, steps: 0, byType: {} };
  if (!obj) {
    pushIssue(issues, 'error', 'invalid_json', '备份不是 JSON 对象');
    return { ok: false, summary, issues };
  }
  if (obj['version'] !== 7 && obj['version'] !== 8) pushIssue(issues, 'error', 'unsupported_version', '仅支持 version=7 或 version=8 备份');
  if (typeof obj['exportedAt'] === 'string') summary.exportedAt = obj['exportedAt'];

  const dataObj = obj as Partial<LedgerBackup>;
  for (const { key, type } of ENTITY_ARRAYS) {
    if ((key === 'calendarEntries' || key === 'calendarOccurrenceStates') && dataObj[key] === undefined) continue;
    if ((key === 'costBasisOpenings' || key === 'conversionOperations') && dataObj.version === 7 && dataObj[key] === undefined) continue;
    if (!Array.isArray(dataObj[key])) pushIssue(issues, 'error', 'missing_array', `${String(key)} 必须是数组`, type);
  }
  if (!Array.isArray(dataObj.chains)) pushIssue(issues, 'error', 'missing_array', 'chains 必须是数组', 'conversion_chain');
  const activeSettings = rows(dataObj, 'settings')
    .map(asObj)
    .filter((setting): setting is Record<string, unknown> => !!setting && setting['isDeleted'] !== true);
  if (activeSettings.length > 1) {
    pushIssue(issues, 'error', 'multiple_active_settings', '备份包含多个活动账本设置', 'setting');
  }

  const ids: Record<string, Set<string>> = {};
  const referenceIds: Record<string, Set<string>> = {};
  const noteId = (type: string, id: string) => {
    ids[type] ??= new Set<string>();
    if (ids[type].has(id)) pushIssue(issues, 'error', 'duplicate_id', `${type} 重复 ID: ${id}`, type, id);
    ids[type].add(id);
  };
  for (const { key, type } of ENTITY_ARRAYS) {
    const list = rows(dataObj, key);
    summary.byType[type] = list.length;
    summary.entities += list.length;
    for (const row of list) {
      const id = rowId(row);
      if (!id) pushIssue(issues, 'error', 'missing_id', `${type} 缺少 id`, type);
      else {
        noteId(type, id);
        if (asObj(row)?.['isDeleted'] !== true) {
          referenceIds[type] ??= new Set<string>();
          referenceIds[type].add(id);
        }
      }
    }
  }

  const chainIds = new Set<string>();
  const referenceChainIds = new Set<string>();
  for (const item of Array.isArray(dataObj.chains) ? dataObj.chains : []) {
    const c = asObj(item)?.['chain'];
    const chain = asObj(c);
    const id = typeof chain?.['id'] === 'string' ? chain['id'] : undefined;
    if (!id) {
      pushIssue(issues, 'error', 'missing_id', 'conversion_chain 缺少 id', 'conversion_chain');
      continue;
    }
    if (chainIds.has(id)) pushIssue(issues, 'error', 'duplicate_id', `conversion_chain 重复 ID: ${id}`, 'conversion_chain', id);
    chainIds.add(id);
    if (chain?.['isDeleted'] !== true) referenceChainIds.add(id);
    const stepList = asObj(item)?.['steps'];
    if (!Array.isArray(stepList)) {
      pushIssue(issues, 'error', 'missing_steps', `链路 ${id} 缺少 steps 数组`, 'conversion_chain', id);
      continue;
    }
    summary.steps += stepList.length;
    for (const step of stepList) {
      const s = asObj(step);
      if (!s) {
        pushIssue(issues, 'error', 'invalid_step', `链路 ${id} 包含非法 step`, 'conversion_chain', id);
        continue;
      }
      if (s['chainId'] !== id) {
        pushIssue(issues, 'error', 'step_chain_mismatch', `步骤 ${String(s['id'] ?? '?')} 的 chainId 与链路不一致`, 'conversion_chain', id);
      }
    }
  }
  summary.chains = chainIds.size;

  // Groups are facts: never accept a backup that would silently split ownership.
  const conversionRows = (Array.isArray(dataObj.chains) ? dataObj.chains : []).map((item) => asObj(asObj(item)?.['chain'])).filter((row): row is Record<string, unknown> => !!row);
  const conversionById = new Map(conversionRows.map((row) => [String(row['id']), row]));
  const operationById = new Map(rows(dataObj, 'conversionOperations').map(asObj).filter((row): row is Record<string, unknown> => !!row).map((row) => [String(row['id']), row]));
  for (const [id, operation] of operationById) {
    const children = operation['chainIds'];
    if (!Array.isArray(children) || !children.length || children.some((child) => typeof child !== 'string') || new Set(children).size !== children.length) {
      pushIssue(issues, 'error', 'invalid_conversion_operation', '连续转换子记录列表为空或重复', 'conversion_operation', id);
      continue;
    }
    for (const [index, childId] of children.entries()) {
      const child = conversionById.get(String(childId));
      if (!child || child['operationId'] !== id || child['operationOrder'] !== index
        || (operation['isDeleted'] !== true && child['isDeleted'] === true)
        || (operation['isDeleted'] !== true && (child['recordState'] ?? 'active') !== (operation['recordState'] ?? 'active'))) {
        pushIssue(issues, 'error', 'conversion_operation_mismatch', '连续转换子记录缺失、归属、顺序或作废状态不一致', 'conversion_operation', id);
      }
    }
  }
  for (const child of conversionRows) {
    if (!child['operationId'] || child['isDeleted'] === true) continue;
    const owner = operationById.get(String(child['operationId']));
    if (!owner || owner['isDeleted'] === true || !Array.isArray(owner['chainIds']) || !owner['chainIds'].includes(child['id'])) {
      pushIssue(issues, 'error', 'missing_conversion_operation', '转换子记录缺少所属连续操作', 'conversion_chain', String(child['id']));
    }
  }

  const assetIds = referenceIds['asset'] ?? new Set<string>();
  for (const row of rows(dataObj, 'costBasisOpenings')) {
    const opening = row as import('@zichan/core').CostBasisOpening;
    if (opening?.isDeleted) continue;
    try {
      assertCostBasisOpening(opening);
      requireRef(issues, assetIds, opening.baseCurrencyAssetId, 'missing_asset', '成本起点核算币种不存在', 'cost_basis_opening', opening.id);
      for (const item of opening.items) requireRef(issues, assetIds, item.assetId, 'missing_asset', '成本起点资产不存在', 'cost_basis_opening', opening.id);
    } catch (error) { pushIssue(issues, 'error', 'invalid_cost_opening', error instanceof Error ? error.message : String(error), 'cost_basis_opening', opening?.id); }
  }
  const accountIds = referenceIds['account'] ?? new Set<string>();
  const categoryIds = referenceIds['category'] ?? new Set<string>();
  const tagIds = referenceIds['transaction_tag'] ?? new Set<string>();
  const locationIds = referenceIds['transaction_location'] ?? new Set<string>();
  const payeeIds = referenceIds['payee'] ?? new Set<string>();
  const transactionIds = referenceIds['transaction'] ?? new Set<string>();
  const scheduleIds = referenceIds['scheduled_transaction'] ?? new Set<string>();
  const reconciliationIds = referenceIds['reconciliation_session'] ?? new Set<string>();
  const lotIds = referenceIds['lot'] ?? new Set<string>();
  const gameIds = referenceIds['game'] ?? new Set<string>();
  const gameAccountIds = referenceIds['game_account'] ?? new Set<string>();
  const seasonIds = referenceIds['game_season'] ?? new Set<string>();
  const fixedAssetIds = referenceIds['fixed_asset'] ?? new Set<string>();
  const fixedCategoryIds = referenceIds['fixed_asset_category'] ?? new Set<string>();
  const fixedMetricIds = referenceIds['fixed_asset_usage_metric'] ?? new Set<string>();
  const categoryRows = rows(dataObj, 'categories').map(asObj).filter((row): row is Record<string, unknown> => !!row);
  const categoryById = new Map(categoryRows.map((row) => [String(row['id']), row]));
  const categoryParentIds = new Set(categoryRows.filter((row) => row['isDeleted'] !== true).map((row) => row['parentId']).filter((id): id is string => typeof id === 'string' && !!id));
  const transactionRows = rows(dataObj, 'transactions').map(asObj).filter((row): row is Record<string, unknown> => !!row);
  const transactionById = new Map(transactionRows.map((row) => [String(row['id']), row]));
  const reconciliationRows = rows(dataObj, 'reconciliationSessions').map(asObj).filter((row): row is Record<string, unknown> => !!row);
  const reconciliationById = new Map(reconciliationRows.map((row) => [String(row['id']), row]));
  const reconciliationItemRows = rows(dataObj, 'reconciliationItems').map(asObj).filter((row): row is Record<string, unknown> => !!row);
  const splitRows = rows(dataObj, 'transactionSplits').map(asObj).filter((row): row is Record<string, unknown> => !!row);
  const splitById = new Map(splitRows.map((row) => [String(row['id']), row]));
  const fixedAssetRows = rows(dataObj, 'fixedAssets').map(asObj).filter((row): row is Record<string, unknown> => !!row);
  const fixedAssetById = new Map(fixedAssetRows.map((row) => [String(row['id']), row]));
  const fixedEventRows = rows(dataObj, 'fixedAssetEvents').map(asObj).filter((row): row is Record<string, unknown> => !!row);
  const fixedEventById = new Map(fixedEventRows.map((row) => [String(row['id']), row]));
  const fixedConsumableRows = rows(dataObj, 'fixedAssetConsumables').map(asObj).filter((row): row is Record<string, unknown> => !!row);
  const fixedConsumableById = new Map(fixedConsumableRows.map((row) => [String(row['id']), row]));
  const typedCategories = categoryRows.filter((row) =>
    row['isDeleted'] !== true
    &&
    typeof row['id'] === 'string'
    && typeof row['name'] === 'string'
    && (row['type'] === 'income' || row['type'] === 'expense')) as unknown as Category[];
  for (const category of typedCategories) {
    for (const issue of validateCategoryHierarchySnapshot(typedCategories, category, undefined, 0, true)) {
      pushIssue(issues, 'error', 'category_hierarchy_invalid', issue.message, 'category', category.id);
    }
  }
  const typedAssets = rows(dataObj, 'assets').map(asObj)
    .filter((row): row is Record<string, unknown> => !!row
      && typeof row['id'] === 'string'
      && typeof row['code'] === 'string'
      && typeof row['name'] === 'string') as unknown as Asset[];
  const seenAssetCodes = new Map<string, string>();
  for (const asset of typedAssets) {
    for (const issue of validateAssetMutationSnapshot(asset, undefined, 0)) {
      pushIssue(issues, 'error', 'asset_invalid', issue.message, 'asset', asset.id);
    }
    if (asset.isDeleted || asset.isActive === false) continue;
    const normalizedCode = asset.code.trim().normalize('NFKC').toLowerCase();
    const previous = seenAssetCodes.get(normalizedCode);
    if (previous) {
      pushIssue(issues, 'error', 'duplicate_asset_code', `资产代码与 ${previous} 重复`, 'asset', asset.id);
    } else {
      seenAssetCodes.set(normalizedCode, asset.id);
    }
  }
  const refundTotals = new Map<string, ReturnType<typeof D>>();
  for (const row of transactionRows) {
    if (row['isDeleted'] === true || row['recordState'] === 'voided' || row['type'] !== 'refund' || typeof row['refundForId'] !== 'string') continue;
    try {
      const amount = D(String(row['refundAppliedAmount'] ?? row['amount'] ?? '0')).abs();
      refundTotals.set(row['refundForId'], (refundTotals.get(row['refundForId']) ?? D(0)).plus(amount));
    } catch {
      pushIssue(issues, 'error', 'invalid_refund_amount', '退款包含非法冲减金额', 'transaction', rowId(row));
    }
  }
  const gameAccountGame = new Map(rows(dataObj, 'gameAccounts').map(asObj).filter((row): row is Record<string, unknown> => !!row).map((row) => [String(row['id']), String(row['gameId'])]));
  const seasonGame = new Map(rows(dataObj, 'gameSeasons').map(asObj).filter((row): row is Record<string, unknown> => !!row).map((row) => [String(row['id']), String(row['gameId'])]));
  for (const row of rows(dataObj, 'settings')) {
    const setting = asObj(row); const id = rowId(row);
    if (!setting || setting['isDeleted'] === true) continue;
    for (const field of ['baseCurrencyAssetId', 'transactionDefaultAssetId', 'investmentCostAssetId', 'fixedAssetDefaultCurrencyAssetId', 'gameDefaultSettlementAssetId']) {
      requireRef(issues, assetIds, setting?.[field], 'missing_asset_ref', `设置 ${field} 引用了不存在的资产`, 'setting', id);
    }
  }
  const dcaPlanRows = rows(dataObj, 'dcaPlans').map(asObj).filter((row): row is Record<string, unknown> => !!row);
  const dcaPlanById = new Map(dcaPlanRows.map((row) => [String(row['id']), row]));
  for (const row of dcaPlanRows) {
    if (row['isDeleted'] === true) continue;
    const id = rowId(row);
    try {
      assertDcaPlanShape(row as unknown as DcaPlan);
    } catch (error) {
      pushIssue(issues, 'error', 'invalid_dca_plan', error instanceof Error ? error.message : String(error), 'dca_plan', id);
    }
    requireRef(issues, assetIds, row['targetAssetId'], 'missing_asset_ref', '定投计划引用了不存在的目标资产', 'dca_plan', id);
    requireRef(issues, assetIds, row['baseCurrencyAssetId'], 'missing_asset_ref', '定投计划引用了不存在的投入资产', 'dca_plan', id);
  }
  const dcaOccurrences = new Set<string>();
  for (const row of rows(dataObj, 'dcaExecutions').map(asObj).filter((item): item is Record<string, unknown> => !!item)) {
    if (row['isDeleted'] === true) continue;
    const id = rowId(row);
    const planId = typeof row['planId'] === 'string' ? row['planId'] : '';
    const plan = dcaPlanById.get(planId);
    try {
      assertDcaExecutionShape(row as unknown as DcaExecution);
      if (plan && plan['frequency'] !== 'manual'
        && dcaOccurrenceDate(plan as unknown as DcaPlan, Number(row['occurrenceIndex'])) !== row['scheduledDate']) {
        throw new Error('定投执行日期与计划期次不一致');
      }
      const occurrenceKey = `${planId}\0${String(row['occurrenceIndex'])}`;
      if (dcaOccurrences.has(occurrenceKey)) throw new Error('同一定投期次存在重复执行');
      dcaOccurrences.add(occurrenceKey);
    } catch (error) {
      pushIssue(issues, 'error', 'invalid_dca_execution', error instanceof Error ? error.message : String(error), 'dca_execution', id);
    }
    requireRef(issues, referenceIds['dca_plan'] ?? new Set<string>(), row['planId'], 'missing_dca_plan_ref', '定投执行引用了不存在的计划', 'dca_execution', id);
    requireRef(issues, assetIds, row['baseCurrencyAssetId'], 'missing_asset_ref', '定投执行引用了不存在的投入资产', 'dca_execution', id);
    requireRef(issues, assetIds, row['finalAssetId'], 'missing_asset_ref', '定投执行引用了不存在的目标资产', 'dca_execution', id);
    requireRef(issues, referenceChainIds, row['chainId'], 'missing_chain_ref', '定投执行引用了不存在的转换链路', 'dca_execution', id);
  }
  for (const item of Array.isArray(dataObj.chains) ? dataObj.chains : []) {
    const wrapper = asObj(item);
    const chain = asObj(wrapper?.['chain']);
    if (!chain || chain['isDeleted'] === true) continue;
    const id = typeof chain?.['id'] === 'string' ? chain['id'] : undefined;
    checkOccurrenceSnapshot(issues, chain, 'conversion_chain', id);
    requireRef(issues, assetIds, chain?.['baseCurrencyAssetId'], 'missing_asset_ref', '转换链路引用了不存在的结算资产', 'conversion_chain', id);
    const stepList = wrapper?.['steps'];
    if (!Array.isArray(stepList)) continue;
    try {
      assertConversionShape(
        chain as unknown as ConversionChain,
        stepList as unknown as ConversionStep[],
      );
    } catch (error) {
      pushIssue(issues, 'error', 'invalid_conversion', error instanceof Error ? error.message : String(error), 'conversion_chain', id);
    }
    for (const step of stepList) {
      const s = asObj(step);
      requireRef(issues, assetIds, s?.['fromAssetId'], 'missing_asset_ref', '转换步骤引用了不存在的转出资产', 'conversion_chain', id);
      requireRef(issues, assetIds, s?.['toAssetId'], 'missing_asset_ref', '转换步骤引用了不存在的转入资产', 'conversion_chain', id);
      const fees = s?.['fees'];
      if (Array.isArray(fees)) {
        for (const fee of fees) {
          const f = asObj(fee);
          requireRef(issues, assetIds, f?.['assetId'], 'missing_asset_ref', '转换步骤引用了不存在的手续费资产', 'conversion_chain', id);
          requireRef(issues, accountIds, f?.['accountId'], 'missing_account_ref', '转换手续费引用了不存在的账户', 'conversion_chain', id);
        }
      }
      requireRef(issues, accountIds, s?.['accountFromId'], 'missing_account_ref', '转换步骤引用了不存在的转出账户', 'conversion_chain', id);
      requireRef(issues, accountIds, s?.['accountToId'], 'missing_account_ref', '转换步骤引用了不存在的转入账户', 'conversion_chain', id);
    }
  }
  for (const row of rows(dataObj, 'lots')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, assetIds, r?.['assetId'], 'missing_asset_ref', '批次引用了不存在的资产', 'lot', id);
    requireRef(issues, referenceChainIds, r?.['sourceChainId'], 'missing_chain_ref', '批次引用了不存在的来源链路', 'lot', id);
  }
  for (const row of rows(dataObj, 'lotConsumptions')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, lotIds, r?.['lotId'], 'missing_lot_ref', '批次消耗引用了不存在的 lot', 'lot_consumption', id);
    requireRef(issues, referenceChainIds, r?.['sellChainId'], 'missing_chain_ref', '批次消耗引用了不存在的卖出链路', 'lot_consumption', id);
  }
  for (const row of rows(dataObj, 'priceMarks')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, assetIds, r?.['assetId'], 'missing_asset_ref', '价格引用了不存在的资产', 'price_mark', id);
    requireRef(issues, assetIds, r?.['quoteAssetId'], 'missing_asset_ref', '价格引用了不存在的计价资产', 'price_mark', id);
  }
  for (const row of rows(dataObj, 'dcaPlans')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, assetIds, r?.['targetAssetId'], 'missing_asset_ref', '定投计划引用了不存在的目标资产', 'dca_plan', id);
    requireRef(issues, assetIds, r?.['baseCurrencyAssetId'], 'missing_asset_ref', '定投计划引用了不存在的投入资产', 'dca_plan', id);
  }
  const dcaPlanIds = referenceIds['dca_plan'] ?? new Set<string>();
  for (const row of rows(dataObj, 'dcaExecutions')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, dcaPlanIds, r?.['planId'], 'missing_dca_plan_ref', '定投执行引用了不存在的计划', 'dca_execution', id);
    requireRef(issues, referenceChainIds, r?.['chainId'], 'missing_chain_ref', '定投执行引用了不存在的链路', 'dca_execution', id);
  }
  for (const row of rows(dataObj, 'transactions')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    if (r) {
      try {
        assertTransactionShape(r as unknown as Transaction);
      } catch (error) {
        pushIssue(issues, 'error', 'invalid_transaction_enum', error instanceof Error ? error.message : '流水枚举值无效', 'transaction', id);
      }
    }
    checkOccurrenceSnapshot(issues, r, 'transaction', id);
    requireRef(issues, assetIds, r?.['assetId'], 'missing_asset_ref', '日常收支引用了不存在的资产', 'transaction', id);
    requireRef(issues, assetIds, r?.['refundAppliedAssetId'], 'missing_asset_ref', '退款冲减币种不存在', 'transaction', id);
    requireRef(issues, assetIds, r?.['transferAssetId'], 'missing_asset_ref', '转账引用了不存在的目标资产', 'transaction', id);
    requireRef(issues, accountIds, r?.['accountId'], 'missing_account_ref', '日常收支引用了不存在的账户', 'transaction', id);
    requireRef(issues, accountIds, r?.['transferAccountId'], 'missing_account_ref', '转账引用了不存在的目标账户', 'transaction', id);
    if (r?.['type'] !== 'transfer' && r?.['type'] !== 'adjustment') {
      requireRef(issues, categoryIds, r?.['category'], 'missing_category_ref', '日常收支引用了不存在的分类', 'transaction', id);
    }
    requireRefs(issues, tagIds, r?.['tagIds'], 'missing_tag_ref', '日常收支引用了不存在的标签', 'transaction', id);
    requireRef(issues, locationIds, r?.['locationId'], 'missing_location_ref', '日常收支引用了不存在的地点', 'transaction', id);
    requireRef(issues, payeeIds, r?.['payeeId'], 'missing_payee_ref', '日常收支引用了不存在的商户', 'transaction', id);
    requireRef(issues, transactionIds, r?.['refundForId'], 'missing_transaction_ref', '退款引用了不存在的原流水', 'transaction', id);
    const categoryId = typeof r?.['category'] === 'string' ? r['category'] : undefined;
    const txType = r?.['type'];
    if (r?.['recordState'] !== undefined && r['recordState'] !== 'active' && r['recordState'] !== 'voided') {
      pushIssue(issues, 'error', 'invalid_record_state', '流水记录状态无效', 'transaction', id);
    }
    if (txType === 'refund') {
      const original = typeof r?.['refundForId'] === 'string' ? transactionById.get(r['refundForId']) : undefined;
      if (!original || original['type'] !== 'expense') pushIssue(issues, 'error', 'invalid_refund_origin', '退款必须关联一笔支出', 'transaction', id);
      try {
        if (D(String(r?.['refundAppliedAmount'] ?? r?.['amount'] ?? '0')).lte(0)) pushIssue(issues, 'error', 'invalid_refund_amount', '退款冲减金额必须大于 0', 'transaction', id);
      } catch {
        pushIssue(issues, 'error', 'invalid_refund_amount', '退款冲减金额格式无效', 'transaction', id);
      }
      const attribution = r?.['refundAttributionMode'];
      const expectedEffectDate = attribution === 'original_date' ? r?.['originalDateSnapshot'] : attribution === 'refund_date' ? r?.['date'] : undefined;
      if (!expectedEffectDate || r?.['refundEffectDate'] !== expectedEffectDate
        || typeof r?.['originalDateSnapshot'] !== 'string'
        || typeof r?.['originalAmountSnapshot'] !== 'string'
        || !['proportional', 'specified'].includes(String(r?.['refundAllocationMode']))) {
        pushIssue(issues, 'error', 'refund_snapshot_invalid', '退款缺少完整且一致的日期、原金额或分配模式快照', 'transaction', id);
      }
      if (original && r?.['refundAppliedAssetId'] !== original['assetId']) {
        pushIssue(issues, 'error', 'refund_asset_mismatch', '退款冻结币种必须与原支出币种一致', 'transaction', id);
      }
    }
    if (categoryId && txType !== 'transfer' && txType !== 'adjustment') {
      const category = categoryById.get(categoryId);
      if (categoryParentIds.has(categoryId)) pushIssue(issues, 'error', 'parent_category_selected', '日常收支不能直接使用一级分类', 'transaction', id);
      const expectedCategoryType = txType === 'refund' ? 'expense' : txType;
      if (category && category['type'] !== expectedCategoryType) pushIssue(issues, 'error', 'category_type_mismatch', '日常收支的分类与收入/支出类型不一致', 'transaction', id);
    }
  }
  for (const [originalId, total] of refundTotals) {
    const original = transactionById.get(originalId);
    if (!original || original['isDeleted'] === true || original['recordState'] === 'voided') continue;
    try {
      if (total.gt(String(original['amount'] ?? '0'))) pushIssue(issues, 'error', 'refund_amount_exceeded', '退款冲减合计超过原支出', 'transaction', originalId);
    } catch {
      pushIssue(issues, 'error', 'invalid_transaction_amount', '退款关联的原支出金额无效', 'transaction', originalId);
    }
  }
  for (const row of rows(dataObj, 'transactionTemplates')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, categoryIds, r?.['category'], 'missing_category_ref', '交易模板引用了不存在的分类', 'transaction_template', id);
    requireRef(issues, assetIds, r?.['assetId'], 'missing_asset_ref', '交易模板引用了不存在的资产', 'transaction_template', id);
    requireRef(issues, accountIds, r?.['accountId'], 'missing_account_ref', '交易模板引用了不存在的账户', 'transaction_template', id);
    requireRef(issues, payeeIds, r?.['payeeId'], 'missing_payee_ref', '交易模板引用了不存在的商户', 'transaction_template', id);
    requireRefs(issues, tagIds, r?.['tagIds'], 'missing_tag_ref', '交易模板引用了不存在的标签', 'transaction_template', id);
    requireRef(issues, locationIds, r?.['locationId'], 'missing_location_ref', '交易模板引用了不存在的地点', 'transaction_template', id);
  }
  for (const row of splitRows) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, transactionIds, r?.['transactionId'], 'missing_transaction_ref', '拆分明细引用了不存在的流水', 'transaction_split', id);
    requireRef(issues, categoryIds, r?.['category'], 'missing_category_ref', '拆分明细引用了不存在的分类', 'transaction_split', id);
  }
  for (const row of rows(dataObj, 'budgetCategories')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, categoryIds, r?.['category'], 'missing_category_ref', '预算引用了不存在的分类', 'budget_category', id);
    if (typeof r?.['assetId'] !== 'string' || !r['assetId']) pushIssue(issues, 'error', 'required_field_missing', '预算缺少币种', 'budget_category', id);
    requireRef(issues, assetIds, r?.['assetId'], 'missing_asset_ref', '预算引用了不存在的币种', 'budget_category', id);
  }
  for (const row of rows(dataObj, 'scheduledTransactions')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, assetIds, r?.['assetId'], 'missing_asset_ref', '定期交易引用了不存在的资产', 'scheduled_transaction', id);
    requireRef(issues, assetIds, r?.['transferAssetId'], 'missing_asset_ref', '定期转账引用了不存在的目标资产', 'scheduled_transaction', id);
    requireRef(issues, accountIds, r?.['accountId'], 'missing_account_ref', '定期交易引用了不存在的账户', 'scheduled_transaction', id);
    requireRef(issues, accountIds, r?.['transferAccountId'], 'missing_account_ref', '定期转账引用了不存在的目标账户', 'scheduled_transaction', id);
    requireRef(issues, categoryIds, r?.['category'], 'missing_category_ref', '定期交易引用了不存在的分类', 'scheduled_transaction', id);
    requireRef(issues, payeeIds, r?.['payeeId'], 'missing_payee_ref', '定期交易引用了不存在的商户', 'scheduled_transaction', id);
  }
  for (const row of rows(dataObj, 'scheduledExecutions')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, scheduleIds, r?.['scheduleId'], 'missing_schedule_ref', '定期执行引用了不存在的计划', 'scheduled_execution', id);
    requireRef(issues, transactionIds, r?.['transactionId'], 'missing_transaction_ref', '定期执行引用了不存在的流水', 'scheduled_execution', id);
  }
  for (const r of reconciliationRows) {
    if (r['isDeleted'] === true) continue;
    const id = rowId(r);
    requireRef(issues, accountIds, r?.['accountId'], 'missing_account_ref', '对账会话引用了不存在的账户', 'reconciliation_session', id);
    requireRef(issues, assetIds, r?.['assetId'], 'missing_asset_ref', '对账会话引用了不存在的资产', 'reconciliation_session', id);
    if (!['open', 'closed'].includes(String(r['status'] ?? ''))) {
      pushIssue(issues, 'error', 'invalid_reconciliation_status', '对账状态无效', 'reconciliation_session', id);
    }
    if (r['status'] === 'closed' && (typeof r['closedAt'] !== 'string' || !r['closedAt'])) {
      pushIssue(issues, 'error', 'missing_reconciliation_closed_at', '已关闭对账缺少关闭时间', 'reconciliation_session', id);
    }
  }
  const reconciliationItemKeys = new Set<string>();
  for (const r of reconciliationItemRows) {
    if (r['isDeleted'] === true) continue;
    const id = rowId(r);
    requireRef(issues, reconciliationIds, r?.['reconciliationId'], 'missing_reconciliation_ref', '对账项目引用了不存在的批次', 'reconciliation_item', id);
    requireRef(issues, transactionIds, r?.['transactionId'], 'missing_transaction_ref', '对账项目引用了不存在的流水', 'reconciliation_item', id);
    requireRef(issues, accountIds, r?.['accountId'], 'missing_account_ref', '对账项目引用了不存在的账户', 'reconciliation_item', id);
    requireRef(issues, assetIds, r?.['assetId'], 'missing_asset_ref', '对账项目引用了不存在的币种', 'reconciliation_item', id);
    if (r['previousStatus'] !== 'pending' && r['previousStatus'] !== 'cleared') {
      pushIssue(issues, 'error', 'invalid_reconciliation_previous_status', '对账项目的原流水状态无效', 'reconciliation_item', id);
    }
    const session = reconciliationById.get(String(r['reconciliationId'] ?? ''));
    if (session && (session['accountId'] !== r['accountId'] || session['assetId'] !== r['assetId'])) {
      pushIssue(issues, 'error', 'reconciliation_item_scope_mismatch', '对账项目与批次的账户或币种不一致', 'reconciliation_item', id);
    }
    const uniqueKey = `${String(r['transactionId'] ?? '')}\0${String(r['accountId'] ?? '')}\0${String(r['assetId'] ?? '')}`;
    if (reconciliationItemKeys.has(uniqueKey)) {
      pushIssue(issues, 'error', 'duplicate_reconciliation_item', '同一流水、账户和币种不能重复对账', 'reconciliation_item', id);
    }
    reconciliationItemKeys.add(uniqueKey);
    const transaction = transactionById.get(String(r['transactionId'] ?? ''));
    if (transaction && session) {
      if (transaction['isDeleted'] === true || transaction['recordState'] === 'voided') {
        pushIssue(issues, 'error', 'inactive_reconciliation_transaction', '对账项目引用的流水已删除或作废', 'reconciliation_item', id);
      }
      if (String(transaction['date'] ?? '') > String(session['statementDate'] ?? '')) {
        pushIssue(issues, 'error', 'reconciliation_item_after_statement', '对账项目日期晚于账单截止日', 'reconciliation_item', id);
      }
      if (session['adjustmentTransactionId'] === transaction['id']
        && (transaction['type'] !== 'adjustment' || transaction['reconciliationSessionId'] !== session['id'])) {
        pushIssue(issues, 'error', 'reconciliation_adjustment_mismatch', '对账调整流水与对账批次不一致', 'reconciliation_item', id);
      }
      try {
        const expected = accountTransactionPostings(transaction as unknown as Transaction, rows(dataObj, 'accounts') as unknown as import('@zichan/core').Account[])
          .filter((posting) => posting.accountId === session['accountId'] && posting.assetId === session['assetId'])
          .reduce((total, posting) => total.plus(posting.amount), D(0));
        if (!expected.eq(String(r['postingAmount'] ?? ''))) {
          pushIssue(issues, 'error', 'reconciliation_posting_mismatch', '对账项目金额与流水实际过账金额不一致', 'reconciliation_item', id);
        }
      } catch {
        pushIssue(issues, 'error', 'invalid_reconciliation_posting', '无法计算对账项目的流水过账金额', 'reconciliation_item', id);
      }
    }
  }
  for (const session of reconciliationRows.filter((row) => row['isDeleted'] !== true)) {
    const id = rowId(session);
    const activeItems = reconciliationItemRows.filter((row) =>
      row['isDeleted'] !== true && row['reconciliationId'] === session['id']);
    try {
      const selected = activeItems.reduce((total, item) => total.plus(String(item['postingAmount'] ?? '')), D(0));
      const cleared = D(String(session['openingBalance'] ?? '')).plus(selected);
      const difference = D(String(session['statementBalance'] ?? '')).minus(cleared);
      if (!selected.eq(String(session['selectedTotal'] ?? ''))) {
        pushIssue(issues, 'error', 'reconciliation_selected_total_mismatch', '已选流水合计与对账项目不一致', 'reconciliation_session', id);
      }
      if (!cleared.eq(String(session['clearedBalance'] ?? ''))) {
        pushIssue(issues, 'error', 'reconciliation_cleared_balance_mismatch', '清算余额不等于期初余额加已选流水合计', 'reconciliation_session', id);
      }
      if (!difference.eq(String(session['difference'] ?? ''))) {
        pushIssue(issues, 'error', 'reconciliation_difference_mismatch', '对账差额不等于账单余额减清算余额', 'reconciliation_session', id);
      }
      if (session['status'] === 'closed' && !difference.isZero()) {
        pushIssue(issues, 'error', 'reconciliation_closed_with_difference', '差额不为零的对账不能关闭', 'reconciliation_session', id);
      }
      if (session['adjustmentTransactionId']
        && !activeItems.some((item) => item['transactionId'] === session['adjustmentTransactionId'])) {
        pushIssue(issues, 'error', 'missing_reconciliation_adjustment_item', '对账批次缺少对应的调整项目', 'reconciliation_session', id);
      }
    } catch {
      pushIssue(issues, 'error', 'invalid_reconciliation_amount', '对账金额格式无效', 'reconciliation_session', id);
    }
  }
  for (const row of rows(dataObj, 'gameAccounts')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, gameIds, r?.['gameId'], 'missing_game_ref', '游戏账号引用了不存在的游戏', 'game_account', id);
  }
  for (const row of rows(dataObj, 'gameSeasons')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, gameIds, r?.['gameId'], 'missing_game_ref', '赛季引用了不存在的游戏', 'game_season', id);
  }
  for (const row of rows(dataObj, 'gameRecords')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, gameIds, r?.['gameId'], 'missing_game_ref', '游戏记录引用了不存在的游戏', 'game_record', id);
    requireRef(issues, seasonIds, r?.['seasonId'], 'missing_season_ref', '游戏记录引用了不存在的赛季', 'game_record', id);
    requireRef(issues, gameAccountIds, r?.['gameAccountId'], 'missing_game_account_ref', '游戏记录引用了不存在的账号', 'game_record', id);
    const gameId = typeof r?.['gameId'] === 'string' ? r['gameId'] : undefined;
    const seasonId = typeof r?.['seasonId'] === 'string' ? r['seasonId'] : undefined;
    const accountId = typeof r?.['gameAccountId'] === 'string' ? r['gameAccountId'] : undefined;
    if (gameId && seasonId && seasonGame.get(seasonId) !== gameId) pushIssue(issues, 'error', 'season_game_mismatch', '游戏记录的赛季不属于所选游戏', 'game_record', id);
    if (gameId && accountId && gameAccountGame.get(accountId) !== gameId) pushIssue(issues, 'error', 'account_game_mismatch', '游戏记录的账号不属于所选游戏', 'game_record', id);
    requireRef(issues, assetIds, r?.['settlementAssetId'], 'missing_asset_ref', '游戏记录引用了不存在的结算资产', 'game_record', id);
    requireRef(issues, assetIds, r?.['feeAssetId'], 'missing_asset_ref', '游戏记录引用了不存在的手续费资产', 'game_record', id);
  }
  const gameRecordIds = referenceIds['game_record'] ?? new Set<string>();
  const gameCashflowKeys = new Set<string>();
  for (const row of rows(dataObj, 'gameCashflowLinks')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, gameRecordIds, r?.['gameRecordId'], 'missing_game_record_ref', '游戏资金关联引用了不存在的游戏记录', 'game_cashflow_link', id);
    requireRef(issues, transactionIds, r?.['transactionId'], 'missing_transaction_ref', '游戏资金关联引用了不存在的流水', 'game_cashflow_link', id);
    requireRef(issues, assetIds, r?.['sourceAssetId'], 'missing_asset_ref', '游戏资金关联引用了不存在的币种', 'game_cashflow_link', id);
    requireRef(issues, accountIds, r?.['accountId'], 'missing_account_ref', '游戏资金关联引用了不存在的账户', 'game_cashflow_link', id);
    const role = String(r?.['role'] ?? '');
    if (!['settlement', 'fee'].includes(role)) pushIssue(issues, 'error', 'invalid_game_cashflow_role', '游戏资金关联角色无效', 'game_cashflow_link', id);
    const key = `${String(r?.['gameRecordId'] ?? '')}:${role}`;
    if (gameCashflowKeys.has(key)) pushIssue(issues, 'error', 'duplicate_game_cashflow_role', '同一游戏记录的资金角色只能关联一次', 'game_cashflow_link', id);
    gameCashflowKeys.add(key);
  }
  for (const row of rows(dataObj, 'fixedAssets')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, assetIds, r?.['baseCurrencyAssetId'], 'missing_asset_ref', '固定资产引用了不存在的结算资产', 'fixed_asset', id);
    requireRef(issues, fixedCategoryIds, r?.['categoryId'], 'missing_fixed_category_ref', '物品资产引用了不存在的分类', 'fixed_asset', id);
    if (r?.['bundledFromAssetId']) requireRef(issues, fixedAssetIds, r['bundledFromAssetId'], 'missing_fixed_asset_ref', '原配件所属物品不存在', 'fixed_asset', id);
    const category = rows(dataObj, 'fixedAssetCategories').map(asObj)
      .find((candidate) => candidate?.['id'] === r?.['categoryId']);
    const parent = rows(dataObj, 'fixedAssetCategories').map(asObj)
      .find((candidate) => candidate?.['id'] === category?.['parentId']);
    const hasChildren = rows(dataObj, 'fixedAssetCategories').map(asObj)
      .some((candidate) => candidate?.['parentId'] === category?.['id'] && candidate?.['isDeleted'] !== true);
    if (category && (typeof category['parentId'] !== 'string' || !parent || parent['parentId'] || hasChildren)) {
      pushIssue(issues, 'error', 'fixed_category_not_leaf', '物品资产必须使用有效的二级叶子分类', 'fixed_asset', id);
    }
  }
  for (const row of rows(dataObj, 'fixedAssetEvents')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, fixedAssetIds, r?.['fixedAssetId'], 'missing_fixed_asset_ref', '固定资产事件引用了不存在的资产', 'fixed_asset_event', id);
    if (r?.['hostAssetId']) requireRef(issues, fixedAssetIds, r['hostAssetId'], 'missing_fixed_asset_ref', '配件安装目标不存在', 'fixed_asset_event', id);
    if (r?.['parentSaleEventId']) requireRef(issues, new Set(fixedEventById.keys()), r['parentSaleEventId'], 'missing_fixed_event_ref', '配件随售关联的整机出售事件不存在', 'fixed_asset_event', id);
  }
  const purchaseEventsByAsset = new Map<string, Record<string, unknown>[]>();
  for (const event of fixedEventRows.filter((row) => row['isDeleted'] !== true)) {
    const type = String(event['type'] ?? '') as FixedEventType;
    const direction = FIXED_EVENT_CASHFLOW_DIRECTION[type];
    const mode = event['cashflowMode'];
    if (direction && !['record_only', 'linked_transaction', 'create_transaction'].includes(String(mode))) {
      pushIssue(issues, 'error', 'cashflow_mode_invalid', '有资金影响的物品事件缺少有效资金模式', 'fixed_asset_event', rowId(event));
    }
    if (!direction && mode !== undefined && mode !== null && mode !== '') {
      pushIssue(issues, 'error', 'cashflow_mode_invalid', '无资金影响的物品事件不应设置资金模式', 'fixed_asset_event', rowId(event));
    }
    if (type !== 'purchase') continue;
    const assetId = String(event['fixedAssetId'] ?? '');
    const list = purchaseEventsByAsset.get(assetId) ?? [];
    list.push(event);
    purchaseEventsByAsset.set(assetId, list);
  }
  for (const [assetId, events] of purchaseEventsByAsset) {
    if (events.length > 1) pushIssue(issues, 'error', 'duplicate_purchase_event', '同一物品只能有一条购买事件', 'fixed_asset', assetId);
  }
  for (const row of rows(dataObj, 'fixedAssetUsageMetrics')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, fixedAssetIds, r?.['fixedAssetId'], 'missing_fixed_asset_ref', '用量指标引用了不存在的物品资产', 'fixed_asset_usage_metric', id);
  }
  for (const row of rows(dataObj, 'fixedAssetUsageLogs')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, fixedAssetIds, r?.['fixedAssetId'], 'missing_fixed_asset_ref', '用量记录引用了不存在的物品资产', 'fixed_asset_usage_log', id);
    requireRef(issues, fixedMetricIds, r?.['metricId'], 'missing_usage_metric_ref', '用量记录引用了不存在的指标', 'fixed_asset_usage_log', id);
  }
  for (const key of ['fixedAssetConsumables', 'fixedAssetGoals'] as const) {
    for (const row of rows(dataObj, key)) {
      const r = asObj(row); const id = rowId(row);
      if (!r || r['isDeleted'] === true) continue;
      requireRef(issues, fixedAssetIds, r?.['fixedAssetId'], 'missing_fixed_asset_ref', '物品附属记录引用了不存在的物品资产', key === 'fixedAssetConsumables' ? 'fixed_asset_consumable' : 'fixed_asset_goal', id);
      requireRef(issues, fixedMetricIds, r?.['usageMetricId'] ?? r?.['metricId'], 'missing_usage_metric_ref', '物品附属记录引用了不存在的用量指标', key === 'fixedAssetConsumables' ? 'fixed_asset_consumable' : 'fixed_asset_goal', id);
      if (key === 'fixedAssetConsumables' && !['record_only', 'linked_transaction', 'create_transaction'].includes(String(r?.['cashflowMode']))) {
        pushIssue(issues, 'error', 'cashflow_mode_invalid', '耗材缺少有效资金模式', 'fixed_asset_consumable', id);
      }
    }
  }

  const splitTotals = new Map<string, ReturnType<typeof D>>();
  const splitRemainders = new Map<string, number>();
  for (const row of splitRows) {
    const r = asObj(row);
    if (!r || r['isDeleted'] === true || typeof r['transactionId'] !== 'string') continue;
    const parent = transactionById.get(r['transactionId']);
    const category = typeof r['category'] === 'string' ? categoryById.get(r['category']) : undefined;
    if (!parent || !['income', 'expense'].includes(String(parent['type']))) {
      pushIssue(issues, 'error', 'invalid_split_parent', '只有收入或支出流水可以包含拆分项目', 'transaction_split', rowId(row));
    }
    if (!category || !category['parentId'] || categoryParentIds.has(String(category['id'])) || category['type'] !== parent?.['type']) {
      pushIssue(issues, 'error', 'invalid_split_category', '拆分项目必须使用与流水类型一致的叶子二级分类', 'transaction_split', rowId(row));
    }
    if (r['isRemainder'] === true) {
      splitRemainders.set(r['transactionId'], (splitRemainders.get(r['transactionId']) ?? 0) + 1);
      if (r['category'] !== parent?.['category']) pushIssue(issues, 'error', 'invalid_split_remainder', '未拆分余项必须归入流水主分类', 'transaction_split', rowId(row));
    }
    try {
      const amount = D(String(r['amount'] ?? '0'));
      if (!amount.gt(0)) throw new Error('non-positive');
      splitTotals.set(r['transactionId'], (splitTotals.get(r['transactionId']) ?? D(0)).plus(amount));
    } catch {
      pushIssue(issues, 'error', 'invalid_split_amount', '拆分明细金额必须为正数', 'transaction_split', rowId(row));
    }
  }
  for (const [transactionId, total] of splitTotals) {
    const parent = transactionById.get(transactionId);
    if (!parent || parent['isDeleted'] === true) continue;
    try {
      const limit = parent['amount'];
      if (!total.eq(String(limit ?? '0'))) pushIssue(issues, 'error', 'split_total_mismatch', '拆分金额合计必须精确等于流水金额', 'transaction', transactionId);
    } catch {
      pushIssue(issues, 'error', 'invalid_transaction_amount', '原流水包含非法金额', 'transaction', transactionId);
    }
    if ((splitRemainders.get(transactionId) ?? 0) > 1) pushIssue(issues, 'error', 'multiple_split_remainders', '同一流水最多只能有一个未拆分余项', 'transaction', transactionId);
  }

  const allocationTotals = new Map<string, ReturnType<typeof D>>();
  for (const row of rows(dataObj, 'refundAllocations')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, transactionIds, r['refundTransactionId'], 'missing_transaction_ref', '退款分配引用了不存在的退款流水', 'refund_allocation', id);
    requireRef(issues, transactionIds, r['sourceTransactionId'], 'missing_transaction_ref', '退款分配引用了不存在的原支出', 'refund_allocation', id);
    requireRef(issues, categoryIds, r['categoryId'], 'missing_category_ref', '退款分配引用了不存在的冻结分类', 'refund_allocation', id);
    requireRef(issues, assetIds, r['assetId'], 'missing_asset_ref', '退款分配引用了不存在的冻结币种', 'refund_allocation', id);
    const refund = typeof r['refundTransactionId'] === 'string' ? transactionById.get(r['refundTransactionId']) : undefined;
    const source = typeof r['sourceTransactionId'] === 'string' ? transactionById.get(r['sourceTransactionId']) : undefined;
    const sourceSplit = typeof r['sourceSplitId'] === 'string' ? splitById.get(r['sourceSplitId']) : undefined;
    if (!refund || refund['type'] !== 'refund' || !source || source['type'] !== 'expense' || refund['refundForId'] !== source['id']) {
      pushIssue(issues, 'error', 'refund_allocation_mismatch', '退款分配与退款流水或原支出不一致', 'refund_allocation', id);
    }
    if (r['sourceSplitId'] && (!sourceSplit || sourceSplit['transactionId'] !== source?.['id'])) {
      pushIssue(issues, 'error', 'refund_split_mismatch', '退款分配引用的原拆分项目不属于原支出', 'refund_allocation', id);
    }
    if (r['assetId'] !== source?.['assetId'] || typeof r['categoryPathSnapshot'] !== 'string' || !r['categoryPathSnapshot'].trim()) {
      pushIssue(issues, 'error', 'refund_snapshot_invalid', '退款分配缺少有效的冻结分类路径或币种', 'refund_allocation', id);
    }
    try {
      const amount = D(String(r['amount'] ?? '0'));
      if (!amount.gt(0)) throw new Error('non-positive');
      if (refund) allocationTotals.set(String(refund['id']), (allocationTotals.get(String(refund['id'])) ?? D(0)).plus(amount));
    } catch {
      pushIssue(issues, 'error', 'invalid_refund_amount', '退款分配金额必须为正数', 'refund_allocation', id);
    }
  }
  for (const transaction of transactionRows.filter((row) => row['isDeleted'] !== true && row['type'] === 'refund')) {
    let expected: ReturnType<typeof D>;
    try { expected = D(String(transaction['refundAppliedAmount'] ?? '0')); } catch { continue; }
    if (!(allocationTotals.get(String(transaction['id'])) ?? D(0)).eq(expected)) {
      pushIssue(issues, 'error', 'refund_allocation_total_mismatch', '退款分配合计必须等于冻结的退款冲减金额', 'transaction', rowId(transaction));
    }
  }

  const cashflowByTransaction = new Map<string, ReturnType<typeof D>>();
  const cashflowBySource = new Map<string, { count: number; total: ReturnType<typeof D> }>();
  for (const row of rows(dataObj, 'fixedAssetCashflowLinks')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    requireRef(issues, fixedAssetIds, r['fixedAssetId'], 'missing_fixed_asset_ref', '资金关联引用了不存在的物品资产', 'fixed_asset_cashflow_link', id);
    requireRef(issues, transactionIds, r['transactionId'], 'missing_transaction_ref', '资金关联引用了不存在的流水', 'fixed_asset_cashflow_link', id);
    requireRef(issues, assetIds, r['sourceAssetId'], 'missing_asset_ref', '资金关联引用了不存在的来源币种', 'fixed_asset_cashflow_link', id);
    requireRef(issues, assetIds, r['baseAssetId'], 'missing_asset_ref', '资金关联引用了不存在的记账币种', 'fixed_asset_cashflow_link', id);
    const sourceType = r['sourceType'];
    const sourceId = typeof r['sourceId'] === 'string' ? r['sourceId'] : '';
    const source = sourceType === 'event'
      ? fixedEventById.get(sourceId)
      : sourceType === 'consumable' ? fixedConsumableById.get(sourceId) : undefined;
    if (!source) {
      pushIssue(issues, 'error', 'missing_cashflow_source', '资金关联引用了不存在的物品事件或耗材', 'fixed_asset_cashflow_link', id);
    }
    const fixed = typeof r['fixedAssetId'] === 'string' ? fixedAssetById.get(r['fixedAssetId']) : undefined;
    const transaction = typeof r['transactionId'] === 'string' ? transactionById.get(r['transactionId']) : undefined;
    const expectedDirection = sourceType === 'event'
      ? FIXED_EVENT_CASHFLOW_DIRECTION[String(source?.['type'] ?? '') as FixedEventType]
      : sourceType === 'consumable' ? 'outflow' : undefined;
    const expectedType = expectedDirection === 'inflow' ? 'income' : 'expense';
    const expectedOwnership = source?.['cashflowMode'] === 'create_transaction' ? 'created' : 'linked';
    if (!source || source['isDeleted'] === true || source['fixedAssetId'] !== fixed?.['id']
      || !expectedDirection || r['direction'] !== expectedDirection
      || !transaction || transaction['type'] !== expectedType || transaction['recordState'] === 'voided' || transaction['isDeleted'] === true
      || r['ownership'] !== expectedOwnership
      || r['sourceAssetId'] !== transaction['assetId'] || r['baseAssetId'] !== fixed?.['baseCurrencyAssetId']) {
      pushIssue(issues, 'error', 'cashflow_link_mismatch', '物品资金关联与来源记录、流水方向、所有权或币种不一致', 'fixed_asset_cashflow_link', id);
    }
    try {
      const sourceAmount = D(String(r['sourceAmount'] ?? '0'));
      const amountBase = D(String(r['amountBase'] ?? '0'));
      const rate = D(String(r['fxRateSnapshot'] ?? '0'));
      if (!sourceAmount.gt(0) || !amountBase.gt(0) || !rate.gt(0) || !sourceAmount.times(rate).eq(amountBase)
        || !amountBase.eq(String(source?.['amountBase'] ?? '0'))) throw new Error('invalid');
      if (transaction) cashflowByTransaction.set(String(transaction['id']), (cashflowByTransaction.get(String(transaction['id'])) ?? D(0)).plus(sourceAmount));
      const key = `${String(sourceType)}:${sourceId}`;
      const aggregate = cashflowBySource.get(key) ?? { count: 0, total: D(0) };
      aggregate.count += 1;
      aggregate.total = aggregate.total.plus(amountBase);
      cashflowBySource.set(key, aggregate);
    } catch {
      pushIssue(issues, 'error', 'invalid_cashflow_amount', '资金关联金额、来源金额或冻结汇率无效', 'fixed_asset_cashflow_link', id);
    }
  }
  for (const [transactionId, allocated] of cashflowByTransaction) {
    const transaction = transactionById.get(transactionId);
    try { if (transaction && allocated.gt(String(transaction['amount'] ?? '0'))) pushIssue(issues, 'error', 'cashflow_amount_exceeded', '物品资金关联合计超过来源流水金额', 'transaction', transactionId); }
    catch { pushIssue(issues, 'error', 'invalid_transaction_amount', '资金来源流水金额无效', 'transaction', transactionId); }
  }
  const cashflowSources = [
    ...fixedEventRows.filter((row) => row['isDeleted'] !== true && !!FIXED_EVENT_CASHFLOW_DIRECTION[String(row['type'] ?? '') as FixedEventType])
      .map((row) => ({ type: 'event', row, entityType: 'fixed_asset_event' })),
    ...fixedConsumableRows.filter((row) => row['isDeleted'] !== true)
      .map((row) => ({ type: 'consumable', row, entityType: 'fixed_asset_consumable' })),
  ];
  for (const source of cashflowSources) {
    const mode = source.row['cashflowMode'];
    const aggregate = cashflowBySource.get(`${source.type}:${String(source.row['id'])}`) ?? { count: 0, total: D(0) };
    try {
      const amount = D(String(source.row['amountBase'] ?? '0'));
      if ((mode === 'record_only' && aggregate.count > 0)
        || (mode !== 'record_only' && (aggregate.count !== 1 || !aggregate.total.eq(amount)))) {
        pushIssue(issues, 'error', 'cashflow_total_mismatch', '物品资金关联必须与来源金额和资金模式一一对应', source.entityType, rowId(source.row));
      }
    } catch {
      pushIssue(issues, 'error', 'invalid_cashflow_amount', '物品资金来源金额无效', source.entityType, rowId(source.row));
    }
  }

  const attachmentTargets: Record<string, Set<string>> = {
    transaction: transactionIds,
    conversion_chain: referenceChainIds,
    game: gameIds,
    game_account: gameAccountIds,
    game_record: referenceIds['game_record'] ?? new Set<string>(),
    fixed_asset: fixedAssetIds,
    fixed_asset_event: referenceIds['fixed_asset_event'] ?? new Set<string>(),
    fixed_asset_consumable: referenceIds['fixed_asset_consumable'] ?? new Set<string>(),
    fixed_asset_usage_log: referenceIds['fixed_asset_usage_log'] ?? new Set<string>(),
    price_mark: referenceIds['price_mark'] ?? new Set<string>(),
    asset: assetIds,
    account: accountIds,
  };
  for (const row of rows(dataObj, 'attachments')) {
    const r = asObj(row); const id = rowId(row);
    if (!r || r['isDeleted'] === true) continue;
    const entityType = typeof r?.['entityType'] === 'string' ? r['entityType'] : '';
    const target = attachmentTargets[entityType];
    if (!target) pushIssue(issues, 'error', 'unknown_attachment_entity', `附件使用了未知关联类型 ${entityType || '空'}`, 'attachment', id);
    else requireRef(issues, target, r?.['entityId'], 'missing_attachment_ref', '附件引用了不存在的记录', 'attachment', id);
  }

  return { ok: !issues.some((i) => i.level === 'error'), summary, issues };
}

export const validateLedgerBackup = preflightImport;

/** Full snapshot of every entity (including soft-deleted) — a portable backup. */
export async function exportLedger(store: SqlLedgerStore): Promise<LedgerBackup> {
  const all = { includeDeleted: true } as const;
  const costBasisOpenings = await store.costBasisOpenings.list(all);
  const conversionOperations = await store.conversionOperations.list(all);
  const chainRows = await store.conversionChains.list(all);
  const chains = await Promise.all(
    chainRows.map(async (chain) => ({ chain, steps: await store.listStepsByChain(chain.id) })),
  );
  const [
    assets, accounts, settings, lots, lotConsumptions, priceMarks, dcaPlans, dcaExecutions,
    games, gameAccounts, gameSeasons, gameRecords, gameCashflowLinks, fixedAssets, fixedAssetCategories, fixedAssetEvents, fixedAssetCashflowLinks,
    fixedAssetUsageMetrics, fixedAssetUsageLogs, fixedAssetConsumables, fixedAssetGoals,
    attachments, categories, transactionTags, transactionLocations, transactionTemplates, transactionSavedViews,
    payees, transactions, transactionSplits, refundAllocations, budgetCategories, scheduledTransactions, scheduledExecutions,
    reconciliationSessions, reconciliationItems, calendarEntries, calendarOccurrenceStates,
  ] = await Promise.all([
    store.assets.list(all), store.accounts.list(all), store.settings.list(all),
    store.lots.list(all), store.lotConsumptions.list(all), store.priceMarks.list(all),
    store.dcaPlans.list(all), store.dcaExecutions.list(all), store.games.list(all),
    store.gameAccounts.list(all), store.gameSeasons.list(all), store.gameRecords.list(all),
    store.gameCashflowLinks.list(all),
    store.fixedAssets.list(all), store.fixedAssetCategories.list(all), store.fixedAssetEvents.list(all),
    store.fixedAssetCashflowLinks.list(all),
    store.fixedAssetUsageMetrics.list(all), store.fixedAssetUsageLogs.list(all),
    store.fixedAssetConsumables.list(all), store.fixedAssetGoals.list(all),
    store.attachments.list(all), store.categories.list(all), store.transactionTags.list(all),
    store.transactionLocations.list(all), store.transactionTemplates.list(all), store.transactionSavedViews.list(all), store.payees.list(all),
    store.transactions.list(all), store.transactionSplits.list(all), store.refundAllocations.list(all), store.budgetCategories.list(all),
    store.scheduledTransactions.list(all), store.scheduledExecutions.list(all),
    store.reconciliationSessions.list(all), store.reconciliationItems.list(all),
    store.calendarEntries.list(all), store.calendarOccurrenceStates.list(all),
  ]);
  const costV2 = conversionOperations.length > 0 || costBasisOpenings.length > 0 || chains.some(({ chain }) => chain.costQuotes?.length || chain.type === 'swap') || transactions.some((row) => row.costQuote);
  return {
    version: costV2 ? 8 : 7,
    ...(costV2 ? { costBasisOpenings, conversionOperations } : {}), exportedAt: new Date().toISOString(), chains,
    assets, accounts, settings, lots, lotConsumptions, priceMarks, dcaPlans, dcaExecutions,
    games, gameAccounts, gameSeasons, gameRecords, gameCashflowLinks, fixedAssets, fixedAssetCategories, fixedAssetEvents, fixedAssetCashflowLinks,
    fixedAssetUsageMetrics, fixedAssetUsageLogs, fixedAssetConsumables, fixedAssetGoals, attachments,
    categories, transactionTags, transactionLocations, transactionTemplates, transactionSavedViews, payees, transactions, transactionSplits, refundAllocations, budgetCategories,
    scheduledTransactions, scheduledExecutions, reconciliationSessions, reconciliationItems, calendarEntries, calendarOccurrenceStates,
  };
}

export interface ImportResult {
  entities: number;
  chains: number;
}

export interface RestoreResult extends ImportResult {
  removed: number;
}

export interface ImportLedgerOptions {
  /** Runs inside the same SQLite transaction after all imported entities exist. */
  afterImport?: (store: SqlLedgerStore) => Promise<void>;
  /** Runs immediately after the outer import/restore SQLite transaction commits. */
  onCommitted?: (result: ImportResult | RestoreResult) => void | Promise<void>;
}


export async function importLedger(
  store: SqlLedgerStore,
  data: LedgerBackup,
  options: ImportLedgerOptions = {},
): Promise<ImportResult> {
  const sourcePreflight = preflightImport(data);
  if (!sourcePreflight.ok) throw new Error(`importLedger: preflight failed (${sourcePreflight.issues.filter((i) => i.level === 'error').map((i) => `${i.code}: ${i.message}`).join('; ')})`);
  const preflight = preflightImport(data);
  if (!preflight.ok) {
    throw new Error(`importLedger: preflight failed (${preflight.issues.filter((i) => i.level === 'error').map((i) => `${i.code}: ${i.message}`).join('; ')})`);
  }

  return store.runInAuditBatch('导入账本', (batchStore) => batchStore.withBackupImportContext(async (store) => {
    let entities = 0;
    const putAll = async (coll: { put: (e: never) => Promise<unknown> }, rows: unknown[]) => {
      for (const row of rows) {
        await coll.put(row as never);
        entities += 1;
      }
    };
    const hierarchyFirst = (rows: unknown[]): unknown[] =>
      [...rows].sort((left, right) => {
        const leftParent = asObj(left)?.['parentId'];
        const rightParent = asObj(right)?.['parentId'];
        return Number(typeof leftParent === 'string' && Boolean(leftParent))
          - Number(typeof rightParent === 'string' && Boolean(rightParent));
      });
    const dependencyFirst = <T extends { id: string }>(rows: T[], parentId: (row: T) => string | undefined): T[] => {
      const byId = new Map(rows.map((row) => [row.id, row]));
      const visited = new Set<string>();
      const visiting = new Set<string>();
      const ordered: T[] = [];
      const visit = (row: T): void => {
        if (visited.has(row.id)) return;
        if (visiting.has(row.id)) throw new Error(`importLedger: cyclic fixed-asset reference (${row.id})`);
        visiting.add(row.id);
        const parent = byId.get(parentId(row) ?? '');
        if (parent) visit(parent);
        visiting.delete(row.id);
        visited.add(row.id);
        ordered.push(row);
      };
      rows.forEach(visit);
      return ordered;
    };
    const transactions = [...data.transactions].sort((left, right) =>
      Number(left.type === 'refund') - Number(right.type === 'refund'));
    const splitsByTransaction = new Map<string, typeof data.transactionSplits>();
    for (const split of data.transactionSplits) {
      const rows = splitsByTransaction.get(split.transactionId) ?? [];
      rows.push(split);
      splitsByTransaction.set(split.transactionId, rows);
    }
    const refundsByTransaction = new Map<string, typeof data.refundAllocations>();
    for (const allocation of data.refundAllocations) {
      const rows = refundsByTransaction.get(allocation.refundTransactionId) ?? [];
      rows.push(allocation);
      refundsByTransaction.set(allocation.refundTransactionId, rows);
    }

    // Restore in dependency order. The scoped import context accepts historical
    // references to archived rows, but still rejects missing or deleted targets.
    await putAll(store.assets, data.assets);
    await putAll(store.accounts, data.accounts);
    await putAll(store.categories, hierarchyFirst(data.categories));
    await putAll(store.fixedAssetCategories, hierarchyFirst(data.fixedAssetCategories));
    await putAll(store.transactionTags, data.transactionTags);
    await putAll(store.transactionLocations, data.transactionLocations);
    await putAll(store.games, data.games);
    for (const { chain, steps } of data.chains) {
      await store.saveChainWithSteps(chain, steps);
    }
    await putAll(store.conversionOperations, data.conversionOperations ?? []);
    await putAll(store.settings, data.settings);
    await putAll(store.costBasisOpenings, data.costBasisOpenings ?? []);
    await putAll(store.priceMarks, data.priceMarks);
    await putAll(store.lots, data.lots);
    await putAll(store.lotConsumptions, data.lotConsumptions);
    await putAll(store.dcaPlans, data.dcaPlans);
    await putAll(store.dcaExecutions, data.dcaExecutions);
    await putAll(store.gameAccounts, data.gameAccounts);
    await putAll(store.gameSeasons, data.gameSeasons);
    await putAll(store.gameRecords, data.gameRecords);
    await putAll(store.gameCashflowLinks, data.gameCashflowLinks);
    await putAll(store.fixedAssets, dependencyFirst(data.fixedAssets as FixedAsset[], (row) => row.bundledFromAssetId));
    await putAll(store.fixedAssetEvents, dependencyFirst(data.fixedAssetEvents as FixedAssetEvent[], (row) => row.parentSaleEventId));
    await putAll(store.fixedAssetCashflowLinks, data.fixedAssetCashflowLinks);
    await putAll(store.fixedAssetUsageMetrics, data.fixedAssetUsageMetrics);
    await putAll(store.fixedAssetUsageLogs, data.fixedAssetUsageLogs);
    await putAll(store.fixedAssetConsumables, data.fixedAssetConsumables);
    await putAll(store.fixedAssetGoals, data.fixedAssetGoals);
    await putAll(store.payees, data.payees);
    await putAll(store.transactionTemplates, data.transactionTemplates);
    await putAll(store.transactionSavedViews, data.transactionSavedViews);
    const transactionKeys = data.transactions.map((row) => `transaction:${row.id}`);
    await store.withPrevalidatedAggregates(transactionKeys, async (aggregateStore) => {
      await putAll(aggregateStore.transactions, transactions);
      await putAll(aggregateStore.transactionSplits, data.transactionSplits);
      await putAll(aggregateStore.refundAllocations, data.refundAllocations);
      for (const transaction of data.transactions.filter((row) => !row.isDeleted)) {
        await aggregateStore.assertTransactionAggregate({
          transaction,
          splits: splitsByTransaction.get(transaction.id) ?? [],
          refundAllocations: refundsByTransaction.get(transaction.id) ?? [],
        });
      }
    });
    await putAll(store.budgetCategories, data.budgetCategories);
    await putAll(store.calendarEntries, data.calendarEntries ?? []);
    await putAll(store.calendarOccurrenceStates, data.calendarOccurrenceStates ?? []);
    await putAll(store.scheduledTransactions, data.scheduledTransactions);
    await putAll(store.scheduledExecutions, data.scheduledExecutions);
    const reconciliationKeys = data.reconciliationSessions.map((row) => `reconciliation:${row.id}`);
    await store.withPrevalidatedAggregates(reconciliationKeys, async (aggregateStore) => {
      await putAll(aggregateStore.reconciliationSessions, data.reconciliationSessions);
      await putAll(aggregateStore.reconciliationItems, data.reconciliationItems);
      for (const session of data.reconciliationSessions.filter((row) => !row.isDeleted)) {
        await aggregateStore.assertReconciliationAggregate(
          session,
          data.reconciliationItems.filter((row) => row.reconciliationId === session.id),
        );
      }
    });
    await putAll(store.attachments, data.attachments);
    if ((data.accounts as import('@zichan/core').Account[]).some(isDefaultAccount)) {
      await ensureDefaultAccounts(store);
    }
    await options.afterImport?.(batchStore);
    return { entities, chains: data.chains.length };
  }), 'import', { undoable: false, onCommitted: options.onCommitted });
}

/**
 * Replace the active ledger with a backup while preserving sync semantics.
 * Rows absent from the backup become tombstones, so the deletion can propagate
 * to other devices instead of silently resurrecting on the next sync.
 */
export async function restoreLedger(
  store: SqlLedgerStore,
  data: LedgerBackup,
  options: ImportLedgerOptions = {},
): Promise<RestoreResult> {
  const preflight = preflightImport(data);
  if (!preflight.ok) {
    throw new Error(`restoreLedger: preflight failed (${preflight.issues.filter((i) => i.level === 'error').map((i) => `${i.code}: ${i.message}`).join('; ')})`);
  }

  const rowsFor = (key: keyof LedgerBackup): unknown[] => {
    const value = data[key];
    return Array.isArray(value) ? value : [];
  };
  return store.runInAuditBatch('恢复账本', async (store) => {
    type RestoreCollection = {
      key: keyof LedgerBackup;
      type: string;
      storeKey: keyof SqlLedgerStore;
      coll: {
        list: () => Promise<import('@zichan/core').BaseEntity[]>;
        remove: (id: string, expectedVersion: number) => Promise<void>;
      };
    };
    // Dependants come first. Reference deletion is scoped to the exact rows
    // proven absent by preflight; aggregate validation still runs on the final snapshot.
    const collections: RestoreCollection[] = [
      { key: 'conversionOperations', type: 'conversion_operation', storeKey: 'conversionOperations', coll: store.conversionOperations },
      { key: 'costBasisOpenings', type: 'cost_basis_opening', storeKey: 'costBasisOpenings', coll: store.costBasisOpenings },
      { key: 'attachments', type: 'attachment', storeKey: 'attachments', coll: store.attachments },
      { key: 'reconciliationItems', type: 'reconciliation_item', storeKey: 'reconciliationItems', coll: store.reconciliationItems },
      { key: 'gameCashflowLinks', type: 'game_cashflow_link', storeKey: 'gameCashflowLinks', coll: store.gameCashflowLinks },
      { key: 'fixedAssetCashflowLinks', type: 'fixed_asset_cashflow_link', storeKey: 'fixedAssetCashflowLinks', coll: store.fixedAssetCashflowLinks },
      { key: 'transactionSplits', type: 'transaction_split', storeKey: 'transactionSplits', coll: store.transactionSplits },
      { key: 'refundAllocations', type: 'refund_allocation', storeKey: 'refundAllocations', coll: store.refundAllocations },
      { key: 'calendarOccurrenceStates', type: 'calendar_occurrence_state', storeKey: 'calendarOccurrenceStates', coll: store.calendarOccurrenceStates },
      { key: 'calendarEntries', type: 'calendar_entry', storeKey: 'calendarEntries', coll: store.calendarEntries },
      { key: 'scheduledExecutions', type: 'scheduled_execution', storeKey: 'scheduledExecutions', coll: store.scheduledExecutions },
      { key: 'transactions', type: 'transaction', storeKey: 'transactions', coll: store.transactions },
      { key: 'reconciliationSessions', type: 'reconciliation_session', storeKey: 'reconciliationSessions', coll: store.reconciliationSessions },
      { key: 'fixedAssetUsageLogs', type: 'fixed_asset_usage_log', storeKey: 'fixedAssetUsageLogs', coll: store.fixedAssetUsageLogs },
      { key: 'fixedAssetGoals', type: 'fixed_asset_goal', storeKey: 'fixedAssetGoals', coll: store.fixedAssetGoals },
      { key: 'fixedAssetConsumables', type: 'fixed_asset_consumable', storeKey: 'fixedAssetConsumables', coll: store.fixedAssetConsumables },
      { key: 'fixedAssetUsageMetrics', type: 'fixed_asset_usage_metric', storeKey: 'fixedAssetUsageMetrics', coll: store.fixedAssetUsageMetrics },
      { key: 'fixedAssetEvents', type: 'fixed_asset_event', storeKey: 'fixedAssetEvents', coll: store.fixedAssetEvents },
      { key: 'fixedAssets', type: 'fixed_asset', storeKey: 'fixedAssets', coll: store.fixedAssets },
      { key: 'fixedAssetCategories', type: 'fixed_asset_category', storeKey: 'fixedAssetCategories', coll: store.fixedAssetCategories },
      { key: 'gameRecords', type: 'game_record', storeKey: 'gameRecords', coll: store.gameRecords },
      { key: 'gameAccounts', type: 'game_account', storeKey: 'gameAccounts', coll: store.gameAccounts },
      { key: 'gameSeasons', type: 'game_season', storeKey: 'gameSeasons', coll: store.gameSeasons },
      { key: 'games', type: 'game', storeKey: 'games', coll: store.games },
      { key: 'lotConsumptions', type: 'lot_consumption', storeKey: 'lotConsumptions', coll: store.lotConsumptions },
      { key: 'lots', type: 'lot', storeKey: 'lots', coll: store.lots },
      { key: 'dcaExecutions', type: 'dca_execution', storeKey: 'dcaExecutions', coll: store.dcaExecutions },
      { key: 'dcaPlans', type: 'dca_plan', storeKey: 'dcaPlans', coll: store.dcaPlans },
      { key: 'priceMarks', type: 'price_mark', storeKey: 'priceMarks', coll: store.priceMarks },
      { key: 'budgetCategories', type: 'budget_category', storeKey: 'budgetCategories', coll: store.budgetCategories },
      { key: 'scheduledTransactions', type: 'scheduled_transaction', storeKey: 'scheduledTransactions', coll: store.scheduledTransactions },
      { key: 'transactionTemplates', type: 'transaction_template', storeKey: 'transactionTemplates', coll: store.transactionTemplates },
      { key: 'transactionSavedViews', type: 'transaction_saved_view', storeKey: 'transactionSavedViews', coll: store.transactionSavedViews },
      { key: 'payees', type: 'payee', storeKey: 'payees', coll: store.payees },
      { key: 'transactionLocations', type: 'transaction_location', storeKey: 'transactionLocations', coll: store.transactionLocations },
      { key: 'transactionTags', type: 'transaction_tag', storeKey: 'transactionTags', coll: store.transactionTags },
      { key: 'categories', type: 'category', storeKey: 'categories', coll: store.categories },
      { key: 'settings', type: 'setting', storeKey: 'settings', coll: store.settings },
      { key: 'accounts', type: 'account', storeKey: 'accounts', coll: store.accounts },
      { key: 'assets', type: 'asset', storeKey: 'assets', coll: store.assets },
    ];
    const pendingDeletes: {
      type: string;
      row: import('@zichan/core').BaseEntity;
      storeKey: keyof SqlLedgerStore;
    }[] = [];
    for (const { key, type, storeKey, coll } of collections) {
      const targetIds = new Set(rowsFor(key).map(rowId).filter((id): id is string => !!id));
      for (const current of await coll.list()) {
        if (!targetIds.has(current.id)) pendingDeletes.push({ type, row: current, storeKey });
      }
    }

    const targetChainIds = new Set(data.chains.map(({ chain }) => chain.id));
    for (const chain of await store.conversionChains.list()) {
      if (!targetChainIds.has(chain.id)) {
        pendingDeletes.push({
          type: 'conversion_chain',
          row: chain as ConversionChain & Record<string, unknown>,
          storeKey: 'conversionChains',
        });
      }
    }

    const writeKeys = new Set<string>();
    for (const { key, type } of ENTITY_ARRAYS) {
      for (const row of rowsFor(key)) {
        const id = rowId(row);
        if (id) writeKeys.add(`${type}:${id}`);
      }
    }
    for (const { chain } of data.chains) writeKeys.add(`conversion_chain:${chain.id}`);
    const deleteKeys = pendingDeletes.map(({ type, row }) => `${type}:${row.id}`);
    const aggregateKeys = new Set<string>();
    for (const { type, row } of pendingDeletes) {
      const values = row as import('@zichan/core').BaseEntity & Record<string, unknown>;
      if (type === 'transaction') aggregateKeys.add(`transaction:${row.id}`);
      if (type === 'transaction_split' && typeof values['transactionId'] === 'string') {
        aggregateKeys.add(`transaction:${values['transactionId']}`);
      }
      if (type === 'refund_allocation' && typeof values['refundTransactionId'] === 'string') {
        aggregateKeys.add(`transaction:${values['refundTransactionId']}`);
      }
      if (type === 'reconciliation_session') aggregateKeys.add(`reconciliation:${row.id}`);
      if (type === 'reconciliation_item' && typeof values['reconciliationId'] === 'string') {
        aggregateKeys.add(`reconciliation:${values['reconciliationId']}`);
      }
    }
    return store.withValidatedRestore(writeKeys, deleteKeys, (restoreStore) =>
      restoreStore.withPrevalidatedAggregates(aggregateKeys, async (aggregateStore) => {
        for (const { row, storeKey } of pendingDeletes) {
          const collection = aggregateStore[storeKey] as unknown as RestoreCollection['coll'];
          await collection.remove(row.id, row.version);
        }
        const imported = await importLedger(aggregateStore, data, options);
        return { ...imported, removed: pendingDeletes.length };
      }));
  }, 'import', { undoable: false, onCommitted: options.onCommitted });
}

