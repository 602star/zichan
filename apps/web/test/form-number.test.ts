import { describe, expect, it } from 'vitest';
import { amountExpressionHint, parseAmountInput, sanitizeNumericInput } from '../src/form-number.js';
import { holdingUnitPrice } from '../src/screens/HoldingPriceModal.js';

describe('sanitizeNumericInput', () => {
  it('cleans grouping commas, spaces, and currency prefixes/suffixes', () => {
    expect(sanitizeNumericInput('  1,234.50 ')).toBe('1234.50');
    expect(sanitizeNumericInput('¥1,234.50')).toBe('1234.50');
    expect(sanitizeNumericInput('US$ 9,800')).toBe('9800');
    expect(sanitizeNumericInput('-¥1,200.50')).toBe('-1200.50');
    expect(sanitizeNumericInput('500元')).toBe('500');
    expect(sanitizeNumericInput('1,000,000')).toBe('1000000');
  });

  it('normalizes full-width digits, decimal dots, and signs', () => {
    expect(sanitizeNumericInput('１２３．４５')).toBe('123.45');
    expect(sanitizeNumericInput('１，２３４。５')).toBe('1234.5');
    expect(sanitizeNumericInput('－８８．５')).toBe('-88.5');
  });

  it('preserves +/- expressions intact for parseAmountExpression breakdown', () => {
    expect(sanitizeNumericInput('200-10-4')).toBe('200-10-4');
    expect(sanitizeNumericInput('２００－１０－４')).toBe('200-10-4');
  });

  it('keeps non-numeric text intact so validation reports an error', () => {
    expect(sanitizeNumericInput('abc')).toBe('abc');
    expect(sanitizeNumericInput('12,34')).toBe('12,34');
    expect(sanitizeNumericInput('   ')).toBe('');
  });

  it('works with holdingUnitPrice decimal calculations', () => {
    expect(holdingUnitPrice('¥1,200.00', 'total', '4')).toBe('300');
    expect(holdingUnitPrice('３００．５', 'unit', '4')).toBe('300.5');
  });

  it('parses +/- expressions and formats live preview hints for inflow and outflow', () => {
    expect(parseAmountInput('200-10-4')).toEqual({ ok: true, netAmount: '186', expression: '200-10-4' });
    expect(parseAmountInput('', { allowZero: true })).toEqual({ ok: true, netAmount: '0' });
    expect(parseAmountInput('', { allowEmpty: true })).toEqual({ ok: true, netAmount: '' });
    expect(parseAmountInput('200-').ok).toBe(false);
    expect(amountExpressionHint('200-10-4', { inflow: true })).toBe('实收 186 · 应得 200 · 扣减 14');
    expect(amountExpressionHint('200-10-4', { inflow: false })).toBe('实付 186 · 应付 200 · 补贴 14');
    expect(amountExpressionHint('200', { fallback: '默认提示' })).toBe('默认提示');
  });
});
