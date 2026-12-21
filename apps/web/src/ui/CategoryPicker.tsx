import { ChevronDown, X } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { scoreCategoryMatch } from '@zichan/core';
import { DialogShell } from './DialogShell.js';
import { EntityIcon, categoryIconValue, categoryOptionIcon } from './EntityIcon.js';

export interface FieldOption {
  groupName?: string;
  icon?: string;
  parentId?: string;
  parentIcon?: string;
  parentColor?: string;
  color?: string;
  value: string;
  label: string;
  code?: string;
  /**
   * 分类选项自带的结构：自己的名字与父级名（见 `@zichan/core` 的 `CategoryOption`）。
   *
   * 面板要分左右两栏，就直接用它们；`label` 是「一级 / 二级」拼出来的字符串，
   * 而分类名是自由文本，反解会切坏（叶子名里本来就可能带斜杠）。
   */
  name?: string;
  parentName?: string;
  hidden?: boolean;
  /** Present in the immutable system catalog but not enabled in this ledger yet. */
  catalogOnly?: boolean;
  /** Built-in + custom search/matching keywords derived from `Category.note`. */
  keywords?: string[];
  /**
   * 已停用（如扩展包被停用）。与 hidden 不同：停用的分类默认根本不进选项池，
   * 只有读路径（筛选 / 查询）会显式把它带进来，并靠这个标记显示徽标。
   */
  inactive?: boolean;
}

/*
 * 把选项拆成面板要的两栏。
 */
export function splitCategoryLabel(option: FieldOption): { parent: string; child: string } {
  if (option.name !== undefined) return { parent: option.parentName ?? '其他', child: option.name };
  const parts = option.label.split('/').map((part) => part.trim()).filter(Boolean);
  if (parts.length >= 2) return { parent: parts[0]!, child: parts.slice(1).join(' / ') };
  return { parent: '其他', child: option.label };
}

function browseCategoryGroups(options: FieldOption[], selectedValue: string, showHidden: boolean): { parent: string; children: FieldOption[] }[] {
  const grouped = new Map<string, FieldOption[]>();
  for (const option of options) {
    if ((option.catalogOnly || option.hidden) && !showHidden && option.value !== selectedValue) continue;
    const parsed = splitCategoryLabel(option);
    const rows = grouped.get(parsed.parent) ?? [];
    rows.push(option);
    grouped.set(parsed.parent, rows);
  }
  return [...grouped.entries()].map(([parent, children]) => ({ parent, children }));
}

interface SearchHit {
  option: FieldOption;
  parent: string;
  score: number;
  matchedKeyword?: string;
}

function searchCategoryHits(options: FieldOption[], query: string): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const hits: SearchHit[] = [];
  for (const option of options) {
    const parsed = splitCategoryLabel(option);
    const result = scoreCategoryMatch({ label: option.label, name: parsed.child, parentName: parsed.parent, keywords: option.keywords }, q);
    if (result.score <= 0) continue;
    hits.push({ option, parent: parsed.parent, score: result.score, matchedKeyword: result.matchedKeyword });
  }
  return hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aExtra = Number(Boolean(a.option.catalogOnly || a.option.hidden));
    const bExtra = Number(Boolean(b.option.catalogOnly || b.option.hidden));
    return aExtra - bExtra;
  });
}

