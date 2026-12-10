import {
  newId,
  syncPayload,
  type ConversionChain,
  type ConversionStep,
  type OperationType,
  type SyncRevisionV2,
} from '@zichan/core';
import type { SqlDriver, SqlParam } from '../driver.js';
import type { StoredSyncCommit } from '../sync-types.js';
import { TABLES, rowToEntity, type TableSpec } from '../tables.js';

export function stableJson(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export interface SyncCaptureCtx {
  driver: SqlDriver;
  deviceId?: string;
  audit?: { batchId?: string; suppressSync?: boolean };
}

const nowIso = (): string => new Date().toISOString();

// ─────────────────────── conversion step mapping ───────────────────────

export const STEP_COLS = [
  'id', 'chain_id', 'step_order', 'from_asset_id', 'from_amount', 'to_asset_id', 'to_amount',
  'source_amount_mode', 'target_amount_mode', 'fees_json', 'reference_rate', 'platform',
  'account_from_id', 'account_to_id', 'note',
] as const;

export function stepToParams(s: ConversionStep): SqlParam[] {
  return [
    s.id, s.chainId, s.order, s.fromAssetId, s.fromAmount, s.toAssetId, s.toAmount,
    s.sourceAmountMode ?? 'trade_principal', s.targetAmountMode ?? 'trade_gross',
    JSON.stringify(s.fees ?? []), s.referenceRate ?? null,
    s.platform ?? null, s.accountFromId ?? null, s.accountToId ?? null, s.note ?? null,
  ];
}

export function rowToStep(r: Record<string, unknown>): ConversionStep {
  const str = (v: unknown): string | undefined => (v == null ? undefined : String(v));
  const step: ConversionStep = {
    id: String(r['id']),
    chainId: String(r['chain_id']),
    order: Number(r['step_order']),
    fromAssetId: String(r['from_asset_id']),
    fromAmount: String(r['from_amount']),
    toAssetId: String(r['to_asset_id']),
    toAmount: String(r['to_amount']),
  };
  const sourceMode = str(r['source_amount_mode']);
  if (sourceMode === 'account_debit' || sourceMode === 'trade_principal') step.sourceAmountMode = sourceMode;
  const targetMode = str(r['target_amount_mode']);
  if (targetMode === 'account_credit' || targetMode === 'trade_gross') step.targetAmountMode = targetMode;
  const feesJson = str(r['fees_json']);
  if (feesJson) {
    try {
      const fees = JSON.parse(feesJson) as unknown;
      if (Array.isArray(fees)) step.fees = fees as ConversionStep['fees'];
    } catch {
      step.fees = [];
    }
  }
  const rate = str(r['reference_rate']); if (rate !== undefined) step.referenceRate = rate;
  const plat = str(r['platform']); if (plat !== undefined) step.platform = plat;
  const af = str(r['account_from_id']); if (af !== undefined) step.accountFromId = af;
  const at = str(r['account_to_id']); if (at !== undefined) step.accountToId = at;
  const note = str(r['note']); if (note !== undefined) step.note = note;
  return step;
}

/** aggregate type -> table spec, used when applying a synced aggregate revision. */
export const EVENT_SPECS: Record<string, TableSpec> = {
  conversion_operation: TABLES.conversionOperations,
  cost_basis_opening: TABLES.costBasisOpenings,
  asset: TABLES.assets, account: TABLES.accounts, setting: TABLES.settings,
  conversion_chain: TABLES.conversionChains, lot: TABLES.lots, lot_consumption: TABLES.lotConsumptions,
  price_mark: TABLES.priceMarks, dca_plan: TABLES.dcaPlans, dca_execution: TABLES.dcaExecutions,
  game: TABLES.games, game_account: TABLES.gameAccounts, game_season: TABLES.gameSeasons,
  game_record: TABLES.gameRecords, game_cashflow_link: TABLES.gameCashflowLinks,
  fixed_asset: TABLES.fixedAssets, fixed_asset_event: TABLES.fixedAssetEvents,
  fixed_asset_cashflow_link: TABLES.fixedAssetCashflowLinks,
  fixed_asset_category: TABLES.fixedAssetCategories,
  fixed_asset_usage_metric: TABLES.fixedAssetUsageMetrics,
  fixed_asset_usage_log: TABLES.fixedAssetUsageLogs,
  fixed_asset_consumable: TABLES.fixedAssetConsumables,
  fixed_asset_goal: TABLES.fixedAssetGoals,
  attachment: TABLES.attachments, category: TABLES.categories, payee: TABLES.payees,
  transaction_tag: TABLES.transactionTags, transaction_location: TABLES.transactionLocations,
  transaction_template: TABLES.transactionTemplates, transaction_saved_view: TABLES.transactionSavedViews,
  transaction: TABLES.transactions, transaction_split: TABLES.transactionSplits,
  refund_allocation: TABLES.refundAllocations,
  budget_category: TABLES.budgetCategories, scheduled_transaction: TABLES.scheduledTransactions,
  scheduled_execution: TABLES.scheduledExecutions,
  calendar_entry: TABLES.calendarEntries, calendar_occurrence_state: TABLES.calendarOccurrenceStates,
};

export const SYNC_DERIVED_TYPES = new Set(['lot', 'lot_consumption']);
export const ENTITY_TYPE_BY_TABLE = new Map<string, string>(
  Object.entries(EVENT_SPECS).map(([entityType, spec]) => [spec.name, entityType]),
);
ENTITY_TYPE_BY_TABLE.set(TABLES.reconciliationSessions.name, 'reconciliation_session');
ENTITY_TYPE_BY_TABLE.set(TABLES.reconciliationItems.name, 'reconciliation_item');
const CONVERSION_CACHE_FIELDS = new Set([
  'finalAssetId', 'finalAmount', 'totalBaseCost', 'totalBaseProceeds',
  'totalFeesInBase', 'realizedGainLoss',
]);

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function assertSyncAggregateIdentity(
  type: string,
  id: string,
  payload: Record<string, unknown> | null,
): void {
  if (!payload) return;
  if (type === 'conversion_operation') {
    const operation = asRecord(payload['operation']);
    const conversions = payload['conversions'];
    if (!operation || operation['id'] !== id || !Array.isArray(operation['chainIds']) || !Array.isArray(conversions)
      || operation['chainIds'].length !== conversions.length || new Set(operation['chainIds']).size !== conversions.length) throw new Error('连续转换同步聚合不完整');
    conversions.forEach((value, index) => {
      const child = asRecord(value);
      const chain = asRecord(child?.['chain']);
      if (!child || !chain || chain['id'] !== (operation['chainIds'] as unknown[])[index] || chain['operationId'] !== id || chain['operationOrder'] !== index) throw new Error('连续转换步骤归属或顺序不一致');
      if ((chain['recordState'] ?? 'active') !== (operation['recordState'] ?? 'active')) throw new Error('连续转换子记录作废状态不一致');
      assertSyncAggregateIdentity('conversion', String(chain['id']), child);
    });
    return;
  }
  const assertOwner = (value: unknown, idField: string, label: string) => {
    const row = asRecord(value);
    if (!row || row[idField] !== id) throw new Error(`${label}与同步聚合 ${type}:${id} 不一致`);
  };
  const assertChildren = (value: unknown, ownerField: string, label: string) => {
    if (!Array.isArray(value)) throw new Error(`${label} 同步快照必须是数组`);
    for (const child of value) assertOwner(child, ownerField, label);
  };
  if (type === 'conversion') {
    if (payload['chain'] === undefined) return;
    assertOwner(payload['chain'], 'id', '资产转换');
    assertChildren(payload['steps'], 'chainId', '资产转换步骤');
    return;
  }
  if (type === 'transaction') {
    if (payload['transaction'] === undefined) return;
    assertOwner(payload['transaction'], 'id', '日常流水');
    assertChildren(payload['splits'], 'transactionId', '流水拆分');
    assertChildren(payload['refundAllocations'], 'refundTransactionId', '退款分配');
    return;
  }
  if (type === 'reconciliation') {
    if (payload['session'] === undefined) return;
    assertOwner(payload['session'], 'id', '对账批次');
    assertChildren(payload['items'], 'reconciliationId', '对账项目');
    return;
  }
  assertOwner(payload, 'id', '实体');
}

const SHARED_SAFETY_FIELDS = [
  'lastCheckAt', 'lastCheckCount', 'lastRehearsalAt', 'lastRehearsalOk', 'lastRehearsalLabel',
] as const;

export function sharedSafetyStateJson(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const state = parsed as Record<string, unknown>;
    const shared: Record<string, unknown> = {};
    for (const field of SHARED_SAFETY_FIELDS) {
      if (state[field] !== undefined) shared[field] = state[field];
    }
    return JSON.stringify(shared);
  } catch {
    return undefined;
  }
}

