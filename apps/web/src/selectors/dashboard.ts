/** Dashboard view-model — pure selector over a Snapshot (unit-tested). */
import {
  D, Decimal, isDateInRange, sum, traceChain, componentCostOwnerAt, fixedAssetAttributedCost, remainingHoldings, gameRecordReportingPostings,
  nextUnhandledDcaOccurrence, usesAssetCostState, dayOfInstant,
  isTransactionActive,
  isLotTrackedAssetType,
  parseFixedOperatingCost,
  type DateRange,
} from '@zichan/core';
import type { Snapshot } from '../db/snapshot.js';
import type { DashboardTransactionReadModel } from '@zichan/db';
import { ledgerAsOfDate, ledgerToday } from '../as-of.js';
import { balanceOfAsset, isZeroish } from '../db/derive.js';
import { createReportCurrency } from '../reportCurrency.js';
import { gameRecordTypeLabel } from '../entity-labels.js';
import { reportingEffect } from './transaction-effect.js';

export interface Alloc { name: string; note: string; value: string; weight: number }
export interface DashActivity { date: string; desc: string; type: string; detail: string; amt?: string }
export interface DcaReminderVM {
  id: string;
  name: string;
  target: string;
  amount: string;
  nextDate: string;
  daysLeft: number;
  state: 'overdue' | 'due' | 'ok' | 'manual';
  path: string;
}
export interface DashboardVM {
  alloc: Alloc[];
  netWorth: string;
  investedFiat: Decimal;
  unrealized: Decimal;
  realizedCrypto: Decimal;
  seasonNet: Decimal;
  fixedPerDay: Decimal;
  txIncome: Decimal;
  txExpense: Decimal;
  txNet: Decimal;
  asOf: string;
  reportCurrencyCode: string;
  missingRateAssetCodes: string[];
  incompleteMetrics: string[];
  dcaReminders: DcaReminderVM[];
  activity: DashActivity[];
}

const TYPE_LABEL: Record<string, string> = {
  dca: '定投执行', buy: '买入', sell: '卖出', exchange: '换汇', deposit: '入金', withdraw: '提现',
};

function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by!, bm! - 1, bd!) - Date.UTC(ay!, am! - 1, ad!)) / 86_400_000);
}