export function CategoryPicker(props: {
  fieldId: string;
  name: string;
  value: string;
  options: FieldOption[];
  allowEmpty?: boolean;
  allowParentSelection?: boolean;
  defaultShowHidden?: boolean;
  onChange: (value: string) => void;
  emptyLabel?: string;
  placeholder?: string;
  ariaLabel?: string;
  invalid?: boolean;
  describedBy?: string;
  triggerStyle?: CSSProperties;
}) {
  const {
    fieldId, name, value, options, allowEmpty, allowParentSelection = false, defaultShowHidden = false, onChange,
    emptyLabel = '不选择', placeholder = '选择分类', ariaLabel, invalid, describedBy, triggerStyle,
  } = props;
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [activeParent, setActiveParent] = useState('');
  const [showHidden, setShowHidden] = useState(defaultShowHidden);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [placement, setPlacement] = useState<CSSProperties>({});
  const selected = options.find((option) => option.value === value);
  const selectedParts = selected ? splitCategoryLabel(selected) : undefined;
  const selectedParentSample = !selected && allowParentSelection && value
    ? options.find((option) => option.parentId === value)
    : undefined;
  const selectedParentName = selectedParentSample ? splitCategoryLabel(selectedParentSample).parent : undefined;
  const searching = Boolean(search.trim());
  const groups = useMemo(() => browseCategoryGroups(options, value, showHidden), [options, value, showHidden]);
  const searchHits = useMemo(() => searchCategoryHits(options, search), [options, search]);
  const extraCount = useMemo(() => options.filter((option) => option.hidden || option.catalogOnly).length, [options]);
  const groupParentId = (group: { children: FieldOption[] } | undefined) => group?.children.find((child) => child.parentId)?.parentId;
  const activeGroup = groups.find((group) => group.parent === activeParent)
    ?? groups.find((group) => group.children.some((child) => child.value === value) || (allowParentSelection && !!value && groupParentId(group) === value))
    ?? groups[0];
  const activeGroupParentId = groupParentId(activeGroup);
  const parentRowCount = groups.length + (allowEmpty ? 1 : 0);
  const choose = (next: string) => { onChange(next); setOpen(false); };

  const parentSearchMatches = useMemo(() => {
    if (!allowParentSelection || !searching) return [];
    const q = search.trim().toLowerCase();
    const seen = new Set<string>();
    const rows: { id: string; parent: string; sample: FieldOption }[] = [];
    for (const option of options) {
      if (!option.parentId || seen.has(option.parentId)) continue;
      const parsed = splitCategoryLabel(option);
      if (parsed.parent.toLowerCase().includes(q)) {
        seen.add(option.parentId);
        rows.push({ id: option.parentId, parent: parsed.parent, sample: option });
      }
    }
    return rows;
  }, [allowParentSelection, options, search, searching]);

  const flatSearchValues = useMemo(
    () => [...parentSearchMatches.map((row) => row.id), ...searchHits.map((hit) => hit.option.value)],
    [parentSearchMatches, searchHits],
  );
  const clampedHighlight = flatSearchValues.length ? Math.min(highlightedIndex, flatSearchValues.length - 1) : 0;

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'h' && extraCount > 0) {
      event.preventDefault();
      event.stopPropagation();
      setShowHidden((current) => !current);
      return;
    }
    if (!searching || !flatSearchValues.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightedIndex((current) => (current + 1) % flatSearchValues.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightedIndex((current) => (current - 1 + flatSearchValues.length) % flatSearchValues.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = flatSearchValues[clampedHighlight];
      if (target) choose(target);
    }
  };

  useLayoutEffect(() => {
    if (!open) return;
    const position = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const viewport = window.visualViewport;
      const vw = viewport?.width ?? window.innerWidth;
      const vh = viewport?.height ?? window.innerHeight;
      const ox = viewport?.offsetLeft ?? 0;
      const oy = viewport?.offsetTop ?? 0;
      const coarse = window.matchMedia?.('(pointer: coarse)').matches === true;
      const width = Math.min(640, vw - 24);

      // Size vertically to fit every top-level parent category without scrolling.
      const rowHeight = coarse ? 46 : 36;
      const headerHeight = width < 420 && extraCount > 0 ? 96 : 58;
      const footerHeight = coarse ? 0 : 30;
      const desiredHeight = Math.min(620, vh - 24, Math.max(320, headerHeight + footerHeight + Math.max(parentRowCount, 6) * rowHeight + 12));
      const below = oy + vh - rect.bottom - 14;
      const above = rect.top - oy - 14;
      const left = Math.max(ox + 12, Math.min(rect.left, ox + vw - width - 12));

      if (below >= desiredHeight) {
        const top = Math.max(oy + 12, rect.bottom + 6);
        setPlacement({ width, maxHeight: Math.min(620, oy + vh - top - 12), left, top });
      } else if (above >= desiredHeight) {
        setPlacement({
          width,
          maxHeight: Math.min(620, above, vh - 24),
          left,
          bottom: Math.max(window.innerHeight - (oy + vh) + 12, window.innerHeight - rect.top + 6),
        });
      } else {
        const clampedTop = Math.max(oy + 12, Math.min(rect.bottom + 6, oy + vh - desiredHeight - 12));
        const maxHeight = Math.max(0, Math.min(620, oy + vh - clampedTop - 12));
        setPlacement({ width, maxHeight, left, top: clampedTop });
      }
    };
    position();
    const panel = document.getElementById(titleId)?.closest('[role="dialog"]');
    const observer = new ResizeObserver(position);
    if (panel) observer.observe(panel);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
    };
  }, [open, titleId, searching, activeParent, parentRowCount, extraCount]);

  const optionRow = (option: FieldOption, parent: string, extra?: { matchedKeyword?: string; highlighted?: boolean }) => {
    const parsed = splitCategoryLabel(option);
    return <button key={option.value} type="button" role="option" aria-selected={value === option.value}
      onClick={() => choose(option.value)}
      className={`zc-category-child-btn${value === option.value ? ' is-active' : ''}${extra?.highlighted ? ' is-highlighted' : ''}`}>
      <EntityIcon icon={categoryOptionIcon(option)} color={option.color} />
      <span className="zc-category-option-text">{searching && <small>{parent} › </small>}{parsed.child}</span>
      {extra?.matchedKeyword && <span className="zc-category-match-hint">匹配：{extra.matchedKeyword}</span>}
      {option.catalogOnly ? <span className="zc-category-badge">未启用</span>
        : option.inactive ? <span className="zc-category-badge is-inactive">已停用</span>
          : option.hidden && <span className="zc-category-badge">隐藏</span>}
    </button>;
  };

  return <div style={{ minWidth: 0 }}>
    <button ref={trigger} id={fieldId} name={name} type="button" className="zc-select zc-category-trigger"
      aria-haspopup="dialog" aria-expanded={open}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
      onClick={() => { setSearch(''); setHighlightedIndex(0); setActiveParent(selectedParts?.parent ?? selectedParentName ?? ''); setOpen(true); }}
      style={{ ...triggerStyle, display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left', whiteSpace: 'normal', height: 'auto' }}>
      {selected ? <EntityIcon icon={categoryOptionIcon(selected)} color={selected.color} />
        : selectedParentSample && <EntityIcon icon={selectedParentSample.parentIcon || categoryIconValue(selectedParentSample.parentId ?? '')} color={selectedParentSample.parentColor ?? selectedParentSample.color} />}
      <span className="zc-category-option-text">
        {selected ? <><small>{selectedParts?.parent} › </small><b>{selectedParts?.child}</b></>
          : selectedParentName ? <><b>{selectedParentName}</b><small> · 全部</small></>
            : placeholder}
      </span>
      <ChevronDown size={16} aria-hidden="true" style={{ flexShrink: 0, color: 'var(--text-tertiary)', transform: open ? 'rotate(180deg)' : undefined, transition: 'transform 0.15s ease' }} />
    </button>
    {open && <DialogShell labelledBy={titleId} onDismiss={() => setOpen(false)}
      initialFocusRef={typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches ? closeButton : undefined}
      backdropClassName="zc-category-backdrop" panelClassName="zc-category-picker-panel"
      panelStyle={{ position: 'fixed', ...placement }}
      header={<>
        <span id={titleId} className="zc-category-accessible-title">选择分类</span>
        <div className="zc-category-picker-search" onKeyDown={handleKeyDown}>
          <input className="zc-input" value={search} onChange={(event) => { setSearch(event.target.value); setHighlightedIndex(0); }}
            placeholder="搜索分类或关键字（如 A4、瑞幸）" aria-label="搜索分类" />
          {!searching && extraCount > 0 && <button type="button" className="zc-category-scope" aria-pressed={showHidden}
            title="快捷键 Alt+H 切换显示隐藏与未启用分类"
            onClick={() => setShowHidden((current) => !current)}>{showHidden ? '只看常用' : `显示全部 (${extraCount})`}</button>}
          <button ref={closeButton} type="button" className="zc-category-close" aria-label="关闭分类选择" onClick={() => setOpen(false)}><X size={18} aria-hidden="true" /></button>
        </div>
      </>}
      footer={<div className="zc-category-picker-foot">↑↓ 选择 · Enter 确认{extraCount > 0 ? ' · Alt+H 切换全部/常用' : ''}</div>}
    >
      <div onKeyDown={handleKeyDown} style={{ display: 'contents' }}>
      {searching ? <div className="zc-category-picker-list zc-category-search-results" role="listbox" aria-label="分类搜索结果">
        {parentSearchMatches.map((row, index) => (
          <button key={`parent:${row.id}`} type="button" role="option" aria-selected={value === row.id}
            onClick={() => choose(row.id)}
            className={`zc-category-child-btn zc-category-parent-all-btn${value === row.id ? ' is-active' : ''}${clampedHighlight === index ? ' is-highlighted' : ''}`}>
            <EntityIcon icon={row.sample.parentIcon || categoryIconValue(row.id)} color={row.sample.parentColor ?? row.sample.color} />
            <span className="zc-category-option-text"><b>{row.parent}</b><small> · 全部</small></span>
          </button>
        ))}
        {searchHits.map((hit, index) => optionRow(hit.option, hit.parent, {
          matchedKeyword: hit.matchedKeyword,
          highlighted: clampedHighlight === parentSearchMatches.length + index,
        }))}
        {!parentSearchMatches.length && !searchHits.length && <p className="zc-meta" style={{ padding: '12px 14px' }}>没有匹配分类</p>}
      </div> : <>
        <div className="zc-category-picker-grid">
          <div className="zc-category-picker-list zc-category-parents">
            {allowEmpty && <button type="button" onClick={() => choose('')} className={`zc-category-parent-btn${!value ? ' is-active' : ''}`}>{emptyLabel}</button>}
            {groups.map((group) => <button key={group.parent} type="button" aria-pressed={activeGroup?.parent === group.parent}
              onClick={() => setActiveParent(group.parent)} className={`zc-category-parent-btn${activeGroup?.parent === group.parent ? ' is-active' : ''}`}>
              <EntityIcon icon={group.children[0]?.parentIcon || categoryIconValue(group.children[0]?.parentId ?? '')} color={group.children[0]?.parentColor ?? group.children[0]?.color} />
              <span className="zc-category-option-text">{group.parent}</span>
            </button>)}
            {!groups.length && <p className="zc-meta" style={{ padding: '12px 14px' }}>没有可选分类</p>}
          </div>
          <div className="zc-category-picker-list zc-category-children" role="listbox" aria-label={activeGroup?.parent ?? '二级分类'}>
            {allowParentSelection && activeGroup && activeGroupParentId && (
              <button
                type="button"
                role="option"
                aria-selected={value === activeGroupParentId}
                onClick={() => choose(activeGroupParentId)}
                className={`zc-category-child-btn zc-category-parent-all-btn${value === activeGroupParentId ? ' is-active' : ''}`}
              >
                <EntityIcon icon={activeGroup.children[0]?.parentIcon || categoryIconValue(activeGroupParentId)} color={activeGroup.children[0]?.parentColor ?? activeGroup.children[0]?.color} />
                <span className="zc-category-option-text"><b>{activeGroup.parent}</b><small> · 全部二级分类</small></span>
              </button>
            )}
            {activeGroup?.children.map((option) => optionRow(option, activeGroup.parent))}
          </div>
        </div>
      </>}
      </div>
    </DialogShell>}
  </div>;
}
