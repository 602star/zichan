import { useEffect, useState, type ReactNode } from 'react';
import {
  authenticateBiometric,
  BIOMETRIC_RELOCK_OPTIONS,
  biometricStatus,
  currentDevicePosition,
  isMobileTauriRuntime,
  readDevicePreferences,
  requestNotificationPermission,
  sendDeviceNotification,
  writeDevicePreferences,
  type BiometricStatus,
  type DevicePreferences,
} from '../device-capabilities.js';
import { accountProtection } from '../account-protection.js';
import { forgetLocalDevicePassphrase, rememberDevice, rememberLocalDevicePassphrase } from '../offline-access.js';
import { isTauriRuntime } from '../tauri.js';
import {
  credentialVaultState,
  lockCredentialVault,
  refreshCredentialVaultState,
  VAULT_STATE_CHANGED_EVENT,
  type CredentialVaultState,
} from '../credential-vault.js';


function statusText(status: BiometricStatus | null): string {
  if (!status) return '检测中…';
  if (!status.isAvailable) return status.error || '当前设备不可用';
  if (status.biometryType === 2) return 'Face ID / 人脸可用';
  if (status.biometryType === 1) return '指纹 / Touch ID 可用';
  if (status.biometryType === 3) return '虹膜识别可用';
  return '设备验证可用';
}

