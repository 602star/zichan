import {
  newId,
  listScheduleOccurrences,
  nextUnhandledScheduleOccurrence,
  scheduleExecutionId,
  scheduleOccurrenceDate,
  scheduleOccurrenceIsDue,
  scheduledTransactionId,
  zonedCalendarNow,
  type ScheduledExecution,
  type ScheduledTransaction,
  type Transaction,
  type ScheduleOccurrence,
} from '@zichan/core';
import { isScheduledExecutionClaim, type SqlLedgerStore } from '../repository.js';
import { saveTransaction } from './transaction.js';

const SCHEDULE_SCAN_CHUNK = 1_000;
const MAX_SCHEDULE_OCCURRENCES = 100_000;
const MAX_SCHEDULE_ACTIONS_PER_RUN = 100;
const SCHEDULE_CLAIM_LEASE_MS = 2 * 60_000;
const SCHEDULE_CLAIM_WAIT_MS = 5_000;

class ScheduledExecutionUnavailableError extends Error {
  readonly code = 'SCHEDULED_EXECUTION_UNAVAILABLE';

  constructor(message: string) {
    super(message);
    this.name = 'ScheduledExecutionUnavailableError';
  }
}

async function waitForScheduledClaim(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 25));
}

// ─────────────────────────── scheduled transaction execution ───────────────────────────

function deterministicCreatedAt(schedule: ScheduledTransaction, date: string): string {
  return `${date}T${(schedule.time ?? '00:00').slice(0, 5)}:00.000Z`;
}

async function saveScheduleExecution(
  store: SqlLedgerStore,
  schedule: ScheduledTransaction,
  index: number,
  status: ScheduledExecution['status'],
  error?: unknown,
): Promise<ScheduledExecution> {
  const date = scheduleOccurrenceDate(schedule, index);
  const createdAt = deterministicCreatedAt(schedule, date);
  const id = scheduleExecutionId(schedule.id, index);
  const current = await store.scheduledExecutions.get(id);
  const attemptedAt = new Date().toISOString();
  const settledAt = status === 'failed' ? attemptedAt : createdAt;
  const retryCount = status === 'failed'
    ? (current?.retryCount ?? 0) + 1
    : current?.retryCount ?? 0;
  const retryDelayMs = Math.min(24 * 60 * 60_000, 5 * 60_000 * (2 ** Math.max(0, retryCount - 1)));
  return store.scheduledExecutions.put({
    id,
    createdAt: current?.createdAt ?? createdAt,
    updatedAt: current?.updatedAt ?? '',
    version: current?.version ?? 1,
    isDeleted: false,
    scheduleId: schedule.id, occurrenceIndex: index, occurrenceDate: date, status,
    transactionId: status === 'created' ? scheduledTransactionId(schedule.id, index) : undefined,
    attemptedAt: settledAt,
    completedAt: status === 'failed' ? undefined : settledAt,
    retryCount,
    lastError: status === 'failed' ? (error instanceof Error ? error.message : String(error ?? '未知错误')) : undefined,
    nextRetryAt: status === 'failed' ? new Date(Date.parse(attemptedAt) + retryDelayMs).toISOString() : undefined,
  });
}

async function completedScheduledTransaction(
  store: SqlLedgerStore,
  execution: ScheduledExecution | null | undefined,
): Promise<Transaction | null> {
  if (!execution || execution.isDeleted || execution.status !== 'created' || !execution.transactionId) return null;
  const transaction = await store.transactions.get(execution.transactionId);
  return transaction && !transaction.isDeleted ? transaction : null;
}

async function waitForCompletedScheduledTransaction(
  store: SqlLedgerStore,
  executionId: string,
): Promise<Transaction | null> {
  const deadline = Date.now() + SCHEDULE_CLAIM_WAIT_MS;
  while (Date.now() < deadline) {
    const execution = await store.scheduledExecutions.get(executionId);
    const completed = await completedScheduledTransaction(store, execution);
    if (completed) return completed;
    if (execution?.status === 'skipped') throw new Error('该期已按补记策略跳过');
    if (execution && !isScheduledExecutionClaim(execution)) return null;
    await waitForScheduledClaim();
  }
  return null;
}

