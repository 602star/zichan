import { ACCOUNT_KINDS } from './account-fields.js';
import { transactionFormFieldOptions } from './transactionFormPrefs.js';
import { recommendExpenseCategory } from './category-defaults.js';
import { readCategoryDefaultPreferences } from './category-default-preferences.js';
/**
 * Entity form specs — field definitions + value⇄entity mappers for the generic
 * EntityFormModal. Select options that depend on existing data take the snapshot.
 */
import {
  D, formatGameAccountLabel, formatGameSeasonLabel, normalizeOccurrence, parseAmountExpression, transactionCostFingerprint, isValidDay, localToday, newId, isLegacyExternalAccount, defaultTransactionAccount, accountBalanceTiming, scheduleOccurrenceDate, listScheduleOccurrences,
  parseFixedWorkspace, fixedLocationPath, FIXED_STATUS_LABELS, FIXED_EVENT_LABELS, fixedEventLabel,
  type Asset, type Account, type Attachment, type BudgetCategory, type Category, type DcaPlan,
  type PriceMark, type Game, type GameAccount, type GameSeason, type GameRecord, type GameCashflowMode, type GameCashflowRole, type FixedAsset,
  type FixedAssetCashflowMode, type FixedAssetCategory, type FixedAssetConsumable, type FixedAssetEvent, type FixedAssetGoal,
  type FixedAssetUsageLog, type FixedAssetUsageMetric, type Payee, type ScheduledTransaction,
  type Transaction, type TransactionLocation, type TransactionSplit, type TransactionTag, type TransactionTemplate,
} from '@zichan/core';
import { amountExpressionHint, parseAmountInput } from './form-number.js';
import type { Snapshot } from './db/snapshot.js';
import type { EntityFormSpec, FieldDef } from './ui/EntityFormModal.js';
import { categoryLabel, categoryOptions } from './transactionMeta.js';
import { moduleCurrencyId } from './currencyPreferences.js';
import type { AttachmentDraftData } from './db/attachment-storage.js';

/** trim to undefined for optional string fields */
const S = (v?: string) => (v && v.trim() !== '' ? v.trim() : undefined);

interface BaseFields {
  id: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  isDeleted: boolean;
  archivedAt?: string;
  archiveReason?: string;
  mergedIntoId?: string;
}
function base(existing?: unknown): BaseFields {
  const e = existing as BaseFields | undefined;
  return e
    ? {
      id: e.id,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
      version: e.version,
      isDeleted: e.isDeleted,
      archivedAt: e.archivedAt,
      archiveReason: e.archiveReason,
      mergedIntoId: e.mergedIntoId,
    }
    : { id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false };
}

// option helpers
const assetOpts = (s: Snapshot) => s.assets.filter((a) => !a.isDeleted).map((a) => ({ value: a.id, label: a.code }));
const accountOpts = (s: Snapshot) => s.accounts.filter((a) => !a.isDeleted && a.isActive !== false).map((a) => ({ value: a.id, label: a.name }));
const directionAccountOpts = (s: Snapshot, type: string) => {
  const selected = defaultTransactionAccount(s.accounts, s.setting, type);
  return s.accounts.filter((a) => !a.isDeleted && a.isActive !== false && !isLegacyExternalAccount(a))
    .sort((a, b) => Number(b.id === selected) - Number(a.id === selected)).map((a) => ({ value: a.id, label: a.name }));
};
function payeeFields(snap: Snapshot, key = 'payeeId', nameKey = 'merchant', extra: Partial<FieldDef> = {}): FieldDef[] {
  return [
    { key, label: '商家 / 平台', type: 'payee', payees: snap.payees, categories: snap.categories,
      relatedValueKeys: [nameKey], payeeBinding: { nameKey }, ...extra },
    { key: nameKey, label: '交易对象名称', type: 'text', hidden: true },
  ];
}
const locationOpts = (s: Snapshot) => s.transactionLocations.filter((l) => !l.isDeleted && l.isActive).map((l) => ({ value: l.id, name: l.name, label: l.address ? `${l.name} · ${l.address}` : l.name }));
const categoryPickerPreference = (s: Snapshot) => ({ categoryShowHiddenDefault: s.setting?.categoryPickerDefaultScope === 'all' });
/** Asset options with the settlement currency first, so new forms default to it. */
const settlementOpts = (s: Snapshot, preferredId = s.setting?.baseCurrencyAssetId) => {
  const baseId = preferredId;
  const all = s.assets.filter((a) => !a.isDeleted);
  return [...all]
    .sort((a, b) => (b.id === baseId ? 1 : 0) - (a.id === baseId ? 1 : 0))
    .map((a) => ({ value: a.id, label: a.code }));
};
const gameOpts = (s: Snapshot) => s.games.filter((g) => !g.isDeleted && g.isActive !== false && !g.mergedIntoId).map((g) => ({ value: g.id, label: g.name }));
const seasonOpts = (s: Snapshot, gameId?: string) => s.seasons.filter((x) => !x.isDeleted && !x.archivedAt && !x.mergedIntoId && (!gameId || x.gameId === gameId)).map((x) => ({ value: x.id, label: formatGameSeasonLabel(x) }));
const gameAccountOpts = (s: Snapshot, gameId?: string) => {
  const rows = s.gameAccounts.filter((a) => !a.isDeleted && !a.archivedAt && !a.mergedIntoId && a.status === 'active' && (!gameId || a.gameId === gameId));
  const multiServer = new Set(rows.map((a) => a.serverName?.trim()).filter(Boolean)).size > 1;
  return rows.map((a) => ({
    value: a.id,
    label: formatGameAccountLabel(a),
    groupName: multiServer ? (a.serverName?.trim() || '未分区服') : undefined,
  }));
};
const fixedCategoryOpts = (s: Snapshot, parentsOnly = false) => {
  const active = s.fixedAssetCategories.filter((category) => !category.isDeleted && category.isActive);
  const parentById = new Map(active.filter((category) => !category.parentId).map((category) => [category.id, category]));
  return active
    .filter((category) => parentsOnly ? !category.parentId : !!category.parentId)
    .map((category) => {
      const parent = category.parentId ? parentById.get(category.parentId) : undefined;
      const parentName = parent?.name;
      return {
        value: category.id,
        label: category.parentId ? `${parentName ?? '父级缺失'} / ${category.name}` : category.name,
        // 选择器分栏用结构字段；这里跟着 label 一起带上「父级缺失」占位符，
        // 两处口径才不会分叉。
        name: category.name,
        parentId: category.parentId,
        parentName: category.parentId ? parentName ?? '父级缺失' : undefined,
        icon: category.icon,
        color: category.color ?? parent?.color,
        parentIcon: parent?.icon,
        parentColor: parent?.color,
        hidden: category.isHidden,
      };
    });
};

const ASSET_TYPES = [
  { value: 'fiat', label: '法币' }, { value: 'stablecoin', label: '稳定币' },
  { value: 'crypto', label: '加密货币' }, { value: 'stock', label: '股票' },
  { value: 'fund', label: '基金 / ETF' }, { value: 'bond', label: '债券 / 固收' },
  { value: 'precious_metal', label: '贵金属' }, { value: 'game', label: '游戏货币' },
  { value: 'fixed', label: '物品资产' },
];

const REC_TYPES = [
  { value: 'buy_currency', label: '游戏币买入', groupName: '通货流转' },
  { value: 'sell_currency', label: '游戏币卖出', groupName: '通货流转' },
  { value: 'produce', label: '游戏币产出', groupName: '通货流转' },
  { value: 'consume', label: '游戏币消耗', groupName: '通货流转' },
  { value: 'buy_equipment', label: '装备买入', groupName: '装备与材料' },
  { value: 'sell_equipment', label: '装备卖出', groupName: '装备与材料' },
  { value: 'buy_material', label: '材料买入', groupName: '装备与材料' },
  { value: 'sell_material', label: '材料卖出', groupName: '装备与材料' },
  { value: 'account_cost', label: '账号成本', groupName: '账号与服务' },
  { value: 'sell_account', label: '账号卖出', groupName: '账号与服务' },
  { value: 'boosting_cost', label: '代练成本', groupName: '账号与服务' },
  { value: 'boosting_income', label: '代练 / 带车收入', groupName: '账号与服务' },
  { value: 'topup', label: '充值', groupName: '充值与杂项' },
  { value: 'season_pass', label: '月卡 / 战令', groupName: '充值与杂项' },
  { value: 'withdraw', label: '提现', groupName: '充值与杂项' },
  { value: 'fee', label: '手续费', groupName: '充值与杂项' },
  { value: 'other_expense', label: '其他支出', groupName: '充值与杂项' },
  { value: 'other_income', label: '其他收入', groupName: '充值与杂项' },
];
const FIXED_STATUS = Object.entries(FIXED_STATUS_LABELS).map(([value, label]) => ({ value, label }));
const FIXED_EVENTS = Object.entries(FIXED_EVENT_LABELS).map(([value, label]) => ({ value, label }));
const FIXED_USAGE_UNITS = [
  { value: 'count', label: '次数' }, { value: 'km', label: '公里' },
  { value: 'hour', label: '实际使用小时' }, { value: 'custom', label: '自定义单位' },
];
const FIXED_ENTRY_MODES = [{ value: 'increment', label: '每次增加量' }, { value: 'meter', label: '当前累计读数' }];
const GACC_STATUS = [{ value: 'active', label: '正常' }, { value: 'inactive', label: '停用' }, { value: 'sold', label: '出售' }, { value: 'banned', label: '封禁' }];
const SEASON_STATUS = [{ value: 'upcoming', label: '未开始' }, { value: 'active', label: '进行中' }, { value: 'ended', label: '已结束' }];
const CATEGORY_TYPES = [{ value: 'expense', label: '支出' }, { value: 'income', label: '收入' }];
const TX_TYPES_STANDARD = [{ value: 'expense', label: '支出' }, { value: 'income', label: '收入' }, { value: 'transfer', label: '转账' }];
const TX_TYPES = [...TX_TYPES_STANDARD, { value: 'refund', label: '退款' }];
const TX_TYPES_BASIC = TX_TYPES.filter((t) => t.value !== 'transfer');
const SCHEDULE_FREQ = [
  { value: 'daily', label: '每日' }, { value: 'weekly', label: '每周' },
  { value: 'monthly', label: '每月' }, { value: 'yearly', label: '每年' },
];
const SCHEDULE_STATUS = [{ value: 'active', label: '启用' }, { value: 'paused', label: '暂停' }];
const DCA_FREQ = [
  { value: 'daily', label: '每日' }, { value: 'weekly', label: '每周' },
  { value: 'monthly', label: '每月' }, { value: 'manual', label: '手动' },
];
const DCA_STATUS = [{ value: 'active', label: '启用' }, { value: 'paused', label: '暂停' }, { value: 'ended', label: '结束' }];

interface LedgerFormOptions {
  usesAccounts?: boolean;
  refundMode?: boolean;
  expenseOnly?: boolean;
  /**
   * What is still refundable on the original expense being refunded, in that
   * expense's own asset. The refund row is filtered out of a 支出-scoped page,
   * so the form cannot derive this from its snapshot alone.
   */
  refundRemaining?: string;
}

function defaultSettlementAssetId(snap: Snapshot): string {
  return moduleCurrencyId(snap.setting, 'transaction', settlementOpts(snap)[0]?.value ?? '');
}
function currentTime(): string {
  return new Date().toTimeString().slice(0, 5);
}
function currentDate(): string {
  return localToday();
}
function currentTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
function splitList(v?: string): string[] {
  return (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);
}
export interface AttachmentDraft extends AttachmentDraftData {}
export type TransactionFormValue = Transaction & {
  attachmentDrafts?: AttachmentDraft[];
  refundAllocationDrafts?: { sourceSplitId?: string; amount: string }[];
};
export type GameRecordFormValue = GameRecord & {
  itemTradeMode?: 'game_currency' | 'cash';
  gameCurrencyChoice?: string;
  priceKnowledge?: 'known' | 'unknown';
  settlementCashflowMode?: GameCashflowMode;
  settlementTransactionId?: string;
  settlementCategoryId?: string;
  settlementAccountId?: string;
  settlementMerchant?: string;
  settlementPayeeId?: string;
  feeCashflowMode?: GameCashflowMode;
  feeTransactionId?: string;
  feeCategoryId?: string;
  feeAccountId?: string;
  feeMerchant?: string;
  feePayeeId?: string;
};
export type FixedAssetFormValue = FixedAsset & {
  purchaseAmount?: string;
  purchaseAmountExpression?: string;
  cashflowMode?: FixedAssetCashflowMode;
  cashflowTransactionId?: string;
  cashflowSourceAmount?: string;
  cashflowCategory?: string;
  cashflowAccountId?: string;
  cashflowPayeeId?: string;
  cashflowMerchant?: string;
  cashflowDescription?: string;
  attachmentDrafts?: Array<AttachmentDraft & { role: Attachment['role'] }>;
};
export interface FixedCashflowFormFields {
  cashflowMode?: FixedAssetCashflowMode;
  cashflowTransactionId?: string;
  cashflowSourceAmount?: string;
  cashflowCategory?: string;
  cashflowAccountId?: string;
  cashflowPayeeId?: string;
  cashflowMerchant?: string;
  cashflowDescription?: string;
  cashflowReportingTreatment?: Transaction['reportingTreatment'];
}
export type FixedAssetEventFormValue = FixedAssetEvent & FixedCashflowFormFields & { includeComponents?: boolean };
export type FixedAssetConsumableFormValue = FixedAssetConsumable & FixedCashflowFormFields;
function parseAttachmentDrafts(v?: string): AttachmentDraft[] {
  try {
    const parsed = JSON.parse(v || '[]') as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is AttachmentDraft => !!x && typeof x === 'object' && typeof (x as AttachmentDraft).fileName === 'string')
      : [];
  } catch {
    return [];
  }
}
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

