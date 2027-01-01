import { D } from '@zichan/core';
import type { SqlParam } from '../driver.js';
import type {
  TransactionBrowseCondition,
  TransactionBrowseField,
  TransactionBrowseInput,
} from './types.js';

export interface SqlFilter {
  clauses: string[];
  params: SqlParam[];
}

export interface DecimalComparisonKey {
  sign: -1 | 0 | 1;
  /** Digits to the left of the decimal point after leading zeroes are removed. */
  adjustedExponent: string;
  /** Significant digits with both insignificant leading and trailing zeroes removed. */
  significantDigits: string;
}

const SQLITE_INTEGER_MIN = -9_223_372_036_854_775_808n;
const SQLITE_INTEGER_MAX = 9_223_372_036_854_775_807n;

/**
 * Build a comparison key without ever coercing a financial value through a JS
 * number. The exponent is kept as a decimal string until SQLite parses it as a
 * signed 64-bit INTEGER; values outside that explicit range are rejected rather
 * than silently saturating. decimal.js's finite exponent range is narrower, but
 * the additional guard documents and protects the storage-engine boundary.
 */
export function decimalComparisonKey(value: string): DecimalComparisonKey {
  let decimal;
  try {
    decimal = D(value);
  } catch {
    throw new Error(`金额筛选值不是有效数字：${value}`);
  }
  if (!decimal.isFinite()) throw new Error(`金额筛选值不是有限数字：${value}`);
  if (decimal.isZero()) return { sign: 0, adjustedExponent: '0', significantDigits: '0' };

  const scientific = decimal.abs().toExponential();
  const match = /^(\d)(?:\.(\d+))?e([+-]?\d+)$/.exec(scientific);
  if (!match) throw new Error(`金额筛选值无法标准化：${value}`);
  const significantDigits = `${match[1]}${match[2] ?? ''}`.replace(/0+$/, '') || '0';
  const adjustedExponent = BigInt(match[3]!) + 1n;
  if (adjustedExponent < SQLITE_INTEGER_MIN || adjustedExponent > SQLITE_INTEGER_MAX) {
    throw new Error(`金额筛选值指数超出 SQLite 精确比较范围：${value}`);
  }
  return {
    sign: decimal.isNegative() ? -1 : 1,
    adjustedExponent: adjustedExponent.toString(),
    significantDigits,
  };
}

/**
 * SQLite has no built-in arbitrary-precision decimal type. Amounts are valid,
 * positive decimal strings, so compare their exact scientific representation as
 * `(adjusted exponent, significant digits)`. This works for fixed and exponent
 * notation and uses only SQLite text/integer functions shared by node:sqlite,
 * sql.js and Tauri SQLite.
 */
export function positiveDecimalSqlParts(expression: string): {
  adjustedExponent: string;
  significantDigits: string;
} {
  const raw = `LOWER(TRIM(COALESCE(${expression}, '0')))`;
  const unsigned = `CASE WHEN SUBSTR(${raw}, 1, 1) = '+' THEN SUBSTR(${raw}, 2) ELSE ${raw} END`;
  const exponentPosition = `INSTR(${unsigned}, 'e')`;
  const mantissa = `CASE WHEN ${exponentPosition} > 0 THEN SUBSTR(${unsigned}, 1, ${exponentPosition} - 1) ELSE ${unsigned} END`;
  const exponent = `CASE WHEN ${exponentPosition} > 0 THEN CAST(SUBSTR(${unsigned}, ${exponentPosition} + 1) AS INTEGER) ELSE 0 END`;
  const decimalPosition = `INSTR(${mantissa}, '.')`;
  const integerDigits = `CASE WHEN ${decimalPosition} > 0 THEN ${decimalPosition} - 1 ELSE LENGTH(${mantissa}) END`;
  const digits = `REPLACE(${mantissa}, '.', '')`;
  const withoutLeadingZeroes = `LTRIM(${digits}, '0')`;
  const leadingZeroes = `(LENGTH(${digits}) - LENGTH(${withoutLeadingZeroes}))`;
  const canonicalDigits = `RTRIM(${withoutLeadingZeroes}, '0')`;
  return {
    adjustedExponent: `(${integerDigits} + ${exponent} - ${leadingZeroes})`,
    significantDigits: `CASE WHEN ${canonicalDigits} = '' THEN '0' ELSE ${canonicalDigits} END`,
  };
}

