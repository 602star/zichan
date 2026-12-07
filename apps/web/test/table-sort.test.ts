import { describe, expect, it } from 'vitest';
import { compareDisplayValues, parseSortableDecimal, sortReportRows, toggleTableSort } from '../src/table-sort.js';
import type { Cell } from '../src/selectors/reports.js';

describe('table-sort', () => {
  it('cycles sort direction none -> desc -> asc -> none and resets to desc on a new column', () => {
    const first = toggleTableSort(null, 2);
    expect(first).toEqual({ column: 2, direction: 'desc' });
    const second = toggleTableSort(first, 2);
    expect(second).toEqual({ column: 2, direction: 'asc' });
    expect(toggleTableSort(second, 2)).toBeNull();
    expect(toggleTableSort(second, 5)).toEqual({ column: 5, direction: 'desc' });
  });

  it('parses formatted currency, signed, percentage, and unit-suffixed numbers without misparsing dates', () => {
    expect(parseSortableDecimal('¥1,250.00')?.toString()).toBe('1250');
    expect(parseSortableDecimal('−¥85.00')?.toString()).toBe('-85');
    expect(parseSortableDecimal('+¥0.44 / 天')?.toString()).toBe('0.44');
    expect(parseSortableDecimal('−¥0.44 / 天')?.toString()).toBe('-0.44');
    expect(parseSortableDecimal('193 天')?.toString()).toBe('193');
    expect(parseSortableDecimal('16.4%')?.toString()).toBe('16.4');
    expect(parseSortableDecimal('2026-12-07')).toBeNull();
    expect(parseSortableDecimal('2026-12-07 18:30:00')).toBeNull();
    expect(parseSortableDecimal('未折算')).toBeNull();
  });

  it('sorts numeric values by Decimal magnitude and always pushes empty sentinels to the bottom', () => {
    const rows: Cell[][] = [
      [{ v: 'A' }, { v: '¥20.00' }],
      [{ v: 'B' }, { v: '未折算' }],
      [{ v: 'C' }, { v: '¥100.00' }],
      [{ v: 'D' }, { v: '−¥85.00' }],
    ];
    expect(sortReportRows(rows, { column: 1, direction: 'desc' }).map((row) => row[0]?.v)).toEqual(['C', 'A', 'D', 'B']);
    expect(sortReportRows(rows, { column: 1, direction: 'asc' }).map((row) => row[0]?.v)).toEqual(['D', 'A', 'C', 'B']);
  });

  it('uses reportAmount data when present and sorts ISO dates chronologically', () => {
    expect(compareDisplayValues('2026-01-02', '2026-12-07', 'desc')).toBeGreaterThan(0);
    expect(compareDisplayValues('2026-01-02', '2026-12-07', 'asc')).toBeLessThan(0);
    const rows: Cell[][] = [
      [{ v: '小额' }, { v: 'USD 10', data: { reportAmount: '72.5' } }],
      [{ v: '大额' }, { v: 'CNY 500', data: { reportAmount: '500' } }],
    ];
    expect(sortReportRows(rows, { column: 1, direction: 'desc' }).map((row) => row[0]?.v)).toEqual(['大额', '小额']);
  });
});
