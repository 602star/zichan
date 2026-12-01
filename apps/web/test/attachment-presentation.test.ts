import { describe, expect, it } from 'vitest';
import type { Attachment, FixedAsset, FixedAssetEvent, Transaction } from '@zichan/core';
import type { AttachmentReplicaBlobRow, SqlLedgerStore } from '@zichan/db';
import {
  classifyAttachmentHealth,
  isGenericAttachmentFileName,
  resolveAttachmentTargets,
  suggestAttachmentFileName,
} from '../src/attachment-presentation.js';

function makeAttachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: 'att-1',
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:00:00.000Z',
    version: 1,
    isDeleted: false,
    entityType: 'transaction',
    entityId: 'tx-1',
    fileName: '订单凭证.png',
    mimeType: 'image/png',
    sizeBytes: 12000,
    sha256: 'a'.repeat(64),
    ...overrides,
  };
}

describe('附件自动命名', () => {
  it('能识别常见默认/拍照/脱敏文件名，不误改已有明确名称', () => {
    expect(isGenericAttachmentFileName('订单凭证.png')).toBe(true);
    expect(isGenericAttachmentFileName('IMG_20261130_123456.jpg')).toBe(true);
    expect(isGenericAttachmentFileName('Screenshot_2026-11-30-10-00.png')).toBe(true);
    expect(isGenericAttachmentFileName('微信图片_20261130120000.jpg')).toBe(true);
    expect(isGenericAttachmentFileName('image.png')).toBe(true);
    expect(isGenericAttachmentFileName('京东MacBook电子发票.pdf')).toBe(false);
    expect(isGenericAttachmentFileName('2026-11-30_山姆_订单凭证.png')).toBe(false);
  });

  it('按日期、摘要与用途生成可读文件名，并自动去重和过滤非法字符', () => {
    const used = new Set<string>();
    expect(
      suggestAttachmentFileName('订单凭证.png', { date: '2026-11-30', summary: '山姆:会员店/北京', fallbackLabel: '凭证' }, used),
    ).toBe('2026-11-30_山姆 会员店 北京_订单凭证.png');

    expect(
      suggestAttachmentFileName('订单凭证.png', { date: '2026-11-30', summary: '山姆:会员店/北京', fallbackLabel: '凭证' }, used),
    ).toBe('2026-11-30_山姆 会员店 北京_订单凭证_2.png');

    expect(
      suggestAttachmentFileName('IMG_0012.JPG', { date: '2026-11-28', summary: 'MacBook Pro', role: 'invoice' }, used),
    ).toBe('2026-11-28_MacBook Pro_发票.jpg');

    expect(
      suggestAttachmentFileName('保修协议扫描件.pdf', { date: '2026-11-28', summary: 'MacBook Pro', role: 'warranty' }, used),
    ).toBe('保修协议扫描件.pdf');
  });
});