export function DeviceSecurityPanel() {
  const [preferences, setPreferences] = useState<DevicePreferences>(readDevicePreferences);
  const [biometry, setBiometry] = useState<BiometricStatus | null>(null);
  const [vault, setVault] = useState<CredentialVaultState>(credentialVaultState);
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermission | 'unsupported'>(() => (!isMobileTauriRuntime() && 'Notification' in window) ? Notification.permission : 'unsupported');
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    void biometricStatus().then(setBiometry);
    void refreshCredentialVaultState().then(setVault).catch((error) => setNotice(error instanceof Error ? error.message : String(error)));
    const onPreferences = () => setPreferences(readDevicePreferences());
    const onVault = () => setVault(credentialVaultState());
    window.addEventListener('zichan:device-preferences-changed', onPreferences);
    window.addEventListener(VAULT_STATE_CHANGED_EVENT, onVault);
    return () => {
      window.removeEventListener('zichan:device-preferences-changed', onPreferences);
      window.removeEventListener(VAULT_STATE_CHANGED_EVENT, onVault);
    };
  }, []);

  async function toggleBiometric(enabled: boolean) {
    if (!enabled) {
      setPreferences(writeDevicePreferences({ biometricLock: false }));
      void forgetLocalDevicePassphrase().catch(() => undefined);
      setNotice('指纹 / 人脸解锁已关闭。');
      return;
    }
    setBusy('biometric');
    setNotice('');
    try {
      const status = await biometricStatus();
      setBiometry(status);
      if (!status.isAvailable) throw new Error(status.error || '当前设备未配置可用的生物识别或设备密码');
      await authenticateBiometric('确认启用指纹 / 人脸解锁账本');
      let quickUnlockReady = false;
      if (accountProtection()) {
        await rememberDevice();
        quickUnlockReady = true;
      } else {
        quickUnlockReady = await rememberLocalDevicePassphrase();
      }
      setPreferences(writeDevicePreferences({ biometricLock: true }));
      setNotice(quickUnlockReady
        ? '指纹 / 人脸解锁已开启；下次打开账本或从后台恢复时可直接刷指纹 / 人脸进入，无需重复输入密码。'
        : '指纹 / 人脸解锁已开启；下次输入一次账本密码后，后续打开账本即可直接刷指纹 / 人脸进入。');
    } catch (error) {
      setNotice(`未开启指纹 / 人脸解锁：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy('');
    }
  }

  async function toggleNotifications(enabled: boolean) {
    if (!enabled) {
      setPreferences(writeDevicePreferences({ syncNotifications: false }));
      setNotice('同步通知已关闭。');
      return;
    }
    setBusy('notification');
    try {
      const permission = await requestNotificationPermission();
      setNotificationPermission(permission);
      setPreferences(writeDevicePreferences({ syncNotifications: permission === 'granted' }));
      setNotice(permission === 'granted' ? '同步失败或冲突时会发送系统通知。' : '系统未授予通知权限。');
    } catch (error) {
      setNotice(`通知权限申请失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy('');
    }
  }

  async function testNotification() {
    setBusy('notification-test');
    const sent = await sendDeviceNotification('有本', '通知功能工作正常。');
    setNotificationPermission('Notification' in window ? Notification.permission : 'unsupported');
    setNotice(sent ? '测试通知已发送。' : '通知不可用或未授权。');
    setBusy('');
  }

  async function testLocation() {
    setBusy('location');
    try {
      const position = await currentDevicePosition();
      setNotice(`定位成功：${position.latitude.toFixed(6)}, ${position.longitude.toFixed(6)} · 精度约 ${Math.round(position.accuracy)} 米`);
    } catch (error) {
      setNotice(`定位失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy('');
    }
  }

  async function lockVault() {
    setBusy('vault');
    try {
      await lockCredentialVault();
      setVault(credentialVaultState());
      setNotice('同步凭据已从内存清除；当前账本会在应用关闭时释放数据库密钥。');
    } catch (error) {
      setNotice(`锁定 Stronghold 失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="zc-card">
      <div className="zc-responsive-header" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, marginBottom: 12 }}>
        <div>
          <div style={{ fontSize: 'var(--fs-title)', fontWeight: 'var(--fw-bold)' }}>设备安全与权限</div>
          <div style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-tertiary)', marginTop: 4 }}>
            {vault.kind === 'native-stronghold'
              ? `${vault.platform} 原生端 · Stronghold 保护数据库密钥、附件密钥和同步凭据`
              : 'Web 浏览器 · 数据库与附件加密保存，账号解锁与离线授权分开管理'}
          </div>
        </div>
        {vault.kind === 'native-stronghold' && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {vault.unlocked && <button type="button" onClick={() => void lockVault()} disabled={!!busy} className="zc-btn">{busy === 'vault' ? '锁定中…' : '锁定 Stronghold'}</button>}
          </div>
        )}
      </div>
      <div className="zc-settings-health-grid">
        {isTauriRuntime() && (
          <DeviceControl
            label="指纹 / 人脸解锁"
            value={statusText(biometry)}
            checked={preferences.biometricLock}
            disabled={!biometry?.isAvailable || busy === 'biometric'}
            onChange={(checked) => void toggleBiometric(checked)}
          >
            <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginTop: 10, fontSize: 'var(--fs-meta)', color: 'var(--text-secondary)' }}>
              <span>切后台超时重验</span>
              <select
                className="zc-input"
                aria-label="切后台超时重验"
                style={{ width: 'auto', minWidth: 152, fontSize: 'var(--fs-meta)' }}
                value={preferences.biometricRelockMs === null ? 'never' : String(preferences.biometricRelockMs)}
                disabled={!preferences.biometricLock || busy === 'biometric'}
                onChange={(event) => {
                  const raw = event.target.value;
                  const biometricRelockMs = raw === 'never' ? null : Number(raw);
                  setPreferences(writeDevicePreferences({ biometricRelockMs }));
                  setNotice(biometricRelockMs === null
                    ? '已设为切后台不重新验证，仅冷启动时验证指纹 / 人脸。'
                    : `已设为切后台超过 ${BIOMETRIC_RELOCK_OPTIONS.find((item) => item.value === biometricRelockMs)?.label ?? `${Math.round(biometricRelockMs / 1000)} 秒`} 后重新验证。`);
                }}
              >
                {BIOMETRIC_RELOCK_OPTIONS.map((option) => (
                  <option key={option.value === null ? 'never' : option.value} value={option.value === null ? 'never' : String(option.value)}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </DeviceControl>
        )}
        <DeviceControl
          label="同步通知"
          value={notificationPermission === 'unsupported' ? '当前环境不支持' : `权限：${notificationPermission}`}
          checked={preferences.syncNotifications}
          disabled={notificationPermission === 'unsupported' || busy === 'notification'}
          onChange={(checked) => void toggleNotifications(checked)}
        />
        <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', padding: 11, background: 'var(--surface-2)' }}>
          <div style={{ fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)' }}>设备能力测试</div>
          <div style={{ display: 'flex', gap: 7, marginTop: 9, flexWrap: 'wrap' }}>
            <button type="button" onClick={() => void testLocation()} disabled={!!busy} className="zc-btn">{busy === 'location' ? '定位中…' : '测试定位'}</button>
            <button type="button" onClick={() => void testNotification()} disabled={!!busy || notificationPermission === 'unsupported'} className="zc-btn">测试通知</button>
          </div>
        </div>
      </div>
      {notice && <div style={{ marginTop: 10, color: /失败|未开启|不可用|未授权/.test(notice) ? 'var(--negative)' : 'var(--positive)', fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)', overflowWrap: 'anywhere' }}>{notice}</div>}
    </div>
  );
}

function DeviceControl(props: { label: string; value: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void; children?: ReactNode }) {
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', padding: 11, background: 'var(--surface-2)' }}>
      <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)' }}>
        {props.label}
        <input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(event) => props.onChange(event.target.checked)} />
      </label>
      <div style={{ marginTop: 8, color: 'var(--text-tertiary)', fontSize: 'var(--fs-meta)', lineHeight: 1.45, overflowWrap: 'anywhere' }}>{props.value}</div>
      {props.children}
    </div>
  );
}
