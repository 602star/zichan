import type {
  Attachment,
  ConversionChain,
  FixedAsset,
  FixedAssetConsumable,
  FixedAssetEvent,
  FixedAssetUsageLog,
  GameRecord,
  Transaction,
} from '@zichan/core';
import type { AttachmentReplicaBlobRow, SqlLedgerStore } from '@zichan/db';
import type { Snapshot } from './db/snapshot.js';
import type { ScreenTarget } from './screen-target.js';
import { categoryLabel, TYPE_LABEL } from './transactionMeta.js';
import { gameRecordTypeLabel } from './entity-labels.js';

export const ATTACHMENT_ROLE_LABELS: Record<NonNullable<Attachment['role']>, string> = {
  image: '图片',
  invoice: '发票',
  warranty: '保修卡',
  manual: '说明书',
  other: '其他',
};

export const ATTACHMENT_ENTITY_TYPE_LABELS: Record<string, string> = {
  transaction: '流水',
  fixed_asset: '物品',
  fixed_asset_event: '物品事件',
  fixed_asset_consumable: '耗材',
  fixed_asset_usage_log: '使用记录',
  conversion_chain: '资产转换',
  game_record: '游戏记录',
  game: '游戏',
  game_account: '游戏账号',
  price_mark: '价格标记',
  asset: '资产',
  account: '账户',
};

const FIXED_EVENT_TYPE_LABELS: Record<string, string> = {
  purchase: '购入',
  maintenance: '维护',
  repair: '维修',
  upgrade: '升级',
  install: '安装',
  uninstall: '拆卸',
  sale: '出售',
  scrap: '报废',
  loss: '遗失',
  gift_out: '赠出',
  note: '记录',
};

const GENERIC_BASE_NAME_PATTERNS: readonly RegExp[] = [
  /^订单凭证$/u,
  /^image(?:\s*\(\d+\)|\s*[-_]?\d*)?$/i,
  /^img[-_\s]?\d+(?:[-_]\d+)*$/i,
  /^photo[-_\s]?\d*(?:[-_]\d+)*$/i,
  /^pic[-_\s]?\d*(?:[-_]\d+)*$/i,
  /^dscn?[-_\s]?\d+$/i,
  /^pxl[-_\s]?\d+(?:[-_]\d+)*$/i,
  /^mvimg[-_\s]?\d+(?:[-_]\d+)*$/i,
  /^mmexport\d+$/i,
  /^wx_camera_\d+$/i,
  /^微信图片[-_\s]?\d+(?:[-_]\d+)*$/u,
  /^screenshot(?:[-_\s]+.*)?$/i,
  /^screen\s*shot(?:[-_\s]+.*)?$/i,
  /^截屏(?:[-_\s]*\d.*)?$/u,
  /^屏幕截图(?:[-_\s]*\d.*)?$/u,
  /^pasted\s*image(?:\s*\d+)?$/i,
  /^clipboard(?:[-_\s]*\d+)?$/i,
  /^untitled(?:[-_\s]*\d+)?$/i,
  /^无标题(?:[-_\s]*\d+)?$/u,
  /^attachment(?:[-_\s]*\d+)?$/i,
  /^file(?:[-_\s]*\d+)?$/i,
  /^\d{6,}$/,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  /^[0-9a-f]{16,}$/i,
];

const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'application/pdf': '.pdf',
};

export type AttachmentTargetStatus = 'active' | 'voided' | 'missing';

export interface ResolvedAttachmentTarget {
  entityType: string;
  entityId: string;
  status: AttachmentTargetStatus;
  typeLabel: string;
  title: string;
  subtitle?: string;
  searchText: string;
  navTarget?: ScreenTarget;
}

export type AttachmentHealthIssue = 'orphan' | 'voided' | 'missing_body';

export interface AttachmentNamingContext {
  date?: string;
  summary?: string;
  role?: Attachment['role'];
  mimeType?: string;
  fallbackLabel?: string;
}

