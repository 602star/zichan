import { localToday, type Account, type ReconciliationSession } from '@zichan/core';
import type { AccountLedgerPage } from '@zichan/db';
import { accountSessionStorage } from '../../account-storage.js';
import type { TransactionFilters } from '../../selectors/transactions.js';
import { dateRangeValue } from '../../ui/DateRangeBar.js';

export const defaultTransactionRange = dateRangeValue('this_month');
export type DrillRange = Pick<TransactionFilters, 'range' | 'dateFrom' | 'dateTo'>;
/**
 * 构成环的两级下钻状态。`child` 为空表示只下钻到板块（一级）。
 *
 * 一次下钻会改写两样东西：分类条件（`parentCategory` + `category`）和时间区间，所以
 * `before`/`after` 各留一份，退出来时区间能**原样**放回，而不是只清掉一半、把人留在
 * 自己没选过的本月里。
 *
 * 环本身不随筛选变化（画的就是本月全景），所以“当前在看哪一层”只能靠屏上的面包屑与
 * 高亮那一段表达。
 */
export type CategoryDrill = {
  parent: string;
  child: string;
  before: DrillRange;
  after: DrillRange;
};
export const DEFAULT_FILTERS: TransactionFilters = {
  range: defaultTransactionRange.preset,
  dateFrom: defaultTransactionRange.from,
  dateTo: defaultTransactionRange.to,
  type: 'all',
  category: 'all',
  accountId: 'all',
  payeeId: 'all',
  tagId: 'all',
  status: 'all',
  amountMin: '',
  amountMax: '',
  search: '',
};
export function todayDate(): string {
  return localToday();
}

export function shiftMonth(month: string, delta: number): string {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year || 1970, (monthNumber || 1) - 1 + delta, 1)).toISOString().slice(0, 7);
}

export function trendRange(month: string, months: number): { from: string; to: string } {
  const nextMonth = shiftMonth(month, 1);
  const lastDay = new Date(`${nextMonth}-01T00:00:00.000Z`);
  lastDay.setUTCDate(0);
  return {
    from: `${shiftMonth(month, -(months - 1))}-01`,
    to: lastDay.toISOString().slice(0, 10),
  };
}

export function mergeAccountLedgerPage(current: AccountLedgerPage, page: AccountLedgerPage): AccountLedgerPage {
  return { ...page, rows: [...current.rows, ...page.rows] };
}


export type Tab = 'records' | 'accounts' | 'budget' | 'bills' | 'dca';
export type AccountTask =
  | { kind: 'edit'; account?: Account }
  | { kind: 'history' }
  | { kind: 'earlier'; account: Account }
  | { kind: 'reconcile'; session?: ReconciliationSession; accountId: string; assetId: string };

export function initialTransactionTab(): Tab {
  try {
    const requested = accountSessionStorage.getItem('zichan.transactions.tab');
    accountSessionStorage.removeItem('zichan.transactions.tab');
    return requested === 'accounts' || requested === 'budget' || requested === 'bills' || requested === 'dca' ? requested : 'records';
  } catch {
    return 'records';
  }
}
