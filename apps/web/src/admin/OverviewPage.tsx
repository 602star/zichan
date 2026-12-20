/** Runtime overview: the day-to-day entry point, not a wall of counters. */
import { pendingAlerts, overviewStatus } from './operations.js';
import { useState, type MouseEvent } from 'react';
import type { AdminClient } from './client.js';
import { PageHeader, Badge, Button, DataTable, Loading, Notice, Panel, RefreshControls, Select, Stat, TextInput, bytes, canWrite, isPlainPrimaryClick, message, muted, roleLabel, row, usePolling, useResource, when } from './ui.js';
import { alertNextStep, alertStateLabel, acknowledgeAlert, describeAlert, isSilenced, silenceAlert, unsilenceAlert, SILENCE_HOURS } from './alerts.js';

import { MaintenancePanel } from './MaintenancePanel.js';

import type { AdminLoginSummary, Alert, Overview } from './types.js';



function jumpToSection(event: MouseEvent<HTMLAnchorElement>) {
  if (!isPlainPrimaryClick(event)) return;
  event.preventDefault();
  document.getElementById(decodeURIComponent(event.currentTarget.hash.slice(1)))?.scrollIntoView({ block: 'start' });
}

const FAILURE_CODE_LABELS: Record<string, string> = {
  RECENT_LOGIN_REQUIRED: '需重新登录验证',
  OWNER_REQUIRED: '需要所有者权限',
  READ_ONLY_ROLE: '只读角色无写权限',
  PROTECTED_ACCOUNT: '受保护账号限制',
  NOT_FOUND: '目标不存在',
};

function describeFailureCode(code: string | null): string {
  if (!code) return '未知错误';
  return FAILURE_CODE_LABELS[code] ? `${FAILURE_CODE_LABELS[code]}（${code}）` : code;
}

/** Silence windows offered in the console: one shift, one day, one week. */

