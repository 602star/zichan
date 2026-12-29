import { describe, expect, it } from 'vitest';
import {
  newId,
  parseFixedOperatingCost,
  type Account,
  type Asset,
  type Category,
  type FixedAsset,
  type FixedAssetCategory,
  type FixedAssetConsumable,
  type FixedAssetEvent,
  type Transaction,
} from '@zichan/core';
import {
  checkConsistency,
  saveFixedAssetAcquisition,
  saveFixedAssetConsumable,
  saveFixedAssetEvent,
  saveTransaction,
  saveTransactionAggregate,
  type SqlLedgerStore,
} from '../src/index.js';
import { openLedger } from '../src/node.js';

const base = () => ({ id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false });

async function seedReferences(store: SqlLedgerStore) {
  const cny = await store.assets.put({ ...base(), id: 'CNY', code: 'CNY', name: '人民币', symbol: '¥', type: 'fiat', decimals: 2, isActive: true } as Asset);
  const usd = await store.assets.put({ ...base(), id: 'USD', code: 'USD', name: '美元', symbol: '$', type: 'fiat', decimals: 2, isActive: true } as Asset);
  const account = await store.accounts.put({ ...base(), name: '银行卡', kind: 'bank', isActive: true } as Account);
  const expenseRoot = await store.categories.put({ ...base(), name: '日常', type: 'expense', sortOrder: 1, isSystem: false, isActive: true } as Category);
  const expenseLeaf = await store.categories.put({ ...base(), name: '数码', type: 'expense', parentId: expenseRoot.id, sortOrder: 1, isSystem: false, isActive: true } as Category);
  const incomeRoot = await store.categories.put({ ...base(), name: '收入', type: 'income', sortOrder: 1, isSystem: false, isActive: true } as Category);
  const incomeLeaf = await store.categories.put({ ...base(), name: '二手回血', type: 'income', parentId: incomeRoot.id, sortOrder: 1, isSystem: false, isActive: true } as Category);
  const fixedRoot = await store.fixedAssetCategories.put({ ...base(), name: '数码设备', sortOrder: 1, isActive: true } as FixedAssetCategory);
  const fixedLeaf = await store.fixedAssetCategories.put({ ...base(), name: '电脑', parentId: fixedRoot.id, sortOrder: 1, isActive: true } as FixedAssetCategory);
  return { cny, usd, account, expenseLeaf, incomeLeaf, fixedLeaf };
}

function makeFixedAsset(refs: Awaited<ReturnType<typeof seedReferences>>, name = '耳机'): FixedAsset {
  return {
    ...base(),
    name,
    categoryId: refs.fixedLeaf.id,
    purchaseDate: '2026-07-01',
    baseCurrencyAssetId: refs.cny.id,
    status: 'active',
  };
}

function makeExpense(refs: Awaited<ReturnType<typeof seedReferences>>, amount: string, assetId = refs.cny.id): Transaction {
  return {
    ...base(),
    date: '2026-07-01',
    type: 'expense',
    category: refs.expenseLeaf.id,
    amount,
    assetId,
    accountId: refs.account.id,
    status: 'cleared',
  };
}