export function gameForm(): EntityFormSpec<Game> {
  return {
    title: '游戏',
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'platform', label: '平台', type: 'text', half: true },
      { key: 'serverName', label: '区服', type: 'text', half: true },
      { key: 'enableSeason', label: '启用赛季', type: 'checkbox', half: true },
      { key: 'isActive', label: '启用', type: 'checkbox', half: true, defaultValue: 'true' },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (g) => ({
      name: g.name, platform: g.platform ?? '', serverName: g.serverName ?? '',
      enableSeason: g.enableSeason ? 'true' : 'false', isActive: g.isActive !== false ? 'true' : 'false',
      note: g.note ?? '',
    }),
    fromValues: (v, e) => ({
      ...base(e), name: v.name, platform: S(v.platform), serverName: S(v.serverName),
      enableSeason: v.enableSeason === 'true', isActive: v.isActive !== 'false', note: S(v.note),
    }) as Game,
  };
}

export function gameAccountForm(snap: Snapshot, gameId?: string): EntityFormSpec<GameAccount> {
  return {
    identityKind: 'game_account',
    title: '游戏账号',
    fields: [
      { key: 'gameId', label: '游戏', type: 'select', half: true, options: gameOpts(snap), defaultValue: gameId, required: true },
      { key: 'accountName', label: '账号名称', type: 'text', half: true, required: true },
      { key: 'serverName', label: '区服', type: 'text', half: true },
      { key: 'characterName', label: '角色名', type: 'text', half: true },
      { key: 'status', label: '状态', type: 'select', half: true, options: GACC_STATUS },
      { key: 'note', label: '备注', type: 'text', half: true },
    ],
    toValues: (a) => ({ gameId: a.gameId, accountName: a.accountName, serverName: a.serverName ?? '', characterName: a.characterName ?? '', status: a.status, note: a.note ?? '' }),
    fromValues: (v, e) => ({ ...base(e), gameId: v.gameId, accountName: v.accountName, serverName: S(v.serverName), characterName: S(v.characterName), status: v.status as GameAccount['status'], note: S(v.note) }) as GameAccount,
  };
}

export function gameSeasonForm(snap: Snapshot, gameId?: string): EntityFormSpec<GameSeason> {
  const asOf = currentDate();
  return {
    identityKind: 'game_season',
    title: '游戏赛季',
    modalWidth: 680,
    fields: [
      { key: 'gameId', label: '游戏', type: 'select', half: true, options: gameOpts(snap), defaultValue: gameId, required: true },
      { key: 'name', label: '赛季名称', type: 'text', half: true, required: true },
      { key: 'seasonNo', label: '赛季编号', type: 'text', half: true, placeholder: '例如：S12 / SS12' },
      { key: 'status', label: '状态', type: 'select', half: true, options: SEASON_STATUS },
      { key: 'startDate', label: '开始日期', type: 'date', datePicker: 'calendar', half: true, defaultValue: asOf, required: true },
      { key: 'endDate', label: '结束日期', type: 'date', datePicker: 'calendar', half: true },
      { key: 'hours', label: '游戏时长（h）', type: 'number', half: true },
      { key: 'note', label: '备注', type: 'text', half: true },
    ],
    toValues: (s) => ({ gameId: s.gameId, name: s.name, seasonNo: s.seasonNo ?? '', status: s.status, startDate: s.startDate ?? '', endDate: s.endDate ?? '', hours: s.hours ?? '', note: s.note ?? '' }),
    fromValues: (v, e) => ({ ...base(e), gameId: v.gameId, name: v.name, seasonNo: S(v.seasonNo), status: v.status as GameSeason['status'], startDate: S(v.startDate), endDate: S(v.endDate), hours: S(v.hours), note: S(v.note) }) as GameSeason,
    validate: (v) => v.endDate && v.startDate && v.endDate < v.startDate ? { endDate: '结束日期不能早于开始日期' } : undefined,
  };
}

const GAME_CASHFLOW_MODES = [
  { value: 'create_transaction', label: '同时创建流水' },
  { value: 'linked_transaction', label: '关联已有流水' },
  { value: 'record_only', label: '仅登记，不影响资产' },
];
const GAME_INCOME_TYPES = new Set(['sell_currency', 'sell_equipment', 'sell_material', 'sell_account', 'boosting_income', 'withdraw', 'other_income']);
const GAME_EXPENSE_TYPES = new Set(['buy_currency', 'buy_equipment', 'buy_material', 'topup', 'season_pass', 'fee', 'account_cost', 'boosting_cost', 'other_expense']);
const GAME_CURRENCY_TYPES = new Set(['buy_currency', 'sell_currency', 'produce', 'consume']);
const GAME_ITEM_BUY_TYPES = new Set(['buy_equipment', 'buy_material']);
const GAME_ITEM_SALE_TYPES = new Set(['sell_equipment', 'sell_material']);
const GAME_ITEM_TRADE_TYPES = new Set([...GAME_ITEM_BUY_TYPES, ...GAME_ITEM_SALE_TYPES]);
const NEW_GAME_CURRENCY = '__new_game_currency__';
const gameUsesCurrency = (v: Record<string, string>) => GAME_CURRENCY_TYPES.has(v.recordType ?? '')
  || (GAME_ITEM_TRADE_TYPES.has(v.recordType ?? '') && v.itemTradeMode !== 'cash');
const gameHasSettlement = (v: Record<string, string>) => (GAME_EXPENSE_TYPES.has(v.recordType ?? '') || GAME_INCOME_TYPES.has(v.recordType ?? ''))
  && (!GAME_ITEM_TRADE_TYPES.has(v.recordType ?? '') || v.itemTradeMode === 'cash');
const gameShowsSettlement = (v: Record<string, string>) => gameHasSettlement(v) || !!v.settlementAmount;
const gameHasSettlementMoney = (v: Record<string, string>) => !!v.settlementAssetId && !!v.settlementAmount;
const gameShowsAttachedFee = (v: Record<string, string>) => v.recordType !== 'fee' || !!v.feeAmount;
const gameHasCashFee = (v: Record<string, string>) => !!v.feeAssetId && !!v.feeAmount;
const gameCanPrice = (v: Record<string, string>) => ['buy_currency', 'sell_currency'].includes(v.recordType ?? '')
  || (GAME_ITEM_TRADE_TYPES.has(v.recordType ?? '') && v.itemTradeMode !== 'cash');
const gameUsesManualRate = (v: Record<string, string>) => gameCanPrice(v)
  && !(['buy_currency', 'sell_currency'].includes(v.recordType ?? '') && gameHasSettlementMoney(v));
const gameCurrencyNameOf = (v: Record<string, string>) => v.gameCurrencyChoice && v.gameCurrencyChoice !== NEW_GAME_CURRENCY
  ? v.gameCurrencyChoice : v.gameCurrencyName?.trim() || '';
const gameDraftRateSummary = (v: Record<string, string>, snap: Snapshot): string | undefined => {
  try {
    const quantity = D(v.gameCurrencyAmount || 0);
    if (!gameCanPrice(v) || !quantity.gt(0)) return undefined;
    const derived = !gameUsesManualRate(v);
    const parsedSettlement = parseAmountInput(v.settlementAmount, { allowEmpty: true });
    if (!parsedSettlement.ok) return undefined;
    const settlement = D(parsedSettlement.netAmount || 0);
    if (derived && !settlement.gt(0)) return undefined;
    const rate = derived ? quantity.div(settlement) : D(v.manualRate || 0);
    const assetId = derived ? v.settlementAssetId : v.rateAssetId;
    if (!rate.gt(0) || !assetId) return undefined;
    const code = snap.assets.find((asset) => asset.id === assetId)?.code ?? '计价币种';
    const unit = code === 'CNY' ? '元' : code;
    const currency = gameCurrencyNameOf(v) || '游戏币';
    const value = derived ? settlement : quantity.div(rate);
    const fee = D(v.gameCurrencyFeeAmount || 0);
    const netQuantity = v.recordType === 'buy_currency' || (v.recordType === 'sell_currency' && v.sellCurrencyFeeMode === 'included')
      ? quantity.minus(fee) : quantity.plus(fee);
    const netLabel = v.recordType === 'buy_currency' ? '到账汇率'
      : v.sellCurrencyFeeMode === 'included' ? '扣费后兑换汇率' : '实际扣币汇率';
    const net = derived && fee.gt(0) && netQuantity.gt(0) ? `；${netLabel}：1 ${unit} ≈ ${netQuantity.div(settlement).toString()} ${currency}` : '';
    const feeExplanation = v.recordType === 'sell_currency' && fee.gt(0)
      ? v.sellCurrencyFeeMode === 'included' ? '；手续费包含在卖出数量内' : '；手续费另从余额扣除'
      : '';
    return `成交汇率：1 ${unit} ≈ ${rate.toString()} ${currency}${net}${feeExplanation}；本次 ${value.toString()} ${unit}${derived ? '（按实际收支自动计算）' : '（估值，不产生现实流水）'}。`;
  } catch { return undefined; }
};
const gameSettlementCategory = (recordType?: string) => GAME_INCOME_TYPES.has(recordType ?? '')
  ? 'other_income' : recordType === 'fee' ? 'bank_fee' : 'games';

function gameCashflowTransactionOptions(snap: Snapshot, values: Record<string, string>, role: GameCashflowRole) {
  const recordType = values.recordType ?? '';
  const expectedType = role === 'fee' || GAME_EXPENSE_TYPES.has(recordType) ? 'expense'
    : GAME_INCOME_TYPES.has(recordType) ? 'income'
      : '';
  const assetId = role === 'fee' ? values.feeAssetId : values.settlementAssetId;
  const amount = role === 'fee' ? values.feeAmount : values.settlementAmount;
  const amountMatches = (candidate: string) => {
    if (!amount) return true;
    try {
      const parsedAmount = parseAmountInput(amount);
      return parsedAmount.ok && D(candidate).eq(parsedAmount.netAmount);
    } catch {
      return false;
    }
  };
  return snap.transactions
    .filter((transaction) =>
      !transaction.isDeleted
      && transaction.recordState !== 'voided'
      && transaction.type === expectedType
      && (!assetId || transaction.assetId === assetId)
      && amountMatches(transaction.amount))
    .map((transaction) => ({
      value: transaction.id,
      label: `${transaction.date} · ${transaction.description ?? transaction.merchant ?? categoryLabel(transaction.category, snap.categories)} · ${transaction.amount} ${snap.assets.find((asset) => asset.id === transaction.assetId)?.code ?? ''}`,
    }));
}

function gameCashflowFormValues(snap: Snapshot, record: GameRecord, role: GameCashflowRole) {
  const link = snap.gameCashflowLinks.find((row) => !row.isDeleted && row.gameRecordId === record.id && row.role === role);
  const transaction = snap.transactions.find((row) => row.id === link?.transactionId);
  return {
    mode: link?.ownership === 'created' ? 'create_transaction' : link ? 'linked_transaction' : 'record_only',
    transactionId: link?.transactionId ?? '',
    categoryId: transaction?.category ?? '',
    accountId: transaction?.accountId ?? '',
    merchant: transaction?.merchant ?? '',
    payeeId: transaction?.payeeId ?? '',
  };
}

function defaultGameRecordDate(snap: Snapshot, season: GameSeason | undefined, fallback: string): string {
  if (!season) return fallback;
  const start = season.startDate && isValidDay(season.startDate) ? season.startDate : undefined;
  const end = season.endDate && isValidDay(season.endDate) ? season.endDate : undefined;
  if (end && fallback > end) return start && end < start ? start : end;
  if (start && fallback < start) return start;
  if (season.status === 'ended' && !end) {
    const latestRecordDate = snap.gameRecords
      .filter((row) => !row.isDeleted && row.seasonId === season.id && isValidDay(row.date))
      .map((row) => row.date)
      .sort()
      .at(-1);
    if (latestRecordDate) return latestRecordDate;
    if (start) return start;
  }
  return fallback;
}

