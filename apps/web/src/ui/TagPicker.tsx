import { ChevronDown } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { normalizeIdentity } from '@zichan/db';
import { draftTagLabel, draftTagValue, restoredTagId, restoreTagValue } from '../transaction-tags.js';
import { ActionSheet } from './ActionSheet.js';
import type { FieldOption } from './EntityFormModal.js';
import { usePickerDismiss } from './picker-dismiss.js';
import { useCompactView } from './useCompactView.js';

const DEFAULT_VISIBLE_LIMIT = 12;

export function TagPicker({ id, options, value, onChange }: {
  id: string; options: FieldOption[]; value: string; onChange: (value: string) => void;
}) {
  const compact = useCompactView();
  const [query, setQuery] = useState('');
  const [groupName, setGroupName] = useState('');
  const [activeGroup, setActiveGroup] = useState<string>('all');
  const [open, setOpen] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const selected = value.split(',').filter(Boolean);
  const text = query.trim();
  const label = (key: string) => {
    const option = options.find((row) => row.value === (restoredTagId(key) ?? key));
    return draftTagLabel(key) ?? (option ? option.label + (option.inactive && !restoredTagId(key) ? '（已停用）' : '') : '历史标签');
  };

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const option of options) {
      if (option.groupName) set.add(option.groupName);
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [options]);

  const allMatches = options.filter((option) => (
    (!selected.includes(option.value) || option.inactive)
    && !selected.includes(restoreTagValue(option.value))
    && normalizeIdentity(option.label).includes(normalizeIdentity(text))
  ));
  const matches = !text && activeGroup !== 'all'
    ? allMatches.filter((option) => (activeGroup === '__ungrouped__' ? !option.groupName : option.groupName === activeGroup))
    : allMatches;
  const visibleMatches = text || showAll ? matches.slice(0, text ? 20 : undefined) : matches.slice(0, DEFAULT_VISIBLE_LIMIT);
  const exact = options.filter((option) => normalizeIdentity(option.name ?? option.label) === normalizeIdentity(text));
  const groupedExact = exact.filter((option) => normalizeIdentity(option.groupName) === normalizeIdentity(groupName));
  const draft = draftTagValue(text, groupName);

  const closeSheet = () => {
    setOpen(false);
    setShowAll(false);
    setQuery('');
    setGroupName('');
  };

  const dismiss = usePickerDismiss(!compact && open, () => {
    setOpen(false);
    setShowAll(false);
  }, id);

  useEffect(() => {
    if (compact || !open || typeof window === 'undefined' || !window.matchMedia?.('(max-width: 767px)').matches) return;
    const frame = window.requestAnimationFrame(() => {
      const target = dismiss.rootRef.current?.closest('.zc-form-field') ?? dismiss.rootRef.current;
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [compact, open, dismiss.rootRef]);

  function add(key: string, keepOpen = false) {
    const restoreId = restoredTagId(key);
    onChange([...new Set([...selected.filter((item) => item !== restoreId), key])].join(','));
    setQuery('');
    setGroupName('');
    if (!keepOpen) {
      setOpen(false);
      setShowAll(false);
      if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) {
        document.getElementById(id)?.blur();
      }
    }
  }

  const listId = `${id}-suggestions`;

  const selectedChips = selected.length > 0 && (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
      {selected.map((key) => (
        <button
          key={key}
          type="button"
          className="zc-btn zc-payee-chip"
          aria-label={`移除标签 ${label(key)}`}
          onClick={() => onChange(selected.filter((item) => item !== key).join(','))}
        >
          {label(key)} ×
        </button>
      ))}
    </div>
  );

  const suggestionsBody = (keepOpenOnAdd: boolean) => <>
    {!text && groups.length > 0 && (
      <div className="zc-payee-tabs" role="group" aria-label="标签分组筛选">
        <button type="button" className="zc-btn zc-payee-chip" aria-pressed={activeGroup === 'all'} onClick={() => { setActiveGroup('all'); setShowAll(false); }}>全部</button>
        {groups.map((g) => (
          <button key={g} type="button" className="zc-btn zc-payee-chip" aria-pressed={activeGroup === g} onClick={() => { setActiveGroup(g); setShowAll(false); }}>{g}</button>
        ))}
        {options.some((o) => !o.groupName) && (
          <button type="button" className="zc-btn zc-payee-chip" aria-pressed={activeGroup === '__ungrouped__'} onClick={() => { setActiveGroup('__ungrouped__'); setShowAll(false); }}>未分组</button>
        )}
      </div>
    )}
    {text && exact.length > 1 && <p role="status" className="zc-meta">有多个同名标签，请选择分组。</p>}
    {visibleMatches.length > 0 ? (
      <div className="zc-payee-chip-list">
        {visibleMatches.map((option) => (
          <button type="button" className="zc-btn zc-payee-chip" key={option.value} onClick={() => add(option.inactive ? restoreTagValue(option.value) : option.value, keepOpenOnAdd)}>
            {option.inactive ? `恢复并选择标签“${option.label}”` : option.label}
          </button>
        ))}
      </div>
    ) : (
      !text && <p className="zc-meta" style={{ margin: '4px 0' }}>{options.length ? '当前分组下没有更多可选标签。' : '暂无已有标签，可直接输入名称回车创建。'}</p>
    )}
    {!text && !showAll && matches.length > DEFAULT_VISIBLE_LIMIT && (
      <button type="button" className="zc-btn zc-payee-chip" onClick={() => setShowAll(true)}>
        展开全部（{matches.length}）
      </button>
    )}
    {text && <div style={{ marginTop: 8 }}>
      <label className="zc-meta">新标签分组（可选）<input className="zc-input" aria-label="新标签分组" value={groupName} onChange={(event) => setGroupName(event.target.value)} placeholder="不填则不分组" /></label>
      {!groupedExact.length && !selected.includes(draft) && (
        <button type="button" className="zc-btn zc-payee-chip" style={{ marginTop: 6 }} onClick={() => add(draft, keepOpenOnAdd)}>
          创建标签“{groupName ? `${groupName} / ` : ''}{text}”
        </button>
      )}
    </div>}
  </>;

  if (compact) {
    return <div className="zc-payee-picker">
      {selectedChips}
      <button
        id={id}
        type="button"
        className="zc-select zc-value-picker-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span style={{ color: 'var(--text-tertiary)' }}>{selected.length > 0 ? '继续添加或管理标签' : '选择或创建标签'}</span>
        <ChevronDown size={18} aria-hidden="true" />
      </button>
      {selected.some((key) => options.some((o) => o.value === key && o.inactive)) && <p className="zc-meta">包含已停用标签，可移除或搜索后明确恢复。</p>}
      {open && <ActionSheet title="选择标签" onClose={closeSheet} actions={[]}>
        <div className="zc-tag-sheet-body" style={{ marginTop: 12 }}>
          {selectedChips}
          <input
            type="search"
            className="zc-input"
            style={{ marginBottom: 12 }}
            aria-label="搜索或创建标签"
            value={query}
            autoComplete="off"
            placeholder="输入以搜索或创建标签"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                if (!text) return;
                if (exact.length === 1 && !exact[0]!.inactive) add(exact[0]!.value, true);
                else if (!exact.length && !selected.includes(draft)) add(draft, true);
              }
            }}
          />
          {suggestionsBody(true)}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
            <button type="button" className="zc-btn zc-btn--primary" onClick={closeSheet}>完成</button>
          </div>
        </div>
      </ActionSheet>}
    </div>;
  }

  return <div
    ref={dismiss.rootRef}
    className="zc-payee-picker"
    onPointerDownCapture={dismiss.onPointerDownCapture}
    onTouchStartCapture={dismiss.onTouchStartCapture}
    onBlur={dismiss.onBlur}
  >
    {selectedChips}
    <input
      id={id}
      className="zc-input"
      value={query}
      autoComplete="off"
      placeholder="输入以搜索或创建标签"
      onFocus={() => setOpen(true)}
      onClick={() => setOpen(true)}
      onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
          event.stopPropagation();
          setOpen(false);
        } else if (event.key === 'Enter') {
          event.preventDefault();
          if (!text) return;
          if (exact.length === 1 && !exact[0]!.inactive) add(exact[0]!.value);
          else if (!exact.length && !selected.includes(draft)) add(draft);
        } else if (event.key === 'Backspace' && !query && selected.length) {
          onChange(selected.slice(0, -1).join(','));
        }
      }}
    />
    {selected.some((key) => options.some((o) => o.value === key && o.inactive)) && <p className="zc-meta">包含已停用标签，可移除或搜索后明确恢复。</p>}
    {open && <div
      id={listId}
      className="zc-payee-suggestions"
      onMouseDown={(event) => {
        if (!(event.target instanceof HTMLInputElement)) dismiss.onSuggestionsMouseDown(event);
      }}
    >
      {suggestionsBody(false)}
    </div>}
  </div>;
}