export function canonicalSyncServersJson(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; servers?: unknown };
    if (parsed?.version !== 1 || !Array.isArray(parsed.servers)) return raw;
    const servers = parsed.servers
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item))
      .map((item) => {
        const serverId = typeof item['serverId'] === 'string' ? item['serverId'].trim() : '';
        const id = serverId || (typeof item['id'] === 'string' ? item['id'].trim() : '');
        const sharedUrls = Array.isArray(item['sharedUrls'])
          ? [...new Set(item['sharedUrls'].filter((u): u is string => typeof u === 'string' && Boolean(u.trim())))].sort()
          : [];
        const nodePublicKey = typeof item['nodePublicKey'] === 'string' ? item['nodePublicKey'].trim() : '';
        return {
          id,
          alias: typeof item['alias'] === 'string' ? item['alias'].trim() : '',
          serverId,
          serverPublicKey: typeof item['serverPublicKey'] === 'string' ? item['serverPublicKey'].trim() : '',
          ...(nodePublicKey ? { nodePublicKey } : {}),
          sharedUrls,
        };
      })
      .sort((left, right) => left.id.localeCompare(right.id));
    return JSON.stringify({ version: 1, servers });
  } catch {
    return raw;
  }
}

export function projectEntity(value: Record<string, unknown>): Record<string, unknown> {
  const projected = syncPayload(value);
  if ('dataSafetyStateJson' in projected) {
    const shared = sharedSafetyStateJson(projected['dataSafetyStateJson']);
    if (shared === undefined) delete projected['dataSafetyStateJson'];
    else projected['dataSafetyStateJson'] = shared;
  }
  if ('syncServersJson' in projected) {
    const canonical = canonicalSyncServersJson(projected['syncServersJson']);
    if (canonical === undefined) delete projected['syncServersJson'];
    else projected['syncServersJson'] = canonical;
  }
  return projected;
}

