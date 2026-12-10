import { useCallback, useEffect, useRef, useState } from 'react';
import type { SqlLedgerStore } from '@zichan/db';
import { accountLocalStorage } from '../../account-storage.js';
import { browserPersistenceStatus } from '../../browser-storage-policy.js';
import { authenticateBiometric, readDevicePreferences } from '../../device-capabilities.js';
import type { DeviceStorageState } from '../../device-storage-key.js';
import { ledgerKeyState, unlockLedgerKey } from '../../ledger-key-vault.js';
import {
  hasRememberedLocalDevice,
  unlockRememberedLocalDevice,
} from '../../offline-access.js';
import { isTauriRuntime } from '../../tauri.js';
import { BrandMark } from '../../ui/BrandMark.js';
import { ConfirmDialog } from '../../ui/ConfirmDialog.js';
import { BrowserStorageConsent } from '../../ui/FirstUseModeGate.js';
import { downloadBackup } from '../backups.js';
import { CLOUD_DEVICE_ID_KEY } from '../cloud.js';
import { exportPortableLedger } from '../portable-backup.js';

export function Splash({ label }: { label: string }) {
  return (
    <div className="zc-store-splash">
      {label}
    </div>
  );
}

export function DeviceStorageGate(props: {
  state: DeviceStorageState;
  busy: boolean;
  error: string;
  onUnlock: (password: string) => Promise<void>;
  onFastUnlock: (password: string) => Promise<void>;
  onReset: () => Promise<void>;
}) {
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const [biometricCandidate, setBiometricCandidate] = useState(false);
  const creating = !props.state.initialized;
  const [checkingBiometric, setCheckingBiometric] = useState(() => Boolean(
    isTauriRuntime() && !creating && readDevicePreferences().biometricLock,
  ));
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [biometricError, setBiometricError] = useState('');
  const [usePasswordFallback, setUsePasswordFallback] = useState(false);
  const biometricBusyRef = useRef(false);
  const autoPrompted = useRef(false);
  const canSubmit = password.length >= 8 && (!creating || password === confirmation);

  const { busy, onFastUnlock, onUnlock } = props;
  const unlockWithBiometric = useCallback(async () => {
    if (biometricBusyRef.current || busy) return;
    biometricBusyRef.current = true;
    setBiometricBusy(true);
    setBiometricError('');
    try {
      await authenticateBiometric('使用指纹或人脸解锁有本账本');
      const remembered = await unlockRememberedLocalDevice();
      if (!remembered) {
        setBiometricError('本机快捷解锁已过期，请使用账本密码解锁一次以续期。');
        setUsePasswordFallback(true);
        return;
      }
      if (remembered.kind === 'fast') await onFastUnlock(remembered.passphrase);
      else await onUnlock(remembered.passphrase);
    } catch (reason) {
      setBiometricError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      biometricBusyRef.current = false;
      setBiometricBusy(false);
    }
  }, [busy, onFastUnlock, onUnlock]);

  useEffect(() => {
    if (!isTauriRuntime() || creating || !readDevicePreferences().biometricLock) {
      setCheckingBiometric(false);
      return;
    }
    let active = true;
    void hasRememberedLocalDevice().then((ok) => {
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
  }, [creating, unlockWithBiometric]);

  if (!creating && checkingBiometric && !usePasswordFallback) {
    return <Splash label="正在准备生物识别解锁…" />;
  }
  if (!creating && biometricCandidate && !usePasswordFallback) {
    return (
      <main className="zc-auth-page zc-store-bio-page">
        <section className="zc-card zc-store-bio-card">
          <div className="zc-auth-brand zc-store-bio-brand"><BrandMark /><span>有本</span></div>
          <h1 className="zc-store-bio-title">解锁本机账本</h1>
          <p className="zc-caption zc-store-bio-desc">刷指纹或人脸即可直接进入，无需输入账本密码。</p>
          {(biometricError || props.error) && <div role="alert" className="zc-store-bio-error">{biometricError || props.error}</div>}
          <div className="zc-store-bio-actions">
            <button type="button" className="zc-btn zc-btn--primary" disabled={biometricBusy || props.busy} onClick={() => void unlockWithBiometric()}>
              {biometricBusy || props.busy ? '正在等待生物识别…' : '使用指纹 / 人脸解锁'}
            </button>
            <button type="button" className="zc-btn" disabled={biometricBusy || props.busy} onClick={() => setUsePasswordFallback(true)}>
              改用账本密码解锁
            </button>
          </div>
        </section>
      </main>
    );
  }
  return (
    <main className="zc-auth-page zc-auth-page--centered zc-store-unlock-page">
      <form
        className="zc-auth-unlock-card"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit) void props.onUnlock(password);
        }}
      >
        <div className="zc-auth-brand zc-store-unlock-brand"><BrandMark /><span>有本</span></div>
        <div className="zc-store-unlock-title">{creating ? '保护本机账本' : '解锁本机账本'}</div>
        <div className="zc-store-unlock-msg">{props.state.message}</div>
        <label className="zc-store-unlock-label">
          账本密码
          <input
            autoFocus
            autoComplete={creating ? 'new-password' : 'current-password'}
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className="zc-store-unlock-input"
          />
        </label>
        {creating && (
          <label className="zc-store-unlock-label zc-store-unlock-label--confirm">
            再输入一次
            <input
              autoComplete="new-password"
              type="password"
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              className="zc-store-unlock-input"
            />
          </label>
        )}
        <div className="zc-store-unlock-err">
          {props.error || (password && password.length < 8 ? '密码至少需要 8 个字符' : creating && confirmation && password !== confirmation ? '两次输入不一致' : '')}
        </div>
        <button
          type="submit"
          disabled={!canSubmit || props.busy}
          className="zc-store-unlock-submit"
        >
          {props.busy ? '正在解锁…' : creating ? '创建并打开' : '解锁'}
        </button>
        <div className="zc-store-unlock-hint">
          新账本使用同一个“账本密码”保护加密备份与端到端同步密钥；密码不会写入磁盘。
          配置同步时会再次要求输入这个密码，名称相同，不是另一个密码。
        </div>
        {props.state.initialized && (
          <button
            type="button"
            disabled={props.busy}
            onClick={() => setConfirmReset(true)}
            className="zc-store-unlock-reset"
          >
            忘记密码并重置本机开发数据
          </button>
        )}
        {confirmReset && (
          <ConfirmDialog
            title="重置本机开发数据？"
            confirmLabel="确认重置"
            tone="danger"
            onCancel={() => setConfirmReset(false)}
            onConfirm={async () => { setConfirmReset(false); await props.onReset(); }}
          >
            <p className="zc-store-dialog-copy">将删除本机开发账本、附件、表单草稿和浏览器内备份。此操作不可撤销；只有浏览器外的 .zcbak 或服务器副本可用于恢复。</p>
          </ConfirmDialog>
        )}
      </form>
    </main>
  );
}