export async function materializeScheduledTransaction(
  store: SqlLedgerStore,
  scheduleId: string,
  occurrenceIndex?: number,
  options: { forceRetry?: boolean } = {},
): Promise<Transaction> {
  const schedule = await store.scheduledTransactions.get(scheduleId);
  if (!schedule || schedule.isDeleted) throw new Error('定期交易不存在');
  if (schedule.status !== 'active') throw new Error('定期交易已暂停');
  const executions = await store.scheduledExecutions.list({ where: { scheduleId } });
  const occurrence = occurrenceIndex === undefined
    ? nextUnhandledScheduleOccurrence(schedule, executions)
    : { index: occurrenceIndex, date: scheduleOccurrenceDate(schedule, occurrenceIndex) };
  if (!occurrence || (schedule.endDate && occurrence.date > schedule.endDate)) throw new Error('定期交易已结束');
  const executionId = scheduleExecutionId(schedule.id, occurrence.index);
  const existingExecution = await store.scheduledExecutions.get(executionId);
  if (existingExecution && !existingExecution.isDeleted) {
    if (existingExecution.status === 'skipped') throw new Error('该期已按补记策略跳过');
    if (existingExecution.status === 'created' && !existingExecution.transactionId) throw new Error('定期执行记录缺少流水引用');
    const completed = await completedScheduledTransaction(store, existingExecution);
    if (completed) return completed;
  }
  const createdAt = deterministicCreatedAt(schedule, occurrence.date);
  const attemptedAt = new Date().toISOString();
  const claim = await store.claimScheduledExecution({
    id: executionId,
    scheduleId: schedule.id,
    occurrenceIndex: occurrence.index,
    occurrenceDate: occurrence.date,
    transactionId: scheduledTransactionId(schedule.id, occurrence.index),
    createdAt,
    attemptedAt,
    leaseUntil: new Date(Date.parse(attemptedAt) + SCHEDULE_CLAIM_LEASE_MS).toISOString(),
    forceRetry: options.forceRetry,
  });
  if (claim.state === 'created') {
    const completed = await completedScheduledTransaction(store, claim.execution);
    if (completed) return completed;
    throw new Error('定期执行记录引用的流水不存在');
  }
  if (claim.state === 'skipped') throw new Error('该期已按补记策略跳过');
  if (claim.state === 'busy') {
    const completed = await waitForCompletedScheduledTransaction(store, executionId);
    if (completed) return completed;
    throw new ScheduledExecutionUnavailableError('该期正在其他窗口生成，请稍后重试');
  }
  if (claim.state === 'retry_wait') {
    throw new ScheduledExecutionUnavailableError(
      claim.execution.nextRetryAt
        ? `该期失败后正在退避，下次重试时间：${claim.execution.nextRetryAt}`
        : '该期失败后正在等待重试',
    );
  }
  if (claim.state !== 'claimed') throw new ScheduledExecutionUnavailableError('未能取得定期交易生成租约');
  const claimToken = claim.token;

  const transaction: Transaction = {
    id: scheduledTransactionId(schedule.id, occurrence.index),
    createdAt,
    updatedAt: '',
    version: 1,
    isDeleted: false,
    date: occurrence.date,
    time: schedule.time,
    timezone: schedule.timezone,
    type: schedule.type,
    category: schedule.category,
    amount: schedule.amount,
    assetId: schedule.assetId,
    accountId: schedule.accountId,
    transferAssetId: schedule.transferAssetId,
    transferAccountId: schedule.transferAccountId,
    transferAmount: schedule.transferAmount,
    status: 'pending',
    payeeId: schedule.payeeId,
    merchant: schedule.merchant,
    description: schedule.description ?? schedule.name,
    scheduledExecutionId: executionId,
    note: schedule.note,
  };
  const batchId = newId();
  try {
    const saved = await store.withAuditContext({ batchId, source: 'system' }, (scoped) => scoped.transaction(async (transactionStore) => {
      const owned = await transactionStore.getScheduledExecutionClaim(executionId, claimToken);
      if (!owned) throw new ScheduledExecutionUnavailableError('定期交易生成租约已被其他窗口接管');
      await transactionStore.createAuditBatch({
        id: batchId,
        type: 'system',
        label: `生成定期交易 ${schedule.name}`,
        entityCount: 2,
      });
      const existing = await transactionStore.transactions.get(transaction.id);
      if (existing?.isDeleted) throw new Error('定期交易对应的流水已删除，无法自动重建');
      if (existing && existing.scheduledExecutionId !== executionId) {
        throw new Error('定期交易确定性流水编号已被其他记录占用');
      }
      const row = existing ?? await saveTransaction(transactionStore, transaction);
      await saveScheduleExecution(transactionStore, schedule, occurrence.index, 'created');
      return row;
    }));
    const entityCount = (await store.operationLog({ batchId })).length;
    await store.finishAuditBatch(batchId, { entityCount, appliedCount: entityCount, outcome: 'applied' });
    return saved;
  } catch (error) {
    const completed = await completedScheduledTransaction(
      store,
      await store.scheduledExecutions.get(executionId),
    );
    if (completed) return completed;

    const failureBatchId = newId();
    const recorded = await store.withAuditContext(
      { batchId: failureBatchId, source: 'system' },
      (scoped) => scoped.transaction(async (transactionStore) => {
        const owned = await transactionStore.getScheduledExecutionClaim(executionId, claimToken);
        if (!owned) return false;
        await transactionStore.createAuditBatch({
          id: failureBatchId,
          type: 'system',
          label: `记录定期交易失败 ${schedule.name}`,
          entityCount: 1,
          summary: error instanceof Error ? error.message : String(error),
        });
        await saveScheduleExecution(transactionStore, schedule, occurrence.index, 'failed', error);
        return true;
      }),
    );
    if (recorded) {
      await store.finishAuditBatch(failureBatchId, {
        entityCount: 1,
        appliedCount: 1,
        outcome: 'invalid',
        summary: error instanceof Error ? error.message : String(error),
      });
    } else {
      const resolved = await completedScheduledTransaction(
        store,
        await store.scheduledExecutions.get(executionId),
      );
      if (resolved) return resolved;
    }
    throw error;
  }
}

