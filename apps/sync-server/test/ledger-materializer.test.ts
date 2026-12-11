import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import {
  httpCommitTransport,
  loginAccount,
  registerAccount,
  syncReplica,
} from '@zichan/db/sync';
import { openLedger } from '@zichan/db/node';
import { newId, unlockLedgerKeyEnvelope, type Asset } from '@zichan/core';
import { createTestSyncServer, OWNER_SETUP_TOKEN } from './support/server-fixture.js';
import { loadCustodyKey } from '../src/key-custody.js';
import { LedgerMaterializer } from '../src/ledger-materializer.js';
import { SyncServerStore } from '../src/store.js';

const ADMIN_PASSWORD = ['mat', 'admin', '0001'].join('-');
const MEMBER_PASSWORD = ['mat', 'member', '0001'].join('-');

describe('LedgerMaterializer', () => {
  it('deduplicates concurrent replays, caches by headSeq, and invalidates on new commits', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'zichan-materializer-'));
    const custodyKeyPath = join(dataDir, 'custody.key');
    const server = createTestSyncServer({
      dataDir,
      custodyKeyPath,
      custodyEnabled: true,
      accountProtection: 'managed',
    });
    await server.ready;
    await server.started;
    await new Promise<void>((resolve) => server.server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.server.address() as AddressInfo).port}`;

    const author = await openLedger({ deviceId: 'MAT-AUTHOR' });
    const readerStore = new SyncServerStore(join(dataDir, 'server.sqlite'), 'open', server.serverId);
    try {
      await registerAccount(url, 'owner', ADMIN_PASSWORD, {
        [['ownerSetup', 'Token'].join('')]: OWNER_SETUP_TOKEN,
      });
      await registerAccount(url, 'alice', MEMBER_PASSWORD);
      const member = await loginAccount(url, 'alice', MEMBER_PASSWORD, {
        deviceId: 'alice-dev-1',
        deviceName: 'Alice',
      });
      const init = await fetch(`${url}/api/v3/protection/initialize`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${member.accessToken}`,
        },
        body: JSON.stringify({ mode: 'managed' }),
      });
      expect(init.status).toBe(200);
      const protection = (await init.json()) as {
        secret: string;
        envelope: { ledgerId: string } & Record<string, unknown>;
      };
      const session = await unlockLedgerKeyEnvelope(protection.secret, protection.envelope as never);
      await author.adoptLedgerId(protection.envelope.ledgerId);

      const asset1: Asset = {
        id: newId(),
        createdAt: '',
        updatedAt: '',
        version: 1,
        isDeleted: false,
        code: 'CNY',
        name: '人民币',
        type: 'fiat',
        decimals: 2,
        isActive: true,
      };
      await author.assets.put(asset1);
      await fetch(`${url}/api/v3/replica/bind`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${member.accessToken}`,
        },
        body: JSON.stringify({ ledgerId: protection.envelope.ledgerId }),
      });
      const transport = httpCommitTransport({
        baseUrl: url,
        token: member.accessToken,
        cryptoSession: session,
        keyEnvelope: protection.envelope as never,
      });
      await syncReplica(author, transport, url);

      const materializer = new LedgerMaterializer({ maxConcurrent: 1, maxEntries: 4, ttlMs: 60_000 });
      const opts = {
        store: readerStore,
        custodyKey: loadCustodyKey(custodyKeyPath),
        serverId: server.serverId,
      };

      // Concurrent requests for the same headSeq share one replay (single-flight).
      const [first, second] = await Promise.all([
        materializer.materialize(opts, 'alice'),
        materializer.materialize(opts, 'alice'),
      ]);
      expect(first.backup.assets).toHaveLength(1);
      expect(second).toBe(first);
      expect(materializer.stats().replays).toBe(1);

      // Subsequent request hits LRU cache without replaying.
      const third = await materializer.materialize(opts, 'alice');
      expect(third).toBe(first);
      expect(materializer.stats().replays).toBe(1);
      expect(materializer.stats().cacheHits).toBe(1);

      // Pushing a new commit advances headSeq and invalidates the cache key.
      await author.assets.put({
        ...asset1,
        id: newId(),
        code: 'USD',
        name: '美元',
      });
      await syncReplica(author, transport, url);

      const fourth = await materializer.materialize(opts, 'alice');
      expect(fourth.backup.assets).toHaveLength(2);
      expect(materializer.stats().replays).toBe(2);

      // clear() empties cached entries.
      materializer.clear();
      expect(materializer.stats().cached).toBe(0);

      // Offloading to built dist/materializer-worker.mjs when rows.length >= workerThreshold.
      const workerMaterializer = new LedgerMaterializer({ maxConcurrent: 1, maxEntries: 2, ttlMs: 60_000, workerThreshold: 1 });
      const fromWorker = await workerMaterializer.materialize(opts, 'alice');
      expect(fromWorker.backup.assets).toHaveLength(2);
      expect(workerMaterializer.stats().workerReplays).toBe(1);

      // A legacy updater can install only the original two dist entries. The
      // server bundle must replay in a worker without starting another HTTP server.
      const bundledWorker = new LedgerMaterializer({
        workerThreshold: 1,
        workerPath: fileURLToPath(new URL('../dist/server.mjs', import.meta.url)),
      });
      const fromBundle = await bundledWorker.materialize(opts, 'alice');
      expect(fromBundle.backup.assets).toHaveLength(2);
      expect(fromBundle.backup.assets.map(({ id, code }) => ({ id, code })))
        .toEqual(fromWorker.backup.assets.map(({ id, code }) => ({ id, code })));
      expect(fromBundle.commitCount).toBe(fromWorker.commitCount);
      expect(fromBundle.crypto).toEqual(fromWorker.crypto);
      expect(bundledWorker.stats().workerReplays).toBe(1);
    } finally {
      await readerStore.close().catch(() => undefined);
      await author.close().catch(() => undefined);
      await server.close();
    }
  });
});