export function gameRecordForm(snap: Snapshot, context: { gameId?: string; seasonId?: string; gameAccountId?: string } = {}): EntityFormSpec<GameRecordFormValue> {
  const asOf = currentDate();
  const usesAccounts = (snap.setting?.ledgerMode ?? 'spending') !== 'spending';
  const defaultCurrencyId = moduleCurrencyId(snap.setting, 'game') || settlementOpts(snap)[0]?.value || '';
  const initialSeason = context.seasonId ? snap.seasons.find((row) => row.id === context.seasonId) : undefined;
  const defaultDate = defaultGameRecordDate(snap, initialSeason, asOf);
  const currencyNames = (gameId?: string) => {
    const names = new Map<string, string>();
    for (const record of snap.gameRecords.filter((row) => !row.isDeleted && row.gameId === gameId)) {
      const name = record.gameCurrencyName?.trim().normalize('NFKC');
      if (name && !names.has(name.toLocaleLowerCase())) names.set(name.toLocaleLowerCase(), name);
    }
    return [...names.values()].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  };
  const initialCurrencyChoice = currencyNames(context.gameId)[0] ?? NEW_GAME_CURRENCY;
  return {
    title: '游戏记录',
    draftKey: `game-record:${context.gameId ?? 'any'}:${context.seasonId ?? 'unassigned'}`,
    confirmNewDraft: true,
    modalWidth: 900,
    refreshDefaults: (values, manual) => values.saleProceedsMode && !manual.has('itemTradeMode')
      ? { ...values, itemTradeMode: values.saleProceedsMode }
      : values,
    summary: (values) => {
      const description = GAME_ITEM_TRADE_TYPES.has(values.recordType ?? '') && values.itemTradeMode !== 'cash'
      ? GAME_ITEM_BUY_TYPES.has(values.recordType ?? '')
        ? '买装备或材料花费游戏通货，只减少参考余额，不重复计入现金支出。'
        : '卖装备或材料获得游戏通货，只增加参考余额；之后用“游戏币卖出”记录变现。'
      : GAME_ITEM_TRADE_TYPES.has(values.recordType ?? '')
        ? GAME_ITEM_BUY_TYPES.has(values.recordType ?? '')
          ? '直接付款计入赛季支出，不改变游戏币余额。'
          : '直接收款计入赛季收入，不改变游戏币余额。'
      : values.recordType === 'produce' || values.recordType === 'consume'
      ? '游戏币数量只影响赛季参考余额，不直接计入实际收支。'
      : GAME_CURRENCY_TYPES.has(values.recordType ?? '')
        ? '游戏币数量用于参考余额；实际收支金额用于赛季收益，并可同步创建流水。'
      : values.recordType === 'withdraw'
        ? '仅用于记录未在“游戏币卖出”中确认的平台提现到账；若卖币时已填写实际收款金额，提现时无需重复记收入（只需记“手续费”）。'
      : gameHasSettlement(values)
        ? '填写实际收支金额即可，无需登记游戏币数量。'
        : undefined;
      return [description, gameDraftRateSummary(values, snap)].filter(Boolean).join(' ') || undefined;
    },
    onFieldChange: (values, key, manual) => {
      if (key === 'gameId') {
        const choice = currencyNames(values.gameId)[0] ?? NEW_GAME_CURRENCY;
        return { ...values, gameCurrencyChoice: choice, gameCurrencyName: choice === NEW_GAME_CURRENCY ? '' : choice };
      }
      if (key === 'seasonId') {
        if (manual.has('date')) return values;
        const nextSeason = values.seasonId ? snap.seasons.find((row) => row.id === values.seasonId) : undefined;
        return { ...values, date: defaultGameRecordDate(snap, nextSeason, asOf) };
      }
      if (key === 'gameCurrencyChoice') return { ...values, gameCurrencyName: values.gameCurrencyChoice === NEW_GAME_CURRENCY ? '' : values.gameCurrencyChoice ?? '' };
      if (key === 'priceKnowledge') return values.priceKnowledge === 'unknown'
        ? { ...values, manualRate: '', rateAssetId: '' } : values;
      if (key === 'itemTradeMode') {
        return values.itemTradeMode === 'cash'
          ? { ...values, settlementAssetId: values.settlementAssetId || defaultCurrencyId, gameCurrencyName: '', gameCurrencyAmount: '', gameCurrencyFeeAmount: '', manualRate: '', rateAssetId: '', priceKnowledge: 'known' }
          : { ...values, settlementAssetId: '', settlementAmount: '', settlementTransactionId: '' };
      }
      if (key !== 'recordType') return values;
      let next = values;
      if (!gameUsesCurrency(values)) {
        next = { ...next, gameCurrencyName: '', gameCurrencyAmount: '', gameCurrencyFeeAmount: '', manualRate: '', rateAssetId: '', priceKnowledge: 'known' };
      }
      if (!gameHasSettlement(values)) {
        next = { ...next, settlementAssetId: '', settlementAmount: '', settlementTransactionId: '' };
      } else if (!next.settlementAssetId && defaultCurrencyId) {
        next = { ...next, settlementAssetId: defaultCurrencyId };
      }
      if (values.recordType === 'fee') {
        next = { ...next, feeAssetId: '', feeAmount: '', feeTransactionId: '' };
      } else if (!next.feeAssetId && defaultCurrencyId) {
        next = { ...next, feeAssetId: defaultCurrencyId };
      }
      if (values.recordType !== 'sell_currency') next = { ...next, sellCurrencyFeeMode: '' };
      const options = categoryOptions(snap.categories, GAME_INCOME_TYPES.has(values.recordType ?? '') ? 'income' : 'expense', { leafOnly: true, includeHidden: true });
      const current = next.settlementCategoryId;
      if (manual.has('settlementCategoryId') && options.some((option) => option.value === current)) return next;
      const suggested = gameSettlementCategory(values.recordType);
      return { ...next, settlementCategoryId: options.some((option) => option.value === suggested) ? suggested : '' };
    },
    fields: [
      { key: 'date', label: '日期', type: 'date', half: true, defaultValue: defaultDate, required: true },
      { key: 'recordType', label: '记录类型', type: 'select', half: true, options: REC_TYPES, required: true },
      { key: 'gameId', label: '游戏', type: 'select', half: true, options: gameOpts(snap), defaultValue: context.gameId, required: true },
      { key: 'seasonId', defaultValue: context.seasonId, resetWhen: ['gameId'], hint: '留空的记录可在“未分配赛季”中查看和补归属。', label: '赛季', type: 'select', half: true, options: (v) => seasonOpts(snap, v.gameId), allowEmpty: true },
      { key: 'gameAccountId', defaultValue: context.gameAccountId, resetWhen: ['gameId'], label: '账号（可选）', type: 'select', half: true, options: (v) => gameAccountOpts(snap, v.gameId), allowEmpty: true },
      { key: 'itemTradeMode', label: '装备／材料交易方式', type: 'select', half: true, defaultValue: 'game_currency', options: (v) => [{ value: 'game_currency', label: GAME_ITEM_BUY_TYPES.has(v.recordType ?? '') ? '使用游戏通货' : '获得游戏通货' }, { value: 'cash', label: GAME_ITEM_BUY_TYPES.has(v.recordType ?? '') ? '直接付款' : '直接收款' }], visibleWhen: (v) => GAME_ITEM_TRADE_TYPES.has(v.recordType ?? '') },
      { key: 'gameCurrencyChoice', label: '游戏币名称', type: 'select', half: true, defaultValue: initialCurrencyChoice,
        options: (v) => [...currencyNames(v.gameId).map((name) => ({ value: name, label: name })), { value: NEW_GAME_CURRENCY, label: '+ 新增游戏币名称' }],
        visibleWhen: gameUsesCurrency, required: true },
      { key: 'gameCurrencyName', label: '新游戏币名称', type: 'text', half: true, placeholder: '例如：初火', required: true,
        visibleWhen: (v) => gameUsesCurrency(v) && (!v.gameCurrencyChoice || v.gameCurrencyChoice === NEW_GAME_CURRENCY) },
      { key: 'gameCurrencyAmount', label: '游戏币数量', type: 'number', half: true, required: true, visibleWhen: gameUsesCurrency },
      { key: 'gameCurrencyFeeAmount', label: '游戏币手续费（可选）', type: 'number', half: true, hint: '买币时从到账数量扣除；卖币时选择包含在卖出数量中或额外扣除。不产生现实资金流水。', visibleWhen: (v) => gameUsesCurrency(v) || !!v.gameCurrencyFeeAmount },
      { key: 'sellCurrencyFeeMode', label: '卖币手续费扣除方式', type: 'select', half: true, defaultValue: 'included',
        options: [{ value: 'included', label: '包含在卖出数量中' }, { value: 'extra', label: '额外从游戏币余额扣除' }],
        visibleWhen: (v) => v.recordType === 'sell_currency' && !!v.gameCurrencyFeeAmount },
      { key: 'priceKnowledge', label: '历史价格', type: 'select', half: true, defaultValue: 'known',
        options: [{ value: 'known', label: '填写当时汇率' }, { value: 'unknown', label: '仅补记数量，价格未知' }],
        visibleWhen: gameUsesManualRate },
      { key: 'manualRate', label: '当时汇率：1 计价币种可换游戏币', type: 'number', half: true, required: true, hint: '例如 1 元＝2 通货、100 通货估值 50 元。估值不产生现实资金流水。', visibleWhen: (v) => gameUsesManualRate(v) && v.priceKnowledge !== 'unknown' },
      { key: 'rateAssetId', label: '汇率计价币种', type: 'select', half: true, required: true, allowEmpty: true, defaultValue: defaultCurrencyId, options: settlementOpts(snap, moduleCurrencyId(snap.setting, 'game')), visibleWhen: (v) => gameUsesManualRate(v) && v.priceKnowledge !== 'unknown' },
      { key: 'settlementAssetId', label: '实际收支币种', type: 'select', half: true, allowEmpty: true, defaultValue: defaultCurrencyId, options: settlementOpts(snap, moduleCurrencyId(snap.setting, 'game')), visibleWhen: gameShowsSettlement },
      { key: 'settlementAmount', label: '实际收支金额', type: 'number', half: true, visibleWhen: gameShowsSettlement,
        placeholder: '0.00，支持如 200-10-4',
        hint: (v) => amountExpressionHint(v.settlementAmount, {
          inflow: ['sell_currency', 'sell_equipment', 'sell_material', 'sell_account', 'boosting_income', 'withdraw'].includes(v.recordType ?? ''),
        }) },
      { key: 'settlementCashflowMode', label: '收支资金处理', type: 'select', half: true, options: GAME_CASHFLOW_MODES, defaultValue: 'create_transaction', visibleWhen: (v) => gameShowsSettlement(v) && gameHasSettlementMoney(v) },
      {
        key: 'settlementTransactionId', label: '关联结算流水', type: 'select',
        options: (values) => gameCashflowTransactionOptions(snap, values, 'settlement'), allowEmpty: true,
        visibleWhen: (values) => gameHasSettlementMoney(values) && values.settlementCashflowMode === 'linked_transaction',
      },
      {
        key: 'settlementCategoryId', label: '结算流水分类', type: 'category', half: true, defaultValue: 'games',
        options: (values) => categoryOptions(snap.categories, GAME_INCOME_TYPES.has(values.recordType ?? '') ? 'income' : 'expense', { leafOnly: true, includeHidden: true }),
        ...categoryPickerPreference(snap),
        visibleWhen: (values) => gameHasSettlementMoney(values) && values.settlementCashflowMode === 'create_transaction',
      },
      {
        key: 'settlementAccountId', label: '结算账户', type: 'select', half: true, resetWhen: ['recordType'],
        options: (v) => directionAccountOpts(snap, GAME_INCOME_TYPES.has(v.recordType ?? '') ? 'income' : 'expense'), allowEmpty: !usesAccounts, required: usesAccounts,
        visibleWhen: (values) => usesAccounts && gameHasSettlementMoney(values) && values.settlementCashflowMode === 'create_transaction',
      },
      ...payeeFields(snap, 'settlementPayeeId', 'settlementMerchant', { label: '结算商家 / 平台', section: 'more', payeeBinding: { nameKey: 'settlementMerchant', categoryKey: 'settlementCategoryId', type: (v) => GAME_INCOME_TYPES.has(v.recordType ?? '') ? 'income' : 'expense' }, visibleWhen: (values) => gameHasSettlementMoney(values) && values.settlementCashflowMode === 'create_transaction' }),
      { key: 'feeAssetId', label: '现实手续费币种（可选）', type: 'select', half: true, defaultValue: defaultCurrencyId, options: settlementOpts(snap, moduleCurrencyId(snap.setting, 'game')), allowEmpty: true, visibleWhen: gameShowsAttachedFee },
      { key: 'feeAmount', label: '现实手续费金额（可选）', type: 'number', half: true, visibleWhen: gameShowsAttachedFee,
        placeholder: '0.00，支持如 10+4',
        hint: (v) => amountExpressionHint(v.feeAmount) },
      { key: 'feeCashflowMode', label: '手续费资金处理', type: 'select', half: true, options: GAME_CASHFLOW_MODES, defaultValue: 'create_transaction', visibleWhen: (v) => gameShowsAttachedFee(v) && gameHasCashFee(v) },
      {
        key: 'feeTransactionId', label: '关联手续费流水', type: 'select',
        options: (values) => gameCashflowTransactionOptions(snap, values, 'fee'), allowEmpty: true,
        visibleWhen: (values) => gameHasCashFee(values) && values.feeCashflowMode === 'linked_transaction',
      },
      {
        key: 'feeCategoryId', label: '手续费分类', type: 'category', half: true, defaultValue: 'bank_fee',
        options: categoryOptions(snap.categories, 'expense', { leafOnly: true, includeHidden: true }),
        ...categoryPickerPreference(snap),
        visibleWhen: (values) => gameHasCashFee(values) && values.feeCashflowMode === 'create_transaction',
      },
      {
        key: 'feeAccountId', label: '手续费账户', type: 'select', half: true,
        options: directionAccountOpts(snap, 'expense'), allowEmpty: !usesAccounts, required: usesAccounts,
        visibleWhen: (values) => usesAccounts && gameHasCashFee(values) && values.feeCashflowMode === 'create_transaction',
      },
      ...payeeFields(snap, 'feePayeeId', 'feeMerchant', { label: '手续费商家 / 平台', section: 'more', payeeBinding: { nameKey: 'feeMerchant', categoryKey: 'feeCategoryId', type: 'expense' }, visibleWhen: (values) => gameHasCashFee(values) && values.feeCashflowMode === 'create_transaction' }),
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (record) => {
      const settlement = gameCashflowFormValues(snap, record, 'settlement');
      const fee = gameCashflowFormValues(snap, record, 'fee');
      const itemTradeMode = GAME_ITEM_TRADE_TYPES.has(record.recordType) && record.settlementAmount && !record.gameCurrencyAmount ? 'cash' : 'game_currency';
      return {
        date: record.date, recordType: record.recordType, gameId: record.gameId,
        seasonId: record.seasonId ?? '', gameAccountId: record.gameAccountId ?? '',
        itemTradeMode,
        gameCurrencyChoice: currencyNames(record.gameId).find((name) => name.toLocaleLowerCase() === record.gameCurrencyName?.trim().normalize('NFKC').toLocaleLowerCase()) ?? NEW_GAME_CURRENCY,
        gameCurrencyName: record.gameCurrencyName ?? '', gameCurrencyAmount: record.gameCurrencyAmount ?? '', gameCurrencyFeeAmount: record.gameCurrencyFeeAmount ?? '',
        sellCurrencyFeeMode: record.sellCurrencyFeeMode ?? (record.recordType === 'sell_currency' && record.gameCurrencyFeeAmount ? 'extra' : 'included'),
        priceKnowledge: record.manualRate || (record.settlementAmount && record.gameCurrencyAmount) ? 'known' : 'unknown',
        manualRate: record.manualRate ?? '', rateAssetId: record.rateAssetId ?? defaultCurrencyId,
        settlementAssetId: record.settlementAssetId ?? (gameHasSettlement({ recordType: record.recordType, itemTradeMode }) ? defaultCurrencyId : ''), settlementAmount: record.settlementAmountExpression || record.settlementAmount || '',
        settlementCashflowMode: record.settlementCashflowMode ?? settlement.mode,
        settlementTransactionId: record.settlementTransactionId ?? settlement.transactionId,
        settlementCategoryId: record.settlementCategoryId ?? settlement.categoryId,
        settlementAccountId: record.settlementAccountId ?? settlement.accountId,
        settlementMerchant: record.settlementMerchant ?? settlement.merchant,
        settlementPayeeId: record.settlementPayeeId ?? settlement.payeeId,
        feeAssetId: record.feeAssetId ?? (record.recordType !== 'fee' ? defaultCurrencyId : ''), feeAmount: record.feeAmountExpression || record.feeAmount || '',
        feeCashflowMode: record.feeCashflowMode ?? fee.mode,
        feeTransactionId: record.feeTransactionId ?? fee.transactionId,
        feeCategoryId: record.feeCategoryId ?? fee.categoryId,
        feeAccountId: record.feeAccountId ?? fee.accountId,
        feeMerchant: record.feeMerchant ?? fee.merchant,
        feePayeeId: record.feePayeeId ?? fee.payeeId,
        note: record.note ?? '',
      };
    },
    fromValues: (v, e) => {
      const parsedSettlement = parseAmountInput(v.settlementAmount, { allowEmpty: true });
      const settlementAmount = parsedSettlement.ok ? S(parsedSettlement.netAmount) : S(v.settlementAmount);
      const parsedFee = parseAmountInput(v.feeAmount, { allowEmpty: true });
      const feeAmount = parsedFee.ok ? S(parsedFee.netAmount) : S(v.feeAmount);
      return ({
      ...base(e), date: v.date, recordType: v.recordType as GameRecord['recordType'], gameId: v.gameId,
      seasonId: v.seasonId || '', gameAccountId: v.gameAccountId || '', gameCurrencyName: gameUsesCurrency(v) ? S(gameCurrencyNameOf(v).normalize('NFKC')) : undefined,
      gameCurrencyAmount: S(v.gameCurrencyAmount), gameCurrencyFeeAmount: S(v.gameCurrencyFeeAmount),
      settlementAssetId: settlementAmount ? S(v.settlementAssetId) : undefined, settlementAmount,
      settlementAmountExpression: parsedSettlement.ok ? parsedSettlement.expression : undefined,
      sellCurrencyFeeMode: v.recordType === 'sell_currency' && v.gameCurrencyFeeAmount
        ? (v.sellCurrencyFeeMode as GameRecord['sellCurrencyFeeMode']) || 'included' : undefined,
      manualRate: gameUsesManualRate(v) ? v.priceKnowledge === 'unknown' ? undefined : S(v.manualRate) : gameCanPrice(v) && v.gameCurrencyAmount && settlementAmount
        ? D(v.gameCurrencyAmount).div(D(settlementAmount)).toString() : undefined,
      rateAssetId: gameUsesManualRate(v) && v.priceKnowledge !== 'unknown' && v.manualRate ? S(v.rateAssetId) : gameCanPrice(v) && v.gameCurrencyAmount && settlementAmount
        ? S(v.settlementAssetId) : undefined,
      settlementCashflowMode: (v.settlementCashflowMode as GameCashflowMode) || 'record_only',
      settlementTransactionId: S(v.settlementTransactionId), settlementCategoryId: S(v.settlementCategoryId),
      settlementAccountId: S(v.settlementAccountId), settlementMerchant: S(v.settlementMerchant), settlementPayeeId: S(v.settlementPayeeId),
      feeAssetId: feeAmount ? S(v.feeAssetId) : undefined, feeAmount,
      feeAmountExpression: parsedFee.ok ? parsedFee.expression : undefined,
      feeCashflowMode: (v.feeCashflowMode as GameCashflowMode) || 'record_only',
      feeTransactionId: S(v.feeTransactionId), feeCategoryId: S(v.feeCategoryId),
      feeAccountId: S(v.feeAccountId), feeMerchant: S(v.feeMerchant), feePayeeId: S(v.feePayeeId), note: S(v.note),
      itemTradeMode: v.itemTradeMode as GameRecordFormValue['itemTradeMode'],
      gameCurrencyChoice: v.gameCurrencyChoice,
      priceKnowledge: v.priceKnowledge as GameRecordFormValue['priceKnowledge'],
    }) as GameRecordFormValue;
    },
    validate: (v) => {
      const season = v.seasonId ? snap.seasons.find((row) => row.id === v.seasonId) : undefined;
      const account = v.gameAccountId ? snap.gameAccounts.find((row) => row.id === v.gameAccountId) : undefined;
      if (season && season.gameId !== v.gameId) return { seasonId: '赛季不属于所选游戏' } as Record<string, string>;
      if (account && account.gameId !== v.gameId) return { gameAccountId: '账号不属于所选游戏' } as Record<string, string>;
      if (gameUsesCurrency(v)) {
        if (!v.gameCurrencyChoice && !v.gameCurrencyName) return { gameCurrencyChoice: '请选择游戏币名称' };
        if (v.gameCurrencyChoice && v.gameCurrencyChoice !== NEW_GAME_CURRENCY && !currencyNames(v.gameId).includes(v.gameCurrencyChoice)) return { gameCurrencyChoice: '所选游戏币不属于当前游戏' };
        const currencyName = gameCurrencyNameOf(v);
        if (!currencyName) return { gameCurrencyName: '请输入游戏币名称' };
        if (v.gameCurrencyChoice === NEW_GAME_CURRENCY && currencyNames(v.gameId).some((name) => name.toLocaleLowerCase() === currencyName.normalize('NFKC').toLocaleLowerCase())) return { gameCurrencyName: '已有同名游戏币，请从列表中选择' };
        if (!v.gameCurrencyAmount) return { gameCurrencyAmount: '请输入游戏币数量' };
      }
      if (v.gameCurrencyAmount && !D(v.gameCurrencyAmount).gt(0)) return { gameCurrencyAmount: '游戏币数量必须大于 0' };
      if (v.gameCurrencyFeeAmount && !D(v.gameCurrencyFeeAmount).gt(0)) return { gameCurrencyFeeAmount: '游戏币手续费必须大于 0' };
      if (v.gameCurrencyFeeAmount && v.gameCurrencyAmount && (v.recordType === 'buy_currency' || (v.recordType === 'sell_currency' && v.sellCurrencyFeeMode === 'included')) && D(v.gameCurrencyFeeAmount).gte(v.gameCurrencyAmount)) return { gameCurrencyFeeAmount: '游戏币手续费必须小于交易数量' };
      const parsedSettlement = parseAmountInput(v.settlementAmount, { allowEmpty: true });
      if (!parsedSettlement.ok) return { settlementAmount: parsedSettlement.error };
      if (parsedSettlement.netAmount && !D(parsedSettlement.netAmount).gt(0)) return { settlementAmount: '实际收支金额必须大于 0' };
      if (parsedSettlement.netAmount && !v.settlementAssetId) {
        return { settlementAssetId: '请选择实际收支币种' };
      }
      if (gameHasSettlement(v) && !gameUsesCurrency(v)) {
        if (!v.settlementAssetId) return { settlementAssetId: '请选择实际收支币种' };
        if (!parsedSettlement.netAmount) return { settlementAmount: '请输入实际收支金额' };
      }
      if (gameUsesManualRate(v) && v.priceKnowledge !== 'unknown') {
        if (!v.manualRate || !D(v.manualRate).gt(0)) return { manualRate: '当时汇率必须大于 0；价格未知时请选择“仅补记数量”' };
        if (!v.rateAssetId) return { rateAssetId: '请选择汇率计价币种' };
      }
      const parsedFee = parseAmountInput(v.feeAmount, { allowEmpty: true });
      if (!parsedFee.ok) return { feeAmount: parsedFee.error };
      if (parsedFee.netAmount) {
        if (!D(parsedFee.netAmount).gt(0)) return { feeAmount: '现实手续费金额必须大于 0' };
        if (!v.feeAssetId) return { feeAssetId: '请选择现实手续费币种' };
      }
      const settlementHasMoney = !!v.settlementAssetId && D(parsedSettlement.netAmount || 0).gt(0);
      if (settlementHasMoney && v.settlementCashflowMode === 'linked_transaction' && !v.settlementTransactionId) return { settlementTransactionId: '请选择已有流水' };
      if (settlementHasMoney && v.settlementCashflowMode === 'create_transaction') {
        const errors: Record<string, string> = {};
        if (!v.settlementCategoryId) errors.settlementCategoryId = '请选择二级分类';
        if (usesAccounts && !v.settlementAccountId) errors.settlementAccountId = '请选择结算账户';
        if (Object.keys(errors).length) return errors;
      }
      const feeHasMoney = !!v.feeAssetId && D(parsedFee.netAmount || 0).gt(0);
      if (feeHasMoney && v.feeCashflowMode === 'linked_transaction' && !v.feeTransactionId) return { feeTransactionId: '请选择已有流水' };
      if (feeHasMoney && v.feeCashflowMode === 'create_transaction') {
        const errors: Record<string, string> = {};
        if (!v.feeCategoryId) errors.feeCategoryId = '请选择二级分类';
        if (usesAccounts && !v.feeAccountId) errors.feeAccountId = '请选择手续费账户';
        if (Object.keys(errors).length) return errors;
      }
      if (v.recordType === 'fee' && !!v.feeAmount) {
        return { feeAmount: '独立手续费记录的费用请填写在结算金额字段，不要重复填写手续费' } as Record<string, string>;
      }
      return undefined;
    },
  };
}

export function fixedAssetCategoryForm(snap: Snapshot): EntityFormSpec<FixedAssetCategory> {
  return {
    title: '物品资产分类',
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'parentId', label: '一级分类', type: 'select', half: true, options: fixedCategoryOpts(snap, true), allowEmpty: true },
      { key: 'color', label: '颜色', type: 'color', half: true, placeholder: '#0f766e' },
      { key: 'sortOrder', label: '排序', type: 'number', half: true, defaultValue: '100' },
      { key: 'isHidden', label: '默认隐藏', type: 'checkbox', half: true },
      { key: 'isActive', label: '启用', type: 'checkbox', half: true, defaultValue: 'true' },
      { key: 'icon', label: '图标', type: 'icon', iconCategories: snap.fixedAssetCategories },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (category) => ({
      icon: category.icon ?? '', name: category.name, parentId: category.parentId ?? '', color: category.color ?? '',
      sortOrder: String(category.sortOrder ?? 100), isHidden: category.isHidden ? 'true' : 'false',
      isActive: category.isActive ? 'true' : 'false', note: category.note ?? '',
    }),
    fromValues: (v, existing) => ({
      ...base(existing), icon: v.icon || '', name: v.name, parentId: S(v.parentId), color: S(v.color),
      sortOrder: Number(v.sortOrder || 100), isHidden: v.isHidden === 'true',
      isActive: v.isActive !== 'false', note: S(v.note),
    }) as FixedAssetCategory,
    validate: (v, existing) => {
      if (v.parentId === existing?.id) return { parentId: '分类不能把自己设为父级' } as Record<string, string>;
      const duplicate = snap.fixedAssetCategories.some((row) => row.id !== existing?.id && !row.isDeleted && (row.parentId ?? '') === (v.parentId ?? '') && row.name.trim().toLowerCase() === (v.name ?? '').trim().toLowerCase());
      return duplicate ? { name: '同一父级下已存在同名分类' } as Record<string, string> : undefined;
    },
  };
}

