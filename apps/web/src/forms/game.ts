import {
  D, formatGameAccountLabel, formatGameSeasonLabel, isValidDay,
  type Game, type GameAccount, type GameSeason, type GameRecord, type GameCashflowMode, type GameCashflowRole,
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

