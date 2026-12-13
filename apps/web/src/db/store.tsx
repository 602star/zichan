import { accountLocalStorage, accountSessionStorage, accountStorageKey } from '../account-storage.js';
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import type { LedgerKind, Setting } from '@zichan/core';
import {
  assertCurrentSchema,
  createLedgerStore,
  runDueScheduledTransactions,
  SqlLedgerStore,
} from '@zichan/db';
import { createLogger, consoleSink } from '@zichan/logger';
import { getDeviceId } from './cloud.js';
import { maybeAutoBackup } from './backups.js';
import { runLedgerMaintenance } from './maintenance.js';
import { reconcileLocalOrders } from '../order-capture/lifecycle.js';
import { successfulBackupSafetyPatch, writeSafetyState } from './safety.js';
import { openPlatformDriver, resetPlatformData, type StorageBackend } from './platform-driver.js';
import { withSharedBrowserTaskLock } from './shared-browser-driver.js';
import { reconcileAttachmentStorage, recoverAttachmentStorage } from './attachment-storage.js';
import { isInitializationResetRequiredError } from './initialization-error.js';
import { initializedLedgerSetting } from './ledger-initialization.js';
import { FirstRunWizard } from '../ui/FirstRunWizard.js';
import { ConfirmDialog } from '../ui/ConfirmDialog.js';
import './store.css';
import { FirstUseModeGate } from '../ui/FirstUseModeGate.js';
import { FirstServerConnectionGate } from '../ui/FirstServerConnectionGate.js';
import { FirstRemoteLedgerRestoreGate } from '../ui/FirstRemoteLedgerRestoreGate.js';
import { NATIVE_REQUIRE_LOGIN_KEY, NativeAccountGate } from '../ui/NativeAccountGate.js';
import { hasNativeLedgerBootstrap } from '../desktop-ledger-profile.js';
import {
  lockDeviceStorage,
  refreshDeviceStorageState,
  unlockDeviceStorage,
  type DeviceStorageState,
} from '../device-storage-key.js';
import { ensureLedgerKeyForStore } from '../ledger-key-lifecycle.js';
import { replaceRemoteLedger } from '../replace-remote-ledger.js';
import { lockLedgerKey } from '../ledger-key-vault.js';
import { accountProtection } from '../account-protection.js';
import { copyTextToClipboard, formatInitializationDiagnostic } from '../ui/diagnostics.js';
import {
  browserStorageDisposition,
  browserLocalCapability,
  loadBestEffortConsent,
  acceptBestEffortStorage,
  browserPersistenceStatus,
  clearFirstUseMode,
  loadFirstUseMode,
  prepareBrowserStorageForMode,
  saveFirstUseMode,
  type FirstUseMode,
} from '../browser-storage-policy.js';
import { isTauriRuntime } from '../tauri.js';
import { markAppRecentlyUnlocked, readDevicePreferences } from '../device-capabilities.js';
import {
  clearRuntimeLocalPassphrase,
  forgetLocalDevicePassphrase,
  rememberLocalDevicePassphrase,
  setRuntimeLocalPassphrase,
} from '../offline-access.js';
import { ACCOUNT_EXIT_KEY, ACCOUNT_LOCK_REQUEST_EVENT, exitBrowserAccount, setAccountCloseHandlerMounted } from '../browser-account-exit.js';
import { clearSyncConfiguration, hasSavedSyncConnection, loadAutoSync, loadSyncConnections, saveSyncConnections, SYNC_CONFIG_CHANGED_EVENT } from '../sync-config.js';
import { SYNC_LIFECYCLE_RESULT_EVENT } from '../background-sync.js';
import { clearCredentialVaultRuntimeState, credentialVaultState, deleteCredential, persistCredential, runtimeCredentialMap, unlockCredentialVault } from '../credential-vault.js';
import { loadSharedSyncDirectory, mergeSharedSyncDirectory, saveSharedSyncDirectory } from '../sync-server-directory.js';
import { STARTUP_READY_EVENT, startupTimingSnapshot, markStartupMilestone, measureStartupStage } from '../startup-timing.js';

/**
 * What every ledger screen reads.
 *
 * Exported because the administrator preview mounts the same screens against a different
 * source: it supplies this shape over a read-only in-memory store. Two providers, one
 * context — a second context would mean a second `App`.
 */
