import type { CSSProperties } from 'react';
import { localToday, type LotMethod } from '@zichan/core';
import type { SavedBackup } from '../../db/backups.js';
import type { RemoteBackupArchive } from '../../remote-backup.js';
import type { SyncConnection } from '../../sync-config.js';
import { iconBtn } from '../../ui/styles.js';

export const METHODS: [LotMethod, string][] = [
  ['fifo', 'FIFO · 先进先出'], ['lifo', 'LIFO · 后进先出'], ['average', '平均成本'], ['manual', '手动选择批次'],
];
export type SettingsSection = 'ledger' | 'device' | 'server' | 'restore' | 'security' | 'appearance';
export type RemoteBackupRow = { profile: SyncConnection; backup: RemoteBackupArchive };
export type BackupPasswordRequest =
  | { kind: 'local'; entry: SavedBackup; action: 'rehearse' | 'merge' | 'replace' }
  | { kind: 'remote'; row: RemoteBackupRow; action: 'rehearse' | 'merge' | 'replace' };
export function todayDate(): string {
  return localToday();
}
export const ISSUE_LABELS: Record<string, string> = {
  lot_remaining_mismatch: '持仓剩余数量不一致',
  oversold_lot: '批次被超卖',
  orphan_consumption: '批次消耗引用缺失',
  chain_cache_stale: '转换缓存过期',
  conversion_step_invalid: '转换步骤口径无效',
  missing_reference: '引用对象缺失',
  category_mismatch: '分类层级或类型不匹配',
  split_amount_exceeded: '拆分金额超过原流水',
  refund_invalid: '退款关联或金额口径无效',
  refund_amount_exceeded: '退款冲减超过原支出',
  game_reference_mismatch: '游戏、赛季或账号归属不一致',
  fixed_status_mismatch: '物品资产事件与状态不一致',
  required_field_missing: '必填字段缺失',
  attachment_file_invalid: '附件正文缺失或损坏',
};

/* Row-order arrows build on the shared icon button instead of a local copy. */
export const navigationOrderButton = (enabled: boolean): CSSProperties => ({
  ...iconBtn,
  width: 44, height: 44,
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
  color: enabled ? 'var(--fg-muted)' : 'var(--fg-subtle)',
  cursor: enabled ? 'pointer' : 'not-allowed',
  opacity: enabled ? 1 : 0.45,
});