export function exactPositiveDecimalPredicate(
  expression: string,
  operator: '=' | '>=' | '<=',
  value: string,
  params: SqlParam[],
): string {
  const key = decimalComparisonKey(value);
  // Persisted transaction amounts are strictly positive. Handling non-positive
  // filter bounds here keeps zero separate from the scientific magnitude tuple.
  if (key.sign <= 0) {
    if (operator === '>=') return '1 = 1';
    return '0 = 1';
  }
  const stored = positiveDecimalSqlParts(expression);
  params.push(key.adjustedExponent, key.significantDigits);
  return `((${stored.adjustedExponent}, ${stored.significantDigits}) ${operator} (CAST(? AS INTEGER), ?))`;
}

export function recordStatePredicateSql(alias: string, state: string, params: SqlParam[]): string {
  if (state === 'active') {
    return `(${alias}record_state IS NULL OR ${alias}record_state = 'active')`;
  }
  params.push(state);
  return `${alias}record_state = ?`;
}

export const ACTIVE_RECORD_STATE_SQL = "(record_state IS NULL OR record_state = 'active')";
export const ACTIVE_T_RECORD_STATE_SQL = "(t.record_state IS NULL OR t.record_state = 'active')";

export const TRANSACTION_REPORT_DATE_SQL =
  "CASE WHEN t.type = 'refund' THEN COALESCE(t.refund_effect_date, t.date) ELSE t.date END";

const TRANSACTION_PAYMENT_TIME_KEY_SQL = `CASE
  WHEN t.occurred_at_utc IS NOT NULL AND t.occurred_at_utc <> '' THEN t.occurred_at_utc
  WHEN t.time IS NOT NULL AND t.time <> '' THEN
    t.date || 'T' || CASE WHEN LENGTH(t.time) = 5 THEN t.time || ':00' ELSE t.time END || '.000Z'
  ELSE ''
END`;

export const TRANSACTION_TIME_SORT_KEY_SQL = `(CASE
  WHEN (t.occurred_at_utc IS NOT NULL AND t.occurred_at_utc <> '') OR (t.time IS NOT NULL AND t.time <> '') THEN '1'
  ELSE '0'
END || '|' || ${TRANSACTION_PAYMENT_TIME_KEY_SQL} || '|' || COALESCE(t.created_at, ''))`;

export const TRANSACTION_BROWSE_SORT_KEY_SQL = `(${TRANSACTION_REPORT_DATE_SQL} || '|' || ${TRANSACTION_TIME_SORT_KEY_SQL})`;

export function transactionBrowseSortKey(transaction: import('@zichan/core').Transaction): string {
  const reportDate = transaction.type === 'refund'
    ? transaction.refundEffectDate ?? transaction.date
    : transaction.date;
  const occurredAtUtc = transaction.occurredAtUtc ?? '';
  const time = transaction.time ?? '';
  const paymentTimeKey = occurredAtUtc
    ? occurredAtUtc
    : time
      ? `${transaction.date}T${time.length === 5 ? `${time}:00` : time}.000Z`
      : '';
  const hasTime = paymentTimeKey ? '1' : '0';
  return `${reportDate}|${hasTime}|${paymentTimeKey}|${transaction.createdAt ?? ''}`;
}

