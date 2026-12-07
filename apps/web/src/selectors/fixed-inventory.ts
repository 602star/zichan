import { addDays, D, fixedLocationContains, heldDays, safeDiv, type FixedInventoryFilters, type FixedWorkspacePreferences } from '@zichan/core';
import type { FixedCardVM } from './fixed.js';
import type { Table } from './reports.js';
import { netMoney } from '../format.js';

export interface FixedInventorySummary {
  count: number;
  activeCount: number;
  storedCount: number;
  disposedCount: number;
  attentionCount: number;
  mixedCurrency: boolean;
  currencyCode?: string;
  currencySymbol?: string;
  totalInvested?: string;
  totalRecovered?: string;
  totalNet?: string;
  datedCount: number;
  totalItemDays: number;
  spanDays: number;
  /** Weighted average holding cost across dated items: sum(net) / sum(heldDays), in currency / item / day. */
  perItemDay?: string;
  /** Overall daily cost across the calendar span of dated items: sum(net) / spanDays, in currency / day. */
  overallPerDay?: string;
}

export function summarizeFixedInventory(items: FixedCardVM[]): FixedInventorySummary {
  const activeCount = items.filter((item) => item.raw.status === 'active').length;
  const storedCount = items.filter((item) => item.raw.status === 'stored').length;
  const disposedCount = items.filter((item) => ['sold', 'scrapped', 'retired', 'gifted'].includes(item.raw.status)).length;
  const attentionCount = items.filter((item) => item.reminders.length > 0 || item.consumables.some((row) => row.needsAttention)).length;
  const currencies = [...new Set(items.map((item) => item.currencyCode).filter(Boolean))];
  if (items.length === 0 || currencies.length > 1) {
    return {
      count: items.length,
      activeCount,
      storedCount,
      disposedCount,
      attentionCount,
      mixedCurrency: currencies.length > 1,
      datedCount: 0,
      totalItemDays: 0,
      spanDays: 0,
    };
  }
  const itemIds = new Set(items.map((item) => item.id));
  const billable = items.filter((item) => !(item.isComponent && item.costOwnerId && itemIds.has(item.costOwnerId)));
  const currencyCode = currencies[0];
  const currencySymbol = items[0]?.currencySymbol ?? currencyCode ?? '';
  const totalInvested = billable.reduce((acc, item) => acc.plus(item.invested), D(0));
  const totalRecovered = billable.reduce((acc, item) => acc.plus(item.recovered), D(0));
  const totalNet = billable.reduce((acc, item) => acc.plus(item.net), D(0));
  const dated = billable.filter((item): item is FixedCardVM & { days: number } => item.days !== undefined && item.days > 0);
  if (dated.length === 0) {
    return {
      count: items.length,
      activeCount,
      storedCount,
      disposedCount,
      attentionCount,
      mixedCurrency: false,
      currencyCode,
      currencySymbol,
      totalInvested: totalInvested.toString(),
      totalRecovered: totalRecovered.toString(),
      totalNet: totalNet.toString(),
      datedCount: 0,
      totalItemDays: 0,
      spanDays: 0,
    };
  }
  const datedNet = dated.reduce((acc, item) => acc.plus(item.net), D(0));
  const totalItemDays = dated.reduce((acc, item) => acc + item.days, 0);
  let minStart = dated[0]!.raw.activatedDate ?? dated[0]!.raw.purchaseDate;
  let maxEnd = addDays(minStart, dated[0]!.days - 1);
  for (const item of dated.slice(1)) {
    const start = item.raw.activatedDate ?? item.raw.purchaseDate;
    const end = addDays(start, item.days - 1);
    if (start < minStart) minStart = start;
    if (end > maxEnd) maxEnd = end;
  }
  const spanDays = heldDays(minStart, maxEnd);
  return {
    count: items.length,
    activeCount,
    storedCount,
    disposedCount,
    attentionCount,
    mixedCurrency: false,
    currencyCode,
    currencySymbol,
    totalInvested: totalInvested.toString(),
    totalRecovered: totalRecovered.toString(),
    totalNet: totalNet.toString(),
    datedCount: dated.length,
    totalItemDays,
    spanDays,
    perItemDay: safeDiv(datedNet, totalItemDays).toString(),
    overallPerDay: safeDiv(datedNet, spanDays).toString(),
  };
}

