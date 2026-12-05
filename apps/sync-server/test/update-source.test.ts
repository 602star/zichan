import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listUpdateFeedVersions, readUpdateAsset } from '../src/update-source.js';

const saved = {
  UPDATE_FEED_DIR: process.env.UPDATE_FEED_DIR,
  UPDATE_FEED_URL: process.env.UPDATE_FEED_URL,
  UPDATE_GITHUB_REPO: process.env.UPDATE_GITHUB_REPO,
  UPDATE_GITHUB_TOKEN_FILE: process.env.UPDATE_GITHUB_TOKEN_FILE,
};
afterEach(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function streamingSource() {
  vi.useFakeTimers();
  delete process.env.UPDATE_FEED_DIR;
  delete process.env.UPDATE_GITHUB_REPO;
  process.env.UPDATE_FEED_URL = 'https://updates.example/latest.json';
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  let signal!: AbortSignal;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    signal = init.signal!;
    signal.addEventListener('abort', () => writer.error(signal.reason), { once: true });
    return new Response(stream);
  }));
  return { write: (text: string) => writer.enqueue(Buffer.from(text)), close: () => writer.close(), aborted: () => signal.aborted };
}

async function withGithubSource(run: () => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'zichan-github-source-'));
  try {
    delete process.env.UPDATE_FEED_DIR;
    delete process.env.UPDATE_FEED_URL;
    process.env.UPDATE_GITHUB_REPO = 'example/private';
    process.env.UPDATE_GITHUB_TOKEN_FILE = join(directory, 'token');
    await writeFile(process.env.UPDATE_GITHUB_TOKEN_FILE, 'github_pat_' + 'A'.repeat(32));
    await run();
  } finally { await rm(directory, { recursive: true, force: true }); }
}

