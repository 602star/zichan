import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  authenticateBiometric,
  biometricStatus,
  readDevicePreferences,
  recentlyAuthenticatedBiometric,
  type BiometricStatus,
} from '../device-capabilities.js';

export function shouldRelockApp(
  enabled: boolean,
  hiddenAt: number | null,
  visibleAt: number,
  thresholdMs: number | null = 1_000,
): boolean {
  if (!enabled || hiddenAt === null || thresholdMs === null) return false;
  const elapsed = visibleAt - hiddenAt;
  return thresholdMs === 0 ? elapsed >= 0 : elapsed > thresholdMs;
}

export type AppLockResumeAction = 'none' | 'restore' | 'authenticate';

export function appLockResumeAction(
  enabled: boolean,
  hiddenAt: number | null,
  visibleAt: number,
  wasLockedBeforeHidden: boolean,
  authenticationBusy: boolean,
  thresholdMs: number | null = 1_000,
): AppLockResumeAction {
  if (!enabled || hiddenAt === null) return 'none';
  if (shouldRelockApp(enabled, hiddenAt, visibleAt, thresholdMs)) return 'authenticate';
  return !wasLockedBeforeHidden && !authenticationBusy ? 'restore' : 'none';
}

export interface BackgroundVisibilitySnapshot {
  hiddenAt: number | null;
  wasLockedBeforeHidden: boolean;
}

/**
 * Record the first hidden transition only. Mobile WebViews can fire duplicate
 * `hidden` events (e.g. app switcher + background pause); overwriting the
 * snapshot after the privacy curtain already locked the view would turn
 * `wasLockedBeforeHidden` into `true` and trap short resumes on the lock screen.
 */
export function recordBackgroundHide(
  current: BackgroundVisibilitySnapshot,
  isLocked: boolean,
  now: number,
): BackgroundVisibilitySnapshot {
  if (current.hiddenAt !== null) return current;
  return { hiddenAt: now, wasLockedBeforeHidden: isLocked };
}

export async function authenticateAppLock(
  checkStatus: () => Promise<BiometricStatus> = biometricStatus,
  authenticate: () => Promise<void> = () => authenticateBiometric(),
): Promise<void> {
  try {
    // Invoke native authentication directly without a preflight status IPC so
    // the system biometric sheet appears immediately on resume.
    await authenticate();
  } catch (error) {
    const status = await checkStatus().catch((): BiometricStatus => ({ isAvailable: true, biometryType: 0 }));
    if (!status.isAvailable) throw new Error(status.error || '设备验证暂不可用，请稍后重试');
    throw error;
  }
}

function scheduleAfterPaint(task: () => void): () => void {
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    const handle = window.requestAnimationFrame(() => task());
    return () => window.cancelAnimationFrame(handle);
  }
  let cancelled = false;
  queueMicrotask(() => { if (!cancelled) task(); });
  return () => { cancelled = true; };
}

