import { ACCOUNT_KINDS } from '../account-fields.js';
import { D, isValidDay, type Asset, type Account, type Category, type DcaPlan, type Payee, type PriceMark, type TransactionLocation, type TransactionTag, type TransactionTemplate } from '@zichan/core';
import { amountExpressionHint, parseAmountInput } from '../form-number.js';
import type { Snapshot } from '../db/snapshot.js';
import type { EntityFormSpec, FieldDef } from '../ui/EntityFormModal.js';
import { categoryOptions } from '../transactionMeta.js';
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

export function assetForm(): EntityFormSpec<Asset> {
  return {
    title: '资产',
    fields: [
      { key: 'code', label: '代码', type: 'text', half: true, placeholder: 'BTC', required: true },
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'type', label: '类型', type: 'select', half: true, options: ASSET_TYPES, required: true },
      { key: 'decimals', label: '精度（小数位）', type: 'number', half: true, required: true },
      { key: 'symbol', label: '符号', type: 'text', half: true, placeholder: '£' },
      { key: 'isActive', label: '启用', type: 'checkbox', half: true },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (a) => ({ code: a.code, name: a.name, type: a.type, decimals: String(a.decimals), symbol: a.symbol ?? '', isActive: a.isActive ? 'true' : 'false', note: a.note ?? '' }),
    fromValues: (v, e) => ({ ...base(e), code: v.code, name: v.name, type: v.type as Asset['type'], decimals: Number(v.decimals) || 0, symbol: S(v.symbol), isActive: v.isActive === 'true', note: S(v.note) }) as Asset,
  };
}

export function accountForm(): EntityFormSpec<Account> {
  return {
    title: '账户',
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'kind', label: '类型', type: 'select', half: true, options: ACCOUNT_KINDS, required: true },
      { key: 'platform', label: '平台', type: 'text', half: true },
      { key: 'statementDay', label: '账单日（1-31）', type: 'number', half: true, visibleWhen: (v) => v.kind === 'credit_card', required: true },
      { key: 'paymentDueDay', label: '还款日（1-31）', type: 'number', half: true, visibleWhen: (v) => v.kind === 'credit_card', required: true },
      { key: 'creditLimit', label: '信用额度', type: 'number', half: true, visibleWhen: (v) => v.kind === 'credit_card' },
      { key: 'loanPrincipal', label: '贷款本金', type: 'number', half: true, visibleWhen: (v) => v.kind === 'loan' },
      { key: 'annualInterestRate', label: '年利率（%）', type: 'number', half: true, visibleWhen: (v) => v.kind === 'loan' },
      { key: 'loanStartDate', label: '开始日期', type: 'date', half: true, visibleWhen: (v) => v.kind === 'loan' },
      { key: 'loanEndDate', label: '结束日期', type: 'date', half: true, visibleWhen: (v) => v.kind === 'loan' },
      { key: 'isActive', label: '启用', type: 'checkbox', half: true, defaultValue: 'true' },
      { key: 'note', label: '备注', type: 'text', half: true },
    ],
    toValues: (a) => ({
      name: a.name,
      kind: a.kind,
      platform: a.platform ?? '',
      statementDay: a.statementDay === undefined ? '' : String(a.statementDay),
      paymentDueDay: a.paymentDueDay === undefined ? '' : String(a.paymentDueDay),
      creditLimit: a.creditLimit ?? '',
      loanPrincipal: a.loanPrincipal ?? '',
      annualInterestRate: a.annualInterestRate ?? '',
      loanStartDate: a.loanStartDate ?? '',
      loanEndDate: a.loanEndDate ?? '',
      isActive: a.isActive === false ? 'false' : 'true',
      note: a.note ?? '',
    }),
    fromValues: (v, e) => ({
      ...e, ...base(e),
      purpose: e ? e.purpose : 'funds',
      name: v.name,
      kind: v.kind as Account['kind'],
      platform: S(v.platform),
      statementDay: v.kind === 'credit_card' && S(v.statementDay) ? Number(v.statementDay) : undefined,
      paymentDueDay: v.kind === 'credit_card' && S(v.paymentDueDay) ? Number(v.paymentDueDay) : undefined,
      creditLimit: v.kind === 'credit_card' ? S(v.creditLimit) : undefined,
      loanPrincipal: v.kind === 'loan' ? S(v.loanPrincipal) : undefined,
      annualInterestRate: v.kind === 'loan' ? S(v.annualInterestRate) : undefined,
      loanStartDate: v.kind === 'loan' ? S(v.loanStartDate) : undefined,
      loanEndDate: v.kind === 'loan' ? S(v.loanEndDate) : undefined,
      isActive: v.isActive !== 'false',
      note: S(v.note),
    }) as Account,
  };
}

