import { addDays, addMonths, calendarDayInfo, isValidDay, localToday } from '@zichan/core';
import { CalendarDays, ChevronLeft, ChevronRight, Clock3 } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type InputHTMLAttributes } from 'react';
import { DialogShell } from './DialogShell.js';
import { isDateWithinBounds, normalizeDateText, parseCompleteDateText } from './dateTextInput.js';
import { useCalendarDisplay } from '../calendar-display.js';
import './calendar-date-picker.css';

const touchQuery = '(pointer: coarse)';
const subscribe = (changed: () => void) => {
  const media = window.matchMedia(touchQuery);
  media.addEventListener('change', changed);
  return () => media.removeEventListener('change', changed);
};
const pad = (value: number) => String(value).padStart(2, '0');

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> & {
  type: 'date' | 'time';
  value: string;
  /** A compact visible value; the complete value remains unchanged until edited. */
  displayValue?: string;
  onChange: (value: string) => void;
};

/** Touch opens our picker directly; desktop lets users type directly in the input or click the trailing icon button to open the picker. */
export function DateTimeInput({ type, value, displayValue, onChange, ...props }: Props) {
  const touch = useSyncExternalStore(subscribe, () => window.matchMedia(touchQuery).matches, () => false);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const isDate = type === 'date';
  const minBound = isDate ? (props.min ?? '0001-01-01') : props.min;
  const maxBound = isDate ? (props.max ?? '9999-12-31') : props.max;
  const label = props['aria-label'] ?? (isDate ? '日期' : '时间');
  const Icon = isDate ? CalendarDays : Clock3;

  useEffect(() => {
    setDraft(value);
  }, [value]);

  const commitDateDraft = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (!props.required) {
        setDraft('');
        if (value) onChange('');
      } else {
        setDraft(value);
      }
      return;
    }
    const normalized = normalizeDateText(trimmed);
    if (normalized && isDateWithinBounds(normalized, minBound, maxBound)) {
      setDraft(normalized);
      if (normalized !== value) onChange(normalized);
    } else {
      setDraft(value);
    }
  };
  const openPicker = () => {
    // End text entry before mounting the picker. Touch returns focus only to its button.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    (touch ? trigger.current : input.current)?.focus({ preventScroll: true });
    setOpen(true);
  };
  const choose = (next: string) => { setDraft(next); onChange(next); setOpen(false); };
  const { min: _min, max: _max, onBlur: propOnBlur, onKeyDown: propOnKeyDown, style: propStyle, ...inputProps } = props;
  return <>
    {!touch ? <span
      className={`${props.className ?? 'zc-input'} zc-datetime-field zc-datetime-field--${type}`}
      data-invalid={props['aria-invalid'] ? 'true' : undefined}
      data-disabled={props.disabled ? 'true' : undefined}
      style={propStyle}
    >
      <input
        {...inputProps}
        style={undefined}
        ref={input}
        type={isDate ? 'text' : type}
        inputMode={isDate ? 'numeric' : inputProps.inputMode}
        autoComplete={isDate ? 'off' : inputProps.autoComplete}
        spellCheck={isDate ? false : inputProps.spellCheck}
        size={isDate ? 10 : inputProps.size}
        placeholder={isDate ? (inputProps.placeholder ?? 'YYYY-MM-DD') : inputProps.placeholder}
        pattern={isDate ? (inputProps.pattern ?? '\\d{4}-\\d{2}-\\d{2}') : inputProps.pattern}
        min={isDate ? undefined : minBound}
        max={isDate ? undefined : maxBound}
        value={isDate ? draft : value}
        aria-label={label}
        className="zc-datetime-input"
        onChange={(event) => {
          if (!isDate) { onChange(event.target.value); return; }
          const next = event.target.value;
          setDraft(next);
          const trimmed = next.trim();
          if (!trimmed) {
            if (!props.required && value) onChange('');
            return;
          }
          const parsed = parseCompleteDateText(trimmed);
          if (parsed && isDateWithinBounds(parsed, minBound, maxBound)) {
            setDraft(parsed);
            if (parsed !== value) onChange(parsed);
          }
        }}
        onBlur={(event) => {
          if (isDate) commitDateDraft(event.target.value);
          propOnBlur?.(event);
        }}
        onKeyDown={(event) => {
          propOnKeyDown?.(event);
          if (!event.defaultPrevented && ((event.altKey && event.key === 'ArrowDown') || event.key === 'F4')) {
            event.preventDefault(); openPicker();
          } else if (isDate && !event.defaultPrevented && event.key === 'Enter') {
            commitDateDraft(event.currentTarget.value);
          }
        }}
      />
      <button type="button" className="zc-datetime-picker-btn" aria-label={`选择${label}`}
        title={isDate ? '打开日历选择' : '打开时间选择'}
        aria-haspopup="dialog" aria-expanded={open} disabled={props.disabled}
        onClick={openPicker}>
        <Icon size={18} aria-hidden="true" />
      </button>
    </span> : <button ref={trigger} id={props.id} name={props.name} type="button" className={`${props.className ?? 'zc-input'} zc-datetime-trigger`}
      style={propStyle} aria-label={label} aria-describedby={props['aria-describedby']} aria-invalid={props['aria-invalid']}
      aria-haspopup="dialog" aria-expanded={open} disabled={props.disabled}
      onClick={openPicker}>
      <span>{displayValue || value || (isDate ? 'YYYY-MM-DD' : '选择时间')}</span><Icon size={18} aria-hidden="true" />
    </button>}
    {open && <DialogShell labelledBy={titleId} onDismiss={() => setOpen(false)} panelClassName="zc-datetime-panel" backdropClassName="zc-backdrop zc-datetime-backdrop"
      header={<> <div className="zc-datetime-heading"><h2 id={titleId}>选择{label}</h2><button type="button" className="zc-btn" data-dialog-initial-focus onClick={() => setOpen(false)}>取消</button></div> </>}
    >

      {type === 'date'
        ? <DateSelection value={value} onChoose={choose} required={props.required} min={props.min} max={props.max} />
        : <TimeSelection value={value} onChoose={choose} required={props.required} seconds={String(props.step) === '1'} />}
    </DialogShell>}
  </>;
}