describe('附件关联解析与健康状态分类', () => {
  it('将流水、已作废流水、物品、物品事件和孤立附件解析为人类可读摘要与跳转目标', async () => {
    const activeTx: Transaction = {
      id: 'tx-active',
      createdAt: '2026-11-30T08:00:00.000Z',
      updatedAt: '2026-11-30T08:00:00.000Z',
      version: 1,
      isDeleted: false,
      type: 'expense',
      date: '2026-11-30',
      amount: '128.50',
      assetId: 'asset-cny',
      category: 'food_dining',
      merchant: '山姆会员商店',
      description: '周末采购',
      status: 'cleared',
      recordState: 'active',
    };
    const voidedTx: Transaction = {
      ...activeTx,
      id: 'tx-voided',
      merchant: '重复测试单',
      recordState: 'voided',
    };
    const fixedAsset: FixedAsset = {
      id: 'fa-1',
      createdAt: '2026-06-12T08:00:00.000Z',
      updatedAt: '2026-06-12T08:00:00.000Z',
      version: 1,
      isDeleted: false,
      name: 'MacBook Pro 14',
      categoryId: 'fc-1',
      purchaseDate: '2026-06-12',
      purchaseCostBase: '14999',
      status: 'active',
    };
    const fixedEvent: FixedAssetEvent = {
      id: 'fe-1',
      createdAt: '2026-10-01T08:00:00.000Z',
      updatedAt: '2026-10-01T08:00:00.000Z',
      version: 1,
      isDeleted: false,
      fixedAssetId: 'fa-1',
      type: 'repair',
      date: '2026-10-01',
      amountBase: '300',
      note: '更换电池',
    };

    const store = {
      transactions: { get: async (id: string) => ({ 'tx-active': activeTx, 'tx-voided': voidedTx }[id]) },
      fixedAssets: { get: async (id: string) => (id === 'fa-1' ? fixedAsset : undefined) },
      fixedAssetEvents: { get: async (id: string) => (id === 'fe-1' ? fixedEvent : undefined) },
      fixedAssetConsumables: { get: async () => undefined },
      fixedAssetUsageLogs: { get: async () => undefined },
      conversionChains: { get: async () => undefined },
      gameRecords: { get: async () => undefined },
    } as unknown as SqlLedgerStore;

    const attachments = [
      makeAttachment({ id: 'a1', entityType: 'transaction', entityId: 'tx-active' }),
      makeAttachment({ id: 'a2', entityType: 'transaction', entityId: 'tx-voided' }),
      makeAttachment({ id: 'a3', entityType: 'fixed_asset', entityId: 'fa-1', role: 'invoice' }),
      makeAttachment({ id: 'a4', entityType: 'fixed_asset_event', entityId: 'fe-1' }),
      makeAttachment({ id: 'a5', entityType: 'transaction', entityId: 'tx-missing' }),
    ];

    const resolved = await resolveAttachmentTargets(store, attachments, {
      assets: [{ id: 'asset-cny', code: 'CNY', name: '人民币' } as never],
      accounts: [],
      categories: [{ id: 'food_dining', name: '餐饮', type: 'expense' } as never],
      games: [],
      seasons: [],
      gameAccounts: [],
      priceMarks: [],
    });

    expect(resolved['a1']).toMatchObject({
      status: 'active',
      typeLabel: '流水',
      title: '2026-11-30 · 128.50 CNY · 山姆会员商店',
      navTarget: { screen: 'transactions', tab: 'records', id: 'tx-active' },
    });
    expect(resolved['a2']?.status).toBe('voided');
    expect(resolved['a3']).toMatchObject({
      status: 'active',
      typeLabel: '物品',
      title: 'MacBook Pro 14 · 2026-06-12 购入',
      navTarget: { screen: 'fixed', id: 'fa-1' },
    });
    expect(resolved['a4']).toMatchObject({
      status: 'active',
      typeLabel: '物品事件',
      title: 'MacBook Pro 14 · 维修 · 2026-10-01',
      navTarget: { screen: 'fixed', id: 'fa-1' },
    });
    expect(resolved['a5']).toMatchObject({
      status: 'missing',
      title: '关联记录已不存在',
    });

    const remoteAvailable: AttachmentReplicaBlobRow[] = [{
      profileId: 'p1',
      sha256: 'a'.repeat(64),
      remoteBlobId: 'b1',
      state: 'available',
      keyVersion: 1,
      updatedAt: '2026-11-30T10:00:00.000Z',
    }];

    expect(classifyAttachmentHealth(attachments[4]!, resolved['a5'], 'ready', [], false)).toEqual(['orphan']);
    expect(classifyAttachmentHealth(attachments[1]!, resolved['a2'], 'ready', [], false)).toEqual(['voided']);
    expect(classifyAttachmentHealth(attachments[0]!, resolved['a1'], 'missing', [], false)).toEqual(['missing_body']);
    expect(classifyAttachmentHealth(attachments[0]!, resolved['a1'], 'missing', remoteAvailable, false)).toEqual([]);
    expect(classifyAttachmentHealth(attachments[0]!, resolved['a1'], 'missing', [], true)).toEqual([]);
  });
});
