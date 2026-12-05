import { D } from '@zichan/core';
import { describe, expect, it } from 'vitest';
import type { FixedCardVM } from '../src/selectors/fixed.js';
import { summarizeFixedInventory } from '../src/selectors/fixed-inventory.js';

function makeItem(overrides: {
  id: string;
  status?: FixedCardVM['raw']['status'];
  purchaseDate: string;
  days?: number;
  invested: string;
  recovered?: string;
  net: string;
  currencyCode?: string;
  currencySymbol?: string;
}): FixedCardVM {
  const currencyCode = overrides.currencyCode ?? 'CNY';
  return {
    id: overrides.id,
    name: overrides.id,
    isComponent: false,
    installedComponents: [],
    category: '电脑',
    categoryParent: '数码电子',
    tag: '',
    sold: overrides.status === 'sold',
    status: overrides.status === 'sold' ? '已出售' : '使用中',
    days: overrides.days,
    perDay: overrides.days ? D(overrides.net).div(overrides.days).toString() : undefined,
    locationPath: '未设置位置',
    reminders: [],
    net: overrides.net,
    invested: overrides.invested,
    recovered: overrides.recovered ?? '0',
    operatingCost: '0',
    estimatedOperatingCost: '0',
    residual: '0',
    currencyCode,
    currencySymbol: overrides.currencySymbol ?? '¥',
    warrantyLabel: '未设置保修',
    warrantyTone: 'muted',
    attachmentCount: 0,
    invoiceCount: 0,
    rows: [],
    raw: {
      id: overrides.id,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      version: 1,
      isDeleted: false,
      name: overrides.id,
      categoryId: 'fixed-electronics-computer',
      purchaseDate: overrides.purchaseDate,
      purchaseDatePrecision: overrides.days === undefined ? 'year' : 'day',
      baseCurrencyAssetId: `asset-${currencyCode}`,
      status: overrides.status ?? 'active',
    },
    metrics: [],
    goals: [],
    consumables: [],
    timeline: [],
  };
}

describe('summarizeFixedInventory', () => {
  it('computes net loss, weighted per-item-day cost, and overall daily cost for a sold item', () => {
    const summary = summarizeFixedInventory([
      makeItem({
        id: 'sold-item',
        status: 'sold',
        purchaseDate: '2026-01-01',
        days: 100,
        invested: '1000',
        recovered: '500',
        net: '500',
      }),
    ]);
    expect(summary.totalInvested).toBe('1000');
    expect(summary.totalRecovered).toBe('500');
    expect(summary.totalNet).toBe('500');
    expect(summary.totalItemDays).toBe(100);
    expect(summary.spanDays).toBe(100);
    expect(D(summary.perItemDay!).toFixed(2)).toBe('5.00');
    expect(D(summary.overallPerDay!).toFixed(2)).toBe('5.00');
  });

  it('distinguishes weighted per-item-day cost from calendar-span overall daily cost across mixed items', () => {
    const summary = summarizeFixedInventory([
      makeItem({
        id: 'sold-camera',
        status: 'sold',
        purchaseDate: '2026-01-01',
        days: 100,
        invested: '1000',
        recovered: '500',
        net: '500',
      }),
      makeItem({
        id: 'active-laptop',
        status: 'active',
        purchaseDate: '2026-01-01',
        days: 365,
        invested: '365',
        net: '365',
      }),
    ]);
    expect(summary.count).toBe(2);
    expect(summary.activeCount).toBe(1);
    expect(summary.disposedCount).toBe(1);
    expect(summary.totalInvested).toBe('1365');
    expect(summary.totalRecovered).toBe('500');
    expect(summary.totalNet).toBe('865');
    expect(summary.totalItemDays).toBe(465);
    expect(summary.spanDays).toBe(365);
    expect(D(summary.perItemDay!).toFixed(2)).toBe('1.86');
    expect(D(summary.overallPerDay!).toFixed(2)).toBe('2.37');
  });

  it('flags mixed currencies instead of summing incompatible monetary values', () => {
    const summary = summarizeFixedInventory([
      makeItem({ id: 'cny', purchaseDate: '2026-01-01', days: 10, invested: '100', net: '100', currencyCode: 'CNY' }),
      makeItem({ id: 'usd', purchaseDate: '2026-01-01', days: 10, invested: '50', net: '50', currencyCode: 'USD', currencySymbol: '$' }),
    ]);
    expect(summary.mixedCurrency).toBe(true);
    expect(summary.totalNet).toBeUndefined();
    expect(summary.perItemDay).toBeUndefined();
    expect(summary.overallPerDay).toBeUndefined();
  });
});