export function projectConversionChain(value: Record<string, unknown>): Record<string, unknown> {
  const projected = projectEntity(value);
  for (const field of CONVERSION_CACHE_FIELDS) delete projected[field];
  return projected;
}

export async function conversionOperationSnapshot(driver: SqlDriver, id: string): Promise<Record<string, unknown> | null> {
  const stored = await driver.get<Record<string, unknown>>('SELECT * FROM conversion_operations WHERE id = ?', [id]);
  if (!stored) return null;
  const operation = rowToEntity<import('@zichan/core').ConversionOperation>(TABLES.conversionOperations, stored);
  const conversions: Record<string, unknown>[] = [];
  for (const chainId of operation.chainIds) {
    const chainRow = await driver.get<Record<string, unknown>>('SELECT * FROM conversion_chains WHERE id = ?', [chainId]);
    if (!chainRow) return null;
    const chain = rowToEntity<ConversionChain>(TABLES.conversionChains, chainRow);
    const steps = await driver.all<Record<string, unknown>>('SELECT * FROM conversion_steps WHERE chain_id = ? ORDER BY step_order', [chainId]);
    conversions.push({ chain: projectConversionChain(chain as unknown as Record<string, unknown>), steps: steps.map((row) => syncPayload(rowToStep(row) as unknown as Record<string, unknown>)) });
  }
  return { operation: projectEntity(operation as unknown as Record<string, unknown>), conversions };
}

