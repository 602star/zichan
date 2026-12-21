import { Check, ChevronDown, X } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import {
  assetPresetGroupsForScope,
  formatAssetLabel,
  type AssetPresetCode,
  type AssetPresetScope,
} from '../assetPresets.js';
import { ActionSheet } from './ActionSheet.js';
import { DialogShell } from './DialogShell.js';
import { useCompactView } from './useCompactView.js';

export interface AssetPickerOption {
  value: string;
  label: string;
  code?: string;
  name?: string;
  group?: string;
  disabled?: boolean;
}

interface PickerItem {
  value: string;
  label: string;
  searchText: string;
  group: string;
  presetCode?: AssetPresetCode;
  disabled?: boolean;
}

function inferCode(option: AssetPickerOption): string {
  if (option.code?.trim()) return option.code.trim().toUpperCase();
  const [head] = option.label.split('·');
  return (head ?? option.label).trim().toUpperCase();
}

export function AssetPicker(props: {
  id: string;
  name?: string;
  label: string;
  value: string;
  options: AssetPickerOption[];
  onChange: (value: string) => void;
  onAddAssetPreset?: (code: AssetPresetCode) => Promise<void>;
  presetScope?: AssetPresetScope;
  existingCodes?: readonly string[];
  allowEmpty?: boolean;
  emptyLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  invalid?: boolean;
  describedBy?: string;
}) {
  const {
    id,
    name,
    label,
    value,
    options,
    onChange,
    onAddAssetPreset,
    presetScope = onAddAssetPreset ? 'all' : 'none',
    existingCodes,
    allowEmpty = false,
    emptyLabel = '（无）',
    placeholder = '请选择币种',
    disabled = false,
    required = false,
    invalid = false,
    describedBy,
  } = props;

  const compact = useCompactView();
  const titleId = useId();
  const listId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [placement, setPlacement] = useState<CSSProperties>({});
  const [presetBusy, setPresetBusy] = useState(false);
  const [presetError, setPresetError] = useState('');

  const dedupeCodes = useMemo(
    () => existingCodes ?? options.map(inferCode),
    [existingCodes, options],
  );

  const presetGroups = useMemo(
    () => (onAddAssetPreset ? assetPresetGroupsForScope(presetScope, dedupeCodes) : []),
    [onAddAssetPreset, presetScope, dedupeCodes],
  );

  const allItems = useMemo<PickerItem[]>(() => {
    const items: PickerItem[] = [];
    if (allowEmpty) {
      items.push({
        value: '',
        label: emptyLabel,
        searchText: emptyLabel.toLocaleLowerCase(),
        group: '',
      });
    }
    for (const option of options) {
      items.push({
        value: option.value,
        label: option.label,
        searchText: `${option.label} ${option.code ?? ''} ${option.name ?? ''} ${option.group ?? ''}`.toLocaleLowerCase(),
        group: option.group ?? '已启用',
        disabled: option.disabled,
      });
    }
    for (const group of presetGroups) {
      for (const preset of group.presets) {
        const presetLabel = formatAssetLabel(preset);
        items.push({
          value: `__add_asset_preset__:${preset.code}`,
          label: presetLabel,
          searchText: `${presetLabel} ${preset.code} ${preset.name} ${group.label}`.toLocaleLowerCase(),
          group: `添加${group.label}`,
          presetCode: preset.code,
        });
      }
    }
    return items;
  }, [allowEmpty, emptyLabel, options, presetGroups]);

  const query = search.trim().toLocaleLowerCase();
  const visibleItems = useMemo(
    () => (query ? allItems.filter((item) => item.searchText.includes(query)) : allItems),
    [allItems, query],
  );

  const groupedVisible = useMemo(() => {
    const map = new Map<string, PickerItem[]>();
    for (const item of visibleItems) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return [...map.entries()].map(([group, items]) => ({ group, items }));
  }, [visibleItems]);

  const flatSelectable = useMemo(
    () => visibleItems.filter((item) => !item.disabled),
    [visibleItems],
  );
  const clampedHighlight = flatSelectable.length ? Math.min(highlightedIndex, flatSelectable.length - 1) : 0;

  const selected = options.find((option) => option.value === value);
  const displayLabel = selected?.label ?? (allowEmpty && !value ? emptyLabel : placeholder);

  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };

  const selectItem = async (item: PickerItem) => {
    if (item.disabled || presetBusy) return;
    if (!item.presetCode) {
      setPresetError('');
      onChange(item.value);
      close();
      return;
    }
    if (!onAddAssetPreset) return;
    setPresetBusy(true);
    setPresetError('');
    try {
      await onAddAssetPreset(item.presetCode);
      close();
    } catch (cause) {
      setPresetError(cause instanceof Error ? cause.message : '添加币种失败，请重试');
    } finally {
      setPresetBusy(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing || !flatSelectable.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightedIndex((current) => (current + 1) % flatSelectable.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightedIndex((current) => (current - 1 + flatSelectable.length) % flatSelectable.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const target = flatSelectable[clampedHighlight];
      if (target) void selectItem(target);
    }
  };

  useLayoutEffect(() => {
    if (!open || compact) return;
    const position = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!rect) return;
      const viewport = window.visualViewport;
      const vw = viewport?.width ?? window.innerWidth;
      const vh = viewport?.height ?? window.innerHeight;
      const ox = viewport?.offsetLeft ?? 0;
      const oy = viewport?.offsetTop ?? 0;
      const width = Math.min(380, Math.max(rect.width, 280), vw - 24);
      const desiredHeight = Math.min(420, vh - 24);
      const below = oy + vh - rect.bottom - 14;
      const above = rect.top - oy - 14;
      const left = Math.max(ox + 12, Math.min(rect.left, ox + vw - width - 12));

      if (below >= Math.min(desiredHeight, 260) || below >= above) {
        const top = Math.max(oy + 12, rect.bottom + 6);
        setPlacement({ width, maxHeight: Math.min(desiredHeight, oy + vh - top - 12), left, top });
      } else {
        setPlacement({
          width,
          maxHeight: Math.min(desiredHeight, above, vh - 24),
          left,
          bottom: Math.max(window.innerHeight - (oy + vh) + 12, window.innerHeight - rect.top + 6),
        });
      }
    };
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      window.visualViewport?.removeEventListener('resize', position);
      window.visualViewport?.removeEventListener('scroll', position);
    };
  }, [open, compact]);

  const listContent = (
    <div id={listId} role="listbox" aria-label={label} className="zc-asset-picker-list" onKeyDown={handleKeyDown}>
      {presetError && <p role="alert" className="zc-asset-picker-error">{presetError}</p>}
      {groupedVisible.map(({ group, items }) => (
        <div key={group || '__empty__'} className="zc-asset-picker-group">
          {group && <div className="zc-asset-picker-group-label">{group}</div>}
          {items.map((item) => {
            const selectIdx = flatSelectable.indexOf(item);
            const isSelected = !item.presetCode && item.value === value;
            const isHighlighted = !compact && selectIdx >= 0 && selectIdx === clampedHighlight;
            return (
              <button
                key={item.value || '__empty__'}
                type="button"
                role="option"
                aria-selected={isSelected}
                disabled={item.disabled || presetBusy}
                className={`zc-asset-picker-option${isSelected ? ' is-active' : ''}${isHighlighted ? ' is-highlighted' : ''}`}
                onClick={() => void selectItem(item)}
              >
                <span className="zc-asset-picker-option-label">{item.label}</span>
                <span className="zc-asset-picker-option-meta">
                  {item.presetCode && <span className="zc-asset-picker-badge">未启用</span>}
                  {isSelected && <Check size={16} aria-hidden="true" />}
                </span>
              </button>
            );
          })}
        </div>
      ))}
      {!groupedVisible.length && <p className="zc-meta zc-asset-picker-empty">未找到匹配币种，请更换代码或名称查找。</p>}
    </div>
  );

  const isTouch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true;

  return (
    <div className="zc-asset-picker">
      <button
        ref={trigger}
        id={id}
        name={name}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="dialog"
        aria-controls={open ? listId : undefined}
        aria-expanded={open}
        aria-required={required || undefined}
        aria-invalid={invalid || !!presetError || undefined}
        aria-describedby={describedBy}
        data-value={value}
        className="zc-select zc-asset-picker-trigger"
        disabled={disabled || presetBusy}
        onClick={() => {
          setSearch('');
          setHighlightedIndex(0);
          setPresetError('');
          setOpen(true);
        }}
      >
        <span className="zc-asset-picker-trigger-label">{displayLabel}</span>
        <ChevronDown size={16} aria-hidden="true" className={open ? 'is-open' : undefined} />
      </button>
      {open && (compact ? (
        <ActionSheet title={`选择${label}`} onClose={close} actions={[]}>
          <input
            type="search"
            className="zc-input zc-value-picker-search"
            aria-label={`搜索${label}`}
            value={search}
            onChange={(event) => { setSearch(event.target.value); setHighlightedIndex(0); }}
            placeholder="搜索代码或名称（如 CNY、港币、BTC）"
          />
          {listContent}
        </ActionSheet>
      ) : (
        <DialogShell
          labelledBy={titleId}
          onDismiss={close}
          initialFocusRef={isTouch ? closeButton : undefined}
          backdropClassName="zc-category-backdrop"
          panelClassName="zc-asset-picker-panel"
          panelStyle={{ position: 'fixed', ...placement }}
          header={
            <>
              <span id={titleId} className="zc-category-accessible-title">选择{label}</span>
              <div className="zc-asset-picker-search" onKeyDown={handleKeyDown}>
                <input
                  type="search"
                  className="zc-input"
                  value={search}
                  onChange={(event) => { setSearch(event.target.value); setHighlightedIndex(0); }}
                  placeholder="搜索代码或名称（如 CNY、港币、BTC）"
                  aria-label={`搜索${label}`}
                />
                <button
                  ref={closeButton}
                  type="button"
                  className="zc-category-close"
                  aria-label={`关闭${label}选择`}
                  onClick={close}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            </>
          }
          footer={<div className="zc-category-picker-foot">↑↓ 选择 · Enter 确认</div>}
        >
          <div onKeyDown={handleKeyDown} style={{ display: 'contents' }}>
            {listContent}
          </div>
        </DialogShell>
      ))}
    </div>
  );
}