export interface StoreCtx {
  store: SqlLedgerStore;
  /** Bumped after a write so data hooks reload. */
  rev: number;
  bump: () => void;
  storageBackend: StorageBackend;
  dataLocation: string;
  firstUseMode: FirstUseMode;
  browserStoragePersistent: boolean;
  resetLocalData: () => Promise<void>;
  exitAccount?: () => Promise<void>;
  /**
   * Present only in the administrator preview. The ledger app reads it to replace the
   * ordinary header affordances (export, import, settings) with preview facts.
   */
  preview?: {
    previewId: string;
    username: string;
    operator: string;
    expiresAt: string;
    openedAt: string;
    transactionCount: number;
    attachmentCount: number;
    commitCount: number;
  };
  /**
   * Downloads one attachment body of a previewed ledger.
   *
   * Only the server can decrypt it, so the preview hands the screens a fetch rather than the
   * bytes: the Manage screen decides when an operator actually wants a file. Absent outside a
   * preview, where the ordinary local/sync attachment paths apply.
   */
  downloadPreviewAttachment?: (sha256: string) => Promise<{ blob: Blob; fileName: string }>;
  closePreview?: () => Promise<void>;
}

export const StoreCtxContext = createContext<StoreCtx | null>(null);
const Ctx = StoreCtxContext;
import {
  closeStoreOnce,
  closeStoresBeforeStorageLock,
  closeStoreWhenCancelled,
  createVoidSingleFlight,
  refreshLedgerKindSafely,
  resetStoreLifecycle,
  runScheduledTransactionsSafely,
  type VoidSingleFlight,
} from './lifecycle-runner.js';
import {
  BrowserStorageRecoveryGate,
  DeviceStorageGate,
  recoveryDeviceId,
  Splash,
  unlockExistingLedgerKeyForRecovery,
} from './bootstrap/BootstrapGates.js';

export {
  closeStoreOnce,
  closeStoresBeforeStorageLock,
  closeStoreWhenCancelled,
  createVoidSingleFlight,
  refreshLedgerKindSafely,
  resetStoreLifecycle,
  runScheduledTransactionsSafely,
  type VoidSingleFlight,
};

