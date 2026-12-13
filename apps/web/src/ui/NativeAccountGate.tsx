import { useCallback, useEffect, useRef, useState } from 'react';
import {
  requestJson,
  HttpRequestError,
  type SyncAuthSession,
} from '@zichan/db/sync';
import { AccountLedgerGate } from './AccountLedgerGate.js';
import { FirstServerConnectionGate } from './FirstServerConnectionGate.js';
import { buildSyncBaseUrl, loadSyncConnections, saveSyncConnections, type SyncConnection } from '../sync-config.js';
import { applySyncAuthSession, hasAccountSession } from '../sync-auth.js';
import { runtimeCredential } from '../credential-vault.js';
import { OfflineAccountGate } from './OfflineAccountGate.js';
import { canOfferOfflineCache } from '../account-restore-error.js';
import { activeDesktopLedgerProfile, nativeBootstrapConnection,
  verifyNativeProfileSession } from '../desktop-ledger-profile.js';
import { accountLocalStorage } from '../account-storage.js';
import { ACCOUNT_EXIT_KEY } from '../browser-account-exit.js';
import { authenticateBiometric, markAppRecentlyUnlocked, readDevicePreferences } from '../device-capabilities.js';
import { hasRememberedDevice, unlockRememberedDevice } from '../offline-access.js';
import { BrandMark } from './BrandMark.js';

export const NATIVE_REQUIRE_LOGIN_KEY = 'zichan.native-account.v1.require-login';

export type NativeStartupRestoreMode = 'none' | 'auto' | 'biometric';

export function nativeStartupRestoreMode(options: {
  hasRuntimeSession: boolean;
  hasSavedAccount: boolean;
  biometricLock: boolean;
  explicitExit: boolean;
  requireLogin: boolean;
}): NativeStartupRestoreMode {
  if (options.hasRuntimeSession || !options.hasSavedAccount || options.explicitExit || options.requireLogin) {
    return 'none';
  }
  return options.biometricLock ? 'biometric' : 'auto';
}

