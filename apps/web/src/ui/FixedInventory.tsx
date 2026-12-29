import { useState } from 'react';
import { D, defaultFixedFilters, fixedDefaultActiveOnly, fixedLocationPath, newId, type FixedInventoryFilters, type FixedWorkspacePreferences } from '@zichan/core';
import { organizeFixedAssets, restoreFixedAssetArchive, updateFixedWorkspace } from '@zichan/db';
import type { Snapshot } from '../db/snapshot.js';
import { useStore } from '../db/store.js';
import { loadFixedInventoryFilters, saveFixedInventoryFilters } from '../fixed-inventory-preferences.js';
import { filterFixedInventory, fixedInventoryCsv, fixedInventoryTable, summarizeFixedInventory } from '../selectors/fixed-inventory.js';
import type { FixedCardVM } from '../selectors/fixed.js';
import { downloadReportPdf } from '../report-pdf.js';
import { money, netMoney } from '../format.js';
import { compareDisplayValues, toggleTableSort, type TableSortState } from '../table-sort.js';
import { Card, CardAlert, CardEmpty, CardMetric } from './Card.js';
import { CategoryPicker, EntityFormModal, type EntityFormSpec } from './EntityFormModal.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { categoryIconValue } from './EntityIcon.js';
import { FixedInventoryCard } from './FixedInventoryCard.js';
import { useCompactView } from './useCompactView.js';

