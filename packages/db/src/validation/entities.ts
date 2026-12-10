import { duplicateMasterData, DuplicateMasterDataError } from '../master-data-identity.js';
import {
  assertCalendarEntry,
  parseCalendarPreferences,
  D,
  isValidEntityIcon,
  assertCostBasisOpening,
  assertCostQuoteSnapshot,
  transactionCostFingerprint,
  parseFixedWorkspace,
  fixedLocationMoves,
  parseFixedOperatingCost,
  round,
  isLegacyExternalAccount,
  accountBalanceTiming,
  assertDcaExecutionShape,
  assertDcaPlanShape,
  assertScheduledExecutionShape,
  assertTransactionShape,
  isValidDay,
  normalizeOccurrence,
  type CalendarEntry,
  type Account,
  type Asset,
  type BaseEntity,
  type BudgetCategory,
  type Category,
  type FixedAssetCategory,
  type FixedAsset,
  type Payee,
  type ScheduledTransaction,
  type Transaction,
} from '@zichan/core';
import type { SqlDriver } from '../driver.js';
import { TABLES, type TableSpec } from '../tables.js';
import {
  ACCOUNT_KINDS,
  ASSET_TYPES,
  FIXED_ASSET_STATUSES,
  FIXED_EVENT_TYPES,
  GAME_ACCOUNT_STATUSES,
  GAME_RECORD_TYPES,
  GAME_SEASON_STATUSES,
  LOT_STATUSES,
  SCHEDULE_ANCHORS,
  SCHEDULE_CATCH_UP,
  SCHEDULE_FREQUENCIES,
  SCHEDULE_STATUSES,
  activeAccount,
  activeAsset,
  decimal,
  decimalPlaces,
  fail,
  fixedLeafCategory,
  getEntity,
  isActive,
  isAllowedReference,
  leafCategory,
  listEntities,
  normalizedName,
  requireText,
  throwIssues,
  type DomainValidationIssue,
} from './helpers.js';
import { accountReferenceCount, assetReferenceCount, categoryReferenceCount, fixedCategoryReferenceCount, validateEntityDelete } from './references.js';

export function validateCategoryHierarchySnapshot(
  categories: Category[],
  candidate: Category,
  current: Category | undefined,
  referenceCount: number,
  allowInactiveReferences = false,
): DomainValidationIssue[] {
  const issues: DomainValidationIssue[] = [];
  const activeRows = categories
    .filter((row) => row.id !== candidate.id && isActive(row))
    .concat(isActive(candidate) ? [candidate] : []);
  const referenceRows = allowInactiveReferences
    ? categories.filter((row) => row.id !== candidate.id && !row.isDeleted).concat(!candidate.isDeleted ? [candidate] : [])
    : activeRows;
  const parent = candidate.parentId ? referenceRows.find((row) => row.id === candidate.parentId) : undefined;
  const children = activeRows.filter((row) => row.parentId === candidate.id);

  if (!candidate.name.trim()) issues.push({ field: 'name', message: '分类名称不能为空' });
  if (candidate.type !== 'income' && candidate.type !== 'expense') {
    issues.push({ field: 'type', message: '分类类型无效' });
  }
  if (candidate.parentId === candidate.id) issues.push({ field: 'parentId', message: '分类不能把自己设为父级' });
  if (candidate.parentId && !parent) issues.push({ field: 'parentId', message: '父级分类不存在或已归档' });
  if (parent?.parentId) issues.push({ field: 'parentId', message: '分类最多支持一级和二级两层' });
  if (parent && parent.type !== candidate.type) issues.push({ field: 'parentId', message: '父子分类的收支类型必须一致' });
  if (candidate.parentId && children.length) issues.push({ field: 'parentId', message: '包含子分类的一级分类不能再设为二级分类' });
  if (children.some((row) => row.type !== candidate.type)) {
    issues.push({ field: 'type', message: '一级分类类型必须与全部二级分类一致' });
  }
  if (activeRows.some((row) => row.id !== candidate.id
    && row.type === candidate.type
    && (row.parentId ?? '') === (candidate.parentId ?? '')
    && normalizedName(row.name) === normalizedName(candidate.name))) {
    issues.push({ field: 'name', message: '同一父级下已经存在同名分类' });
  }
  if (current && referenceCount > 0 && current.type !== candidate.type) {
    issues.push({ field: 'type', message: '已被引用的分类不能修改收入/支出类型，请使用合并迁移' });
  }
  if (current && referenceCount > 0 && (current.parentId ?? '') !== (candidate.parentId ?? '')) {
    issues.push({ field: 'parentId', message: '已被引用的分类不能移动层级，请使用合并迁移' });
  }
  return issues;
}

export function validateAssetMutationSnapshot(
  candidate: Asset,
  current: Asset | undefined,
  referenceCount: number,
): DomainValidationIssue[] {
  const issues: DomainValidationIssue[] = [];
  if (!candidate.code.trim()) issues.push({ field: 'code', message: '资产代码不能为空' });
  if (!candidate.name.trim()) issues.push({ field: 'name', message: '资产名称不能为空' });
  if (!ASSET_TYPES.has(candidate.type)) issues.push({ field: 'type', message: '资产类型无效' });
  if (!Number.isSafeInteger(candidate.decimals) || candidate.decimals < 0 || candidate.decimals > 24) {
    issues.push({ field: 'decimals', message: '资产精度必须是 0 到 24 的整数' });
  }
  if (current && referenceCount > 0 && normalizedName(current.code) !== normalizedName(candidate.code)) {
    issues.push({ field: 'code', message: '已被引用的资产不能修改代码，请新建资产后迁移' });
  }
  if (current && referenceCount > 0 && current.type !== candidate.type) {
    issues.push({ field: 'type', message: '已被引用的资产不能修改类型，请新建资产后迁移' });
  }
  if (current && referenceCount > 0 && candidate.decimals < current.decimals) {
    issues.push({ field: 'decimals', message: '已被引用的资产不能降低精度' });
  }
  return issues;
}


async function validateCategoryWrite(
  driver: SqlDriver,
  candidate: Category,
  current?: Category,
  allowReferencedChanges = false,
  allowInactiveReferences = false,
): Promise<void> {
  if (!isValidEntityIcon(candidate.icon)) fail('图标格式无效或图片过大', 'icon');
  const categories = await listEntities<Category>(driver, TABLES.categories);
  const refs = current && !allowReferencedChanges ? await categoryReferenceCount(driver, current.id) : 0;
  throwIssues(validateCategoryHierarchySnapshot(categories, candidate, current, refs, allowInactiveReferences));
}

