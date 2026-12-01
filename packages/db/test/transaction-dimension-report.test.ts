import { describe, expect, it } from 'vitest';
import { newId } from '@zichan/core';
import { saveTransactionAggregate } from '../src/index.js';
import { openLedger } from '../src/node.js';

describe('多维度报表与补贴聚合查询', () => {
  it('按标签/商户/地点/账户聚合，并将退款归属冲减到原支出的维度', async () => {
    const store = await openLedger(':memory:');
    try {
      const cny = await store.assets.put({
        id: 'cny', createdAt: '', updatedAt: '', version: 1, isDeleted: false,
        name: '人民币', code: 'CNY', type: 'fiat', symbol: '¥', decimals: 2, isActive: true,
      });
      const acc = await store.accounts.put({
        id: 'acc-1', createdAt: '', updatedAt: '', version: 1, isDeleted: false,
        name: '招行储蓄卡', kind: 'bank', isActive: true,
      });
      const payee = await store.payees.put({
        id: 'payee-1', createdAt: '', updatedAt: '', version: 1, isDeleted: false,
        name: '山姆会员商店', isActive: true,
      });
      const loc = await store.transactionLocations.put({
        id: 'loc-1', createdAt: '', updatedAt: '', version: 1, isDeleted: false,
        name: '高新店', isActive: true,
      });
      const tag = await store.transactionTags.put({
        id: 'tag-1', createdAt: '', updatedAt: '', version: 1, isDeleted: false,
        name: '周末采购', groupName: '生活', isActive: true,
      });

      const { transaction: tx1 } = await saveTransactionAggregate(store, {
        transaction: {
          id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false,
          date: '2026-12-01', type: 'expense', category: 'supermarket_shopping',
          amount: '18.63', amountExpression: '20-1.37', grossAmount: '20', subsidyAmount: '1.37',
          assetId: cny.id, accountId: acc.id, payeeId: payee.id, locationId: loc.id, tagIds: [tag.id],
          status: 'cleared', recordState: 'active',
        },
      });

      // Refund without repeating tags/payee/location should still offset the original expense's dimensions.
      await saveTransactionAggregate(store, {
        transaction: {
          id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false,
          date: '2026-12-02', type: 'refund', category: 'supermarket_shopping',
          amount: '5.00', assetId: cny.id, accountId: acc.id, refundForId: tx1.id,
          refundAppliedAmount: '5.00', refundAppliedAssetId: cny.id,
          refundAttributionMode: 'original_date', refundEffectDate: '2026-12-01',
          originalDateSnapshot: '2026-12-01', originalAmountSnapshot: '18.63',
          status: 'cleared', recordState: 'active',
        },
      });

      const byTag = await store.transactionDimensionAggregate({ dimension: 'tag', from: '2026-12-01', to: '2026-12-31' });
      expect(byTag).toEqual([{
        dimensionKey: tag.id,
        keyKind: 'id',
        label: '周末采购',
        groupName: '生活',
        reportAssetId: cny.id,
        direction: 'expense',
        amounts: ['18.63', '-5'],
        count: 2,
      }]);

      const byPayee = await store.transactionDimensionAggregate({ dimension: 'payee', from: '2026-12-01', to: '2026-12-31' });
      expect(byPayee).toHaveLength(1);
      expect(byPayee[0]).toMatchObject({ dimensionKey: payee.id, label: '山姆会员商店', amounts: ['18.63', '-5'], count: 2 });

      const byLocation = await store.transactionDimensionAggregate({ dimension: 'location', from: '2026-12-01', to: '2026-12-31' });
      expect(byLocation[0]).toMatchObject({ dimensionKey: loc.id, label: '高新店', amounts: ['18.63', '-5'], count: 2 });

      const byAccount = await store.transactionDimensionAggregate({ dimension: 'account', from: '2026-12-01', to: '2026-12-31' });
      expect(byAccount[0]).toMatchObject({ dimensionKey: acc.id, label: '招行储蓄卡', amounts: ['18.63', '-5'], count: 2 });

      const subsidies = await store.transactionSubsidyAggregate({ from: '2026-12-01', to: '2026-12-31' });
      expect(subsidies).toEqual([{
        assetId: cny.id,
        subsidyAmounts: ['1.37'],
        grossAmounts: ['20'],
        count: 1,
      }]);
    } finally {
      await store.close();
    }
  });
});
