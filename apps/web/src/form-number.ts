import { D, parseAmountExpression } from '@zichan/core';

/**
 * Gentle numeric normalization for pasted financial amounts and quantities.
 *
 * Converts full-width digits/signs/dots, strips surrounding spaces, leading
 * currency symbols, and grouping commas so pasted values like `¥1,234.50` or
 * `１２０．５` parse cleanly with Decimal.js. Non-numeric input is returned
 * trimmed so downstream validation still rejects it with a clear message.
 */
const FULLWIDTH_DIGITS = /[０-９]/g;
const LEADING_CURRENCY = /^(?:US\$|HK\$|NT\$|CA\$|AU\$|S\$|RMB|CNY|USD|EUR|GBP|JPY|HKD|TWD|[¥￥$€£₩])\s*/i;
const TRAILING_CURRENCY = /\s*(?:RMB|CNY|USD|EUR|GBP|JPY|HKD|TWD|[¥￥$€£₩元])$/i;
const GROUPED_DECIMAL = /^[+-]?(?:\d{1,3}(?:[,，_ ]\d{3})+|\d+)(?:\.\d*)?$/;
const EXPRESSION_OPERATOR = /[+＋－−—-]/;

export function parseAmountInput(
  raw: string | undefined,
  options: { allowZero?: boolean; allowEmpty?: boolean } = {},
): { ok: true; netAmount: string; expression?: string } | { ok: false; error: string } {
  const text = (raw ?? '').trim();
  if (!text) {
    if (options.allowEmpty) return { ok: true, netAmount: '' };
    if (options.allowZero) return { ok: true, netAmount: '0' };
    return { ok: false, error: '请输入金额' };
  }
  if (EXPRESSION_OPERATOR.test(text)) {
    const parsed = parseAmountExpression(text, { trackSubsidy: true });
    return parsed.ok ? { ok: true, netAmount: parsed.netAmount, expression: parsed.expression } : parsed;
  }
  try {
    const value = D(sanitizeNumericInput(text));
    if (value.isNaN() || !value.isFinite()) return { ok: false, error: '金额格式无效，请检查数字与小数点' };
    return { ok: true, netAmount: value.toString() };
  } catch {
    return { ok: false, error: '金额格式无效，请检查数字与小数点' };
  }
}

export function amountExpressionSummary(
  expression: string | undefined,
  options: { inflow?: boolean } = {},
): string | undefined {
  if (!expression?.trim()) return undefined;
  const parsed = parseAmountExpression(expression, { trackSubsidy: true });
  if (!parsed.ok || !parsed.expression) return undefined;
  if (parsed.grossAmount && parsed.subsidyAmount) {
    return options.inflow
      ? `应得 ${parsed.grossAmount} · 扣减 ${parsed.subsidyAmount}（${parsed.expression}）`
      : `应付 ${parsed.grossAmount} · 补贴 ${parsed.subsidyAmount}（${parsed.expression}）`;
  }
  return `算式 ${parsed.expression}`;
}

export function amountExpressionHint(
  raw: string | undefined,
  options: { inflow?: boolean; fallback?: string } = {},
): string | undefined {
  const text = raw ?? '';
  if (!EXPRESSION_OPERATOR.test(text)) return options.fallback;
  const parsed = parseAmountExpression(text, { trackSubsidy: true });
  if (!parsed.ok) return parsed.error;
  if (parsed.grossAmount && parsed.subsidyAmount) {
    return options.inflow
      ? `实收 ${parsed.netAmount} · 应得 ${parsed.grossAmount} · 扣减 ${parsed.subsidyAmount}`
      : `实付 ${parsed.netAmount} · 应付 ${parsed.grossAmount} · 补贴 ${parsed.subsidyAmount}`;
  }
  return options.inflow ? `实收 ${parsed.netAmount}` : `实付 ${parsed.netAmount}`;
}

export function sanitizeNumericInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let normalized = trimmed
    .replace(FULLWIDTH_DIGITS, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[．。]/g, '.')
    .replace(/[－−—]/g, '-')
    .replace(/＋/g, '+');
  // Preserve leading sign if it precedes the currency symbol (e.g. -¥1,200).
  const signMatch = normalized.match(/^([+-])\s*/);
  const leadingSign = signMatch ? signMatch[1]! : '';
  const unsigned = signMatch ? normalized.slice(signMatch[0].length) : normalized;
  const withoutCurrency = unsigned
    .replace(LEADING_CURRENCY, '')
    .replace(TRAILING_CURRENCY, '')
    .trim();
  const candidate = `${leadingSign}${withoutCurrency}`;
  if (GROUPED_DECIMAL.test(candidate)) {
    return candidate.replace(/[,，_ ]/g, '');
  }
  return candidate;
}
