import type {
  SyncConflictBranchRow,
  SyncConflictGroupRow,
} from '@zichan/db/sync';
import type { Snapshot } from '../../db/snapshot.js';
import { formatDateTime } from '../../format.js';
import { DateRangeBar, type DateRangeValue } from '../../ui/DateRangeBar.js';
import { td as tdStyle, th as thStyle } from '../../ui/styles.js';

export interface SyncConflictAggregate {
  key: string;
  type: string;
  id: string;
  branches: SyncConflictBranchRow[];
}

export interface SyncConflictPanelProps {
  conflicts: SyncConflictGroupRow[];
  filteredConflicts: SyncConflictGroupRow[];
  showConflicts: boolean;
  onToggleShow: () => void;
  conflictRange: DateRangeValue;
  onConflictRangeChange: (value: DateRangeValue) => void;
  busy: boolean;
  snap: Snapshot | null;
  onExportConflicts: () => void;
  onKeepLocal: (group: SyncConflictGroupRow) => void;
  onKeepSelected: (group: SyncConflictGroupRow) => void;
  onMergeByFields: (group: SyncConflictGroupRow) => void;
  conflictAggregates: (group: SyncConflictGroupRow) => SyncConflictAggregate[];
  conflictFields: (branches: SyncConflictBranchRow[]) => string[];
  selectedRevision: (group: SyncConflictGroupRow, aggregate: SyncConflictAggregate) => string;
  chooseBranch: (groupId: string, aggregateKey: string, revisionId: string) => void;
  selectedFieldRevision: (group: SyncConflictGroupRow, aggregate: SyncConflictAggregate, field: string) => string;
  chooseField: (groupId: string, aggregateKey: string, field: string, revisionId: string) => void;
  aggregateTitle: (type: string, id: string, payload: Record<string, unknown> | null, snap: Snapshot | null) => string;
  branchLabel: (branch: SyncConflictBranchRow, index: number) => string;
  fieldLabel: (key: string) => string;
  formatValue: (key: string, value: unknown, snap: Snapshot | null) => string;
  formatPayload: (payload: Record<string, unknown> | null) => string;
}