export function filterFixedInventory(items: FixedCardVM[], filters: FixedInventoryFilters, preferences: FixedWorkspacePreferences, archivedOnly = false): FixedCardVM[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return items.filter((item) => {
    if (Boolean(item.raw.archivedAt) !== archivedOnly) return false;
    if (!archivedOnly && item.isComponent && item.installedHostId && items.some((owner) => owner.id === item.installedHostId)) return false;
    if (filters.status === 'terminal' && !['sold', 'scrapped', 'retired', 'gifted'].includes(item.raw.status) || filters.status === 'active' && item.raw.status !== 'active'
      || filters.status === 'stored' && item.raw.status !== 'stored') return false;
    if (filters.categoryId !== 'all' && item.raw.categoryId !== filters.categoryId && item.categoryParentId !== filters.categoryId) return false;
    if (filters.year !== 'all' && item.raw.purchaseDate.slice(0, 4) !== filters.year) return false;
    if (filters.locationId === 'unset' && item.raw.storageLocationId) return false;
    if (!['all', 'unset'].includes(filters.locationId) && !fixedLocationContains(preferences.locations, filters.locationId, item.raw.storageLocationId)) return false;
    if (filters.attentionOnly && !item.reminders.length && !item.consumables.some((row) => row.needsAttention)) return false;
    return !query || [item.name, item.categoryParent, item.category, item.raw.brand, item.raw.model, item.raw.serialNumber, item.raw.barcode, item.locationPath, item.tag].join(' ').toLocaleLowerCase().includes(query);
  }).sort((a, b) => {
    if (filters.sort === 'name') return a.name.localeCompare(b.name, 'zh-CN');
    if (filters.sort === 'net_desc') return a.currencyCode.localeCompare(b.currencyCode) || D(b.net).comparedTo(a.net) || a.id.localeCompare(b.id);
    return (filters.sort === 'oldest' ? a.raw.purchaseDate.localeCompare(b.raw.purchaseDate) : b.raw.purchaseDate.localeCompare(a.raw.purchaseDate)) || a.id.localeCompare(b.id);
  });
}

export function fixedInventoryTable(items: FixedCardVM[]): Table {
  return { headers: ['物品', '分类', '购置日期', '存放位置', '币种', '累计净投入', '参考现值', '持有天数', '单位净投入', '状态'],
    rows: items.map((item) => {
      const primary = item.metrics.find((metric) => metric.raw.isPrimary) ?? item.metrics[0];
      return [item.name, `${item.categoryParent} / ${item.category}`, item.raw.purchaseDatePrecision === 'year' ? `${item.raw.purchaseDate.slice(0, 4)} 年（日期未补）` : item.raw.purchaseDate,
        item.locationPath, item.currencyCode, item.net, item.referenceValue ?? '未记录', item.days === undefined ? '日期不足' : String(item.days),
        primary && D(primary.total).gt(0) ? `${netMoney(primary.perUnit, item.currencySymbol)} / ${primary.unitLabel}` : item.perDay === undefined ? '日期不足' : `${netMoney(item.perDay, item.currencySymbol)} / 天`, item.status].map((v) => ({ v }));
    }) };
}

/** Escape spreadsheet formulas as well as CSV punctuation; names and locations are user text. */
export function fixedInventoryCsv(items: FixedCardVM[]): string {
  const table = fixedInventoryTable(items);
  const escape = (value: string) => `"${(/^[\s]*[=+@-]/.test(value) ? "'" : '') + value.replace(/"/g, '""')}"`;
  return '\uFEFF' + [table.headers, ...table.rows.map((row) => row.map((cell) => cell.v))].map((row) => row.map(escape).join(',')).join('\r\n');
}
