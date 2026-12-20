/**
 * Pure geometry and summary rules for the monitoring charts.
 *
 * Kept free of React so the rules that make a chart honest can be asserted directly:
 * a missing sample is a gap and never a zero, the value axis starts at zero, and a
 * status colour is derived from a stated ratio rather than chosen per chart.
 */
export interface SeriesPoint {
  /** Bucket start, UTC ISO-8601 as stored by the server. */
  at: string;
  value: number | null;
}

export interface SeriesSummary {
  samples: number;
  latest: number | null;
  average: number | null;
  peak: number | null;
  peakAt: string | null;
}

export type StatusTone = 'ok' | 'warn' | 'bad';

const isSample = (value: number | null): value is number => value !== null && Number.isFinite(value) && value >= 0;

export function summarizeSeries(points: SeriesPoint[]): SeriesSummary {
  let samples = 0; let sum = 0; let peak: number | null = null; let peakAt: string | null = null; let latest: number | null = null;
  for (const point of points) {
    if (!isSample(point.value)) continue;
    samples += 1; sum += point.value; latest = point.value;
    if (peak === null || point.value > peak) { peak = point.value; peakAt = point.at; }
  }
  return { samples, latest, average: samples ? sum / samples : null, peak, peakAt };
}

/**
 * A zero-based axis with round tick values (1, 2, 2.5, 5 × 10ⁿ).
 *
 * The ceiling always covers `maximum`, so the highest sample never touches the top edge and a
 * small wobble on a large baseline is not stretched into a deep valley.
 */
export function niceAxis(maximum: number, tickCount = 4): { ceiling: number; ticks: number[] } {
  const target = Number.isFinite(maximum) && maximum > 0 ? maximum : 1;
  const rough = target / tickCount;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * magnitude).find((candidate) => candidate * tickCount >= target) ?? 10 * magnitude;
  const ceiling = step * tickCount;
  return { ceiling, ticks: Array.from({ length: tickCount + 1 }, (_, index) => step * index) };
}

/** Status comes from how close a reading is to its limit; ratios outside 0–1 are clamped. */
export function toneForRatio(ratio: number | null, warnAt = 0.75, badAt = 0.9): StatusTone {
  if (ratio === null || !Number.isFinite(ratio)) return 'ok';
  if (ratio >= badAt) return 'bad';
  if (ratio >= warnAt) return 'warn';
  return 'ok';
}

export interface PlottedPoint { at: string; time: number; value: number }

/**
 * Splits a series into continuous runs. A gap longer than 1.5 buckets, or a null sample, ends a
 * run, so the line is broken where the collector did not sample.
 */
export function continuousRuns(points: SeriesPoint[], bucketMs: number): PlottedPoint[][] {
  const runs: PlottedPoint[][] = [];
  let run: PlottedPoint[] = [];
  for (const point of points) {
    const time = Date.parse(point.at);
    if (!isSample(point.value) || !Number.isFinite(time)) {
      if (run.length) runs.push(run);
      run = []; continue;
    }
    const previous = run.at(-1);
    if (previous && time - previous.time > bucketMs * 1.5) { runs.push(run); run = []; }
    run.push({ at: point.at, time, value: point.value });
  }
  if (run.length) runs.push(run);
  return runs;
}

export type Projector = { x: (time: number) => number; y: (value: number) => number };

export function linePath(run: PlottedPoint[], project: Projector): string {
  return run.map((point, index) => `${index === 0 ? 'M' : 'L'}${project.x(point.time).toFixed(1)} ${project.y(point.value).toFixed(1)}`).join(' ');
}

/** Closed shape under a run, for the soft fill. A single sample has no area. */
export function areaPath(run: PlottedPoint[], project: Projector, baseline: number): string {
  if (run.length < 2) return '';
  const first = run[0]!; const last = run.at(-1)!;
  return `${linePath(run, project)} L${project.x(last.time).toFixed(1)} ${baseline.toFixed(1)} L${project.x(first.time).toFixed(1)} ${baseline.toFixed(1)} Z`;
}

/** Index of the plotted time closest to `time`, or -1 when nothing was sampled. */
export function nearestTime(times: number[], time: number): number {
  let best = -1; let distance = Infinity;
  times.forEach((candidate, index) => {
    const gap = Math.abs(candidate - time);
    if (gap < distance) { distance = gap; best = index; }
  });
  return best;
}
