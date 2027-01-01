import { ChevronDown, X } from 'lucide-react';
import { EntityIcon } from './EntityIcon.js';
import { useEffect, useState, useId } from 'react';
import { ActionSheet } from './ActionSheet.js';
import { DialogShell } from './DialogShell.js';
import { usePickerDismiss } from './picker-dismiss.js';
import { useCompactView } from './useCompactView.js';
import type { Category, Payee } from '@zichan/core';
import { useStore } from '../db/store.js';
import { matchingPayee, normalizedPayeeName, PAYEE_SCENES, PLATFORM_CATALOG, relatedPlatforms, type PlatformEntry } from '../payee-catalog.js';

export function PayeePicker({ id, payees, categories, payeeId, merchant, categoryId, type, textOnly = false, onChange }: {
  id: string; payees: Payee[]; categories: Category[]; payeeId: string; merchant: string;
  categoryId: string; type: string; textOnly?: boolean; onChange: (id: string, name: string) => void;
}) {
  const compact = useCompactView();
  const { store, rev } = useStore();
  const [usage, setUsage] = useState<{ payeeId: string; count: number; lastUsed: string }[]>([]);
  const [knownPayees, setKnownPayees] = useState<Payee[]>([]);
  const [open, setOpen] = useState(false);
  const [sheetQuery, setSheetQuery] = useState('');
  const [tab, setTab] = useState<'recent' | 'frequent' | 'scene'>('recent');
  const [scene, setScene] = useState<string>('');
  const [usageError, setUsageError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void Promise.all([store.payeeUsage(), store.payees.list({ includeDeleted: true })]).then(([rows, all]) => { if (!cancelled) { setUsage(rows); setKnownPayees(all); setUsageError(false); } })
      .catch(() => { if (!cancelled) setUsageError(true); });
    return () => { cancelled = true; };
  }, [store, rev]);
  const allPayees = [...payees, ...knownPayees.filter((row) => !payees.some((payee) => payee.id === row.id))];
  const selected = allPayees.find((payee) => payee.id === payeeId);
  const value = selected?.name ?? merchant;
  const rawQuery = compact ? sheetQuery : (payeeId ? '' : merchant);
  const query = normalizedPayeeName(rawQuery);
  const active = payees.filter((payee) => !payee.isDeleted && payee.isActive);
  const ownMatches = active.filter((payee) => [payee.name, ...(payee.aliases ?? [])].some((name) => normalizedPayeeName(name).includes(query)));
  const recent = [...usage].sort((a, b) => tab === 'frequent' ? b.count - a.count || b.lastUsed.localeCompare(a.lastUsed) : b.lastUsed.localeCompare(a.lastUsed) || b.count - a.count)
    .flatMap((row) => active.find((payee) => payee.id === row.payeeId) ?? []).slice(0, 6);
  const blocked = query ? matchingPayee(allPayees, rawQuery) : undefined;
  const isBlocked = blocked && (blocked.isDeleted || !blocked.isActive);
  const available = (entry: PlatformEntry) => {
    const existing = matchingPayee(allPayees, entry.name, entry);
    return !existing || (!existing.isDeleted && existing.isActive);
  };
  const catalog = (query ? PLATFORM_CATALOG.filter((entry) => [entry.name, ...entry.aliases].some((name) => normalizedPayeeName(name).includes(query)))
    : tab === 'scene' ? PLATFORM_CATALOG.filter((entry) => entry.scenes.includes(scene as typeof entry.scenes[number]))
      : type === 'income' ? [] : relatedPlatforms(categoryId, categories))
    .filter(available).filter((entry) => !query || !ownMatches.some((payee) => matchingPayee([payee], entry.name, entry)))
    .slice(0, query || tab === 'scene' ? 20 : 6);
  const choose = (nextId: string, nextName: string) => {
    onChange(nextId, nextName);
    setOpen(false);
    setSheetQuery('');
    if (!compact && typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) {
      document.getElementById(id)?.blur();
    }
  };
  const dismiss = usePickerDismiss(!compact && open, () => setOpen(false), id);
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
  const listId = `${id}-suggestions`;
  const focusOption = (panel: HTMLElement | null, delta: number) => {
    if (!panel) return;
    const buttons = [...panel.querySelectorAll<HTMLButtonElement>('[data-payee-option]')];
    if (!buttons.length) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = current < 0 ? (delta > 0 ? 0 : buttons.length - 1) : (current + delta + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };
  const placeholder = type === 'income' ? '搜索或输入付款人、公司、平台' : '搜索或输入商家、平台、收款人';
  const suggestionsBody = <>
    {query ? <div className="zc-meta">我的交易对象</div> : <div className="zc-payee-tabs" role="group" aria-label="商家浏览方式">
      <button type="button" className="zc-btn zc-payee-chip" aria-pressed={tab === 'recent'} onClick={() => setTab('recent')}>最近使用</button>
      <button type="button" className="zc-btn zc-payee-chip" aria-pressed={tab === 'frequent'} onClick={() => setTab('frequent')}>常用对象</button>
      <button type="button" className="zc-btn zc-payee-chip" aria-pressed={tab === 'scene'} onClick={() => { setTab('scene'); if (!scene) setScene(PAYEE_SCENES[0].id); }}>按场景浏览</button>
    </div>}
    {(query || tab !== 'scene') && <>
      <div className="zc-payee-chip-list">
        {(query ? ownMatches.slice(0, 20) : recent).map((payee) => <button key={payee.id} type="button" data-payee-option className="zc-btn zc-payee-chip" onClick={() => choose(payee.id, payee.name)}><EntityIcon icon={payee.icon} platformId={payee.id} platformName={payee.name} fallback="store" /><span>{payee.name}</span></button>)}
        {!query && !recent.length && <span className="zc-meta">使用后会显示在这里，也可以直接输入名称。</span>}
      </div>
      {usageError && <p className="zc-meta">最近使用暂时无法读取，仍可搜索或输入。</p>}
    </>}
    {!query && tab === 'scene' && <div className="zc-payee-chip-list">
      {PAYEE_SCENES.map((item) => <button type="button" key={item.id} className="zc-btn zc-payee-chip" aria-pressed={scene === item.id} onClick={() => setScene(item.id)}>{item.name}</button>)}
    </div>}
    {!!catalog.length && <>
      <p className="zc-meta">{query ? '平台目录' : tab === 'scene' ? PAYEE_SCENES.find((item) => item.id === scene)?.name : '相关平台'}</p>
      <div className="zc-payee-chip-list">
        {catalog.map((entry) => { const existing = matchingPayee(allPayees, entry.name, entry); return <button type="button" key={entry.id} data-payee-option className="zc-btn zc-payee-chip" onClick={() => choose(existing?.id ?? '', existing?.name ?? entry.name)}><EntityIcon icon={existing?.icon} platformId={entry.id} platformName={entry.name} fallback="store" /><span>{existing?.name ?? entry.name}</span></button>; })}
      </div>
    </>}
    {isBlocked ? <p role="status" className="zc-meta">这个交易对象已停用或删除，请在管理页恢复后使用。</p>
      : query && !textOnly && <p className="zc-meta">可以直接填写名称，保存时加入交易对象列表。</p>}
  </>;

  if (compact) {
    const trimmedSheetQuery = sheetQuery.trim();
    const sheetTitle = type === 'income' ? '选择付款方' : '选择交易对象';
    return <div className="zc-payee-picker">
      <div style={{ display: 'flex', gap: 6 }}>
        <button
          id={id}
          type="button"
          className="zc-select zc-value-picker-trigger"
          style={{ minWidth: 0, flex: 1 }}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => { setSheetQuery(''); setOpen(true); }}
        >
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            {selected && <EntityIcon icon={selected.icon} platformId={selected.id} platformName={selected.name} fallback="store" />}
            <span style={!value ? { color: 'var(--text-tertiary)' } : undefined}>{value || (type === 'income' ? '选择或输入付款方' : '选择或输入商家')}</span>
          </span>
          <ChevronDown size={18} aria-hidden="true" />
        </button>
        {(value || payeeId) && <button type="button" className="zc-btn zc-payee-chip" aria-label="清除交易对象" onClick={() => onChange('', '')}>清除</button>}
      </div>
      {selected && (!selected.isActive || selected.isDeleted) && <p className="zc-meta">历史交易对象已停用；保留原记录，或重新选择。</p>}
      {open && <ActionSheet title={sheetTitle} onClose={() => { setOpen(false); setSheetQuery(''); }} actions={[]}>
        <div className="zc-payee-sheet-body">
          <div style={{ display: 'flex', gap: 6, marginTop: 12, marginBottom: 12 }}>
            <input
              type="search"
              className="zc-input"
              style={{ minWidth: 0, flex: 1 }}
              aria-label={sheetTitle}
              autoComplete="off"
              placeholder={placeholder}
              value={sheetQuery}
              onChange={(event) => setSheetQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === 'Enter' && trimmedSheetQuery && !isBlocked) {
                  event.preventDefault();
                  choose('', trimmedSheetQuery);
                }
              }}
            />
            {trimmedSheetQuery && !isBlocked && (
              <button type="button" className="zc-btn zc-btn--primary" onClick={() => choose('', trimmedSheetQuery)}>使用</button>
            )}
          </div>
          {suggestionsBody}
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
    <div style={{ display: 'flex', gap: 6 }}>
      <input id={id} className="zc-input" style={{ minWidth: 0, flex: 1 }} value={value}
        role="combobox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-autocomplete="list" autoComplete="off"
        placeholder={placeholder}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onChange={(event) => { onChange('', event.target.value); setOpen(true); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); }
          else if (event.key === 'Enter') { event.preventDefault(); setOpen(false); }
          else if (event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
            requestAnimationFrame(() => focusOption(document.getElementById(listId), 1));
          }
        }} />
      {(value || payeeId) && <button type="button" className="zc-btn zc-payee-chip" aria-label="清除交易对象" onClick={() => onChange('', '')}>清除</button>}
    </div>
    {selected && (!selected.isActive || selected.isDeleted) && <p className="zc-meta">历史交易对象已停用；保留原记录，或重新选择。</p>}
    {open && <div id={listId} className="zc-payee-suggestions" onMouseDown={dismiss.onSuggestionsMouseDown} onKeyDown={(event) => {
      if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); document.getElementById(id)?.focus(); }
      else if (event.key === 'ArrowDown') { event.preventDefault(); focusOption(event.currentTarget, 1); }
      else if (event.key === 'ArrowUp') { event.preventDefault(); focusOption(event.currentTarget, -1); }
    }}>
      {suggestionsBody}
    </div>}
  </div>;
}

