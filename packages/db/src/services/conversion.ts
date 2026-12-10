import {
  D,
  traceChain,
  conversionStepAmounts,
  assertConversionShape,
  matchSell,
  lotFromTrace,
  normalizeOccurrence,
  canonicalJson,
  conversionFinancialFingerprint,
  usesAssetCostState,
  assetCostSourceSummary,
  freezeConversionQuote,
  dayOfInstant,
  type ChainWithSteps,
  type ConversionChain,
  type ConversionStep,
  type Lot,
  type LotConsumption,
  type LotMethod,
  type SellMatchResult,
} from '@zichan/core';
import { ConcurrencyError, type SqlLedgerStore } from '../repository.js';
import { readAssetCostState } from '../asset-cost-service.js';
import { amountPrecision, requireAccount, requireAsset, validation } from './shared.js';

// ─────────────────────────── record a conversion ───────────────────────────

export interface RecordConversionInput {
  chain: ConversionChain;
  steps: ConversionStep[];
}

export interface RecordConversionResult {
  chain: ConversionChain;
  lot?: Lot;
}

export interface ConversionImpactPreview {
  chains: number;
  lots: number;
  consumptions: number;
  fromDate: string;
}

export interface UpdateConversionInput extends RecordConversionInput {
  expectedVersion?: number;
}

export interface ConversionMetadataUpdate {
  chainId: string;
  expectedVersion: number;
  title?: string;
  note?: string;
  steps?: { id: string; platform?: string; note?: string; fees?: { id: string; note?: string }[] }[];
}

/** Metadata-only changes retain every frozen value and derived cost result. */
export async function updateConversionMetadata(store: SqlLedgerStore, input: ConversionMetadataUpdate): Promise<RecordConversionResult> {
  return store.transaction(async (transactionStore) => {
    const current = await transactionStore.getChainWithSteps(input.chainId);
    if (!current || current.chain.isDeleted) throw new Error('资产转换不存在');
    if (current.chain.version !== input.expectedVersion) throw new ConcurrencyError('conversion_chain', input.chainId, input.expectedVersion, current.chain.version);
    if (current.chain.operationId) throw new Error('连续转换必须整组编辑');
    if (current.chain.recordState === 'voided') throw new Error('已作废的资产转换不能编辑，请先恢复');
    const stepIds = new Set(current.steps.map((step) => step.id));
    if (input.steps?.some((step) => !stepIds.has(step.id)) || new Set(input.steps?.map((step) => step.id)).size !== (input.steps?.length ?? 0)) throw new Error('文字修改引用了无效或重复步骤');
    const chain = { ...current.chain, ...('title' in input ? { title: input.title?.trim() || undefined } : {}),
      ...('note' in input ? { note: input.note?.trim() || undefined } : {}) };
    const steps = current.steps.map((step) => {
      const patch = input.steps?.find((row) => row.id === step.id);
      if (patch?.fees?.some((fee) => !step.fees?.some((before) => before.id === fee.id))
        || new Set(patch?.fees?.map((fee) => fee.id)).size !== (patch?.fees?.length ?? 0)) throw new Error('手续费备注引用无效或重复');
      const fees = step.fees?.map((fee) => {
        const metadata = patch?.fees?.find((row) => row.id === fee.id);
        return metadata ? { ...fee, note: metadata.note?.trim() || undefined } : fee;
      });
      return { ...step, ...(step.fees ? { fees } : {}), ...(patch && 'platform' in patch ? { platform: patch.platform?.trim() || undefined } : {}),
        ...(patch && 'note' in patch ? { note: patch.note?.trim() || undefined } : {}) };
    });
    if (canonicalJson({ chain, steps }) === canonicalJson(current)) return { chain: current.chain };
    return transactionStore.runInAuditBatch('更新资产转换说明', async (batch) => {
      const saved = await batch.saveChainWithSteps(chain, steps);
      return { chain: saved.chain };
    });
  });
}

function conversionOrder(a: ConversionChain, b: ConversionChain): number {
  return a.date.localeCompare(b.date)
    || (a.time ?? '').localeCompare(b.time ?? '')
    || a.createdAt.localeCompare(b.createdAt)
    || a.id.localeCompare(b.id);
}

