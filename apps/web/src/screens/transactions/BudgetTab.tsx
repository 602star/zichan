import { D, localToday, type BudgetCategory } from '@zichan/core';
import { money } from '../../format.js';
import type { buildBudgetMonth } from '../../selectors/transactions.js';
import { CalendarDatePicker } from '../../ui/CalendarDatePicker.js';
import { primaryCls } from './shared.js';

export type BudgetMonthRow = ReturnType<typeof buildBudgetMonth>[number];

export interface BudgetYearRow {
  month: string;
  rows: BudgetMonthRow[];
  planned: ReturnType<typeof D>;
  actual: ReturnType<typeof D>;
}

export interface BudgetTabProps {
  budgetView: 'month' | 'year';
  budgetMonth: string;
  reportCurrencyCode: string;
  compactView: boolean;
  budgetRows: BudgetMonthRow[];
  budgetYearRows: BudgetYearRow[];
  budgetCategories: BudgetCategory[];
  onBudgetViewChange: (view: 'month' | 'year') => void;
  onBudgetMonthChange: (month: string) => void;
  onEditBudget: (budget: BudgetCategory | 'new') => void;
  onOpenBudgetDetail: (key: string) => void;
}

export function BudgetTab({
  budgetView,
  budgetMonth,
  reportCurrencyCode,
  compactView,
  budgetRows,
  budgetYearRows,
  budgetCategories,
  onBudgetViewChange,
  onBudgetMonthChange,
  onEditBudget,
  onOpenBudgetDetail,
}: BudgetTabProps) {
  const budgetTotalsKnown = budgetRows.length > 0 && budgetRows.every((row) => row.conversionKnown);
  const budgetTotalAvailable = budgetTotalsKnown ? budgetRows.reduce((sum, row) => sum.plus(row.available), D(0)) : D(0);
  const budgetTotalActual = budgetTotalsKnown ? budgetRows.reduce((sum, row) => sum.plus(row.actual), D(0)) : D(0);
  const budgetTotalRemaining = budgetTotalAvailable.minus(budgetTotalActual);
  const budgetTotalRatio = budgetTotalAvailable.gt(0) ? budgetTotalActual.div(budgetTotalAvailable).toNumber() : 0;
  const budgetTotalOver = budgetTotalActual.gt(budgetTotalAvailable);

  return (
    <div className="zc-card">
      <div className="zc-responsive-header zc-budget-header zc-tx-head zc-tx-head--budget">
        <div>
          <div className="zc-tx-title">{budgetView === 'year' ? `${budgetMonth.slice(0, 4)} 年度预算` : `${budgetMonth} 分类预算`}</div>
          {!compactView && <div className="zc-tx-subtitle zc-tx-subtitle--lg">预算冻结创建时币种，统一折算为 {reportCurrencyCode}；拆分交易进入对应二级分类。</div>}
        </div>
        <div className="zc-budget-controls zc-tx-controls-end">
          <div className="zc-segmented" role="tablist" aria-label="预算周期视图">
            <button type="button" role="tab" aria-selected={budgetView === 'month'} onClick={() => onBudgetViewChange('month')} className={budgetView === 'month' ? 'is-active' : undefined}>月份</button>
            <button type="button" role="tab" aria-selected={budgetView === 'year'} onClick={() => onBudgetViewChange('year')} className={budgetView === 'year' ? 'is-active' : undefined}>年度</button>
          </div>
          {budgetView === 'year'
            ? <CalendarDatePicker granularity="year" required label="预算年度" value={budgetMonth.slice(0, 4)} onChange={(year) => onBudgetMonthChange(`${year || localToday().slice(0, 4)}-${budgetMonth.slice(5, 7) || '01'}`)} />
            : <CalendarDatePicker granularity="month" required label="预算月份" value={budgetMonth} onChange={(next) => { if (next) onBudgetMonthChange(next); }} />}
          <button onClick={() => onEditBudget('new')} className={primaryCls}>+ 预算</button>
        </div>
      </div>
      {budgetView === 'month' && budgetTotalsKnown && (
        <div className="zc-budget-summary" aria-label="本月总预算汇总">
          <div className="zc-budget-summary-head">
            <span className="zc-budget-summary-label">本月总预算 · {budgetRows.length} 项</span>
            <strong className={budgetTotalOver ? 'zc-tx-budget-over' : 'zc-tx-budget-ok'}>
              {budgetTotalOver ? `超支 ${money(budgetTotalRemaining.abs())}` : `剩余 ${money(budgetTotalRemaining)}`}
            </strong>
          </div>
          <div className="zc-budget-bar">
            <div className={`zc-tx-budget-fill${budgetTotalOver ? ' is-over' : ''}`} style={{ width: `${Math.min(100, Math.max(budgetTotalActual.gt(0) ? 3 : 0, budgetTotalRatio * 100))}%` }} />
          </div>
          <div className="zc-budget-summary-meta">
            <span>已用 {money(budgetTotalActual)}</span>
            <span>可用 {money(budgetTotalAvailable)}</span>
          </div>
        </div>
      )}
      {budgetView === 'year' ? (
        <div className="zc-budget-grid is-year">
          {budgetYearRows.map((row) => (
            <button key={row.month} onClick={() => { onBudgetMonthChange(row.month); onBudgetViewChange('month'); }} className="zc-budget-row">
              <div className="zc-tx-budget-year-head"><b>{Number(row.month.slice(5))} 月</b><span className="zc-tx-budget-year-count">{row.rows.length} 项</span></div>
              <div className={`zc-tx-budget-year-plan${compactView ? ' is-compact' : ''}`}>预算 {money(row.planned)}</div>
              <div className={`zc-tx-budget-year-actual${row.actual.gt(row.planned) ? ' is-over' : ''}`}>实际 {money(row.actual)}</div>
            </button>
          ))}
        </div>
      ) : (
        <div className="zc-budget-grid zc-tx-budget-grid-two">
          {budgetRows.map((b) => {
            const hasCarry = !D(b.carryIn).isZero() || !D(b.carryOut).isZero();
            return (
              <button key={b.id ?? b.category} onClick={() => compactView ? onOpenBudgetDetail(b.id ?? b.category) : onEditBudget(budgetCategories.find((x) => x.id === b.id) ?? 'new')} className="zc-budget-row">
                <div className="zc-tx-budget-row-head">
                  <span>{b.label}</span>
                  <span className={b.over ? 'zc-tx-budget-over' : b.conversionKnown ? 'zc-tx-budget-ok' : 'zc-tx-budget-warn'}>{b.conversionKnown ? money(b.remaining) : '未折算'}</span>
                </div>
                <div className="zc-budget-bar">
                  <div className={`zc-tx-budget-fill${b.over ? ' is-over' : ''}`} style={{ width: `${Math.min(100, Math.max(3, b.usedRatio * 100))}%` }} />
                </div>
                <div className="zc-tx-budget-row-meta">
                  {compactView
                    ? (b.conversionKnown
                      ? `已用 ${money(b.actual)} / ${money(b.available)}${hasCarry && !D(b.carryIn).isZero() ? ` · 结转 ${money(b.carryIn)}` : ''}`
                      : '缺少流水或预算币种汇率')
                    : `${b.conversionKnown ? `已用 ${money(b.actual)} / 可用 ${money(b.available)} · 上月结转 ${money(b.carryIn)} · 下月 ${money(b.carryOut)}` : '缺少流水或预算币种汇率'} · 原预算 ${b.plannedNative}`}
                </div>
              </button>
            );
          })}
          {budgetRows.length === 0 && <div className="zc-tx-budget-empty">该月份暂无预算</div>}
        </div>
      )}
    </div>
  );
}
