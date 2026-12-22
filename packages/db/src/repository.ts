/**
 * SqlLedgerStore — implements the core LedgerStore port over a SqlDriver. Every
 * mutation bumps version, stamps updatedAt, and writes an operation_log row
 * (the audit trail). Collections are generated from the table registry.
 */
import { accountHasFinancialRecords, previewEarlierBalance } from './account-onboarding.js';
import {
  D,
  isDefaultAccount,
  isValidDay,
  defaultTransactionAccount, accountChainPostings, type Posting,
  newId,
  sha256Json,
  systemCategory,
  type AuditBatch,
  type AuditSource,
  type BaseEntity,
  type Collection,
  type ConversionChain,
  type ConversionStep,
  type ChainWithSteps,
  type LedgerStore,
  type CursorPage,
  type OperationLogEntry,
  type OperationLogQuery,
  type OperationType,
  type Query,
  type SyncConflictResolution,
  wireSyncCommit,
  type SyncCommitV2,
  type SyncRevisionV2,
} from '@zichan/core';
import { createLogger, nullSink, type Logger } from '@zichan/logger';
import type { SqlDriver, SqlParam } from './driver.js';
import { AttachmentStateRepository } from './attachment-state.js';
import type {
  BusinessCompensationPayload,
  BusinessCompensationQuery,
  BusinessCompensationRecord,
  BusinessCompensationStatus,
  CompensationEntityState,
} from './business-compensation.js';
import {
  aggregateValidationKeys,
  normalizeDomainEntity,
  validateAggregateMutation,
  validateConversionAggregateSnapshot,
  validateEntityDelete,
  validateEntityWrite,
  validateReconciliationAggregateSnapshot,
  validateStoredReconciliationAggregate,
  validateTransactionAggregateSnapshot,
} from './domain-validation.js';
import { runMigrations } from './migrations.js';
import {
  aggregateKey,
  replicaKey,
  type StoredSyncCommit,
  type SyncConflictBranchRow,
  type SyncConflictGroupRow,
  type SyncGraph,
  type SyncReplicaIdentity,
  type SyncReplicaState,
} from './sync-types.js';
import {
  TABLES,
  allCols,
  entityToParams,
  rowToEntity,
  type Col,
  type TableSpec,
} from './tables.js';

const nowIso = (): string => new Date().toISOString();

import {
  ConcurrencyError,
  isScheduledExecutionClaim,
  isScheduledExecutionClaimMarker,
  scheduledExecutionClaimMarker,
  type AccountBalanceAggregateRow,
  type AccountConversionCandidate,
  type AccountLedgerPage,
  type AccountLedgerReadRow,
  type ConversionReadModel,
  type DashboardTransactionBalanceAggregateRow,
  type DashboardTransactionReadModel,
  DEVICE_RECOVERY_DELETE_ORDER,
  DEVICE_RECOVERY_TABLES,
  type DeviceRecoveryState,
  type RefundRowSummary,
  type ScheduledExecutionClaimInput,
  type ScheduledExecutionClaimResult,
  type StoreChange,
  type StoreChangeListener,
  type StoreOptions,
  type TestTransactionCleanupPage,
  type TombstonePurgeCandidate,
  type TombstonePurgePreview,
  type TombstonePurgeResult,
  type BlockedTombstone,
  type TransactionBrowseCondition,
  type TransactionBrowseField,
  type TransactionBrowseInput,
  type TransactionBrowseOperator,
  type TransactionBrowsePage,
  type TransactionDimensionAggregateRow,
  type TransactionReportAggregateRow,
  type TransactionReportDimension,
  type TransactionReportPage,
  type TransactionSubsidyAggregateRow,
} from './repository/types.js';
import {
  aggregateSnapshot,
  asRecord,
  assertSyncAggregateIdentity,
  captureLocalSyncRevision,
  conversionOperationSnapshot,
  ensureLedgerId,
  EVENT_SPECS,
  projectEntity,
  stableJson,
  STEP_COLS,
  jsonArray,
  rowToStep,
  rowToStoredSyncCommit,
  rowToSyncRevision,
  stepToParams,
} from './repository/sync-helpers.js';
import {
  normalizedRecoveryRows,
  tombstonePurgePreview,
} from './repository/tombstones.js';
import { SqlReadModelQueries } from './repository/read-models.js';

export {
  ConcurrencyError,
  isScheduledExecutionClaim,
  type AccountBalanceAggregateRow,
  type AccountLedgerPage,
  type AccountLedgerReadRow,
  type BlockedTombstone,
  type DashboardTransactionBalanceAggregateRow,
  type DashboardTransactionReadModel,
  type DeviceRecoveryState,
  type RefundRowSummary,
  type ScheduledExecutionClaimInput,
  type ScheduledExecutionClaimResult,
  type StoreChange,
  type StoreOptions,
  type TestTransactionCleanupPage,
  type TombstonePurgeCandidate,
  type TombstonePurgePreview,
  type TombstonePurgeResult,
  type TransactionBrowseCondition,
  type TransactionBrowseField,
  type TransactionBrowseInput,
  type TransactionBrowseOperator,
  type TransactionBrowsePage,
  type TransactionDimensionAggregateRow,
  type TransactionReportAggregateRow,
  type TransactionReportDimension,
  type TransactionReportPage,
  type TransactionSubsidyAggregateRow,
};

interface AuditContext {
  batchId?: string;
  source?: AuditSource;
  actorName?: string;
  suppressSync?: boolean;
}

interface StoreCtx {
  driver: SqlDriver;
  log: Logger;
  deviceId?: string;
  audit?: AuditContext;
  changeBus: StoreChangeBus;
  pendingChanges?: Set<string>;
  pendingReconciliationValidations?: Map<string, boolean>;
  prevalidatedAggregates?: Set<string>;
  restoreWriteKeys?: Set<string>;
  restoreDeleteKeys?: Set<string>;
  allowInactiveReferences?: boolean;
  inactiveReferenceScope?: { active: boolean };
  compensationSignal: { latestId?: string };
}

function inactiveReferencesAllowed(ctx: StoreCtx): boolean {
  return ctx.allowInactiveReferences === true && ctx.inactiveReferenceScope?.active === true;
}

async function affectedReconciliationIds(
  driver: SqlDriver,
  entityType: string,
  candidate: BaseEntity & Record<string, unknown>,
  current?: BaseEntity & Record<string, unknown>,
): Promise<Set<string>> {
  const ids = new Set<string>();
  if (entityType === 'transaction') {
    const rows = await driver.all<{ id: string }>(
      `SELECT reconciliation_id AS id
       FROM reconciliation_items
       WHERE transaction_id = ? AND is_deleted = 0
       UNION
       SELECT id
       FROM reconciliation_sessions
       WHERE adjustment_transaction_id = ? AND is_deleted = 0`,
      [candidate.id, candidate.id],
    );
    for (const row of rows) if (row.id) ids.add(String(row.id));
  } else if (entityType === 'reconciliation_session') {
    ids.add(candidate.id);
    if (current?.id) ids.add(current.id);
  } else if (entityType === 'reconciliation_item') {
    for (const id of [candidate['reconciliationId'], current?.['reconciliationId']]) {
      if (typeof id === 'string' && id) ids.add(id);
    }
  }
  return ids;
}

async function deferOrValidateReconciliations(
  ctx: StoreCtx,
  entityType: string,
  candidate: BaseEntity & Record<string, unknown>,
  current?: BaseEntity & Record<string, unknown>,
): Promise<void> {
  const ids = await affectedReconciliationIds(ctx.driver, entityType, candidate, current);
  if (!ids.size) return;
  const allowInactiveReferences = inactiveReferencesAllowed(ctx);
  if (ctx.pendingReconciliationValidations) {
    for (const id of ids) {
      const previous = ctx.pendingReconciliationValidations.get(id);
      ctx.pendingReconciliationValidations.set(
        id,
        previous === undefined ? allowInactiveReferences : previous && allowInactiveReferences,
      );
    }
    return;
  }
  for (const id of ids) {
    await validateStoredReconciliationAggregate(ctx.driver, id, { allowInactiveReferences });
  }
}

class StoreChangeBus {
  private readonly listeners = new Set<StoreChangeListener>();
  private readonly queued = new Set<string>();
  private scheduled = false;
  conversionReadCache?: { watermark: string | null; data: Promise<ConversionReadModel> };

  subscribe(listener: StoreChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(entityTypes: Iterable<string>): void {
    for (const entityType of entityTypes) this.queued.add(entityType);
    if (this.scheduled || this.queued.size === 0) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      const change = { entityTypes: [...this.queued].sort() };
      this.queued.clear();
      for (const listener of this.listeners) listener(change);
    });
  }
}

function recordChange(ctx: StoreCtx, entityType: string): void {
  if (entityType === '*' || entityType === 'account' || entityType === 'conversion_chain'
    || entityType === 'conversion_chain_steps') ctx.changeBus.conversionReadCache = undefined;
  if (ctx.pendingChanges) ctx.pendingChanges.add(entityType);
  else ctx.changeBus.publish([entityType]);
}

const AUDIT_IGNORED_KEYS = new Set(['id', 'createdAt', 'updatedAt', 'version']);

function parseObjectJson(value: string | undefined): Record<string, unknown> | null {
  if (!value) return null;
  const parsed = JSON.parse(value) as unknown;
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Record<string, unknown>
    : null;
}

