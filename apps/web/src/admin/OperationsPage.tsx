import { useEffect, useState, type ReactNode } from 'react';
import type { AdminClient } from './client.js';
import { MetricLineChart } from './chart.js';
import { MetricTile } from './MetricTile.js';
import { StartupTimingPanel } from './StartupTimingPanel.js';
import { TrafficPanel } from './TrafficPanel.js';
import { DatabaseDiagnostics } from './DatabaseDiagnostics.js';
import { TrendTimeRange, trendQuery } from './TrendTimeRange.js';
import { WorkspaceTabs } from './WorkspaceTabs.js';
import { Badge, Button, DataTable, InfoDisclosure, Loading, Notice, PageHeader, Panel, RefreshControls, Stat, bytes, usePolling, useResource, when } from './ui.js';

interface Envelope<T> {
  data: T;
  meta: { generatedAt: string; dataAsOf: string | null; source: string; stale: boolean; samplingIntervalSeconds: number };
}
interface RequestSummary {
  totalRequests: number; errors5xx: number; errors4xx: number; errorRate5xx: number | null; qpsAverage: number;
  averageMs: number | null; latencyMs: { p50: number | null; p95: number | null; p99: number | null };
}
interface Requests extends RequestSummary {
  bucketMs: number;
  sourceResolution: 'minute' | 'hour'; observedSince: string | null;
  windowStart: string; windowEnd: string; note: string;
  routes: (RequestSummary & { key: string; route: string; method: string })[];
  buckets: (RequestSummary & { bucketAt: string })[];
  collector: { queueDepth: number; dropped: number; writeFailures: number; instanceId: string };
}
interface Heartbeat {
  jobKey: string; instanceId: string; status: string; lastSuccessAt: string | null; lastFailureAt: string | null;
  startedAt: string | null; durationMs: number | null; failureStreak: number; stale: boolean;
}
interface Collectors {
  jobs: Heartbeat[];
  http: { instanceId: string; queueDepth: number; dropped: number; writeFailures: number; lastSuccessAt: string | null };
}

const TITLES = { requests: '请求分析', traffic: '访问分析', startup: '打开性能', database: '数据库', collectors: '采集任务', host: '主机与容器' };
type View = keyof typeof TITLES;
const ms = (value: number | null | undefined) => value == null ? '未采集' : `${value.toFixed(1)} ms`;
const percent = (value: number | null | undefined) => value == null ? '—' : `${(value * 100).toFixed(2)}%`;
const shortTime = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleTimeString('zh-CN', { hour12: false }) : '未采集';

function samplingHeaderMeta(meta?: Envelope<unknown>['meta'], stale = false, details?: ReactNode): ReactNode {
  return <>
    <Badge tone={!meta || meta.stale || stale ? 'warn' : 'muted'}>{!meta?.dataAsOf ? '未采集' : meta.stale || stale ? '数据过期' : '已更新'}</Badge>
    <span>{shortTime(meta?.dataAsOf)}</span>
    <InfoDisclosure label="口径与来源">
      <p>数据源：{meta?.source ?? '等待连接'} · 时区：{Intl.DateTimeFormat().resolvedOptions().timeZone} · 采样：{when(meta?.dataAsOf)} · 响应：{when(meta?.generatedAt)}</p>
      {details}
    </InfoDisclosure>
  </>;
}