function conversionBusinessEqual(a: object, b: object, keys: string[]): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return keys.every((key) => JSON.stringify(left[key] ?? null) === JSON.stringify(right[key] ?? null));
}

function validateConversionInput(chain: ConversionChain, steps: ConversionStep[]): void {
  assertConversionShape(chain, steps);
}

async function validateConversionReferences(store: SqlLedgerStore, chain: ConversionChain, steps: ConversionStep[]): Promise<ConversionChain> {
  const occurrence = normalizeOccurrence(chain);
  const previous = await store.getChainWithSteps(chain.id);
  await requireAsset(store, chain.baseCurrencyAssetId, 'baseCurrencyAssetId', previous?.chain.baseCurrencyAssetId === chain.baseCurrencyAssetId);
  for (const [index, step] of steps.entries()) {
    const old = previous?.steps.find((row) => row.id === step.id);
    const from = await requireAsset(store, step.fromAssetId, `steps.${index}.fromAssetId`, old?.fromAssetId === step.fromAssetId);
    const to = await requireAsset(store, step.toAssetId, `steps.${index}.toAssetId`, old?.toAssetId === step.toAssetId);
    if (amountPrecision(step.fromAmount) > from.decimals) validation(`步骤 ${index + 1} 转出金额精度超过 ${from.code} 的限制`);
    if (amountPrecision(step.toAmount) > to.decimals) validation(`步骤 ${index + 1} 转入金额精度超过 ${to.code} 的限制`);
    await requireAccount(store, step.accountFromId, `steps.${index}.accountFromId`, false, old?.accountFromId === step.accountFromId);
    await requireAccount(store, step.accountToId, `steps.${index}.accountToId`, false, old?.accountToId === step.accountToId);
    for (const fee of step.fees ?? []) {
      const oldFee = old?.fees?.find((row) => row.id === fee.id);
      const feeAsset = await requireAsset(store, fee.assetId, `steps.${index}.fees`, oldFee?.assetId === fee.assetId);
      if (!D(fee.amount).gt(0) || amountPrecision(fee.amount) > feeAsset.decimals) validation(`步骤 ${index + 1} 手续费金额无效`);
      await requireAccount(store, fee.accountId, `steps.${index}.fees.accountId`, false, oldFee?.accountId === fee.accountId);
    }
  }
  const normalized = { ...chain, ...occurrence };
  const opening = (await store.costBasisOpenings.list()).sort((a, b) => Date.parse(b.occurredAtUtc) - Date.parse(a.occurredAtUtc))[0];
  if (opening && (normalized.occurredAtUtc ? Date.parse(normalized.occurredAtUtc) > Date.parse(opening.occurredAtUtc) : chain.date >= dayOfInstant(opening.occurredAtUtc, opening.timezone ?? 'UTC'))) {
    if (!normalized.occurredAtUtc) validation('成本起点之后的转换需要准确时间', 'time');
    if (chain.baseCurrencyAssetId !== opening.baseCurrencyAssetId) validation('本账本已冻结成本核算币种；变更前请确认新的成本起点', 'baseCurrencyAssetId');
    if (normalized.costQuotes === undefined) normalized.costQuotes = steps.map((step) => freezeConversionQuote(step, normalized.occurredAtUtc!, opening.baseCurrencyAssetId,
      steps.length === 1 && chain.bookValueInBase ? { source: 'manual', valueInBase: chain.bookValueInBase, priceMarkIds: [] } : undefined));
  }
  return normalized;
}

const CHAIN_CACHE_KEYS = [
  'finalAssetId', 'finalAmount', 'totalBaseCost', 'totalBaseProceeds', 'totalFeesInBase', 'realizedGainLoss',
];
const LOT_KEYS = [
  'assetId', 'sourceChainId', 'sourceDcaExecutionId', 'acquiredDate', 'originalAmount', 'baseCost',
  'baseCurrencyAssetId', 'nativeCostAssetId', 'nativeCostAmount', 'remainingAmount', 'status', 'isDeleted',
];
const CONSUMPTION_KEYS = [
  'lotId', 'sellChainId', 'consumedAmount', 'allocatedCostBase', 'proceedsBase', 'realizedPnlBase', 'isDeleted',
];