async function validateFixedCategoryWrite(
  driver: SqlDriver,
  candidate: FixedAssetCategory,
  current?: FixedAssetCategory,
  allowReferencedChanges = false,
  allowInactiveReferences = false,
): Promise<void> {
  requireText(candidate.name, '物品分类名称', 'name');
  const categories = await listEntities<FixedAssetCategory>(driver, TABLES.fixedAssetCategories);
  const activeRows = categories.filter((row) => row.id !== candidate.id && isActive(row));
  const referenceRows = allowInactiveReferences
    ? categories.filter((row) => row.id !== candidate.id && !row.isDeleted)
    : activeRows;
  const parent = candidate.parentId ? referenceRows.find((row) => row.id === candidate.parentId) : undefined;
  const children = activeRows.filter((row) => row.parentId === candidate.id);
  if (candidate.parentId === candidate.id) fail('分类不能把自己设为父级', 'parentId');
  if (candidate.parentId && !parent) fail('父级物品分类不存在或已归档', 'parentId');
  if (parent?.parentId) fail('物品分类最多支持一级和二级两层', 'parentId');
  if (candidate.parentId && children.length) fail('包含子分类的一级分类不能再设为二级分类', 'parentId');
  if (activeRows.some((row) => (row.parentId ?? '') === (candidate.parentId ?? '')
    && normalizedName(row.name) === normalizedName(candidate.name))) {
    fail('同一父级下已经存在同名物品分类', 'name');
  }
  if (current && !allowReferencedChanges && await fixedCategoryReferenceCount(driver, current.id) > 0
    && (current.parentId ?? '') !== (candidate.parentId ?? '')) {
    fail('已被引用的物品分类不能移动层级，请使用合并迁移', 'parentId');
  }
}


async function validateAssetWrite(
  driver: SqlDriver,
  candidate: Asset,
  current?: Asset,
  allowReferencedChanges = false,
): Promise<void> {
  const refs = current && !allowReferencedChanges ? await assetReferenceCount(driver, current.id) : 0;
  throwIssues(validateAssetMutationSnapshot(candidate, current, refs));
  const assets = await listEntities<Asset>(driver, TABLES.assets);
  if (assets.some((row) => row.id !== candidate.id && isActive(row)
    && normalizedName(row.code) === normalizedName(candidate.code))) {
    fail('已经存在相同代码的资产', 'code');
  }
}

async function validateAccountWrite(
  driver: SqlDriver,
  candidate: Account,
  current?: Account,
  allowReferencedChanges = false,
): Promise<void> {
  requireText(candidate.name, '账户名称', 'name');
  if (candidate.purpose && !['funds', 'default_expense', 'default_income'].includes(candidate.purpose)) fail('账户用途无效', 'purpose');
  if (current && !allowReferencedChanges && current.purpose !== candidate.purpose) fail('账户用途不能直接修改', 'purpose');
  if ([candidate.openingBalance, candidate.openingAssetId, candidate.balanceStartAt, candidate.balanceStartDate].some((v) => v !== undefined)) {
    if (candidate.openingBalance === undefined || !candidate.openingAssetId || !candidate.balanceStartAt || !candidate.balanceStartDate) fail('请完整填写余额、币种及余额起点', 'openingBalance');
    const asset = await activeAsset(driver, candidate.openingAssetId, 'openingAssetId');
    decimal(candidate.openingBalance, '起始余额', 'openingBalance');
    if (decimalPlaces(candidate.openingBalance) > asset.decimals) fail('起始余额超过币种精度', 'openingBalance');
    if (!Number.isFinite(Date.parse(candidate.balanceStartAt)) || new Date(candidate.balanceStartAt).toISOString() !== candidate.balanceStartAt || !isValidDay(candidate.balanceStartDate)) fail('余额起点无效', 'balanceStartAt');
  }
  if (candidate.balanceCheckpoints) {
    if (!Array.isArray(candidate.balanceCheckpoints)) fail('余额核对参照无效', 'balanceCheckpoints');
    for (const point of candidate.balanceCheckpoints) {
      if (!point || !Number.isFinite(Date.parse(point.at)) || !isValidDay(point.date)) fail('余额核对参照时间无效', 'balanceCheckpoints');
      await activeAsset(driver, point.assetId, 'balanceCheckpoints', true);
      decimal(point.balance, '参照余额', 'balanceCheckpoints');
    }
  }
  if (current && !allowReferencedChanges && await accountReferenceCount(driver, current.id) > 0) {
    for (const key of ['openingBalance', 'openingAssetId', 'balanceStartAt', 'balanceStartDate'] as const) {
      if (candidate[key] !== current[key]) fail('已有流水的余额起点请通过核对流程调整', key);
    }
  }
  if (!ACCOUNT_KINDS.has(candidate.kind)) fail('账户类型无效', 'kind');
  if (current && !allowReferencedChanges && await accountReferenceCount(driver, current.id) > 0 && current.kind !== candidate.kind) {
    fail('已被引用的账户不能修改类型，请新建账户后迁移', 'kind');
  }
  const validMonthDay = (value: number | undefined) =>
    value === undefined || (Number.isInteger(value) && value >= 1 && value <= 31);
  if (!validMonthDay(candidate.statementDay)) fail('账单日必须是 1-31', 'statementDay');
  if (!validMonthDay(candidate.paymentDueDay)) fail('还款日必须是 1-31', 'paymentDueDay');
  if (candidate.kind === 'credit_card') {
    if (candidate.statementDay === undefined) fail('信用卡必须填写账单日', 'statementDay');
    if (candidate.paymentDueDay === undefined) fail('信用卡必须填写还款日', 'paymentDueDay');
    if (candidate.creditLimit !== undefined && !decimal(candidate.creditLimit, '信用额度', 'creditLimit').gt(0)) {
      fail('信用额度必须大于 0', 'creditLimit');
    }
  } else if (candidate.statementDay !== undefined || candidate.paymentDueDay !== undefined || candidate.creditLimit !== undefined) {
    fail('只有信用卡账户可以填写账单日、还款日和信用额度', 'kind');
  }
  if (candidate.kind === 'loan') {
    if (candidate.loanPrincipal !== undefined && !decimal(candidate.loanPrincipal, '贷款本金', 'loanPrincipal').gt(0)) {
      fail('贷款本金必须大于 0', 'loanPrincipal');
    }
    if (candidate.annualInterestRate !== undefined) {
      const rate = decimal(candidate.annualInterestRate, '年利率', 'annualInterestRate');
      if (rate.lt(0) || rate.gt(100)) fail('年利率必须在 0-100 之间', 'annualInterestRate');
    }
    if (candidate.loanStartDate && !isValidDay(candidate.loanStartDate)) fail('贷款开始日期无效', 'loanStartDate');
    if (candidate.loanEndDate && !isValidDay(candidate.loanEndDate)) fail('贷款结束日期无效', 'loanEndDate');
    if (candidate.loanStartDate && candidate.loanEndDate && candidate.loanEndDate < candidate.loanStartDate) {
      fail('贷款结束日期不能早于开始日期', 'loanEndDate');
    }
  } else if (
    candidate.loanPrincipal !== undefined
    || candidate.annualInterestRate !== undefined
    || candidate.loanStartDate !== undefined
    || candidate.loanEndDate !== undefined
  ) {
    fail('只有贷款账户可以填写贷款条款', 'kind');
  }
}

