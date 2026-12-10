import {
  D,
  todayIn,
  prepareFixedOperatingEvent,
  parseAmountExpression,
  parseFixedOperatingCost,
  assertFixedOperatingLatest,
  componentHostAt,
  isTransactionActive,
  newId,
  type Attachment,
  type FixedAsset,
  type FixedAssetCategory,
  type Transaction,
  type TransactionType,
  type FixedAssetCashflowDirection,
  type FixedAssetCashflowLink,
  type FixedAssetCashflowMode,
  type FixedAssetConsumable,
  type FixedAssetEvent,
  type FixedEventType,
} from '@zichan/core';
import { prepareFixedAssetMetadata } from '../fixed-workspace.js';
import { type SqlLedgerStore } from '../repository.js';
import { amountPrecision, reconcileFixedAssetStatus, requireAsset, validation } from './shared.js';
import { archiveMasterData } from './master-data.js';
import { saveTransactionAggregate } from './transaction.js';

export interface FixedAssetCashflowDraft {
  mode: FixedAssetCashflowMode;
  linkedTransactionId?: string;
  sourceAmount: string;
  createTransaction?: FixedAssetCashflowTransactionDraft;
}

export interface FixedAssetCashflowTransactionDraft {
  categoryId: string;
  accountId?: string;
  payeeId?: string;
  merchant?: string;
  description?: string;
  note?: string;
  reportingTreatment?: Transaction['reportingTreatment'];
}

export interface SaveFixedAssetAcquisitionInput {
  asset: FixedAsset;
  purchaseAmount: string;
  purchaseAmountExpression?: string;
  cashflow: FixedAssetCashflowDraft;
  expectedVersion?: number;
}

export interface SavedFixedAssetAcquisition {
  asset: FixedAsset;
  purchaseEvent: FixedAssetEvent;
  cashflowLink?: FixedAssetCashflowLink;
  transaction?: Transaction;
}

async function requireFixedAssetLeafCategory(store: SqlLedgerStore, id: string): Promise<FixedAssetCategory> {
  const category = await store.fixedAssetCategories.get(id);
  if (!category || category.isDeleted || !category.isActive || category.mergedIntoId) {
    validation('物品分类不存在或已归档', 'categoryId');
  }
  if (!category.parentId) validation('请选择物品的二级分类', 'categoryId');
  const parent = await store.fixedAssetCategories.get(category.parentId);
  if (!parent || parent.isDeleted || !parent.isActive || parent.parentId) {
    validation('物品二级分类的一级分类无效', 'categoryId');
  }
  const children = await store.fixedAssetCategories.list({ where: { parentId: category.id } });
  if (children.some((row) => row.isActive && !row.isDeleted)) validation('物品必须选择叶子分类', 'categoryId');
  return category;
}

export const FIXED_EVENT_CASHFLOW_DIRECTION: Partial<Record<FixedEventType, FixedAssetCashflowDirection>> = {
  purchase: 'outflow',
  repair: 'outflow',
  maintenance: 'outflow',
  upgrade: 'outflow',
  operating_cost: 'outflow',
  part_sale: 'inflow',
  sale: 'inflow',
};

interface FixedAssetCashflowSource {
  fixedAsset: FixedAsset;
  sourceType: FixedAssetCashflowLink['sourceType'];
  sourceId: string;
  date: string;
  amountBase: string;
  amountExpression?: string;
  direction: FixedAssetCashflowDirection;
  description: string;
}

async function currentFixedAssetCashflowLink(
  store: SqlLedgerStore,
  sourceType: FixedAssetCashflowLink['sourceType'],
  sourceId: string,
): Promise<FixedAssetCashflowLink | undefined> {
  return (await store.fixedAssetCashflowLinks.list({
    where: { sourceType, sourceId },
    includeDeleted: true,
  })).sort((left, right) => right.version - left.version)[0];
}

async function clearFixedAssetCashflow(
  store: SqlLedgerStore,
  current: FixedAssetCashflowLink | undefined,
): Promise<void> {
  if (!current || current.isDeleted) return;
  await store.fixedAssetCashflowLinks.remove(current.id, current.version);
}

