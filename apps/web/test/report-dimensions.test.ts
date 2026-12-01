import { describe, expect, it } from 'vitest';
import { D } from '@zichan/core';
import type { TransactionDimensionAggregateRow, TransactionSubsidyAggregateRow } from '@zichan/db';
import {
  buildDimensionBreakdown,
  buildDimensionDrillPreset,
  buildSubsidySummary,
} from '../src/selectors/report-dimensions.js';

const mockCurrency = {
  code: 'CNY',
  decimals: 2,
  toReport: (value: string | number | ReturnType<typeof D>, assetId: string) => {
    if (assetId === 'CNY') return D(value);
    if (assetId === 'USD') return D(value).times(7);
    return undefined;
  },
  missingCodes: () => [],
};

describe('报表多维度汇总选择器', () => {
  it('按标签汇总时显示 分组 / 标签名，并以区间总支出为分母计算重叠标签占比', () => {
    const rows: TransactionDimensionAggregateRow[] = [
      { dimensionKey: 't1', keyKind: 'id', label: '日本旅行', groupName: '项目', reportAssetId: 'CNY', direction: 'expense', amounts: ['300', '-50'], count: 2 },
      { dimensionKey: 't2', keyKind: 'id', label: '代购', groupName: '报销', reportAssetId: 'CNY', direction: 'expense', amounts: ['200'], count: 1 },
      { dimensionKey: '__empty__', keyKind: 'empty', label: '未打标签', reportAssetId: 'CNY', direction: 'expense', amounts: ['100'], count: 1 },
    ];
    // Suppose actual period total expense is 400 (because one 150 expense had both tags)
    const vm = buildDimensionBreakdown('tag', rows, mockCurrency, '400');
    expect(vm.items.map((item) => [item.displayLabel, item.expense, item.expenseShare])).toEqual([
      ['项目 / 日本旅行', '250.00', 62.5],
      ['报销 / 代购', '200.00', 50],
      ['未打标签', '100.00', 25],
    ]);
    expect(vm.table.headers[0]).toBe('标签');
    expect(vm.table.rows).toHaveLength(3);
  });

  it('精确汇总多币种支付补贴与订单应付合计', () => {
    const rows: TransactionSubsidyAggregateRow[] = [
      { assetId: 'CNY', subsidyAmounts: ['1.37', '0.63'], grossAmounts: ['20', '10'], count: 2 },
      { assetId: 'USD', subsidyAmounts: ['1'], grossAmounts: ['10'], count: 1 },
    ];
    expect(buildSubsidySummary(rows, mockCurrency)).toEqual({
      totalSubsidy: '9.00',
      totalGross: '100.00',
      count: 3,
      unconvertedCount: 0,
    });
  });

  it('为各维度生成可直达流水页的筛选预设', () => {
    const range = { preset: 'this_month' as const, from: '2026-12-01', to: '2026-12-31' };
    expect(buildDimensionDrillPreset('tag', { dimensionKey: 't1', keyKind: 'id', label: '日本旅行' }, range)).toMatchObject({
      tagId: 't1',
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
    });
    expect(buildDimensionDrillPreset('payee', { dimensionKey: '山姆', keyKind: 'text', label: '山姆' }, range)).toMatchObject({
      search: '山姆',
    });
    expect(buildDimensionDrillPreset('location', { dimensionKey: 'loc-1', keyKind: 'id', label: '公司' }, range).advanced?.groups[0]?.conditions[0]).toMatchObject({
      field: 'locationId',
      op: 'eq',
      value: 'loc-1',
    });
    expect(buildDimensionDrillPreset('account', { dimensionKey: 'acc-1', keyKind: 'id', label: '招商银行' }, range)).toMatchObject({
      accountId: 'acc-1',
    });
  });
});
