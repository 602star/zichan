import {
  D,
  sum,
  type Account,
  type BaseEntity,
  type Collection,
  type Posting,
  type TransactionTag,
} from '@zichan/core';
import type { SqlDriver, SqlParam } from '../driver.js';
import { TABLES, rowToEntity, type TableSpec } from '../tables.js';
import {
  ACTIVE_RECORD_STATE_SQL,
  ACTIVE_T_RECORD_STATE_SQL,
  DASHBOARD_TRANSACTION_POSTINGS_CTE,
  OPENING_POSTINGS_SQL,
  TRANSACTION_BROWSE_SORT_KEY_SQL,
  TRANSACTION_POSTINGS_CTE,
  TRANSACTION_RECONCILIATION_STATUS_SQL,
  TRANSACTION_REPORT_DATE_SQL,
  TRANSACTION_TIME_SORT_KEY_SQL,
  accountPostingIncludedSql,
  transactionBrowseFilter,
  transactionBrowseSortKey,
} from './query-filters.js';
import type {
  AccountBalanceAggregateRow,
  AccountConversionCandidate,
  AccountLedgerPage,
  AccountLedgerReadRow,
  ConversionReadModel,
  DashboardTransactionReadModel,
  RefundRowSummary,
  TestTransactionCleanupPage,
  TransactionBrowseInput,
  TransactionBrowsePage,
  TransactionDimensionAggregateRow,
  TransactionReportAggregateRow,
  TransactionReportDimension,
  TransactionReportPage,
  TransactionSubsidyAggregateRow,
} from './types.js';

export interface ReadModelHost {
  readonly driver: SqlDriver;
  readonly accounts: Collection<Account>;
  readonly transactionTags: Collection<TransactionTag>;
  getConversionReadModel(): Promise<ConversionReadModel>;
  accountConversionPostings(): Promise<Posting[]>;
}

/**
 * Heavy read-only SQL query and aggregation read models separated from
 * SqlLedgerStore's write/transaction/sync kernel.
 */
export class SqlReadModelQueries {
  constructor(private readonly host: ReadModelHost) {}

  async transactionReportPage(input: {
    from?: string;
    to?: string;
    cursor?: import('@zichan/core').QueryCursor;
    limit?: number;
  } = {}): Promise<TransactionReportPage> {
    const limit = Math.max(1, Math.min(1000, Math.trunc(Number(input.limit ?? 500))));
    const reportDate = "CASE WHEN type = 'refund' THEN COALESCE(refund_effect_date, date) ELSE date END";
    const clauses = [
      'is_deleted = 0',
      ACTIVE_RECORD_STATE_SQL,
      "type NOT IN ('transfer', 'adjustment')",
    ];
    const params: SqlParam[] = [];
    if (input.from) {
      clauses.push(`${reportDate} >= ?`);
      params.push(input.from);
    }
    if (input.to) {
      clauses.push(`${reportDate} <= ?`);
      params.push(input.to);
    }
    if (input.cursor) {
      clauses.push(`(${reportDate} < ? OR (${reportDate} = ? AND id < ?))`);
      params.push(input.cursor.value as SqlParam, input.cursor.value as SqlParam, input.cursor.id);
    }
    const raw = await this.host.driver.all<Record<string, unknown>>(
      `SELECT * FROM transactions
       WHERE ${clauses.join(' AND ')}
       ORDER BY ${reportDate} DESC, id DESC
       LIMIT ?`,
      [...params, limit + 1],
    );
    const hasMore = raw.length > limit;
    const pageRows = hasMore ? raw.slice(0, limit) : raw;
    const transactions = pageRows.map((row) =>
      rowToEntity<import('@zichan/core').Transaction>(TABLES.transactions, row));
    const ids = transactions.map((transaction) => transaction.id);
    const relatedRows = async <T extends BaseEntity>(
      spec: TableSpec,
      foreignKey: string,
    ): Promise<T[]> => {
      if (!ids.length) return [];
      const rows: Record<string, unknown>[] = [];
      for (let offset = 0; offset < ids.length; offset += 500) {
        const batch = ids.slice(offset, offset + 500);
        rows.push(...await this.host.driver.all<Record<string, unknown>>(
          `SELECT * FROM ${spec.name}
           WHERE is_deleted = 0 AND ${foreignKey} IN (${batch.map(() => '?').join(', ')})
           ORDER BY id`,
          batch,
        ));
      }
      return rows.map((row) => rowToEntity<T>(spec, row));
    };
    const [transactionSplits, refundAllocations] = await Promise.all([
      relatedRows<import('@zichan/core').TransactionSplit>(TABLES.transactionSplits, 'transaction_id'),
      relatedRows<import('@zichan/core').RefundAllocation>(TABLES.refundAllocations, 'refund_transaction_id'),
    ]);
    const last = transactions.at(-1);
    const lastReportDate = last
      ? (last.type === 'refund' ? last.refundEffectDate ?? last.date : last.date)
      : undefined;
    return {
      transactions,
      transactionSplits,
      refundAllocations,
      hasMore,
      ...(hasMore && last && lastReportDate
        ? { nextCursor: { value: lastReportDate, id: last.id } }
        : {}),
    };
  }

  async *iterateTransactionReport(input: {
    from?: string;
    to?: string;
    pageSize?: number;
  } = {}): AsyncGenerator<TransactionReportPage, void, void> {
    let cursor: import('@zichan/core').QueryCursor | undefined;
    do {
      const page = await this.transactionReportPage({
        from: input.from,
        to: input.to,
        cursor,
        limit: input.pageSize,
      });
      yield page;
      if (!page.hasMore || !page.nextCursor) return;
      cursor = page.nextCursor;
    } while (true);
  }

