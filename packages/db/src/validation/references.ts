import {
  type BaseEntity,
} from '@zichan/core';
import type { SqlDriver } from '../driver.js';
import { TABLES } from '../tables.js';
import { activeCount, arrayReferenceCount, attachmentReferenceCount, fail, scalarCount } from './helpers.js';

export async function categoryReferenceCount(driver: SqlDriver, id: string): Promise<number> {
  return scalarCount(driver, `
    SELECT
      (SELECT COUNT(*) FROM categories WHERE parent_id = ? AND is_deleted = 0)
      + (SELECT COUNT(*) FROM transactions WHERE category = ? AND is_deleted = 0)
      + (SELECT COUNT(*) FROM transaction_splits WHERE category = ? AND is_deleted = 0)
      + (SELECT COUNT(*) FROM refund_allocations WHERE category_id = ? AND is_deleted = 0)
      + (SELECT COUNT(*) FROM budget_categories WHERE category = ? AND is_deleted = 0)
      + (SELECT COUNT(*) FROM scheduled_transactions WHERE category = ? AND is_deleted = 0)
      + (SELECT COUNT(*) FROM transaction_templates WHERE category = ? AND is_deleted = 0)
      + (SELECT COUNT(*) FROM payees WHERE default_category = ? AND is_deleted = 0)
      AS count
  `, [id, id, id, id, id, id, id, id]);
}

export async function assetReferenceCount(driver: SqlDriver, id: string): Promise<number> {
  const counts = await Promise.all([
    activeCount(driver, 'settings', `
      base_currency_asset_id = ? OR transaction_default_asset_id = ? OR investment_cost_asset_id = ?
      OR fixed_asset_default_currency_asset_id = ? OR game_default_settlement_asset_id = ?
    `, [id, id, id, id, id]),
    activeCount(driver, 'transactions', 'asset_id = ? OR transfer_asset_id = ? OR refund_applied_asset_id = ?', [id, id, id]),
    activeCount(driver, 'conversion_chains', 'base_currency_asset_id = ? OR final_asset_id = ?', [id, id]),
    scalarCount(driver, `
      SELECT COUNT(*) AS count
      FROM conversion_steps s
      JOIN conversion_chains c ON c.id = s.chain_id
      WHERE c.is_deleted = 0 AND (s.from_asset_id = ? OR s.to_asset_id = ?)
    `, [id, id]),
    activeCount(driver, 'lots', 'asset_id = ? OR base_currency_asset_id = ? OR native_cost_asset_id = ?', [id, id, id]),
    activeCount(driver, 'price_marks', 'asset_id = ? OR quote_asset_id = ?', [id, id]),
    activeCount(driver, 'dca_plans', 'target_asset_id = ? OR base_currency_asset_id = ?', [id, id]),
    activeCount(driver, 'dca_executions', 'base_currency_asset_id = ? OR final_asset_id = ?', [id, id]),
    activeCount(driver, 'game_records', 'settlement_asset_id = ? OR fee_asset_id = ?', [id, id]),
    activeCount(driver, 'game_cashflow_links', 'source_asset_id = ?', [id]),
    activeCount(driver, 'fixed_assets', 'base_currency_asset_id = ?', [id]),
    activeCount(driver, 'fixed_asset_cashflow_links', 'source_asset_id = ? OR base_asset_id = ?', [id, id]),
    activeCount(driver, 'budget_categories', 'asset_id = ?', [id]),
    activeCount(driver, 'scheduled_transactions', 'asset_id = ? OR transfer_asset_id = ?', [id, id]),
    activeCount(driver, 'accounts', 'opening_asset_id = ?', [id]),
    activeCount(driver, 'transaction_templates', 'asset_id = ?', [id]),
    activeCount(driver, 'reconciliation_sessions', 'asset_id = ?', [id]),
    activeCount(driver, 'reconciliation_items', 'asset_id = ?', [id]),
    attachmentReferenceCount(driver, 'asset', id),
  ]);
  const feeRows = await driver.all<{ fees_json?: string }>(`
    SELECT s.fees_json
    FROM conversion_steps s
    JOIN conversion_chains c ON c.id = s.chain_id
    WHERE c.is_deleted = 0 AND s.fees_json IS NOT NULL
  `);
  const feeReferences = feeRows.reduce((total, row) => {
    try {
      const fees = JSON.parse(String(row.fees_json ?? '[]')) as { assetId?: string }[];
      return total + fees.filter((fee) => fee.assetId === id).length;
    } catch {
      return total;
    }
  }, 0);
  return counts.reduce((total, value) => total + value, feeReferences);
}

