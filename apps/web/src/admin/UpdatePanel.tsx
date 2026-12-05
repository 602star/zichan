import { useEffect, useState } from 'react';
import { formatDateTime } from '../format.js';
import type { AdminClient } from './client.js';
import { Button, Notice, Panel, Select, Stat, message, row } from './ui.js';
import { adminIdempotencyKey } from './idempotency.js';

interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'current' | 'downloading' | 'installing' | 'restarting' | 'success' | 'failed';
  currentVersion: string;
  fromVersion?: string;
  targetVersion?: string;
  taskId?: string;
  operation?: 'update' | 'rollback';
  actor?: string;
  percent?: number;
  downloadedBytes?: number;
  totalBytes?: number;
  error?: string;
  updatedAt: string;
}
interface UpdateView { enabled: boolean; status: UpdateStatus; available?: boolean; reason?: string }
interface VersionList { installed: string[]; published: string[] }
const labels: Record<UpdateStatus['state'], string> = {
  idle: '尚未检查', checking: '检查中', available: '发现新版本', current: '已是最新版本',
  downloading: '下载并验证中', installing: '安装中', restarting: '重启并验证中',
  success: '操作成功', failed: '操作失败',
};

export function isOlderStableVersion(candidate: string, current: string): boolean {
  const stable = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
  if (!stable.test(candidate) || !stable.test(current)) return false;
  const candidateParts = candidate.split('.').map(BigInt);
  const currentParts = current.split('.').map(BigInt);
  for (let index = 0; index < 3; index += 1) {
    if (candidateParts[index]! < currentParts[index]!) return true;
    if (candidateParts[index]! > currentParts[index]!) return false;
  }
  return false;
}

const PUBLISHED_PREVIEW_COUNT = 5;