export function OperationsPage({ client, view, query, navigate, role }: { client: AdminClient; view: View; query: URLSearchParams; navigate: (to: string) => void; role: string }) {
  const [paused, setPaused] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [headerMeta, setHeaderMeta] = useState<ReactNode>(null);
  useEffect(() => { setHeaderMeta(null); }, [view]);
  const presets = view === 'startup' ? ['7d', '30d', '90d'] : view === 'requests' ? ['15m', '1h', '24h', '7d', '30d', '90d'] : ['1h', '24h', '7d', '30d', '90d'];
  const windowQuery = trendQuery(query, presets);
  const range = new URLSearchParams(windowQuery).get('range')!;
  const update = (patch: Record<string, string>) => {
    const next = new URLSearchParams(query);
    for (const [key, value] of Object.entries(patch)) { if (value) next.set(key, value); else next.delete(key); }
    navigate(`/${view}?${next}`);
  };
  return <>
    <PageHeader
      title={TITLES[view]}
      meta={headerMeta}
      actions={<>
        <RefreshControls onRefresh={() => setRefreshTick((tick) => tick + 1)} paused={paused} onTogglePause={() => setPaused(!paused)} />
        {view === 'database' ? <Button onClick={() => navigate('/storage')}>存储与备份</Button> : null}
      </>}
    />
    {view !== 'database' && <WorkspaceTabs path={`/${view}`} query={query} navigate={navigate} />}
    {view === 'requests' || view === 'traffic' || view === 'startup' ? (
      <div className="zc-admin-ops-toolbar">
        <TrendTimeRange label="统计时间范围" query={query} presets={presets} maxDays={90} onChange={update} />
      </div>
    ) : null}
    {view === 'requests' ? <RequestsPanel client={client} range={range} windowQuery={windowQuery} route={query.get('route') ?? ''} paused={paused} refreshTick={refreshTick} onHeaderMeta={setHeaderMeta} update={update} navigate={navigate} /> : null}
    {view === 'traffic' ? <TrafficPanel client={client} range={range} windowQuery={windowQuery} paused={paused} refreshTick={refreshTick} onHeaderMeta={setHeaderMeta} country={query.get('country') ?? ''} onCountry={(country) => update({ country })} /> : null}
    {view === 'startup' ? <StartupTimingPanel client={client} range={range === '30d' || range === '90d' ? range : '7d'} windowQuery={windowQuery} paused={paused} refreshTick={refreshTick} onHeaderMeta={setHeaderMeta} /> : null}
    {view === 'database' ? <DatabaseDiagnostics client={client} paused={paused} refreshTick={refreshTick} onHeaderMeta={setHeaderMeta} role={role} onJob={(id) => navigate(`/jobs?job=${encodeURIComponent(id)}`)} /> : null}
    {view === 'collectors' ? <CollectorsPanel client={client} paused={paused} refreshTick={refreshTick} onHeaderMeta={setHeaderMeta} /> : null}
    {view === 'host' ? <HostPanel client={client} paused={paused} refreshTick={refreshTick} onHeaderMeta={setHeaderMeta} /> : null}
  </>;
}

function HostPanel({ client, paused, refreshTick = 0, onHeaderMeta }: { client: AdminClient; paused: boolean; refreshTick?: number; onHeaderMeta?: (meta: ReactNode) => void }) {
  const resource = useResource(() => client.request<Envelope<null | { active: boolean; targetStatus: string; failures: string[]; disk: null | { availableBytes: number; totalBytes: number; inodeAvailable: number; inodeTotal: number }; containers: { name: string; running: boolean; health: string; oomKilled: boolean; restartCount: number }[]; delivery: { status: string; code: string } }>>('/ops/host'), []);
  usePolling(resource.reload, 30000, !paused);
  useEffect(() => { if (refreshTick > 0) resource.reload(); }, [refreshTick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    onHeaderMeta?.(samplingHeaderMeta(resource.data?.meta, resource.stale, <p>当前状态快照，不提供历史区间。探活来自独立宿主机进程；整台服务器宕机或断网仍需异机探测，Bark 受理不等于手机已展示通知。</p>));
  }, [resource.data, resource.stale, onHeaderMeta]);
  const data = resource.data?.data;
  return <>
    <Loading loading={resource.loading} error={resource.error} stale={resource.stale} />
    {!data ? <Notice tone="warn">未采集。请在 Linux 宿主机启用独立探活 timer，并将状态文件写入应用数据目录的 host-observability.json。未安装前无法报告容器停止、OOM 或进程退出告警。</Notice> : <>
      <Panel title="宿主机探测">
        <div className="zc-admin-ops-band">
          <Stat label="应用探活" value={resource.stale || resource.data?.meta.stale ? '数据过期' : data.targetStatus === 'healthy' ? '可应答' : '不可用'} tone={data.targetStatus === 'healthy' ? undefined : 'bad'} />
          <Stat label="磁盘可用空间" value={data.disk ? bytes(data.disk.availableBytes) : '未采集'} />
          <Stat label="可用 inode" value={data.disk?.inodeAvailable?.toLocaleString() ?? '未采集'} />
          <Stat label="推送受理状态" value={data.delivery.status} hint={data.delivery.code} />
        </div>
        {data.failures.length ? <Notice tone="warn">{data.failures.join('；')}</Notice> : null}
      </Panel>
      <Panel title="容器状态"><DataTable rows={data.containers} rowKey={(r) => r.name} empty="未配置容器白名单。" columns={[
        { key: 'name', header: '容器', render: (r) => r.name },
        { key: 'running', header: '运行', render: (r) => resource.data?.meta.stale || resource.stale ? '数据过期' : r.running ? '运行中' : '已停止' },
        { key: 'health', header: '健康检查', render: (r) => r.health },
        { key: 'oom', header: 'OOM', render: (r) => r.oomKilled ? '是' : '否' },
        { key: 'restarts', header: '重启次数', render: (r) => r.restartCount },
      ]} /></Panel>
    </>}
  </>;
}