interface PendingInitialization {
  store: SqlLedgerStore;
  storageBackend: StorageBackend;
  dataLocation: string;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [store, setStore] = useState<SqlLedgerStore | null>(null);
  const [rev, setRev] = useState(0);
  const [error, setError] = useState<{ message: string; resetRequired: boolean } | null>(null);
  const [errorCopyStatus, setErrorCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [resetting, setResetting] = useState(false);
  const [confirmErrorReset, setConfirmErrorReset] = useState(false);
  const [storageBackend, setStorageBackend] = useState<StorageBackend>('browser-indexeddb');
  const [dataLocation, setDataLocation] = useState('');
  const [storageProtection, setStorageProtection] = useState<DeviceStorageState | null>(null);
  const [unlockBusy, setUnlockBusy] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  const [initializationAttempt, setInitializationAttempt] = useState(0);
  const [pendingInitialization, setPendingInitialization] = useState<PendingInitialization | null>(null);
  const [ledgerKind, setLedgerKind] = useState<LedgerKind>('personal');
  const [firstUseMode, setFirstUseMode] = useState<FirstUseMode | null>(() => {
    // WebAccountApp verifies identity before mounting this provider; old mode flags are irrelevant.
    if (!isTauriRuntime()) return 'server';
    const mode = loadFirstUseMode();
    return mode === 'server' && !hasSavedSyncConnection() && !hasNativeLedgerBootstrap() ? null : mode;
  });
  const [serverSetupRequested, setServerSetupRequested] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [modeError, setModeError] = useState('');
  const [bestEffortAccepted, setBestEffortAccepted] = useState(loadBestEffortConsent);
  const persistenceCheckGeneration = useRef(0);
  const [browserPersistence, setBrowserPersistence] = useState<{
    checked: boolean;
    persisted: boolean;
    reason: string;
  }>(() => ({ checked: isTauriRuntime(), persisted: isTauriRuntime(), reason: '' }));
  const [nativeLoginRequired, setNativeLoginRequired] = useState(false);
  const unlockStorageFlight = useRef(createVoidSingleFlight()).current;
  const resetStorageFlight = useRef(createVoidSingleFlight()).current;
  const storageLockFlight = useRef(createVoidSingleFlight()).current;
  const storagePassphrase = useRef<string | null>(accountProtection()?.secret ?? null);
  const initializationDiagnostic = useMemo(
    () => error ? formatInitializationDiagnostic(error.message, error.resetRequired) : '',
    [error],
  );

  useEffect(() => {
    setErrorCopyStatus('idle');
  }, [error?.message]);

  useEffect(() => {
    let active = true;
    void measureStartupStage('local.inspectStorage', () => refreshDeviceStorageState())
      .then((state) => { if (active) setStorageProtection(state); })
      .catch((reason) => {
        if (active) setUnlockError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime() || firstUseMode !== 'server') {
      setNativeLoginRequired(false);
      return;
    }
    const update = () => {
      const activeProfileId = accountProtection()?.profileId;
      const connections = loadSyncConnections();
      const active = activeProfileId
        ? connections.find((profile) => profile.id === activeProfileId)
        : connections[0];
      setNativeLoginRequired(Boolean(active && active.status === 'login_required'));
    };
    update();
    window.addEventListener(SYNC_CONFIG_CHANGED_EVENT, update);
    return () => window.removeEventListener(SYNC_CONFIG_CHANGED_EVENT, update);
  }, [firstUseMode, storageProtection?.unlocked]);

  useEffect(() => {
    if (isTauriRuntime()) return;
    let active = true;
    const generation = ++persistenceCheckGeneration.current;
    void browserPersistenceStatus(false).then((result) => {
      if (!active || generation !== persistenceCheckGeneration.current) return;
      setBrowserPersistence({ checked: true, persisted: result.persisted, reason: result.reason ?? '' });
    });
    return () => { active = false; };
  }, [firstUseMode]);

  async function selectFirstUseMode(mode: FirstUseMode, acceptRisk = false) {
    persistenceCheckGeneration.current += 1;
    setModeBusy(true);
    setModeError('');
    try {
      if (!isTauriRuntime()) {
        const result = await prepareBrowserStorageForMode(mode);
        setBrowserPersistence({ checked: true, persisted: result.persisted, reason: result.reason ?? '' });
        if (mode === 'local') {
          if (!result.supported) throw new Error(result.reason || '本地存储能力不可用');
          if (!result.persisted && !acceptRisk && !bestEffortAccepted) return;
          if (!result.persisted && acceptRisk) {
            acceptBestEffortStorage();
            setBestEffortAccepted(true);
          }
        }
      }
      if (mode === 'server') {
        setServerSetupRequested(true);
        return;
      }
      saveFirstUseMode(mode);
      setFirstUseMode(mode);
    } catch (error) {
      setModeError(error instanceof Error ? error.message : String(error));
    } finally {
      setModeBusy(false);
    }
  }

  async function finishFirstServerConnection() {
    accountLocalStorage.removeItem(ACCOUNT_EXIT_KEY);
    saveFirstUseMode('server');
    setFirstUseMode('server');
    setServerSetupRequested(false);
  }

  const storageDisposition = browserStorageDisposition({
    mode: firstUseMode,
    persistenceChecked: browserPersistence.checked,
    persisted: browserPersistence.persisted,
    hasExistingLocalData: storageProtection?.initialized === true,
    desktop: isTauriRuntime(),
    bestEffortAccepted,
    localSupported: browserLocalCapability().supported,
  });
  const browserLocalRecovery = storageDisposition === 'recovery';

  useEffect(() => {
    if (!firstUseMode || !storageProtection?.unlocked || storageDisposition === 'pending' || storageDisposition === 'blocked') return;
    let cancelled = false;
    let openedStore: SqlLedgerStore | null = null;
    let unsubscribeExternalChanges: (() => void) | undefined;
    let published = false;
    const closeOpenedStore = async () => {
      unsubscribeExternalChanges?.();
      unsubscribeExternalChanges = undefined;
      const current = openedStore;
      openedStore = null;
      published = false;
      if (current) await closeStoreOnce(current);
    };
    (async () => {
      try {
        if (!isTauriRuntime() && firstUseMode === 'local' && storageDisposition === 'writable') {
          const currentPersistence = await browserPersistenceStatus(false);
          if (cancelled) return;
          setBrowserPersistence({
            checked: true,
            persisted: currentPersistence.persisted,
            reason: currentPersistence.reason ?? '',
          });
          if (!currentPersistence.supported || (!currentPersistence.persisted && !bestEffortAccepted)) return;
        }
        const platform = await measureStartupStage('local.openDatabase', () => openPlatformDriver());
        if (await closeStoreWhenCancelled(platform.driver, () => cancelled)) return;
        const log = createLogger({ level: 'info', sinks: [consoleSink()], fields: { app: platform.backend === 'native-sqlite' ? 'native' : 'web' } });
        let s: SqlLedgerStore;
        try {
          const deviceId = browserLocalRecovery ? recoveryDeviceId() : getDeviceId();
          if (browserLocalRecovery) {
            await assertCurrentSchema(platform.driver);
            s = new SqlLedgerStore(platform.driver, { logger: log, deviceId });
          } else {
            s = await measureStartupStage('local.initializeStore', () => createLedgerStore(platform.driver, { logger: log, deviceId }));
          }
        } catch (error) {
          await platform.driver.close().catch(() => undefined);
          throw error;
        }
        openedStore = s;
        unsubscribeExternalChanges = platform.subscribeChanges?.(() => s.invalidate(['*']));
        if (await closeStoreWhenCancelled(s, () => cancelled)) {
          openedStore = null;
          return;
        }
        const setting = await measureStartupStage('local.inspectLedger', () => initializedLedgerSetting(s));
        if (await closeStoreWhenCancelled(s, () => cancelled)) {
          openedStore = null;
          return;
        }
        if (!setting) {
          const protection = accountProtection();
          if (protection?.info.replica && protection.info.replica.headSeq === 0) {
            await s.resetToLedger(protection.info.replica.ledgerId);
          }
          published = true;
          setStorageBackend(platform.backend);
          setDataLocation(platform.dataLocation);
          if (browserLocalRecovery) {
            setLedgerKind('personal');
            setStore(s);
            return;
          }
          setPendingInitialization({
            store: s,
            storageBackend: platform.backend,
            dataLocation: platform.dataLocation,
          });
          return;
        }
        const passphrase = storagePassphrase.current;
        if (passphrase) {
          try {
            if (browserLocalRecovery) await unlockExistingLedgerKeyForRecovery(s, passphrase);
            else {
              await ensureLedgerKeyForStore(s, passphrase);
              if (isTauriRuntime() && firstUseMode === 'local' && readDevicePreferences().biometricLock) {
                void rememberLocalDevicePassphrase(passphrase).catch(() => undefined);
              }
            }
          } catch (ledgerKeyError) {
            const message = ledgerKeyError instanceof Error ? ledgerKeyError.message : String(ledgerKeyError);
            log.warn('ledger backup key was not unlocked with the device passphrase', { error: message });
            if (!browserLocalRecovery) {
              writeSafetyState({
                lastBackupErrorAt: new Date().toISOString(),
                lastBackupError: `账本备份密钥需要手动解锁：${message}`,
              });
            }
          } finally {
            storagePassphrase.current = null;
          }
        }
        if (await closeStoreWhenCancelled(s, () => cancelled)) {
          openedStore = null;
          return;
        }
        published = true;
        setStorageBackend(platform.backend);
        setDataLocation(platform.dataLocation);
        setLedgerKind(setting.ledgerKind ?? 'personal');
        setStore(s);
        markStartupMilestone('local.dataReady');
      } catch (e) {
        await closeOpenedStore().catch(() => undefined);
        if (!cancelled) {
          setError({
            message: e instanceof Error ? e.message : String(e),
            resetRequired: isInitializationResetRequiredError(e),
          });
        }
      }
    })();
    return () => {
      cancelled = true;
      if (published) void closeOpenedStore().catch(() => undefined);
    };
  }, [storageProtection?.unlocked, initializationAttempt, browserLocalRecovery, firstUseMode, storageDisposition, bestEffortAccepted]);

  useEffect(() => {
    if (!store || browserLocalRecovery) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelSyncWait: (() => void) | undefined;
    const waitForInitialSync = () => {
      if (!navigator.onLine || !loadAutoSync().enabled
        || !loadSyncConnections().some((profile) => profile.enabled && profile.username.trim())) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(fallback);
          window.removeEventListener(SYNC_LIFECYCLE_RESULT_EVENT, done);
          cancelSyncWait = undefined;
          resolve();
        };
        const fallback = setTimeout(done, 3_000);
        cancelSyncWait = done;
        window.addEventListener(SYNC_LIFECYCLE_RESULT_EVENT, done, { once: true });
      });
    };
    const run = () => {
      timer = setTimeout(() => {
        if (!active) return;
        void waitForInitialSync().then(() => {
          if (!active) return;
          return withSharedBrowserTaskLock('sync', async () => {
            if (!active) return;
            await measureStartupStage('background.recoverAttachmentOperations', () => recoverAttachmentStorage(store, false));
            if (!active) return;
            await measureStartupStage('background.maintenance', () => runLedgerMaintenance(store));
            if (!active) return;
            await reconcileLocalOrders(store).catch(() => undefined);
            if (!active) return;
            await measureStartupStage('background.scheduledTransactions', () => runDueScheduledTransactions(store));
            if (!active) return;
            await measureStartupStage('background.reconcileAttachments', () => reconcileAttachmentStorage(store));
          });
        }).then(async () => {
          if (!active) return;
          const entry = await maybeAutoBackup(store);
          if (entry) writeSafetyState(successfulBackupSafetyPatch(entry));
          markStartupMilestone('background.complete');
        }).catch(reason => writeSafetyState({ lastBackupErrorAt: new Date().toISOString(),
          lastBackupError: reason instanceof Error ? reason.message : String(reason) }));
      }, 100);
    };
    if (startupTimingSnapshot()) run();
    else window.addEventListener(STARTUP_READY_EVENT, run, { once: true });
    return () => { active = false; cancelSyncWait?.(); if (timer) clearTimeout(timer); window.removeEventListener(STARTUP_READY_EVENT, run); };
  }, [store, browserLocalRecovery]);

  useEffect(() => {
    if (!store || rev === 0 || browserLocalRecovery) return;
    void maybeAutoBackup(store)
      .then((entry) => {
        if (entry) writeSafetyState(successfulBackupSafetyPatch(entry));
      })
      .catch((backupError) => writeSafetyState({ lastBackupErrorAt: new Date().toISOString(), lastBackupError: backupError instanceof Error ? backupError.message : String(backupError) }));
  }, [store, rev, browserLocalRecovery]);

  useEffect(() => {
    if (!store || browserLocalRecovery) return;
    return store.subscribe((change) => {
      setRev((value) => value + 1);
      if (change.entityTypes.includes('transaction') || change.entityTypes.includes('*')) void reconcileLocalOrders(store).catch(() => undefined);
      if (change.entityTypes.includes('setting') || change.entityTypes.includes('*')) {
        void refreshLedgerKindSafely(store, setLedgerKind);
      }
    });
  }, [store, browserLocalRecovery]);

  useEffect(() => {
    if (!store || browserLocalRecovery) return;
    let running = false;
    const execute = async () => {
      if (running) return;
      running = true;
      try {
        await runScheduledTransactionsSafely(store, () => setRev((value) => value + 1));
      } finally {
        running = false;
      }
    };
    const onVisibility = () => { if (document.visibilityState === 'visible') void execute(); };
    const onFocus = () => { void execute(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    const timer = window.setInterval(() => void execute(), 60_000);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(timer);
    };
  }, [store, browserLocalRecovery]);

  /** Reset local storage after the caller has already obtained confirmation via ConfirmDialog. */
  function resetDevelopmentData(): Promise<void> {
    return resetStorageFlight(async () => {
      setResetting(true);
      try {
        await resetStoreLifecycle({
          stores: [store, pendingInitialization?.store],
          clearStores: () => {
            setStore(null);
            setPendingInitialization(null);
            storagePassphrase.current = null;
          },
          lockStorage: lockDeviceStorage,
          resetPlatform: resetPlatformData,
        });
        clearRuntimeLocalPassphrase();
        await forgetLocalDevicePassphrase().catch(() => undefined);
        clearFirstUseMode();
        window.location.reload();
      } catch (reason) {
        setError({
          message: `重置失败：${reason instanceof Error ? reason.message : String(reason)}`,
          resetRequired: true,
        });
        setResetting(false);
      }
    });
  }

  function unlockStorage(password: string): Promise<void> {
    return unlockStorageFlight(async () => {
      setUnlockBusy(true);
      setUnlockError('');
      try {
        const pendingCredentials = runtimeCredentialMap();
        const unlocked = await unlockDeviceStorage(password);
        if (isTauriRuntime() && firstUseMode === 'server') {
          const connectionIds = loadSyncConnections().map((connection) => connection.id);
          await unlockCredentialVault(password, connectionIds);
          for (const [connectionId, credential] of Object.entries(pendingCredentials)) {
            if (credential.refreshToken) await persistCredential(connectionId, credential);
          }
        }
        storagePassphrase.current = password;
        markAppRecentlyUnlocked();
        setRuntimeLocalPassphrase(password);
        if (isTauriRuntime() && firstUseMode === 'local' && readDevicePreferences().biometricLock) {
          void rememberLocalDevicePassphrase(password).catch(() => undefined);
        }
        setStorageProtection(unlocked.state);
      } catch (reason) {
        setUnlockError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        setUnlockBusy(false);
      }
    });
  }

  async function retryInitialization() {
    const pending = pendingInitialization;
    if (pending) {
      try {
        await closeStoreOnce(pending.store);
      } catch (reason) {
        setError({
          message: `关闭上一次数据库连接失败：${reason instanceof Error ? reason.message : String(reason)}`,
          resetRequired: false,
        });
        return;
      }
    }
    setError(null);
    setPendingInitialization(null);
    setInitializationAttempt((attempt) => attempt + 1);
  }

  async function finishFirstRun(setting: Setting, onStage?: (stage: string) => void) {
    const pending = pendingInitialization;
    if (!pending) throw new Error('首次初始化上下文已经失效，请重新打开账本');
    try {
      const passphrase = storagePassphrase.current;
      if (!passphrase) throw new Error('账本密码会话已经失效，请返回解锁页后重试');
      onStage?.('正在准备本机备份密钥…');
      await measureStartupStage('local.ensureBackupKey', () => ensureLedgerKeyForStore(pending.store, passphrase));
      if (firstUseMode === 'server') {
        const connections = isTauriRuntime() ? mergeSharedSyncDirectory(
          loadSyncConnections(), await loadSharedSyncDirectory(pending.store),
        ) : loadSyncConnections();
        if (!connections.some(connection => connection.enabled)) throw new Error('服务器模式没有可用连接，请重新完成服务器登录');
        saveSyncConnections(connections);
        if (isTauriRuntime()) await saveSharedSyncDirectory(pending.store, connections);
      }
      setStorageBackend(pending.storageBackend);
      setDataLocation(pending.dataLocation);
      setLedgerKind(setting.ledgerKind ?? 'personal');
      setPendingInitialization(null);
      setStore(pending.store);
      markStartupMilestone('local.dataReady');
      storagePassphrase.current = null;
    } catch (reason) {
      setError({
        message: reason instanceof Error ? reason.message : String(reason),
        resetRequired: isInitializationResetRequiredError(reason),
      });
      throw reason;
    }
  }

  function returnToStorageUnlock(): Promise<void> {
    return storageLockFlight(async () => {
      setError(null);
      setUnlockError('');
      try {
        await closeStoresBeforeStorageLock(
          [store, pendingInitialization?.store],
          () => {
            setStore(null);
            setPendingInitialization(null);
            storagePassphrase.current = null;
          },
          lockDeviceStorage,
        );
        if (!isTauriRuntime() && firstUseMode === 'server') {
          // Browser accounts are unlocked by their authenticated account gate.
          // Returning to the legacy device-password form asks for the wrong secret.
          window.location.reload();
          return;
        }
        setStorageProtection(await refreshDeviceStorageState());
      } catch (reason) {
        setError({
          message: reason instanceof Error ? reason.message : '无法返回设备解锁页面',
          resetRequired: false,
        });
      }
    });
  }

  function reloadAfterPersistenceRestore() {
    window.location.reload();
  }

  function switchRecoveryToServerMode() {
    clearFirstUseMode();
    try {
      accountSessionStorage.setItem('zichan.retryScreen', 'sync');
    } catch {
      // Hardened browser contexts can reject session storage; the app still opens safely.
    }
    window.location.reload();
  }

  function restartFirstUseWithDifferentAccount() {
    if (!isTauriRuntime()) {
      void exitBrowserAccount().then(closeForAccountExit).catch((reason) => setError({ message: String(reason), resetRequired: false }));
      return;
    }
    clearSyncConfiguration();
    clearFirstUseMode();
    window.location.reload();
  }

  const closeForAccountExit = useCallback(async () => {
    await closeStoresBeforeStorageLock([store, pendingInitialization?.store], () => {
      setStore(null); setPendingInitialization(null); storagePassphrase.current = null;
    }, lockDeviceStorage);
    lockLedgerKey();
    window.location.reload();
  }, [store, pendingInitialization]);

  useEffect(() => {
    if (!isTauriRuntime() || firstUseMode !== 'server') {
      setNativeLoginRequired(false);
      return;
    }
    const update = () => {
      const activeProfileId = accountProtection()?.profileId;
      const connections = loadSyncConnections();
      const active = activeProfileId
        ? connections.find((profile) => profile.id === activeProfileId)
        : connections[0];
      setNativeLoginRequired(Boolean(active && active.status === 'login_required'));
    };
    update();
    window.addEventListener(SYNC_CONFIG_CHANGED_EVENT, update);
    return () => window.removeEventListener(SYNC_CONFIG_CHANGED_EVENT, update);
  }, [firstUseMode, storageProtection?.unlocked]);

  useEffect(() => {
    if (isTauriRuntime()) return;
    const onExit = (event: StorageEvent) => {
      if (event.key === accountStorageKey(ACCOUNT_EXIT_KEY) && event.newValue === 'pending') {
        clearCredentialVaultRuntimeState();
        void closeForAccountExit().catch((reason) => setError({ message: String(reason), resetRequired: false }));
      }
    };
    const lockAccount = () => {
      clearCredentialVaultRuntimeState();
      void closeForAccountExit().catch((reason) => setError({ message: String(reason), resetRequired: false }));
    };
    window.addEventListener('storage', onExit);
    window.addEventListener(ACCOUNT_LOCK_REQUEST_EVENT, lockAccount);
    setAccountCloseHandlerMounted(true);
    return () => { setAccountCloseHandlerMounted(false); window.removeEventListener('storage', onExit); window.removeEventListener(ACCOUNT_LOCK_REQUEST_EVENT, lockAccount); };
  }, [closeForAccountExit]);

  if (!storageProtection) return <Splash label={unlockError || '正在检查本机加密存储…'} />;
  if (!firstUseMode) {
    if (serverSetupRequested || !isTauriRuntime()) {
      return <FirstServerConnectionGate accountOnly={!isTauriRuntime()} onReady={finishFirstServerConnection} onCancel={() => { setServerSetupRequested(false); setModeError(''); }} />;
    }
    return <FirstUseModeGate busy={modeBusy} error={modeError} onSelect={selectFirstUseMode} persistence={browserPersistence} onContinueLocal={() => selectFirstUseMode('local', true)} />;
  }
  if (storageDisposition === 'pending' && firstUseMode === 'local' && !isTauriRuntime()) {
    return <Splash label="正在确认浏览器持久存储…" />;
  }
  if (storageDisposition === 'blocked') {
    return (
      <FirstUseModeGate
        busy={modeBusy}
        error={modeError || browserPersistence.reason || '浏览器没有授予持久存储权限'}
        onSelect={selectFirstUseMode}
        persistence={browserPersistence}
        onContinueLocal={() => selectFirstUseMode('local', true)}
      />
    );
  }
  if (!storageProtection.unlocked) {
    if (isTauriRuntime() && firstUseMode === 'server') return <NativeAccountGate onReady={async () => {
      storagePassphrase.current = accountProtection()?.secret ?? null;
      setStorageProtection(await refreshDeviceStorageState());
    }} onCancel={() => { clearFirstUseMode(); setFirstUseMode(null); }} />;
    if (!isTauriRuntime() && firstUseMode === 'server') return (
      <div className="zc-store-reauth-page">
        <div className="zc-store-reauth-card">
          <h1 className="zc-store-reauth-title">重新验证账号</h1>
          <p>此网站的账本由账号登录流程解锁。请重新打开账本，无需输入另一套本机密码。</p>
          <div className="zc-store-actions-row--compact">
            <button type="button" className="zc-btn zc-btn--primary" onClick={() => window.location.reload()}>重新打开账本</button>
            <button type="button" className="zc-btn" onClick={() => void exitBrowserAccount().then(closeForAccountExit).catch((reason) => setUnlockError(String(reason)))}>退出并切换账号</button>
          </div>
          {unlockError && <p role="alert">{unlockError}</p>}
        </div>
      </div>
    );
    return (
      <>
      {!isTauriRuntime() && <div className="zc-store-account-bar"><span>当前账号：{loadSyncConnections()[0]?.username}</span><button disabled={unlockBusy || resetting} onClick={() => void exitBrowserAccount().then(closeForAccountExit).catch((reason) => setUnlockError(String(reason)))}>退出并切换账号</button></div>}
      <DeviceStorageGate
        state={storageProtection}
        busy={unlockBusy || resetting}
        error={unlockError}
        onUnlock={unlockStorage}
        onFastUnlock={async (passphrase) => {
          storagePassphrase.current = passphrase;
          markAppRecentlyUnlocked();
          setStorageProtection(await refreshDeviceStorageState());
        }}
        onReset={() => resetDevelopmentData()}
      />
      </>
    );
  }
  if (error) {
    const diagnostic = initializationDiagnostic;
    const copyInitializationDiagnostic = async () => {
      try {
        await copyTextToClipboard(diagnostic);
        setErrorCopyStatus('copied');
      } catch {
        setErrorCopyStatus('failed');
      }
    };
    return (
      <div className="zc-store-error-page">
        <div className="zc-store-error-box">
          <div className="zc-store-unlock-title">数据库初始化失败</div>
          <label className="zc-store-error-label">
            错误详情（可选择后按 Ctrl+C 复制）
            <textarea
              readOnly
              value={diagnostic}
              aria-label="数据库初始化错误详情"
              onFocus={(event) => event.currentTarget.select()}
              spellCheck={false}
              className="zc-store-error-textarea"
            />
          </label>
          {error.resetRequired ? (
            <div className="zc-store-error-note">
              旧数据尚未被修改。请先确认已有浏览器外的 .zcbak 备份或服务器副本，再执行重置。
            </div>
          ) : null}
          <div className="zc-store-actions-row">
            {error.resetRequired && (
              <button
                type="button"
                disabled={resetting}
                onClick={() => setConfirmErrorReset(true)}
                className="zc-store-btn-danger"
              >
                {resetting ? '正在重置…' : '重置本机开发数据'}
              </button>
            )}
            <button
              type="button"
              disabled={resetting}
              onClick={retryInitialization}
              className="zc-store-btn-outline"
            >
              重新尝试
            </button>
            <button
              type="button"
              disabled={resetting}
              onClick={() => void copyInitializationDiagnostic()}
              className="zc-store-btn-outline"
            >
              {errorCopyStatus === 'copied' ? '已复制诊断信息' : '复制诊断信息'}
            </button>
            <button
              type="button"
              disabled={resetting}
              onClick={() => void returnToStorageUnlock()}
              className="zc-store-btn-ghost"
            >
              {!isTauriRuntime() && firstUseMode === 'server' ? '重新验证账号' : '返回解锁'}
            </button>
          </div>
          {errorCopyStatus !== 'idle' && (
            <div role="status" aria-live="polite" className="zc-store-error-status">
              {errorCopyStatus === 'copied'
                ? '诊断信息已复制。'
                : '自动复制失败。点击错误详情后按 Ctrl+A、Ctrl+C 可手动复制。'}
            </div>
          )}
          {confirmErrorReset && (
            <ConfirmDialog
              title="重置本机开发数据？"
              confirmLabel="确认重置"
              tone="danger"
              onCancel={() => setConfirmErrorReset(false)}
              onConfirm={async () => { setConfirmErrorReset(false); await resetDevelopmentData(); }}
            >
              <p className="zc-store-dialog-copy">将删除本机开发账本、附件、表单草稿和浏览器内备份。此操作不可撤销；只有浏览器外的 .zcbak 或服务器副本可用于恢复。</p>
            </ConfirmDialog>
          )}
        </div>
      </div>
    );
  }
  if (pendingInitialization) {
    const boundConnection = firstUseMode === 'server'
      ? loadSyncConnections().find((connection) => Boolean(connection.enabled && connection.ledgerId
        && !(accountProtection()?.profileId === connection.id
          && accountProtection()?.info.replica?.headSeq === 0)))
      : undefined;
    if (boundConnection) {
      return (
        <FirstRemoteLedgerRestoreGate
          store={pendingInitialization.store}
          connection={boundConnection}
          onRestored={finishFirstRun}
          onStartNew={async () => {
            const passphrase = storagePassphrase.current;
            if (!passphrase) throw new Error('账本密码会话已失效，请返回解锁页重试');
            const setting = await replaceRemoteLedger(pendingInitialization.store, boundConnection, passphrase);
            await finishFirstRun(setting);
          }}
          onUseDifferentAccount={restartFirstUseWithDifferentAccount}
        />
      );
    }
    return <FirstRunWizard store={pendingInitialization.store} onInitialized={finishFirstRun} />;
  }
  if (!store) return <Splash label="正在加载账本…" />;
  if (browserLocalRecovery) {
    return (
      <BrowserStorageRecoveryGate
        store={store}
        reason={browserPersistence.reason || '浏览器没有授予持久存储权限'}
        onPersistenceRestored={reloadAfterPersistenceRestore}
        onUseServer={switchRecoveryToServerMode}
        onContinueLocal={async () => {
          if (!browserLocalCapability().supported) throw new Error('本地存储能力不可用，不能继续写入');
          acceptBestEffortStorage();
          window.location.reload();
        }}
      />
    );
  }

  return (
      <Ctx.Provider value={{
        store,
        rev,
        bump: () => setRev((n) => n + 1),
        storageBackend,
        dataLocation,
        firstUseMode,
        browserStoragePersistent: isTauriRuntime() || browserPersistence.persisted,
        resetLocalData: () => resetDevelopmentData(),
        exitAccount: firstUseMode === 'server' ? async () => {
          const profiles = loadSyncConnections();
          await exitBrowserAccount();
          if (isTauriRuntime() && credentialVaultState().unlocked) {
            await Promise.all(profiles.map((profile) => deleteCredential(profile.id).catch(() => undefined)));
          }
          await closeForAccountExit();
        } : undefined,
      }}>
      {nativeLoginRequired && (
        <div role="status" style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 10010, padding: 'calc(12px + env(safe-area-inset-top)) 12px 12px', background: 'var(--warn-surface)', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, flexWrap: 'wrap', pointerEvents: 'none' }}>
          <span>登录已失效，同步已暂停。本机账本仍可记账，记录将在重新登录后同步。</span>
          <button
            type="button"
            className="zc-btn"
            style={{ pointerEvents: 'auto' }}
            onClick={() => {
              sessionStorage.setItem(NATIVE_REQUIRE_LOGIN_KEY, '1');
              window.location.reload();
            }}
          >
            重新登录
          </button>
        </div>
      )}
      {ledgerKind === 'demo' && (
        <div
          role="status"
          aria-label="当前是演示账本"
          className="zc-store-demo-pill"
        >
          演示账本
        </div>
      )}
      {!isTauriRuntime() && firstUseMode === 'local' && !browserPersistence.persisted && (
        <div role="status" className="zc-store-warn-banner">
          普通本地存储：未获得防自动清理保护。请使用“导出”保存浏览器外加密备份；不要清除本站数据或在无痕窗口保存重要账本。
        </div>
      )}
      {children}
    </Ctx.Provider>
  );
}

export function useStore(): StoreCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useStore must be used within <StoreProvider>');
  return c;
}