export function UpdatePanel({ client, role, version }: { client: AdminClient; role: string; version: string }) {
  const [view, setView] = useState<UpdateView>();
  const [versions, setVersions] = useState<VersionList>({ installed: [], published: [] });
  const [history, setHistory] = useState<UpdateStatus[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [showAllPublished, setShowAllPublished] = useState(false);
  const [rollbackVersion, setRollbackVersion] = useState('');
  const [confirmRollback, setConfirmRollback] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const next = await client.request<UpdateView>('/updates/status');
        if (!active) return;
        if (next.status.currentVersion !== version && next.status.state === 'success') {
          window.location.reload(); return;
        }
        setView(next);
      } catch { /* Restart briefly interrupts the connection. */ }
    };
    const loadHistory = async () => {
      try {
        const nextHistory = await client.request<{ entries: UpdateStatus[] }>('/updates/history');
        if (active) { setHistory(nextHistory.entries); setHistoryLoaded(true); }
      } catch {
        if (active) setHistoryLoaded(true);
      }
    };
    const loadVersions = async () => {
      try {
        const nextVersions = await client.request<VersionList>('/updates/versions');
        if (active) setVersions(nextVersions);
      } catch { /* Status request reports deployment errors. */ }
    };
    const discover = async () => {
      try {
        const checked = await client.request<UpdateView>('/updates/check');
        if (active) setView(checked);
      } catch { /* Keep the last persisted result visible. */ }
    };
    // Load local status and history immediately without waiting on remote update feed checks.
    void poll();
    void loadHistory();
    void loadVersions();
    void discover();
    const statusTimer = setInterval(() => { if (!document.hidden) void poll(); }, 2500);
    const historyTimer = setInterval(() => { if (!document.hidden) void loadHistory(); }, 15_000);
    const versionsTimer = setInterval(() => { if (!document.hidden) void loadVersions(); }, 60_000);
    const discoveryTimer = setInterval(() => {
      if (!document.hidden) void discover();
    }, 5 * 60_000);
    return () => {
      active = false;
      clearInterval(statusTimer);
      clearInterval(historyTimer);
      clearInterval(versionsTimer);
      clearInterval(discoveryTimer);
    };
  }, [client, version]);
  const check = async () => {
    setBusy(true); setError('');
    try {
      setView(await client.request<UpdateView>('/updates/check'));
      void client.request<VersionList>('/updates/versions').then(setVersions).catch(() => undefined);
    }
    catch (caught) { setError(message(caught)); }
    finally { setBusy(false); }
  };
  const apply = async () => {
    if (!view?.status.targetVersion) return;
    setBusy(true); setError('');
    try {
      const status = await client.request<UpdateStatus>('/updates/apply',
        { version: view.status.targetVersion }, { idempotencyKey: adminIdempotencyKey('server-update') });
      setView({ ...view, status, available: false });
    } catch (caught) { setError(message(caught)); }
    finally { setBusy(false); }
  };
  const rollback = async () => {
    if (!rollbackVersion) return;
    setBusy(true); setError('');
    try {
      const status = await client.request<UpdateStatus>('/updates/rollback',
        { version: rollbackVersion }, { idempotencyKey: adminIdempotencyKey('server-rollback') });
      setView((current) => current ? { ...current, status, available: false } : current);
      setConfirmRollback(false);
    } catch (caught) { setError(message(caught)); }
    finally { setBusy(false); }
  };
  const status = view?.status;
  const updating = status && ['downloading', 'installing', 'restarting'].includes(status.state);
  const latestVersion = versions.published[0] ??
    (status?.state === 'available' || status?.state === 'current' ? status.targetVersion : undefined);
  const older = versions.installed.filter((entry) => isOlderStableVersion(entry, version));
  return <>
    <Panel title="版本更新" note="检查并安装已签名、数据 schema 兼容的服务端与 Web 正式发布包。">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
        <Stat label="当前版本" value={version} />
        <Stat label="最新版本" value={latestVersion ?? '待检查'} />
        <Stat label="更新状态" value={status ? labels[status.state] : '读取中'} />
      </div>
      {view && !view.enabled ? <Notice>{view.reason ?? '当前部署未启用自更新。'}</Notice> : null}
      {status?.error ? <Notice tone="bad">{status.error}</Notice> : null}
      {error ? <Notice tone="bad">{error}</Notice> : null}
      {updating ? <p role="status">正在{labels[status.state]}{status.percent !== undefined && status.state === 'downloading' ? ` · ${status.percent}%` : ''}。
        {status.downloadedBytes !== undefined ? ` 已接收 ${(status.downloadedBytes / 1024 / 1024).toFixed(1)}${status.totalBytes ? ` / ${(status.totalBytes / 1024 / 1024).toFixed(1)}` : ''} MiB。` : ''}
        连接可能短暂中断；页面会继续检查结果。</p> : null}
      <div style={{ ...row, marginTop: 12 }}>
        <Button disabled={busy || updating || !view?.enabled} onClick={() => { void check(); }}>检查更新</Button>
        {role === 'owner' ? <Button disabled={busy || updating || !view?.enabled || !view.available}
          onClick={() => { void apply(); }}>立即更新至 {status?.targetVersion ?? '新版本'}</Button> : null}
      </div>
      <p style={{ marginTop: 12 }}>安装后自动重启并检查健康状态；目标版本启动失败时切回先前版本。数据库不会随程序回滚。</p>
    </Panel>
    <Panel title="已安装版本" note="可回滚到已安装的较早版本；目标程序须兼容当前数据库 schema。">
      {older.length ? <div style={row}>
        <Select aria-label="选择回滚版本" value={rollbackVersion} disabled={busy || updating || role !== 'owner'} onChange={(event) => {
          setRollbackVersion(event.target.value); setConfirmRollback(false);
        }}>
          <option value="">选择历史版本</option>
          {older.map((entry) => <option key={entry} value={entry}>{entry}</option>)}
        </Select>
        {role === 'owner' ? <Button disabled={!rollbackVersion || busy || updating || !view?.enabled} onClick={() => {
          if (confirmRollback) void rollback(); else setConfirmRollback(true);
        }}>{confirmRollback ? `确认回滚至 ${rollbackVersion}` : '回滚到所选版本'}</Button> : null}
        {confirmRollback ? <Button onClick={() => setConfirmRollback(false)}>取消</Button> : null}
      </div> : <p>暂无可回滚的历史版本。</p>}
      {versions.published.length ? (
        <div style={{ ...row, marginTop: 10 }}>
          <span>
            更新源{versions.published.length > PUBLISHED_PREVIEW_COUNT && !showAllPublished ? '最近' : '已'}发布：
            {(showAllPublished ? versions.published : versions.published.slice(0, PUBLISHED_PREVIEW_COUNT)).join('、')}
            {versions.published.length > PUBLISHED_PREVIEW_COUNT ? `（共 ${versions.published.length} 个）` : ''}
          </span>
          {versions.published.length > PUBLISHED_PREVIEW_COUNT ? (
            <Button onClick={() => setShowAllPublished((value) => !value)}>
              {showAllPublished ? '收起' : '展开全部'}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Panel>
    <Panel title="更新历史" note="记录最近 50 项更新或回滚任务；刷新页面后仍可查看。">
      {!historyLoaded ? <p>读取中…</p> : history.length ? <ul>{history.map((entry) => <li key={entry.taskId}>
        {formatDateTime(entry.updatedAt)} · {entry.operation === 'rollback' ? '回滚' : '更新'} {entry.fromVersion ?? (entry.currentVersion === entry.targetVersion ? '旧版本' : entry.currentVersion)} → {entry.targetVersion}
        {' · '}{labels[entry.state]}{entry.actor ? ` · ${entry.actor}` : ''}{entry.error ? ` · ${entry.error}` : ''}
      </li>)}</ul> : <p>暂无更新记录。</p>}
    </Panel>
  </>;
}
