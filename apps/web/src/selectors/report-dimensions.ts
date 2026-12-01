import { D } from '@zichan/core';
import type {
  TransactionDimensionAggregateRow,
  TransactionReportDimension,
  TransactionSubsidyAggregateRow,
} from '@zichan/db';
import type { DateRangeValue } from '../ui/DateRangeBar.js';
import type { ReportCurrency } from '../reportCurrency.js';
import type { Table } from './reports.js';
import type { TransactionFilters } from './transactions.js';

export interface DimensionBreakdownItem {
  dimensionKey: string;
  keyKind: 'id' | 'text' | 'empty';
  label: string;
  groupName?: string;
  displayLabel: string;
  expense: string;
  income: string;
  net: string;
  count: number;
  expenseShare: number;
}

export interface DimensionBreakdownVM {
  dimension: TransactionReportDimension;
  items: DimensionBreakdownItem[];
  totalExpense: string;
  totalIncome: string;
  unconvertedCount: number;
  table: Table;
}

export interface SubsidySummaryVM {
  totalSubsidy: string;
  totalGross: string;
  count: number;
  unconvertedCount: number;
}

export const DIMENSION_LABELS: Record<TransactionReportDimension, string> = {
  tag: '标签',
  payee: '商户',
  location: '地点',
  account: '账户',
};

export function buildDimensionBreakdown(
  dimension: TransactionReportDimension,
  rows: readonly TransactionDimensionAggregateRow[],
  currency: Pick<ReportCurrency, 'toReport' | 'code' | 'decimals' | 'missingCodes'>,
  referenceExpenseTotal?: string,
): DimensionBreakdownVM {
  const grouped = new Map<string, {
    dimensionKey: string;
    keyKind: 'id' | 'text' | 'empty';
    label: string;
    groupName?: string;
    expense: ReturnType<typeof D>;
    income: ReturnType<typeof D>;
    count: number;
  }>();

  let unconvertedCount = 0;

  for (const row of rows) {
    let rawSum = D(0);
    for (const amount of row.amounts) {
      rawSum = rawSum.plus(D(amount));
    }
    const converted = currency.toReport(rawSum, row.reportAssetId);
    if (converted === undefined) {
      unconvertedCount += row.count;
      continue;
    }

    const bucketKey = `${row.keyKind}:${row.dimensionKey}`;
    let entry = grouped.get(bucketKey);
    if (!entry) {
      entry = {
        dimensionKey: row.dimensionKey,
        keyKind: row.keyKind,
        label: row.label,
        groupName: row.groupName,
        expense: D(0),
        income: D(0),
        count: 0,
      };
      grouped.set(bucketKey, entry);
    }
    if (row.direction === 'income') entry.income = entry.income.plus(converted);
    else entry.expense = entry.expense.plus(converted);
    entry.count += row.count;
  }

  let totalExpense = D(0);
  let totalIncome = D(0);
  for (const entry of grouped.values()) {
    totalExpense = totalExpense.plus(entry.expense);
    totalIncome = totalIncome.plus(entry.income);
  }

  const denominator = referenceExpenseTotal && D(referenceExpenseTotal).gt(0)
    ? D(referenceExpenseTotal)
    : totalExpense;

  const items: DimensionBreakdownItem[] = [...grouped.values()]
    .map((entry) => {
      const displayLabel = entry.groupName ? `${entry.groupName} / ${entry.label}` : entry.label;
      const expenseShare = denominator.gt(0) && entry.expense.gt(0)
        ? Number(entry.expense.div(denominator).times(100).toDecimalPlaces(1).toString())
        : 0;
      return {
        dimensionKey: entry.dimensionKey,
        keyKind: entry.keyKind,
        label: entry.label,
        groupName: entry.groupName,
        displayLabel,
        expense: entry.expense.toFixed(currency.decimals),
        income: entry.income.toFixed(currency.decimals),
        net: entry.income.minus(entry.expense).toFixed(currency.decimals),
        count: entry.count,
        expenseShare,
      };
    })
    .sort((left, right) => {
      const expCmp = D(right.expense).comparedTo(D(left.expense));
      if (expCmp !== 0) return expCmp;
      const incCmp = D(right.income).comparedTo(D(left.income));
      if (incCmp !== 0) return incCmp;
      return right.count - left.count || left.displayLabel.localeCompare(right.displayLabel, 'zh-Hans-CN');
    });

  const dimLabel = DIMENSION_LABELS[dimension];
  const missingRateAssetCodes = currency.missingCodes();
  const table: Table = {
    headers: [dimLabel, '笔数', `支出 (${currency.code})`, `收入 (${currency.code})`, `净额 (${currency.code})`, '支出占比'],
    rows: items.map((item) => [
      { v: item.displayLabel, bold: true },
      { v: String(item.count) },
      { v: item.expense, color: D(item.expense).gt(0) ? 'var(--negative)' : undefined },
      { v: item.income, color: D(item.income).gt(0) ? 'var(--positive)' : undefined },
      { v: item.net },
      { v: `${item.expenseShare.toFixed(1)}%` },
    ]),
    reportCurrencyCode: currency.code,
    missingRateAssetCodes,
    valuationComplete: missingRateAssetCodes.length === 0,
  };

  return {
    dimension,
    items,
    totalExpense: totalExpense.toFixed(currency.decimals),
    totalIncome: totalIncome.toFixed(currency.decimals),
    unconvertedCount,
    table,
  };
}