export function BrowserStorageRecoveryGate(props: {
  store: SqlLedgerStore;
  reason: string;
  onPersistenceRestored: () => void;
  onUseServer: () => void;
  onContinueLocal: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<'persist' | 'export' | null>(null);
  const [message, setMessage] = useState('');

  async function retryPersistence() {
    setBusy('persist');
    setMessage('');
    try {
      const result = await browserPersistenceStatus(true);
      if (!result.persisted) throw new Error(result.reason || '浏览器仍未授予持久存储权限');
      props.onPersistenceRestored();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  }

  async function exportRecoveryBackup() {
    setBusy('export');
    setMessage('');
    try {
      const backup = await exportPortableLedger(props.store);
      const result = await downloadBackup({ backup, createdAt: new Date().toISOString(), label: '浏览器本地恢复备份' });
      setMessage(result === 'cancelled' ? '已取消导出。' : '加密 .zcbak 已导出，请确认文件已保存到浏览器外。');
    } catch (error) {
      setMessage(`导出失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="zc-store-recovery-page">
      <section className="zc-store-recovery-card">
        <div className="zc-store-recovery-eyebrow">只读恢复模式</div>
        <h1 className="zc-store-recovery-title">浏览器不再保证本地数据持久保存</h1>
        <p className="zc-store-recovery-copy">{props.reason}</p>
        <p className="zc-store-recovery-copy">账本没有被删除。恢复持久授权前不会运行定期任务、自动备份或普通写入；你可以先导出加密备份，或者改为连接同步服务器。</p>
        <div className="zc-store-actions-row">
          <button type="button" disabled={busy !== null} onClick={() => void retryPersistence()} className="zc-store-btn-primary">重新申请持久授权</button>
          <button type="button" disabled={busy !== null} onClick={() => void exportRecoveryBackup()} className="zc-store-btn-outline">导出加密 .zcbak</button>
          <button type="button" disabled={busy !== null} onClick={props.onUseServer} className="zc-store-btn-ghost">改为连接服务器</button>
        </div>
        <BrowserStorageConsent busy={busy !== null} onContinue={async () => {
          setBusy('persist');
          try { await props.onContinueLocal(); } catch (error) { setMessage(String(error)); } finally { setBusy(null); }
        }} />
        {message && <div role="status" className={`zc-store-recovery-msg${message.includes('失败') ? ' is-error' : ''}`}>{message}</div>}
      </section>
    </main>
  );
}

export function recoveryDeviceId(): string {
  try {
    return accountLocalStorage?.getItem(CLOUD_DEVICE_ID_KEY) || 'browser-read-only-recovery';
  } catch {
    return 'browser-read-only-recovery';
  }
}

export async function unlockExistingLedgerKeyForRecovery(
  store: Pick<SqlLedgerStore, 'getLedgerId'>,
  passphrase: string,
): Promise<void> {
  const ledgerId = await store.getLedgerId();
  const state = ledgerKeyState();
  if (!state.initialized) throw new Error('只读恢复模式没有可用的账本备份密钥，请先恢复持久授权');
  if (state.ledgerId !== ledgerId) throw new Error('本机账本密钥与当前恢复账本不匹配');
  if (!state.unlocked) await unlockLedgerKey(passphrase);
}

