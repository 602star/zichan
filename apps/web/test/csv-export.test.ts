import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { billsToCsv, conversionsToCsv, escapeCsvCell, gameRecordsToCsv, transactionsToCsv } from '../src/csv-export.js';

const WEB_SRC = new URL('../src/', import.meta.url);

const walk = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((entry) => (entry.isDirectory() ? walk(new URL(`${entry.name}/`, dir)) : [new URL(entry.name, dir)]));

describe('CSV export helpers', () => {
  it('escapes quotes and neutralizes spreadsheet formulas while keeping negative numbers numeric', () => {
    expect(escapeCsvCell('-128.50')).toBe('"-128.50"');
    expect(escapeCsvCell('=SUM(A1:A2)')).toBe(`"'=SUM(A1:A2)"`);
    expect(escapeCsvCell('+cmd|calc')).toBe(`"'+cmd|calc"`);
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
  });

  it('exports transactions, bills, and game records with UTF-8 BOM and CRLF rows', () => {
    const txCsv = transactionsToCsv([
      {
        date: '2026-12-05',
        time: '12:30',
        typeLabel: '支出',
        categoryLabel: '餐饮',
        amount: '-45.00',
        assetCode: 'CNY',
        accountName: '招商银行',
        payeeName: '食堂',
        description: '午饭',
        statusLabel: '已入账',
        tags: '日常',
        location: '公司',
        note: '',
      },
    ]);
    expect(txCsv.startsWith('\uFEFF')).toBe(true);
    expect(txCsv.split('\r\n')).toHaveLength(2);
    expect(txCsv).toContain('"-45.00","CNY"');

    const billCsv = billsToCsv([
      { name: '房租', typeLabel: '支出', categoryLabel: '住房', amount: '3500 CNY', nextDate: '2027-01-01', statusLabel: '待处理' },
    ]);
    expect(billCsv).toContain('"房租","支出","住房","3500 CNY","2027-01-01","待处理"');

    const gameCsv = gameRecordsToCsv([
      {
        date: '2026-07-16',
        seasonName: 'SS12 · 明月赛季',
        accountName: '统一',
        typeLabel: '提现',
        item: '',
        nativeAmount: '',
        reportAmount: '343.47',
        reportCurrencyCode: 'CNY',
        note: '',
      },
    ]);
    expect(gameCsv).toContain('"SS12 · 明月赛季"');
    expect(gameCsv).toContain('"343.47","CNY"');

    const convertCsv = conversionsToCsv([
      {
        date: '2026-12-05',
        time: '10:15',
        typeLabel: '买入',
        path: 'CNY → BTC',
        title: '定投 BTC',
        result: '+0.01 BTC',
        deltaLabel: '投入',
        delta: '-6500 CNY',
        stepCount: 1,
        note: '',
      },
    ]);
    expect(convertCsv.startsWith('\uFEFF')).toBe(true);
    expect(convertCsv).toContain(`"CNY → BTC","定投 BTC","'+0.01 BTC"`);
  });

  it('keeps apps/web/src free of blocking window.confirm/alert/prompt calls', () => {
    const offenders: string[] = [];
    for (const file of walk(WEB_SRC)) {
      if (!/\.tsx?$/.test(file.pathname)) continue;
      const text = readFileSync(file, 'utf8');
      if (/\bwindow\.(confirm|alert|prompt)\s*\(/.test(text)) {
        offenders.push(file.pathname.slice(file.pathname.indexOf('apps/web/src/')));
      }
    }
    expect(offenders).toEqual([]);
  });
});