async function validatePayeeWrite(
  driver: SqlDriver,
  candidate: Payee,
  allowInactiveReferences = false,
): Promise<void> {
  requireText(candidate.name, '商户名称', 'name');
  if (!isValidEntityIcon(candidate.icon)) fail('图标格式无效或图片过大', 'icon');
  if (candidate.defaultCategory) {
    const category = await getEntity<Category>(driver, TABLES.categories, candidate.defaultCategory);
    if (!isAllowedReference(category, allowInactiveReferences) || !category.parentId) {
      fail('商户默认分类必须是启用的二级分类', 'defaultCategory');
    }
  }
  if (candidate.defaultAccountId) {
    await activeAccount(driver, candidate.defaultAccountId, 'defaultAccountId', allowInactiveReferences);
  }
}

export async function validateTransactionWrite(
  driver: SqlDriver,
  transaction: Transaction,
  allowReferencedChanges = false,
  allowInactiveReferences = false,
): Promise<void> {
  try {
    assertTransactionShape(transaction);
    if (transaction.costQuote) {
      assertCostQuoteSnapshot(transaction.costQuote);
      if (transaction.costQuote.dependencyFingerprint !== transactionCostFingerprint(transaction, transaction.costQuote.baseCurrencyAssetId)) {
        fail('数量、币种或时间已变化，请重新确认折算价值，或清除后以未知成本保存', 'costQuote');
      }
      if (transaction.costQuote.quoteDate && transaction.costQuote.quoteDate > transaction.date) fail('不能采用交易日期之后的行情', 'costQuote');
      await activeAsset(driver, transaction.costQuote.baseCurrencyAssetId, 'costQuote.baseCurrencyAssetId', allowInactiveReferences);
    }
  } catch (error) {
    fail(error instanceof Error ? error.message : '流水结构无效');
  }
  const amount = decimal(transaction.amount, '金额', 'amount');
  if (!amount.gt(0)) fail('金额必须大于 0', 'amount');
  const asset = await activeAsset(driver, transaction.assetId, 'assetId', allowInactiveReferences);
  if (decimalPlaces(transaction.amount) > asset.decimals) fail(`金额最多支持 ${asset.decimals} 位小数`, 'amount');
  const setting = await driver.get<{ ledger_mode?: string }>('SELECT ledger_mode FROM settings WHERE is_deleted = 0 ORDER BY rowid LIMIT 1');
  const accountRequired = (setting?.ledger_mode ?? 'spending') !== 'spending';

  for (const id of [transaction.accountId, transaction.transferAccountId].filter(Boolean) as string[]) {
    const account = await getEntity<Account>(driver, TABLES.accounts, id);
    if (!account) continue;
    if (transaction.balanceTiming && transaction.balanceTimingAccountId === account.id) {
      const derivedTiming = accountBalanceTiming(account, { ...transaction, balanceTiming: undefined, balanceTimingAccountId: undefined });
      if (derivedTiming !== 'unknown' && derivedTiming !== transaction.balanceTiming) fail('起点先后选择与交易日期时间不一致，请重新确认', 'balanceTiming');
    }
    if ((!account.openingAssetId || account.openingAssetId === (id === transaction.transferAccountId ? transaction.transferAssetId ?? transaction.assetId : transaction.assetId)) && accountBalanceTiming(account, transaction) === 'unknown') {
      fail('请确认这笔收支发生在余额起点之前还是之后', 'balanceTiming');
    }
  }
  if (transaction.balanceTiming && (!['before', 'after'].includes(transaction.balanceTiming) || transaction.balanceTimingAccountId !== transaction.accountId)) fail('余额起点归属选择无效', 'balanceTiming');
  if (transaction.type === 'transfer') {
    if (!transaction.accountId || !transaction.transferAccountId) fail('转账必须填写转出和转入账户', 'accountId');
    await activeAccount(driver, transaction.accountId, 'accountId', allowInactiveReferences);
    await activeAccount(driver, transaction.transferAccountId, 'transferAccountId', allowInactiveReferences);
    if (transaction.accountId === transaction.transferAccountId) fail('转出和转入账户不能相同', 'transferAccountId');
    const target = await activeAsset(driver, transaction.transferAssetId ?? '', 'transferAssetId', allowInactiveReferences);
    const transferAmount = decimal(transaction.transferAmount, '转入金额', 'transferAmount');
    if (!transferAmount.gt(0)) fail('转入金额必须大于 0', 'transferAmount');
    if (decimalPlaces(transaction.transferAmount) > target.decimals) {
      fail(`转入金额最多支持 ${target.decimals} 位小数`, 'transferAmount');
    }
  } else if (transaction.accountId) {
    await activeAccount(driver, transaction.accountId, 'accountId', allowInactiveReferences);
  } else if (accountRequired || transaction.type === 'adjustment') {
    fail('当前账本模式必须选择账户', 'accountId');
  }

  if (transaction.type === 'income' || transaction.type === 'expense') {
    await leafCategory(driver, transaction.category, transaction.type, 'category', allowInactiveReferences);
  } else if (transaction.type === 'refund') {
    await leafCategory(driver, transaction.category, 'expense', 'category', allowInactiveReferences);
    const original = transaction.refundForId
      ? await getEntity<Transaction>(driver, TABLES.transactions, transaction.refundForId)
      : undefined;
    if (!original || original.isDeleted || original.recordState === 'voided' || original.type !== 'expense') {
      fail('退款只能关联有效的原支出', 'refundForId');
    }
    if (transaction.refundAppliedAssetId !== original.assetId) fail('退款冻结币种必须与原支出一致', 'refundAppliedAssetId');
    if (transaction.category !== original.category) fail('退款分类必须继承原支出分类', 'category');
    if (transaction.originalDateSnapshot !== original.date || transaction.originalAmountSnapshot !== original.amount) {
      fail('退款缺少有效的原支出日期或金额快照', 'originalDateSnapshot');
    }
    const refunds = await listEntities<Transaction>(driver, TABLES.transactions);
    const alreadyApplied = refunds
      .filter((row) => row.id !== transaction.id
        && !row.isDeleted
        && row.recordState !== 'voided'
        && row.type === 'refund'
        && row.refundForId === original.id)
      .reduce((total, row) => total.plus(row.refundAppliedAmount ?? row.amount), D(0));
    if (alreadyApplied.plus(transaction.refundAppliedAmount ?? transaction.amount).gt(original.amount)) {
      fail(`退款冲减超过原支出，最多还可冲减 ${D(original.amount).minus(alreadyApplied).toString()}`, 'refundAppliedAmount');
    }
  } else if (transaction.type === 'adjustment') {
    if (!transaction.reconciliationSessionId || !transaction.adjustmentDirection) {
      fail('余额调整必须关联对账批次和调整方向');
    }
  }

  if (transaction.type === 'expense') {
    const refunds = await listEntities<Transaction>(driver, TABLES.transactions);
    const linkedRefunds = refunds.filter((row) => !row.isDeleted
      && row.recordState !== 'voided'
      && row.type === 'refund'
      && row.refundForId === transaction.id);
    const applied = linkedRefunds
      .reduce((total, row) => total.plus(row.refundAppliedAmount ?? row.amount), D(0));
    if (applied.gt(transaction.amount)) fail(`支出金额不能低于已退款金额 ${applied.toString()}`, 'amount');
    if (!allowReferencedChanges && linkedRefunds.some((refund) => refund.refundAppliedAssetId !== transaction.assetId)) {
      fail('已有退款的支出不能修改币种，请先作废关联退款', 'assetId');
    }
  }

  if (transaction.payeeId) {
    const payee = await getEntity<Payee>(driver, TABLES.payees, transaction.payeeId);
    if (!isAllowedReference(payee, allowInactiveReferences)) fail('商户不存在或已归档', 'payeeId');
  }
  if (transaction.locationId) {
    const location = await driver.get<{ is_deleted: number; is_active: number }>(
      'SELECT is_deleted, is_active FROM transaction_locations WHERE id = ?',
      [transaction.locationId],
    );
    if (!location || location.is_deleted || (!allowInactiveReferences && !location.is_active)) {
      fail('地点不存在或已停用', 'locationId');
    }
  }
  for (const tagId of transaction.tagIds ?? []) {
    const tag = await driver.get<{ is_deleted: number; is_active: number }>(
      'SELECT is_deleted, is_active FROM transaction_tags WHERE id = ?',
      [tagId],
    );
    if (!tag || tag.is_deleted || (!allowInactiveReferences && !tag.is_active)) {
      fail(`标签不存在或已停用：${tagId}`, 'tagIds');
    }
  }
}

