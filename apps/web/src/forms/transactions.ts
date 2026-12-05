import { transactionFormFieldOptions } from '../transactionFormPrefs.js';
import { recommendExpenseCategory } from '../category-defaults.js';
import { readCategoryDefaultPreferences } from '../category-default-preferences.js';
import {
  D, normalizeOccurrence, parseAmountExpression, transactionCostFingerprint, isValidDay, isLegacyExternalAccount,
  defaultTransactionAccount, accountBalanceTiming, scheduleOccurrenceDate, listScheduleOccurrences,
  type BudgetCategory, type ScheduledTransaction, type Transaction, type TransactionSplit,
} from '@zichan/core';
import { amountExpressionHint, parseAmountInput } from '../form-number.js';
import type { Snapshot } from '../db/snapshot.js';
import type { EntityFormSpec, FieldDef } from '../ui/EntityFormModal.js';
import { categoryLabel, categoryOptions } from '../transactionMeta.js';
import { moduleCurrencyId } from '../currencyPreferences.js';
import {
  S, base, assetOpts, accountOpts, directionAccountOpts, payeeFields, locationOpts,
  categoryPickerPreference, settlementOpts, gameOpts, seasonOpts, gameAccountOpts, fixedCategoryOpts,
  ASSET_TYPES, REC_TYPES, FIXED_STATUS, FIXED_EVENTS, FIXED_USAGE_UNITS, FIXED_ENTRY_MODES,
  GACC_STATUS, SEASON_STATUS, CATEGORY_TYPES, TX_TYPES_STANDARD, TX_TYPES, TX_TYPES_BASIC,
  SCHEDULE_FREQ, SCHEDULE_STATUS, DCA_FREQ, DCA_STATUS,
  defaultSettlementAssetId, currentTime, currentDate, currentTimezone, splitList, parseAttachmentDrafts,
  type LedgerFormOptions, type AttachmentDraft, type TransactionFormValue, type GameRecordFormValue,
  type FixedAssetFormValue, type FixedCashflowFormFields, type FixedAssetEventFormValue, type FixedAssetConsumableFormValue,
} from './shared.js';

