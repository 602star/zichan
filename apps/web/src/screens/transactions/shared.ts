import { systemCategory, type TransactionType } from '@zichan/core';
import type { Snapshot } from '../../db/snapshot.js';
import type { TransactionFilters } from '../../selectors/transactions.js';
import { selectBase } from '../../ui/styles.js';

export type DrillRange = Pick<TransactionFilters, 'range' | 'dateFrom' | 'dateTo'>;
export type CategoryDrill = {
  parent: string;
  child: string;
  before: DrillRange;
  after: DrillRange;
};

export const selectStyle = { ...selectBase, width: '100%' } as const;

export const TYPE_OPTIONS: { value: 'all' | TransactionType; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'expense', label: '支出' },
  { value: 'income', label: '收入' },
  { value: 'transfer', label: '转账' },
  { value: 'refund', label: '退款' },
  { value: 'adjustment', label: '余额调整' },
];

export const BASIC_TYPE_OPTIONS = TYPE_OPTIONS.filter((o) => o.value !== 'transfer' && o.value !== 'adjustment');

export const STATUS_OPTIONS = [
  { value: 'all', label: '全部状态' },
  { value: 'pending', label: '待核实' },
  { value: 'cleared', label: '已记录' },
  { value: 'partially_reconciled', label: '部分对账' },
  { value: 'reconciled', label: '已对账' },
] as const;

export const buttonCls = 'zc-btn';
export const primaryCls = 'zc-btn zc-btn--primary';

export function isLeafTransactionCategory(category: string, snap: Snapshot): boolean {
  const stored = snap.categories.find((item) => item.id === category);
  if (stored) return !stored.isDeleted && Boolean(stored.parentId);
  return Boolean(systemCategory(category)?.parentId);
}

export function tagLabel(id: string, snap: Snapshot): string {
  const tag = snap.transactionTags.find((item) => item.id === id);
  if (!tag) return id;
  return tag.groupName ? `${tag.groupName} / ${tag.name}` : tag.name;
}

export function scheduleLabel(status: 'overdue' | 'due' | 'future' | 'paused' | 'completed'): string {
  if (status === 'overdue') return '已逾期';
  if (status === 'due') return '今日到期';
  if (status === 'paused') return '已暂停';
  if (status === 'completed') return '已完成';
  return '待到期';
}
