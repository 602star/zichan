import { describe, expect, it, vi } from 'vitest';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  D, newId, round, scheduleExecutionId, scheduledTransactionId,
  type BudgetCategory, type Category, type Payee, type ReconciliationSession,
  type ScheduledTransaction, type Transaction, type TransactionLocation, type TransactionSplit,
  type TransactionSavedView, type TransactionTag, type TransactionTemplate,
} from '@zichan/core';
import {
  exportLedger,
  closeReconciliation,
  checkConsistency,
  importLedger,
  importTransactions,
  previewReconciliation,
  monthlyTransactionSummary,
  materializeScheduledTransaction,
  acknowledgeScheduledTransaction,
  preflightImport,
  previewScheduledBacklog,
  recordConversion,
  recordSell,
  restoreTransaction,
  runDueScheduledTransactions,
  saveTransaction,
  saveTransactionAggregate,
  undoLatestReconciliation,
  voidConversion,
  voidTransaction,
} from '../src/index.js';
import {
  memoryCommitTransport,
  syncReplica,
} from '../src/sync.js';
import { openLedger } from '../src/node.js';

function base() {
  return { id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false };
}

function tx(overrides: Partial<Transaction>): Transaction {
  return {
    ...base(),
    date: '2026-03-01',
    type: 'expense',
    category: 'food',
    amount: '12.50',
    assetId: 'GBP',
    ...overrides,
  } as Transaction;
}

async function seedTransactionLedger(store: Awaited<ReturnType<typeof openLedger>>) {
  await store.assets.put({ ...base(), id: 'GBP', code: 'GBP', name: 'Pound', type: 'fiat', decimals: 2, isActive: true } as never);
  await store.accounts.put({ ...base(), id: 'bank', name: 'Bank', kind: 'bank', isActive: true } as never);
  await store.categories.put({ ...base(), id: 'expense-root', name: '支出', type: 'expense', isActive: true } as never);
  await store.categories.put({ ...base(), id: 'food', name: '餐饮', type: 'expense', parentId: 'expense-root', isActive: true } as never);
  await store.categories.put({ ...base(), id: 'housing', name: '居住', type: 'expense', parentId: 'expense-root', isActive: true } as never);
  await store.categories.put({ ...base(), id: 'income-root', name: '收入', type: 'income', isActive: true } as never);
  await store.categories.put({ ...base(), id: 'salary', name: '工资', type: 'income', parentId: 'income-root', isActive: true } as never);
}

async function openTransactionLedger() {
  const store = await openLedger();
  await seedTransactionLedger(store);
  return store;
}

