import {
  D,
  isTransactionActive,
  newId,
  type Transaction,
  type TransactionType,
  type GameCashflowDirection,
  type GameCashflowLink,
  type GameCashflowMode,
  type GameCashflowRole,
  type GameRecord,
  type GameRecordType,
} from '@zichan/core';
import { type SqlLedgerStore } from '../repository.js';
import { amountPrecision, requireAccount, requireAsset, validation } from './shared.js';
import { requireLeafCategory, restoreTransaction, saveTransaction, voidTransaction } from './transaction.js';

// ─────────────────────────── game cash-flow normalization ───────────────────────────

const GAME_INCOME_RECORD_TYPES = new Set<GameRecordType>([
  'sell_currency', 'sell_equipment', 'sell_material', 'sell_account', 'boosting_income', 'withdraw', 'other_income',
]);
const GAME_EXPENSE_RECORD_TYPES = new Set<GameRecordType>([
  'buy_currency', 'buy_equipment', 'buy_material', 'topup', 'season_pass', 'fee', 'account_cost', 'boosting_cost', 'other_expense',
]);

export interface GameCashflowTransactionDraft {
  categoryId: string;
  accountId?: string;
  payeeId?: string;
  merchant?: string;
  description?: string;
  note?: string;
}

export interface GameCashflowDraft {
  mode: GameCashflowMode;
  linkedTransactionId?: string;
  createTransaction?: GameCashflowTransactionDraft;
}

export interface SaveGameRecordInput {
  record: GameRecord;
  settlement: GameCashflowDraft;
  fee: GameCashflowDraft;
  expectedVersion?: number;
}

export interface SavedGameRecord {
  record: GameRecord;
  settlementLink?: GameCashflowLink;
  feeLink?: GameCashflowLink;
  settlementTransaction?: Transaction;
  feeTransaction?: Transaction;
}

export interface DeletedGameRecordCompensation {
  record: GameRecord;
  deletedVersion: number;
  links: {
    link: GameCashflowLink;
    deletedVersion: number;
    createdTransactionVersion?: number;
  }[];
}

function gameCashflowDirection(record: GameRecord, role: GameCashflowRole): GameCashflowDirection | undefined {
  if (role === 'fee') return 'outflow';
  if (GAME_INCOME_RECORD_TYPES.has(record.recordType)) return 'inflow';
  if (GAME_EXPENSE_RECORD_TYPES.has(record.recordType)) return 'outflow';
  return undefined;
}

function gameCashflowSource(record: GameRecord, role: GameCashflowRole): { assetId?: string; amount?: string } {
  return role === 'settlement'
    ? { assetId: record.settlementAssetId, amount: record.settlementAmount }
    : { assetId: record.feeAssetId, amount: record.feeAmount };
}

async function currentGameCashflowLink(
  store: SqlLedgerStore,
  gameRecordId: string,
  role: GameCashflowRole,
): Promise<GameCashflowLink | undefined> {
  return (await store.gameCashflowLinks.list({
    where: { gameRecordId, role },
    includeDeleted: true,
  })).sort((left, right) => right.version - left.version)[0];
}

async function clearGameCashflow(
  store: SqlLedgerStore,
  current: GameCashflowLink | undefined,
  reason: string,
): Promise<void> {
  if (!current || current.isDeleted) return;
  if (current.ownership === 'created') {
    const transaction = await store.transactions.get(current.transactionId);
    if (transaction && !transaction.isDeleted && isTransactionActive(transaction)) {
      await voidTransaction(store, transaction.id, reason);
    }
  }
  await store.gameCashflowLinks.remove(current.id, current.version);
}

async function validateGameRecordReferences(store: SqlLedgerStore, record: GameRecord): Promise<void> {
  const game = await store.games.get(record.gameId);
  if (!game || game.isDeleted || game.isActive === false || game.mergedIntoId) validation('游戏不存在或已归档', 'gameId');
  if (record.seasonId) {
    const season = await store.gameSeasons.get(record.seasonId);
    if (!season || season.isDeleted || season.gameId !== record.gameId || season.mergedIntoId) {
      validation('赛季不存在、已归档或不属于所选游戏', 'seasonId');
    }
  }
  if (record.gameAccountId) {
    const account = await store.gameAccounts.get(record.gameAccountId);
    if (!account || account.isDeleted || account.gameId !== record.gameId || account.mergedIntoId) {
      validation('游戏账号不存在、已归档或不属于所选游戏', 'gameAccountId');
    }
  }
  // 独立手续费记录的费用必须写在结算字段；再填手续费字段会同时创建两条支出
  // 流水并让报表重复计费（core/game.ts seasonSummary 同样依赖这一不变量）。
  if (record.recordType === 'fee' && record.feeAssetId) {
    validation('独立手续费记录的费用应填写在结算金额字段，不能同时填写手续费字段', 'feeAmount');
  }
  for (const role of ['settlement', 'fee'] as const) {
    const source = gameCashflowSource(record, role);
    // Point at whichever half is missing so the form can jump to it: an error the
    // user cannot locate reads as an unexplainable refusal.
    if (!!source.assetId !== !!source.amount) {
      validation(
        `${role === 'settlement' ? '结算' : '手续费'}币种和金额必须同时填写`,
        source.assetId ? `${role}Amount` : `${role}AssetId`,
      );
    }
    if (!source.assetId || !source.amount) continue;
    const asset = await requireAsset(store, source.assetId, role === 'settlement' ? 'settlementAssetId' : 'feeAssetId');
    if (!D(source.amount).gt(0)) validation(`${role === 'settlement' ? '结算' : '手续费'}金额必须大于 0`, `${role}Amount`);
    if (amountPrecision(source.amount) > asset.decimals) validation(`${asset.code} 最多支持 ${asset.decimals} 位小数`, `${role}Amount`);
  }
}

