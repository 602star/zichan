import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applySegmentDigit,
  clearSegment,
  draftFromValue,
  formatSegmentDisplay,
  isDateWithinBounds,
  normalizeDateText,
  parseCompleteDateText,
  stepSegment,
  valueFromDraft,
} from '../src/ui/dateTextInput.js';

const WEB_SRC = new URL('../src/', import.meta.url);

const walk = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((entry) => (entry.isDirectory() ? walk(new URL(`${entry.name}/`, dir)) : [new URL(entry.name, dir)]));

describe('YYYY-MM-DD segmented date input helpers', () => {
  it('types year, month, and day segments with auto-advance and never overflows beyond 4/2/2 digits', () => {
    let draft = draftFromValue('');
    let segment: 'year' | 'month' | 'day' = 'year';
    let fresh = true;

    for (const digit of '20260417') {
      const next = applySegmentDigit(draft, segment, digit, fresh);
      draft = next.draft;
      segment = next.nextSegment;
      fresh = next.freshNext;
    }

    expect(draft).toEqual({ year: '2026', month: '04', day: '17' });
    expect(valueFromDraft(draft)).toBe('2026-04-17');

    // Typing extra digits in year advances cleanly across segments and never overflows beyond 4/2/2 digits.
    let overflow = draftFromValue('2026-04-17');
    let curSeg: 'year' | 'month' | 'day' = 'year';
    let curFresh = true;
    for (const digit of '2222222') {
      const next = applySegmentDigit(overflow, curSeg, digit, curFresh);
      overflow = next.draft;
      curSeg = next.nextSegment;
      curFresh = next.freshNext;
    }
    expect(overflow.year).toBe('2222');
    expect(overflow.month).toBe('02');
    expect(overflow.day).toBe('22');
    expect(valueFromDraft(overflow)).toBe('2222-02-22');

    // One more digit on day starts fresh rather than producing a 3-digit day.
    const extra = applySegmentDigit(overflow, curSeg, '2', curFresh);
    expect(formatSegmentDisplay(extra.draft, 'day')).toBe('02');
    expect(valueFromDraft(extra.draft)).toBe('2222-02-02');
  });

  it('auto-advances single-digit months 2-9 and clamps days for shorter months / leap years', () => {
    const m = applySegmentDigit({ year: '2026', month: '', day: '31' }, 'month', '2', true);
    expect(m.draft).toEqual({ year: '2026', month: '02', day: '28' });
    expect(m.nextSegment).toBe('day');

    const leap = stepSegment({ year: '2024', month: '02', day: '29' }, 'year', 1, '2026-04-17');
    expect(leap).toEqual({ year: '2025', month: '02', day: '28' });

    const cleared = clearSegment(leap, 'day');
    expect(formatSegmentDisplay(cleared, 'day')).toBe('DD');
    expect(valueFromDraft(cleared)).toBeNull();
  });

  it('parses pasted dates and enforces min/max bounds', () => {
    expect(parseCompleteDateText('2026-04-17')).toBe('2026-04-17');
    expect(parseCompleteDateText('2026/04/17')).toBe('2026-04-17');
    expect(parseCompleteDateText('20260417')).toBe('2026-04-17');
    expect(normalizeDateText('2026-4-7')).toBe('2026-04-07');
    expect(normalizeDateText('2026-2-29')).toBeNull();
    expect(isDateWithinBounds('2026-04-17', '2026-01-01', '2026-12-31')).toBe(true);
    expect(isDateWithinBounds('2025-12-31', '2026-01-01', '2026-12-31')).toBe(false);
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

  it('keeps date/time digit inputs content-sized and gives trailing blank space to the picker button', () => {
    const mobileBase = readFileSync(new URL('../src/styles/mobile-base.css', import.meta.url), 'utf8');
    const calendarCss = readFileSync(new URL('../src/ui/calendar-date-picker.css', import.meta.url), 'utf8');
    const adminCss = readFileSync(new URL('../src/admin/admin.css', import.meta.url), 'utf8');

    expect(mobileBase).toMatch(/\.zc-datetime-input\s*\{[^}]*flex:\s*0 0 auto;[^}]*width:\s*auto;/);
    expect(mobileBase).toMatch(/\.zc-datetime-picker-btn\s*\{[^}]*flex:\s*1 1 0;[^}]*justify-content:\s*flex-end;/);
    expect(calendarCss).toMatch(/\.zc-calendar-input\s*\{[^}]*flex:\s*0 0 auto;[^}]*width:\s*auto;/);
    expect(calendarCss).toMatch(/\.zc-calendar-icon-btn\s*\{[^}]*flex:\s*1 1 0;[^}]*justify-content:\s*flex-end;/);
    expect(adminCss).toMatch(/\.zc-admin-root \.zc-datetime-field \.zc-datetime-picker-btn,[\s\S]*?\{[^}]*flex:\s*1 1 0;[\s\S]*?justify-content:\s*flex-end;/);
  });

  it('returns picker focus to the trigger button instead of activating digit segments on close', () => {
    const calendarPicker = readFileSync(new URL('../src/ui/CalendarDatePicker.tsx', import.meta.url), 'utf8');
    const dateTimeInput = readFileSync(new URL('../src/ui/DateTimeInput.tsx', import.meta.url), 'utf8');

    expect(calendarPicker).toContain('pickerBtnRef.current?.focus({ preventScroll: true })');
    expect(calendarPicker).not.toContain('inputRef.current?.focus(');
    expect(dateTimeInput).toContain('trigger.current?.focus({ preventScroll: true })');
    expect(dateTimeInput).not.toContain('dateInput.current');
    expect(dateTimeInput).not.toContain('timeInput.current');
  });
});
