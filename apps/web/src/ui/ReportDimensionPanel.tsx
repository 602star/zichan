import { D } from '@zichan/core';
import type { TransactionReportDimension } from '@zichan/db';
import { DIMENSION_LABELS, type DimensionBreakdownItem, type DimensionBreakdownVM } from '../selectors/report-dimensions.js';
import { RankBars } from './charts.js';
import { th as thStyle, td as tdStyle } from './styles.js';

export function ReportDimensionPanel({
  dimension,
  breakdown,
  busy,
  error,
  formatAmount,
  formatSignedAmount,
  onDrillItem,
}: {
  dimension: TransactionReportDimension;
  breakdown: DimensionBreakdownVM | null;
  busy: boolean;
  error: string;
  formatAmount: (value: string) => string;
  formatSignedAmount: (value: string) => string;
  onDrillItem: (item: DimensionBreakdownItem) => void;
}) {
  const dimLabel = DIMENSION_LABELS[dimension];

  if (error) {
    return (
      <div role="alert" className="zc-alert is-danger">
        按{dimLabel}统计读取失败：{error}
      </div>
    );
  }

  if (busy && !breakdown) {
    return (
      <div className="zc-card" style={{ color: 'var(--text-tertiary)', fontSize: 'var(--fs-caption)' }}>
        正在按{dimLabel}汇总流水…
      </div>
    );
  }

  const items = breakdown?.items ?? [];
  const expenseItems = items.filter((item) => D(item.expense).gt(0)).slice(0, 10);
  const maxExpense = expenseItems.length > 0 ? D(expenseItems[0]!.expense) : D(0);
  const expenseRankRows = expenseItems.map((item) => ({
    key: `${item.keyKind}:${item.dimensionKey}`,
    label: item.displayLabel,
    heightRatio: maxExpense.gt(0) ? Number(D(item.expense).div(maxExpense).toDecimalPlaces(4).toString()) : 0,
    text: `${formatAmount(item.expense)} (${item.expenseShare.toFixed(1)}%)`,
    color: item.keyKind === 'empty' ? 'var(--text-tertiary)' : 'var(--accent)',
    onSelect: () => onDrillItem(item),
  }));

  return (
    <>
      {dimension === 'tag' && (
        <div className="zc-card is-tight" style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-secondary)' }}>
          单笔流水可含多个标签，各标签金额可能重叠，不等于总支出之和；占比以本期总支出为分母。分组标签显示为「分组 / 标签名」。
        </div>
      )}

      {expenseRankRows.length > 0 && (
        <div className="zc-card">
          <div style={{ fontSize: 'var(--fs-title)', fontWeight: 'var(--fw-bold)', marginBottom: 12 }}>
            按{dimLabel}支出排行{items.length > 10 ? '（前 10）' : ''}
          </div>
          <RankBars ariaLabel={`按${dimLabel}支出排行`} rows={expenseRankRows} />
        </div>
      )}

      <div className="zc-card is-flush">
        <div style={{ overflowX: 'auto' }}>
          <table className="zc-card-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={thStyle}>{dimLabel}</th>
                <th style={thStyle}>笔数</th>
                <th style={thStyle}>支出</th>
                <th style={thStyle}>收入</th>
                <th style={thStyle}>净额</th>
                <th style={thStyle}>支出占比</th>
                <th style={thStyle}></th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr
                  key={`${item.keyKind}:${item.dimensionKey}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => onDrillItem(item)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    onDrillItem(item);
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  <td data-label={dimLabel} style={{ ...tdStyle, fontWeight: 'var(--fw-semibold)' }}>
                    {item.displayLabel}
                  </td>
                  <td data-label="笔数" style={tdStyle}>{item.count}</td>
                  <td data-label="支出" style={{ ...tdStyle, color: D(item.expense).gt(0) ? 'var(--negative)' : 'var(--text-tertiary)' }}>
                    {D(item.expense).gt(0) ? formatAmount(item.expense) : '—'}
                  </td>
                  <td data-label="收入" style={{ ...tdStyle, color: D(item.income).gt(0) ? 'var(--positive)' : 'var(--text-tertiary)' }}>
                    {D(item.income).gt(0) ? formatAmount(item.income) : '—'}
                  </td>
                  <td data-label="净额" style={tdStyle}>{formatSignedAmount(item.net)}</td>
                  <td data-label="支出占比" style={tdStyle}>{item.expenseShare.toFixed(1)}%</td>
                  <td style={{ ...tdStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <span style={{ color: 'var(--accent)', fontSize: 'var(--fs-meta)', fontWeight: 'var(--fw-medium)' }}>
                      查看流水 →
                    </span>
                  </td>
                </tr>
              ))}
              {items.length === 0 && (
                <tr>
                  <td className="zc-card-table-empty" style={{ ...tdStyle, color: 'var(--text-tertiary)' }} colSpan={7}>
                    该时间范围内暂无数据
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