export function SyncConflictPanel(props: SyncConflictPanelProps) {
  const { conflicts, filteredConflicts, showConflicts, busy, snap } = props;
  return (
    <div className="zc-card is-alert is-danger">
      <div className="zc-responsive-header zc-sync-head">
        <div>
          <div className="zc-sync-title">冲突 <span className="zc-sync-conflict-count">{filteredConflicts.length}/{conflicts.length}</span></div>
          <div className="zc-sync-desc">
            有两台设备改动了同一条记录。两份都会保留，等你选出要用的那一份；选好后会自动生成一条新记录继续同步。
          </div>
        </div>
        <div className="zc-sync-actions-end">
          <button type="button" onClick={props.onExportConflicts} className="zc-btn">导出 JSON</button>
          <button type="button" onClick={props.onToggleShow} className={showConflicts ? 'zc-btn' : 'zc-btn zc-btn--primary'}>{showConflicts ? '收起' : '去处理'}</button>
        </div>
      </div>
      {showConflicts && (
        <>
          <div className="zc-sync-conflict-range"><DateRangeBar value={props.conflictRange} onChange={props.onConflictRangeChange} compact /></div>
          <div className="zc-sync-desc zc-sync-desc--mb">
            冲突按原子提交分组，所有设备分支都会保留。可整项选择版本，也可逐字段组合，确认后会生成一条可继续同步的合并提交。
          </div>
          <div className="zc-sync-conflict-list">
            {filteredConflicts.map((c) => (
              <section key={c.id} className="zc-sync-conflict-group">
                <div className="zc-responsive-header zc-sync-head zc-sync-head--top">
                  <div>
                    <div className="zc-sync-subtitle">冲突组 {c.id.slice(0, 8)} · {props.conflictAggregates(c).length} 个聚合 · {c.remoteCommitIds.length} 个远端提交</div>
                    <div className="zc-sync-meta">
                      {formatDateTime(c.at)} · {c.changedPaths.map((path) => path.split('.').map(props.fieldLabel).join(' / ')).join('，') || '因果分支冲突'}
                    </div>
                  </div>
                  <div className="zc-sync-actions-end">
                    <button disabled={busy} onClick={() => props.onKeepLocal(c)} className="zc-btn">全部保留本机</button>
                    <button disabled={busy} onClick={() => props.onKeepSelected(c)} className="zc-btn">采用所选分支</button>
                    <button disabled={busy} onClick={() => props.onMergeByFields(c)} className="zc-btn zc-btn--primary">按字段合并</button>
                  </div>
                </div>
                {props.conflictAggregates(c).map((aggregate) => {
                  const fields = props.conflictFields(aggregate.branches);
                  const selectedId = props.selectedRevision(c, aggregate);
                  const selectedPayload = aggregate.branches.find((branch) => branch.revisionId === selectedId)?.payload
                    ?? aggregate.branches[0]?.payload
                    ?? null;
                  return (
                    <div key={aggregate.key} className="zc-sync-conflict-agg">
                      <div className="zc-responsive-header zc-sync-head zc-sync-head--mb-sm">
                        <div className="zc-sync-conflict-agg-title">{props.aggregateTitle(aggregate.type, aggregate.id, selectedPayload, snap)}</div>
                        <label className="zc-sync-conflict-picker">
                          整项采用
                          <select className="zc-select zc-sync-conflict-select" value={selectedId} onChange={(event) => props.chooseBranch(c.id, aggregate.key, event.target.value)}>
                            {aggregate.branches.map((branch, index) => <option key={branch.revisionId} value={branch.revisionId}>{props.branchLabel(branch, index)}</option>)}
                          </select>
                        </label>
                      </div>
                      <div className="zc-scroll-x">
                        <table className="zc-sync-table zc-sync-table--compact">
                          <thead><tr>
                            <th style={thStyle}>字段</th>
                            {aggregate.branches.map((branch, index) => <th key={branch.revisionId} style={thStyle}>{props.branchLabel(branch, index)}</th>)}
                            <th style={thStyle}>字段采用</th>
                          </tr></thead>
                          <tbody>
                            {fields.map((field) => (
                              <tr key={field}>
                                <td style={tdStyle}>{props.fieldLabel(field)}</td>
                                {aggregate.branches.map((branch) => <td key={branch.revisionId} style={tdStyle} className="zc-sync-cell-wrap">{props.formatValue(field, branch.payload?.[field], snap)}</td>)}
                                <td style={tdStyle}>
                                  <select aria-label={`冲突字段 ${props.fieldLabel(field)} 采用`} className="zc-select zc-sync-conflict-field-select" value={props.selectedFieldRevision(c, aggregate, field)} onChange={(event) => props.chooseField(c.id, aggregate.key, field, event.target.value)}>
                                    {aggregate.branches.map((branch, index) => <option key={branch.revisionId} value={branch.revisionId}>{props.branchLabel(branch, index)}</option>)}
                                  </select>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <details className="zc-sync-conflict-json">
                        <summary>查看各分支原始 JSON</summary>
                        <div className="zc-sync-conflict-branches">
                          {aggregate.branches.map((branch, index) => (
                            <div key={branch.revisionId}>
                              <div className="zc-sync-conflict-branch-label">{props.branchLabel(branch, index)} · {branch.commitId.slice(0, 8)}</div>
                              <code className="zc-sync-conflict-code">{props.formatPayload(branch.payload)}</code>
                            </div>
                          ))}
                        </div>
                      </details>
                    </div>
                  );
                })}
              </section>
            ))}
            {filteredConflicts.length === 0 && <div className="zc-sync-conflict-empty">该时间范围内没有待处理冲突。</div>}
          </div>
        </>
      )}
    </div>
  );
}