export function AppSecurityGate() {
  const titleId = useId();
  const [enabled, setEnabled] = useState(() => readDevicePreferences().biometricLock);
  const [relockMs, setRelockMs] = useState<number | null>(() => readDevicePreferences().biometricRelockMs);
  const [locked, setLocked] = useState(() => readDevicePreferences().biometricLock && !recentlyAuthenticatedBiometric());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const backgroundSnapshot = useRef<BackgroundVisibilitySnapshot>({ hiddenAt: null, wasLockedBeforeHidden: locked });
  const lockedRef = useRef(locked);
  const enabledRef = useRef(enabled);
  const busyRef = useRef(false);
  const errorRef = useRef('');
  const requestId = useRef(0);
  const cancelScheduledUnlock = useRef<(() => void) | null>(null);

  const setLockState = useCallback((next: boolean) => {
    lockedRef.current = next;
    setLocked(next);
  }, []);

  const setErrorState = useCallback((next: string) => {
    errorRef.current = next;
    setError(next);
  }, []);

  const unlock = useCallback(async () => {
    if (busyRef.current || !enabled) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    const id = ++requestId.current;
    busyRef.current = true;
    setBusy(true);
    setErrorState('');
    try {
      await authenticateAppLock();
      if (id === requestId.current) setLockState(false);
    } catch (reason) {
      if (id === requestId.current) setErrorState(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busyRef.current = false;
      if (id === requestId.current) setBusy(false);
    }
  }, [enabled, setErrorState, setLockState]);

  const scheduleUnlock = useCallback(() => {
    cancelScheduledUnlock.current?.();
    cancelScheduledUnlock.current = scheduleAfterPaint(() => {
      cancelScheduledUnlock.current = null;
      void unlock();
    });
  }, [unlock]);

  useEffect(() => {
    const onPreferences = () => {
      const prefs = readDevicePreferences();
      const wasEnabled = enabledRef.current;
      enabledRef.current = prefs.biometricLock;
      setEnabled(prefs.biometricLock);
      setRelockMs(prefs.biometricRelockMs);
      if (!prefs.biometricLock) {
        setLockState(false);
      } else if (!wasEnabled && !recentlyAuthenticatedBiometric()) {
        setLockState(true);
      }
    };
    const onResume = () => {
      if (document.visibilityState !== 'visible') return;
      const snapshot = backgroundSnapshot.current;
      if (snapshot.hiddenAt !== null) {
        const action = appLockResumeAction(
          enabled,
          snapshot.hiddenAt,
          Date.now(),
          snapshot.wasLockedBeforeHidden,
          busyRef.current,
          relockMs,
        );
        backgroundSnapshot.current = { hiddenAt: null, wasLockedBeforeHidden: false };
        if (action === 'restore') {
          setErrorState('');
          setLockState(false);
          return;
        }
        if (action === 'authenticate') {
          setLockState(true);
          scheduleUnlock();
          return;
        }
      }
      // If the app returned to the foreground while already locked (and not
      // waiting on an active prompt or a user-dismissed error), prompt promptly.
      if (enabled && lockedRef.current && !busyRef.current && !errorRef.current) {
        scheduleUnlock();
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        cancelScheduledUnlock.current?.();
        cancelScheduledUnlock.current = null;
        if (relockMs === null) return;
        backgroundSnapshot.current = recordBackgroundHide(backgroundSnapshot.current, lockedRef.current, Date.now());
        if (enabled) setLockState(true);
        return;
      }
      onResume();
    };
    window.addEventListener('zichan:device-preferences-changed', onPreferences);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onResume);
    window.addEventListener('focus', onResume);
    if (enabled && lockedRef.current && document.visibilityState === 'visible') scheduleUnlock();
    return () => {
      requestId.current += 1;
      cancelScheduledUnlock.current?.();
      cancelScheduledUnlock.current = null;
      window.removeEventListener('zichan:device-preferences-changed', onPreferences);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onResume);
      window.removeEventListener('focus', onResume);
    };
  }, [enabled, relockMs, scheduleUnlock, setErrorState, setLockState]);

  if (!enabled || !locked) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10000,
        display: 'grid',
        placeItems: 'center',
        padding: 'max(24px, env(safe-area-inset-top)) 24px max(24px, env(safe-area-inset-bottom))',
        boxSizing: 'border-box',
        background: 'var(--bg)',
        color: 'var(--text-primary)',
      }}
    >
      <div style={{ width: 'min(380px, 100%)', textAlign: 'center' }}>
        <div id={titleId} style={{ fontSize: 'var(--fs-heading)', fontWeight: 'var(--fw-bold)' }}>有本</div>
        <div style={{ marginTop: 10, color: 'var(--fg-muted)', fontSize: 'var(--fs-body)' }}>
          {busy ? '正在等待设备验证…' : '应用已锁定'}
        </div>
        {error && <div role="alert" style={{ marginTop: 12, color: 'var(--negative)', fontSize: 'var(--fs-caption)', overflowWrap: 'anywhere' }}>{error}</div>}
        <button type="button" className="zc-btn zc-btn--primary" onClick={() => void unlock()} disabled={busy} style={{ marginTop: 18 }}>
          {busy ? '验证中…' : '使用生物识别或设备密码解锁'}
        </button>
      </div>
    </div>
  );
}
