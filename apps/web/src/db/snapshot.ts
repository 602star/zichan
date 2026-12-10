import { useEffect, useState } from 'react';
import { usesAssetCostState,
  type Account,
  type Asset,
  type Attachment,
  type BaseEntity,
  type BudgetCategory,
  type Category,
  type ChainWithSteps,
  type Collection,
  type DcaExecution,
  type DcaPlan,
  type FixedAsset,
  type FixedAssetCategory,
  type FixedAssetConsumable,
  type FixedAssetEvent,
  type FixedAssetGoal,
  type FixedAssetCashflowLink,
  type FixedAssetUsageLog,
  type FixedAssetUsageMetric,
  type Game,
  type GameAccount,
  type GameCashflowLink,
  type GameRecord,
  type GameSeason,
  type Lot,
  type LotConsumption,
  type Payee,
  type PriceMark,
  type RefundAllocation,
  type ReconciliationItem,
  type ReconciliationSession,
  type ScheduledExecution,
  type ScheduledTransaction,
  type Setting,
  type Transaction,
  type TransactionLocation,
  type TransactionSavedView,
  type TransactionSplit,
  type TransactionTag,
  type TransactionTemplate,
  type Query,
} from '@zichan/core';
import { readAssetCostState, type SqlLedgerStore } from '@zichan/db';
import { useStore } from './store.js';

export type SnapshotScope =
  | 'all'
  | 'shell'
  | 'calendar'
  | 'dashboard'
  | 'transactions'
  | 'convert'
  | 'fixed'
  | 'game'
  | 'reports'
  | 'settings'
  | 'manage'
  | 'history'
  | 'sync';

/** Page-specific read model. Fields outside the requested scope are empty. */
export interface Snapshot {
  calendarEntries?: import('@zichan/core').CalendarEntry[];
  calendarOccurrenceStates?: import('@zichan/core').CalendarOccurrenceState[];
  costState?: import('@zichan/core').AssetCostState;
  assets: Asset[];
  accounts: Account[];
  setting?: Setting;
  chains: ChainWithSteps[];
  lots: Lot[];
  lotConsumptions: LotConsumption[];
  priceMarks: PriceMark[];
  dcaPlans: DcaPlan[];
  dcaExecutions: DcaExecution[];
  games: Game[];
  gameAccounts: GameAccount[];
  seasons: GameSeason[];
  gameRecords: GameRecord[];
  gameCashflowLinks: GameCashflowLink[];
  fixedAssets: FixedAsset[];
  fixedAssetCategories: FixedAssetCategory[];
  fixedEvents: FixedAssetEvent[];
  fixedCashflowLinks: FixedAssetCashflowLink[];
  fixedUsageMetrics: FixedAssetUsageMetric[];
  fixedUsageLogs: FixedAssetUsageLog[];
  fixedConsumables: FixedAssetConsumable[];
  fixedGoals: FixedAssetGoal[];
  attachments: Attachment[];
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
  scheduledTransactions: ScheduledTransaction[];
  scheduledExecutions: ScheduledExecution[];
  reconciliationSessions: ReconciliationSession[];
  reconciliationItems: ReconciliationItem[];
  /** Exact SQL counts for collections loaded by this page. */
  rowCounts?: Partial<Record<SnapshotField, number>>;
}

type SnapshotField = Exclude<keyof Snapshot, 'setting' | 'chains' | 'rowCounts' | 'costState'> | 'settings' | 'chains';

const ALL_FIELDS: SnapshotField[] = [
  'assets', 'accounts', 'settings', 'chains', 'lots', 'lotConsumptions', 'priceMarks', 'dcaPlans', 'dcaExecutions',
  'games', 'gameAccounts', 'seasons', 'gameRecords', 'gameCashflowLinks', 'fixedAssets', 'fixedAssetCategories', 'fixedEvents',
  'fixedCashflowLinks', 'fixedUsageMetrics', 'fixedUsageLogs', 'fixedConsumables', 'fixedGoals', 'attachments',
  'categories', 'transactionTags', 'transactionLocations', 'transactionTemplates', 'transactionSavedViews',
  'payees', 'transactions', 'transactionSplits', 'refundAllocations', 'budgetCategories', 'scheduledTransactions',
  'scheduledExecutions', 'reconciliationSessions', 'reconciliationItems', 'calendarEntries', 'calendarOccurrenceStates',
];

