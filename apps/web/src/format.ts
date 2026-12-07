import { D, round, type Numeric } from '@zichan/core';

/** Base-currency display symbol, updated when the settlement currency changes. */
const BASE = { symbol: '£' };
export function setBaseSymbol(symbol: string): void {
  BASE.symbol = symbol || '£';
}

/** Group a fixed decimal string without coercing it through a JS number. */
function groupFixedDecimal(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [integer = '0', fraction] = unsigned.split('.');
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}${fraction === undefined ? '' : `.${fraction}`}`;
}

/** Format a base-currency amount, e.g. money(1281.07) => "£1,281.07". */
export function money(v: Numeric, symbol = BASE.symbol, decimals = 2): string {
  return `${symbol}${groupFixedDecimal(round(D(v).abs(), decimals))}`;
}

/** Base-currency amount that preserves a leading − (U+2212) when negative, without prefixing + on positive values. */
export function netMoney(v: Numeric, symbol = BASE.symbol, decimals = 2): string {
  const d = D(v);
  return `${d.isNegative() && !d.isZero() ? '−' : ''}${money(d, symbol, decimals)}`;
}

/** Signed base-currency amount with a leading + / − (minus is U+2212). */
export function signedMoney(v: Numeric, symbol = BASE.symbol, decimals = 2): string {
  const d = D(v);
  // decimal.js isPositive() is true for +0, so check zero explicitly.
  const sign = d.isZero() ? '' : d.isPositive() ? '+' : '−';
  return sign + money(d, symbol, decimals);
}

/** Format a plain number with grouping to `decimals` places. */
export function num(v: Numeric, decimals = 2): string {
  return groupFixedDecimal(round(v, decimals));
}

/** Format a crypto/asset amount, trimming trailing zeros but keeping precision. */
export function amount(v: Numeric, decimals = 8): string {
  return D(v).toDecimalPlaces(decimals).toFixed().replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

/** Rates and unit prices need significant digits, including very small values. */
export function significant(v: Numeric, digits = 8): string {
  return groupFixedDecimal(D(v).toSignificantDigits(digits).toFixed());
}

/** Percent from a 0..1 weight, e.g. pct(0.164) => "16.4%". */
export function pct(weight: Numeric, decimals = 1): string {
  return `${num(D(weight).times(100), decimals)}%`;
}

/** Format an instant or Date as canonical local `YYYY-MM-DD HH:mm:ss` (24-hour, no locale slash/AM-PM variance). */
export function formatDateTime(
  value: string | number | Date | null | undefined,
  options?: { seconds?: boolean; timeZone?: string },
): string {
  if (value === null || value === undefined || value === '') return '';
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return typeof value === 'string' ? value : '';
  const seconds = options?.seconds ?? true;
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
    hour12: false,
    timeZone: options?.timeZone,
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  const rawHour = pick('hour');
  const hour = rawHour === '24' ? '00' : rawHour;
  const datePart = `${pick('year')}-${pick('month')}-${pick('day')}`;
  const timePart = seconds ? `${hour}:${pick('minute')}:${pick('second')}` : `${hour}:${pick('minute')}`;
  return `${datePart} ${timePart}`;
}