/** Rebuild every lot and sell consumption from active conversion aggregates. */
export async function rebuildConversionDerivedInTransaction(store: SqlLedgerStore): Promise<void> {
  const costState = await readAssetCostState(store);
  const chains = (await store.conversionChains.list())
    .filter((chain) => chain.recordState !== 'voided')
    .sort(conversionOrder);
  const stepsByChain = await store.listStepsByChains(chains.map((chain) => chain.id));
  const aggregates: ChainWithSteps[] = chains.map((chain) => ({ chain, steps: stepsByChain.get(chain.id) ?? [] }));

  const oldLots = await store.lots.list({ includeDeleted: true });
  const oldConsumptions = await store.lotConsumptions.list({ includeDeleted: true });
  const oldLotsById = new Map(oldLots.map((row) => [row.id, row]));
  const oldConsumptionsById = new Map(oldConsumptions.map((row) => [row.id, row]));
  const lotBySource = new Map<string, Lot>();
  for (const lot of oldLots.filter((row) => row.sourceChainId).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (!lotBySource.has(lot.sourceChainId!)) lotBySource.set(lot.sourceChainId!, lot);
  }
  const consumptionByPair = new Map(oldConsumptions.map((row) => [`${row.sellChainId}\u0000${row.lotId}`, row]));
  const desiredLots = new Map<string, Lot>();
  const desiredConsumptions = new Map<string, LotConsumption>();
  const workingLots = new Map<string, Lot>();
  const cacheByChain = new Map<string, Partial<ConversionChain>>();

  for (const aggregate of aggregates) {
    const { chain, steps } = aggregate;
    validateConversionInput(chain, steps);
    const trace = traceChain(aggregate);
    if (usesAssetCostState(costState, chain)) {
      const acquired = costState.events.find((event) => event.eventId === `${steps.at(-1)!.id}:2-target`);
      const pnl = assetCostSourceSummary(costState, chain.id);
      cacheByChain.set(chain.id, { finalAssetId: trace.finalAssetId, finalAmount: trace.finalAmount,
        totalBaseCost: acquired?.costInBase ?? undefined, totalBaseProceeds: chain.type === 'sell' ? trace.totalBaseProceeds : undefined,
        totalFeesInBase: trace.totalFeesInBase, realizedGainLoss: pnl.realizedGainLoss ?? undefined });
      continue;
    }
    if (chain.type === 'buy' || chain.type === 'dca') {
      if (D(trace.totalBaseCost).lte(0)) throw new Error(`转换“${chain.title ?? chain.date}”没有形成账面成本`);
      const old = lotBySource.get(chain.id);
      cacheByChain.set(chain.id, {
        finalAssetId: trace.finalAssetId,
        finalAmount: trace.finalAmount,
        totalBaseCost: trace.totalBaseCost,
        totalBaseProceeds: undefined,
        totalFeesInBase: trace.totalFeesInBase,
        realizedGainLoss: undefined,
      });
      if (D(trace.finalAmount).isZero()) {
        throw new Error(`转换"${chain.title ?? chain.date}"：买入金额被手续费全部消耗，未产生有效持仓。请检查手续费设置或调整为非买入类型。`);
      }
      const generated = lotFromTrace(trace, { sourceChainId: chain.id, acquiredDate: chain.date });
      const lot: Lot = {
        ...generated,
        id: old?.id ?? generated.id,
        createdAt: old?.createdAt ?? generated.createdAt,
        updatedAt: old?.updatedAt ?? generated.updatedAt,
        version: old?.version ?? generated.version,
        isDeleted: false,
      };
      workingLots.set(lot.id, lot);
      desiredLots.set(lot.id, lot);
      continue;
    }
    if (chain.type === 'sell') {
      const first = steps[0]!;
      if (D(trace.totalBaseProceeds).lte(0)) throw new Error(`卖出“${chain.title ?? chain.date}”没有形成账面收入`);
      const available = [...workingLots.values()].filter((lot) => lot.assetId === first.fromAssetId && D(lot.remainingAmount).gt(0));
      const match = matchSell(available, {
        sellChainId: chain.id,
        assetId: first.fromAssetId,
        baseCurrencyAssetId: chain.baseCurrencyAssetId,
        amount: conversionStepAmounts(first).sourceDebit,
        proceedsBase: trace.totalBaseProceeds,
        method: chain.lotMethod ?? 'fifo',
        selectedLotIds: chain.manualLotIds,
      });
      if (D(match.unmatchedAmount).gt(0)) throw new Error(`卖出“${chain.title ?? chain.date}”超出当时可用持仓 ${match.unmatchedAmount} ${first.fromAssetId}`);
      for (const lot of match.updatedLots) {
        // Closed lots remain in the output, but never need to be scanned by a
        // later sell. Keeping them here made long closed histories quadratic.
        if (D(lot.remainingAmount).gt(0)) workingLots.set(lot.id, lot);
        else workingLots.delete(lot.id);
        desiredLots.set(lot.id, lot);
      }
      for (const generated of match.consumptions) {
        const old = consumptionByPair.get(`${chain.id}\u0000${generated.lotId}`);
        const consumption: LotConsumption = {
          ...generated,
          id: old?.id ?? generated.id,
          createdAt: old?.createdAt ?? generated.createdAt,
          updatedAt: old?.updatedAt ?? generated.updatedAt,
          version: old?.version ?? generated.version,
          isDeleted: false,
        };
        desiredConsumptions.set(consumption.id, consumption);
      }
      cacheByChain.set(chain.id, {
        finalAssetId: trace.finalAssetId,
        finalAmount: trace.finalAmount,
        totalBaseCost: undefined,
        totalBaseProceeds: match.totalProceedsBase,
        totalFeesInBase: trace.totalFeesInBase,
        realizedGainLoss: match.realizedPnlBase,
      });
      continue;
    }

    cacheByChain.set(chain.id, {
      finalAssetId: trace.finalAssetId,
      finalAmount: trace.finalAmount,
      totalBaseCost: trace.totalBaseCost,
      totalBaseProceeds: trace.totalBaseProceeds,
      totalFeesInBase: trace.totalFeesInBase,
      realizedGainLoss: undefined,
    });
  }

  for (const aggregate of aggregates) {
    const patch = cacheByChain.get(aggregate.chain.id)!;
    const next = { ...aggregate.chain, ...patch };
    if (!conversionBusinessEqual(aggregate.chain, next, CHAIN_CACHE_KEYS)) await store.conversionChains.put(next);
  }
  for (const desired of desiredLots.values()) {
    const current = oldLotsById.get(desired.id);
    if (!current || !conversionBusinessEqual(current, desired, LOT_KEYS)) await store.lots.put(desired);
  }
  for (const old of oldLots.filter((row) => !row.isDeleted && !desiredLots.has(row.id))) await store.lots.remove(old.id, old.version);
  for (const desired of desiredConsumptions.values()) {
    const current = oldConsumptionsById.get(desired.id);
    if (!current || !conversionBusinessEqual(current, desired, CONSUMPTION_KEYS)) await store.lotConsumptions.put(desired);
  }
  for (const old of oldConsumptions.filter((row) => !row.isDeleted && !desiredConsumptions.has(row.id))) await store.lotConsumptions.remove(old.id, old.version);

  const chainsById = new Map(chains.map((chain) => [chain.id, chain]));
  for (const execution of await store.dcaExecutions.list({ includeDeleted: true })) {
    if (!execution.chainId) continue;
    const chain = chainsById.get(execution.chainId);
    if (!chain) {
      if (!execution.isDeleted) await store.dcaExecutions.remove(execution.id, execution.version);
      continue;
    }
    if (chain.type !== 'dca') {
      if (!execution.isDeleted) await store.dcaExecutions.remove(execution.id, execution.version);
      continue;
    }
    const finalChain = await store.conversionChains.get(chain.id);
    if (!finalChain) continue;
    const next = {
      ...execution,
      isDeleted: false,
      date: finalChain.date,
      actualBaseCost: finalChain.totalBaseCost ?? (usesAssetCostState(costState, finalChain) ? null : '0'),
      baseCurrencyAssetId: finalChain.baseCurrencyAssetId,
      finalAssetId: finalChain.finalAssetId ?? execution.finalAssetId,
      finalAmount: finalChain.finalAmount ?? execution.finalAmount,
      totalFeeInBase: finalChain.totalFeesInBase ?? '0',
    };
    if (!conversionBusinessEqual(execution, next, ['isDeleted', 'date', 'actualBaseCost', 'baseCurrencyAssetId', 'finalAssetId', 'finalAmount', 'totalFeeInBase'])) {
      await store.dcaExecutions.put(next);
    }
  }
}