  /**
   * Find active transactions whose own free-text fields contain the explicit
   * test markers used by the Settings cleanup command. The query is keyset
   * paged so maintenance never depends on a page snapshot or a fixed row cap.
   */
  async testTransactionCleanupPage(input: {
    cursor?: import('@zichan/core').QueryCursor;
    limit?: number;
  } = {}): Promise<TestTransactionCleanupPage> {
    const limit = Math.max(1, Math.min(1000, Math.trunc(Number(input.limit ?? 400))));
    const clauses = [
      'is_deleted = 0',
      "COALESCE(record_state, 'active') = 'active'",
      `(
        INSTR(COALESCE(description, ''), '测试') > 0
        OR INSTR(COALESCE(merchant, ''), '测试') > 0
        OR INSTR(COALESCE(note, ''), '测试') > 0
        OR INSTR(LOWER(COALESCE(description, '')), 'test') > 0
        OR INSTR(LOWER(COALESCE(merchant, '')), 'test') > 0
        OR INSTR(LOWER(COALESCE(note, '')), 'test') > 0
      )`,
    ];
    const params: SqlParam[] = [];
    if (input.cursor) {
      clauses.push('id > ?');
      params.push(input.cursor.id);
    }
    const raw = await this.host.driver.all<Record<string, unknown>>(
      `SELECT * FROM transactions
       WHERE ${clauses.join(' AND ')}
       ORDER BY id
       LIMIT ?`,
      [...params, limit + 1],
    );
    const hasMore = raw.length > limit;
    const pageRows = hasMore ? raw.slice(0, limit) : raw;
    const transactions = pageRows.map((row) =>
      rowToEntity<import('@zichan/core').Transaction>(TABLES.transactions, row));
    const ids = transactions.map((transaction) => transaction.id);
    const attachmentRows: Record<string, unknown>[] = [];
    for (let offset = 0; offset < ids.length; offset += 500) {
      const batch = ids.slice(offset, offset + 500);
      if (!batch.length) continue;
      attachmentRows.push(...await this.host.driver.all<Record<string, unknown>>(
        `SELECT * FROM attachments
         WHERE is_deleted = 0 AND entity_type = 'transaction'
           AND entity_id IN (${batch.map(() => '?').join(', ')})
         ORDER BY id`,
        batch,
      ));
    }
    const attachments = attachmentRows.map((row) =>
      rowToEntity<import('@zichan/core').Attachment>(TABLES.attachments, row));
    const last = transactions.at(-1);
    return {
      transactions,
      attachments,
      hasMore,
      ...(hasMore && last ? { nextCursor: { value: last.id, id: last.id } } : {}),
    };
  }

  async transactionBrowsePage(input: TransactionBrowseInput = {}): Promise<TransactionBrowsePage> {
    const limit = Math.max(1, Math.min(1000, Math.trunc(Number(input.limit ?? 100))));
    const pageFilter = transactionBrowseFilter(input, true);
    const countFilter = transactionBrowseFilter(input, false);
    const [raw, countRow] = await Promise.all([
      this.host.driver.all<Record<string, unknown>>(
        `SELECT t.* FROM transactions t
         WHERE ${pageFilter.clauses.join(' AND ')}
         ORDER BY ${TRANSACTION_BROWSE_SORT_KEY_SQL} DESC, t.id DESC
         LIMIT ?`,
        [...pageFilter.params, limit + 1],
      ),
      this.host.driver.get<{ count: number }>(
        `SELECT COUNT(*) AS count FROM transactions t
         WHERE ${countFilter.clauses.join(' AND ')}`,
        countFilter.params,
      ),
    ]);
    const hasMore = raw.length > limit;
    const rows = hasMore ? raw.slice(0, limit) : raw;
    const transactions = rows.map((row) =>
      rowToEntity<import('@zichan/core').Transaction>(TABLES.transactions, row));
    const ids = transactions.map((transaction) => transaction.id);
    const loadRelated = async <T extends BaseEntity>(
      spec: TableSpec,
      foreignKey: string,
      prefix = '',
      extraParams: SqlParam[] = [],
    ): Promise<T[]> => {
      if (!ids.length) return [];
      const related: Record<string, unknown>[] = [];
      for (let offset = 0; offset < ids.length; offset += 500) {
        const batch = ids.slice(offset, offset + 500);
        related.push(...await this.host.driver.all<Record<string, unknown>>(
          `SELECT * FROM ${spec.name}
           WHERE is_deleted = 0 ${prefix}
             AND ${foreignKey} IN (${batch.map(() => '?').join(', ')})
           ORDER BY id`,
          [...extraParams, ...batch],
        ));
      }
      return related.map((row) => rowToEntity<T>(spec, row));
    };
    const [transactionSplits, refundAllocations, attachments, reconciliationItems] = await Promise.all([
      loadRelated<import('@zichan/core').TransactionSplit>(TABLES.transactionSplits, 'transaction_id'),
      loadRelated<import('@zichan/core').RefundAllocation>(TABLES.refundAllocations, 'refund_transaction_id'),
      loadRelated<import('@zichan/core').Attachment>(
        TABLES.attachments,
        'entity_id',
        'AND entity_type = ?',
        ['transaction'],
      ),
      loadRelated<import('@zichan/core').ReconciliationItem>(TABLES.reconciliationItems, 'transaction_id'),
    ]);
    const sessionIds = [...new Set(reconciliationItems.map((item) => item.reconciliationId))];
    const reconciliationSessions: import('@zichan/core').ReconciliationSession[] = [];
    for (let offset = 0; offset < sessionIds.length; offset += 500) {
      const batch = sessionIds.slice(offset, offset + 500);
      const sessionRows = await this.host.driver.all<Record<string, unknown>>(
        `SELECT * FROM reconciliation_sessions
         WHERE is_deleted = 0 AND id IN (${batch.map(() => '?').join(', ')})`,
        batch,
      );
      reconciliationSessions.push(...sessionRows.map((row) =>
        rowToEntity<import('@zichan/core').ReconciliationSession>(TABLES.reconciliationSessions, row)));
    }
    const refundAppliedAmounts: Record<string, string[]> = {};
    const refundsByOriginal: Record<string, RefundRowSummary[]> = {};
    for (let offset = 0; offset < ids.length; offset += 500) {
      const batch = ids.slice(offset, offset + 500);
      if (!batch.length) continue;
      // One JSON object per refund row, so the fields of a row can never drift
      // apart the way parallel json_group_array columns could.
      const refundRows = await this.host.driver.all<{ refund_for_id: string; refunds_json: string }>(
        `SELECT refund_for_id,
                json_group_array(json_object(
                  'id', id,
                  'date', date,
                  'amount', amount,
                  'assetId', asset_id,
                  'appliedAmount', COALESCE(refund_applied_amount, amount)
                )) AS refunds_json
         FROM transactions
         WHERE is_deleted = 0 AND COALESCE(record_state, 'active') = 'active'
           AND type = 'refund'
           AND refund_for_id IN (${batch.map(() => '?').join(', ')})
         GROUP BY refund_for_id`,
        batch,
      );
      for (const row of refundRows) {
        const parsed = JSON.parse(row.refunds_json) as Record<string, unknown>[];
        const refunds: RefundRowSummary[] = parsed
          .map((entry) => ({
            id: String(entry['id']),
            date: String(entry['date']),
            amount: String(entry['amount']),
            assetId: String(entry['assetId']),
            appliedAmount: String(entry['appliedAmount']),
          }))
          .sort((left, right) => right.date.localeCompare(left.date) || right.id.localeCompare(left.id));
        refundsByOriginal[row.refund_for_id] = refunds;
        refundAppliedAmounts[row.refund_for_id] = refunds.map((refund) => refund.appliedAmount);
      }
    }
    const last = transactions.at(-1);
    const lastSortKey = last ? transactionBrowseSortKey(last) : undefined;
    return {
      transactions,
      transactionSplits,
      refundAllocations,
      attachments,
      reconciliationItems,
      reconciliationSessions,
      refundAppliedAmounts,
      refundsByOriginal,
      totalCount: Number(countRow?.count ?? 0),
      hasMore,
      ...(hasMore && last && lastSortKey ? { nextCursor: { value: lastSortKey, id: last.id } } : {}),
    };
  }

