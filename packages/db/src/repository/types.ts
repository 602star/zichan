import type { ConversionChain, ConversionStep, Posting } from '@zichan/core';
import type { Logger } from '@zichan/logger';

export class ConcurrencyError extends Error {
  readonly code = 'CONCURRENCY_CONFLICT';

  constructor(
    readonly entityType: string,
    readonly entityId: string,
    readonly expectedVersion: number,
    readonly actualVersion?: number,
  ) {
    super(actualVersion == null
      ? `${entityType} ${entityId} 已被删除或替换，请刷新后重试`
      : `${entityType} ${entityId} 已在其他窗口修改（当前版本 ${actualVersion}，编辑版本 ${expectedVersion}）`);
    this.name = 'ConcurrencyError';
  }
}


export interface StoreChange {
  entityTypes: string[];
}

export type StoreChangeListener = (change: StoreChange) => void;

export interface AccountConversionCandidate {
  accountId: string;
  conversion: { chain: ConversionChain; step: ConversionStep };
  entryId: string;
  key: string;
  date: string;
  assetId: string;
  postingAmount: string;
  reconciliationStatus: 'cleared';
}

export interface ConversionReadModel {
  postings: Posting[];
  byAccount: Map<string, AccountConversionCandidate[]>;
  byAccountAsset: Map<string, Map<string, AccountConversionCandidate[]>>;
}


export interface StoreOptions {
  logger?: Logger;
  deviceId?: string;
}

export interface DeviceRecoveryState {
  version: 1;
  tables: Record<string, Record<string, unknown>[]>;
}

export const DEVICE_RECOVERY_TABLES = [
  'ledger_meta',
  'sync_commits', 'sync_revisions', 'sync_entity_heads', 'sync_ledger_heads',
  'sync_replica_state', 'sync_replica_acks',
  'sync_conflict_groups', 'sync_conflict_branches', 'sync_conflict_resolutions',
  'audit_batches', 'operation_log', 'business_compensations',
  'attachment_blobs', 'attachment_file_ops', 'attachment_replica_blobs',
] as const;

export const DEVICE_RECOVERY_DELETE_ORDER = [
  'business_compensations', 'operation_log', 'audit_batches',
  'sync_conflict_resolutions', 'sync_conflict_branches', 'sync_conflict_groups',
  'sync_replica_acks', 'sync_replica_state', 'sync_entity_heads', 'sync_ledger_heads',
  'sync_revisions', 'sync_commits', 'ledger_meta',
  'attachment_replica_blobs', 'attachment_file_ops', 'attachment_blobs',
] as const;


export interface TombstonePurgeCandidate {
  tableName: string;
  entityType: string;
  entityId: string;
  updatedAt: string;
}

export interface BlockedTombstone extends TombstonePurgeCandidate {
  reason: 'sync_commit_missing' | 'sync_commit_not_ready' | 'awaiting_replicas';
  commitId?: string;
  waitingReplicaKeys: string[];
}

export interface TombstonePurgePreview {
  cutoffIso: string;
  activeReplicaCount: number;
  candidates: number;
  eligible: TombstonePurgeCandidate[];
  blocked: BlockedTombstone[];
}

export interface TombstonePurgeResult {
  purged: number;
  blocked: number;
  activeReplicaCount: number;
}

export interface TransactionReportPage {
  transactions: import('@zichan/core').Transaction[];
  transactionSplits: import('@zichan/core').TransactionSplit[];
  refundAllocations: import('@zichan/core').RefundAllocation[];
  hasMore: boolean;
  nextCursor?: import('@zichan/core').QueryCursor;
}

/** Bounded read model used by the Settings maintenance command. */
export interface TestTransactionCleanupPage {
  transactions: import('@zichan/core').Transaction[];
  attachments: import('@zichan/core').Attachment[];
  hasMore: boolean;
  nextCursor?: import('@zichan/core').QueryCursor;
}

export interface TransactionReportAggregateRow {
  reportDate: string;
  reportAssetId: string;
  direction: 'income' | 'expense';
  category: string;
  amounts: string[];
  count: number;
}

export type TransactionReportDimension = 'tag' | 'payee' | 'location' | 'account';

export interface TransactionDimensionAggregateRow {
  dimensionKey: string;
  keyKind: 'id' | 'text' | 'empty';
  label: string;
  groupName?: string;
  reportAssetId: string;
  direction: 'income' | 'expense';
  amounts: string[];
  count: number;
}

export interface TransactionSubsidyAggregateRow {
  assetId: string;
  subsidyAmounts: string[];
  grossAmounts: string[];
  count: number;
}

export type TransactionBrowseField =
  | 'date' | 'time' | 'type' | 'category' | 'parentCategory' | 'amount'
  | 'assetId' | 'accountId' | 'payeeId' | 'merchant' | 'description' | 'note'
  | 'tagId' | 'locationId' | 'status' | 'hasAttachment';