async function saveFixedAssetCashflow(
  store: SqlLedgerStore,
  source: FixedAssetCashflowSource,
  draft: FixedAssetCashflowDraft,
): Promise<{ link?: FixedAssetCashflowLink; transaction?: Transaction }> {
  const current = await currentFixedAssetCashflowLink(store, source.sourceType, source.sourceId);
  if (draft.mode === 'record_only') {
    await clearFixedAssetCashflow(store, current);
    return {};
  }

  const baseAsset = await requireAsset(store, source.fixedAsset.baseCurrencyAssetId, 'baseCurrencyAssetId');
  const amountBase = D(source.amountBase);
  if (!amountBase.gt(0) || amountPrecision(amountBase.toString()) > baseAsset.decimals) {
    validation('关联资金时金额必须大于 0，且精度不能超过记账币种', 'amountBase');
  }

  let transaction: Transaction | null = null;
  if (draft.mode === 'create_transaction') {
    const transactionDraft = draft.createTransaction;
    if (!transactionDraft?.categoryId) validation('请选择同时创建流水的二级分类', 'cashflowCategory');
    const type: TransactionType = source.direction === 'outflow' ? 'expense' : 'income';
    const parsedExpression = source.amountExpression ? parseAmountExpression(source.amountExpression, { trackSubsidy: true }) : undefined;
    const expressionFields = parsedExpression?.ok && parsedExpression.netAmount === amountBase.toString()
      ? { amountExpression: parsedExpression.expression, grossAmount: parsedExpression.grossAmount, subsidyAmount: parsedExpression.subsidyAmount }
      : { amountExpression: undefined, grossAmount: undefined, subsidyAmount: undefined };
    transaction = (await saveTransactionAggregate(store, {
      transaction: {
        id: newId(),
        createdAt: '',
        updatedAt: '',
        version: 1,
        isDeleted: false,
        date: source.date,
        timePrecision: 'day',
        type,
        category: transactionDraft.categoryId,
        amount: amountBase.toString(),
        ...expressionFields,
        assetId: source.fixedAsset.baseCurrencyAssetId,
        accountId: transactionDraft.accountId,
        payeeId: transactionDraft.payeeId,
        merchant: transactionDraft.merchant,
        description: transactionDraft.description?.trim() || source.description,
        note: transactionDraft.note,
        status: 'cleared',
        reportingTreatment: source.direction === 'inflow'
          ? transactionDraft.reportingTreatment ?? 'ordinary'
          : 'ordinary',
        recordState: 'active',
      },
    })).transaction;
  } else {
    if (!draft.linkedTransactionId) validation('请选择已有资金流水', 'cashflowTransactionId');
    transaction = await store.transactions.get(draft.linkedTransactionId);
    const expectedType = source.direction === 'outflow' ? 'expense' : 'income';
    if (!transaction || transaction.isDeleted || !isTransactionActive(transaction) || transaction.type !== expectedType) {
      validation(source.direction === 'outflow' ? '资金来源必须是有效支出流水' : '资金来源必须是有效收入流水', 'cashflowTransactionId');
    }
  }

  const sourceAsset = await requireAsset(store, transaction.assetId, 'cashflowTransactionId');
  const sourceAmount = draft.mode === 'create_transaction'
    ? D(transaction.amount)
    : D(draft.sourceAmount);
  if (!sourceAmount.gt(0) || amountPrecision(sourceAmount.toString()) > sourceAsset.decimals) {
    validation('关联流水金额无效或精度超限', 'cashflowSourceAmount');
  }
  const allocatedElsewhere = (await store.fixedAssetCashflowLinks.list({ where: { transactionId: transaction.id } }))
    .filter((row) => !row.isDeleted && row.id !== current?.id)
    .reduce((total, row) => total.plus(row.sourceAmount), D(0));
  if (allocatedElsewhere.plus(sourceAmount).gt(transaction.amount)) {
    validation('关联金额超过该流水尚未分配的金额', 'cashflowSourceAmount');
  }

  const link = await store.fixedAssetCashflowLinks.put({
    id: current?.id ?? newId(),
    createdAt: current?.createdAt ?? '',
    updatedAt: current?.updatedAt ?? '',
    version: current?.version ?? 1,
    isDeleted: false,
    fixedAssetId: source.fixedAsset.id,
    sourceType: source.sourceType,
    sourceId: source.sourceId,
    transactionId: transaction.id,
    direction: source.direction,
    ownership: 'linked',
    sourceAmount: sourceAmount.toString(),
    sourceAssetId: transaction.assetId,
    amountBase: amountBase.toString(),
    baseAssetId: source.fixedAsset.baseCurrencyAssetId,
    fxRateSnapshot: amountBase.div(sourceAmount).toString(),
    note: undefined,
  });
  return { link, transaction };
}

/**
 * Save a fixed asset, its purchase event and its funding allocation atomically.
 * The UI may expose one funding row, while the service supports multiple source
 * expenses so future imports and split purchases do not need another schema.
 */
