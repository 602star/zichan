import {
  aggregateKey,
  requestJson,
  type SyncConflictBranchRow,
  type SyncConflictGroupRow,
} from '@zichan/db/sync';
import type { Snapshot } from '../../db/snapshot.js';
import { ENTITY_LABELS, ENTITY_STATUS_LABELS as STATUS_LABELS, FIELD_LABELS } from '../../entity-labels.js';
import type { ServerCredential, SyncConnectionStatus } from '../../sync-config.js';
import { categoryLabel, TYPE_LABEL } from '../../transactionMeta.js';

export const REQUEST_TIMEOUT_MS = 5_000;

export interface SyncHealthInfo {
  serverId: string;
  serverPublicKey: string;
  claimed: boolean;
  registrationMode: 'open' | 'invite' | 'closed';
}

export function sameCredentialMaps(
  left: Record<string, ServerCredential>,
  right: Record<string, ServerCredential>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length && leftKeys.every((key) => {
    const a = left[key];
    const b = right[key];
    return !!a && !!b
      && a.password === b.password
      && a.inviteCode === b.inviteCode
      && a.accessToken === b.accessToken
      && a.refreshToken === b.refreshToken
      && a.sessionTransport === b.sessionTransport
      && a.accessExpiresAt === b.accessExpiresAt
      && a.sessionId === b.sessionId;
  });
}

export const BASE_KEYS = new Set(['id', 'createdAt', 'updatedAt', 'version', 'isDeleted']);

export function biz(o: Record<string, unknown> | null): string {
  if (!o) return '—';
  const r: Record<string, unknown> = {};
  for (const k of Object.keys(o)) if (!BASE_KEYS.has(k)) r[k] = o[k];
  return JSON.stringify(r);
}

export function fieldLabel(key: string): string {
  return FIELD_LABELS[key] ?? key;
}

export function nameById<T extends { id: string }>(rows: T[] | undefined, id: unknown, pick: (row: T) => string): string | undefined {
  if (typeof id !== 'string') return undefined;
  const row = rows?.find((x) => x.id === id);
  return row ? pick(row) : undefined;
}

export function unknownLabel(label: string, id: string): string {
  return `未知${label} ${id.slice(0, 8)}`;
}

export function formatValue(key: string, value: unknown, snap: Snapshot | null): string {
  if (value === undefined || value === null || value === '') return '空';
  if (Array.isArray(value)) return value.map((v) => formatValue(key, v, snap)).join(' / ') || '空';
  if (typeof value === 'boolean') return value ? '是' : '否';
  if (key === 'type') return TYPE_LABEL[String(value) as keyof typeof TYPE_LABEL] ?? String(value);
  if (key === 'status') return STATUS_LABELS[String(value)] ?? String(value);
  if (!snap) return String(value);
  const id = String(value);
  if (key === 'category' || key === 'parentId') return categoryLabel(id, snap.categories);
  if (key.endsWith('AssetId') || key === 'assetId' || key === 'settlementAssetId' || key === 'finalAssetId') {
    return nameById(snap.assets, id, (a) => `${a.code} · ${a.name}`) ?? unknownLabel('资产', id);
  }
  if (key.endsWith('AccountId') || key === 'accountId') return nameById(snap.accounts, id, (a) => a.name) ?? unknownLabel('账户', id);
  if (key === 'payeeId') return nameById(snap.payees, id, (p) => p.name) ?? unknownLabel('交易对象', id);
  if (key === 'locationId') return nameById(snap.transactionLocations, id, (l) => l.name) ?? unknownLabel('地点', id);
  if (key === 'tagIds') return nameById(snap.transactionTags, id, (t) => t.groupName ? `${t.groupName} / ${t.name}` : t.name) ?? unknownLabel('标签', id);
  if (typeof value === 'object') {
    const text = JSON.stringify(value);
    return text.length > 160 ? `${text.slice(0, 160)}...` : text;
  }
  return String(value);
}

export function aggregateTitle(type: string, id: string, payload: Record<string, unknown> | null, snap: Snapshot | null): string {
  if (!payload) return `${ENTITY_LABELS[type] ?? type} · ${id.slice(0, 8)}（已删除）`;
  if (type === 'conversion_operation' && payload.operation && typeof payload.operation === 'object') {
    const operation = payload.operation as Record<string, unknown>;
    return `连续资产转换 · ${typeof operation.title === 'string' && operation.title ? operation.title : `${Array.isArray(operation.chainIds) ? operation.chainIds.length : 0} 个关联转换段`}`;
  }
  if (type === 'cost_basis_opening') return `成本起点 · ${String(payload.occurredAtUtc ?? '')} · ${snap?.assets.find((asset) => asset.id === payload.baseCurrencyAssetId)?.code ?? '核算币种待确认'}`;
  const candidates = [payload.name, payload.title, payload.description, payload.merchant, payload.code].filter(Boolean);
  if (typeof payload.category === 'string') candidates.push(categoryLabel(payload.category, snap?.categories ?? []));
  return `${ENTITY_LABELS[type] ?? type} · ${candidates.length ? String(candidates[0]) : id.slice(0, 8)}`;
}

export type ConflictAggregate = {
  key: string;
  type: string;
  id: string;
  branches: SyncConflictBranchRow[];
};

export function conflictAggregates(group: SyncConflictGroupRow): ConflictAggregate[] {
  const byKey = new Map<string, ConflictAggregate>();
  for (const branch of group.branches) {
    const key = aggregateKey(branch.aggregateType, branch.aggregateId);
    const row = byKey.get(key) ?? { key, type: branch.aggregateType, id: branch.aggregateId, branches: [] };
    if (!row.branches.some((item) => item.revisionId === branch.revisionId)) row.branches.push(branch);
    byKey.set(key, row);
  }
  return [...byKey.values()];
}

export function conflictFields(branches: SyncConflictBranchRow[]): string[] {
  return [...new Set(branches.flatMap((branch) => Object.keys(branch.payload ?? {})))]
    .filter((key) => !BASE_KEYS.has(key))
    .sort();
}

export function branchLabel(branch: SyncConflictBranchRow, index: number): string {
  return branch.role === 'local'
    ? '本机快照'
    : `${branch.originDeviceId.slice(0, 12)} · 分支 ${index + 1}`;
}

export function ledgerMismatchId(error?: string): string | undefined {
  return error?.match(/LEDGER_MISMATCH:([A-Za-z0-9_-]{16,128})/)?.[1];
}

export function fetchHealth(baseUrl: string, signal?: AbortSignal) {
  return requestJson(`${baseUrl}/api/health`, { redirect: 'error', cache: 'no-store' }, { signal, timeoutMs: REQUEST_TIMEOUT_MS });
}

export const statusText: Record<SyncConnectionStatus, string> = {
  unchecked: '未测试',
  online: '在线',
  login_required: '需要登录',
  offline: '离线',
  identity_changed: '身份已变化',
  replica_retired: '已移出副本组',
};

export const inputGrid = { gridTemplateColumns: '1fr 120px 1fr 100px' } as const;

