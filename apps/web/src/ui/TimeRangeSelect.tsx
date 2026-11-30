import { ChevronDown, X } from 'lucide-react';
import { useId, useState, type CSSProperties } from 'react';
import { DialogShell } from './DialogShell.js';
import { useCompactView } from './useCompactView.js';

/** One compact preset control, with options supplied by the query's own time semantics. */
export function TimeRangeSelect({ value, onChange, options, label = '快捷时间范围', className = '', style }: {
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  label?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const compact = useCompactView();
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const currentLabel = options.find((option) => option.value === value)?.label ?? value;

  if (!compact) {
    return <select aria-label={label} className={`zc-select ${className}`.trim()} value={value}
      onChange={(event) => onChange(event.target.value)} style={{ width: 'var(--date-preset-w, 128px)', maxWidth: '100%', ...style }}>
      {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>;
  }

  return (
    <>
      <button
        type="button"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`zc-select zc-time-range-trigger ${className}`.trim()}
        style={style}
        onClick={() => setOpen(true)}
      >
        <span>{currentLabel}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <DialogShell
          labelledBy={titleId}
          onDismiss={() => setOpen(false)}
          panelClassName="zc-confirm-panel zc-time-range-sheet"
          header={
            <div className="zc-modal-header">
              <h2 id={titleId} className="zc-modal-title">{label}</h2>
              <button type="button" className="zc-btn zc-btn--icon" data-dialog-initial-focus aria-label="关闭时间范围选择" onClick={() => setOpen(false)}>
                <X size={20} aria-hidden="true" />
              </button>
            </div>
          }
        >
          <div className="zc-time-range-grid" role="listbox" aria-label={label}>
            {options.map((option) => {
              const selected = option.value === value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`zc-time-range-option${selected ? ' is-selected' : ''}`}
                  onClick={() => {
                    onChange(option.value);
                    setOpen(false);
                  }}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </DialogShell>
      )}
    </>
  );
}
