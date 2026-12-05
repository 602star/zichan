import { isValidDay } from '@zichan/core';

export type DateSegment = 'year' | 'month' | 'day';

export interface DateSegmentDraft {
  year: string;
  month: string;
  day: string;
}

const pad2 = (value: string | number) => String(value).padStart(2, '0');
const pad4 = (value: string | number) => String(value).padStart(4, '0');

export function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

export function draftFromValue(value: string): DateSegmentDraft {
  if (!isValidDay(value)) return { year: '', month: '', day: '' };
  return {
    year: value.slice(0, 4),
    month: value.slice(5, 7),
    day: value.slice(8, 10),
  };
}

export function valueFromDraft(draft: DateSegmentDraft): string | null {
  if (draft.year.length !== 4 || !draft.month || !draft.day) return null;
  const year = Number(draft.year);
  const month = Number(draft.month);
  if (year < 1 || month < 1 || month > 12) return null;
  const maxDay = daysInMonth(year, month);
  const day = Math.min(Math.max(1, Number(draft.day)), maxDay);
  const candidate = `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
  return isValidDay(candidate) ? candidate : null;
}

function clampDraftDay(draft: DateSegmentDraft): DateSegmentDraft {
  if (!draft.day || !draft.month) return draft;
  const month = Number(draft.month);
  if (month < 1 || month > 12) return draft;
  const year = draft.year.length === 4 ? Number(draft.year) : 2024;
  const maxDay = daysInMonth(year, month);
  const day = Number(draft.day);
  if (day > maxDay) return { ...draft, day: pad2(maxDay) };
  return draft;
}

export function applySegmentDigit(
  draft: DateSegmentDraft,
  segment: DateSegment,
  digit: string,
  fresh: boolean,
): { draft: DateSegmentDraft; nextSegment: DateSegment; freshNext: boolean } {
  if (!/^\d$/.test(digit)) return { draft, nextSegment: segment, freshNext: fresh };

  if (segment === 'year') {
    const raw = fresh ? digit : `${draft.year}${digit}`.slice(0, 4);
    if (raw.length === 4) {
      const year = raw === '0000' ? '0001' : raw;
      return { draft: clampDraftDay({ ...draft, year }), nextSegment: 'month', freshNext: true };
    }
    return { draft: { ...draft, year: raw }, nextSegment: 'year', freshNext: false };
  }

  if (segment === 'month') {
    if (fresh) {
      if (digit >= '2') {
        return { draft: clampDraftDay({ ...draft, month: `0${digit}` }), nextSegment: 'day', freshNext: true };
      }
      return { draft: { ...draft, month: digit }, nextSegment: 'month', freshNext: false };
    }
    const two = `${draft.month}${digit}`;
    if (two === '00') {
      return { draft: clampDraftDay({ ...draft, month: '01' }), nextSegment: 'day', freshNext: true };
    }
    if (Number(two) <= 12) {
      return { draft: clampDraftDay({ ...draft, month: two }), nextSegment: 'day', freshNext: true };
    }
    return { draft: clampDraftDay({ ...draft, month: `0${digit}` }), nextSegment: 'day', freshNext: true };
  }

  const month = draft.month ? Number(draft.month) : 1;
  const year = draft.year.length === 4 ? Number(draft.year) : 2024;
  const maxDay = month >= 1 && month <= 12 ? daysInMonth(year, month) : 31;
  const maxTens = Math.floor(maxDay / 10);

  if (fresh) {
    if (Number(digit) > maxTens) {
      return { draft: { ...draft, day: `0${digit}` }, nextSegment: 'day', freshNext: true };
    }
    return { draft: { ...draft, day: digit }, nextSegment: 'day', freshNext: false };
  }

  const two = `${draft.day}${digit}`;
  if (two === '00') {
    return { draft: { ...draft, day: '01' }, nextSegment: 'day', freshNext: true };
  }
  if (Number(two) <= maxDay) {
    return { draft: { ...draft, day: two }, nextSegment: 'day', freshNext: true };
  }
  const single = Math.min(Number(digit) || 1, maxDay);
  return { draft: { ...draft, day: pad2(single) }, nextSegment: 'day', freshNext: true };
}

export function stepSegment(
  draft: DateSegmentDraft,
  segment: DateSegment,
  delta: 1 | -1,
  today: string,
): DateSegmentDraft {
  const fallback = draftFromValue(today);
  if (segment === 'year') {
    const current = draft.year ? Number(draft.year) : Number(fallback.year) || 2026;
    const next = draft.year ? Math.min(9999, Math.max(1, current + delta)) : current;
    return clampDraftDay({ ...draft, year: pad4(next) });
  }
  if (segment === 'month') {
    const current = draft.month ? Number(draft.month) : Number(fallback.month) || 1;
    const next = draft.month ? ((current - 1 + delta + 12) % 12) + 1 : current;
    return clampDraftDay({ ...draft, month: pad2(next) });
  }
  const month = draft.month ? Number(draft.month) : Number(fallback.month) || 1;
  const year = draft.year.length === 4 ? Number(draft.year) : Number(fallback.year) || 2026;
  const maxDay = daysInMonth(year, month);
  const current = draft.day ? Number(draft.day) : Math.min(Number(fallback.day) || 1, maxDay);
  const next = draft.day ? ((current - 1 + delta + maxDay) % maxDay) + 1 : current;
  return { ...draft, day: pad2(next) };
}

export function clearSegment(draft: DateSegmentDraft, segment: DateSegment): DateSegmentDraft {
  return { ...draft, [segment]: '' };
}

export function formatSegmentDisplay(draft: DateSegmentDraft, segment: DateSegment): string {
  if (segment === 'year') return draft.year ? pad4(draft.year) : 'YYYY';
  if (segment === 'month') return draft.month ? pad2(draft.month) : 'MM';
  return draft.day ? pad2(draft.day) : 'DD';
}

/** Parse a complete YYYY-MM-DD (or YYYY/MM/DD, YYYY.MM.DD, YYYYMMDD) string. */
export function parseCompleteDateText(raw: string): string | null {
  const trimmed = raw.trim();
  const separated = /^(\d{4})[-/.](\d{2})[-/.](\d{2})$/.exec(trimmed);
  if (separated) {
    const candidate = `${separated[1]}-${separated[2]}-${separated[3]}`;
    return isValidDay(candidate) ? candidate : null;
  }
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  if (compact) {
    const candidate = `${compact[1]}-${compact[2]}-${compact[3]}`;
    return isValidDay(candidate) ? candidate : null;
  }
  return null;
}

/** Normalize pasted date text, accepting single-digit month/day such as 2026-4-7. */
export function normalizeDateText(raw: string): string | null {
  const complete = parseCompleteDateText(raw);
  if (complete) return complete;
  const trimmed = raw.trim();
  const flexible = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(trimmed);
  if (!flexible) return null;
  const candidate = `${flexible[1]}-${pad2(flexible[2]!)}-${pad2(flexible[3]!)}`;
  return isValidDay(candidate) ? candidate : null;
}

export function isDateWithinBounds(day: string, min?: string | number, max?: string | number): boolean {
  if (min !== undefined && min !== '' && day < String(min)) return false;
  if (max !== undefined && max !== '' && day > String(max)) return false;
  return true;
}