describe('update sources', () => {
  it('queries latest or an exact tag without downloading the release list', async () => {
    await withGithubSource(async () => {
      const fetch = vi.fn(async (url: string) => {
        if (url.endsWith('/releases/latest')) return Response.json({ tag_name: 'v0.9.2', draft: false, prerelease: false,
          assets: [{ id: 92, name: 'latest.json', size: 6 }] });
        if (url.endsWith('/releases/tags/v0.3.0')) return Response.json({ tag_name: 'v0.3.0', draft: false, prerelease: false,
          assets: [{ id: 30, name: 'zichan-0.3.0.json', size: 3 }] });
        if (url.endsWith('/assets/92')) return new Response('signed');
        if (url.endsWith('/assets/30')) return new Response('old');
        throw new Error(`Unexpected request ${url}`);
      });
      vi.stubGlobal('fetch', fetch);
      expect((await readUpdateAsset('latest.json', 4096)).toString()).toBe('signed');
      expect((await readUpdateAsset('zichan-0.3.0.json', 1024, '0.3.0')).toString()).toBe('old');
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([
        'https://api.github.com/repos/example/private/releases/latest',
        'https://api.github.com/repos/example/private/releases/assets/92',
        'https://api.github.com/repos/example/private/releases/tags/v0.3.0',
        'https://api.github.com/repos/example/private/releases/assets/30',
      ]);
      await expect(readUpdateAsset('latest.json', 4096, '../latest')).rejects.toThrow('仅支持稳定版本号');
      expect(fetch).toHaveBeenCalledTimes(4);
    });
  });

  it.each([
    { tag_name: 'v0.9.2', draft: true },
    { tag_name: 'v0.9.2', prerelease: true },
    { tag_name: 'v0.9.2-beta' },
    { tag_name: 92 },
    { tag_name: 'v0.9.1' },
  ])('rejects an invalid or mismatched single release: %j', async (patch) => {
    await withGithubSource(async () => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({ draft: false, prerelease: false, assets: [], ...patch })));
      await expect(readUpdateAsset('latest.json', 4096, '0.9.2')).rejects.toThrow('没有可用的稳定版发布');
    });
  });

  it('accepts a release list larger than one MiB and filters unstable entries', async () => {
    await withGithubSource(async () => {
      const releases = [
        { tag_name: 'v0.9.2', draft: false, prerelease: false, assets: [], body: 'x'.repeat(1024 * 1024) },
        { tag_name: 'v0.9.3', draft: true, prerelease: false, assets: [] },
        { tag_name: 'v0.9.4', draft: false, prerelease: true, assets: [] },
        { tag_name: 95, assets: [] },
      ];
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(releases)));
      expect(await listUpdateFeedVersions()).toEqual(['0.9.2']);
    });
  });

  it('reports the release list stage and byte limit when a streamed response exceeds sixteen MiB', async () => {
    await withGithubSource(async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(16 * 1024 * 1024));
          controller.enqueue(new Uint8Array(1));
          controller.close();
        },
      }))));
      await expect(listUpdateFeedVersions()).rejects.toThrow('GitHub 发布列表：已接收 16777217 字节，上限 16777216 字节');
    });
  });

  it('keeps GitHub list metadata on a thirty-second total timeout despite its larger size limit', async () => {
    await withGithubSource(async () => {
      vi.useFakeTimers();
      let writer!: ReadableStreamDefaultController<Uint8Array>;
      let started!: () => void;
      const ready = new Promise<void>((resolve) => { started = resolve; });
      vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
        const stream = new ReadableStream<Uint8Array>({ start(controller) { writer = controller; } });
        init.signal!.addEventListener('abort', () => writer.error(init.signal!.reason), { once: true });
        started();
        return new Response(stream);
      }));
      const failed = expect(listUpdateFeedVersions()).rejects.toThrow('GitHub 发布列表请求超时');
      await ready;
      await vi.advanceTimersByTimeAsync(20_000);
      writer.enqueue(Buffer.from('['));
      await vi.advanceTimersByTimeAsync(10_000);
      await failed;
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('keeps receiving a slow artifact for more than ten minutes and clears its timer on completion', async () => {
    const source = streamingSource();
    const result = readUpdateAsset('zichan-0.7.6.json', 512 * 1024 * 1024);
    for (let index = 0; index < 3; index++) {
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      expect(source.aborted()).toBe(false);
      source.write('data');
      await vi.advanceTimersByTimeAsync(0);
    }
    source.close();
    expect((await result).toString()).toBe('datadatadata');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts after ten minutes without bytes, measuring from the last nonempty chunk', async () => {
    const source = streamingSource();
    const result = readUpdateAsset('zichan-0.7.6.json', 512 * 1024 * 1024);
    const failed = expect(result).rejects.toThrow('连续 10 分钟未收到数据');
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    source.write('data');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    source.write('');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(source.aborted()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('also times out when no response headers arrive for ten minutes', async () => {
    vi.useFakeTimers();
    delete process.env.UPDATE_FEED_DIR;
    delete process.env.UPDATE_GITHUB_REPO;
    process.env.UPDATE_FEED_URL = 'https://updates.example/latest.json';
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    })));
    const failed = expect(readUpdateAsset('zichan-0.7.6.json', 512 * 1024 * 1024)).rejects.toThrow('连续 10 分钟未收到数据');
    await vi.advanceTimersByTimeAsync(600_000);
    await failed;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the metadata total timeout at thirty seconds even when bytes arrive', async () => {
    const source = streamingSource();
    const failed = expect(readUpdateAsset('latest.json', 4096)).rejects.toThrow('更新清单请求超时');
    await vi.advanceTimersByTimeAsync(20_000);
    source.write('data');
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(10_000);
    await failed;
    expect(vi.getTimerCount()).toBe(0);
  });
  it('reads a local signed feed without exposing private paths', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'zichan-update-source-'));
    try {
      delete process.env.UPDATE_FEED_URL;
      delete process.env.UPDATE_GITHUB_REPO;
      process.env.UPDATE_FEED_DIR = directory;
      await writeFile(join(directory, 'latest.json'), 'signed');
      await writeFile(join(directory, 'zichan-0.4.1.feed.json'), 'signed');
      expect((await readUpdateAsset('latest.json', 4096)).toString()).toBe('signed');
      expect(await listUpdateFeedVersions()).toEqual(['0.4.1']);
      await expect(readUpdateAsset('../secret', 4096)).rejects.toThrow('名称无效');
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('uses a read-only GitHub token only for API calls', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'zichan-github-source-'));
    try {
      delete process.env.UPDATE_FEED_DIR;
      delete process.env.UPDATE_FEED_URL;
      process.env.UPDATE_GITHUB_REPO = 'example/private';
      process.env.UPDATE_GITHUB_TOKEN_FILE = join(directory, 'token');
      await writeFile(process.env.UPDATE_GITHUB_TOKEN_FILE, 'github_pat_' + 'A'.repeat(32));
      const calls: Array<{ url: string; authorization?: string }> = [];
      vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
        calls.push({ url: input, authorization: new Headers(init?.headers).get('authorization') ?? undefined });
        if (input.endsWith('/releases/latest')) return new Response(JSON.stringify({ tag_name: 'v0.4.1', draft: false, prerelease: false,
          assets: [{ id: 7, name: 'latest.json', size: 6 }] }));
        if (input.endsWith('/releases?per_page=100')) return new Response(JSON.stringify([
          { tag_name: 'v0.3.5', draft: false, prerelease: false,
            assets: [{ id: 6, name: 'latest.json', size: 6 }] },
          { tag_name: 'v0.4.1', draft: false, prerelease: false,
            assets: [{ id: 7, name: 'latest.json', size: 6 }] },
        ]));
        if (input.endsWith('/assets/7')) return new Response(null, {
          status: 302, headers: { location: 'https://release-assets.githubusercontent.com/signed' },
        });
        return new Response('signed');
      }));
      expect((await readUpdateAsset('latest.json', 4096)).toString()).toBe('signed');
      expect(await listUpdateFeedVersions()).toEqual(['0.3.5', '0.4.1']);
      expect(calls.some((entry) => entry.url.endsWith('/assets/6'))).toBe(false);
      expect(calls.find((entry) => entry.url === 'https://release-assets.githubusercontent.com/signed')?.authorization).toBeUndefined();
      expect(calls[0]?.authorization).toMatch(/^Bearer github_pat_/);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('rejects a GitHub asset redirect outside the release asset hosts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'zichan-github-redirect-'));
    try {
      delete process.env.UPDATE_FEED_DIR;
      delete process.env.UPDATE_FEED_URL;
      process.env.UPDATE_GITHUB_REPO = 'example/private';
      process.env.UPDATE_GITHUB_TOKEN_FILE = join(directory, 'token');
      await writeFile(process.env.UPDATE_GITHUB_TOKEN_FILE, 'github_pat_' + 'A'.repeat(32));
      vi.stubGlobal('fetch', vi.fn(async (input: string) => input.endsWith('/releases/latest')
        ? new Response(JSON.stringify({ tag_name: 'v0.3.3', draft: false, prerelease: false,
          assets: [{ id: 7, name: 'latest.json', size: 6 }] }))
        : new Response(null, { status: 302, headers: { location: 'https://example.invalid/collect' } })));
      await expect(readUpdateAsset('latest.json', 4096)).rejects.toThrow('重定向地址不可信');
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('does not follow redirects from an ordinary HTTPS feed', async () => {
    delete process.env.UPDATE_FEED_DIR;
    delete process.env.UPDATE_GITHUB_REPO;
    process.env.UPDATE_FEED_URL = 'https://updates.example.test/latest.json';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, {
      status: 302, headers: { location: 'https://release-assets.githubusercontent.com/other' },
    })));
    await expect(readUpdateAsset('latest.json', 4096)).rejects.toThrow('不允许重定向');
  });
});
