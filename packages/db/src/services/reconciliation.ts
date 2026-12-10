import {
  D,
  isValidDay,
  isSystemDefaultAccount,
  isLegacyExternalAccount,
  accountTransactionPostings,
  Decimal,
  isTransactionActive,
  newId,
  postingsFromTransaction,
  type ReconciliationItem,
  type ReconciliationSession,
  type Transaction,
} from '@zichan/core';
import { type SqlLedgerStore } from '../repository.js';
import { saveTransaction } from './transaction.js';

// ─────────────────────────── real bank reconciliation ───────────────────────────

export interface ReconciliationCandidate {
  transaction: Transaction;
  postingAmount: string;
  reconciled: boolean;
}

export interface ReconciliationPreview {
  previousSession?: ReconciliationSession;
  openingBalance: string;
  selectedTotal: string;
  clearedBalance: string;
  difference: string;
  candidates: ReconciliationCandidate[];
  conversionTotal: string;
  conversionEntries: { id: string; date: string; postingAmount: string }[];
  excluded?: { beforeOpening: number; afterStatement: number; alreadyReconciled: number };
}

export interface ReconciliationInput {
  id?: string;
  accountId: string;
  assetId: string;
  statementDate: string;
  statementBalance: string;
  selectedTransactionIds: string[];
  createAdjustment?: boolean;
  /** Reject a changed balance calculation instead of applying an unseen adjustment. */
  expectedDifference?: string;
  note?: string;
}

export function postingAmount(transaction: Transaction, accountId: string, assetId: string, accounts?: import('@zichan/core').Account[]): string {
  return (accounts ? accountTransactionPostings(transaction, accounts) : postingsFromTransaction(transaction))
    .filter((posting) => posting.accountId === accountId && posting.assetId === assetId)
    .reduce((total, posting) => total.plus(posting.amount), D(0))
    .toString();
}

