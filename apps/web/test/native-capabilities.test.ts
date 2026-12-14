import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SqlLedgerStore } from '@zichan/db';
import { installSyncLifecycle, type LifecycleSyncResult, type SyncLifecycleReason } from '../src/background-sync.js';
import {
  authenticateBiometric,
  currentDevicePosition,
  DEFAULT_BIOMETRIC_RELOCK_MS,
  markAppRecentlyUnlocked,
  readDevicePreferences,
  writeDevicePreferences,
  recentlyAuthenticatedBiometric,
  scanBarcode,
  sendDeviceNotification,
  shareJsonFile,
} from '../src/device-capabilities.js';
import { appLockResumeAction, authenticateAppLock, recordBackgroundHide, shouldRelockApp } from '../src/ui/AppSecurityGate.js';
import { nativeStartupRestoreMode } from '../src/ui/NativeAccountGate.js';
import {
  clearRuntimeLocalPassphrase,
  forgetLocalDevicePassphrase,
  hasRememberedLocalDevice,
  readRememberedLocalDevicePassphrase,
  rememberLocalDevicePassphrase,
  setRuntimeLocalPassphrase,
} from '../src/offline-access.js';
import { getDeviceId } from '../src/db/cloud.js';
import {
  closeStoreOnce,
  closeStoresBeforeStorageLock,
  closeStoreWhenCancelled,
  createVoidSingleFlight,
  refreshLedgerKindSafely,
  resetStoreLifecycle,
  runScheduledTransactionsSafely,
} from '../src/db/store.js';
import { sharedBackupFileName } from '../src/db/backups.js';

class MemoryStorage implements Storage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}

class LifecycleWindow extends EventTarget {
  interval?: () => void;
  timeout?: () => void;
  setInterval(callback: () => void) { this.interval = callback; return 1; }
  clearInterval() { this.interval = undefined; }
  setTimeout(callback: () => void) { this.timeout = callback; return 2; }
  clearTimeout() { this.timeout = undefined; }
}

class LifecycleDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = 'hidden';
}

const original = {
  window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
  document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
  navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
  localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage'),
  Notification: Object.getOwnPropertyDescriptor(globalThis, 'Notification'),
};

function restore(name: keyof typeof original) {
  const descriptor = original[name];
  if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  else Reflect.deleteProperty(globalThis, name);
}

afterEach(() => {
  restore('window');
  restore('document');
  restore('navigator');
  restore('localStorage');
  restore('sessionStorage');
  restore('Notification');
  vi.restoreAllMocks();
});