export function transactionForm(snap: Snapshot, options: LedgerFormOptions = {}): EntityFormSpec<Transaction> {
  const usesAccounts = options.usesAccounts ?? true;
  const refundMode = options.refundMode ?? false;
  const expenseOnly = options.expenseOnly ?? false;
  const defaultAssetId = defaultSettlementAssetId(snap);
  const costCurrency = (v: Record<string, string>) => {
    if (!snap.costState) return undefined;
    try {
      const instant = normalizeOccurrence({ date: v.date || currentDate(), time: S(v.time), timezone: S(v.timezone) }).occurredAtUtc;
      const boundaries = snap.costState?.boundaries ?? (snap.costState ? [snap.costState] : []);
      return instant ? [...boundaries].reverse().find((row) => Date.parse(row.occurredAtUtc) < Date.parse(instant))?.baseCurrencyAssetId : undefined;
    } catch { return undefined; }
  };
  const showCostValue = (v: Record<string, string>) => v.type !== 'refund' && !!(costCurrency(v) || v.costValueInBase);

  const transactionAccounts = (v: Record<string, string>) => {
    const type = v.type ?? 'expense';
    const defaultId = defaultTransactionAccount(snap.accounts, snap.setting, type);
    return snap.accounts.filter((a) => ((!a.isDeleted && a.isActive !== false) || a.id === v.accountId) &&
      !isLegacyExternalAccount(a))
      .sort((a, b) => Number(b.id === defaultId) - Number(a.id === defaultId))
      .map((a) => ({ value: a.id, label: a.name + (a.isDeleted || a.isActive === false ? '（历史账户）' : '') }));
  };
  const accountContextFields: FieldDef[] = usesAccounts ? [
    { key: 'accountId', label: '收付款账户', type: 'select', singleOptionSummary: false, half: true, options: transactionAccounts, lockedVisible: true, required: true, hint: undefined },
  ] : [];
  const accountConditionalFields: FieldDef[] = usesAccounts ? [
    { key: 'balanceTiming', resetWhen: ['date', 'time', 'timezone', 'accountId'], label: '相对于账户余额起点', type: 'select', allowEmpty: true,
      options: [{ value: 'before', label: '之前：已包含在起始余额中' }, { value: 'after', label: '之后：需要计算余额变化' }],
      visibleWhen: (v) => { const a = snap.accounts.find((a) => a.id === v.accountId); return !!a?.balanceStartAt && a.openingAssetId === v.assetId && accountBalanceTiming(a, { date: v.date ?? '', time: v.time || undefined, timezone: v.timezone || undefined }) === 'unknown'; },
      hint: '旧记录时间不够精确时，请确认是否已经包含在填写的余额中。', lockedVisible: true },
    { key: 'transferAccountId', label: '转入账户', type: 'select', half: true, options: snap.accounts.filter((a) => !isLegacyExternalAccount(a) && a.isActive !== false).map((a) => ({ value: a.id, label: a.name })), allowEmpty: true, required: true, lockedVisible: true, visibleWhen: (v) => v.type === 'transfer' },
    { key: 'transferAssetId', label: '转入币种', type: 'select', half: true, defaultValue: defaultAssetId, options: settlementOpts(snap), allowEmpty: true, required: true, lockedVisible: true, visibleWhen: (v) => v.type === 'transfer' },
    { key: 'transferAmount', label: '转入金额', type: 'number', half: true, required: true, lockedVisible: true, visibleWhen: (v) => v.type === 'transfer' },
  ] : [];
  const accountOptionalFields: FieldDef[] = usesAccounts ? [
    { key: 'status', label: '待核实', type: 'checkbox', half: true, checkboxValues: { checked: 'pending', unchecked: 'cleared', label: '这笔记录需要稍后核实' }, hint: '标记后仍计入收支和账户余额。核实完成后可取消勾选。', defaultValue: 'cleared', section: 'more' },
  ] : [];
  const refundableExpenses = snap.transactions.filter((t) => !t.isDeleted && t.recordState !== 'voided' && t.type === 'expense');
  /** The valid original expense a refund is attached to, if one is selected. */
  const refundOriginal = (values: Record<string, string>) =>
    snap.transactions.find((transaction) => transaction.id === values.refundForId && transaction.type === 'expense');
  /**
   * A refund settles in the asset that actually came back, but it offsets the
   * original expense in *that* expense's asset. When both are the same there is
   * no rate between them, so the single number the user typed is both; asking for
   * it twice is what let a 30 到账 silently offset 100.
   */
  const refundNeedsSeparateOffset = (values: Record<string, string>) => {
    const original = refundOriginal(values);
    if (!original) return false;
    return (values.assetId || defaultAssetId) !== original.assetId;
  };
  const refundAllocationOptions = (values: Record<string, string>) => {
    const original = refundOriginal(values);
    if (!original) return [];
    const splits = snap.transactionSplits.filter((split) => !split.isDeleted && split.transactionId === original.id);
    return splits.length
      ? splits.map((split) => ({ value: split.id, label: `${categoryLabel(split.category, snap.categories)} · 可退基数 ${split.amount}` }))
      : [{ value: '__root__', label: `${categoryLabel(original.category, snap.categories)} · 可退基数 ${original.amount}` }];
  };
  return {
    title: refundMode ? '记录退款' : expenseOnly ? '日常支出' : '日常收支',
    modalWidth: 880,
    moreInitiallyOpen: false,
    progressiveFields: true,
    compactNewFieldKeys: ['time'],
    compactDateTime: true,
    confirmNewDraft: true,
    expenseCategoryDefaults: !refundMode,
    localOrderCapture: !refundMode,
    privacyAttachments: true,
    refreshDefaults: (values, manual) => manual.has('accountId') || values.type === 'transfer' ? values : { ...values, accountId: defaultTransactionAccount(snap.accounts, snap.setting, values.type ?? 'expense') ?? '' },
    summary: (values) => {
      const account = snap.accounts.find((a) => a.id === values.accountId);
      const before = account?.balanceStartAt && account.openingAssetId === values.assetId && accountBalanceTiming(account, { date: values.date ?? '', time: values.time || undefined, timezone: values.timezone || undefined, balanceTiming: values.balanceTiming as Transaction['balanceTiming'], balanceTimingAccountId: values.accountId }) === 'before';
      const timingHint = before ? '这笔记录已包含在起始余额中，保存后不会再次扣减余额，也不进入待对账流水。请核对交易时间与账户余额起点。' : undefined;
      if (values.type !== 'refund') return timingHint;
      const original = refundOriginal(values);
      return original ? '原消费：' + original.date + ' · ' + (original.description || original.category) + ' · ' + original.amount + ' ' + (snap.assets.find((a) => a.id === original.assetId)?.code ?? '') + (options.refundRemaining ? '；剩余可退 ' + options.refundRemaining : '') : '请选择原消费，再填写实际到账的退款金额、账户和日期。';
    },
    optionalFieldOptions: transactionFormFieldOptions(true),
    onFieldChange: (values, key, manual) => ({ ...values,
      ...(key === 'locationId' ? (() => {
        const location = snap.transactionLocations.find((row) => row.id === values.locationId);
        return { locationName: location?.name ?? values.locationName, latitude: location?.latitude ?? '', longitude: location?.longitude ?? '', locationAccuracyMeters: '' };
      })() : {}),
      ...(key === 'type' && !manual.has('accountId') ? { accountId: defaultTransactionAccount(snap.accounts, snap.setting, values.type ?? 'expense') ?? '' } : {}),
      ...(!manual.has('category') && values.type === 'refund' && ['type', 'refundForId'].includes(key)
        ? { category: refundOriginal(values)?.category ?? 'uncategorized' } : {}),
      ...(['date', 'time', 'timezone', 'type', 'amount', 'assetId', 'transferAmount', 'transferAssetId', 'costValueInBase'].includes(key) ? { costValueConfirmed: 'false' } : {}),
    }),
    fields: [
      { key: 'amount', label: '金额', type: 'number', half: true, lockedVisible: true, required: true,
        placeholder: refundMode ? undefined : '0.00，支持如 20-1.37',
        suffix: (v) => { const asset = snap.assets.find((row) => row.id === (v.assetId || defaultAssetId)); return asset?.name ?? asset?.code ?? ''; },
        hint: (v) => {
          const raw = v.amount ?? '';
          if (/[+＋－−—-]/.test(raw)) {
            const txType = expenseOnly ? 'expense' : (v.type || 'expense');
            const trackBreakdown = (txType === 'expense' || txType === 'income') && !refundMode;
            const parsed = parseAmountExpression(raw, { trackSubsidy: trackBreakdown });
            if (!parsed.ok) return parsed.error;
            if (parsed.grossAmount && parsed.subsidyAmount) {
              return txType === 'income'
                ? `实收 ${parsed.netAmount} · 应得 ${parsed.grossAmount} · 扣减 ${parsed.subsidyAmount}`
                : `实付 ${parsed.netAmount} · 应付 ${parsed.grossAmount} · 补贴 ${parsed.subsidyAmount}`;
            }
            return txType === 'income' ? `实收 ${parsed.netAmount}` : `实付 ${parsed.netAmount}`;
          }
          return refundMode && options.refundRemaining ? `本次到账金额；剩余可退 ${options.refundRemaining}。改小即为部分退款。` : undefined;
        } },
      {
        key: 'type', label: '类型', type: 'select', half: true,
        options: refundMode ? [{ value: 'refund', label: '退款' }] : expenseOnly ? [{ value: 'expense', label: '支出' }] : usesAccounts ? TX_TYPES : TX_TYPES_BASIC,
        defaultValue: expenseOnly ? 'expense' : undefined,
        hidden: expenseOnly,
        lockedVisible: true,
        required: true,
      },
      ...accountContextFields,
      { key: 'category', label: '分类', type: 'category', defaultValue: refundMode ? undefined : recommendExpenseCategory([], categoryOptions(snap.categories, 'expense', { leafOnly: true, includeHidden: true }), { date: currentDate(), time: currentTime() }, readCategoryDefaultPreferences()).category, options: (v) => { const rows = categoryOptions(snap.categories, expenseOnly ? 'expense' : v.type === 'income' ? 'income' : 'expense', { leafOnly: true, includeHidden: true }); return rows.sort((a, b) => Number(b.value === 'uncategorized' || b.value === 'other_income') - Number(a.value === 'uncategorized' || a.value === 'other_income')); }, ...categoryPickerPreference(snap), lockedVisible: true, required: true },
      { key: 'date', label: '日期', type: 'date', half: true, defaultValue: currentDate(), lockedVisible: true, required: true },
      { key: 'time', label: '交易时间', type: 'time', half: true, defaultValue: currentTime(), lockedVisible: true },
      ...accountConditionalFields,
      { key: 'refundForId', label: '退款关联原支出', type: 'select', options: refundableExpenses.map((t) => ({ value: t.id, label: `${t.date} · ${t.description ?? t.merchant ?? t.category} · ${t.amount} ${snap.assets.find((a) => a.id === t.assetId)?.code ?? ''}` })), allowEmpty: !refundMode, lockedVisible: true, required: true, hidden: expenseOnly, visibleWhen: (v) => v.type === 'refund' },
      { key: 'refundAppliedAmount', label: '冲减原消费金额', type: 'number', half: true, placeholder: '按原支出币种填写', lockedVisible: true, hidden: expenseOnly, required: true, visibleWhen: (v) => (v.type === 'refund' || refundMode) && refundNeedsSeparateOffset(v) },
      { key: 'refundAllocationMode', label: '退款分配方式', type: 'select', half: true, options: [{ value: 'proportional', label: '按原单剩余比例' }, { value: 'specified', label: '指定退款项目' }], defaultValue: 'proportional', lockedVisible: true, hidden: expenseOnly, visibleWhen: (v) => v.type === 'refund' && refundAllocationOptions(v).length > 1 },
      { key: 'refundAllocationDrafts', label: '指定退款项目金额', type: 'allocation', options: refundAllocationOptions, lockedVisible: true, hidden: expenseOnly, visibleWhen: (v) => v.type === 'refund' && v.refundAllocationMode === 'specified' },
      { key: 'description', label: '描述', type: 'textarea', singleLine: true, placeholder: '如午餐、工资、房租（选填）', lockedVisible: true },
      { key: 'attachmentDrafts', label: '附件 / 图片', type: 'file', accept: 'image/*,application/pdf', multiple: true, capture: 'environment', lockedVisible: true },
      { key: 'assetId', label: '币种', type: 'select', half: true, options: settlementOpts(snap), assetPresetOptions: true, defaultValue: defaultAssetId, section: 'more', keepInMore: true, lockedVisible: true, required: true },
      ...payeeFields(snap, 'payeeId', 'merchant', { half: true, section: 'more' }),
      { key: 'tagIds', label: '标签', type: 'tags', half: true, options: snap.transactionTags.filter((t) => !t.isDeleted).map((t) => ({ value: t.id, label: t.groupName ? `${t.groupName} / ${t.name}` : t.name, name: t.name, groupName: t.groupName, inactive: !t.isActive })), section: 'more' },
      { key: 'locationId', label: '地点', type: 'location', half: true, relatedValueKeys: ['locationName', 'latitude', 'longitude'], options: locationOpts(snap), section: 'more', deviceAction: 'current-location' },
      { key: 'locationName', label: '地点文本', type: 'text', hidden: true },
      { key: 'latitude', label: '纬度', type: 'text', hidden: true },
      { key: 'longitude', label: '经度', type: 'text', hidden: true },
      { key: 'locationAccuracyMeters', label: '定位精度', type: 'text', hidden: true },
      ...accountOptionalFields,
      { key: 'timezone', label: '交易时区', type: 'text', half: true, defaultValue: currentTimezone(), section: 'more' },
      { key: 'orderNumber', label: '订单号', type: 'text', half: true, section: 'more', keepInMore: true },
      { key: 'trackingNumber', label: '物流单号', type: 'text', half: true, section: 'more', keepInMore: true },
      { key: 'invoiceNumber', label: '发票号码', type: 'text', half: true, section: 'more', keepInMore: true },
      { key: 'invoiceCode', label: '发票代码', type: 'text', half: true, section: 'more', keepInMore: true },
      { key: 'invoiceDate', label: '开票日期', type: 'date', half: true, section: 'more', keepInMore: true },
      { key: 'costCurrency', label: '成本核算币种', type: 'select', singleOptionSummary: true, section: 'more', lockedVisible: true, visibleWhen: showCostValue,
        options: (v) => { const id = costCurrency(v) ?? v.costCurrency; return id ? [{ value: id, label: snap.assets.find((a) => a.id === id)?.code ?? id }] : []; } },
      { key: 'costValueInBase', label: '成本核算价值', type: 'number', section: 'more', lockedVisible: true, visibleWhen: showCostValue,
        hint: '收入填写取得成本，支出填写处置价值。留空保留未知；核算币种自身按单位成本 1 处理。' },
      { key: 'costValueConfirmed', label: '确认成本核算价值', type: 'checkbox', section: 'more', lockedVisible: true, defaultValue: 'false', visibleWhen: (v) => showCostValue(v) && !!v.costValueInBase,
        hint: '金额、资产或发生时间改变后需重新确认；也可清空核算价值，以未知成本保存。' },
      { key: 'note', label: '备注', type: 'textarea', section: 'more' },
    ],
    toValues: (t) => ({
      costCurrency: t.costQuote?.baseCurrencyAssetId ?? '',
      costValueInBase: t.costQuote?.valueInBase ?? '',
      costValueConfirmed: t.costQuote?.valueInBase != null ? 'true' : 'false',
      date: t.date,
      time: t.time ?? '',
      timezone: t.timezone ?? currentTimezone(),
      type: t.type,
      category: t.category,
      amount: t.amountExpression || t.amount,
      assetId: t.assetId || defaultAssetId,
      accountId: t.accountId ?? defaultTransactionAccount(snap.accounts, snap.setting, t.type) ?? '',
      balanceTiming: t.balanceTiming ?? '',
      transferAssetId: t.transferAssetId ?? '',
      transferAccountId: t.transferAccountId ?? '',
      transferAmount: t.transferAmount ?? '',
      status: t.status ?? 'cleared',
      payeeId: t.payeeId ?? '',
      refundForId: t.refundForId ?? '',
      refundAppliedAmount: t.refundAppliedAmount ?? '',
      refundAllocationMode: t.refundAllocationMode ?? 'proportional',
      refundAllocationDrafts: JSON.stringify(Object.fromEntries(snap.refundAllocations
        .filter((row) => !row.isDeleted && row.refundTransactionId === t.id)
        .map((row) => [row.sourceSplitId ?? '__root__', row.amount]))),
      tagIds: t.tagIds?.join(',') ?? '',
      locationId: t.locationId ?? '',
      locationName: t.locationName ?? snap.transactionLocations.find((location) => location.id === t.locationId)?.name ?? '',
      latitude: t.latitude ?? '',
      longitude: t.longitude ?? '',
      locationAccuracyMeters: t.locationAccuracyMeters ?? '',
      description: t.description ?? '',
      merchant: t.merchant ?? '',
      orderNumber: t.orderNumber ?? '', trackingNumber: t.trackingNumber ?? '',
      invoiceNumber: t.invoiceNumber ?? '', invoiceCode: t.invoiceCode ?? '', invoiceDate: t.invoiceDate ?? '',
      note: t.note ?? '',
      attachmentDrafts: JSON.stringify(snap.attachments
        .filter((a) => !a.isDeleted && a.entityType === 'transaction' && a.entityId === t.id)
        .map((a) => ({
          id: a.id, fileName: a.fileName, mimeType: a.mimeType, note: a.note, sizeBytes: a.sizeBytes,
          sha256: a.sha256, thumbnailSha256: a.thumbnailSha256,
          thumbnailSizeBytes: a.thumbnailSizeBytes, thumbnailMimeType: a.thumbnailMimeType,
        } satisfies AttachmentDraft))),
    }),
    fromValues: (v, e, files) => {
      const txType = (expenseOnly ? 'expense' : v.type) as Transaction['type'];
      const parsedAmount = parseAmountExpression(v.amount || '', { trackSubsidy: txType === 'expense' || txType === 'income' });
      const transaction = {
      ...base(e),
      date: v.date,
      time: S(v.time),
      timezone: S(v.timezone),
      type: txType,
      category: v.category as Transaction['category'],
      amount: parsedAmount.ok ? parsedAmount.netAmount : D(v.amount || '0').abs().toString(),
      amountExpression: parsedAmount.ok ? parsedAmount.expression : undefined,
      grossAmount: parsedAmount.ok ? parsedAmount.grossAmount : undefined,
      subsidyAmount: parsedAmount.ok ? parsedAmount.subsidyAmount : undefined,
      assetId: v.assetId || defaultAssetId,
      accountId: usesAccounts ? S(v.accountId) : e?.accountId,
      balanceTiming: v.balanceTiming ? v.balanceTiming as Transaction['balanceTiming'] : undefined,
      balanceTimingAccountId: v.balanceTiming ? S(v.accountId) : undefined,
      transferAssetId: v.type === 'transfer' && usesAccounts ? S(v.transferAssetId) : undefined,
      transferAccountId: usesAccounts ? S(v.transferAccountId) : undefined,
      transferAmount: usesAccounts ? S(v.transferAmount) : undefined,
      status: usesAccounts ? ((v.status as Transaction['status']) || e?.status || 'cleared') : e?.status ?? 'cleared',
      reportingTreatment: e?.reportingTreatment,
      payeeId: S(v.payeeId),
      refundForId: S(v.refundForId),
      // Same asset: the amount is the offset, so never carry a second number into
      // the store — a stale 冲减 value here is what over-offset the original.
      refundAppliedAmount: refundNeedsSeparateOffset(v) ? S(v.refundAppliedAmount) : undefined,
      refundAppliedAssetId: e?.refundAppliedAssetId,
      refundAllocationMode: (v.refundAllocationMode as Transaction['refundAllocationMode']) || 'proportional',
      refundAllocationDrafts: (() => {
        try {
          const parsed = JSON.parse(v.refundAllocationDrafts || '{}') as Record<string, unknown>;
          return Object.entries(parsed)
            .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '')
            .map(([sourceSplitId, amount]) => ({ sourceSplitId: sourceSplitId === '__root__' ? undefined : sourceSplitId, amount }));
        } catch {
          return [];
        }
      })(),
      recordState: e?.recordState ?? 'active',
      voidedAt: e?.voidedAt,
      voidReason: e?.voidReason,
      tagIds: splitList(v.tagIds),
      locationId: S(v.locationId),
      locationName: S(v.locationName),
      latitude: S(v.latitude),
      longitude: S(v.longitude),
      locationAccuracyMeters: S(v.locationAccuracyMeters),
      description: S(v.description),
      merchant: S(v.merchant),
      orderNumber: S(v.orderNumber), trackingNumber: S(v.trackingNumber),
      invoiceNumber: S(v.invoiceNumber), invoiceCode: S(v.invoiceCode), invoiceDate: S(v.invoiceDate),
      note: S(v.note),
      attachmentDrafts: files?.attachmentDrafts ?? parseAttachmentDrafts(v.attachmentDrafts),
      } as TransactionFormValue;
      const baseId = costCurrency(v) ?? e?.costQuote?.baseCurrencyAssetId;
      if (baseId) {
        Object.assign(transaction, normalizeOccurrence(transaction));
        const fingerprint = transactionCostFingerprint(transaction, baseId);
        if (S(v.costValueInBase)) {
          if (v.costValueConfirmed !== 'true') throw new Error('请重新确认成本核算价值，或清空后以未知成本保存');
          const value = D(v.costValueInBase!).toString();
          transaction.costQuote = e?.costQuote?.dependencyFingerprint === fingerprint && e.costQuote.valueInBase === value
            ? e.costQuote : { baseCurrencyAssetId: baseId, valueInBase: value, source: 'manual', priceMarkIds: [], explanation: '用户确认日常交易核算价值', dependencyFingerprint: fingerprint };
        } else if (e?.costQuote) transaction.costQuote = { baseCurrencyAssetId: baseId, valueInBase: null, source: 'unknown', priceMarkIds: [], dependencyFingerprint: fingerprint };
      } else transaction.costQuote = e?.costQuote;
      return transaction;
    },
    validate: (v) => {
      if (v.invoiceDate && !isValidDay(v.invoiceDate)) return { invoiceDate: '开票日期无效' } as Record<string, string>;
      if (v.invoiceNumber && !/^(?:\d{8}|\d{20})$/.test(v.invoiceNumber.trim())) return { invoiceNumber: '发票号码应为 8 位或 20 位数字' } as Record<string, string>;
      if (v.invoiceCode && !/^(?:\d{10}|\d{12})$/.test(v.invoiceCode.trim())) return { invoiceCode: '发票代码应为 10 位或 12 位数字' } as Record<string, string>;
      if (v.costValueInBase) {
        try { if (!D(v.costValueInBase).isFinite() || D(v.costValueInBase).lt(0)) return { costValueInBase: '核算价值必须是非负数' }; }
        catch { return { costValueInBase: '核算价值必须是有效数字' }; }
        if (v.costValueConfirmed !== 'true') return { costValueConfirmed: '条件已变化，请重新确认核算价值或清空为未知' };
      }
      const txType = expenseOnly ? 'expense' : v.type;
      const parsedAmount = parseAmountExpression(v.amount || '', { trackSubsidy: txType === 'expense' || txType === 'income' });
      if (!parsedAmount.ok) return { amount: parsedAmount.error } as Record<string, string>;
      if (v.type === 'transfer' && usesAccounts && (!v.accountId || !v.transferAccountId)) return { accountId: '转账需要转出账户', transferAccountId: '转账需要转入账户' } as Record<string, string>;
      if (v.type === 'refund' && !v.refundForId) return { refundForId: '退款必须关联原支出' } as Record<string, string>;
      if (v.type === 'refund' && refundNeedsSeparateOffset(v) && v.refundAppliedAmount && !D(v.refundAppliedAmount).gt(0)) return { refundAppliedAmount: '冲减金额必须大于 0' } as Record<string, string>;
      if (v.type === 'refund' && options.refundRemaining !== undefined) {
        const key = refundNeedsSeparateOffset(v) ? 'refundAppliedAmount' : 'amount';
        const refundCompare = key === 'amount' ? parsedAmount.netAmount : v[key];
        if (refundCompare && D(refundCompare).gt(options.refundRemaining)) return { [key]: `退款金额不能超过剩余可退 ${options.refundRemaining}` } as Record<string, string>;
      }
      return undefined;
    },
  };
}