export async function saveFixedAssetAcquisition(
  store: SqlLedgerStore,
  input: SaveFixedAssetAcquisitionInput,
): Promise<SavedFixedAssetAcquisition> {
  return store.runInAuditBatch('保存物品及资金来源', async (store) => {
    const existing = await store.fixedAssets.get(input.asset.id);
    if (existing && input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
      validation('物品已在其他窗口被修改，请刷新后重试');
    }
    await requireFixedAssetLeafCategory(store, input.asset.categoryId);
    const baseAsset = await requireAsset(store, input.asset.baseCurrencyAssetId, 'baseCurrencyAssetId');
    const purchaseAmount = D(input.purchaseAmount);
    if (purchaseAmount.lt(0)) validation('购买金额不能为负数', 'purchaseAmount');
    if (input.asset.purchaseDatePrecision === 'year') {
      if (input.cashflow.mode !== 'record_only') validation('只记年份时请仅登记物品；补齐准确日期后再关联资金', 'purchaseDatePrecision');
      const purchases = (await store.fixedAssetEvents.list({ where: { fixedAssetId: input.asset.id } })).filter((row) => row.type === 'purchase');
      if ((await store.fixedAssetCashflowLinks.list({ where: { fixedAssetId: input.asset.id } })).some((row) => purchases.some((event) => event.id === row.sourceId))) {
        validation('购买记录已关联资金流水，请保留准确购买日期', 'purchaseDatePrecision');
      }
    }
    if (input.asset.bundledFromAssetId) {
      if (input.asset.role !== 'component' || !purchaseAmount.isZero() || input.cashflow.mode !== 'record_only') {
        validation('原配件不应重复记录整机已包含的购买支出', 'purchaseAmount');
      }
      const origin = await store.fixedAssets.get(input.asset.bundledFromAssetId);
      if (!origin || origin.isDeleted || origin.role === 'component') validation('原配件所属整机无效', 'bundledFromAssetId');
      if (origin.baseCurrencyAssetId !== input.asset.baseCurrencyAssetId) validation('原配件记账币种需与整机一致', 'baseCurrencyAssetId');
    }
    if (existing && existing.baseCurrencyAssetId !== input.asset.baseCurrencyAssetId) {
      const components = (await store.fixedAssets.list()).filter((row) => !row.isDeleted && row.role === 'component');
      const events = await store.fixedAssetEvents.list();
      if (input.asset.role === 'component' && events.some((row) => row.fixedAssetId === input.asset.id && row.type === 'install' && !row.isDeleted)
        || input.asset.role !== 'component' && components.some((row) => row.bundledFromAssetId === input.asset.id
          || events.some((event) => event.fixedAssetId === row.id && event.hostAssetId === input.asset.id && !event.isDeleted))) {
        validation('已有配件归属记录，不能直接更改记账币种', 'baseCurrencyAssetId');
      }
    }
    if (amountPrecision(purchaseAmount.toString()) > baseAsset.decimals) {
      validation(`购买金额最多支持 ${baseAsset.decimals} 位小数`, 'purchaseAmount');
    }
    const savedAsset = await store.fixedAssets.put({
      ...await prepareFixedAssetMetadata(store, input.asset, existing ?? undefined),
      version: existing ? (input.expectedVersion ?? input.asset.version) : input.asset.version,
    });
    const purchaseEvents = (await store.fixedAssetEvents.list({ where: { fixedAssetId: savedAsset.id } }))
      .filter((row) => row.type === 'purchase')
      .sort((left, right) => left.date.localeCompare(right.date));
    const currentPurchase = purchaseEvents[0];
    const purchaseEvent = await store.fixedAssetEvents.put({
      id: currentPurchase?.id ?? newId(),
      createdAt: currentPurchase?.createdAt ?? '',
      updatedAt: currentPurchase?.updatedAt ?? '',
      version: currentPurchase?.version ?? 1,
      isDeleted: false,
      fixedAssetId: savedAsset.id,
      date: savedAsset.purchaseDate,
      type: 'purchase',
      amountBase: purchaseAmount.toString(),
      amountExpression: input.purchaseAmountExpression,
      cashflowMode: input.cashflow.mode === 'record_only' ? 'record_only' : 'linked_transaction',
      note: currentPurchase?.note ?? '购买记录',
    });
    const cashflow = await saveFixedAssetCashflow(store, {
      fixedAsset: savedAsset,
      sourceType: 'event',
      sourceId: purchaseEvent.id,
      date: purchaseEvent.date,
      amountBase: purchaseEvent.amountBase,
      amountExpression: purchaseEvent.amountExpression,
      direction: 'outflow',
      description: `购买 ${savedAsset.name}`,
    }, input.cashflow);
    await reconcileFixedAssetStatus(store, savedAsset.id);
    return {
      asset: savedAsset,
      purchaseEvent,
      cashflowLink: cashflow.link,
      transaction: cashflow.transaction,
    };
  });
}

/** Reclassify an existing upgrade as a tracked part without duplicating its expense or transaction. */
export async function convertFixedUpgradeToComponent(
  store: SqlLedgerStore,
  input: { upgradeEventId: string; expectedVersion: number; component: FixedAsset },
): Promise<FixedAsset> {
  return store.runInAuditBatch('将升级支出转为可追踪配件', async (store) => {
    const upgrade = await store.fixedAssetEvents.get(input.upgradeEventId);
    if (!upgrade || upgrade.isDeleted || upgrade.type !== 'upgrade' || upgrade.version !== input.expectedVersion) {
      validation('升级记录已变更，请刷新后重试');
    }
    if (!D(upgrade.amountBase).gt(0)) validation('只有正金额升级支出可转为配件');
    const host = await store.fixedAssets.get(upgrade.fixedAssetId);
    if (!host || host.isDeleted || host.role === 'component' || ['sold', 'scrapped', 'retired', 'gifted'].includes(host.status)) {
      validation('原物品已不可用于安装配件');
    }
    if (input.component.role !== 'component' || input.component.bundledFromAssetId
      || input.component.baseCurrencyAssetId !== host.baseCurrencyAssetId
      || input.component.purchaseDate !== upgrade.date) {
      validation('配件购买日期和记账币种需与原升级记录一致');
    }
    await requireFixedAssetLeafCategory(store, input.component.categoryId);
    if (await store.fixedAssets.get(input.component.id)) validation('配件记录已存在');
    const saved = await store.fixedAssets.put(input.component);
    await store.fixedAssetEvents.put({ ...upgrade, fixedAssetId: saved.id, type: 'purchase' });
    const link = await currentFixedAssetCashflowLink(store, 'event', upgrade.id);
    if (link && !link.isDeleted) await store.fixedAssetCashflowLinks.put({ ...link, fixedAssetId: saved.id });
    await saveFixedAssetEvent(store, { event: {
      id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false,
      fixedAssetId: saved.id, hostAssetId: host.id, type: 'install', date: upgrade.date, amountBase: '0',
    } });
    return saved;
  });
}

export interface SaveFixedComponentPlacementInput {
  event: FixedAssetEvent;
  allocateCost?: string;
  referenceValue?: string;
}

/** Atomically install/transfer/detach a tracked component, promote a plain item into a component on install,
 * and optionally allocate cost from the original host or record a reference value when detaching a bundled part. */