export function OverviewPage({ client, navigate, role }: {
  client: AdminClient;
  navigate: (to: string) => void;
  role: string;
}) {


  // Silence is a recorded decision: the duration and the reason travel together.
  const [silenceDraft, setSilenceDraft] = useState<{ key: string; hours: number; reason: string }>();
  // Alert actions report in place instead of a blocking dialog that cannot carry a request id.
  const [actionError, setActionError] = useState('');
  const [resolvingFailure, setResolvingFailure] = useState<number | 'all' | null>(null);
  const [paused, setPaused] = useState(false);
  const overview = useResource(() => client.request<Overview>('/overview'), []);
  const requests = useResource(() => client.request<{ data: { totalRequests: number; errorRate5xx: number | null; latencyMs: { p95: number | null } }; meta: { dataAsOf: string | null; stale: boolean } }>('/ops/requests/summary?range=15m'), []);
  const refresh = () => { overview.reload(); requests.reload(); };
  usePolling(refresh, 30000, !paused);
  const snapshot = overview.data?.snapshot;
  const backup = snapshot?.backup ?? null;
  const alerts = pendingAlerts(overview.data?.alerts ?? []);
  // Notification preferences never hide an active condition from the service summary.
  const blocking = alerts.filter((alert) => alert.state === 'active');
  const silenced = alerts.filter(isSilenced);
  // A declared maintenance window is not a degradation: it is a planned state, and it already
  // explains why writes are refused. Folding it into "降级" would send an operator hunting for a
  // fault that does not exist.
  const maintenance = overview.data?.maintenance;
  const drain = overview.data?.drain;
  const status = overviewStatus(overview.data, overview.stale);
  const unknown = status === '状态未知';
  const diskFree = snapshot?.storage.diskFreeBytes ?? null;
  const diskTotal = snapshot?.storage.diskTotalBytes ?? null;
  const diskLow = diskFree !== null && diskTotal !== null && diskTotal > 0 && diskFree / diskTotal < 0.1;
  // The memory ceiling shown here is the same one the alert rule uses, so the card and the
  // alert can never disagree about what "85%" means. A configured threshold is not in the
  // overview payload; the resources page shows that one.
  const process_ = snapshot?.process;
  const memoryLimit = process_?.constrainedBytes && process_.constrainedBytes > 0 ? process_.constrainedBytes : null;
  const memoryRatio = process_ && memoryLimit ? process_.rssBytes / memoryLimit : null;

  return (
    <>
      <PageHeader
        title="运行概览"
        meta={<>
          <Badge tone={unknown || overview.stale ? 'warn' : 'muted'}>{unknown || overview.stale ? '数据过期' : snapshot ? '已更新' : '未采集'}</Badge>
          <span>{snapshot ? new Date(snapshot.sampledAt).toLocaleTimeString('zh-CN', { hour12: false }) : '未采集'}</span>
        </>}
        actions={<>
          <RefreshControls onRefresh={refresh} paused={paused} onTogglePause={() => setPaused(!paused)} />
          <Button onClick={() => navigate('/startup?range=7d')}>查看账本打开性能</Button>
        </>}
      />
      <nav className="zc-admin-overview-jumps" aria-label="总览分区">
        <a href="#section-待处理事项" onClick={jumpToSection}>处理异常</a>
        <a href="#section-核心指标" onClick={jumpToSection}>请求趋势</a>
        <a href="#section-最近管理员登录" onClick={jumpToSection}>管理员登录</a>
        <a href="#section-维护窗口" onClick={jumpToSection}>维护窗口</a>
        <button type="button" onClick={() => navigate('/monitor')}>运行监控</button>
      </nav>
      <Loading loading={overview.loading} error={overview.error} stale={overview.stale} />

      <div className="zc-admin-dashboard">
      <Panel title="服务状态">
        <div className="zc-admin-ops-band">
          <Stat label="状态" value={status} tone={status === '运行正常' ? undefined : 'warn'}
            hint={unknown ? '等待新鲜的服务数据，暂时无法判断运行情况' : maintenance?.active ? '客户端写入已暂停，读取正常' : blocking.length ? `${blocking.length} 条告警处于活动状态` : alerts.length ? `${alerts.length} 项正在持续观察${silenced.length ? '，部分通知已暂停' : ''}` : '请核对下方待办及备份保障'} />
          <Stat label="最后采样" value={snapshot ? new Date(snapshot.sampledAt).toLocaleTimeString('zh-CN', { hour12: false }) : '暂无数据'}
            hint={overview.data ? `${Math.round((snapshot?.sampledWithinMs ?? 0) / 1000)} 秒前` : undefined} />
          <Stat label="用户" value={snapshot ? `${snapshot.counts.userCount} 个` : '暂无数据'} hint={snapshot ? `${snapshot.counts.activeSessionCount} 个有效会话；有效会话不代表在线人数` : undefined} />
        </div>
      </Panel>


      <Panel title="待处理事项" note="系统告警按活动状态和严重程度排列，由系统检测恢复；失败的管理操作可手动标记已处理（不再首页提醒，原始记录仍保留在审计日志）。">
        {unknown ? <Notice tone="warn">状态数据尚未就绪或已经过时，请刷新后判断；下方已有记录仅供参考。</Notice> : null}
        {!unknown && alerts.length === 0 && !overview.data?.recentFailures.length && !overview.data?.recentJobs.some((job) => ['failed', 'interrupted'].includes(job.status)) ? <p style={muted}>当前没有检测到待处理事项。备份是否已执行，请继续查看下方数据保障。</p> : null}
        {alerts.length ? (
          <ul className="zc-admin-issues">
            {alerts.map((alert) => {
              const silenced = isSilenced(alert);
              const stateLabel = alertStateLabel(alert);
              return (
                <li key={alert.key}>
                  <div className="zc-admin-issue-head">
                    <Badge tone={stateLabel.tone}>{stateLabel.text}</Badge>
                    {alert.acknowledgedAt ? <Badge tone="muted">已知晓</Badge> : null}
                    <span>{describeAlert(alert)}</span>
                  </div>
                  <p style={muted}>范围：{alert.scope}；首次 {when(alert.firstSeenAt)}，最近 {when(alert.lastSeenAt)}，共 {alert.occurrences} 次（连续 {alert.consecutive} 次）</p>
                  <div className="zc-admin-issue-actions">
                    <NextStep alert={alert} navigate={navigate} />
                    <Button disabled={!canWrite(role) || Boolean(alert.acknowledgedAt)} onClick={() => {
                      void acknowledgeAlert(client, alert).catch((error) => setActionError(message(error))).finally(overview.reload);
                    }}>
                      {alert.acknowledgedAt ? `已由 ${alert.acknowledgedBy ?? ''} 知晓` : '标记已知晓'}
                    </Button>
                    {silenced ? (
                      <span style={{ ...muted, ...row }}>
                        已暂停通知至 {when(alert.silencedUntil ?? '')}{alert.silenceReason ? `（${alert.silenceReason}）` : ''}
                        <Button disabled={!canWrite(role)} onClick={() => {
                          void unsilenceAlert(client, alert).catch((error) => setActionError(message(error))).finally(overview.reload);
                        }}>恢复通知</Button>
                      </span>
                    ) : silenceDraft?.key === alert.key ? (
                      <span style={row}>
                        <Select
                          value={String(silenceDraft.hours)}
                          onChange={(event) => setSilenceDraft({ ...silenceDraft, hours: Number(event.target.value) })}
                        >
                          {SILENCE_HOURS.map((hours) => <option key={hours} value={hours}>{hours >= 24 ? `${hours / 24} 天` : `${hours} 小时`}</option>)}
                        </Select>
                        <TextInput placeholder="暂停通知原因（必填，写入审计）" value={silenceDraft.reason}
                          onChange={(event) => setSilenceDraft({ ...silenceDraft, reason: event.target.value })} />
                        <Button variant="primary" disabled={!silenceDraft.reason.trim()} onClick={() => {
                          void silenceAlert(client, alert, silenceDraft)
                            .then(() => setSilenceDraft(undefined))
                            .catch((error) => setActionError(message(error)))
                            .finally(overview.reload);
                        }}>暂停通知</Button>
                        <Button onClick={() => setSilenceDraft(undefined)}>取消</Button>
                      </span>
                    ) : (
                      <Button disabled={!canWrite(role)} onClick={() => setSilenceDraft({ key: alert.key, hours: 24, reason: '' })}>暂停通知…</Button>
                    )}
                  </div>
                  {alert.notifyState ? (
                    <div style={{ ...muted, marginTop: 6 }}>
                      外部通知：{alert.notifyState === 'sent' ? '已发送' : alert.notifyState === 'skipped' ? '已跳过' : '发送失败'}
                      {alert.lastNotifiedAt ? ` · ${when(alert.lastNotifiedAt)}` : ''}{alert.notifyError ? ` · ${alert.notifyError}` : ''}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {actionError ? <Notice tone="bad">{actionError}</Notice> : null}
        {overview.data?.recentFailures.length ? (
          <>
            <div style={{ ...row, justifyContent: 'space-between', marginTop: 12, marginBottom: 6 }}>
              <strong>最近失败的管理操作</strong>
              {canWrite(role) ? (
                <Button disabled={resolvingFailure !== null} onClick={() => {
                  setActionError('');
                  setResolvingFailure('all');
                  void client.request('/failures/resolve-all', { method: 'POST', body: '{}' })
                    .catch((error) => setActionError(message(error)))
                    .finally(() => { setResolvingFailure(null); overview.reload(); });
                }}>{resolvingFailure === 'all' ? '处理中…' : '全部标记已处理'}</Button>
              ) : null}
            </div>
            <ul className="zc-admin-issues" style={{ margin: 0 }}>
              {overview.data.recentFailures.map((failure) => (
                <li key={failure.id}>
                  <div className="zc-admin-issue-head">
                    <span>{when(failure.at)} · {failure.action} · {describeFailureCode(failure.code)}{failure.requestId ? ` · 请求 ${failure.requestId}` : ''}</span>
                  </div>
                  <div className="zc-admin-issue-actions">
                    {canWrite(role) ? (
                      <Button disabled={resolvingFailure !== null} onClick={() => {
                        setActionError('');
                        setResolvingFailure(failure.id);
                        void client.request(`/failures/${failure.id}/resolve`, { method: 'POST', body: '{}' })
                          .catch((error) => setActionError(message(error)))
                          .finally(() => { setResolvingFailure(null); overview.reload(); });
                      }}>{resolvingFailure === failure.id ? '处理中…' : '标记已处理'}</Button>
                    ) : null}
                    <Button onClick={() => navigate(failure.requestId ? `/audit?requestId=${encodeURIComponent(failure.requestId)}` : '/audit')}>查看相关记录</Button>
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {overview.data?.recentJobs.some((job) => ['failed', 'interrupted'].includes(job.status)) ? (
          <div><strong>最近失败或中断的任务（请核对是否已重试）</strong>
            <ul>{overview.data.recentJobs.filter((job) => ['failed', 'interrupted'].includes(job.status)).map((job) => <li key={job.jobId}>
              {job.type} · {job.status === 'failed' ? '失败' : '中断'} · {when(job.createdAt)}{' '}
              <Button onClick={() => navigate(`/jobs?job=${encodeURIComponent(job.jobId)}`)}>查看任务结果</Button>
            </li>)}</ul>
          </div>
        ) : null}
      </Panel>
      <Panel title="常用操作">
        <div style={row}>
          <Button onClick={() => navigate('/users')}>查找用户与预览记账</Button>
          <Button onClick={() => navigate('/storage')}>检查备份与恢复保障</Button>
          {role === 'owner' ? <Button onClick={() => navigate('/invites')}>注册与邀请</Button> : null}
          <Button onClick={() => navigate('/alerts?state=resolved')}>查看已恢复告警</Button>
        </div>
      </Panel>

      <Panel title="核心指标" note="近 15 分钟摘要；请求分析统一使用响应直方图和独立 5xx 口径。" action={<Button onClick={() => navigate('/requests?range=15m')}>进入请求分析</Button>}>
        {requests.error ? <Notice tone="bad">{requests.error}</Notice> : null}
        <div className="zc-admin-ops-band">
          <Stat label="有效响应" value={requests.data?.meta.dataAsOf ? requests.data.data.totalRequests : '未采集'} />
          <Stat label="5xx 错误率" value={requests.data?.data.errorRate5xx == null ? '—' : `${(requests.data.data.errorRate5xx * 100).toFixed(2)}%`} />
          <Stat label="P95 延迟" value={requests.data?.data.latencyMs.p95 == null ? '未采集' : `${requests.data.data.latencyMs.p95} ms`} />
        </div>
        <p style={muted}>统计采样：{when(requests.data?.meta.dataAsOf)}{requests.stale || requests.data?.meta.stale ? ' · 数据过期' : ''}</p>
      </Panel>
      <Panel title="资源摘要" action={<Button onClick={() => navigate('/monitor')}>查看运行监控</Button>}
        note="这一节的数字只是同步服务器进程本身；数据库页缓存之外的部分不在此列。">
        <div className="zc-admin-ops-band">
          <Stat label="常驻内存" tone={memoryRatio !== null && memoryRatio >= 0.85 ? 'warn' : undefined}
            value={snapshot?.process ? bytes(snapshot.process.rssBytes) : '暂无数据'}
            hint={memoryLimit ? `上限 ${bytes(memoryLimit)}，已用 ${((memoryRatio ?? 0) * 100).toFixed(1)}%` : '未设置容器上限或内存阈值'} />
          <Stat label="堆外内存" value={snapshot?.process ? bytes(snapshot.process.externalBytes) : '暂无数据'}
            hint="附件校验与备份的缓冲区在这里；只看堆会漏掉它" />
          <Stat label="CPU 占用" value={snapshot?.process.cpuPercent === null || snapshot?.process.cpuPercent === undefined ? '暂无数据' : `${snapshot.process.cpuPercent.toFixed(1)}%`}
            hint="采样窗口平均，不是瞬时值" />
          <Stat label="事件循环延迟" tone={snapshot?.process.eventLoopMeanMs !== null && snapshot?.process.eventLoopMeanMs !== undefined && snapshot.process.eventLoopMeanMs >= 50 ? 'warn' : undefined}
            value={snapshot?.process.eventLoopMeanMs === null || snapshot?.process.eventLoopMeanMs === undefined ? '暂无数据' : `${snapshot.process.eventLoopMeanMs.toFixed(1)} ms`}
            hint="单线程 Node 上，这一项升高说明同步任务堵住了请求处理" />
          <Stat label="数据库大小" value={bytes(snapshot?.storage.databaseBytes)}
            hint={snapshot?.database ? `WAL ${bytes(snapshot.storage.walBytes)} · 可回收 ${bytes(snapshot.database.freelistBytes)}` : undefined} />
        </div>
      </Panel>

      <Panel title="数据保障">
        <div className="zc-admin-ops-band">
          <Stat label="磁盘余量" tone={diskLow ? 'bad' : undefined}
            value={diskFree === null ? '暂无数据' : bytes(diskFree)}
            hint={diskFree === null || !diskTotal ? '无法读取磁盘信息' : `共 ${bytes(diskTotal)}，剩余 ${((diskFree / diskTotal) * 100).toFixed(1)}%`} />
          <Stat label="最近成功备份" tone={backup && (backup.status === 'failed' || backup.verificationOk === false) ? 'bad' : undefined}
            value={backup?.lastSuccessAt ? when(backup.lastSuccessAt) : '暂无数据'}
            hint={backup
              ? `最近尝试 ${when(backup.attemptedAt)}（${backup.status}${backup.verificationOk === false ? ' · 校验未通过' : ''}）${backup.lastVerifiedAt ? `；最近校验通过 ${when(backup.lastVerifiedAt)}` : '；尚未成功校验'}`
              : '尚未登记备份记录'} />
          <Stat label="最近数据库校验" value={typeof snapshot?.verification.database?.['checkedAt'] === 'string' ? when(String(snapshot.verification.database['checkedAt'])) : '暂无数据'}
            hint={typeof snapshot?.verification.database?.['result'] === 'string' ? `结果 ${snapshot.verification.database['result']}` : '尚未执行'} />
          <Stat label="最近附件校验" value={typeof snapshot?.verification.blobs?.['issueCount'] === 'number' ? `问题 ${snapshot.verification.blobs['issueCount']}` : '暂无数据'}
            hint="在任务中心发起" />
          <Stat label="最近清理" tone={snapshot?.cleanup.lastOk === false ? 'bad' : undefined}
            value={snapshot?.cleanup.lastFinishedAt ? when(snapshot.cleanup.lastFinishedAt) : '暂无数据'}
            hint={snapshot?.cleanup.lastOk === false ? `连续失败 ${snapshot.cleanup.consecutiveFailures} 次：${snapshot.cleanup.lastError ?? ''}` : snapshot?.cleanup.lastOk ? `释放 ${bytes(snapshot.cleanup.lastFreedBytes)}` : '尚未运行'} />
        </div>
        <p style={{ ...row, marginTop: 10 }}>
          <Button onClick={() => navigate('/storage')}>查看存储与备份</Button>
          <Button onClick={() => navigate('/jobs')}>进入任务中心</Button>
          <Button onClick={() => navigate('/sync')}>同步诊断</Button>
        </p>
      </Panel>

      <Panel title="最近管理员登录" note="只列管理后台的登录会话（同步客户端会话不在此列）。IP 来自请求来源，反向代理部署时可能是代理地址。">
        {!overview.data?.recentAdminLogins?.length ? <p style={muted}>暂无管理员登录记录。</p> : (
          <DataTable
            columns={[
              { key: 'user', header: '账号', render: (entry: AdminLoginSummary) => <>{entry.username} <span style={muted}>{roleLabel(entry.role)}</span></> },
              { key: 'at', header: '登录时间', render: (entry: AdminLoginSummary) => when(entry.at) },
              { key: 'ip', header: '来源 IP', render: (entry: AdminLoginSummary) => entry.ip || '未记录' },
              { key: 'state', header: '状态', render: (entry: AdminLoginSummary) => entry.active ? <Badge tone="ok">有效</Badge> : <Badge tone="muted">已结束</Badge> },
            ]}
            rows={overview.data.recentAdminLogins}
            rowKey={(entry) => entry.sessionId}
            empty="暂无管理员登录记录。"
          />
        )}
      </Panel>

      <MaintenancePanel client={client} role={role} view={maintenance} drain={drain} onChanged={() => overview.reload()} />
      <p className="zc-admin-runtime-note" style={muted}>服务版本 {overview.data?.version ?? '未知'} · 已运行 {snapshot ? formatUptime(snapshot.uptimeSeconds) : '未知'} · 服务器 {overview.data?.serverId ?? '未知'}</p>
      </div>
    </>
  );
}

/** Renders the shared next step as a button, so the history page and this page agree. */
function NextStep({ alert, navigate }: { alert: Alert; navigate: (to: string) => void }) {
  const next = alertNextStep(alert);
  return next ? <Button onClick={() => navigate(next.to)}>{next.label}</Button> : null;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  return [days ? `${days} 天` : '', hours ? `${hours} 小时` : '', `${minutes} 分钟`].filter(Boolean).join(' ');
}
