import {
  FIXED_EVENT_LABELS,
  FIXED_STATUS_LABELS,
  type AuditBatch,
  type OperationLogEntry,
  type OperationType,
  type SyncConflictResolution,
} from '@zichan/core';
import type { Snapshot } from './db/snapshot.js';
import { buildCsv } from './csv-export.js';
import { ENTITY_LABELS, ENTITY_STATUS_LABELS, FIELD_LABELS } from './entity-labels.js';
import { formatDateTime } from './format.js';
import { categoryLabel, TYPE_LABEL } from './transactionMeta.js';
import { localDateOfInstant } from './ui/DateRangeBar.js';

export type EventKind = 'batch' | 'operation' | 'resolution';
export type SourceFilter = 'user' | 'all' | 'local' | 'remote_sync' | 'import' | 'system' | 'conflict_resolution';

export type HistoryEvent =
  | { kind: 'batch'; id: string; at: string; batch: AuditBatch; logs: OperationLogEntry[] }
  | { kind: 'operation'; id: string; at: string; log: OperationLogEntry }
  | { kind: 'resolution'; id: string; at: string; resolution: SyncConflictResolution };

export const OP_LABEL: Record<OperationType, string> = { create: '新增', update: '修改', delete: '删除' };

export const SOURCE_LABEL: Record<string, string> = {
  local: '本地',
  remote_sync: '远程同步',
  import: '导入',
  system: '系统',
  conflict_resolution: '冲突解决',
};

const VALUE_LABELS: Record<string, Record<string, string>> = {
  status: ENTITY_STATUS_LABELS,
  type: TYPE_LABEL,
  frequency: {
    daily: '每日',
    weekly: '每周',
    monthly: '每月',
    yearly: '每年',
  },
  source: SOURCE_LABEL,
  recordState: { active: '有效', voided: '已作废' },
};

const TECHNICAL_KEYS = new Set(['id', 'createdAt', 'updatedAt', 'version', 'isDeleted']);
const CORE_ENTITY_TYPES = new Set([
  'transaction',
  'conversion_chain',
  'fixed_asset',
  'fixed_asset_event',
  'account',
  'bill_plan',
  'dca_plan',
  'calendar_entry',
  'reconciliation',
  'game',
  'season',
]);
const ANCILLARY_ENTITY_TYPES = new Set(['attachment']);

const PREFERRED_DIFF_KEYS = [
  'amount',
  'transferAmount',
  'recordState',
  'name',
  'title',
  'description',
  'merchant',
  'payeeId',
  'category',
  'accountId',
  'toAccountId',
  'assetId',
  'date',
  'status',
  'purchasePrice',
  'note',
];

const CREATE_PREVIEW_KEYS: Record<string, string[]> = {
  transaction: ['accountId', 'category', 'merchant', 'date', 'note'],
  fixed_asset: ['purchasePrice', 'status', 'purchaseDate', 'note'],
  fixed_asset_event: ['amount', 'date', 'note'],
  account: ['type', 'assetId', 'openingBalance'],
  calendar_entry: ['startDate', 'kind', 'repeat'],
};

export interface BatchAnalysis {
  businessLogs: OperationLogEntry[];
  primaryLogs: OperationLogEntry[];
  primaryLog: OperationLogEntry | null;
  ancillaryLogs: OperationLogEntry[];
  attachmentCount: number;
}

export function parseJson(value?: string): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export function parseDiff(log: OperationLogEntry): Record<string, { before: unknown; after: unknown }> {
  if (log.diffJson) {
    const parsed = parseJson(log.diffJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, { before: unknown; after: unknown }>;
    }
  }
  const before = parseJson(log.beforePayload);
  const after = parseJson(log.afterPayload ?? log.payload);
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return {};
  const keys = new Set([...Object.keys(before as Record<string, unknown>), ...Object.keys(after as Record<string, unknown>)]);
  const diff: Record<string, { before: unknown; after: unknown }> = {};
  for (const key of keys) {
    const a = (before as Record<string, unknown>)[key];
    const b = (after as Record<string, unknown>)[key];
    if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) diff[key] = { before: a ?? null, after: b ?? null };
  }
  return diff;
}