describe('application lifecycle sync', () => {
  it('runs on startup, interval, foreground, online, credentials and debounced local writes', async () => {
    const fakeWindow = new LifecycleWindow();
    const fakeDocument = new LifecycleDocument();
    const storage = new MemoryStorage();
    storage.setItem('zichan.sync.auto.v1', JSON.stringify({ enabled: true, minutes: 5 }));
    Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: fakeDocument });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });

    const reasons: SyncLifecycleReason[] = [];
    const runner = async (_store: SqlLedgerStore, reason: SyncLifecycleReason): Promise<LifecycleSyncResult | null> => {
      reasons.push(reason);
      return null;
    };
    let writeListener: ((change: { entityTypes: string[] }) => void) | undefined;
    const store = {
      subscribe(listener: (change: { entityTypes: string[] }) => void) {
        writeListener = listener;
        return () => { writeListener = undefined; };
      },
    } as unknown as SqlLedgerStore;
    const cleanup = installSyncLifecycle(store, () => undefined, runner);
    const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
    await settle();
    expect(reasons).toEqual(['startup']);

    fakeWindow.interval?.();
    await settle();
    fakeWindow.dispatchEvent(new Event('online'));
    await settle();
    fakeDocument.visibilityState = 'visible';
    fakeDocument.dispatchEvent(new Event('visibilitychange'));
    await settle();
    fakeWindow.dispatchEvent(new Event('zichan:credentials-changed'));
    fakeWindow.timeout?.();
    await settle();
    writeListener?.({ entityTypes: ['transaction'] });
    fakeWindow.timeout?.();
    expect(reasons).toEqual(['startup', 'interval', 'online', 'foreground', 'credentials', 'write']);

    cleanup();
    fakeWindow.dispatchEvent(new Event('online'));
    expect(reasons).toHaveLength(6);
    expect(writeListener).toBeUndefined();
  });

  it('relocks only after a meaningful background interval', () => {
    expect(shouldRelockApp(true, 1_000, 2_001)).toBe(true);
    expect(shouldRelockApp(true, 1_000, 2_000)).toBe(false);
    expect(shouldRelockApp(false, 1_000, 9_000)).toBe(false);
    expect(shouldRelockApp(true, null, 9_000)).toBe(false);
    expect(appLockResumeAction(true, 1_000, 2_001, false, false)).toBe('authenticate');
    expect(appLockResumeAction(true, 1_000, 1_500, false, false)).toBe('restore');
    expect(appLockResumeAction(true, 1_000, 1_500, true, false)).toBe('none');
    expect(appLockResumeAction(true, 1_000, 1_500, false, true)).toBe('none');
  });

  it('keeps the app lock closed when status or authentication fails', async () => {
    const authenticate = vi.fn().mockRejectedValue(new Error('native auth failed'));
    await expect(authenticateAppLock(
      async () => ({ isAvailable: false, biometryType: 0, error: '设备验证不可用' }),
      authenticate,
    )).rejects.toThrow('设备验证不可用');
    expect(authenticate).toHaveBeenCalledOnce();

    const deviceCredential = vi.fn().mockResolvedValue(undefined);
    await expect(authenticateAppLock(
      async () => ({ isAvailable: false, biometryType: 0 }),
      deviceCredential,
    )).resolves.toBeUndefined();
  });

  it('closes an asynchronously opened store when StrictMode already cancelled initialization', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    expect(await closeStoreWhenCancelled({ close }, () => true)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(await closeStoreWhenCancelled({ close }, () => false)).toBe(false);
    expect(close).toHaveBeenCalledOnce();
  });

  it('shares one close flight across initialization retry and effect cleanup', async () => {
    const close = vi.fn().mockResolvedValue(undefined);
    const store = { close };
    await Promise.all([
      closeStoreOnce(store),
      closeStoreOnce(store),
      closeStoreWhenCancelled(store, () => true),
    ]);
    expect(close).toHaveBeenCalledOnce();
  });

  it('shares one synchronous unlock flight and allows a retry after it settles', async () => {
    const run = createVoidSingleFlight();
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => { release = resolve; });
    const task = vi.fn(() => waiting);

    const first = run(task);
    const second = run(task);
    expect(second).toBe(first);
    expect(task).toHaveBeenCalledOnce();
    release();
    await first;

    await run(task);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it('closes and clears every unique store before locking device storage', async () => {
    const order: string[] = [];
    const first = { close: vi.fn(async () => { order.push('close:first'); }) };
    const second = { close: vi.fn(async () => { order.push('close:second'); }) };
    await closeStoresBeforeStorageLock(
      [first, second, first],
      () => { order.push('clear'); },
      async () => { order.push('lock'); },
    );
    expect(order).toEqual(['close:first', 'close:second', 'clear', 'lock']);
    expect(first.close).toHaveBeenCalledOnce();
  });

  it('drains automatic backup work before reset and resumes it after reset failure', async () => {
    const order: string[] = [];
    let releaseDrain!: () => void;
    const waiting = new Promise<void>((resolve) => { releaseDrain = resolve; });
    const resume = vi.fn();
    const reset = resetStoreLifecycle({
      stores: [{ close: async () => { order.push('close'); } }],
      clearStores: () => { order.push('clear'); },
      lockStorage: async () => { order.push('lock'); },
      resetPlatform: async () => {
        order.push('reset');
        throw new Error('delete blocked');
      },
      suspendBackups: () => ({
        drain: async () => { order.push('drain'); await waiting; },
        resume,
      }),
    });
    await Promise.resolve();
    expect(order).toEqual(['drain']);
    releaseDrain();
    await expect(reset).rejects.toThrow('delete blocked');
    expect(order).toEqual(['drain', 'close', 'clear', 'lock', 'reset']);
    expect(resume).toHaveBeenCalledOnce();
  });

  it('contains settings refresh and scheduled-runner rejections', async () => {
    const report = vi.fn();
    const apply = vi.fn();
    const settingsStore = {
      settings: { list: vi.fn().mockRejectedValue(new Error('settings unavailable')) },
    } as unknown as Pick<SqlLedgerStore, 'settings'>;
    await expect(refreshLedgerKindSafely(settingsStore, apply, report)).resolves.toBeUndefined();
    await expect(runScheduledTransactionsSafely(
      {} as SqlLedgerStore,
      vi.fn(),
      async () => { throw new Error('scheduler unavailable'); },
      report,
    )).resolves.toBeUndefined();
    expect(apply).not.toHaveBeenCalled();
    expect(report.mock.calls.map(([message]) => message)).toEqual([
      'setting subscription refresh failed',
      'scheduled transaction execution rejected',
    ]);
  });

  it('uses unique timestamped names for shared backups', () => {
    expect(sharedBackupFileName('2026-07-12T12:34:56.789Z')).toBe('zichan-backup-2026-07-12T12-34-56-789Z.zcbak');
  });
});

