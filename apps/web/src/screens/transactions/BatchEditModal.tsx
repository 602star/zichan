import { useId, useMemo, useState } from 'react';
import { accountBalanceTiming, type Transaction } from '@zichan/core';
import type { Snapshot } from '../../db/snapshot.js';
import { CategoryPicker, type FieldOption } from '../../ui/EntityFormModal.js';
import { ExistingPayeePicker } from '../../ui/PayeePicker.js';
import { TagPicker } from '../../ui/TagPicker.js';
import { DialogShell } from '../../ui/DialogShell.js';
import { draftTagLabel, restoredTagId } from '../../transaction-tags.js';
import { categoryLabel, categoryType as metaCategoryType, TYPE_LABEL } from '../../transactionMeta.js';
import { categoryType } from '../../selectors/transactions.js';
import { categoryValueOptions } from './AdvancedQueryBuilder.js';
import { buttonCls, isLeafTransactionCategory, primaryCls, selectStyle, STATUS_OPTIONS, tagLabel } from './shared.js';

export type BatchPatch = {
  category?: string;
  payeeId?: string;
  accountId?: string;
  status?: Transaction['status'];
  locationId?: string;
  addTagIds?: string[];
  removeTagIds?: string[];
};

function batchTagDisplayLabel(token: string, snap: Snapshot): string {
  const draft = draftTagLabel(token);
  if (draft) return `${draft}（新建）`;
  const targetId = restoredTagId(token) ?? token;
  return tagLabel(targetId, snap);
}

export function applyBatchPatch(tx: Transaction, patch: BatchPatch, snap: Snapshot, usesAccounts: boolean): Transaction {
  let next: Transaction = { ...tx };
  if (patch.category) {
    if (next.type === 'transfer') throw new Error('转账流水不能批量设置收支分类');
    if (!isLeafTransactionCategory(patch.category, snap)) throw new Error('请选择二级分类，不能直接选择一级分类');
    const catType = metaCategoryType(patch.category, snap.categories) ?? categoryType(patch.category, snap);
    if (catType !== next.type) throw new Error(`分类与流水类型不匹配：${next.description ?? next.id}`);
    next = { ...next, category: patch.category };
  }
  if (patch.payeeId !== undefined) next = { ...next, payeeId: patch.payeeId, merchant: snap.payees.find((payee) => payee.id === patch.payeeId)?.name ?? '' };
  if (patch.accountId !== undefined && usesAccounts) next = { ...next, accountId: patch.accountId || undefined };
  if (patch.status !== undefined && usesAccounts) next = { ...next, status: patch.status || 'cleared' };
  if (patch.locationId !== undefined) {
    const loc = snap.transactionLocations.find((l) => l.id === patch.locationId);
    next = patch.locationId
      ? { ...next, locationId: patch.locationId, locationName: loc?.name, latitude: loc?.latitude, longitude: loc?.longitude, locationAccuracyMeters: undefined }
      : { ...next, locationId: undefined, locationName: undefined, latitude: undefined, longitude: undefined, locationAccuracyMeters: undefined };
  }
  const currentTags = new Set(next.tagIds ?? []);
  for (const id of patch.removeTagIds ?? []) currentTags.delete(id);
  for (const id of patch.addTagIds ?? []) currentTags.add(id);
  if ((patch.addTagIds?.length ?? 0) > 0 || (patch.removeTagIds?.length ?? 0) > 0) {
    next = { ...next, tagIds: [...currentTags] };
  }
  return next;
}

function batchPreviewLine(tx: Transaction, snap: Snapshot, usesAccounts: boolean): string {
  const payee = tx.payeeId ? snap.payees.find((p) => p.id === tx.payeeId)?.name ?? tx.payeeId : tx.merchant;
  const account = tx.accountId ? snap.accounts.find((a) => a.id === tx.accountId)?.name ?? tx.accountId : undefined;
  const status = STATUS_OPTIONS.find((s) => s.value === tx.status)?.label ?? tx.status;
  const funds = snap.accounts.find((a) => a.id === tx.accountId);
  const beforeOpening = funds?.balanceStartAt && funds.openingAssetId === tx.assetId && accountBalanceTiming(funds, tx) === 'before';
  const location = tx.locationId ? snap.transactionLocations.find((l) => l.id === tx.locationId)?.name ?? tx.locationName ?? tx.locationId : tx.locationName;
  const tags = (tx.tagIds ?? []).map((id) => batchTagDisplayLabel(id, snap)).join('、');
  return [
    `${TYPE_LABEL[tx.type]} · ${categoryLabel(tx.category, snap.categories)}`,
    payee ? `交易对象 ${payee}` : '',
    usesAccounts && account ? `账户 ${account}` : '',
    usesAccounts ? `状态 ${status}` : '',
    beforeOpening ? '已包含在起始余额中，不重复扣减' : '',
    location ? `地点 ${location}` : '',
    tags ? `标签 ${tags}` : '无标签',
  ].filter(Boolean).join(' · ');
}