export function isTechnicalLog(log: OperationLogEntry): boolean {
  const keys = log.changedKeys ?? Object.keys(parseDiff(log));
  if (keys.length === 0) return true;
  const technicalOnly = new Set(['createdAt', 'updatedAt', 'version']);
  return keys.every((key) => technicalOnly.has(key));
}

export function isNoBusinessChange(event: HistoryEvent): boolean {
  if (event.kind === 'resolution') return false;
  if (event.kind === 'batch') return event.logs.length > 0 && event.logs.every(isTechnicalLog);
  return isTechnicalLog(event.log);
}

export function analyzeBatch(logs: OperationLogEntry[]): BatchAnalysis {
  const nonTechnical = logs.filter((log) => !isTechnicalLog(log));
  const businessLogs = nonTechnical.length > 0 ? nonTechnical : logs;
  const coreLogs = businessLogs.filter((log) => CORE_ENTITY_TYPES.has(log.entityType));
  const nonAncillaryLogs = businessLogs.filter((log) => !ANCILLARY_ENTITY_TYPES.has(log.entityType));
  const primaryLogs = coreLogs.length > 0 ? coreLogs : (nonAncillaryLogs.length > 0 ? nonAncillaryLogs : businessLogs);
  const primaryLog = primaryLogs.length === 1 ? primaryLogs[0]! : null;
  const primaryIds = new Set(primaryLogs.map((log) => log.id));
  const ancillaryLogs = businessLogs.filter((log) => !primaryIds.has(log.id));
  const attachmentCount = ancillaryLogs.filter((log) => log.entityType === 'attachment').length;
  return { businessLogs, primaryLogs, primaryLog, ancillaryLogs, attachmentCount };
}

export function resolutionDetail(resolution: SyncConflictResolution): Record<string, unknown> {
  const parsed = parseJson(resolution.detailJson);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
}

export function resolutionAggregates(resolution: SyncConflictResolution): { type: string; id: string }[] {
  const values = resolutionDetail(resolution)['aggregates'];
  if (!Array.isArray(values)) return [];
  return values.flatMap((value) => {
    if (typeof value !== 'string') return [];
    const separator = value.indexOf('\u0000');
    if (separator < 1) return [];
    return [{ type: value.slice(0, separator), id: value.slice(separator + 1) }];
  });
}

export function resolutionEntityTypes(resolution: SyncConflictResolution): string[] {
  return [...new Set(resolutionAggregates(resolution).map((row) => row.type))];
}

export function resolutionChangedPaths(resolution: SyncConflictResolution): string[] {
  const values = resolutionDetail(resolution)['changedPaths'];
  return Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string') : [];
}

export function resolutionActionLabel(action: SyncConflictResolution['action']): string {
  if (action === 'keep_local') return '保留本地';
  if (action === 'keep_branch') return '采用所选分支';
  if (action === 'manual_merge') return '手动合并';
  if (action === 'accept_remote_merge') return '接受远端合并';
  return '仅导出';
}

export function entityLabel(type: string): string {
  return ENTITY_LABELS[type] ?? type;
}

export function fieldLabel(key: string): string {
  return FIELD_LABELS[key] ?? key;
}

function nameById<T extends { id: string }>(rows: T[] | undefined, id: unknown, pick: (row: T) => string): string | undefined {
  if (typeof id !== 'string') return undefined;
  const row = rows?.find((x) => x.id === id);
  return row ? pick(row) : undefined;
}

