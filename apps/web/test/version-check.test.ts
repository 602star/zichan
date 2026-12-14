import { afterEach, describe, expect, it, vi } from 'vitest';
import { assessWebVersion, compareSemver, fetchServerHealthVersion } from '../src/version-check.js';

afterEach(() => {
  vi.unstubAllGlobals();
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
});