export async function saveFixedComponentPlacement(
  store: SqlLedgerStore,
  input: SaveFixedComponentPlacementInput,
): Promise<SavedFixedAssetEvent> {
  return store.runInAuditBatch('记录配件拆装', async (store) => {
    const asset = await store.fixedAssets.get(input.event.fixedAssetId);
    if (!asset || asset.isDeleted) validation('物品资产不存在');
    if (input.event.type !== 'install' && input.event.type !== 'detach') {
      validation('仅支持安装或拆下配件操作', 'type');
    }
    if (asset.role !== 'component') {
      if (input.event.type !== 'install') validation('只有可追踪配件才能拆下', 'type');
      if (['sold', 'scrapped', 'retired', 'gifted'].includes(asset.status)) {
        validation('已处置物品不能安装为配件');
      }
      const allAssets = await store.fixedAssets.list();
      const allEvents = await store.fixedAssetEvents.list();
      const hasSubComponent = allAssets.some((row) => !row.isDeleted
        && row.role === 'component'
        && (row.bundledFromAssetId === asset.id || componentHostAt(row.id, allEvents, input.event.date) === asset.id));
      if (hasSubComponent) validation('该物品已关联其他配件，不能再作为配件安装');
      await store.fixedAssets.put({ ...asset, role: 'component' });
    }
    const saved = await saveFixedAssetEvent(store, { event: input.event });
    if (input.event.type === 'detach') {
      const currency = await requireAsset(store, asset.baseCurrencyAssetId, 'baseCurrencyAssetId');
      const rawAllocate = input.allocateCost?.trim();
      if (rawAllocate) {
        const allocate = D(rawAllocate);
        if (allocate.lt(0) || amountPrecision(allocate.toString()) > currency.decimals) {
          validation(`分摊成本无效或超过 ${currency.decimals} 位小数`, 'allocateCost');
        }
        if (allocate.gt(0)) {
          const currentPart = (await store.fixedAssets.get(asset.id))!;
          if (!currentPart.bundledFromAssetId) {
            validation('只有整机自带的原配件才支持从原整机分摊成本', 'allocateCost');
          }
          const host = await store.fixedAssets.get(currentPart.bundledFromAssetId);
          if (!host || host.isDeleted) validation('原整机档案不存在，无法分摊成本', 'allocateCost');
          const hostPurchase = (await store.fixedAssetEvents.list({ where: { fixedAssetId: host.id } }))
            .filter((row) => !row.isDeleted && row.type === 'purchase')
            .sort((left, right) => left.date.localeCompare(right.date))[0];
          if (!hostPurchase || allocate.gt(hostPurchase.amountBase)) {
            validation('分摊成本不能超过原整机的购入金额', 'allocateCost');
          }
          const nextHostAmount = D(hostPurchase.amountBase).minus(allocate).toString();
          await store.fixedAssetEvents.put({
            ...hostPurchase,
            amountBase: nextHostAmount,
            amountExpression: undefined,
          });
          const partPurchase = (await store.fixedAssetEvents.list({ where: { fixedAssetId: currentPart.id } }))
            .filter((row) => !row.isDeleted && row.type === 'purchase')
            .sort((left, right) => left.date.localeCompare(right.date))[0];
          if (partPurchase) {
            await store.fixedAssetEvents.put({
              ...partPurchase,
              amountBase: allocate.toString(),
              amountExpression: undefined,
            });
          } else {
            await store.fixedAssetEvents.put({
              id: newId(),
              createdAt: '',
              updatedAt: '',
              version: 1,
              isDeleted: false,
              fixedAssetId: currentPart.id,
              date: currentPart.purchaseDate,
              type: 'purchase',
              amountBase: allocate.toString(),
              cashflowMode: 'record_only',
              note: '拆下时从原整机分摊成本',
            });
          }
          await store.fixedAssets.put({
            ...currentPart,
            bundledFromAssetId: undefined,
          });
        }
      }
      const rawRef = input.referenceValue?.trim();
      if (rawRef) {
        const refVal = D(rawRef);
        if (refVal.lt(0) || amountPrecision(refVal.toString()) > currency.decimals) {
          validation(`参考现值无效或超过 ${currency.decimals} 位小数`, 'referenceValue');
        }
        await saveFixedAssetEvent(store, {
          event: {
            id: newId(),
            createdAt: '',
            updatedAt: '',
            version: 1,
            isDeleted: false,
            fixedAssetId: asset.id,
            type: 'residual_update',
            date: input.event.date,
            amountBase: refVal.toString(),
            valueMode: 'residual',
            note: '拆下时记录参考现值',
          },
        });
      }
    }
    return saved;
  });
}

export interface SaveFixedAssetEventInput {
  event: FixedAssetEvent;
  cashflow?: FixedAssetCashflowDraft;
  expectedVersion?: number;
  includeComponents?: boolean;
}

export interface SavedFixedAssetEvent {
  event: FixedAssetEvent;
  cashflowLink?: FixedAssetCashflowLink;
  transaction?: Transaction;
}

interface DeletedFixedCashflowCompensation {
  link: FixedAssetCashflowLink;
  deletedVersion: number;
  createdTransactionVersion?: number;
  createdTransactionWasActive: boolean;
}

interface DeletedAttachmentCompensation {
  attachment: Attachment;
  deletedVersion: number;
}

export interface DeletedFixedAssetEventCompensation {
  event: FixedAssetEvent;
  deletedVersion: number;
  includedEvents: { event: FixedAssetEvent; deletedVersion: number }[];
  cashflow?: DeletedFixedCashflowCompensation;
  attachments: DeletedAttachmentCompensation[];
}

export interface DeletedFixedAssetConsumableCompensation {
  consumable: FixedAssetConsumable;
  deletedVersion: number;
  cashflow?: DeletedFixedCashflowCompensation;
  attachments: DeletedAttachmentCompensation[];
}

async function fixedCashflowDeleteSnapshot(
  _store: SqlLedgerStore,
  link: FixedAssetCashflowLink | undefined,
): Promise<{ link?: FixedAssetCashflowLink; createdTransactionWasActive: boolean }> {
  if (!link || link.isDeleted) return { createdTransactionWasActive: false };
  return {
    link,
    createdTransactionWasActive: false,
  };
}