async function budgetCategory(
  driver: SqlDriver,
  id: string,
  field: string,
  allowInactiveReferences = false,
): Promise<Category> {
  const category = await getEntity<Category>(driver, TABLES.categories, id);
  if (!isAllowedReference(category, allowInactiveReferences)) fail(`分类不存在或已归档：${id}`, field);
  if (category.type !== 'expense') fail('预算只支持支出分类', field);
  if (!category.parentId) return category;
  return leafCategory(driver, id, 'expense', field, allowInactiveReferences);
}

async function validateBudgetWrite(
  driver: SqlDriver,
  budget: BudgetCategory,
  allowInactiveReferences = false,
): Promise<void> {
  if (!/^\d{4}-\d{2}$/.test(budget.month)) fail('预算月份必须使用 YYYY-MM', 'month');
  await budgetCategory(driver, budget.category, 'category', allowInactiveReferences);
  const asset = await activeAsset(driver, budget.assetId, 'assetId', allowInactiveReferences);
  const amount = decimal(budget.plannedAmount, '预算金额', 'plannedAmount');
  if (amount.lt(0)) fail('预算金额不能小于 0', 'plannedAmount');
  if (decimalPlaces(budget.plannedAmount) > asset.decimals) fail('预算金额超过币种精度', 'plannedAmount');
}

async function validateScheduledWrite(
  driver: SqlDriver,
  row: ScheduledTransaction,
  allowInactiveReferences = false,
): Promise<void> {
  requireText(row.name, '定期交易名称', 'name');
  if (!SCHEDULE_FREQUENCIES.has(row.frequency)) fail('定期交易频率无效', 'frequency');
  if (!SCHEDULE_STATUSES.has(row.status)) fail('定期交易状态无效', 'status');
  if (!SCHEDULE_ANCHORS.has(row.anchorMode)) fail('定期交易月末规则无效', 'anchorMode');
  if (!SCHEDULE_CATCH_UP.has(row.catchUpPolicy)) fail('定期交易补齐策略无效', 'catchUpPolicy');
  normalizeOccurrence({ date: row.anchorDate, time: row.time, timezone: row.timezone, timePrecision: row.time ? 'minute' : 'day' });
  const asset = await activeAsset(driver, row.assetId, 'assetId', allowInactiveReferences);
  if (!decimal(row.amount, '定期金额', 'amount').gt(0)) fail('定期金额必须大于 0', 'amount');
  if (decimalPlaces(row.amount) > asset.decimals) fail('定期金额超过币种精度', 'amount');
  if (row.type === 'transfer') {
    if (!row.accountId || !row.transferAccountId) fail('定期转账必须填写双方账户', 'accountId');
    await activeAccount(driver, row.accountId, 'accountId', allowInactiveReferences);
    await activeAccount(driver, row.transferAccountId, 'transferAccountId', allowInactiveReferences);
    if (row.accountId === row.transferAccountId) fail('转出和转入账户不能相同', 'transferAccountId');
    await activeAsset(driver, row.transferAssetId ?? '', 'transferAssetId', allowInactiveReferences);
  } else if (row.type === 'income' || row.type === 'expense') {
    await leafCategory(driver, row.category, row.type, 'category', allowInactiveReferences);
    if (row.accountId) await activeAccount(driver, row.accountId, 'accountId', allowInactiveReferences);
  } else {
    fail('定期交易只支持收入、支出或转账', 'type');
  }
  if (row.payeeId) {
    const payee = await getEntity<Payee>(driver, TABLES.payees, row.payeeId);
    if (!isAllowedReference(payee, allowInactiveReferences)) fail('定期交易商户不存在或已归档', 'payeeId');
  }
}

