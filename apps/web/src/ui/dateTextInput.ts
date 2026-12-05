import { isValidDay } from '@zichan/core';

const pad2 = (value: string) => value.padStart(2, '0');

/** Parse a complete YYYY-MM-DD (or YYYY/MM/DD, YYYY.MM.DD, YYYYMMDD) string without prematurely matching partial dates like 2026-4-1. */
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

/** Normalize user-typed date text on blur or Enter, accepting single-digit month/day such as 2026-4-7. */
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