export function accountPostingIncludedSql(column: string): string {
  const assetColumn = column === 't.transfer_account_id' ? 'COALESCE(t.transfer_asset_id, t.asset_id)' : 't.asset_id';
  return `NOT EXISTS (SELECT 1 FROM accounts a WHERE a.id = ${column} AND a.is_deleted = 0 AND (
    (a.kind = 'other' AND a.purpose IS NULL)
    OR (a.balance_start_at IS NOT NULL AND a.opening_asset_id = ${assetColumn} AND NOT (
      CASE WHEN t.balance_timing_account_id = a.id AND t.balance_timing IS NOT NULL THEN t.balance_timing = 'after'
      WHEN t.occurred_at_utc IS NOT NULL THEN t.occurred_at_utc >= a.balance_start_at
      ELSE t.date > a.balance_start_date END
    ))))`;
}
export const OPENING_POSTINGS_SQL = `SELECT id AS account_id, opening_asset_id AS asset_id, opening_balance AS posting_amount
  FROM accounts WHERE is_deleted = 0 AND opening_balance IS NOT NULL AND NOT (kind = 'other' AND purpose IS NULL)`;

export const TRANSACTION_POSTINGS_CTE = `postings AS (
  SELECT t.id AS transaction_id, '0' AS posting_side, t.date AS posting_date, t.asset_id AS asset_id,
         t.account_id AS account_id,
         CASE
           WHEN t.type IN ('income', 'refund') THEN t.amount
           WHEN t.type = 'adjustment' AND t.adjustment_direction <> 'decrease' THEN t.amount
           ELSE CASE WHEN substr(t.amount, 1, 1) = '-' THEN t.amount ELSE '-' || t.amount END
         END AS posting_amount
  FROM transactions t
  WHERE t.is_deleted = 0 AND ${ACTIVE_T_RECORD_STATE_SQL}
    AND t.account_id IS NOT NULL AND ${accountPostingIncludedSql('t.account_id')}
  UNION ALL
  SELECT t.id AS transaction_id, '1' AS posting_side, t.date AS posting_date,
         COALESCE(t.transfer_asset_id, t.asset_id) AS asset_id,
         t.transfer_account_id AS account_id,
         COALESCE(t.transfer_amount, t.amount) AS posting_amount
  FROM transactions t
  WHERE t.is_deleted = 0 AND ${ACTIVE_T_RECORD_STATE_SQL}
    AND t.type = 'transfer' AND t.transfer_account_id IS NOT NULL AND ${accountPostingIncludedSql('t.transfer_account_id')}
)`;

/** Dashboard balances include account-less postings but exclude the special
 * equity/opening accounts, matching apps/web's financialPostings contract. */
export const DASHBOARD_TRANSACTION_POSTINGS_CTE = `dashboard_postings AS (
  SELECT t.asset_id AS asset_id,
         CASE
           WHEN t.type IN ('income', 'refund') THEN t.amount
           WHEN t.type = 'adjustment' AND t.adjustment_direction <> 'decrease' THEN t.amount
           ELSE CASE WHEN substr(t.amount, 1, 1) = '-' THEN t.amount ELSE '-' || t.amount END
         END AS posting_amount
  FROM transactions t
  WHERE t.is_deleted = 0 AND ${ACTIVE_T_RECORD_STATE_SQL}
    AND ${accountPostingIncludedSql('t.account_id')}
  UNION ALL
  SELECT COALESCE(t.transfer_asset_id, t.asset_id) AS asset_id,
         COALESCE(t.transfer_amount, t.amount) AS posting_amount
  FROM transactions t
  WHERE t.is_deleted = 0 AND ${ACTIVE_T_RECORD_STATE_SQL}
    AND t.type = 'transfer'
    AND ${accountPostingIncludedSql('t.transfer_account_id')}
)`;