export function priceMarkForm(snap: Snapshot): EntityFormSpec<PriceMark> {
  const opts = assetOpts(snap);
  const asOf = currentDate();
  return {
    title: '价格',
    fields: [
      { key: 'assetId', label: '资产', type: 'select', half: true, options: opts, required: true },
      { key: 'quoteAssetId', label: '计价币种', type: 'select', half: true, options: settlementOpts(snap), required: true },
      { key: 'price', label: '价格', type: 'number', half: true, required: true },
      { key: 'date', label: '日期', type: 'date', half: true, defaultValue: asOf, required: true },
      { key: 'note', label: '备注', type: 'text', half: true },
    ],
    toValues: (m) => ({ assetId: m.assetId, quoteAssetId: m.quoteAssetId, price: m.price, date: m.date, note: m.note ?? '' }),
    fromValues: (v, e) => ({ ...base(e), assetId: v.assetId, quoteAssetId: v.quoteAssetId, price: v.price || '0', date: v.date, source: 'manual', note: S(v.note) }) as PriceMark,
    validate: (v) => D(v.price || '0').gt(0) ? undefined : { price: '价格必须大于 0' },
  };
}

export function dcaPlanForm(snap: Snapshot): EntityFormSpec<DcaPlan> {
  const asOf = currentDate();
  const investmentCurrencyId = moduleCurrencyId(snap.setting, 'investment');
  const targetAssetOpts = [...snap.assets.filter((a) => !a.isDeleted)]
    .sort((a, b) => Number(a.id === investmentCurrencyId) - Number(b.id === investmentCurrencyId)
      || Number(a.type === 'fiat') - Number(b.type === 'fiat'))
    .map((a) => ({ value: a.id, label: a.name && a.name !== a.code ? `${a.code} · ${a.name}` : a.code }));
  return {
    title: '定投计划',
    moreInitiallyOpen: false,
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, placeholder: '如 BTC 每周定投', required: true },
      { key: 'targetAssetId', label: '目标资产', type: 'select', half: true, options: targetAssetOpts, assetPresetOptions: true, required: true, hint: '下拉可直接启用常用加密/外币预设；基金或 ETF 可先点「新建资产」。' },
      { key: 'baseCurrencyAssetId', label: '投入币种', type: 'select', half: true, options: settlementOpts(snap, investmentCurrencyId), assetPresetOptions: true, defaultValue: investmentCurrencyId, required: true },
      { key: 'plannedAmount', label: '每期计划金额', type: 'number', half: true, required: true,
        placeholder: '0.00，支持如 1000-50',
        hint: (v) => amountExpressionHint(v.plannedAmount) },
      { key: 'frequency', label: '频率', type: 'select', half: true, defaultValue: 'monthly', options: DCA_FREQ },
      { key: 'anchorDate', label: '计划起始日', type: 'date', half: true, defaultValue: asOf, required: true },
      { key: 'status', label: '状态', type: 'select', half: true, defaultValue: 'active', options: DCA_STATUS },
      { key: 'anchorMode', label: '月度锚点', type: 'select', half: true, section: 'more', defaultValue: 'calendar_day', options: [
        { value: 'calendar_day', label: '固定日期（短月取月末）' },
        { value: 'month_end', label: '每月最后一天' },
      ] },
      { key: 'reminderDaysBefore', label: '提前提醒（天）', type: 'number', half: true, section: 'more', defaultValue: '3' },
      { key: 'timezone', label: '计划时区', type: 'text', half: true, section: 'more', defaultValue: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai', required: true },
      { key: 'defaultPath', label: '默认路径', type: 'text', half: true, section: 'more', placeholder: 'CNY → USDT → BTC' },
      { key: 'note', label: '备注', type: 'textarea', section: 'more' },
    ],
    toValues: (p) => ({
      name: p.name, targetAssetId: p.targetAssetId, baseCurrencyAssetId: p.baseCurrencyAssetId,
      plannedAmount: p.plannedAmount, frequency: p.frequency, status: p.status,
      anchorDate: p.anchorDate, anchorMode: p.anchorMode, timezone: p.timezone,
      reminderDaysBefore: p.reminderDaysBefore == null ? '3' : String(p.reminderDaysBefore),
      defaultPath: p.defaultPath ?? '', note: p.note ?? '',
    }),
    fromValues: (v, e) => {
      const parsedAmount = parseAmountInput(v.plannedAmount, { allowZero: true });
      return ({
      ...base(e), name: v.name, targetAssetId: v.targetAssetId, baseCurrencyAssetId: v.baseCurrencyAssetId,
      plannedAmount: parsedAmount.ok ? parsedAmount.netAmount : (v.plannedAmount || '0'), frequency: v.frequency as DcaPlan['frequency'],
      status: v.status as DcaPlan['status'], anchorDate: v.anchorDate,
      anchorMode: v.anchorMode as DcaPlan['anchorMode'], timezone: v.timezone,
      reminderDaysBefore: Number(v.reminderDaysBefore || 0), defaultPath: S(v.defaultPath), note: S(v.note),
    }) as DcaPlan;
    },
    validate: (v) => {
      const errors: Record<string, string> = {};
      if (v.targetAssetId && v.baseCurrencyAssetId && v.targetAssetId === v.baseCurrencyAssetId) {
        errors.targetAssetId = '目标资产与投入币种不能相同';
      }
      const parsedAmount = parseAmountInput(v.plannedAmount);
      if (!parsedAmount.ok) errors.plannedAmount = parsedAmount.error;
      else if (!D(parsedAmount.netAmount).gt(0)) errors.plannedAmount = '计划金额必须大于 0';
      if (!isValidDay(v.anchorDate || '')) errors.anchorDate = '计划起始日无效';
      try {
        new Intl.DateTimeFormat('en-CA', { timeZone: v.timezone || '' }).format(new Date());
      } catch {
        errors.timezone = '请输入有效的 IANA 时区，例如 Asia/Shanghai';
      }
      return Object.keys(errors).length > 0 ? errors : undefined;
    },
  };
}