export async function rebuildConversionDerived(store: SqlLedgerStore): Promise<void> {
  await store.transaction(rebuildConversionDerivedInTransaction);
}

export async function previewConversionImpact(store: SqlLedgerStore, chain: ConversionChain): Promise<ConversionImpactPreview> {
  const current = await store.conversionChains.get(chain.id);
  const fromDate = current && current.date < chain.date ? current.date : chain.date;
  const chains = (await store.conversionChains.list()).filter((row) => row.date >= fromDate && row.recordState !== 'voided');
  const ids = new Set(chains.map((row) => row.id));
  const lots = (await store.lots.list()).filter((row) => row.sourceChainId && ids.has(row.sourceChainId)).length;
  const consumptions = (await store.lotConsumptions.list()).filter((row) => ids.has(row.sellChainId)).length;
  return { chains: chains.length, lots, consumptions, fromDate };
}

/**
 * Persist a conversion chain, back-fill its derived caches from the trace, and
 * (for buy/dca) create the resulting cost-basis lot.
 */
export async function recordConversion(
  store: SqlLedgerStore,
  input: RecordConversionInput,
): Promise<RecordConversionResult> {
  if (input.chain.operationId) throw new Error('连续转换子记录必须通过整组保存接口提交');
  return store.runInAuditBatch('保存资产转换', async (store) => {
    const chain = await validateConversionReferences(store, { ...input.chain, recordState: input.chain.recordState ?? 'active' }, input.steps);
    validateConversionInput(chain, input.steps);
    await store.saveChainWithSteps(chain, input.steps);
    await rebuildConversionDerivedInTransaction(store);
    const saved = (await store.conversionChains.get(chain.id))!;
    const lot = (await store.lots.list({ where: { sourceChainId: chain.id } }))[0];
    return { chain: saved, lot };
  });
}