export async function aggregateSnapshot(
  driver: SqlDriver,
  entityType: string,
  payload: unknown,
): Promise<{ aggregateType: string; aggregateId: string; op: 'put' | 'delete'; payload: Record<string, unknown> | null } | null> {
  if (SYNC_DERIVED_TYPES.has(entityType)) return null;
  const row = asRecord(payload);
  if (entityType === 'conversion_operation') {
    const id = String(row?.['id'] ?? '');
    const payload = await conversionOperationSnapshot(driver, id);
    return payload ? { aggregateType: 'conversion_operation', aggregateId: id, op: row?.['isDeleted'] === true ? 'delete' : 'put', payload } : null;
  }

  if (entityType === 'conversion_chain' || entityType === 'conversion_chain_steps') {
    const chainId = entityType === 'conversion_chain' ? String(row?.['id'] ?? '') : String(row?.['chainId'] ?? row?.['id'] ?? '');
    if (!chainId) return null;
    const chainRow = await driver.get<Record<string, unknown>>('SELECT * FROM conversion_chains WHERE id = ?', [chainId]);
    if (!chainRow) return null;
    const chain = rowToEntity<ConversionChain>(TABLES.conversionChains, chainRow) as unknown as Record<string, unknown>;
    if (chain['operationId']) {
      const operationId = String(chain['operationId']);
      const payload = await conversionOperationSnapshot(driver, operationId);
      return payload ? { aggregateType: 'conversion_operation', aggregateId: operationId, op: 'put', payload } : null;
    }
    const stepRows = await driver.all<Record<string, unknown>>('SELECT * FROM conversion_steps WHERE chain_id = ? ORDER BY step_order', [chainId]);
    const aggregate = {
      chain: projectConversionChain(chain),
      steps: stepRows.map((step) => syncPayload(rowToStep(step) as unknown as Record<string, unknown>)),
    };
    return { aggregateType: 'conversion', aggregateId: chainId, op: chain['isDeleted'] === true ? 'delete' : 'put', payload: aggregate };
  }

  if (entityType === 'transaction' || entityType === 'transaction_split' || entityType === 'refund_allocation') {
    const transactionId = entityType === 'transaction'
      ? String(row?.['id'] ?? '')
      : entityType === 'refund_allocation'
        ? String(row?.['refundTransactionId'] ?? '')
        : String(row?.['transactionId'] ?? '');
    if (!transactionId) return null;
    const transactionRow = await driver.get<Record<string, unknown>>('SELECT * FROM transactions WHERE id = ?', [transactionId]);
    if (!transactionRow) return null;
    const transaction = rowToEntity(TABLES.transactions, transactionRow) as unknown as Record<string, unknown>;
    const splitRows = await driver.all<Record<string, unknown>>(
      'SELECT * FROM transaction_splits WHERE transaction_id = ? AND is_deleted = 0 ORDER BY rowid',
      [transactionId],
    );
    const allocationRows = await driver.all<Record<string, unknown>>(
      'SELECT * FROM refund_allocations WHERE refund_transaction_id = ? AND is_deleted = 0 ORDER BY rowid',
      [transactionId],
    );
    const aggregate = {
      transaction: projectEntity(transaction),
      splits: splitRows.map((split) => projectEntity(rowToEntity(TABLES.transactionSplits, split) as unknown as Record<string, unknown>)),
      refundAllocations: allocationRows.map((allocation) => projectEntity(rowToEntity(TABLES.refundAllocations, allocation) as unknown as Record<string, unknown>)),
    };
    return { aggregateType: 'transaction', aggregateId: transactionId, op: transaction['isDeleted'] === true ? 'delete' : 'put', payload: aggregate };
  }

  if (entityType === 'reconciliation_session' || entityType === 'reconciliation_item') {
    const reconciliationId = entityType === 'reconciliation_session'
      ? String(row?.['id'] ?? '')
      : String(row?.['reconciliationId'] ?? '');
    if (!reconciliationId) return null;
    const sessionRow = await driver.get<Record<string, unknown>>('SELECT * FROM reconciliation_sessions WHERE id = ?', [reconciliationId]);
    if (!sessionRow) return null;
    const session = rowToEntity(TABLES.reconciliationSessions, sessionRow) as unknown as Record<string, unknown>;
    const itemRows = await driver.all<Record<string, unknown>>(
      'SELECT * FROM reconciliation_items WHERE reconciliation_id = ? AND is_deleted = 0 ORDER BY selected_at, id',
      [reconciliationId],
    );
    const aggregate = {
      session: projectEntity(session),
      items: itemRows.map((item) => projectEntity(rowToEntity(TABLES.reconciliationItems, item) as unknown as Record<string, unknown>)),
    };
    return {
      aggregateType: 'reconciliation',
      aggregateId: reconciliationId,
      op: session['isDeleted'] === true ? 'delete' : 'put',
      payload: aggregate,
    };
  }

  const spec = EVENT_SPECS[entityType];
  if (!spec || !row || typeof row['id'] !== 'string') return null;
  const projected = projectEntity(row);
  return {
    aggregateType: entityType,
    aggregateId: String(row['id']),
    op: row['isDeleted'] === true ? 'delete' : 'put',
    payload: projected,
  };
}

