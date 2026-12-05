import { useId, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { isLegacyExternalAccount, newId } from '@zichan/core';
import type { Snapshot } from '../../db/snapshot.js';
import { CategoryPicker } from '../../ui/EntityFormModal.js';
import { ExistingPayeePicker } from '../../ui/PayeePicker.js';
import { DateTimeInput } from '../../ui/DateTimeInput.js';
import { dateRangeValue } from '../../ui/DateRangeBar.js';
import { categoryOptions } from '../../transactionMeta.js';
import {
  historicalCategoryValueOptions,
  type AdvancedQueryCondition,
  type AdvancedQueryField,
  type AdvancedQueryOperator,
  type AdvancedTransactionQuery,
  type TransactionFilters,
} from '../../selectors/transactions.js';
import { BASIC_TYPE_OPTIONS, buttonCls, selectStyle, STATUS_OPTIONS, tagLabel, TYPE_OPTIONS } from './shared.js';

const ADVANCED_FIELD_OPTIONS: { value: AdvancedQueryField; label: string; accountsOnly?: boolean }[] = [
  { value: 'time', label: '时间' },
  { value: 'type', label: '类型' },
  { value: 'category', label: '二级分类' },
  { value: 'parentCategory', label: '一级分类' },
  { value: 'amount', label: '金额' },
  { value: 'assetId', label: '币种' },
  { value: 'accountId', label: '账户', accountsOnly: true },
  { value: 'payeeId', label: '交易对象' },
  { value: 'merchant', label: '交易对象文本' },
  { value: 'description', label: '描述' },
  { value: 'note', label: '备注' },
  { value: 'tagId', label: '标签' },
  { value: 'locationId', label: '地点' },
  { value: 'status', label: '状态', accountsOnly: true },
  { value: 'hasAttachment', label: '附件' },
];

const ADVANCED_OPERATOR_OPTIONS: { value: AdvancedQueryOperator; label: string }[] = [
  { value: 'eq', label: '等于' },
  { value: 'neq', label: '不等于' },
  { value: 'contains', label: '包含' },
  { value: 'not_contains', label: '不包含' },
  { value: 'gte', label: '大于等于' },
  { value: 'lte', label: '小于等于' },
  { value: 'between', label: '区间' },
  { value: 'in', label: '属于' },
  { value: 'empty', label: '为空' },
  { value: 'not_empty', label: '有值' },
];

export function AdvancedQueryBuilder(props: { snap: Snapshot; filters: TransactionFilters; setFilters: Dispatch<SetStateAction<TransactionFilters>>; usesAccounts: boolean }) {
  const { snap, filters, setFilters, usesAccounts } = props;
  const [open, setOpen] = useState(() => !!filters.advanced?.groups.length);
  const query: AdvancedTransactionQuery = filters.advanced ?? { op: 'or', groups: [] };
  const conditionCount = query.groups.reduce((acc, g) => acc + g.conditions.length, 0);
  const fieldOptions = ADVANCED_FIELD_OPTIONS.filter((f) => usesAccounts || !f.accountsOnly);
  const queryPreview = describeAdvancedQuery(query, snap, fieldOptions);

  const setQuery = (next: AdvancedTransactionQuery | undefined) => setFilters((f) => ({ ...f, advanced: next }));
  const applyPreset = (preset: 'reimburse' | 'large_expense' | 'with_attachment' | 'food') => {
    const tag = snap.transactionTags.find((t) => !t.isDeleted && t.name.includes('报销'));
    const condition = (field: AdvancedQueryField, op: AdvancedQueryOperator, value = ''): AdvancedQueryCondition => ({ id: newId(), field, op, value });
    const groups: AdvancedTransactionQuery['groups'] = [];
    if (preset === 'reimburse' && tag) groups.push({ id: newId(), op: 'and', conditions: [condition('tagId', 'eq', tag.id)] });
    if (preset === 'large_expense') groups.push({ id: newId(), op: 'and', conditions: [condition('type', 'eq', 'expense'), condition('amount', 'gte', '100')] });
    if (preset === 'with_attachment') groups.push({ id: newId(), op: 'and', conditions: [condition('hasAttachment', 'eq', 'true')] });
    if (preset === 'food') groups.push({ id: newId(), op: 'and', conditions: [condition('category', 'eq', 'food')] });
    if (!groups.length) return;
    setOpen(true);
    const dates = preset === 'food' ? dateRangeValue('this_month') : undefined;
    setFilters((f) => ({ ...f, ...(dates ? { range: dates.preset, dateFrom: dates.from, dateTo: dates.to } : {}), advanced: { op: 'or', groups } }));
  };
  const addGroup = () => setQuery({
    op: 'or',
    groups: [...query.groups, { id: newId(), op: 'and', conditions: [{ id: newId(), field: 'amount', op: 'gte', value: '' }] }],
  });
  const addCondition = (groupId: string) => setQuery({
    op: 'or',
    groups: query.groups.map((g) => g.id === groupId
      ? { ...g, conditions: [...g.conditions, { id: newId(), field: 'merchant', op: 'contains', value: '' }] }
      : g),
  });
  const updateCondition = (groupId: string, conditionId: string, patch: Partial<AdvancedQueryCondition>) => setQuery({
    op: 'or',
    groups: query.groups.map((g) => g.id === groupId
      ? { ...g, conditions: g.conditions.map((c) => c.id === conditionId ? { ...c, ...patch } : c) }
      : g),
  });
  const removeCondition = (groupId: string, conditionId: string) => setQuery({
    op: 'or',
    groups: query.groups
      .map((g) => g.id === groupId ? { ...g, conditions: g.conditions.filter((c) => c.id !== conditionId) } : g)
      .filter((g) => g.conditions.length > 0),
  });

  return (
    <div className={`zc-tx-adv${open ? ' is-open' : ''}`}>
      <div className="zc-tx-adv-head">
        <button onClick={() => setOpen((v) => !v)} className={buttonCls}>高级查询{conditionCount ? ` · ${conditionCount}` : ''}</button>
        {conditionCount > 0 && <button onClick={() => setQuery(undefined)} className={buttonCls}>清空高级条件</button>}
      </div>
      {open && (
        <div className="zc-tx-adv-body">
          <div className="zc-tx-adv-presets">
            <button onClick={() => applyPreset('reimburse')} className={buttonCls}>待报销</button>
            <button onClick={() => applyPreset('large_expense')} className={buttonCls}>大额支出</button>
            <button onClick={() => applyPreset('with_attachment')} className={buttonCls}>含附件</button>
            <button onClick={() => applyPreset('food')} className={buttonCls}>本月餐饮</button>
          </div>
          {queryPreview && (
            <div className="zc-tx-adv-preview">
              当前查询：{queryPreview}
            </div>
          )}
          {query.groups.map((group, groupIndex) => (
            <div key={group.id} className="zc-tx-adv-group">
              <div className="zc-tx-adv-group-head">
                <span>{groupIndex === 0 ? '满足以下全部条件' : '或者满足以下全部条件'}</span>
                <button onClick={() => addCondition(group.id)} className={buttonCls}>+ 条件</button>
              </div>
              <div className="zc-tx-adv-conds">
                {group.conditions.map((condition) => (
                  <AdvancedConditionRow
                    key={condition.id}
                    snap={snap}
                    usesAccounts={usesAccounts}
                    condition={condition}
                    fieldOptions={fieldOptions}
                    onChange={(patch) => updateCondition(group.id, condition.id, patch)}
                    onRemove={() => removeCondition(group.id, condition.id)}
                  />
                ))}
              </div>
            </div>
          ))}
          <button onClick={addGroup} className={`${buttonCls} zc-tx-adv-add-group`}>+ 条件组 OR</button>
        </div>
      )}
    </div>
  );
}

function describeAdvancedQuery(query: AdvancedTransactionQuery, snap: Snapshot, fieldOptions: { value: AdvancedQueryField; label: string }[]): string {
  if (!query.groups.length) return '';
  const fieldLabel = (field: AdvancedQueryField) => fieldOptions.find((f) => f.value === field)?.label ?? field;
  const opLabel = (op: AdvancedQueryOperator) => ADVANCED_OPERATOR_OPTIONS.find((o) => o.value === op)?.label ?? op;
  const valueLabel = (condition: AdvancedQueryCondition, value?: string) => {
    if (!value) return '';
    const option = valueOptionsForField(snap, condition.field)?.find((o) => o.value === value);
    return option?.label ?? value;
  };
  const conditionText = (condition: AdvancedQueryCondition) => {
    if (condition.op === 'empty' || condition.op === 'not_empty') return `${fieldLabel(condition.field)}${opLabel(condition.op)}`;
    if (condition.op === 'between') return `${fieldLabel(condition.field)}在 ${valueLabel(condition, condition.value)} 到 ${valueLabel(condition, condition.value2)} 之间`;
    return `${fieldLabel(condition.field)}${opLabel(condition.op)}${valueLabel(condition, condition.value) || '未填写'}`;
  };
  return query.groups
    .map((group) => group.conditions.map(conditionText).join(' 且 '))
    .filter(Boolean)
    .join(' 或 ');
}

function AdvancedConditionRow(props: {
  snap: Snapshot;
  usesAccounts: boolean;
  condition: AdvancedQueryCondition;
  fieldOptions: { value: AdvancedQueryField; label: string }[];
  onChange: (patch: Partial<AdvancedQueryCondition>) => void;
  onRemove: () => void;
}) {
  const { snap, condition, fieldOptions, onChange, onRemove } = props;
  const options = valueOptionsForField(snap, condition.field);
  const noValue = condition.op === 'empty' || condition.op === 'not_empty';
  return (
    <div className="zc-advanced-condition-row" style={{ display: 'grid', gridTemplateColumns: '150px 130px minmax(160px, 1fr) minmax(120px, 1fr) 42px', gap: 8, alignItems: 'center' }}>
      <select aria-label="高级查询字段" style={selectStyle} value={condition.field} onChange={(e) => onChange({ field: e.target.value as AdvancedQueryField, value: '', value2: '' })}>
        {fieldOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <select aria-label="高级查询条件" style={selectStyle} value={condition.op} onChange={(e) => onChange({ op: e.target.value as AdvancedQueryOperator })}>
        {ADVANCED_OPERATOR_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {noValue ? <span style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-tertiary)' }}>无需输入值</span> : (
        <ConditionValueInput snap={snap} field={condition.field} value={condition.value ?? ''} options={options} onChange={(value) => onChange({ value })} />
      )}
      {condition.op === 'between'
        ? <ConditionValueInput snap={snap} field={condition.field} value={condition.value2 ?? ''} options={options} onChange={(value2) => onChange({ value2 })} />
        : <span />}
      <button type="button" aria-label="删除筛选条件" onClick={onRemove} title="删除条件" className={buttonCls} style={{ padding: '8px 10px' }}>×</button>
    </div>
  );
}

function ConditionValueInput(props: { snap: Snapshot; field: AdvancedQueryField; value: string; options: { value: string; label: string }[] | null; onChange: (value: string) => void }) {
  const { snap, field, value, options, onChange } = props;
  // 二级分类单独走分类控件：它有上百项且含隐藏分类，原生下拉既翻不动也够不到。
  if (field === 'category') return <CategoryConditionValue snap={snap} value={value} onChange={onChange} />;
  if (field === 'payeeId') return <ExistingPayeePicker label="高级查询值" payees={snap.payees} value={value} onChange={onChange} />;
  if (options) {
    return (
      <select aria-label="高级查询值" style={selectStyle} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">请选择</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    );
  }
  if (field === 'date' || field === 'time') return <DateTimeInput aria-label="高级查询值" className="zc-input" type={field} value={value} onChange={onChange} />;
  const type = field === 'amount' ? 'number' : 'text';
  return <input aria-label="高级查询值" className="zc-input" type={type} value={value} onChange={(e) => onChange(e.target.value)} placeholder="条件值" />;
}

/**
 * 分类取值选项：账本内真实存在、未停用的二级分类，含被用户隐藏的。
 *
 * `includeCatalog: false`：目录里尚未写入账本的分类没有任何流水会引用它，
 * 选了只会得到空结果。（`includeHidden` 会把 catalogOnly 一并带进来，所以必须显式关掉。）
 */
export function categoryValueOptions(snap: Snapshot) {
  return categoryOptions(snap.categories, undefined, { leafOnly: true, includeHidden: true, includeCatalog: false });
}

/** 高级查询里「二级分类」的取值控件——与记账弹窗同一个分类控件。 */
function CategoryConditionValue(props: { snap: Snapshot; value: string; onChange: (value: string) => void }) {
  const fieldId = useId();
  return (
    <CategoryPicker
      fieldId={fieldId}
      name="advancedCategory"
      ariaLabel="高级查询值"
      value={props.value}
      options={historicalCategoryValueOptions(props.snap)}
      allowEmpty
      emptyLabel="请选择"
      placeholder="请选择"
      defaultShowHidden={props.snap.setting?.categoryPickerDefaultScope === 'all'}
      triggerStyle={selectStyle}
      onChange={props.onChange}
    />
  );
}

function valueOptionsForField(snap: Snapshot, field: AdvancedQueryField): { value: string; label: string }[] | null {
  if (field === 'type') return TYPE_OPTIONS.filter((o) => o.value !== 'all').map((o) => ({ value: o.value, label: o.label }));
  if (field === 'category') return historicalCategoryValueOptions(snap).map((o) => ({ value: o.value, label: o.label }));
  if (field === 'parentCategory') {
    const parentIds = new Set(snap.categories.filter((c) => c.parentId).map((c) => c.parentId!));
    return snap.categories.filter((c) => parentIds.has(c.id)).map((c) => ({ value: c.id, label: c.name }));
  }
  if (field === 'assetId') return snap.assets.map((a) => ({ value: a.id, label: `${a.code} · ${a.name}` }));
  if (field === 'accountId') return snap.accounts.map((a) => ({ value: a.id, label: a.name }));
  if (field === 'payeeId') return snap.payees.filter((p) => !p.isDeleted).map((p) => ({ value: p.id, label: p.name }));
  if (field === 'tagId') return snap.transactionTags.filter((t) => !t.isDeleted).map((t) => ({ value: t.id, label: t.groupName ? `${t.groupName} / ${t.name}` : t.name }));
  if (field === 'locationId') return snap.transactionLocations.filter((l) => !l.isDeleted).map((l) => ({ value: l.id, label: l.name }));
  if (field === 'status') return STATUS_OPTIONS.filter((o) => o.value !== 'all').map((o) => ({ value: o.value, label: o.label }));
  if (field === 'hasAttachment') return [{ value: 'true', label: '有附件' }, { value: 'false', label: '无附件' }];
  return null;
}

export function Filters(props: { snap: Snapshot; filters: TransactionFilters; setFilters: Dispatch<SetStateAction<TransactionFilters>>; usesAccounts: boolean; onCategoryChange: (next: string) => void }) {
  const { snap, filters, setFilters, usesAccounts, onCategoryChange } = props;
  const typeOptions = usesAccounts ? TYPE_OPTIONS : BASIC_TYPE_OPTIONS;
  const parentDrill = filters.parentCategory && filters.parentCategory !== 'all' ? filters.parentCategory : '';
  const pickerValue = filters.category !== 'all' ? filters.category : parentDrill;
  return (
    <div className="zc-transaction-filters" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(120px, 1fr))', gap: 10, marginBottom: 16 }}>
      <select aria-label="流水类型" style={selectStyle} value={filters.type} onChange={(e) => setFilters((f) => ({ ...f, type: e.target.value as TransactionFilters['type'] }))}>
        {typeOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <CategoryPicker
        fieldId="transaction-filter-category"
        name="category"
        ariaLabel="流水分类"
        value={pickerValue}
        // 读路径：含隐藏与被停用的分类（后者带「已停用」徽标，搜索或开「显示隐藏」能找到），
        // 否则那些分类下的旧流水就筛不着了。允许直接选择一级分类（筛整个板块）。
        options={historicalCategoryValueOptions(snap)}
        allowEmpty
        allowParentSelection
        emptyLabel="全部分类"
        placeholder="全部分类"
        defaultShowHidden={snap.setting?.categoryPickerDefaultScope === 'all'}
        triggerStyle={selectStyle}
        onChange={(next) => onCategoryChange(next)}
      />
      {usesAccounts && (
        <select aria-label="流水账户" style={selectStyle} value={filters.accountId} onChange={(e) => setFilters((f) => ({ ...f, accountId: e.target.value }))}>
          <option value="all">全部账户</option>
          {snap.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      )}
      <ExistingPayeePicker label="流水交易对象" payees={snap.payees} value={filters.payeeId ?? 'all'} emptyValue="all" emptyLabel="全部交易对象"
        onChange={(payeeId) => setFilters((current) => ({ ...current, payeeId }))} />
      <select aria-label="流水标签" style={selectStyle} value={filters.tagId ?? 'all'} onChange={(e) => setFilters((f) => ({ ...f, tagId: e.target.value }))}>
        <option value="all">全部标签</option>
        {snap.transactionTags.filter((t) => !t.isDeleted).map((t) => <option key={t.id} value={t.id}>{t.groupName ? `${t.groupName} / ${t.name}` : t.name}</option>)}
      </select>
      {usesAccounts && (
        <select aria-label="流水状态" style={selectStyle} value={filters.status ?? 'all'} onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value as TransactionFilters['status'] }))}>
          {STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      )}
      <input aria-label="最低金额" className="zc-input" value={filters.amountMin ?? ''} placeholder="最低金额" onChange={(e) => setFilters((f) => ({ ...f, amountMin: e.target.value }))} />
      <input aria-label="最高金额" className="zc-input" value={filters.amountMax ?? ''} placeholder="最高金额" onChange={(e) => setFilters((f) => ({ ...f, amountMax: e.target.value }))} />
      <input aria-label="流水搜索" className="zc-input" value={filters.search} placeholder="搜索描述、交易对象、备注、标签、地点" onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))} style={{ gridColumn: 'span 2' }} />
    </div>
  );
}