describe('fixed asset cashflow sync when editing transactions', () => {
  it('syncs a 1-to-1 fully linked sale event when the income transaction amount is edited and undone', async () => {
    const store = await openLedger();
    const refs = await seedReferences(store);
    const acquisition = await saveFixedAssetAcquisition(store, {
      asset: makeFixedAsset(refs, '旧耳机'),
      purchaseAmount: '500',
      cashflow: { mode: 'record_only', sourceAmount: '0' },
    });

    const sale = await saveFixedAssetEvent(store, {
      event: {
        ...base(),
        fixedAssetId: acquisition.asset.id,
        type: 'sale',
        date: '2026-08-10',
        amountBase: '180',
        amountExpression: '200-20',
      } as FixedAssetEvent,
      cashflow: {
        mode: 'create_transaction',
        sourceAmount: '180',
        createTransaction: { categoryId: refs.incomeLeaf.id, accountId: refs.account.id },
      },
    });
    expect(sale.transaction?.amount).toBe('180');

    const edited = await saveTransaction(store, {
      ...sale.transaction!,
      amount: '100',
      amountExpression: undefined,
      grossAmount: undefined,
      subsidyAmount: undefined,
    });
    expect(edited.amount).toBe('100');

    const syncedEvent = await store.fixedAssetEvents.get(sale.event.id);
    const syncedLink = await store.fixedAssetCashflowLinks.get(sale.cashflowLink!.id);
    expect(syncedEvent?.amountBase).toBe('100');
    expect(syncedEvent?.amountExpression).toBeUndefined();
    expect(syncedLink).toMatchObject({ sourceAmount: '100', amountBase: '100', fxRateSnapshot: '1' });
    expect(await checkConsistency(store)).toEqual([]);

    // Undoing back to 180 restores the linked sale event amount as well.
    await saveTransaction(store, { ...sale.transaction!, version: edited.version });
    expect((await store.fixedAssetEvents.get(sale.event.id))?.amountBase).toBe('180');
    expect((await store.fixedAssetCashflowLinks.get(sale.cashflowLink!.id))?.sourceAmount).toBe('180');
    expect(await checkConsistency(store)).toEqual([]);
    await store.close();
  });

  it('syncs 1-to-1 fully linked consumable and operating_cost events', async () => {
    const store = await openLedger();
    const refs = await seedReferences(store);
    const acquisition = await saveFixedAssetAcquisition(store, {
      asset: makeFixedAsset(refs, '咖啡机'),
      purchaseAmount: '1000',
      cashflow: { mode: 'record_only', sourceAmount: '0' },
    });

    const consumable = await saveFixedAssetConsumable(store, {
      consumable: {
        ...base(),
        fixedAssetId: acquisition.asset.id,
        name: '滤芯',
        amountBase: '60',
        cashflowMode: 'create_transaction',
        purchaseDate: '2026-08-01',
        status: 'active',
      } as FixedAssetConsumable,
      cashflow: {
        mode: 'create_transaction',
        sourceAmount: '60',
        createTransaction: { categoryId: refs.expenseLeaf.id, accountId: refs.account.id },
      },
    });
    await saveTransaction(store, { ...consumable.transaction!, amount: '45' });
    expect((await store.fixedAssetConsumables.get(consumable.consumable.id))?.amountBase).toBe('45');
    expect((await store.fixedAssetCashflowLinks.get(consumable.cashflowLink!.id))?.amountBase).toBe('45');

    const operating = await saveFixedAssetEvent(store, {
      event: {
        ...base(),
        fixedAssetId: acquisition.asset.id,
        type: 'operating_cost',
        date: '2026-08-05',
        amountBase: '30',
        operatingCostJson: JSON.stringify({
          version: 1,
          mode: 'quantity',
          name: '电费',
          unit: 'kWh',
          source: 'manual',
          quantity: '50',
          unitPrice: '0.6',
          costKnown: true,
        }),
      } as FixedAssetEvent,
      cashflow: {
        mode: 'create_transaction',
        sourceAmount: '30',
        createTransaction: { categoryId: refs.expenseLeaf.id, accountId: refs.account.id },
      },
    });
    await saveTransaction(store, { ...operating.transaction!, amount: '25' });
    const updatedOp = await store.fixedAssetEvents.get(operating.event.id);
    expect(updatedOp?.amountBase).toBe('25');
    expect(parseFixedOperatingCost(updatedOp?.operatingCostJson)?.billedAmount).toBe('25');
    expect(await checkConsistency(store)).toEqual([]);
    await store.close();
  });

  it('scales cross-currency 1-to-1 linked purchase using the frozen fx rate', async () => {
    const store = await openLedger();
    const refs = await seedReferences(store);
    const usdExpense = (await saveTransactionAggregate(store, { transaction: makeExpense(refs, '100', refs.usd.id) })).transaction;
    const acquisition = await saveFixedAssetAcquisition(store, {
      asset: makeFixedAsset(refs, '海淘键盘'),
      purchaseAmount: '720',
      cashflow: { mode: 'linked_transaction', linkedTransactionId: usdExpense.id, sourceAmount: '100' },
    });

    await saveTransaction(store, { ...usdExpense, amount: '50' });
    const purchaseEvent = await store.fixedAssetEvents.get(acquisition.purchaseEvent.id);
    const link = await store.fixedAssetCashflowLinks.get(acquisition.cashflowLink!.id);
    expect(purchaseEvent?.amountBase).toBe('360');
    expect(link).toMatchObject({ sourceAmount: '50', amountBase: '360', fxRateSnapshot: '7.2' });
    expect(await checkConsistency(store)).toEqual([]);
    await store.close();
  });

  it('preserves partial and multi-item allocations when above total, and blocks reducing below total', async () => {
    const store = await openLedger();
    const refs = await seedReferences(store);
    const source = (await saveTransactionAggregate(store, { transaction: makeExpense(refs, '600') })).transaction;

    const first = await saveFixedAssetAcquisition(store, {
      asset: makeFixedAsset(refs, '显示器'),
      purchaseAmount: '300',
      cashflow: { mode: 'linked_transaction', linkedTransactionId: source.id, sourceAmount: '300' },
    });
    const second = await saveFixedAssetAcquisition(store, {
      asset: makeFixedAsset(refs, '支架'),
      purchaseAmount: '200',
      cashflow: { mode: 'linked_transaction', linkedTransactionId: source.id, sourceAmount: '200' },
    });

    // Reducing to 550 (>= 500 allocated) is allowed and does not mutate either item's amount.
    const edited = await saveTransaction(store, { ...source, amount: '550' });
    expect(edited.amount).toBe('550');
    expect((await store.fixedAssetEvents.get(first.purchaseEvent.id))?.amountBase).toBe('300');
    expect((await store.fixedAssetEvents.get(second.purchaseEvent.id))?.amountBase).toBe('200');
    expect(await checkConsistency(store)).toEqual([]);

    // Reducing below 500 is rejected.
    await expect(saveTransaction(store, { ...edited, amount: '450' })).rejects.toThrow('已向物品资产分配 500');

    // Single partial link: 500 tx with 300 allocated.
    const partialTx = (await saveTransactionAggregate(store, { transaction: makeExpense(refs, '500') })).transaction;
    const partialItem = await saveFixedAssetAcquisition(store, {
      asset: makeFixedAsset(refs, '鼠标'),
      purchaseAmount: '300',
      cashflow: { mode: 'linked_transaction', linkedTransactionId: partialTx.id, sourceAmount: '300' },
    });
    const partialEdited = await saveTransaction(store, { ...partialTx, amount: '400' });
    expect((await store.fixedAssetEvents.get(partialItem.purchaseEvent.id))?.amountBase).toBe('300');
    await expect(saveTransaction(store, { ...partialEdited, amount: '250' })).rejects.toThrow('已向物品资产分配 300');
    await store.close();
  });

  it('blocks changing type or currency of a transaction linked to fixed assets', async () => {
    const store = await openLedger();
    const refs = await seedReferences(store);
    const source = (await saveTransactionAggregate(store, { transaction: makeExpense(refs, '200') })).transaction;
    await saveFixedAssetAcquisition(store, {
      asset: makeFixedAsset(refs, '台灯'),
      purchaseAmount: '200',
      cashflow: { mode: 'linked_transaction', linkedTransactionId: source.id, sourceAmount: '200' },
    });

    await expect(saveTransaction(store, { ...source, assetId: refs.usd.id })).rejects.toThrow('解除关联后再修改币种');
    await expect(saveTransaction(store, { ...source, type: 'income', category: refs.incomeLeaf.id })).rejects.toThrow('解除关联后再修改类型');
    await store.close();
  });
});