export async function accountReferenceCount(driver: SqlDriver, id: string): Promise<number> {
  const counts = await Promise.all([
    activeCount(driver, 'settings', 'expense_default_account_id = ? OR income_default_account_id = ?', [id, id]),
    activeCount(driver, 'transactions', 'account_id = ? OR transfer_account_id = ?', [id, id]),
    scalarCount(driver, `
      SELECT COUNT(*) AS count
      FROM conversion_steps s
      JOIN conversion_chains c ON c.id = s.chain_id
      WHERE c.is_deleted = 0 AND (s.account_from_id = ? OR s.account_to_id = ?)
    `, [id, id]),
    activeCount(driver, 'payees', 'default_account_id = ?', [id]),
    activeCount(driver, 'transaction_templates', 'account_id = ?', [id]),
    activeCount(driver, 'scheduled_transactions', 'account_id = ? OR transfer_account_id = ?', [id, id]),
    activeCount(driver, 'reconciliation_sessions', 'account_id = ?', [id]),
    activeCount(driver, 'reconciliation_items', 'account_id = ?', [id]),
    activeCount(driver, 'game_cashflow_links', 'account_id = ?', [id]),
    attachmentReferenceCount(driver, 'account', id),
  ]);
  const feeRows = await driver.all<{ fees_json?: string }>(`
    SELECT s.fees_json
    FROM conversion_steps s
    JOIN conversion_chains c ON c.id = s.chain_id
    WHERE c.is_deleted = 0 AND s.fees_json IS NOT NULL
  `);
  const feeReferences = feeRows.reduce((total, row) => {
    try {
      const fees = JSON.parse(String(row.fees_json ?? '[]')) as { accountId?: string }[];
      return total + fees.filter((fee) => fee.accountId === id).length;
    } catch {
      return total;
    }
  }, 0);
  return counts.reduce((total, value) => total + value, feeReferences);
}

export async function fixedCategoryReferenceCount(driver: SqlDriver, id: string): Promise<number> {
  return scalarCount(driver, `
    SELECT
      (SELECT COUNT(*) FROM fixed_assets WHERE category_id = ? AND is_deleted = 0)
      + (SELECT COUNT(*) FROM fixed_asset_categories WHERE parent_id = ? AND is_deleted = 0)
      AS count
  `, [id, id]);
}

