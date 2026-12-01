import { D } from './decimal.js';

export interface ParsedAmountExpression {
  ok: true;
  /** Final net amount (Decimal string, strictly > 0). */
  netAmount: string;
  /** Normalized expression when input contains '+' or '-', e.g. "20-1.37". */
  expression?: string;
  /** Payable / gross amount before payment subsidy (only when trackSubsidy and subtracted terms exist). */
  grossAmount?: string;
  /** Total subtracted subsidy/discount amount (only when trackSubsidy and subtracted terms exist). */
  subsidyAmount?: string;
}

export interface AmountExpressionError {
  ok: false;
  error: string;
}

export type AmountExpressionResult = ParsedAmountExpression | AmountExpressionError;

const FULLWIDTH_DIGITS = /[０-９]/g;
const CURRENCY_STRIP = /(?:US\$|HK\$|NT\$|CA\$|AU\$|S\$|RMB|CNY|USD|EUR|GBP|JPY|HKD|TWD|[¥￥$€£₩元])/gi;
const TERM_NUMBER = /^\d+(?:\.\d+)?$/;

/**
 * Normalize a financial amount or +/- expression string without evaluating it.
 * Converts full-width digits/dots/signs and removes currency symbols and grouping commas.
 */
export function normalizeAmountExpressionInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return trimmed
    .replace(FULLWIDTH_DIGITS, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[．。]/g, '.')
    .replace(/[－−—]/g, '-')
    .replace(/＋/g, '+')
    .replace(CURRENCY_STRIP, '')
    .replace(/[,，_]/g, '')
    .replace(/\s+/g, '');
}

/**
 * Parse and evaluate a positive amount or +/- expression using Decimal.js.
 *
 * Examples (with trackSubsidy: true):
 * - "18.63" -> { netAmount: "18.63" }
 * - "20-1.37" -> { netAmount: "18.63", expression: "20-1.37", grossAmount: "20", subsidyAmount: "1.37" }
 * - "20-1-0.37" -> { netAmount: "18.63", expression: "20-1-0.37", grossAmount: "20", subsidyAmount: "1.37" }
 * - "12+8" -> { netAmount: "20", expression: "12+8" }
 */
export function parseAmountExpression(
  raw: string,
  options: { trackSubsidy?: boolean } = {},
): AmountExpressionResult {
  const normalized = normalizeAmountExpressionInput(raw);
  if (!normalized) return { ok: false, error: '请输入金额' };

  if (/[^0-9.+-]/.test(normalized)) {
    return { ok: false, error: '金额仅支持数字以及 +、- 符号' };
  }

  // Strip a single optional leading '+' (e.g. "+20-1.37"). Leading '-' is invalid because the first term must be positive.
  const body = normalized.startsWith('+') ? normalized.slice(1) : normalized;
  if (!body || body.startsWith('-') || body.endsWith('+') || body.endsWith('-')) {
    return { ok: false, error: '算式不完整，请检查 +、- 符号' };
  }

  const tokens: Array<{ sign: '+' | '-'; raw: string }> = [];
  let sign: '+' | '-' = '+';
  let start = 0;

  for (let i = 0; i <= body.length; i += 1) {
    const ch = body[i];
    if (i === body.length || ch === '+' || ch === '-') {
      const part = body.slice(start, i);
      if (!part || !TERM_NUMBER.test(part)) {
        return { ok: false, error: '金额格式无效，请检查数字与小数点' };
      }
      tokens.push({ sign, raw: part });
      if (ch === '+' || ch === '-') {
        sign = ch;
        start = i + 1;
      }
    }
  }

  if (tokens.length === 0) return { ok: false, error: '请输入金额' };

  let positiveSum = D(0);
  let negativeSum = D(0);
  const canonicalParts: string[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    const value = D(token.raw);
    if (value.isNaN() || !value.isFinite()) {
      return { ok: false, error: '金额格式无效' };
    }
    if (token.sign === '+') positiveSum = positiveSum.plus(value);
    else negativeSum = negativeSum.plus(value);
    const cleaned = value.toFixed();
    canonicalParts.push(i === 0 ? cleaned : `${token.sign}${cleaned}`);
  }

  const net = positiveSum.minus(negativeSum);
  if (net.lte(0)) {
    return { ok: false, error: '实付金额必须大于 0' };
  }

  const hasOperator = tokens.length > 1;
  const result: ParsedAmountExpression = {
    ok: true,
    netAmount: net.toFixed(),
  };

  if (hasOperator) {
    result.expression = canonicalParts.join('');
    if (options.trackSubsidy && negativeSum.gt(0) && positiveSum.gt(0)) {
      result.grossAmount = positiveSum.toFixed();
      result.subsidyAmount = negativeSum.toFixed();
    }
  }

  return result;
}