describe('Stronghold credential vault', () => {
  it('keeps and saves a new ledger login when its Stronghold opens afterward', async () => {
    vi.resetModules();
    const records = new Map<string, number[]>();
    const invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      if (command === 'native_security_status') {
        return { platform: 'windows', mobile: false,
          strongholdPath: 'C:/App/security/shared/sync-vault.hold', strongholdExists: false } as T;
      }
      if (command === 'plugin:stronghold|get_store_record') {
        return (records.get(String(args?.key)) ?? null) as T;
      }
      if (command === 'plugin:stronghold|save_store_record') {
        records.set(String(args?.key), args?.value as number[]);
      }
      return undefined as T;
    };
    Object.defineProperty(globalThis, 'window', {
      configurable: true, value: { __TAURI_INTERNALS__: { invoke } },
    });
    const vault = await import('../src/credential-vault.js');
    vault.setRuntimeCredential('shared', { password: '', inviteCode: '',
      sessionTransport: 'token', accessToken: 'current-access',
      refreshToken: 'current-refresh', sessionId: 'current-session' });
    await vault.unlockCredentialVault('local-password', ['shared']);
    expect(vault.runtimeCredential('shared')).toMatchObject({
      accessToken: 'current-access', refreshToken: 'current-refresh',
    });
    expect(new TextDecoder().decode(new Uint8Array(records.get('sync-server:shared')!)))
      .toBe('{"refreshToken":"current-refresh","sessionId":"current-session"}');
    await vault.lockCredentialVault();
    expect((await vault.unlockCredentialVault('local-password', ['shared'])).shared)
      .toMatchObject({ refreshToken: 'current-refresh', sessionId: 'current-session' });
  });

  it('creates, writes, reads and locks through Stronghold without browser storage', async () => {
    vi.resetModules();
    const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
    const records = new Map<string, number[]>();
    const invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ command, args });
      if (command === 'native_security_status') {
        return { platform: 'android', mobile: true, strongholdPath: '/app/security/sync-vault.hold', strongholdExists: false } as T;
      }
      if (command === 'plugin:stronghold|load_client') throw new Error('client missing');
      if (command === 'plugin:stronghold|get_store_record') return (records.get(String(args?.key)) ?? null) as T;
      if (command === 'plugin:stronghold|save_store_record') {
        records.set(String(args?.key), args?.value as number[]);
      }
      return undefined as T;
    };
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { __TAURI_INTERNALS__: { invoke } },
    });

    const vault = await import('../src/credential-vault.js');
    await vault.unlockCredentialVault('local-password', ['home']);
    await vault.persistCredential('home', { password: 'sync-secret', inviteCode: 'invite-1', refreshToken: 'refresh-secret', sessionId: 'session-home' });
    expect(vault.runtimeCredential('home')).toMatchObject({ password: '', inviteCode: '', refreshToken: 'refresh-secret' });
    expect(new TextDecoder().decode(new Uint8Array(records.get('sync-server:home')!))).toBe('{"refreshToken":"refresh-secret","sessionId":"session-home"}');
    await vault.lockCredentialVault();
    expect(vault.runtimeCredentialMap()).toEqual({});
    expect(calls.map((call) => call.command)).toEqual(expect.arrayContaining([
      'plugin:stronghold|initialize',
      'plugin:stronghold|create_client',
      'plugin:stronghold|save_store_record',
      'plugin:stronghold|save',
      'plugin:stronghold|destroy',
    ]));
  });

  it('restores a refresh token, never an account password, after a new process unlocks', async () => {
    vi.resetModules();
    const stored = [...new TextEncoder().encode('{"password":"ignored-legacy-password","refreshToken":"restored-refresh","sessionId":"office-session"}')];
    const invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      if (command === 'native_security_status') {
        return { platform: 'windows', mobile: false, strongholdPath: 'C:/App/security/sync-vault.hold', strongholdExists: true } as T;
      }
      if (command === 'plugin:stronghold|get_store_record' && args?.key === 'sync-server:office') return stored as T;
      return undefined as T;
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
    const vault = await import('../src/credential-vault.js');
    const credentials = await vault.unlockCredentialVault('local-password', ['office']);
    expect(credentials.office).toMatchObject({ password: '', inviteCode: '', refreshToken: 'restored-refresh', sessionId: 'office-session' });
  });

  it('unloads a partially opened Stronghold after a record read failure so unlock can retry', async () => {
    vi.resetModules();
    const stored = [...new TextEncoder().encode('{"refreshToken":"retry-refresh","sessionId":"retry-session"}')];
    const calls: string[] = [];
    let reads = 0;
    const invoke = async <T>(command: string): Promise<T> => {
      calls.push(command);
      if (command === 'native_security_status') {
        return { platform: 'android', mobile: true, strongholdPath: '/app/security/sync-vault.hold', strongholdExists: true } as T;
      }
      if (command === 'plugin:stronghold|get_store_record') {
        reads += 1;
        if (reads === 1) throw new Error('record temporarily unavailable');
        return stored as T;
      }
      return undefined as T;
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
    const vault = await import('../src/credential-vault.js');
    await expect(vault.unlockCredentialVault('local-password', ['home'])).rejects.toThrow('record temporarily unavailable');
    expect(vault.credentialVaultState().unlocked).toBe(false);
    expect(calls.filter((command) => command === 'plugin:stronghold|destroy')).toHaveLength(1);
    await expect(vault.unlockCredentialVault('local-password', ['home'])).resolves.toMatchObject({
      home: { password: '', inviteCode: '', refreshToken: 'retry-refresh', sessionId: 'retry-session' },
    });
  });

  it('refuses to orphan saved credentials when deleting a profile while Stronghold is locked', async () => {
    vi.resetModules();
    const invoke = async <T>(command: string): Promise<T> => {
      if (command === 'native_security_status') {
        return { platform: 'windows', mobile: false, strongholdPath: 'C:/App/security/sync-vault.hold', strongholdExists: true } as T;
      }
      return undefined as T;
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
    const vault = await import('../src/credential-vault.js');
    await vault.refreshCredentialVaultState();
    await expect(vault.deleteCredential('home')).rejects.toThrow('请先解锁 Stronghold');
  });

  it('does not publish an unsaved credential when Stronghold persistence fails', async () => {
    vi.resetModules();
    const calls: string[] = [];
    const invoke = async <T>(command: string): Promise<T> => {
      calls.push(command);
      if (command === 'native_security_status') {
        return { platform: 'windows', mobile: false, strongholdPath: 'C:/App/security/sync-vault.hold', strongholdExists: true } as T;
      }
      if (command === 'plugin:stronghold|get_store_record') return null as T;
      if (command === 'plugin:stronghold|save') throw new Error('disk full');
      return undefined as T;
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
    const vault = await import('../src/credential-vault.js');
    await vault.unlockCredentialVault('local-password', ['home']);

    await expect(vault.persistCredential('home', { password: 'not-durable', inviteCode: '' })).rejects.toThrow('disk full');
    expect(vault.runtimeCredential('home')).toBeUndefined();
    expect(vault.credentialVaultState()).toMatchObject({ unlocked: false });
    expect(calls).toContain('plugin:stronghold|destroy');
  });

  it('tracks unlocking state across refresh while Stronghold opens in the background', async () => {
    vi.resetModules();
    let releaseInit: (() => void) | undefined;
    let failInit = false;
    const invoke = async <T>(command: string): Promise<T> => {
      if (command === 'native_security_status') {
        return { platform: 'android', mobile: true, strongholdPath: '/app/security/sync-vault.hold', strongholdExists: true } as T;
      }
      if (command === 'plugin:stronghold|initialize') {
        await new Promise<void>((resolve, reject) => {
          releaseInit = () => (failInit ? reject(new Error('wrong password')) : resolve());
        });
      }
      if (command === 'plugin:stronghold|get_store_record') return null as T;
      return undefined as T;
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
    const vault = await import('../src/credential-vault.js');

    const firstUnlock = vault.unlockCredentialVault('local-password', ['home']);
    expect(vault.credentialVaultState()).toMatchObject({ unlocked: false, unlocking: true });
    await expect(vault.refreshCredentialVaultState()).resolves.toMatchObject({
      initialized: true,
      unlocked: false,
      unlocking: true,
    });
    releaseInit?.();
    await firstUnlock;
    expect(vault.credentialVaultState()).toMatchObject({ unlocked: true, unlocking: false });

    await vault.lockCredentialVault();
    failInit = true;
    const failedUnlock = vault.unlockCredentialVault('local-password', ['home']);
    expect(vault.credentialVaultState()).toMatchObject({ unlocked: false, unlocking: true });
    await Promise.resolve();
    await Promise.resolve();
    releaseInit?.();
    await expect(failedUnlock).rejects.toThrow('wrong password');
    expect(vault.credentialVaultState()).toMatchObject({ unlocked: false, unlocking: false });
  });
});

describe('mobile device bridges', () => {
  it('keeps a stable installed-app device id outside the tab session', () => {
    const localStorage = new MemoryStorage();
    const sessionStorage = new MemoryStorage();
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke: async () => undefined } } });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: sessionStorage });
    const first = getDeviceId();
    sessionStorage.clear();
    expect(getDeviceId()).toBe(first);
    expect(localStorage.getItem('zichan-device-id-v2')).toBe(first);
  });

  it('requests native biometric, barcode and location capabilities', async () => {
    const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
    const invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ command, args });
      if (command === 'plugin:barcode-scanner|scan') return { content: '6901234567892', format: 'EAN_13' } as T;
      if (command === 'plugin:geolocation|get_current_position') {
        return { timestamp: 123, coords: { latitude: 31.2304, longitude: 121.4737, accuracy: 7.5 } } as T;
      }
      return undefined as T;
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Android Tauri WebView' } });

    await authenticateBiometric();
    expect(await scanBarcode()).toMatchObject({ content: '6901234567892', format: 'EAN_13' });
    expect(await currentDevicePosition()).toMatchObject({ latitude: 31.2304, longitude: 121.4737, accuracy: 7.5 });
    expect(calls.map((call) => call.command)).toEqual(expect.arrayContaining([
      'plugin:biometric|authenticate',
      'plugin:barcode-scanner|request_permissions',
      'plugin:barcode-scanner|scan',
      'plugin:geolocation|request_permissions',
      'plugin:geolocation|get_current_position',
    ]));
    const scan = calls.find((call) => call.command === 'plugin:barcode-scanner|scan');
    expect((scan?.args?.formats as string[])).toContain('UPC_A');
  });

  it('omits the unsupported UPC_A option when scanning on iOS', async () => {
    let scanArgs: Record<string, unknown> | undefined;
    const invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      if (command === 'plugin:barcode-scanner|scan') {
        scanArgs = args;
        return { content: '012345678905', format: 'EAN_13' } as T;
      }
      return undefined as T;
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'iPhone Tauri WebView' } });

    await scanBarcode();
    expect(scanArgs?.formats as string[]).not.toContain('UPC_A');
  });

  it('shares backup files through the native mobile plugin', async () => {
    const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
    const invoke = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ command, args });
      return { shared: true } as T;
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { __TAURI_INTERNALS__: { invoke } } });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'iPhone Tauri WebView', share: vi.fn() },
    });

    expect(await shareJsonFile('{"native":true}', 'mobile-backup.json', '分享账本')).toBe(true);
    expect(calls).toEqual([{
      command: 'plugin:system-share|share',
      args: {
        payload: {
          contents: '{"native":true}',
          fileName: 'mobile-backup.json',
          mimeType: 'application/json',
          title: '分享账本',
        },
      },
    }]);
    expect(navigator.share).not.toHaveBeenCalled();
  });

  it('uses the system share sheet and notification surface when available', async () => {
    const shares: ShareData[] = [];
    const shown: Array<{ title: string; body?: string }> = [];
    class FakeNotification {
      static permission: NotificationPermission = 'granted';
      static requestPermission = async () => 'granted' as NotificationPermission;
      constructor(title: string, options?: NotificationOptions) { shown.push({ title, body: options?.body }); }
    }
    Object.defineProperty(globalThis, 'Notification', { configurable: true, value: FakeNotification });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { Notification: FakeNotification } });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        canShare: (data: ShareData) => Boolean(data.files?.length),
        share: async (data: ShareData) => { shares.push(data); },
      },
    });

    expect(await shareJsonFile('{"ok":true}', 'backup.json')).toBe(true);
    expect(shares[0]?.files?.[0]?.name).toBe('backup.json');
    expect(await sendDeviceNotification('同步完成', '没有冲突')).toBe(true);
    expect(shown).toEqual([{ title: '同步完成', body: '没有冲突' }]);
  });

  it('marks password unlock as recently authenticated so AppSecurityGate does not prompt twice', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-12-01T10:00:00Z'));
      markAppRecentlyUnlocked();
      expect(recentlyAuthenticatedBiometric(10_000)).toBe(true);
      vi.advanceTimersByTime(10_001);
      expect(recentlyAuthenticatedBiometric(10_000)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stores, reads, and forgets local device biometric unlock passphrases', async () => {
    const stores = new Map<string, Map<string, unknown>>();
    const originalIndexedDb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    const fakeIndexedDb = {
      open(name: string) {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          const map = stores.get(name) ?? new Map<string, unknown>();
          stores.set(name, map);
          const db = {
            createObjectStore: () => undefined,
            close: () => undefined,
            transaction: () => {
              const tx: Record<string, unknown> = {};
              const store = {
                put: (value: unknown, key: string) => {
                  map.set(key, value);
                  queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
                  return { result: key };
                },
                get: (key: string) => {
                  const result = map.get(key);
                  queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
                  return { result };
                },
                delete: (key: string) => {
                  map.delete(key);
                  queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.());
                  return { result: undefined };
                },
              };
              return Object.assign(tx, { objectStore: () => store });
            },
          };
          req.result = db;
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    };
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: fakeIndexedDb });
    try {
      clearRuntimeLocalPassphrase();
      expect(await rememberLocalDevicePassphrase()).toBe(false);
      setRuntimeLocalPassphrase('my-local-pass-123');
      expect(await rememberLocalDevicePassphrase()).toBe(true);
      expect(await hasRememberedLocalDevice()).toBe(true);
      expect(await readRememberedLocalDevicePassphrase()).toBe('my-local-pass-123');

      await forgetLocalDevicePassphrase();
      expect(await hasRememberedLocalDevice()).toBe(false);
      expect(await readRememberedLocalDevicePassphrase()).toBeNull();
    } finally {
      clearRuntimeLocalPassphrase();
      if (originalIndexedDb) Object.defineProperty(globalThis, 'indexedDB', originalIndexedDb);
      else Reflect.deleteProperty(globalThis, 'indexedDB');
    }
  });

  it('preserves first background hide snapshot across duplicate hidden events and skips status IPC on auth success', async () => {
    const firstHide = recordBackgroundHide({ hiddenAt: null, wasLockedBeforeHidden: false }, false, 1_000);
    const duplicateHide = recordBackgroundHide(firstHide, true, 1_200);
    expect(duplicateHide).toEqual({ hiddenAt: 1_000, wasLockedBeforeHidden: false });
    expect(appLockResumeAction(true, duplicateHide.hiddenAt, 1_500, duplicateHide.wasLockedBeforeHidden, false, 30_000)).toBe('restore');

    const checkStatus = vi.fn().mockResolvedValue({ isAvailable: false, biometryType: 0 });
    const authenticate = vi.fn().mockResolvedValue(undefined);
    await expect(authenticateAppLock(checkStatus, authenticate)).resolves.toBeUndefined();
    expect(authenticate).toHaveBeenCalledOnce();
    expect(checkStatus).not.toHaveBeenCalled();
  });

  it('defaults background relock timeout to 30 minutes and supports never or immediate relock', () => {
    const storage = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });

    expect(readDevicePreferences().biometricRelockMs).toBe(DEFAULT_BIOMETRIC_RELOCK_MS);
    expect(DEFAULT_BIOMETRIC_RELOCK_MS).toBe(30 * 60_000);

    writeDevicePreferences({ biometricRelockMs: null });
    expect(readDevicePreferences().biometricRelockMs).toBeNull();
    expect(shouldRelockApp(true, 1_000, 10_000_000, null)).toBe(false);
    expect(appLockResumeAction(true, 1_000, 10_000_000, false, false, null)).toBe('restore');

    writeDevicePreferences({ biometricRelockMs: 0 });
    expect(readDevicePreferences().biometricRelockMs).toBe(0);
    expect(shouldRelockApp(true, 1_000, 1_000, 0)).toBe(true);
    expect(appLockResumeAction(true, 1_000, 1_000, false, false, 0)).toBe('authenticate');
  });

  it('auto-restores native server login on cold start unless biometric lock or explicit exit requires a prompt', () => {
    expect(nativeStartupRestoreMode({
      hasRuntimeSession: false,
      hasSavedAccount: true,
      biometricLock: false,
      explicitExit: false,
      requireLogin: false,
    })).toBe('auto');

    expect(nativeStartupRestoreMode({
      hasRuntimeSession: false,
      hasSavedAccount: true,
      biometricLock: true,
      explicitExit: false,
      requireLogin: false,
    })).toBe('biometric');

    expect(nativeStartupRestoreMode({
      hasRuntimeSession: false,
      hasSavedAccount: true,
      biometricLock: false,
      explicitExit: true,
      requireLogin: false,
    })).toBe('none');

    expect(nativeStartupRestoreMode({
      hasRuntimeSession: false,
      hasSavedAccount: true,
      biometricLock: true,
      explicitExit: false,
      requireLogin: true,
    })).toBe('none');

    expect(nativeStartupRestoreMode({
      hasRuntimeSession: true,
      hasSavedAccount: true,
      biometricLock: false,
      explicitExit: false,
      requireLogin: false,
    })).toBe('none');
  });
});
