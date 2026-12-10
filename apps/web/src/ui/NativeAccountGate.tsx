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
import { authenticateBiometric, readDevicePreferences } from '../device-capabilities.js';
import { hasRememberedDevice, unlockRememberedDevice } from '../offline-access.js';
import { BrandMark } from './BrandMark.js';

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
  const [biometricCandidate, setBiometricCandidate] = useState(false);
  const [checkingBiometric, setCheckingBiometric] = useState(() => Boolean(
    saved?.serverId && saved.accountId && readDevicePreferences().biometricLock,
  ));
  const [biometricUnlocked, setBiometricUnlocked] = useState(false);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricError, setBiometricError] = useState('');
  const [usePasswordFallback, setUsePasswordFallback] = useState(false);
  const biometricBusyRef = useRef(false);
  const autoPrompted = useRef(false);
  const [profile, setProfile] = useState(() => {
    const first = loadSyncConnections()[0];
    const binding = activeDesktopLedgerProfile()?.ledgerProfileBinding;
    const matches = !binding || first?.serverId === binding.serverId
      && first.accountId === binding.accountId && first.replicaId === binding.replicaId
      && first.ledgerId === binding.ledgerId && first.streamEpoch === binding.streamEpoch;
    return first && matches && hasAccountSession(runtimeCredential(first.id)) ? first : undefined;
  });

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
      setBiometricUnlocked(true);
    } catch (reason) {
      setBiometricError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      biometricBusyRef.current = false;
      setBiometricBusy(false);
    }
  }, [saved]);

  useEffect(() => {
    if (profile || !saved?.serverId || !saved.accountId || !readDevicePreferences().biometricLock) {
      setCheckingBiometric(false);
      return;
    }
    let active = true;
    void hasRememberedDevice(saved).then((ok) => {
      if (!active) return;
      setCheckingBiometric(false);
      if (!ok) return;
      setBiometricCandidate(true);
      if (!autoPrompted.current) {
        autoPrompted.current = true;
        queueMicrotask(() => void unlockWithBiometric());
      }
    }).catch(() => {
      if (active) setCheckingBiometric(false);
    });
    return () => { active = false; };
  }, [profile, saved, unlockWithBiometric]);

  useEffect(() => {
    if (!saved?.serverId || !saved.accountId) return;
    let active = true;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await requestJson(`${buildSyncBaseUrl(saved)}/api/health`, { cache: 'no-store', redirect: 'error' }, { signal: controller.signal, timeoutMs: 5000 });
        if (!response.ok) throw new HttpRequestError('http', '服务器不可用', response.status);
      } catch (error) { if (active) setOfflineAvailable(canOfferOfflineCache(error)); }
    })();
    return () => { active = false; controller.abort(); };
  }, [saved]);
  async function authenticated(connection: SyncConnection, session: SyncAuthSession) {
    const binding = activeDesktopLedgerProfile()?.ledgerProfileBinding;
    if (binding) {
      ({ connection, session } = await verifyNativeProfileSession(connection, session, binding));
    }
    const current = loadSyncConnections();
    const previous = current.find((row) => row.serverId === connection.serverId && row.accountId === connection.accountId);
    const next = { ...connection, id: previous?.id ?? connection.id, serverRef: previous?.serverRef ?? connection.serverRef };
    saveSyncConnections([next, ...current.filter((row) => row.id !== next.id)]);
    applySyncAuthSession(next.id, { password: '', inviteCode: '' }, session);
    setProfile(next);
  }
  if (biometricUnlocked) return <Ready onReady={onReady} />;
  if (offline && saved) return <OfflineAccountGate connection={saved}><Ready onReady={onReady} /></OfflineAccountGate>;
  if (!profile && saved && checkingBiometric && !usePasswordFallback) {
    return (
      <main className="zc-auth-page" style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 'max(24px, env(safe-area-inset-top)) 20px max(24px, env(safe-area-inset-bottom))', boxSizing: 'border-box', background: 'var(--bg)', color: 'var(--text-primary)' }}>
        <p role="status" className="zc-caption">正在准备生物识别解锁…</p>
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
  return profile ? <AccountLedgerGate connection={profile}><Ready onReady={onReady} /></AccountLedgerGate>
    : <>{offlineAvailable && saved && <div className="zc-protection" style={{ padding: 16 }}><p>主服务器暂时不可用。可离线打开本设备已有的账本；未开启离线免密或免密已到期时，需要输入账号密码。</p><button type="button" className="zc-btn" onClick={() => setOffline(true)}>离线打开 {saved.username} 的本机账本</button></div>}
      <FirstServerConnectionGate initialProfile={saved} onAuthenticated={authenticated} onReady={async () => {}} onCancel={onCancel} /></>;
}
