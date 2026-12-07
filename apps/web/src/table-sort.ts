import { D, type Decimal } from '@zichan/core';
import type { Cell } from './selectors/reports.js';

export type SortDirection = 'asc' | 'desc';

export interface TableSortState {
  column: number;
  direction: SortDirection;
}

const EMPTY_SENTINELS = new Set([
  '',
  '—',
  '-',
  '未折算',
  '未记录',
  '未设置',
  '未设置位置',
  '日期不足',
  '待补准确日期',
  '购买日期不完整',
  '尚未记录用量',
]);

/** Cycle sort state on header click: none -> desc -> asc -> none (switching column starts at desc). */
export function toggleTableSort(current: TableSortState | null, column: number): TableSortState | null {
  if (!current || current.column !== column) return { column, direction: 'desc' };
  if (current.direction === 'desc') return { column, direction: 'asc' };
  return null;
}

/** Extract a Decimal from formatted currency, signed, percentage, or unit-suffixed strings. */
export function parseSortableDecimal(raw: string): Decimal | null {
  const trimmed = raw.trim();
  if (!trimmed || EMPTY_SENTINELS.has(trimmed)) return null;
  // Do not misparse ISO dates/timestamps like 2026-12-07 as numbers.
  if (/^\d{4}-\d{2}(?:-\d{2})?(?:[ T]\d{2}:\d{2}(?::\d{2})?)?$/.test(trimmed)) return null;
  const match = /^([+−-]?)\s*(?:[A-Z]{1,3}\$|[$¥£€])?\s*([0-9][0-9,]*(?:\.[0-9]+)?)(?:\s*(?:%|天|次|笔|件|小时|公里|分钟|\/\s*\S+|[A-Z]{2,6}))?$/.exec(trimmed);
  if (!match) return null;
  const sign = match[1] === '-' || match[1] === '−' ? '-' : '';
  const digits = match[2]!.replace(/,/g, '');
  try {
    return D(`${sign}${digits}`);
  } catch {
    return null;
  }
}

export function isEmptySortValue(raw: string | undefined | null): boolean {
  return !raw || EMPTY_SENTINELS.has(raw.trim());
}

/** Compare two formatted strings (or optional numeric overrides), always sorting empty sentinels last. */
export function compareDisplayValues(
  leftText: string,
  rightText: string,
  direction: SortDirection,
  leftNumeric?: string,
  rightNumeric?: string,
): number {
  const leftEmpty = isEmptySortValue(leftText) && isEmptySortValue(leftNumeric);
  const rightEmpty = isEmptySortValue(rightText) && isEmptySortValue(rightNumeric);
  if (leftEmpty && rightEmpty) return 0;
  if (leftEmpty) return 1;
  if (rightEmpty) return -1;

  const leftDec = leftNumeric !== undefined && leftNumeric !== '' ? D(leftNumeric) : parseSortableDecimal(leftText);
  const rightDec = rightNumeric !== undefined && rightNumeric !== '' ? D(rightNumeric) : parseSortableDecimal(rightText);

  let order: number;
  if (leftDec && rightDec) {
    order = leftDec.comparedTo(rightDec);
  } else {
    order = leftText.localeCompare(rightText, 'zh-CN', { numeric: true });
  }
  return direction === 'asc' ? order : -order;
}

/** Sort report table rows stably by the selected column without mutating the input array. */
export function sortReportRows(rows: readonly Cell[][], sort: TableSortState | null): Cell[][] {
  if (!sort) return [...rows];
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const a = left.row[sort.column];
      const b = right.row[sort.column];
      const cmp = compareDisplayValues(
        a?.v ?? '',
        b?.v ?? '',
        sort.direction,
        a?.data?.reportAmount,
        b?.data?.reportAmount,
      );
      return cmp !== 0 ? cmp : left.index - right.index;
    })
    .map((entry) => entry.row);
}