export async function previewReconciliation(store: SqlLedgerStore, input: ReconciliationInput): Promise<ReconciliationPreview> {
  if (!input.accountId || !input.assetId) throw new Error('请选择对账账户和币种');
  if (!input.statementBalance.trim()) throw new Error('请填写账单期末余额，余额为零时请填写 0');
  let statementBalance: Decimal;
  try { statementBalance = D(input.statementBalance.trim()); }
  catch { throw new Error('请填写有效的账单期末余额'); }
  if (!statementBalance.isFinite()) throw new Error('请填写有效的账单期末余额');
  if (!isValidDay(input.statementDate)) throw new Error('账单截止日无效');
  const asset = await store.assets.get(input.assetId);
  if (!asset || asset.isDeleted) throw new Error('请选择有效的对账币种');
  if (statementBalance.decimalPlaces() > asset.decimals) throw new Error('账单余额超过币种精度');
  const account = await store.accounts.get(input.accountId);
  if (!account || isLegacyExternalAccount(account)) throw new Error('请选择资金账户进行对账');
  if (isSystemDefaultAccount(account)) throw new Error('系统预建账户不进行账单对账，请选择自行添加的资金账户');
  if (account.balanceStartDate && input.statementDate < account.balanceStartDate) throw new Error('账单日不能早于余额起点');
  const sessions = (await store.reconciliationSessions.list())
    .filter((row) => row.status === 'closed' && row.accountId === input.accountId && row.assetId === input.assetId)
    .sort((a, b) => b.statementDate.localeCompare(a.statementDate) || (b.closedAt ?? '').localeCompare(a.closedAt ?? ''));
  const previousSession = sessions.find((row) => row.statementDate < input.statementDate);
  if (sessions.some((row) => row.statementDate >= input.statementDate && row.id !== input.id)) {
    throw new Error(`账单截止日必须晚于该账户此币种最近一次对账（${sessions[0]!.statementDate}）；更正已核对的账单，请先撤销该期对账`);
  }
  const activeItems = await store.reconciliationItems.list();
  const closedIds = new Set(sessions.map((row) => row.id));
  const reconciledKeys = new Set(activeItems
    .filter((row) => closedIds.has(row.reconciliationId))
    .map((row) => `${row.transactionId}\0${row.accountId}\0${row.assetId}`));
  const transactions = (await store.transactions.list()).filter(isTransactionActive);
  const excluded = { beforeOpening: 0, afterStatement: 0, alreadyReconciled: 0 };
  for (const transaction of transactions) {
    if (D(postingAmount(transaction, input.accountId, input.assetId)).isZero()) continue;
    if (transaction.date > input.statementDate) excluded.afterStatement++;
    else if (D(postingAmount(transaction, input.accountId, input.assetId, [account])).isZero()) excluded.beforeOpening++;
    else if (reconciledKeys.has(`${transaction.id}\0${input.accountId}\0${input.assetId}`)) excluded.alreadyReconciled++;
  }
  const candidates = transactions
    .filter((row) => row.date <= input.statementDate)
    .map((transaction) => ({
      transaction,
      postingAmount: postingAmount(transaction, input.accountId, input.assetId, [account]),
      reconciled: reconciledKeys.has(`${transaction.id}\0${input.accountId}\0${input.assetId}`),
    }))
    .filter((row) => !D(row.postingAmount).isZero() && !row.reconciled)
    .sort((a, b) => a.transaction.date.localeCompare(b.transaction.date) || a.transaction.id.localeCompare(b.transaction.id));
  const conversionEntries = (await store.accountConversionPostings())
    .filter((posting) => posting.accountId === input.accountId && posting.assetId === input.assetId
      && posting.date <= input.statementDate
      && (!previousSession || posting.date > previousSession.statementDate))
    .map((posting, index) => ({
      id: `${posting.source.id}:${index}`,
      date: posting.date,
      postingAmount: posting.amount,
    }))
    .sort((left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id));
  const conversionTotal = conversionEntries.reduce((total, row) => total.plus(row.postingAmount), D(0));
  const selected = new Set(input.selectedTransactionIds);
  const selectedTotal = candidates
    .filter((row) => selected.has(row.transaction.id))
    .reduce((total, row) => total.plus(row.postingAmount), conversionTotal);
  const openingBalance = D(previousSession?.statementBalance ?? (account.openingAssetId === input.assetId ? account.openingBalance : undefined) ?? 0);
  const clearedBalance = openingBalance.plus(selectedTotal);
  const difference = statementBalance.minus(clearedBalance);
  return {
    previousSession,
    excluded,
    openingBalance: openingBalance.toString(),
    selectedTotal: selectedTotal.toString(),
    clearedBalance: clearedBalance.toString(),
    difference: difference.toString(),
    candidates,
    conversionTotal: conversionTotal.toString(),
    conversionEntries,
  };
}