export const TRANSACTION_RECONCILIATION_STATUS_SQL = `CASE
  WHEN EXISTS (
    SELECT 1
    FROM reconciliation_items ri
    JOIN reconciliation_sessions rs ON rs.id = ri.reconciliation_id
    WHERE ri.transaction_id = t.id AND ri.is_deleted = 0
      AND rs.is_deleted = 0 AND rs.status = 'closed'
  ) THEN CASE
    WHEN t.type = 'transfer'
      AND t.transfer_account_id IS NOT NULL
      AND (
        COALESCE(t.account_id, '') <> COALESCE(t.transfer_account_id, '')
        OR COALESCE(t.asset_id, '') <> COALESCE(t.transfer_asset_id, t.asset_id, '')
      )
      AND NOT (
        EXISTS (
          SELECT 1 FROM reconciliation_items ri
          JOIN reconciliation_sessions rs ON rs.id = ri.reconciliation_id
          WHERE ri.transaction_id = t.id AND ri.is_deleted = 0
            AND rs.is_deleted = 0 AND rs.status = 'closed'
            AND ri.account_id = t.account_id AND ri.asset_id = t.asset_id
        )
        AND EXISTS (
          SELECT 1 FROM reconciliation_items ri
          JOIN reconciliation_sessions rs ON rs.id = ri.reconciliation_id
          WHERE ri.transaction_id = t.id AND ri.is_deleted = 0
            AND rs.is_deleted = 0 AND rs.status = 'closed'
            AND ri.account_id = t.transfer_account_id
            AND ri.asset_id = COALESCE(t.transfer_asset_id, t.asset_id)
        )
      )
      THEN 'partially_reconciled'
    ELSE 'reconciled'
  END
  ELSE COALESCE(t.status, 'cleared')
END`;

export function transactionValueSetSql(field: TransactionBrowseField): string {
  if (field === 'date') return 'SELECT t.date AS value';
  if (field === 'time') return 'SELECT t.time AS value';
  if (field === 'type') {
    return `SELECT t.type AS value UNION ALL SELECT CASE t.type
      WHEN 'income' THEN '收入' WHEN 'expense' THEN '支出' WHEN 'transfer' THEN '转账'
      WHEN 'refund' THEN '退款' WHEN 'adjustment' THEN '余额调整' END`;
  }
  if (field === 'category') {
    return `SELECT t.category AS value
      UNION ALL SELECT s.category FROM transaction_splits s
        WHERE s.transaction_id = t.id AND s.is_deleted = 0
      UNION ALL SELECT a.category_id FROM refund_allocations a
        WHERE a.refund_transaction_id = t.id AND a.is_deleted = 0
      UNION ALL SELECT c.name FROM categories c
        WHERE c.is_deleted = 0 AND (
          c.id = t.category
          OR c.id IN (SELECT s.category FROM transaction_splits s WHERE s.transaction_id = t.id AND s.is_deleted = 0)
          OR c.id IN (SELECT a.category_id FROM refund_allocations a WHERE a.refund_transaction_id = t.id AND a.is_deleted = 0)
        )`;
  }
  if (field === 'parentCategory') {
    return `SELECT c.parent_id AS value FROM categories c
      WHERE c.is_deleted = 0 AND c.parent_id IS NOT NULL AND (
        c.id = t.category
        OR c.id IN (SELECT s.category FROM transaction_splits s WHERE s.transaction_id = t.id AND s.is_deleted = 0)
        OR c.id IN (SELECT a.category_id FROM refund_allocations a WHERE a.refund_transaction_id = t.id AND a.is_deleted = 0)
      )`;
  }
  if (field === 'amount') return 'SELECT t.amount AS value';
  if (field === 'assetId') {
    return `SELECT t.asset_id AS value
      UNION ALL SELECT a.code FROM assets a WHERE a.id = t.asset_id AND a.is_deleted = 0`;
  }
  if (field === 'accountId') {
    return `SELECT t.account_id AS value
      UNION ALL SELECT t.transfer_account_id
      UNION ALL SELECT a.name FROM accounts a
        WHERE a.is_deleted = 0 AND a.id IN (t.account_id, t.transfer_account_id)`;
  }
  if (field === 'payeeId') {
    return `SELECT t.payee_id AS value
      UNION ALL SELECT COALESCE(p.name, t.merchant) FROM (SELECT 1) seed
        LEFT JOIN payees p ON p.id = t.payee_id AND p.is_deleted = 0`;
  }
  if (field === 'merchant') {
    return `SELECT t.merchant AS value
      UNION ALL SELECT COALESCE(p.name, t.merchant) FROM (SELECT 1) seed
        LEFT JOIN payees p ON p.id = t.payee_id AND p.is_deleted = 0`;
  }
  if (field === 'description') return 'SELECT t.description AS value';
  if (field === 'note') return 'SELECT t.note AS value';
  if (field === 'tagId') {
    return `SELECT j.value AS value FROM json_each(COALESCE(t.tag_ids, '[]')) j
      UNION ALL SELECT TRIM(COALESCE(tag.group_name || ' ', '') || tag.name)
        FROM json_each(COALESCE(t.tag_ids, '[]')) j
        JOIN transaction_tags tag ON tag.id = j.value AND tag.is_deleted = 0`;
  }
  if (field === 'locationId') {
    return `SELECT t.location_id AS value
      UNION ALL SELECT t.location_name
      UNION ALL SELECT l.name FROM transaction_locations l WHERE l.id = t.location_id AND l.is_deleted = 0
      UNION ALL SELECT l.address FROM transaction_locations l WHERE l.id = t.location_id AND l.is_deleted = 0`;
  }
  if (field === 'status') {
    return `SELECT ${TRANSACTION_RECONCILIATION_STATUS_SQL} AS value
      UNION ALL SELECT CASE ${TRANSACTION_RECONCILIATION_STATUS_SQL}
        WHEN 'pending' THEN '待确认' WHEN 'cleared' THEN '已清算'
        WHEN 'partially_reconciled' THEN '部分对账' WHEN 'reconciled' THEN '已对账' END`;
  }
  return `SELECT CASE WHEN EXISTS (
    SELECT 1 FROM attachments a
    WHERE a.entity_type = 'transaction' AND a.entity_id = t.id AND a.is_deleted = 0
  ) THEN 'true' ELSE 'false' END AS value`;
}

