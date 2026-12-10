import { describe, expect, it } from 'vitest';
import type { Account, Asset, Category, Payee, Transaction, TransactionLocation, TransactionTag } from '@zichan/core';
import { buildLedgerReportDigest } from '@zichan/core/reports';
import {
  parseUserNotificationPreferences,
  renderReportHtml,
  renderReportPlainText,
} from '../src/user-reports.js';

const base = { createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', version: 1, isDeleted: false };
const cny: Asset = { ...base, id: 'cny', name: '人民币', code: 'CNY', type: 'fiat', symbol: '¥', decimals: 2, isActive: true };
const cat: Category = { ...base, id: 'groceries', name: '买菜食材', type: 'expense', isActive: true };
const payee: Payee = { ...base, id: 'p1', name: '山姆会员商店', isActive: true };
const tag: TransactionTag = { ...base, id: 't1', name: '周末采购', groupName: '生活', isActive: true };
const loc: TransactionLocation = { ...base, id: 'l1', name: '高新店', isActive: true };
const acc: Account = { ...base, id: 'a1', name: '招行卡', kind: 'bank', isActive: true };

const txs: Transaction[] = [
  {
    ...base,
    id: 'tx-1',
    date: '2026-12-01',
    type: 'expense',
    category: 'groceries',
    amount: '18.63',
    amountExpression: '20-1.37',
    grossAmount: '20',
    subsidyAmount: '1.37',
    assetId: 'cny',
    accountId: 'a1',
    payeeId: 'p1',
    locationId: 'l1',
    tagIds: ['t1'],
    description: '生鲜水果',
    status: 'cleared',
    recordState: 'active',
  },
  {
    ...base,
    id: 'tx-refund',
    date: '2026-12-02',
    type: 'refund',
    category: 'groceries',
    amount: '3.63',
    assetId: 'cny',
    accountId: 'a1',
    refundForId: 'tx-1',
    refundAppliedAmount: '3.63',
    refundAppliedAssetId: 'cny',
    refundAttributionMode: 'original_date',
    refundEffectDate: '2026-12-01',
    originalDateSnapshot: '2026-12-01',
    originalAmountSnapshot: '18.63',
    status: 'cleared',
    recordState: 'active',
  },
];

describe('邮件报告多维度统计、补贴与隐私明细开关', () => {
  it('日报仅展示支付补贴条，不展开商户/标签/地点/账户排行', () => {
    const digest = buildLedgerReportDigest({
      kind: 'daily',
      period: { key: '2026-12-01', label: '2026-12-01 日报', from: '2026-12-01', to: '2026-12-01', mode: 'daily' },
      previousPeriod: { key: '2026-11-30', label: '前日', from: '2026-11-30', to: '2026-11-30', mode: 'daily' },
      transactions: txs,
      categories: [cat],
      assets: [cny],
      payees: [payee],
      tags: [tag],
      locations: [loc],
      accounts: [acc],
    });
    expect(digest.primaryCurrency.subsidyTotal).toBe('1.37');
    expect(digest.primaryCurrency.subsidyGrossTotal).toBe('20.00');
    expect(digest.primaryCurrency.subsidyCount).toBe(1);

    const { text } = renderReportPlainText(digest);
    const html = renderReportHtml(digest);
    expect(text).toContain('本期支付补贴：¥1.37');
    expect(text).not.toContain('常用商户 Top 5');
    expect(html).toContain('本期累计支付补贴 ¥1.37');
    expect(html).not.toContain('常用商户 Top 5');
  });

  it('周报展示商户、分组标签、地点、账户排行，并按原单冲减退款', () => {
    const digest = buildLedgerReportDigest({
      kind: 'weekly',
      period: { key: '2026-W49', label: '2026 第 49 周周报', from: '2026-11-30', to: '2026-12-06', mode: 'weekly' },
      previousPeriod: { key: '2026-W48', label: '上周', from: '2026-11-23', to: '2026-11-29', mode: 'weekly' },
      transactions: txs,
      categories: [cat],
      assets: [cny],
      payees: [payee],
      tags: [tag],
      locations: [loc],
      accounts: [acc],
    });

    expect(digest.primaryCurrency.topPayees[0]).toMatchObject({ label: '山姆会员商店', amount: '15.00', count: 2 });
    expect(digest.primaryCurrency.topTags[0]).toMatchObject({ label: '周末采购', groupName: '生活', amount: '15.00' });
    expect(digest.primaryCurrency.topLocations[0]).toMatchObject({ label: '高新店', amount: '15.00' });
    expect(digest.primaryCurrency.topAccounts[0]).toMatchObject({ label: '招行卡', amount: '15.00' });

    const { text } = renderReportPlainText(digest);
    const html = renderReportHtml(digest);
    expect(text).toContain('常用商户 Top 5');
    expect(text).toContain('山姆会员商店：¥15.00');
    expect(text).toContain('生活 / 周末采购：¥15.00');
    expect(text).toContain('高新店：¥15.00');
    expect(text).toContain('招行卡：¥15.00');
    expect(html).toContain('生活 / 周末采购');
    expect(html).toContain('含补贴 ¥1.37');
  });

  it('隐私脱敏开启且勾选隐藏明细时，同时打码金额并隐藏商户/标签/地点/账户与交易标题', () => {
    const prefs = parseUserNotificationPreferences({ privacyMode: true, privacyMaskDetails: true });
    expect(prefs.privacyMode).toBe(true);
    expect(prefs.privacyMaskDetails).toBe(true);

    const digest = buildLedgerReportDigest({
      kind: 'monthly',
      period: { key: '2026-12', label: '2026-12 月报', from: '2026-12-01', to: '2026-12-31', mode: 'calendar' },
      previousPeriod: { key: '2026-11', label: '上月', from: '2026-11-01', to: '2026-11-30', mode: 'calendar' },
      transactions: txs,
      categories: [cat],
      assets: [cny],
      payees: [payee],
      tags: [tag],
      locations: [loc],
      accounts: [acc],
      privacyMode: true,
      privacyMaskDetails: true,
    });

    const { text } = renderReportPlainText(digest);
    const html = renderReportHtml(digest);
    expect(text).toContain('****');
    expect(text).not.toContain('山姆会员商店');
    expect(text).not.toContain('周末采购');
    expect(text).not.toContain('高新店');
    expect(text).not.toContain('招行卡');
    expect(text).not.toContain('生鲜水果');
    expect(html).not.toContain('山姆会员商店');
    expect(html).not.toContain('生鲜水果');
    expect(html).toContain('隐私明细隐藏已开启');
  });

  it('可独立于金额脱敏单独开启隐藏商户、地点、标签、账户与交易标题', () => {
    const prefs = parseUserNotificationPreferences({ privacyMode: false, privacyMaskDetails: true });
    expect(prefs.privacyMode).toBe(false);
    expect(prefs.privacyMaskDetails).toBe(true);

    const digest = buildLedgerReportDigest({
      kind: 'monthly',
      period: { key: '2026-12', label: '2026-12 月报', from: '2026-12-01', to: '2026-12-31', mode: 'calendar' },
      previousPeriod: { key: '2026-11', label: '上月', from: '2026-11-01', to: '2026-11-30', mode: 'calendar' },
      transactions: txs,
      categories: [cat],
      assets: [cny],
      payees: [payee],
      tags: [tag],
      locations: [loc],
      accounts: [acc],
      privacyMode: false,
      privacyMaskDetails: true,
    });

    const { text } = renderReportPlainText(digest);
    const html = renderReportHtml(digest);
    expect(text).toContain('¥15.00');
    expect(text).not.toContain('****');
    expect(text).not.toContain('山姆会员商店');
    expect(text).not.toContain('周末采购');
    expect(text).not.toContain('高新店');
    expect(text).not.toContain('招行卡');
    expect(text).not.toContain('生鲜水果');
    expect(html).toContain('¥15.00');
    expect(html).not.toContain('山姆会员商店');
    expect(html).not.toContain('高新店');
    expect(html).toContain('隐私明细隐藏已开启');
  });
});
