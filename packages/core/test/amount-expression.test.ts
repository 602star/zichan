import { describe, expect, it } from 'vitest';
import { normalizeAmountExpressionInput, parseAmountExpression } from '../src/amount-expression.js';

describe('金额算式解析', () => {
  it('解析单个正数金额时不产生算式和补贴字段', () => {
    expect(parseAmountExpression('18.63', { trackSubsidy: true })).toEqual({
      ok: true,
      netAmount: '18.63',
    });
    expect(parseAmountExpression('¥1,200.50元', { trackSubsidy: true })).toEqual({
      ok: true,
      netAmount: '1200.5',
    });
  });

  it('支出含减项时精确计算实付、应付和补贴（使用 Decimal.js，无浮点误差）', () => {
    expect(parseAmountExpression('20-1.37', { trackSubsidy: true })).toEqual({
      ok: true,
      netAmount: '18.63',
      expression: '20-1.37',
      grossAmount: '20',
      subsidyAmount: '1.37',
    });
    expect(parseAmountExpression(' 20 － 1 － 0.37 ', { trackSubsidy: true })).toEqual({
      ok: true,
      netAmount: '18.63',
      expression: '20-1-0.37',
      grossAmount: '20',
      subsidyAmount: '1.37',
    });
    expect(parseAmountExpression('12＋8－1.5', { trackSubsidy: true })).toEqual({
      ok: true,
      netAmount: '18.5',
      expression: '12+8-1.5',
      grossAmount: '20',
      subsidyAmount: '1.5',
    });
  });

  it('纯加法或非支出不误标为补贴，仅保留规范算式', () => {
    expect(parseAmountExpression('12+8', { trackSubsidy: true })).toEqual({
      ok: true,
      netAmount: '20',
      expression: '12+8',
    });
    expect(parseAmountExpression('5000-200', { trackSubsidy: false })).toEqual({
      ok: true,
      netAmount: '4800',
      expression: '5000-200',
    });
  });

  it('拒绝非法字符、乘除符号、不完整算式及非正数结果', () => {
    expect(parseAmountExpression('').ok).toBe(false);
    expect(parseAmountExpression('0').ok).toBe(false);
    expect(parseAmountExpression('20-20').ok).toBe(false);
    expect(parseAmountExpression('20-25').ok).toBe(false);
    expect(parseAmountExpression('20-').ok).toBe(false);
    expect(parseAmountExpression('-20').ok).toBe(false);
    expect(parseAmountExpression('20--1').ok).toBe(false);
    expect(parseAmountExpression('20*2').ok).toBe(false);
    expect(parseAmountExpression('20/2').ok).toBe(false);
    expect(normalizeAmountExpressionInput('２０－１．３７')).toBe('20-1.37');
  });
});
