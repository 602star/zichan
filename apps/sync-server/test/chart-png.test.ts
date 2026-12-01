import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { renderBarGroupsPng, renderDonutPng } from '../src/chart-png.js';
import { buildMessage, extractInlineImages } from '../src/smtp-client.js';
import { renderReportHtml } from '../src/user-reports.js';

function decode(png: Buffer): { width: number; height: number; pixel: (x: number, y: number) => number[] } {
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  let offset = 8;
  const data: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.subarray(offset + 4, offset + 8).toString('ascii');
    if (type === 'IDAT') data.push(png.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * 4 + 1;
  return {
    width,
    height,
    pixel: (x, y) => [...raw.subarray(y * stride + 1 + x * 4, y * stride + 1 + x * 4 + 4)],
  };
}

describe('server-side chart PNGs', () => {
  it('draws an anti-aliased donut with a transparent hole and soft edge', () => {
    const png = decode(renderDonutPng([{ weight: 1, color: '#2b6079' }, { weight: 1, color: '#a0793d' }], { size: 100, scale: 1 }));
    expect([png.width, png.height]).toEqual([100, 100]);
    expect(png.pixel(50, 50)[3]).toBe(0); // 圆环中心是透明的洞
    expect(png.pixel(85, 50)).toEqual([0x2b, 0x60, 0x79, 255]); // 3 点钟方向在第一段内（0°–180°）
    expect(png.pixel(15, 50)).toEqual([0xa0, 0x79, 0x3d, 255]);
    // 沿 45° 外缘扫一遍：必须出现部分透明的过渡像素，而不是非黑即白的硬边。
    const edge = Array.from({ length: 100 }, (_, x) => png.pixel(x, Math.round(x * 0.5))[3]);
    expect(edge.some((alpha) => alpha > 0 && alpha < 255)).toBe(true);
  });

  it('leaves a transparent gap between slices but not around a single slice', () => {
    const two = decode(renderDonutPng([{ weight: 1, color: '#2b6079' }, { weight: 1, color: '#a0793d' }], { size: 100, scale: 2 }));
    // 12 点钟方向的分界线正上方（中环半径处）应是缝。
    expect(two.pixel(100, 40)[3]).toBeLessThan(255);
    const one = decode(renderDonutPng([{ weight: 1, color: '#2b6079' }], { size: 100, scale: 2 }));
    expect(one.pixel(100, 40)[3]).toBe(255);
  });

  it('draws bars on a shared scale with a baseline', () => {
    const png = decode(renderBarGroupsPng([
      { bars: [{ value: 100, color: '#2b6079' }, { value: 50, color: '#a72f24' }] },
      { bars: [{ value: 25, color: '#2b6079' }, { value: 0, color: '#a72f24' }] },
    ], { width: 200, height: 100, scale: 1 }));
    expect(png.pixel(100, 99)[3]).toBe(255); // 基线
    expect(png.pixel(30, 10)[3]).toBe(255); // 第一组最高柱
    expect(png.pixel(150, 10)[3]).toBe(0); // 第二组的矮柱不会冲到顶部
  });

  it('inlines report charts as cid parts so mail clients do not block them', () => {
    const html = renderReportHtml({
      kind: 'weekly',
      period: { kind: 'weekly', from: '2026-11-23', to: '2026-11-29', label: '本周', periodKey: 'w' },
      previousPeriod: { kind: 'weekly', from: '2026-11-16', to: '2026-11-22', label: '上周', periodKey: 'p' },
      privacyMode: false,
      isEmpty: false,
      totalTransactionCount: 3,
      otherCurrencies: [],
      primaryCurrency: {
        assetId: 'cny', assetCode: 'CNY', symbol: '¥', decimals: 2,
        income: '1000.00', expense: '300.00', net: '700.00', savingsRatePercent: '70',
        transactionCount: 3, activeDays: 2, previousIncome: '800.00', previousExpense: '400.00',
        expenseDelta: '-100.00', expenseDeltaPercent: '-25',
        topCategories: [
          { categoryId: 'a', categoryName: '餐饮', amount: '200.00', sharePercent: '66.7' },
          { categoryId: 'b', categoryName: '交通', amount: '60.00', sharePercent: '20.0' },
        ],
        topExpenses: [],
      },
    });
    expect(html).toContain('alt="支出分类占比环形图"');
    expect(html).toContain('alt="上一周期与本周期的收入、支出对比柱状图"');
    const { html: rewritten, images } = extractInlineImages(html);
    expect(images).toHaveLength(2);
    expect(rewritten).not.toContain('data:image/png');
    for (const image of images) expect(rewritten).toContain(`src="cid:${image.cid}"`);

    const message = buildMessage({
      from: 'a@example.com', to: ['b@example.com'], subject: '周报', body: '正文', html,
      messageId: '<id@zichan>', date: 'Mon, 01 Dec 2026 00:00:00 GMT',
    });
    expect(message).toContain('multipart/related');
    expect(message.match(/Content-Type: image\/png/g)).toHaveLength(2);
    expect(message.match(/Content-ID: </g)).toHaveLength(2);
  });

  it('skips the comparison chart in privacy mode because bar heights leak amounts', () => {
    const html = renderReportHtml({
      kind: 'weekly',
      period: { kind: 'weekly', from: 'a', to: 'b', label: '本周', periodKey: 'w' },
      previousPeriod: { kind: 'weekly', from: 'a', to: 'b', label: '上周', periodKey: 'p' },
      privacyMode: true,
      isEmpty: false,
      totalTransactionCount: 1,
      otherCurrencies: [],
      primaryCurrency: {
        assetId: 'cny', assetCode: 'CNY', symbol: '¥', decimals: 2,
        income: '1000.00', expense: '300.00', net: '700.00', savingsRatePercent: null,
        transactionCount: 1, activeDays: 1, previousIncome: '800.00', previousExpense: '400.00',
        expenseDelta: '0', expenseDeltaPercent: null, topCategories: [], topExpenses: [],
      },
    });
    expect(html).not.toContain('对比柱状图');
  });
});