export function batchSummary(patch: BatchPatch, snap: Snapshot): string {
  const parts: string[] = [];
  if (patch.category) parts.push(`分类：${categoryLabel(patch.category, snap.categories)}`);
  if (patch.payeeId !== undefined) parts.push(patch.payeeId ? `交易对象：${snap.payees.find((p) => p.id === patch.payeeId)?.name ?? patch.payeeId}` : '清空交易对象');
  if (patch.accountId) parts.push(`账户：${snap.accounts.find((a) => a.id === patch.accountId)?.name ?? patch.accountId}`);
  if (patch.status) parts.push(`状态：${STATUS_OPTIONS.find((s) => s.value === patch.status)?.label ?? patch.status}`);
  if (patch.locationId) parts.push(`地点：${snap.transactionLocations.find((l) => l.id === patch.locationId)?.name ?? patch.locationId}`);
  if (patch.addTagIds?.length) parts.push(`追加标签：${patch.addTagIds.map((id) => batchTagDisplayLabel(id, snap)).join('、')}`);
  if (patch.removeTagIds?.length) parts.push(`移除标签：${patch.removeTagIds.map((id) => batchTagDisplayLabel(id, snap)).join('、')}`);
  return parts.join('；') || '批量修改流水';
}

export function BatchEditModal(props: {
  snap: Snapshot;
  usesAccounts: boolean;
  count: number;
  transactions: Transaction[];
  onSave: (patch: BatchPatch) => Promise<void>;
  onClose: () => void;
}) {
  const titleId = useId();
  const { snap, usesAccounts, count, transactions, onSave, onClose } = props;
  const [category, setCategory] = useState('');
  const [payeeId, setPayeeId] = useState('__unchanged__');
  const [accountId, setAccountId] = useState('');
  const [status, setStatus] = useState('');
  const [locationId, setLocationId] = useState('');
  const [addTagIds, setAddTagIds] = useState<string[]>([]);
  const [removeTagIds, setRemoveTagIds] = useState<string[]>([]);
  const [review, setReview] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const tagOptions = useMemo<FieldOption[]>(() => (
    snap.transactionTags
      .filter((t) => !t.isDeleted)
      .map((t) => ({
        value: t.id,
        label: t.groupName ? `${t.groupName} / ${t.name}` : t.name,
        name: t.name,
        groupName: t.groupName,
        inactive: !t.isActive,
      }))
  ), [snap.transactionTags]);

  const removableTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const tx of transactions) {
      for (const id of tx.tagIds ?? []) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([id, tagCount]) => ({ id, count: tagCount, label: tagLabel(id, snap) }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'));
  }, [snap, transactions]);

  const markDirty = () => setReview(false);

  const handleAddTagsChange = (nextCsv: string) => {
    markDirty();
    const nextIds = nextCsv.split(',').filter(Boolean);
    setAddTagIds(nextIds);
    const addedActualIds = new Set(nextIds.map((token) => restoredTagId(token) ?? token));
    setRemoveTagIds((prev) => prev.filter((id) => !addedActualIds.has(id)));
  };

  const toggleRemoveTag = (id: string) => {
    markDirty();
    const removing = !removeTagIds.includes(id);
    setRemoveTagIds((prev) => (removing ? [...prev, id] : prev.filter((item) => item !== id)));
    if (removing) {
      setAddTagIds((prev) => prev.filter((token) => (restoredTagId(token) ?? token) !== id));
    }
  };

  const patch: BatchPatch = {
    category: category || undefined,
    payeeId: payeeId === '__unchanged__' ? undefined : payeeId,
    accountId: accountId || undefined,
    status: (status || undefined) as Transaction['status'] | undefined,
    locationId: locationId || undefined,
    addTagIds,
    removeTagIds,
  };
  const previewSummary = batchSummary(patch, snap);
  const hasPatch = previewSummary !== '批量修改流水';
  const previewRows = transactions.slice(0, 5).map((tx) => {
    try {
      const next = hasPatch ? applyBatchPatch(tx, patch, snap, usesAccounts) : tx;
      return { tx, before: batchPreviewLine(tx, snap, usesAccounts), after: batchPreviewLine(next, snap, usesAccounts), error: '' };
    } catch (err) {
      return { tx, before: batchPreviewLine(tx, snap, usesAccounts), after: '', error: err instanceof Error ? err.message : String(err) };
    }
  });

  const submit = async () => {
    if (!hasPatch) {
      setError('请选择至少一个要批量修改的字段');
      return;
    }
    if (!review) {
      setReview(true);
      setError('');
      return;
    }
    try {
      setError('');
      setBusy(true);
      await onSave(patch);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <DialogShell
      labelledBy={titleId}
      onDismiss={onClose}
      dismissDisabled={busy}
      onSaveShortcut={() => { if (!busy) void submit(); }}
      backdropStyle={{ background: 'var(--scrim)' }}
      panelClassName="zc-entity-modal zc-batch-modal"
      panelStyle={{ width: 'min(760px, 100%)', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 18, boxShadow: 'var(--shadow-lg)' }}
      header={<> <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 16 }}>
        <div>
          <div id={titleId} style={{ fontSize: 'var(--fs-title)', fontWeight: 'var(--fw-bold)' }}>批量修改流水</div>
          <div style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-tertiary)', marginTop: 3 }}>将修改应用到 {count} 条流水，金额不会被批量改动。</div>
        </div>
        <button type="button" data-dialog-initial-focus disabled={busy} onClick={onClose} className={buttonCls}>关闭</button>
      </div> </>}
      footer={<> {error && <div style={{ color: 'var(--negative)', fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)', marginTop: 12 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button onClick={onClose} disabled={busy} className={buttonCls}>取消</button>
          <button onClick={() => void submit()} disabled={busy} className={primaryCls}>{busy ? '正在应用…' : review ? '确认应用' : '预览修改'}</button>
        </div> </>}
    >
      <div className="zc-modal-form-grid">
        <CategoryPicker
          fieldId="batch-category"
          name="batchCategory"
          ariaLabel="批量修改分类"
          value={category}
          options={categoryValueOptions(snap)}
          allowEmpty
          emptyLabel="不改分类"
          placeholder="不改分类"
          defaultShowHidden={snap.setting?.categoryPickerDefaultScope === 'all'}
          triggerStyle={selectStyle}
          onChange={(next) => { markDirty(); setCategory(next); }}
        />
        <ExistingPayeePicker label="批量修改交易对象" payees={snap.payees} value={payeeId} emptyValue="__unchanged__" emptyLabel="不改交易对象" clearLabel="清空交易对象"
          allowInactive={false} disabled={busy} onChange={(id) => { markDirty(); setPayeeId(id); }} />
        {usesAccounts && (
          <>
            <label className="zc-field">账户
              <select style={selectStyle} value={accountId} onChange={(e) => { markDirty(); setAccountId(e.target.value); }}>
                <option value="">不改账户</option>
                {snap.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </label>
            <label className="zc-field">状态
              <select style={selectStyle} value={status} onChange={(e) => { markDirty(); setStatus(e.target.value); }}>
                <option value="">不改状态</option>
                {STATUS_OPTIONS.filter((o) => o.value !== 'all').map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
          </>
        )}
        <label className="zc-field">地点
          <select style={selectStyle} value={locationId} onChange={(e) => { markDirty(); setLocationId(e.target.value); }}>
            <option value="">不改地点</option>
            {snap.transactionLocations.filter((l) => !l.isDeleted).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 'var(--sp-3)' }}>
        <div>
          <label htmlFor="batch-add-tags" className="zc-label">追加标签（可搜索或输入创建新标签，与下方移除互斥）</label>
          <TagPicker id="batch-add-tags" options={tagOptions} value={addTagIds.join(',')} onChange={handleAddTagsChange} />
        </div>
        <div>
          <div className="zc-label">移除标签（仅列出所选流水已有的标签）</div>
          {removableTags.length > 0 ? (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} role="group" aria-label="移除标签">
              {removableTags.map((tag) => {
                const selected = removeTagIds.includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    type="button"
                    className={`zc-btn${selected ? ' zc-btn--danger' : ''}`}
                    aria-pressed={selected}
                    disabled={busy}
                    onClick={() => toggleRemoveTag(tag.id)}
                  >
                    {selected ? `移除：${tag.label}` : tag.label} ({tag.count})
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="zc-meta">所选流水暂无可移除的标签。</div>
          )}
        </div>
      </div>

      <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--r-md)', padding: 12, background: review ? 'var(--accent-soft)' : 'var(--surface-2)', marginTop: 14 }}>
        <div style={{ fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)', color: 'var(--text-secondary)' }}>修改预览</div>
        <div style={{ fontSize: 'var(--fs-body)', fontWeight: 'var(--fw-bold)', marginTop: 5 }}>{hasPatch ? previewSummary : '尚未选择要修改的字段'}</div>
        <div style={{ fontSize: 'var(--fs-caption)', color: 'var(--text-tertiary)', marginTop: 8 }}>将影响 {count} 条流水，先展示前 {Math.min(5, transactions.length)} 条：</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginTop: 8 }}>
          {previewRows.map(({ tx, before, after, error }) => (
            <div className="zc-batch-preview-row" key={tx.id} style={{ display: 'grid', gridTemplateColumns: '96px 1fr 100px', gap: 8, fontSize: 'var(--fs-caption)', color: 'var(--text-secondary)' }}>
              <span>{tx.date}</span>
              <span>
                <b style={{ color: 'var(--text-tertiary)' }}>改前</b> {before}
                <br />
                <b style={{ color: error ? 'var(--negative)' : 'var(--fg-subtle)' }}>改后</b> {error || after}
              </span>
              <span style={{ textAlign: 'right' }}>{tx.amount}</span>
            </div>
          ))}
        </div>
      </div>
    </DialogShell>
  );
}
