import { describe, expect, it } from 'vitest';
import { areaPath, continuousRuns, niceAxis, nearestTime, summarizeSeries, toneForRatio } from '../src/admin/metric-series.js';

const minute = 60_000;
const at = (index: number) => new Date(Date.UTC(2026, 11, 20, 4, index)).toISOString();

describe('monitoring series rules', () => {
  it('summarizes only real samples and keeps the peak position', () => {
    const summary = summarizeSeries([
      { at: at(0), value: 100 }, { at: at(1), value: null }, { at: at(2), value: 300 }, { at: at(3), value: 200 },
    ]);
    expect(summary).toEqual({ samples: 3, latest: 200, average: 200, peak: 300, peakAt: at(2) });
    expect(summarizeSeries([{ at: at(0), value: null }])).toEqual({ samples: 0, latest: null, average: null, peak: null, peakAt: null });
  });

  it('breaks a line at a missing or skipped bucket instead of drawing zero', () => {
    const runs = continuousRuns([
      { at: at(0), value: 1 }, { at: at(1), value: 2 }, { at: at(2), value: null }, { at: at(3), value: 3 }, { at: at(9), value: 4 },
    ], minute);
    expect(runs.map((run) => run.map((point) => point.value))).toEqual([[1, 2], [3], [4]]);
  });

  it('builds a zero-based axis with round ticks that always cover the maximum', () => {
    expect(niceAxis(146)).toEqual({ ceiling: 200, ticks: [0, 50, 100, 150, 200] });
    expect(niceAxis(41.8 * 1.1).ceiling).toBeGreaterThanOrEqual(45.98);
    expect(niceAxis(0).ticks[0]).toBe(0);
    for (const maximum of [0.7, 3, 20.28, 999, 4_700_000_000]) {
      const axis = niceAxis(maximum);
      expect(axis.ceiling).toBeGreaterThanOrEqual(maximum);
      expect(axis.ticks.at(-1)).toBe(axis.ceiling);
    }
  });

  it('derives status colour only from how close a reading is to its limit', () => {
    expect(toneForRatio(null)).toBe('ok');
    expect(toneForRatio(0.6)).toBe('ok');
    expect(toneForRatio(0.75)).toBe('warn');
    expect(toneForRatio(0.9)).toBe('bad');
  });

  it('closes an area to the baseline and gives a single sample no area', () => {
    const project = { x: (time: number) => (time - Date.parse(at(0))) / minute * 10, y: (value: number) => 100 - value };
    const run = continuousRuns([{ at: at(0), value: 10 }, { at: at(2), value: 30 }], minute * 3)[0]!;
    expect(areaPath(run, project, 100)).toBe('M0.0 90.0 L20.0 70.0 L20.0 100.0 L0.0 100.0 Z');
    expect(areaPath([run[0]!], project, 100)).toBe('');
  });

  it('finds the sample nearest to the pointer', () => {
    expect(nearestTime([10, 20, 40], 29)).toBe(1);
    expect(nearestTime([10, 20, 40], 31)).toBe(2);
    expect(nearestTime([], 5)).toBe(-1);
  });
});

