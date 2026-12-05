import {
  addDays,
  dateRangeForPreset,
  dayOfInstant,
  localToday,
  type DateRange,
  type DateRangePreset,
} from '@zichan/core';
import type { CSSProperties, ReactNode } from 'react';

import { CalendarDatePicker } from './CalendarDatePicker.js';
import { TimeRangeSelect } from './TimeRangeSelect.js';

export type TimelineViewMode = 'list' | 'year' | 'month' | 'day';

export interface DateRangeValue extends DateRange {
  preset: DateRangePreset;
}

export const DATE_PRESETS: { value: DateRangePreset; label: string }[] = [
  { value: 'today', label: '今天' },
  { value: 'yesterday', label: '昨天' },
  { value: 'day_before_yesterday', label: '前天' },
  { value: 'this_week', label: '本周' },
  { value: 'last_week', label: '上一周' },
  { value: 'this_month', label: '本月' },
  { value: 'last_month', label: '上月' },
  { value: 'last_3_months', label: '近 3 月' },
  { value: 'this_year', label: '今年' },
  { value: 'all', label: '全部时间' },
  { value: 'custom', label: '自定义' },
];

export const TIMELINE_VIEWS: { value: TimelineViewMode; label: string }[] = [
  { value: 'list', label: '列表' },
  { value: 'year', label: '年度' },
  { value: 'month', label: '月历' },
  { value: 'day', label: '单日' },
];

export function dateRangeValue(preset: DateRangePreset, anchor = localToday()): DateRangeValue {
  return { preset, ...dateRangeForPreset(preset, anchor) };
}

export function localDateRangeToUtc(value: DateRange): { since?: string; until?: string } {
  return {
    since: value.from ? new Date(`${value.from}T00:00:00`).toISOString() : undefined,
    until: value.to ? new Date(`${addDays(value.to, 1)}T00:00:00`).toISOString() : undefined,
  };
}

export function localDateOfInstant(value: string): string {
  return dayOfInstant(value);
}

export function DateRangeBoundaries(props: {
  value: DateRangeValue;
  onChange: (value: DateRangeValue) => void;
  anchor?: string;
  className?: string;
}) {
  const { value, onChange, anchor = localToday(), className } = props;
  const changeFrom = (from: string) => {
    onChange({ preset: 'custom', from: from || undefined, to: from && value.to && from > value.to ? from : value.to });
  };
  const changeTo = (to: string) => {
    onChange({ preset: 'custom', from: to && value.from && to < value.from ? to : value.from, to: to || undefined });
  };

  return (
    <div className={className ? `zc-date-boundaries ${className}` : 'zc-date-boundaries'}>
      <label className="zc-date-boundary" style={dateLabel}>
        <span>从</span>
        <CalendarDatePicker label="开始日期" value={value.from ?? ''} onChange={changeFrom} today={anchor} />
      </label>
      <label className="zc-date-boundary" style={dateLabel}>
        <span>至</span>
        <CalendarDatePicker label="结束日期" value={value.to ?? ''} onChange={changeTo} today={anchor} />
      </label>
    </div>
  );
}

export function DateRangeBar(props: {
  value: DateRangeValue;
  onChange: (value: DateRangeValue) => void;
  anchor?: string;
  view?: TimelineViewMode;
  onViewChange?: (view: TimelineViewMode) => void;
  views?: { value: TimelineViewMode; label: string }[];
  compact?: boolean;
  collapseDatesOnMobile?: boolean;
  extraActions?: ReactNode;
}) {
  const { value, onChange, anchor = localToday(), view, onViewChange, views = TIMELINE_VIEWS, compact = false, collapseDatesOnMobile = false, extraActions } = props;
  const changePreset = (preset: DateRangePreset) => {
    onChange(preset === 'custom' ? { ...value, preset } : dateRangeValue(preset, anchor));
  };
  const changeFrom = (from: string) => {
    onChange({ preset: 'custom', from: from || undefined, to: from && value.to && from > value.to ? from : value.to });
  };
  const changeTo = (to: string) => {
    onChange({ preset: 'custom', from: to && value.from && to < value.from ? to : value.from, to: to || undefined });
  };
  const showBoundaries = value.preset !== 'all' || Boolean(value.from || value.to);
  const showReset = value.preset === 'custom' && Boolean(value.from || value.to);

  return (
    <div className={`zc-date-range-bar${collapseDatesOnMobile ? ' zc-date-range-compact' : ''}${value.preset === 'custom' ? ' is-custom' : ''}`} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      {view && onViewChange && (
        <div className="zc-date-view-tabs" role="tablist" aria-label="时间视图" style={{ display: 'inline-flex', gap: 2, padding: 3, borderRadius: 'var(--r-sm)', background: 'var(--surface-2)', border: '1px solid var(--border)', marginRight: compact ? 0 : 6 }}>
          {views.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={view === item.value}
              onClick={() => onViewChange(item.value)}
              style={viewButton(view === item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      <div className="zc-date-preset-row">
        <TimeRangeSelect className="zc-date-preset" value={value.preset} onChange={(preset) => changePreset(preset as DateRangePreset)} options={DATE_PRESETS} />
        {extraActions}
        {showReset && (
          <button type="button" className="zc-btn zc-date-reset" onClick={() => onChange(dateRangeValue('all', anchor))}>
            重置
          </button>
        )}
      </div>
      {showBoundaries && (
        <>
          <label className="zc-date-boundary" style={dateLabel}>
            <span>从</span>
            <CalendarDatePicker label="开始日期" value={value.from ?? ''} onChange={changeFrom} today={anchor} />
          </label>
          <label className="zc-date-boundary" style={dateLabel}>
            <span>至</span>
            <CalendarDatePicker label="结束日期" value={value.to ?? ''} onChange={changeTo} today={anchor} />
          </label>
        </>
      )}
    </div>
  );
}

const dateLabel: CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--text-tertiary)', fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)' };

function viewButton(active: boolean): CSSProperties {
  return {
    height: 'var(--date-view-height, 32px)',
    minWidth: 'var(--date-view-min-w, 58px)',
    border: active ? '1px solid var(--border-strong, var(--border))' : '1px solid transparent',
    borderRadius: 'var(--r-xs)',
    background: active ? 'var(--surface)' : 'transparent',
    color: active ? 'var(--fg)' : 'var(--fg-muted)',
    padding: '0 var(--date-view-pad, 11px)',
    fontSize: 'var(--fs-caption)',
    fontWeight: active ? 'var(--fw-bold)' : 'var(--fw-medium)',
    cursor: 'pointer',
  };
}