async function entityReferenceCount(driver: SqlDriver, entityType: string, id: string): Promise<number> {
  switch (entityType) {
    case 'category':
      return categoryReferenceCount(driver, id);
    case 'asset':
      return assetReferenceCount(driver, id);
    case 'account':
      return accountReferenceCount(driver, id);
    case 'fixed_asset_category':
      return fixedCategoryReferenceCount(driver, id);
    case 'transaction_tag':
      return (await arrayReferenceCount(driver, TABLES.transactions, 'tagIds', id))
        + (await arrayReferenceCount(driver, TABLES.transactionTemplates, 'tagIds', id));
    case 'transaction_location':
      return (await activeCount(driver, 'transactions', 'location_id = ?', [id]))
        + (await activeCount(driver, 'transaction_templates', 'location_id = ?', [id]));
    case 'payee':
      return (await activeCount(driver, 'transactions', 'payee_id = ?', [id]))
        + (await activeCount(driver, 'scheduled_transactions', 'payee_id = ?', [id]))
        + (await activeCount(driver, 'transaction_templates', 'payee_id = ?', [id]));
    case 'transaction':
      return (await activeCount(driver, 'transactions', 'refund_for_id = ?', [id]))
        + (await activeCount(driver, 'refund_allocations', 'source_transaction_id = ? OR refund_transaction_id = ?', [id, id]))
        + (await activeCount(driver, 'scheduled_executions', 'transaction_id = ?', [id]))
        + (await activeCount(driver, 'reconciliation_items', 'transaction_id = ?', [id]))
        + (await activeCount(driver, 'game_cashflow_links', 'transaction_id = ?', [id]))
        + (await activeCount(driver, 'fixed_asset_cashflow_links', 'transaction_id = ?', [id]))
        + (await activeCount(driver, 'reconciliation_sessions', 'adjustment_transaction_id = ?', [id]))
        + (await attachmentReferenceCount(driver, 'transaction', id));
    case 'conversion_chain':
      return (await activeCount(driver, 'lots', 'source_chain_id = ?', [id]))
        + (await activeCount(driver, 'lot_consumptions', 'sell_chain_id = ?', [id]))
        + (await activeCount(driver, 'dca_executions', 'chain_id = ?', [id]))
        + (await attachmentReferenceCount(driver, 'conversion_chain', id));
    case 'lot':
      return activeCount(driver, 'lot_consumptions', 'lot_id = ?', [id]);
    case 'dca_plan':
      return activeCount(driver, 'dca_executions', 'plan_id = ?', [id]);
    case 'dca_execution':
      return (await activeCount(driver, 'conversion_chains', 'related_dca_execution_id = ?', [id]))
        + (await activeCount(driver, 'lots', 'source_dca_execution_id = ?', [id]));
    case 'game':
      return (await activeCount(driver, 'game_accounts', 'game_id = ?', [id]))
        + (await activeCount(driver, 'game_seasons', 'game_id = ?', [id]))
        + (await activeCount(driver, 'game_records', 'game_id = ?', [id]))
        + (await attachmentReferenceCount(driver, 'game', id));
    case 'game_account':
      return (await activeCount(driver, 'game_records', 'game_account_id = ?', [id]))
        + (await attachmentReferenceCount(driver, 'game_account', id));
    case 'game_season':
      return activeCount(driver, 'game_records', 'season_id = ?', [id]);
    case 'game_record':
      return (await activeCount(driver, 'game_cashflow_links', 'game_record_id = ?', [id]))
        + (await attachmentReferenceCount(driver, 'game_record', id));
    case 'fixed_asset':
      return (await activeCount(driver, 'fixed_asset_events', 'fixed_asset_id = ?', [id]))
        + (await activeCount(driver, 'fixed_asset_events', 'host_asset_id = ?', [id]))
        + (await activeCount(driver, 'fixed_assets', 'bundled_from_asset_id = ?', [id]))
        + (await activeCount(driver, 'fixed_asset_cashflow_links', 'fixed_asset_id = ?', [id]))
        + (await activeCount(driver, 'fixed_asset_usage_metrics', 'fixed_asset_id = ?', [id]))
        + (await activeCount(driver, 'fixed_asset_usage_logs', 'fixed_asset_id = ?', [id]))
        + (await activeCount(driver, 'fixed_asset_consumables', 'fixed_asset_id = ?', [id]))
        + (await activeCount(driver, 'fixed_asset_goals', 'fixed_asset_id = ?', [id]))
        + (await attachmentReferenceCount(driver, 'fixed_asset', id));
    case 'fixed_asset_event':
      return (await activeCount(driver, 'fixed_asset_cashflow_links', "source_type = 'event' AND source_id = ?", [id]))
        + (await activeCount(driver, 'fixed_asset_events', 'parent_sale_event_id = ?', [id]))
        + (await attachmentReferenceCount(driver, 'fixed_asset_event', id));
    case 'fixed_asset_consumable':
      return (await activeCount(driver, 'fixed_asset_cashflow_links', "source_type = 'consumable' AND source_id = ?", [id]))
        + (await attachmentReferenceCount(driver, 'fixed_asset_consumable', id));
    case 'fixed_asset_usage_metric':
      return (await activeCount(driver, 'fixed_asset_usage_logs', 'metric_id = ?', [id]))
        + (await activeCount(driver, 'fixed_asset_consumables', 'usage_metric_id = ?', [id]))
        + (await activeCount(driver, 'fixed_asset_goals', 'metric_id = ?', [id]));
    case 'fixed_asset_usage_log':
      return attachmentReferenceCount(driver, 'fixed_asset_usage_log', id);
    case 'price_mark':
      return attachmentReferenceCount(driver, 'price_mark', id);
    case 'scheduled_transaction':
      return activeCount(driver, 'scheduled_executions', 'schedule_id = ?', [id]);
    case 'scheduled_execution':
      return activeCount(driver, 'transactions', 'scheduled_execution_id = ?', [id]);
    case 'reconciliation_session':
      return activeCount(
        driver,
        'transactions',
        "reconciliation_session_id = ? AND (record_state IS NULL OR record_state != 'voided')",
        [id],
      );
    case 'setting':
      return 1;
    default:
      return 0;
  }
}

function entityDeleteLabel(entityType: string): string {
  const labels: Record<string, string> = {
    category: '分类',
    asset: '资产',
    account: '账户',
    fixed_asset_category: '物品分类',
    transaction_tag: '标签',
    transaction_location: '地点',
    payee: '商户',
    transaction: '流水',
    conversion_chain: '资产转换',
    lot: '持仓批次',
    dca_plan: '定投计划',
    dca_execution: '定投执行',
    game: '游戏',
    game_account: '游戏账号',
    game_season: '赛季',
    game_record: '游戏记录',
    fixed_asset: '物品资产',
    fixed_asset_event: '物品事件',
    fixed_asset_consumable: '耗材记录',
    fixed_asset_usage_metric: '使用指标',
    fixed_asset_usage_log: '使用记录',
    price_mark: '价格记录',
    scheduled_transaction: '定期交易',
    scheduled_execution: '定期执行',
    reconciliation_session: '对账批次',
    setting: '账本设置',
  };
  return labels[entityType] ?? entityType;
}


export async function validateEntityDelete<T extends BaseEntity>(
  driver: SqlDriver,
  entityType: string,
  current: T,
): Promise<void> {
  const references = await entityReferenceCount(driver, entityType, current.id);
  if (references > 0) {
    fail(`该${entityDeleteLabel(entityType)}仍有 ${references} 项引用，请使用归档、合并或迁移`);
  }
}

