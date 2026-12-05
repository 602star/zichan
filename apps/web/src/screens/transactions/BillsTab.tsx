import { isDateInRange, localToday, type Asset, type ScheduledExecution, type ScheduledTransaction } from '@zichan/core';
import type { ScheduledBacklogItem } from '@zichan/db';
import { billsToCsv } from '../../csv-export.js';
import { downloadText } from '../../download-text.js';
import { formatDateTime, num } from '../../format.js';
import type { buildScheduleOccurrences, buildTransactions } from '../../selectors/transactions.js';
import { DateRangeBar, type DateRangeValue, type TimelineViewMode } from '../../ui/DateRangeBar.js';
import { TaskList } from '../../ui/MobilePage.js';
import { TimelineExplorer } from '../../ui/TimelineExplorer.js';
import { td as tdStyle, th as thStyle } from '../../ui/styles.js';
import { buttonCls, primaryCls, scheduleLabel } from './shared.js';
import { Table } from './TransactionCharts.js';

export type ScheduleVM = ReturnType<typeof buildTransactions>['schedules'][number];
export type BillOccurrence = ReturnType<typeof buildScheduleOccurrences>[number];

export interface BillsTabProps {
  compactView: boolean;
  schedules: ScheduleVM[];
  scheduledTransactions: ScheduledTransaction[];
  assets: Asset[];
  assetCodeOf: (assetId: string) => string;
  billRange: DateRangeValue;
  onBillRangeChange: (value: DateRangeValue) => void;
  billView: TimelineViewMode;
  onBillViewChange: (view: TimelineViewMode) => void;
  billFocusDate: string;
  onBillFocusDateChange: (date: string) => void;
  billActionError: string;
  billActionBusy: boolean;
  scheduledBacklog: ScheduledBacklogItem[];
  billOccurrences: BillOccurrence[];
  executionHistory: ScheduledExecution[];
  scheduleById: Map<string, ScheduledTransaction>;
  retryingExecutionId: string | null;
  onOpenNewBill: (preset?: Record<string, string>) => void;
  onOpenBillDetail: (scheduleId: string) => void;
  onHandleBill: (schedule: ScheduledTransaction, mode: 'mark' | 'record') => void;
  onEditSchedule: (schedule: ScheduledTransaction) => void;
  onRetryExecution: (executionId: string) => void;
}