/** Split local date/time fields retain seconds without converting the ledger's time zone. */
export function LocalDateTimeInput({ label, dateLabel, timeLabel, value, onChange, required = false, disabled = false }: {
  label: string; dateLabel: string; timeLabel: string; value: string; onChange: (value: string) => void; required?: boolean; disabled?: boolean;
}) {
  const [date = '', time = ''] = value.split('T');
  return <fieldset className="zc-form-task-group zc-account-balance-time" disabled={disabled}>
    <legend>{label}</legend>
    <DateTimeInput className="zc-input" aria-label={dateLabel} type="date" value={date} required={required}
      onChange={(next) => onChange(next ? `${next}T${time || '00:00:00'}` : '')} />
    <DateTimeInput className="zc-input" aria-label={timeLabel} type="time" step="1" value={time} required={required}
      disabled={disabled || !date} onChange={(next) => onChange(next ? `${date}T${next}` : '')} />
  </fieldset>;
}

function DateSelection({ value, onChoose, required, min, max }: {
  value: string; onChoose: (value: string) => void; required?: boolean; min?: string | number; max?: string | number;
}) {
  const today = localToday();
  const preferences = useCalendarDisplay();
  const metadataId = useId();
  const [draft, setDraft] = useState(isValidDay(value) ? value : today);
  const [cursor, setCursor] = useState(isValidDay(value) ? value : today);
  const [view, setView] = useState<'day' | 'month' | 'year'>('day');
  const year = Number(cursor.slice(0, 4));
  const month = Number(cursor.slice(5, 7));
  const firstYear = Math.max(1, Math.floor(year / 12) * 12);
  const offset = (new Date(year, month - 1, 1).getDay() - preferences.firstDay + 7) % 7;
  const days = new Date(year, month, 0).getDate();
  const allowed = (date: string) => (!min || date >= String(min)) && (!max || date <= String(max));
  const shortcut = (date: string) => { setDraft(date); setCursor(date); setView('day'); };
  const move = (delta: number) => {
    const next = addMonths(`${cursor.slice(0, 7)}-01`, delta * (view === 'year' ? 144 : view === 'month' ? 12 : 1));
    if (next >= '0001-01-01' && next <= '9999-12-31') setCursor(next);
  };
  return <>
    <div className="zc-datetime-nav">
      <button type="button" aria-label="上一页" onClick={() => move(-1)}><ChevronLeft size={20} /></button>
      <button type="button" onClick={() => setView(view === 'day' ? 'month' : 'year')}>{view === 'year' ? `${firstYear}—${firstYear + 11} 年` : view === 'month' ? `${year} 年` : `${year} 年 ${month} 月`}</button>
      <button type="button" aria-label="下一页" onClick={() => move(1)}><ChevronRight size={20} /></button>
    </div>
    <div className="zc-datetime-tabs" role="group" aria-label="年月日视图">
      {(['year', 'month', 'day'] as const).map((item) => <button key={item} type="button" aria-pressed={view === item} onClick={() => setView(item)}>{item === 'year' ? '年' : item === 'month' ? '月' : '日'}</button>)}
    </div>
    {view === 'day' ? <div className="zc-datetime-days">
      {Array.from({ length: 7 }, (_, index) => ['日', '一', '二', '三', '四', '五', '六'][(index + preferences.firstDay) % 7]!).map((day) => <span key={day}>{day}</span>)}
      {Array.from({ length: offset }, (_, index) => <span key={`empty-${index}`} />)}
      {Array.from({ length: days }, (_, index) => {
        const date = `${String(year).padStart(4, '0')}-${pad(month)}-${pad(index + 1)}`;
        const info = calendarDayInfo(date);
        const sublabel = (preferences.showFestivals && (info.festivals[0] || info.term)) || (preferences.showLunar ? info.lunar : '');
        return <button type="button" key={date} aria-label={date} aria-describedby={`${metadataId}-${date}`} aria-pressed={draft === date} aria-current={date === today ? 'date' : undefined}
          disabled={!allowed(date)} onClick={() => setDraft(date)}><span className="zc-sr-only" id={`${metadataId}-${date}`}>{[preferences.showLunar ? info.lunarFull : '', preferences.showFestivals ? [...info.festivals, info.term].filter(Boolean).join('，') : '', preferences.showHolidays && info.holiday ? info.holiday.off ? '放假' : '调休上班' : ''].filter(Boolean).join('，')}</span><span className="zc-calendar-date-number">{index + 1}{preferences.showHolidays && info.holiday && <small className="zc-calendar-holiday">{info.holiday.off ? '休' : '班'}</small>}</span>{sublabel && <span className="zc-calendar-sublabel">{sublabel}</span>}</button>;
      })}
    </div> : <div className="zc-datetime-periods">
      {Array.from({ length: 12 }, (_, index) => view === 'year' ? firstYear + index : index + 1).map((item) => <button type="button" key={item}
        aria-pressed={view === 'year' ? year === item : month === item} onClick={() => {
          setCursor(view === 'year' ? `${String(item).padStart(4, '0')}-${pad(month)}-01` : `${String(year).padStart(4, '0')}-${pad(item)}-01`);
          setView(view === 'year' ? 'month' : 'day');
        }}>{item}{view === 'year' ? ' 年' : ' 月'}</button>)}
    </div>}
    <div className="zc-datetime-shortcuts">
      <button type="button" disabled={!allowed(today)} onClick={() => shortcut(today)}>今天</button>
      <button type="button" disabled={!allowed(addDays(today, -1))} onClick={() => shortcut(addDays(today, -1))}>昨天</button>
      <button type="button" disabled={!allowed(addDays(today, -2))} onClick={() => shortcut(addDays(today, -2))}>前天</button>
      <button type="button" disabled={!allowed(addDays(today, -7))} onClick={() => shortcut(addDays(today, -7))}>上一周</button>
    </div>
    <div className="zc-datetime-footer">
      {!required && <button type="button" className="zc-btn" onClick={() => onChoose('')}>清除日期</button>}
      <button type="button" className="zc-btn zc-btn--primary" disabled={!allowed(draft)} onClick={() => onChoose(draft)}>确定日期 · {draft.slice(5)}</button>
    </div>
  </>;
}

