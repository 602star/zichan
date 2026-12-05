import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

const MAX_FEED_BYTES = 4096;
const MAX_GITHUB_RELEASE_BYTES = 1024 * 1024;
const MAX_GITHUB_LIST_BYTES = 16 * 1024 * 1024;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const RELEASE_ASSET = /^zichan-(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.json$/;
const FEED_ASSET = /^zichan-(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.feed\.json$/;

interface GithubAsset { id: number; name: string; size: number }
interface GithubRelease { tag_name: string; draft: boolean; prerelease: boolean; assets: GithubAsset[] }

type UpdateResource = '更新包' | '更新清单' | 'GitHub 发布信息' | 'GitHub 发布列表';

async function boundedResponse(url: string, limit: number, resource: UpdateResource, init?: RequestInit,
  onProgress?: (received: number, total?: number) => void, allowGithubAssetRedirect = false): Promise<Buffer> {
  const artifact = resource === '更新包';
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const resetTimeout = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error(artifact
      ? '更新包连续 10 分钟未收到数据，下载已超时'
      : `${resource}请求超时`)), artifact ? 10 * 60_000 : 30_000);
    timer.unref();
  };
  resetTimeout();
  try {
    const response = await fetch(url, { ...init, redirect: 'manual', signal: controller.signal });
    if (response.status === 302 || response.status === 301) {
      if (!allowGithubAssetRedirect) throw new Error('更新源不允许重定向');
      const location = response.headers.get('location');
      if (!location) throw new Error('更新源重定向缺少地址');
      const target = new URL(location);
      if (target.protocol !== 'https:' || !['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(target.hostname)) {
        throw new Error('更新源重定向地址不可信');
      }
      return boundedResponse(target.href, limit, resource, undefined, onProgress);
    }
    if (!response.ok || !response.body) throw new Error(`更新源响应 HTTP ${response.status}`);
    const chunks: Buffer[] = [];
    let size = 0;
    const length = Number(response.headers.get('content-length'));
    const total = Number.isSafeInteger(length) && length > 0 ? length : undefined;
    for await (const chunk of response.body) {
      const bytes = Buffer.from(chunk);
      if (!bytes.length) continue;
      if (artifact) resetTimeout();
      size += bytes.length;
      if (size > limit) throw new Error(`更新文件超过大小限制（${resource}：已接收 ${size} 字节，上限 ${limit} 字节）`);
      chunks.push(bytes);
      onProgress?.(size, total);
    }
    return Buffer.concat(chunks);
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function configuredSource(): 'directory' | 'url' | 'github' {
  const selected = [process.env.UPDATE_FEED_DIR, process.env.UPDATE_FEED_URL, process.env.UPDATE_GITHUB_REPO].filter((value) => value?.trim());
  if (selected.length !== 1) throw new Error('请且只配置一个更新源');
  return process.env.UPDATE_FEED_DIR?.trim() ? 'directory' : process.env.UPDATE_FEED_URL?.trim() ? 'url' : 'github';
}

async function githubToken(): Promise<string> {
  const path = process.env.UPDATE_GITHUB_TOKEN_FILE?.trim();
  if (!path) throw new Error('私有 GitHub 更新源缺少只读 Token 文件');
  const token = (await readFile(path, 'utf8')).trim();
  if (!/^(?:ghp_|github_pat_|ghs_)[A-Za-z0-9_]{20,}$/.test(token)) throw new Error('GitHub Token 文件无效');
  return token;
}

function githubRepo(): string {
  const repo = process.env.UPDATE_GITHUB_REPO?.trim() ?? '';
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error('GitHub 仓库格式无效');
  return repo;
}

async function githubReleases(): Promise<GithubRelease[]> {
  const response = await boundedResponse(`https://api.github.com/repos/${githubRepo()}/releases?per_page=100`, MAX_GITHUB_LIST_BYTES, 'GitHub 发布列表',
    { headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${await githubToken()}`, 'User-Agent': 'zichan-updater' } });
  const releases = JSON.parse(response.toString('utf8')) as GithubRelease[];
  if (!Array.isArray(releases)) throw new Error('GitHub 发布列表无效');
  return releases.filter(isStableRelease);
}

function isStableRelease(release: GithubRelease): boolean {
  return Boolean(release && !release.draft && !release.prerelease
    && typeof release.tag_name === 'string' && release.tag_name.startsWith('v')
    && VERSION.test(release.tag_name.slice(1)) && Array.isArray(release.assets));
}

async function githubRelease(version?: string): Promise<GithubRelease> {
  if (version !== undefined && !VERSION.test(version)) throw new Error('仅支持稳定版本号');
  const endpoint = version === undefined ? 'latest' : `tags/v${version}`;
  const response = await boundedResponse(`https://api.github.com/repos/${githubRepo()}/releases/${endpoint}`,
    MAX_GITHUB_RELEASE_BYTES, 'GitHub 发布信息',
    { headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${await githubToken()}`, 'User-Agent': 'zichan-updater' } });
  const release = JSON.parse(response.toString('utf8')) as GithubRelease;
  if (!isStableRelease(release) || (version !== undefined && release.tag_name !== `v${version}`)) {
    throw new Error('GitHub 没有可用的稳定版发布');
  }
  return release;
}

async function githubAsset(release: GithubRelease, name: string, limit: number,
  onProgress?: (received: number, total?: number) => void): Promise<Buffer> {
  const asset = release.assets.find((entry) => entry.name === name);
  if (!asset || !Number.isSafeInteger(asset.id) || asset.size > limit) throw new Error(`GitHub 发布缺少有效资产 ${name}`);
  return boundedResponse(`https://api.github.com/repos/${githubRepo()}/releases/assets/${asset.id}`, limit, RELEASE_ASSET.test(name) ? '更新包' : '更新清单',
    { headers: { Accept: 'application/octet-stream', Authorization: `Bearer ${await githubToken()}`, 'User-Agent': 'zichan-updater' } }, onProgress, true);
}

export async function readUpdateAsset(name: string, limit: number, version?: string,
  onProgress?: (received: number, total?: number) => void): Promise<Buffer> {
  if (name !== 'latest.json' && !RELEASE_ASSET.test(name) && !FEED_ASSET.test(name)) throw new Error('更新资产名称无效');
  const source = configuredSource();
  if (source === 'directory') {
    const directory = resolve(process.env.UPDATE_FEED_DIR!.trim());
    const file = join(directory, name);
    const resource: UpdateResource = RELEASE_ASSET.test(name) ? '更新包' : '更新清单';
    const fileSize = (await stat(file)).size;
    if (fileSize > limit) throw new Error(`更新文件超过大小限制（${resource}：文件 ${fileSize} 字节，上限 ${limit} 字节）`);
    const bytes = await readFile(file);
    if (bytes.length > limit) throw new Error(`更新文件超过大小限制（${resource}：文件 ${bytes.length} 字节，上限 ${limit} 字节）`);
    onProgress?.(bytes.length, bytes.length);
    return bytes;
  }
  if (source === 'url') {
    const url = new URL(process.env.UPDATE_FEED_URL!.trim());
    if (url.protocol !== 'https:' || url.username || url.password
      || basename(url.pathname) !== 'latest.json' || url.search || url.hash) {
      throw new Error('远程更新源必须是 HTTPS latest.json');
    }
    return boundedResponse(new URL(name, url).href, limit, RELEASE_ASSET.test(name) ? '更新包' : '更新清单', undefined, onProgress);
  }
  const release = await githubRelease(version);
  return githubAsset(release, name, limit, onProgress);
}

export async function listUpdateFeedVersions(): Promise<string[]> {
  const source = configuredSource();
  if (source === 'directory') {
    return (await readdir(resolve(process.env.UPDATE_FEED_DIR!.trim())))
      .filter((name) => FEED_ASSET.test(name))
      .map((name) => name.slice('zichan-'.length, -'.feed.json'.length));
  }
  if (source === 'github') return (await githubReleases()).map((entry) => entry.tag_name.slice(1));
  return [];
}

export function updateSourceConfigured(): boolean {
  return Boolean(process.env.UPDATE_FEED_DIR || process.env.UPDATE_FEED_URL || process.env.UPDATE_GITHUB_REPO);
}

export const UPDATE_FEED_LIMIT = MAX_FEED_BYTES;
