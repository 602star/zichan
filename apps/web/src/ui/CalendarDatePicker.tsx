import { addMonths, calendarDayInfo, localToday } from '@zichan/core';
import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { DialogShell } from './DialogShell.js';
import { SegmentedDateInput } from './SegmentedDateInput.js';
import './calendar-date-picker.css';
import { useCalendarDisplay } from '../calendar-display.js';
import { useLunarCalendar } from './useLunarCalendar.js';

type View = 'year' | 'month' | 'day';

const pad = (value: number) => String(value).padStart(2, '0');
const touchQuery = '(pointer: coarse)';
const subscribeTouch = (changed: () => void) => {
  const media = window.matchMedia(touchQuery);
  media.addEventListener('change', changed);
  return () => media.removeEventListener('change', changed);
};

/** Compact date/month/year picker using the same year → month → day navigation as the ledger timeline. */
export function CalendarDatePicker({ value, onChange, label, today = localToday(), required = false, granularity = 'day', id, invalid, describedBy }: {
  value: string;
  onChange: (date: string) => void;
  label: string;
  today?: string;
  required?: boolean;
  granularity?: 'day' | 'month' | 'year';
  id?: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  const toCursor = (raw: string) => {
    if (!raw) return today;
    if (granularity === 'year') return `${raw.slice(0, 4)}-01-01`;
    if (granularity === 'month') return `${raw.slice(0, 7)}-01`;
    return raw;
  };
  const touch = useSyncExternalStore(subscribeTouch, () => window.matchMedia(touchQuery).matches, () => false);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>(granularity);
  const [cursor, setCursor] = useState(() => toCursor(value));
  const pickerBtnRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const preferences = useCalendarDisplay();
  useLunarCalendar(open && (preferences.showLunar || preferences.showFestivals));

  const year = Number(cursor.slice(0, 4));
  const month = Number(cursor.slice(5, 7));
  const select = (next: string) => { onChange(next); setCursor(toCursor(next)); setOpen(false); };
  const openPicker = (focusTriggerButton = true) => {
    if (focusTriggerButton) {
      // End text entry before mounting the picker; keep focus on the trigger button
      // so DialogShell restores focus there instead of activating year digit input.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      pickerBtnRef.current?.focus({ preventScroll: true });
    }
    setCursor(toCursor(value));
    setView(granularity);
    setOpen((current) => !current);
  };
  const move = (direction: -1 | 1) => {
    if (view === 'year') setCursor(`${year + direction * 12}-${pad(month)}-01`);
    else if (view === 'month') setCursor(`${year + direction}-${pad(month)}-01`);
    else setCursor(addMonths(`${cursor.slice(0, 7)}-01`, direction));
  };
  const monthStart = new Date(year, month - 1, 1);
  const offset = (monthStart.getDay() - preferences.firstDay + 7) % 7;
  const days = new Date(year, month, 0).getDate();
  const firstYear = Math.floor(year / 12) * 12;
  const displayValue = value
    ? (granularity === 'year' ? `${value.slice(0, 4)} 年` : granularity === 'day' ? value.replace(/-/g, '/') : value)
    : (granularity === 'year' ? '选择年度' : granularity === 'month' ? '选择月份' : 'YYYY/MM/DD');
  const todayValue = granularity === 'year' ? today.slice(0, 4) : granularity === 'month' ? today.slice(0, 7) : today;
  const todayLabel = granularity === 'year' ? '今年' : granularity === 'month' ? '本月' : '今天';
  const availableViews: View[] = granularity === 'year' ? ['year'] : granularity === 'month' ? ['year', 'month'] : ['year', 'month', 'day'];
  const allowKeyboardInput = granularity === 'day' && !touch;

  return <span className="zc-calendar-picker">
    {allowKeyboardInput ? <span
      className="zc-calendar-trigger zc-calendar-field"
      data-invalid={invalid ? 'true' : undefined}
      data-expanded={open ? 'true' : undefined}
    >
      <SegmentedDateInput
        id={id}
        className="zc-calendar-input"
        value={value}
        today={today}
        required={required}
        label={label}
        invalid={invalid}
        describedBy={describedBy}
        onChange={(next) => {
          onChange(next);
          setCursor(toCursor(next));
        }}
        onOpenPicker={() => openPicker(false)}
      />
      <button
        ref={pickerBtnRef}
        type="button"
        className="zc-calendar-icon-btn"
        aria-label={`选择${label}`}
        title="打开日历选择"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => openPicker(true)}
      >
        <CalendarDays size={18} aria-hidden="true" />
      </button>
    </span> : <button id={id} type="button" className="zc-calendar-trigger" aria-label={label} aria-haspopup="dialog" aria-expanded={open} aria-invalid={invalid || undefined} aria-describedby={describedBy} onClick={() => {
      setCursor(toCursor(value)); setView(granularity); setOpen((current) => !current);
    }}>{displayValue} <CalendarDays size={18} aria-hidden="true" /></button>}
    {open ? <DialogShell labelledBy={titleId} onDismiss={() => setOpen(false)}
      backdropClassName="zc-backdrop zc-calendar-backdrop" panelClassName="zc-calendar-popover"
      panelStyle={{ position: 'relative', top: 'auto', left: 'auto', transform: 'none', width: 'min(360px, 100%)' }}
      header={<div className="zc-modal-header"><h2 id={titleId}>{label}</h2><button type="button" className="zc-btn zc-btn--icon" aria-label="关闭日期选择" onClick={() => setOpen(false)}><X size={20} aria-hidden="true" /></button></div>}
      footer={<div className="zc-calendar-actions"><button type="button" onClick={() => select(todayValue)}>{todayLabel}</button>{!required && <button type="button" onClick={() => select('')}>清除</button>}</div>}
    >
      <div className="zc-calendar-nav">
        <button type="button" aria-label="上一页" onClick={() => move(-1)}><ChevronLeft size={20} aria-hidden="true" /></button>
        <strong>{view === 'year' ? `${firstYear}—${firstYear + 11} 年` : view === 'month' ? `${year} 年` : `${year} 年 ${month} 月`}</strong>
        <button type="button" aria-label="下一页" onClick={() => move(1)}><ChevronRight size={20} aria-hidden="true" /></button>
      </div>
      {availableViews.length > 1 && (
        <div className="zc-calendar-tabs" role="tablist" aria-label="年月日视图">
          {availableViews.map((item) => <button key={item} type="button" role="tab" aria-selected={view === item}
            onClick={() => setView(item)}>{item === 'year' ? '年' : item === 'month' ? '月' : '日'}</button>)}
        </div>
      )}
      {view === 'year' ? <div className="zc-calendar-grid zc-calendar-grid-period">
        {Array.from({ length: 12 }, (_, index) => firstYear + index).map((item) => <button key={item} type="button" aria-label={`${item} 年`}
          className={item === year ? 'selected' : ''} onClick={() => {
            if (granularity === 'year') { select(String(item)); return; }
            setCursor(`${item}-${pad(month)}-01`); setView('month');
          }}>{item}</button>)}
      </div> : null}
      {view === 'month' ? <div className="zc-calendar-grid zc-calendar-grid-period">
        {Array.from({ length: 12 }, (_, index) => index + 1).map((item) => <button key={item} type="button" aria-label={`${year} 年 ${item} 月`}
          className={item === month ? 'selected' : ''} onClick={() => {
            if (granularity === 'month') { select(`${year}-${pad(item)}`); return; }
            setCursor(`${year}-${pad(item)}-01`); setView('day');
          }}>{item} 月</button>)}
      </div> : null}
      {view === 'day' ? <div className="zc-calendar-grid zc-calendar-grid-day">
        {Array.from({ length: 7 }, (_, index) => ['日', '一', '二', '三', '四', '五', '六'][(index + preferences.firstDay) % 7]!).map((item) => <span key={item} className="weekday">{item}</span>)}
        {Array.from({ length: offset }, (_, index) => <span key={`empty-${index}`} />)}
        {Array.from({ length: days }, (_, index) => {
          const date = `${year}-${pad(month)}-${pad(index + 1)}`;
          const info = calendarDayInfo(date);
          const sublabel = (preferences.showFestivals && (info.festivals[0] || info.term)) || (preferences.showLunar ? info.lunar : '');
          return <button key={date} type="button" aria-label={date} aria-describedby={`${titleId}-${date}`} aria-pressed={date === value} aria-current={date === today ? 'date' : undefined} className={date === value ? 'selected' : date === today ? 'today' : ''}
            onClick={() => select(date)}><span className="zc-sr-only" id={`${titleId}-${date}`}>{[preferences.showLunar ? info.lunarFull : '', preferences.showFestivals ? [...info.festivals, info.term].filter(Boolean).join('，') : '', preferences.showHolidays && info.holiday ? info.holiday.off ? '放假' : '调休上班' : ''].filter(Boolean).join('，')}</span><span className="zc-calendar-date-number">{index + 1}{preferences.showHolidays && info.holiday && <small className="zc-calendar-holiday" aria-label={info.holiday.off ? '放假' : '调休上班'}>{info.holiday.off ? '休' : '班'}</small>}</span>{sublabel && <span className="zc-calendar-sublabel">{sublabel}</span>}</button>;
        })}
      </div> : null}
    </DialogShell> : null}
  </span>;
}
