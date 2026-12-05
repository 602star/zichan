import { Fragment, useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { ChevronDown, Copy, FileText, MoreHorizontal, Pencil, Undo2 } from 'lucide-react';
import { D, localToday, type Transaction } from '@zichan/core';
import type { RefundRowSummary } from '@zichan/db';
import { money, num, signedMoney } from '../../format.js';
import { amountColor } from '../../ui/styles.js';
import type { buildTransactions } from '../../selectors/transactions.js';
import { isRecentTransactionDay } from '../../transaction-browse-range.js';
import { useCompactView } from '../../ui/useCompactView.js';
import { ActionSheet } from '../../ui/ActionSheet.js';
import { CardFact } from '../../ui/Card.js';
import { useRecordGestures } from '../../ui/useRecordGestures.js';
import { Kpi } from './TransactionCharts.js';

export function SummaryGrid({ vm, usesAccounts }: { vm: NonNullable<ReturnType<typeof buildTransactions>>; usesAccounts: boolean }) {
  const compact = useCompactView();
  if (!compact) return <div className="zc-transaction-summary-grid has-accounts is-query-summary" role="group" aria-label="当前范围收支摘要">
    <div className="zc-transaction-summary-metric"><Kpi label="当前范围收入" value={money(vm.filteredIncome)} tone="var(--positive)" sub="转账不计入收入" /></div>
    <div className="zc-transaction-summary-metric"><Kpi label="当前范围支出" value={money(vm.filteredExpense)} tone="var(--negative)" sub="按既有退款归属口径" /></div>
    <div className="zc-transaction-summary-metric"><Kpi label="当前范围结余" value={signedMoney(vm.filteredNet)} tone={D(vm.filteredNet).gte(0) ? 'var(--positive)' : 'var(--negative)'} sub={`${vm.count} 条 · ${vm.reportCurrencyCode}`} /></div>
  </div>;
  if (!usesAccounts) {
    return (
      <div className="zc-transaction-summary-grid is-simple" role="group" aria-label="当前范围支出摘要">
        <div className="zc-transaction-summary-metric"><Kpi label="当前支出" value={money(vm.filteredExpense)} tone="var(--negative)" sub="" /></div>
        <div className="zc-transaction-summary-metric"><Kpi label="笔数" value={`${vm.count} 笔`} tone="var(--fg)" sub="" /></div>
      </div>
    );
  }
  return (
    <div className="zc-transaction-summary-grid is-mobile-strip" role="group" aria-label="当前范围收支摘要">
      <div className="zc-transaction-summary-metric"><Kpi label="支出" value={money(vm.filteredExpense)} tone="var(--negative)" sub="" /></div>
      <div className="zc-transaction-summary-metric"><Kpi label="收入" value={money(vm.filteredIncome)} tone="var(--positive)" sub="" /></div>
      <div className="zc-transaction-summary-metric"><Kpi label="结余" value={signedMoney(vm.filteredNet)} tone={D(vm.filteredNet).gte(0) ? 'var(--positive)' : 'var(--negative)'} sub="" /></div>
    </div>
  );
}

export function TransactionList({ resetKey, vm, revealMatches, initialDetailId, onEdit, onDuplicate, onRefund, refundRemaining, refundsFor, onManageRefunds, assetCode, usesAccounts, tagName, locationName, attachmentCount, selectedIds, setSelectedIds }: {
  resetKey: string;
  vm: NonNullable<ReturnType<typeof buildTransactions>>;
  revealMatches: boolean;
  initialDetailId?: string;
  onEdit: (tx: Transaction) => void;
  onDuplicate?: (tx: Transaction) => void;
  onRefund: (tx: Transaction) => void;
  refundRemaining: (tx: Transaction) => string;
  refundsFor: (tx: Transaction) => RefundRowSummary[];
  onManageRefunds: (tx: Transaction) => void;
  assetCode: (assetId: string) => string;
  usesAccounts: boolean;
  tagName: (id: string) => string;
  locationName: (tx: Transaction) => string | undefined;
  attachmentCount: (tx: Transaction) => number;
  selectedIds?: string[];
  setSelectedIds?: Dispatch<SetStateAction<string[]>>;
}) {
  const selected = new Set(selectedIds ?? []);
  const toggle = (id: string) => setSelectedIds?.((ids) => ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  const compact = useCompactView();
  const dayId = useId();
  const [listState, setListState] = useState<{
    key: string;
    dayMode: 'recent' | 'all' | 'none';
    dayOverrides: Record<string, boolean>;
  }>(() => ({ key: resetKey, dayMode: revealMatches ? 'all' : 'recent', dayOverrides: {} }));
  const dayMode = listState.key === resetKey ? listState.dayMode : (revealMatches ? 'all' : 'recent');
  const dayOverrides = listState.key === resetKey ? listState.dayOverrides : {};
  const today = localToday();
  const previousCompact = useRef(compact);
  const [panel, setPanel] = useState<{ id: string; mode: 'detail' | 'actions' } | null>(null);
  const openedInitial = useRef('');
  useEffect(() => {
    if (initialDetailId && openedInitial.current !== initialDetailId && vm.items.some((item) => item.tx.id === initialDetailId)) {
      openedInitial.current = initialDetailId;
      setPanel({ id: initialDetailId, mode: 'detail' });
    }
  }, [initialDetailId, vm.items]);
  const gestures = useRecordGestures((id) => setPanel({ id, mode: 'actions' }), compact);
  const active = panel && vm.items.find((item) => item.tx.id === panel.id);
  const activeRefunds = active?.tx.type === 'expense' ? refundsFor(active.tx) : [];
  const activeRefunded = activeRefunds.reduce((total, refund) => total.plus(refund.appliedAmount), D(0));
  const closePanel = () => setPanel(null);
  const expandedDay = (group: typeof vm.groups[number]) => (
    Boolean(panel && group.items.some((item) => item.tx.id === panel.id))
      || (dayOverrides[group.key] ?? (dayMode === 'all' || (dayMode === 'recent' && ((vm.groups.length <= 2 && vm.count <= 10) || isRecentTransactionDay(group.key, today)))))
  );
  const setAllDays = (mode: 'all' | 'none') => { setPanel(null); setListState({ key: resetKey, dayMode: mode, dayOverrides: {} }); };
  const columns = () => <>
    <colgroup>
      {setSelectedIds && <col className="is-select" />}
      <col className="is-date" /><col className="is-category" /><col className="is-numeric" /><col />
      {usesAccounts && <col className="is-status" />}<col className="is-actions" />
    </colgroup>
    <thead><tr>
      {setSelectedIds && <th scope="col" className="is-select"><span className="zc-sr-only">选择</span></th>}
      <th scope="col" className="is-date">时间</th><th scope="col" className="is-category">分类</th>
      <th scope="col" className="is-numeric">金额</th><th scope="col">摘要</th>
      {usesAccounts && <th scope="col" className="is-status">账户</th>}
      <th scope="col" className="is-actions"><span className="zc-sr-only">操作</span></th>
    </tr></thead>
  </>;
  const choose = (action: () => void) => { closePanel(); action(); };
  useEffect(() => { setPanel((current) => current && !vm.items.some((item) => item.tx.id === current.id) ? null : current); }, [vm]);
  useEffect(() => {
    if (previousCompact.current !== compact) setPanel(null);
    previousCompact.current = compact;
  }, [compact]);
  const [gestureHintDismissed, setGestureHintDismissed] = useState(() => {
    try { return globalThis.localStorage?.getItem('zichan.mobile.gestureHintDismissed') === '1'; } catch { return false; }
  });
  const dismissGestureHint = () => {
    setGestureHintDismissed(true);
    try { globalThis.localStorage?.setItem('zichan.mobile.gestureHintDismissed', '1'); } catch { /* ignore */ }
  };
  return (
    <div className="zc-transaction-days">
      {compact && !gestureHintDismissed && (
        <div className="zc-record-gesture-hint">
          <span>点按查看详情，长按或左右滑动打开流水操作。</span>
          <button type="button" className="zc-record-gesture-hint-close" aria-label="不再显示手势提示" onClick={dismissGestureHint}>知道了</button>
        </div>
      )}
      {vm.groups.length > 0 && <>
        {(!compact || vm.groups.length > 2) && (
          <div className="zc-transaction-day-controls">
            <span>{dayMode === 'recent' ? '默认展开近 7 天 · 含今天' : `共 ${vm.groups.length} 天 · ${vm.count} 笔`}</span>
            <div role="group" aria-label="日期展开控制">
              <button type="button" className="zc-btn zc-btn--sm" disabled={vm.groups.every(expandedDay)} onClick={() => setAllDays('all')}>全部展开</button>
              <button type="button" className="zc-btn zc-btn--sm" disabled={vm.groups.every((group) => !expandedDay(group))} onClick={() => setAllDays('none')}>全部折叠</button>
            </div>
          </div>
        )}
        {vm.groups.some(expandedDay) && <table className="zc-transaction-table zc-transaction-columns" aria-hidden="true">{columns()}</table>}
      </>}
      {vm.groups.length === 0 && <div className="zc-tx-empty-list">暂无流水</div>}
      {vm.groups.map((g) => {
        const expanded = expandedDay(g);
        const hasDayIncome = !D(g.income).isZero();
        const hasDayExpense = !D(g.expense).isZero();
        return (
        <section className={`zc-transaction-day${expanded ? '' : ' is-collapsed'}`} key={g.key}>
          <div className="zc-transaction-day-summary" aria-label={`${g.label}收支小计`}>
            <button type="button" className="zc-transaction-day-toggle" aria-expanded={expanded} aria-controls={`${dayId}-${g.key}`} onClick={() => {
              if (panel && g.items.some((item) => item.tx.id === panel.id)) setPanel(null);
              setListState({ key: resetKey, dayMode, dayOverrides: { ...dayOverrides, [g.key]: !expanded } });
            }}>
              <ChevronDown size={16} aria-hidden="true" />
              <span className="zc-transaction-day-date">{g.label}</span><span className="zc-transaction-day-count">{g.items.length} 笔</span>
            </button>
            <span>
              {usesAccounts && (!compact || hasDayIncome) && (
                <span className="zc-day-income">{compact ? '收' : '收入'} {num(g.income, vm.reportCurrencyDecimals)}</span>
              )}
              {(!compact || hasDayExpense || !hasDayIncome) && (
                <span className="zc-day-expense">{compact ? '支' : '支出合计'} <strong>{num(g.expense, vm.reportCurrencyDecimals)}</strong> {!compact && <span className="zc-day-currency">{vm.reportCurrencyCode}</span>}</span>
              )}
              {g.incomplete && <span className="zc-day-incomplete">未完整折算</span>}
            </span>
          </div>
          <div id={`${dayId}-${g.key}`} hidden={!expanded}>
          {expanded && <table className={`zc-transaction-table${setSelectedIds ? ' has-selection' : ''}${usesAccounts ? ' has-account' : ''}`} aria-label={`${g.label}流水`}>
            {columns()}
            <tbody>
            {g.items.map((item) => {
              const tx = item.tx;
              const title = item.title;
              const tags = [...(tx.tagIds ?? []).map(tagName)];
              const loc = locationName(tx);
              const latitude = Number(tx.latitude);
              const longitude = Number(tx.longitude);
              const accuracy = Number(tx.locationAccuracyMeters);
              const coordinates = tx.latitude && tx.longitude && Number.isFinite(latitude) && Number.isFinite(longitude)
                ? `坐标 ${latitude.toFixed(5)}, ${longitude.toFixed(5)}${Number.isFinite(accuracy) ? ` ±${Math.round(accuracy)}m` : ''}`
                : undefined;
              const files = attachmentCount(tx);
              const remaining = refundRemaining(tx);
              const refunds = tx.type === 'expense' ? refundsFor(tx) : [];
              const refunded = refunds.reduce((total, refund) => total.plus(refund.appliedAmount), D(0));
              // Speak the row's own units (amount + asset), not the report currency.
              // An expense that came back in full is no longer still "spent". It stays
              // in the list (the history is the point) but has to read as settled, and it
              // must keep a way into its refunds: the refund row itself is filtered out
              // of a 支出-scoped list, so the badge is the only handle left.
              const settled = refunds.length > 0 && !D(remaining).gt(0);
              const refundChip = refunds.length > 0
                ? {
                  label: `${settled ? '全额退款' : '部分退款'} +${num(refunded, item.assetDecimals)} ${assetCode(tx.assetId)}`,
                  title: settled
                    ? `${refunds.length} 笔退款已全额退回，点开可查看或作废`
                    : `${refunds.length} 笔退款，剩余可退 ${remaining}，点开可查看或作废`,
                }
                : undefined;
              const selectable = tx.type !== 'adjustment' && item.statusLabel !== '已对账';
              const subsidyNote = tx.grossAmount && tx.subsidyAmount
                ? (tx.type === 'income'
                  ? `应得 ${num(tx.grossAmount, item.assetDecimals)} · 扣减 ${num(tx.subsidyAmount, item.assetDecimals)}`
                  : `应付 ${num(tx.grossAmount, item.assetDecimals)} · 补贴 ${num(tx.subsidyAmount, item.assetDecimals)}`)
                : undefined;
              const details = [
                item.typeLabel,
                subsidyNote,
                usesAccounts ? item.accountName : undefined,
                item.payeeName,
                loc ? `地点 ${loc}` : undefined,
                coordinates,
                tags.length ? `标签 ${tags.join(' / ')}` : undefined,
                files ? `附件 ${files}` : undefined,
                item.splitSummary || undefined,
              ].filter(Boolean).join(' · ');
              const mobileDetails = [
                subsidyNote,
                usesAccounts ? item.accountName : undefined,
                tx.type !== 'expense' ? item.typeLabel : undefined,
                usesAccounts && item.statusLabel !== '已记录' ? item.statusLabel : undefined,
                item.splitSummary || undefined,
                files ? `附件 ${files}` : undefined,
                tx.date !== g.key ? `${tx.date}${tx.time ? ` ${tx.time}` : ''}` : tx.time,
              ].filter(Boolean).join(' · ');
              return (
                <Fragment key={tx.id}>
                <tr
                  className={`zc-transaction-row${setSelectedIds ? ' has-selection' : ''}${usesAccounts ? ' has-account' : ''}`}
                  key={tx.id}
                  {...gestures.bind(tx.id)}
                  aria-expanded={!compact ? panel?.id === tx.id : undefined}
                  tabIndex={0}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      setPanel((current) => !compact && current?.id === tx.id ? null : { id: tx.id, mode: 'detail' });
                    } else if (compact && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
                      event.preventDefault();
                      setPanel({ id: tx.id, mode: 'actions' });
                    }
                  }}
                  onClick={(event) => {
                    event.currentTarget.focus({ preventScroll: true });
                    setPanel((current) => !compact && current?.id === tx.id ? null : { id: tx.id, mode: 'detail' });
                  }}
                >
                  {setSelectedIds && (
                    <td className="zc-transaction-select"><span className="zc-check-target">
                      <input
                        type="checkbox"
                        checked={selected.has(tx.id)}
                        disabled={!selectable}
                        title={selectable ? '选择流水' : '已对账流水需先解除对账'}
                        onClick={(e) => e.stopPropagation()}
                        onChange={() => { if (selectable) toggle(tx.id); }}
                        aria-label={`选择 ${title}`}
                      />
                    </span></td>
                  )}
                  <td className="zc-transaction-date zc-tx-row-date">{compact ? tx.date : tx.time?.slice(0, 5) || tx.date.slice(5)}{compact && tx.time ? <span className="zc-transaction-time"><br />{tx.time}</span> : null}</td>
                  <td
                    className={`zc-transaction-category zc-tx-row-type${tx.type === 'income' || tx.type === 'refund' ? ' is-positive' : tx.type === 'expense' ? ' is-negative' : ''}`}
                    title={item.categoryLabel}
                  >
                    <span className="zc-transaction-category-label">{item.categoryLabel}</span>
                  </td>
                  <td className="is-numeric zc-transaction-amount zc-tx-row-amount" style={amountColor(item.signedAmount)}>
                    <span className="zc-transaction-amount-original">{tx.type === 'transfer' ? '' : tx.type === 'income' || tx.type === 'refund' || (tx.type === 'adjustment' && tx.adjustmentDirection === 'increase') ? '+' : '-'}{num(tx.amount, item.assetDecimals)} {item.assetCode}</span>
                    {refundChip && <><button type="button" className="zc-refund-chip" aria-label={`查看 ${title} 的退款记录`} title={`${refundChip.title}；此处按原支出币种显示冲减额，实际到账金额见退款记录。`} onClick={(event) => { event.stopPropagation(); onManageRefunds(tx); }}>{refundChip.label}</button>
                      <span className="zc-refund-net" title="原支出减累计退款冲减，期间统计仍按退款归属设置计算">净支出 {num(remaining, item.assetDecimals)} {item.assetCode}</span></>}
                  </td>
                  <td className="zc-transaction-summary zc-tx-row-summary">
                    <span className="zc-transaction-summary-title zc-tx-row-title">{title}</span>
                    <span className="zc-tx-row-sub">
                      <span className="zc-transaction-details-desktop zc-tx-row-meta">
                        {details}
                      </span>
                      {mobileDetails && <span className="zc-transaction-details-mobile zc-tx-row-meta">{mobileDetails}</span>}
                    </span>
                  </td>
                  {usesAccounts && <td className="zc-transaction-account"><span title={item.accountName} className={`zc-tx-row-account${item.statusLabel === '已对账' ? ' zc-ledger-stamp is-cleared' : ''}`}>{compact ? item.statusLabel : item.accountName}</span></td>}
                  <td className="zc-transaction-actions">
                    <button type="button" aria-label={`查看 ${title} 的详情`} onClick={(event) => {
                      event.stopPropagation();
                      setPanel((current) => !compact && current?.id === tx.id ? null : { id: tx.id, mode: 'detail' });
                    }} className="zc-btn zc-btn--sm zc-record-details">详情</button>
                    <button type="button" className="zc-record-more" aria-label={`打开 ${title} 的流水操作`} onClick={(event) => { event.stopPropagation(); setPanel({ id: tx.id, mode: 'actions' }); }}><MoreHorizontal size={20} aria-hidden="true" /></button>
                    {tx.type === 'expense' && D(remaining).gt(0) ? (
                      <button
                        type="button"
                        onClick={(event) => { event.stopPropagation(); onRefund(tx); }}
                        className="zc-btn zc-btn--sm zc-record-refund"
                        title={`剩余可退 ${remaining}`}
                      >退款</button>
                    ) : null}
                  </td>
                </tr>
                {!compact && panel?.id === tx.id && <tr className="zc-record-expansion-row"><td colSpan={(setSelectedIds ? 1 : 0) + (usesAccounts ? 6 : 5)}>
                  <section className="zc-record-expansion" aria-label={`${title}的详情`}>
                    <div className="zc-record-expansion-head"><h3>{title}</h3><button type="button" className="zc-btn zc-btn--sm" onClick={closePanel}>收起详情</button></div>
                    <div className="zc-record-expansion-facts">
                      <CardFact label="日期" value={`${tx.date} ${tx.time ?? ''}`} />
                      <CardFact label="原币金额" value={`${tx.amount} ${item.assetCode}`} />
                      {tx.grossAmount && tx.subsidyAmount && (
                        <CardFact
                          label={tx.type === 'income' ? '应得 / 扣减' : '应付 / 补贴'}
                          value={tx.type === 'income'
                            ? `应得 ${tx.grossAmount} ${item.assetCode} · 扣减 ${tx.subsidyAmount} ${item.assetCode}${tx.amountExpression ? `（${tx.amountExpression}）` : ''}`
                            : `应付 ${tx.grossAmount} ${item.assetCode} · 补贴 ${tx.subsidyAmount} ${item.assetCode}${tx.amountExpression ? `（${tx.amountExpression}）` : ''}`}
                        />
                      )}
                      {!tx.grossAmount && tx.amountExpression && <CardFact label="金额算式" value={tx.amountExpression} />}
                      <CardFact label="分类" value={item.categoryLabel} />
                      {usesAccounts && <CardFact label="账户" value={item.accountName} />}
                      <CardFact label="状态" value={item.statusLabel} />
                      {(tx.orderNumber || tx.trackingNumber) && <CardFact label="订单与物流" value={`${tx.orderNumber || '—'} · ${tx.trackingNumber || '—'}`} />}
                      {(tx.invoiceNumber || tx.invoiceCode || tx.invoiceDate) && <CardFact label="发票信息" value={`${tx.invoiceNumber || '—'} · ${tx.invoiceCode || '—'} · ${tx.invoiceDate || '—'}`} />}
                      {item.payeeName && <CardFact label="交易对象" value={item.payeeName} />}
                      {tags.length > 0 && <CardFact label="标签" value={tags.join(' / ')} />}
                      {files > 0 && <CardFact label="附件" value={`${files} 个 · 编辑流水可查看凭证`} />}
                      {loc && <CardFact label="地点" value={loc} />}
                      {refunds.length > 0 && <CardFact label="累计退款" value={`${num(refunded, item.assetDecimals)} ${item.assetCode}`} />}
                    </div>
                    {tx.note && <p className="zc-record-expansion-note">{tx.note}</p>}
                    <div className="zc-record-expansion-actions">
                      <button type="button" className="zc-btn zc-btn--primary" onClick={() => onEdit(tx)}><Pencil size={15} aria-hidden="true" />{tx.type === 'adjustment' && tx.reconciliationSessionId ? '查看关联对账' : '编辑流水'}</button>
                      {onDuplicate && tx.type !== 'adjustment' && tx.type !== 'refund' && (
                        <button type="button" className="zc-btn" onClick={() => onDuplicate(tx)}><Copy size={15} aria-hidden="true" />复制为新记录</button>
                      )}
                      {tx.type === 'expense' && D(remaining).gt(0) && <button type="button" className="zc-btn" onClick={() => onRefund(tx)}>记录退款</button>}
                      {refunds.length > 0 && <button type="button" className="zc-btn" onClick={() => onManageRefunds(tx)}>查看退款记录</button>}
                    </div>
                  </section>
                </td></tr>}
                </Fragment>
              );
            })}
            </tbody>
          </table>}
          </div>
        </section>
      );})}
      {compact && active && panel && (
        <ActionSheet
          title={panel.mode === 'detail' ? '流水详情' : '流水操作'}
          description={`${active.tx.date}${active.tx.time ? ` ${active.tx.time}` : ''} · ${active.typeLabel}`}
          onClose={closePanel}
          actions={[
            ...(panel.mode === 'actions' ? [
              { label: active.tx.type === 'adjustment' && active.tx.reconciliationSessionId ? '查看关联对账' : '编辑流水', icon: <Pencil size={20} />, onSelect: () => choose(() => onEdit(active.tx)) },
              ...(onDuplicate && active.tx.type !== 'adjustment' && active.tx.type !== 'refund' ? [{ label: '复制为新记录', icon: <Copy size={20} />, onSelect: () => choose(() => onDuplicate(active.tx)) }] : []),
              ...(active.tx.type === 'expense' && D(refundRemaining(active.tx)).gt(0) ? [{ label: '记录退款', note: `剩余可退 ${refundRemaining(active.tx)} ${active.assetCode}`, icon: <Undo2 size={20} />, onSelect: () => choose(() => onRefund(active.tx)) }] : []),
              ...(refundsFor(active.tx).length ? [{ label: '查看退款记录', icon: <FileText size={20} />, onSelect: () => choose(() => onManageRefunds(active.tx)) }] : []),
              { label: '查看详情', icon: <FileText size={20} />, onSelect: () => setPanel({ id: active.tx.id, mode: 'detail' }) },
            ] : [
              { label: '流水操作', note: active.tx.type === 'expense' ? '编辑、退款及相关记录' : '编辑及相关记录', icon: <MoreHorizontal size={20} />, onSelect: () => setPanel({ id: active.tx.id, mode: 'actions' }) },
            ]),
          ]}
        >
          <div className="zc-record-sheet-summary">
            <h3>{active.title}</h3>
            <p className="zc-record-sheet-amount" style={amountColor(active.signedAmount)}>{D(active.signedAmount).isNegative() ? '−' : D(active.signedAmount).gt(0) ? '+' : ''}{num(active.tx.amount, active.assetDecimals)} <span>{active.assetCode}</span></p>
          </div>
          {panel.mode === 'detail' && <div className="zc-record-sheet-facts">
            <CardFact label="分类" value={active.categoryLabel} />
            {active.tx.grossAmount && active.tx.subsidyAmount && (
              <CardFact
                label={active.tx.type === 'income' ? '应得 / 扣减' : '应付 / 补贴'}
                value={active.tx.type === 'income'
                  ? `应得 ${active.tx.grossAmount} ${active.assetCode} · 扣减 ${active.tx.subsidyAmount} ${active.assetCode}${active.tx.amountExpression ? `（${active.tx.amountExpression}）` : ''}`
                  : `应付 ${active.tx.grossAmount} ${active.assetCode} · 补贴 ${active.tx.subsidyAmount} ${active.assetCode}${active.tx.amountExpression ? `（${active.tx.amountExpression}）` : ''}`}
              />
            )}
            {!active.tx.grossAmount && active.tx.amountExpression && <CardFact label="金额算式" value={active.tx.amountExpression} />}
            {usesAccounts && <CardFact label="账户" value={active.accountName} />}
            <CardFact label="状态" value={active.statusLabel} />
            {activeRefunds.length > 0 && <>
              <CardFact label="累计退款" value={`${num(activeRefunded, active.assetDecimals)} ${active.assetCode}`} />
              <CardFact label="剩余可退" value={`${num(refundRemaining(active.tx), active.assetDecimals)} ${active.assetCode}`} />
            </>}
            {active.payeeName && <CardFact label="交易对象" value={active.payeeName} />}
            {active.splitSummary && <CardFact label="拆分" value={active.splitSummary} />}
            {!!active.tx.tagIds?.length && <CardFact label="标签" value={active.tx.tagIds.map(tagName).join(' / ')} />}
            {locationName(active.tx) && <CardFact label="地点" value={locationName(active.tx)} />}
            {!!attachmentCount(active.tx) && <CardFact label="附件" value={`${attachmentCount(active.tx)} 个`} />}
            {active.tx.note && <CardFact label="备注" value={active.tx.note} />}
            {(active.tx.orderNumber || active.tx.trackingNumber) && <p>订单号：{active.tx.orderNumber || '—'} · 物流单号：{active.tx.trackingNumber || '—'}</p>}
            {(active.tx.invoiceNumber || active.tx.invoiceCode || active.tx.invoiceDate) && <p>发票号码：{active.tx.invoiceNumber || '—'} · 发票代码：{active.tx.invoiceCode || '—'} · 开票日期：{active.tx.invoiceDate || '—'}</p>}
          </div>}
        </ActionSheet>
      )}
    </div>
  );
}

/**
 * The refunds behind one expense, and the only handle on them once the original is
 * fully refunded. Refund rows are not listed as their own entries when the ledger
 * is scoped to 支出, so without this screen a full refund would leave the user with
 * an expense they can neither void ("先作废关联退款") nor even open.
 */