async function fixedCashflowDeleteCompensation(
  store: SqlLedgerStore,
  snapshot: Awaited<ReturnType<typeof fixedCashflowDeleteSnapshot>>,
): Promise<DeletedFixedCashflowCompensation | undefined> {
  if (!snapshot.link) return undefined;
  const deletedLink = await store.fixedAssetCashflowLinks.get(snapshot.link.id);
  return {
    link: snapshot.link,
    deletedVersion: deletedLink?.version ?? snapshot.link.version + 1,
    createdTransactionWasActive: false,
  };
}

async function restoreFixedCashflowCompensation(
  store: SqlLedgerStore,
  compensation: DeletedFixedCashflowCompensation | undefined,
): Promise<void> {
  if (!compensation) return;
  const deletedLink = await store.fixedAssetCashflowLinks.get(compensation.link.id);
  if (!deletedLink?.isDeleted || deletedLink.version !== compensation.deletedVersion) {
    validation('物品资金关联删除后又发生了变化，不能直接撤销');
  }
  await store.fixedAssetCashflowLinks.put({
    ...compensation.link,
    version: deletedLink.version,
    isDeleted: false,
  });
}

async function deletedAttachmentCompensations(
  store: SqlLedgerStore,
  attachments: Attachment[],
): Promise<DeletedAttachmentCompensation[]> {
  const result: DeletedAttachmentCompensation[] = [];
  for (const attachment of attachments) {
    const deleted = await store.attachments.get(attachment.id);
    result.push({ attachment, deletedVersion: deleted?.version ?? attachment.version + 1 });
  }
  return result;
}

async function restoreDeletedAttachments(
  store: SqlLedgerStore,
  compensations: DeletedAttachmentCompensation[],
): Promise<void> {
  for (const compensation of compensations) {
    const current = await store.attachments.get(compensation.attachment.id);
    if (!current?.isDeleted || current.version !== compensation.deletedVersion) {
      validation(`附件 ${compensation.attachment.fileName} 删除后又发生了变化，不能直接撤销`);
    }
    await store.attachments.put({
      ...compensation.attachment,
      version: current.version,
      isDeleted: false,
    });
  }
}