  async *iterateTransactionBrowse(input: Omit<TransactionBrowseInput, 'cursor' | 'limit'> & {
    pageSize?: number;
  } = {}): AsyncGenerator<TransactionBrowsePage, void, void> {
    let cursor: import('@zichan/core').QueryCursor | undefined;
    do {
      const page = await this.transactionBrowsePage({
        ...input,
        cursor,
        limit: input.pageSize,
      });
      yield page;
      if (!page.hasMore || !page.nextCursor) return;
      cursor = page.nextCursor;
    } while (true);
  }

  async transactionBrowseAggregate(
    input: Omit<TransactionBrowseInput, 'cursor' | 'limit'> = {},
  ): Promise<TransactionReportAggregateRow[]> {
    // A 支出-scoped total must still net refunds off, because a refund is negative
    // expense rather than a third direction. Building the base from the strict
    // `type = 'expense'` clause dropped the refund rows, so a filtered 合计支出
    // disagreed with the same month's unfiltered total. The row list keeps the
    // strict clause; only this aggregate widens it, and only along the axis the
    // requested scope already covers.
    const filter = transactionBrowseFilter({ ...input, type: undefined }, false);
    const scope = input.type === 'expense' ? "IN ('expense', 'refund')"
      : input.type === 'income' ? "IN ('income')"
      : input.type === 'refund' ? "IN ('refund')"
      : undefined;
    const clauses = scope ? [...filter.clauses, `t.type ${scope}`] : filter.clauses;
    const rows = await this.host.driver.all<Record<string, unknown>>(
      `SELECT report_date, report_asset_id, direction, category,
              json_group_array(amount) AS amounts_json, COUNT(*) AS count
       FROM (
         SELECT ${TRANSACTION_REPORT_DATE_SQL} AS report_date,
                CASE WHEN t.type = 'refund'
                  THEN COALESCE(t.refund_applied_asset_id, t.asset_id)
                  ELSE t.asset_id END AS report_asset_id,
                CASE WHEN t.type = 'refund' THEN 'expense' ELSE t.type END AS direction,
                CASE
                  WHEN t.type = 'refund' THEN CASE WHEN a.id IS NOT NULL THEN a.category_id ELSE t.category END
                  ELSE CASE WHEN s.id IS NOT NULL THEN s.category ELSE t.category END
                END AS category,
                CASE
                  WHEN t.type = 'refund' THEN
                    CASE
                      WHEN substr(CASE WHEN a.id IS NOT NULL THEN a.amount ELSE COALESCE(t.refund_applied_amount, t.amount) END, 1, 1) = '-'
                        THEN CASE WHEN a.id IS NOT NULL THEN a.amount ELSE COALESCE(t.refund_applied_amount, t.amount) END
                      ELSE '-' || CASE WHEN a.id IS NOT NULL THEN a.amount ELSE COALESCE(t.refund_applied_amount, t.amount) END
                    END
                  ELSE CASE WHEN s.id IS NOT NULL THEN s.amount ELSE t.amount END
                END AS amount
         FROM transactions t
         LEFT JOIN transaction_splits s
           ON s.transaction_id = t.id AND s.is_deleted = 0 AND t.type IN ('income', 'expense')
         LEFT JOIN refund_allocations a
           ON a.refund_transaction_id = t.id AND a.is_deleted = 0 AND t.type = 'refund'
         WHERE ${clauses.join(' AND ')}
           AND t.type IN ('income', 'expense', 'refund')
           AND COALESCE(t.reporting_treatment, 'ordinary') <> 'balance_only'
       ) parts
       GROUP BY report_date, report_asset_id, direction, category
       ORDER BY report_date, direction, category, report_asset_id`,
      filter.params,
    );
    return rows.map((row) => ({
      reportDate: String(row['report_date']),
      reportAssetId: String(row['report_asset_id']),
      direction: row['direction'] === 'income' ? 'income' : 'expense',
      category: String(row['category']),
      amounts: JSON.parse(String(row['amounts_json'])) as string[],
      count: Number(row['count'] ?? 0),
    }));
  }