function splitFileName(fileName: string): { base: string; ext: string } {
  const trimmed = fileName.trim();
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0 || dot === trimmed.length - 1) return { base: trimmed, ext: '' };
  const ext = trimmed.slice(dot);
  if (ext.length > 10 || /[\s/\\]/.test(ext)) return { base: trimmed, ext: '' };
  return { base: trimmed.slice(0, dot), ext: ext.toLowerCase() };
}

function sanitizeFileSegment(value: string, maxLength: number): string {
  return value
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();
}

export function isGenericAttachmentFileName(fileName: string): boolean {
  const { base } = splitFileName(fileName);
  if (!base) return true;
  return GENERIC_BASE_NAME_PATTERNS.some((pattern) => pattern.test(base));
}

export function suggestAttachmentFileName(
  originalName: string,
  context: AttachmentNamingContext,
  usedNames?: Set<string>,
): string {
  const trimmed = originalName.trim();
  const { base, ext: rawExt } = splitFileName(trimmed);
  const ext = rawExt || (context.mimeType ? (MIME_EXTENSIONS[context.mimeType.toLowerCase()] ?? '') : '');
  const isOrderVoucher = base === '订单凭证';

  if (trimmed && !isGenericAttachmentFileName(trimmed)) {
    return deduplicateName(trimmed, usedNames);
  }

  const parts: string[] = [];
  const date = context.date ? sanitizeFileSegment(context.date.slice(0, 10), 10) : '';
  if (date) parts.push(date);

  const summary = context.summary ? sanitizeFileSegment(context.summary, 28) : '';
  if (summary) parts.push(summary);

  const suffix = isOrderVoucher
    ? '订单凭证'
    : context.role && context.role !== 'other'
      ? ATTACHMENT_ROLE_LABELS[context.role]
      : context.fallbackLabel
        ? sanitizeFileSegment(context.fallbackLabel, 12)
        : '';
  if (suffix && !summary.includes(suffix)) parts.push(suffix);

  const candidateBase = parts.length > 0 ? parts.join('_') : (base || '附件');
  return deduplicateName(`${candidateBase}${ext}`, usedNames);
}

function deduplicateName(fileName: string, usedNames?: Set<string>): string {
  if (!usedNames) return fileName;
  const key = fileName.toLowerCase();
  if (!usedNames.has(key)) {
    usedNames.add(key);
    return fileName;
  }
  const { base, ext } = splitFileName(fileName);
  let index = 2;
  while (usedNames.has(`${base}_${index}${ext}`.toLowerCase())) {
    index += 1;
  }
  const next = `${base}_${index}${ext}`;
  usedNames.add(next.toLowerCase());
  return next;
}

