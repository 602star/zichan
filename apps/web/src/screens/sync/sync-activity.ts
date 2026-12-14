import type { SqlLedgerStore } from '@zichan/db';
import { replicaKey } from '@zichan/db/sync';
import type { SyncActivitySummary, SyncConnection, SyncTriggerReason } from '../../sync-config.js';

const TRIGGER_LABELS: Record<SyncTriggerReason, string> = {
  write: '记账写入自动同步',
  startup: '启动自动同步',
  interval: '定时自动同步',
  foreground: '回前台自动同步',
  online: '联网恢复同步',
  credentials: '登录就绪同步',
  'attachment-catalog': '附件目录同步',
  manual: '手动同步',
};

export function syncTriggerLabel(reason: SyncTriggerReason): string {
  return TRIGGER_LABELS[reason] ?? '自动同步';
}

export function formatSyncTransferSummary(summary: SyncActivitySummary): string {
  const parts: string[] = [];
  if (summary.pulled === 0 && summary.pushed === 0) {
    parts.push('无新增拉取或推送');
  } else {
    parts.push(`拉取 ${summary.pulled} 条`);
    parts.push(`推送 ${summary.pushed} 条`);
  }
  if (summary.applied > 0) parts.push(`应用 ${summary.applied} 条`);
  if (summary.conflicts > 0) parts.push(`冲突 ${summary.conflicts} 条`);
  if (summary.errors.length > 0) parts.push(`${summary.errors.length} 项错误`);
  return parts.join(' · ');
}

export function latestRecordedSyncIso(
  summary: SyncActivitySummary | null,
  profiles: readonly SyncConnection[],
): string | null {
  let latestIso: string | null = null;
  let latestMs = Number.NEGATIVE_INFINITY;
  const consider = (value?: string | null) => {
    if (!value) return;
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) return;
    if (ms > latestMs) {
      latestMs = ms;
      latestIso = value;
    }
  };
  consider(summary?.finishedAt);
  for (const profile of profiles) {
    if (profile.enabled) consider(profile.lastSyncAt);
  }
  return latestIso;
}

export async function countPendingPushCommits(
  store: Pick<SqlLedgerStore, 'commitsPendingForReplica'>,
  profiles: readonly SyncConnection[],
): Promise<number | null> {
  const readyProfiles = profiles.filter((profile) =>
    profile.enabled && profile.serverId && profile.replicaId && profile.streamEpoch && profile.ledgerId,
  );
  if (readyProfiles.length === 0) return null;
  const pendingIds = new Set<string>();
  for (const profile of readyProfiles) {
    const rows = await store.commitsPendingForReplica(replicaKey({
      serverId: profile.serverId!,
      replicaId: profile.replicaId!,
      streamEpoch: profile.streamEpoch!,
      ledgerId: profile.ledgerId!,
    }));
    for (const row of rows) pendingIds.add(row.commitId);
  }
  return pendingIds.size;
}
