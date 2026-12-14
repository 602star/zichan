import { buildSyncBaseUrl, loadSyncConnections } from './sync-config.js';

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

export function compareSemver(left: string, right: string): number | null {
  const a = SEMVER_PATTERN.exec(left.trim());
  const b = SEMVER_PATTERN.exec(right.trim());
  if (!a || !b) return null;
  for (let index = 1; index <= 3; index += 1) {
    const diff = Number(a[index]) - Number(b[index]);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  const preA = a[4];
  const preB = b[4];
  if (!preA && !preB) return 0;
  if (!preA) return 1;
  if (!preB) return -1;
  return preA === preB ? 0 : preA > preB ? 1 : -1;
}

export function readShellVersion(): string {
  if (typeof document === 'undefined') return '';
  return document.querySelector<HTMLMetaElement>('meta[name="zichan-shell-version"]')?.content?.trim() ?? '';
}

export function candidateHealthUrls(): string[] {
  const urls: string[] = [];
  if (typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)) {
    urls.push(new URL('./api/health', window.location.href).toString());
    const originHealth = `${window.location.origin}/api/health`;
    if (!urls.includes(originHealth)) urls.push(originHealth);
  }
  for (const profile of loadSyncConnections()) {
    if (!profile.enabled) continue;
    try {
      const base = buildSyncBaseUrl(profile);
      const url = `${base}/api/health`;
      if (!urls.includes(url)) urls.push(url);
    } catch {
      // Ignore malformed saved URLs.
    }
  }
  return urls;
}

export async function fetchServerHealthVersion(
  urls: readonly string[] = candidateHealthUrls(),
): Promise<{ version: string; sourceUrl: string } | null> {
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) continue;
      const body = await response.json() as { version?: unknown };
      if (typeof body?.version === 'string' && body.version.trim()) {
        return { version: body.version.trim(), sourceUrl: url };
      }
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

export function assessWebVersion(params: {
  currentVersion: string;
  serverVersion: string | null;
  swWaiting: boolean;
}): { status: 'update' | 'current' | 'unknown'; label: string } {
  const { currentVersion, serverVersion, swWaiting } = params;
  if (swWaiting) {
    return {
      status: 'update',
      label: serverVersion ? `发现新版本 ${serverVersion}，离线资源已就绪，点击下方刷新即可更新。` : '发现新版网页资源，点击下方刷新即可更新。',
    };
  }
  if (!serverVersion) {
    return { status: 'unknown', label: '未能读取服务器版本，请联网后点击“检查更新”。' };
  }
  const cmp = compareSemver(currentVersion, serverVersion);
  if (cmp === null) {
    return { status: 'unknown', label: `服务器当前版本 ${serverVersion}。` };
  }
  if (cmp < 0) {
    return { status: 'update', label: `发现新版本 ${serverVersion}（当前 ${currentVersion}），点击下方刷新页面以加载新版。` };
  }
  return { status: 'current', label: `当前已是最新版本（${currentVersion}）。` };
}