describe('transactions persistence', () => {
  it('supports partial refunds, rejects over-refunds, and attributes them to the original month by default', async () => {
    const store = await openTransactionLedger();
    await store.settings.put({ ...base(), baseCurrencyAssetId: 'GBP', defaultLotMethod: 'fifo', refundAttributionMode: 'original_date' });
    const expense = await saveTransaction(store, tx({ date: '2026-03-08', amount: '100', category: 'food' }));
    const refund1 = await saveTransaction(store, tx({
      date: '2026-04-02', type: 'refund', amount: '20', category: 'food',
      refundForId: expense.id, refundAppliedAmount: '20', refundAppliedAssetId: 'GBP',
    }));
    await saveTransaction(store, tx({
      date: '2026-04-03', type: 'refund', amount: '35', category: 'food',
      refundForId: expense.id, refundAppliedAmount: '35', refundAppliedAssetId: 'GBP',
    }));

    await expect(saveTransaction(store, tx({
      date: '2026-04-04', type: 'refund', amount: '46', category: 'food',
      refundForId: expense.id, refundAppliedAmount: '46', refundAppliedAssetId: 'GBP',
    }))).rejects.toThrow('超过原支出');
    expect(round((await monthlyTransactionSummary(store, '2026-03', 'GBP')).expense, 2)).toBe('45.00');
    expect(round((await monthlyTransactionSummary(store, '2026-04', 'GBP')).expense, 2)).toBe('0.00');

    await voidTransaction(store, refund1.id, '录错退款');
    expect(round((await monthlyTransactionSummary(store, '2026-03', 'GBP')).expense, 2)).toBe('65.00');
    await restoreTransaction(store, refund1.id);
    expect(round((await monthlyTransactionSummary(store, '2026-03', 'GBP')).expense, 2)).toBe('45.00');
    await store.close();
  });

  it('refuses a same-asset refund whose amount and offset disagree', async () => {
    const store = await openTransactionLedger();
    await store.settings.put({ ...base(), baseCurrencyAssetId: 'GBP', defaultLotMethod: 'fifo', refundAttributionMode: 'original_date' });
    const expense = await saveTransaction(store, tx({ date: '2026-03-08', amount: '100', category: 'food' }));

    // In the same asset there is no rate between the cash that came back and the
    // amount taken off the expense, so two different numbers can only be a
    // mistake: it is what let a 30 到账 quietly offset the full 100.
    await expect(saveTransaction(store, tx({
      date: '2026-03-09', type: 'refund', amount: '30', category: 'food',
      refundForId: expense.id, refundAppliedAmount: '100',
    }))).rejects.toThrow('退款金额与冲减金额必须一致');

    const refund = await saveTransaction(store, tx({
      date: '2026-03-09', type: 'refund', amount: '30', category: 'food',
      refundForId: expense.id,
    }));
    expect(refund.refundAppliedAmount).toBe('30');
    await store.close();
  });

  it('still lets a refund settling in another asset carry its own offset', async () => {
    const store = await openTransactionLedger();
    await store.settings.put({ ...base(), baseCurrencyAssetId: 'GBP', defaultLotMethod: 'fifo', refundAttributionMode: 'original_date' });
    await store.assets.put({ ...base(), id: 'JPY', code: 'JPY', name: 'Yen', type: 'fiat', decimals: 0, isActive: true } as never);
    const expense = await saveTransaction(store, tx({ date: '2026-03-08', amount: '100', category: 'food' }));

    const refund = await saveTransaction(store, tx({
      date: '2026-03-09', type: 'refund', amount: '4000', assetId: 'JPY', category: 'food',
      refundForId: expense.id, refundAppliedAmount: '20',
    }));
    expect(refund.amount).toBe('4000');
    expect(refund.refundAppliedAmount).toBe('20');
    expect(refund.refundAppliedAssetId).toBe('GBP');
    await store.close();
  });

  it('nets refunds off a 支出-scoped total and returns the refund rows with the page', async () => {
    const store = await openTransactionLedger();
    await store.settings.put({ ...base(), baseCurrencyAssetId: 'GBP', defaultLotMethod: 'fifo', refundAttributionMode: 'original_date' });
    const expense = await saveTransaction(store, tx({ date: '2026-03-08', amount: '100', category: 'food' }));
    const refund = await saveTransaction(store, tx({
      date: '2026-03-09', type: 'refund', amount: '30', category: 'food',
      refundForId: expense.id,
    }));

    // Refunds are negative expense, not a third direction: scoping the list to 支出
    // must not drop them from the total, or the same month reads 100 in one card and
    // 70 in the next.
    const expenseTotal = (rows: Awaited<ReturnType<typeof store.transactionBrowseAggregate>>) => round(
      rows.filter((row) => row.direction === 'expense')
        .flatMap((row) => row.amounts)
        .reduce((sum, amount) => sum.plus(amount), D(0)),
      2,
    );
    const scoped = await store.transactionBrowseAggregate({ type: 'expense', from: '2026-03-01', to: '2026-03-31' });
    const unscoped = await store.transactionBrowseAggregate({ from: '2026-03-01', to: '2026-03-31' });
    expect(expenseTotal(scoped)).toBe('70.00');
    expect(expenseTotal(scoped)).toBe(expenseTotal(unscoped));
    expect(round((await monthlyTransactionSummary(store, '2026-03', 'GBP')).expense, 2)).toBe('70.00');

    // An income-scoped total is unaffected: a refund is not income.
    const incomeScoped = await store.transactionBrowseAggregate({ type: 'income', from: '2026-03-01', to: '2026-03-31' });
    expect(incomeScoped).toHaveLength(0);

    // The refund row itself is filtered out of the page, so the page has to hand back
    // the refunds of the expenses it does return.
    const page = await store.transactionBrowsePage({ type: 'expense' });
    expect(page.transactions.map((row) => row.id)).toEqual([expense.id]);
    expect(page.refundsByOriginal[expense.id]).toEqual([{
      id: refund.id, date: '2026-03-09', amount: '30', assetId: 'GBP', appliedAmount: '30',
    }]);
    expect(page.refundAppliedAmounts[expense.id]).toEqual(['30']);
    await store.close();
  });

  it('pages report rows by frozen report date and loads only page child records', async () => {
    const store = await openTransactionLedger();
    await store.settings.put({ ...base(), baseCurrencyAssetId: 'GBP', defaultLotMethod: 'fifo', refundAttributionMode: 'original_date' });
    const draft = tx({ date: '2026-03-08', amount: '100', category: 'housing' });
    const original = await saveTransactionAggregate(store, {
      transaction: draft,
      splits: [
        { ...base(), transactionId: draft.id, category: 'food', amount: '60' },
        { ...base(), transactionId: draft.id, category: 'housing', amount: '40', isRemainder: true },
      ],
    });
    const refund = await saveTransactionAggregate(store, {
      transaction: tx({
        date: '2026-04-02',
        type: 'refund',
        amount: '25',
        refundForId: original.transaction.id,
        refundAppliedAmount: '25',
        refundAppliedAssetId: 'GBP',
      }),
    });
    const first = await store.transactionReportPage({
      from: '2026-03-01',
      to: '2026-03-31',
      limit: 1,
    });
    expect(first.transactions).toHaveLength(1);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor?.value).toBe('2026-03-08');
    const second = await store.transactionReportPage({
      from: '2026-03-01',
      to: '2026-03-31',
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(new Set([...first.transactions, ...second.transactions].map((row) => row.id))).toEqual(
      new Set([original.transaction.id, refund.transaction.id]),
    );
    expect([...first.refundAllocations, ...second.refundAllocations]).toHaveLength(2);
    expect([...first.transactionSplits, ...second.transactionSplits]).toHaveLength(2);
    const iteratedIds: string[] = [];
    let iteratedSplits = 0;
    let iteratedAllocations = 0;
    for await (const page of store.iterateTransactionReport({
      from: '2026-03-01',
      to: '2026-03-31',
      pageSize: 1,
    })) {
      iteratedIds.push(...page.transactions.map((row) => row.id));
      iteratedSplits += page.transactionSplits.length;
      iteratedAllocations += page.refundAllocations.length;
    }
    expect(new Set(iteratedIds)).toEqual(new Set([original.transaction.id, refund.transaction.id]));
    expect(iteratedIds).toHaveLength(2);
    expect(iteratedSplits).toBe(2);
    expect(iteratedAllocations).toBe(2);
    expect((await store.transactionReportPage({
      from: '2026-04-01',
      to: '2026-04-30',
    })).transactions).toEqual([]);
    const aggregates = await store.transactionReportAggregate({
      from: '2026-03-01',
      to: '2026-03-31',
    });
    expect(aggregates).toHaveLength(2);
    expect(aggregates.find((row) => row.category === 'food')).toMatchObject({
      reportDate: '2026-03-08',
      reportAssetId: 'GBP',
      direction: 'expense',
      count: 2,
    });
    expect(aggregates.find((row) => row.category === 'food')!.amounts
      .reduce((total, amount) => total.plus(amount), D(0)).toString()).toBe('45');
    expect(aggregates.find((row) => row.category === 'housing')!.amounts
      .reduce((total, amount) => total.plus(amount), D(0)).toString()).toBe('30');
    await store.close();
  });

  it('browses filtered transactions with SQL AND/OR conditions and page-local relations', async () => {
    const store = await openTransactionLedger();
    await store.payees.put({ ...base(), id: 'cafe', name: 'Corner Cafe', aliases: [], isActive: true });
    await store.transactionTags.put({ ...base(), id: 'work', name: '上班', groupName: '场景', isActive: true });
    await store.transactionLocations.put({ ...base(), id: 'office', name: '办公室', address: 'Main Street', isActive: true });
    const coffee = await saveTransaction(store, tx({
      id: 'tx-coffee',
      date: '2026-03-12',
      amount: '18.5',
      category: 'food',
      payeeId: 'cafe',
      tagIds: ['work'],
      locationId: 'office',
      description: 'Morning coffee',
      status: 'cleared',
    }));
    const splitDraft = tx({
      id: 'tx-split',
      date: '2026-03-11',
      amount: '80',
      category: 'housing',
      description: 'Mixed order',
    });
    await saveTransactionAggregate(store, {
      transaction: splitDraft,
      splits: [
        { ...base(), transactionId: splitDraft.id, category: 'food', amount: '30' },
        { ...base(), transactionId: splitDraft.id, category: 'housing', amount: '50', isRemainder: true },
      ],
    });
    await saveTransaction(store, tx({
      id: 'tx-housing',
      date: '2026-03-10',
      amount: '900',
      category: 'housing',
      description: 'Rent',
    }));
    await store.attachments.put({
      ...base(),
      id: 'receipt',
      entityType: 'transaction',
      entityId: coffee.id,
      fileName: 'receipt.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 10,
      sha256: 'a'.repeat(64),
    });

    const coffeePage = await store.transactionBrowsePage({
      from: '2026-03-01',
      to: '2026-03-31',
      search: 'corner',
      tagId: 'work',
      advanced: {
        groups: [{
          conditions: [
            { field: 'parentCategory', op: 'eq', value: 'expense-root' },
            { field: 'amount', op: 'gte', value: '18.5' },
            { field: 'hasAttachment', op: 'eq', value: 'true' },
          ],
        }],
      },
    });
    expect(coffeePage.transactions.map((row) => row.id)).toEqual(['tx-coffee']);
    expect(coffeePage.totalCount).toBe(1);
    expect(coffeePage.attachments.map((row) => row.id)).toEqual(['receipt']);

    const categoryPage = await store.transactionBrowsePage({
      category: 'food',
      advanced: {
        groups: [
          { conditions: [{ field: 'merchant', op: 'contains', value: 'cafe' }] },
          { conditions: [{ field: 'description', op: 'contains', value: 'mixed' }] },
        ],
      },
      limit: 1,
    });
    expect(categoryPage.totalCount).toBe(2);
    expect(categoryPage.transactions).toHaveLength(1);
    expect(categoryPage.hasMore).toBe(true);
    const categoryNext = await store.transactionBrowsePage({
      category: 'food',
      advanced: {
        groups: [
          { conditions: [{ field: 'merchant', op: 'contains', value: 'cafe' }] },
          { conditions: [{ field: 'description', op: 'contains', value: 'mixed' }] },
        ],
      },
      limit: 1,
      cursor: categoryPage.nextCursor,
    });
    expect(new Set([...categoryPage.transactions, ...categoryNext.transactions].map((row) => row.id)))
      .toEqual(new Set(['tx-coffee', 'tx-split']));

    const exactAmountPage = await store.transactionBrowsePage({
      from: '2026-03-01',
      to: '2026-03-31',
      search: '900.00',
    });
    expect(exactAmountPage.transactions.map((row) => row.id)).toEqual(['tx-housing']);

    const currencyPrefixedAmountPage = await store.transactionBrowsePage({
      from: '2026-03-01',
      to: '2026-03-31',
      search: '¥18.5',
    });
    expect(currencyPrefixedAmountPage.transactions.map((row) => row.id)).toEqual(['tx-coffee']);

    const partialAmountPage = await store.transactionBrowsePage({
      from: '2026-03-01',
      to: '2026-03-31',
      search: '18.5',
    });
    expect(partialAmountPage.transactions.map((row) => row.id)).toEqual(['tx-coffee']);
    expect(categoryNext.transactionSplits).toHaveLength(2);
    await store.close();
  });

  it('filters large and high-precision amounts exactly across count and cursor pages', async () => {
    const store = await openTransactionLedger();
    const amounts = [
      ['amount-low', '9007199254740992.01'],
      ['amount-exact-fixed', '9007199254740992.02'],
      ['amount-exact-exponent', '9.00719925474099202e+15'],
      ['amount-high', '9007199254740993.01'],
      ['amount-max-exponent', '1e9000000000000000'],
    ] as const;
    for (const [id, amount] of amounts) {
      await saveTransaction(store, tx({ id, date: '2026-03-15', amount }));
    }

    const first = await store.transactionBrowsePage({
      amountMin: '9007199254740992.0200',
      amountMax: '9.00719925474099202e+15',
      limit: 1,
    });
    expect(first.totalCount).toBe(2);
    expect(first.transactions).toHaveLength(1);
    expect(first.hasMore).toBe(true);
    const second = await store.transactionBrowsePage({
      amountMin: '9007199254740992.0200',
      amountMax: '9.00719925474099202e+15',
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.totalCount).toBe(2);
    expect(new Set([...first.transactions, ...second.transactions].map((row) => row.id))).toEqual(
      new Set(['amount-exact-fixed', 'amount-exact-exponent']),
    );

    const advanced = await store.transactionBrowsePage({
      advanced: { groups: [{ conditions: [{
        field: 'amount',
        op: 'eq',
        value: '09007199254740992.0200',
      }] }] },
    });
    expect(advanced.totalCount).toBe(2);
    expect(new Set(advanced.transactions.map((row) => row.id))).toEqual(
      new Set(['amount-exact-fixed', 'amount-exact-exponent']),
    );
    const extreme = await store.transactionBrowsePage({
      amountMin: '1e9000000000000000',
      amountMax: '1e9000000000000000',
    });
    expect(extreme.totalCount).toBe(1);
    expect(extreme.transactions.map((row) => row.id)).toEqual(['amount-max-exponent']);
    await expect(store.transactionBrowsePage({ amountMin: '1e9000000000000001' }))
      .rejects.toThrow('金额筛选值不是有限数字');
    await expect(saveTransaction(store, tx({ id: 'amount-infinite', amount: 'Infinity' })))
      .rejects.toThrow('金额必须是有限数字');
    await store.close();
  });

  it('aggregates and pages account ledgers without mixing currencies', async () => {
    const store = await openTransactionLedger();
    await store.assets.put({ ...base(), id: 'JPY', code: 'JPY', name: 'Yen', type: 'fiat', decimals: 0, isActive: true } as never);
    await store.accounts.put({ ...base(), id: 'cash', name: 'Cash', kind: 'cash', isActive: true } as never);
    await saveTransaction(store, tx({
      id: 'income-gbp', date: '2026-03-01', type: 'income', category: 'salary',
      amount: '1000', assetId: 'GBP', accountId: 'bank',
    }));
    await saveTransaction(store, tx({
      id: 'income-jpy', date: '2026-03-02', type: 'income', category: 'salary',
      amount: '5000', assetId: 'JPY', accountId: 'bank',
    }));
    await saveTransaction(store, tx({
      id: 'expense-gbp', date: '2026-03-03', amount: '100', assetId: 'GBP', accountId: 'bank',
    }));
    await saveTransaction(store, tx({
      id: 'transfer-gbp', date: '2026-03-04', type: 'transfer', category: 'food',
      amount: '200', assetId: 'GBP', accountId: 'bank',
      transferAmount: '200', transferAssetId: 'GBP', transferAccountId: 'cash',
    }));

    const balances = await store.accountBalanceAggregates();
    const total = (accountId: string, assetId: string) => balances
      .find((row) => row.accountId === accountId && row.assetId === assetId)!
      .amounts.reduce((value, amount) => value.plus(amount), D(0)).toString();
    expect(total('bank', 'GBP')).toBe('700');
    expect(total('bank', 'JPY')).toBe('5000');
    expect(total('cash', 'GBP')).toBe('200');

    const first = await store.accountLedgerPage({
      accountId: 'bank',
      from: '2026-03-01',
      to: '2026-03-31',
      limit: 2,
    });
    expect(first.totalCount).toBe(4);
    expect(first.rows.map((row) => [row.transaction.id, row.postingAmount, row.balance])).toEqual([
      ['transfer-gbp', '-200', '700'],
      ['expense-gbp', '-100', '900'],
    ]);
    const second = await store.accountLedgerPage({
      accountId: 'bank',
      from: '2026-03-01',
      to: '2026-03-31',
      limit: 2,
      cursor: first.nextCursor,
      startingBalances: first.nextStartingBalances,
    });
    expect(second.rows.map((row) => [row.transaction.id, row.postingAmount, row.balance])).toEqual([
      ['income-jpy', '5000', '5000'],
      ['income-gbp', '1000', '1000'],
    ]);
    await store.close();
  });

  it('shows fiat asset purchases in account history without counting them as income or expense', async () => {
    const store = await openTransactionLedger();
    try {
      await store.assets.put({ ...base(), id: 'USD', code: 'USD', name: 'US Dollar', type: 'fiat', decimals: 2, isActive: true } as never);
      await saveTransaction(store, tx({ id: 'salary-gbp', date: '2026-03-01', type: 'income', category: 'salary', amount: '1000', accountId: 'bank' }));
      const chain = { ...base(), id: 'buy-usd', date: '2026-03-02', type: 'buy' as const, title: '买入美元', baseCurrencyAssetId: 'GBP' };
      await recordConversion(store, { chain, steps: [{
        id: 'buy-usd-step', chainId: chain.id, order: 1,
        fromAssetId: 'GBP', fromAmount: '200', toAssetId: 'USD', toAmount: '250',
        accountFromId: 'bank', accountToId: 'bank',
      }] });
      await saveTransaction(store, tx({ id: 'groceries-gbp', date: '2026-03-03', amount: '100', accountId: 'bank' }));
      await saveTransaction(store, tx({ id: 'groceries-usd', date: '2026-03-04', amount: '50', assetId: 'USD', accountId: 'bank' }));

      const stepReads = vi.spyOn(store, 'listStepsByChains');
      const first = await store.accountLedgerPage({ accountId: 'bank', limit: 2 });
      expect(stepReads).toHaveBeenCalledTimes(1);
      expect(first.totalCount).toBe(5);
      expect(first.rows.map((row) => [row.transaction?.id ?? row.conversion?.chain.id, row.postingAmount, row.balance])).toEqual([
        ['groceries-usd', '-50', '200'],
        ['groceries-gbp', '-100', '700'],
      ]);
      const second = await store.accountLedgerPage({
        accountId: 'bank', limit: 2, cursor: first.nextCursor, startingBalances: first.nextStartingBalances,
      });
      expect(second.rows.map((row) => [row.conversion?.chain.id, row.assetId, row.postingAmount, row.balance])).toEqual([
        ['buy-usd', 'USD', '250', '250'],
        ['buy-usd', 'GBP', '-200', '800'],
      ]);
      const third = await store.accountLedgerPage({
        accountId: 'bank', limit: 2, cursor: second.nextCursor, startingBalances: second.nextStartingBalances,
      });
      expect(third.rows.map((row) => [row.transaction?.id, row.balance])).toEqual([['salary-gbp', '1000']]);
      expect(third.hasMore).toBe(false);
      expect(stepReads).toHaveBeenCalledTimes(1);
      const usdOnly = await store.accountLedgerPage({
        accountId: 'bank', assetId: 'USD', from: '2026-03-02', to: '2026-03-03', limit: 2,
      });
      expect(usdOnly.totalCount).toBe(1);
      expect(usdOnly.rows.map((row) => [row.conversion?.chain.id, row.postingAmount, row.balance]))
        .toEqual([['buy-usd', '250', '250']]);
      const incomeExpense = await store.transactionReportAggregate({ from: '2026-03-01', to: '2026-03-31' });
      expect(incomeExpense.reduce((count, row) => count + row.count, 0)).toBe(3);
      expect((await store.transactionBrowsePage({})).totalCount).toBe(3);
      const sale = { ...base(), id: 'sell-usd', date: '2026-03-05', type: 'sell' as const, title: '卖出美元', baseCurrencyAssetId: 'GBP' };
      await recordSell(store, { chain: sale, steps: [{
        id: 'sell-usd-step', chainId: sale.id, order: 1,
        fromAssetId: 'USD', fromAmount: '50', toAssetId: 'GBP', toAmount: '40',
        accountFromId: 'bank', accountToId: 'bank',
      }] });
      stepReads.mockClear();
      const afterSale = await store.accountLedgerPage({ accountId: 'bank', limit: 2 });
      expect(stepReads).toHaveBeenCalledTimes(1);
      expect(afterSale.totalCount).toBe(7);
      expect(afterSale.rows.map((row) => [row.conversion?.chain.id, row.assetId, row.postingAmount, row.balance])).toEqual([
        ['sell-usd', 'GBP', '40', '740'],
        ['sell-usd', 'USD', '-50', '150'],
      ]);
      expect((await store.transactionBrowsePage({})).totalCount).toBe(3);
      const gbpStatement = {
        accountId: 'bank', assetId: 'GBP', statementDate: '2026-03-31', statementBalance: '740',
        selectedTransactionIds: ['salary-gbp', 'groceries-gbp'],
      };
      expect(await previewReconciliation(store, gbpStatement)).toMatchObject({
        conversionTotal: '-160', selectedTotal: '740', clearedBalance: '740', difference: '0',
      });
      await closeReconciliation(store, gbpStatement);
      const usdStatement = {
        accountId: 'bank', assetId: 'USD', statementDate: '2026-03-31', statementBalance: '150',
        selectedTransactionIds: ['groceries-usd'],
      };
      expect(await previewReconciliation(store, usdStatement)).toMatchObject({
        conversionTotal: '200', selectedTotal: '150', clearedBalance: '150', difference: '0',
      });
      await closeReconciliation(store, usdStatement);
      expect(await previewReconciliation(store, {
        ...gbpStatement, statementDate: '2026-04-30', selectedTransactionIds: [],
      })).toMatchObject({ openingBalance: '740', conversionTotal: '0', selectedTotal: '0', difference: '0' });
      const remote = await openLedger({ deviceId: 'remote-fiat-conversion-ledger' });
      try {
        await remote.adoptLedgerId(await store.getLedgerId());
        const transport = memoryCommitTransport();
        await syncReplica(store, transport, 'memory');
        expect(await syncReplica(remote, transport, 'memory')).toMatchObject({ conflicts: 0, invalid: 0, pending: 0 });
        expect((await remote.accountLedgerPage({ accountId: 'bank' })).totalCount).toBe(7);
        expect((await remote.reconciliationSessions.list()).map((session) => session.conversionTotal).sort()).toEqual(['-160', '200']);
      } finally {
        await remote.close();
      }
    } finally {
      await store.close();
    }
  });

  it('refreshes conversion pages after another store changes the shared ledger', async () => {
    const filename = join(tmpdir(), `zichan-conversion-read-${newId()}.sqlite`);
    let first: Awaited<ReturnType<typeof openLedger>> | undefined;
    let second: Awaited<ReturnType<typeof openLedger>> | undefined;
    try {
      first = await openLedger({ filename, deviceId: 'window-a' });
      await seedTransactionLedger(first);
      await first.assets.put({ ...base(), id: 'USD', code: 'USD', name: 'US Dollar', type: 'fiat', decimals: 2, isActive: true } as never);
      const chain = { ...base(), id: 'shared-conversion', date: '2026-03-02', type: 'buy' as const, title: '买入美元', baseCurrencyAssetId: 'GBP' };
      await recordConversion(first, { chain, steps: [{
        id: 'shared-step', chainId: chain.id, order: 1,
        fromAssetId: 'GBP', fromAmount: '20', toAssetId: 'USD', toAmount: '25',
        accountFromId: 'bank', accountToId: 'bank',
      }] });
      second = await openLedger({ filename, deviceId: 'window-b' });
      expect((await first.accountLedgerPage({ accountId: 'bank' })).totalCount).toBe(2);
      await voidConversion(second, chain.id);
      expect((await first.accountLedgerPage({ accountId: 'bank' })).totalCount).toBe(0);
    } finally {
      await second?.close();
      await first?.close();
      for (const suffix of ['', '-wal', '-shm']) rmSync(`${filename}${suffix}`, { force: true });
    }
  });

  it('builds a bounded dashboard transaction read model with exact balances', async () => {
    const store = await openTransactionLedger();
    await store.assets.put({ ...base(), id: 'JPY', code: 'JPY', name: 'Yen', type: 'fiat', decimals: 0, isActive: true } as never);
    await store.accounts.put({ ...base(), id: 'cash', name: 'Cash', kind: 'cash', isActive: true } as never);
    await store.accounts.put({ ...base(), id: 'opening', name: 'Opening', kind: 'other', isActive: true } as never);
    await saveTransaction(store, tx({
      id: 'dashboard-income', date: '2026-03-01', type: 'income', category: 'salary',
      amount: '9007199254740992.01', accountId: undefined,
    }));
    await saveTransaction(store, tx({
      id: 'dashboard-expense', date: '2026-03-02', amount: '9007199254740992.00', accountId: 'bank',
    }));
    await saveTransaction(store, tx({
      id: 'dashboard-opening', date: '2026-03-03', type: 'income', category: 'salary', amount: '500',
      accountId: 'opening', reportingTreatment: 'balance_only',
    }));
    await saveTransaction(store, tx({
      id: 'dashboard-transfer', date: '2026-03-04', type: 'transfer', amount: '20',
      accountId: 'bank', transferAmount: '3000', transferAssetId: 'JPY', transferAccountId: 'cash',
    }));
    await saveTransaction(store, tx({
      id: 'dashboard-april', date: '2026-04-01', type: 'income', category: 'salary', amount: '7',
    }));

    const readModel = await store.dashboardTransactionReadModel({
      from: '2026-03-01',
      to: '2026-03-31',
      activityLimit: 2,
    });
    const balance = (assetId: string) => readModel.balanceAggregates
      .find((row) => row.assetId === assetId)!.amounts
      .reduce((value, amount) => value.plus(amount), D(0)).toString();
    expect(balance('GBP')).toBe('-12.99');
    expect(balance('JPY')).toBe('3000');
    expect(readModel.reportAggregates.map((row) => [row.direction, row.reportDate])).toEqual([
      ['income', '2026-03-01'],
      ['expense', '2026-03-02'],
    ]);
    expect(readModel.recentTransactions.map((row) => row.id)).toEqual([
      'dashboard-transfer',
      'dashboard-opening',
    ]);
    await store.close();
  });

  it('keeps refund category allocation frozen after the original split is edited', async () => {
    const store = await openTransactionLedger();
    const draft = tx({ amount: '100', category: 'housing' });
    const original = await saveTransactionAggregate(store, {
      transaction: draft,
      splits: [
        { ...base(), transactionId: draft.id, category: 'food', amount: '60' },
        { ...base(), transactionId: draft.id, category: 'housing', amount: '40', isRemainder: true },
      ],
    });
    const refund = await saveTransactionAggregate(store, {
      transaction: tx({ type: 'refund', amount: '25', refundForId: original.transaction.id, refundAppliedAmount: '25' }),
    });
    const frozen = refund.refundAllocations.map((row) => ({
      sourceSplitId: row.sourceSplitId,
      categoryId: row.categoryId,
      categoryPathSnapshot: row.categoryPathSnapshot,
      amount: row.amount,
    }));

    await saveTransactionAggregate(store, {
      transaction: { ...original.transaction, category: 'food' },
      splits: [],
      expectedVersion: original.transaction.version,
    });

    expect((await store.refundAllocations.list({ where: { refundTransactionId: refund.transaction.id } })).map((row) => ({
      sourceSplitId: row.sourceSplitId,
      categoryId: row.categoryId,
      categoryPathSnapshot: row.categoryPathSnapshot,
      amount: row.amount,
    }))).toEqual(frozen);
    expect((await checkConsistency(store)).filter((issue) => issue.kind === 'refund_allocation_invalid')).toEqual([]);
    await store.close();
  });

  it('rejects a stale aggregate edit before replacing child rows', async () => {
    const store = await openTransactionLedger();
    const original = await saveTransaction(store, tx({ amount: '40' }));
    await saveTransaction(store, { ...original, amount: '45' });

    await expect(saveTransactionAggregate(store, {
      transaction: { ...original, amount: '50' },
      splits: [{ ...base(), transactionId: original.id, category: 'food', amount: '50' }],
      expectedVersion: original.version,
    })).rejects.toMatchObject({ name: 'ConcurrencyError' });
    expect((await store.transactions.get(original.id))?.amount).toBe('45');
    expect(await store.transactionSplits.list({ where: { transactionId: original.id } })).toEqual([]);
    await store.close();
  });

  it('protects reconciled transactions and prevents voiding an expense with active refunds', async () => {
    const store = await openTransactionLedger();
    const expense = await saveTransaction(store, tx({ amount: '80', status: 'cleared' }));
    const refund = await saveTransaction(store, tx({
      type: 'refund', amount: '10', refundForId: expense.id, refundAppliedAmount: '10', refundAppliedAssetId: 'GBP',
    }));
    await expect(voidTransaction(store, expense.id)).rejects.toThrow('已有退款');
    await voidTransaction(store, refund.id);
    await voidTransaction(store, expense.id);
    expect((await store.transactions.get(expense.id))?.recordState).toBe('voided');

    const reconciled = await saveTransaction(store, tx({ amount: '22', accountId: 'bank', status: 'pending' }));
    await closeReconciliation(store, {
      accountId: 'bank', assetId: 'GBP', statementDate: '2026-03-31', statementBalance: '-22',
      selectedTransactionIds: [reconciled.id],
    });
    await expect(saveTransaction(store, { ...reconciled, amount: '23' })).rejects.toThrow('已对账');
    await expect(voidTransaction(store, reconciled.id)).rejects.toThrow('已对账');
    for (const patch of [{ amount: '23' }, { date: '2026-04-01' }, {
      recordState: 'voided' as const,
      voidedAt: '2026-04-01T00:00:00.000Z',
      voidReason: '绕过服务层',
    }]) {
      const before = (await store.transactions.get(reconciled.id))!;
      await expect(store.transactions.put({ ...before, ...patch })).rejects.toThrow('对账');
      expect(await store.transactions.get(reconciled.id)).toEqual(before);
    }
    const [session] = await store.reconciliationSessions.list();
    await undoLatestReconciliation(store, session!.id);
    const editable = (await store.transactions.get(reconciled.id))!;
    await expect(saveTransaction(store, { ...editable, amount: '23' })).resolves.toMatchObject({ amount: '23' });
    await store.close();
  });

  it('requires an explicit finite statement balance with valid currency precision and cutoff', async () => {
    const store = await openTransactionLedger();
    try {
      const input = { accountId: 'bank', assetId: 'GBP', statementDate: '2026-03-31', statementBalance: '', selectedTransactionIds: [] as string[] };
      for (const statementBalance of ['', ' ', 'Infinity', 'NaN', 'abc', '0.001']) {
        await expect(closeReconciliation(store, { ...input, statementBalance, createAdjustment: true })).rejects.toThrow();
      }
      await expect(closeReconciliation(store, { ...input, statementBalance: '0', statementDate: '2026-02-30' })).rejects.toThrow('截止日无效');
      expect(await store.transactions.count()).toBe(0);
      expect(await store.reconciliationSessions.count()).toBe(0);
      expect(await closeReconciliation(store, { ...input, statementBalance: '0' })).toMatchObject({ statementBalance: '0', difference: '0' });
      expect(await store.transactions.count()).toBe(0);
    } finally { await store.close(); }
  });

  it('rejects a changed difference instead of silently changing the confirmed adjustment amount', async () => {
    const store = await openTransactionLedger();
    try {
      const expense = await saveTransaction(store, tx({ amount: '10', accountId: 'bank' }));
      const input = { accountId: 'bank', assetId: 'GBP', statementDate: '2026-03-31', statementBalance: '0', selectedTransactionIds: [expense.id], createAdjustment: true };
      const preview = await previewReconciliation(store, input);
      expect(preview.difference).toBe('10');
      await saveTransaction(store, { ...expense, amount: '12' });
      await expect(closeReconciliation(store, { ...input, expectedDifference: preview.difference })).rejects.toThrow('差额与刚才确认的不一致');
      expect(await store.reconciliationSessions.count()).toBe(0);
      expect(await store.transactions.count()).toBe(1);
      const current = await previewReconciliation(store, input);
      const session = await closeReconciliation(store, { ...input, expectedDifference: current.difference });
      expect(await store.transactions.get(session.adjustmentTransactionId!)).toMatchObject({ amount: '12', adjustmentDirection: 'increase' });
    } finally { await store.close(); }
  });

  it('reconciles selected bank postings, creates an explicit adjustment, and undoes latest first', async () => {
    const store = await openTransactionLedger();
    const deposit = await saveTransaction(store, tx({ date: '2026-03-01', type: 'income', category: 'salary', amount: '1000', accountId: 'bank', status: 'cleared' }));
    const groceries = await saveTransaction(store, tx({ date: '2026-03-12', amount: '120', accountId: 'bank', status: 'pending' }));
    await saveTransaction(store, tx({ date: '2026-04-02', amount: '30', accountId: 'bank', status: 'pending' }));
    const input = {
      accountId: 'bank', assetId: 'GBP', statementDate: '2026-03-31', statementBalance: '900',
      selectedTransactionIds: [deposit.id, groceries.id],
    };
    const preview = await previewReconciliation(store, input);
    expect(preview).toMatchObject({ openingBalance: '0', selectedTotal: '880', clearedBalance: '880', difference: '20' });
    expect(preview.candidates.every((row) => row.transaction.date <= '2026-03-31')).toBe(true);
    await expect(closeReconciliation(store, input)).rejects.toThrow('差额为 20');

    const march = await closeReconciliation(store, { ...input, createAdjustment: true });
    expect(march).toMatchObject({ statementBalance: '900', selectedTotal: '900', clearedBalance: '900', difference: '0' });
    expect((await store.transactions.get(groceries.id))?.status).toBe('cleared');
    const adjustment = (await store.transactions.list()).find((row) => row.id === march.adjustmentTransactionId);
    expect(adjustment).toMatchObject({ type: 'adjustment', amount: '20', adjustmentDirection: 'increase' });
    expect(round((await monthlyTransactionSummary(store, '2026-03', 'GBP')).income, 2)).toBe('1000.00');

    const aprilExpense = await saveTransaction(store, tx({ date: '2026-04-10', amount: '50', accountId: 'bank', status: 'pending' }));
    const april = await closeReconciliation(store, {
      accountId: 'bank', assetId: 'GBP', statementDate: '2026-04-30', statementBalance: '820',
      selectedTransactionIds: [
        ...(await store.transactions.list()).filter((row) => row.date === '2026-04-02').map((row) => row.id),
        aprilExpense.id,
      ],
    });
    expect(april).toMatchObject({ openingBalance: '900', selectedTotal: '-80', difference: '0' });
    await expect(undoLatestReconciliation(store, march.id)).rejects.toThrow('最新一期');
    await undoLatestReconciliation(store, april.id);
    await undoLatestReconciliation(store, march.id);
    expect((await store.transactions.get(groceries.id))?.status).toBe('pending');
    expect((await store.transactions.get(adjustment!.id))?.recordState).toBe('voided');
    await store.close();
  });

  it('round-trips CRUD through SQLite', async () => {
    const store = await openTransactionLedger();
    const saved = await store.transactions.put(tx({ description: '午餐', merchant: 'Noodle Bar' }));

    const got = await store.transactions.get(saved.id);
    expect(got?.description).toBe('午餐');
    expect(got?.merchant).toBe('Noodle Bar');

    await store.transactions.remove(saved.id, saved.version);
    expect(await store.transactions.list()).toEqual([]);
    expect((await store.transactions.list({ includeDeleted: true }))[0]?.isDeleted).toBe(true);
    await store.close();
  });

  it('serializes concurrent root transactions so one rollback cannot erase another write', async () => {
    const store = await openTransactionLedger();
    let releaseFailure!: () => void;
    let markFailureReady!: () => void;
    const failureMayContinue = new Promise<void>((resolve) => { releaseFailure = resolve; });
    const failureReady = new Promise<void>((resolve) => { markFailureReady = resolve; });

    const failed = store.transaction(async (transaction) => {
      await transaction.transactions.put(tx({ description: 'will roll back' }));
      markFailureReady();
      await failureMayContinue;
      throw new Error('planned rollback');
    }).catch((error: unknown) => error);
    await failureReady;
    const successful = store.transaction(async (transaction) => {
      await transaction.transactions.put(tx({ description: 'must survive' }));
    });

    releaseFailure();
    expect(await failed).toBeInstanceOf(Error);
    await successful;
    expect((await store.transactions.list()).map((row) => row.description)).toEqual(['must survive']);
    await store.close();
  });

  it('persists transaction time, entity tags, locations and templates', async () => {
    const store = await openTransactionLedger();
    const tag: TransactionTag = { ...base(), name: '待报销', groupName: '报销', isActive: true } as TransactionTag;
    const location: TransactionLocation = { ...base(), name: '公司附近', address: 'Office', isActive: true } as TransactionLocation;
    await store.transactionTags.put(tag);
    await store.transactionLocations.put(location);
    const saved = await saveTransaction(store, tx({
      time: '13:04',
      timezone: 'Asia/Shanghai',
      tagIds: [tag.id],
      locationId: location.id,
      locationName: '公司附近',
      latitude: '31.2304160',
      longitude: '121.4737010',
      locationAccuracyMeters: '8.5',
    }));
    const template: TransactionTemplate = {
      ...base(), name: '午餐', type: 'expense', category: 'food', amount: '20', assetId: 'GBP',
      tagIds: [tag.id], locationId: location.id, isActive: true,
    } as TransactionTemplate;
    const savedView: TransactionSavedView = {
      ...base(), name: '待报销', queryJson: JSON.stringify({ range: 'all', tagId: tag.id }), isPinned: true, isActive: true,
    } as TransactionSavedView;
    await store.transactionTemplates.put(template);
    await store.transactionSavedViews.put(savedView);

    expect((await store.transactions.get(saved.id))?.tagIds).toEqual([tag.id]);
    expect(await store.transactions.get(saved.id)).toMatchObject({
      latitude: '31.2304160',
      longitude: '121.4737010',
      locationAccuracyMeters: '8.5',
    });
    const backup = await exportLedger(store);
    expect(backup.transactionTags?.[0]?.name).toBe('待报销');
    expect(backup.transactionLocations?.[0]?.name).toBe('公司附近');
    expect(backup.transactionTemplates?.[0]?.tagIds).toEqual([tag.id]);
    expect(backup.transactionSavedViews?.[0]?.name).toBe('待报销');
    expect(preflightImport(backup).ok).toBe(true);
    await store.close();
  });

  it('imports transactions with duplicate detection and monthly summary', async () => {
    const store = await openTransactionLedger();
    const salary = tx({ type: 'income', category: 'salary', amount: '3000', description: 'March salary' });
    const lunch = tx({ type: 'expense', category: 'food', amount: '22.40', merchant: 'Cafe' });

    const first = await importTransactions(store, { transactions: [salary, lunch] });
    expect(first.imported).toBe(2);

    const dup = await importTransactions(store, { transactions: [{ ...lunch, id: newId() }] });
    expect(dup.imported).toBe(0);
    expect(dup.skipped).toBe(1);

    const summary = await monthlyTransactionSummary(store, '2026-03', 'GBP');
    expect(round(summary.income, 2)).toBe('3000.00');
    expect(round(summary.expense, 2)).toBe('22.40');
    expect(round(summary.net, 2)).toBe('2977.60');
    expect(summary.byCategory[0]?.category).toBe('salary');
    await store.close();
  });

  it('summarizes a month across report-page boundaries without losing cents', async () => {
    const store = await openTransactionLedger();
    try {
      for (let index = 0; index < 501; index += 1) {
        await store.transactions.put(tx({ id: `cent-${String(index).padStart(3, '0')}`, amount: '0.01', accountId: 'bank' }));
      }
      await store.transactions.put(tx({ id: 'next-month', date: '2026-04-01', amount: '9', accountId: 'bank' }));
      const summary = await monthlyTransactionSummary(store, '2026-03', 'GBP');
      expect(summary).toMatchObject({ expense: '5.01', net: '-5.01', transactionCount: 501 });
      expect(summary.byCategory).toMatchObject([{ category: 'food', totalAmount: '5.01', count: 501 }]);
      await expect(monthlyTransactionSummary(store, '2026-13')).rejects.toThrow('月份无效');
    } finally {
      await store.close();
    }
  });

  it('imports refunds after their originals and remaps a skipped duplicate original', async () => {
    const store = await openTransactionLedger();
    const existingExpense = await saveTransaction(store, tx({ amount: '100', description: 'Headphones' }));
    const importedOriginalId = newId();
    const importedOriginal = { ...existingExpense, id: importedOriginalId };
    const refund = tx({
      type: 'refund',
      amount: '25',
      category: 'food',
      refundForId: importedOriginalId,
      refundAppliedAmount: '25',
      refundAppliedAssetId: 'GBP',
      description: 'Headphones refund',
    });

    const result = await importTransactions(store, { transactions: [refund, importedOriginal] });

    expect(result).toMatchObject({ imported: 1, skipped: 1, duplicateIds: [importedOriginalId] });
    const savedRefund = (await store.transactions.list()).find((row) => row.type === 'refund');
    expect(savedRefund?.refundForId).toBe(existingExpense.id);
    expect(savedRefund?.category).toBe(existingExpense.category);
    await store.close();
  });

  it('exports/imports transactions', async () => {
    const store = await openTransactionLedger();
    await saveTransaction(store, tx({ amount: '8.20', description: 'coffee' }));
    const backup = await exportLedger(store);
    expect(backup.transactions?.length).toBe(1);
    expect(preflightImport(backup).ok).toBe(true);
    await store.close();

    const fresh = await openLedger();
    await importLedger(fresh, backup);
    expect((await fresh.transactions.list())[0]?.description).toBe('coffee');
    await fresh.close();
  });

  it('persists categories, payees, splits, budgets, schedules and reconciliations', async () => {
    const store = await openTransactionLedger();
    const category: Category = { ...base(), id: 'cat-food', name: '工作餐', type: 'expense', parentId: 'expense-root', isActive: true, isHidden: true, budgetable: true } as Category;
    const payee: Payee = { ...base(), name: 'Noodle Bar', aliases: ['面馆'], defaultCategory: category.id, isActive: true } as Payee;
    await store.categories.put(category);
    await store.payees.put(payee);
    const parent = await store.transactions.put(tx({ category: category.id, amount: '60', merchant: payee.name, payeeId: payee.id }));
    const split: TransactionSplit = { ...base(), transactionId: parent.id, category: category.id, amount: '60' } as TransactionSplit;
    const budget: BudgetCategory = { ...base(), month: '2026-03', category: category.id, plannedAmount: '500', assetId: 'GBP', rolloverMode: 'none' } as BudgetCategory;
    const scheduled: ScheduledTransaction = {
      ...base(), name: '房租', type: 'expense', category: category.id, amount: '980', assetId: 'GBP',
      frequency: 'monthly', anchorDate: '2026-04-01', anchorMode: 'calendar_day', time: '09:00', timezone: 'Asia/Shanghai',
      catchUpPolicy: 'all', autoCreate: false, status: 'active',
    } as ScheduledTransaction;
    const reconciliation: ReconciliationSession = {
      ...base(), accountId: 'bank', assetId: 'GBP', statementDate: '2026-03-31',
      statementBalance: '0', openingBalance: '0', selectedTotal: '0', clearedBalance: '0', difference: '0',
      status: 'closed', closedAt: '2026-04-01T00:00:00.000Z',
    } as ReconciliationSession;

    await store.transactionSplits.put(split);
    await store.budgetCategories.put(budget);
    await store.scheduledTransactions.put(scheduled);
    await store.reconciliationSessions.put(reconciliation);

    expect((await store.categories.get(category.id))?.isHidden).toBe(true);
    expect((await store.payees.get(payee.id))?.aliases).toEqual(['面馆']);
    const backup = await exportLedger(store);
    expect(backup.categories?.map((c) => c.id)).toContain(category.id);
    expect(backup.payees?.[0]?.aliases).toEqual(['面馆']);
    expect(backup.transactionSplits?.[0]?.transactionId).toBe(parent.id);
    expect(backup.budgetCategories?.[0]?.plannedAmount).toBe('500');
    expect(backup.budgetCategories?.[0]?.assetId).toBe('GBP');
    expect(backup.scheduledTransactions?.[0]?.anchorDate).toBe('2026-04-01');
    expect(backup.reconciliationSessions?.[0]?.difference).toBe('0');
    await store.close();
  });

  it('anchors monthly schedules to month-end and executes each occurrence idempotently', async () => {
    const store = await openTransactionLedger();
    const schedule: ScheduledTransaction = {
      ...base(), id: 'monthly-rent', name: '月末房租', type: 'expense', category: 'housing', amount: '980', assetId: 'GBP',
      frequency: 'monthly', anchorDate: '2026-01-31', anchorMode: 'month_end', time: '09:00', timezone: 'Asia/Shanghai',
      catchUpPolicy: 'all', autoCreate: true, status: 'active',
    } as ScheduledTransaction;
    await store.scheduledTransactions.put(schedule);

    expect(await runDueScheduledTransactions(store, new Date('2026-03-31T02:00:00.000Z'))).toMatchObject({ created: 3, skipped: 0, errors: [] });
    expect((await store.scheduledExecutions.list()).map((row) => row.occurrenceDate)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
    expect((await store.transactions.list()).map((row) => row.date)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
    expect(await runDueScheduledTransactions(store, new Date('2026-03-31T03:00:00.000Z'))).toMatchObject({ created: 0, skipped: 0, errors: [] });
    expect(await materializeScheduledTransaction(store, schedule.id, 2)).toMatchObject({ id: 'scheduled-transaction-monthly-rent-2' });
    await store.close();
  });

  it('acknowledges account-free repayments without postings and completes a single occurrence idempotently', async () => {
    const store = await openTransactionLedger();
    try {
      const schedule: ScheduledTransaction = { ...base(), id: 'independent-repayment', name: '借款还款', type: 'expense', category: 'food', amount: '123456789.12', assetId: 'GBP',
        frequency: 'daily', anchorDate: '2026-03-10', endDate: '2026-03-10', anchorMode: 'calendar_day', timezone: 'Asia/Shanghai', catchUpPolicy: 'all', autoCreate: false, status: 'active' };
      await store.scheduledTransactions.put(schedule);
      const first = await acknowledgeScheduledTransaction(store, schedule.id, 0);
      expect(first).toMatchObject({ status: 'skipped', occurrenceDate: '2026-03-10' });
      expect(first.transactionId).toBeUndefined();
      expect(first.completedAt).toBeTruthy();
      expect(await acknowledgeScheduledTransaction(store, schedule.id, 0)).toMatchObject({ id: first.id, version: first.version });
      expect(await store.transactions.list()).toEqual([]);
      await expect(materializeScheduledTransaction(store, schedule.id, 0)).rejects.toThrow('跳过');
      expect(await previewScheduledBacklog(store, new Date('2026-03-11T12:00:00Z'))).toEqual([]);
      expect((await exportLedger(store)).scheduledExecutions).toEqual(expect.arrayContaining([expect.objectContaining({ id: first.id, status: 'skipped' })]));
    } finally { await store.close(); }
  });

  it('allows either a posting or a no-posting acknowledgement, never both, across two clients', async () => {
    const location = join(tmpdir(), `zichan-bill-race-${newId()}.sqlite`);
    const first = await openLedger({ filename: location, deviceId: 'first-device' });
    await seedTransactionLedger(first);
    const second = await openLedger({ filename: location, deviceId: 'other-device' });
    try {
      const schedule: ScheduledTransaction = { ...base(), id: 'bill-race', name: '房租', type: 'expense', category: 'food', amount: '100.01', assetId: 'GBP',
        frequency: 'monthly', anchorDate: '2026-03-10', anchorMode: 'calendar_day', timezone: 'Asia/Shanghai', catchUpPolicy: 'all', autoCreate: false, status: 'active' };
      await first.scheduledTransactions.put(schedule);
      const results = await Promise.allSettled([acknowledgeScheduledTransaction(first, schedule.id, 0), materializeScheduledTransaction(second, schedule.id, 0)]);
      expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
      const execution = await first.scheduledExecutions.get(scheduleExecutionId(schedule.id, 0));
      const rows = await first.transactions.list();
      expect(rows).toHaveLength(execution?.status === 'created' ? 1 : 0);
      expect(execution?.status === 'created' || execution?.status === 'skipped').toBe(true);
    } finally { await first.close(); await second.close(); rmSync(location, { force: true }); }
  });

  it('does not truncate daily schedules beyond 1000 occurrences', async () => {
    const store = await openTransactionLedger();
    const schedule: ScheduledTransaction = {
      ...base(), id: 'daily-3y', name: '每日咖啡', type: 'expense', category: 'food', amount: '9.90', assetId: 'GBP',
      frequency: 'daily', anchorDate: '2023-01-01', anchorMode: 'calendar_day', time: '09:00', timezone: 'Asia/Shanghai',
      catchUpPolicy: 'all', autoCreate: true, status: 'active',
    } as ScheduledTransaction;
    await store.scheduledTransactions.put(schedule);

    // 2023-01-01 → 2026-03-01 共 1156 期,超过原 1000 期上限。
    const backlog = await previewScheduledBacklog(store, new Date('2026-03-01T02:00:00.000Z'));
    expect(backlog.length).toBe(1156);
    expect(backlog[0]).toMatchObject({ occurrenceIndex: 0, occurrenceDate: '2023-01-01', status: 'pending' });
    expect(backlog[1155]).toMatchObject({ occurrenceIndex: 1155, occurrenceDate: '2026-03-01', status: 'pending' });

    // 启动触发每轮有界，不会因多年积压卡住界面；剩余期次留给后续轮次。
    const result = await runDueScheduledTransactions(store, new Date('2026-03-01T02:00:00.000Z'));
    expect(result.created).toBe(100);
    expect(result.backlog).toBe(1156);
    expect(result.errors).toEqual([]);
    expect((await store.scheduledExecutions.list()).length).toBe(100);
    expect(await previewScheduledBacklog(store, new Date('2026-03-01T02:00:00.000Z'))).toHaveLength(1056);
    await store.close();
  });

  it('validates coordinated reconciliation changes at the outer transaction boundary', async () => {
    const store = await openTransactionLedger();
    const transaction = await saveTransaction(store, tx({ amount: '22', accountId: 'bank', status: 'cleared' }));
    const session = await closeReconciliation(store, {
      accountId: 'bank', assetId: 'GBP', statementDate: '2026-03-31', statementBalance: '-22',
      selectedTransactionIds: [transaction.id],
    });
    const [item] = await store.reconciliationItems.list({ where: { reconciliationId: session.id } });

    await store.transaction(async (transactionStore) => {
      const currentTransaction = (await transactionStore.transactions.get(transaction.id))!;
      const currentItem = (await transactionStore.reconciliationItems.get(item!.id))!;
      const currentSession = (await transactionStore.reconciliationSessions.get(session.id))!;
      await transactionStore.transactions.put({ ...currentTransaction, amount: '23' });
      await transactionStore.reconciliationItems.put({ ...currentItem, postingAmount: '-23' });
      await transactionStore.reconciliationSessions.put({
        ...currentSession,
        statementBalance: '-23',
        selectedTotal: '-23',
        clearedBalance: '-23',
        difference: '0',
      });
    });

    expect(await store.transactions.get(transaction.id)).toMatchObject({ amount: '23' });
    expect(await store.reconciliationItems.get(item!.id)).toMatchObject({ postingAmount: '-23' });
    const savedSession = (await store.reconciliationSessions.get(session.id))!;
    await expect(store.assertReconciliationAggregate(
      savedSession,
      await store.reconciliationItems.list({ where: { reconciliationId: session.id } }),
    )).resolves.toBeUndefined();
    await store.close();
  });

  it('materializes one occurrence once across two stores sharing the same database', async () => {
    const filename = join(tmpdir(), `zichan-scheduled-concurrency-${newId()}.sqlite`);
    let first: Awaited<ReturnType<typeof openLedger>> | undefined;
    let second: Awaited<ReturnType<typeof openLedger>> | undefined;
    try {
      first = await openLedger({ filename, deviceId: 'window-a' });
      await seedTransactionLedger(first);
      const schedule: ScheduledTransaction = {
        ...base(), id: 'shared-daily', name: '共享日计划', type: 'expense', category: 'food', amount: '8.88', assetId: 'GBP',
        frequency: 'daily', anchorDate: '2026-03-01', anchorMode: 'calendar_day', time: '09:00', timezone: 'Asia/Shanghai',
        catchUpPolicy: 'all', autoCreate: true, status: 'active',
      } as ScheduledTransaction;
      await first.scheduledTransactions.put(schedule);
      second = await openLedger({ filename, deviceId: 'window-b' });

      const [left, right] = await Promise.all([
        materializeScheduledTransaction(first, schedule.id, 0),
        materializeScheduledTransaction(second, schedule.id, 0),
      ]);

      const transactionId = scheduledTransactionId(schedule.id, 0);
      const executionId = scheduleExecutionId(schedule.id, 0);
      expect(left.id).toBe(transactionId);
      expect(right.id).toBe(transactionId);
      expect(await first.transactions.get(transactionId)).toMatchObject({ version: 1, scheduledExecutionId: executionId });
      const savedExecution = (await first.scheduledExecutions.get(executionId))!;
      expect(savedExecution).toMatchObject({
        version: 2,
        status: 'created',
        transactionId,
      });
      expect(savedExecution.lastError).toBeUndefined();
      expect(savedExecution.nextRetryAt).toBeUndefined();
      expect(await first.operationLog({ entityType: 'transaction', entityId: transactionId })).toHaveLength(1);
      expect(await first.operationLog({ entityType: 'scheduled_execution', entityId: executionId })).toHaveLength(1);
      expect((await first.listAuditBatches({ limit: 100 }))
        .filter((batch) => batch.label === `生成定期交易 ${schedule.name}`)).toHaveLength(1);

      const beforeTransaction = (await first.transactions.get(transactionId))!;
      const beforeExecution = (await first.scheduledExecutions.get(executionId))!;
      await expect(materializeScheduledTransaction(second, schedule.id, 0)).resolves.toMatchObject({ id: transactionId });
      expect(await first.transactions.get(transactionId)).toEqual(beforeTransaction);
      expect(await first.scheduledExecutions.get(executionId)).toEqual(beforeExecution);
    } finally {
      await second?.close();
      await first?.close();
      for (const suffix of ['', '-wal', '-shm']) rmSync(`${filename}${suffix}`, { force: true });
    }
  });

  it('does not let an expired scheduled claim overwrite a later success as failed', async () => {
    const store = await openTransactionLedger();
    const schedule: ScheduledTransaction = {
      ...base(), id: 'claim-takeover', name: '租约接管', type: 'expense', category: 'food', amount: '6.66', assetId: 'GBP',
      frequency: 'daily', anchorDate: '2026-03-01', anchorMode: 'calendar_day', time: '09:00', timezone: 'Asia/Shanghai',
      catchUpPolicy: 'all', autoCreate: true, status: 'active',
    } as ScheduledTransaction;
    await store.scheduledTransactions.put(schedule);
    const executionId = scheduleExecutionId(schedule.id, 0);
    const transactionId = scheduledTransactionId(schedule.id, 0);
    const claimInput = {
      id: executionId,
      scheduleId: schedule.id,
      occurrenceIndex: 0,
      occurrenceDate: '2026-03-01',
      transactionId,
      createdAt: '2026-03-01T09:00:00.000Z',
    };
    const stale = await store.claimScheduledExecution({
      ...claimInput,
      attemptedAt: '2026-03-01T00:00:00.000Z',
      leaseUntil: '2026-03-01T00:01:00.000Z',
    });
    expect(stale.state).toBe('claimed');
    if (stale.state !== 'claimed') throw new Error('测试未取得初始租约');
    const winner = await store.claimScheduledExecution({
      ...claimInput,
      attemptedAt: '2026-03-01T00:02:00.000Z',
      leaseUntil: '2026-03-01T00:03:00.000Z',
    });
    expect(winner.state).toBe('claimed');
    if (winner.state !== 'claimed') throw new Error('测试未接管过期租约');

    await store.transaction(async (transactionStore) => {
      const owned = (await transactionStore.getScheduledExecutionClaim(executionId, winner.token))!;
      await saveTransaction(transactionStore, tx({
        id: transactionId,
        date: '2026-03-01',
        amount: schedule.amount,
        scheduledExecutionId: executionId,
      }));
      await transactionStore.scheduledExecutions.put({
        ...owned,
        status: 'created',
        transactionId,
        completedAt: '2026-03-01T00:02:01.000Z',
        lastError: undefined,
        nextRetryAt: undefined,
      });
    });

    const staleFailureRecorded = await store.transaction(async (transactionStore) => {
      const owned = await transactionStore.getScheduledExecutionClaim(executionId, stale.token);
      if (!owned) return false;
      await transactionStore.scheduledExecutions.put({
        ...owned,
        status: 'failed',
        lastError: '晚到的失败',
      });
      return true;
    });
    expect(staleFailureRecorded).toBe(false);
    expect(await store.scheduledExecutions.get(executionId)).toMatchObject({
      status: 'created',
      transactionId,
    });
    await store.close();
  });

  it('allows different ledgers to run scheduled work concurrently', async () => {
    const first = await openTransactionLedger();
    const second = await openTransactionLedger();
    const schedule = (id: string): ScheduledTransaction => ({
      ...base(), id, name: id, type: 'expense', category: 'food', amount: '1', assetId: 'GBP',
      frequency: 'daily', anchorDate: '2026-03-01', anchorMode: 'calendar_day', time: '09:00', timezone: 'Asia/Shanghai',
      catchUpPolicy: 'all', autoCreate: true, status: 'active',
    } as ScheduledTransaction);
    try {
      await first.scheduledTransactions.put(schedule('first-ledger-daily'));
      await second.scheduledTransactions.put(schedule('second-ledger-daily'));
      const [firstResult, secondResult] = await Promise.all([
        runDueScheduledTransactions(first, new Date('2026-03-01T02:00:00.000Z')),
        runDueScheduledTransactions(second, new Date('2026-03-01T02:00:00.000Z')),
      ]);
      expect(firstResult).toMatchObject({ created: 1, errors: [] });
      expect(secondResult).toMatchObject({ created: 1, errors: [] });
    } finally {
      await first.close();
      await second.close();
    }
  });

  it('orders same-day transactions by payment time descending across browse pages and dashboard recent list', async () => {
    const store = await openTransactionLedger();
    try {
      const entries = [
        tx({
          id: 'tx-morning-backfilled',
          date: '2026-03-10',
          time: '08:15',
          timezone: 'Asia/Shanghai',
          createdAt: '2026-03-10T15:00:00.000Z',
          updatedAt: '2026-03-10T16:00:00.000Z',
          amount: '12',
        }),
        tx({
          id: 'tx-evening',
          date: '2026-03-10',
          time: '19:30',
          timezone: 'Asia/Shanghai',
          createdAt: '2026-03-10T11:31:00.000Z',
          updatedAt: '2026-03-10T11:31:00.000Z',
          amount: '88',
        }),
        tx({
          id: 'tx-noon-sec',
          date: '2026-03-10',
          time: '12:00:30',
          timezone: 'Asia/Shanghai',
          createdAt: '2026-03-10T04:01:00.000Z',
          updatedAt: '2026-03-10T04:01:00.000Z',
          amount: '25',
        }),
        tx({
          id: 'tx-noon-min',
          date: '2026-03-10',
          time: '12:00',
          timezone: 'Asia/Shanghai',
          createdAt: '2026-03-10T04:05:00.000Z',
          updatedAt: '2026-03-10T04:05:00.000Z',
          amount: '20',
        }),
        tx({
          id: 'tx-date-only-early-edited',
          date: '2026-03-10',
          createdAt: '2026-03-10T01:00:00.000Z',
          updatedAt: '2026-03-10T20:00:00.000Z',
          amount: '5',
        }),
        tx({
          id: 'tx-date-only-late',
          date: '2026-03-10',
          createdAt: '2026-03-10T09:00:00.000Z',
          updatedAt: '2026-03-10T09:00:00.000Z',
          amount: '6',
        }),
      ];
      for (const entry of entries) {
        await saveTransaction(store, entry);
      }

      const expectedOrder = [
        'tx-evening',
        'tx-noon-sec',
        'tx-noon-min',
        'tx-morning-backfilled',
        'tx-date-only-late',
        'tx-date-only-early-edited',
      ];

      const full = await store.transactionBrowsePage({ from: '2026-03-10', to: '2026-03-10', limit: 20 });
      expect(full.transactions.map((row) => row.id)).toEqual(expectedOrder);

      const pagedIds: string[] = [];
      for await (const page of store.iterateTransactionBrowse({ from: '2026-03-10', to: '2026-03-10', pageSize: 2 })) {
        pagedIds.push(...page.transactions.map((row) => row.id));
      }
      expect(pagedIds).toEqual(expectedOrder);

      const dashboard = await store.dashboardTransactionReadModel({ from: '2026-03-10', to: '2026-03-10', activityLimit: 10 });
      expect(dashboard.recentTransactions.map((row) => row.id)).toEqual(expectedOrder);
    } finally {
      await store.close();
    }
  });
});
