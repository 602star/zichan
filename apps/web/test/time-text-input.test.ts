import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyTimeSegmentDigit,
  clearTimeSegment,
  draftFromTimeValue,
  formatTimeSegmentDisplay,
  normalizeTimeText,
  stepTimeSegment,
  valueFromTimeDraft,
} from '../src/ui/timeTextInput.js';

const WEB_SRC = new URL('../src/', import.meta.url);

const walk = (dir: URL): URL[] => readdirSync(dir, { withFileTypes: true })
  .flatMap((entry) => (entry.isDirectory() ? walk(new URL(`${entry.name}/`, dir)) : [new URL(entry.name, dir)]));

describe('24-hour segmented time input helpers', () => {
  it('types HH:MM and HH:MM:SS with auto-advance and 24-hour bounds', () => {
    let draft = draftFromTimeValue('', true);
    let segment: 'hour' | 'minute' | 'second' = 'hour';
    let fresh = true;

    for (const digit of '165231') {
      const next = applyTimeSegmentDigit(draft, segment, digit, fresh, true);
      draft = next.draft;
      segment = next.nextSegment;
      fresh = next.freshNext;
    }

    expect(draft).toEqual({ hour: '16', minute: '52', second: '31' });
    expect(valueFromTimeDraft(draft, true)).toBe('16:52:31');

    // Hour 3..9 auto-pads and advances to minute; minute 6..9 auto-pads.
    const h = applyTimeSegmentDigit(draftFromTimeValue('', false), 'hour', '8', true, false);
    expect(h.draft.hour).toBe('08');
    expect(h.nextSegment).toBe('minute');
    const m = applyTimeSegmentDigit(h.draft, 'minute', '7', true, false);
    expect(valueFromTimeDraft(m.draft, false)).toBe('08:07');
  });

  it('steps with wrap-around and clears segments back to placeholders', () => {
    expect(stepTimeSegment({ hour: '23', minute: '59', second: '' }, 'hour', 1, false)).toEqual({ hour: '00', minute: '59', second: '' });
    expect(stepTimeSegment({ hour: '00', minute: '00', second: '' }, 'minute', -1, false)).toEqual({ hour: '00', minute: '59', second: '' });
    const cleared = clearTimeSegment({ hour: '12', minute: '30', second: '45' }, 'second');
    expect(formatTimeSegmentDisplay(cleared, 'second')).toBe('SS');
    expect(valueFromTimeDraft(cleared, true)).toBeNull();
  });

  it('normalizes pasted 24-hour time strings and rejects invalid times', () => {
    expect(normalizeTimeText('9:5', false)).toBe('09:05');
    expect(normalizeTimeText('165231', true)).toBe('16:52:31');
    expect(normalizeTimeText('25:00', false)).toBeNull();
    expect(normalizeTimeText('12:60', false)).toBeNull();
  });

  it('uses no native HTML <input type="time"> anywhere in apps/web/src', () => {
    const offenders: string[] = [];
    for (const file of walk(WEB_SRC)) {
      if (!file.pathname.endsWith('.tsx')) continue;
      const text = readFileSync(file, 'utf8');
      if (/<input\b[^>]*\btype=["']time["']/.test(text)) {
        offenders.push(file.pathname.slice(file.pathname.indexOf('apps/web/src/')));
      }
    }
    expect(offenders).toEqual([]);
  });
});
