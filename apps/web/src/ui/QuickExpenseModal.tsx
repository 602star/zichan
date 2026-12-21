import { X } from 'lucide-react';
import { formatDateTime } from '../format.js';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { localToday, parseAmountExpression, type Asset, type Transaction, type TransactionTemplate } from '@zichan/core';
import {
  deleteFormDraft,
  formDraftFingerprint,
  formDraftKey,
  loadFormDraft,
  saveFormDraft,
} from '../db/form-drafts.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { DialogShell } from './DialogShell.js';
import { DateTimeInput } from './DateTimeInput.js';
import { FormDraftStatus, useFormDraftAutosave } from './FormDraftStatus.js';
import { CategoryPicker, type FieldOption } from './EntityFormModal.js';
import { ASSET_PRESETS, ASSET_PRESET_GROUPS, ensureAssetPreset } from '../assetPresets.js';
import { useStore } from '../db/store.js';
import { recommendExpenseCategory, type CategoryRecommendation } from '../category-defaults.js';
import { readCategoryDefaultPreferences } from '../category-default-preferences.js';
import { useCategoryDefault } from '../use-category-default.js';
import { sanitizeNumericInput } from '../form-number.js';

export type QuickExpenseCategoryOption = FieldOption;

export interface QuickExpenseDraft {
  amount: string;
  amountExpression?: string;
  grossAmount?: string;
  subsidyAmount?: string;
  category: string;
  description?: string;
  date: string;
  time: string;
  assetId: string;
}

export type QuickExpenseRecommendationSource = CategoryRecommendation['source'];

export interface QuickExpenseRecommendation {
  category: string;
  description?: string;
  label: string;
  reason: string;
  source: QuickExpenseRecommendationSource;
}

interface QuickExpenseModalProps {
  assets: Asset[];
  categories: QuickExpenseCategoryOption[];
  templates: TransactionTemplate[];
  initialTemplate?: TransactionTemplate;
  defaultAssetId: string;
  categoryShowHiddenDefault?: boolean;
  onSave: (draft: QuickExpenseDraft) => Promise<void>;
  onClose: () => void;
}

const QUICK_EXPENSE_DRAFT_KEY = formDraftKey('quick-expense');

function draftValues(draft: QuickExpenseDraft): Record<string, string> {
  return {
    amount: draft.amount,
    category: draft.category,
    description: draft.description ?? '',
    date: draft.date,
    time: draft.time,
    assetId: draft.assetId,
  };
}

function localDate(): string {
  return localToday();
}

function localTime(): string {
  return new Date().toTimeString().slice(0, 5);
}

export function latestExpenseCategory(
  transactions: readonly Pick<Transaction, 'type' | 'category' | 'date' | 'time' | 'isDeleted' | 'recordState'>[],
  allowedCategoryIds: ReadonlySet<string>,
): string | undefined {
  return [...transactions]
    .filter((transaction) =>
      transaction.type === 'expense'
      && !transaction.isDeleted
      && transaction.recordState !== 'voided'
      && allowedCategoryIds.has(transaction.category))
    .sort((left, right) =>
      right.date.localeCompare(left.date)
      || (right.time ?? '').localeCompare(left.time ?? ''))[0]?.category;
}

export function defaultQuickExpenseCategory(
  transactions: readonly Pick<Transaction, 'type' | 'category' | 'date' | 'time' | 'isDeleted' | 'recordState'>[],
  categories: readonly QuickExpenseCategoryOption[],
): string {
  const allowed = new Set(categories.map((category) => category.value));
  return latestExpenseCategory(transactions, allowed)
    ?? (allowed.has('uncategorized') ? 'uncategorized' : categories[0]?.value ?? '');
}

export function quickExpenseRecommendationCategories(
  categories: readonly QuickExpenseCategoryOption[],
): QuickExpenseCategoryOption[] {
  return categories.filter((category) => !category.hidden && !category.catalogOnly);
}