export function transactionConditionSql(
  condition: TransactionBrowseCondition,
  params: SqlParam[],
): string {
  const value = condition.value?.trim() ?? '';
  const value2 = condition.value2?.trim() ?? '';
  const set = transactionValueSetSql(condition.field);
  const nonEmpty = `TRIM(COALESCE(CAST(v.value AS TEXT), '')) <> ''`;
  if (condition.op === 'empty') return `NOT EXISTS (SELECT 1 FROM (${set}) v WHERE ${nonEmpty})`;
  if (condition.op === 'not_empty') return `EXISTS (SELECT 1 FROM (${set}) v WHERE ${nonEmpty})`;
  if (!value && condition.op !== 'between') return '1 = 1';
  if (condition.op === 'in') {
    const values = value.split(/[\n,，]+/).map((item) => item.trim().toLowerCase()).filter(Boolean);
    if (!values.length) return '1 = 1';
    if (condition.field === 'amount') {
      const predicates = values.map((item) => exactPositiveDecimalPredicate('v.value', '=', item, params));
      return `EXISTS (SELECT 1 FROM (${set}) v WHERE ${predicates.map((item) => `(${item})`).join(' OR ')})`;
    }
    params.push(...values);
    return `EXISTS (SELECT 1 FROM (${set}) v
      WHERE LOWER(TRIM(COALESCE(CAST(v.value AS TEXT), ''))) IN (${values.map(() => '?').join(', ')}))`;
  }
  if (condition.op === 'eq' || condition.op === 'neq') {
    const predicate = condition.field === 'amount'
      ? exactPositiveDecimalPredicate('v.value', '=', value, params)
      : (() => {
        params.push(value.toLowerCase());
        return "LOWER(TRIM(COALESCE(CAST(v.value AS TEXT), ''))) = ?";
      })();
    const exists = `EXISTS (SELECT 1 FROM (${set}) v WHERE ${predicate})`;
    return condition.op === 'neq' ? `NOT ${exists}` : exists;
  }
  if (condition.op === 'contains' || condition.op === 'not_contains') {
    params.push(value.toLowerCase());
    const exists = `EXISTS (SELECT 1 FROM (${set}) v
      WHERE INSTR(LOWER(COALESCE(CAST(v.value AS TEXT), '')), ?) > 0)`;
    return condition.op === 'not_contains' ? `NOT ${exists}` : exists;
  }
  if (condition.op === 'between' && (!value || !value2)) return '1 = 1';
  const numeric = condition.field === 'amount';
  const comparable = "TRIM(COALESCE(CAST(v.value AS TEXT), ''))";
  if (condition.op === 'gte' || condition.op === 'lte') {
    if (numeric) {
      const predicate = exactPositiveDecimalPredicate(
        'v.value',
        condition.op === 'gte' ? '>=' : '<=',
        value,
        params,
      );
      return `EXISTS (SELECT 1 FROM (${set}) v WHERE ${predicate})`;
    }
    params.push(value);
    return `EXISTS (SELECT 1 FROM (${set}) v WHERE ${comparable} ${condition.op === 'gte' ? '>=' : '<='} ?)`;
  }
  if (numeric) {
    const lower = exactPositiveDecimalPredicate('v.value', '>=', value, params);
    const upper = exactPositiveDecimalPredicate('v.value', '<=', value2, params);
    return `EXISTS (SELECT 1 FROM (${set}) v WHERE ${lower} AND ${upper})`;
  }
  params.push(value, value2);
  return `EXISTS (SELECT 1 FROM (${set}) v WHERE ${comparable} >= ? AND ${comparable} <= ?)`;
}