export function buildSubsidySummary(
  rows: readonly TransactionSubsidyAggregateRow[],
  currency: Pick<ReportCurrency, 'toReport' | 'decimals'>,
): SubsidySummaryVM {
  let totalSubsidy = D(0);
  let totalGross = D(0);
  let count = 0;
  let unconvertedCount = 0;

  for (const row of rows) {
    let rawSub = D(0);
    for (const amount of row.subsidyAmounts) {
      if (amount) rawSub = rawSub.plus(D(amount));
    }
    let rawGross = D(0);
    for (const amount of row.grossAmounts) {
      if (amount) rawGross = rawGross.plus(D(amount));
    }
    const subConverted = currency.toReport(rawSub, row.assetId);
    const grossConverted = currency.toReport(rawGross, row.assetId);
    if (subConverted === undefined) {
      unconvertedCount += row.count;
      continue;
    }
    totalSubsidy = totalSubsidy.plus(subConverted);
    if (grossConverted !== undefined) totalGross = totalGross.plus(grossConverted);
    count += row.count;
  }

  return {
    totalSubsidy: totalSubsidy.toFixed(currency.decimals),
    totalGross: totalGross.toFixed(currency.decimals),
    count,
    unconvertedCount,
  };
}

export function buildDimensionDrillPreset(
  dimension: TransactionReportDimension,
  item: Pick<DimensionBreakdownItem, 'dimensionKey' | 'keyKind' | 'label'>,
  range: DateRangeValue,
): Partial<TransactionFilters> {
  const base: Partial<TransactionFilters> = {
    range: range.preset,
    dateFrom: range.from,
    dateTo: range.to,
    type: 'all',
    category: 'all',
    parentCategory: 'all',
    accountId: 'all',
    payeeId: 'all',
    tagId: 'all',
    search: '',
    advanced: undefined,
  };

  if (dimension === 'tag') {
    if (item.keyKind === 'id') return { ...base, tagId: item.dimensionKey };
    return {
      ...base,
      advanced: { op: 'or', groups: [{ id: 'report-dim', op: 'and', conditions: [{ id: 'c1', field: 'tagId', op: 'empty' }] }] },
    };
  }

  if (dimension === 'payee') {
    if (item.keyKind === 'id') return { ...base, payeeId: item.dimensionKey };
    if (item.keyKind === 'text') return { ...base, search: item.label };
    return {
      ...base,
      advanced: { op: 'or', groups: [{ id: 'report-dim', op: 'and', conditions: [{ id: 'c1', field: 'payeeId', op: 'empty' }] }] },
    };
  }

  if (dimension === 'location') {
    if (item.keyKind === 'id') {
      return {
        ...base,
        advanced: { op: 'or', groups: [{ id: 'report-dim', op: 'and', conditions: [{ id: 'c1', field: 'locationId', op: 'eq', value: item.dimensionKey }] }] },
      };
    }
    if (item.keyKind === 'text') return { ...base, search: item.label };
    return {
      ...base,
      advanced: { op: 'or', groups: [{ id: 'report-dim', op: 'and', conditions: [{ id: 'c1', field: 'locationId', op: 'empty' }] }] },
    };
  }

  // account
  if (item.keyKind === 'id') return { ...base, accountId: item.dimensionKey };
  return {
    ...base,
    advanced: { op: 'or', groups: [{ id: 'report-dim', op: 'and', conditions: [{ id: 'c1', field: 'accountId', op: 'empty' }] }] },
  };
}