async function validateReferenceEntity(
  driver: SqlDriver,
  entityType: string,
  row: Record<string, unknown>,
  allowInactiveReferences = false,
): Promise<void> {
  const ref = async (spec: TableSpec, id: unknown, field: string, label: string) => {
    if (typeof id !== 'string' || !id) fail(`${label}不能为空`, field);
    const target = await getEntity<BaseEntity>(driver, spec, id);
    if (!target || target.isDeleted) fail(`${label}不存在`, field);
  };
  switch (entityType) {
    case 'cost_basis_opening': {
      const opening = row as unknown as import('@zichan/core').CostBasisOpening;
      assertCostBasisOpening(opening);
      await activeAsset(driver, opening.baseCurrencyAssetId, 'baseCurrencyAssetId', allowInactiveReferences);
      for (const item of opening.items) {
        const asset = await activeAsset(driver, item.assetId, 'items.assetId', true);
        if (asset.type === 'game' || asset.type === 'fixed') fail('游戏和物品资产不使用金融成本起点', 'items.assetId');
      }
      break;
    }
    case 'conversion_operation':
      if (!Array.isArray(row['chainIds']) || row['chainIds'].length === 0 || new Set(row['chainIds']).size !== row['chainIds'].length
        || row['chainIds'].some((id) => typeof id !== 'string' || !id)) fail('连续转换需要不重复的有序子记录', 'chainIds');
      if (row['recordState'] !== undefined && row['recordState'] !== 'active' && row['recordState'] !== 'voided') fail('连续转换状态无效', 'recordState');
      break;
    case 'calendar_entry':
      try { assertCalendarEntry(row as unknown as CalendarEntry); } catch (error) { fail(error instanceof Error ? error.message : '日历事项无效'); }
      break;
    case 'calendar_occurrence_state': {
      if (!isValidDay(String(row['occurrenceDate'] ?? '')) || !['completed', 'skipped', 'open'].includes(String(row['status']))) fail('日历事项处理状态无效');
      const entry = await getEntity<CalendarEntry>(driver, TABLES.calendarEntries, String(row['entryId'] ?? ''));
      if (!entry) fail('日历事项不存在', 'entryId');
      // Keep historical states after a series changes its anchor or recurrence.
      // Interactive commands validate the current occurrence before writing.
      if (row['snoozedUntil'] && !Number.isFinite(Date.parse(String(row['snoozedUntil'])))) fail('稍后提醒时间无效');
      break;
    }
    case 'setting':
      for (const field of ['expenseDefaultAccountId', 'incomeDefaultAccountId'] as const) {
        if (!row[field]) continue;
        const account = await getEntity<Account>(driver, TABLES.accounts, String(row[field]));
        if (!account || account.isDeleted || (!allowInactiveReferences && (account.isActive === false || account.archivedAt)) || isLegacyExternalAccount(account)) fail('请选择启用的默认账户', field);
      }
      if (row['fixedAssetWorkspaceJson']) parseFixedWorkspace(String(row['fixedAssetWorkspaceJson']));
      if (row['calendarPreferencesJson']) parseCalendarPreferences(String(row['calendarPreferencesJson']));
      await activeAsset(driver, String(row['baseCurrencyAssetId'] ?? ''), 'baseCurrencyAssetId', allowInactiveReferences);
      for (const field of ['transactionDefaultAssetId', 'investmentCostAssetId', 'fixedAssetDefaultCurrencyAssetId', 'gameDefaultSettlementAssetId']) {
        if (row[field]) await activeAsset(driver, String(row[field]), field, allowInactiveReferences);
      }
      if (row['ledgerKind'] !== undefined && row['ledgerKind'] !== 'personal' && row['ledgerKind'] !== 'demo') {
        fail('账本类型无效', 'ledgerKind');
      }
      if (row['initializedAt'] !== undefined
        && (typeof row['initializedAt'] !== 'string' || Number.isNaN(Date.parse(row['initializedAt'])))) {
        fail('账本初始化时间无效', 'initializedAt');
      }
      break;
    case 'price_mark':
      await activeAsset(driver, String(row['assetId'] ?? ''), 'assetId', allowInactiveReferences);
      await activeAsset(driver, String(row['quoteAssetId'] ?? ''), 'quoteAssetId', allowInactiveReferences);
      if (!decimal(row['price'], '价格', 'price').gt(0)) fail('价格必须大于 0', 'price');
      break;
    case 'lot': {
      const asset = await activeAsset(driver, String(row['assetId'] ?? ''), 'assetId', allowInactiveReferences);
      await activeAsset(driver, String(row['baseCurrencyAssetId'] ?? ''), 'baseCurrencyAssetId', allowInactiveReferences);
      if (row['nativeCostAssetId']) {
        await activeAsset(driver, String(row['nativeCostAssetId']), 'nativeCostAssetId', allowInactiveReferences);
      }
      if (row['sourceChainId']) await ref(TABLES.conversionChains, row['sourceChainId'], 'sourceChainId', '来源转换');
      if (row['sourceDcaExecutionId']) await ref(TABLES.dcaExecutions, row['sourceDcaExecutionId'], 'sourceDcaExecutionId', '定投执行');
      const original = decimal(row['originalAmount'], '批次数量', 'originalAmount');
      const remaining = decimal(row['remainingAmount'], '剩余数量', 'remainingAmount');
      if (!original.gt(0) || remaining.lt(0) || remaining.gt(original)) fail('批次数量或剩余数量无效', 'remainingAmount');
      if (decimalPlaces(row['originalAmount']) > asset.decimals || decimalPlaces(row['remainingAmount']) > asset.decimals) {
        fail('批次数量超过资产精度', 'remainingAmount');
      }
      if (decimal(row['baseCost'], '批次成本', 'baseCost').lt(0)) fail('批次成本不能小于 0', 'baseCost');
      if (!LOT_STATUSES.has(String(row['status']))) fail('批次状态无效', 'status');
      break;
    }
    case 'lot_consumption': {
      await ref(TABLES.lots, row['lotId'], 'lotId', '持仓批次');
      await ref(TABLES.conversionChains, row['sellChainId'], 'sellChainId', '卖出转换');
      if (!decimal(row['consumedAmount'], '消耗数量', 'consumedAmount').gt(0)) fail('消耗数量必须大于 0', 'consumedAmount');
      const cost = decimal(row['allocatedCostBase'], '分配成本', 'allocatedCostBase');
      const proceeds = decimal(row['proceedsBase'], '分配收入', 'proceedsBase');
      if (cost.lt(0) || proceeds.lt(0)) fail('分配成本和收入不能小于 0');
      if (!proceeds.minus(cost).eq(String(row['realizedPnlBase'] ?? ''))) {
        fail('已实现盈亏必须等于收入减成本', 'realizedPnlBase');
      }
      break;
    }
    case 'dca_plan':
      try {
        assertDcaPlanShape(row as unknown as Parameters<typeof assertDcaPlanShape>[0]);
      } catch (error) {
        fail(error instanceof Error ? error.message : '定投计划无效');
      }
      await activeAsset(driver, String(row['targetAssetId'] ?? ''), 'targetAssetId', allowInactiveReferences);
      await activeAsset(driver, String(row['baseCurrencyAssetId'] ?? ''), 'baseCurrencyAssetId', allowInactiveReferences);
      break;
    case 'dca_execution':
      try {
        assertDcaExecutionShape(row as unknown as Parameters<typeof assertDcaExecutionShape>[0]);
      } catch (error) {
        fail(error instanceof Error ? error.message : '定投执行无效');
      }
      await ref(TABLES.dcaPlans, row['planId'], 'planId', '定投计划');
      break;
    case 'scheduled_execution':
      try {
        assertScheduledExecutionShape(row as unknown as Parameters<typeof assertScheduledExecutionShape>[0]);
      } catch (error) {
        fail(error instanceof Error ? error.message : '定期执行无效');
      }
      await ref(TABLES.scheduledTransactions, row['scheduleId'], 'scheduleId', '定期交易');
      break;
    case 'fixed_asset':
      await fixedLeafCategory(driver, String(row['categoryId'] ?? ''), 'categoryId', allowInactiveReferences);
      await activeAsset(driver, String(row['baseCurrencyAssetId'] ?? ''), 'baseCurrencyAssetId', allowInactiveReferences);
      requireText(row['name'], '物品名称', 'name');
      if (!FIXED_ASSET_STATUSES.has(String(row['status']))) fail('物品状态无效', 'status');
      if (row['role'] && !['item', 'component'].includes(String(row['role']))) fail('物品用途无效', 'role');
      if (row['bundledFromAssetId']) {
        if (row['role'] !== 'component' || row['bundledFromAssetId'] === row['id']) fail('原配件来源无效', 'bundledFromAssetId');
        await ref(TABLES.fixedAssets, row['bundledFromAssetId'], 'bundledFromAssetId', '原配件所属物品');
      }
      normalizeOccurrence({ date: String(row['purchaseDate'] ?? ''), timePrecision: 'day' });
      if (row['purchaseDatePrecision'] && !['day', 'year'].includes(String(row['purchaseDatePrecision']))) fail('购买日期精度无效', 'purchaseDatePrecision');
      if (row['purchaseDatePrecision'] === 'year' && !String(row['purchaseDate']).endsWith('-01-01')) fail('年份记录的存储日期无效', 'purchaseDate');
      if (row['locationMovesJson']) fixedLocationMoves(String(row['locationMovesJson']));
      for (const field of ['returnDeadline', 'priceProtectionDeadline', 'maintenanceDueDate']) {
        if (row[field] && !isValidDay(String(row[field]))) fail('提醒日期无效', field);
      }
      for (const [field, min, max] of [['maintenanceIntervalDays', 1, 36500], ['reminderDaysBefore', 0, 365]] as const) {
        if (row[field] !== undefined && row[field] !== null && (!Number.isInteger(row[field]) || Number(row[field]) < min || Number(row[field]) > max)) fail('提醒周期超出允许范围', field);
      }
      break;
    case 'fixed_asset_event':
      await ref(TABLES.fixedAssets, row['fixedAssetId'], 'fixedAssetId', '物品资产');
      if (row['parentSaleEventId']) await ref(TABLES.fixedAssetEvents, row['parentSaleEventId'], 'parentSaleEventId', '整件出售事件');
      if (row['hostAssetId']) {
        if (row['hostAssetId'] === row['fixedAssetId']) fail('配件不能安装在自身', 'hostAssetId');
        await ref(TABLES.fixedAssets, row['hostAssetId'], 'hostAssetId', '安装目标物品');
      }
      if (row['type'] === 'install' && !row['hostAssetId']) fail('请选择安装目标物品', 'hostAssetId');
      if (row['type'] !== 'install' && row['hostAssetId']) fail('只有安装事件可指定目标物品', 'hostAssetId');
      if (!FIXED_EVENT_TYPES.has(String(row['type']))) fail('物品事件类型无效', 'type');
      normalizeOccurrence({ date: String(row['date'] ?? ''), timePrecision: 'day' });
      if (decimal(row['amountBase'], '事件金额', 'amountBase').lt(0)) fail('事件金额不能小于 0', 'amountBase');
      if (row['type'] === 'operating_cost') {
        const data = parseFixedOperatingCost(row['operatingCostJson'] as string | undefined);
        if (!data) fail('使用费用缺少计量记录', 'operatingCostJson');
        const known = data.billedAmount !== undefined || (data.quantity !== undefined && data.unitPrice !== undefined);
        if (data.costKnown !== known) fail('使用费用的定价状态与费用快照不一致');
        const item = await getEntity<FixedAsset>(driver, TABLES.fixedAssets, String(row['fixedAssetId']));
        const currency = await getEntity<Asset>(driver, TABLES.assets, String(item?.baseCurrencyAssetId));
        const expected = data.costKnown ? data.billedAmount ?? D(data.quantity).mul(data.unitPrice ?? '0').plus(data.serviceFee ?? '0').toString() : '0';
        if (!D(row['amountBase'] as string).eq(round(expected, currency?.decimals ?? 2))) fail('使用费用金额与计量快照不一致');
        if ((data.mode === 'estimate' || !data.costKnown) && row['cashflowMode'] && row['cashflowMode'] !== 'record_only') fail('估算和未定价用量不能关联资金流水');
      } else if (row['operatingCostJson']) fail('只有使用费用事件可包含计量记录');
      break;
    case 'fixed_asset_usage_metric':
      await ref(TABLES.fixedAssets, row['fixedAssetId'], 'fixedAssetId', '物品资产');
      requireText(row['name'], '使用指标名称', 'name');
      decimal(row['startValue'], '起始用量', 'startValue');
      break;
    case 'fixed_asset_usage_log': {
      await ref(TABLES.fixedAssets, row['fixedAssetId'], 'fixedAssetId', '物品资产');
      await ref(TABLES.fixedAssetUsageMetrics, row['metricId'], 'metricId', '使用指标');
      const metric = await getEntity<Record<string, unknown> & BaseEntity>(
        driver,
        TABLES.fixedAssetUsageMetrics,
        String(row['metricId']),
      );
      if (metric?.['fixedAssetId'] !== row['fixedAssetId']) fail('使用指标不属于当前物品', 'metricId');
      normalizeOccurrence({ date: String(row['date'] ?? ''), timePrecision: 'day' });
      decimal(row['value'], '用量', 'value');
      break;
    }
    case 'fixed_asset_consumable':
    case 'fixed_asset_goal': {
      await ref(TABLES.fixedAssets, row['fixedAssetId'], 'fixedAssetId', '物品资产');
      const metricId = row[entityType === 'fixed_asset_consumable' ? 'usageMetricId' : 'metricId'];
      if (metricId) {
        await ref(TABLES.fixedAssetUsageMetrics, metricId, 'metricId', '使用指标');
        const metric = await getEntity<Record<string, unknown> & BaseEntity>(
          driver,
          TABLES.fixedAssetUsageMetrics,
          String(metricId),
        );
        if (metric?.['fixedAssetId'] !== row['fixedAssetId']) fail('使用指标不属于当前物品', 'metricId');
      }
      break;
    }
    case 'game_account':
      await ref(TABLES.games, row['gameId'], 'gameId', '游戏');
      requireText(row['accountName'], '游戏账号名称', 'accountName');
      if (!GAME_ACCOUNT_STATUSES.has(String(row['status']))) fail('游戏账号状态无效', 'status');
      break;
    case 'game_season':
      await ref(TABLES.games, row['gameId'], 'gameId', '游戏');
      requireText(row['name'], '赛季名称', 'name');
      if (!GAME_SEASON_STATUSES.has(String(row['status']))) fail('赛季状态无效', 'status');
      break;
    case 'game_record': {
      await ref(TABLES.games, row['gameId'], 'gameId', '游戏');
      if (!GAME_RECORD_TYPES.has(String(row['recordType']))) fail('游戏记录类型无效', 'recordType');
      normalizeOccurrence({ date: String(row['date'] ?? ''), timePrecision: 'day' });
      if (row['seasonId']) {
        await ref(TABLES.gameSeasons, row['seasonId'], 'seasonId', '赛季');
        const season = await getEntity<Record<string, unknown> & BaseEntity>(driver, TABLES.gameSeasons, String(row['seasonId']));
        if (season?.['gameId'] !== row['gameId']) fail('赛季不属于所选游戏', 'seasonId');
      }
      if (row['gameAccountId']) {
        await ref(TABLES.gameAccounts, row['gameAccountId'], 'gameAccountId', '游戏账号');
        const account = await getEntity<Record<string, unknown> & BaseEntity>(driver, TABLES.gameAccounts, String(row['gameAccountId']));
        if (account?.['gameId'] !== row['gameId']) fail('游戏账号不属于所选游戏', 'gameAccountId');
      }
      if (row['settlementAssetId']) {
        await activeAsset(driver, String(row['settlementAssetId']), 'settlementAssetId', allowInactiveReferences);
      }
        if (row['feeAssetId']) {
          await activeAsset(driver, String(row['feeAssetId']), 'feeAssetId', allowInactiveReferences);
        }
        if (row['rateAssetId']) {
          await activeAsset(driver, String(row['rateAssetId']), 'rateAssetId', allowInactiveReferences);
        }
        if (row['manualRate'] && !decimal(row['manualRate'], '游戏币汇率', 'manualRate').gt(0)) {
          fail('游戏币汇率必须大于 0', 'manualRate');
        }
        if (row['manualRate'] && !row['rateAssetId']) fail('请选择游戏币汇率的计价币种', 'rateAssetId');
      if (row['settlementAmount'] && !decimal(row['settlementAmount'], '结算金额', 'settlementAmount').gt(0)) {
        fail('结算金额必须大于 0', 'settlementAmount');
      }
      if (row['feeAmount'] && !decimal(row['feeAmount'], '手续费', 'feeAmount').gt(0)) fail('手续费必须大于 0', 'feeAmount');
      if (row['gameCurrencyFeeAmount'] && !decimal(row['gameCurrencyFeeAmount'], '游戏币手续费', 'gameCurrencyFeeAmount').gt(0)) {
        fail('游戏币手续费必须大于 0', 'gameCurrencyFeeAmount');
      }
      if (row['sellCurrencyFeeMode'] && !['included', 'extra'].includes(String(row['sellCurrencyFeeMode']))) {
        fail('卖币手续费扣除方式无效', 'sellCurrencyFeeMode');
      }
      if (row['gameCurrencyFeeAmount'] && row['gameCurrencyAmount']
        && (row['recordType'] === 'buy_currency' || (row['recordType'] === 'sell_currency' && row['sellCurrencyFeeMode'] === 'included'))
        && decimal(row['gameCurrencyFeeAmount'], '游戏币手续费', 'gameCurrencyFeeAmount').gte(decimal(row['gameCurrencyAmount'], '游戏币数量', 'gameCurrencyAmount'))) {
        fail('游戏币手续费必须小于交易数量', 'gameCurrencyFeeAmount');
      }
      break;
    }
    case 'game_cashflow_link':
      await ref(TABLES.gameRecords, row['gameRecordId'], 'gameRecordId', '游戏记录');
      await ref(TABLES.transactions, row['transactionId'], 'transactionId', '资金流水');
      await activeAsset(driver, String(row['sourceAssetId'] ?? ''), 'sourceAssetId', allowInactiveReferences);
      if (row['accountId']) await activeAccount(driver, String(row['accountId']), 'accountId', allowInactiveReferences);
      if (!['settlement', 'fee'].includes(String(row['role']))) fail('游戏资金角色无效', 'role');
      if (!['inflow', 'outflow'].includes(String(row['direction']))) fail('游戏资金方向无效', 'direction');
      if (!['linked', 'created'].includes(String(row['ownership']))) fail('游戏资金归属无效', 'ownership');
      if (!decimal(row['sourceAmount'], '游戏资金金额', 'sourceAmount').gt(0)) fail('游戏资金金额必须大于 0', 'sourceAmount');
      break;
    case 'fixed_asset_cashflow_link': {
      await ref(TABLES.fixedAssets, row['fixedAssetId'], 'fixedAssetId', '物品资产');
      const sourceType = String(row['sourceType']);
      if (sourceType !== 'event' && sourceType !== 'consumable') fail('物品资金来源类型无效', 'sourceType');
      await ref(sourceType === 'event' ? TABLES.fixedAssetEvents : TABLES.fixedAssetConsumables, row['sourceId'], 'sourceId', '物品资金来源');
      await ref(TABLES.transactions, row['transactionId'], 'transactionId', '资金流水');
      await activeAsset(driver, String(row['sourceAssetId'] ?? ''), 'sourceAssetId', allowInactiveReferences);
      await activeAsset(driver, String(row['baseAssetId'] ?? ''), 'baseAssetId', allowInactiveReferences);
      if (!decimal(row['sourceAmount'], '来源金额', 'sourceAmount').gt(0)
        || !decimal(row['amountBase'], '记账金额', 'amountBase').gt(0)) {
        fail('物品资金金额必须大于 0');
      }
      if (row['fxRateSnapshot'] && !decimal(row['fxRateSnapshot'], '冻结汇率', 'fxRateSnapshot').gt(0)) {
        fail('冻结汇率必须大于 0', 'fxRateSnapshot');
      }
      break;
    }
    case 'transaction_template': {
      const type = String(row['type']);
      if (type === 'income' || type === 'expense') {
        await leafCategory(driver, String(row['category'] ?? ''), type, 'category', allowInactiveReferences);
      }
      else if (type !== 'transfer') fail('交易模板类型无效', 'type');
      if (row['assetId']) await activeAsset(driver, String(row['assetId']), 'assetId', allowInactiveReferences);
      if (row['accountId']) await activeAccount(driver, String(row['accountId']), 'accountId', allowInactiveReferences);
      if (row['payeeId']) await ref(TABLES.payees, row['payeeId'], 'payeeId', '商户');
      if (row['locationId']) await ref(TABLES.transactionLocations, row['locationId'], 'locationId', '地点');
      for (const tagId of Array.isArray(row['tagIds']) ? row['tagIds'] : []) {
        await ref(TABLES.transactionTags, tagId, 'tagIds', '标签');
      }
      break;
    }
    case 'transaction_split': {
      const transaction = await getEntity<Transaction>(driver, TABLES.transactions, String(row['transactionId'] ?? ''));
      if (!transaction || transaction.isDeleted) fail('拆分引用的流水不存在', 'transactionId');
      if (transaction.type !== 'income' && transaction.type !== 'expense') fail('只有收入或支出可以拆分', 'transactionId');
      await leafCategory(driver, String(row['category'] ?? ''), transaction.type, 'category', allowInactiveReferences);
      if (!decimal(row['amount'], '拆分金额', 'amount').gt(0)) fail('拆分金额必须大于 0', 'amount');
      break;
    }
    case 'attachment': {
      const targets: Record<string, TableSpec> = {
        transaction: TABLES.transactions,
        conversion_chain: TABLES.conversionChains,
        game_record: TABLES.gameRecords,
        fixed_asset: TABLES.fixedAssets,
        fixed_asset_event: TABLES.fixedAssetEvents,
        fixed_asset_consumable: TABLES.fixedAssetConsumables,
        game: TABLES.games,
        game_account: TABLES.gameAccounts,
        fixed_asset_usage_log: TABLES.fixedAssetUsageLogs,
        price_mark: TABLES.priceMarks,
        asset: TABLES.assets,
        account: TABLES.accounts,
      };
      const target = targets[String(row['entityType'] ?? '')];
      if (!target) fail('附件关联类型无效', 'entityType');
      await ref(target, row['entityId'], 'entityId', '附件关联对象');
      if (!/^[0-9a-f]{64}$/i.test(String(row['sha256'] ?? ''))) fail('附件 SHA-256 无效', 'sha256');
      break;
    }
  }
}