export function formatAttachmentSize(sizeBytes: number): string {
  if (sizeBytes >= 1024 * 1024) return `${(sizeBytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
}

export function attachmentRoleLabel(role?: Attachment['role']): string | undefined {
  return role ? ATTACHMENT_ROLE_LABELS[role] : undefined;
}

export function formatAttachmentDate(iso?: string): string {
  if (!iso) return '';
  return iso.slice(0, 10);
}

type TargetLookupSnap = Pick<
  Snapshot,
  'assets' | 'accounts' | 'categories' | 'games' | 'seasons' | 'gameAccounts' | 'priceMarks'
>;

export async function resolveAttachmentTargets(
  store: SqlLedgerStore,
  attachments: readonly Attachment[],
  snap: TargetLookupSnap,
): Promise<Record<string, ResolvedAttachmentTarget>> {
  const byType = new Map<string, Set<string>>();
  for (const attachment of attachments) {
    let ids = byType.get(attachment.entityType);
    if (!ids) {
      ids = new Set<string>();
      byType.set(attachment.entityType, ids);
    }
    ids.add(attachment.entityId);
  }

  const assetById = new Map(snap.assets.map((row) => [row.id, row]));
  const accountById = new Map(snap.accounts.map((row) => [row.id, row]));
  const gameById = new Map(snap.games.map((row) => [row.id, row]));
  const gameAccountById = new Map(snap.gameAccounts.map((row) => [row.id, row]));
  const priceMarkById = new Map(snap.priceMarks.map((row) => [row.id, row]));

  const fetchByIds = async <T extends { id: string; isDeleted?: boolean }>(
    ids: Set<string> | undefined,
    getter: (id: string) => Promise<T | null | undefined>,
  ): Promise<Map<string, T>> => {
    if (!ids || ids.size === 0) return new Map();
    const rows = await Promise.all([...ids].map(async (id) => [id, await getter(id)] as const));
    const result = new Map<string, T>();
    for (const [id, row] of rows) {
      if (row && !row.isDeleted) result.set(id, row);
    }
    return result;
  };

  const [
    transactions,
    fixedEvents,
    fixedConsumables,
    fixedUsageLogs,
    chains,
    gameRecords,
  ] = await Promise.all([
    fetchByIds<Transaction>(byType.get('transaction'), (id) => store.transactions.get(id)),
    fetchByIds<FixedAssetEvent>(byType.get('fixed_asset_event'), (id) => store.fixedAssetEvents.get(id)),
    fetchByIds<FixedAssetConsumable>(byType.get('fixed_asset_consumable'), (id) => store.fixedAssetConsumables.get(id)),
    fetchByIds<FixedAssetUsageLog>(byType.get('fixed_asset_usage_log'), (id) => store.fixedAssetUsageLogs.get(id)),
    fetchByIds<ConversionChain>(byType.get('conversion_chain'), (id) => store.conversionChains.get(id)),
    fetchByIds<GameRecord>(byType.get('game_record'), (id) => store.gameRecords.get(id)),
  ]);

  const fixedAssetIds = new Set<string>(byType.get('fixed_asset') ?? []);
  for (const row of fixedEvents.values()) fixedAssetIds.add(row.fixedAssetId);
  for (const row of fixedConsumables.values()) fixedAssetIds.add(row.fixedAssetId);
  for (const row of fixedUsageLogs.values()) fixedAssetIds.add(row.fixedAssetId);
  const fixedAssets = await fetchByIds<FixedAsset>(fixedAssetIds, (id) => store.fixedAssets.get(id));

  const codeOf = (assetId?: string) => (assetId ? (assetById.get(assetId)?.code ?? '') : '');
  const resolved: Record<string, ResolvedAttachmentTarget> = {};

  for (const attachment of attachments) {
    const { id, entityType, entityId } = attachment;
    const typeLabel = ATTACHMENT_ENTITY_TYPE_LABELS[entityType] ?? entityType;

    if (entityType === 'transaction') {
      const tx = transactions.get(entityId);
      if (!tx) {
        resolved[id] = missingTarget(entityType, entityId, typeLabel);
        continue;
      }
      const amount = `${tx.amount}${codeOf(tx.assetId) ? ` ${codeOf(tx.assetId)}` : ''}`;
      const cat = tx.type === 'transfer' ? '转账' : tx.type === 'adjustment' ? '余额调整' : categoryLabel(tx.category, snap.categories);
      const summary = tx.merchant?.trim() || tx.description?.trim() || cat || TYPE_LABEL[tx.type] || '流水';
      const title = `${tx.date} · ${amount} · ${summary}`;
      const detailParts = [
        TYPE_LABEL[tx.type],
        cat && cat !== summary ? cat : '',
        tx.description && tx.description.trim() !== summary ? tx.description.trim() : '',
      ].filter(Boolean);
      const isVoided = tx.recordState === 'voided';
      resolved[id] = {
        entityType,
        entityId,
        status: isVoided ? 'voided' : 'active',
        typeLabel,
        title,
        subtitle: detailParts.join(' · ') || undefined,
        searchText: `${typeLabel} ${title} ${detailParts.join(' ')} ${tx.note ?? ''} ${entityId}`,
        navTarget: { screen: 'transactions', tab: 'records', id: tx.id },
      };
      continue;
    }

    if (entityType === 'fixed_asset') {
      const asset = fixedAssets.get(entityId);
      if (!asset) {
        resolved[id] = missingTarget(entityType, entityId, typeLabel);
        continue;
      }
      const title = asset.purchaseDate ? `${asset.name} · ${asset.purchaseDate} 购入` : asset.name;
      const subtitle = [asset.brand, asset.model].filter(Boolean).join(' ') || undefined;
      resolved[id] = {
        entityType,
        entityId,
        status: 'active',
        typeLabel,
        title,
        subtitle,
        searchText: `${typeLabel} ${asset.name} ${asset.brand ?? ''} ${asset.model ?? ''} ${asset.purchaseDate} ${entityId}`,
        navTarget: { screen: 'fixed', id: asset.id },
      };
      continue;
    }

    if (entityType === 'fixed_asset_event') {
      const event = fixedEvents.get(entityId);
      if (!event) {
        resolved[id] = missingTarget(entityType, entityId, typeLabel);
        continue;
      }
      const host = fixedAssets.get(event.fixedAssetId);
      const eventLabel = FIXED_EVENT_TYPE_LABELS[event.type] ?? event.type;
      const title = `${host?.name ?? '物品'} · ${eventLabel} · ${event.date}`;
      resolved[id] = {
        entityType,
        entityId,
        status: 'active',
        typeLabel,
        title,
        subtitle: event.note || undefined,
        searchText: `${typeLabel} ${title} ${event.note ?? ''} ${entityId}`,
        navTarget: host ? { screen: 'fixed', id: host.id } : undefined,
      };
      continue;
    }

    if (entityType === 'fixed_asset_consumable') {
      const consumable = fixedConsumables.get(entityId);
      if (!consumable) {
        resolved[id] = missingTarget(entityType, entityId, typeLabel);
        continue;
      }
      const host = fixedAssets.get(consumable.fixedAssetId);
      const title = `${host?.name ?? '物品'} · ${consumable.name}`;
      resolved[id] = {
        entityType,
        entityId,
        status: 'active',
        typeLabel,
        title,
        subtitle: consumable.purchaseDate || undefined,
        searchText: `${typeLabel} ${title} ${consumable.purchaseDate} ${consumable.note ?? ''} ${entityId}`,
        navTarget: host ? { screen: 'fixed', id: host.id } : undefined,
      };
      continue;
    }

    if (entityType === 'fixed_asset_usage_log') {
      const log = fixedUsageLogs.get(entityId);
      if (!log) {
        resolved[id] = missingTarget(entityType, entityId, typeLabel);
        continue;
      }
      const host = fixedAssets.get(log.fixedAssetId);
      const title = `${host?.name ?? '物品'} · ${log.date}`;
      resolved[id] = {
        entityType,
        entityId,
        status: 'active',
        typeLabel,
        title,
        subtitle: log.note || undefined,
        searchText: `${typeLabel} ${title} ${log.note ?? ''} ${entityId}`,
        navTarget: host ? { screen: 'fixed', id: host.id } : undefined,
      };
      continue;
    }

    if (entityType === 'conversion_chain') {
      const chain = chains.get(entityId);
      if (!chain) {
        resolved[id] = missingTarget(entityType, entityId, typeLabel);
        continue;
      }
      const date = chain.date || chain.occurredAtUtc?.slice(0, 10) || '';
      const to = codeOf(chain.finalAssetId);
      const summary = chain.title?.trim() || (to ? `转入 ${to}` : '') || chain.note?.trim() || chain.id.slice(0, 8);
      const title = date ? `${date} · ${summary}` : summary;
      const isVoided = chain.recordState === 'voided';
      resolved[id] = {
        entityType,
        entityId,
        status: isVoided ? 'voided' : 'active',
        typeLabel,
        title,
        subtitle: chain.note || undefined,
        searchText: `${typeLabel} ${title} ${chain.note ?? ''} ${entityId}`,
        navTarget: { screen: 'convert' },
      };
      continue;
    }

    if (entityType === 'game_record') {
      const record = gameRecords.get(entityId);
      if (!record) {
        resolved[id] = missingTarget(entityType, entityId, typeLabel);
        continue;
      }
      const gameName = gameById.get(record.gameId)?.name ?? '游戏';
      const detail = record.gameCurrencyName || record.counterparty || gameRecordTypeLabel(record.recordType);
      const title = `${gameName} · ${record.date} · ${detail}`;
      resolved[id] = {
        entityType,
        entityId,
        status: 'active',
        typeLabel,
        title,
        subtitle: record.note || undefined,
        searchText: `${typeLabel} ${title} ${record.note ?? ''} ${entityId}`,
        navTarget: { screen: 'game' },
      };
      continue;
    }

    if (entityType === 'game') {
      const game = gameById.get(entityId);
      resolved[id] = game
        ? { entityType, entityId, status: 'active', typeLabel, title: game.name, searchText: `${typeLabel} ${game.name} ${entityId}`, navTarget: { screen: 'game' } }
        : missingTarget(entityType, entityId, typeLabel);
      continue;
    }

    if (entityType === 'game_account') {
      const account = gameAccountById.get(entityId);
      if (!account) {
        resolved[id] = missingTarget(entityType, entityId, typeLabel);
        continue;
      }
      const gameName = gameById.get(account.gameId)?.name ?? '';
      const title = gameName ? `${gameName} / ${account.accountName}` : account.accountName;
      resolved[id] = { entityType, entityId, status: 'active', typeLabel, title, searchText: `${typeLabel} ${title} ${entityId}`, navTarget: { screen: 'game' } };
      continue;
    }

    if (entityType === 'asset') {
      const asset = assetById.get(entityId);
      resolved[id] = asset
        ? { entityType, entityId, status: 'active', typeLabel, title: `${asset.name} (${asset.code})`, searchText: `${typeLabel} ${asset.name} ${asset.code} ${entityId}` }
        : missingTarget(entityType, entityId, typeLabel);
      continue;
    }

    if (entityType === 'account') {
      const account = accountById.get(entityId);
      resolved[id] = account
        ? { entityType, entityId, status: 'active', typeLabel, title: account.name, searchText: `${typeLabel} ${account.name} ${entityId}`, navTarget: { screen: 'transactions', tab: 'accounts', id: account.id } }
        : missingTarget(entityType, entityId, typeLabel);
      continue;
    }

    if (entityType === 'price_mark') {
      const mark = priceMarkById.get(entityId);
      if (!mark) {
        resolved[id] = missingTarget(entityType, entityId, typeLabel);
        continue;
      }
      const title = `${codeOf(mark.assetId) || mark.assetId.slice(0, 8)} · ${mark.price} ${codeOf(mark.quoteAssetId)}`;
      resolved[id] = { entityType, entityId, status: 'active', typeLabel, title, subtitle: mark.date, searchText: `${typeLabel} ${title} ${mark.date} ${entityId}` };
      continue;
    }

    resolved[id] = missingTarget(entityType, entityId, typeLabel);
  }

  return resolved;
}

function missingTarget(entityType: string, entityId: string, typeLabel: string): ResolvedAttachmentTarget {
  return {
    entityType,
    entityId,
    status: 'missing',
    typeLabel,
    title: '关联记录已不存在',
    subtitle: `${entityType} · ${entityId.slice(0, 8)}`,
    searchText: `${typeLabel} 关联记录已不存在 失效 ${entityType} ${entityId}`,
  };
}

export function classifyAttachmentHealth(
  attachment: Attachment,
  target: ResolvedAttachmentTarget | undefined,
  localState: 'ready' | 'trash' | 'missing' | undefined,
  replicas: readonly AttachmentReplicaBlobRow[],
  preview: boolean,
): AttachmentHealthIssue[] {
  const issues: AttachmentHealthIssue[] = [];
  if (target?.status === 'missing') issues.push('orphan');
  else if (target?.status === 'voided') issues.push('voided');

  if (!preview && localState === 'missing') {
    const hasRemote = replicas.some(
      (row) => row.sha256 === attachment.sha256
        && (row.state === 'available' || row.state === 'queued' || row.state === 'uploading' || row.state === 'downloading'),
    );
    if (!hasRemote) issues.push('missing_body');
  }
  return issues;
}