export function FixedInventory({ items, snap, preferences, onOpen, onNew, onFromExpense, onLocations, onUsage, initialAttention = false }: {
  items: FixedCardVM[]; snap: Snapshot; preferences: FixedWorkspacePreferences;
  onOpen: (item: FixedCardVM) => void; onNew: () => void; onFromExpense: () => void; onLocations: () => void;
  onUsage: (item: FixedCardVM) => void; initialAttention?: boolean;
}) {
  const { store, bump } = useStore();
  const compact = useCompactView();
  const [showFilters, setShowFilters] = useState(false);
  const ledgerId = snap.setting?.id ?? 'unbound';
  const defaultActiveOnly = fixedDefaultActiveOnly(preferences);
  const [filters, setFilters] = useState<FixedInventoryFilters>(() => loadFixedInventoryFilters(ledgerId, initialAttention, defaultActiveOnly));
  const [selection, setSelection] = useState<string[]>([]);
  const [batch, setBatch] = useState<'location' | 'category' | 'archive' | null>(null);
  const [savingView, setSavingView] = useState(false);
  const [removeView, setRemoveView] = useState<string | null>(null);
  const [legacyRestore, setLegacyRestore] = useState<FixedCardVM | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [showParts, setShowParts] = useState(false);
  const [tableSort, setTableSort] = useState<TableSortState | null>(null);
  const [error, setError] = useState('');
  const update = (patch: Partial<FixedInventoryFilters>) => {
    const next = { ...filters, ...patch }; setFilters(next); setSelection([]);
    if (patch.sort !== undefined) setTableSort(null);
    saveFixedInventoryFilters(ledgerId, next, patch.display !== undefined);
  };
  const filteredRows = filterFixedInventory(items, filters, preferences, showArchived);
  const rows = !tableSort ? filteredRows : filteredRows
    .map((item, index) => ({ item, index }))
    .sort((left, right) => {
      const cellOf = (item: FixedCardVM, col: number): { text: string; num?: string } => {
        if (col === 0) return { text: item.name };
        if (col === 1) return { text: item.net, num: item.net };
        if (col === 2) return { text: item.referenceValue ?? '', num: item.referenceValue };
        if (col === 3) {
          const primary = item.metrics.find((metric) => metric.raw.isPrimary) ?? item.metrics[0];
          const val = primary && D(primary.total).gt(0) ? primary.perUnit : item.perDay;
          return { text: val ?? '', num: val };
        }
        return { text: item.status };
      };
      const a = cellOf(left.item, tableSort.column);
      const b = cellOf(right.item, tableSort.column);
      const cmp = compareDisplayValues(a.text, b.text, tableSort.direction, a.num, b.num);
      return cmp !== 0 ? cmp : left.index - right.index;
    })
    .map((entry) => entry.item);
  const defaultStatus: FixedInventoryFilters['status'] = defaultActiveOnly && !showArchived ? 'active' : 'all';
  const resetFilters = (archived = showArchived): FixedInventoryFilters => ({
    ...defaultFixedFilters(defaultActiveOnly && !archived),
    display: filters.display,
    sort: filters.sort,
  });
  const hasFilters = !!filters.query || filters.categoryId !== 'all' || filters.year !== 'all' || filters.locationId !== 'all' || filters.status !== defaultStatus || filters.attentionOnly;
  const selected = rows.filter((item) => selection.includes(item.id));
  const roots = items.filter((item) => !item.raw.archivedAt && !(item.isComponent && item.installedHostId));
  const summary = summarizeFixedInventory(rows);
  const rootAttentionCount = roots.filter((item) => item.reminders.length > 0 || item.consumables.some((row) => row.needsAttention)).length;
  const statusFilterValue = filters.attentionOnly ? 'attention' : filters.status;
  const statusNote = [
    summary.activeCount > 0 ? `使用中 ${summary.activeCount}` : '',
    summary.storedCount > 0 ? `闲置 ${summary.storedCount}` : '',
    summary.disposedCount > 0 ? `已处置 ${summary.disposedCount}` : '',
  ].filter(Boolean).join(' · ') || '暂无物品';
  const netNote = summary.mixedCurrency
    ? '多币种请分别筛选'
    : summary.totalRecovered && D(summary.totalRecovered).gt(0)
      ? <span className="zc-fixed-card-cost-breakdown"><span>投入 {money(summary.totalInvested!, summary.currencySymbol)}</span><span>回收 {money(summary.totalRecovered, summary.currencySymbol)}</span></span>
      : summary.totalInvested !== undefined
        ? `累计投入 ${money(summary.totalInvested, summary.currencySymbol)}`
        : undefined;
  const selectedAssets = selected.map((item) => ({ id: item.id, version: item.raw.version }));
  const years = [...new Set((showArchived ? items.filter((item) => item.raw.archivedAt) : roots).map((item) => item.raw.purchaseDate.slice(0, 4)))].sort().reverse();
  const categories = snap.fixedAssetCategories.filter((category) => category.isActive && category.parentId);
  const categoryOptions = categories.map((category) => {
    const parent = snap.fixedAssetCategories.find((row) => row.id === category.parentId);
    return {
      value: category.id,
      label: category.name,
      name: category.name,
      parentId: category.parentId,
      parentName: parent?.name,
      icon: category.icon,
      color: category.color ?? parent?.color,
      parentIcon: parent?.icon,
      parentColor: parent?.color,
      hidden: category.isHidden,
    };
  });
  const choose = (id: string) => setSelection((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  const run = async (action: () => Promise<void>) => { setError(''); try { await action(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); } };
  const restore = (item: FixedCardVM) => {
    if (item.raw.status === 'retired' && !snap.fixedEvents.some((row) => row.fixedAssetId === item.id && ['sale', 'scrap', 'retire', 'gift'].includes(row.type))) { setLegacyRestore(item); return; }
    void run(async () => { await restoreFixedAssetArchive(store, item.id, item.raw.version); bump(); });
  };
  const exportRows = selected.length ? selected : rows;
  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([fixedInventoryCsv(exportRows)], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `物品清单-${snap.setting?.asOfDate ?? '全部'}.csv`; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const purchaseDateLabel = (item: FixedCardVM) => item.raw.purchaseDatePrecision === 'year'
    ? `${item.raw.purchaseDate.slice(0, 4)} 年购置`
    : `${item.raw.purchaseDate.slice(0, 4)} 年 ${Number(item.raw.purchaseDate.slice(5, 7))} 月购置`;
  const purchase = (item: FixedCardVM) => item.locationPath && item.locationPath !== '未设置位置'
    ? `${purchaseDateLabel(item)} · ${item.locationPath}`
    : purchaseDateLabel(item);
  const unitCost = (item: FixedCardVM) => {
    const primary = item.metrics.find((metric) => metric.raw.isPrimary) ?? item.metrics[0];
    return primary ? D(primary.total).gt(0) ? <><span style={D(primary.perUnit).lt(0) ? { color: 'var(--positive)' } : undefined}>{netMoney(primary.perUnit, item.currencySymbol)} / {primary.unitLabel}</span><small>累计 {primary.total} {primary.unitLabel}</small></> : <>尚未记录用量<small>添加用量后计算单位成本</small></>
      : item.perDay === undefined ? <>待补准确日期<small>只记年份，暂不计算日均</small></> : <><span style={D(item.perDay).lt(0) ? { color: 'var(--positive)' } : undefined}>{netMoney(item.perDay, item.currencySymbol)} / 天</span><small>持有 {item.days} 天</small></>;
  };
  const actions = (item: FixedCardVM) => item.raw.archivedAt ? <button type="button" className="zc-btn" onClick={() => restore(item)}>恢复档案</button> : <button type="button" className="zc-btn zc-btn--sm" onClick={() => item.metrics.length && ['active', 'stored'].includes(item.raw.status) ? onUsage(item) : onOpen(item)}>{item.metrics.length && ['active', 'stored'].includes(item.raw.status) ? '记录使用' : item.sold ? '查看结算' : '查看详情'}</button>;
  const batchSpec: EntityFormSpec<{ value: string }> = {
    title: batch === 'location' ? '批量移动物品' : '批量修改分类',
    fields: [{ key: 'value', label: batch === 'location' ? '目标位置' : '物品分类', type: batch === 'location' ? 'select' : 'category', allowEmpty: batch === 'location',
      options: batch === 'location' ? preferences.locations.filter((row) => !row.archived).map((row) => ({ value: row.id, label: fixedLocationPath(preferences.locations, row.id) }))
        : categoryOptions, required: batch === 'category' }],
    toValues: (value) => value, fromValues: (value) => ({ value: value.value ?? '' }),
  };
  const totalNetGain = !summary.mixedCurrency && summary.totalNet !== undefined && D(summary.totalNet).lt(0);
  const perItemDayGain = !summary.mixedCurrency && summary.perItemDay !== undefined && D(summary.perItemDay).lt(0);
  const overallPerDayGain = !summary.mixedCurrency && summary.overallPerDay !== undefined && D(summary.overallPerDay).lt(0);
  return <div className="zc-fixed-inventory">
    <div className="zc-fixed-toolbar zc-fixed-toolbar--head"><div><h2>物品清单</h2>{!compact && <p className="zc-caption">购入、使用、维护与处置，共用一份物品档案。</p>}</div><div className="zc-fixed-actions"><button type="button" className={compact ? 'zc-btn zc-btn--sm' : 'zc-btn'} onClick={onLocations}>管理位置</button><button type="button" className={compact ? 'zc-btn zc-btn--sm' : 'zc-btn'} onClick={onFromExpense}>从支出登记</button><button type="button" className={compact ? 'zc-btn zc-btn--primary zc-btn--sm' : 'zc-btn zc-btn--primary'} onClick={onNew}>+ 新增物品</button></div></div>
    {!showArchived && <div className="zc-card-band zc-fixed-summary">
      <CardMetric label="整件物品" value={`${summary.count} 件`} note={statusNote} />
      <CardMetric label={totalNetGain ? '实际净收益' : '实际净耗'} value={summary.mixedCurrency ? '多币种' : summary.totalNet !== undefined ? `${totalNetGain ? '+' : ''}${money(summary.totalNet, summary.currencySymbol)}` : '—'} tone={totalNetGain ? 'positive' : 'default'} note={netNote} />
      <CardMetric label={perItemDayGain ? '平均持有收益' : '平均持有成本'} value={summary.mixedCurrency ? '多币种' : summary.perItemDay !== undefined ? `${perItemDayGain ? '+' : ''}${money(summary.perItemDay, summary.currencySymbol)} / 件·天` : '—'} tone={perItemDayGain ? 'positive' : 'default'} note={summary.totalItemDays > 0 ? `${summary.datedCount} 件合计持有 ${summary.totalItemDays} 天` : '补齐准确日期后计算'} />
      <CardMetric label={overallPerDayGain ? '总体日均收益' : '总体日均成本'} value={summary.mixedCurrency ? '多币种' : summary.overallPerDay !== undefined ? `${overallPerDayGain ? '+' : ''}${money(summary.overallPerDay, summary.currencySymbol)} / 天` : '—'} tone={overallPerDayGain ? 'positive' : 'default'} note={summary.spanDays > 0 ? `统计跨度 ${summary.spanDays} 天` : '补齐准确日期后计算'} />
    </div>}
    {!showArchived && rootAttentionCount > 0 && (
      <div className="zc-fixed-attention-bar" role="status">
        <span>有 {rootAttentionCount} 件物品待处理（保修、保养或耗材提醒）</span>
        <button type="button" className="zc-btn zc-btn--sm" onClick={() => update({ attentionOnly: !filters.attentionOnly, status: 'all' })}>
          {filters.attentionOnly ? '查看全部物品' : '只看待处理'}
        </button>
      </div>
    )}
    <div className="zc-fixed-query"><label>{!compact && '查找物品'}<input className="zc-input" aria-label="搜索物品" placeholder="搜索物品名称、品牌、型号或位置" value={filters.query} onChange={(event) => update({ query: event.target.value })} /></label>
      <details className="zc-fixed-filter-details" open={!compact || showFilters} onToggle={(event) => { if (compact) setShowFilters(event.currentTarget.open); }}>
        <summary>筛选：状态、分类、年份与位置{filters.status !== 'all' ? ` · ${{ active: '使用中', stored: '闲置', terminal: '已处置' }[filters.status]}` : ''}{filters.year !== 'all' ? ` · ${filters.year} 年` : ''}{filters.locationId !== 'all' ? ` · ${filters.locationId === 'unset' ? '未设置位置' : fixedLocationPath(preferences.locations, filters.locationId)}` : ''}{filters.attentionOnly ? ' · 待处理' : ''}</summary>
        <div className="zc-fixed-filter-fields">
      <label>物品状态<select className="zc-select" aria-label="物品状态筛选" value={statusFilterValue} onChange={(event) => {
        const next = event.target.value;
        if (next === 'attention') update({ status: 'all', attentionOnly: true });
        else update({ status: next as FixedInventoryFilters['status'], attentionOnly: false });
      }}><option value="all">全部状态</option><option value="active">使用中</option><option value="stored">闲置</option><option value="terminal">已处置</option><option value="attention">待处理</option></select></label>
      <label>物品分类<CategoryPicker fieldId="fixed-filter-category" name="fixedCategory" ariaLabel="物品分类" value={filters.categoryId === 'all' ? '' : filters.categoryId} allowEmpty allowParentSelection emptyLabel="全部分类" placeholder="全部分类" defaultShowHidden={snap.setting?.categoryPickerDefaultScope === 'all'}
        options={categoryOptions} onChange={(value) => update({ categoryId: value || 'all' })} /></label>
      <label>购置年份<select className="zc-select" aria-label="购置年份" value={filters.year} onChange={(event) => update({ year: event.target.value })}><option value="all">全部年份</option>{years.map((year) => <option key={year} value={year}>{year} 年</option>)}</select></label>
      <label>存放位置<select className="zc-select" aria-label="存放位置" value={filters.locationId} onChange={(event) => update({ locationId: event.target.value })}><option value="all">全部位置（含下级）</option>{preferences.locations.filter((row) => !row.archived).map((row) => <option key={row.id} value={row.id}>{fixedLocationPath(preferences.locations, row.id)}</option>)}<option value="unset">未设置位置</option></select></label>
      </div>{compact && hasFilters && <div className="zc-fixed-actions"><button type="button" className="zc-btn" onClick={() => update(resetFilters())}>清除筛选</button></div>}</details>
    </div>
    <details className="zc-fixed-view-options"><summary>{compact ? `视图、排序与批量（${rows.length} 件）` : '视图、排序与导出'}</summary><div className="zc-fixed-actions">
      {compact && <div role="group" aria-label="物品展示方式" className="zc-fixed-actions">{(['cards', 'list'] as const).map((display) => <button type="button" className="zc-btn" key={display} aria-pressed={filters.display === display} onClick={() => update({ display })}>{display === 'list' ? '清单' : '卡片'}</button>)}</div>}
      <label>排序<select className="zc-select" value={filters.sort} onChange={(event) => update({ sort: event.target.value as FixedInventoryFilters['sort'] })}><option value="newest">购入时间：新到旧</option><option value="oldest">购入时间：旧到新</option><option value="net_desc">净投入：按币种从高到低</option><option value="name">名称</option></select></label>
      <label className="zc-fixed-check"><input type="checkbox" disabled={filters.display !== 'list'} checked={showParts} onChange={(event) => setShowParts(event.target.checked)} />清单中展开已归属配件</label>
      {compact && <label className="zc-fixed-check"><input type="checkbox" checked={showArchived} onChange={(event) => { setShowArchived(event.target.checked); update(resetFilters(event.target.checked)); }} />查看已归档</label>}
      {compact && !!rows.length && !showArchived && <label className="zc-fixed-check"><input type="checkbox" aria-label="全选当前物品" checked={selected.length === rows.length} onChange={(event) => setSelection(event.target.checked ? rows.map((item) => item.id) : [])} />全选当前结果</label>}
      <button type="button" className="zc-btn" onClick={() => setSavingView(true)}>保存当前视图</button><button type="button" className="zc-btn" disabled={!exportRows.length} onClick={() => void run(async () => exportCsv())}>导出 CSV</button><button type="button" className="zc-btn" disabled={!exportRows.length} onClick={() => void run(async () => downloadReportPdf('物品清单.pdf', { title: '物品清单', range: `当前${selected.length ? '选中' : '筛选'} ${exportRows.length} 件 · 原币金额，未合并汇总`, table: fixedInventoryTable(exportRows) }))}>导出 PDF</button>
    </div></details>
    {!!preferences.views.length && <div className="zc-fixed-actions" aria-label="常用物品视图">{preferences.views.map((view) => <span key={view.id} className="zc-fixed-saved-view"><button type="button" className="zc-btn" onClick={() => update(view.filters)}>{view.name}</button><button type="button" className="zc-btn" aria-label={`删除视图 ${view.name}`} onClick={() => setRemoveView(view.id)}>删除</button></span>)}</div>}
    {error && <CardAlert tone="danger">{error}</CardAlert>}
    {!compact && (
      <div className="zc-fixed-toolbar"><div className="zc-fixed-actions"><div role="group" aria-label="物品展示方式" className="zc-fixed-actions">{(['cards', 'list'] as const).map((display) => <button type="button" className="zc-btn" key={display} aria-pressed={filters.display === display} onClick={() => update({ display })}>{display === 'list' ? '清单' : '卡片'}</button>)}</div><span className="zc-caption" role="status">找到 {rows.length} 件{showArchived ? '已归档' : '独立'}物品{selected.length ? ` · 已选 ${selected.length} 件` : ''}</span>{hasFilters && <button type="button" className="zc-btn zc-btn--sm" onClick={() => update(resetFilters())}>清除筛选</button>}</div><div className="zc-fixed-actions"><label className="zc-fixed-check"><input type="checkbox" checked={showArchived} onChange={(event) => { setShowArchived(event.target.checked); update(resetFilters(event.target.checked)); }} />查看已归档</label>{!!rows.length && !showArchived && <label className="zc-fixed-check"><input type="checkbox" aria-label="全选当前物品" checked={selected.length === rows.length} onChange={(event) => setSelection(event.target.checked ? rows.map((item) => item.id) : [])} />全选当前结果</label>}</div></div>
    )}
    {!!selected.length && !showArchived && <div className="zc-fixed-actions"><button type="button" className="zc-btn" onClick={() => setBatch('location')}>批量移动位置</button><button type="button" className="zc-btn" onClick={() => setBatch('category')}>批量修改分类</button><button type="button" className="zc-btn" onClick={() => setBatch('archive')}>归档所选档案</button><button type="button" className="zc-btn" onClick={() => setSelection([])}>取消选择</button></div>}
    {!rows.length ? <Card><CardEmpty>没有符合条件的物品，可调整筛选或新增一件。</CardEmpty></Card> : filters.display === 'cards' ? <div className="zc-fixed-photo-grid">{rows.map((item) => {
      const category = snap.fixedAssetCategories.find((row) => row.id === item.raw.categoryId);
      const icon = category ? categoryIconValue(category.id, snap.fixedAssetCategories) : 'lucide:package';
      return <FixedInventoryCard key={item.id} item={item} icon={icon} selected={selection.includes(item.id)} onChoose={() => choose(item.id)} onOpen={() => onOpen(item)} onUsage={() => onUsage(item)} onRestore={() => restore(item)} />;
    })}</div>
      : <Card variant="flush"><table className="zc-fixed-inventory-table"><thead><tr><th scope="col" className="is-select"><span className="zc-sr-only">选择</span></th>{(['物品', '累计净投入', '参考现值', '使用成本', '状态与提醒'] as const).map((label, colIndex) => {
        const active = tableSort?.column === colIndex;
        const dir = active ? tableSort.direction : undefined;
        return <th scope="col" key={label} aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none'}><button type="button" className={`zc-sort-header${active ? ' is-active' : ''}`} onClick={() => setTableSort((current) => toggleTableSort(current, colIndex))}><span>{label}</span><span className="zc-sort-indicator" aria-hidden="true">{dir === 'asc' ? '↑' : dir === 'desc' ? '↓' : '↕'}</span></button></th>;
      })}<th scope="col" className="is-actions">操作</th></tr></thead><tbody>{rows.map((item) => <FixedInventoryRows key={item.id} item={item} parts={showParts ? items.filter((part) => part.installedHostId === item.id) : []} selected={selection.includes(item.id)} onChoose={() => choose(item.id)} onOpen={onOpen} action={actions(item)} unitCost={unitCost(item)} purchase={purchase(item)} />)}</tbody></table></Card>}
    <p className="zc-caption">配件费用随整机归属，不重复汇总。参考现值不抵扣净投入；按天表示持有日均，次数、里程和时长依据实际记录。</p>
    {legacyRestore && <EntityFormModal spec={{ title: '恢复旧物品档案', summary: () => '旧版本归档曾把状态改为已清退，但这份档案没有处置事件。请确认归档前的使用状态；历史费用保持不变。', fields: [{ key: 'status', label: '恢复后的状态', type: 'select', required: true, allowEmpty: true, placeholder: '请确认原来的状态', options: [{ value: 'active', label: '使用中' }, { value: 'stored', label: '闲置' }, { value: 'retired', label: '保留已清退' }] }], toValues: (v: { status: 'active' | 'stored' | 'retired' }) => v, fromValues: (v) => ({ status: v.status as 'active' | 'stored' | 'retired' }) }} onClose={() => setLegacyRestore(null)} onSave={async (v) => { await restoreFixedAssetArchive(store, legacyRestore.id, legacyRestore.raw.version, v.status); bump(); }} />}
    {(batch === 'location' || batch === 'category') && <EntityFormModal spec={batchSpec} onClose={() => setBatch(null)} onSave={async (value) => { await organizeFixedAssets(store, selectedAssets, batch === 'location' ? { locationId: value.value } : { categoryId: value.value }); setSelection([]); bump(); }} />}
    {batch === 'archive' && <ConfirmDialog title="归档所选档案" confirmLabel="归档档案" onCancel={() => setBatch(null)} onConfirm={async () => { await organizeFixedAssets(store, selectedAssets, { archive: true }); setBatch(null); setSelection([]); bump(); }}><p>将隐藏 {selected.length} 件物品档案，保留使用状态、历史成本及关联资金流水。报废、售出等请先记录处置事件；归档不代表已处置。</p></ConfirmDialog>}
    {savingView && <EntityFormModal spec={{ title: '保存物品视图', fields: [{ key: 'name', label: '视图名称', type: 'text', required: true }], toValues: (value: { name: string }) => value, fromValues: (value) => ({ name: value.name?.trim() ?? '' }) }} onClose={() => setSavingView(false)} onSave={async (value) => { await updateFixedWorkspace(store, (current) => ({ ...current, views: [...current.views, { id: newId(), name: value.name, filters }] })); bump(); }} />}
    {removeView && <ConfirmDialog title="删除常用物品视图" confirmLabel="删除视图" onCancel={() => setRemoveView(null)} onConfirm={async () => { await updateFixedWorkspace(store, (current) => ({ ...current, views: current.views.filter((view) => view.id !== removeView) })); setRemoveView(null); bump(); }}><p>仅删除保存的筛选条件，物品记录保留。</p></ConfirmDialog>}
  </div>;
}

function FixedInventoryRows({ item, parts, selected, onChoose, onOpen, action, unitCost, purchase }: {
  item: FixedCardVM; parts: FixedCardVM[]; selected: boolean; onChoose: () => void; onOpen: (item: FixedCardVM) => void;
  action: React.ReactNode; unitCost: React.ReactNode; purchase: string;
}) {
  return <><tr className="zc-fixed-inventory-row" data-fixed-item={item.id}><td><label className="zc-check-target"><input type="checkbox" disabled={!!item.raw.archivedAt} aria-label={`选择 ${item.name}`} checked={selected} onChange={onChoose} /></label></td><td><button type="button" className="zc-workspace-link" onClick={() => onOpen(item)}>{item.name}</button><small>{item.categoryParent} / {item.category}</small><small>{purchase}</small>{item.isComponent && !item.installedHostId && <small>{item.costOwner ? `未安装配件 · 原属 ${item.costOwner}（费用已计入整机）` : '未安装配件 · 独立计费'}</small>}</td>
    <td data-label="累计净投入"><span style={D(item.net).lt(0) ? { color: 'var(--positive)' } : undefined}>{netMoney(item.net, item.currencySymbol)}</span>{D(item.recovered).gt(0) && <span className="zc-fixed-card-cost-breakdown"><small>投入 {money(item.invested, item.currencySymbol)}</small><small>回收 {money(item.recovered, item.currencySymbol)}</small></span>}{item.installedComponents.length > 0 && <small>含 {item.installedComponents.length} 件配件</small>}</td><td data-label="参考现值">{item.referenceValue !== undefined ? money(item.referenceValue, item.currencySymbol) : '未记录'}</td><td data-label="使用成本">{unitCost}</td><td data-label="状态与提醒">{item.status}{item.reminders.map((reminder) => <small className="zc-fixed-warning" key={reminder.id}>{reminder.label} · {reminder.days < 0 ? `逾期 ${-reminder.days} 天` : `剩 ${reminder.days} 天`}</small>)}{item.consumables.some((row) => row.needsAttention) && <small className="zc-fixed-warning">有耗材待处理</small>}</td><td>{action}</td></tr>
    {parts.map((part) => <tr className="zc-fixed-part-row" key={part.id}><td /><td><button type="button" className="zc-workspace-link" onClick={() => onOpen(part)}>配件：{part.name}</button></td><td colSpan={5}>费用已计入 {item.name}，不另行汇总。{part.installedIn ? ` 当前安装于 ${part.installedIn}` : ' 当前未安装'}</td></tr>)}</>;
}
