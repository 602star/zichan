/** Time-series line chart for the monitoring workspace, drawn as plain SVG so the console needs no chart library. */
import { useRef, useState } from 'react';
import { areaPath, continuousRuns, linePath, niceAxis, nearestTime, type Projector, type SeriesPoint } from './metric-series.js';

export interface LineSeries {
  label: string;
  /** A design token such as `var(--cat-1)`; series colour never encodes success or failure. */
  color: string;
  points: SeriesPoint[];
}

const WIDTH = 720;
const LEFT = 64;
const RIGHT = 20;
const TOP = 16;
const BOTTOM = 30;

const wide = /[\u2e80-\u9fff\uff00-\uffef]/;
const textWidth = (text: string) => [...text].reduce((sum, char) => sum + (wide.test(char) ? 12 : 6.6), 0);
const clock = (time: number) => new Date(time).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/**
 * Zero-based line chart with a soft area under each run, a hover crosshair and a tooltip.
 *
 * Missing samples break the line instead of being drawn as zero; individual markers appear only
 * on hover, for the newest sample and for a sample that has no neighbour to connect to.
 */
export function MetricLineChart({ series, label, formatValue, bucketMs, maxValue, height = 220 }: {
  series: LineSeries[];
  label: string;
  formatValue: (value: number) => string;
  bucketMs: number;
  maxValue?: number;
  height?: number;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const runs = series.map((entry) => ({ ...entry, runs: continuousRuns(entry.points, bucketMs) }));
  const plotted = runs.flatMap((entry) => entry.runs.flat());
  const times = [...new Set(plotted.map((point) => point.time))].sort((a, b) => a - b);
  const first = times[0] ?? Date.now();
  const last = times.at(-1) ?? first;
  const highest = Math.max(0, ...plotted.map((point) => point.value));
  const { ceiling, ticks } = niceAxis(Math.max(maxValue ?? 0, highest * 1.05));
  const plotWidth = WIDTH - LEFT - RIGHT;
  const baseline = height - BOTTOM;
  const project: Projector = {
    x: (time) => first === last ? LEFT + plotWidth / 2 : LEFT + (time - first) / (last - first) * plotWidth,
    y: (value) => TOP + (1 - Math.min(ceiling, value) / ceiling) * (baseline - TOP),
  };
  const axisTimes = first === last ? [first] : [0, 1 / 3, 2 / 3, 1].map((fraction) => first + (last - first) * fraction);
  const hoverTime = hoverIndex === null ? null : times[hoverIndex] ?? null;
  const hoverRows = hoverTime === null ? [] : runs.flatMap((entry) => {
    const point = entry.runs.flat().find((candidate) => candidate.time === hoverTime);
    return point ? [{ label: entry.label, color: entry.color, value: point.value }] : [];
  });
  const move = (event: React.PointerEvent<SVGRectElement>) => {
    const box = svgRef.current?.getBoundingClientRect();
    if (!box || !times.length) return;
    const svgX = (event.clientX - box.left) / box.width * WIDTH;
    const time = first === last ? first : first + (svgX - LEFT) / plotWidth * (last - first);
    setHoverIndex(nearestTime(times, time));
  };
  const tipLines = hoverTime === null ? [] : [clock(hoverTime), ...hoverRows.map((row) => `${row.label}  ${formatValue(row.value)}`)];
  const tipWidth = Math.max(0, ...tipLines.map(textWidth)) + 28;
  const tipHeight = tipLines.length * 18 + 12;
  const hoverX = hoverTime === null ? 0 : project.x(hoverTime);
  const tipX = hoverX > WIDTH / 2 ? hoverX - tipWidth - 12 : hoverX + 12;
  return <figure className="zc-admin-line-chart">
    <svg ref={svgRef} viewBox={`0 0 ${WIDTH} ${height}`} role="img" aria-label={label}>
      {ticks.map((tick) => <g key={tick}>
        <line x1={LEFT} x2={WIDTH - RIGHT} y1={project.y(tick)} y2={project.y(tick)} stroke={tick === 0 ? 'var(--border-strong)' : 'var(--border)'} strokeWidth={tick === 0 ? 1.25 : 1} opacity={tick === 0 ? 1 : 0.7} />
        <text x={LEFT - 10} y={project.y(tick) + 4} textAnchor="end" fill="var(--text-secondary)" fontSize="12" fontFamily="var(--font-numeric)">{formatValue(tick)}</text>
      </g>)}
      {runs.map((entry) => <g key={entry.label}>
        {entry.runs.map((run, index) => <g key={index}>
          {run.length > 1 ? <path d={areaPath(run, project, baseline)} fill={entry.color} fillOpacity={series.length === 1 ? 0.14 : 0.07} /> : null}
          {run.length > 1 ? <path d={linePath(run, project)} fill="none" stroke={entry.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /> : <circle cx={project.x(run[0]!.time)} cy={project.y(run[0]!.value)} r="3.5" fill={entry.color} />}
        </g>)}
        {entry.runs.at(-1)?.at(-1) ? <circle cx={project.x(entry.runs.at(-1)!.at(-1)!.time)} cy={project.y(entry.runs.at(-1)!.at(-1)!.value)} r="4" fill="var(--surface)" stroke={entry.color} strokeWidth="2" /> : null}
      </g>)}
      {axisTimes.map((time, index) => <text key={time} x={project.x(time)} y={height - 8} textAnchor={axisTimes.length === 1 ? 'middle' : index === 0 ? 'start' : index === axisTimes.length - 1 ? 'end' : 'middle'} fill="var(--text-secondary)" fontSize="12" fontFamily="var(--font-numeric)">{clock(time)}</text>)}
      {!plotted.length ? <text x={WIDTH / 2} y={height / 2} textAnchor="middle" fill="var(--text-secondary)" fontSize="14">暂无采样</text> : null}
      {hoverTime !== null ? <g pointerEvents="none">
        <line x1={hoverX} x2={hoverX} y1={TOP} y2={baseline} stroke="var(--fg)" strokeWidth="1" opacity="0.45" />
        {hoverRows.map((row) => <circle key={row.label} cx={hoverX} cy={project.y(row.value)} r="4.5" fill={row.color} stroke="var(--surface)" strokeWidth="2" />)}
        <g transform={`translate(${Math.max(LEFT, Math.min(tipX, WIDTH - RIGHT - tipWidth))} ${TOP})`}>
          <rect width={tipWidth} height={tipHeight} rx="6" fill="var(--surface)" stroke="var(--border-strong)" />
          {tipLines.map((line, index) => <text key={index} x="14" y={22 + index * 18} fill={index === 0 ? 'var(--text-secondary)' : 'var(--fg)'} fontSize="13" fontFamily="var(--font-numeric)">{line}</text>)}
        </g>
      </g> : null}
      {plotted.length ? <rect x={LEFT} y={TOP} width={plotWidth} height={baseline - TOP} fill="transparent" onPointerMove={move} onPointerLeave={() => setHoverIndex(null)} /> : null}
    </svg>
    <figcaption className="zc-admin-line-legend">{series.map((entry) => {
      const latest = [...entry.points].reverse().find((point) => point.value !== null);
      return <span key={entry.label}><i style={{ background: entry.color }} />{entry.label}：{latest?.value == null ? '暂无读数' : formatValue(latest.value)}</span>;
    })}</figcaption>
  </figure>;
}
