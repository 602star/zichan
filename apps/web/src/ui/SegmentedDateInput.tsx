import { localToday } from '@zichan/core';
import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ClipboardEvent,
  type FocusEvent,
  type KeyboardEvent,
  type Ref,
} from 'react';
import {
  applySegmentDigit,
  clearSegment,
  daysInMonth,
  draftFromValue,
  formatSegmentDisplay,
  isDateWithinBounds,
  normalizeDateText,
  stepSegment,
  valueFromDraft,
  type DateSegment,
  type DateSegmentDraft,
} from './dateTextInput.js';

const SEGMENTS: DateSegment[] = ['year', 'month', 'day'];
const SEGMENT_LABEL: Record<DateSegment, string> = { year: '年', month: '月', day: '日' };

export interface SegmentedDateInputHandle {
  focus: (options?: FocusOptions) => void;
}

export function SegmentedDateInput({
  id,
  name,
  value,
  onChange,
  label,
  today = localToday(),
  min = '0001-01-01',
  max = '9999-12-31',
  required = false,
  disabled = false,
  invalid = false,
  describedBy,
  className = '',
  onOpenPicker,
  onKeyDown,
  onBlur,
  inputRef,
}: {
  id?: string;
  name?: string;
  value: string;
  onChange: (value: string) => void;
  label: string;
  today?: string;
  min?: string | number;
  max?: string | number;
  required?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  className?: string;
  onOpenPicker?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  onBlur?: (event: FocusEvent<HTMLElement>) => void;
  inputRef?: Ref<SegmentedDateInputHandle>;
}) {
  const [draft, setDraft] = useState<DateSegmentDraft>(() => draftFromValue(value));
  const freshRef = useRef<Record<DateSegment, boolean>>({ year: true, month: true, day: true });
  const emittedValue = useRef<string | undefined>(undefined);
  const groupRef = useRef<HTMLSpanElement>(null);
  const segRefs = useRef<Record<DateSegment, HTMLSpanElement | null>>({ year: null, month: null, day: null });

  useEffect(() => {
    const echoed = emittedValue.current === value;
    emittedValue.current = undefined;
    if (echoed) return;
    setDraft(draftFromValue(value));
    freshRef.current = { year: true, month: true, day: true };
  }, [value]);

  const changeValue = (next: string) => {
    emittedValue.current = next;
    onChange(next);
  };

  useImperativeHandle(inputRef, () => ({
    focus(options?: FocusOptions) {
      segRefs.current.year?.focus(options);
    },
  }));

  const focusSegment = (segment: DateSegment) => {
    freshRef.current[segment] = true;
    segRefs.current[segment]?.focus();
  };

  const emitDraft = (nextDraft: DateSegmentDraft) => {
    setDraft(nextDraft);
    const complete = valueFromDraft(nextDraft);
    if (complete) {
      if (isDateWithinBounds(complete, min, max) && complete !== value) {
        changeValue(complete);
      }
      return;
    }
    if (!nextDraft.year && !nextDraft.month && !nextDraft.day && !required && value) {
      changeValue('');
    }
  };

  const handleKeyDown = (segment: DateSegment, event: KeyboardEvent<HTMLSpanElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || disabled) return;

    if ((event.altKey && event.key === 'ArrowDown') || event.key === 'F4') {
      event.preventDefault();
      onOpenPicker?.();
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const index = SEGMENTS.indexOf(segment);

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (index > 0) focusSegment(SEGMENTS[index - 1]!);
      return;
    }

    if (event.key === 'ArrowRight' || event.key === '-' || event.key === '/' || event.key === '.') {
      event.preventDefault();
      if (index < SEGMENTS.length - 1) focusSegment(SEGMENTS[index + 1]!);
      return;
    }

    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      freshRef.current[segment] = true;
      emitDraft(stepSegment(draft, segment, event.key === 'ArrowUp' ? 1 : -1, today));
      return;
    }

    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault();
      freshRef.current[segment] = true;
      const next = clearSegment(draft, segment);
      emitDraft(next);
      return;
    }

    if (/^\d$/.test(event.key)) {
      event.preventDefault();
      const result = applySegmentDigit(draft, segment, event.key, freshRef.current[segment]);
      freshRef.current[result.nextSegment] = result.freshNext;
      emitDraft(result.draft);
      if (result.nextSegment !== segment) {
        segRefs.current[result.nextSegment]?.focus();
      }
      return;
    }

    // Block arbitrary printable characters so invalid text can never be typed into date segments.
    if (event.key.length === 1) {
      event.preventDefault();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLSpanElement>) => {
    if (disabled) return;
    const text = event.clipboardData?.getData('text') ?? '';
    const parsed = normalizeDateText(text);
    event.preventDefault();
    if (parsed && isDateWithinBounds(parsed, min, max)) {
      const next = draftFromValue(parsed);
      setDraft(next);
      freshRef.current = { year: true, month: true, day: true };
      if (parsed !== value) changeValue(parsed);
    }
  };

  const handleGroupBlur = (event: FocusEvent<HTMLSpanElement>) => {
    const related = event.relatedTarget as Node | null;
    if (related && groupRef.current?.contains(related)) return;
    const complete = valueFromDraft(draft);
    if (complete && isDateWithinBounds(complete, min, max)) {
      setDraft(draftFromValue(complete));
      if (complete !== value) changeValue(complete);
    } else if (!draft.year && !draft.month && !draft.day && !required) {
      if (value) changeValue('');
    } else {
      setDraft(draftFromValue(value));
    }
    freshRef.current = { year: true, month: true, day: true };
    onBlur?.(event);
  };

  const maxDay = draft.month
    ? daysInMonth(draft.year.length === 4 ? Number(draft.year) : 2024, Number(draft.month))
    : 31;

  return (
    <span
      ref={groupRef}
      role="group"
      aria-label={label}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      className={`zc-date-segments ${className}`.trim()}
      // Segments handle focus themselves; a wrapping label must not activate the sibling picker button.
      onClick={(event) => event.preventDefault()}
      onMouseDown={(event) => {
        if (disabled) return;
        if (event.target === groupRef.current) {
          event.preventDefault();
          focusSegment('year');
        }
      }}
      onBlur={handleGroupBlur}
      onPaste={handlePaste}
    >
      {name && <input type="hidden" name={name} value={value} />}
      {SEGMENTS.map((segment, index) => {
        const filled = Boolean(draft[segment]);
        const minVal = 1;
        const maxVal = segment === 'year' ? 9999 : segment === 'month' ? 12 : maxDay;
        const nowVal = filled ? Number(draft[segment]) : undefined;
        return (
          <span key={segment} className="zc-date-segment-wrap">
            {index > 0 && <span className="zc-date-sep" aria-hidden="true">/</span>}
            <span
              id={segment === 'year' ? id : undefined}
              ref={(node) => { segRefs.current[segment] = node; }}
              role="spinbutton"
              tabIndex={disabled ? -1 : 0}
              aria-label={`${label}${SEGMENT_LABEL[segment]}`}
              aria-valuemin={minVal}
              aria-valuemax={maxVal}
              aria-valuenow={nowVal}
              aria-valuetext={formatSegmentDisplay(draft, segment)}
              data-placeholder={filled ? undefined : 'true'}
              className={`zc-date-segment zc-date-segment--${segment}`}
              onFocus={() => { freshRef.current[segment] = true; }}
              onClick={() => { if (!disabled) focusSegment(segment); }}
              onKeyDown={(event) => handleKeyDown(segment, event)}
            >
              {formatSegmentDisplay(draft, segment)}
            </span>
          </span>
        );
      })}
    </span>
  );
}