function Ready({ onReady }: { onReady: () => Promise<void> }) {
  useEffect(() => { void onReady(); }, [onReady]);
  return <p role="status">正在打开本机账本…</p>;
}
export function NativeAccountGate({ onReady, onCancel }: { onReady: () => Promise<void>; onCancel: () => void }) {
  const [saved] = useState(() => {
    const stored = loadSyncConnections()[0];
    const binding = activeDesktopLedgerProfile()?.ledgerProfileBinding;
    if (stored && (!binding || stored.serverId === binding.serverId
      && stored.accountId === binding.accountId && stored.replicaId === binding.replicaId
      && stored.ledgerId === binding.ledgerId && stored.streamEpoch === binding.streamEpoch)) return stored;
    return nativeBootstrapConnection();
  });
  const [offlineAvailable, setOfflineAvailable] = useState(false);
  const [offline, setOffline] = useState(false);
  const [explicitExit] = useState(() => {
    try { return accountLocalStorage.getItem(ACCOUNT_EXIT_KEY); } catch { return null; }
  });
  const [requireLogin] = useState(() => {
    try { return Boolean(sessionStorage.getItem(NATIVE_REQUIRE_LOGIN_KEY)); } catch { return false; }
  });
  const [profile, setProfile] = useState(() => {
    const first = loadSyncConnections()[0];
    const binding = activeDesktopLedgerProfile()?.ledgerProfileBinding;
    const matches = !binding || first?.serverId === binding.serverId
      && first.accountId === binding.accountId && first.replicaId === binding.replicaId
      && first.ledgerId === binding.ledgerId && first.streamEpoch === binding.streamEpoch;
    return first && matches && hasAccountSession(runtimeCredential(first.id)) ? first : undefined;
  });
  const restoreMode = nativeStartupRestoreMode({
    hasRuntimeSession: Boolean(profile),
    hasSavedAccount: Boolean(saved?.serverId && saved.accountId),
    biometricLock: readDevicePreferences().biometricLock,
    explicitExit: Boolean(explicitExit),
    requireLogin,
  });
  const [biometricCandidate, setBiometricCandidate] = useState(false);
  const [checkingRestore, setCheckingRestore] = useState(() => restoreMode !== 'none');
  const [restored, setRestored] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricError, setBiometricError] = useState('');
  const [usePasswordFallback, setUsePasswordFallback] = useState(false);
  const biometricBusyRef = useRef(false);
  const autoPrompted = useRef(false);

  const unlockWithBiometric = useCallback(async () => {
    if (!saved || biometricBusyRef.current) return;
    biometricBusyRef.current = true;
    setBiometricBusy(true);
    setBiometricError('');
    try {
      await authenticateBiometric('使用指纹或人脸解锁有本账本');
      const ok = await unlockRememberedDevice(saved);
      if (!ok) {
        setBiometricError('本机快捷解锁已过期，请使用账号密码登录一次以续期。');
        setUsePasswordFallback(true);
        return;
      }
      setRestored(true);
    } catch (reason) {
      setBiometricError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      biometricBusyRef.current = false;
      setBiometricBusy(false);
    }
  }, [saved]);

  useEffect(() => {
    if (restoreMode === 'none' || !saved) {
      setCheckingRestore(false);
      return;
    }
    let active = true;
    void (async () => {
      try {
        if (restoreMode === 'auto') {
          const ok = await unlockRememberedDevice(saved);
          if (!active) return;
          if (ok) {
            markAppRecentlyUnlocked();
            setRestored(true);
            setCheckingRestore(false);
            return;
          }
          setCheckingRestore(false);
          return;
        }
        const ok = await hasRememberedDevice(saved);
        if (!active) return;
        setCheckingRestore(false);
        if (!ok) return;
        setBiometricCandidate(true);
        if (!autoPrompted.current) {
          autoPrompted.current = true;
          queueMicrotask(() => void unlockWithBiometric());
        }
      } catch {
        if (active) setCheckingRestore(false);
      }
    })();
    return () => { active = false; };
  }, [restoreMode, saved, unlockWithBiometric]);

  useEffect(() => {
    if (checkingRestore || restored || profile || !saved?.serverId || !saved.accountId) return;
    let active = true;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await requestJson(`${buildSyncBaseUrl(saved)}/api/health`, { cache: 'no-store', redirect: 'error' }, { signal: controller.signal, timeoutMs: 5000 });
        if (!response.ok) throw new HttpRequestError('http', '服务器不可用', response.status);
      } catch (error) { if (active) setOfflineAvailable(canOfferOfflineCache(error)); }
    })();
    return () => { active = false; controller.abort(); };
  }, [checkingRestore, restored, profile, saved]);
  async function authenticated(connection: SyncConnection, session: SyncAuthSession) {
    const binding = activeDesktopLedgerProfile()?.ledgerProfileBinding;
    if (binding) {
      ({ connection, session } = await verifyNativeProfileSession(connection, session, binding));
    }
    const current = loadSyncConnections();
    const previous = current.find((row) => row.serverId === connection.serverId && row.accountId === connection.accountId);
    const next = { ...connection, id: previous?.id ?? connection.id, serverRef: previous?.serverRef ?? connection.serverRef };
    saveSyncConnections([next, ...current.filter((row) => row.id !== next.id)]);
    try { accountLocalStorage.removeItem(ACCOUNT_EXIT_KEY); } catch { /* Ignore storage failures. */ }
    try { sessionStorage.removeItem(NATIVE_REQUIRE_LOGIN_KEY); } catch { /* Ignore storage failures. */ }
    applySyncAuthSession(next.id, { password: '', inviteCode: '' }, session);
    setProfile(next);
  }
  if (restored) return <Ready onReady={onReady} />;
  if (offline && saved) return <OfflineAccountGate connection={saved}><Ready onReady={onReady} /></OfflineAccountGate>;
  if (!profile && saved && checkingRestore && !usePasswordFallback) {
    return (
      <main className="zc-auth-page" style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 'max(24px, env(safe-area-inset-top)) 20px max(24px, env(safe-area-inset-bottom))', boxSizing: 'border-box', background: 'var(--bg)', color: 'var(--text-primary)' }}>
        <p role="status" className="zc-caption">{restoreMode === 'biometric' ? '正在准备生物识别解锁…' : '正在恢复登录状态…'}</p>
      </main>
    );
  }
  if (!profile && saved && biometricCandidate && !usePasswordFallback) {
    return (
      <main className="zc-auth-page" style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 'max(24px, env(safe-area-inset-top)) 20px max(24px, env(safe-area-inset-bottom))', boxSizing: 'border-box', background: 'var(--bg)', color: 'var(--text-primary)' }}>
        <section className="zc-card" style={{ width: 'min(400px, 100%)', textAlign: 'center' }}>
          <div className="zc-auth-brand" style={{ justifyContent: 'center' }}><BrandMark /><span>有本</span></div>
          <h1 style={{ margin: '14px 0 6px', fontSize: 'var(--fs-heading)' }}>解锁本机账本</h1>
          <p className="zc-caption" style={{ margin: '0 0 18px' }}>当前账号：{saved.username} · 刷指纹或人脸即可直接进入，无需输入密码。</p>
          {biometricError && <div role="alert" style={{ marginBottom: 14, color: 'var(--negative)', fontSize: 'var(--fs-caption)', overflowWrap: 'anywhere' }}>{biometricError}</div>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <button type="button" className="zc-btn zc-btn--primary" disabled={biometricBusy} onClick={() => void unlockWithBiometric()}>
              {biometricBusy ? '正在等待生物识别…' : '使用指纹 / 人脸解锁'}
            </button>
            <button type="button" className="zc-btn" disabled={biometricBusy} onClick={() => setUsePasswordFallback(true)}>
              改用账号密码登录
            </button>
          </div>
        </section>
      </main>
    );
  }
  const exitNotice = explicitExit
    ? (explicitExit === 'confirmed'
      ? '已退出账号，服务器会话已撤销。重新登录可继续同步，本机数据仍保留。'
      : '已退出账号，服务器会话撤销尚未确认，请联网后登录。')
    : '';
  return profile ? <AccountLedgerGate connection={profile}><Ready onReady={onReady} /></AccountLedgerGate>
    : <>{exitNotice && <div role="status" className="zc-protection" style={{ padding: 16 }}>{exitNotice}</div>}
      {offlineAvailable && saved && <div className="zc-protection" style={{ padding: 16 }}><p>主服务器暂时不可用。可离线打开本设备已有的账本；未开启离线免密或免密已到期时，需要输入账号密码。</p><button type="button" className="zc-btn" onClick={() => setOffline(true)}>离线打开 {saved.username} 的本机账本</button></div>}
      <FirstServerConnectionGate initialProfile={saved} onAuthenticated={authenticated} onReady={async () => {}} onCancel={onCancel} /></>;
}