export function BillsTab({
  compactView,
  schedules,
  scheduledTransactions,
  assets,
  assetCodeOf,
  billRange,
  onBillRangeChange,
  billView,
  onBillViewChange,
  billFocusDate,
  onBillFocusDateChange,
  billActionError,
  billActionBusy,
  scheduledBacklog,
  billOccurrences,
  executionHistory,
  scheduleById,
  retryingExecutionId,
  onOpenNewBill,
  onOpenBillDetail,
  onHandleBill,
  onEditSchedule,
  onRetryExecution,
}: BillsTabProps) {
  const visibleSchedules = schedules.filter((schedule) => isDateInRange(schedule.nextDate, billRange));
  const hasFailedExecution = executionHistory.some((execution) => execution.status === 'failed');

  const executionTable = (
    <table className="zc-card-table zc-tx-exec-table">
      <thead><tr><th style={thStyle}>计划</th><th style={thStyle}>期次</th><th style={thStyle}>结果</th><th style={thStyle}>尝试时间</th><th style={thStyle}>详情</th><th style={thStyle}></th></tr></thead>
      <tbody>
        {executionHistory.map((execution) => (
          <tr key={execution.id}>
            <td data-label="计划" style={tdStyle}>{scheduleById.get(execution.scheduleId)?.name ?? execution.scheduleId}</td>
            <td data-label="期次" style={tdStyle}>{execution.occurrenceDate}</td>
            <td data-label="结果" style={tdStyle} className={`zc-tx-exec-status${execution.status === 'created' ? ' is-created' : execution.status === 'failed' ? ' is-failed' : ''}`}>{execution.status === 'created' ? '已生成' : execution.status === 'failed' ? '失败' : '未入账（标记或跳过）'}</td>
            <td data-label="尝试时间" style={tdStyle}>{execution.attemptedAt ? formatDateTime(execution.attemptedAt) : '—'}</td>
            <td data-label="详情" style={tdStyle} className="zc-tx-exec-detail">
              {execution.lastError ?? (execution.status === 'failed' ? '未知错误' : execution.transactionId ? '已生成关联流水' : '未生成流水，具体处理原因见操作历史')}
              {execution.status === 'failed' && <div className="zc-tx-exec-retry">已重试 {execution.retryCount ?? 0} 次{execution.nextRetryAt ? ` · 下次 ${formatDateTime(execution.nextRetryAt)}` : ''}</div>}
            </td>
            <td data-label="操作" style={tdStyle} className="zc-tx-exec-actions">
              {execution.status === 'failed' && (
                <button
                  type="button"
                  disabled={retryingExecutionId === execution.id}
                  onClick={() => onRetryExecution(execution.id)}
                  className={buttonCls}
                >{retryingExecutionId === execution.id ? '重试中…' : '立即重试'}</button>
              )}
            </td>
          </tr>
        ))}
        {executionHistory.length === 0 && <tr><td colSpan={6} style={tdStyle} className="zc-tx-cell-empty">还没有执行记录</td></tr>}
      </tbody>
    </table>
  );

  return (
    <div className="zc-card">
      <div className="zc-responsive-header zc-bills-header zc-tx-head zc-tx-head--bills">
        <div>
          <div className="zc-tx-title">账单与还款计划</div>
          {!compactView && <div className="zc-tx-subtitle zc-tx-subtitle--secondary">不关联账户也能记录。默认只列计划；处理时可仅标记完成，或明确登记流水。</div>}
        </div>
        <div className="zc-tx-actions">
          <button
            type="button"
            disabled={visibleSchedules.length === 0}
            onClick={() => {
              const rows = visibleSchedules.map((s) => {
                const row = scheduledTransactions.find((x) => x.id === s.id)!;
                return {
                  name: s.name,
                  typeLabel: s.typeLabel,
                  categoryLabel: s.categoryLabel,
                  amount: `${num(row.amount, assets.find((asset) => asset.id === row.assetId)?.decimals ?? 8)} ${assetCodeOf(row.assetId)}`,
                  nextDate: s.nextDate,
                  statusLabel: scheduleLabel(s.status),
                };
              });
              downloadText(`账单计划-${localToday()}.csv`, billsToCsv(rows), 'text/csv;charset=utf-8');
            }}
            className={buttonCls}
          >导出 CSV</button>
          <button onClick={() => onOpenNewBill()} className={primaryCls}>+ 新增账单</button>
        </div>
      </div>
      <div className="zc-bill-presets" role="group" aria-label="常用账单类型">
        {['房租', '水电燃气', '订阅续费', '信用卡还款', '借款还款', '分期付款'].map((name) => <button type="button" key={name} className="zc-btn zc-btn--sm" onClick={() => onOpenNewBill({ name, frequency: 'monthly', autoCreate: 'false', linkAccount: 'false', ...(name === '分期付款' ? { limitMode: 'count', periodCount: '12' } : {}) })}>{name}</button>)}
      </div>
      {!compactView && <p className="zc-caption">还款已在消费时记过账，或在其他地方处理完成，可选“仅标记已处理”，不会重复计入支出。只有主动登记流水或开启自动补齐时才会写入收支。</p>}
      {billActionError && <p role="alert">{billActionError}</p>}
      <div className="zc-tx-range-wrap"><DateRangeBar value={billRange} onChange={onBillRangeChange} view={billView} onViewChange={onBillViewChange} compact /></div>
      {scheduledBacklog.length > 0 && (
        <div className="zc-bill-backlog-banner zc-tx-backlog">
          <b className="zc-tx-backlog-count">待补齐 {scheduledBacklog.length} 期</b>
          <span className="zc-tx-backlog-failed">
            其中失败 {scheduledBacklog.filter((row) => row.status === 'failed').length} 期
          </span>
          {scheduledBacklog[0] && <span className="zc-tx-backlog-earliest">最早：{scheduledBacklog[0].occurrenceDate} · {scheduledBacklog[0].scheduleName}</span>}
        </div>
      )}
      {billView === 'list' ? (
        <>
          {compactView && <TaskList label="定期账单" items={visibleSchedules.map((schedule) => ({ label: schedule.name, note: `${schedule.nextDate} · ${scheduleLabel(schedule.status)}`, value: schedule.amount, onClick: () => onOpenBillDetail(schedule.id) }))} />}
          {!compactView && (
            <Table headers={['名称', '类型', '分类', '金额', '下次日期', '状态', '']}>
              {visibleSchedules.map((s) => {
                const row = scheduledTransactions.find((x) => x.id === s.id)!;
                return (
                  <tr key={s.id}>
                    <td style={tdStyle}>{s.name}</td>
                    <td style={tdStyle}>{s.typeLabel}</td>
                    <td style={tdStyle}>{s.categoryLabel}</td>
                    <td style={tdStyle}>{num(row.amount, assets.find((asset) => asset.id === row.assetId)?.decimals ?? 8)} {assetCodeOf(row.assetId)}</td>
                    <td style={tdStyle}>{s.nextDate}</td>
                    <td style={tdStyle} className={`zc-tx-bill-status${s.status === 'overdue' ? ' is-overdue' : s.status === 'due' ? ' is-due' : ''}`}>{scheduleLabel(s.status)}</td>
                    <td style={tdStyle} className="zc-tx-cell-actions">
                      <div className="zc-bill-row-actions">
                        <button onClick={() => onHandleBill(row, 'mark')} disabled={billActionBusy || row.status !== 'active' || s.status === 'completed'} className={buttonCls}>仅标记已处理</button>
                        <button onClick={() => onHandleBill(row, 'record')} disabled={billActionBusy || row.status !== 'active' || s.status === 'completed'} className={buttonCls}>登记流水</button>
                        <button onClick={() => onEditSchedule(row)} className={buttonCls}>编辑</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {visibleSchedules.length === 0 && <tr><td style={tdStyle} className="zc-tx-cell-empty" colSpan={7}>该时间范围内暂无到期交易</td></tr>}
            </Table>
          )}
        </>
      ) : (
        <TimelineExplorer
          items={billOccurrences}
          view={billView}
          focusDate={billFocusDate}
          onFocusDate={onBillFocusDateChange}
          onViewChange={onBillViewChange}
          dateOf={(item) => item.date}
          keyOf={(item) => item.id}
          renderCompact={(item) => <>{item.date.slice(8)} · <b>{item.name}</b> · {item.amount}</>}
          renderEntry={(item) => <div className="zc-transaction-timeline-entry zc-tx-timeline-entry zc-tx-timeline-entry--bill"><span>{item.date}</span><b>{item.typeLabel}</b><span>{item.name} · {item.categoryLabel}</span><b className="zc-tx-timeline-bill-amount">{item.amount}</b></div>}
          renderSummary={(rows) => <span className="zc-tx-timeline-summary">{rows.length} 笔待办</span>}
          onOpen={(item) => compactView ? onOpenBillDetail(item.schedule.id) : onEditSchedule(item.schedule)}
          emptyText="该时间范围内没有定期交易待办。"
        />
      )}
      {compactView ? (
        <details className="zc-mobile-disclosure zc-tx-exec-disclosure" open={hasFailedExecution}>
          <summary>
            执行历史（{executionHistory.length}）
            {hasFailedExecution && (
              <span className="zc-tx-exec-failed-badge">含失败</span>
            )}
          </summary>
          <div className="zc-scroll-x zc-tx-exec-wrap">
            {executionTable}
          </div>
        </details>
      ) : (
        <div className="zc-tx-exec-section">
          <div className="zc-tx-exec-title">执行历史</div>
          <div className="zc-scroll-x">
            {executionTable}
          </div>
        </div>
      )}
    </div>
  );
}