export async function validateEntityWrite<T extends BaseEntity>(
  driver: SqlDriver,
  entityType: string,
  candidate: T,
  current?: T,
  options: { allowReferencedChanges?: boolean; allowInactiveReferences?: boolean } = {},
): Promise<void> {
  if (!candidate.id) fail('实体 ID 不能为空', 'id');
  if (candidate.isDeleted) {
    if (current && !current.isDeleted && !options.allowReferencedChanges) {
      await validateEntityDelete(driver, entityType, current);
    }
    return;
  }
  if (!options.allowReferencedChanges && !options.allowInactiveReferences && !candidate.isDeleted) {
    const identityTable = entityType === 'game_account' ? TABLES.gameAccounts : entityType === 'game_season' ? TABLES.gameSeasons
      : entityType === 'transaction_tag' ? TABLES.transactionTags : entityType === 'payee' ? TABLES.payees : undefined;
    if (identityTable) {
      const matches = duplicateMasterData(entityType, candidate as BaseEntity & Record<string, unknown>,
        await listEntities<BaseEntity & Record<string, unknown>>(driver, identityTable), current as (BaseEntity & Record<string, unknown>) | undefined);
      if (matches.length) throw new DuplicateMasterDataError(entityType, matches);
    }
  }
  switch (entityType) {
    case 'category':
      await validateCategoryWrite(
        driver,
        candidate as unknown as Category,
        current as unknown as Category | undefined,
        options.allowReferencedChanges,
        options.allowInactiveReferences,
      );
      return;
    case 'fixed_asset_category':
      await validateFixedCategoryWrite(
        driver,
        candidate as unknown as FixedAssetCategory,
        current as unknown as FixedAssetCategory | undefined,
        options.allowReferencedChanges,
        options.allowInactiveReferences,
      );
      return;
    case 'asset':
      await validateAssetWrite(
        driver,
        candidate as unknown as Asset,
        current as unknown as Asset | undefined,
        options.allowReferencedChanges,
      );
      return;
    case 'account':
      await validateAccountWrite(
        driver,
        candidate as unknown as Account,
        current as unknown as Account | undefined,
        options.allowReferencedChanges,
      );
      return;
    case 'payee':
      await validatePayeeWrite(driver, candidate as unknown as Payee, options.allowInactiveReferences);
      return;
    case 'transaction':
      await validateTransactionWrite(
        driver,
        candidate as unknown as Transaction,
        options.allowReferencedChanges,
        options.allowInactiveReferences,
      );
      return;
    case 'budget_category':
      await validateBudgetWrite(driver, candidate as unknown as BudgetCategory, options.allowInactiveReferences);
      return;
    case 'scheduled_transaction':
      await validateScheduledWrite(driver, candidate as unknown as ScheduledTransaction, options.allowInactiveReferences);
      return;
    case 'transaction_tag':
    case 'transaction_location':
    case 'transaction_saved_view':
    case 'game':
      requireText((candidate as unknown as Record<string, unknown>)['name'], '名称', 'name');
      return;
    default:
      await validateReferenceEntity(
        driver,
        entityType,
        candidate as unknown as Record<string, unknown>,
        options.allowInactiveReferences,
      );
  }
}

