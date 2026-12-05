export type TimeSegment = 'hour' | 'minute' | 'second';

export interface TimeSegmentDraft {
  hour: string;
  minute: string;
  second: string;
}

const pad2 = (value: string | number) => String(value).padStart(2, '0');

export function draftFromTimeValue(value: string, includeSeconds: boolean): TimeSegmentDraft {
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return { hour: '', minute: '', second: '' };
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] !== undefined ? Number(match[3]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return { hour: '', minute: '', second: '' };
  return {
    hour: pad2(hour),
    minute: pad2(minute),
    second: includeSeconds ? pad2(second) : '',
  };
}

export function valueFromTimeDraft(draft: TimeSegmentDraft, includeSeconds: boolean): string | null {
  if (!draft.hour || !draft.minute) return null;
  if (includeSeconds && !draft.second) return null;
  const hour = Number(draft.hour);
  const minute = Number(draft.minute);
  const second = includeSeconds ? Number(draft.second) : 0;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  return includeSeconds ? `${pad2(hour)}:${pad2(minute)}:${pad2(second)}` : `${pad2(hour)}:${pad2(minute)}`;
}

export function applyTimeSegmentDigit(
  draft: TimeSegmentDraft,
  segment: TimeSegment,
  digit: string,
  fresh: boolean,
  includeSeconds: boolean,
): { draft: TimeSegmentDraft; nextSegment: TimeSegment; freshNext: boolean } {
  if (!/^\d$/.test(digit)) return { draft, nextSegment: segment, freshNext: fresh };

  if (segment === 'hour') {
    if (fresh) {
      if (digit >= '3') {
        return { draft: { ...draft, hour: `0${digit}` }, nextSegment: 'minute', freshNext: true };
      }
      return { draft: { ...draft, hour: digit }, nextSegment: 'hour', freshNext: false };
    }
    const two = `${draft.hour}${digit}`;
    if (Number(two) <= 23) {
      return { draft: { ...draft, hour: two }, nextSegment: 'minute', freshNext: true };
    }
    return { draft: { ...draft, hour: `0${digit}` }, nextSegment: 'minute', freshNext: true };
  }

  if (segment === 'minute') {
    const nextAfterMinute: TimeSegment = includeSeconds ? 'second' : 'minute';
    if (fresh) {
      if (digit >= '6') {
        return { draft: { ...draft, minute: `0${digit}` }, nextSegment: nextAfterMinute, freshNext: true };
      }
      return { draft: { ...draft, minute: digit }, nextSegment: 'minute', freshNext: false };
    }
    const two = `${draft.minute}${digit}`;
    if (Number(two) <= 59) {
      return { draft: { ...draft, minute: two }, nextSegment: nextAfterMinute, freshNext: true };
    }
    return { draft: { ...draft, minute: `0${digit}` }, nextSegment: nextAfterMinute, freshNext: true };
  }

  if (fresh) {
    if (digit >= '6') {
      return { draft: { ...draft, second: `0${digit}` }, nextSegment: 'second', freshNext: true };
    }
    return { draft: { ...draft, second: digit }, nextSegment: 'second', freshNext: false };
  }
  const two = `${draft.second}${digit}`;
  if (Number(two) <= 59) {
    return { draft: { ...draft, second: two }, nextSegment: 'second', freshNext: true };
  }
  return { draft: { ...draft, second: `0${digit}` }, nextSegment: 'second', freshNext: true };
}

export function stepTimeSegment(
  draft: TimeSegmentDraft,
  segment: TimeSegment,
  delta: 1 | -1,
  includeSeconds: boolean,
  fallbackNow = '00:00:00',
): TimeSegmentDraft {
  const fallback = draftFromTimeValue(fallbackNow, true);
  if (segment === 'hour') {
    const current = draft.hour ? Number(draft.hour) : Number(fallback.hour) || 0;
    const next = draft.hour ? (current + delta + 24) % 24 : current;
    return { ...draft, hour: pad2(next) };
  }
  if (segment === 'minute') {
    const current = draft.minute ? Number(draft.minute) : Number(fallback.minute) || 0;
    const next = draft.minute ? (current + delta + 60) % 60 : current;
    return { ...draft, minute: pad2(next) };
  }
  if (!includeSeconds) return draft;
  const current = draft.second ? Number(draft.second) : Number(fallback.second) || 0;
  const next = draft.second ? (current + delta + 60) % 60 : current;
  return { ...draft, second: pad2(next) };
}

export function clearTimeSegment(draft: TimeSegmentDraft, segment: TimeSegment): TimeSegmentDraft {
  return { ...draft, [segment]: '' };
}

export function formatTimeSegmentDisplay(draft: TimeSegmentDraft, segment: TimeSegment): string {
  if (segment === 'hour') return draft.hour ? pad2(draft.hour) : 'HH';
  if (segment === 'minute') return draft.minute ? pad2(draft.minute) : 'MM';
  return draft.second ? pad2(draft.second) : 'SS';
}

export function normalizeTimeText(raw: string, includeSeconds: boolean): string | null {
  const trimmed = raw.trim();
  const colon = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(trimmed);
  if (colon) {
    const hour = Number(colon[1]);
    const minute = Number(colon[2]);
    const second = colon[3] !== undefined ? Number(colon[3]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return null;
    return includeSeconds ? `${pad2(hour)}:${pad2(minute)}:${pad2(second)}` : `${pad2(hour)}:${pad2(minute)}`;
  }
  const compact = /^(\d{2})(\d{2})(\d{2})?$/.exec(trimmed);
  if (compact) {
    const hour = Number(compact[1]);
    const minute = Number(compact[2]);
    const second = compact[3] !== undefined ? Number(compact[3]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return null;
    return includeSeconds ? `${pad2(hour)}:${pad2(minute)}:${pad2(second)}` : `${pad2(hour)}:${pad2(minute)}`;
  }
  return null;
}
