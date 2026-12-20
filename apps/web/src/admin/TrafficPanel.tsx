import { useEffect, type ReactNode } from 'react';
import type { AdminClient } from './client.js';
import { MetricLineChart } from './chart.js';
import { Badge, Button, DataTable, InfoDisclosure, Loading, Panel, Stat, usePolling, useResource, when } from './ui.js';

interface Traffic {
  from: string; until: string; granularity: 'minute' | 'hour' | 'day';
  pv: number; uv: number; observedSince: string | null; countryAvailable: boolean; note: string;
  sessions: number; activeVisitors5m: number; activeVisitors30m: number; geoUnknownRatio: number | null;
  dataAsOf: string | null; generatedAt: string; source: string;
  buckets: { bucketAt: string; pv: number; uv: number }[];
  countries: { country: string | null; pv: number; uv: number }[];
  pages: { page: string; pv: number; uv: number }[];
}

function countryName(code: string | null): string {
  if (!code) return '未知地区';
  try { return new Intl.DisplayNames(['zh-CN'], { type: 'region' }).of(code) ?? code; }
  catch { return code; }
}

const shortTime = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleTimeString('zh-CN', { hour12: false }) : '未采集';

export function TrafficPanel({ client, range, windowQuery = `range=${range}`, paused = false, refreshTick = 0, onHeaderMeta, country = '', onCountry }: { client: AdminClient; range: string; windowQuery?: string; paused?: boolean; refreshTick?: number; onHeaderMeta?: (meta: ReactNode) => void; country?: string; onCountry?: (country: string) => void }) {
  const resource = useResource(() => client.request<Traffic>(`/traffic?${windowQuery}&country=${encodeURIComponent(country)}`), [windowQuery, country]);
  usePolling(resource.reload, 30000, !paused);
  useEffect(() => { if (refreshTick > 0) resource.reload(); }, [refreshTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const data = resource.data;
  useEffect(() => {
    onHeaderMeta?.(<>
      <Badge tone={resource.stale ? 'warn' : 'muted'}>{resource.stale ? '数据过期' : data?.dataAsOf ? '已更新' : '未采集'}</Badge>
      <span>{shortTime(data?.dataAsOf)}</span>
      <InfoDisclosure label="口径与来源">
        <p>数据源：{data?.source ?? '等待采集'} · 窗口：{data ? `${when(data.from)} 至 ${when(data.until)}` : '等待统计'} · 响应：{when(data?.generatedAt)}</p>
        <p>统计本站网页入口和管理页面切换；UV 按浏览器标识去重（清除存储或跨设备会重新计数），活跃基于页面浏览估算，不等于实时在线人数。已排除常见 Bot User-Agent 和健康探针。</p>
        {data?.note ? <p>{data.note}</p> : null}
      </InfoDisclosure>
    </>);
  }, [resource.data, resource.stale, onHeaderMeta]); // eslint-disable-line react-hooks/exhaustive-deps
  return <section className="zc-admin-monitor-section">
    <Loading loading={resource.loading} error={resource.error} stale={resource.stale} />
    <Panel title="页面访问" action={country ? <Button onClick={() => onCountry?.('')}>清除地区：{countryName(country === 'unknown' ? null : country)}</Button> : undefined}>
      <div className="zc-admin-ops-band">
        <Stat label="PV · 页面访问" value={data ? String(data.pv) : '暂无数据'} />
        <Stat label="UV · 去重浏览器" value={data ? String(data.uv) : '暂无数据'} />
        <Stat label={range === 'custom' ? '区间结束前 5 分钟活跃' : '近 5 分钟活跃'} value={data ? String(data.activeVisitors5m) : '未采集'} />
        <Stat label="会话" value={data ? String(data.sessions) : '未采集'} hint="空闲 30 分钟后重计" />
      </div>
      <p className="zc-admin-subline">{range === 'custom' ? '区间结束前' : '近'} 30 分钟活跃 {data?.activeVisitors30m ?? '—'}{data?.pv === 0 ? ' · 选定范围内尚无网页访问上报' : ''}</p>
    </Panel>
    <Panel title="访问趋势">
      <MetricLineChart label={range === 'custom' ? '访问趋势，自定义区间' : `访问趋势，近 ${range}`} bucketMs={data?.granularity === 'minute' ? 60_000 : data?.granularity === 'hour' ? 3_600_000 : 86_400_000}
        formatValue={(value) => value.toFixed(0)} series={[
          { label: 'PV', color: 'var(--cat-1)', points: (data?.buckets ?? []).map((row) => ({ at: row.bucketAt, value: row.pv })) },
          { label: 'UV', color: 'var(--cat-2)', points: (data?.buckets ?? []).map((row) => ({ at: row.bucketAt, value: row.uv })) },
        ]} />
    </Panel>
    <div className="zc-admin-monitor-grid">
      <Panel title="地区分布" note={data?.countryAvailable ? `未知比例 ${data.geoUnknownRatio == null ? '—' : `${(data.geoUnknownRatio * 100).toFixed(1)}%`}` : '未配置 TRAFFIC_COUNTRY_HEADER'}>
        <DataTable rows={data?.countries ?? []} rowKey={(row) => row.country ?? 'unknown'} empty="暂无地区数据"
          columns={[
            { key: 'country', header: '国家或地区', render: (row: Traffic['countries'][number]) => onCountry ? <button className="zc-admin-inline-link" onClick={() => onCountry(row.country ?? 'unknown')}>{countryName(row.country)}</button> : countryName(row.country) },
            { key: 'pv', header: 'PV', render: (row: Traffic['countries'][number]) => String(row.pv) },
            { key: 'uv', header: 'UV', render: (row: Traffic['countries'][number]) => String(row.uv) },
          ]} />
      </Panel>
      <Panel title="访问页面">
        <DataTable rows={data?.pages ?? []} rowKey={(row) => row.page} empty="暂无访问页面"
          columns={[
            { key: 'page', header: '页面', render: (row: Traffic['pages'][number]) => row.page },
            { key: 'pv', header: 'PV', render: (row: Traffic['pages'][number]) => String(row.pv) },
            { key: 'uv', header: 'UV', render: (row: Traffic['pages'][number]) => String(row.uv) },
          ]} />
      </Panel>
    </div>
  </section>;
}