/** Search and icons for existing references; typing never creates or changes a selection. */
export function ExistingPayeePicker({ payees, value, onChange, label, emptyLabel = '请选择交易对象', emptyValue = '', allowInactive = true, clearLabel, disabled }: {
  payees: Payee[]; value: string; onChange: (id: string) => void; label: string;
  emptyLabel?: string; emptyValue?: string; allowInactive?: boolean; clearLabel?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const titleId = useId();
  const selected = payees.find((payee) => payee.id === value);
  const choose = (id: string) => { onChange(id); setOpen(false); };
  const options = payees.filter((payee) => !payee.isDeleted && (allowInactive || payee.isActive))
    .filter((payee) => [payee.name, ...(payee.aliases ?? [])].some((name) => normalizedPayeeName(name).includes(normalizedPayeeName(query))));
  return <>
    <button type="button" className="zc-select zc-existing-payee-trigger" aria-label={label} aria-haspopup="dialog" aria-expanded={open} disabled={disabled}
      onClick={() => { setQuery(''); setOpen(true); }}>
      {selected && <EntityIcon icon={selected.icon} platformId={selected.id} platformName={selected.name} fallback="store" />}
      <span>{value === emptyValue ? emptyLabel : selected?.name ?? (value ? `历史对象 ${value}` : clearLabel ?? emptyLabel)}</span><span aria-hidden="true">▾</span>
    </button>
    {open && <DialogShell labelledBy={titleId} onDismiss={() => setOpen(false)} backdropStyle={{ zIndex: 1300 }} panelClassName="zc-existing-payee-dialog"
    header={<> <div className="zc-existing-payee-heading"><b id={titleId}>{label}</b><button type="button" className="zc-btn" aria-label="关闭交易对象选择" onClick={() => setOpen(false)}><X size={20} aria-hidden="true" /></button></div> </>}
  >

      <input className="zc-input" aria-label="搜索已有交易对象" placeholder="搜索名称或别名" value={query} onChange={(event) => setQuery(event.target.value)} />
      <div role="listbox" aria-label="已有交易对象" className="zc-existing-payee-options">
        <button type="button" role="option" aria-selected={value === emptyValue} onClick={() => choose(emptyValue)}>{emptyLabel}</button>
        {clearLabel && emptyValue !== '' && <button type="button" role="option" aria-selected={value === ''} onClick={() => choose('')}>{clearLabel}</button>}
        {options.map((payee) => <button type="button" role="option" aria-selected={value === payee.id} key={payee.id} onClick={() => choose(payee.id)}>
          <EntityIcon icon={payee.icon} platformId={payee.id} platformName={payee.name} fallback="store" /><span>{payee.name}{!payee.isActive ? '（已停用）' : ''}</span>
        </button>)}
        {!options.length && <p className="zc-meta">没有匹配的已有交易对象</p>}
      </div>
    </DialogShell>}
  </>;
}