async function saveGameCashflow(
  store: SqlLedgerStore,
  record: GameRecord,
  role: GameCashflowRole,
  draft: GameCashflowDraft,
): Promise<{ link?: GameCashflowLink; transaction?: Transaction }> {
  const current = await currentGameCashflowLink(store, record.id, role);
  const source = gameCashflowSource(record, role);
  const direction = gameCashflowDirection(record, role);
  if (!source.assetId || !source.amount || !direction) {
    await clearGameCashflow(store, current, '游戏记录不再产生该资金流水');
    return {};
  }
  if (draft.mode === 'record_only') {
    await clearGameCashflow(store, current, '游戏资金模式改为仅登记');
    return {};
  }

  const expectedType: TransactionType = direction === 'inflow' ? 'income' : 'expense';
  let transaction: Transaction;
  let ownership: GameCashflowLink['ownership'];
  if (draft.mode === 'linked_transaction') {
    if (!draft.linkedTransactionId) validation('请选择已有流水', `${role}TransactionId`);
    const linked = await store.transactions.get(draft.linkedTransactionId);
    if (!linked || linked.isDeleted || !isTransactionActive(linked)) validation('关联流水不存在或已作废');
    if (linked.type !== expectedType) validation(`该资金项必须关联${expectedType === 'income' ? '收入' : '支出'}流水`);
    if (linked.assetId !== source.assetId || !D(linked.amount).eq(source.amount)) {
      validation('关联流水的币种和金额必须与游戏资金项完全一致');
    }
    const duplicate = (await store.gameCashflowLinks.list({ where: { transactionId: linked.id } }))
      .find((row) => row.id !== current?.id);
    if (duplicate) validation('该流水已关联其他游戏资金项，不能重复计入');
    if (current?.ownership === 'created' || (current && current.transactionId !== linked.id)) {
      await clearGameCashflow(store, current, '游戏资金来源已更换');
    }
    transaction = linked;
    ownership = 'linked';
  } else {
    const create = draft.createTransaction;
    if (!create) validation('请填写要创建的流水信息');
    await requireLeafCategory(store, create.categoryId, expectedType, `${role}CategoryId`);
    const setting = (await store.settings.list({ limit: 1 }))[0];
    const accountRequired = (setting?.ledgerMode ?? 'spending') !== 'spending';
    const account = accountRequired
      ? await requireAccount(store, create.accountId, `${role}AccountId`, true)
      : undefined;
    if (create.payeeId) {
      const payee = await store.payees.get(create.payeeId);
      if (!payee || payee.isDeleted || !payee.isActive || payee.mergedIntoId) validation('商户不存在或已归档');
    }
    if (current && current.ownership !== 'created') await clearGameCashflow(store, current, '游戏资金来源改为新建流水');
    const transactionId = current?.ownership === 'created'
      ? current.transactionId
      : `game-${role}-transaction-${record.id}`;
    const existing = await store.transactions.get(transactionId);
    transaction = await saveTransaction(store, {
      id: transactionId,
      createdAt: existing?.createdAt ?? '',
      updatedAt: existing?.updatedAt ?? '',
      version: existing?.version ?? 1,
      isDeleted: false,
      date: record.date,
      type: expectedType,
      category: create.categoryId,
      amount: D(source.amount).abs().toString(),
      assetId: source.assetId,
      accountId: account?.id,
      status: 'cleared',
      payeeId: create.payeeId,
      merchant: create.merchant,
      description: create.description ?? `${role === 'fee' ? '游戏手续费' : direction === 'inflow' ? '游戏结算收入' : '游戏结算支出'}`,
      recordState: 'active',
      voidedAt: undefined,
      voidReason: undefined,
      note: create.note,
    });
    ownership = 'created';
  }

  const baseLink = await currentGameCashflowLink(store, record.id, role);
  const link = await store.gameCashflowLinks.put({
    id: baseLink?.id ?? newId(),
    createdAt: baseLink?.createdAt ?? '',
    updatedAt: baseLink?.updatedAt ?? '',
    version: baseLink?.version ?? 1,
    isDeleted: false,
    gameRecordId: record.id,
    role,
    transactionId: transaction.id,
    direction,
    ownership,
    sourceAmount: D(source.amount).abs().toString(),
    sourceAssetId: source.assetId,
    accountId: transaction.accountId,
    note: ownership === 'created' ? '由游戏模块创建' : '关联已有流水',
  });
  return { link, transaction };
}

