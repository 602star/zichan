import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { createLedgerKeyEnvelope } from '@zichan/core';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); },
    removeItem: key => { data.delete(key); }, clear: () => data.clear(), key: index => [...data.keys()][index] ?? null,
    get length() { return data.size; } };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules(); });

describe('trusted device fast open', () => {
  it('restores actual ledger and device keys without network, rejects another scope, expires and clears on logout', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('localStorage', memoryStorage()); vi.stubGlobal('sessionStorage', memoryStorage());
    const events = new EventTarget();
    vi.stubGlobal('window', events); vi.stubGlobal('dispatchEvent', events.dispatchEvent.bind(events));
    const network = vi.fn(() => { throw new Error('network must not be used'); });
    vi.stubGlobal('fetch', network);
    const storage = await import('../src/account-storage.js');
    const protection = await import('../src/account-protection.js');
    const device = await import('../src/device-storage-key.js');
    const ledger = await import('../src/ledger-key-vault.js');
    const offline = await import('../src/offline-access.js');
    const config = await import('../src/sync-config.js');
    const profile = { ...config.newSyncConnection('https://ledger.example'), id: 'profile-fast-open',
      serverId: 'server-fast', accountId: 'account-fast', ledgerId: 'ledger-fast-open-test', replicaId: 'replica-fast', streamEpoch: 'epoch-fast' };
    storage.enableWebAccounts(); storage.activateWebAccount(profile.serverId, profile.accountId, profile.replicaId);
    const created = await createLedgerKeyEnvelope(profile.ledgerId, 'managed-test-secret');
    const info = { mode: 'managed' as const, version: 1, defaultMode: 'managed' as const, custodyEnabled: true,
      secret: 'managed-test-secret', envelope: created.envelope,
      replica: { serverId: profile.serverId, ledgerId: profile.ledgerId, replicaId: profile.replicaId, streamEpoch: profile.streamEpoch, headSeq: 9 } };
    protection.adoptAccountProtection(profile, info, created.session);
    const originalDevice = await device.unlockDeviceStorage(info.secret, true);
    await offline.rememberDevice();
    await device.lockDeviceStorage(); protection.clearAccountProtection(); ledger.clearLedgerKey();
    expect(await offline.unlockRememberedDevice({ ...profile, streamEpoch: 'other' })).toBe(false);
    expect(await offline.unlockRememberedDevice(profile)).toBe(true);
    expect([...ledger.requireLedgerCryptoSession().dataKeys]).toEqual([...created.session.dataKeys]);
    expect(ledger.requireLedgerCryptoSession().attachmentSecret).toEqual(created.session.attachmentSecret);
    expect(device.requireDeviceStorageSession().cryptoSession.backupSecret).toEqual(originalDevice.cryptoSession.backupSecret);
    expect(network).not.toHaveBeenCalled();
    await device.lockDeviceStorage(); protection.clearAccountProtection();
    const now = Date.now();
    // Sliding renewal: unlocking after 10 days extends the 90-day window so 85 days later still unlocks.
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now + 10 * 86400_000);
    expect(await offline.unlockRememberedDevice(profile)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await device.lockDeviceStorage(); protection.clearAccountProtection();
    nowSpy.mockReturnValue(now + 95 * 86400_000);
    expect(await offline.unlockRememberedDevice(profile)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await device.lockDeviceStorage(); protection.clearAccountProtection();
    nowSpy.mockReturnValue(now + (95 + offline.TRUSTED_DEVICE_TTL_DAYS + 1) * 86400_000);
    expect(await offline.unlockRememberedDevice(profile)).toBe(false);
    vi.restoreAllMocks();
    protection.adoptAccountProtection(profile, info, created.session);
    await device.unlockDeviceStorage(info.secret, true); await offline.rememberDevice();
    protection.clearAccountProtection(); await offline.forgetOfflineAccess(); await device.lockDeviceStorage();
    expect(await offline.unlockRememberedDevice(profile)).toBe(false);
    expect(JSON.stringify({ ...localStorage })).not.toContain(info.secret);
  });

  it('restores native Tauri ledger and SQLCipher device keys without blocking on Stronghold', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('sessionStorage', memoryStorage());
    const strongholdRecords = new Map<string, number[]>();
    let releaseBackgroundStronghold: (() => void) | undefined;
    let strongholdInitCalls = 0;
    const invoke = vi.fn(async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      if (command === 'native_security_status') {
        return { platform: 'android', mobile: true, strongholdPath: '/data/security/sync-vault.hold', strongholdExists: true } as T;
      }
      if (command === 'plugin:stronghold|initialize') {
        strongholdInitCalls += 1;
        if (strongholdInitCalls >= 2) {
          await new Promise<void>((resolve) => { releaseBackgroundStronghold = resolve; });
        }
        return undefined as T;
      }
      if (command === 'plugin:stronghold|load_client' || command === 'plugin:stronghold|save' || command === 'plugin:stronghold|destroy') {
        return undefined as T;
      }
      if (command === 'plugin:stronghold|save_store_record') {
        strongholdRecords.set(String(args?.key), args?.value as number[]);
        return undefined as T;
      }
      if (command === 'plugin:stronghold|get_store_record') {
        return (strongholdRecords.get(String(args?.key)) ?? null) as T;
      }
      return undefined as T;
    });
    const events = new EventTarget();
    const fakeWindow = Object.assign(events, { __TAURI_INTERNALS__: { invoke } });
    vi.stubGlobal('window', fakeWindow);
    vi.stubGlobal('dispatchEvent', events.dispatchEvent.bind(events));

    const protection = await import('../src/account-protection.js');
    const device = await import('../src/device-storage-key.js');
    const ledger = await import('../src/ledger-key-vault.js');
    const offline = await import('../src/offline-access.js');
    const config = await import('../src/sync-config.js');
    const profile = {
      ...config.newSyncConnection('https://ledger.example'),
      id: 'profile-native-fast',
      serverId: 'server-native',
      accountId: 'account-native',
      ledgerId: 'ledger-native-fast-open',
      replicaId: 'replica-native',
      streamEpoch: 'epoch-native',
    };
    const created = await createLedgerKeyEnvelope(profile.ledgerId, 'managed-native-secret');
    const info = {
      mode: 'managed' as const,
      version: 1,
      defaultMode: 'managed' as const,
      custodyEnabled: true,
      secret: 'managed-native-secret',
      envelope: created.envelope,
      replica: {
        serverId: profile.serverId,
        ledgerId: profile.ledgerId,
        replicaId: profile.replicaId,
        streamEpoch: profile.streamEpoch,
        headSeq: 4,
      },
    };
    protection.adoptAccountProtection(profile, info, created.session);
    const originalDevice = await device.unlockDeviceStorage(info.secret, true);
    expect(originalDevice.databaseKeyHex).toMatch(/^[a-f0-9]{64}$/);
    await offline.rememberDevice();

    await device.lockDeviceStorage();
    protection.clearAccountProtection();
    ledger.clearLedgerKey();

    // Even though the second Stronghold initialize call is held open, fast biometric
    // unlock must resolve immediately with the SQLCipher key and ledger session ready.
    expect(await offline.unlockRememberedDevice(profile)).toBe(true);
    expect(device.requireDeviceStorageSession().databaseKeyHex).toBe(originalDevice.databaseKeyHex);
    expect([...ledger.requireLedgerCryptoSession().dataKeys]).toEqual([...created.session.dataKeys]);
    expect(strongholdInitCalls).toBe(2);

    releaseBackgroundStronghold?.();
    await Promise.resolve();
  });
});