export function categoryForm(snap?: Snapshot): EntityFormSpec<Category> {
  const parentOptions = snap ? categoryOptions(snap.categories, undefined, { parentsOnly: true }) : [];
  return {
    title: '收支分类',
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'type', label: '类型', type: 'select', half: true, options: CATEGORY_TYPES, required: true },
      { key: 'parentId', label: '父级分类', type: 'select', half: true, options: parentOptions, allowEmpty: true },
      { key: 'color', label: '颜色', type: 'color', half: true, placeholder: '#b63226' },
      { key: 'sortOrder', label: '排序', type: 'number', half: true, defaultValue: '100' },
      { key: 'budgetable', label: '纳入预算', type: 'checkbox', half: true },
      { key: 'isHidden', label: '在快速选择中隐藏', type: 'checkbox', half: true },
      { key: 'isActive', label: '启用', type: 'checkbox', half: true, defaultValue: 'true' },
      { key: 'icon', label: '图标', type: 'icon', categories: snap?.categories },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (c) => ({
      icon: c.icon ?? '', name: c.name, type: c.type, parentId: c.parentId ?? '', color: c.color ?? '', sortOrder: c.sortOrder == null ? '100' : String(c.sortOrder),
      budgetable: c.budgetable === false ? 'false' : 'true', isHidden: c.isHidden ? 'true' : 'false', isActive: c.isActive ? 'true' : 'false', note: c.note ?? '',
    }),
    fromValues: (v, e) => ({
      ...base(e), icon: v.icon || '', name: v.name, type: v.type as Category['type'], parentId: S(v.parentId), color: S(v.color),
      sortOrder: Number(v.sortOrder || 100), budgetable: v.budgetable === 'true',
      isHidden: v.isHidden === 'true', isActive: v.isActive !== 'false', note: S(v.note),
    }) as Category,
    validate: (v, existing) => {
      if (existing && v.parentId === existing.id) return { parentId: '分类不能把自己设为父级' } as Record<string, string>;
      // 防循环:新父级若沿现有父链上溯能回到自身,则会形成 A→B→A 死循环。
      if (snap && existing && v.parentId) {
        const seen = new Set<string>([existing.id]);
        let current = snap.categories.find((c) => c.id === v.parentId);
        while (current?.parentId) {
          if (seen.has(current.parentId)) return { parentId: '父级分类会形成循环引用' } as Record<string, string>;
          seen.add(current.id);
          current = snap.categories.find((c) => c.id === current?.parentId);
        }
      }
      const duplicate = snap?.categories.some((category) => category.id !== existing?.id && !category.isDeleted && category.type === v.type && (category.parentId ?? '') === (v.parentId ?? '') && category.name.trim().toLowerCase() === (v.name ?? '').trim().toLowerCase());
      return duplicate ? { name: '同一父级下已经存在同名分类' } as Record<string, string> : undefined;
    },
  };
}