export async function closeReconciliation(store: SqlLedgerStore, input: ReconciliationInput): Promise<ReconciliationSession> {
  const preview = await previewReconciliation(store, input);
  const selected = new Set(input.selectedTransactionIds);
  const rows = preview.candidates.filter((row) => selected.has(row.transaction.id));
  if (rows.length !== selected.size) throw new Error('部分流水已经被对账或不属于当前账单');
  const originalDifference = D(preview.difference);
  if (input.expectedDifference !== undefined && !originalDifference.eq(input.expectedDifference)) throw new Error('账户或流水已变化，差额与刚才确认的不一致，请重新核对后再完成');
  if (!originalDifference.isZero() && !input.createAdjustment) throw new Error(`对账差额为 ${originalDifference.toString()}，请继续核对或创建调整流水`);

  const sessionId = input.id ?? newId();
  const closedAt = new Date().toISOString();
  const adjustmentId = !originalDifference.isZero() ? `reconciliation-adjustment-${sessionId}` : undefined;
  const batchId = newId();
  await store.createAuditBatch({
    id: batchId,
    type: 'system',
    label: `完成账户对账 ${input.statementDate}`,
    entityCount: rows.length + (adjustmentId ? 2 : 1),
    summary: `${input.accountId} · ${input.assetId} · ${rows.length} 条流水`,
  });
  const session = await store.withAuditContext({ batchId, source: 'local' }, (scoped) => scoped.transaction(async (transactionStore) =>
    transactionStore.withPrevalidatedAggregates([`reconciliation:${sessionId}`], async (aggregateStore) => {
    const nextSession = await aggregateStore.reconciliationSessions.put({
      id: sessionId, createdAt: '', updatedAt: '', version: 1, isDeleted: false,
      accountId: input.accountId,
      assetId: input.assetId,
      statementDate: input.statementDate,
      statementBalance: D(input.statementBalance).toString(),
      openingBalance: preview.openingBalance,
      selectedTotal: D(preview.selectedTotal).plus(originalDifference).toString(),
      conversionTotal: preview.conversionTotal,
      clearedBalance: D(preview.clearedBalance).plus(originalDifference).toString(),
      difference: '0',
      status: 'closed',
      adjustmentTransactionId: adjustmentId,
      closedAt,
      note: input.note,
    });

    let adjustment: Transaction | undefined;
    if (adjustmentId) {
      adjustment = await saveTransaction(aggregateStore, {
        id: adjustmentId,
        createdAt: closedAt,
        updatedAt: closedAt,
        version: 1,
        isDeleted: false,
        date: input.statementDate,
        type: 'adjustment',
        category: 'reconciliation_adjustment',
        amount: originalDifference.abs().toString(),
        assetId: input.assetId,
        accountId: input.accountId,
        adjustmentDirection: originalDifference.isPositive() ? 'increase' : 'decrease',
        reconciliationSessionId: sessionId,
        status: 'cleared',
        description: '对账余额调整',
        balanceTiming: 'after', balanceTimingAccountId: input.accountId,
      });
    }

    const itemRows = adjustment
      ? [...rows, { transaction: adjustment, postingAmount: originalDifference.toString(), reconciled: false }]
      : rows;
    for (const row of itemRows) {
      const item: ReconciliationItem = {
        id: `reconciliation-item-${sessionId}-${row.transaction.id}`,
        createdAt: closedAt,
        updatedAt: '',
        version: 1,
        isDeleted: false,
        reconciliationId: sessionId,
        transactionId: row.transaction.id,
        accountId: input.accountId,
        assetId: input.assetId,
        postingAmount: row.postingAmount,
        previousStatus: row.transaction.status ?? 'cleared',
        selectedAt: closedAt,
      };
      await aggregateStore.reconciliationItems.put(item);
      if (row.transaction.status === 'pending') await aggregateStore.transactions.put({ ...row.transaction, status: 'cleared' });
    }
    const savedItems = await aggregateStore.reconciliationItems.list({ where: { reconciliationId: sessionId } });
    await aggregateStore.assertReconciliationAggregate(nextSession, savedItems);
    return nextSession;
  })));
  await store.finishAuditBatch(batchId);
  return session;
}

export async function undoLatestReconciliation(store: SqlLedgerStore, reconciliationId: string): Promise<void> {
  const session = await store.reconciliationSessions.get(reconciliationId);
  if (!session || session.isDeleted || session.status !== 'closed') throw new Error('对账记录不存在');
  const later = (await store.reconciliationSessions.list()).find((row) =>
    row.accountId === session.accountId
    && row.assetId === session.assetId
    && row.status === 'closed'
    && (row.statementDate > session.statementDate || (row.statementDate === session.statementDate && row.id !== session.id)),
  );
  if (later) throw new Error('只能从最新一期开始撤销对账');
  const items = await store.reconciliationItems.list({ where: { reconciliationId } });
  const batchId = newId();
  await store.createAuditBatch({ id: batchId, type: 'system', label: `撤销账户对账 ${session.statementDate}`, entityCount: items.length + 1 });
  await store.withAuditContext({ batchId, source: 'local' }, (scoped) => scoped.transaction(async (transactionStore) =>
    transactionStore.withPrevalidatedAggregates([`reconciliation:${session.id}`], async (aggregateStore) => {
    for (const item of items) await aggregateStore.reconciliationItems.remove(item.id, item.version);
    for (const item of items) {
      const transaction = await aggregateStore.transactions.get(item.transactionId);
      if (!transaction || transaction.isDeleted) continue;
      if (transaction.id === session.adjustmentTransactionId) {
        await aggregateStore.transactions.put({
          ...transaction,
          recordState: 'voided',
          voidedAt: new Date().toISOString(),
          voidReason: '撤销对账调整',
        });
      } else if (transaction.status !== item.previousStatus) {
        await aggregateStore.transactions.put({ ...transaction, status: item.previousStatus });
      }
    }
    await aggregateStore.reconciliationSessions.remove(session.id, session.version);
  })));
  await store.finishAuditBatch(batchId);
}

