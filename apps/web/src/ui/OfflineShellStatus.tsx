import { useEffect, useRef, useState } from 'react';
import { onHttpResponse } from '@zichan/db/sync';
import { isTauriRuntime } from '../tauri.js';
import { observeServerVersionHeader, onOutdatedWebShell } from '../version-check.js';

type Notice = 'none' | 'installing' | 'waiting' | 'activating' | 'activated' | 'error';

const UPDATE_CHECK_THROTTLE_MS = 10 * 60_000;

export function OfflineShellStatus() {
  const [notice, setNotice] = useState<Notice>('none');
  const [remoteVersion, setRemoteVersion] = useState<string | null>(null);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const updateRequested = useRef(false);
  const lastUpdateCheckAtRef = useRef(0);

  useEffect(() => {
    if (!import.meta.env.PROD || isTauriRuntime() || !('serviceWorker' in navigator)) return;
    let active = true;
    let registering = false;
    let pendingForceUpdate = false;
    let detectedOutdated = false;
    let wasControlled = Boolean(navigator.serviceWorker.controller);
    const version = document.querySelector<HTMLMetaElement>('meta[name="zichan-shell-version"]')?.content;
    const reportVersion = () => navigator.serviceWorker.controller?.postMessage({ type: 'ZICHAN_PRUNE_CACHES' });
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'ZICHAN_SHELL_VERSION_REQUEST') event.ports[0]?.postMessage(version ?? null);
    };
    const onControllerChange = () => {
      if (!active) return;
      reportVersion();
      if (wasControlled || updateRequested.current) {
        setNotice('activated');
        if (updateRequested.current) {
          updateRequested.current = false;
          window.location.reload();
        }
      }
      wasControlled = true;
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
    // Defer Service Worker registration until the initial page load settles so
    // background precaching never competes with first-paint JS/CSS or /api/health.
    const base = new URL('./', window.location.href);
    let idleTimer: number | undefined;
    let idleHandle: number | undefined;
    const clearScheduledRegister = () => {
      if (idleTimer !== undefined) { window.clearTimeout(idleTimer); idleTimer = undefined; }
      if (idleHandle !== undefined && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(idleHandle);
        idleHandle = undefined;
      }
    };
    const registerWorker = () => {
      if (!active || registering || registrationRef.current) return;
      registering = true;
      clearScheduledRegister();
      lastUpdateCheckAtRef.current = Date.now();
      void navigator.serviceWorker.register(new URL('sw.js', base), { scope: base.pathname, updateViaCache: 'none' }).then((registration) => {
        registering = false;
        if (!active) return;
        if (!registration) return;
        registrationRef.current = registration;
        const update = () => {
          if (!active) return;
          if (registration.waiting) {
            setNotice('waiting');
          } else if (registration.installing) {
            setNotice((previous) => (previous === 'activating' || previous === 'activated' ? previous : 'installing'));
          } else {
            setNotice((previous) => (
              previous === 'waiting' || (previous === 'installing' && !detectedOutdated)
                ? 'none'
                : previous
            ));
          }
        };
        update();
        registration.addEventListener('updatefound', () => {
          update();
          registration.installing?.addEventListener('statechange', update);
        });
        if (pendingForceUpdate) {
          pendingForceUpdate = false;
          lastUpdateCheckAtRef.current = Date.now();
          void registration.update().catch(() => undefined);
        }
        reportVersion();
      }).catch(() => {
        registering = false;
        // Private/incognito browsing modes commonly reject Service Worker registration
        // even while online. Only surface an offline-shell warning when actually offline.
        if (active && navigator.onLine === false) setNotice('error');
      });
    };
    const triggerUpdateCheck = (force = false) => {
      if (!active) return;
      const registration = registrationRef.current;
      if (!registration) {
        if (force) {
          pendingForceUpdate = true;
          registerWorker();
        }
        return;
      }
      const now = Date.now();
      if (!force && now - lastUpdateCheckAtRef.current < UPDATE_CHECK_THROTTLE_MS) return;
      lastUpdateCheckAtRef.current = now;
      void registration.update().catch(() => undefined);
    };
    const unsubscribeHttpResponse = onHttpResponse(({ url, headers }) => {
      observeServerVersionHeader(url, headers);
    });
    const unsubscribeOutdated = onOutdatedWebShell((serverVersion) => {
      if (!active) return;
      detectedOutdated = true;
      setRemoteVersion(serverVersion);
      setNotice((previous) => (previous === 'none' ? 'installing' : previous));
      triggerUpdateCheck(true);
    });
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') triggerUpdateCheck(false);
    };
    const onOnline = () => triggerUpdateCheck(false);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('online', onOnline);
    const scheduleRegister = () => {
      if (!active || registering || registrationRef.current) return;
      if (typeof window.requestIdleCallback === 'function') {
        idleHandle = window.requestIdleCallback(() => registerWorker(), { timeout: 2500 });
      } else {
        idleTimer = window.setTimeout(registerWorker, 1200);
      }
    };
    const onLoad = () => scheduleRegister();
    if (document.readyState === 'complete') scheduleRegister();
    else window.addEventListener('load', onLoad, { once: true });
    return () => {
      active = false;
      registrationRef.current = null;
      unsubscribeHttpResponse();
      unsubscribeOutdated();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('load', onLoad);
      clearScheduledRegister();
      navigator.serviceWorker.removeEventListener('message', onMessage);
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
    };
  }, []);

  const applyUpdate = () => {
    if (notice === 'activated') {
      window.location.reload();
      return;
    }
    const waiting = registrationRef.current?.waiting;
    if (!waiting) return;
    updateRequested.current = true;
    setNotice('activating');
    waiting.postMessage({ type: 'ZICHAN_SKIP_WAITING' });
  };

  if (notice === 'none') return null;
  const versionLabel = remoteVersion ? ` v${remoteVersion}` : '';
  const message = notice === 'installing' ? `发现新版本${versionLabel}，正在后台准备更新…`
    : notice === 'waiting' ? (remoteVersion
      ? `新版本 v${remoteVersion} 已就绪。保存当前操作后，可更新此页；其他页面可稍后各自刷新。`
      : '应用更新已准备好。保存当前操作后，可更新此页；其他页面可稍后各自刷新。')
      : notice === 'activating' ? '正在切换到新版…'
        : notice === 'activated' ? '新版已启用。保存当前操作后，刷新此页即可使用。'
          : '离线启动资源尚未准备好，请联网后重新打开此页。';
  return (
    <div role="status" style={{ padding: '10px 16px', background: 'var(--surface-2)', color: 'var(--text-primary)', fontSize: 'var(--fs-body)', display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 12px' }}>
      <span style={{ flex: '1 1 220px' }}>{message}</span>
      {(notice === 'waiting' || notice === 'activated') && <button type="button" onClick={applyUpdate} style={{ whiteSpace: 'nowrap' }}>{notice === 'waiting' ? '更新此页' : '刷新此页'}</button>}
    </div>
  );
}
