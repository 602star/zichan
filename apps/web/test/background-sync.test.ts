import { afterEach, describe, expect, it, vi } from 'vitest';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

const originals = {
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'),
};

afterEach(() => {
  for (const [name, descriptor] of Object.entries(originals)) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  vi.doUnmock('@zichan/db');
  vi.doUnmock('../src/sync-orchestrator.js');
  vi.doUnmock('../src/attachment-sync.js');
  vi.doUnmock('../src/db/idb.js');
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('background sync lifecycle', () => {
  it('runs all ready profiles through the shared multi-server orchestrator', async () => {
    const localStorage = new MemoryStorage();
    const sessionStorage = new MemoryStorage();
    localStorage.setItem('zichan.sync.auto.v1', JSON.stringify({ enabled: true, minutes: 5 }));
    localStorage.setItem('zichan.sync.connections.v1', JSON.stringify({
      version: 1,
      servers: [{ id: 'home', alias: '家里电脑', sharedUrls: ['https://ledger.example.com'] }],
      connections: [{
        serverRef: 'home', activeUrl: 'https://ledger.example.com', deviceUrls: [],
        username: 'owner', enabled: true, status: 'online',
      }],
    }));
    sessionStorage.setItem('zichan.sync.connectionCredentials.v1', JSON.stringify({
      home: { password: 'sync-password', inviteCode: '', accessToken: 'expired-token', accessExpiresAt: '2099-01-01T00:00:00.000Z' },
    }));
    Object.defineProperty(globalThis, 'window', { configurable: true, value: undefined });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: sessionStorage });

    const syncConfiguredServers = vi.fn().mockResolvedValue({
      pulled: 4, pushed: 2, applied: 3, conflicts: 0, skipped: 0, invalid: 0, pending: 0,
      rounds: 1, converged: true, endpoints: [{ id: 'home', alias: '家里电脑' }],
      finishedAt: '2026-07-13T10:00:00.000Z',
    });
    vi.doMock('../src/sync-orchestrator.js', () => ({ syncConfiguredServers }));

    const { initializeLedgerKey } = await import('../src/ledger-key-vault.js');
    await initializeLedgerKey('ledger-000000001', 'ledger-passphrase');
    const { runLifecycleSync } = await import('../src/background-sync.js');
    const result = await runLifecycleSync({} as never, 'startup');
    expect(syncConfiguredServers).toHaveBeenCalledTimes(1);
    expect(syncConfiguredServers).toHaveBeenCalledWith(expect.anything(), expect.anything(),
      { deferAttachmentTransfers: true, skipAttachmentSync: true });
    expect(result).toMatchObject({ attempted: 1, succeeded: 1, pulled: 4, pushed: 2, applied: 3, conflicts: 0, rounds: 1, converged: true, errors: [] });
  });

  it('runs bounded attachment batches after commit sync and publishes the final catalog', async () => {
    class TimerWindow extends EventTarget {
      private callbacks = new Map<number, () => void>();
      private next = 0;
      setTimeout(callback: () => void): number { this.callbacks.set(++this.next, callback); return this.next; }
      clearTimeout(id: number): void { this.callbacks.delete(id); }
      setInterval(): number { return ++this.next; }
      clearInterval(): void { /* No interval fires in this test. */ }
      pending(): number { return this.callbacks.size; }
      fireTimers(): void {
        const callbacks = [...this.callbacks.values()];
        this.callbacks.clear();
        for (const callback of callbacks) callback();
      }
    }
    const localStorage = new MemoryStorage();
    const sessionStorage = new MemoryStorage();
    const ledgerId = 'ledger-attachment-batch-0001';
    localStorage.setItem('zichan.sync.auto.v1', JSON.stringify({ enabled: true, minutes: 5 }));
    localStorage.setItem('zichan.sync.connections.v1', JSON.stringify({
      version: 1,
      servers: [{ id: 'home', alias: '家里电脑', serverId: 'server-home',
        sharedUrls: ['https://ledger.example.com', 'https://backup.example.com'] }],
      connections: [{ serverRef: 'home', activeUrl: 'https://ledger.example.com', deviceUrls: [],
        username: 'owner', enabled: true, status: 'online', serverId: 'server-home',
        ledgerId, replicaId: 'replica-home', streamEpoch: 'epoch-home' }],
    }));
    sessionStorage.setItem('zichan.sync.connectionCredentials.v1', JSON.stringify({
      home: { password: '', inviteCode: '', accessToken: 'session-token', accessExpiresAt: '2099-01-01T00:00:00.000Z' },
    }));
    const fakeWindow = new TimerWindow();
    const fakeDocument = new EventTarget() as EventTarget & { visibilityState: string };
    fakeDocument.visibilityState = 'visible';
    Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: fakeDocument });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: sessionStorage });
    const syncConfiguredServers = vi.fn().mockResolvedValue({
      pulled: 0, pushed: 0, applied: 0, conflicts: 0, skipped: 0, invalid: 0, pending: 0,
      rounds: 1, converged: true, endpoints: [{ id: 'home', alias: '家里电脑' }],
      finishedAt: '2026-10-08T10:00:00.000Z',
    });
    const syncAttachmentBatch = vi.fn().mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({ profileId: 'home', scanned: 8, uploaded: 8, failed: 0,
        bytesUploaded: 8, references: 9, scannedThrough: 8, sweepComplete: false })
      .mockResolvedValueOnce({ profileId: 'home', scanned: 1, uploaded: 1, failed: 0,
        bytesUploaded: 1, references: 9, scannedThrough: 9, sweepComplete: true });
    vi.doMock('../src/sync-orchestrator.js', () => ({ syncConfiguredServers }));
    vi.doMock('../src/attachment-sync.js', () => ({ syncAttachmentBatch, ATTACHMENT_BATCH_EVENT: 'zichan:attachment-batch' }));
    const { initializeLedgerKey } = await import('../src/ledger-key-vault.js');
    await initializeLedgerKey(ledgerId, 'ledger-passphrase');
    const { installSyncLifecycle } = await import('../src/background-sync.js');
    const cleanup = installSyncLifecycle({ getLedgerId: async () => ledgerId } as never, () => undefined);
    try {
      await vi.waitFor(() => expect(syncConfiguredServers).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(fakeWindow.pending()).toBeGreaterThan(0));
      fakeWindow.fireTimers();
      await vi.waitFor(() => expect(syncAttachmentBatch).toHaveBeenCalledTimes(2));
      expect(syncAttachmentBatch.mock.calls[0]?.[1].profile.baseUrl).toBe('https://ledger.example.com');
      expect(syncAttachmentBatch.mock.calls[1]?.[1].profile.baseUrl).toBe('https://backup.example.com');
      await vi.waitFor(() => expect(fakeWindow.pending()).toBeGreaterThan(0));
      fakeWindow.fireTimers();
      await vi.waitFor(() => expect(syncAttachmentBatch).toHaveBeenCalledTimes(3));
      await vi.waitFor(() => expect(fakeWindow.pending()).toBeGreaterThan(0));
      fakeWindow.fireTimers();
      await vi.waitFor(() => expect(syncConfiguredServers).toHaveBeenCalledTimes(2));
      expect(syncConfiguredServers.mock.calls[0]?.[2]).toMatchObject({ skipAttachmentSync: true });
      expect(syncConfiguredServers.mock.calls[1]?.[2]).toMatchObject({ skipAttachmentSync: false });
      const saved = JSON.parse(localStorage.getItem('zichan.sync.connections.v1')!) as {
        connections: Array<Record<string, unknown>>;
      };
      saved.connections[0]!['lastSyncAt'] = '2026-10-08T10:00:00.000Z';
      localStorage.setItem('zichan.sync.connections.v1', JSON.stringify(saved));
      fakeWindow.dispatchEvent(new CustomEvent('zichan:sync-config-changed', { detail: { kind: 'connections' } }));
      await vi.waitFor(() => expect(fakeWindow.pending()).toBeGreaterThan(0));
      fakeWindow.fireTimers();
      expect(syncAttachmentBatch).toHaveBeenCalledTimes(3);
    } finally {
      cleanup();
    }
  });

  it('keeps commit sync lock independent from attachment sync lock', async () => {
    const { withSyncLock, withAttachmentSyncLock } = await import('../src/sync-lock.js');
    let releaseAttachment!: () => void;
    const attachmentHeld = new Promise<void>((resolve) => { releaseAttachment = resolve; });
    let attachmentStarted = false;
    let commitCompletedWhileAttachmentHeld = false;

    const attachmentTask = withAttachmentSyncLock(async () => {
      attachmentStarted = true;
      await attachmentHeld;
    });

    await vi.waitFor(() => expect(attachmentStarted).toBe(true));
    await withSyncLock(async () => {
      commitCompletedWhileAttachmentHeld = true;
    });
    expect(commitCompletedWhileAttachmentHeld).toBe(true);
    releaseAttachment();
    await attachmentTask;
  });

  it('batches missing attachment reconciliation and skips already-missing blobs', async () => {
    vi.doMock('../src/db/idb.js', () => ({
      deleteKv: vi.fn(),
      hasKv: vi.fn().mockResolvedValue(false),
      loadKv: vi.fn(),
      moveKv: vi.fn(),
      saveKv: vi.fn(),
    }));
    const shaA = 'a'.repeat(64);
    const shaB = 'b'.repeat(64);
    const putBlob = vi.fn().mockResolvedValue(undefined);
    const transaction = vi.fn(async (fn: (tx: unknown) => Promise<void>) => fn({
      attachmentState: { putBlob, removeBlob: vi.fn() },
    }));
    const store = {
      attachments: {
        list: vi.fn().mockResolvedValue([
          { id: 'att-1', sha256: shaA, sizeBytes: 100, mimeType: 'image/png' },
          { id: 'att-2', sha256: shaB, sizeBytes: 200, mimeType: 'image/png' },
        ]),
      },
      listConflicts: vi.fn().mockResolvedValue([]),
      attachmentState: {
        listBlobs: vi.fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([
            { sha256: shaA, sizeBytes: 100, mimeType: 'image/png', state: 'missing', error: '本机正文不存在' },
            { sha256: shaB, sizeBytes: 200, mimeType: 'image/png', state: 'missing', error: '本机正文不存在' },
          ]),
        putBlob,
      },
      transaction,
    };

    const { reconcileAttachmentStorage } = await import('../src/db/attachment-storage.js');
    await reconcileAttachmentStorage(store as never);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(putBlob).toHaveBeenCalledTimes(2);

    transaction.mockClear();
    putBlob.mockClear();
    await reconcileAttachmentStorage(store as never);
    expect(transaction).not.toHaveBeenCalled();
    expect(putBlob).not.toHaveBeenCalled();
  });

  it('persists last sync summary and tracks next scheduled sync time', async () => {
    const localStorage = new MemoryStorage();
    const sessionStorage = new MemoryStorage();
    localStorage.setItem('zichan.sync.auto.v1', JSON.stringify({ enabled: true, minutes: 5 }));
    localStorage.setItem('zichan.sync.connections.v1', JSON.stringify({
      version: 1,
      servers: [{ id: 'cloud', alias: '公网同步', sharedUrls: ['https://sync.example.com'] }],
      connections: [{
        serverRef: 'cloud',
        activeUrl: 'https://sync.example.com',
        deviceUrls: [],
        username: 'owner',
        enabled: true,
        status: 'online',
      }],
    }));
    sessionStorage.setItem('zichan.sync.connectionCredentials.v1', JSON.stringify({
      cloud: { password: '', inviteCode: '', accessToken: 'token-1', accessExpiresAt: '2099-01-01T00:00:00.000Z' },
    }));
    const fakeWindow = Object.assign(new EventTarget(), {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
    });
    const fakeDocument = new EventTarget() as EventTarget & { visibilityState: string };
    fakeDocument.visibilityState = 'visible';
    Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: fakeDocument });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: sessionStorage });
    vi.doMock('../src/sync-orchestrator.js', () => ({
      syncConfiguredServers: vi.fn().mockResolvedValue({
        pulled: 2,
        pushed: 1,
        applied: 2,
        conflicts: 0,
        skipped: 0,
        invalid: 0,
        pending: 0,
        rounds: 1,
        converged: true,
        endpoints: [{ id: 'cloud', alias: '公网同步' }],
        finishedAt: '2026-12-14T12:30:00.000Z',
      }),
    }));
    const { initializeLedgerKey } = await import('../src/ledger-key-vault.js');
    const ledgerId = 'ledger_summary_test_01';
    await initializeLedgerKey(ledgerId, 'ledger-passphrase');
    const { getNextScheduledSyncAt, installSyncLifecycle, runLifecycleSync } = await import('../src/background-sync.js');
    const { clearSyncConfiguration, loadLastSyncSummary } = await import('../src/sync-config.js');

    await runLifecycleSync({} as never, 'write');
    expect(loadLastSyncSummary()).toEqual({
      reason: 'write',
      pulled: 2,
      pushed: 1,
      applied: 2,
      conflicts: 0,
      rounds: 1,
      converged: true,
      errors: [],
      finishedAt: '2026-12-14T12:30:00.000Z',
    });

    const before = Date.now();
    const cleanup = installSyncLifecycle({ getLedgerId: async () => ledgerId } as never, () => undefined, async () => null);
    try {
      const next = getNextScheduledSyncAt();
      expect(next).not.toBeNull();
      const nextMs = Date.parse(next!);
      expect(nextMs).toBeGreaterThanOrEqual(before + 5 * 60_000 - 1_000);
      expect(nextMs).toBeLessThanOrEqual(before + 5 * 60_000 + 5_000);
    } finally {
      cleanup();
    }
    expect(getNextScheduledSyncAt()).toBeNull();

    clearSyncConfiguration();
    expect(loadLastSyncSummary()).toBeNull();
  });

  it('formats sync trigger labels, transfer summaries, and resolves latest recorded sync time', async () => {
    const { formatSyncTransferSummary, latestRecordedSyncIso, syncTriggerLabel } = await import('../src/screens/sync/sync-activity.js');

    expect(syncTriggerLabel('write')).toBe('记账写入自动同步');
    expect(syncTriggerLabel('manual')).toBe('手动同步');
    expect(formatSyncTransferSummary({
      reason: 'write',
      pulled: 0,
      pushed: 0,
      applied: 0,
      conflicts: 0,
      rounds: 1,
      converged: true,
      errors: [],
      finishedAt: '2026-12-14T12:00:00.000Z',
    })).toBe('无新增拉取或推送');
    expect(formatSyncTransferSummary({
      reason: 'interval',
      pulled: 3,
      pushed: 1,
      applied: 2,
      conflicts: 1,
      rounds: 2,
      converged: false,
      errors: ['超时'],
      finishedAt: '2026-12-14T12:05:00.000Z',
    })).toBe('拉取 3 条 · 推送 1 条 · 应用 2 条 · 冲突 1 条 · 1 项错误');

    const latest = latestRecordedSyncIso(
      {
        reason: 'write',
        pulled: 0,
        pushed: 1,
        applied: 0,
        conflicts: 0,
        rounds: 1,
        converged: true,
        errors: [],
        finishedAt: '2026-12-14T12:00:00.000Z',
      },
      [
        {
          id: 'p1', alias: 'A', baseUrl: 'https://a.example.com', alternateUrls: [],
          username: 'u', enabled: true, status: 'online', lastSyncAt: '2026-12-14T12:10:00.000Z',
        },
        {
          id: 'p2', alias: 'B', baseUrl: 'https://b.example.com', alternateUrls: [],
          username: 'u', enabled: false, status: 'online', lastSyncAt: '2026-12-14T12:20:00.000Z',
        },
      ],
    );
    expect(latest).toBe('2026-12-14T12:10:00.000Z');
  });

  it('counts unique pending push commits across enabled bound profiles', async () => {
    const { countPendingPushCommits } = await import('../src/screens/sync/sync-activity.js');
    const store = {
      commitsPendingForReplica: vi.fn(async (key: string) => (
        key.includes('srv-1')
          ? [{ commitId: 'c1' }, { commitId: 'c2' }]
          : [{ commitId: 'c2' }, { commitId: 'c3' }]
      )),
    };

    expect(await countPendingPushCommits(store as never, [])).toBeNull();
    expect(await countPendingPushCommits(store as never, [
      {
        id: 'p1', alias: 'A', baseUrl: 'https://a.example.com', alternateUrls: [],
        username: 'u', enabled: true, status: 'online',
        serverId: 'srv-1', replicaId: 'rep-1', streamEpoch: 'ep-1', ledgerId: 'ledger-1',
      },
      {
        id: 'p2', alias: 'B', baseUrl: 'https://b.example.com', alternateUrls: [],
        username: 'u', enabled: true, status: 'online',
        serverId: 'srv-2', replicaId: 'rep-2', streamEpoch: 'ep-2', ledgerId: 'ledger-1',
      },
    ])).toBe(3);
  });
});