  async accountBalanceAggregates(): Promise<AccountBalanceAggregateRow[]> {
    const rows = await this.host.driver.all<Record<string, unknown>>(
      `SELECT account_id, asset_id, json_group_array(posting_amount) AS amounts_json
       FROM (
         SELECT
           CASE side.s WHEN 0 THEN t.account_id ELSE t.transfer_account_id END AS account_id,
           CASE side.s WHEN 0 THEN t.asset_id ELSE COALESCE(t.transfer_asset_id, t.asset_id) END AS asset_id,
           CASE side.s
             WHEN 0 THEN
               CASE
                 WHEN t.type IN ('income', 'refund') THEN t.amount
                 WHEN t.type = 'adjustment' AND t.adjustment_direction <> 'decrease' THEN t.amount
                 ELSE CASE WHEN substr(t.amount, 1, 1) = '-' THEN t.amount ELSE '-' || t.amount END
               END
             ELSE COALESCE(t.transfer_amount, t.amount)
           END AS posting_amount
         FROM transactions t
         JOIN (SELECT 0 AS s UNION ALL SELECT 1 AS s) side
           ON (side.s = 0 AND t.account_id IS NOT NULL AND ${accountPostingIncludedSql('t.account_id')})
           OR (side.s = 1 AND t.type = 'transfer' AND t.transfer_account_id IS NOT NULL AND ${accountPostingIncludedSql('t.transfer_account_id')})
         WHERE t.is_deleted = 0 AND ${ACTIVE_T_RECORD_STATE_SQL}
         UNION ALL
         ${OPENING_POSTINGS_SQL}
       )
       GROUP BY account_id, asset_id
       ORDER BY account_id, asset_id`,
    );
    const result = rows.map((row) => ({
      accountId: String(row['account_id']),
      assetId: String(row['asset_id']),
      amounts: JSON.parse(String(row['amounts_json'])) as string[],
    }));
    for (const posting of await this.host.accountConversionPostings()) {
      if (!posting.accountId) continue;
      const row = result.find((r) => r.accountId === posting.accountId && r.assetId === posting.assetId);
      if (row) row.amounts.push(posting.amount);
      else result.push({ accountId: posting.accountId, assetId: posting.assetId, amounts: [posting.amount] });
    }
    return result.sort((a, b) => a.accountId.localeCompare(b.accountId) || a.assetId.localeCompare(b.assetId));
  }

  async dashboardTransactionReadModel(input: {
    from?: string;
    to?: string;
    activityLimit?: number;
  } = {}): Promise<DashboardTransactionReadModel> {
    const activityLimit = Math.max(1, Math.min(100, Math.trunc(Number(input.activityLimit ?? 6))));
    const activityClauses = [
      't.is_deleted = 0',
      "COALESCE(t.record_state, 'active') = 'active'",
    ];
    const activityParams: SqlParam[] = [];
    if (input.from) {
      activityClauses.push('t.date >= ?');
      activityParams.push(input.from);
    }
    if (input.to) {
      activityClauses.push('t.date <= ?');
      activityParams.push(input.to);
    }

    const [balanceRows, reportAggregates, recentRows] = await Promise.all([
      this.host.driver.all<Record<string, unknown>>(
        `WITH ${DASHBOARD_TRANSACTION_POSTINGS_CTE}
         SELECT asset_id, json_group_array(posting_amount) AS amounts_json
         FROM dashboard_postings
         GROUP BY asset_id
         ORDER BY asset_id`,
      ),
      this.transactionReportAggregate({ from: input.from, to: input.to }),
      this.host.driver.all<Record<string, unknown>>(
        `SELECT t.* FROM transactions t
         WHERE ${activityClauses.join(' AND ')}
         ORDER BY t.date DESC, ${TRANSACTION_TIME_SORT_KEY_SQL} DESC, t.id DESC
         LIMIT ?`,
        [...activityParams, activityLimit],
      ),
    ]);

    return {
      balanceAggregates: balanceRows.map((row) => ({
        assetId: String(row['asset_id']),
        amounts: JSON.parse(String(row['amounts_json'])) as string[],
      })),
      reportAggregates,
      recentTransactions: recentRows.map((row) =>
        rowToEntity<import('@zichan/core').Transaction>(TABLES.transactions, row)),
    };
  }