export function transactionTagForm(): EntityFormSpec<TransactionTag> {
  return {
    identityKind: 'transaction_tag',
    title: '标签',
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'groupName', label: '分组', type: 'text', half: true, placeholder: '项目 / 人 / 地点 / 报销 / 游戏' },
      { key: 'color', label: '颜色', type: 'color', half: true, placeholder: '#14b8a6' },
      { key: 'sortOrder', label: '排序', type: 'number', half: true, defaultValue: '100' },
      { key: 'isActive', label: '启用', type: 'checkbox', half: true, defaultValue: 'true' },
      { key: 'note', label: '备注', type: 'textarea' },
    ],
    toValues: (t) => ({
      name: t.name, groupName: t.groupName ?? '', color: t.color ?? '', sortOrder: t.sortOrder == null ? '100' : String(t.sortOrder),
      isActive: t.isActive ? 'true' : 'false', note: t.note ?? '',
    }),
    fromValues: (v, e) => ({
      ...base(e), name: v.name, groupName: S(v.groupName), color: S(v.color),
      sortOrder: Number(v.sortOrder || 100), isActive: v.isActive !== 'false', note: S(v.note),
    }) as TransactionTag,
  };
}

export function transactionLocationForm(): EntityFormSpec<TransactionLocation> {
  return {
    title: '地点',
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'address', label: '地址文本', type: 'text', half: true },
      { key: 'latitude', label: '纬度', type: 'number', half: true },
      { key: 'longitude', label: '经度', type: 'number', half: true },
      { key: 'isActive', label: '启用', type: 'checkbox', half: true, defaultValue: 'true' },
      { key: 'note', label: '备注', type: 'textarea' },
    ],
    toValues: (l) => ({
      name: l.name, address: l.address ?? '', latitude: l.latitude ?? '', longitude: l.longitude ?? '',
      isActive: l.isActive ? 'true' : 'false', note: l.note ?? '',
    }),
    fromValues: (v, e) => ({
      ...base(e), name: v.name, address: S(v.address), latitude: S(v.latitude), longitude: S(v.longitude),
      isActive: v.isActive !== 'false', note: S(v.note),
    }) as TransactionLocation,
  };
}