export async function saveGameRecordAggregate(
  store: SqlLedgerStore,
  input: SaveGameRecordInput,
): Promise<SavedGameRecord> {
  return store.runInAuditBatch('保存游戏记录及资金流水', async (transactionStore) => {
    const current = await transactionStore.gameRecords.get(input.record.id);
    if (current && input.expectedVersion !== undefined && current.version !== input.expectedVersion) {
      validation('游戏记录已在其他窗口被修改，请刷新后重试');
    }
    await validateGameRecordReferences(transactionStore, input.record);
    const record = await transactionStore.gameRecords.put({
      ...input.record,
      version: current ? (input.expectedVersion ?? input.record.version) : input.record.version,
    });
    const settlement = await saveGameCashflow(transactionStore, record, 'settlement', input.settlement);
    const fee = await saveGameCashflow(transactionStore, record, 'fee', input.fee);
    if (settlement.transaction?.id && settlement.transaction.id === fee.transaction?.id) {
      validation('结算和手续费不能共用同一条流水');
    }
    return {
      record,
      settlementLink: settlement.link,
      feeLink: fee.link,
      settlementTransaction: settlement.transaction,
      feeTransaction: fee.transaction,
    };
  });
}

export async function deleteGameRecord(
  store: SqlLedgerStore,
  recordId: string,
  expectedVersion: number,
): Promise<DeletedGameRecordCompensation> {
  const record = await store.gameRecords.get(recordId);
  if (!record || record.isDeleted) validation('游戏记录不存在');
  if (record.version !== expectedVersion) validation('游戏记录已在其他窗口被修改，请刷新后重试');
  const links = await store.gameCashflowLinks.list({ where: { gameRecordId: recordId } });
  await store.runInAuditBatch('删除游戏记录并补偿资金流水', async (transactionStore) => {
    for (const link of links) await clearGameCashflow(transactionStore, link, '游戏记录已删除');
    await transactionStore.gameRecords.remove(record.id, record.version);
  });
  const deleted = await store.gameRecords.get(record.id);
  const compensationLinks: DeletedGameRecordCompensation['links'] = [];
  for (const link of links) {
    const deletedLink = await store.gameCashflowLinks.get(link.id);
    const transaction = link.ownership === 'created' ? await store.transactions.get(link.transactionId) : undefined;
    compensationLinks.push({
      link,
      deletedVersion: deletedLink?.version ?? link.version + 1,
      createdTransactionVersion: transaction?.version,
    });
  }
  return {
    record,
    deletedVersion: deleted?.version ?? record.version + 1,
    links: compensationLinks,
  };
}

export async function restoreDeletedGameRecord(
  store: SqlLedgerStore,
  compensation: DeletedGameRecordCompensation,
): Promise<GameRecord> {
  return store.runInAuditBatch('撤销删除游戏记录', async (transactionStore) => {
    const deleted = await transactionStore.gameRecords.get(compensation.record.id);
    if (!deleted?.isDeleted || deleted.version !== compensation.deletedVersion) {
      validation('游戏记录删除后又发生了变化，不能直接撤销');
    }
    const restored = await transactionStore.gameRecords.put({
      ...compensation.record,
      version: deleted.version,
      isDeleted: false,
    });
    for (const item of compensation.links) {
      const deletedLink = await transactionStore.gameCashflowLinks.get(item.link.id);
      if (!deletedLink?.isDeleted || deletedLink.version !== item.deletedVersion) {
        validation('游戏资金关联删除后又发生了变化，不能直接撤销');
      }
      if (item.link.ownership === 'created') {
        const transaction = await transactionStore.transactions.get(item.link.transactionId);
        if (!transaction || transaction.version !== item.createdTransactionVersion || transaction.recordState !== 'voided') {
          validation('游戏模块创建的流水后来发生了变化，不能直接撤销');
        }
        await restoreTransaction(transactionStore, transaction.id);
      }
      await transactionStore.gameCashflowLinks.put({
        ...item.link,
        version: deletedLink.version,
        isDeleted: false,
      });
    }
    return restored;
  });
}