export function humanValue(key: string, value: unknown, snap: Snapshot | null, entityType = ''): string {
  if (value === undefined || value === null || value === '') return '空';
  if (Array.isArray(value)) return value.map((v) => humanValue(key, v, snap, entityType)).join(' / ') || '空';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (key === 'status' && entityType === 'fixed_asset' && String(value) in FIXED_STATUS_LABELS) {
    return FIXED_STATUS_LABELS[value as keyof typeof FIXED_STATUS_LABELS];
  }
  if (key === 'type' && entityType === 'fixed_asset_event' && String(value) in FIXED_EVENT_LABELS) {
    return FIXED_EVENT_LABELS[value as keyof typeof FIXED_EVENT_LABELS];
  }
  if (VALUE_LABELS[key]?.[String(value)]) return VALUE_LABELS[key]![String(value)]!;
  if (!snap) return typeof value === 'string' ? value : JSON.stringify(value);
  const id = String(value);
  if (key === 'category' || key === 'parentId') return categoryLabel(id, snap.categories);
  if (key === 'assetId' || key.endsWith('AssetId') || key === 'settlementAssetId' || key === 'finalAssetId') {
    return nameById(snap.assets, id, (a) => `${a.code} · ${a.name}`) ?? id;
  }
  if (key === 'accountId' || key.endsWith('AccountId')) return nameById(snap.accounts, id, (a) => a.name) ?? id;
  if (key === 'payeeId') return nameById(snap.payees, id, (p) => p.name) ?? id;
  if (key === 'locationId') return nameById(snap.transactionLocations, id, (l) => l.name) ?? id;
  if (key === 'tagIds') return nameById(snap.transactionTags, id, (t) => (t.groupName ? `${t.groupName} / ${t.name}` : t.name)) ?? id;
  if (key === 'gameId') return nameById(snap.games, id, (g) => g.name) ?? id;
  if (key === 'seasonId') return nameById(snap.seasons, id, (s) => s.name) ?? id;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

export function shortValue(value: unknown, key = '', snap: Snapshot | null = null, entityType = ''): string {
  if (value === undefined || value === null || value === '') return '空';
  const text = humanValue(key, value, snap, entityType);
  return text.length > 120 ? `${text.slice(0, 120)}...` : text;
}

function payloadRecord(log: OperationLogEntry): Record<string, unknown> | null {
  const parsed = parseJson(log.afterPayload ?? log.payload ?? log.beforePayload);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
}

export function objectName(log: OperationLogEntry, snap: Snapshot | null = null): string {
  if (log.entityType === 'setting') return '账本设置';
  const obj = payloadRecord(log);
  if (!obj) return log.entityId.slice(0, 8);
  if (log.entityType === 'transaction') {
    const desc = String(obj['description'] ?? '').trim();
    const merchant = String(obj['merchant'] ?? '').trim();
    const payee = typeof obj['payeeId'] === 'string' && snap ? nameById(snap.payees, obj['payeeId'], (p) => p.name) : undefined;
    const cat = typeof obj['category'] === 'string' && snap ? categoryLabel(obj['category'], snap.categories) : '';
    const txType = typeof obj['type'] === 'string' && obj['type'] in TYPE_LABEL ? TYPE_LABEL[obj['type'] as keyof typeof TYPE_LABEL] : '';
    const title = desc || merchant || payee || cat || txType || '收支记录';
    const amount = obj['amount'] !== undefined && obj['amount'] !== null && obj['amount'] !== '' ? String(obj['amount']) : '';
    const assetCode = typeof obj['assetId'] === 'string' && snap ? nameById(snap.assets, obj['assetId'], (a) => a.code) : undefined;
    const amountPart = amount ? [txType, amount, assetCode].filter(Boolean).join(' ') : '';
    return amountPart && !title.includes(amount) ? `${title.slice(0, 24)} · ${amountPart}` : title.slice(0, 36);
  }
  if (log.entityType === 'fixed_asset_event') {
    const eventType = typeof obj['type'] === 'string' && obj['type'] in FIXED_EVENT_LABELS
      ? FIXED_EVENT_LABELS[obj['type'] as keyof typeof FIXED_EVENT_LABELS]
      : String(obj['title'] ?? obj['note'] ?? '物品事件');
    const fixedName = typeof obj['fixedAssetId'] === 'string' && snap
      ? nameById(snap.fixedAssets, obj['fixedAssetId'], (item) => item.name)
      : undefined;
    const amount = obj['amount'] !== undefined && obj['amount'] !== null && obj['amount'] !== '' ? String(obj['amount']) : '';
    return [fixedName, eventType, amount].filter(Boolean).join(' · ').slice(0, 40);
  }
  if (log.entityType === 'attachment') {
    const fileName = String(obj['fileName'] ?? obj['name'] ?? '').trim();
    return fileName ? fileName.slice(0, 32) : '附件';
  }
  const name = obj['name'] ?? obj['title'] ?? obj['description'] ?? obj['merchant'] ?? obj['code'] ?? obj['id'];
  const text = String(name ?? log.entityId).trim();
  if (!text || text === log.entityId || text === log.entityId.slice(0, 8)) return entityLabel(log.entityType);
  return text.slice(0, 32);
}

export function historyObjectName(log: OperationLogEntry, snap: Snapshot | null = null): string {
  return objectName(log, snap);
}

export function historyBatchLabel(batch: AuditBatch): string {
  return batch.type === 'sync' ? '同步提交' : batch.label;
}

export function eventSource(event: HistoryEvent): Exclude<SourceFilter, 'user' | 'all'> {
  if (event.kind === 'operation') return event.log.source ?? 'local';
  if (event.kind === 'resolution') return 'conflict_resolution';
  if (event.batch.type === 'system') return 'system';
  if (event.batch.type === 'import') return 'import';
  if (event.batch.type === 'sync') return 'remote_sync';
  if (event.batch.type === 'conflict_resolution') return 'conflict_resolution';
  return 'local';
}

export function eventTagTone(event: HistoryEvent): 'create' | 'update' | 'delete' | 'resolution' | 'batch' {
  if (event.kind === 'resolution') return 'resolution';
  if (event.kind === 'operation') return event.log.op;
  const { primaryLog } = analyzeBatch(event.logs);
  if (primaryLog) return primaryLog.op;
  return 'batch';
}

export function eventKindLabel(event: HistoryEvent): string {
  if (event.kind === 'resolution') return '冲突解决';
  if (event.kind === 'operation') return OP_LABEL[event.log.op];
  const { primaryLog } = analyzeBatch(event.logs);
  if (primaryLog) return OP_LABEL[primaryLog.op];
  return event.batch.type === 'sync' ? '同步' : '批量操作';
}

export function matchesOpFilter(event: HistoryEvent, op: 'all' | OperationType): boolean {
  if (op === 'all') return true;
  if (event.kind === 'operation') return event.log.op === op;
  if (event.kind === 'batch') {
    const { primaryLogs, businessLogs } = analyzeBatch(event.logs);
    const candidates = primaryLogs.length > 0 ? primaryLogs : businessLogs;
    return candidates.some((log) => log.op === op);
  }
  return false;
}

export function eventEntityTypes(event: HistoryEvent): string[] {
  if (event.kind === 'batch') return [...new Set(event.logs.map((l) => l.entityType))];
  if (event.kind === 'operation') return [event.log.entityType];
  return resolutionEntityTypes(event.resolution);
}

export function eventChangedKeys(event: HistoryEvent): string[] {
  if (event.kind === 'batch') return [...new Set(event.logs.flatMap((l) => l.changedKeys ?? Object.keys(parseDiff(l))))];
  if (event.kind === 'operation') return event.log.changedKeys ?? Object.keys(parseDiff(event.log));
  return resolutionChangedPaths(event.resolution);
}

export function meaningfulDiffEntries(log: OperationLogEntry): [string, { before: unknown; after: unknown }][] {
  const diff = parseDiff(log);
  const ordered = [...new Set([...PREFERRED_DIFF_KEYS, ...Object.keys(diff)])];
  return ordered
    .filter((key) => key in diff && key in FIELD_LABELS && !TECHNICAL_KEYS.has(key))
    .map((key) => [key, diff[key]!] as [string, { before: unknown; after: unknown }]);
}

export function describeOperationChangeSummary(log: OperationLogEntry, snap: Snapshot | null, maxItems = 3): string {
  if (log.op === 'update') {
    const entries = meaningfulDiffEntries(log).slice(0, maxItems);
    return entries
      .map(([key, change]) => `${fieldLabel(key)} ${shortValue(change.before, key, snap, log.entityType).slice(0, 24)} → ${shortValue(change.after, key, snap, log.entityType).slice(0, 24)}`)
      .join(' · ');
  }
  if (log.op === 'create') {
    const obj = payloadRecord(log);
    if (!obj) return '';
    const keys = CREATE_PREVIEW_KEYS[log.entityType] ?? ['status', 'date', 'note'];
    return keys
      .filter((key) => obj[key] !== undefined && obj[key] !== null && obj[key] !== '')
      .slice(0, maxItems)
      .map((key) => `${fieldLabel(key)} ${shortValue(obj[key], key, snap, log.entityType).slice(0, 24)}`)
      .join(' · ');
  }
  return '';
}

function describeSingleOperation(log: OperationLogEntry, snap: Snapshot | null): string {
  const label = entityLabel(log.entityType);
  const name = historyObjectName(log, snap);
  return name === label ? `${OP_LABEL[log.op]}${label}` : `${OP_LABEL[log.op]}${label}「${name}」`;
}

export function historyListSummary(event: HistoryEvent, snap: Snapshot | null): string {
  if (event.kind === 'resolution') return `解决同步冲突 · ${resolutionActionLabel(event.resolution.action)}`;
  if (event.kind === 'operation') return describeSingleOperation(event.log, snap);

  const analysis = analyzeBatch(event.logs);
  if (analysis.primaryLog) {
    return describeSingleOperation(analysis.primaryLog, snap);
  }
  const count = analysis.businessLogs.length || event.batch.entityCount;
  const examples = analysis.primaryLogs
    .slice(0, 2)
    .map((log) => describeSingleOperation(log, snap))
    .join('、');
  const suffix = analysis.primaryLogs.length > 2 ? ' 等' : '';
  return examples
    ? `${historyBatchLabel(event.batch)}（${count} 项）：${examples}${suffix}`
    : `${historyBatchLabel(event.batch)} · ${count} 条变更`;
}

export function historyListMeta(event: HistoryEvent, snap: Snapshot | null): string {
  if (event.kind === 'resolution') {
    const aggregates = resolutionAggregates(event.resolution);
    return aggregates.length ? `影响 ${aggregates.map((row) => entityLabel(row.type)).join('、')}` : '';
  }
  if (event.kind === 'operation') {
    return describeOperationChangeSummary(event.log, snap, 3);
  }
  const analysis = analyzeBatch(event.logs);
  const parts: string[] = [];
  if (analysis.primaryLog) {
    const changePreview = describeOperationChangeSummary(analysis.primaryLog, snap, 2);
    if (changePreview) parts.push(changePreview);
    if (analysis.attachmentCount > 0) parts.push(`含 ${analysis.attachmentCount} 项附件`);
    const otherAncillary = analysis.ancillaryLogs.length - analysis.attachmentCount;
    if (otherAncillary > 0) parts.push(`关联 ${otherAncillary} 项变更`);
    if (event.batch.type === 'sync') parts.push('远程同步');
  } else if (event.batch.summary) {
    parts.push(event.batch.summary);
  }
  return parts.join(' · ');
}

export function eventSearchText(event: HistoryEvent, snap: Snapshot | null): string {
  const parts: string[] = [
    eventKindLabel(event),
    historyListSummary(event, snap),
    historyListMeta(event, snap),
    eventChangedKeys(event).map(fieldLabel).join(' '),
  ];
  if (event.kind === 'operation') {
    parts.push(event.log.deviceId ?? '', event.log.actorName ?? '', entityLabel(event.log.entityType));
  } else if (event.kind === 'batch') {
    parts.push(event.batch.label, event.batch.summary ?? '', event.batch.deviceId ?? '', event.batch.actorName ?? '');
    for (const log of event.logs) {
      parts.push(entityLabel(log.entityType), historyObjectName(log, snap), describeOperationChangeSummary(log, snap, 4));
    }
  } else {
    parts.push(event.resolution.resolverDeviceId ?? '', event.resolution.note ?? '');
  }
  return parts.join(' ').toLowerCase();
}

export function formatTime(iso: string): string {
  return formatDateTime(iso) || iso;
}

export function formatHistoryClock(iso: string): string {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }) : iso;
}