export async function saveFixedAssetEvent(
  store: SqlLedgerStore,
  input: SaveFixedAssetEventInput,
): Promise<SavedFixedAssetEvent> {
  return store.runInAuditBatch('保存物品生命周期事件', async (store) => {
    const current = await store.fixedAssetEvents.get(input.event.id);
    if (current?.parentSaleEventId || input.event.parentSaleEventId) validation('随整机出售的配件记录需通过整机出售事件维护');
    if (current?.type === 'purchase' || input.event.type === 'purchase') {
      validation('购买事件只能在物品编辑页维护');
    }
    if (current && input.expectedVersion !== undefined && current.version !== input.expectedVersion) {
      validation('物品事件已在其他窗口被修改，请刷新后重试');
    }
    const fixedAsset = await store.fixedAssets.get(input.event.fixedAssetId);
    if (!fixedAsset || fixedAsset.isDeleted) validation('物品资产不存在');
    if (current?.type === 'operating_cost' && input.event.type !== 'operating_cost') validation('使用费用不能改为其他事件类型');
    if (input.event.type === 'operating_cost') {
      const currency = await store.assets.get(fixedAsset.baseCurrencyAssetId);
      input = { ...input, event: prepareFixedOperatingEvent(input.event,
        await store.fixedAssetEvents.list({ where: { fixedAssetId: fixedAsset.id }, includeDeleted: true }), currency?.decimals ?? 2) };
      const data = parseFixedOperatingCost(input.event.operatingCostJson)!;
      if ((data.mode === 'estimate' || !data.costKnown || !D(input.event.amountBase).gt(0))
        && input.cashflow?.mode && input.cashflow.mode !== 'record_only') validation('估算、未定价用量和计量起点不能关联资金流水');
    }
    if (['activate', 'store'].includes(input.event.type)) {
      if (!D(input.event.amountBase).isZero() || input.cashflow?.mode && input.cashflow.mode !== 'record_only') validation('启用和闲置只改变使用状态，不产生费用或资金流水');
      if (input.event.date < fixedAsset.purchaseDate) validation('状态变更日期不能早于购入日期', 'date');
      const history = (await store.fixedAssetEvents.list({ where: { fixedAssetId: fixedAsset.id } })).filter((row) => row.id !== input.event.id && !row.isDeleted);
      if (history.some((row) => ['sale', 'scrap', 'retire', 'gift'].includes(row.type) && row.date <= input.event.date)
        || !history.some((row) => ['sale', 'scrap', 'retire', 'gift'].includes(row.type)) && ['sold', 'scrapped', 'retired', 'gifted'].includes(fixedAsset.status)) validation('已处置物品不能直接启用或闲置，请先更正处置记录');
      // Preserve the initial idle state of old records when their first activation is undone.
      if (fixedAsset.status === 'stored' && !history.some((row) => ['activate', 'store'].includes(row.type)) && !current) {
        await store.fixedAssetEvents.put({ id: newId(), createdAt: fixedAsset.createdAt, updatedAt: '', version: 1, isDeleted: false,
          fixedAssetId: fixedAsset.id, type: 'store', date: fixedAsset.purchaseDate, amountBase: '0', note: '初始登记为闲置' });
      }
    }
    const locationToday = todayIn((await store.settings.list())[0]?.timezone);
    const previousPlacements = fixedAsset.role === 'component' ? await store.fixedAssetEvents.list({ where: { fixedAssetId: fixedAsset.id } }) : [];
    const previousPhysicalHost = componentHostAt(fixedAsset.id, previousPlacements, locationToday);
    const previousLocationId = previousPhysicalHost ? (await store.fixedAssets.get(previousPhysicalHost))?.storageLocationId : fixedAsset.storageLocationId;
    const amount = D(input.event.amountBase);
    if (amount.lt(0)) validation('金额不能小于 0', 'amountBase');
    if (input.event.type === 'part_sale' && !input.event.note?.trim()) validation('请填写卖出的配件名称', 'note');
    if (input.event.type === 'install' || input.event.type === 'detach') {
      if (fixedAsset.role !== 'component') validation('只有可追踪配件才能安装或拆下', 'type');
      if (!amount.isZero()) validation('安装或拆下不能产生新的支出', 'amountBase');
      if (input.cashflow?.mode && input.cashflow.mode !== 'record_only') validation('安装或拆下不产生资金流水', 'cashflowMode');
      if (input.event.date < fixedAsset.purchaseDate) validation('操作日期不能早于配件购入日期', 'date');
      const otherEvents = (await store.fixedAssetEvents.list({ where: { fixedAssetId: fixedAsset.id } }))
        .filter((row) => row.id !== input.event.id);
      const currentHost = componentHostAt(fixedAsset.id, otherEvents, input.event.date);
      if (input.event.type === 'install') {
        const host = input.event.hostAssetId ? await store.fixedAssets.get(input.event.hostAssetId) : null;
        if (!host || host.isDeleted || host.role === 'component' || ['sold', 'scrapped', 'retired', 'gifted'].includes(host.status)) {
          validation('请选择仍在持有的整件物品', 'hostAssetId');
        }
        if (host.id === fixedAsset.id || host.baseCurrencyAssetId !== fixedAsset.baseCurrencyAssetId) {
          validation('配件与目标物品需使用相同记账币种', 'hostAssetId');
        }
        if (currentHost === host.id) validation('配件已安装在目标物品上', 'hostAssetId');
      } else {
        if (input.event.hostAssetId) validation('拆下配件不能指定目标物品', 'hostAssetId');
        if (!currentHost) validation('该配件当前没有安装在物品上', 'type');
      }
      const terminal = (await store.fixedAssetEvents.list({ where: { fixedAssetId: fixedAsset.id } }))
        .filter((row) => !row.isDeleted && row.id !== input.event.id && ['sale', 'scrap', 'retire', 'gift'].includes(row.type))
        .sort((a, b) => a.date.localeCompare(b.date))[0];
      if (terminal && input.event.date >= terminal.date) validation('已出售或清退的配件不能再安装或拆下', 'date');
    } else if (input.event.hostAssetId) validation('只有安装事件可指定目标物品', 'hostAssetId');
    if (['sale', 'scrap', 'retire', 'gift'].includes(input.event.type) && fixedAsset.role === 'component') {
      const futurePlacement = (await store.fixedAssetEvents.list({ where: { fixedAssetId: fixedAsset.id } }))
        .some((row) => !row.isDeleted && row.id !== input.event.id
          && (row.type === 'install' || row.type === 'detach') && row.date > input.event.date);
      if (futurePlacement) validation('处置日期之后还有配件安装记录，请先调整安装历史', 'date');
    }
    if (['sale', 'scrap', 'retire', 'gift'].includes(input.event.type)
      && fixedAsset.role !== 'component' && !(input.event.type === 'sale' && input.includeComponents)) {
      const components = (await store.fixedAssets.list()).filter((row) => !row.isDeleted && row.role === 'component');
      const allEvents = (await store.fixedAssetEvents.list()).filter((row) => row.parentSaleEventId !== input.event.id);
      if (components.some((row) => componentHostAt(row.id, allEvents, input.event.date) === fixedAsset.id)) {
        validation('仍有配件安装在这件物品上，出售时请选择随整机出售，其他清退操作请先拆下配件', 'type');
      }
    }
    const direction = FIXED_EVENT_CASHFLOW_DIRECTION[input.event.type];
    const event = await store.fixedAssetEvents.put({
      ...input.event,
      version: current ? (input.expectedVersion ?? input.event.version) : input.event.version,
      cashflowMode: direction
        ? (input.cashflow?.mode && input.cashflow.mode !== 'record_only' ? 'linked_transaction' : 'record_only')
        : undefined,
    });
    if (event.type === 'install' || event.type === 'detach') {
      const latest = [...previousPlacements.filter((row) => row.id !== event.id), event]
        .filter((row) => !row.isDeleted && row.date <= locationToday && (row.type === 'install' || row.type === 'detach'))
        .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).at(-1);
      if (latest?.id === event.id) {
        const locationId = event.type === 'install' ? (await store.fixedAssets.get(event.hostAssetId!))?.storageLocationId : previousLocationId;
        if (fixedAsset.storageLocationId !== locationId || previousLocationId !== locationId) await store.fixedAssets.put(await prepareFixedAssetMetadata(store,
          { ...fixedAsset, storageLocationId: locationId }, { ...fixedAsset, storageLocationId: previousLocationId }));
      }
    }
    const previousIncluded = (await store.fixedAssetEvents.list({ where: { parentSaleEventId: event.id } }))
      .filter((row) => !row.isDeleted);
    if (event.type === 'sale' && fixedAsset.role !== 'component' && input.includeComponents) {
      const components = (await store.fixedAssets.list()).filter((row) => !row.isDeleted && row.role === 'component');
      const allEvents = (await store.fixedAssetEvents.list()).filter((row) => row.parentSaleEventId !== event.id);
      const includedIds = new Set<string>();
      for (const component of components.filter((row) => componentHostAt(row.id, allEvents, event.date) === fixedAsset.id)) {
        includedIds.add(component.id);
        const previous = previousIncluded.find((row) => row.fixedAssetId === component.id);
        await store.fixedAssetEvents.put({
          id: previous?.id ?? newId(), createdAt: previous?.createdAt ?? '', updatedAt: previous?.updatedAt ?? '',
          version: previous?.version ?? 1, isDeleted: false, fixedAssetId: component.id,
          parentSaleEventId: event.id, date: event.date, type: 'sale', amountBase: '0',
          cashflowMode: 'record_only', note: `随 ${fixedAsset.name} 出售`,
        });
        await reconcileFixedAssetStatus(store, component.id);
      }
      for (const previous of previousIncluded.filter((row) => !includedIds.has(row.fixedAssetId))) {
        await store.fixedAssetEvents.remove(previous.id, previous.version);
        await reconcileFixedAssetStatus(store, previous.fixedAssetId, true);
      }
    } else for (const previous of previousIncluded) {
      await store.fixedAssetEvents.remove(previous.id, previous.version);
      await reconcileFixedAssetStatus(store, previous.fixedAssetId, true);
    }
    let cashflow: { link?: FixedAssetCashflowLink; transaction?: Transaction } = {};
    if (direction) {
      cashflow = await saveFixedAssetCashflow(store, {
        fixedAsset,
        sourceType: 'event',
        sourceId: event.id,
        date: event.date,
        amountBase: event.amountBase,
        amountExpression: event.amountExpression,
        direction,
        description: `${event.type === 'operating_cost' ? parseFixedOperatingCost(event.operatingCostJson)!.name : event.type === 'sale' ? '售出物品' : event.type === 'part_sale' ? '售出未建档配件' : event.type === 'maintenance' ? '保养' : event.type === 'repair' ? '维修' : '升级改造'} ${fixedAsset.name}`,
      }, input.cashflow ?? { mode: 'record_only', sourceAmount: '0' });
    } else {
      await clearFixedAssetCashflow(
        store,
        await currentFixedAssetCashflowLink(store, 'event', event.id),
      );
    }
    await reconcileFixedAssetStatus(
      store,
      event.fixedAssetId,
      !!current && ['sale', 'scrap', 'retire', 'gift', 'activate', 'store'].includes(current.type),
    );
    return { event, cashflowLink: cashflow.link, transaction: cashflow.transaction };
  });
}