  async accountLedgerPage(input: {
    accountId: string;
    assetId?: string;
    from?: string;
    to?: string;
    cursor?: import('@zichan/core').QueryCursor;
    limit?: number;
    startingBalances?: Record<string, string>;
  }): Promise<AccountLedgerPage> {
    const limit = Math.max(1, Math.min(1000, Math.trunc(Number(input.limit ?? 100))));
    const clauses = ['p.account_id = ?'];
    const params: SqlParam[] = [input.accountId];
    if (input.assetId) {
      clauses.push('p.asset_id = ?');
      params.push(input.assetId);
    }
    if (input.from) {
      clauses.push('p.posting_date >= ?');
      params.push(input.from);
    }
    if (input.to) {
      clauses.push('p.posting_date <= ?');
      params.push(input.to);
    }
    const postingKey = "('transaction:' || p.transaction_id || ':' || p.posting_side)";
    if (input.cursor) {
      clauses.push(`(p.posting_date < ? OR (p.posting_date = ? AND ${postingKey} < ?))`);
      params.push(input.cursor.value as SqlParam, input.cursor.value as SqlParam, input.cursor.id);
    }
    const countClauses = input.cursor ? clauses.slice(0, -1) : [...clauses];
    const countParams = input.cursor ? params.slice(0, -3) : [...params];
    const [raw, countRow] = await Promise.all([
      this.host.driver.all<Record<string, unknown>>(
        `WITH ${TRANSACTION_POSTINGS_CTE}
         SELECT t.*, p.posting_side, p.posting_amount, p.asset_id AS posting_asset_id,
                ${TRANSACTION_RECONCILIATION_STATUS_SQL} AS reconciliation_status
         FROM postings p
         JOIN transactions t ON t.id = p.transaction_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY p.posting_date DESC, ${postingKey} DESC
         LIMIT ?`,
        [...params, limit + 1],
      ),
      this.host.driver.get<{ count: number }>(
        `WITH ${TRANSACTION_POSTINGS_CTE}
         SELECT COUNT(*) AS count FROM postings p
         WHERE ${countClauses.join(' AND ')}`,
        countParams,
      ),
    ]);
    type LedgerCandidate = Omit<AccountLedgerReadRow, 'balance'> & { key: string };
    const transactionCandidates: LedgerCandidate[] = raw.map((row) => ({
      transaction: rowToEntity<import('@zichan/core').Transaction>(TABLES.transactions, row),
      entryId: `${String(row['id'])}:${String(row['posting_side'])}`,
      key: `transaction:${String(row['id'])}:${String(row['posting_side'])}`,
      date: String(row['date']),
      assetId: String(row['posting_asset_id']),
      postingAmount: String(row['posting_amount']),
      reconciliationStatus: String(row['reconciliation_status']) as AccountLedgerReadRow['reconciliationStatus'],
    }));
    const conversionModel = await this.host.getConversionReadModel();
    const conversionRows = input.assetId
      ? conversionModel.byAccountAsset.get(input.accountId)?.get(input.assetId) ?? []
      : conversionModel.byAccount.get(input.accountId) ?? [];
    const firstMatching = (matches: (row: AccountConversionCandidate) => boolean): number => {
      let low = 0;
      let high = conversionRows.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (matches(conversionRows[middle]!)) high = middle;
        else low = middle + 1;
      }
      return low;
    };
    const rangeStart = input.to ? firstMatching((row) => row.date <= input.to!) : 0;
    const rangeEnd = input.from ? firstMatching((row) => row.date < input.from!) : conversionRows.length;
    const cursorStart = input.cursor
      ? firstMatching((row) => row.date < input.cursor!.value
        || (row.date === input.cursor!.value && row.key < input.cursor!.id))
      : 0;
    const visibleStart = Math.max(rangeStart, cursorStart);
    const visibleConversions = conversionRows.slice(visibleStart, Math.min(rangeEnd, visibleStart + limit + 1));
    const sortedCandidates: LedgerCandidate[] = [...transactionCandidates, ...visibleConversions];
    sortedCandidates.sort((left, right) => right.date.localeCompare(left.date)
        || (left.key < right.key ? 1 : left.key > right.key ? -1 : 0));
    const hasMore = sortedCandidates.length > limit;
    const pageRows = sortedCandidates.slice(0, limit);
    let balances: Record<string, string>;
    if (input.startingBalances) {
      balances = { ...input.startingBalances };
    } else {
      const closingClauses = ['account_id = ?'];
      const closingParams: SqlParam[] = [input.accountId];
      if (input.assetId) {
        closingClauses.push('asset_id = ?');
        closingParams.push(input.assetId);
      }
      if (input.to) {
        closingClauses.push('posting_date <= ?');
        closingParams.push(input.to);
      }
      const closingRows = await this.host.driver.all<Record<string, unknown>>(
        `WITH ${TRANSACTION_POSTINGS_CTE}
         SELECT asset_id, json_group_array(posting_amount) AS amounts_json
         FROM postings
         WHERE ${closingClauses.join(' AND ')}
         GROUP BY asset_id`,
        closingParams,
      );
      balances = Object.fromEntries(closingRows.map((row) => [
        String(row['asset_id']),
        sum(JSON.parse(String(row['amounts_json'])) as string[]).toString(),
      ]));
      for (const posting of conversionRows.slice(rangeStart)) {
        balances[posting.assetId] = D(balances[posting.assetId] ?? 0).plus(posting.postingAmount).toString();
      }
    }
    if (!input.startingBalances) {
      const account = await this.host.accounts.get(input.accountId);
      if (account?.openingAssetId && account.openingBalance !== undefined && (!input.to || !account.balanceStartDate || input.to >= account.balanceStartDate)) {
        balances[account.openingAssetId] = D(balances[account.openingAssetId] ?? 0).plus(account.openingBalance).toString();
      }
    }
    const resultRows: AccountLedgerReadRow[] = [];
    for (const row of pageRows) {
      const balance = balances[row.assetId] ?? '0';
      resultRows.push({
        transaction: row.transaction,
        conversion: row.conversion,
        entryId: row.entryId,
        date: row.date,
        assetId: row.assetId,
        postingAmount: row.postingAmount,
        balance,
        reconciliationStatus: row.reconciliationStatus,
      });
      balances[row.assetId] = D(balance).minus(row.postingAmount).toString();
    }
    const last = pageRows.at(-1);
    return {
      rows: resultRows,
      totalCount: Number(countRow?.count ?? 0) + Math.max(0, rangeEnd - rangeStart),
      hasMore,
      nextStartingBalances: balances,
      ...(hasMore && last
        ? { nextCursor: { value: last.date, id: last.key } }
        : {}),
    };
  }

  async transactionReportAggregate(input: {
    accountId?: string;
    from?: string;
    to?: string;
  } = {}): Promise<TransactionReportAggregateRow[]> {
    const dateExpression = "CASE WHEN t.type = 'refund' THEN COALESCE(t.refund_effect_date, t.date) ELSE t.date END";
    const assetExpression = "CASE WHEN t.type = 'refund' THEN COALESCE(t.refund_applied_asset_id, t.asset_id) ELSE t.asset_id END";
    const clauses = [
      't.is_deleted = 0',
      ACTIVE_T_RECORD_STATE_SQL,
      "t.type IN ('income', 'expense', 'refund')",
      "COALESCE(t.reporting_treatment, 'ordinary') <> 'balance_only'",
    ];
    const params: SqlParam[] = [];
    if (input.accountId) { clauses.push('t.account_id = ?'); params.push(input.accountId); }
    if (input.from) {
      clauses.push(`${dateExpression} >= ?`);
      params.push(input.from);
    }
    if (input.to) {
      clauses.push(`${dateExpression} <= ?`);
      params.push(input.to);
    }
    const rows = await this.host.driver.all<Record<string, unknown>>(
      `SELECT report_date, report_asset_id, direction, category,
              json_group_array(amount) AS amounts_json, COUNT(*) AS count
       FROM (
         SELECT ${dateExpression} AS report_date,
                ${assetExpression} AS report_asset_id,
                CASE WHEN t.type = 'refund' THEN 'expense' ELSE t.type END AS direction,
                CASE
                  WHEN t.type = 'refund' THEN CASE WHEN a.id IS NOT NULL THEN a.category_id ELSE t.category END
                  ELSE CASE WHEN s.id IS NOT NULL THEN s.category ELSE t.category END
                END AS category,
                CASE
                  WHEN t.type = 'refund' THEN
                    CASE
                      WHEN substr(CASE WHEN a.id IS NOT NULL THEN a.amount ELSE COALESCE(t.refund_applied_amount, t.amount) END, 1, 1) = '-'
                        THEN CASE WHEN a.id IS NOT NULL THEN a.amount ELSE COALESCE(t.refund_applied_amount, t.amount) END
                      ELSE '-' || CASE WHEN a.id IS NOT NULL THEN a.amount ELSE COALESCE(t.refund_applied_amount, t.amount) END
                    END
                  ELSE CASE WHEN s.id IS NOT NULL THEN s.amount ELSE t.amount END
                END AS amount
         FROM transactions t
         LEFT JOIN transaction_splits s
           ON s.transaction_id = t.id AND s.is_deleted = 0 AND t.type IN ('income', 'expense')
         LEFT JOIN refund_allocations a
           ON a.refund_transaction_id = t.id AND a.is_deleted = 0 AND t.type = 'refund'
         WHERE ${clauses.join(' AND ')}
       ) parts
       GROUP BY report_date, report_asset_id, direction, category
       ORDER BY report_date, direction, category, report_asset_id`,
      params,
    );
    return rows.map((row) => ({
      reportDate: String(row['report_date']),
      reportAssetId: String(row['report_asset_id']),
      direction: row['direction'] === 'income' ? 'income' : 'expense',
      category: String(row['category']),
      amounts: JSON.parse(String(row['amounts_json'])) as string[],
      count: Number(row['count'] ?? 0),
    }));
  }

  async transactionDimensionAggregate(input: {
    dimension: TransactionReportDimension;
    from?: string;
    to?: string;
  }): Promise<TransactionDimensionAggregateRow[]> {
    const dateExpression = "CASE WHEN b.type = 'refund' THEN COALESCE(b.refund_effect_date, b.date) ELSE b.date END";
    const assetExpression = "CASE WHEN b.type = 'refund' THEN COALESCE(b.refund_applied_asset_id, b.asset_id) ELSE b.asset_id END";
    const clauses = [
      'b.is_deleted = 0',
      "COALESCE(b.record_state, 'active') = 'active'",
      "b.type IN ('income', 'expense', 'refund')",
      "COALESCE(b.reporting_treatment, 'ordinary') <> 'balance_only'",
    ];
    const params: SqlParam[] = [];
    if (input.from) {
      clauses.push(`${dateExpression} >= ?`);
      params.push(input.from);
    }
    if (input.to) {
      clauses.push(`${dateExpression} <= ?`);
      params.push(input.to);
    }
    const baseCte = `WITH base AS (
      SELECT b.id, b.type, b.account_id, b.payee_id, b.merchant, b.location_id, b.location_name, b.tag_ids, b.refund_for_id,
             ${assetExpression} AS report_asset_id,
             CASE WHEN b.type = 'refund' THEN 'expense' ELSE b.type END AS direction,
             CASE
               WHEN b.type = 'refund' THEN
                 CASE WHEN substr(COALESCE(b.refund_applied_amount, b.amount), 1, 1) = '-'
                   THEN COALESCE(b.refund_applied_amount, b.amount)
                   ELSE '-' || COALESCE(b.refund_applied_amount, b.amount)
                 END
               ELSE b.amount
             END AS signed_amount
      FROM transactions b
      WHERE ${clauses.join(' AND ')}
    )`;

    if (input.dimension === 'tag') {
      const [rows, tags] = await Promise.all([
        this.host.driver.all<Record<string, unknown>>(
          `${baseCte}
           SELECT CASE WHEN base.type = 'refund' THEN COALESCE(src.tag_ids, base.tag_ids) ELSE base.tag_ids END AS eff_tag_ids,
                  base.report_asset_id, base.direction, base.signed_amount
           FROM base
           LEFT JOIN transactions src ON src.id = base.refund_for_id`,
          params,
        ),
        this.host.transactionTags.list({ includeDeleted: true }),
      ]);
      const tagById = new Map(tags.map((row) => [row.id, row]));
      const buckets = new Map<string, TransactionDimensionAggregateRow>();
      const push = (
        dimensionKey: string,
        keyKind: 'id' | 'empty',
        label: string,
        groupName: string | undefined,
        reportAssetId: string,
        direction: 'income' | 'expense',
        amount: string,
      ) => {
        const key = `${dimensionKey}\0${reportAssetId}\0${direction}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = { dimensionKey, keyKind, label, groupName, reportAssetId, direction, amounts: [], count: 0 };
          buckets.set(key, bucket);
        }
        bucket.amounts.push(amount);
        bucket.count += 1;
      };
      for (const row of rows) {
        const reportAssetId = String(row['report_asset_id']);
        const direction: 'income' | 'expense' = row['direction'] === 'income' ? 'income' : 'expense';
        const amount = String(row['signed_amount']);
        let ids: string[] = [];
        const raw = row['eff_tag_ids'];
        if (typeof raw === 'string' && raw.trim()) {
          try {
            const parsed = JSON.parse(raw) as unknown;
            if (Array.isArray(parsed)) {
              ids = [...new Set(parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== ''))];
            }
          } catch {
            ids = [];
          }
        }
        if (ids.length === 0) {
          push('__empty__', 'empty', '未打标签', undefined, reportAssetId, direction, amount);
          continue;
        }
        for (const tagId of ids) {
          const tag = tagById.get(tagId);
          push(tagId, 'id', tag?.name || tagId, tag?.groupName || undefined, reportAssetId, direction, amount);
        }
      }
      return [...buckets.values()];
    }

    if (input.dimension === 'payee') {
      const rows = await this.host.driver.all<Record<string, unknown>>(
        `${baseCte},
         resolved AS (
           SELECT CASE
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(src.payee_id, base.payee_id) ELSE base.payee_id END), ''), '') <> ''
                      THEN CASE WHEN base.type = 'refund' THEN COALESCE(src.payee_id, base.payee_id) ELSE base.payee_id END
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(NULLIF(TRIM(src.merchant), ''), NULLIF(TRIM(base.merchant), '')) ELSE NULLIF(TRIM(base.merchant), '') END), ''), '') <> ''
                      THEN TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(NULLIF(TRIM(src.merchant), ''), NULLIF(TRIM(base.merchant), '')) ELSE NULLIF(TRIM(base.merchant), '') END)
                    ELSE '__empty__'
                  END AS dimension_key,
                  CASE
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(src.payee_id, base.payee_id) ELSE base.payee_id END), ''), '') <> '' THEN 'id'
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(NULLIF(TRIM(src.merchant), ''), NULLIF(TRIM(base.merchant), '')) ELSE NULLIF(TRIM(base.merchant), '') END), ''), '') <> '' THEN 'text'
                    ELSE 'empty'
                  END AS key_kind,
                  CASE
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(src.payee_id, base.payee_id) ELSE base.payee_id END), ''), '') <> ''
                      THEN COALESCE(NULLIF(TRIM(p.name), ''), NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(src.merchant, base.merchant) ELSE base.merchant END), ''), CASE WHEN base.type = 'refund' THEN COALESCE(src.payee_id, base.payee_id) ELSE base.payee_id END)
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(NULLIF(TRIM(src.merchant), ''), NULLIF(TRIM(base.merchant), '')) ELSE NULLIF(TRIM(base.merchant), '') END), ''), '') <> ''
                      THEN TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(NULLIF(TRIM(src.merchant), ''), NULLIF(TRIM(base.merchant), '')) ELSE NULLIF(TRIM(base.merchant), '') END)
                    ELSE '未填商户'
                  END AS label,
                  base.report_asset_id, base.direction, base.signed_amount
           FROM base
           LEFT JOIN transactions src ON src.id = base.refund_for_id
           LEFT JOIN payees p ON p.id = CASE WHEN base.type = 'refund' THEN COALESCE(src.payee_id, base.payee_id) ELSE base.payee_id END
         )
         SELECT dimension_key, key_kind, label, report_asset_id, direction,
                json_group_array(signed_amount) AS amounts_json, COUNT(*) AS count
         FROM resolved
         GROUP BY dimension_key, key_kind, label, report_asset_id, direction`,
        params,
      );
      return rows.map((row) => ({
        dimensionKey: String(row['dimension_key']),
        keyKind: row['key_kind'] === 'id' ? 'id' : row['key_kind'] === 'text' ? 'text' : 'empty',
        label: String(row['label']),
        reportAssetId: String(row['report_asset_id']),
        direction: row['direction'] === 'income' ? 'income' : 'expense',
        amounts: JSON.parse(String(row['amounts_json'])) as string[],
        count: Number(row['count'] ?? 0),
      }));
    }

    if (input.dimension === 'location') {
      const rows = await this.host.driver.all<Record<string, unknown>>(
        `${baseCte},
         resolved AS (
           SELECT CASE
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(src.location_id, base.location_id) ELSE base.location_id END), ''), '') <> ''
                      THEN CASE WHEN base.type = 'refund' THEN COALESCE(src.location_id, base.location_id) ELSE base.location_id END
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(NULLIF(TRIM(src.location_name), ''), NULLIF(TRIM(base.location_name), '')) ELSE NULLIF(TRIM(base.location_name), '') END), ''), '') <> ''
                      THEN TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(NULLIF(TRIM(src.location_name), ''), NULLIF(TRIM(base.location_name), '')) ELSE NULLIF(TRIM(base.location_name), '') END)
                    ELSE '__empty__'
                  END AS dimension_key,
                  CASE
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(src.location_id, base.location_id) ELSE base.location_id END), ''), '') <> '' THEN 'id'
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(NULLIF(TRIM(src.location_name), ''), NULLIF(TRIM(base.location_name), '')) ELSE NULLIF(TRIM(base.location_name), '') END), ''), '') <> '' THEN 'text'
                    ELSE 'empty'
                  END AS key_kind,
                  CASE
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(src.location_id, base.location_id) ELSE base.location_id END), ''), '') <> ''
                      THEN COALESCE(NULLIF(TRIM(l.name), ''), NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(src.location_name, base.location_name) ELSE base.location_name END), ''), CASE WHEN base.type = 'refund' THEN COALESCE(src.location_id, base.location_id) ELSE base.location_id END)
                    WHEN COALESCE(NULLIF(TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(NULLIF(TRIM(src.location_name), ''), NULLIF(TRIM(base.location_name), '')) ELSE NULLIF(TRIM(base.location_name), '') END), ''), '') <> ''
                      THEN TRIM(CASE WHEN base.type = 'refund' THEN COALESCE(NULLIF(TRIM(src.location_name), ''), NULLIF(TRIM(base.location_name), '')) ELSE NULLIF(TRIM(base.location_name), '') END)
                    ELSE '未填地点'
                  END AS label,
                  base.report_asset_id, base.direction, base.signed_amount
           FROM base
           LEFT JOIN transactions src ON src.id = base.refund_for_id
           LEFT JOIN transaction_locations l ON l.id = CASE WHEN base.type = 'refund' THEN COALESCE(src.location_id, base.location_id) ELSE base.location_id END
         )
         SELECT dimension_key, key_kind, label, report_asset_id, direction,
                json_group_array(signed_amount) AS amounts_json, COUNT(*) AS count
         FROM resolved
         GROUP BY dimension_key, key_kind, label, report_asset_id, direction`,
        params,
      );
      return rows.map((row) => ({
        dimensionKey: String(row['dimension_key']),
        keyKind: row['key_kind'] === 'id' ? 'id' : row['key_kind'] === 'text' ? 'text' : 'empty',
        label: String(row['label']),
        reportAssetId: String(row['report_asset_id']),
        direction: row['direction'] === 'income' ? 'income' : 'expense',
        amounts: JSON.parse(String(row['amounts_json'])) as string[],
        count: Number(row['count'] ?? 0),
      }));
    }

    // dimension === 'account'
    const rows = await this.host.driver.all<Record<string, unknown>>(
      `${baseCte},
       resolved AS (
         SELECT COALESCE(NULLIF(TRIM(base.account_id), ''), '__empty__') AS dimension_key,
                CASE WHEN COALESCE(NULLIF(TRIM(base.account_id), ''), '') <> '' THEN 'id' ELSE 'empty' END AS key_kind,
                CASE
                  WHEN COALESCE(NULLIF(TRIM(base.account_id), ''), '') <> ''
                    THEN COALESCE(NULLIF(TRIM(a.name), ''), base.account_id)
                  ELSE '未指定账户'
                END AS label,
                base.report_asset_id, base.direction, base.signed_amount
         FROM base
         LEFT JOIN accounts a ON a.id = base.account_id
       )
       SELECT dimension_key, key_kind, label, report_asset_id, direction,
              json_group_array(signed_amount) AS amounts_json, COUNT(*) AS count
       FROM resolved
       GROUP BY dimension_key, key_kind, label, report_asset_id, direction`,
      params,
    );
    return rows.map((row) => ({
      dimensionKey: String(row['dimension_key']),
      keyKind: row['key_kind'] === 'id' ? 'id' : 'empty',
      label: String(row['label']),
      reportAssetId: String(row['report_asset_id']),
      direction: row['direction'] === 'income' ? 'income' : 'expense',
      amounts: JSON.parse(String(row['amounts_json'])) as string[],
      count: Number(row['count'] ?? 0),
    }));
  }

  async transactionSubsidyAggregate(input: {
    from?: string;
    to?: string;
  } = {}): Promise<TransactionSubsidyAggregateRow[]> {
    const clauses = [
      'is_deleted = 0',
      "COALESCE(record_state, 'active') = 'active'",
      "type = 'expense'",
      "COALESCE(reporting_treatment, 'ordinary') <> 'balance_only'",
      "subsidy_amount IS NOT NULL AND TRIM(subsidy_amount) <> ''",
    ];
    const params: SqlParam[] = [];
    if (input.from) { clauses.push('date >= ?'); params.push(input.from); }
    if (input.to) { clauses.push('date <= ?'); params.push(input.to); }
    const rows = await this.host.driver.all<Record<string, unknown>>(
      `SELECT asset_id,
              json_group_array(subsidy_amount) AS subsidy_json,
              json_group_array(COALESCE(gross_amount, '')) AS gross_json,
              COUNT(*) AS count
       FROM transactions
       WHERE ${clauses.join(' AND ')}
       GROUP BY asset_id`,
      params,
    );
    return rows.map((row) => ({
      assetId: String(row['asset_id']),
      subsidyAmounts: JSON.parse(String(row['subsidy_json'])) as string[],
      grossAmounts: JSON.parse(String(row['gross_json'])) as string[],
      count: Number(row['count'] ?? 0),
    }));
  }

}