function parseFixedAmountInput(raw: string | undefined) {
  return parseAmountInput(raw, { allowZero: true });
}

function fixedAmountExpressionHint(raw: string | undefined, inflow: boolean): string | undefined {
  return amountExpressionHint(raw, { inflow });
}

export function fixedAssetForm(snap: Snapshot, attachments: Attachment[] = [], purchaseEvent?: FixedAssetEvent): EntityFormSpec<FixedAssetFormValue> {
  const workspace = parseFixedWorkspace(snap.setting?.fixedAssetWorkspaceJson);
  const asOf = currentDate();
  const preferredCurrency = moduleCurrencyId(snap.setting, 'fixed');
  const expenseCategories = categoryOptions(snap.categories, 'expense', { leafOnly: true, includeHidden: true });
  const suggestedExpenseCategory = (fixedCategoryId: string): string => {
    const fixedCategory = snap.fixedAssetCategories.find((row) => row.id === fixedCategoryId);
    const preferred = fixedCategory?.id === 'fixed-electronics-component' || fixedCategory?.id === 'fixed-electronics-peripheral' ? 'computer_accessories'
      : fixedCategory?.id === 'fixed-electronics-camera' || fixedCategory?.id === 'fixed-electronics-drone' ? 'camera_equipment'
      : fixedCategory?.id === 'fixed-work-book' ? 'books'
      : fixedCategory?.id === 'fixed-home-pet' ? 'pet_supplies'
      : fixedCategory?.id === 'fixed-home-baby' ? 'mother_baby'
      : fixedCategory?.id === 'fixed-home-outdoor' ? 'outdoor_equipment'
      : fixedCategory?.id === 'fixed-home-cookware' ? 'kitchenware'
      : fixedCategory?.id === 'fixed-home-bedding' ? 'bedding'
      : fixedCategory?.parentId === 'fixed-electronics' || fixedCategory?.parentId === 'fixed-work'
      ? 'digital_goods'
      : fixedCategory?.parentId === 'fixed-appliance' || fixedCategory?.parentId === 'fixed-home'
        ? 'furniture_appliance'
        : fixedCategory?.parentId === 'fixed-vehicle' && (fixedCategory.id === 'fixed-vehicle-accessory' || fixedCategory.id === 'fixed-vehicle-charger')
          ? 'car_accessories'
          : fixedCategory?.parentId === 'fixed-personal' && fixedCategory.id === 'fixed-personal-sport'
            ? 'sports_equipment'
            : fixedCategory?.parentId === 'fixed-personal' && (fixedCategory.id === 'fixed-personal-bag' || fixedCategory.id === 'fixed-personal-luggage')
              ? 'luggage_bags'
              : fixedCategory?.id === 'fixed-personal-clothing' || fixedCategory?.id === 'fixed-personal-shoes' ? 'clothing'
              : fixedCategory?.id === 'fixed-personal-beauty' ? 'beauty'
              : fixedCategory?.id === 'fixed-personal-eyewear' ? 'glasses_contacts'
              : fixedCategory?.id === 'fixed-personal-jewelry' || fixedCategory?.id === 'fixed-personal-watch' ? 'jewelry'
              : fixedCategory?.id === 'fixed-personal-toy' ? 'designer_toys'
              : fixedCategory?.id === 'fixed-work-stationery' ? 'stationery'
              : fixedCategory?.parentId === 'fixed-health' ? 'rehab_equipment'
              : fixedCategory?.parentId === 'fixed-property' ? 'housing'
              : 'other_shopping';
    return expenseCategories.find((row) => row.value === preferred)?.value
      ?? expenseCategories.find((row) => row.value === 'other_shopping')?.value
      ?? '';
  };
  const firstFixedCategoryId = fixedCategoryOpts(snap)[0]?.value ?? '';
  const expenseOptions = snap.transactions
    .filter((transaction) => !transaction.isDeleted && transaction.recordState !== 'voided' && transaction.type === 'expense')
    .sort((left, right) => right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt))
    .map((transaction) => ({
      value: transaction.id,
      label: `${transaction.date} · ${transaction.description ?? transaction.merchant ?? categoryLabel(transaction.category, snap.categories)} · ${transaction.amount} ${snap.assets.find((asset) => asset.id === transaction.assetId)?.code ?? ''}`,
    }));
  const usesAccounts = true;
  const files = (role: Attachment['role']) => attachments.filter((attachment) => attachment.role === role).map((attachment) => ({
    id: attachment.id, fileName: attachment.fileName, mimeType: attachment.mimeType, note: attachment.note,
    sizeBytes: attachment.sizeBytes, sha256: attachment.sha256,
    thumbnailSha256: attachment.thumbnailSha256, thumbnailSizeBytes: attachment.thumbnailSizeBytes,
    thumbnailMimeType: attachment.thumbnailMimeType,
  }));
  return {
    title: '物品资产',
    modalWidth: 860,
    moreInitiallyOpen: false,
    onFieldChange: (values, key, manual) => {
      let next = values;
      if (key === 'categoryId' && !manual.has('storageLocationId')) next = { ...next, storageLocationId: workspace.categoryLocations[values.categoryId ?? ''] ?? '' };
      if (key === 'purchaseDatePrecision' && values.purchaseDatePrecision === 'year' && !purchaseEvent?.cashflowMode) next = { ...next, cashflowMode: 'record_only' };
      if ((key === 'categoryId' || (key === 'cashflowMode' && values.cashflowMode === 'create_transaction' && !values.cashflowCategory))
        && !manual.has('cashflowCategory')) {
        next = { ...next, cashflowCategory: suggestedExpenseCategory(values.categoryId ?? '') };
      }
      if (key === 'purchaseMerchant') {
        next = { ...next, cashflowMerchant: next.purchaseMerchant ?? '', cashflowPayeeId: '' };
      }
      if (key === 'cashflowMode' && next.cashflowMode === 'create_transaction') {
        next = { ...next, cashflowMerchant: next.purchaseMerchant ?? '', cashflowPayeeId: '' };
      }
      if (['purchaseAmount', 'cashflowMode', 'cashflowTransactionId', 'baseCurrencyAssetId'].includes(key)
        && next.cashflowMode === 'linked_transaction' && !manual.has('cashflowSourceAmount')) {
        const selected = snap.transactions.find((row) => row.id === next.cashflowTransactionId);
        const parsedPurchase = parseFixedAmountInput(next.purchaseAmount);
        next = { ...next, cashflowSourceAmount: !selected || selected.assetId === next.baseCurrencyAssetId
          ? (parsedPurchase.ok ? parsedPurchase.netAmount : next.purchaseAmount ?? '') : '' };
      }
      return next;
    },
    fields: [
      { key: 'role', label: '物品用途', type: 'text', hidden: true, defaultValue: 'item' },
      { key: 'bundledFromAssetId', label: '原配件所属物品', type: 'text', hidden: true },
      { key: 'name', label: '名称', type: 'text', half: true, required: true },
      { key: 'categoryId', label: '分类', type: 'category', half: true, options: fixedCategoryOpts(snap), required: true },
      { key: 'purchaseDatePrecision', label: '购买日期精度', type: 'select', half: true, defaultValue: 'day', options: [{ value: 'day', label: '准确到日' }, { value: 'year', label: '只记年份' }] },
      { key: 'purchaseDate', label: '购买日期', type: 'date', half: true, defaultValue: asOf, required: true, visibleWhen: (v) => v.purchaseDatePrecision !== 'year' },
      { key: 'purchaseYear', label: '购置年份', type: 'text', half: true, defaultValue: asOf.slice(0, 4), required: true, visibleWhen: (v) => v.purchaseDatePrecision === 'year', hint: '日期未补齐前不计算持有日均；资金来源仅可选择“仅登记”。' },
      { key: 'storageLocationId', label: '存放位置', type: 'select', half: true, allowEmpty: true, options: workspace.locations.filter((row) => !row.archived).map((row) => ({ value: row.id, label: fixedLocationPath(workspace.locations, row.id) })), hint: '在物品页“管理位置”中添加卧室、厨房或更细的位置。' },
      { key: 'purchaseAmount', label: '购买金额', type: 'number', half: true, defaultValue: '0', required: true,
        placeholder: '0.00，支持如 200-10-4',
        hint: (v) => fixedAmountExpressionHint(v.purchaseAmount, false) },
      { key: 'baseCurrencyAssetId', label: '记账币种', type: 'select', half: true, options: settlementOpts(snap, preferredCurrency), required: true },
      { key: 'purchaseMerchant', label: '购买商户', type: 'payee', payees: snap.payees, categories: snap.categories,
        payeeBinding: { nameKey: 'purchaseMerchant', categoryKey: 'cashflowCategory', type: 'expense', textOnly: true },
        visibleWhen: (values) => !values.bundledFromAssetId,
        hint: '填写一次即可；同时创建流水时也用作流水商户。关联已有流水不会修改原流水。' },
      { key: 'cashflowMode', label: '资金处理', type: 'select', half: true, defaultValue: 'record_only', options: [
        { value: 'record_only', label: '仅登记金额（不影响余额）' },
        { value: 'linked_transaction', label: '关联已有流水' },
        { value: 'create_transaction', label: '同时创建流水' },
      ], required: true },
      { key: 'cashflowTransactionId', label: '已有支出流水', type: 'select', options: expenseOptions, allowEmpty: true, visibleWhen: (values) => values.cashflowMode === 'linked_transaction', required: true },
      { key: 'cashflowSourceAmount', label: '从该支出分配的金额', type: 'number', half: true, visibleWhen: (values) => values.cashflowMode === 'linked_transaction', required: true,
        hint: '同币种时默认等于购买金额；不同币种请填写原流水币种的金额。' },
      { key: 'cashflowCategory', label: '支出二级分类', type: 'category', options: expenseCategories, defaultValue: suggestedExpenseCategory(firstFixedCategoryId), allowEmpty: true, ...categoryPickerPreference(snap), visibleWhen: (values) => values.cashflowMode === 'create_transaction', required: true },
      { key: 'cashflowAccountId', label: '付款账户', type: 'select', half: true, options: directionAccountOpts(snap, 'expense'), allowEmpty: !usesAccounts, visibleWhen: (values) => values.cashflowMode === 'create_transaction', required: usesAccounts },
      { key: 'cashflowPayeeId', label: '流水交易对象', type: 'text', hidden: true },
      { key: 'cashflowMerchant', label: '流水商户', type: 'text', hidden: true },
      { key: 'cashflowDescription', label: '支出描述', type: 'text', section: 'more', visibleWhen: (values) => values.cashflowMode === 'create_transaction', placeholder: '默认使用“购买 + 物品名称”' },
      { key: 'status', label: '使用状态', type: 'select', half: true,
        options: (values) => FIXED_STATUS.filter((option) => option.value === 'active' || option.value === 'stored' || option.value === values.status),
        visibleWhen: (values) => values.status === 'active' || values.status === 'stored' },
      { key: 'activatedDate', label: '启用日期', type: 'date', half: true, section: 'more' },
      { key: 'tag', label: '标签', type: 'text', half: true, section: 'more', placeholder: '主力机 / 客厅' },
      { key: 'brand', label: '品牌', type: 'text', half: true, section: 'more' },
      { key: 'model', label: '型号', type: 'text', half: true, section: 'more' },
      { key: 'serialNumber', label: '序列号', type: 'text', half: true, section: 'more' },
      { key: 'barcode', label: '条形码 / 设备码', type: 'text', half: true, section: 'more', deviceAction: 'scan-barcode' },
      { key: 'orderNumber', label: '订单号', type: 'text', half: true, section: 'more' },
      { key: 'warrantyEndDate', label: '保修截止日', type: 'date', half: true, section: 'more' },
      { key: 'returnDeadline', label: '退货截止日', type: 'date', half: true, section: 'more' },
      { key: 'priceProtectionDeadline', label: '价保截止日', type: 'date', half: true, section: 'more' },
      { key: 'maintenanceDueDate', label: '下次保养日期', type: 'date', half: true, section: 'more' },
      { key: 'maintenanceIntervalDays', label: '保养间隔（天）', type: 'number', half: true, section: 'more', hint: '可不填；填写后，完成保养会生成下次日期。' },
      { key: 'reminderDaysBefore', label: '提前提醒（天）', type: 'number', half: true, defaultValue: '7', section: 'more' },
      { key: 'warrantyProvider', label: '保修方', type: 'text', half: true, section: 'more' },
      { key: 'imageFiles', label: '物品图片', type: 'file', section: 'more', accept: 'image/*', multiple: true, capture: 'environment' },
      { key: 'invoiceFiles', label: '发票 / 购买凭证', type: 'file', section: 'more', accept: 'image/*,.pdf', multiple: true, capture: 'environment' },
      { key: 'warrantyFiles', label: '保修凭证 / 说明书', type: 'file', section: 'more', accept: 'image/*,.pdf', multiple: true, capture: 'environment' },
      { key: 'note', label: '备注', type: 'textarea', section: 'more' },
    ],
    toValues: (asset) => {
      const cashflowLink = snap.fixedCashflowLinks.find((row) => !row.isDeleted && row.sourceType === 'event' && row.sourceId === purchaseEvent?.id);
      const cashflowTransaction = cashflowLink ? snap.transactions.find((row) => row.id === cashflowLink.transactionId) : undefined;
      const purchaseMerchant = asset.purchaseMerchant || cashflowTransaction?.merchant || '';
      const createdCashflow = purchaseEvent?.cashflowMode === 'create_transaction';
      return ({
      name: asset.name, role: asset.role ?? 'item', bundledFromAssetId: asset.bundledFromAssetId ?? '', categoryId: asset.categoryId, tag: asset.tag ?? '', status: asset.status,
      purchaseDate: asset.purchaseDate, purchaseDatePrecision: asset.purchaseDatePrecision ?? 'day', purchaseYear: asset.purchaseDate.slice(0, 4), storageLocationId: asset.storageLocationId ?? '',
      returnDeadline: asset.returnDeadline ?? '', priceProtectionDeadline: asset.priceProtectionDeadline ?? '', maintenanceDueDate: asset.maintenanceDueDate ?? '',
      maintenanceIntervalDays: asset.maintenanceIntervalDays?.toString() ?? '', reminderDaysBefore: (asset.reminderDaysBefore ?? 7).toString(),
      purchaseAmount: purchaseEvent?.amountExpression || asset.purchaseAmount || purchaseEvent?.amountBase || '0', activatedDate: asset.activatedDate ?? '', baseCurrencyAssetId: asset.baseCurrencyAssetId,
      cashflowMode: purchaseEvent?.cashflowMode ?? 'record_only',
      cashflowTransactionId: cashflowLink?.transactionId ?? '', cashflowSourceAmount: cashflowLink?.sourceAmount ?? purchaseEvent?.amountBase ?? '',
      cashflowCategory: cashflowTransaction?.category ?? '', cashflowAccountId: cashflowTransaction?.accountId ?? '',
      cashflowPayeeId: createdCashflow && purchaseMerchant.trim() !== (cashflowTransaction?.merchant ?? '').trim()
        ? '' : cashflowTransaction?.payeeId ?? '',
      cashflowMerchant: createdCashflow ? purchaseMerchant : cashflowTransaction?.merchant ?? '',
      cashflowDescription: cashflowTransaction?.description ?? '',
      brand: asset.brand ?? '', model: asset.model ?? '', serialNumber: asset.serialNumber ?? '', barcode: asset.barcode ?? '',
      purchaseMerchant, orderNumber: asset.orderNumber ?? '', warrantyEndDate: asset.warrantyEndDate ?? '',
      warrantyProvider: asset.warrantyProvider ?? '', imageFiles: JSON.stringify(files('image')),
      invoiceFiles: JSON.stringify(files('invoice')), warrantyFiles: JSON.stringify([...files('warranty'), ...files('manual')]), note: asset.note ?? '',
    });
    },
    fromValues: (v, existing, formFiles) => ({
      ...base(existing), name: v.name, role: (v.role || 'item') as FixedAsset['role'], bundledFromAssetId: S(v.bundledFromAssetId), categoryId: v.categoryId, tag: S(v.tag), status: v.status as FixedAsset['status'],
      purchaseDate: v.purchaseDatePrecision === 'year' ? `${v.purchaseYear}-01-01` : v.purchaseDate, purchaseDatePrecision: v.purchaseDatePrecision as FixedAsset['purchaseDatePrecision'],
      storageLocationId: S(v.storageLocationId), locationMovesJson: existing?.locationMovesJson,
      returnDeadline: S(v.returnDeadline), priceProtectionDeadline: S(v.priceProtectionDeadline), maintenanceDueDate: S(v.maintenanceDueDate),
      maintenanceIntervalDays: v.maintenanceIntervalDays ? Number(v.maintenanceIntervalDays) : undefined,
      reminderDaysBefore: v.reminderDaysBefore ? Number(v.reminderDaysBefore) : 7,
      purchaseAmount: (() => { const parsed = parseFixedAmountInput(v.purchaseAmount); return parsed.ok ? parsed.netAmount : D(v.purchaseAmount || 0).toString(); })(),
      purchaseAmountExpression: (() => { const parsed = parseFixedAmountInput(v.purchaseAmount); return parsed.ok ? parsed.expression : undefined; })(),
      activatedDate: S(v.activatedDate), baseCurrencyAssetId: v.baseCurrencyAssetId,
      cashflowMode: (v.cashflowMode || 'record_only') as FixedAssetCashflowMode,
      cashflowTransactionId: S(v.cashflowTransactionId), cashflowSourceAmount: S(v.cashflowSourceAmount),
      cashflowCategory: S(v.cashflowCategory), cashflowAccountId: S(v.cashflowAccountId),
      cashflowPayeeId: S(v.cashflowPayeeId), cashflowMerchant: S(v.cashflowMerchant), cashflowDescription: S(v.cashflowDescription),
      brand: S(v.brand), model: S(v.model), serialNumber: S(v.serialNumber), barcode: S(v.barcode),
      purchaseMerchant: S(v.purchaseMerchant), orderNumber: S(v.orderNumber), warrantyEndDate: S(v.warrantyEndDate),
      warrantyProvider: S(v.warrantyProvider), note: S(v.note),
      attachmentDrafts: [
        ...(formFiles?.imageFiles ?? parseAttachmentDrafts(v.imageFiles)).map((draft) => ({ ...draft, role: 'image' as const })),
        ...(formFiles?.invoiceFiles ?? parseAttachmentDrafts(v.invoiceFiles)).map((draft) => ({ ...draft, role: 'invoice' as const })),
        ...(formFiles?.warrantyFiles ?? parseAttachmentDrafts(v.warrantyFiles)).map((draft) => ({ ...draft, role: 'warranty' as const })),
      ],
    }) as FixedAssetFormValue,
    validate: (v) => {
      if (v.purchaseDatePrecision === 'year') {
        if (!/^\d{4}$/.test(v.purchaseYear ?? '') || !isValidDay(`${v.purchaseYear}-01-01`)) return { purchaseYear: '请填写四位有效年份' };
        if (v.cashflowMode !== 'record_only' || purchaseEvent?.cashflowMode && purchaseEvent.cashflowMode !== 'record_only') return { purchaseDatePrecision: '只记年份时不能关联资金，请先补齐准确购买日期' };
      }
      for (const [key, min, max] of [['maintenanceIntervalDays', 1, 36500], ['reminderDaysBefore', 0, 365]] as const) {
        if (v[key] && (!Number.isInteger(Number(v[key])) || Number(v[key]) < min || Number(v[key]) > max)) return { [key]: `请填写 ${min}–${max} 的整数` };
      }
      if (v.warrantyEndDate && v.purchaseDate && v.warrantyEndDate < v.purchaseDate) return { warrantyEndDate: '保修截止日不能早于购买日期' } as Record<string, string>;
      if (v.activatedDate && v.purchaseDate && v.activatedDate < v.purchaseDate) return { activatedDate: '启用日期不能早于购买日期' } as Record<string, string>;
      const parsedPurchase = parseFixedAmountInput(v.purchaseAmount);
      if (!parsedPurchase.ok) return { purchaseAmount: parsedPurchase.error } as Record<string, string>;
      if (D(parsedPurchase.netAmount).lt(0)) return { purchaseAmount: '购买金额不能为负数' } as Record<string, string>;
      if (v.cashflowMode !== 'record_only' && !D(parsedPurchase.netAmount).gt(0)) return { purchaseAmount: '关联资金时购买金额必须大于 0' } as Record<string, string>;
      if (v.cashflowMode === 'linked_transaction' && !v.cashflowTransactionId) return { cashflowTransactionId: '请选择已有支出流水' } as Record<string, string>;
      if (v.cashflowMode === 'linked_transaction' && !D(v.cashflowSourceAmount || 0).gt(0)) return { cashflowSourceAmount: '分配金额必须大于 0' } as Record<string, string>;
      if (v.cashflowMode === 'create_transaction' && !v.cashflowCategory) return { cashflowCategory: '请选择支出二级分类' } as Record<string, string>;
      if (v.cashflowMode === 'create_transaction' && usesAccounts && !v.cashflowAccountId) return { cashflowAccountId: '请选择付款账户' } as Record<string, string>;
      return undefined;
    },
  };
}

