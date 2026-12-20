/** Trend tile and usage bar for the monitoring workspace: value first, then the short history behind it. */
import { useRef, useState } from 'react';
import { MetricLineChart } from './MetricLineChart.js';
import { areaPath, continuousRuns, linePath, nearestTime, niceAxis, summarizeSeries, type Projector, type SeriesPoint, type StatusTone } from './metric-series.js';

const SPARK_WIDTH = 240;
const SPARK_HEIGHT = 72;
const SPARK_PAD = { top: 8, right: 6, bottom: 6, left: 6 };

const clock = (time: number) => new Date(time).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * One metric: the current reading, a zero-based sparkline, and sample / average / peak.
 * "放大" opens the full chart in the same tile, so nothing covers the rest of the page.
 */
export function MetricTile({ label, value, hint, tone, points, bucketMs, formatValue, color, limit, limitLabel, seriesLabel }: {
  label: string;
  value: string;
  hint?: string | undefined;
  tone?: StatusTone | undefined;
  points: SeriesPoint[];
  bucketMs: number;
  formatValue: (value: number) => string;
  /** A design token such as `var(--cat-1)`. */
  color: string;
  /** A warning threshold drawn as a dashed line and kept inside the axis. */
  limit?: number | undefined;
  limitLabel?: string | undefined;
  seriesLabel?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const summary = summarizeSeries(points);
  const runs = continuousRuns(points, bucketMs);
  const plotted = runs.flat();
  const times = plotted.map((point) => point.time);
  const first = times[0] ?? 0;
  const last = times.at(-1) ?? first;
  const { ceiling } = niceAxis(Math.max(limit ?? 0, (summary.peak ?? 0) * 1.1));
  const baseline = SPARK_HEIGHT - SPARK_PAD.bottom;
  const plotWidth = SPARK_WIDTH - SPARK_PAD.left - SPARK_PAD.right;
  const project: Projector = {
    x: (time) => first === last ? SPARK_PAD.left + plotWidth / 2 : SPARK_PAD.left + (time - first) / (last - first) * plotWidth,
    y: (reading) => SPARK_PAD.top + (1 - Math.min(ceiling, reading) / ceiling) * (baseline - SPARK_PAD.top),
  };
  const hovered = hover === null ? undefined : plotted[hover];
  const newest = plotted.at(-1);
  const move = (event: React.PointerEvent<SVGRectElement>) => {
    const box = svgRef.current?.getBoundingClientRect();
    if (!box || !plotted.length) return;
    const svgX = (event.clientX - box.left) / box.width * SPARK_WIDTH;
    const time = first === last ? first : first + (svgX - SPARK_PAD.left) / plotWidth * (last - first);
    setHover(nearestTime(times, time));
  };
  const range = plotted.length ? `${clock(first)} → ${clock(last)}` : '时间范围内没有采样';
  return <div className="zc-admin-metric-tile" data-tone={tone === 'ok' ? undefined : tone} data-open={open || undefined}>
    <div className="zc-admin-metric-head">
      <span className="zc-admin-stat-label">{label}</span>
      <button type="button" className="zc-admin-metric-zoom" aria-expanded={open} aria-label={`${open ? '收起' : '放大'}${label}趋势`} onClick={() => { setOpen(!open); setHover(null); }}>{open ? '收起' : '放大'}</button>
    </div>
    <div className="zc-admin-metric-value">{value}</div>
    {hint ? <div className="zc-admin-stat-hint">{hint}</div> : null}
    {open
      ? <MetricLineChart label={`${label}趋势`} bucketMs={bucketMs} formatValue={formatValue} maxValue={limit} series={[{ label: seriesLabel ?? label, color, points }]} />
      : <div className="zc-admin-metric-spark">
        <svg ref={svgRef} viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`} role="img" aria-label={`${label}近期走势，${summary.samples} 个样本${summary.peak === null ? '' : `，峰值 ${formatValue(summary.peak)}`}`}>
          <line x1={SPARK_PAD.left} x2={SPARK_WIDTH - SPARK_PAD.right} y1={baseline} y2={baseline} stroke="var(--border-strong)" strokeWidth="1" />
          {limit !== undefined && limit <= ceiling ? <line x1={SPARK_PAD.left} x2={SPARK_WIDTH - SPARK_PAD.right} y1={project.y(limit)} y2={project.y(limit)} stroke="var(--warning)" strokeWidth="1" strokeDasharray="4 3"><title>{limitLabel ?? `告警线 ${formatValue(limit)}`}</title></line> : null}
          {runs.map((run, index) => <g key={index}>
            {run.length > 1 ? <path d={areaPath(run, project, baseline)} fill={color} fillOpacity="0.14" /> : null}
            {run.length > 1 ? <path d={linePath(run, project)} fill="none" stroke={color} strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" /> : <circle cx={project.x(run[0]!.time)} cy={project.y(run[0]!.value)} r="3" fill={color} />}
          </g>)}
          {newest ? <circle cx={project.x(newest.time)} cy={project.y(newest.value)} r="3.5" fill="var(--surface)" stroke={color} strokeWidth="2" /> : null}
          {hovered ? <g pointerEvents="none"><line x1={project.x(hovered.time)} x2={project.x(hovered.time)} y1={SPARK_PAD.top} y2={baseline} stroke="var(--fg)" opacity="0.4" /><circle cx={project.x(hovered.time)} cy={project.y(hovered.value)} r="4" fill={color} stroke="var(--surface)" strokeWidth="2" /></g> : null}
          {plotted.length ? <rect x={SPARK_PAD.left} y={SPARK_PAD.top} width={plotWidth} height={baseline - SPARK_PAD.top} fill="transparent" onPointerMove={move} onPointerLeave={() => setHover(null)} /> : null}
        </svg>
        <div className="zc-admin-metric-range" aria-live="off">{hovered ? `${clock(hovered.time)} · ${formatValue(hovered.value)}` : range}</div>
      </div>}
    <dl className="zc-admin-metric-foot">
      <div><dt>样本</dt><dd>{summary.samples} 个</dd></div>
      <div><dt>均值</dt><dd>{summary.average === null ? '—' : formatValue(summary.average)}</dd></div>
      <div><dt>峰值</dt><dd>{summary.peak === null ? '—' : formatValue(summary.peak)}</dd></div>
    </dl>
  </div>;
}

/**
 * A usage reading against its limit. The fill stays a neutral series colour until the ratio
 * crosses a stated threshold, so colour on this bar always means "pay attention".
 */
export function UsageBar({ label, detail, ratio, tone, statusText, note }: {
  label: string;
  /** The reading in words, e.g. "54.0 MiB / 60.6 MiB". */
  detail: string;
  /** Null when the limit is unknown: the bar is then not drawn, rather than drawn as empty. */
  ratio: number | null;
  tone: StatusTone;
  statusText?: string | undefined;
  note?: string | undefined;
}) {
  const percent = ratio === null ? null : Math.max(0, Math.min(1, ratio)) * 100;
  return <div className="zc-admin-usage" data-tone={tone === 'ok' ? undefined : tone}>
    <div className="zc-admin-usage-head">
      <span>{label}</span>
      <span className="zc-admin-usage-reading">{detail}{percent === null ? '' : <> <b>{percent.toFixed(1)}%</b></>}{tone !== 'ok' && statusText ? <> <em>{statusText}</em></> : null}</span>
    </div>
    {percent === null
      ? <div className="zc-admin-usage-unknown">未设上限，无法计算占比</div>
      : <div className="zc-admin-usage-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Number(percent.toFixed(1))}><span style={{ width: `${percent}%` }} /></div>}
    {note ? <div className="zc-admin-stat-hint">{note}</div> : null}
  </div>;
}
