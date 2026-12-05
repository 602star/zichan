import { useMemo, type ReactNode } from 'react';
import { D } from '@zichan/core';
import type { Snapshot } from '../../db/snapshot.js';
import { money, signedMoney } from '../../format.js';
import { selectBase, td as tdStyle, th as thStyle } from '../../ui/styles.js';
import { ChartLegend, CompositionDonut, TrendBars, type ChartSlice } from '../../ui/charts.js';
import { CATEGORY_COLORS, OTHER_CATEGORY_COLOR } from '../../theme.js';
import { categoryLabel, categoryName, rootCategoryId } from '../../transactionMeta.js';
import type { buildTransactions } from '../../selectors/transactions.js';
import type { CategoryDrill } from './shared.js';

const TREND_WINDOWS: readonly (readonly [3 | 6 | 12, string])[] = [[3, '近 3 个月'], [6, '近 6 个月'], [12, '近 12 个月']];

/**
 * 全部流水趋势。
 *
 * 口径写进标题而不是留在代码里：趋势读的是**无筛选**汇总（与「本月支出」
 * KPI 同一个读），所以用户设了筛选、发现柱子不动时必须一眼看出是设计而非 bug。
 * 旧版本只写「近 6 个月趋势」，没任何地方说它不跟筛选。
 */
export function Trend(props: {
  vm: NonNullable<ReturnType<typeof buildTransactions>>;
  months: 3 | 6 | 12;
  onMonthsChange: (value: 3 | 6 | 12) => void;
  focus: string;
  onFocusChange: (key: string) => void;
}) {
  const { vm, months, onMonthsChange, focus, onFocusChange } = props;
  const buckets = vm.trend.map((row) => ({
    key: row.month,
    /* 12 个月时留「年-月」，否则只留月份：两者都是为了隔月也能认出来。 */
    label: months > 6 ? row.month.slice(2) : row.month.slice(5),
    detail: `${row.month} · 收入 ${money(row.income)} · 支出 ${money(row.expense)} · 净 ${signedMoney(row.net)}`,
    bars: [
      { label: '收入', value: Number(row.income), text: money(row.income), color: 'var(--positive)' },
      { label: '支出', value: Number(row.expense), text: money(row.expense), color: 'var(--negative)' },
    ],
  }));
  /* 默认停在最近一个月：它就是用户刚记完账要看的那一格。 */
  const focused = buckets.find((bucket) => bucket.key === focus) ?? buckets[buckets.length - 1];
  const tallest = buckets.flatMap((bucket) => bucket.bars.map((bar) => ({ ...bar, month: bucket.key })))
    .reduce<{ label: string; text: string; month: string; value: number } | null>(
      (top, bar) => (top === null || bar.value > top.value ? bar : top),
      null,
    );
  return (
    <div className="zc-card">
      <div className="zc-responsive-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 4 }}>
        <div style={{ fontSize: 'var(--fs-title)', fontWeight: 'var(--fw-bold)', minWidth: 0 }}>全部流水趋势 · 近 {months} 个月</div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
          <ChartLegend items={[{ label: '收入', color: 'var(--positive)' }, { label: '支出', color: 'var(--negative)' }]} />
          <select
            aria-label="趋势时间跨度"
            value={months}
            onChange={(event) => onMonthsChange(Number(event.target.value) as 3 | 6 | 12)}
            style={{ ...selectBase, width: 'auto' }}
          >
            {TREND_WINDOWS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
      </div>
      <div style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-tertiary)', marginBottom: 14 }}>
        全部流水口径，不随上方筛选变化{tallest ? ` · 峰值 ${tallest.text}（${tallest.month} ${tallest.label}）` : ''}
      </div>
      <TrendBars
        ariaLabel={`全部流水趋势，近 ${months} 个月`}
        buckets={buckets}
        selectedKey={focused?.key}
        onSelect={onFocusChange}
      />
      {focused && (
        <div aria-live="polite" style={{ marginTop: 10, fontSize: 'var(--fs-caption)', color: 'var(--text-secondary)' }}>
          {focused.detail}　<span style={{ color: 'var(--text-tertiary)' }}>点柱查看其他月份</span>
        </div>
      )}
    </div>
  );
}

/**
 * 本月支出构成：左环是全部一级板块，选中一段后右环画出那一个板块的二级细分。
 *
 * 口径是**本月、不跟筛选**：构成图跨分类聚合，如果跟着分类筛选，
 * 用户筛一个分类之后环里就只剩一段（100%），「钱花在哪里」就自我矛盾了。
 * 所以下钻不重画左环，只是把当前层级写在面包屑上、并给右环一个主题。
 *
 * 右环不是另算一遍：两项都来自同一个 selector（`vm.expenseComposition` 与
 * `vm.expenseChildren`），所以右环各段之和恒等于左环高亮那一段的金额，
 * 两个环不会各自说一套数。
 */