export function buildDashboard(
  snap: Snapshot,
  selectedRange?: DateRange,
  transactionReadModel?: DashboardTransactionReadModel,
  today = ledgerToday(snap),
): DashboardVM {
  const asOf = ledgerAsOfDate(snap, today);
  const codeOf = (id: string) => snap.assets.find((a) => a.id === id)?.code ?? id;
  const report = createReportCurrency(snap, asOf);
  const incompleteMetrics = new Set<string>();
  const converted = (metric: string, value: string | Decimal, assetId: string, date?: string): Decimal | undefined => {
    const result = date ? report.convertAt(value, assetId, date) : report.convert(value, assetId);
    if (result.status === 'missing_rate') {
      incompleteMetrics.add(metric);
      return undefined;
    }
    return result.amount;
  };
  const inSelectedRange = (date: string) => !selectedRange || isDateInRange(date, selectedRange);
  const activeChain = (row: Snapshot['chains'][number]) => row.chain.recordState !== 'voided';
  const snapshotWithoutTransactions = transactionReadModel
    ? { ...snap, transactions: [] }
    : snap;
  const transactionBalances = new Map((transactionReadModel?.balanceAggregates ?? []).map((row) => [
    row.assetId,
    sum(row.amounts),
  ]));
  // Market positions come from lots (authoritative cost/holding ledger);
  // fiat/stablecoin come from posting balances.
  const holdingsOf = (assetType: string, assetId: string) =>
    !snap.costState && isLotTrackedAssetType(assetType as Snapshot['assets'][number]['type'])
      ? remainingHoldings(snap.lots, assetId)
      : D(balanceOfAsset(snapshotWithoutTransactions, assetId))
        .plus(transactionBalances.get(assetId) ?? 0)
        .toString();

  const financial: Alloc[] = [];
  for (const a of snap.assets) {
    if (a.type === 'game' || a.type === 'fixed') continue;
    const amt = D(holdingsOf(a.type, a.id));
    if (amt.abs().lt('0.0000001')) continue;
    const value = converted('netWorth', amt, a.id);
    if (!value) continue;
    financial.push({
      name: a.type === 'fiat' ? '法币现金' : a.code,
      note: a.type === 'fiat' ? '现金余额' : `${amt.toDecimalPlaces(a.decimals)} ${a.code}`,
      value: value.toString(),
      weight: 0,
    });
  }
  const fixedValues: Decimal[] = [];
  for (const fixed of snap.fixedAssets.filter((row) => row.status === 'active' || row.status === 'stored')) {
    const value = converted(
      'netWorth',
      fixedAssetAttributedCost(fixed, snap.fixedAssets, snap.fixedEvents, { asOf, usageMetrics: snap.fixedUsageMetrics, usageLogs: snap.fixedUsageLogs, consumables: snap.fixedConsumables }).currentResidual ?? '0',
      fixed.baseCurrencyAssetId,
    );
    if (value) fixedValues.push(value);
  }
  const fixedValue = sum(fixedValues);
  const alloc: Alloc[] = [...financial];
  if (fixedValue.isPositive()) {
    alloc.push({ name: '物品资产', note: '在用及收纳物品参考现值', value: fixedValue.toString(), weight: 0 });
  }
  const total = sum(alloc.map((a) => a.value));
  const netWorthComplete = !incompleteMetrics.has('netWorth');
  for (const a of alloc) a.weight = !netWorthComplete || total.isZero() ? 0 : D(a.value).div(total).toNumber();
  alloc.sort((a, b) => D(b.value).cmp(D(a.value)));

  const investedFiat = sum(snap.chains
    .filter((c) => activeChain(c) && (c.chain.type === 'dca' || c.chain.type === 'buy') && inSelectedRange(c.chain.date))
    .map((c) => {
      if (!usesAssetCostState(snap.costState, c.chain)) return converted('investedFiat', traceChain(c).totalBaseCost, c.chain.baseCurrencyAssetId, c.chain.date);
      const acquired = snap.costState.events.find((event) => event.eventId === `${c.steps.at(-1)?.id}:2-target`);
      if (acquired?.costInBase == null) { incompleteMetrics.add('investedFiat'); return undefined; }
      return converted('investedFiat', acquired.costInBase, acquired.baseCurrencyAssetId ?? c.chain.baseCurrencyAssetId, c.chain.date);
    })
    .filter((value): value is Decimal => value !== undefined));
  let unrealized = D(0);
  for (const a of snap.assets.filter((x) => snap.costState ? x.type !== 'game' && x.type !== 'fixed' : isLotTrackedAssetType(x.type))) {
    const amt = D(holdingsOf(a.type, a.id));
    const value = converted('unrealized', amt, a.id);
    if (!value || amt.isZero()) continue;
    if (snap.costState) {
      const position = snap.costState.positions.find((row) => row.assetId === a.id);
      if (position?.costInBase == null || !D(position.quantity).eq(amt)) { incompleteMetrics.add('unrealized'); continue; }
      const cost = converted('unrealized', position.costInBase, snap.costState.baseCurrencyAssetId);
      if (cost) unrealized = unrealized.plus(value.minus(cost));
      continue;
    }
    let cost = D(0);
    let costKnown = true;
    for (const lot of snap.lots.filter((row) => row.assetId === a.id && !row.isDeleted && D(row.remainingAmount).gt(0))) {
      if (D(lot.originalAmount).isZero()) continue;
      const openCost = D(lot.baseCost).times(D(lot.remainingAmount).div(lot.originalAmount));
      const convertedCost = converted('unrealized', openCost, lot.baseCurrencyAssetId);
      if (!convertedCost) costKnown = false;
      else cost = cost.plus(convertedCost);
    }
    if (costKnown) unrealized = unrealized.plus(value.minus(cost));
  }
  let realizedCrypto = sum(snap.chains
    .filter((c) => activeChain(c) && c.chain.type === 'sell' && inSelectedRange(c.chain.date) && !usesAssetCostState(snap.costState, c.chain))
    .map((c) => {
      if (c.chain.realizedGainLoss === undefined) { incompleteMetrics.add('realizedCrypto'); return undefined; }
      return converted('realizedCrypto', c.chain.realizedGainLoss, c.chain.baseCurrencyAssetId, c.chain.date);
    })
    .filter((value): value is Decimal => value !== undefined));
  if (snap.costState) for (const event of snap.costState.events.filter((row) => row.realize)) {
    const date = dayOfInstant(event.occurredAtUtc, snap.costState.timezone);
    if (!inSelectedRange(date)) continue;
    if (event.realizedGainLoss === null) incompleteMetrics.add('realizedCrypto');
    const value = converted('realizedCrypto', event.knownRealizedGainLoss, event.baseCurrencyAssetId ?? snap.costState.baseCurrencyAssetId, date);
    if (value) realizedCrypto = realizedCrypto.plus(value);
  }
  const seasonValues: Decimal[] = [];
  for (const record of snap.gameRecords.filter((row) => inSelectedRange(row.date))) {
    for (const posting of gameRecordReportingPostings(record)) {
      const value = converted('seasonNet', posting.amount, posting.assetId, record.date);
      if (value) seasonValues.push(value);
    }
  }
  const seasonNet = sum(seasonValues);
  const fixedPerDay = sum(snap.fixedAssets
    .filter((f) => f.status === 'active' && (f.purchaseDatePrecision !== 'year' || !!f.activatedDate)
      && !(f.role === 'component' && componentCostOwnerAt(f, snap.fixedEvents, asOf)))
    .map((f) => converted(
      'fixedPerDay',
      fixedAssetAttributedCost(f, snap.fixedAssets, snap.fixedEvents, { asOf, usageMetrics: snap.fixedUsageMetrics, usageLogs: snap.fixedUsageLogs, consumables: snap.fixedConsumables }).perDay!,
      f.baseCurrencyAssetId,
    ))
    .filter((value): value is Decimal => value !== undefined));
  const incomeValues: Decimal[] = [];
  const expenseValues: Decimal[] = [];
  if (transactionReadModel) {
    for (const row of transactionReadModel.reportAggregates) {
      const amount = sum(row.amounts);
      if (amount.isZero()) continue;
      const value = converted('transactions', amount, row.reportAssetId, row.reportDate);
      if (!value) continue;
      if (row.direction === 'income') incomeValues.push(value);
      else expenseValues.push(value);
    }
  } else {
    const txRows = snap.transactions.filter((t) => {
      if (!isTransactionActive(t)) return false;
      const date = reportingEffect(snap, t).reportDate;
      return selectedRange ? isDateInRange(date, selectedRange) : date.slice(0, 7) === asOf.slice(0, 7);
    });
    for (const transaction of txRows) {
      const effect = reportingEffect(snap, transaction);
      if (!D(effect.incomeDelta).isZero()) {
        const value = converted('transactions', effect.incomeDelta, effect.reportAssetId, effect.reportDate);
        if (value) incomeValues.push(value);
      }
      if (!D(effect.expenseDelta).isZero()) {
        const value = converted('transactions', effect.expenseDelta, effect.reportAssetId, effect.reportDate);
        if (value) expenseValues.push(value);
      }
    }
  }
  const txIncome = sum(incomeValues);
  const txExpense = sum(expenseValues);
  const txNet = txIncome.minus(txExpense);

  const dcaReminders = (snap.dcaPlans ?? [])
    .filter((p) => p.status === 'active')
    .map((p): DcaReminderVM => {
      if (p.frequency === 'manual') {
        return {
          id: p.id, name: p.name, target: codeOf(p.targetAssetId),
          amount: `${p.plannedAmount} ${codeOf(p.baseCurrencyAssetId)}`,
          nextDate: '手动', daysLeft: 0, state: 'manual', path: p.defaultPath ?? '',
        };
      }
      const occurrence = nextUnhandledDcaOccurrence(p, snap.dcaExecutions);
      const next = occurrence?.date ?? today;
      const daysLeft = daysBetween(today, next);
      const threshold = p.reminderDaysBefore ?? 3;
      return {
        id: p.id, name: p.name, target: codeOf(p.targetAssetId),
        amount: `${p.plannedAmount} ${codeOf(p.baseCurrencyAssetId)}`,
        nextDate: next, daysLeft,
        state: daysLeft < 0 ? 'overdue' : daysLeft <= threshold ? 'due' : 'ok',
        path: p.defaultPath ?? '',
      };
    })
    .sort((a, b) => a.daysLeft - b.daysLeft);

  const evs: DashActivity[] = [];
  for (const c of snap.chains.filter(activeChain)) {
    if (!inSelectedRange(c.chain.date)) continue;
    const t = traceChain(c);
    const isSell = c.chain.type === 'sell';
    const nativeValue = isSell ? t.totalBaseProceeds : t.totalBaseCost;
    const reportValue = converted('activity', nativeValue, c.chain.baseCurrencyAssetId, c.chain.date);
    const amt = reportValue
      ? (isSell || c.chain.type === 'deposit' ? reportValue : reportValue.negated()).toString()
      : undefined;
    const chainTypeLabel = TYPE_LABEL[c.chain.type] ?? c.chain.type;
    evs.push({
      date: c.chain.date, desc: c.chain.title?.trim() || chainTypeLabel,
      type: chainTypeLabel,
      detail: isSell
        ? `到账 ${report.formatNative(t.totalBaseProceeds, c.chain.baseCurrencyAssetId)}`
        : `${c.chain.type === 'deposit' ? '入金' : '成本'} ${report.formatNative(t.totalBaseCost, c.chain.baseCurrencyAssetId)}`,
      amt,
    });
  }
  for (const r of snap.gameRecords) {
    if (!inSelectedRange(r.date)) continue;
    if (isZeroish(r.settlementAmount ?? '0')) continue;
    const postingValues = gameRecordReportingPostings(r).map((posting) => converted('activity', posting.amount, posting.assetId, r.date));
    const reportNet = postingValues.some((value) => value === undefined)
      ? undefined
      : sum(postingValues as Decimal[]);
    const game = snap.games.find((row) => row.id === r.gameId);
    const native = r.settlementAssetId && r.settlementAmount
      ? report.formatNative(r.settlementAmount, r.settlementAssetId)
      : '';
    evs.push({
      date: r.date, desc: r.note?.trim() || gameRecordTypeLabel(r.recordType), type: '游戏',
      detail: [game?.name ?? '游戏记录', native].filter(Boolean).join(' · '),
      amt: reportNet?.toString(),
    });
  }
  const FIXED_EVENT_LABEL: Record<string, string> = {
    purchase: '物品购入',
    repair: '物品维修',
    upgrade: '物品升级',
    part_sale: '部件出售',
    sale: '物品出售',
    operating_cost: '物品费用',
  };
  for (const event of snap.fixedEvents) {
    if (event.isDeleted || !inSelectedRange(event.date)) continue;
    const isTrackedType = ['purchase', 'repair', 'upgrade', 'part_sale', 'sale'].includes(event.type)
      || (event.type === 'operating_cost' && parseFixedOperatingCost(event.operatingCostJson)?.mode !== 'estimate');
    if (!isTrackedType || isZeroish(event.amountBase)) continue;
    const asset = snap.fixedAssets.find((row) => row.id === event.fixedAssetId);
    if (!asset) continue;
    const reportValue = converted('activity', event.amountBase, asset.baseCurrencyAssetId, event.date);
    const isInflow = event.type === 'sale' || event.type === 'part_sale';
    evs.push({
      date: event.date,
      desc: asset.name,
      type: FIXED_EVENT_LABEL[event.type] ?? '物品动态',
      detail: event.note || report.formatNative(event.amountBase, asset.baseCurrencyAssetId),
      amt: reportValue ? (isInflow ? reportValue : reportValue.negated()).toString() : undefined,
    });
  }
  evs.sort((a, b) => b.date.localeCompare(a.date));

  return {
    alloc, netWorth: total.toString(),
    investedFiat, unrealized, realizedCrypto, seasonNet, fixedPerDay,
    txIncome, txExpense, txNet,
    asOf, reportCurrencyCode: report.code, missingRateAssetCodes: report.missingCodes(),
    incompleteMetrics: [...incompleteMetrics].sort(), dcaReminders,
    activity: evs.slice(0, 6),
  };
}