export function fixedEventForm(
  snap: Snapshot,
  fixedAssetId: string,
  asOf = currentDate(),
  investedCost = '0',
): EntityFormSpec<FixedAssetEventFormValue> {
  const usesAccounts = true;
  const isFinancial = (values: Record<string, string>) => ['repair', 'maintenance', 'upgrade', 'part_sale', 'sale'].includes(values.type ?? '');
  const isInflow = (values: Record<string, string>) => values.type === 'sale' || values.type === 'part_sale';
  const fixedAsset = snap.fixedAssets.find((row) => row.id === fixedAssetId);
  const fixedCategory = snap.fixedAssetCategories.find((row) => row.id === fixedAsset?.categoryId);
  const hasInstalledComponents = snap.fixedEvents.some((row) => !row.isDeleted
    && row.type === 'install' && row.hostAssetId === fixedAssetId);
  const suggestedCategory = (type: string): string => {
    const preferred = type === 'sale' || type === 'part_sale' ? 'sale_income'
      : ['repair', 'maintenance'].includes(type) ? fixedCategory?.parentId === 'fixed-vehicle' ? 'car_repair'
        : fixedCategory?.parentId === 'fixed-home' || fixedCategory?.parentId === 'fixed-appliance' ? 'home_repair' : ''
        : fixedCategory?.id === 'fixed-electronics-computer' ? 'computer_accessories'
          : fixedCategory?.id === 'fixed-electronics-phone' ? 'phone_accessories'
            : fixedCategory?.parentId === 'fixed-electronics' || fixedCategory?.parentId === 'fixed-work' ? 'digital_goods'
              : fixedCategory?.parentId === 'fixed-appliance' || fixedCategory?.parentId === 'fixed-home' ? 'furniture_appliance'
                : 'other_shopping';
    const options = categoryOptions(snap.categories, type === 'sale' || type === 'part_sale' ? 'income' : 'expense', { leafOnly: true, includeHidden: true });
    return options.some((row) => row.value === preferred) ? preferred : '';
  };
  const transactionOptions = (values: Record<string, string>) => snap.transactions
    .filter((transaction) => !transaction.isDeleted
      && transaction.recordState !== 'voided'
      && transaction.type === (isInflow(values) ? 'income' : 'expense'))
    .sort((left, right) => right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt))
    .map((transaction) => ({
      value: transaction.id,
      label: `${transaction.date} · ${transaction.description ?? transaction.merchant ?? categoryLabel(transaction.category, snap.categories)} · ${transaction.amount} ${snap.assets.find((asset) => asset.id === transaction.assetId)?.code ?? ''}`,
    }));
  return {
    title: '物品生命周期事件',
    modalWidth: 760,
    summary: (v) => ['activate', 'store'].includes(v.type ?? '') ? '只改变使用状态，不新增费用；闲置期间仍计入持有日均。' : ['scrap', 'gift', 'retire'].includes(v.type ?? '') ? '本次仅处理当前物品或配件，历史投入保留；归档只隐藏档案，不代替处置。若有回收收入，请登记售出。' : v.type === 'part_sale' ? '适用于没有单独建档的配件。已建档电池等请在其配件档案中记录售出。' : '实际费用可仅登记、关联已有流水或同时创建流水。',
    onFieldChange: (values, key, manual) => {
      if (key === 'cashflowMode' && values.cashflowMode === 'create_transaction' && !values.cashflowCategory && !manual.has('cashflowCategory')) {
        return { ...values, cashflowCategory: suggestedCategory(values.type ?? '') };
      }
      if (key !== 'type') return values;
      const options = categoryOptions(snap.categories, isInflow(values) ? 'income' : 'expense', { leafOnly: true, includeHidden: true });
      if (manual.has('cashflowCategory') && options.some((row) => row.value === values.cashflowCategory)) return values;
      return { ...values, cashflowCategory: isFinancial(values) ? suggestedCategory(values.type ?? '') : '' };
    },
    fields: [
      { key: 'type', label: '事件类型', type: 'select', half: true, options: FIXED_EVENTS
        .filter((option) => !['purchase', 'install', 'detach', 'operating_cost'].includes(option.value)
          && (fixedAsset?.role !== 'component' || option.value !== 'part_sale'))
        .map((option) => ({ ...option, label: fixedEventLabel(option.value as FixedAssetEvent['type'], fixedAsset?.role === 'component') })), required: true },
      { key: 'date', label: '日期', type: 'date', half: true, defaultValue: asOf, required: true },
      { key: 'amountBase', label: '本次金额', type: 'number', half: true, defaultValue: '0', required: true,
        placeholder: '0.00，支持如 200-10-4',
        hint: (v) => isFinancial(v) ? fixedAmountExpressionHint(v.amountBase, isInflow(v)) : undefined,
        visibleWhen: (v) => isFinancial(v) || v.type === 'residual_update' },
      { key: 'valueMode', label: '参考现值录入口径', type: 'select', half: true, visibleWhen: (v) => v.type === 'residual_update', options: [{ value: 'residual', label: '当前参考现值' }, { value: 'depreciation', label: '累计损耗金额' }] },
      { key: 'cashflowMode', label: '资金处理', type: 'select', half: true, defaultValue: 'record_only', options: [
        { value: 'record_only', label: '仅登记金额（不影响余额）' },
        { value: 'linked_transaction', label: '关联已有流水' },
        { value: 'create_transaction', label: '同时创建流水' },
      ], visibleWhen: isFinancial, required: true },
      { key: 'cashflowTransactionId', label: '已有资金流水', type: 'select', options: transactionOptions, allowEmpty: true, visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'linked_transaction', required: true },
      { key: 'cashflowSourceAmount', label: '从该流水分配的金额', type: 'number', half: true, visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'linked_transaction', required: true },
      { key: 'cashflowCategory', label: '流水二级分类', type: 'category', options: (values) => categoryOptions(snap.categories, isInflow(values) ? 'income' : 'expense', { leafOnly: true, includeHidden: true }), allowEmpty: true, ...categoryPickerPreference(snap), visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'create_transaction', required: true },
      { key: 'cashflowAccountId', label: '付款 / 收款账户', type: 'select', half: true, resetWhen: ['type'], options: (v) => directionAccountOpts(snap, isInflow(v) ? 'income' : 'expense'), allowEmpty: !usesAccounts, visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'create_transaction', required: usesAccounts },
      ...payeeFields(snap, 'cashflowPayeeId', 'cashflowMerchant', { payeeBinding: { nameKey: 'cashflowMerchant', categoryKey: 'cashflowCategory', type: (v) => v.type === 'sale' || v.type === 'part_sale' ? 'income' : 'expense' }, visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'create_transaction' }),
      { key: 'cashflowDescription', label: '流水描述', type: 'text', visibleWhen: (values) => isFinancial(values) && values.cashflowMode === 'create_transaction' },
      { key: 'cashflowReportingTreatment', label: '出售报表口径', type: 'select', half: true, defaultValue: 'ordinary', options: [
        { value: 'ordinary', label: '计入收入' },
        { value: 'balance_only', label: '仅增加余额，不计收入' },
      ], visibleWhen: (values) => isInflow(values) && values.cashflowMode === 'create_transaction' },
      { key: 'includeComponents', label: '已安装配件随整机出售', type: 'checkbox', defaultValue: 'false',
        visibleWhen: (values) => values.type === 'sale' && fixedAsset?.role !== 'component' && (hasInstalledComponents || values.includeComponents === 'true') },
      { key: 'note', label: '备注', type: 'text', hint: '未单独建档的配件售出时，填写配件名称。可追踪配件请进入该配件档案记录处置。' },
    ],
    toValues: (event) => {
      const link = snap.fixedCashflowLinks.find((row) => !row.isDeleted && row.sourceType === 'event' && row.sourceId === event.id);
      const transaction = link ? snap.transactions.find((row) => row.id === link.transactionId) : undefined;
      return {
        type: event.type,
        date: event.date,
        amountBase: event.amountExpression || event.enteredAmount || event.amountBase,
        valueMode: event.valueMode ?? 'residual',
        cashflowMode: event.cashflowMode ?? 'record_only',
        cashflowTransactionId: link?.transactionId ?? '',
        cashflowSourceAmount: link?.sourceAmount ?? event.amountBase,
        cashflowCategory: transaction?.category ?? '',
        cashflowAccountId: transaction?.accountId ?? '',
        cashflowPayeeId: transaction?.payeeId ?? '',
        cashflowMerchant: transaction?.merchant ?? '',
        cashflowDescription: transaction?.description ?? '',
        cashflowReportingTreatment: transaction?.reportingTreatment ?? 'ordinary',
        includeComponents: snap.fixedEvents.some((row) => row.parentSaleEventId === event.id && !row.isDeleted) ? 'true' : 'false',
        note: event.note ?? '',
      };
    },
    fromValues: (v, existing) => {
      const type = v.type as FixedAssetEvent['type'];
      const parsedEntered = isFinancial(v) || type === 'residual_update' ? parseFixedAmountInput(v.amountBase) : { ok: true as const, netAmount: existing?.type === type ? existing.amountBase : '0' };
      const entered = D(parsedEntered.ok ? parsedEntered.netAmount : 0);
      const valueMode = v.valueMode as FixedAssetEvent['valueMode'];
      const amountBase = type === 'residual_update' && valueMode === 'depreciation'
        ? D(investedCost).minus(entered)
        : entered;
      const financial = ['repair', 'maintenance', 'upgrade', 'part_sale', 'sale'].includes(type);
      return {
        ...base(existing),
        fixedAssetId: existing?.fixedAssetId ?? fixedAssetId,
        type,
        date: v.date,
        amountBase: amountBase.toString(),
        amountExpression: type !== 'residual_update' && parsedEntered.ok ? parsedEntered.expression : undefined,
        valueMode: type === 'residual_update' ? valueMode : undefined,
        enteredAmount: type === 'residual_update' ? entered.toString() : undefined,
        cashflowMode: financial ? (v.cashflowMode || 'record_only') as FixedAssetCashflowMode : undefined,
        cashflowTransactionId: S(v.cashflowTransactionId),
        cashflowSourceAmount: S(v.cashflowSourceAmount),
        cashflowCategory: S(v.cashflowCategory),
        cashflowAccountId: S(v.cashflowAccountId),
        cashflowPayeeId: S(v.cashflowPayeeId),
        cashflowMerchant: S(v.cashflowMerchant),
        cashflowDescription: S(v.cashflowDescription),
        cashflowReportingTreatment: (v.cashflowReportingTreatment || 'ordinary') as Transaction['reportingTreatment'],
        includeComponents: v.includeComponents === 'true',
        note: S(v.note),
      } as FixedAssetEventFormValue;
    },
    validate: (v) => {
      const errors: Record<string, string> = {};
      const parsedAmount = isFinancial(v) || v.type === 'residual_update' ? parseFixedAmountInput(v.amountBase) : { ok: true as const, netAmount: '0' };
      if (!parsedAmount.ok) {
        errors.amountBase = parsedAmount.error;
        return errors;
      }
      const amount = D(parsedAmount.netAmount);
      if (amount.lt(0)) errors.amountBase = '金额不能小于 0';
      if (v.type === 'residual_update' && v.valueMode === 'depreciation' && amount.gt(investedCost)) errors.amountBase = '累计损耗不能超过当前累计投入';
      if (isFinancial(v) && v.cashflowMode !== 'record_only' && !amount.gt(0)) errors.amountBase = '关联资金时金额必须大于 0';
      if (isFinancial(v) && v.cashflowMode === 'linked_transaction' && !v.cashflowTransactionId) errors.cashflowTransactionId = '请选择已有流水';
      if (isFinancial(v) && v.cashflowMode === 'linked_transaction' && !D(v.cashflowSourceAmount || 0).gt(0)) errors.cashflowSourceAmount = '分配金额必须大于 0';
      if (isFinancial(v) && v.cashflowMode === 'create_transaction' && !v.cashflowCategory) errors.cashflowCategory = '请选择流水二级分类';
      if (isFinancial(v) && v.cashflowMode === 'create_transaction' && usesAccounts && !v.cashflowAccountId) errors.cashflowAccountId = '请选择账户';
      if (v.type === 'part_sale' && !(v.note ?? '').trim()) errors.note = '请填写卖出的配件名称';
      return Object.keys(errors).length > 0 ? errors : undefined;
    },
  };
}

