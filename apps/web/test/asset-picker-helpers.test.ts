import { describe, expect, it } from 'vitest';
import { assetPresetGroupsForScope, formatAssetLabel } from '../src/assetPresets.js';

describe('formatAssetLabel', () => {
  it('formats code and name with a middle dot when distinct', () => {
    expect(formatAssetLabel({ code: 'CNY', name: '人民币' })).toBe('CNY · 人民币');
    expect(formatAssetLabel({ code: 'SOL', name: 'Solana' })).toBe('SOL · Solana');
  });

  it('omits duplicated names when code and name match case-insensitively', () => {
    expect(formatAssetLabel({ code: 'XRP', name: 'XRP' })).toBe('XRP');
    expect(formatAssetLabel({ code: 'BNB', name: 'bnb' })).toBe('BNB');
    expect(formatAssetLabel({ code: 'USD', name: '' })).toBe('USD');
  });
});

describe('assetPresetGroupsForScope', () => {
  it('returns no presets when scope is none', () => {
    expect(assetPresetGroupsForScope('none', [])).toEqual([]);
  });

  it('deduplicates existing codes case-insensitively across scopes', () => {
    const fiatOnly = assetPresetGroupsForScope('fiat', ['cny', 'USD']);
    expect(fiatOnly.map((group) => group.label)).toEqual(['法币']);
    const fiatCodes = fiatOnly[0]!.presets.map((preset) => preset.code);
    expect(fiatCodes).not.toContain('CNY');
    expect(fiatCodes).not.toContain('USD');
    expect(fiatCodes).toContain('HKD');

    const allGroups = assetPresetGroupsForScope('all', ['CNY', 'BTC']);
    expect(allGroups.map((group) => group.label)).toEqual(['法币', '稳定币', '加密资产', 'Meme 币']);
    const cryptoGroup = allGroups.find((group) => group.label === '加密资产');
    expect(cryptoGroup?.presets.map((preset) => preset.code)).not.toContain('BTC');
  });
});
