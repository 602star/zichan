import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/db/snapshot.js';
import { isLeafTransactionCategory } from '../src/screens/transactions/shared.js';

function makeSnap(categories: Snapshot['categories']): Snapshot {
  return { categories } as Snapshot;
}

describe('isLeafTransactionCategory', () => {
  it('accepts stored leaf categories and rejects stored parents or deleted rows', () => {
    const snap = makeSnap([
      {
        id: 'expense_shopping',
        name: '购物消费',
        type: 'expense',
        color: '#8b5cf6',
        sortOrder: 1,
        isActive: true,
        isDeleted: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        version: 1,
      },
      {
        id: 'digital_electronics',
        name: '数码电子',
        type: 'expense',
        parentId: 'expense_shopping',
        color: '#4f46e5',
        sortOrder: 2,
        isActive: true,
        isDeleted: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        version: 1,
      },
      {
        id: 'deleted_leaf',
        name: '已删除分类',
        type: 'expense',
        parentId: 'expense_shopping',
        color: '#4f46e5',
        sortOrder: 3,
        isActive: false,
        isDeleted: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        version: 1,
      },
    ]);

    expect(isLeafTransactionCategory('digital_electronics', snap)).toBe(true);
    expect(isLeafTransactionCategory('expense_shopping', snap)).toBe(false);
    expect(isLeafTransactionCategory('deleted_leaf', snap)).toBe(false);
  });

  it('accepts unenabled catalog-only leaf categories while rejecting catalog parents and unknown ids', () => {
    const snap = makeSnap([]);
    expect(isLeafTransactionCategory('computer_accessories', snap)).toBe(true);
    expect(isLeafTransactionCategory('expense_shopping', snap)).toBe(false);
    expect(isLeafTransactionCategory('nonexistent_category', snap)).toBe(false);
  });
});