function parseSearchAmountCandidate(raw: string): string | null {
  const cleaned = raw.trim().replace(/[,，\s]/g, '').replace(/^[¥￥$€£+-]+/, '');
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) return null;
  try {
    const key = decimalComparisonKey(cleaned);
    return key.sign > 0 ? cleaned : null;
  } catch {
    return null;
  }
}

export function transactionBrowseFilter(input: TransactionBrowseInput, includeCursor: boolean): SqlFilter {
  const clauses = ['t.is_deleted = 0'];
  const params: SqlParam[] = [];
  if (input.recordState !== 'all') {
    clauses.push(recordStatePredicateSql('t.', input.recordState ?? 'active', params));
  }
  if (input.from) {
    clauses.push(`${TRANSACTION_REPORT_DATE_SQL} >= ?`);
    params.push(input.from);
  }
  if (input.to) {
    clauses.push(`${TRANSACTION_REPORT_DATE_SQL} <= ?`);
    params.push(input.to);
  }
  if (input.type) {
    clauses.push('t.type = ?');
    params.push(input.type);
  }
  if (input.excludeTypes?.length) {
    clauses.push(`t.type NOT IN (${input.excludeTypes.map(() => '?').join(', ')})`);
    params.push(...input.excludeTypes);
  }
  if (input.category) {
    clauses.push(`EXISTS (SELECT 1 FROM (${transactionValueSetSql('category')}) cv
      WHERE cv.value = ?)`);
    params.push(input.category);
  }
  if (input.parentCategory) {
    clauses.push(`EXISTS (SELECT 1 FROM (${transactionValueSetSql('parentCategory')}) cv
      WHERE cv.value = ?)`);
    params.push(input.parentCategory);
  }
  if (input.accountId) {
    clauses.push('(t.account_id = ? OR t.transfer_account_id = ?)');
    params.push(input.accountId, input.accountId);
  }
  if (input.payeeId) {
    clauses.push('t.payee_id = ?');
    params.push(input.payeeId);
  }
  if (input.tagId) {
    clauses.push(`EXISTS (SELECT 1 FROM json_each(COALESCE(t.tag_ids, '[]')) tag WHERE tag.value = ?)`);
    params.push(input.tagId);
  }
  if (input.status) {
    clauses.push(`${TRANSACTION_RECONCILIATION_STATUS_SQL} = ?`);
    params.push(input.status);
  }
  if (input.amountMin?.trim()) {
    clauses.push(exactPositiveDecimalPredicate('t.amount', '>=', input.amountMin.trim(), params));
  }
  if (input.amountMax?.trim()) {
    clauses.push(exactPositiveDecimalPredicate('t.amount', '<=', input.amountMax.trim(), params));
  }
  const search = input.search?.trim().toLowerCase();
  if (search) {
    const like = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    const amountCandidate = parseSearchAmountCandidate(search);
    const amountLike = amountCandidate
      ? `%${amountCandidate.replace(/[\\%_]/g, '\\$&')}%`
      : like;
    const searchClauses = [
      `LOWER(COALESCE(t.description, '')) LIKE ? ESCAPE '\\'`,
      `LOWER(COALESCE(t.merchant, '')) LIKE ? ESCAPE '\\'`,
      `LOWER(COALESCE(t.note, '')) LIKE ? ESCAPE '\\'`,
      `COALESCE(t.amount, '') LIKE ? ESCAPE '\\'`,
      `COALESCE(t.transfer_amount, '') LIKE ? ESCAPE '\\'`,
      `COALESCE(t.gross_amount, '') LIKE ? ESCAPE '\\'`,
      `EXISTS (SELECT 1 FROM payees p WHERE p.id = t.payee_id AND p.is_deleted = 0 AND LOWER(p.name) LIKE ? ESCAPE '\\')`,
      `EXISTS (SELECT 1 FROM transaction_locations l WHERE l.id = t.location_id AND l.is_deleted = 0
        AND (LOWER(l.name) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(l.address, '')) LIKE ? ESCAPE '\\'))`,
      `EXISTS (
        SELECT 1 FROM json_each(COALESCE(t.tag_ids, '[]')) j
        JOIN transaction_tags tag ON tag.id = j.value AND tag.is_deleted = 0
        WHERE LOWER(COALESCE(tag.group_name || ' ', '') || tag.name) LIKE ? ESCAPE '\\'
      )`,
    ];
    params.push(like, like, like, amountLike, amountLike, amountLike, like, like, like, like);
    if (amountCandidate) {
      searchClauses.push(exactPositiveDecimalPredicate('t.amount', '=', amountCandidate, params));
      searchClauses.push(`(t.transfer_amount IS NOT NULL AND ${exactPositiveDecimalPredicate('t.transfer_amount', '=', amountCandidate, params)})`);
      searchClauses.push(`(t.gross_amount IS NOT NULL AND ${exactPositiveDecimalPredicate('t.gross_amount', '=', amountCandidate, params)})`);
    }
    clauses.push(`(${searchClauses.join(' OR ')})`);
  }
  const groups = input.advanced?.groups
    .map((group) => group.conditions.filter((condition) => condition.field && condition.op))
    .filter((conditions) => conditions.length);
  if (groups?.length) {
    const groupSql = groups.map((conditions) =>
      `(${conditions.map((condition) => transactionConditionSql(condition, params)).join(' AND ')})`);
    clauses.push(`(${groupSql.join(' OR ')})`);
  }
  if (includeCursor && input.cursor) {
    clauses.push(`(${TRANSACTION_BROWSE_SORT_KEY_SQL} < ? OR (${TRANSACTION_BROWSE_SORT_KEY_SQL} = ? AND t.id < ?))`);
    params.push(input.cursor.value as SqlParam, input.cursor.value as SqlParam, input.cursor.id);
  }
  return { clauses, params };
}