export function transactionSplitForm(snap: Snapshot): EntityFormSpec<TransactionSplit> {
  const txOptions = snap.transactions
    .filter((t) => !t.isDeleted && t.type !== 'transfer' && t.type !== 'adjustment')
    .map((t) => ({
      value: t.id,
      label: `${t.date} · ${t.description ?? t.merchant ?? t.category} · ${t.amount}`,
    }));
  return {
    title: '拆分明细',
    fields: [
      { key: 'transactionId', label: '原流水', type: 'select', options: txOptions, required: true },
      { key: 'category', label: '二级分类', type: 'category', half: true, options: categoryOptions(snap.categories, 'expense', { leafOnly: true, includeHidden: true }), ...categoryPickerPreference(snap), required: true },
      { key: 'amount', label: '金额', type: 'number', half: true, required: true,
        placeholder: '0.00，支持如 200-10-4',
        hint: (v) => amountExpressionHint(v.amount) },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (s) => ({ transactionId: s.transactionId, category: s.category, amount: s.amount, note: s.note ?? '' }),
    fromValues: (v, e) => {
      const parsed = parseAmountInput(v.amount, { allowZero: true });
      return ({
      ...base(e), transactionId: v.transactionId, category: v.category,
      amount: D(parsed.ok ? parsed.netAmount : v.amount || '0').abs().toString(), note: S(v.note),
    }) as TransactionSplit;
    },
    validate: (v) => {
      const parsed = parseAmountInput(v.amount);
      if (!parsed.ok) return { amount: parsed.error };
      return D(parsed.netAmount).gt(0) ? undefined : { amount: '拆分金额必须大于 0' };
    },
  };
}

export function budgetCategoryForm(snap: Snapshot, selectedMonth = currentDate().slice(0, 7)): EntityFormSpec<BudgetCategory> {
  const month = selectedMonth;
  const defaultAssetId = moduleCurrencyId(snap.setting, 'transaction');
  return {
    title: '分类预算',
    fields: [
      { key: 'month', label: '月份', type: 'month', half: true, defaultValue: month, placeholder: '2026-07', required: true },
      { key: 'category', label: '支出分类', type: 'category', half: true, allowParentSelection: true, options: categoryOptions(snap.categories, 'expense', { leafOnly: true, includeHidden: true }), ...categoryPickerPreference(snap), required: true, hint: '可选择一级分类汇总统计全部子分类，或选择具体二级分类。' },
      { key: 'plannedAmount', label: '预算金额', type: 'number', half: true, required: true,
        placeholder: '0.00，支持如 3000-500',
        hint: (v) => amountExpressionHint(v.plannedAmount) },
      { key: 'assetId', label: '预算币种', type: 'select', half: true, defaultValue: defaultAssetId, options: settlementOpts(snap, defaultAssetId), required: true },
      { key: 'rolloverMode', label: '结转方式', type: 'select', half: true, options: [
        { value: 'none', label: '不结转' },
        { value: 'positive_only', label: '仅结余结转' },
        { value: 'signed', label: '结余与超支都结转' },
      ] },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (b) => ({ month: b.month, category: b.category, plannedAmount: b.plannedAmount, assetId: b.assetId, rolloverMode: b.rolloverMode, note: b.note ?? '' }),
    fromValues: (v, e) => {
      const parsed = parseAmountInput(v.plannedAmount, { allowZero: true });
      return ({ ...base(e), month: v.month, category: v.category, plannedAmount: D(parsed.ok ? parsed.netAmount : v.plannedAmount || '0').abs().toString(), assetId: v.assetId, rolloverMode: (v.rolloverMode || 'none') as BudgetCategory['rolloverMode'], note: S(v.note) }) as BudgetCategory;
    },
    validate: (v) => {
      if (!/^\d{4}-\d{2}$/.test(v.month ?? '')) return { month: '月份格式应为 YYYY-MM' } as Record<string, string>;
      const parsed = parseAmountInput(v.plannedAmount);
      if (!parsed.ok) return { plannedAmount: parsed.error } as Record<string, string>;
      return D(parsed.netAmount).gt(0) ? undefined : { plannedAmount: '预算金额必须大于 0' } as Record<string, string>;
    },
  };
}

export function scheduledTransactionForm(snap: Snapshot, options: LedgerFormOptions = {}): EntityFormSpec<ScheduledTransaction> {
  const asOf = currentDate();
  const usesAccounts = options.usesAccounts ?? true;
  const defaultAssetId = defaultSettlementAssetId(snap);
  const accountFields: FieldDef[] = usesAccounts ? [
    { key: 'linkAccount', label: '关联资金账户（可选）', type: 'checkbox', half: true, defaultValue: 'false', visibleWhen: (v) => v.type !== 'transfer', hint: '不使用账户系统也可以保存和处理账单。' },
    { key: 'accountId', label: '账户', type: 'select', half: true, resetWhen: ['type'], options: (v) => directionAccountOpts(snap, v.type ?? 'expense'), allowEmpty: true, visibleWhen: (v) => v.linkAccount === 'true' || v.type === 'transfer' },
    { key: 'transferAssetId', label: '转入币种', type: 'select', half: true, defaultValue: defaultAssetId, options: settlementOpts(snap), allowEmpty: true, visibleWhen: (v) => v.type === 'transfer' },
    { key: 'transferAccountId', label: '转入账户', type: 'select', half: true, options: directionAccountOpts(snap, 'transfer'), allowEmpty: true, visibleWhen: (v) => v.type === 'transfer' },
    { key: 'transferAmount', label: '转入金额', type: 'number', half: true, visibleWhen: (v) => v.type === 'transfer' },
  ] : [];
  return {
    identityKind: 'scheduled_transaction',
    title: '账单计划',
    draftKey: '定期交易',
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'type', label: '登记流水类型', type: 'select', half: true, options: usesAccounts ? TX_TYPES_STANDARD : TX_TYPES_STANDARD.filter((t) => t.value !== 'transfer'), hint: '仅登记流水时使用。还款若已在消费时记账，可仅标记本期已处理，避免重复计入支出。' },
      { key: 'category', label: '二级分类', type: 'category', half: true, defaultValue: snap.categories.find((row) => row.id === 'uncategorized' && !row.isDeleted && row.isActive !== false)?.id, options: (v) => categoryOptions(snap.categories, v.type === 'income' ? 'income' : 'expense', { leafOnly: true, includeHidden: true }), ...categoryPickerPreference(snap) },
      { key: 'amount', label: '金额', type: 'number', half: true, required: true,
        placeholder: '0.00，支持如 200-10-4',
        hint: (v) => amountExpressionHint(v.amount, { inflow: v.type === 'income', fallback: '填写本次或每期计划金额；保存计划不会立即增加收支。' }) },
      { key: 'assetId', label: '币种', type: 'select', half: true, options: settlementOpts(snap), required: true },
      ...accountFields,
      ...payeeFields(snap),
      { key: 'frequency', label: '频率', type: 'select', half: true, defaultValue: 'monthly', options: [{ value: 'once', label: '仅一次' }, ...SCHEDULE_FREQ] },
      { key: 'anchorDate', label: '开始日期', type: 'date', half: true, defaultValue: asOf, required: true },
      { key: 'time', label: '生成时间', type: 'time', half: true, defaultValue: '09:00', section: 'more' },
      { key: 'timezone', label: '时区', type: 'text', half: true, defaultValue: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai', required: true, section: 'more', keepInMore: true },
      { key: 'anchorMode', label: '月度锚点', type: 'select', half: true, section: 'more', options: [
        { value: 'calendar_day', label: '固定日（月底自动取最后一天）' },
        { value: 'month_end', label: '始终使用月末' },
      ] },
      { key: 'limitMode', label: '计划期限', type: 'select', half: true, defaultValue: 'ongoing', visibleWhen: (v) => v.frequency !== 'once', options: [{ value: 'ongoing', label: '持续重复' }, { value: 'count', label: '固定期数（分期等）' }, { value: 'end_date', label: '指定结束日期' }] },
      { key: 'periodCount', label: '总期数', type: 'number', half: true, defaultValue: '12', visibleWhen: (v) => v.frequency !== 'once' && v.limitMode === 'count', required: true, hint: '含首期，1–600 期；月底日期自动调整。' },
      { key: 'endDate', label: '结束日期', type: 'date', half: true, visibleWhen: (v) => v.frequency !== 'once' && v.limitMode === 'end_date' },
      { key: 'autoCreate', label: '打开应用时自动补齐', type: 'checkbox', half: true, section: 'more', hint: '默认关闭。开启后会生成流水，并非自动付款；只做还款提醒时保持关闭。' },
      { key: 'catchUpPolicy', label: '漏记补齐', type: 'select', half: true, section: 'more', options: [
        { value: 'all', label: '补齐每一期' },
        { value: 'latest', label: '只生成最近一期' },
      ] },
      { key: 'status', label: '状态', type: 'select', half: true, options: SCHEDULE_STATUS },
      { key: 'description', label: '描述', type: 'text', half: true },
      { key: 'note', label: '备注', type: 'text', half: true },
    ],
    toValues: (s) => {
      const bounded = s.endDate && s.endDate !== s.anchorDate ? listScheduleOccurrences(s, { max: 601 }) : [];
      const periods = bounded.length > 0 && bounded.length <= 600 && bounded.at(-1)?.date === s.endDate ? String(bounded.length) : '';
      return {
        name: s.name, type: s.type, category: s.category, amount: s.amount, assetId: s.assetId || defaultAssetId, accountId: s.accountId ?? '', linkAccount: s.accountId ? 'true' : 'false',
        transferAssetId: s.transferAssetId ?? '', transferAccountId: s.transferAccountId ?? '', transferAmount: s.transferAmount ?? '',
        payeeId: s.payeeId ?? '', frequency: s.endDate === s.anchorDate ? 'once' : s.frequency, anchorDate: s.anchorDate, anchorMode: s.anchorMode,
        limitMode: periods ? 'count' : s.endDate ? 'end_date' : 'ongoing', periodCount: periods,
        time: s.time ?? '', timezone: s.timezone, endDate: s.endDate ?? '',
        autoCreate: s.autoCreate ? 'true' : 'false', catchUpPolicy: s.catchUpPolicy, status: s.status, merchant: s.merchant ?? '',
        description: s.description ?? '', note: s.note ?? '',
      };
    },
    fromValues: (v, e) => {
      const parsedAmount = parseAmountInput(v.amount, { allowZero: true });
      return ({
      ...base(e), name: v.name, type: v.type as ScheduledTransaction['type'], category: v.category,
      amount: D(parsedAmount.ok ? parsedAmount.netAmount : v.amount || '0').abs().toString(), assetId: v.assetId || defaultAssetId,
      accountId: usesAccounts && (v.linkAccount !== 'false' || v.type === 'transfer') ? S(v.accountId) : undefined,
      transferAssetId: v.type === 'transfer' && usesAccounts ? S(v.transferAssetId) : undefined,
      transferAccountId: usesAccounts ? S(v.transferAccountId) : undefined,
      transferAmount: usesAccounts ? S(v.transferAmount) : undefined,
      payeeId: S(v.payeeId), merchant: S(v.merchant), description: S(v.description),
      frequency: (v.frequency === 'once' ? 'daily' : v.frequency) as ScheduledTransaction['frequency'],
      anchorDate: v.anchorDate, anchorMode: (v.anchorMode || 'calendar_day') as ScheduledTransaction['anchorMode'],
      time: S(v.time), timezone: v.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
      endDate: v.frequency === 'once' ? v.anchorDate : v.limitMode === 'ongoing' ? undefined : v.limitMode === 'count'
        ? scheduleOccurrenceDate({ anchorDate: v.anchorDate ?? '', anchorMode: (v.anchorMode || 'calendar_day') as ScheduledTransaction['anchorMode'], frequency: v.frequency as ScheduledTransaction['frequency'] }, Number(v.periodCount) - 1)
        : S(v.endDate), autoCreate: v.autoCreate === 'true',
      catchUpPolicy: (v.catchUpPolicy || 'all') as ScheduledTransaction['catchUpPolicy'],
      status: v.status as ScheduledTransaction['status'], note: S(v.note),
    }) as ScheduledTransaction;
    },
    validate: (v) => {
      const errors: Record<string, string> = {};
      const anchorDate = v.anchorDate ?? '';
      const parsedAmount = parseAmountInput(v.amount);
      if (!parsedAmount.ok) errors.amount = parsedAmount.error;
      else if (!D(parsedAmount.netAmount).gt(0)) errors.amount = '金额必须大于 0';
      if (!isValidDay(anchorDate)) errors.anchorDate = '开始日期无效';
      if (v.frequency !== 'once' && v.limitMode === 'end_date' && (!v.endDate || !isValidDay(v.endDate) || v.endDate < anchorDate)) errors.endDate = '结束日期不能早于开始日期';
      if (v.frequency !== 'once' && v.limitMode === 'count' && (!Number.isInteger(Number(v.periodCount)) || Number(v.periodCount) < 1 || Number(v.periodCount) > 600)) errors.periodCount = '总期数应为 1–600 的整数';
      if (v.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v.time)) errors.time = '生成时间无效';
      try { new Intl.DateTimeFormat('en', { timeZone: v.timezone }).format(); } catch { errors.timezone = '请输入有效的 IANA 时区，例如 Asia/Shanghai'; }
      if (usesAccounts && v.type === 'transfer' && (!v.accountId || !v.transferAccountId)) {
        errors.accountId = '请选择转出账户';
        errors.transferAccountId = '请选择转入账户';
      }
      if (v.type !== 'transfer' && !v.category) errors.category = '请选择二级分类';
      return Object.keys(errors).length ? errors : undefined;
    },
  };
}