export function formatHistoryListTime(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  return `${localDateOfInstant(iso)} ${date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}

export function operationChangesForExport(log: OperationLogEntry, snap: Snapshot | null): { field: string; label: string; before: string; after: string }[] {
  if (log.op === 'update') {
    return meaningfulDiffEntries(log).map(([key, change]) => ({
      field: key,
      label: fieldLabel(key),
      before: shortValue(change.before, key, snap, log.entityType),
      after: shortValue(change.after, key, snap, log.entityType),
    }));
  }
  const obj = payloadRecord(log);
  if (!obj) return [];
  const keys = Object.keys(obj).filter((key) => key in FIELD_LABELS && !TECHNICAL_KEYS.has(key) && obj[key] !== undefined && obj[key] !== null && obj[key] !== '');
  return keys.slice(0, 8).map((key) => ({
    field: key,
    label: fieldLabel(key),
    before: log.op === 'delete' ? shortValue(obj[key], key, snap, log.entityType) : '空',
    after: log.op === 'delete' ? '空' : shortValue(obj[key], key, snap, log.entityType),
  }));
}

function formatExportChanges(changes: { label: string; before: string; after: string }[]): string {
  return changes.map((item) => `${item.label}: ${item.before} → ${item.after}`).join('; ');
}

export function eventsToCsv(events: HistoryEvent[], snap: Snapshot | null): string {
  const rows: string[][] = [];
  for (const event of events) {
    const sourceText = SOURCE_LABEL[eventSource(event)] ?? eventSource(event);
    if (event.kind === 'operation') {
      const changes = operationChangesForExport(event.log, snap);
      rows.push([
        formatTime(event.at),
        sourceText,
        OP_LABEL[event.log.op],
        entityLabel(event.log.entityType),
        historyObjectName(event.log, snap),
        describeSingleOperation(event.log, snap),
        formatExportChanges(changes),
        '',
        event.log.deviceId ?? '',
      ]);
      continue;
    }
    if (event.kind === 'resolution') {
      const aggregates = resolutionAggregates(event.resolution).map((row) => `${entityLabel(row.type)} ${row.id.slice(0, 8)}`).join('；');
      const changed = resolutionChangedPaths(event.resolution).map(fieldLabel).join('; ');
      rows.push([
        formatTime(event.at),
        sourceText,
        '冲突解决',
        '同步冲突',
        aggregates || event.resolution.groupId.slice(0, 8),
        historyListSummary(event, snap),
        changed || (event.resolution.note ?? ''),
        '',
        event.resolution.resolverDeviceId ?? '',
      ]);
      continue;
    }
    const analysis = analyzeBatch(event.logs);
    const batchName = historyBatchLabel(event.batch);
    if (analysis.businessLogs.length === 0) {
      rows.push([
        formatTime(event.at),
        sourceText,
        eventKindLabel(event),
        '批次',
        `${event.batch.entityCount} 项`,
        historyListSummary(event, snap),
        event.batch.summary ?? '',
        batchName,
        event.batch.deviceId ?? '',
      ]);
      continue;
    }
    for (const log of analysis.businessLogs) {
      const changes = operationChangesForExport(log, snap);
      rows.push([
        formatTime(log.at || event.at),
        sourceText,
        OP_LABEL[log.op],
        entityLabel(log.entityType),
        historyObjectName(log, snap),
        describeSingleOperation(log, snap),
        formatExportChanges(changes),
        batchName,
        log.deviceId ?? event.batch.deviceId ?? '',
      ]);
    }
  }
  return buildCsv(['时间', '来源', '操作', '对象类型', '对象名称', '操作摘要', '变更明细', '所属批次', '设备'], rows);
}

export function eventsToReadableJson(events: HistoryEvent[], snap: Snapshot | null): string {
  const payload = {
    exportedAt: new Date().toISOString(),
    total: events.length,
    events: events.map((event) => {
      const readableChanges = event.kind === 'operation'
        ? [{
          op: OP_LABEL[event.log.op],
          entityType: event.log.entityType,
          entityLabel: entityLabel(event.log.entityType),
          objectName: historyObjectName(event.log, snap),
          summary: describeSingleOperation(event.log, snap),
          changes: operationChangesForExport(event.log, snap),
        }]
        : event.kind === 'batch'
          ? analyzeBatch(event.logs).businessLogs.map((log) => ({
            op: OP_LABEL[log.op],
            entityType: log.entityType,
            entityLabel: entityLabel(log.entityType),
            objectName: historyObjectName(log, snap),
            summary: describeSingleOperation(log, snap),
            changes: operationChangesForExport(log, snap),
          }))
          : [];
      return {
        id: event.id,
        kind: event.kind,
        at: event.at,
        source: SOURCE_LABEL[eventSource(event)] ?? eventSource(event),
        readableSummary: historyListSummary(event, snap),
        readableMeta: historyListMeta(event, snap),
        readableChanges,
        raw: event,
      };
    }),
  };
  return JSON.stringify(payload, null, 2);
}
