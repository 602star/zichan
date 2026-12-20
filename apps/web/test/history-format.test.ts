import { describe, expect, it } from 'vitest';
import type { AuditBatch, OperationLogEntry } from '@zichan/core';
import {
  eventKindLabel,
  eventSearchText,
  eventTagTone,
  eventsToCsv,
  eventsToReadableJson,
  historyListMeta,
  historyListSummary,
  matchesOpFilter,
  type HistoryEvent,
} from '../src/history-format.js';

function makeBatch(overrides: Partial<AuditBatch> = {}): AuditBatch {
  return {
    id: 'batch-1',
    type: 'user',
    label: '保存流水及附件',
    startedAt: '2026-12-20T04:10:00.000Z',
    entityCount: 1,
    deviceId: 'dev-1',
    ...overrides,
  };
}

function makeLog(overrides: Partial<OperationLogEntry> = {}): OperationLogEntry {
  return {
    id: 'log-1',
    at: '2026-12-20T04:10:00.000Z',
    entityType: 'transaction',
    entityId: 'tx-1',
    op: 'create',
    version: 1,
    changedKeys: ['description', 'amount', 'type'],
    afterPayload: JSON.stringify({
      id: 'tx-1',
      type: 'expense',
      description: '星巴克拿铁',
      amount: '38.00',
      date: '2026-12-20',
    }),
    ...overrides,
  };
}

describe('history-format readable summaries, filters, and exports', () => {
  it('promotes single-entity save batches to their real action and readable summary', () => {
    const event: HistoryEvent = {
      kind: 'batch',
      id: 'batch:batch-1',
      at: '2026-12-20T04:10:00.000Z',
      batch: makeBatch({ entityCount: 3 }),
      logs: [
        makeLog({ id: 'log-tx', batchId: 'batch-1' }),
        makeLog({
          id: 'log-att-1',
          batchId: 'batch-1',
          entityType: 'attachment',
          entityId: 'att-1',
          changedKeys: ['fileName'],
          afterPayload: JSON.stringify({ id: 'att-1', fileName: 'receipt-1.jpg' }),
        }),
        makeLog({
          id: 'log-att-2',
          batchId: 'batch-1',
          entityType: 'attachment',
          entityId: 'att-2',
          changedKeys: ['fileName'],
          afterPayload: JSON.stringify({ id: 'att-2', fileName: 'receipt-2.jpg' }),
        }),
      ],
    };

    expect(eventKindLabel(event)).toBe('新增');
    expect(eventTagTone(event)).toBe('create');
    expect(historyListSummary(event, null)).toBe('新增流水「星巴克拿铁 · 支出 38.00」');
    expect(historyListMeta(event, null)).toContain('含 2 项附件');
    expect(matchesOpFilter(event, 'create')).toBe(true);
    expect(matchesOpFilter(event, 'delete')).toBe(false);
    expect(eventSearchText(event, null)).toContain('星巴克拿铁');
  });

  it('summarizes multi-record sync batches with representative items', () => {
    const event: HistoryEvent = {
      kind: 'batch',
      id: 'batch:sync-1',
      at: '2026-12-20T04:49:00.000Z',
      batch: makeBatch({ id: 'sync-1', type: 'sync', label: '同步提交', entityCount: 2 }),
      logs: [
        makeLog({ id: 'log-1', batchId: 'sync-1', op: 'create', afterPayload: JSON.stringify({ id: 'tx-1', type: 'expense', description: '地铁', amount: '6.00' }) }),
        makeLog({ id: 'log-2', batchId: 'sync-1', op: 'update', entityType: 'fixed_asset', entityId: 'fa-1', changedKeys: ['name'], beforePayload: JSON.stringify({ name: '旧电脑' }), afterPayload: JSON.stringify({ name: 'MacBook Pro' }) }),
      ],
    };

    expect(eventKindLabel(event)).toBe('同步');
    expect(historyListSummary(event, null)).toContain('同步提交（2 项）');
    expect(historyListSummary(event, null)).toContain('地铁');
    expect(historyListSummary(event, null)).toContain('MacBook Pro');
  });

  it('expands batch changes into readable CSV rows and JSON readableChanges', () => {
    const event: HistoryEvent = {
      kind: 'batch',
      id: 'batch:edit-1',
      at: '2026-12-20T05:00:00.000Z',
      batch: makeBatch({ id: 'edit-1', label: '保存流水及附件', entityCount: 1 }),
      logs: [
        makeLog({
          id: 'log-edit',
          batchId: 'edit-1',
          op: 'update',
          changedKeys: ['amount'],
          beforePayload: JSON.stringify({ id: 'tx-1', type: 'expense', description: '午餐', amount: '28.00' }),
          afterPayload: JSON.stringify({ id: 'tx-1', type: 'expense', description: '午餐', amount: '35.00' }),
        }),
      ],
    };

    const csv = eventsToCsv([event], null);
    expect(csv).toContain('对象名称');
    expect(csv).toContain('变更明细');
    expect(csv).toContain('午餐 · 支出 35.00');
    expect(csv).toContain('金额: 28.00 → 35.00');
    expect(csv).toContain('保存流水及附件');

    const json = JSON.parse(eventsToReadableJson([event], null));
    expect(json.events[0].readableSummary).toBe('修改流水「午餐 · 支出 35.00」');
    expect(json.events[0].readableChanges[0].changes).toEqual([
      { field: 'amount', label: '金额', before: '28.00', after: '35.00' },
    ]);
  });
});
