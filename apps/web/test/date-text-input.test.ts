import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isDateWithinBounds, normalizeDateText, parseCompleteDateText } from '../src/ui/dateTextInput.js';

const WEB_SRC = new URL('../src/', import.meta.url);

const walk = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((entry) => (entry.isDirectory() ? walk(new URL(`${entry.name}/`, dir)) : [new URL(entry.name, dir)]));

describe('YYYY-MM-DD date text input helpers', () => {
  it('parses complete canonical, slash, dot, and compact dates without matching partial single-digit dates', () => {
    expect(parseCompleteDateText('2026-04-17')).toBe('2026-04-17');
    expect(parseCompleteDateText('2026/04/17')).toBe('2026-04-17');
    expect(parseCompleteDateText('2026.04.17')).toBe('2026-04-17');
    expect(parseCompleteDateText('20260417')).toBe('2026-04-17');
    expect(parseCompleteDateText('2026-4-1')).toBeNull();
    expect(parseCompleteDateText('2026-02-30')).toBeNull();
  });

  it('normalizes single-digit month and day on commit while rejecting invalid calendar days', () => {
    expect(normalizeDateText('2026-4-7')).toBe('2026-04-07');
    expect(normalizeDateText(' 2026/4/17 ')).toBe('2026-04-17');
    expect(normalizeDateText('2024.2.29')).toBe('2024-02-29');
    expect(normalizeDateText('2026-2-29')).toBeNull();
    expect(normalizeDateText('not-a-date')).toBeNull();
  });

  it('enforces min and max bounds', () => {
    expect(isDateWithinBounds('2026-04-17', '2026-01-01', '2026-12-31')).toBe(true);
    expect(isDateWithinBounds('2025-12-31', '2026-01-01', '2026-12-31')).toBe(false);
    expect(isDateWithinBounds('2027-01-01', '2026-01-01', '2026-12-31')).toBe(false);
  });

  it('uses no native HTML <input type="date"> anywhere in apps/web/src', () => {
    const offenders: string[] = [];
    for (const file of walk(WEB_SRC)) {
      if (!file.pathname.endsWith('.tsx')) continue;
      const text = readFileSync(file, 'utf8');
      if (/<input\b[^>]*\btype=["']date["']/.test(text)) {
        offenders.push(file.pathname.slice(file.pathname.indexOf('apps/web/src/')));
      }
    }
    expect(offenders).toEqual([]);
  });
});
