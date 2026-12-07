import { describe, expect, it } from 'vitest';
import { defaultFixedFilters, emptyFixedWorkspace } from '@zichan/core';
import { makeSnapshot } from './fixtures.js';
import { buildFixed } from '../src/selectors/fixed.js';
import { filterFixedInventory, fixedInventoryCsv, fixedInventoryTable, summarizeFixedInventory } from '../src/selectors/fixed-inventory.js';
import { fixedAssetForm } from '../src/forms.js';

describe('物品清单筛选与导出', () => {
  it('combines year, location descendants, category and status without conflating stored items with active items', () => {
    const snap = makeSnapshot();
    const preferences = { ...emptyFixedWorkspace(), locations: [{ id: 'home', name: '家' }, { id: 'room', name: '卧室', parentId: 'home' }] };
    snap.setting!.fixedAssetWorkspaceJson = JSON.stringify(preferences);
    const item = snap.fixedAssets[0]!;
    item.storageLocationId = 'room'; item.status = 'stored'; item.purchaseDate = '2024-06-15';
    const rows = buildFixed(snap, '2026-11-16');
    const filters = { ...defaultFixedFilters(), year: '2024', locationId: 'home', categoryId: item.categoryId, status: 'stored' as const };
    expect(filterFixedInventory(rows, filters, preferences).map((row) => row.id)).toContain(item.id);
    const parentId = snap.fixedAssetCategories.find((row) => row.id === item.categoryId)?.parentId;
    if (parentId) {
      expect(filterFixedInventory(rows, { ...filters, categoryId: parentId }, preferences).map((row) => row.id)).toContain(item.id);
    }
    expect(filterFixedInventory(rows, { ...filters, status: 'active' }, preferences).map((row) => row.id)).not.toContain(item.id);
    expect(filterFixedInventory(rows, { ...filters, year: '2025' }, preferences).map((row) => row.id)).not.toContain(item.id);
    const orphan = { ...rows[0]!, id: 'part-with-archived-host', isComponent: true, costOwnerId: 'archived-host' };
    expect(filterFixedInventory([orphan], defaultFixedFilters(), preferences)).toHaveLength(1);
  });
  it('uses the same disposed statuses for filtering and labels even for legacy records without a terminal event', () => {
    const snap = makeSnapshot(); const item = snap.fixedAssets[0]!; item.status = 'scrapped';
    const rows = buildFixed(snap, '2026-11-16');
    const filtered = filterFixedInventory(rows, { ...defaultFixedFilters(), status: 'terminal' }, emptyFixedWorkspace());
    expect(filtered.find((row) => row.id === item.id)?.status).toBe('已报废');
  });
  it('hides archived records without changing their costs and exposes them in the archive view', () => {
    const snap = makeSnapshot(); const item = snap.fixedAssets[0]!;
    const before = buildFixed(snap, '2026-11-16').find((row) => row.id === item.id)!;
    item.archivedAt = '2026-11-16T00:00:00Z';
    const rows = buildFixed(snap, '2026-11-16');
    expect(rows.find((row) => row.id === item.id)?.net).toBe(before.net);
    expect(filterFixedInventory(rows, defaultFixedFilters(), emptyFixedWorkspace()).map((row) => row.id)).not.toContain(item.id);
    expect(filterFixedInventory(rows, defaultFixedFilters(), emptyFixedWorkspace(), true).map((row) => row.id)).toContain(item.id);
  });
  it('marks incomplete dates and protects spreadsheet cells from formulas', () => {
    const snap = makeSnapshot(); const item = snap.fixedAssets[0]!;
    item.name = '=HYPERLINK("evil")'; item.purchaseDatePrecision = 'year'; item.purchaseDate = '2024-01-01';
    const rows = buildFixed(snap, '2026-11-16');
    expect(rows.find((row) => row.id === item.id)?.perDay).toBeUndefined();
    const csv = fixedInventoryCsv(rows);
    expect(csv).toContain("'=HYPERLINK"); expect(csv).toContain('2024 年（日期未补）'); expect(csv).toContain('日期不足');
  });
  it('accepts year-only registration but rejects funding until the date is known', () => {
    const snap = makeSnapshot(); const spec = fixedAssetForm(snap);
    const values = { purchaseDatePrecision: 'year', purchaseYear: '2024', purchaseAmount: '100', cashflowMode: 'record_only' };
    expect(spec.fromValues(values).purchaseDate).toBe('2024-01-01');
    expect(spec.validate?.({ ...values, cashflowMode: 'create_transaction' })).toMatchObject({ purchaseDatePrecision: expect.stringContaining('不能关联资金') });
  });

  it('shows detached components in the main inventory while preventing double-counting of bundled parts', () => {
    const snap = makeSnapshot();
    const host = buildFixed(snap, '2026-11-16')[0]!;
    const installedPart = { ...host, id: 'part-installed', name: '已装内存', isComponent: true, installedHostId: host.id, costOwnerId: host.id, invested: '500', recovered: '0', net: '500' };
    const detachedPaidPart = { ...host, id: 'part-detached-paid', name: '拆下固态', isComponent: true, installedHostId: undefined, costOwnerId: undefined, invested: '800', recovered: '0', net: '800' };
    const detachedBundledPart = { ...host, id: 'part-detached-bundled', name: '拆下原配内存', isComponent: true, installedHostId: undefined, costOwnerId: host.id, costOwner: host.name, invested: '0', recovered: '200', net: '-200' };

    const visible = filterFixedInventory([host, installedPart, detachedPaidPart, detachedBundledPart], defaultFixedFilters(), emptyFixedWorkspace());
    expect(visible.map((row) => row.id)).toEqual([host.id, 'part-detached-bundled', 'part-detached-paid']);

    const summary = summarizeFixedInventory(visible);
    expect(summary.totalNet).toBe(String(Number(host.net) + 800));
  });

  it('preserves negative net cost and daily unit cost when an item is sold for more than total spend', () => {
    const snap = makeSnapshot();
    const item = snap.fixedAssets[0]!;
    item.purchaseDate = '2023-09-24';
    item.purchaseDatePrecision = 'day';
    item.status = 'sold';
    const cny = snap.assets.find((asset) => asset.code === 'CNY') ?? snap.assets[0]!;
    item.baseCurrencyAssetId = cny.id;
    snap.fixedEvents = [
      {
        id: 'evt-buy', createdAt: '2023-09-24T00:00:00Z', updatedAt: '2023-09-24T00:00:00Z', version: 1, isDeleted: false,
        fixedAssetId: item.id, type: 'purchase', date: '2023-09-24', amountBase: '900',
      },
      {
        id: 'evt-sale', createdAt: '2024-04-03T00:00:00Z', updatedAt: '2024-04-03T00:00:00Z', version: 1, isDeleted: false,
        fixedAssetId: item.id, type: 'sale', date: '2024-04-03', amountBase: '985',
      },
    ];
    snap.fixedUsageMetrics = [];
    snap.fixedUsageLogs = [];
    snap.fixedConsumables = [];
    const rows = buildFixed(snap, '2026-12-07').filter((row) => row.id === item.id);
    expect(rows[0]?.net).toBe('-85');
    expect(rows[0]?.days).toBe(193);
    const table = fixedInventoryTable(rows);
    expect(table.rows[0]?.[5]?.v).toBe('-85');
    expect(table.rows[0]?.[8]?.v).toBe(`−${cny.symbol}0.44 / 天`);
    const summary = summarizeFixedInventory(rows);
    expect(summary.totalNet).toBe('-85');
    expect(summary.perItemDay?.startsWith('-0.44')).toBe(true);
  });
});
