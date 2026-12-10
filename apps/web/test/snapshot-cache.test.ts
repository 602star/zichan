import { describe, expect, it, vi } from 'vitest';
import { newId } from '@zichan/core';
import { openLedger } from '@zichan/db/node';
import { loadLedgerReferenceData, loadSnapshot } from '../src/db/snapshot.js';

const base = () => ({ id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false });

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('snapshot per-field read cache', () => {
  it('caches unchanged collections across loadSnapshot calls and invalidates only mutated tables', async () => {
    const store = await openLedger();
    try {
      await store.assets.put({
        ...base(),
        id: 'CNY',
        code: 'CNY',
        name: '人民币',
        type: 'fiat',
        decimals: 2,
        isActive: true,
      });
      await store.accounts.put({
        ...base(),
        id: 'cash',
        name: '现金',
        kind: 'cash',
        isActive: true,
      });
      await flushMicrotasks();

      const assetCountSpy = vi.spyOn(store.assets, 'count');
      const payeeCountSpy = vi.spyOn(store.payees, 'count');

      const first = await loadSnapshot(store, 'transactions');
      expect(first.assets).toHaveLength(1);
      expect(assetCountSpy).toHaveBeenCalledTimes(1);
      expect(payeeCountSpy).toHaveBeenCalledTimes(1);

      // Second read hits cache for both assets and payees.
      const second = await loadSnapshot(store, 'transactions');
      expect(second.assets).toBe(first.assets);
      expect(assetCountSpy).toHaveBeenCalledTimes(1);
      expect(payeeCountSpy).toHaveBeenCalledTimes(1);

      // Mutating payees invalidates only payees, leaving assets cached.
      await store.payees.put({
        ...base(),
        name: '咖啡店',
        isActive: true,
      });
      await flushMicrotasks();

      const third = await loadSnapshot(store, 'transactions');
      expect(third.assets).toBe(first.assets);
      expect(third.payees).toHaveLength(1);
      expect(assetCountSpy).toHaveBeenCalledTimes(1);
      expect(payeeCountSpy).toHaveBeenCalledTimes(2);
    } finally {
      await store.close();
    }
  });

  it('loads and caches low-frequency reference data via loadLedgerReferenceData', async () => {
    const store = await openLedger();
    try {
      await store.assets.put({
        ...base(),
        id: 'CNY',
        code: 'CNY',
        name: '人民币',
        type: 'fiat',
        decimals: 2,
        isActive: true,
      });
      await flushMicrotasks();

      const ref1 = await loadLedgerReferenceData(store);
      const ref2 = await loadLedgerReferenceData(store);
      expect(ref1.assets).toHaveLength(1);
      expect(ref2.assets).toBe(ref1.assets);

      await store.assets.put({
        ...base(),
        id: 'USD',
        code: 'USD',
        name: '美元',
        type: 'fiat',
        decimals: 2,
        isActive: true,
      });
      await flushMicrotasks();

      const ref3 = await loadLedgerReferenceData(store);
      expect(ref3.assets).toHaveLength(2);
      expect(ref3.assets).not.toBe(ref1.assets);
    } finally {
      await store.close();
    }
  });
});
