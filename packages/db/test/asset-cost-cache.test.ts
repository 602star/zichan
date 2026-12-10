import { describe, expect, it } from 'vitest';
import { newId } from '@zichan/core';
import { openLedger } from '../src/node.js';
import { confirmCostBasisOpening, previewCostBasisOpening, readAssetCostState } from '../src/index.js';

const base = () => ({ id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false });

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function createCostStore() {
  const store = await openLedger();
  for (const id of ['CNY', 'USD']) {
    await store.assets.put({
      ...base(),
      id,
      name: id,
      code: id,
      type: 'fiat',
      decimals: 2,
      isActive: true,
    });
  }
  await store.accounts.put({
    ...base(),
    id: 'wallet',
    name: '钱包',
    kind: 'wallet',
    isActive: true,
    openingAssetId: 'USD',
    openingBalance: '100',
    balanceStartAt: '2026-01-01T00:00:00.000Z',
    balanceStartDate: '2026-01-01',
  });
  const preview = await previewCostBasisOpening(store, '2026-01-02T00:00:00Z', 'CNY');
  preview.opening.items[0]!.costInBase = '700';
  await confirmCostBasisOpening(store, preview);
  await flushMicrotasks();
  return store;
}

describe('readAssetCostState event-driven cache', () => {
  it('reuses cached state across repeated reads and unrelated table writes', async () => {
    const store = await createCostStore();
    try {
      const first = await readAssetCostState(store);
      const second = await readAssetCostState(store);
      expect(first).toBeDefined();
      expect(second).toBe(first);

      // Writing an unrelated table (payees) must not invalidate cost state.
      await store.payees.put({
        ...base(),
        name: '咖啡店',
        isActive: true,
      });
      await flushMicrotasks();

      const third = await readAssetCostState(store);
      expect(third).toBe(first);
    } finally {
      await store.close();
    }
  });

  it('invalidates cached state when a cost-relevant entity changes and bypasses cache inside transactions', async () => {
    const store = await createCostStore();
    try {
      const before = await readAssetCostState(store);
      expect(before?.positions[0]?.quantity).toBe('100');

      const inTx = await store.transaction(async (txStore) => {
        expect(txStore.inTransaction).toBe(true);
        const inside = await readAssetCostState(txStore);
        // Transaction-scoped reads bypass the top-level cache.
        expect(inside).not.toBe(before);
        return inside;
      });
      expect(inTx?.positions[0]?.quantity).toBe('100');

      const account = (await store.accounts.get('wallet'))!;
      await store.accounts.put({ ...account, name: '钱包-新名称' });
      await flushMicrotasks();

      const after = await readAssetCostState(store);
      expect(after).not.toBe(before);
      expect(after?.positions[0]?.quantity).toBe('100');
    } finally {
      await store.close();
    }
  });
});