export async function deleteFixedAssetEvent(
  store: SqlLedgerStore,
  event: FixedAssetEvent,
): Promise<DeletedFixedAssetEventCompensation> {
  const current = await store.fixedAssetEvents.get(event.id);
  if (!current || current.isDeleted) validation('物品生命周期事件不存在');
  if (current.parentSaleEventId) validation('随整机出售的配件记录需通过整机出售事件维护');
  if (current.version !== event.version) validation('物品事件已在其他窗口被修改，请刷新后重试');
  const link = await currentFixedAssetCashflowLink(store, 'event', event.id);
  const cashflowSnapshot = await fixedCashflowDeleteSnapshot(store, link);
  const attachments = await store.attachments.list({ where: { entityType: 'fixed_asset_event', entityId: event.id } });
  const included = (await store.fixedAssetEvents.list({ where: { parentSaleEventId: event.id } })).filter((row) => !row.isDeleted);
  await store.runInAuditBatch('删除物品生命周期事件', async (store) => {
    if (event.type === 'purchase') validation('购买事件随物品维护，不能单独删除');
    if (event.type === 'operating_cost') assertFixedOperatingLatest(current, await store.fixedAssetEvents.list({ where: { fixedAssetId: current.fixedAssetId } }));
    await clearFixedAssetCashflow(
      store,
      await currentFixedAssetCashflowLink(store, 'event', event.id),
    );
    for (const attachment of attachments) await store.attachments.remove(attachment.id, attachment.version);
    for (const child of included) {
      await store.fixedAssetEvents.remove(child.id, child.version);
      await reconcileFixedAssetStatus(store, child.fixedAssetId, true);
    }
    await store.fixedAssetEvents.remove(event.id, event.version);
    await reconcileFixedAssetStatus(store, event.fixedAssetId, ['sale', 'scrap', 'retire', 'gift', 'activate', 'store'].includes(event.type));
  });
  const deleted = await store.fixedAssetEvents.get(event.id);
  return {
    event: current,
    deletedVersion: deleted?.version ?? event.version + 1,
    includedEvents: await Promise.all(included.map(async (child) => ({
      event: child, deletedVersion: (await store.fixedAssetEvents.get(child.id))?.version ?? child.version + 1,
    }))),
    cashflow: await fixedCashflowDeleteCompensation(store, cashflowSnapshot),
    attachments: await deletedAttachmentCompensations(store, attachments),
  };
}

export async function restoreDeletedFixedAssetEvent(
  store: SqlLedgerStore,
  compensation: DeletedFixedAssetEventCompensation,
): Promise<FixedAssetEvent> {
  return store.runInAuditBatch('撤销删除物品生命周期事件', async (transactionStore) => {
    const current = await transactionStore.fixedAssetEvents.get(compensation.event.id);
    if (!current?.isDeleted || current.version !== compensation.deletedVersion) {
      validation('物品事件删除后又发生了变化，不能直接撤销');
    }
    if (compensation.event.type === 'operating_cost') {
      const operatingEvents = await transactionStore.fixedAssetEvents.list({ where: { fixedAssetId: compensation.event.fixedAssetId } });
      assertFixedOperatingLatest(compensation.event, operatingEvents);
      prepareFixedOperatingEvent(compensation.event, operatingEvents,
        (await transactionStore.assets.get((await transactionStore.fixedAssets.get(compensation.event.fixedAssetId))!.baseCurrencyAssetId))?.decimals ?? 2);
    }
    const restored = await transactionStore.fixedAssetEvents.put({
      ...compensation.event,
      version: current.version,
      isDeleted: false,
    });
    for (const child of compensation.includedEvents ?? []) {
      const deletedChild = await transactionStore.fixedAssetEvents.get(child.event.id);
      if (!deletedChild?.isDeleted || deletedChild.version !== child.deletedVersion) validation('配件出售记录已改变，无法撤销整机出售');
      await transactionStore.fixedAssetEvents.put({ ...child.event, version: deletedChild.version, isDeleted: false });
      await reconcileFixedAssetStatus(transactionStore, child.event.fixedAssetId, true);
    }
    await restoreFixedCashflowCompensation(transactionStore, compensation.cashflow);
    await restoreDeletedAttachments(transactionStore, compensation.attachments);
    await reconcileFixedAssetStatus(transactionStore, restored.fixedAssetId, true);
    return restored;
  });
}

