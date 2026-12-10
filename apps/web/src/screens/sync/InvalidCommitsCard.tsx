import type { StoredSyncCommit } from '@zichan/db/sync';
import { formatDateTime } from '../../format.js';
import { td as tdStyle, th as thStyle } from '../../ui/styles.js';

export interface InvalidCommitsCardProps {
  invalidCommits: StoredSyncCommit[];
  busy: boolean;
  onRetry: () => void;
  onExport: () => void;
}

export function InvalidCommitsCard({
  invalidCommits,
  busy,
  onRetry,
  onExport,
}: InvalidCommitsCardProps) {
  return (
    <div className="zc-card is-alert is-danger">
      <div className="zc-responsive-header zc-sync-head zc-sync-head--mb-sm">
        <div>
          <div className="zc-sync-title">有 {invalidCommits.length} 条记录没能同步</div>
          <div className="zc-sync-desc">这些记录没有写进账本，可能是旧版本客户端不识别新数据类型，或来源设备数据有误。升级到新版后可点击“重试同步”，或导出诊断信息排查。</div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" onClick={onRetry} disabled={busy} className="zc-btn zc-btn--primary">重试同步</button>
          <button type="button" onClick={onExport} className="zc-btn">导出诊断 JSON</button>
        </div>
      </div>
      <div className="zc-scroll-x">
        <table className="zc-sync-table">
          <thead><tr><th style={thStyle}>记录</th><th style={thStyle}>来源设备</th><th style={thStyle}>时间</th><th style={thStyle}>原因</th></tr></thead>
          <tbody>
            {invalidCommits.map((commit) => (
              <tr key={commit.commitId}>
                <td style={tdStyle}>{commit.commitId.slice(0, 12)}</td>
                <td style={tdStyle}>{commit.originDeviceName || commit.originDeviceId}</td>
                <td style={tdStyle}>{formatDateTime(commit.receivedAt ?? commit.createdAt)}</td>
                <td style={tdStyle} className="zc-sync-cell-error">{commit.error ?? '未提供错误详情'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