export type TransactionBrowseOperator =
  | 'eq' | 'neq' | 'contains' | 'not_contains'
  | 'gte' | 'lte' | 'between' | 'in' | 'empty' | 'not_empty';

export interface TransactionBrowseCondition {
  field: TransactionBrowseField;
  op: TransactionBrowseOperator;
  value?: string;
  value2?: string;
}

export interface TransactionBrowseInput {
  from?: string;
  to?: string;
  type?: import('@zichan/core').TransactionType;
  excludeTypes?: import('@zichan/core').TransactionType[];
  category?: string;
  /**
   * 一级分类 id。流水只挂在二级上，所以筛一级必须靠父链上溯——与高级查询里的
   * 「一级分类」同一个值集（`transactionValueSetSql('parentCategory')`）。
   */
  parentCategory?: string;
  accountId?: string;
  payeeId?: string;
  tagId?: string;
  status?: import('@zichan/core').TransactionStatus | 'partially_reconciled' | 'reconciled';
  amountMin?: string;
  amountMax?: string;
  search?: string;
  advanced?: { groups: { conditions: TransactionBrowseCondition[] }[] };
  recordState?: 'active' | 'voided' | 'all';
  cursor?: import('@zichan/core').QueryCursor;
  limit?: number;
}

export interface TransactionBrowsePage extends TransactionReportPage {
  attachments: import('@zichan/core').Attachment[];
  reconciliationItems: import('@zichan/core').ReconciliationItem[];
  reconciliationSessions: import('@zichan/core').ReconciliationSession[];
  refundAppliedAmounts: Record<string, string[]>;
  /**
   * The refund rows behind `refundAppliedAmounts`, keyed by the original expense
   * id. Refund rows are filtered out of a 支出-scoped page, so an expense whose
   * full amount came back would otherwise have no handle at all. Newest first.
   */
  refundsByOriginal: Record<string, RefundRowSummary[]>;
  totalCount: number;
}

export interface RefundRowSummary {
  id: string;
  date: string;
  /** Cash that actually arrived (the refund's own amount and asset). */
  amount: string;
  assetId: string;
  /** Portion offsetting the original expense, in the original's asset. */
  appliedAmount: string;
}

export interface AccountBalanceAggregateRow {
  accountId: string;
  assetId: string;
  amounts: string[];
}

export interface DashboardTransactionBalanceAggregateRow {
  assetId: string;
  amounts: string[];
}

/** Transaction-only slice of the dashboard read model.
 *
 * Amounts remain decimal strings so the caller can sum and convert them with
 * @zichan/core instead of losing precision in SQLite or JavaScript numbers.
 */
export interface DashboardTransactionReadModel {
  balanceAggregates: DashboardTransactionBalanceAggregateRow[];
  reportAggregates: TransactionReportAggregateRow[];
  recentTransactions: import('@zichan/core').Transaction[];
}

export interface AccountLedgerReadRow {
  transaction?: import('@zichan/core').Transaction;
  conversion?: {
    chain: import('@zichan/core').ConversionChain;
    step: import('@zichan/core').ConversionStep;
  };
  entryId: string;
  date: string;
  assetId: string;
  postingAmount: string;
  balance: string;
  reconciliationStatus: import('@zichan/core').TransactionStatus | 'partially_reconciled' | 'reconciled';
}

export interface AccountLedgerPage {
  rows: AccountLedgerReadRow[];
  totalCount: number;
  hasMore: boolean;
  nextCursor?: import('@zichan/core').QueryCursor;
  nextStartingBalances: Record<string, string>;
}

export interface ScheduledExecutionClaimInput {
  id: string;
  scheduleId: string;
  occurrenceIndex: number;
  occurrenceDate: string;
  transactionId: string;
  createdAt: string;
  attemptedAt: string;
  leaseUntil: string;
  forceRetry?: boolean;
}

export type ScheduledExecutionClaimResult =
  | { state: 'claimed'; execution: import('@zichan/core').ScheduledExecution; token: string }
  | { state: 'created' | 'skipped' | 'busy' | 'retry_wait'; execution: import('@zichan/core').ScheduledExecution };

const SCHEDULED_EXECUTION_CLAIM_PREFIX = '__zichan_scheduled_execution_claim__:';

export function scheduledExecutionClaimMarker(token: string): string {
  return `${SCHEDULED_EXECUTION_CLAIM_PREFIX}${token}`;
}

export function isScheduledExecutionClaimMarker(value: string | undefined): boolean {
  return value?.startsWith(SCHEDULED_EXECUTION_CLAIM_PREFIX) ?? false;
}

export function isScheduledExecutionClaim(
  execution: import('@zichan/core').ScheduledExecution | null | undefined,
): boolean {
  return !!execution
    && !execution.isDeleted
    && execution.status === 'failed'
    && isScheduledExecutionClaimMarker(execution.lastError);
}

