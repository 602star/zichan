import { ACCOUNT_KINDS } from '../account-fields.js';
import { transactionFormFieldOptions } from '../transactionFormPrefs.js';
import { recommendExpenseCategory } from '../category-defaults.js';
import { readCategoryDefaultPreferences } from '../category-default-preferences.js';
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
import { amountExpressionHint, parseAmountInput } from '../form-number.js';
import type { Snapshot } from '../db/snapshot.js';
import type { EntityFormSpec, FieldDef } from '../ui/EntityFormModal.js';
import { categoryLabel, categoryOptions } from '../transactionMeta.js';
import { moduleCurrencyId } from '../currencyPreferences.js';
import type { AttachmentDraftData } from '../db/attachment-storage.js';

/** trim to undefined for optional string fields */
export const S = (v?: string) => (v && v.trim() !== '' ? v.trim() : undefined);

export interface BaseFields {
  id: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  isDeleted: boolean;
  archivedAt?: string;
  archiveReason?: string;
  mergedIntoId?: string;
}
export function base(existing?: unknown): BaseFields {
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
export const assetOpts = (s: Snapshot) => s.assets.filter((a) => !a.isDeleted).map((a) => ({ value: a.id, label: a.code }));
export const accountOpts = (s: Snapshot) => s.accounts.filter((a) => !a.isDeleted && a.isActive !== false).map((a) => ({ value: a.id, label: a.name }));
export const directionAccountOpts = (s: Snapshot, type: string) => {
  const selected = defaultTransactionAccount(s.accounts, s.setting, type);
  return s.accounts.filter((a) => !a.isDeleted && a.isActive !== false && !isLegacyExternalAccount(a))
    .sort((a, b) => Number(b.id === selected) - Number(a.id === selected)).map((a) => ({ value: a.id, label: a.name }));
};
export function payeeFields(snap: Snapshot, key = 'payeeId', nameKey = 'merchant', extra: Partial<FieldDef> = {}): FieldDef[] {
  return [
    { key, label: '商家 / 平台', type: 'payee', payees: snap.payees, categories: snap.categories,
      relatedValueKeys: [nameKey], payeeBinding: { nameKey }, ...extra },
    { key: nameKey, label: '交易对象名称', type: 'text', hidden: true },
  ];
}
export const locationOpts = (s: Snapshot) => s.transactionLocations.filter((l) => !l.isDeleted && l.isActive).map((l) => ({ value: l.id, name: l.name, label: l.address ? `${l.name} · ${l.address}` : l.name }));
export const categoryPickerPreference = (s: Snapshot) => ({ categoryShowHiddenDefault: s.setting?.categoryPickerDefaultScope === 'all' });
/** Asset options with the settlement currency first, so new forms default to it. */
export const settlementOpts = (s: Snapshot, preferredId = s.setting?.baseCurrencyAssetId) => {
  const baseId = preferredId;
  const all = s.assets.filter((a) => !a.isDeleted);
  return [...all]
    .sort((a, b) => (b.id === baseId ? 1 : 0) - (a.id === baseId ? 1 : 0))
    .map((a) => ({ value: a.id, label: a.code }));
};
export const gameOpts = (s: Snapshot) => s.games.filter((g) => !g.isDeleted && g.isActive !== false && !g.mergedIntoId).map((g) => ({ value: g.id, label: g.name }));
export const seasonOpts = (s: Snapshot, gameId?: string) => s.seasons.filter((x) => !x.isDeleted && !x.archivedAt && !x.mergedIntoId && (!gameId || x.gameId === gameId)).map((x) => ({ value: x.id, label: formatGameSeasonLabel(x) }));
export const gameAccountOpts = (s: Snapshot, gameId?: string) => {
  const rows = s.gameAccounts.filter((a) => !a.isDeleted && !a.archivedAt && !a.mergedIntoId && a.status === 'active' && (!gameId || a.gameId === gameId));
  const multiServer = new Set(rows.map((a) => a.serverName?.trim()).filter(Boolean)).size > 1;
  return rows.map((a) => ({
    value: a.id,
    label: formatGameAccountLabel(a),
    groupName: multiServer ? (a.serverName?.trim() || '未分区服') : undefined,
  }));
};
export const fixedCategoryOpts = (s: Snapshot, parentsOnly = false) => {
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

export const ASSET_TYPES = [
  { value: 'fiat', label: '法币' }, { value: 'stablecoin', label: '稳定币' },
  { value: 'crypto', label: '加密货币' }, { value: 'stock', label: '股票' },
  { value: 'fund', label: '基金 / ETF' }, { value: 'bond', label: '债券 / 固收' },
  { value: 'precious_metal', label: '贵金属' }, { value: 'game', label: '游戏货币' },
  { value: 'fixed', label: '物品资产' },
];

export const REC_TYPES = [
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
export const FIXED_STATUS = Object.entries(FIXED_STATUS_LABELS).map(([value, label]) => ({ value, label }));
export const FIXED_EVENTS = Object.entries(FIXED_EVENT_LABELS).map(([value, label]) => ({ value, label }));
export const FIXED_USAGE_UNITS = [
  { value: 'count', label: '次数' }, { value: 'km', label: '公里' },
  { value: 'hour', label: '实际使用小时' }, { value: 'custom', label: '自定义单位' },
];
export const FIXED_ENTRY_MODES = [{ value: 'increment', label: '每次增加量' }, { value: 'meter', label: '当前累计读数' }];
export const GACC_STATUS = [{ value: 'active', label: '正常' }, { value: 'inactive', label: '停用' }, { value: 'sold', label: '出售' }, { value: 'banned', label: '封禁' }];
export const SEASON_STATUS = [{ value: 'upcoming', label: '未开始' }, { value: 'active', label: '进行中' }, { value: 'ended', label: '已结束' }];
export const CATEGORY_TYPES = [{ value: 'expense', label: '支出' }, { value: 'income', label: '收入' }];
export const TX_TYPES_STANDARD = [{ value: 'expense', label: '支出' }, { value: 'income', label: '收入' }, { value: 'transfer', label: '转账' }];
export const TX_TYPES = [...TX_TYPES_STANDARD, { value: 'refund', label: '退款' }];
export const TX_TYPES_BASIC = TX_TYPES.filter((t) => t.value !== 'transfer');
export const SCHEDULE_FREQ = [
  { value: 'daily', label: '每日' }, { value: 'weekly', label: '每周' },
  { value: 'monthly', label: '每月' }, { value: 'yearly', label: '每年' },
];
export const SCHEDULE_STATUS = [{ value: 'active', label: '启用' }, { value: 'paused', label: '暂停' }];
export const DCA_FREQ = [
  { value: 'daily', label: '每日' }, { value: 'weekly', label: '每周' },
  { value: 'monthly', label: '每月' }, { value: 'manual', label: '手动' },
];
export const DCA_STATUS = [{ value: 'active', label: '启用' }, { value: 'paused', label: '暂停' }, { value: 'ended', label: '结束' }];

export interface LedgerFormOptions {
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

export function defaultSettlementAssetId(snap: Snapshot): string {
  return moduleCurrencyId(snap.setting, 'transaction', settlementOpts(snap)[0]?.value ?? '');
}
export function currentTime(): string {
  return new Date().toTimeString().slice(0, 5);
}
export function currentDate(): string {
  return localToday();
}
export function currentTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}
export function splitList(v?: string): string[] {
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
export function parseAttachmentDrafts(v?: string): AttachmentDraft[] {
  try {
    const parsed = JSON.parse(v || '[]') as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((x): x is AttachmentDraft => !!x && typeof x === 'object' && typeof (x as AttachmentDraft).fileName === 'string')
      : [];
  } catch {
    return [];
  }
}