export function RequestsPanel({ client, range, windowQuery = `range=${range}`, route = '', paused = false, refreshTick = 0, onHeaderMeta, update, navigate }: { client: AdminClient; range: string; windowQuery?: string; route?: string; paused?: boolean; refreshTick?: number; onHeaderMeta?: (meta: ReactNode) => void; update?: (patch: Record<string, string>) => void; navigate: (to: string) => void }) {
  const resource = useResource(() => client.request<Envelope<Requests>>(`/ops/requests/summary?${windowQuery}&route=${encodeURIComponent(route)}`), [windowQuery, route]);
  usePolling(resource.reload, 30000, !paused);
  useEffect(() => { if (refreshTick > 0) resource.reload(); }, [refreshTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const data = resource.data?.data;
  useEffect(() => {
    onHeaderMeta?.(samplingHeaderMeta(resource.data?.meta, resource.stale, <>
      {data ? <p>统计窗口：{when(data.windowStart)} 至 {when(data.windowEnd)}（按完整 UTC {data.sourceResolution === 'hour' ? '小时' : '分钟'}桶覆盖边界；无请求时延迟与错误率为空）。</p> : null}
      <p>显示与保存按本地时间，查询转为 UTC，最多 90 天。分钟数据保留 7 天，更早转为小时汇总保留 90 天；升级前已清理的数据无法恢复。{data?.observedSince ? `本区间最早保留样本：${when(data.observedSince)}。` : ''}</p>
      {data?.note ? <p>{data.note}</p> : null}
    </>));
  }, [resource.data, resource.stale, onHeaderMeta]); // eslint-disable-line react-hooks/exhaustive-deps
  const available = data && resource.data?.meta.dataAsOf;
  const bucketMs = data?.bucketMs ?? (range === '15m' || range === '1h' ? 60000 : 3600000);
  const buckets = data?.buckets ?? [];
  const count = (n: number) => Math.round(n).toLocaleString();
  const qps = (n: number) => n.toFixed(2);
  const pct = (n: number) => `${n.toFixed(2)}%`;
  const msAxis = (n: number) => `${n.toFixed(0)} ms`;
  return <>
    <Loading loading={resource.loading} error={resource.error} stale={resource.stale} />
    <Panel title={route ? `${route} · 请求表现` : 'API 请求表现'} action={route ? <Button onClick={() => update?.({ route: '' })}>全部路由</Button> : undefined}>
      <div className="zc-admin-ops-band">
        <MetricTile
          label="有效响应"
          value={available ? data.totalRequests.toLocaleString() : '未采集'}
          hint="所选统计窗口内"
          points={buckets.map((r) => ({ at: r.bucketAt, value: r.totalRequests }))}
          bucketMs={bucketMs}
          formatValue={count}
          color="var(--cat-1)"
          seriesLabel="有效响应"
        />
        <MetricTile
          label="平均 QPS"
          value={available ? data.qpsAverage.toFixed(2) : '—'}
          hint="响应数 / 窗口秒数"
          points={buckets.map((r) => ({ at: r.bucketAt, value: r.qpsAverage }))}
          bucketMs={bucketMs}
          formatValue={qps}
          color="var(--cat-2)"
          seriesLabel="QPS"
        />
        <MetricTile
          label="5xx 错误率"
          value={available ? percent(data.errorRate5xx) : '—'}
          hint={available ? `${data.errors5xx} 次 5xx / ${data.totalRequests} 次响应` : '等待样本'}
          tone={data?.errors5xx ? 'bad' : undefined}
          points={buckets.map((r) => ({ at: r.bucketAt, value: r.errorRate5xx == null ? null : r.errorRate5xx * 100 }))}
          bucketMs={bucketMs}
          formatValue={pct}
          color="var(--danger)"
          seriesLabel="5xx 错误率"
        />
        <MetricTile
          label="P95 响应耗时"
          value={available ? ms(data.latencyMs.p95) : '未采集'}
          hint="直方图桶近似 · ms"
          points={buckets.map((r) => ({ at: r.bucketAt, value: r.latencyMs.p95 }))}
          bucketMs={bucketMs}
          formatValue={msAxis}
          color="var(--cat-3)"
          seriesLabel="P95 耗时"
        />
      </div>
      <p className="zc-admin-subline">P50 {ms(data?.latencyMs.p50)} · P99 {ms(data?.latencyMs.p99)} · 4xx {data?.errors4xx ?? '—'} 次</p>
    </Panel>
    <div className="zc-admin-monitor-grid">
      <Panel title="请求量与 5xx">
        <MetricLineChart label="API 请求量与 5xx 趋势" bucketMs={bucketMs} formatValue={(n) => n.toFixed(0)} series={[
          { label: '有效响应', color: 'var(--cat-1)', points: buckets.map((r) => ({ at: r.bucketAt, value: r.totalRequests })) },
          { label: '5xx', color: 'var(--danger)', points: buckets.map((r) => ({ at: r.bucketAt, value: r.errors5xx })) },
        ]} />
      </Panel>
      <Panel title="响应延迟趋势">
        <MetricLineChart label="API P95 与 P50 延迟趋势" bucketMs={bucketMs} formatValue={msAxis} series={[
          { label: 'P95', color: 'var(--cat-3)', points: buckets.map((r) => ({ at: r.bucketAt, value: r.latencyMs.p95 })) },
          { label: 'P50', color: 'var(--cat-2)', points: buckets.map((r) => ({ at: r.bucketAt, value: r.latencyMs.p50 })) },
        ]} />
      </Panel>
    </div>
    <Panel title="路由排行" action={<Button onClick={() => navigate('/access-logs')}>查看访问日志</Button>}>
      <DataTable rows={data?.routes ?? []} rowKey={(r) => r.key} empty="此窗口尚无已落库请求，采集周期为 30 秒。" columns={[
        { key: 'method', header: '方法', render: (r: Requests['routes'][number]) => r.method },
        { key: 'route', header: '路由', render: (r: Requests['routes'][number]) => <button className="zc-admin-inline-link" onClick={() => update?.({ route: r.route })}>{r.route}</button> },
        { key: 'count', header: '响应数', render: (r: Requests['routes'][number]) => r.totalRequests },
        { key: 'errors', header: '5xx / 响应数', render: (r: Requests['routes'][number]) => `${r.errors5xx} / ${r.totalRequests}` },
        { key: 'p95', header: 'P95 · ms', render: (r: Requests['routes'][number]) => ms(r.latencyMs.p95) },
      ]} />
    </Panel>
  </>;
}

function CollectorsPanel({ client, paused, refreshTick = 0, onHeaderMeta }: { client: AdminClient; paused: boolean; refreshTick?: number; onHeaderMeta?: (meta: ReactNode) => void }) {
  const resource = useResource(() => client.request<Envelope<Collectors>>('/ops/jobs/heartbeats'), []);
  usePolling(resource.reload, 30000, !paused);
  useEffect(() => { if (refreshTick > 0) resource.reload(); }, [refreshTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const data = resource.data?.data;
  useEffect(() => {
    onHeaderMeta?.(samplingHeaderMeta(resource.data?.meta, resource.stale, <p>当前状态快照。超时优先于失败，失败优先于过期；当前实例：{data?.http.instanceId ?? '等待采集'}。宿主机探活独立于此进程。</p>));
  }, [resource.data, resource.stale, onHeaderMeta]); // eslint-disable-line react-hooks/exhaustive-deps
  const names: Record<string, string> = { running: '采集中', timeout: '执行超时', failed: '最近采集失败', stale: '数据过期', healthy: '正常', unknown: '未采集' };
  return <>
    <Loading loading={resource.loading} error={resource.error} stale={resource.stale} />
    <Panel title="采集器健康">
      <div className="zc-admin-ops-band">
        <Stat label="待写入维度" value={data?.http.queueDepth ?? '未采集'} hint="最多 2,000 个维度桶" />
        <Stat label="丢弃请求样本" value={data?.http.dropped ?? '未采集'} tone={data?.http.dropped ? 'warn' : undefined} />
        <Stat label="写入失败" value={data?.http.writeFailures ?? '未采集'} tone={data?.http.writeFailures ? 'bad' : undefined} />
      </div>
      <DataTable rows={data?.jobs ?? []} rowKey={(r) => r.jobKey} empty="采集任务尚未完成首个周期。" columns={[
        { key: 'key', header: '采集任务', render: (r: Heartbeat) => <>{r.jobKey}<small>Node / HTTP / 系统资源 · 30 秒</small></> },
        { key: 'status', header: '状态', render: (r: Heartbeat) => <><Badge tone={r.status === 'healthy' && !resource.stale ? 'ok' : 'warn'}>{resource.stale ? '状态未知' : names[r.status] ?? r.status}</Badge>{r.stale && r.status === 'failed' ? ' · 已过期' : ''}</> },
        { key: 'success', header: '最后成功', render: (r: Heartbeat) => when(r.lastSuccessAt) },
        { key: 'failure', header: '最后失败', render: (r: Heartbeat) => when(r.lastFailureAt) },
        { key: 'duration', header: '执行耗时', render: (r: Heartbeat) => ms(r.durationMs) },
        { key: 'streak', header: '连续失败', render: (r: Heartbeat) => r.failureStreak },
      ]} />
    </Panel>
  </>;
}
