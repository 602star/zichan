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
  applyTimeSegmentDigit,
  clearTimeSegment,
  draftFromTimeValue,
  formatTimeSegmentDisplay,
  normalizeTimeText,
  stepTimeSegment,
  valueFromTimeDraft,
  type TimeSegment,
  type TimeSegmentDraft,
} from './timeTextInput.js';

const SEGMENT_LABEL: Record<TimeSegment, string> = { hour: '时', minute: '分', second: '秒' };

export interface SegmentedTimeInputHandle {
  focus: (options?: FocusOptions) => void;
}

export function SegmentedTimeInput({
  id,
  name,
  value,
  onChange,
  label,
  seconds = false,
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
  seconds?: boolean;
  required?: boolean;
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string;
  className?: string;
  onOpenPicker?: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
  onBlur?: (event: FocusEvent<HTMLElement>) => void;
  inputRef?: Ref<SegmentedTimeInputHandle>;
}) {
  const segments: TimeSegment[] = seconds ? ['hour', 'minute', 'second'] : ['hour', 'minute'];
  const [draft, setDraft] = useState<TimeSegmentDraft>(() => draftFromTimeValue(value, seconds));
  const freshRef = useRef<Record<TimeSegment, boolean>>({ hour: true, minute: true, second: true });
  const emittedValue = useRef<string | undefined>(undefined);
  const groupRef = useRef<HTMLSpanElement>(null);
  const segRefs = useRef<Record<TimeSegment, HTMLSpanElement | null>>({ hour: null, minute: null, second: null });

  useEffect(() => {
    const echoed = emittedValue.current === value;
    emittedValue.current = undefined;
    if (echoed) return;
    setDraft(draftFromTimeValue(value, seconds));
    freshRef.current = { hour: true, minute: true, second: true };
  }, [value, seconds]);

  const changeValue = (next: string) => {
    emittedValue.current = next;
    onChange(next);
  };

  useImperativeHandle(inputRef, () => ({
    focus(options?: FocusOptions) {
      segRefs.current.hour?.focus(options);
    },
  }));

  const focusSegment = (segment: TimeSegment) => {
    freshRef.current[segment] = true;
    segRefs.current[segment]?.focus();
  };

  const emitDraft = (nextDraft: TimeSegmentDraft) => {
    setDraft(nextDraft);
    const complete = valueFromTimeDraft(nextDraft, seconds);
    if (complete) {
      if (complete !== value) changeValue(complete);
      return;
    }
    const allEmpty = !nextDraft.hour && !nextDraft.minute && (!seconds || !nextDraft.second);
    if (allEmpty && !required && value) {
      changeValue('');
    }
  };

  const handleKeyDown = (segment: TimeSegment, event: KeyboardEvent<HTMLSpanElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || disabled) return;

    if ((event.altKey && event.key === 'ArrowDown') || event.key === 'F4') {
      event.preventDefault();
      onOpenPicker?.();
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const index = segments.indexOf(segment);

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (index > 0) focusSegment(segments[index - 1]!);
      return;
    }

    if (event.key === 'ArrowRight' || event.key === ':') {
      event.preventDefault();
      if (index < segments.length - 1) focusSegment(segments[index + 1]!);
      return;
    }

    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      freshRef.current[segment] = true;
      const nowStr = new Date().toTimeString().slice(0, 8);
      emitDraft(stepTimeSegment(draft, segment, event.key === 'ArrowUp' ? 1 : -1, seconds, nowStr));
      return;
    }

    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault();
      freshRef.current[segment] = true;
      emitDraft(clearTimeSegment(draft, segment));
      return;
    }

    if (/^\d$/.test(event.key)) {
      event.preventDefault();
      const result = applyTimeSegmentDigit(draft, segment, event.key, freshRef.current[segment], seconds);
      freshRef.current[result.nextSegment] = result.freshNext;
      emitDraft(result.draft);
      if (result.nextSegment !== segment) {
        segRefs.current[result.nextSegment]?.focus();
      }
      return;
    }

    if (event.key.length === 1) {
      event.preventDefault();
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLSpanElement>) => {
    if (disabled) return;
    const text = event.clipboardData?.getData('text') ?? '';
    const parsed = normalizeTimeText(text, seconds);
    event.preventDefault();
    if (parsed) {
      setDraft(draftFromTimeValue(parsed, seconds));
      freshRef.current = { hour: true, minute: true, second: true };
      if (parsed !== value) changeValue(parsed);
    }
  };

  const handleGroupBlur = (event: FocusEvent<HTMLSpanElement>) => {
    const related = event.relatedTarget as Node | null;
    if (related && groupRef.current?.contains(related)) return;
    const complete = valueFromTimeDraft(draft, seconds);
    if (complete) {
      setDraft(draftFromTimeValue(complete, seconds));
      if (complete !== value) changeValue(complete);
    } else if (!draft.hour && !draft.minute && (!seconds || !draft.second) && !required) {
      if (value) changeValue('');
    } else {
      setDraft(draftFromTimeValue(value, seconds));
    }
    freshRef.current = { hour: true, minute: true, second: true };
    onBlur?.(event);
  };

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
          focusSegment('hour');
        }
      }}
      onBlur={handleGroupBlur}
      onPaste={handlePaste}
    >
      {name && <input type="hidden" name={name} value={value} />}
      {segments.map((segment, index) => {
        const filled = Boolean(draft[segment]);
        const maxVal = segment === 'hour' ? 23 : 59;
        const nowVal = filled ? Number(draft[segment]) : undefined;
        return (
          <span key={segment} className="zc-date-segment-wrap">
            {index > 0 && <span className="zc-date-sep" aria-hidden="true">:</span>}
            <span
              id={segment === 'hour' ? id : undefined}
              ref={(node) => { segRefs.current[segment] = node; }}
              role="spinbutton"
              tabIndex={disabled ? -1 : 0}
              aria-label={`${label}${SEGMENT_LABEL[segment]}`}
              aria-valuemin={0}
              aria-valuemax={maxVal}
              aria-valuenow={nowVal}
              aria-valuetext={formatTimeSegmentDisplay(draft, segment)}
              data-placeholder={filled ? undefined : 'true'}
              className={`zc-date-segment zc-date-segment--${segment}`}
              onFocus={() => { freshRef.current[segment] = true; }}
              onClick={() => { if (!disabled) focusSegment(segment); }}
              onKeyDown={(event) => handleKeyDown(segment, event)}
            >
              {formatTimeSegmentDisplay(draft, segment)}
            </span>
          </span>
        );
      })}
    </span>
  );
}