export function transactionTemplateForm(snap: Snapshot, options: LedgerFormOptions = {}): EntityFormSpec<TransactionTemplate> {
  const usesAccounts = options.usesAccounts ?? true;
  const accountFields: FieldDef[] = usesAccounts
    ? [{ key: 'accountId', label: '默认账户', type: 'select', half: true, options: accountOpts(snap), allowEmpty: true }]
    : [];
  return {
    title: '交易模板',
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, placeholder: '午餐 / 房租 / 工资', required: true },
      { key: 'type', label: '类型', type: 'select', half: true, options: usesAccounts ? TX_TYPES_STANDARD : TX_TYPES_STANDARD.filter((t) => t.value !== 'transfer'), required: true },
      { key: 'category', label: '二级分类', type: 'category', half: true, options: (v) => categoryOptions(snap.categories, v.type === 'income' ? 'income' : 'expense', { leafOnly: true, includeHidden: true }), ...categoryPickerPreference(snap), required: true },
      { key: 'amount', label: '常用金额', type: 'number', half: true,
        placeholder: '0.00，支持如 20-1.37',
        hint: (v) => amountExpressionHint(v.amount, { inflow: v.type === 'income' }) },
      { key: 'assetId', label: '币种', type: 'select', half: true, defaultValue: defaultSettlementAssetId(snap), options: settlementOpts(snap), allowEmpty: true },
      ...accountFields,
      ...payeeFields(snap),
      { key: 'tagIds', label: '标签', type: 'tags', options: snap.transactionTags.filter((t) => !t.isDeleted).map((t) => ({ value: t.id, label: t.groupName ? `${t.groupName} / ${t.name}` : t.name, name: t.name, groupName: t.groupName, inactive: !t.isActive })) },
      { key: 'locationId', label: '地点', type: 'select', half: true, options: locationOpts(snap), allowEmpty: true },
      { key: 'description', label: '描述', type: 'text', half: true },
      { key: 'sortOrder', label: '排序', type: 'number', half: true, defaultValue: '100' },
      { key: 'isActive', label: '启用', type: 'checkbox', half: true, defaultValue: 'true' },
      { key: 'note', label: '备注', type: 'textarea' },
    ],
    toValues: (t) => ({
      name: t.name, type: t.type, category: t.category, amount: t.amount ?? '', assetId: t.assetId ?? '',
      accountId: t.accountId ?? '',
      payeeId: t.payeeId ?? '', tagIds: t.tagIds?.join(',') ?? '',
      locationId: t.locationId ?? '', merchant: t.merchant ?? '', description: t.description ?? '',
      sortOrder: t.sortOrder == null ? '100' : String(t.sortOrder), isActive: t.isActive ? 'true' : 'false',
      note: t.note ?? '',
    }),
    fromValues: (v, e) => {
      const parsedAmount = parseAmountInput(v.amount, { allowEmpty: true });
      return ({
      ...base(e), name: v.name, type: v.type as TransactionTemplate['type'], category: v.category,
      amount: parsedAmount.ok ? S(parsedAmount.netAmount) : S(v.amount), assetId: S(v.assetId), accountId: usesAccounts ? S(v.accountId) : undefined,
      payeeId: S(v.payeeId), tagIds: splitList(v.tagIds), locationId: S(v.locationId),
      merchant: S(v.merchant), description: S(v.description), sortOrder: Number(v.sortOrder || 100),
      isActive: v.isActive !== 'false', note: S(v.note),
    }) as TransactionTemplate;
    },
    validate: (v) => {
      if (!v.amount?.trim()) return undefined;
      const parsed = parseAmountInput(v.amount);
      if (!parsed.ok) return { amount: parsed.error };
      if (!D(parsed.netAmount).gt(0)) return { amount: '常用金额必须大于 0' };
      return undefined;
    },
  };
}

export function payeeForm(snap: Snapshot, options: LedgerFormOptions = {}): EntityFormSpec<Payee> {
  const usesAccounts = options.usesAccounts ?? true;
  return {
    identityKind: 'payee',
    title: '交易对象',
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'defaultCategory', label: '默认分类', type: 'category', half: true, options: categoryOptions(snap.categories, undefined, { leafOnly: true, includeHidden: true }), ...categoryPickerPreference(snap), allowEmpty: true },
      ...(usesAccounts ? [{ key: 'defaultAccountId', label: '默认账户', type: 'select', half: true, options: accountOpts(snap), allowEmpty: true } satisfies FieldDef] : []),
      { key: 'isActive', label: '启用', type: 'checkbox', half: true, defaultValue: 'true' },
      { key: 'icon', label: '图标', type: 'icon', iconKind: 'payee' },
      { key: 'aliases', label: '别名', type: 'text', half: true, placeholder: '逗号分隔' },
      { key: 'note', label: '备注', type: 'text', half: true },
    ],
    toValues: (p) => ({
      icon: p.icon ?? '', name: p.name, defaultCategory: p.defaultCategory ?? '', defaultAccountId: p.defaultAccountId ?? '',
      isActive: p.isActive ? 'true' : 'false', aliases: p.aliases?.join(', ') ?? '', note: p.note ?? '',
    }),
    fromValues: (v, e) => ({
      ...base(e), icon: v.icon || '', name: v.name, defaultCategory: S(v.defaultCategory), defaultAccountId: usesAccounts ? S(v.defaultAccountId) : undefined,
      isActive: v.isActive !== 'false', aliases: (v.aliases ?? '').split(',').map((x) => x.trim()).filter(Boolean),
      note: S(v.note),
    }) as Payee,
  };
}