function changedKeys(before: unknown, after: unknown): string[] {
  const a = before && typeof before === 'object' ? before as Record<string, unknown> : {};
  const b = after && typeof after === 'object' ? after as Record<string, unknown> : {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: string[] = [];
  for (const key of keys) {
    if (AUDIT_IGNORED_KEYS.has(key)) continue;
    if (stableJson(a[key]) !== stableJson(b[key])) out.push(key);
  }
  return out.sort();
}

function diffJson(before: unknown, after: unknown): string {
  const a = before && typeof before === 'object' ? before as Record<string, unknown> : {};
  const b = after && typeof after === 'object' ? after as Record<string, unknown> : {};
  const diff: Record<string, { before: unknown; after: unknown }> = {};
  for (const key of changedKeys(before, after)) {
    diff[key] = { before: a[key] ?? null, after: b[key] ?? null };
  }
  return JSON.stringify(diff);
}

async function audit(
  ctx: StoreCtx,
  op: OperationType,
  entityType: string,
  entity: { id: string; version?: number },
  payload: unknown = entity,
  beforePayload?: unknown,
): Promise<void> {
  const keys = changedKeys(beforePayload, payload);
  const auditId = newId();
  await ctx.driver.run(
    `INSERT INTO operation_log (
      id, at, device_id, entity_type, entity_id, op, version, payload,
      before_payload, after_payload, changed_keys, diff_json, batch_id, source, actor_name, summary
    )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      auditId,
      nowIso(),
      ctx.deviceId ?? null,
      entityType,
      entity.id,
      op,
      entity.version ?? null,
      JSON.stringify(payload),
      beforePayload === undefined ? null : JSON.stringify(beforePayload),
      payload === undefined ? null : JSON.stringify(payload),
      JSON.stringify(keys),
      diffJson(beforePayload, payload),
      ctx.audit?.batchId ?? null,
      ctx.audit?.source ?? 'local',
      ctx.audit?.actorName ?? null,
      `${op} ${entityType} ${entity.id}`,
    ],
  );
  if (ctx.audit?.source !== 'remote_sync' && !ctx.audit?.suppressSync) {
    await captureLocalSyncRevision(ctx, auditId, op, entityType, payload);
  }
}

const CATEGORY_REFERENCE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  transaction: ['category'],
  transaction_split: ['category'],
  refund_allocation: ['categoryId'],
  budget_category: ['category'],
  scheduled_transaction: ['category'],
  transaction_template: ['category'],
  payee: ['defaultCategory'],
};

async function ensureSystemCategoryRow(driver: SqlDriver, id: string): Promise<void> {
  if (!id || await driver.get('SELECT id FROM categories WHERE id = ?', [id])) return;
  const category = systemCategory(id, false);
  if (!category) return;
  if (category.parentId) await ensureSystemCategoryRow(driver, category.parentId);
  const at = nowIso();
  const stored = {
    ...category,
    createdAt: at,
    updatedAt: at,
    version: 1,
    isDeleted: false,
  };
  await driver.run(
    `INSERT OR IGNORE INTO categories (${allCols(TABLES.categories).map((column) => column.col).join(', ')})
     VALUES (${allCols(TABLES.categories).map(() => '?').join(', ')})`,
    entityToParams(TABLES.categories, stored),
  );
}

async function ensureSystemCategoryReferences(
  driver: SqlDriver,
  entityType: string,
  entity: Record<string, unknown>,
): Promise<void> {
  if (entityType === 'category' && typeof entity['parentId'] === 'string') {
    await ensureSystemCategoryRow(driver, entity['parentId']);
  }
  for (const field of CATEGORY_REFERENCE_FIELDS[entityType] ?? []) {
    const id = entity[field];
    if (typeof id === 'string') await ensureSystemCategoryRow(driver, id);
  }
}

class SqlCollection<T extends BaseEntity> implements Collection<T> {
  private readonly cols: Col[];
  private readonly colByField: Map<string, Col>;

  constructor(
    private readonly ctx: StoreCtx,
    private readonly spec: TableSpec,
    private readonly entityType: string,
  ) {
    this.cols = allCols(spec);
    this.colByField = new Map(this.cols.map((c) => [c.field, c]));
  }

  async get(id: string): Promise<T | null> {
    const row = await this.ctx.driver.get(`SELECT * FROM ${this.spec.name} WHERE id = ?`, [id]);
    return row ? rowToEntity<T>(this.spec, row) : null;
  }

  async list(query: Query<T> = {}): Promise<T[]> {
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    if (!query.includeDeleted) clauses.push('is_deleted = 0');
    if (query.where) {
      for (const [field, value] of Object.entries(query.where)) {
        const col = this.colByField.get(field);
        if (!col) throw new Error(`unknown filter field '${field}' on ${this.spec.name}`);
        clauses.push(`${col.col} = ?`);
        params.push(col.type === 'bool' ? (value ? 1 : 0) : (value as SqlParam));
      }
    }
    if (query.cursor && query.offset !== undefined) {
      throw new Error(`cursor and offset cannot be combined on ${this.spec.name}`);
    }
    const orderField = query.orderBy ? String(query.orderBy) : query.cursor ? 'id' : undefined;
    const orderCol = orderField ? this.colByField.get(orderField) : undefined;
    if (orderField && !orderCol) throw new Error(`unknown order field '${orderField}' on ${this.spec.name}`);
    if (query.cursor) {
      if (!orderField || !orderCol) throw new Error(`cursor requires an order field on ${this.spec.name}`);
      const op = query.desc ? '<' : '>';
      if (orderField === 'id') {
        clauses.push(`${orderCol.col} ${op} ?`);
        params.push(query.cursor.id);
      } else {
        const cursorValue = orderCol.type === 'bool'
          ? (query.cursor.value ? 1 : 0)
          : query.cursor.value as SqlParam;
        clauses.push(`(${orderCol.col} ${op} ? OR (${orderCol.col} = ? AND id ${op} ?))`);
        params.push(cursorValue, cursorValue, query.cursor.id);
      }
    }
    let sql = `SELECT * FROM ${this.spec.name}`;
    if (clauses.length) sql += ' WHERE ' + clauses.join(' AND ');
    if (orderField && orderCol) {
      sql += ` ORDER BY ${orderCol.col} ${query.desc ? 'DESC' : 'ASC'}`;
      if (orderField !== 'id') sql += `, id ${query.desc ? 'DESC' : 'ASC'}`;
    }
    if (query.limit !== undefined) {
      const limit = Math.max(0, Math.trunc(Number(query.limit)));
      sql += ` LIMIT ${limit}`;
      if (query.offset !== undefined) sql += ` OFFSET ${Math.max(0, Math.trunc(Number(query.offset)))}`;
    } else if (query.offset !== undefined) {
      sql += ` LIMIT -1 OFFSET ${Math.max(0, Math.trunc(Number(query.offset)))}`;
    }
    const rows = await this.ctx.driver.all(sql, params);
    return rows.map((r) => rowToEntity<T>(this.spec, r));
  }

  async listPage(query: Omit<Query<T>, 'offset'> = {}): Promise<CursorPage<T>> {
    const limit = Math.max(1, Math.min(1000, Math.trunc(Number(query.limit ?? 100))));
    const orderBy = (query.orderBy ?? 'id') as keyof T;
    const fetched = await this.list({ ...query, orderBy, limit: limit + 1 });
    const hasMore = fetched.length > limit;
    const rows = hasMore ? fetched.slice(0, limit) : fetched;
    const last = rows.at(-1);
    const orderField = orderBy;
    const rawValue = last?.[orderField];
    const value = typeof rawValue === 'string' || typeof rawValue === 'number' || typeof rawValue === 'boolean'
      ? rawValue
      : last?.id;
    return {
      rows,
      hasMore,
      ...(hasMore && last && value !== undefined
        ? { nextCursor: { value, id: last.id } }
        : {}),
    };
  }

  async count(query: Omit<Query<T>, 'orderBy' | 'desc' | 'limit' | 'offset' | 'cursor'> = {}): Promise<number> {
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    if (!query.includeDeleted) clauses.push('is_deleted = 0');
    if (query.where) {
      for (const [field, value] of Object.entries(query.where)) {
        const col = this.colByField.get(field);
        if (!col) throw new Error(`unknown filter field '${field}' on ${this.spec.name}`);
        clauses.push(`${col.col} = ?`);
        params.push(col.type === 'bool' ? (value ? 1 : 0) : (value as SqlParam));
      }
    }
    let sql = `SELECT COUNT(*) AS count FROM ${this.spec.name}`;
    if (clauses.length) sql += ' WHERE ' + clauses.join(' AND ');
    const row = await this.ctx.driver.get<{ count: number }>(sql, params);
    return Number(row?.count ?? 0);
  }

  async put(entity: T): Promise<T> {
    const saved = await this.ctx.driver.transaction(async (driver) => {
      const ctx = { ...this.ctx, driver };
      const row = await driver.get(`SELECT * FROM ${this.spec.name} WHERE id = ?`, [entity.id]);
      const existing = row ? rowToEntity<T>(this.spec, row) : null;
      let normalized = normalizeDomainEntity(this.entityType, entity);
      if (this.entityType === 'transaction') {
        const transaction = normalized as unknown as import('@zichan/core').Transaction;
        if (!transaction.accountId && ['expense', 'income', 'refund'].includes(transaction.type)) {
          const accounts = (await driver.all('SELECT * FROM accounts WHERE is_deleted = 0')).map((r) => rowToEntity<import('@zichan/core').Account>(TABLES.accounts, r));
          const settings = await driver.get('SELECT * FROM settings WHERE is_deleted = 0 LIMIT 1');
          const setting = settings ? rowToEntity<import('@zichan/core').Setting>(TABLES.settings, settings) : undefined;
          const original = transaction.refundForId ? await driver.get<{account_id: string}>('SELECT account_id FROM transactions WHERE id = ?', [transaction.refundForId]) : undefined;
          normalized = { ...transaction, accountId: original?.account_id ?? defaultTransactionAccount(accounts, setting, transaction.type) } as unknown as T;
        }
      }
      await ensureSystemCategoryReferences(
        driver,
        this.entityType,
        normalized as T & Record<string, unknown>,
      );
      const entityKey = `${this.entityType}:${normalized.id}`;
      const restoreWrite = ctx.restoreWriteKeys?.has(entityKey) ?? false;
      await validateEntityWrite(
        driver,
        this.entityType,
        normalized,
        existing ?? undefined,
        {
          allowReferencedChanges: restoreWrite,
          allowInactiveReferences: inactiveReferencesAllowed(ctx),
        },
      );
      const aggregateKeys = aggregateValidationKeys(
        this.entityType,
        normalized as T & Record<string, unknown>,
        existing as (T & Record<string, unknown>) | undefined,
      );
      const reconciliationValidationDeferred = !!ctx.pendingReconciliationValidations
        && aggregateKeys.some((key) => key.startsWith('reconciliation:'));
      if (!reconciliationValidationDeferred
        && aggregateKeys.some((key) => !ctx.prevalidatedAggregates?.has(key))) {
        await validateAggregateMutation(
          driver,
          this.entityType,
          normalized as T & Record<string, unknown>,
          existing as (T & Record<string, unknown>) | undefined,
          { allowInactiveReferences: inactiveReferencesAllowed(ctx) },
        );
      }
      const now = nowIso();
      const expectedVersion = existing && restoreWrite ? existing.version : Number(normalized.version);
      if (existing && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1)) {
        throw new ConcurrencyError(this.entityType, normalized.id, expectedVersion, existing.version);
      }
      const stored = {
        ...normalized,
        createdAt: existing?.createdAt || normalized.createdAt || now,
        updatedAt: now,
        version: existing ? expectedVersion + 1 : 1,
        isDeleted: normalized.isDeleted ?? false,
      } as T;
      const colNames = this.cols.map((c) => c.col).join(', ');
      const placeholders = this.cols.map(() => '?').join(', ');
      if (!existing) {
        await driver.run(
          `INSERT INTO ${this.spec.name} (${colNames}) VALUES (${placeholders})`,
          entityToParams(this.spec, stored as Record<string, unknown>),
        );
      } else {
        const mutableCols = this.cols.filter((column) => column.field !== 'id');
        const params = entityToParams(this.spec, stored as Record<string, unknown>);
        const idIndex = this.cols.findIndex((column) => column.field === 'id');
        const mutableParams = params.filter((_value, index) => index !== idIndex);
        const result = await driver.run(
          `UPDATE ${this.spec.name}
           SET ${mutableCols.map((column) => `${column.col} = ?`).join(', ')}
           WHERE id = ? AND version = ?`,
          [...mutableParams, normalized.id, expectedVersion],
        );
        if (result.changes !== 1) {
          const actual = await driver.get<{ version: number }>(`SELECT version FROM ${this.spec.name} WHERE id = ?`, [normalized.id]);
          throw new ConcurrencyError(this.entityType, normalized.id, expectedVersion, actual?.version);
        }
      }
      const op: OperationType = existing ? 'update' : 'create';
      await audit(ctx, op, this.entityType, stored, stored, existing ?? undefined);
      await deferOrValidateReconciliations(
        ctx,
        this.entityType,
        stored as T & Record<string, unknown>,
        existing as (T & Record<string, unknown>) | undefined,
      );
      ctx.log.debug('put', { table: this.spec.name, id: stored.id, op, version: stored.version });
      return stored;
    });
    recordChange(this.ctx, this.entityType);
    return saved;
  }

  async remove(id: string, expectedVersion?: number): Promise<void> {
    await this.ctx.driver.transaction(async (driver) => {
      const ctx = { ...this.ctx, driver };
      const row = await driver.get(`SELECT * FROM ${this.spec.name} WHERE id = ?`, [id]);
      const existing = row ? rowToEntity<T>(this.spec, row) : null;
      if (!existing) return;
      if (expectedVersion === undefined) {
        throw new ConcurrencyError(this.entityType, id, -1, existing.version);
      }
      if (!ctx.restoreDeleteKeys?.has(`${this.entityType}:${id}`)) {
        await validateEntityDelete(driver, this.entityType, existing);
      }
      const deleted = { ...existing, isDeleted: true } as T & Record<string, unknown>;
      const aggregateKeys = aggregateValidationKeys(
        this.entityType,
        deleted,
        existing as T & Record<string, unknown>,
      );
      const reconciliationValidationDeferred = !!ctx.pendingReconciliationValidations
        && aggregateKeys.some((key) => key.startsWith('reconciliation:'));
      if (!reconciliationValidationDeferred
        && aggregateKeys.some((key) => !ctx.prevalidatedAggregates?.has(key))) {
        await validateAggregateMutation(
          driver,
          this.entityType,
          deleted,
          existing as T & Record<string, unknown>,
          { allowInactiveReferences: inactiveReferencesAllowed(ctx) },
        );
      }
      const expected = expectedVersion;
      const stored = { ...existing, isDeleted: true, updatedAt: nowIso(), version: expected + 1 } as T;
      const result = await driver.run(
        `UPDATE ${this.spec.name}
         SET is_deleted = 1, updated_at = ?, version = version + 1
         WHERE id = ? AND version = ?`,
        [stored.updatedAt, id, expected],
      );
      if (result.changes !== 1) {
        const actual = await driver.get<{ version: number }>(`SELECT version FROM ${this.spec.name} WHERE id = ?`, [id]);
        throw new ConcurrencyError(this.entityType, id, expected, actual?.version);
      }
      await audit(ctx, 'delete', this.entityType, stored, stored, existing);
      await deferOrValidateReconciliations(
        ctx,
        this.entityType,
        stored as T & Record<string, unknown>,
        existing as T & Record<string, unknown>,
      );
      ctx.log.debug('remove', { table: this.spec.name, id });
    });
    recordChange(this.ctx, this.entityType);
  }
}

function sqliteBusy(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b(?:SQLITE_)?BUSY\b|database is locked/i.test(message);
}

async function retryAfterContention(attempt: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, Math.min(100, 5 * (2 ** attempt))));
}

export class SqlLedgerStore implements LedgerStore {
  readonly conversionOperations: Collection<import('@zichan/core').ConversionOperation>;
  readonly costBasisOpenings: Collection<import('@zichan/core').CostBasisOpening>;
  private readonly ctx: StoreCtx;
  private readonly log: Logger;

  readonly assets: Collection<import('@zichan/core').Asset>;
  readonly accounts: Collection<import('@zichan/core').Account>;
  readonly settings: Collection<import('@zichan/core').Setting>;
  readonly conversionChains: Collection<ConversionChain>;
  readonly lots: Collection<import('@zichan/core').Lot>;
  readonly lotConsumptions: Collection<import('@zichan/core').LotConsumption>;
  readonly priceMarks: Collection<import('@zichan/core').PriceMark>;
  readonly dcaPlans: Collection<import('@zichan/core').DcaPlan>;
  readonly dcaExecutions: Collection<import('@zichan/core').DcaExecution>;
  readonly games: Collection<import('@zichan/core').Game>;
  readonly gameAccounts: Collection<import('@zichan/core').GameAccount>;
  readonly gameSeasons: Collection<import('@zichan/core').GameSeason>;
  readonly gameRecords: Collection<import('@zichan/core').GameRecord>;
  readonly gameCashflowLinks: Collection<import('@zichan/core').GameCashflowLink>;
  readonly fixedAssets: Collection<import('@zichan/core').FixedAsset>;
  readonly fixedAssetCategories: Collection<import('@zichan/core').FixedAssetCategory>;
  readonly fixedAssetEvents: Collection<import('@zichan/core').FixedAssetEvent>;
  readonly fixedAssetCashflowLinks: Collection<import('@zichan/core').FixedAssetCashflowLink>;
  readonly fixedAssetUsageMetrics: Collection<import('@zichan/core').FixedAssetUsageMetric>;
  readonly fixedAssetUsageLogs: Collection<import('@zichan/core').FixedAssetUsageLog>;
  readonly fixedAssetConsumables: Collection<import('@zichan/core').FixedAssetConsumable>;
  readonly fixedAssetGoals: Collection<import('@zichan/core').FixedAssetGoal>;
  readonly attachments: Collection<import('@zichan/core').Attachment>;
  readonly categories: Collection<import('@zichan/core').Category>;
  readonly transactionTags: Collection<import('@zichan/core').TransactionTag>;
  readonly transactionLocations: Collection<import('@zichan/core').TransactionLocation>;
  readonly transactionTemplates: Collection<import('@zichan/core').TransactionTemplate>;
  readonly transactionSavedViews: Collection<import('@zichan/core').TransactionSavedView>;
  readonly payees: Collection<import('@zichan/core').Payee>;
  readonly transactions: Collection<import('@zichan/core').Transaction>;
  readonly transactionSplits: Collection<import('@zichan/core').TransactionSplit>;
  readonly refundAllocations: Collection<import('@zichan/core').RefundAllocation>;
  readonly budgetCategories: Collection<import('@zichan/core').BudgetCategory>;
  readonly scheduledTransactions: Collection<import('@zichan/core').ScheduledTransaction>;
  readonly scheduledExecutions: Collection<import('@zichan/core').ScheduledExecution>;
  readonly reconciliationSessions: Collection<import('@zichan/core').ReconciliationSession>;
  readonly reconciliationItems: Collection<import('@zichan/core').ReconciliationItem>;
  readonly calendarEntries: Collection<import('@zichan/core').CalendarEntry>;
  readonly calendarOccurrenceStates: Collection<import('@zichan/core').CalendarOccurrenceState>;
  readonly attachmentState: AttachmentStateRepository;

  constructor(
    private readonly driver: SqlDriver,
    opts: StoreOptions = {},
    parentContext?: Omit<StoreCtx, 'driver'>,
  ) {
    this.log = parentContext?.log ?? (opts.logger ?? createLogger({ level: 'info', sinks: [nullSink()] })).child('db', {
      deviceId: opts.deviceId,
    });
    this.ctx = parentContext
      ? {
        driver,
        log: parentContext.log,
        deviceId: parentContext.deviceId,
        audit: parentContext.audit,
        changeBus: parentContext.changeBus,
        pendingChanges: parentContext.pendingChanges,
        pendingReconciliationValidations: parentContext.pendingReconciliationValidations,
        prevalidatedAggregates: parentContext.prevalidatedAggregates,
        restoreWriteKeys: parentContext.restoreWriteKeys,
        restoreDeleteKeys: parentContext.restoreDeleteKeys,
        allowInactiveReferences: parentContext.allowInactiveReferences,
        inactiveReferenceScope: parentContext.inactiveReferenceScope,
        compensationSignal: parentContext.compensationSignal,
      }
      : {
        driver,
        log: this.log,
        deviceId: opts.deviceId,
        changeBus: new StoreChangeBus(),
        compensationSignal: {},
      };

    const C = <T extends BaseEntity>(spec: TableSpec, type: string) =>
      new SqlCollection<T>(this.ctx, spec, type);

    this.assets = C(TABLES.assets, 'asset');
    this.conversionOperations = C(TABLES.conversionOperations, 'conversion_operation');
    this.costBasisOpenings = C(TABLES.costBasisOpenings, 'cost_basis_opening');
    this.accounts = C(TABLES.accounts, 'account');
    this.settings = C(TABLES.settings, 'setting');
    this.conversionChains = C(TABLES.conversionChains, 'conversion_chain');
    this.lots = C(TABLES.lots, 'lot');
    this.lotConsumptions = C(TABLES.lotConsumptions, 'lot_consumption');
    this.priceMarks = C(TABLES.priceMarks, 'price_mark');
    this.dcaPlans = C(TABLES.dcaPlans, 'dca_plan');
    this.dcaExecutions = C(TABLES.dcaExecutions, 'dca_execution');
    this.games = C(TABLES.games, 'game');
    this.gameAccounts = C(TABLES.gameAccounts, 'game_account');
    this.gameSeasons = C(TABLES.gameSeasons, 'game_season');
    this.gameRecords = C(TABLES.gameRecords, 'game_record');
    this.gameCashflowLinks = C(TABLES.gameCashflowLinks, 'game_cashflow_link');
    this.fixedAssets = C(TABLES.fixedAssets, 'fixed_asset');
    this.fixedAssetCategories = C(TABLES.fixedAssetCategories, 'fixed_asset_category');
    this.fixedAssetEvents = C(TABLES.fixedAssetEvents, 'fixed_asset_event');
    this.fixedAssetCashflowLinks = C(TABLES.fixedAssetCashflowLinks, 'fixed_asset_cashflow_link');
    this.fixedAssetUsageMetrics = C(TABLES.fixedAssetUsageMetrics, 'fixed_asset_usage_metric');
    this.fixedAssetUsageLogs = C(TABLES.fixedAssetUsageLogs, 'fixed_asset_usage_log');
    this.fixedAssetConsumables = C(TABLES.fixedAssetConsumables, 'fixed_asset_consumable');
    this.fixedAssetGoals = C(TABLES.fixedAssetGoals, 'fixed_asset_goal');
    this.attachments = C(TABLES.attachments, 'attachment');
    this.categories = C(TABLES.categories, 'category');
    this.transactionTags = C(TABLES.transactionTags, 'transaction_tag');
    this.transactionLocations = C(TABLES.transactionLocations, 'transaction_location');
    this.transactionTemplates = C(TABLES.transactionTemplates, 'transaction_template');
    this.transactionSavedViews = C(TABLES.transactionSavedViews, 'transaction_saved_view');
    this.payees = C(TABLES.payees, 'payee');
    this.transactions = C(TABLES.transactions, 'transaction');
    this.transactionSplits = C(TABLES.transactionSplits, 'transaction_split');
    this.refundAllocations = C(TABLES.refundAllocations, 'refund_allocation');
    this.budgetCategories = C(TABLES.budgetCategories, 'budget_category');
    this.scheduledTransactions = C(TABLES.scheduledTransactions, 'scheduled_transaction');
    this.scheduledExecutions = C(TABLES.scheduledExecutions, 'scheduled_execution');
    this.calendarEntries = C(TABLES.calendarEntries, 'calendar_entry');
    this.calendarOccurrenceStates = C(TABLES.calendarOccurrenceStates, 'calendar_occurrence_state');
    this.reconciliationSessions = C(TABLES.reconciliationSessions, 'reconciliation_session');
    this.reconciliationItems = C(TABLES.reconciliationItems, 'reconciliation_item');
    this.attachmentState = new AttachmentStateRepository(driver);
  }

  /**
   * Atomically reserve one scheduled occurrence across every store/connection
   * sharing the SQLite database. The lease is deliberately stored in the
   * existing execution row and is not audited or synced; only the eventual
   * `created`, `skipped`, or real `failed` state becomes a business revision.
   */
  async claimScheduledExecution(input: ScheduledExecutionClaimInput): Promise<ScheduledExecutionClaimResult> {
    const token = newId();
    const marker = scheduledExecutionClaimMarker(token);
    const spec = TABLES.scheduledExecutions;
    const columns = allCols(spec);

    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.driver.transaction(async (driver) => {
          const initial: import('@zichan/core').ScheduledExecution = {
            id: input.id,
            createdAt: input.createdAt,
            updatedAt: input.attemptedAt,
            version: 1,
            isDeleted: false,
            scheduleId: input.scheduleId,
            occurrenceIndex: input.occurrenceIndex,
            occurrenceDate: input.occurrenceDate,
            status: 'failed',
            attemptedAt: input.attemptedAt,
            retryCount: 0,
            lastError: marker,
            nextRetryAt: input.leaseUntil,
          };
          // The write happens before any read. SQLite therefore serializes
          // competing claimants instead of allowing two deferred snapshots to
          // both conclude that the occurrence is absent.
          const inserted = await driver.run(
            `INSERT OR IGNORE INTO ${spec.name} (${columns.map((column) => column.col).join(', ')})
             VALUES (${columns.map(() => '?').join(', ')})`,
            entityToParams(spec, initial as unknown as Record<string, unknown>),
          );
          if (inserted.changes === 1) return { state: 'claimed', execution: initial, token };

          const activeRow = await driver.get<Record<string, unknown>>(
            `SELECT * FROM scheduled_executions
             WHERE schedule_id = ? AND occurrence_index = ? AND is_deleted = 0
             ORDER BY rowid LIMIT 1`,
            [input.scheduleId, input.occurrenceIndex],
          );
          const idRow = activeRow ?? await driver.get<Record<string, unknown>>(
            'SELECT * FROM scheduled_executions WHERE id = ?',
            [input.id],
          );
          if (!idRow) throw new Error('定期执行唯一约束冲突，但未找到冲突记录');
          const current = rowToEntity<import('@zichan/core').ScheduledExecution>(spec, idRow);
          if (current.id !== input.id) {
            // A non-deterministic historical id still owns this logical
            // occurrence. Never create a second active execution beside it.
            if (current.status === 'skipped') return { state: 'skipped', execution: current };
            if (current.status === 'created') return { state: 'created', execution: current };
            return { state: 'busy', execution: current };
          }
          if (!current.isDeleted && current.status === 'skipped') {
            return { state: 'skipped', execution: current };
          }
          if (!current.isDeleted && current.status === 'created') {
            const transaction = current.transactionId
              ? await driver.get<{ id: string }>(
                'SELECT id FROM transactions WHERE id = ? AND is_deleted = 0',
                [current.transactionId],
              )
              : undefined;
            if (transaction) return { state: 'created', execution: current };
            if (current.transactionId !== input.transactionId) {
              return { state: 'created', execution: current };
            }
            // Repair a historical orphan using the same lease/CAS path.
          } else if (!current.isDeleted && current.status === 'failed') {
            const activeClaim = isScheduledExecutionClaimMarker(current.lastError)
              && !!current.nextRetryAt
              && current.nextRetryAt > input.attemptedAt;
            if (activeClaim) return { state: 'busy', execution: current };
            const retryWaiting = !isScheduledExecutionClaimMarker(current.lastError)
              && !!current.nextRetryAt
              && current.nextRetryAt > input.attemptedAt;
            if (retryWaiting && !input.forceRetry) return { state: 'retry_wait', execution: current };
          }

          const claimed = await driver.run(
            `UPDATE scheduled_executions
             SET created_at = CASE WHEN created_at IS NULL OR created_at = '' THEN ? ELSE created_at END,
                 updated_at = ?, version = version + 1, is_deleted = 0,
                 schedule_id = ?, occurrence_index = ?, occurrence_date = ?, status = 'failed',
                 transaction_id = NULL, attempted_at = ?, completed_at = NULL,
                 retry_count = COALESCE(retry_count, 0), last_error = ?, next_retry_at = ?
             WHERE id = ? AND version = ?`,
            [
              input.createdAt,
              input.attemptedAt,
              input.scheduleId,
              input.occurrenceIndex,
              input.occurrenceDate,
              input.attemptedAt,
              marker,
              input.leaseUntil,
              current.id,
              current.version,
            ],
          );
          if (claimed.changes !== 1) {
            const latestRow = await driver.get<Record<string, unknown>>(
              'SELECT * FROM scheduled_executions WHERE id = ?',
              [current.id],
            );
            if (!latestRow) throw new Error('定期执行 claim 竞争后记录消失');
            return {
              state: 'busy',
              execution: rowToEntity<import('@zichan/core').ScheduledExecution>(spec, latestRow),
            };
          }
          const claimedRow = await driver.get<Record<string, unknown>>(
            'SELECT * FROM scheduled_executions WHERE id = ?',
            [current.id],
          );
          if (!claimedRow) throw new Error('定期执行 claim 写入后记录消失');
          return {
            state: 'claimed',
            execution: rowToEntity<import('@zichan/core').ScheduledExecution>(spec, claimedRow),
            token,
          };
        });
      } catch (error) {
        if (!sqliteBusy(error) || attempt >= 7) throw error;
        await retryAfterContention(attempt);
      }
    }
  }

  async getScheduledExecutionClaim(
    id: string,
    token: string,
  ): Promise<import('@zichan/core').ScheduledExecution | null> {
    const row = await this.scheduledExecutions.get(id);
    return row
      && !row.isDeleted
      && row.status === 'failed'
      && row.lastError === scheduledExecutionClaimMarker(token)
      ? row
      : null;
  }

  private scoped(
    driver: SqlDriver,
    audit = this.ctx.audit,
    pendingChanges = this.ctx.pendingChanges,
    prevalidatedAggregates = this.ctx.prevalidatedAggregates,
    restoreWriteKeys = this.ctx.restoreWriteKeys,
    restoreDeleteKeys = this.ctx.restoreDeleteKeys,
    allowInactiveReferences = this.ctx.allowInactiveReferences,
    pendingReconciliationValidations = this.ctx.pendingReconciliationValidations,
    inactiveReferenceScope = this.ctx.inactiveReferenceScope,
  ): SqlLedgerStore {
    return new SqlLedgerStore(driver, {}, {
      log: this.ctx.log,
      deviceId: this.ctx.deviceId,
      audit,
      changeBus: this.ctx.changeBus,
      pendingChanges,
      pendingReconciliationValidations,
      prevalidatedAggregates,
      restoreWriteKeys,
      restoreDeleteKeys,
      allowInactiveReferences,
      inactiveReferenceScope,
      compensationSignal: this.ctx.compensationSignal,
    });
  }

  /** Whole-ledger statistics, independent of the transaction list's filters and pagination. */
  async payeeUsage(): Promise<{ payeeId: string; count: number; lastUsed: string }[]> {
    const rows = await this.ctx.driver.all<{ payee_id: string; uses: number; last_used: string }>(
      "SELECT payee_id, COUNT(*) AS uses, MAX(COALESCE(occurred_at_utc, date)) AS last_used FROM transactions WHERE is_deleted = 0 AND COALESCE(record_state, 'active') = 'active' AND payee_id IS NOT NULL GROUP BY payee_id",
    );
    return rows.map((row) => ({ payeeId: row.payee_id, count: Number(row.uses), lastUsed: row.last_used }));
  }

  /** All matching expense history, aggregated independently of list paging and filters. */
  async expenseCategoryHistory(range: { from: string; to: string }): Promise<{
    date: string; time?: string; timePrecision?: import('@zichan/core').TimePrecision; category: string; count: number;
  }[]> {
    if (!isValidDay(range.from) || !isValidDay(range.to) || range.from > range.to) throw new Error('分类习惯日期范围无效');
    const rows = await this.driver.all<{ date: string; time: string | null; time_precision: import('@zichan/core').TimePrecision | null; category: string; uses: number }>(
      `SELECT date, time, time_precision, category, COUNT(*) AS uses FROM transactions
       WHERE is_deleted = 0 AND COALESCE(record_state, 'active') = 'active'
         AND type = 'expense' AND date >= ? AND date <= ?
       GROUP BY date, time, time_precision, category ORDER BY date DESC, time DESC`,
      [range.from, range.to],
    );
    return rows.map((row) => ({ date: row.date, time: row.time ?? undefined, timePrecision: row.time_precision ?? undefined, category: row.category, count: Number(row.uses) }));
  }

  get inTransaction(): boolean {
    return Boolean(this.ctx.pendingChanges);
  }

  subscribe(listener: StoreChangeListener): () => void {
    return this.ctx.changeBus.subscribe(listener);
  }

  invalidate(entityTypes: Iterable<string> = ['*']): void {
    this.ctx.changeBus.publish(entityTypes);
  }

  async withAuditContext<T>(meta: AuditContext, fn: (store: this) => Promise<T>): Promise<T> {
    const scoped = this.scoped(this.driver, { ...this.ctx.audit, ...meta });
    try {
      return await fn(scoped as this);
    } finally {
      if (meta.batchId && !meta.suppressSync && meta.source !== 'remote_sync') {
        // A transaction failure removes the row. Non-transactional callers may
        // have committed a partial but real change, which must remain syncable.
        await this.driver.run('UPDATE sync_commits SET sealed = 1 WHERE commit_id = ?', [meta.batchId]);
      }
    }
  }

  async createAuditBatch(input: Omit<AuditBatch, 'startedAt' | 'entityCount'> & { startedAt?: string; entityCount?: number }): Promise<AuditBatch> {
    const row: AuditBatch = {
      ...input,
      startedAt: input.startedAt ?? nowIso(),
      entityCount: input.entityCount ?? 0,
    };
    await this.driver.run(
      `INSERT OR REPLACE INTO audit_batches
       (id, type, label, started_at, finished_at, device_id, actor_name, entity_count, summary,
        source_commit_id, source_server_id, source_replica_key, applied_count, skipped_count, conflict_count, outcome)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id, row.type, row.label, row.startedAt, row.finishedAt ?? null,
        row.deviceId ?? this.ctx.deviceId ?? null, row.actorName ?? null, row.entityCount, row.summary ?? null,
        row.sourceCommitId ?? null, row.sourceServerId ?? null, row.sourceReplicaKey ?? null,
        row.appliedCount ?? null, row.skippedCount ?? null, row.conflictCount ?? null, row.outcome ?? null,
      ],
    );
    return row;
  }

  async finishAuditBatch(
    id: string,
    patch: Partial<Pick<AuditBatch, 'finishedAt' | 'entityCount' | 'summary' | 'appliedCount' | 'skippedCount' | 'conflictCount' | 'outcome'>> = {},
  ): Promise<void> {
    await this.driver.run(
      `UPDATE audit_batches
       SET finished_at = COALESCE(?, finished_at), entity_count = COALESCE(?, entity_count),
           summary = COALESCE(?, summary), applied_count = COALESCE(?, applied_count),
           skipped_count = COALESCE(?, skipped_count), conflict_count = COALESCE(?, conflict_count),
           outcome = COALESCE(?, outcome)
       WHERE id = ?`,
      [
        patch.finishedAt ?? nowIso(), patch.entityCount ?? null, patch.summary ?? null,
        patch.appliedCount ?? null, patch.skippedCount ?? null, patch.conflictCount ?? null,
        patch.outcome ?? null, id,
      ],
    );
  }

  /** Execute one user command as a single DB transaction, audit group, and sync commit. */
  async runInAuditBatch<T>(
    label: string,
    fn: (store: this) => Promise<T>,
    type: AuditBatch['type'] = 'user',
    options: {
      undoable?: boolean;
      /** Runs immediately after the outer SQLite transaction commits. */
      onCommitted?: (result: T) => void | Promise<void>;
    } = {},
  ): Promise<T> {
    if (this.ctx.audit?.batchId) return this.transaction(fn);
    this.ctx.compensationSignal.latestId = undefined;
    const batch = await this.createAuditBatch({ id: newId(), type, label, entityCount: 0 });
    let transactionCommitted = false;
    try {
      const result = await this.withAuditContext(
        { batchId: batch.id, source: 'local' },
        async (scoped) => scoped.transaction(async (transactionStore) => {
          const value = await fn(transactionStore);
          if (options.undoable !== false) {
            await transactionStore.createBusinessCompensationForBatch(batch.id, label);
          }
          return value;
        }),
      );
      transactionCommitted = true;
      await options.onCommitted?.(result);
      const entityCount = (await this.operationLog({ batchId: batch.id })).length;
      await this.finishAuditBatch(batch.id, { entityCount, appliedCount: entityCount, outcome: 'applied' });
      return result;
    } catch (error) {
      if (!transactionCommitted) {
        try {
          await this.finishAuditBatch(batch.id, {
            entityCount: 0,
            appliedCount: 0,
            outcome: 'invalid',
            summary: error instanceof Error ? error.message : String(error),
          });
        } catch (auditError) {
          this.log.warn('failed to finalize rejected audit batch', {
            batchId: batch.id,
            error: auditError instanceof Error ? auditError.message : String(auditError),
          });
        }
      } else {
        // The business mutation can no longer be rolled back. In particular,
        // callers coordinating recoverable file staging must retain that state.
        this.log.warn('post-commit audit batch finalization failed', {
          batchId: batch.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      throw error;
    }
  }

  async listAuditBatches(query: number | { limit?: number; since?: string; until?: string } = 200): Promise<AuditBatch[]> {
    const options = typeof query === 'number' ? { limit: query } : query;
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    if (options.since) { clauses.push('started_at >= ?'); params.push(options.since); }
    if (options.until) { clauses.push('started_at < ?'); params.push(options.until); }
    let sql = 'SELECT * FROM audit_batches';
    if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
    sql += ' ORDER BY started_at DESC';
    if (options.limit) { sql += ' LIMIT ?'; params.push(options.limit); }
    const rows = await this.driver.all<Record<string, unknown>>(sql, params);
    return rows.map((r) => ({
      id: String(r['id']),
      type: String(r['type']) as AuditBatch['type'],
      label: String(r['label']),
      startedAt: String(r['started_at']),
      finishedAt: r['finished_at'] == null ? undefined : String(r['finished_at']),
      deviceId: r['device_id'] == null ? undefined : String(r['device_id']),
      actorName: r['actor_name'] == null ? undefined : String(r['actor_name']),
      entityCount: Number(r['entity_count'] ?? 0),
      summary: r['summary'] == null ? undefined : String(r['summary']),
      sourceCommitId: r['source_commit_id'] == null ? undefined : String(r['source_commit_id']),
      sourceServerId: r['source_server_id'] == null ? undefined : String(r['source_server_id']),
      sourceReplicaKey: r['source_replica_key'] == null ? undefined : String(r['source_replica_key']),
      appliedCount: r['applied_count'] == null ? undefined : Number(r['applied_count']),
      skippedCount: r['skipped_count'] == null ? undefined : Number(r['skipped_count']),
      conflictCount: r['conflict_count'] == null ? undefined : Number(r['conflict_count']),
      outcome: r['outcome'] == null ? undefined : String(r['outcome']) as AuditBatch['outcome'],
    }));
  }

  async listStepsByChain(chainId: string): Promise<ConversionStep[]> {
    const rows = await this.driver.all(
      'SELECT * FROM conversion_steps WHERE chain_id = ? ORDER BY step_order ASC',
      [chainId],
    );
    return rows.map(rowToStep);
  }

  async listStepsByChains(chainIds: string[]): Promise<Map<string, ConversionStep[]>> {
    const result = new Map<string, ConversionStep[]>(chainIds.map((id) => [id, []]));
    const uniqueIds = [...new Set(chainIds)];
    for (let offset = 0; offset < uniqueIds.length; offset += 500) {
      const page = uniqueIds.slice(offset, offset + 500);
      if (!page.length) continue;
      const rows = await this.driver.all<Record<string, unknown>>(
        `SELECT * FROM conversion_steps
         WHERE chain_id IN (${page.map(() => '?').join(', ')})
         ORDER BY chain_id, step_order`,
        page,
      );
      for (const row of rows) {
        const chainId = String(row['chain_id']);
        const current = result.get(chainId) ?? [];
        current.push(rowToStep(row));
        result.set(chainId, current);
      }
    }
    return result;
  }

  private readModels(): SqlReadModelQueries {
    return new SqlReadModelQueries({
      driver: this.driver,
      accounts: this.accounts,
      transactionTags: this.transactionTags,
      getConversionReadModel: () => this.conversionReadModel(),
      accountConversionPostings: () => this.accountConversionPostings(),
    });
  }

  async transactionReportPage(input: Parameters<SqlReadModelQueries['transactionReportPage']>[0] = {}): Promise<TransactionReportPage> {
    return this.readModels().transactionReportPage(input);
  }

  iterateTransactionReport(input: Parameters<SqlReadModelQueries['iterateTransactionReport']>[0] = {}): ReturnType<SqlReadModelQueries['iterateTransactionReport']> {
    return this.readModels().iterateTransactionReport(input);
  }

  async testTransactionCleanupPage(input: Parameters<SqlReadModelQueries['testTransactionCleanupPage']>[0] = {}): Promise<TestTransactionCleanupPage> {
    return this.readModels().testTransactionCleanupPage(input);
  }

  async transactionBrowsePage(input: TransactionBrowseInput = {}): Promise<TransactionBrowsePage> {
    return this.readModels().transactionBrowsePage(input);
  }

  iterateTransactionBrowse(input: Parameters<SqlReadModelQueries['iterateTransactionBrowse']>[0] = {}): ReturnType<SqlReadModelQueries['iterateTransactionBrowse']> {
    return this.readModels().iterateTransactionBrowse(input);
  }

  transactionBrowseAggregate(
    input: Parameters<SqlReadModelQueries['transactionBrowseAggregate']>[0] = {},
  ): ReturnType<SqlReadModelQueries['transactionBrowseAggregate']> {
    return this.readModels().transactionBrowseAggregate(input);
  }
  private async conversionReadModel(): Promise<ConversionReadModel> {
    // An append-only audit id also notices writes made by another store instance.
    // The shared bus invalidates immediately for writes made through this store.
    const watermark = (await this.driver.get<{ id: string }>(
      'SELECT id FROM operation_log ORDER BY rowid DESC LIMIT 1',
    ))?.id ?? null;
    const cached = this.ctx.changeBus.conversionReadCache;
    if (cached?.watermark === watermark) return cached.data;
    const data = (async (): Promise<ConversionReadModel> => {
      const [accounts, chains] = await Promise.all([this.accounts.list(), this.conversionChains.list()]);
      const stepsByChain = await this.listStepsByChains(chains.map((chain) => chain.id));
      const postings: Posting[] = [];
      const byAccount = new Map<string, AccountConversionCandidate[]>();
      const byAccountAsset = new Map<string, Map<string, AccountConversionCandidate[]>>();
      for (const chain of chains) {
        const steps = stepsByChain.get(chain.id) ?? [];
        const stepById = new Map(steps.map((step) => [step.id, step]));
        const chainPostings = accountChainPostings({ chain, steps }, accounts);
        postings.push(...chainPostings);
        chainPostings.forEach((posting, index) => {
          if (!posting.accountId) return;
          const step = stepById.get(posting.source.id);
          if (!step) return;
          const key = `conversion:${chain.id}:${step.id}:${String(index).padStart(6, '0')}`;
          const rows = byAccount.get(posting.accountId) ?? [];
          const candidate: AccountConversionCandidate = {
            accountId: posting.accountId,
            conversion: { chain, step }, entryId: key, key, date: posting.date,
            assetId: posting.assetId, postingAmount: posting.amount, reconciliationStatus: 'cleared',
          };
          rows.push(candidate);
          byAccount.set(posting.accountId, rows);
          const byAsset = byAccountAsset.get(posting.accountId) ?? new Map<string, AccountConversionCandidate[]>();
          const assetRows = byAsset.get(posting.assetId) ?? [];
          assetRows.push(candidate);
          byAsset.set(posting.assetId, assetRows);
          byAccountAsset.set(posting.accountId, byAsset);
        });
      }
      const sortRows = (rows: AccountConversionCandidate[]) => {
        rows.sort((left, right) => right.date.localeCompare(left.date)
          || (left.key < right.key ? 1 : left.key > right.key ? -1 : 0));
      };
      for (const rows of byAccount.values()) sortRows(rows);
      for (const byAsset of byAccountAsset.values()) for (const rows of byAsset.values()) sortRows(rows);
      return { postings, byAccount, byAccountAsset };
    })();
    const next = { watermark, data };
    this.ctx.changeBus.conversionReadCache = next;
    try {
      return await data;
    } catch (error) {
      if (this.ctx.changeBus.conversionReadCache === next) this.ctx.changeBus.conversionReadCache = undefined;
      throw error;
    }
  }

  async accountConversionPostings(): Promise<Posting[]> {
    return (await this.conversionReadModel()).postings;
  }

  async accountBalanceAggregates(): Promise<AccountBalanceAggregateRow[]> {
    return this.readModels().accountBalanceAggregates();
  }

  async dashboardTransactionReadModel(
    input: Parameters<SqlReadModelQueries['dashboardTransactionReadModel']>[0] = {},
  ): Promise<DashboardTransactionReadModel> {
    return this.readModels().dashboardTransactionReadModel(input);
  }

  async accountLedgerPage(
    input: Parameters<SqlReadModelQueries['accountLedgerPage']>[0],
  ): Promise<AccountLedgerPage> {
    return this.readModels().accountLedgerPage(input);
  }

  async transactionReportAggregate(
    input: Parameters<SqlReadModelQueries['transactionReportAggregate']>[0] = {},
  ): Promise<TransactionReportAggregateRow[]> {
    return this.readModels().transactionReportAggregate(input);
  }

  async transactionDimensionAggregate(
    input: Parameters<SqlReadModelQueries['transactionDimensionAggregate']>[0],
  ): Promise<TransactionDimensionAggregateRow[]> {
    return this.readModels().transactionDimensionAggregate(input);
  }

  async transactionSubsidyAggregate(
    input: Parameters<SqlReadModelQueries['transactionSubsidyAggregate']>[0] = {},
  ): Promise<TransactionSubsidyAggregateRow[]> {
    return this.readModels().transactionSubsidyAggregate(input);
  }
  async getChainWithSteps(chainId: string): Promise<ChainWithSteps | null> {
    const chain = await this.conversionChains.get(chainId);
    if (!chain) return null;
    return { chain, steps: await this.listStepsByChain(chainId) };
  }

  async assertTransactionAggregate(snapshot: {
    transaction: import('@zichan/core').Transaction;
    splits: import('@zichan/core').TransactionSplit[];
    refundAllocations: import('@zichan/core').RefundAllocation[];
  }): Promise<void> {
    await validateTransactionAggregateSnapshot(this.driver, snapshot, {
      allowInactiveReferences: inactiveReferencesAllowed(this.ctx),
    });
  }

  async assertConversionAggregate(
    chain: ConversionChain,
    steps: ConversionStep[],
  ): Promise<void> {
    await validateConversionAggregateSnapshot(this.driver, chain, steps, {
      allowInactiveReferences: inactiveReferencesAllowed(this.ctx),
    });
  }

  async assertReconciliationAggregate(
    session: import('@zichan/core').ReconciliationSession,
    items: import('@zichan/core').ReconciliationItem[],
  ): Promise<void> {
    await validateReconciliationAggregateSnapshot(this.driver, session, items, {
      allowInactiveReferences: inactiveReferencesAllowed(this.ctx),
    });
  }

  async withPrevalidatedAggregates<T>(keys: Iterable<string>, fn: (store: this) => Promise<T>): Promise<T> {
    const allowed = new Set(this.ctx.prevalidatedAggregates);
    for (const key of keys) allowed.add(key);
    return fn(this.scoped(this.driver, this.ctx.audit, this.ctx.pendingChanges, allowed) as this);
  }

  async withValidatedRestore<T>(
    writeKeys: Iterable<string>,
    deleteKeys: Iterable<string>,
    fn: (store: this) => Promise<T>,
  ): Promise<T> {
    const writes = new Set(this.ctx.restoreWriteKeys);
    const deletes = new Set(this.ctx.restoreDeleteKeys);
    for (const key of writeKeys) writes.add(key);
    for (const key of deleteKeys) deletes.add(key);
    return fn(this.scoped(
      this.driver,
      this.ctx.audit,
      this.ctx.pendingChanges,
      this.ctx.prevalidatedAggregates,
      writes,
      deletes,
    ) as this);
  }

  /** @internal Restrict historical-reference permission to the awaited callback lifetime. */
  async withBackupImportContext<T>(fn: (store: this) => Promise<T>): Promise<T> {
    if (inactiveReferencesAllowed(this.ctx)) return fn(this);
    const scope = { active: true };
    const historicalStore = this.scoped(
      this.driver,
      this.ctx.audit,
      this.ctx.pendingChanges,
      this.ctx.prevalidatedAggregates,
      this.ctx.restoreWriteKeys,
      this.ctx.restoreDeleteKeys,
      true,
      this.ctx.pendingReconciliationValidations,
      scope,
    ) as this;
    try {
      return await fn(historicalStore);
    } finally {
      scope.active = false;
    }
  }

  async saveChainWithSteps(
    chain: ConversionChain,
    steps: ConversionStep[],
  ): Promise<ChainWithSteps> {
    return this.transaction(async (store) => {
      const normalizedChain = await validateConversionAggregateSnapshot(store.driver, chain, steps, {
        allowInactiveReferences: inactiveReferencesAllowed(store.ctx),
      });
      const before = await store.getChainWithSteps(chain.id);
      const savedChain = await store.conversionChains.put(normalizedChain);
      await store.driver.run('DELETE FROM conversion_steps WHERE chain_id = ?', [savedChain.id]);
      const savedSteps = steps.map((s) => ({ ...s, chainId: savedChain.id }));
      const cols = STEP_COLS.join(', ');
      const ph = STEP_COLS.map(() => '?').join(', ');
      for (const s of savedSteps) {
        await store.driver.run(
          `INSERT INTO conversion_steps (${cols}) VALUES (${ph})`,
          stepToParams(s),
        );
      }
      await audit(store.ctx, 'update', 'conversion_chain_steps', savedChain, {
        chainId: savedChain.id,
        steps: savedSteps,
      }, before ? { chainId: before.chain.id, steps: before.steps } : undefined);
      recordChange(store.ctx, 'conversion_chain_steps');
      store.log.debug('saveChainWithSteps', { chainId: savedChain.id, steps: savedSteps.length });
      return { chain: savedChain, steps: savedSteps };
    });
  }

  /** Validates the same snapshot as saveChainWithSteps, without any writes. */
  async validateConversionSnapshot(chain: ConversionChain, steps: ConversionStep[]): Promise<ConversionChain> {
    return validateConversionAggregateSnapshot(this.driver, chain, steps, { allowInactiveReferences: inactiveReferencesAllowed(this.ctx) });
  }

  async operationLog(query: OperationLogQuery = {}): Promise<OperationLogEntry[]> {
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    if (query.entityType) { clauses.push('entity_type = ?'); params.push(query.entityType); }
    if (query.entityId) { clauses.push('entity_id = ?'); params.push(query.entityId); }
    if (query.op) { clauses.push('op = ?'); params.push(query.op); }
    if (query.batchId) { clauses.push('batch_id = ?'); params.push(query.batchId); }
    if (query.source) { clauses.push('source = ?'); params.push(query.source); }
    if (query.since) { clauses.push('at >= ?'); params.push(query.since); }
    if (query.until) { clauses.push('at < ?'); params.push(query.until); }
    let sql = 'SELECT * FROM operation_log';
    if (clauses.length) sql += ' WHERE ' + clauses.join(' AND ');
    sql += ` ORDER BY at ${query.desc ? 'DESC' : 'ASC'}, rowid ${query.desc ? 'DESC' : 'ASC'}`;
    if (query.limit) sql += ` LIMIT ${Number(query.limit)}`;
    const rows = await this.driver.all(sql, params);
    return rows.map((r): OperationLogEntry => {
      const entry: OperationLogEntry = {
        id: String(r['id']),
        at: String(r['at']),
        entityType: String(r['entity_type']),
        entityId: String(r['entity_id']),
        op: String(r['op']) as OperationType,
        version: r['version'] == null ? 0 : Number(r['version']),
      };
      if (r['device_id'] != null) entry.deviceId = String(r['device_id']);
      if (r['payload'] != null) entry.payload = String(r['payload']);
      if (r['before_payload'] != null) entry.beforePayload = String(r['before_payload']);
      if (r['after_payload'] != null) entry.afterPayload = String(r['after_payload']);
      if (r['changed_keys'] != null) entry.changedKeys = JSON.parse(String(r['changed_keys'])) as string[];
      if (r['diff_json'] != null) entry.diffJson = String(r['diff_json']);
      if (r['batch_id'] != null) entry.batchId = String(r['batch_id']);
      if (r['source'] != null) entry.source = String(r['source']) as AuditSource;
      if (r['actor_name'] != null) entry.actorName = String(r['actor_name']);
      if (r['summary'] != null) entry.summary = String(r['summary']);
      return entry;
    });
  }

  async createBusinessCompensationForBatch(
    sourceBatchId: string,
    label: string,
  ): Promise<BusinessCompensationRecord | null> {
    const existing = await this.getBusinessCompensationByBatch(sourceBatchId);
    if (existing) return existing;
    const logs = (await this.operationLog({ batchId: sourceBatchId }))
      .filter((entry) => (entry.source ?? 'local') === 'local');
    if (!logs.length) return null;

    const states = new Map<string, CompensationEntityState>();
    for (const [sequence, log] of logs.entries()) {
      const key = `${log.entityType}\0${log.entityId}`;
      const before = parseObjectJson(log.beforePayload);
      const after = parseObjectJson(log.afterPayload ?? log.payload);
      const current = states.get(key);
      if (current) {
        current.after = after;
        current.sequence = sequence;
      } else {
        states.set(key, {
          entityType: log.entityType,
          entityId: log.entityId,
          sequence,
          before,
          after,
        });
      }
    }
    const payload: BusinessCompensationPayload = {
      version: 1,
      states: [...states.values()].filter((state) => stableJson(state.before) !== stableJson(state.after)),
    };
    if (!payload.states.length) return null;
    const record: BusinessCompensationRecord = {
      id: newId(),
      sourceBatchId,
      label,
      createdAt: nowIso(),
      status: 'pending',
      payload,
      affectedEntities: payload.states.map(({ entityType, entityId }) => ({ entityType, entityId })),
    };
    await this.driver.run(
      `INSERT INTO business_compensations
       (id, source_batch_id, label, created_at, status, payload_json, affected_entities_json,
        applied_at, applied_batch_id, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
      [
        record.id,
        record.sourceBatchId,
        record.label,
        record.createdAt,
        record.status,
        JSON.stringify(record.payload),
        JSON.stringify(record.affectedEntities),
      ],
    );
    this.ctx.compensationSignal.latestId = record.id;
    return record;
  }

  async consumeLatestBusinessCompensation(): Promise<BusinessCompensationRecord | null> {
    const id = this.ctx.compensationSignal.latestId;
    this.ctx.compensationSignal.latestId = undefined;
    return id ? this.getBusinessCompensation(id) : null;
  }

  async getBusinessCompensation(id: string): Promise<BusinessCompensationRecord | null> {
    const row = await this.driver.get<Record<string, unknown>>(
      'SELECT * FROM business_compensations WHERE id = ?',
      [id],
    );
    return row ? this.businessCompensationFromRow(row) : null;
  }

  async getBusinessCompensationByBatch(sourceBatchId: string): Promise<BusinessCompensationRecord | null> {
    const row = await this.driver.get<Record<string, unknown>>(
      'SELECT * FROM business_compensations WHERE source_batch_id = ?',
      [sourceBatchId],
    );
    return row ? this.businessCompensationFromRow(row) : null;
  }

  async listBusinessCompensations(query: BusinessCompensationQuery = {}): Promise<BusinessCompensationRecord[]> {
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    if (query.status) {
      clauses.push('status = ?');
      params.push(query.status);
    }
    let sql = 'SELECT * FROM business_compensations';
    if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
    sql += ' ORDER BY created_at DESC, rowid DESC';
    if (query.limit !== undefined) {
      sql += ' LIMIT ?';
      params.push(Math.max(0, Math.trunc(query.limit)));
    }
    return (await this.driver.all<Record<string, unknown>>(sql, params))
      .map((row) => this.businessCompensationFromRow(row));
  }

  async markBusinessCompensation(
    id: string,
    status: BusinessCompensationStatus,
    patch: { appliedAt?: string; appliedBatchId?: string; error?: string } = {},
  ): Promise<void> {
    await this.driver.run(
      `UPDATE business_compensations
       SET status = ?, applied_at = ?, applied_batch_id = ?, error = ?
       WHERE id = ?`,
      [status, patch.appliedAt ?? null, patch.appliedBatchId ?? null, patch.error ?? null, id],
    );
  }

  private businessCompensationFromRow(row: Record<string, unknown>): BusinessCompensationRecord {
    return {
      id: String(row['id']),
      sourceBatchId: String(row['source_batch_id']),
      label: String(row['label']),
      createdAt: String(row['created_at']),
      status: String(row['status']) as BusinessCompensationStatus,
      payload: JSON.parse(String(row['payload_json'])) as BusinessCompensationPayload,
      affectedEntities: JSON.parse(String(row['affected_entities_json'])) as { entityType: string; entityId: string }[],
      appliedAt: row['applied_at'] == null ? undefined : String(row['applied_at']),
      appliedBatchId: row['applied_batch_id'] == null ? undefined : String(row['applied_batch_id']),
      error: row['error'] == null ? undefined : String(row['error']),
    };
  }

  async transaction<T>(fn: (store: this) => Promise<T>): Promise<T> {
    if (this.ctx.pendingChanges) {
      return this.driver.transaction((driver) => fn(this.scoped(driver) as this));
    }
    const pendingChanges = new Set<string>();
    const pendingReconciliationValidations = new Map<string, boolean>();
    const result = await this.driver.transaction(async (driver) => {
      const scoped = this.scoped(
        driver,
        this.ctx.audit,
        pendingChanges,
        this.ctx.prevalidatedAggregates,
        this.ctx.restoreWriteKeys,
        this.ctx.restoreDeleteKeys,
        this.ctx.allowInactiveReferences,
        pendingReconciliationValidations,
      );
      const value = await fn(scoped as this);
      for (const [reconciliationId, allowInactiveReferences] of pendingReconciliationValidations) {
        await validateStoredReconciliationAggregate(driver, reconciliationId, { allowInactiveReferences });
      }
      return value;
    });
    this.ctx.changeBus.publish(pendingChanges);
    return result;
  }

  /** Show which old tombstones are safe to compact across every active replica. */
  async previewTombstonePurge(cutoffIso: string): Promise<TombstonePurgePreview> {
    return tombstonePurgePreview(this.driver, cutoffIso);
  }

  /** Physically delete only tombstones acknowledged by every non-retired replica. */
  async purgeTombstonesBefore(cutoffIso: string): Promise<TombstonePurgeResult> {
    return this.driver.transaction(async (driver) => {
      const preview = await tombstonePurgePreview(driver, cutoffIso);
      const chainIds = preview.eligible
        .filter((row) => row.entityType === 'conversion_chain')
        .map((row) => row.entityId);
      for (const row of preview.eligible) {
        await driver.run(`DELETE FROM ${row.tableName} WHERE id = ? AND is_deleted = 1`, [row.entityId]);
      }
      // steps are owned by their chain — drop orphans of purged chains
      for (const chainId of chainIds) await driver.run('DELETE FROM conversion_steps WHERE chain_id = ?', [chainId]);
      return {
        purged: preview.eligible.length,
        blocked: preview.blocked.length,
        activeReplicaCount: preview.activeReplicaCount,
      };
    });
  }

  // ── sync protocol v2: commit DAG, replica cursors, and N-way conflicts ──

  syncDeviceId(): string {
    return this.ctx.deviceId ?? 'unknown-device';
  }

  async getLedgerId(): Promise<string> {
    return ensureLedgerId(this.driver);
  }

  async backupGeneration(): Promise<string> {
    const ledgerId = await this.getLedgerId();
    const probes = await Promise.all([
      this.driver.get<{ n: number; last: string | null }>(
        'SELECT COUNT(*) AS n, MAX(at) AS last FROM operation_log',
      ),
      this.driver.get<{ n: number; last: string | null }>(
        'SELECT COUNT(*) AS n, MAX(COALESCE(received_at, created_at)) AS last FROM sync_commits',
      ),
      this.driver.get<{ n: number; last: string | null }>(
        'SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM sync_replica_state',
      ),
      this.driver.get<{ n: number; last: string | null }>(
        'SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM attachment_replica_blobs',
      ),
      this.driver.get<{ n: number; last: string | null }>(
        'SELECT COUNT(*) AS n, MAX(created_at) AS last FROM business_compensations',
      ),
    ]);
    return [
      ledgerId,
      ...probes.flatMap((probe) => [
        Number(probe?.n ?? 0).toString(36),
        Math.max(0, Date.parse(probe?.last ?? '') || 0).toString(36),
      ]),
    ].join(':');
  }

  /** Logical snapshot of device-only state excluded from a portable ledger export. */
  async exportDeviceRecoveryState(): Promise<DeviceRecoveryState> {
    const tables: Record<string, Record<string, unknown>[]> = {};
    for (const table of DEVICE_RECOVERY_TABLES) {
      tables[table] = normalizedRecoveryRows(
        table,
        await this.driver.all<Record<string, unknown>>(`SELECT * FROM ${table}`),
      );
    }
    return { version: 1, tables };
  }

  /** Initial browser restore only; the driver atomically refuses any existing ledger. */
  async installInitialSnapshot(bytes: Uint8Array): Promise<boolean> {
    if (!this.driver.installSnapshot) throw new Error('当前存储不支持快速打开快照');
    const installed = await this.driver.installSnapshot(bytes);
    if (installed) this.invalidate(['*']);
    return installed;
  }

  /** Replace a stale local browser cache with a verified remote snapshot. */
  async replaceWithSnapshot(bytes: Uint8Array): Promise<boolean> {
    if (!this.driver.installSnapshot) throw new Error('当前存储不支持快照追平');
    const installed = await this.driver.installSnapshot(bytes, { replace: true });
    if (installed) this.invalidate(['*']);
    return installed;
  }

  /** Replace audit, sync cursors/conflicts and attachment transfer state exactly. */
  async restoreDeviceRecoveryState(state: DeviceRecoveryState): Promise<void> {
    if (state.version !== 1 || !state.tables || typeof state.tables !== 'object') throw new Error('完整设备恢复状态无效');
    const allowed = new Set<string>(DEVICE_RECOVERY_TABLES);
    for (const table of Object.keys(state.tables)) if (!allowed.has(table)) throw new Error(`完整设备恢复包含未知表：${table}`);
    await this.driver.transaction(async (driver) => {
      for (const table of DEVICE_RECOVERY_DELETE_ORDER) await driver.run(`DELETE FROM ${table}`);
      for (const table of DEVICE_RECOVERY_TABLES) {
        const rows = normalizedRecoveryRows(table, state.tables[table] ?? []);
        const columns = (await driver.all<{ name: string }>(`PRAGMA table_info(${table})`)).map((row) => row.name);
        const columnSet = new Set(columns);
        for (const row of rows) {
          if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`完整设备恢复表 ${table} 包含无效行`);
          const keys = Object.keys(row);
          if (!keys.length || keys.some((key) => !columnSet.has(key))) throw new Error(`完整设备恢复表 ${table} 的列无效`);
          await driver.run(
            `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
            keys.map((key) => row[key] == null ? null : row[key] as SqlParam),
          );
        }
      }
    });
  }

  async assertSyncReady(): Promise<void> {
    const row = await this.driver.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_commits WHERE source = 'local' AND sealed = 0");
    if (Number(row?.n ?? 0) > 0) throw new Error('本地仍有未完成的原子批次，请等待当前操作结束后再同步');
  }

  async adoptLedgerId(ledgerId: string): Promise<void> {
    const count = await this.driver.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_commits');
    if (Number(count?.n ?? 0) > 0) throw new Error('本地账本已经产生同步提交，不能自动更换账本 ID');
    await this.driver.run(
      `INSERT OR REPLACE INTO ledger_meta (id, ledger_id, protocol_version, created_at)
       VALUES ('current', ?, 2, ?)`,
      [ledgerId, nowIso()],
    );
  }

  /** Explicitly discard the local materialization before joining an existing remote ledger. */
  async resetToLedger(ledgerId: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(ledgerId)) throw new Error('远端账本 ID 无效');
    await this.driver.transaction(async (driver) => {
      await driver.run('DELETE FROM conversion_steps');
      for (const spec of Object.values(TABLES) as TableSpec[]) await driver.run(`DELETE FROM ${spec.name}`);
      for (const table of [
        'attachment_replica_blobs',
        'operation_log', 'audit_batches', 'sync_conflict_resolutions', 'sync_conflict_branches',
        'sync_conflict_groups', 'sync_replica_acks', 'sync_replica_state', 'sync_entity_heads',
        'sync_ledger_heads', 'sync_revisions', 'sync_commits', 'ledger_meta',
      ]) await driver.run(`DELETE FROM ${table}`);
      await driver.run(
        `INSERT INTO ledger_meta (id, ledger_id, protocol_version, created_at)
         VALUES ('current', ?, 2, ?)`,
        [ledgerId, nowIso()],
      );
    });
    this.ctx.changeBus.conversionReadCache = undefined;
  }

  private async commitFromRow(row: Record<string, unknown>): Promise<StoredSyncCommit> {
    const revisions = (await this.driver.all<Record<string, unknown>>(
      'SELECT * FROM sync_revisions WHERE commit_id = ? ORDER BY rowid',
      [String(row['commit_id'])],
    )).map(rowToSyncRevision);
    return rowToStoredSyncCommit(row, revisions);
  }

  async listSyncCommits(options: { state?: StoredSyncCommit['state']; includeInvalid?: boolean } = {}): Promise<StoredSyncCommit[]> {
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    if (options.state) { clauses.push('state = ?'); params.push(options.state); }
    if (!options.includeInvalid) clauses.push("state <> 'invalid'");
    let sql = 'SELECT * FROM sync_commits';
    if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
    sql += ' ORDER BY created_at, rowid';
    const rows = await this.driver.all<Record<string, unknown>>(sql, params);
    const commits: StoredSyncCommit[] = [];
    for (const row of rows) commits.push(await this.commitFromRow(row));
    return commits;
  }

  /** Recover an explicitly reviewed repair after a browser reload before its owner decision is signed. */
  async repairForReviewedCommit(originalCommitId: string): Promise<StoredSyncCommit | undefined> {
    const row = await this.driver.get<Record<string, unknown>>(`SELECT commit_row.* FROM audit_batches batch
      JOIN sync_commits commit_row ON commit_row.commit_id = batch.id
      WHERE batch.source_commit_id = ? AND batch.type = 'system'
        AND (batch.label LIKE '审核修复隔离提交%' OR batch.label LIKE '审核合并隔离提交%')
        AND batch.outcome = 'applied'
        AND commit_row.source = 'local' AND commit_row.state = 'applied'
      ORDER BY batch.started_at DESC LIMIT 1`, [originalCommitId]);
    return row ? this.commitFromRow(row) : undefined;
  }

  async commitsPendingForReplica(key: string): Promise<StoredSyncCommit[]> {
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT c.* FROM sync_commits c
       WHERE c.sealed = 1 AND c.state <> 'invalid' AND NOT EXISTS (
         SELECT 1 FROM sync_replica_acks a WHERE a.replica_key = ? AND a.commit_id = c.commit_id
       )
       ORDER BY c.created_at, c.rowid`,
      [key],
    );
    const commits: StoredSyncCommit[] = [];
    for (const row of rows) commits.push(await this.commitFromRow(row));
    return commits;
  }

  async setCommitContentHash(commitId: string, hash: string): Promise<void> {
    const current = await this.driver.get<Record<string, unknown>>('SELECT * FROM sync_commits WHERE commit_id = ?', [commitId]);
    if (!current) throw new Error(`同步提交 ${commitId} 不存在`);
    const actualHash = await sha256Json(wireSyncCommit(await this.commitFromRow(current)));
    if (actualHash !== hash || (current['content_hash'] && current['content_hash'] !== hash)) {
      throw new Error(`同步提交 ${commitId} 内容哈希不一致`);
    }
    await this.driver.run('UPDATE sync_commits SET content_hash = ? WHERE commit_id = ?', [hash, commitId]);
  }

  async storeSyncCommit(
    commit: SyncCommitV2,
    meta: { source: 'local' | 'remote'; sourceReplicaKey?: string; state?: StoredSyncCommit['state']; contentHash?: string },
  ): Promise<'inserted' | 'known'> {
    if (commit.protocol !== 2) throw new Error('仅支持同步协议 v2');
    const ledgerId = await this.getLedgerId();
    if (commit.ledgerId !== ledgerId) throw new Error(`账本 ID 不一致：本地 ${ledgerId}，远端 ${commit.ledgerId}`);
    const existing = await this.driver.get<Record<string, unknown>>('SELECT * FROM sync_commits WHERE commit_id = ?', [commit.commitId]);
    if (existing) {
      const actualHash = await sha256Json(wireSyncCommit(await this.commitFromRow(existing)));
      const storedHash = existing['content_hash'] == null ? undefined : String(existing['content_hash']);
      if ((storedHash && storedHash !== actualHash) || (meta.contentHash && meta.contentHash !== actualHash)) {
        throw new Error(`提交 ID ${commit.commitId} 对应了不同内容`);
      }
      if (!storedHash) await this.driver.run('UPDATE sync_commits SET content_hash = ? WHERE commit_id = ?', [actualHash, commit.commitId]);
      return 'known';
    }
    if (!commit.originDeviceId || !commit.commitId || !commit.createdAt) throw new Error('同步提交缺少身份或时间');
    const revisionIds = new Set<string>();
    const aggregateIds = new Set<string>();
    for (const revision of commit.revisions) {
      if (!revision.revisionId || !revision.aggregateType || !revision.aggregateId) throw new Error('同步修订缺少必要字段');
      if (revisionIds.has(revision.revisionId)) throw new Error(`提交包含重复修订 ${revision.revisionId}`);
      const key = aggregateKey(revision.aggregateType, revision.aggregateId);
      if (aggregateIds.has(key)) throw new Error(`提交重复修改聚合 ${revision.aggregateType}:${revision.aggregateId}`);
      revisionIds.add(revision.revisionId);
      aggregateIds.add(key);
    }
    await this.driver.run(
      `INSERT INTO sync_commits
       (commit_id, ledger_id, origin_device_id, origin_device_name, created_at, parent_commit_ids, resolves_conflict_commit_ids,
        source, source_replica_key, sealed, state, content_hash, received_at, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, NULL)`,
      [
        commit.commitId, commit.ledgerId, commit.originDeviceId, commit.originDeviceName ?? null,
        commit.createdAt, JSON.stringify(commit.parentCommitIds), JSON.stringify(commit.resolvesConflictCommitIds ?? []),
        meta.source, meta.sourceReplicaKey ?? null,
        meta.state ?? (meta.source === 'local' ? 'applied' : 'pending'), meta.contentHash ?? null,
        meta.source === 'remote' ? nowIso() : null,
      ],
    );
    for (const revision of commit.revisions) {
      await this.driver.run(
        `INSERT INTO sync_revisions
         (revision_id, commit_id, aggregate_type, aggregate_id, parent_revision_ids, op, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          revision.revisionId, commit.commitId, revision.aggregateType, revision.aggregateId,
          JSON.stringify(revision.parentRevisionIds), revision.op,
          revision.payload == null ? null : JSON.stringify(revision.payload),
        ],
      );
    }
    return 'inserted';
  }

  async syncGraph(): Promise<SyncGraph> {
    const commits = new Map<string, StoredSyncCommit>();
    for (const commit of await this.listSyncCommits({ includeInvalid: true })) commits.set(commit.commitId, commit);
    const revisions = new Map<string, SyncRevisionV2>();
    for (const commit of commits.values()) for (const revision of commit.revisions) revisions.set(revision.revisionId, revision);
    const entityHeads = new Map<string, string[]>();
    for (const row of await this.driver.all<{ aggregate_type: string; aggregate_id: string; revision_id: string }>('SELECT * FROM sync_entity_heads ORDER BY revision_id')) {
      const key = aggregateKey(row.aggregate_type, row.aggregate_id);
      const list = entityHeads.get(key) ?? [];
      list.push(row.revision_id);
      entityHeads.set(key, list);
    }
    const ledgerHeads = (await this.driver.all<{ commit_id: string }>('SELECT commit_id FROM sync_ledger_heads ORDER BY commit_id')).map((row) => row.commit_id);
    const commitSeqs = new Map<string, number>();
    for (const row of await this.driver.all<{ commit_id: string; server_seq: number }>(
      'SELECT commit_id, MIN(server_seq) AS server_seq FROM sync_replica_acks GROUP BY commit_id',
    )) {
      if (Number.isSafeInteger(Number(row.server_seq))) commitSeqs.set(row.commit_id, Number(row.server_seq));
    }
    return { commits, revisions, entityHeads, ledgerHeads, commitSeqs };
  }

  async setSyncCommitState(commitId: string, state: StoredSyncCommit['state'], error?: string): Promise<void> {
    await this.driver.run('UPDATE sync_commits SET state = ?, error = ? WHERE commit_id = ?', [state, error ?? null, commitId]);
  }

  async setSyncEntityHeads(type: string, id: string, revisionIds: string[]): Promise<void> {
    await this.driver.run('DELETE FROM sync_entity_heads WHERE aggregate_type = ? AND aggregate_id = ?', [type, id]);
    for (const revisionId of [...new Set(revisionIds)].sort()) {
      await this.driver.run(
        'INSERT INTO sync_entity_heads (aggregate_type, aggregate_id, revision_id) VALUES (?, ?, ?)',
        [type, id, revisionId],
      );
    }
  }

  async setSyncLedgerHeads(commitIds: string[]): Promise<void> {
    await this.driver.run('DELETE FROM sync_ledger_heads');
    for (const commitId of [...new Set(commitIds)].sort()) await this.driver.run('INSERT INTO sync_ledger_heads (commit_id) VALUES (?)', [commitId]);
  }

  private syncCollection(type: string): Collection<BaseEntity> | null {
    const rows: Record<string, unknown> = {
      conversion_operation: this.conversionOperations,
      cost_basis_opening: this.costBasisOpenings,
      asset: this.assets, account: this.accounts, setting: this.settings,
      price_mark: this.priceMarks, dca_plan: this.dcaPlans, dca_execution: this.dcaExecutions,
      game: this.games, game_account: this.gameAccounts, game_season: this.gameSeasons,
      game_record: this.gameRecords, game_cashflow_link: this.gameCashflowLinks,
      fixed_asset: this.fixedAssets,
      fixed_asset_event: this.fixedAssetEvents, fixed_asset_category: this.fixedAssetCategories,
      fixed_asset_cashflow_link: this.fixedAssetCashflowLinks,
      fixed_asset_usage_metric: this.fixedAssetUsageMetrics, fixed_asset_usage_log: this.fixedAssetUsageLogs,
      fixed_asset_consumable: this.fixedAssetConsumables, fixed_asset_goal: this.fixedAssetGoals,
      attachment: this.attachments, category: this.categories, payee: this.payees,
      transaction_tag: this.transactionTags, transaction_location: this.transactionLocations,
      transaction_template: this.transactionTemplates, transaction_saved_view: this.transactionSavedViews,
      budget_category: this.budgetCategories, scheduled_transaction: this.scheduledTransactions,
      scheduled_execution: this.scheduledExecutions,
      calendar_entry: this.calendarEntries, calendar_occurrence_state: this.calendarOccurrenceStates,
      refund_allocation: this.refundAllocations,
    };
    return (rows[type] as Collection<BaseEntity> | undefined) ?? null;
  }

  async getSyncAggregate(type: string, id: string): Promise<Record<string, unknown> | null> {
    if (type === 'conversion_operation') return conversionOperationSnapshot(this.driver, id);
    if (type === 'conversion') return (await aggregateSnapshot(this.driver, 'conversion_chain', { id }))?.payload ?? null;
    if (type === 'transaction') return (await aggregateSnapshot(this.driver, 'transaction', { id }))?.payload ?? null;
    if (type === 'reconciliation') return (await aggregateSnapshot(this.driver, 'reconciliation_session', { id }))?.payload ?? null;
    const spec = EVENT_SPECS[type];
    if (!spec) return null;
    const row = await this.driver.get<Record<string, unknown>>(`SELECT * FROM ${spec.name} WHERE id = ?`, [id]);
    return row ? projectEntity(rowToEntity(spec, row) as unknown as Record<string, unknown>) : null;
  }

  async applySyncAggregate(type: string, id: string, payload: Record<string, unknown> | null, op: 'put' | 'delete'): Promise<void> {
    assertSyncAggregateIdentity(type, id, payload);
    // Local delete revisions may carry a final tombstone snapshot for audit and
    // conflict resolution. The operation is authoritative: trying to validate
    // that snapshot as a live aggregate fails after dependent rows were removed
    // (for example reconciliation items or refund allocations).
    if (op === 'delete') {
      if (type === 'conversion_operation') {
        const operation = await this.conversionOperations.get(id);
        if (operation) {
          for (const chainId of operation.chainIds) {
            const chain = await this.conversionChains.get(chainId);
            if (chain && !chain.isDeleted) await this.conversionChains.remove(chain.id, chain.version);
          }
          await this.conversionOperations.remove(id, operation.version);
        }
        return;
      }
      if (type === 'conversion') {
        const current = await this.conversionChains.get(id);
        if (current?.operationId) throw new Error('连续转换子记录不能独立删除');
        if (current) await this.conversionChains.remove(id, current.version);
        return;
      }
      if (type === 'transaction') {
        await this.withPrevalidatedAggregates([`transaction:${id}`], async (aggregateStore) => {
          for (const split of await aggregateStore.transactionSplits.list({ where: { transactionId: id } })) {
            await aggregateStore.transactionSplits.remove(split.id, split.version);
          }
          for (const allocation of await aggregateStore.refundAllocations.list({ where: { refundTransactionId: id } })) {
            await aggregateStore.refundAllocations.remove(allocation.id, allocation.version);
          }
          const current = await aggregateStore.transactions.get(id);
          if (current) await aggregateStore.transactions.remove(id, current.version);
        });
        return;
      }
      if (type === 'reconciliation') {
        await this.withPrevalidatedAggregates([`reconciliation:${id}`], async (aggregateStore) => {
          for (const item of await aggregateStore.reconciliationItems.list({ where: { reconciliationId: id } })) {
            await aggregateStore.reconciliationItems.remove(item.id, item.version);
          }
          const current = await aggregateStore.reconciliationSessions.get(id);
          if (current) await aggregateStore.reconciliationSessions.remove(id, current.version);
        });
        return;
      }
      const collection = this.syncCollection(type);
      if (!collection) throw new Error(`不支持的同步聚合类型 ${type}`);
      const current = await collection.get(id);
      if (current) await collection.remove(id, current.version);
      return;
    }
    if (!payload) throw new Error(`同步聚合 ${type}:${id} 缺少快照`);
    if (type === 'conversion_operation') {
      const incoming = asRecord(payload['operation'])!;
      const current = await this.conversionOperations.get(id);
      const children = payload['conversions'] as Record<string, unknown>[];
      const ids = incoming['chainIds'] as string[];
      for (const oldId of current?.chainIds ?? []) if (!ids.includes(oldId)) {
        const old = await this.conversionChains.get(oldId);
        if (old && !old.isDeleted) await this.conversionChains.remove(oldId, old.version);
      }
      for (const child of children) {
        const chain = asRecord(child['chain'])!;
        const before = await this.conversionChains.get(String(chain['id']));
        if (before && before.operationId !== id) throw new Error('连续转换不能覆盖独立转换或其他操作的子记录');
        await this.saveChainWithSteps({ ...chain, version: before?.version ?? 0, createdAt: before?.createdAt ?? chain['createdAt'] ?? '', updatedAt: before?.updatedAt ?? '', isDeleted: chain['isDeleted'] === true } as unknown as ConversionChain,
          child['steps'] as ConversionStep[]);
      }
      await this.conversionOperations.put({ ...incoming, id, version: current?.version ?? 0, createdAt: current?.createdAt ?? String(incoming['createdAt'] ?? ''), updatedAt: current?.updatedAt ?? '', isDeleted: incoming['isDeleted'] === true } as unknown as import('@zichan/core').ConversionOperation);
      return;
    }
    if (type === 'conversion') {
      const incomingChain = asRecord(payload['chain']);
      const incomingSteps = Array.isArray(payload['steps']) ? payload['steps'].map(asRecord).filter((row): row is Record<string, unknown> => !!row) : [];
      if (!incomingChain) throw new Error('资产转换同步快照缺少 chain');
      const current = await this.conversionChains.get(id);
      if (current?.operationId || incomingChain['operationId']) throw new Error('连续转换子记录不能独立同步');
      const chain = {
        ...(current ?? {}), ...incomingChain, id,
        createdAt: current?.createdAt || String(incomingChain['createdAt'] ?? ''),
        updatedAt: current?.updatedAt ?? '', version: current?.version ?? 0,
        isDeleted: incomingChain['isDeleted'] === true,
      } as ConversionChain;
      const steps = incomingSteps.map((step) => ({ ...step, chainId: id })) as unknown as ConversionStep[];
      await this.saveChainWithSteps(chain, steps);
      return;
    }
    if (type === 'transaction') {
      const incomingTransaction = asRecord(payload['transaction']);
      const incomingSplits = Array.isArray(payload['splits']) ? payload['splits'].map(asRecord).filter((row): row is Record<string, unknown> => !!row) : [];
      const incomingAllocations = Array.isArray(payload['refundAllocations'])
        ? payload['refundAllocations'].map(asRecord).filter((row): row is Record<string, unknown> => !!row)
        : [];
      if (!incomingTransaction) throw new Error('日常流水同步快照缺少 transaction');
      const current = await this.transactions.get(id);
      const transaction = {
        ...(current ?? {}), ...incomingTransaction, id,
        balanceTiming: incomingTransaction['balanceTiming'], balanceTimingAccountId: incomingTransaction['balanceTimingAccountId'],
        createdAt: current?.createdAt || String(incomingTransaction['createdAt'] ?? ''),
        updatedAt: current?.updatedAt ?? '', version: current?.version ?? 0,
        isDeleted: incomingTransaction['isDeleted'] === true,
      } as import('@zichan/core').Transaction;
      const splits = incomingSplits.map((split) => ({
        ...split,
        id: String(split['id']),
        transactionId: id,
        isDeleted: split['isDeleted'] === true,
      })) as unknown as import('@zichan/core').TransactionSplit[];
      const allocations = incomingAllocations.map((allocation) => ({
        ...allocation,
        id: String(allocation['id']),
        refundTransactionId: id,
        isDeleted: allocation['isDeleted'] === true,
      })) as unknown as import('@zichan/core').RefundAllocation[];
      await ensureSystemCategoryRow(this.driver, transaction.category);
      for (const split of splits) await ensureSystemCategoryRow(this.driver, split.category);
      for (const allocation of allocations) await ensureSystemCategoryRow(this.driver, allocation.categoryId);
      await this.assertTransactionAggregate({
        transaction: normalizeDomainEntity('transaction', transaction),
        splits,
        refundAllocations: allocations,
      });
      await this.withPrevalidatedAggregates([`transaction:${id}`], async (aggregateStore) => {
        await aggregateStore.transactions.put(transaction);
        const currentSplits = await aggregateStore.transactionSplits.list({ where: { transactionId: id }, includeDeleted: true });
        const incomingIds = new Set(incomingSplits.map((split) => String(split['id'])));
        for (const split of incomingSplits) {
          const splitId = String(split['id']);
          const before = currentSplits.find((row) => row.id === splitId);
          await aggregateStore.transactionSplits.put({
            ...(before ?? {}), ...split, id: splitId, transactionId: id,
            createdAt: before?.createdAt || String(split['createdAt'] ?? ''),
            updatedAt: before?.updatedAt ?? '', version: before?.version ?? 0,
            isDeleted: split['isDeleted'] === true,
          } as import('@zichan/core').TransactionSplit);
        }
        for (const split of currentSplits) {
          if (!split.isDeleted && !incomingIds.has(split.id)) await aggregateStore.transactionSplits.remove(split.id, split.version);
        }
        const currentAllocations = await aggregateStore.refundAllocations.list({ where: { refundTransactionId: id }, includeDeleted: true });
        const incomingAllocationIds = new Set(incomingAllocations.map((allocation) => String(allocation['id'])));
        for (const allocation of incomingAllocations) {
          const allocationId = String(allocation['id']);
          const before = currentAllocations.find((row) => row.id === allocationId);
          await aggregateStore.refundAllocations.put({
            ...(before ?? {}), ...allocation, id: allocationId, refundTransactionId: id,
            createdAt: before?.createdAt || String(allocation['createdAt'] ?? ''),
            updatedAt: before?.updatedAt ?? '', version: before?.version ?? 0,
            isDeleted: allocation['isDeleted'] === true,
          } as import('@zichan/core').RefundAllocation);
        }
        for (const allocation of currentAllocations) {
          if (!allocation.isDeleted && !incomingAllocationIds.has(allocation.id)) {
            await aggregateStore.refundAllocations.remove(allocation.id, allocation.version);
          }
        }
      });
      return;
    }
    if (type === 'reconciliation') {
      const incomingSession = asRecord(payload['session']);
      const incomingItems = Array.isArray(payload['items'])
        ? payload['items'].map(asRecord).filter((row): row is Record<string, unknown> => !!row)
        : [];
      if (!incomingSession) throw new Error('对账同步快照缺少 session');
      const current = await this.reconciliationSessions.get(id);
      const session = {
        ...(current ?? {}), ...incomingSession, id,
        createdAt: current?.createdAt || String(incomingSession['createdAt'] ?? ''),
        updatedAt: current?.updatedAt ?? '', version: current?.version ?? 0,
        isDeleted: incomingSession['isDeleted'] === true,
      } as import('@zichan/core').ReconciliationSession;
      const items = incomingItems.map((item) => ({
        ...item,
        id: String(item['id']),
        reconciliationId: id,
        isDeleted: item['isDeleted'] === true,
      })) as unknown as import('@zichan/core').ReconciliationItem[];
      await this.assertReconciliationAggregate(session, items);
      await this.withPrevalidatedAggregates([`reconciliation:${id}`], async (aggregateStore) => {
        await aggregateStore.reconciliationSessions.put(session);
        const currentItems = await aggregateStore.reconciliationItems.list({ where: { reconciliationId: id }, includeDeleted: true });
        const incomingIds = new Set(incomingItems.map((item) => String(item['id'])));
        for (const item of incomingItems) {
          const itemId = String(item['id']);
          const before = currentItems.find((row) => row.id === itemId);
          await aggregateStore.reconciliationItems.put({
            ...(before ?? {}), ...item, id: itemId, reconciliationId: id,
            createdAt: before?.createdAt || String(item['createdAt'] ?? ''),
            updatedAt: before?.updatedAt ?? '', version: before?.version ?? 0,
            isDeleted: item['isDeleted'] === true,
          } as import('@zichan/core').ReconciliationItem);
        }
        for (const item of currentItems) {
          if (!item.isDeleted && !incomingIds.has(item.id)) await aggregateStore.reconciliationItems.remove(item.id, item.version);
        }
      });
      return;
    }
    const collection = this.syncCollection(type);
    if (!collection) throw new Error(`不支持的同步聚合类型 ${type}`);
    const current = await collection.get(id);
    if (type === 'account' && current && payload['balanceStartAt'] !== (current as import('@zichan/core').Account).balanceStartAt && payload['balanceCheckpoints']) {
      const preview = await previewEarlierBalance(this, { accountId: id, openingBalance: String(payload['openingBalance']), balanceStartAt: String(payload['balanceStartAt']), balanceStartDate: String(payload['balanceStartDate']) });
      if (!D(preview.difference).isZero()) throw new Error('同步的余额起点与本地记录不一致');
      await this.withValidatedRestore(['account:' + id], [], async (restore) => { await restore.accounts.put({ ...payload, id, createdAt: current.createdAt, updatedAt: current.updatedAt, version: current.version, isDeleted: false } as unknown as import('@zichan/core').Account); });
      return;
    }
    if (type === 'account' && current && payload['isDeleted'] !== true && !payload['balanceCheckpoints']) {
      const currentAccount = current as import('@zichan/core').Account;
      const openingChanged = (['openingBalance', 'balanceStartAt', 'balanceStartDate'] as const)
        .some((key) => payload[key] !== currentAccount[key]);
      const openingAssetOnlyChanged = !openingChanged
        && Boolean(currentAccount.openingAssetId && payload['openingAssetId'] && payload['openingAssetId'] !== currentAccount.openingAssetId);
      if (openingAssetOnlyChanged && payload['kind'] === currentAccount.kind && payload['purpose'] === currentAccount.purpose && !(await accountHasFinancialRecords(this, id))) {
        await this.withValidatedRestore(['account:' + id], [], async (restore) => {
          await restore.accounts.put({ ...payload, id, createdAt: current.createdAt, updatedAt: current.updatedAt, version: current.version, isDeleted: false } as unknown as import('@zichan/core').Account);
        });
        return;
      }
      if (openingChanged && currentAccount.balanceStartAt && currentAccount.openingAssetId && payload['openingAssetId'] === currentAccount.openingAssetId && payload['kind'] === currentAccount.kind && payload['purpose'] === currentAccount.purpose) {
        if ((await this.reconciliationSessions.list({ where: { accountId: id } })).length) throw new Error('同步的重设余额起点与本地对账记录冲突');
        await this.withValidatedRestore(['account:' + id], [], async (restore) => {
          await restore.accounts.put({ ...payload, id, createdAt: current.createdAt, updatedAt: current.updatedAt, version: current.version, isDeleted: false } as unknown as import('@zichan/core').Account);
        });
        return;
      }
    }
    if (type === 'account' && current && payload['isDeleted'] !== true) {
      const currentAccount = current as import('@zichan/core').Account;
      const nextKind = payload['kind'];
      const nextPurpose = payload['purpose'];
      const kindMigrated = currentAccount.kind === 'wallet' && nextKind === 'other';
      const purposeMigrated = nextPurpose === 'funds' && currentAccount.purpose !== 'funds';
      const allowedKind = nextKind === currentAccount.kind || kindMigrated;
      const allowedPurpose = nextPurpose === currentAccount.purpose || purposeMigrated;
      const openingUnchanged = (['openingBalance', 'openingAssetId', 'balanceStartAt', 'balanceStartDate'] as const)
        .every((key) => payload[key] === currentAccount[key]);
      if (isDefaultAccount(currentAccount) && (kindMigrated || purposeMigrated) && allowedKind && allowedPurpose && openingUnchanged) {
        await this.withValidatedRestore(['account:' + id], [], async (restore) => {
          await restore.accounts.put({
            ...currentAccount, ...payload, id,
            createdAt: current.createdAt, updatedAt: current.updatedAt, version: current.version, isDeleted: false,
          } as unknown as import('@zichan/core').Account);
        });
        return;
      }
    }
    const incoming = type === 'setting' ? projectEntity(payload) : payload;
    await collection.put({
      ...(current ?? {}), ...incoming, id,
      createdAt: current?.createdAt || String(payload['createdAt'] ?? ''),
      updatedAt: current?.updatedAt ?? '', version: current?.version ?? 0,
      isDeleted: payload['isDeleted'] === true,
    });
  }

  async saveReplicaState(identity: SyncReplicaIdentity, cursor: number, headSeq: number): Promise<SyncReplicaState> {
    const key = replicaKey(identity);
    await this.driver.run(
      `INSERT OR REPLACE INTO sync_replica_state
       (replica_key, server_id, replica_id, stream_epoch, ledger_id, cursor, head_seq, updated_at, retired_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      [key, identity.serverId, identity.replicaId, identity.streamEpoch, identity.ledgerId, cursor, headSeq, nowIso()],
    );
    return { ...identity, replicaKey: key, cursor, headSeq, updatedAt: nowIso() };
  }

  async getReplicaState(identity: SyncReplicaIdentity): Promise<SyncReplicaState> {
    const key = replicaKey(identity);
    const row = await this.driver.get<Record<string, unknown>>('SELECT * FROM sync_replica_state WHERE replica_key = ?', [key]);
    if (!row) return { ...identity, replicaKey: key, cursor: 0, headSeq: 0 };
    return {
      ...identity, replicaKey: key,
      cursor: Number(row['cursor'] ?? 0), headSeq: Number(row['head_seq'] ?? 0),
      updatedAt: row['updated_at'] == null ? undefined : String(row['updated_at']),
      retiredAt: row['retired_at'] == null ? undefined : String(row['retired_at']),
    };
  }

  async retireReplica(identity: SyncReplicaIdentity): Promise<boolean> {
    const result = await this.driver.run(
      `UPDATE sync_replica_state SET retired_at = ?, updated_at = ?
       WHERE replica_key = ? AND retired_at IS NULL`,
      [nowIso(), nowIso(), replicaKey(identity)],
    );
    return result.changes > 0;
  }

  async markCommitsAcknowledged(key: string, rows: { commitId: string; seq: number; contentHash: string }[]): Promise<void> {
    for (const row of rows) {
      await this.driver.run(
        `INSERT OR REPLACE INTO sync_replica_acks
         (replica_key, commit_id, server_seq, content_hash, updated_at) VALUES (?, ?, ?, ?, ?)`,
        [key, row.commitId, row.seq, row.contentHash, nowIso()],
      );
    }
  }

  async recordSyncConflict(input: {
    commit: StoredSyncCommit;
    localCommitIds: string[];
    changedPaths: string[];
    branches: SyncConflictBranchRow[];
  }): Promise<string> {
    const open = await this.listConflicts();
    const touched = new Set(input.branches.map((branch) => aggregateKey(branch.aggregateType, branch.aggregateId)));
    const existing = open.find((group) =>
      group.branches.some((branch) => touched.has(aggregateKey(branch.aggregateType, branch.aggregateId)))
      || group.remoteCommitIds.some((commitId) => input.commit.parentCommitIds.includes(commitId)),
    );
    const id = existing?.id ?? newId();
    const localCommitIds = [...new Set([...(existing?.localCommitIds ?? []), ...input.localCommitIds])];
    const remoteCommitIds = [...new Set([...(existing?.remoteCommitIds ?? []), input.commit.commitId])];
    const changedPaths = [...new Set([...(existing?.changedPaths ?? []), ...input.changedPaths])].sort();
    await this.driver.run(
      `INSERT OR REPLACE INTO sync_conflict_groups
       (id, ledger_id, at, status, local_commit_ids, remote_commit_ids, changed_paths, resolved_at)
       VALUES (?, ?, ?, 'open', ?, ?, ?, NULL)`,
      [id, input.commit.ledgerId, existing?.at ?? nowIso(), JSON.stringify(localCommitIds), JSON.stringify(remoteCommitIds), JSON.stringify(changedPaths)],
    );
    for (const branch of input.branches) {
      await this.driver.run(
        `INSERT OR REPLACE INTO sync_conflict_branches
         (group_id, revision_id, commit_id, aggregate_type, aggregate_id, role, origin_device_id,
          source_replica_key, parent_revision_ids, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id, branch.revisionId, branch.commitId, branch.aggregateType, branch.aggregateId,
          branch.role, branch.originDeviceId, branch.sourceReplicaKey ?? null,
          JSON.stringify(branch.parentRevisionIds), branch.payload == null ? null : JSON.stringify(branch.payload),
        ],
      );
    }
    return id;
  }

  async listConflicts(): Promise<SyncConflictGroupRow[]> {
    const rows = await this.driver.all<Record<string, unknown>>("SELECT * FROM sync_conflict_groups WHERE status = 'open' ORDER BY at DESC");
    const groups: SyncConflictGroupRow[] = [];
    for (const row of rows) {
      const id = String(row['id']);
      const branchRows = await this.driver.all<Record<string, unknown>>('SELECT * FROM sync_conflict_branches WHERE group_id = ? ORDER BY role, commit_id', [id]);
      groups.push({
        id, ledgerId: String(row['ledger_id']), at: String(row['at']), status: 'open',
        localCommitIds: jsonArray(row['local_commit_ids']), remoteCommitIds: jsonArray(row['remote_commit_ids']),
        changedPaths: jsonArray(row['changed_paths']),
        resolvedAt: row['resolved_at'] == null ? undefined : String(row['resolved_at']),
        branches: branchRows.map((branch): SyncConflictBranchRow => ({
          groupId: id, revisionId: String(branch['revision_id']), commitId: String(branch['commit_id']),
          aggregateType: String(branch['aggregate_type']), aggregateId: String(branch['aggregate_id']),
          role: branch['role'] === 'local' ? 'local' : 'remote', originDeviceId: String(branch['origin_device_id']),
          sourceReplicaKey: branch['source_replica_key'] == null ? undefined : String(branch['source_replica_key']),
          parentRevisionIds: jsonArray(branch['parent_revision_ids']),
          payload: branch['payload'] == null ? null : JSON.parse(String(branch['payload'])) as Record<string, unknown>,
        })),
      });
    }
    return groups;
  }

  async finishConflictGroup(input: {
    groupId: string;
    action: SyncConflictResolution['action'];
    resolvedCommitId?: string;
    detail?: unknown;
    note?: string;
    resolverDeviceId?: string;
  }): Promise<void> {
    const at = nowIso();
    await this.driver.run('UPDATE sync_conflict_groups SET status = ?, resolved_at = ? WHERE id = ?', ['resolved', at, input.groupId]);
    await this.driver.run(
      `INSERT INTO sync_conflict_resolutions
       (id, group_id, resolved_at, resolver_device_id, action, resolved_commit_id, detail_json, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId(), input.groupId, at, input.resolverDeviceId ?? this.ctx.deviceId ?? null, input.action, input.resolvedCommitId ?? null, input.detail == null ? null : JSON.stringify(input.detail), input.note ?? null],
    );
  }

  async listConflictResolutions(query: number | { limit?: number; since?: string; until?: string } = 200): Promise<SyncConflictResolution[]> {
    const options = typeof query === 'number' ? { limit: query } : query;
    const clauses: string[] = [];
    const params: SqlParam[] = [];
    if (options.since) { clauses.push('resolved_at >= ?'); params.push(options.since); }
    if (options.until) { clauses.push('resolved_at < ?'); params.push(options.until); }
    let sql = 'SELECT * FROM sync_conflict_resolutions';
    if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
    sql += ' ORDER BY resolved_at DESC';
    if (options.limit) { sql += ' LIMIT ?'; params.push(options.limit); }
    const rows = await this.driver.all<Record<string, unknown>>(sql, params);
    return rows.map((r) => ({
      id: String(r['id']),
      groupId: String(r['group_id']),
      resolvedAt: String(r['resolved_at']),
      resolverDeviceId: r['resolver_device_id'] == null ? undefined : String(r['resolver_device_id']),
      action: String(r['action']) as SyncConflictResolution['action'],
      resolvedCommitId: r['resolved_commit_id'] == null ? undefined : String(r['resolved_commit_id']),
      detailJson: r['detail_json'] == null ? undefined : String(r['detail_json']),
      note: r['note'] == null ? undefined : String(r['note']),
    }));
  }

  async migrate(): Promise<void> {
    await runMigrations(this.driver, this.log);
    const interrupted = await this.driver.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_commits WHERE source = 'local' AND sealed = 0");
    const count = Number(interrupted?.n ?? 0);
    if (count > 0) {
      await this.driver.run("UPDATE sync_commits SET sealed = 1 WHERE source = 'local' AND sealed = 0");
      this.log.warn('recovered interrupted local sync commits', { count });
    }
  }

  async close(): Promise<void> {
    await this.driver.close();
  }
}

/** Build a store over a given driver and verify the current schema baseline. */
export async function createLedgerStore(
  driver: SqlDriver,
  opts: StoreOptions = {},
): Promise<SqlLedgerStore> {
  const store = new SqlLedgerStore(driver, opts);
  await store.migrate();
  return store;
}


