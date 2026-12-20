import { useState } from 'react';
import type { AdminClient } from './client.js';
import { MetricLineChart } from './chart.js';
import { MetricCatalog } from './MetricCatalog.js';
import { MetricTile, UsageBar } from './MetricTile.js';
import { toneForRatio } from './metric-series.js';
import { TrendTimeRange, trendQuery } from './TrendTimeRange.js';
import { WorkspaceTabs } from './WorkspaceTabs.js';
import type { Metrics, Overview, SystemMetrics, SystemMonitorReading } from './types.js';
import { Badge, Button, DataTable, InfoDisclosure, Loading, Notice, PageHeader, Panel, RefreshControls, bytes, usePolling, useResource, when } from './ui.js';

const RANGES = ['1h','24h','7d','30d','90d'] as const;
const ratioOf = (used: number | null | undefined, total: number | null | undefined) => used == null || !total ? null : used / total;
const percent = (n: number) => `${n.toFixed(1)}%`;
const perSecond = (n: number) => `${bytes(n)}/s`;
const milliseconds = (n: number) => `${n.toFixed(1)} ms`;
function duration(seconds: number | undefined): string {
  if (seconds === undefined) return '未采集';
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} 分`;
  if (seconds < 172800) return `${(seconds / 3600).toFixed(1)} 小时`;
  return `${(seconds / 86400).toFixed(1)} 天`;
}

export function MonitorPage({ client, query, navigate }: { client: AdminClient; role: string; query: URLSearchParams; navigate: (path: string) => void }) {
  const windowQuery = trendQuery(query, [...RANGES]);
  const range = new URLSearchParams(windowQuery).get('range')!;
  const view = query.get('view') === 'system' ? 'system' : query.get('view') === 'metrics' ? 'metrics' : 'application';
  const update = (patch: Record<string, string>) => { const next = new URLSearchParams(query); for (const [key, value] of Object.entries(patch)) { if (value) next.set(key, value); else next.delete(key); } navigate(`/monitor?${next}`); };
  const [paused, setPaused] = useState(false);
  const overview = useResource(() => client.request<Overview>('/overview'), []);
  const system = useResource(() => client.request<SystemMonitorReading>('/system'), []);
  const metrics = useResource(() => client.request<Metrics>(`/metrics?${windowQuery}`), [windowQuery]);
  const history = useResource(() => client.request<SystemMetrics>(`/system/metrics?${windowQuery}`), [windowQuery]);
  const refresh = () => { overview.reload(); system.reload(); metrics.reload(); history.reload(); };
  usePolling(refresh, 30000, !paused);
  const current = overview.data?.snapshot.process;
  const reading = system.data;
  const scope = reading?.scope === 'container' ? '容器' : '主机';
  const stale = overview.stale || system.stale || metrics.stale || history.stale || overview.data?.snapshot.stale;
  const granularity = view === 'system' ? history.data?.granularity : metrics.data?.granularity;
  const bucketMs = granularity === 'minute' ? 60_000 : granularity === 'day' ? 86_400_000 : 3_600_000;
  const ms = (n: number | null | undefined) => n == null ? '未采集' : `${n.toFixed(1)} ms`;
  // A bucket that carries no process reading is "not sampled", not "zero usage".
  const processSeries = (pick: (row: Metrics['buckets'][number]) => number) =>
    (metrics.data?.buckets ?? []).map((row) => ({ at: row.bucketAt, value: row.rssBytes ? pick(row) : null }));
  const systemSeries = (pick: (row: SystemMetrics['buckets'][number]) => number | null) =>
    (history.data?.buckets ?? []).map((row) => ({ at: row.bucketAt, value: pick(row) }));
  const heapRatio = ratioOf(current?.heapUsedBytes, current?.heapLimitBytes);
  const systemMemoryRatio = ratioOf(reading?.memoryUsedBytes, reading?.memoryTotalBytes);
  const shortTime = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleTimeString('zh-CN', { hour12: false }) : '未采集';
  const provenanceDetails = <InfoDisclosure label="口径与来源">
    <p>来源：{view === 'application' ? 'Node process API' : reading?.scope === 'container' ? 'cgroup / 当前命名空间' : '操作系统'} · 采样：{when(overview.data?.snapshot.sampledAt)} · 时区：{Intl.DateTimeFormat().resolvedOptions().timeZone}</p>
    <p>顶部当前读数不受历史区间影响；趋势按完整 UTC 分钟／小时桶覆盖边界，历史值为分桶峰值，缺失采样断线不补零。{metrics.data ? `当前窗口：${when(metrics.data.from)} 至 ${when(metrics.data.until)}。` : ''}</p>
  </InfoDisclosure>;
  return <>
    <PageHeader
      title="运行监控"
      meta={<>
        <Badge tone={stale ? 'warn' : 'muted'}>{stale ? '数据过期' : overview.data ? '已更新' : '未采集'}</Badge>
        <span>{shortTime(overview.data?.snapshot.sampledAt)}</span>
        {provenanceDetails}
      </>}
      actions={<RefreshControls onRefresh={refresh} paused={paused} onTogglePause={() => setPaused(!paused)} />}
    />
    <WorkspaceTabs path="/monitor" query={query} navigate={navigate} />
    <div className="zc-admin-ops-toolbar">
      <TrendTimeRange label="历史趋势时间范围" query={query} presets={[...RANGES]} maxDays={90} onChange={update} />
    </div>
    <Loading loading={overview.loading || system.loading || metrics.loading || history.loading} error={overview.error || system.error || metrics.error || history.error} stale={Boolean(stale)} />
    {view === 'metrics' ? <MetricCatalog metrics={metrics.data} system={history.data} reading={reading} range={range} /> : view === 'application' ? <>
      <Panel title="Node 进程">
        <div className="zc-admin-ops-band">
          <MetricTile label="进程内存 (RSS)" value={current ? bytes(current.rssBytes) : '未采集'} hint={current ? `V8 堆 ${bytes(current.heapUsedBytes)} / ${bytes(current.heapTotalBytes)}` : undefined} points={processSeries((row) => row.rssBytes)} bucketMs={bucketMs} formatValue={bytes} color="var(--cat-1)" seriesLabel="RSS" />
          <MetricTile label="V8 堆已用" value={current ? bytes(current.heapUsedBytes) : '未采集'} hint={current?.heapLimitBytes ? `堆上限 ${bytes(current.heapLimitBytes)}` : '堆上限未读取'} tone={toneForRatio(heapRatio)} points={processSeries((row) => row.heapUsedBytes)} bucketMs={bucketMs} formatValue={bytes} color="var(--cat-2)" limit={current?.heapLimitBytes ?? undefined} limitLabel="V8 堆上限" seriesLabel="V8 堆" />
          <MetricTile label="事件循环延迟 (P95)" value={ms(current?.eventLoopP95Ms)} hint={`P99 ${ms(current?.eventLoopP99Ms)} · 均值 ${ms(current?.eventLoopMeanMs)}`} points={processSeries((row) => row.eventLoopMaxMs)} bucketMs={bucketMs} formatValue={milliseconds} color="var(--cat-3)" seriesLabel="桶内最大延迟" />
          <MetricTile label="进程 CPU (单核基准)" value={current?.cpuPercent == null ? '未采集' : percent(current.cpuPercent)} hint={`运行 ${duration(overview.data?.snapshot.uptimeSeconds)} · PID ${current?.pid ?? '未采集'}`} points={processSeries((row) => row.cpuPercent)} bucketMs={bucketMs} formatValue={percent} color="var(--cat-4)" seriesLabel="CPU" />
        </div>
      </Panel>
      <div className="zc-admin-monitor-grid">
        <Panel title="内存口径" note="进程、V8 堆、容器和宿主机是不同口径，各自对照自己的上限。">
          <div className="zc-admin-usage-list">
            <UsageBar label="进程常驻 RSS" detail={current ? `${bytes(current.rssBytes)} / ${current.constrainedBytes ? bytes(current.constrainedBytes) : '未设上限'}` : '未采集'} ratio={ratioOf(current?.rssBytes, current?.constrainedBytes)} tone={toneForRatio(ratioOf(current?.rssBytes, current?.constrainedBytes))} statusText="接近容器上限" note={current?.constrainedBytes ? undefined : '容器未配置内存限额，不计算占比。'} />
            <UsageBar label="V8 堆" detail={current ? `${bytes(current.heapUsedBytes)} / ${current.heapLimitBytes ? bytes(current.heapLimitBytes) : `${bytes(current.heapTotalBytes)}（已分配）`}` : '未采集'} ratio={heapRatio ?? ratioOf(current?.heapUsedBytes, current?.heapTotalBytes)} tone={toneForRatio(heapRatio)} statusText="接近堆上限" note={current?.heapLimitBytes ? undefined : '未读到堆上限：已分配堆会随用量增长，占比不作告警依据。'} />
            <UsageBar label={`${scope}内存`} detail={reading?.memoryUsedBytes == null ? '未采集' : `${bytes(reading.memoryUsedBytes)} / ${reading.memoryTotalBytes ? bytes(reading.memoryTotalBytes) : '未设上限'}`} ratio={systemMemoryRatio} tone={toneForRatio(systemMemoryRatio)} statusText="内存紧张" />
          </div>
          <dl className="zc-admin-ops-facts"><div><dt>堆外 external</dt><dd>{current ? bytes(current.externalBytes) : '未采集'}</dd></div><div><dt>ArrayBuffers</dt><dd>{current ? bytes(current.arrayBuffersBytes) : '未采集'}</dd></div></dl>
        </Panel>
        <Panel title="运行时与宿主信息">
          <dl className="zc-admin-ops-facts">
            <div><dt>Node 版本</dt><dd>{current?.nodeVersion ?? '未采集'}</dd></div>
            <div><dt>操作系统</dt><dd>{current?.host ? `${current.host.osName} · ${current.host.arch}` : '未采集'}</dd></div>
            <div><dt>环境 / 主机名</dt><dd>{current?.host ? `${current.host.environment ?? '未设置'} · ${current.host.hostname}` : '未采集'}</dd></div>
            <div><dt>启动时间 / PID</dt><dd>{when(current?.startedAt)} · PID {current?.pid ?? '未采集'}</dd></div>
            <div><dt>CPU</dt><dd>{current?.host ? `${current.host.cpuCount} 核${current.host.cpuModel ? ` · ${current.host.cpuModel}` : ''}` : '未采集'}</dd></div>
            <div><dt>宿主负载 (1/5/15m)</dt><dd>{current?.host?.loadAverage ? current.host.loadAverage.map((v) => v.toFixed(2)).join(' / ') : current?.host?.platform === 'win32' ? 'Windows 无此指标' : '未采集'}</dd></div>
            <div><dt>事件循环 P95 / P99</dt><dd>{ms(current?.eventLoopP95Ms)} / {ms(current?.eventLoopP99Ms)}</dd></div>
            <div><dt>事件循环均值 / 最大</dt><dd>{ms(current?.eventLoopMeanMs)} / {ms(current?.eventLoopMaxMs)}</dd></div>
          </dl>
        </Panel>
      </div>
    </> : <>
      <Panel title={`${scope}资源`} note={reading?.scope === 'container' ? 'CPU/内存来自 cgroup；其他指标来自当前命名空间。完整宿主机与容器生命周期状态进入“主机与容器”。' : '直接运行时采集当前主机可见资源。独立探活和容器生命周期状态进入“主机与容器”。'}>
        <div className="zc-admin-ops-band">
          <MetricTile label={`${scope} CPU`} value={reading?.cpuPercent == null ? '未采集' : percent(reading.cpuPercent)} points={systemSeries((row) => row.cpuPercent)} bucketMs={bucketMs} formatValue={percent} color="var(--cat-4)" seriesLabel="CPU" />
          <MetricTile label={`${scope}内存`} value={reading?.memoryUsedBytes == null ? '未采集' : bytes(reading.memoryUsedBytes)} hint={reading?.memoryTotalBytes == null ? '总量或限额未配置' : `总量 / 限额 ${bytes(reading.memoryTotalBytes)}`} tone={toneForRatio(systemMemoryRatio)} points={systemSeries((row) => row.memoryUsedBytes)} bucketMs={bucketMs} formatValue={bytes} color="var(--cat-1)" limit={reading?.memoryTotalBytes ?? undefined} limitLabel="内存总量 / 限额" seriesLabel="已用内存" />
          <MetricTile label="网络接收" value={reading?.networkRxBytesPerSecond == null ? '未采集' : perSecond(reading.networkRxBytesPerSecond)} points={systemSeries((row) => row.networkRxBytesPerSecond)} bucketMs={bucketMs} formatValue={perSecond} color="var(--cat-2)" seriesLabel="接收" />
          <MetricTile label="网络发送" value={reading?.networkTxBytesPerSecond == null ? '未采集' : perSecond(reading.networkTxBytesPerSecond)} points={systemSeries((row) => row.networkTxBytesPerSecond)} bucketMs={bucketMs} formatValue={perSecond} color="var(--cat-3)" seriesLabel="发送" />
        </div>
        {reading?.unavailable.length ? <Notice tone="warn">{reading.unavailable.join('；')}</Notice> : null}
        <div style={{ marginTop: 12 }}><Button onClick={() => navigate('/host')}>独立宿主机与容器探测</Button></div>
      </Panel>
      <Panel title="磁盘 IO 趋势"><MetricLineChart label="系统磁盘 IO 趋势" bucketMs={bucketMs} formatValue={perSecond} series={[
        { label: '读取', color: 'var(--cat-1)', points: systemSeries((row) => row.diskReadBytesPerSecond) },
        { label: '写入', color: 'var(--cat-3)', points: systemSeries((row) => row.diskWriteBytesPerSecond) },
      ]} /></Panel>
      <Panel title="可见进程"><DataTable rows={reading?.topProcesses ?? []} rowKey={(r) => String(r.pid)} empty="未采集到进程列表。" columns={[{ key: 'name', header: '进程', render: (r) => r.name },{ key: 'pid', header: 'PID', render: (r) => r.pid },{ key: 'cpu', header: 'CPU', render: (r) => `${r.cpuPercent.toFixed(1)}%` },{ key: 'rss', header: 'RSS', render: (r) => bytes(r.rssBytes) }]} /></Panel>
    </>}
  </>;
}