export interface ScheduledRunResult {
  created: number;
  skipped: number;
  failed: number;
  backlog: number;
  errors: { scheduleId: string; message: string }[];
}

async function markScheduledOccurrencesSkipped(
  store: SqlLedgerStore,
  schedule: ScheduledTransaction,
  occurrences: ScheduleOccurrence[],
  manual = false,
): Promise<number> {
  const owned: { occurrence: ScheduleOccurrence; executionId: string; token: string }[] = [];
  for (const occurrence of occurrences) {
    const attemptedAt = new Date().toISOString();
    const executionId = scheduleExecutionId(schedule.id, occurrence.index);
    const claim = await store.claimScheduledExecution({
      id: executionId,
      scheduleId: schedule.id,
      occurrenceIndex: occurrence.index,
      occurrenceDate: occurrence.date,
      transactionId: scheduledTransactionId(schedule.id, occurrence.index),
      createdAt: deterministicCreatedAt(schedule, occurrence.date),
      attemptedAt,
      leaseUntil: new Date(Date.parse(attemptedAt) + SCHEDULE_CLAIM_LEASE_MS).toISOString(),
      forceRetry: manual,
    });
    if (claim.state === 'claimed') owned.push({ occurrence, executionId, token: claim.token });
  }
  if (!owned.length) return 0;

  const batchId = newId();
  const saved = await store.withAuditContext(
    { batchId, source: manual ? 'local' : 'system' },
    (scoped) => scoped.transaction(async (transactionStore) => {
      const stillOwned: typeof owned = [];
      for (const row of owned) {
        if (await transactionStore.getScheduledExecutionClaim(row.executionId, row.token)) stillOwned.push(row);
      }
      if (!stillOwned.length) return 0;
      await transactionStore.createAuditBatch({
        id: batchId,
        type: manual ? 'bulk_update' : 'system',
        label: manual ? `标记账单已处理 ${schedule.name}` : `跳过定期交易 ${schedule.name}`,
        entityCount: stillOwned.length,
        summary: manual ? '用户确认本期已处理，仅标记，不生成流水或改变账户余额' : `按“只生成最近一期”策略跳过 ${stillOwned.length} 期`,
      });
      for (const row of stillOwned) {
        await saveScheduleExecution(transactionStore, schedule, row.occurrence.index, 'skipped');
      }
      return stillOwned.length;
    }),
  );
  if (saved > 0) {
    await store.finishAuditBatch(batchId, {
      entityCount: saved,
      appliedCount: saved,
      outcome: 'applied',
    });
  }
  return saved;
}

/** Acknowledge one explicit occurrence without creating any ledger posting.
 * Uses the scheduler's claim protocol so a second window cannot book it too.
 */
