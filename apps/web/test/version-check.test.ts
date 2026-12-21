import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SERVER_VERSION_HEADER,
  assessWebVersion,
  compareSemver,
  fetchServerHealthVersion,
  observeServerVersionHeader,
  onOutdatedWebShell,
  outdatedWebShellVersionForUrl,
  resetObservedServerVersionsForTests,
} from '../src/version-check.js';

afterEach(() => {
  vi.unstubAllGlobals();
  resetObservedServerVersionsForTests();
});

describe('client version comparison and health version probe', () => {
  it('compares semantic versions and rejects non-semver strings', () => {
    expect(compareSemver('1.1.5', '1.1.6')).toBe(-1);
    expect(compareSemver('1.1.5', 'v1.1.5')).toBe(0);
    expect(compareSemver('1.2.0', '1.1.9')).toBe(1);
    expect(compareSemver('1.1.5-beta.1', '1.1.5')).toBe(-1);
    expect(compareSemver('dev', '1.1.5')).toBeNull();
  });

  it('assesses web update status from server version and waiting service worker', () => {
    expect(assessWebVersion({
      currentVersion: '1.1.5',
      serverVersion: '1.1.6',
      swWaiting: false,
    })).toMatchObject({ status: 'update' });

    expect(assessWebVersion({
      currentVersion: '1.1.5',
      serverVersion: '1.1.5',
      swWaiting: true,
    })).toMatchObject({ status: 'update' });

    expect(assessWebVersion({
      currentVersion: '1.1.5',
      serverVersion: '1.1.5',
      swWaiting: false,
    })).toMatchObject({ status: 'current' });

    expect(assessWebVersion({
      currentVersion: 'dev',
      serverVersion: '1.1.5',
      swWaiting: false,
    })).toMatchObject({ status: 'unknown' });
  });

  it('falls through failed endpoints and returns the first valid health version', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, version: '1.2.0' }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchServerHealthVersion([
      'https://broken.example.com/api/health',
      'https://live.example.com/api/health',
    ]);
    expect(result).toEqual({
      version: '1.2.0',
      sourceUrl: 'https://live.example.com/api/health',
    });
  });

  it('detects outdated same-origin web shells from response headers and ignores cross-origin or native runtimes', () => {
    const notified: string[] = [];
    const unsubscribe = onOutdatedWebShell((version) => { notified.push(version); });
    try {
      const headers = new Headers({ [SERVER_VERSION_HEADER]: '1.2.1' });

      // Cross-origin server does not trigger same-origin web shell deferral.
      expect(observeServerVersionHeader('https://other.example.com/api/v3/connect', headers, {
        currentVersion: '1.2.0',
        currentOrigin: 'https://app.example.com',
        isNative: false,
      })).toBeNull();

      // Native runtime (Tauri) does not trigger browser SW deferral.
      expect(observeServerVersionHeader('https://app.example.com/api/v3/connect', headers, {
        currentVersion: '1.2.0',
        currentOrigin: 'https://app.example.com',
        isNative: true,
      })).toBeNull();

      // Matching or older server version is a zero-cost no-op.
      expect(observeServerVersionHeader('https://app.example.com/api/v3/connect', new Headers({ [SERVER_VERSION_HEADER]: '1.2.0' }), {
        currentVersion: '1.2.0',
        currentOrigin: 'https://app.example.com',
        isNative: false,
      })).toBeNull();
      expect(notified).toEqual([]);

      // Newer same-origin server version records outdated state and wakes listeners immediately.
      expect(observeServerVersionHeader('https://app.example.com/api/v3/connect', headers, {
        currentVersion: '1.2.0',
        currentOrigin: 'https://app.example.com',
        isNative: false,
      })).toBe('1.2.1');
      expect(notified).toEqual(['1.2.1']);
      expect(outdatedWebShellVersionForUrl('https://app.example.com/api/v3/commits', {
        currentOrigin: 'https://app.example.com',
        isNative: false,
      })).toBe('1.2.1');
      expect(outdatedWebShellVersionForUrl('https://other.example.com/api/v3/commits', {
        currentOrigin: 'https://app.example.com',
        isNative: false,
      })).toBeNull();
    } finally {
      unsubscribe();
    }
  });
});