export function recommendQuickExpense(
  transactions: readonly Pick<Transaction, 'type' | 'category' | 'date' | 'time' | 'isDeleted' | 'recordState'>[],
  categories: readonly QuickExpenseCategoryOption[],
  now = new Date(),
): QuickExpenseRecommendation {
  const recommendation = recommendExpenseCategory(transactions, categories, { date: localToday(now), time: now.toTimeString().slice(0, 5) }, readCategoryDefaultPreferences());
  return { ...recommendation, label: recommendation.source === 'time' ? recommendation.description ?? recommendation.label : recommendation.label };
}

export function QuickExpenseModal({
  assets,
  categories,
  templates,
  initialTemplate,
  defaultAssetId,
  categoryShowHiddenDefault = false,
  onSave,
  onClose,
}: QuickExpenseModalProps) {
  const { store, bump } = useStore();
  const titleId = useId();
  const amountRef = useRef<HTMLInputElement>(null);
  const recommendationCategories = useMemo(
    () => quickExpenseRecommendationCategories(categories),
    [categories],
  );
  const initialRecommendation = useRef(recommendQuickExpense([], recommendationCategories));
  const initialValues = useRef<QuickExpenseDraft>({
    amount: initialTemplate?.amount ?? '',
    category: categories.some((option) => option.value === initialTemplate?.category)
      ? initialTemplate!.category
      : initialRecommendation.current.category,
    description: initialTemplate?.description ?? initialTemplate?.name ?? '',
    date: localDate(),
    time: localTime(),
    assetId: assets.some((asset) => !asset.isDeleted && asset.isActive && asset.id === initialTemplate?.assetId)
      ? initialTemplate!.assetId!
      : defaultAssetId,
  });
  const initialFingerprint = useRef(formDraftFingerprint(draftValues(initialValues.current), {}));
  const touched = useRef(false);
  const saved = useRef(false);
  const draftLoaded = useRef(false);
  const [amount, setAmount] = useState(initialValues.current.amount);
  const [category, setCategory] = useState(initialValues.current.category);
  const [description, setDescription] = useState(initialValues.current.description ?? '');
  const [date, setDate] = useState(initialValues.current.date);
  const [time, setTime] = useState(initialValues.current.time);
  const categoryProtected = useRef(!!initialTemplate);
  const recommendation = useCategoryDefault(date, time, recommendationCategories, !categoryProtected.current, description);
  const [assetId, setAssetId] = useState(initialValues.current.assetId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [draftReady, setDraftReady] = useState(false);
  const [draftRestoredAt, setDraftRestoredAt] = useState('');
  const [closeOpen, setCloseOpen] = useState(false);
  const [addedAsset, setAddedAsset] = useState<Asset>();
  const [assetPresetBusy, setAssetPresetBusy] = useState(false);

  const expenseTemplates = templates.filter((template) => template.type === 'expense' && !template.isDeleted && template.isActive);
  const activeAssets = [...assets.filter((asset) => !asset.isDeleted && asset.isActive),
    ...(addedAsset && !assets.some((asset) => asset.id === addedAsset.id) ? [addedAsset] : [])];
  const selectedAsset = activeAssets.find((asset) => asset.id === assetId);
  const availablePresetGroups = ASSET_PRESET_GROUPS.map((group) => ({
    label: group.label,
    presets: ASSET_PRESETS.filter((preset) => group.codes.includes(preset.code)
      && !activeAssets.some((asset) => asset.code.trim().toUpperCase() === preset.code)),
  })).filter((group) => group.presets.length > 0);
  async function chooseAsset(next: string) {
    const prefix = '__add_asset_preset__:';
    if (!next.startsWith(prefix)) { touched.current = true; setAssetId(next); return; }
    const preset = ASSET_PRESETS.find((row) => row.code === next.slice(prefix.length));
    if (!preset) return;
    setAssetPresetBusy(true);
    setError('');
    try {
      const { asset } = await ensureAssetPreset(store, preset.code);
      setAddedAsset(asset);
      touched.current = true;
      setAssetId(asset.id);
      bump();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '添加币种失败，请重试');
    } finally {
      setAssetPresetBusy(false);
    }
  }
  const currentDraft: QuickExpenseDraft = { amount, category, description, date, time, assetId };
  const currentValues = draftValues(currentDraft);
  const fingerprint = formDraftFingerprint(currentValues, {});
  const dirty = fingerprint !== initialFingerprint.current;
  const draftAutosave = useFormDraftAutosave(
    draftReady && dirty && !saved.current,
    fingerprint,
    () => saveFormDraft(QUICK_EXPENSE_DRAFT_KEY, currentValues, {}),
  );

  useEffect(() => {
    if (categoryProtected.current || !recommendation.category || category === recommendation.category) return;
    if (fingerprint === initialFingerprint.current) initialFingerprint.current = formDraftFingerprint({ ...currentValues, category: recommendation.category }, {});
    setCategory(recommendation.category);
  }, [recommendation.category, category, fingerprint, currentValues]);

  useEffect(() => {
    if (draftLoaded.current) return;
    let cancelled = false;
    void loadFormDraft(QUICK_EXPENSE_DRAFT_KEY)
      .then((draft) => {
        if (cancelled || !draft || touched.current) return;
        const allowedCategories = new Set(categories.map((option) => option.value));
        const allowedAssets = new Set(assets
          .filter((asset) => !asset.isDeleted && asset.isActive)
          .map((asset) => asset.id));
        const restored: QuickExpenseDraft = {
          amount: draft.values.amount ?? initialValues.current.amount,
          category: allowedCategories.has(draft.values.category ?? '')
            ? draft.values.category!
            : initialValues.current.category,
          description: draft.values.description ?? initialValues.current.description,
          date: draft.values.date || initialValues.current.date,
          time: draft.values.time || initialValues.current.time,
          assetId: allowedAssets.has(draft.values.assetId ?? '')
            ? draft.values.assetId!
            : initialValues.current.assetId,
        };
        if (initialTemplate) {
          if (initialTemplate.amount) restored.amount = initialTemplate.amount;
          if (allowedCategories.has(initialTemplate.category)) restored.category = initialTemplate.category;
          restored.description = initialTemplate.description ?? initialTemplate.name;
          if (initialTemplate.assetId && allowedAssets.has(initialTemplate.assetId)) restored.assetId = initialTemplate.assetId;
        }
        setAmount(restored.amount);
        categoryProtected.current = true;
        setCategory(restored.category);
        setDescription(restored.description ?? '');
        setDate(restored.date);
        setTime(restored.time);
        setAssetId(restored.assetId);
        setDraftRestoredAt(draft.savedAt);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) {
          draftLoaded.current = true;
          setDraftReady(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [assets, categories, initialTemplate]);

  useEffect(() => {
    if (!dirty || saved.current) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);

  function requestClose() {
    if (busy) return;
    if (dirty) setCloseOpen(true);
    else onClose();
  }

  function applyTemplate(template: TransactionTemplate) {
    touched.current = true;
    categoryProtected.current = true;
    setError('');
    setCategory(template.category);
    setDescription(template.description ?? template.name);
    setAssetId(activeAssets.some((asset) => asset.id === template.assetId) ? template.assetId! : defaultAssetId);
    if (template.amount) setAmount(template.amount);
    amountRef.current?.focus();
  }

  function applyRecommendation() {
    touched.current = true;
    categoryProtected.current = false;
    setError('');
    setCategory(recommendation.category);
    setDescription(recommendation.description ?? '');
    amountRef.current?.focus();
  }

  async function submit() {
    if (assetPresetBusy) return;
    setError('');
    const cleanedAmount = sanitizeNumericInput(amount);
    if (cleanedAmount !== amount) setAmount(cleanedAmount);
    const parsed = parseAmountExpression(cleanedAmount, { trackSubsidy: true });
    if (!parsed.ok) {
      setError(parsed.error);
      amountRef.current?.focus();
      return;
    }
    if (!category) {
      setError('请选择支出分类');
      return;
    }
    setBusy(true);
    try {
      await onSave({
        amount: parsed.netAmount,
        amountExpression: parsed.expression,
        grossAmount: parsed.grossAmount,
        subsidyAmount: parsed.subsidyAmount,
        category,
        description: description.trim() || undefined,
        date,
        time,
        assetId,
      });
      saved.current = true;
      await draftAutosave.stopAndDrain();
      await deleteFormDraft(QUICK_EXPENSE_DRAFT_KEY).catch(() => undefined);
      onClose();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : String(saveError));
    } finally {
      setBusy(false);
    }
  }

  async function discardAndClose() {
    saved.current = true;
    await draftAutosave.stopAndDrain();
    await deleteFormDraft(QUICK_EXPENSE_DRAFT_KEY).catch(() => undefined);
    onClose();
  }

  return (
    <DialogShell
      labelledBy={titleId}
      onDismiss={requestClose}
      dismissDisabled={busy}
      onSaveShortcut={() => void submit()}
      initialFocusRef={amountRef}
      panelClassName="zc-quick-expense-dialog"
      panelStyle={{ width: 'min(560px, calc(100vw - 24px))', maxHeight: 'calc(100vh - 24px)', overflow: 'auto' }}

      header={<>
        <div className="zc-modal-header">
          <div>
            <h2 id={titleId} className="zc-modal-title">记一笔支出</h2>
            <div style={{ marginTop: 5, color: 'var(--text-tertiary)', fontSize: 'var(--fs-caption)' }}>只填金额即可保存，其他内容均有默认值。</div>
          </div>
          <button type="button" className="zc-dialog-close" aria-label="关闭快速记账" title="关闭 (Esc)" onClick={requestClose} disabled={busy}><X size={20} aria-hidden="true" /></button>
        </div>
      </>}
      footer={<>
        {error && <div role="alert" className="zc-modal-footer-error">{error}</div>}

        <div className="zc-modal-footer zc-modal-footer--end">
          <button type="button" className="zc-btn" onClick={requestClose} disabled={busy}>取消</button>
          <button type="button" className="zc-btn zc-btn--primary" title="保存支出 (Ctrl+Enter)" onClick={() => void submit()} disabled={busy || assetPresetBusy}>{busy ? '保存中…' : '保存支出'}</button>
        </div>
      </>}
    >
      <div className="zc-quick-expense-body">
        {!initialTemplate && recommendation.category && (
          <div data-testid="quick-expense-recommendation" aria-live="polite" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 14, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 'var(--r-sm)', background: 'var(--accent-soft)', color: 'var(--text-secondary)', fontSize: 'var(--fs-caption)' }}>
            <span>
              <b style={{ color: 'var(--accent)' }}>{category === recommendation.category ? '已预选' : '推荐'}：{recommendation.label}</b>
              <span style={{ marginLeft: 7 }}>{recommendation.reason}</span>
            </span>
            {category !== recommendation.category && (
              <button type="button" onClick={applyRecommendation} style={{ flex: '0 0 auto', border: '1px solid var(--accent)', borderRadius: 'var(--r-pill)', background: 'var(--surface)', color: 'var(--accent)', padding: '5px 9px', fontSize: 'var(--fs-meta)', fontWeight: 'var(--fw-medium)', cursor: 'pointer' }}>使用推荐</button>
            )}
          </div>
        )}

        {draftRestoredAt && (
          <div role="status" style={{ marginTop: 14, padding: '8px 10px', border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--text-secondary)', fontSize: 'var(--fs-caption)' }}>
            已恢复 {formatDateTime(draftRestoredAt)} 自动保存的支出草稿。
          </div>
        )}
        {draftReady && dirty && <FormDraftStatus status={draftAutosave.status} />}

        <label style={{ display: 'block', marginTop: 22 }}>
          <span className="zc-label">支出金额</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <input
              ref={amountRef}
              data-dialog-initial-focus
              className="zc-input zc-quick-expense-amount"
              aria-label="支出金额"
              aria-invalid={error.includes('金额') || undefined}
              inputMode="decimal"
              value={amount}
              onChange={(event) => { touched.current = true; setError(''); setAmount(event.target.value); }}
              onBlur={(event) => {
                const cleaned = sanitizeNumericInput(event.target.value);
                if (cleaned !== event.target.value) setAmount(cleaned);
              }}
              onKeyDown={(event) => { if (event.key === 'Enter') void submit(); }}
              placeholder="0.00，支持如 20-1.37"
            />
            {selectedAsset && <output className="zc-amount-currency" aria-label="当前币种">{selectedAsset.name || selectedAsset.code}</output>}
          </span>
          {/[+＋－−—-]/.test(amount) && (() => {
            const preview = parseAmountExpression(amount, { trackSubsidy: true });
            return (
              <span
                role="status"
                aria-live="polite"
                style={{ display: 'block', marginTop: 6, fontSize: 'var(--fs-caption)', color: preview.ok ? 'var(--text-secondary)' : 'var(--negative)' }}
              >
                {preview.ok
                  ? (preview.grossAmount && preview.subsidyAmount
                    ? `实付 ${preview.netAmount} · 应付 ${preview.grossAmount} · 补贴 ${preview.subsidyAmount}`
                    : `实付 ${preview.netAmount}`)
                  : preview.error}
              </span>
            );
          })()}
        </label>

        {expenseTemplates.length > 0 && (
          <div role="group" aria-label="常用支出" style={{ marginTop: 18 }}>
            <div className="zc-label">常用支出</div>
            <div className="zc-multiselect-chips">
              {expenseTemplates.map((template) => (
                <button
                  key={template.id}
                  type="button"
                  onClick={() => applyTemplate(template)}
                  aria-pressed={category === template.category && description === (template.description ?? template.name)}
                  className={`zc-multiselect-chip${category === template.category && description === (template.description ?? template.name) ? ' is-selected' : ''}`}
                >
                  {template.name}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="zc-quick-expense-main" style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 12, marginTop: 18 }}>
          <div>
            <label htmlFor="quick-expense-category" className="zc-label">分类</label>
            <CategoryPicker
              fieldId="quick-expense-category"
              name="category"
              value={category}
              options={categories}
              defaultShowHidden={categoryShowHiddenDefault}
              invalid={error.includes('分类')}
              onChange={(value) => {
                touched.current = true;
                categoryProtected.current = true;
                setError('');
                setCategory(value);
              }}
            />
          </div>
          <label>
            <span className="zc-label">备注（可选）</span>
            <input className="zc-input" aria-label="支出备注" value={description} onChange={(event) => { touched.current = true; setDescription(event.target.value); }} placeholder="例如：午餐" />
          </label>
        </div>

        <details style={{ marginTop: 16, color: 'var(--text-secondary)' }}>
          <summary style={{ cursor: 'pointer', fontSize: 'var(--fs-caption)', fontWeight: 'var(--fw-medium)' }}>更多信息</summary>
          <div className="zc-quick-expense-split" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, marginTop: 12 }}>
            <label><span className="zc-label">日期</span><DateTimeInput className="zc-input" aria-label="支出日期" type="date" value={date} onChange={(next) => { touched.current = true; setDate(next); }} required /></label>
            <label><span className="zc-label">时间</span><DateTimeInput className="zc-input" aria-label="支出时间" type="time" value={time} onChange={(next) => { touched.current = true; setTime(next); }} /></label>
            <label style={{ gridColumn: '1 / -1' }}><span className="zc-label">币种</span>
              <select className="zc-select" aria-label="支出币种" value={assetId} disabled={assetPresetBusy} onChange={(event) => void chooseAsset(event.target.value)}>
                {activeAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.code}</option>)}
                {availablePresetGroups.map((group) => <optgroup key={group.label} label={`添加${group.label}`}>
                  {group.presets.map((preset) => <option key={preset.code} value={`__add_asset_preset__:${preset.code}`}>{preset.code} · {preset.name}</option>)}
                </optgroup>)}
              </select>
            </label>
          </div>
        </details>

        {closeOpen && (
          <ConfirmDialog
            title="关闭未保存支出"
            confirmLabel="保留草稿并关闭"
            secondaryLabel="放弃修改并关闭"
            secondaryTone="danger"
            cancelLabel="继续编辑"
            onCancel={() => setCloseOpen(false)}
            onSecondary={discardAndClose}
            onConfirm={async () => {
              await draftAutosave.drainPending();
              await saveFormDraft(QUICK_EXPENSE_DRAFT_KEY, currentValues, {});
              onClose();
            }}
          >
            当前支出还没有保存。保留草稿下次打开可继续填写，或直接放弃本次修改。
          </ConfirmDialog>
        )}
      </div>
    </DialogShell>
  );
}
