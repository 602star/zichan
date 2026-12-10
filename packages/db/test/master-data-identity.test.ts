import { describe, it, expect } from 'vitest';
import {
  checkConsistency,
  exportLedger,
  importLedger,
  mergeMasterData,
} from '../src/index.js';
import {
  memoryCommitTransport,
  syncReplica,
} from '../src/sync.js';
import { openLedger } from '../src/node.js';
import { DuplicateMasterDataError, duplicateMasterData } from '../src/master-data-identity.js';
const base = (id: string) => ({ id, createdAt: '', updatedAt: '', version: 1, isDeleted: false });
describe('shared identity validation', () => {
  it('enforces account, season, tag and payee scope in the repository, allowing unrelated edits', async () => {
    const store = await openLedger({ deviceId: 'identity' });
    try {
      await store.games.put({ ...base('game'), name: 'Game', enableSeason: true, isActive: true });
      const season = await store.gameSeasons.put({ ...base('s'), name: ' S1 ', gameId: 'game', status: 'active' });
      await expect(store.gameSeasons.put({ ...base('s2'), name: 's1', gameId: 'game', status: 'active' })).rejects.toBeInstanceOf(DuplicateMasterDataError);
      await expect(store.gameSeasons.put({ ...season, note: 'new note' })).resolves.toMatchObject({ note: 'new note' });
      await store.gameAccounts.put({ ...base('a'), gameId: 'game', accountName: 'Player', serverName: 'East', status: 'active' });
      await expect(store.gameAccounts.put({ ...base('a2'), gameId: 'game', accountName: ' player ', serverName: 'east', status: 'active' })).rejects.toBeInstanceOf(DuplicateMasterDataError);
      await expect(store.gameAccounts.put({ ...base('a3'), gameId: 'game', accountName: 'Player', serverName: 'West', status: 'active' })).resolves.toBeDefined();
      await store.transactionTags.put({ ...base('t'), name: 'Travel', groupName: 'Work', isActive: true });
      await expect(store.transactionTags.put({ ...base('t2'), name: 'travel', groupName: ' work ', isActive: true })).rejects.toBeInstanceOf(DuplicateMasterDataError);
      await expect(store.transactionTags.put({ ...base('t3'), name: 'Travel', groupName: 'Home', isActive: true })).resolves.toBeDefined();
      await store.payees.put({ ...base('p'), name: '京东', aliases: ['JD'], isActive: true });
      await expect(store.payees.put({ ...base('p2'), name: ' jd ', isActive: true })).rejects.toBeInstanceOf(DuplicateMasterDataError);
    } finally { await store.close(); }
  });
  it('does not block legacy duplicates when only non-identity metadata changes', () => {
    const current = { ...base('one'), name: 'Same', groupName: '' };
    expect(duplicateMasterData('transaction_tag', { ...current, note: 'change' }, [{ ...current, id: 'two' }], current)).toEqual([]);
  });
  it('ignores merged rows while still matching the merge target alias, and round-trips merged payees through backup import', async () => {
    const store = await openLedger({ deviceId: 'merge-source' });
    const restored = await openLedger({ deviceId: 'merge-restore' });
    try {
      const target = await store.payees.put({ ...base('payee-target'), name: 'Starbucks', isActive: true });
      const source = await store.payees.put({ ...base('payee-source'), name: '星巴克', isActive: true });
      await mergeMasterData(store, 'payee', source.id, target.id, source.version);

      // Creating a new payee with the merged name is still blocked by the active target's aliases.
      await expect(store.payees.put({ ...base('payee-new'), name: '星巴克', isActive: true })).rejects.toBeInstanceOf(DuplicateMasterDataError);

      // Backup import must succeed even if target (carrying source's name in aliases) is inserted before merged source.
      const backup = await exportLedger(store);
      await importLedger(restored, backup);
      expect(await restored.payees.get(source.id)).toMatchObject({ mergedIntoId: target.id, isActive: false });
      expect(await restored.payees.get(target.id)).toMatchObject({ aliases: ['星巴克'] });
    } finally {
      await store.close();
      await restored.close();
    }
  });
  it('replays concurrent duplicate master data commits onto a fresh device without invalidating the commit chain', async () => {
    const a = await openLedger({ deviceId: 'dev-a' });
    const b = await openLedger({ deviceId: 'dev-b' });
    const fresh = await openLedger({ deviceId: 'dev-fresh' });
    try {
      const ledgerId = await a.getLedgerId();
      await b.adoptLedgerId(ledgerId);
      await fresh.resetToLedger(ledgerId);
      const transport = memoryCommitTransport();

      await a.payees.put({ ...base('p-a'), name: '星巴克', isActive: true });
      await syncReplica(a, transport);

      // Device B creates a duplicate payee while offline, plus a follow-up commit depending on it.
      await b.payees.put({ ...base('p-b'), name: ' 星巴克 ', isActive: true });
      await b.payees.put({ ...base('p-c'), name: '瑞幸', isActive: true });
      await syncReplica(b, transport);
      await syncReplica(a, transport);

      // A brand-new native device replays the full commit log from seq 0.
      const replay = await syncReplica(fresh, transport);
      expect(replay.invalid).toBe(0);
      expect(await fresh.listSyncCommits({ state: 'invalid', includeInvalid: true })).toEqual([]);
      expect(await fresh.payees.get('p-a')).toMatchObject({ name: '星巴克' });
      expect(await fresh.payees.get('p-b')).toMatchObject({ name: ' 星巴克 ' });
      expect(await fresh.payees.get('p-c')).toMatchObject({ name: '瑞幸' });
      expect(await checkConsistency(fresh)).toEqual([]);
    } finally {
      await a.close();
      await b.close();
      await fresh.close();
    }
  });
});