const SCOPE_FIELDS: Record<Exclude<SnapshotScope, 'all'>, SnapshotField[]> = {
  shell: ['assets', 'settings'],
  calendar: ['settings', 'calendarEntries', 'calendarOccurrenceStates'],
  dashboard: [
    'assets', 'accounts', 'settings', 'chains', 'lots', 'priceMarks', 'dcaPlans', 'dcaExecutions',
    'games', 'gameAccounts', 'seasons', 'gameRecords', 'gameCashflowLinks', 'fixedAssets', 'fixedAssetCategories', 'fixedEvents',
    'fixedCashflowLinks', 'fixedUsageMetrics', 'fixedUsageLogs', 'fixedConsumables', 'fixedGoals',
    'categories', 'scheduledTransactions', 'scheduledExecutions', 'calendarEntries', 'calendarOccurrenceStates',
  ],
  transactions: [
    'assets', 'accounts', 'settings', 'priceMarks', 'categories', 'transactionTags',
    'transactionLocations', 'transactionTemplates', 'transactionSavedViews', 'payees',
    'budgetCategories', 'scheduledTransactions', 'scheduledExecutions', 'reconciliationSessions',
  ],
  convert: [
    'assets', 'accounts', 'settings', 'chains', 'lots', 'lotConsumptions', 'priceMarks', 'dcaPlans', 'dcaExecutions', 'transactions',
  ],
  fixed: [
    'assets', 'accounts', 'settings', 'priceMarks', 'fixedAssets', 'fixedAssetCategories', 'fixedEvents',
    'fixedCashflowLinks', 'fixedUsageMetrics', 'fixedUsageLogs', 'fixedConsumables', 'fixedGoals',
    'attachments', 'categories', 'payees', 'transactions', 'transactionSplits', 'refundAllocations',
  ],
  game: [
    'assets', 'accounts', 'settings', 'priceMarks', 'games', 'gameAccounts', 'seasons', 'gameRecords', 'gameCashflowLinks',
    'categories', 'payees', 'transactions', 'transactionSplits', 'refundAllocations',
  ],
  reports: [
    'assets', 'accounts', 'settings', 'chains', 'priceMarks', 'dcaExecutions', 'games', 'gameAccounts', 'seasons',
    'gameRecords', 'gameCashflowLinks', 'fixedAssets', 'fixedAssetCategories', 'fixedEvents', 'fixedCashflowLinks',
    'fixedUsageMetrics', 'fixedUsageLogs', 'fixedConsumables', 'fixedGoals', 'categories', 'payees',
    'budgetCategories',
  ],
  settings: ['assets', 'accounts', 'settings', 'categories'],
  manage: [
    'assets', 'accounts', 'settings', 'priceMarks', 'dcaPlans', 'games', 'gameAccounts', 'seasons',
    'fixedAssetCategories', 'attachments', 'categories', 'transactionTags', 'transactionLocations',
    'transactionTemplates', 'payees', 'budgetCategories', 'scheduledTransactions', 'scheduledExecutions',
  ],
  history: [
    'assets', 'accounts', 'settings', 'games', 'seasons', 'fixedAssets', 'fixedAssetCategories',
    'categories', 'transactionTags', 'transactionLocations', 'payees',
  ],
  sync: [
    'assets', 'accounts', 'settings', 'games', 'seasons', 'fixedAssets', 'categories',
    'transactionTags', 'transactionLocations', 'payees', 'attachments',
  ],
};

const FIELD_ENTITY_TYPES: Record<SnapshotField, string[]> = {
  calendarEntries: ['calendar_entry'], calendarOccurrenceStates: ['calendar_occurrence_state'],
  assets: ['asset'],
  accounts: ['account'],
  settings: ['setting'],
  chains: ['conversion_chain', 'conversion_chain_steps'],
  lots: ['lot'],
  lotConsumptions: ['lot_consumption'],
  priceMarks: ['price_mark'],
  dcaPlans: ['dca_plan'],
  dcaExecutions: ['dca_execution'],
  games: ['game'],
  gameAccounts: ['game_account'],
  seasons: ['game_season'],
  gameRecords: ['game_record'],
  gameCashflowLinks: ['game_cashflow_link'],
  fixedAssets: ['fixed_asset'],
  fixedAssetCategories: ['fixed_asset_category'],
  fixedEvents: ['fixed_asset_event'],
  fixedCashflowLinks: ['fixed_asset_cashflow_link'],
  fixedUsageMetrics: ['fixed_asset_usage_metric'],
  fixedUsageLogs: ['fixed_asset_usage_log'],
  fixedConsumables: ['fixed_asset_consumable'],
  fixedGoals: ['fixed_asset_goal'],
  attachments: ['attachment'],
  categories: ['category'],
  transactionTags: ['transaction_tag'],
  transactionLocations: ['transaction_location'],
  transactionTemplates: ['transaction_template'],
  transactionSavedViews: ['transaction_saved_view'],
  payees: ['payee'],
  transactions: ['transaction'],
  transactionSplits: ['transaction_split'],
  refundAllocations: ['refund_allocation'],
  budgetCategories: ['budget_category'],
  scheduledTransactions: ['scheduled_transaction'],
  scheduledExecutions: ['scheduled_execution'],
  reconciliationSessions: ['reconciliation_session'],
  reconciliationItems: ['reconciliation_item'],
};