// ─────────────────────────── record a sell ───────────────────────────

export interface RecordSellInput {
  chain: ConversionChain;
  steps: ConversionStep[];
  method?: LotMethod; // defaults to the store setting, else 'fifo'
  selectedLotIds?: string[];
}

export interface RecordSellResult {
  chain: ConversionChain;
  match: Omit<SellMatchResult, 'totalCostBase' | 'realizedPnlBase' | 'totalProceedsBase'> & {
    totalCostBase: string | null;
    realizedPnlBase: string | null;
    totalProceedsBase: string | null;
  };
}

/**
 * Persist a sell chain, match it against open lots (FIFO/LIFO/average/manual),
 * write the lot consumptions, update the affected lots, and back-fill the
 * chain's proceeds + realized P&L. The sold asset/amount are taken from step 1.
 */
export async function recordSell(
  store: SqlLedgerStore,
  input: RecordSellInput,
): Promise<RecordSellResult> {
  if (input.chain.operationId) throw new Error('连续转换子记录必须通过整组保存接口提交');
  const first = input.steps[0];
  if (!first) throw new Error('recordSell: a sell needs at least one step');

  const method = input.method ?? (await defaultMethod(store));
  return store.runInAuditBatch('保存资产卖出', async (store) => {
    let chain: ConversionChain = {
      ...input.chain,
      recordState: input.chain.recordState ?? 'active',
      lotMethod: method,
      manualLotIds: method === 'manual' ? input.selectedLotIds : undefined,
    };
    chain = await validateConversionReferences(store, chain, input.steps);
    validateConversionInput(chain, input.steps);
    await store.saveChainWithSteps(chain, input.steps);
    await rebuildConversionDerivedInTransaction(store);
    const saved = (await store.conversionChains.get(chain.id))!;
    const consumptions = await store.lotConsumptions.list({ where: { sellChainId: chain.id } });
    const updatedLots = (await store.lots.list()).filter((lot) => consumptions.some((row) => row.lotId === lot.id));
    const state = await readAssetCostState(store);
    const summary = usesAssetCostState(state, saved) ? assetCostSourceSummary(state, saved.id) : undefined;
    const mainRows = state?.consumptions.filter((row) => row.eventId === `${first.id}:0-source`) ?? [];
    const match: RecordSellResult['match'] = {
      consumptions,
      updatedLots,
      totalCostBase: summary ? summary.costInBase : consumptions.reduce((total, row) => total.plus(row.allocatedCostBase), D(0)).toString(),
      totalProceedsBase: summary ? mainRows.every((row) => row.proceedsInBase !== null) ? mainRows.reduce((total, row) => total.plus(row.proceedsInBase!), D(0)).toString() : null : saved.totalBaseProceeds ?? '0',
      realizedPnlBase: summary ? summary.realizedGainLoss : saved.realizedGainLoss ?? null,
      unmatchedAmount: summary?.gapQuantity ?? '0',
    };
    return { chain: saved, match };
  });
}