export async function ensureLedgerId(driver: SqlDriver): Promise<string> {
  const existing = await driver.get<{ ledger_id: string }>('SELECT ledger_id FROM ledger_meta WHERE id = ?', ['current']);
  if (existing?.ledger_id) return existing.ledger_id;
  const ledgerId = newId();
  await driver.run(
    'INSERT OR IGNORE INTO ledger_meta (id, ledger_id, protocol_version, created_at) VALUES (?, ?, 2, ?)',
    ['current', ledgerId, nowIso()],
  );
  const saved = await driver.get<{ ledger_id: string }>('SELECT ledger_id FROM ledger_meta WHERE id = ?', ['current']);
  return saved?.ledger_id ?? ledgerId;
}

export async function captureLocalSyncRevision(
  ctx: SyncCaptureCtx,
  auditId: string,
  _op: OperationType,
  entityType: string,
  payload: unknown,
): Promise<void> {
  const aggregate = await aggregateSnapshot(ctx.driver, entityType, payload);
  if (!aggregate) return;

  const commitId = ctx.audit?.batchId ?? auditId;
  const existingRevision = await ctx.driver.get<{ revision_id: string; sealed: number }>(
    `SELECT r.revision_id, c.sealed
     FROM sync_revisions r JOIN sync_commits c ON c.commit_id = r.commit_id
     WHERE r.commit_id = ? AND r.aggregate_type = ? AND r.aggregate_id = ?`,
    [commitId, aggregate.aggregateType, aggregate.aggregateId],
  );
  if (existingRevision) {
    if (existingRevision.sealed === 1) throw new Error(`同步批次 ${commitId} 已封口，不能继续追加修改`);
    await ctx.driver.run(
      'UPDATE sync_revisions SET op = ?, payload = ? WHERE revision_id = ?',
      [aggregate.op, JSON.stringify(aggregate.payload), existingRevision.revision_id],
    );
    return;
  }

  const headRows = await ctx.driver.all<{ revision_id: string }>(
    'SELECT revision_id FROM sync_entity_heads WHERE aggregate_type = ? AND aggregate_id = ? ORDER BY revision_id',
    [aggregate.aggregateType, aggregate.aggregateId],
  );
  if (headRows.length === 1) {
    const current = await ctx.driver.get<{ op: string; payload: string | null }>(
      'SELECT op, payload FROM sync_revisions WHERE revision_id = ?',
      [headRows[0]!.revision_id],
    );
    const currentPayload = current?.payload ? JSON.parse(current.payload) : null;
    if (current?.op === aggregate.op && stableJson(currentPayload) === stableJson(aggregate.payload)) return;
  }

  const ledgerId = await ensureLedgerId(ctx.driver);
  const existingCommit = await ctx.driver.get<{ commit_id: string; sealed: number }>('SELECT commit_id, sealed FROM sync_commits WHERE commit_id = ?', [commitId]);
  if (existingCommit?.sealed === 1) throw new Error(`同步批次 ${commitId} 已封口，不能继续追加修改`);
  if (!existingCommit) {
    const parentRows = await ctx.driver.all<{ commit_id: string }>('SELECT commit_id FROM sync_ledger_heads ORDER BY commit_id');
    await ctx.driver.run(
      `INSERT INTO sync_commits
       (commit_id, ledger_id, origin_device_id, origin_device_name, created_at, parent_commit_ids, resolves_conflict_commit_ids,
        source, source_replica_key, sealed, state, content_hash, received_at, error)
       VALUES (?, ?, ?, ?, ?, ?, '[]', 'local', NULL, ?, 'applied', NULL, NULL, NULL)`,
      [commitId, ledgerId, ctx.deviceId ?? 'unknown-device', null, nowIso(), JSON.stringify(parentRows.map((head) => head.commit_id)), ctx.audit?.batchId ? 0 : 1],
    );
    await ctx.driver.run('DELETE FROM sync_ledger_heads');
    await ctx.driver.run('INSERT INTO sync_ledger_heads (commit_id) VALUES (?)', [commitId]);
  }

  const revisionId = newId();
  const parentRevisionIds = headRows.map((head) => head.revision_id);
  await ctx.driver.run(
    `INSERT INTO sync_revisions
     (revision_id, commit_id, aggregate_type, aggregate_id, parent_revision_ids, op, payload)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [revisionId, commitId, aggregate.aggregateType, aggregate.aggregateId, JSON.stringify(parentRevisionIds), aggregate.op, JSON.stringify(aggregate.payload)],
  );
  await ctx.driver.run('DELETE FROM sync_entity_heads WHERE aggregate_type = ? AND aggregate_id = ?', [aggregate.aggregateType, aggregate.aggregateId]);
  await ctx.driver.run(
    'INSERT INTO sync_entity_heads (aggregate_type, aggregate_id, revision_id) VALUES (?, ?, ?)',
    [aggregate.aggregateType, aggregate.aggregateId, revisionId],
  );
}

export function jsonArray(value: unknown): string[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function rowToSyncRevision(row: Record<string, unknown>): SyncRevisionV2 {
  return {
    revisionId: String(row['revision_id']),
    aggregateType: String(row['aggregate_type']),
    aggregateId: String(row['aggregate_id']),
    parentRevisionIds: jsonArray(row['parent_revision_ids']),
    op: row['op'] === 'delete' ? 'delete' : 'put',
    payload: row['payload'] == null ? null : JSON.parse(String(row['payload'])) as Record<string, unknown>,
  };
}

export function rowToStoredSyncCommit(row: Record<string, unknown>, revisions: SyncRevisionV2[]): StoredSyncCommit {
  const commit: StoredSyncCommit = {
    protocol: 2,
    ledgerId: String(row['ledger_id']),
    commitId: String(row['commit_id']),
    originDeviceId: String(row['origin_device_id']),
    createdAt: String(row['created_at']),
    parentCommitIds: jsonArray(row['parent_commit_ids']),
    revisions,
    source: row['source'] === 'remote' ? 'remote' : 'local',
    sealed: Number(row['sealed']) === 1,
    state: String(row['state']) as StoredSyncCommit['state'],
  };
  const resolvesConflictCommitIds = jsonArray(row['resolves_conflict_commit_ids']);
  if (resolvesConflictCommitIds.length) commit.resolvesConflictCommitIds = resolvesConflictCommitIds;
  if (row['origin_device_name'] != null) commit.originDeviceName = String(row['origin_device_name']);
  if (row['source_replica_key'] != null) commit.sourceReplicaKey = String(row['source_replica_key']);
  if (row['content_hash'] != null) commit.contentHash = String(row['content_hash']);
  if (row['received_at'] != null) commit.receivedAt = String(row['received_at']);
  if (row['error'] != null) commit.error = String(row['error']);
  return commit;
}