export async function acknowledgeScheduledTransaction(
  store: SqlLedgerStore,
  scheduleId: string,
  occurrenceIndex: number,
): Promise<ScheduledExecution> {
  const schedule = await store.scheduledTransactions.get(scheduleId);
  if (!schedule || schedule.isDeleted) throw new Error('账单计划不存在');
  if (schedule.status !== 'active') throw new Error('账单计划已暂停');
  if (!Number.isSafeInteger(occurrenceIndex) || occurrenceIndex < 0) throw new Error('账单期次无效');
  const date = scheduleOccurrenceDate(schedule, occurrenceIndex);
  if (schedule.endDate && date > schedule.endDate) throw new Error('账单计划已结束');
  const executionId = scheduleExecutionId(scheduleId, occurrenceIndex);
  const existing = await store.scheduledExecutions.get(executionId);
  if (existing && !existing.isDeleted && existing.status === 'skipped') return existing;
  if (existing && !existing.isDeleted && existing.status === 'created') throw new Error('本期已生成流水，请从流水处理，不能重复标记');
  await markScheduledOccurrencesSkipped(store, schedule, [{ index: occurrenceIndex, date }], true);
  const result = await store.scheduledExecutions.get(executionId);
  if (!result || result.isDeleted || result.status !== 'skipped') throw new Error('本期正在其他窗口处理，请稍后刷新');
  return result;
}