export interface SaveFixedAssetConsumableInput {
  consumable: FixedAssetConsumable;
  cashflow: FixedAssetCashflowDraft;
  expectedVersion?: number;
}

export interface SavedFixedAssetConsumable {
  consumable: FixedAssetConsumable;
  cashflowLink?: FixedAssetCashflowLink;
  transaction?: Transaction;
}

export async function saveFixedAssetConsumable(
  store: SqlLedgerStore,
  input: SaveFixedAssetConsumableInput,
): Promise<SavedFixedAssetConsumable> {
  return store.runInAuditBatch('保存物品耗材及资金来源', async (store) => {
    const current = await store.fixedAssetConsumables.get(input.consumable.id);
    if (current && input.expectedVersion !== undefined && current.version !== input.expectedVersion) {
      validation('耗材已在其他窗口被修改，请刷新后重试');
    }
    const fixedAsset = await store.fixedAssets.get(input.consumable.fixedAssetId);
    if (!fixedAsset || fixedAsset.isDeleted) validation('物品资产不存在');
    if (input.consumable.usageMetricId) {
      const metric = await store.fixedAssetUsageMetrics.get(input.consumable.usageMetricId);
      if (!metric || metric.isDeleted || metric.fixedAssetId !== fixedAsset.id) {
        validation('耗材寿命指标不属于当前物品', 'usageMetricId');
      }
    }
    const amount = D(input.consumable.amountBase);
    if (amount.lt(0)) validation('耗材成本不能小于 0', 'amountBase');
    const consumable = await store.fixedAssetConsumables.put({
      ...input.consumable,
      version: current ? (input.expectedVersion ?? input.consumable.version) : input.consumable.version,
      cashflowMode: input.cashflow.mode === 'record_only' ? 'record_only' : 'linked_transaction',
    });
    const cashflow = await saveFixedAssetCashflow(store, {
      fixedAsset,
      sourceType: 'consumable',
      sourceId: consumable.id,
      date: consumable.purchaseDate,
      amountBase: consumable.amountBase,
      amountExpression: consumable.amountExpression,
      direction: 'outflow',
      description: `购买耗材 ${consumable.name}`,
    }, input.cashflow);
    return { consumable, cashflowLink: cashflow.link, transaction: cashflow.transaction };
  });
}

export async function deleteFixedAssetConsumable(
  store: SqlLedgerStore,
  consumable: FixedAssetConsumable,
): Promise<DeletedFixedAssetConsumableCompensation> {
  const current = await store.fixedAssetConsumables.get(consumable.id);
  if (!current || current.isDeleted) validation('物品耗材不存在');
  if (current.version !== consumable.version) validation('耗材已在其他窗口被修改，请刷新后重试');
  const link = await currentFixedAssetCashflowLink(store, 'consumable', consumable.id);
  const cashflowSnapshot = await fixedCashflowDeleteSnapshot(store, link);
  const attachments = await store.attachments.list({ where: { entityType: 'fixed_asset_consumable', entityId: consumable.id } });
  await store.runInAuditBatch('删除物品耗材', async (store) => {
    await clearFixedAssetCashflow(
      store,
      await currentFixedAssetCashflowLink(store, 'consumable', consumable.id),
    );
    const attachments = await store.attachments.list({ where: { entityType: 'fixed_asset_consumable', entityId: consumable.id } });
    for (const attachment of attachments) await store.attachments.remove(attachment.id, attachment.version);
    await store.fixedAssetConsumables.remove(consumable.id, consumable.version);
  });
  const deleted = await store.fixedAssetConsumables.get(consumable.id);
  return {
    consumable: current,
    deletedVersion: deleted?.version ?? consumable.version + 1,
    cashflow: await fixedCashflowDeleteCompensation(store, cashflowSnapshot),
    attachments: await deletedAttachmentCompensations(store, attachments),
  };
}

export async function restoreDeletedFixedAssetConsumable(
  store: SqlLedgerStore,
  compensation: DeletedFixedAssetConsumableCompensation,
): Promise<FixedAssetConsumable> {
  return store.runInAuditBatch('撤销删除物品耗材', async (transactionStore) => {
    const current = await transactionStore.fixedAssetConsumables.get(compensation.consumable.id);
    if (!current?.isDeleted || current.version !== compensation.deletedVersion) {
      validation('物品耗材删除后又发生了变化，不能直接撤销');
    }
    const restored = await transactionStore.fixedAssetConsumables.put({
      ...compensation.consumable,
      version: current.version,
      isDeleted: false,
    });
    await restoreFixedCashflowCompensation(transactionStore, compensation.cashflow);
    await restoreDeletedAttachments(transactionStore, compensation.attachments);
    return restored;
  });
}

export async function deleteFixedAsset(store: SqlLedgerStore, asset: FixedAsset): Promise<void> {
  await archiveMasterData(store, 'fixed_asset', asset.id, asset.version, '用户归档');
}

/**
 * Restore a backup by upserting every entity (merge semantics — does not delete
 * rows that aren't in the backup). Import into a fresh/empty store for a clean
 * restore.
 */