export function ExpenseCompositionCard(props: {
  vm: NonNullable<ReturnType<typeof buildTransactions>>;
  drill: CategoryDrill | null;
  /** 选中板块的显示名，由调用方给（它手里有分类目录）。 */
  parentLabel: string;
  filteredCount?: number;
  filteredBusy?: boolean;
  onViewRecords?: () => void;
  onSelectParent: (parent: string) => void;
  onSelectChild: (parent: string, child: string) => void;
}) {
  const { vm, drill, parentLabel, filteredCount, filteredBusy, onViewRecords, onSelectParent, onSelectChild } = props;
  const composition = vm.expenseComposition;
  /* 两个环共用这个装箱函数：分类色按**排名**取（主题里的 --cat-N），标签、金额、份额
     都照搬 selector 给的值——图表不自己算钱。 */
  const chartSlices = (rows: typeof composition.slices, others: typeof composition.others, onSelect?: (category: string) => void): ChartSlice[] => [
    ...rows.map((slice, index) => ({
      key: slice.category,
      label: slice.label,
      amountText: D(slice.amount).eq(0) ? `${money(slice.amount)} · 退款抵消` : money(slice.amount),
      weight: slice.weight,
      color: CATEGORY_COLORS[index % CATEGORY_COLORS.length] ?? OTHER_CATEGORY_COLOR,
      onSelect: onSelect ? () => onSelect(slice.category) : undefined,
    })),
    ...(others.count > 0
      ? [{
        key: '__other__',
        label: `其他 ${others.count} 类`,
        amountText: money(others.amount),
        weight: others.weight,
        color: OTHER_CATEGORY_COLOR,
      }]
      : []),
  ];
  const parent = drill?.parent ?? '';
  const child = drill?.child ?? '';
  const children = parent ? vm.expenseChildren[parent] : undefined;
  return (
    <div className="zc-card">
      <div className="zc-responsive-header" style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <div style={{ fontSize: 'var(--fs-title)', fontWeight: 'var(--fw-bold)' }}>本月支出构成</div>
          <div style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-tertiary)', marginTop: 3, marginBottom: 14 }}>
            {composition.slices.length === 0
              ? '不随上方筛选变化'
              : parent
                ? `左环是本月全部板块；右环是「${parentLabel}」的细分。点细分只看那一项，再点退回上一层`
                : '点一段：看这个板块的细分，流水只显示它本月的支出；再点同一段取消'}
          </div>
        </div>
        {parent && onViewRecords && (
          <button type="button" className="zc-btn zc-btn--sm" style={{ flexShrink: 0 }} onClick={onViewRecords}>
            {filteredBusy ? '查看筛选后的流水' : `查看筛选后的流水（${filteredCount ?? 0} 笔）`}
          </button>
        )}
      </div>
      <div className="zc-chart-pair">
        <CompositionDonut
          ariaLabel={`${vm.month} 本月支出构成（一级分类）`}
          totalText={money(composition.total)}
          totalCaption="本月支出"
          selectedKey={parent || undefined}
          testId="composition-parent"
          slices={chartSlices(composition.slices, composition.others, onSelectParent)}
        />
        {parent && children ? (
          <CompositionDonut
            ariaLabel={`${parentLabel} 的二级构成`}
            totalText={money(children.total)}
            totalCaption={parentLabel}
            selectedKey={child || undefined}
            emptyText="这个板块本月还没有可归类的支出"
            testId="composition-children"
            slices={chartSlices(children.slices, children.others, (category) => onSelectChild(parent, category))}
          />
        ) : composition.slices.length > 0 ? (
          <div className="zc-chart-drill-placeholder">
            <strong>二级分类细分</strong>
            <span>点击左侧任一板块，在此查看该板块的二级分类占比与明细。</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function Table(props: { headers: string[]; children: ReactNode }) {
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{props.headers.map((h) => <th key={h} style={thStyle}>{h}</th>)}</tr></thead>
        <tbody>{props.children}</tbody>
      </table>
    </div>
  );
}

export function Kpi({ label, value, sub, tone }: { label: string; value: string; sub: string; tone: string }) {
  return (
    <>
      <div className="zc-summary-kpi-label">{label}</div>
      <div className="zc-summary-kpi-value" style={{ color: tone }}>{value}</div>
      <div className="zc-summary-kpi-sub">{sub}</div>
    </>
  );
}