function TimeSelection({ value, onChoose, required, seconds }: { value: string; onChoose: (value: string) => void; required?: boolean; seconds: boolean }) {
  const [parts, setParts] = useState(() => (value || new Date().toTimeString().slice(0, seconds ? 8 : 5)).split(':'));
  const draft = Array.from({ length: seconds ? 3 : 2 }, (_, index) => parts[index] || '00').join(':');
  return <>
    <output className="zc-datetime-preview" aria-live="polite">{draft}</output>
    <div className="zc-time-columns">
      {(seconds ? ['时', '分', '秒'] : ['时', '分']).map((label, column) => <TimeColumn key={label} label={label} count={column === 0 ? 24 : 60}
        value={parts[column] || '00'} onChange={(next) => setParts((current) => { const updated = [...current]; updated[column] = next; return updated; })} />)}
    </div>
    <div className="zc-datetime-shortcuts"><button type="button" onClick={() => setParts(new Date().toTimeString().slice(0, seconds ? 8 : 5).split(':'))}>现在</button></div>
    <div className="zc-datetime-footer">
      {!required && <button type="button" className="zc-btn" onClick={() => onChoose('')}>清除时间</button>}
      <button type="button" className="zc-btn zc-btn--primary" onClick={() => onChoose(draft)}>确定时间</button>
    </div>
  </>;
}

function TimeColumn({ label, count, value, onChange }: { label: string; count: number; value: string; onChange: (value: string) => void }) {
  const selected = useRef<HTMLButtonElement>(null);
  const options = useRef<HTMLDivElement>(null);
  // Scroll only the column; scrollIntoView would also move the parent recording form.
  useLayoutEffect(() => {
    if (options.current && selected.current) options.current.scrollTop = selected.current.offsetTop - (options.current.clientHeight - selected.current.clientHeight) / 2;
  }, []);
  return <div><div className="zc-time-label">{label}</div><div className="zc-time-options" ref={options} role="group" aria-label={`选择${label}`}>
    {Array.from({ length: count }, (_, index) => pad(index)).map((item) => <button key={item} ref={item === value ? selected : undefined} type="button"
      aria-label={`${item}${label}`} aria-pressed={item === value} onClick={() => onChange(item)}>{item}</button>)}
  </div></div>;
}