function fieldsFor(scope: SnapshotScope): Set<SnapshotField> {
  return new Set(scope === 'all' ? ALL_FIELDS : SCOPE_FIELDS[scope]);
}

const PAGE_SIZE = 400;

async function pagedList<T extends BaseEntity>(
  collection: Collection<T>,
  query: Query<T> = {},
): Promise<{ rows: T[]; count: number }> {
  const count = await collection.count({ where: query.where, includeDeleted: query.includeDeleted });
  if (count === 0) return { rows: [], count };
  const rows: T[] = [];
  let cursor: import('@zichan/core').QueryCursor | undefined;
  while (rows.length < count) {
    const page = await collection.listPage({ ...query, limit: PAGE_SIZE, cursor });
    rows.push(...page.rows);
    if (!page.hasMore || !page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return { rows, count };
}

interface SnapshotFieldCache {
  entries: Map<string, { field: SnapshotField; promise: Promise<{ rows: unknown[]; count: number }> }>;
  chains?: Promise<ChainWithSteps[]>;
}

const snapshotFieldCaches = new WeakMap<SqlLedgerStore, SnapshotFieldCache>();

function getSnapshotFieldCache(store: SqlLedgerStore): SnapshotFieldCache {
  let cache = snapshotFieldCaches.get(store);
  if (!cache) {
    cache = { entries: new Map() };
    snapshotFieldCaches.set(store, cache);
    store.subscribe((change) => {
      if (change.entityTypes.includes('*')) {
        cache!.entries.clear();
        cache!.chains = undefined;
        return;
      }
      const changed = new Set(change.entityTypes);
      if (changed.has('conversion_chain') || changed.has('conversion_chain_steps')) {
        cache!.chains = undefined;
      }
      for (const [key, entry] of cache!.entries) {
        if (FIELD_ENTITY_TYPES[entry.field].some((type) => changed.has(type))) {
          cache!.entries.delete(key);
        }
      }
    });
  }
  return cache;
}

export interface LedgerReferenceData {
  assets: Asset[];
  accounts: Account[];
  categories: Category[];
  payees: Payee[];
  setting?: Setting;
}

const REFERENCE_ENTITY_TYPES = new Set(['*', 'asset', 'account', 'category', 'payee', 'setting']);

export async function loadLedgerReferenceData(store: SqlLedgerStore): Promise<LedgerReferenceData> {
  const [assets, accounts, categories, payees, settings] = await Promise.all([
    cachedPagedList(store, 'assets', store.assets),
    cachedPagedList(store, 'accounts', store.accounts),
    cachedPagedList(store, 'categories', store.categories, { orderBy: 'sortOrder' }),
    cachedPagedList(store, 'payees', store.payees, { orderBy: 'name' }),
    cachedPagedList(store, 'settings', store.settings),
  ]);
  return {
    assets: assets.rows,
    accounts: accounts.rows,
    categories: categories.rows,
    payees: payees.rows,
    setting: settings.rows[0],
  };
}

export function useLedgerReferenceData(): LedgerReferenceData | null {
  const { store } = useStore();
  const [loaded, setLoaded] = useState<{ store: SqlLedgerStore; value: LedgerReferenceData } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => store.subscribe((change) => {
    if (change.entityTypes.some((type) => REFERENCE_ENTITY_TYPES.has(type))) {
      setRevision((value) => value + 1);
    }
  }), [store]);
  useEffect(() => {
    let cancelled = false;
    void loadLedgerReferenceData(store).then((value) => {
      if (!cancelled) setLoaded({ store, value });
    });
    return () => { cancelled = true; };
  }, [revision, store]);
  return loaded?.store === store ? loaded.value : null;
}

function cachedPagedList<T extends BaseEntity>(
  store: SqlLedgerStore,
  field: SnapshotField,
  collection: Collection<T>,
  query: Query<T> = {},
): Promise<{ rows: T[]; count: number }> {
  if (store.inTransaction || typeof store.subscribe !== 'function') return pagedList(collection, query);
  const cache = getSnapshotFieldCache(store);
  const key = field + ':' + JSON.stringify(query);
  const existing = cache.entries.get(key);
  if (existing) return existing.promise as Promise<{ rows: T[]; count: number }>;
  const flight = pagedList(collection, query);
  cache.entries.set(key, { field, promise: flight });
  flight.catch(() => {
    if (cache.entries.get(key)?.promise === flight) cache.entries.delete(key);
  });
  return flight;
}

export async function loadSnapshot(store: SqlLedgerStore, scope: SnapshotScope = 'all'): Promise<Snapshot> {
  const fields = fieldsFor(scope);
  const rowCounts: Partial<Record<SnapshotField, number>> = {};
  const load = async <T extends BaseEntity>(
    field: SnapshotField,
    collection: Collection<T>,
    query: Query<T> = {},
  ): Promise<T[]> => {
    if (!fields.has(field)) return [];
    const result = await cachedPagedList(store, field, collection, query);
    rowCounts[field] = result.count;
    return result.rows;
  };
  const chains = await (async (): Promise<ChainWithSteps[]> => {
    if (!fields.has('chains')) return [];
    if (!store.inTransaction && typeof store.subscribe === 'function') {
      const cache = getSnapshotFieldCache(store);
      if (cache.chains) {
        const cached = await cache.chains;
        rowCounts.chains = cached.length;
        return cached;
      }
      const flight = (async () => {
        const chainsRaw = await cachedPagedList(store, 'chains', store.conversionChains, { orderBy: 'date', desc: true });
        const stepsByChain = await store.listStepsByChains(chainsRaw.rows.map((chain) => chain.id));
        return chainsRaw.rows.map((chain) => ({ chain, steps: stepsByChain.get(chain.id) ?? [] }));
      })();
      cache.chains = flight;
      flight.catch(() => {
        if (cache.chains === flight) cache.chains = undefined;
      });
      const resolved = await flight;
      rowCounts.chains = resolved.length;
      return resolved;
    }
    const chainsRaw = await load('chains', store.conversionChains, { orderBy: 'date', desc: true });
    const stepsByChain = await store.listStepsByChains(chainsRaw.map((chain) => chain.id));
    return chainsRaw.map((chain) => ({ chain, steps: stepsByChain.get(chain.id) ?? [] }));
  })();
  const [
    assets, accounts, settings, lots, lotConsumptions, priceMarks, dcaPlans, dcaExecutions,
    games, gameAccounts, seasons, gameRecords, gameCashflowLinks, fixedAssets, fixedAssetCategories, fixedEvents, fixedCashflowLinks,
    fixedUsageMetrics, fixedUsageLogs, fixedConsumables, fixedGoals,
    attachments, categories, transactionTags, transactionLocations, transactionTemplates,
    transactionSavedViews, payees, transactions, transactionSplits, refundAllocations, budgetCategories, scheduledTransactions,
    scheduledExecutions, reconciliationSessions, reconciliationItems, calendarEntries, calendarOccurrenceStates,
  ] = await Promise.all([
    load('assets', store.assets, scope === 'manage' ? { includeDeleted: true } : {}),
    load('accounts', store.accounts),
    load('settings', store.settings),
    load('lots', store.lots),
    load('lotConsumptions', store.lotConsumptions),
    load('priceMarks', store.priceMarks),
    load('dcaPlans', store.dcaPlans),
    load('dcaExecutions', store.dcaExecutions, { orderBy: 'date' }),
    load('games', store.games),
    load('gameAccounts', store.gameAccounts),
    load('seasons', store.gameSeasons),
    load('gameRecords', store.gameRecords, { orderBy: 'date' }),
    load('gameCashflowLinks', store.gameCashflowLinks),
    load('fixedAssets', store.fixedAssets),
    load('fixedAssetCategories', store.fixedAssetCategories, { orderBy: 'sortOrder' }),
    load('fixedEvents', store.fixedAssetEvents),
    load('fixedCashflowLinks', store.fixedAssetCashflowLinks),
    load('fixedUsageMetrics', store.fixedAssetUsageMetrics, { orderBy: 'sortOrder' }),
    load('fixedUsageLogs', store.fixedAssetUsageLogs, { orderBy: 'date' }),
    load('fixedConsumables', store.fixedAssetConsumables, { orderBy: 'purchaseDate' }),
    load('fixedGoals', store.fixedAssetGoals, { orderBy: 'startDate' }),
    load('attachments', store.attachments),
    load('categories', store.categories, { orderBy: 'sortOrder' }),
    load('transactionTags', store.transactionTags, { orderBy: 'sortOrder' }),
    load('transactionLocations', store.transactionLocations, { orderBy: 'name' }),
    load('transactionTemplates', store.transactionTemplates, { orderBy: 'sortOrder' }),
    load('transactionSavedViews', store.transactionSavedViews, { orderBy: 'sortOrder' }),
    load('payees', store.payees, { orderBy: 'name' }),
    load('transactions', store.transactions, { orderBy: 'date', desc: true }),
    load('transactionSplits', store.transactionSplits),
    load('refundAllocations', store.refundAllocations),
    load('budgetCategories', store.budgetCategories, { orderBy: 'month', desc: true }),
    load('scheduledTransactions', store.scheduledTransactions, { orderBy: 'anchorDate' }),
    load('scheduledExecutions', store.scheduledExecutions, { orderBy: 'occurrenceDate' }),
    load('reconciliationSessions', store.reconciliationSessions, { orderBy: 'statementDate', desc: true }),
    load('reconciliationItems', store.reconciliationItems, { orderBy: 'selectedAt' }),
    load('calendarEntries', store.calendarEntries, { orderBy: 'startDate' }),
    load('calendarOccurrenceStates', store.calendarOccurrenceStates, { orderBy: 'occurrenceDate' }),
  ]);
  const costState = ['all', 'convert', 'dashboard', 'reports', 'manage', 'transactions'].includes(scope) ? await readAssetCostState(store) : undefined;
  return {
    costState,
    assets, accounts, setting: settings[0], chains, lots, lotConsumptions, priceMarks, dcaPlans,
    dcaExecutions: dcaExecutions.map((execution) => {
      const chain = chains.find((row) => row.chain.id === execution.chainId)?.chain;
      if (!usesAssetCostState(costState, chain ?? execution)) return execution;
      const acquired = costState.events.filter((row) => row.sourceId === execution.chainId && row.assetId === execution.finalAssetId && row.kind === 'acquire').at(-1);
      return { ...execution, actualBaseCost: acquired?.costInBase ?? null, baseCurrencyAssetId: acquired?.baseCurrencyAssetId ?? execution.baseCurrencyAssetId };
    }),
    games, gameAccounts, seasons, gameRecords, gameCashflowLinks, fixedAssets, fixedAssetCategories, fixedEvents, fixedCashflowLinks,
    fixedUsageMetrics, fixedUsageLogs, fixedConsumables, fixedGoals, attachments,
    categories, transactionTags, transactionLocations, transactionTemplates, transactionSavedViews,
    payees, transactions, transactionSplits, refundAllocations, budgetCategories, scheduledTransactions,
    scheduledExecutions, reconciliationSessions, reconciliationItems, calendarEntries, calendarOccurrenceStates,
    rowCounts,
  };
}

interface SnapshotRequestState<T> {
  store: SqlLedgerStore;
  scope: SnapshotScope;
  revision: number;
  value: T;
}

export function useSnapshot(scope: SnapshotScope = 'all'): Snapshot | null {
  const { store } = useStore();
  const [loaded, setLoaded] = useState<SnapshotRequestState<Snapshot> | null>(null);
  const [failure, setFailure] = useState<SnapshotRequestState<Error> | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const entityTypes = new Set([...fieldsFor(scope)].flatMap((field) => FIELD_ENTITY_TYPES[field]));
    if (['all', 'convert', 'dashboard', 'reports', 'manage', 'transactions'].includes(scope)) {
      for (const type of ['cost_basis_opening', 'conversion_operation', 'transaction', 'conversion_chain', 'conversion_chain_steps', 'account']) entityTypes.add(type);
    }
    return store.subscribe((change) => {
      if (change.entityTypes.includes('*') || change.entityTypes.some((type) => entityTypes.has(type))) {
        setRevision((value) => value + 1);
      }
    });
  }, [scope, store]);
  useEffect(() => {
    let cancelled = false;
    void loadSnapshot(store, scope).then((s) => {
      if (cancelled) return;
      setFailure(null);
      setLoaded({ store, scope, revision, value: s });
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setFailure({
        store, scope, revision,
        value: cause instanceof Error ? cause : new Error(String(cause)),
      });
    });
    return () => {
      cancelled = true;
    };
  }, [revision, scope, store]);
  if (failure?.store === store && failure.scope === scope && failure.revision === revision) throw failure.value;
  return loaded?.store === store && loaded.scope === scope ? loaded.value : null;
}