export function fixedComponentPlacementForm(
  snap: Snapshot,
  componentId: string,
  currentHostId?: string,
): EntityFormSpec<FixedAssetEvent> {
  const component = snap.fixedAssets.find((row) => row.id === componentId);
  const hosts = snap.fixedAssets
    .filter((row) => !row.isDeleted && row.role !== 'component' && row.id !== componentId
      && row.baseCurrencyAssetId === component?.baseCurrencyAssetId
      && !['sold', 'scrapped', 'retired', 'gifted'].includes(row.status))
    .map((row) => ({ value: row.id, label: row.name }));
  return {
    title: currentHostId ? '拆下或转装配件' : '安装配件',
    fields: [
      { key: 'type', label: '操作', type: 'select', half: true, options: [
        { value: 'install', label: currentHostId ? '转装到另一件物品' : '安装到物品' },
        ...(currentHostId ? [{ value: 'detach', label: '拆下，暂不安装' }] : []),
      ], required: true },
      { key: 'date', label: '操作日期', type: 'date', half: true, defaultValue: currentDate(), required: true },
      { key: 'hostAssetId', label: '目标物品', type: 'select', options: hosts, allowEmpty: true,
        visibleWhen: (values) => values.type === 'install', required: true },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (event) => ({ type: event.type, date: event.date, hostAssetId: event.hostAssetId ?? '', note: event.note ?? '' }),
    fromValues: (values, existing) => ({
      ...base(existing), fixedAssetId: componentId, type: values.type as FixedAssetEvent['type'],
      date: values.date, hostAssetId: values.type === 'install' ? values.hostAssetId : undefined,
      amountBase: '0', note: S(values.note),
    }) as FixedAssetEvent,
    validate: (values) => values.type === 'install' && !values.hostAssetId
      ? { hostAssetId: '请选择目标物品' } : undefined,
  };
}

export function fixedUpgradeConversionForm(snap: Snapshot, host: FixedAsset, upgrade: FixedAssetEvent): EntityFormSpec<FixedAsset> {
  const hostCategory = snap.fixedAssetCategories.find((row) => row.id === host.categoryId);
  const componentCategoryId = hostCategory?.parentId === 'fixed-electronics'
    ? 'fixed-electronics-component' : 'fixed-other-component';
  const preferred = snap.fixedAssetCategories.find((row) => row.id === componentCategoryId && row.isActive && !row.isDeleted);
  return {
    title: '将升级支出转为可追踪配件',
    summary: () => `原升级支出 ${upgrade.amountBase} 将改归新配件；原资金流水和总投入保持不变。`,
    fields: [
      { key: 'name', label: '配件名称', type: 'text', required: true, placeholder: '例如：32 GB 内存' },
      { key: 'categoryId', label: '配件分类', type: 'category', options: fixedCategoryOpts(snap),
        defaultValue: preferred?.id ?? fixedCategoryOpts(snap)[0]?.value, required: true },
      { key: 'brand', label: '品牌', type: 'text', half: true },
      { key: 'model', label: '型号', type: 'text', half: true },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (component) => ({ name: component.name, categoryId: component.categoryId,
      brand: component.brand ?? '', model: component.model ?? '', note: component.note ?? '' }),
    fromValues: (values, existing) => ({
      ...base(existing), name: values.name, role: 'component', categoryId: values.categoryId,
      status: 'active', purchaseDate: upgrade.date, baseCurrencyAssetId: host.baseCurrencyAssetId,
      brand: S(values.brand), model: S(values.model), note: S(values.note),
    }) as FixedAsset,
  };
}

export function fixedUsageMetricForm(fixedAssetId: string): EntityFormSpec<FixedAssetUsageMetric> {
  return {
    title: '使用量指标',
    fields: [
      { key: 'name', label: '指标名称', type: 'text', half: true, required: true, placeholder: '里程 / 使用时长 / 使用次数' },
      { key: 'unit', label: '单位', type: 'select', half: true, options: FIXED_USAGE_UNITS, required: true },
      { key: 'customUnit', label: '自定义单位', type: 'text', half: true, placeholder: '页 / 杯 / 次循环' },
      { key: 'entryMode', label: '录入方式', type: 'select', half: true, options: FIXED_ENTRY_MODES, required: true },
      { key: 'startValue', label: '初始读数', type: 'number', half: true, defaultValue: '0', required: true },
      { key: 'isPrimary', label: '主指标', type: 'checkbox', half: true },
      { key: 'isActive', label: '启用', type: 'checkbox', half: true, defaultValue: 'true' },
      { key: 'sortOrder', label: '排序', type: 'number', half: true, defaultValue: '100' },
      { key: 'note', label: '备注', type: 'text' },
    ],
    toValues: (metric) => ({ name: metric.name, unit: metric.unit, customUnit: metric.customUnit ?? '', entryMode: metric.entryMode, startValue: metric.startValue, isPrimary: metric.isPrimary ? 'true' : 'false', isActive: metric.isActive ? 'true' : 'false', sortOrder: String(metric.sortOrder ?? 100), note: metric.note ?? '' }),
    fromValues: (v, existing) => ({ ...base(existing), fixedAssetId: existing?.fixedAssetId ?? fixedAssetId, name: v.name, unit: v.unit as FixedAssetUsageMetric['unit'], customUnit: S(v.customUnit), entryMode: v.entryMode as FixedAssetUsageMetric['entryMode'], startValue: D(v.startValue || 0).toString(), isPrimary: v.isPrimary === 'true', isActive: v.isActive !== 'false', sortOrder: Number(v.sortOrder || 100), note: S(v.note) }) as FixedAssetUsageMetric,
    validate: (v) => v.unit === 'custom' && !(v.customUnit ?? '').trim() ? { customUnit: '自定义单位不能为空' } as Record<string, string> : D(v.startValue || 0).lt(0) ? { startValue: '初始读数不能为负数' } as Record<string, string> : undefined,
  };
}

export function fixedUsageLogForm(metric: FixedAssetUsageMetric, asOf = currentDate()): EntityFormSpec<FixedAssetUsageLog> {
  return {
    title: '使用量记录',
    fields: [
      { key: 'date', label: '日期', type: 'date', half: true, defaultValue: asOf, required: true },
      { key: 'value', label: metric.entryMode === 'meter' ? '当前累计读数' : '本次增加量', type: 'number', half: true, required: true },
      { key: 'entryMode', label: '录入方式', type: 'select', half: true, options: FIXED_ENTRY_MODES, required: true, defaultValue: metric.entryMode },
      { key: 'note', label: '备注', type: 'text', half: true },
    ],
    toValues: (log) => ({ date: log.date, value: log.value, entryMode: log.entryMode, note: log.note ?? '' }),
    fromValues: (v, existing) => ({ ...base(existing), fixedAssetId: existing?.fixedAssetId ?? metric.fixedAssetId, metricId: existing?.metricId ?? metric.id, date: v.date, value: D(v.value || 0).toString(), entryMode: v.entryMode as FixedAssetUsageLog['entryMode'], note: S(v.note) }) as FixedAssetUsageLog,
    validate: (v) => D(v.value || 0).gt(0) ? undefined : { value: '使用量必须大于 0' },
  };
}

export function fixedConsumableForm(
  snap: Snapshot,
  fixedAssetId: string,
  metrics: FixedAssetUsageMetric[],
  asOf = currentDate(),
  existing?: FixedAssetConsumable,
): EntityFormSpec<FixedAssetConsumableFormValue> {
  const metricOptions = metrics
    .filter((metric) => !metric.isDeleted && metric.fixedAssetId === fixedAssetId && (metric.isActive || metric.id === existing?.usageMetricId))
    .map((metric) => ({ value: metric.id, label: metric.isActive ? metric.name : `${metric.name}（已停用）` }));
  const fixedAsset = snap.fixedAssets.find((row) => row.id === fixedAssetId);
  const fixedCategory = snap.fixedAssetCategories.find((row) => row.id === fixedAsset?.categoryId);
  const currencyCode = snap.assets.find((row) => row.id === fixedAsset?.baseCurrencyAssetId)?.code;
  const expenseCategories = categoryOptions(snap.categories, 'expense', { leafOnly: true, includeHidden: true });
  const preferredCategory = fixedCategory?.id === 'fixed-electronics-computer' ? 'computer_accessories'
    : fixedCategory?.id === 'fixed-electronics-phone' ? 'phone_accessories'
      : fixedCategory?.parentId === 'fixed-vehicle' ? 'car_accessories'
        : fixedCategory?.parentId === 'fixed-work' ? 'office_supplies'
          : fixedCategory?.parentId === 'fixed-appliance' || fixedCategory?.parentId === 'fixed-home' ? 'repair_parts'
            : fixedCategory?.parentId === 'fixed-electronics' ? 'digital_goods' : 'other_shopping';
  const suggestedExpenseCategory = expenseCategories.find((row) => row.value === preferredCategory)?.value
    ?? expenseCategories.find((row) => row.value === 'other_shopping')?.value
    ?? '';
  const usesAccounts = true;
  const expenseOptions = snap.transactions
    .filter((transaction) => !transaction.isDeleted && transaction.recordState !== 'voided' && transaction.type === 'expense')
    .sort((left, right) => right.date.localeCompare(left.date) || right.createdAt.localeCompare(left.createdAt))
    .map((transaction) => ({
      value: transaction.id,
      label: `${transaction.date} · ${transaction.description ?? transaction.merchant ?? categoryLabel(transaction.category, snap.categories)} · ${transaction.amount} ${snap.assets.find((asset) => asset.id === transaction.assetId)?.code ?? ''}`,
    }));
  return {
    title: '耗材 / 易损件',
    modalWidth: 760,
    moreInitiallyOpen: false,
    onFieldChange: (values, key, manual) => {
      let next = values;
      if (key === 'purchaseMerchant') {
        next = { ...next, cashflowMerchant: next.purchaseMerchant ?? '', cashflowPayeeId: '' };
      }
      if (key === 'cashflowMode' && next.cashflowMode === 'create_transaction') {
        next = { ...next, cashflowMerchant: next.purchaseMerchant ?? '', cashflowPayeeId: '' };
      }
      if (key === 'cashflowMode' && values.cashflowMode === 'create_transaction'
        && !values.cashflowCategory && !manual.has('cashflowCategory')) {
        next = { ...next, cashflowCategory: suggestedExpenseCategory };
      }
      if (['amountBase', 'cashflowMode', 'cashflowTransactionId'].includes(key)
        && next.cashflowMode === 'linked_transaction' && !manual.has('cashflowSourceAmount')) {
        const selected = snap.transactions.find((row) => row.id === next.cashflowTransactionId);
        const parsedAmount = parseAmountInput(next.amountBase, { allowZero: true });
        next = { ...next, cashflowSourceAmount: !selected || selected.assetId === fixedAsset?.baseCurrencyAssetId
          ? (parsedAmount.ok ? parsedAmount.netAmount : next.amountBase ?? '') : '' };
      }
      if (key === 'status' && next.status === 'active') next = { ...next, replacedDate: '' };
      return next;
    },
    fields: [
      { key: 'name', label: '名称', type: 'text', half: true, required: true, placeholder: '空调滤芯 / 墨盒 / 轮胎' },
      { key: 'amountBase', label: '购买金额', type: 'number', half: true, defaultValue: '0', required: true,
        placeholder: '0.00，支持如 200-10-4',
        hint: (v) => amountExpressionHint(v.amountBase, { fallback: currencyCode ? `按所属物品的记账币种 ${currencyCode} 填写。` : '按所属物品的记账币种填写。' }) },
      { key: 'purchaseDate', label: '购买日期', type: 'date', half: true, defaultValue: asOf, required: true },
      { key: 'purchaseMerchant', label: '购买商户', type: 'payee', payees: snap.payees, categories: snap.categories,
        payeeBinding: { nameKey: 'purchaseMerchant', categoryKey: 'cashflowCategory', type: 'expense', textOnly: true },
        hint: '填写一次即可；同时创建流水时也用作流水商户。关联已有流水不会修改原流水。' },
      { key: 'cashflowMode', label: '资金处理', type: 'select', half: true, defaultValue: 'record_only', options: [
        { value: 'record_only', label: '仅登记金额（不影响余额）' },
        { value: 'linked_transaction', label: '关联已有流水' },
        { value: 'create_transaction', label: '同时创建流水' },
      ], required: true },
      { key: 'cashflowTransactionId', label: '已有支出流水', type: 'select', options: expenseOptions, allowEmpty: true, visibleWhen: (values) => values.cashflowMode === 'linked_transaction', required: true },
      { key: 'cashflowSourceAmount', label: '从该支出分配的金额', type: 'number', half: true, visibleWhen: (values) => values.cashflowMode === 'linked_transaction', required: true,
        hint: '同币种时默认等于购买金额；不同币种请填写原流水币种的金额。' },
      { key: 'cashflowCategory', label: '支出二级分类', type: 'category', options: expenseCategories, defaultValue: suggestedExpenseCategory, allowEmpty: true, ...categoryPickerPreference(snap), visibleWhen: (values) => values.cashflowMode === 'create_transaction', required: true },
      { key: 'cashflowAccountId', label: '付款账户', type: 'select', half: true, options: directionAccountOpts(snap, 'expense'), allowEmpty: !usesAccounts, visibleWhen: (values) => values.cashflowMode === 'create_transaction', required: usesAccounts },
      { key: 'cashflowPayeeId', label: '流水交易对象', type: 'text', hidden: true },
      { key: 'cashflowMerchant', label: '流水商户', type: 'text', hidden: true },
      { key: 'installedDate', label: '安装日期', type: 'date', half: true, hint: '先买来备用可留空；安装后再填写日期和寿命指标。' },
      { key: 'status', label: '当前状态', type: 'select', half: true, options: (values) => [
        { value: 'active', label: values.installedDate ? '使用中' : '待安装／持有中' },
        { value: 'replaced', label: '已更换' }, { value: 'discarded', label: '已丢弃' },
      ] },
      { key: 'replacedDate', label: '更换／丢弃日期', type: 'date', half: true, visibleWhen: (values) => values.status === 'replaced' || values.status === 'discarded', required: true },
      { key: 'category', label: '耗材类别', type: 'text', half: true, section: 'more', hint: '用于物品资料；流水分类在“同时创建流水”时单独选择。' },
      { key: 'usageMetricId', label: '寿命计算指标', type: 'select', half: true, options: metricOptions, allowEmpty: true, section: 'more', visibleWhen: (values) => (!!values.installedDate || !!values.usageMetricId) && metricOptions.length > 0 },
      { key: 'installedAtUsage', label: '安装时读数', type: 'number', half: true, section: 'more', visibleWhen: (values) => !!values.usageMetricId, required: true },
      { key: 'targetLife', label: '目标寿命', type: 'number', half: true, section: 'more', visibleWhen: (values) => !!values.usageMetricId, required: true },
      { key: 'reminderAtRemaining', label: '剩余多少时提醒', type: 'number', half: true, section: 'more', visibleWhen: (values) => !!values.usageMetricId && !!values.targetLife },
      { key: 'cashflowDescription', label: '支出描述', type: 'text', section: 'more', visibleWhen: (values) => values.cashflowMode === 'create_transaction', placeholder: '默认使用“购买耗材 + 名称”' },
      { key: 'note', label: '备注', type: 'textarea', section: 'more' },
    ],
    toValues: (item) => {
      const link = snap.fixedCashflowLinks.find((row) => !row.isDeleted && row.sourceType === 'consumable' && row.sourceId === item.id);
      const transaction = link ? snap.transactions.find((row) => row.id === link.transactionId) : undefined;
      const purchaseMerchant = item.purchaseMerchant || transaction?.merchant || '';
      const createdCashflow = item.cashflowMode === 'create_transaction';
      return {
        name: item.name,
        category: item.category ?? '',
        purchaseMerchant,
        amountBase: item.amountExpression || item.amountBase,
        cashflowMode: item.cashflowMode ?? 'record_only',
        cashflowTransactionId: link?.transactionId ?? '',
        cashflowSourceAmount: link?.sourceAmount ?? item.amountBase,
        cashflowCategory: transaction?.category ?? '',
        cashflowAccountId: transaction?.accountId ?? '',
        cashflowPayeeId: createdCashflow && purchaseMerchant.trim() !== (transaction?.merchant ?? '').trim()
          ? '' : transaction?.payeeId ?? '',
        cashflowMerchant: createdCashflow ? purchaseMerchant : transaction?.merchant ?? '',
        cashflowDescription: transaction?.description ?? '',
        purchaseDate: item.purchaseDate,
        installedDate: item.installedDate ?? '',
        usageMetricId: item.usageMetricId ?? '',
        installedAtUsage: item.installedAtUsage ?? '',
        targetLife: item.targetLife ?? '',
        reminderAtRemaining: item.reminderAtRemaining ?? '',
        status: item.status,
        replacedDate: item.replacedDate ?? '',
        note: item.note ?? '',
      };
    },
    fromValues: (v, existing) => ({
      ...base(existing),
      fixedAssetId: existing?.fixedAssetId ?? fixedAssetId,
      name: v.name,
      category: S(v.category),
      purchaseMerchant: S(v.purchaseMerchant),
      amountBase: (() => { const parsed = parseAmountInput(v.amountBase, { allowZero: true }); return parsed.ok ? parsed.netAmount : D(v.amountBase || 0).toString(); })(),
      amountExpression: (() => { const parsed = parseAmountInput(v.amountBase, { allowZero: true }); return parsed.ok ? parsed.expression : undefined; })(),
      cashflowMode: (v.cashflowMode || 'record_only') as FixedAssetCashflowMode,
      cashflowTransactionId: S(v.cashflowTransactionId),
      cashflowSourceAmount: S(v.cashflowSourceAmount),
      cashflowCategory: S(v.cashflowCategory),
      cashflowAccountId: S(v.cashflowAccountId),
      cashflowPayeeId: S(v.cashflowPayeeId),
      cashflowMerchant: S(v.cashflowMerchant),
      cashflowDescription: S(v.cashflowDescription),
      purchaseDate: v.purchaseDate,
      installedDate: S(v.installedDate),
      usageMetricId: S(v.usageMetricId),
      installedAtUsage: v.usageMetricId ? S(v.installedAtUsage) : undefined,
      targetLife: v.usageMetricId ? S(v.targetLife) : undefined,
      reminderAtRemaining: v.usageMetricId && v.targetLife ? S(v.reminderAtRemaining) : undefined,
      status: v.status as FixedAssetConsumable['status'],
      replacedDate: v.status === 'active' ? undefined : S(v.replacedDate),
      note: S(v.note),
    }) as FixedAssetConsumableFormValue,
    validate: (v) => {
      const parsedAmount = parseAmountInput(v.amountBase, { allowZero: true });
      if (!parsedAmount.ok) return { amountBase: parsedAmount.error } as Record<string, string>;
      if (D(parsedAmount.netAmount).lt(0)) return { amountBase: '成本不能为负数' } as Record<string, string>;
      if (v.installedDate && v.purchaseDate && v.installedDate < v.purchaseDate) return { installedDate: '安装日期不能早于购买日期' } as Record<string, string>;
      if (v.status !== 'active' && !v.replacedDate) return { replacedDate: '请填写更换或丢弃日期' } as Record<string, string>;
      if (v.status !== 'active' && v.replacedDate && v.purchaseDate && v.replacedDate < v.purchaseDate) return { replacedDate: '更换或丢弃日期不能早于购买日期' } as Record<string, string>;
      if (v.status !== 'active' && v.replacedDate && v.installedDate && v.replacedDate < v.installedDate) return { replacedDate: '更换或丢弃日期不能早于安装日期' } as Record<string, string>;
      if (v.usageMetricId && !v.installedAtUsage) return { installedAtUsage: '请填写安装时读数' } as Record<string, string>;
      if (v.usageMetricId && (!v.targetLife || D(v.targetLife).lte(0))) return { targetLife: '目标寿命必须大于 0' } as Record<string, string>;
      if (v.usageMetricId && v.reminderAtRemaining && D(v.reminderAtRemaining).lt(0)) return { reminderAtRemaining: '提醒阈值不能为负数' } as Record<string, string>;
      if (v.cashflowMode !== 'record_only' && !D(parsedAmount.netAmount).gt(0)) return { amountBase: '关联资金时成本必须大于 0' } as Record<string, string>;
      if (v.cashflowMode === 'linked_transaction' && !v.cashflowTransactionId) return { cashflowTransactionId: '请选择已有支出流水' } as Record<string, string>;
      if (v.cashflowMode === 'linked_transaction' && !D(v.cashflowSourceAmount || 0).gt(0)) return { cashflowSourceAmount: '分配金额必须大于 0' } as Record<string, string>;
      if (v.cashflowMode === 'create_transaction' && !v.cashflowCategory) return { cashflowCategory: '请选择支出二级分类' } as Record<string, string>;
      if (v.cashflowMode === 'create_transaction' && usesAccounts && !v.cashflowAccountId) return { cashflowAccountId: '请选择付款账户' } as Record<string, string>;
      return undefined;
    },
  };
}

export function fixedGoalForm(fixedAssetId: string, metrics: FixedAssetUsageMetric[], defaultCost: string, asOf = currentDate()): EntityFormSpec<FixedAssetGoal> {
  const metricOptions = [{ value: '__day__', label: '按天' }, ...metrics.filter((metric) => metric.fixedAssetId === fixedAssetId && metric.isActive).map((metric) => ({ value: metric.id, label: `${metric.name} · ${metric.unit}` }))];
  return {
    title: '使用成本目标',
    fields: [
      { key: 'name', label: '目标名称', type: 'text', half: true, required: true, defaultValue: '使用成本目标' },
      { key: 'metricId', label: '计算口径', type: 'select', half: true, options: metricOptions, required: true },
      { key: 'mode', label: '设置方式', type: 'select', half: true, options: [{ value: 'unit_cost', label: '按目标单位成本' }, { value: 'usage', label: '按目标使用量' }], required: true },
      { key: 'costBasisAmount', label: '目标基数（创建时冻结）', type: 'number', half: true, defaultValue: defaultCost, required: true },
      { key: 'targetUnitCost', label: '目标单位成本', type: 'number', half: true },
      { key: 'targetUsage', label: '目标使用量', type: 'number', half: true },
      { key: 'startDate', label: '开始日期', type: 'date', half: true, defaultValue: asOf, required: true },
      { key: 'status', label: '状态', type: 'select', half: true, options: [{ value: 'active', label: '进行中' }, { value: 'achieved', label: '已达成' }, { value: 'cancelled', label: '已取消' }] },
      { key: 'note', label: '备注', type: 'textarea' },
    ],
    toValues: (goal) => ({ name: goal.name, metricId: goal.metricId ?? '__day__', mode: goal.mode, costBasisAmount: goal.costBasisAmount, targetUnitCost: goal.targetUnitCost ?? '', targetUsage: goal.targetUsage, startDate: goal.startDate, status: goal.status, note: goal.note ?? '' }),
    fromValues: (v, existing) => {
      const cost = D(v.costBasisAmount || 0);
      const selectedMetric = metrics.find((metric) => metric.id === v.metricId);
      const mode = v.mode as FixedAssetGoal['mode'];
      const unitCost = mode === 'unit_cost' ? D(v.targetUnitCost || 0) : cost.div(D(v.targetUsage || 1));
      const targetUsage = mode === 'unit_cost' ? cost.div(D(v.targetUnitCost || 1)).ceil() : D(v.targetUsage || 0);
      return {
        ...base(existing), fixedAssetId: existing?.fixedAssetId ?? fixedAssetId, name: v.name,
        metricId: v.metricId === '__day__' ? undefined : v.metricId,
        unit: v.metricId === '__day__' ? 'day' : selectedMetric?.unit ?? 'custom', customUnit: selectedMetric?.customUnit,
        mode, costBasisAmount: cost.toString(), targetUnitCost: unitCost.toString(), targetUsage: targetUsage.toString(),
        startDate: v.startDate, status: v.status as FixedAssetGoal['status'], note: S(v.note),
      } as FixedAssetGoal;
    },
    validate: (v) => {
      if (D(v.costBasisAmount || 0).lte(0)) return { costBasisAmount: '目标成本基数必须大于 0' } as Record<string, string>;
      if (v.mode === 'unit_cost' && D(v.targetUnitCost || 0).lte(0)) return { targetUnitCost: '目标单位成本必须大于 0' } as Record<string, string>;
      if (v.mode === 'usage' && D(v.targetUsage || 0).lte(0)) return { targetUsage: '目标使用量必须大于 0' } as Record<string, string>;
      return undefined;
    },
  };
}