export async function runDueScheduledTransactions(store: SqlLedgerStore, now = new Date()): Promise<ScheduledRunResult> {
  const result: ScheduledRunResult = { created: 0, skipped: 0, failed: 0, backlog: 0, errors: [] };
  const schedules = (await store.scheduledTransactions.list()).filter((row) => row.status === 'active' && row.autoCreate);
  for (const schedule of schedules) {
    try {
      const local = zonedCalendarNow(now, schedule.timezone);
      const executions = await store.scheduledExecutions.list({ where: { scheduleId: schedule.id } });
      const handled = new Set(executions
        .filter((row) => !row.isDeleted && (row.status === 'created' || row.status === 'skipped'))
        .map((row) => row.occurrenceIndex));
      const failedByIndex = new Map(executions
        .filter((row) => !row.isDeleted && row.status === 'failed')
        .map((row) => [row.occurrenceIndex, row]));
      // 分块扫描:listScheduleOccurrences 单次最多 1000 期,超过(日频约 2.7 年)会被静默截断。
      // 从 0 起分块扫到 throughDate,跳过已处理期次,保证空洞(如失败待重试期次)不会被跳过。
      const due: ScheduleOccurrence[] = [];
      let fromIndex = 0;
      for (let chunk = 0; chunk <= MAX_SCHEDULE_OCCURRENCES / SCHEDULE_SCAN_CHUNK; chunk += 1) {
        const probingLimit = chunk === MAX_SCHEDULE_OCCURRENCES / SCHEDULE_SCAN_CHUNK ? 1 : SCHEDULE_SCAN_CHUNK;
        const rows = listScheduleOccurrences(schedule, { fromIndex, throughDate: local.date, max: probingLimit });
        if (!rows.length) break;
        if (chunk === MAX_SCHEDULE_OCCURRENCES / SCHEDULE_SCAN_CHUNK) {
          throw new Error(`定期交易 ${schedule.name} 的期次超过 10 万，请缩短有效期`);
        }
        due.push(...rows.filter((occurrence) => !handled.has(occurrence.index) && scheduleOccurrenceIsDue(schedule, occurrence, now)));
        fromIndex = rows[rows.length - 1]!.index + 1;
        if (rows.length < SCHEDULE_SCAN_CHUNK) break; // 已到 throughDate / endDate
      }
      if (!due.length) continue;
      result.backlog += due.length;
      const retryReady = (occurrence: ScheduleOccurrence) => {
        const failed = failedByIndex.get(occurrence.index);
        return !failed?.nextRetryAt || failed.nextRetryAt <= now.toISOString();
      };
      let createRows: ScheduleOccurrence[];
      let skippedRows: ScheduleOccurrence[] = [];
      if (schedule.catchUpPolicy === 'latest') {
        const pending = due.filter((occurrence) => !failedByIndex.has(occurrence.index));
        const failed = due.filter((occurrence) => failedByIndex.has(occurrence.index) && retryReady(occurrence));
        const maxHandled = handled.size ? Math.max(...handled) : -1;
        const newest = pending.at(-1);
        const newestToCreate = newest && newest.index > maxHandled ? newest : undefined;
        createRows = [...(newestToCreate ? [newestToCreate] : []), ...failed]
          .slice(0, MAX_SCHEDULE_ACTIONS_PER_RUN);
        const createIds = new Set(createRows.map((row) => row.index));
        skippedRows = pending
          .filter((occurrence) => !createIds.has(occurrence.index))
          .slice(0, MAX_SCHEDULE_ACTIONS_PER_RUN - createRows.length);
      } else {
        createRows = due.filter(retryReady).slice(0, MAX_SCHEDULE_ACTIONS_PER_RUN);
      }
      if (skippedRows.length) {
        result.skipped += await markScheduledOccurrencesSkipped(store, schedule, skippedRows);
      }
      for (const occurrence of createRows) {
        try {
          await materializeScheduledTransaction(store, schedule.id, occurrence.index);
          result.created += 1;
        } catch (error) {
          if (error instanceof ScheduledExecutionUnavailableError) continue;
          result.failed += 1;
          result.errors.push({ scheduleId: schedule.id, message: error instanceof Error ? error.message : String(error) });
        }
      }
    } catch (error) {
      result.failed += 1;
      result.errors.push({ scheduleId: schedule.id, message: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}

export interface ScheduledBacklogItem {
  scheduleId: string;
  scheduleName: string;
  occurrenceIndex: number;
  occurrenceDate: string;
  status: 'pending' | 'failed';
  retryCount: number;
  lastError?: string;
  nextRetryAt?: string;
}

export async function previewScheduledBacklog(
  store: SqlLedgerStore,
  now = new Date(),
): Promise<ScheduledBacklogItem[]> {
  const rows: ScheduledBacklogItem[] = [];
  const schedules = (await store.scheduledTransactions.list()).filter((row) => row.status === 'active' && row.autoCreate);
  for (const schedule of schedules) {
    const local = zonedCalendarNow(now, schedule.timezone);
    const executions = await store.scheduledExecutions.list({ where: { scheduleId: schedule.id } });
    const handled = new Set(executions
      .filter((row) => !row.isDeleted && (row.status === 'created' || row.status === 'skipped'))
      .map((row) => row.occurrenceIndex));
    const failed = new Map(executions
      .filter((row) => !row.isDeleted && row.status === 'failed')
      .map((row) => [row.occurrenceIndex, row]));
    // 分块扫描,避免 1000 期上限截断(与 runDueScheduledTransactions 一致)。
    const due: ScheduleOccurrence[] = [];
    let fromIndex = 0;
    for (let chunk = 0; chunk <= MAX_SCHEDULE_OCCURRENCES / SCHEDULE_SCAN_CHUNK; chunk += 1) {
      const probingLimit = chunk === MAX_SCHEDULE_OCCURRENCES / SCHEDULE_SCAN_CHUNK ? 1 : SCHEDULE_SCAN_CHUNK;
      const chunkRows = listScheduleOccurrences(schedule, { fromIndex, throughDate: local.date, max: probingLimit });
      if (!chunkRows.length) break;
      if (chunk === MAX_SCHEDULE_OCCURRENCES / SCHEDULE_SCAN_CHUNK) {
        throw new Error(`定期交易 ${schedule.name} 的期次超过 10 万，请缩短有效期`);
      }
      due.push(...chunkRows.filter((occurrence) => !handled.has(occurrence.index) && scheduleOccurrenceIsDue(schedule, occurrence, now)));
      fromIndex = chunkRows[chunkRows.length - 1]!.index + 1;
      if (chunkRows.length < SCHEDULE_SCAN_CHUNK) break; // 已到 throughDate / endDate
    }
    for (const occurrence of due) {
      const execution = failed.get(occurrence.index);
      const claimedElsewhere = isScheduledExecutionClaim(execution);
      rows.push({
        scheduleId: schedule.id,
        scheduleName: schedule.name,
        occurrenceIndex: occurrence.index,
        occurrenceDate: occurrence.date,
        status: execution && !claimedElsewhere ? 'failed' : 'pending',
        retryCount: execution?.retryCount ?? 0,
        lastError: claimedElsewhere ? undefined : execution?.lastError,
        nextRetryAt: claimedElsewhere ? undefined : execution?.nextRetryAt,
      });
    }
  }
  return rows.sort((left, right) =>
    left.occurrenceDate.localeCompare(right.occurrenceDate)
    || left.scheduleName.localeCompare(right.scheduleName)
    || left.occurrenceIndex - right.occurrenceIndex);
}

export async function retryScheduledExecution(
  store: SqlLedgerStore,
  executionId: string,
): Promise<Transaction> {
  const execution = await store.scheduledExecutions.get(executionId);
  if (!execution || execution.isDeleted || execution.status !== 'failed') {
    throw new Error('失败的定期执行记录不存在');
  }
  return materializeScheduledTransaction(
    store,
    execution.scheduleId,
    execution.occurrenceIndex,
    { forceRetry: true },
  );
}