export async function updateConversion(store: SqlLedgerStore, input: UpdateConversionInput): Promise<RecordConversionResult | RecordSellResult> {
  const current = await store.conversionChains.get(input.chain.id);
  if (!current || current.isDeleted) throw new Error('资产转换不存在');
  if (current.operationId) throw new Error('连续转换子记录不能独立编辑');
  if (current.recordState === 'voided') throw new Error('已作废的资产转换不能编辑，请先恢复');
  if (input.expectedVersion !== undefined && current.version !== input.expectedVersion) throw new Error('资产转换已被其他操作修改，请刷新后重试');
  const oldSteps = await store.listStepsByChain(current.id);
  if (conversionFinancialFingerprint({ chain: current, steps: oldSteps }) === conversionFinancialFingerprint(input)) {
    return updateConversionMetadata(store, { chainId: current.id, expectedVersion: input.expectedVersion ?? input.chain.version,
      title: input.chain.title, note: input.chain.note, steps: input.steps.map(({ id, platform, note, fees }) => ({ id, platform, note, fees: fees?.map(({ id, note }) => ({ id, note })) })) });
  }
  const chain = {
    ...input.chain,
    id: current.id,
    createdAt: current.createdAt,
    recordState: current.recordState ?? 'active',
    voidedAt: current.voidedAt,
    voidReason: current.voidReason,
    version: input.expectedVersion ?? input.chain.version,
  };
  return chain.type === 'sell'
    ? recordSell(store, { chain, steps: input.steps, method: chain.lotMethod, selectedLotIds: chain.manualLotIds })
    : recordConversion(store, { chain, steps: input.steps });
}

async function defaultMethod(store: SqlLedgerStore): Promise<LotMethod> {
  const settings = await store.settings.list();
  return settings[0]?.defaultLotMethod ?? 'fifo';
}


// ─────────────────────────── conversion lifecycle ───────────────────────────

export async function voidConversion(store: SqlLedgerStore, chainId: string, reason = '用户撤销'): Promise<ConversionChain> {
  return store.runInAuditBatch('作废资产转换', async (transactionStore) => {
    const chain = await transactionStore.conversionChains.get(chainId);
    if (!chain || chain.isDeleted) throw new Error('资产转换不存在');
    if (chain.operationId) throw new Error('连续转换必须整组作废');
    if (chain.recordState === 'voided') return chain;
    const saved = await transactionStore.conversionChains.put({
      ...chain,
      recordState: 'voided',
      voidedAt: new Date().toISOString(),
      voidReason: reason,
    });
    await rebuildConversionDerivedInTransaction(transactionStore);
    return saved;
  });
}

export async function restoreConversion(store: SqlLedgerStore, chainId: string): Promise<ConversionChain> {
  return store.runInAuditBatch('恢复资产转换', async (transactionStore) => {
    const chain = await transactionStore.conversionChains.get(chainId);
    if (!chain || chain.isDeleted) throw new Error('资产转换不存在');
    if (chain.operationId) throw new Error('连续转换必须整组恢复');
    const saved = await transactionStore.conversionChains.put({
      ...chain,
      recordState: 'active',
      voidedAt: undefined,
      voidReason: undefined,
    });
    await rebuildConversionDerivedInTransaction(transactionStore);
    return (await transactionStore.conversionChains.get(saved.id))!;
  });
}

