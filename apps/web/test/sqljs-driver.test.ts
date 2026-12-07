import { describe, expect, it, vi } from 'vitest';
import { D, newId, type Transaction } from '@zichan/core';
import {
  assertCurrentSchema,
  createLedgerStore,
  CURRENT_SCHEMA_NAME,
  CURRENT_SCHEMA_VERSION,
  runMigrations,
  saveTransaction,
} from '@zichan/db';
import { createLogger, nullSink } from '@zichan/logger';
import { SqlJsDriver, SqlJsPersistenceError } from '../src/db/sqljs-driver.js';

const log = createLogger({ level: 'error', sinks: [nullSink()] });

function base() {
  return { id: newId(), createdAt: '', updatedAt: '', version: 1, isDeleted: false };
}

function transaction(id: string, amount: string): Transaction {
  return {
    ...base(),
    id,
    date: '2026-08-01',
    type: 'expense',
    category: 'food',
    amount,
    assetId: 'CNY',
    accountId: 'bank',
    recordState: 'active',
    reportingTreatment: 'ordinary',
  } as Transaction;
}

describe('SqlJsDriver', () => {
  it('upgrades persisted schema 128 without losing location metadata or lifecycle amounts', async () => {
    let bytes: Uint8Array | null = null;
    const previous = await SqlJsDriver.open(null, (value) => { bytes = value; });
    await runMigrations(previous, log);
    await previous.run("INSERT INTO fixed_assets (id, name, storage_location_id, is_deleted, version) VALUES ('kept', '净水器', 'kitchen', 0, 1)");
    await previous.run("INSERT INTO fixed_asset_events (id, fixed_asset_id, type, date, amount_base, is_deleted, version) VALUES ('purchase', 'kept', 'purchase', '2026-01-01', '100', 0, 1)");
    await previous.exec('ALTER TABLE fixed_asset_events DROP COLUMN operating_cost_json');
    await previous.exec('DROP TABLE calendar_occurrence_states');
    await previous.exec('DROP TABLE calendar_entries');
    await previous.exec('ALTER TABLE settings DROP COLUMN calendar_preferences_json');
    await previous.exec('ALTER TABLE transactions DROP COLUMN order_number');
    await previous.exec('ALTER TABLE transactions DROP COLUMN tracking_number');
    for (const column of ['invoice_number', 'invoice_code', 'invoice_date', 'amount_expression', 'gross_amount', 'subsidy_amount']) await previous.exec(`ALTER TABLE transactions DROP COLUMN ${column}`);
    await previous.exec('ALTER TABLE fixed_asset_events DROP COLUMN amount_expression');
    await previous.exec('ALTER TABLE fixed_asset_consumables DROP COLUMN amount_expression');
    await previous.exec('ALTER TABLE game_records DROP COLUMN settlement_amount_expression');
    await previous.exec('ALTER TABLE game_records DROP COLUMN fee_amount_expression');
    await previous.run("UPDATE schema_migrations SET version = 128, name = 'current_schema_2026_11_16_fixed_workspace'");
    await previous.close();
    const driver = await SqlJsDriver.open(bytes);
    try {
      expect(await runMigrations(driver, log)).toBe(1);
      expect(await driver.all('SELECT storage_location_id FROM fixed_assets')).toEqual([{ storage_location_id: 'kitchen' }]);
      expect(await driver.all('SELECT amount_base, operating_cost_json FROM fixed_asset_events')).toEqual([{ amount_base: '100', operating_cost_json: null }]);
      expect(await runMigrations(driver, log)).toBe(0);
    } finally { await driver.close(); }
  });
  it('upgrades a persisted schema 127 inventory in real sql.js without resetting data', async () => {
    let snapshot: Uint8Array | null = null;
    const previous = await SqlJsDriver.open(null, (bytes) => { snapshot = bytes; });
    await runMigrations(previous, log);
    await previous.run("INSERT INTO fixed_assets (id, name, is_deleted, version) VALUES ('kept', '厨房咖啡机', 0, 1)");
    await previous.exec('ALTER TABLE settings DROP COLUMN fixed_asset_workspace_json');
    await previous.exec('DROP TABLE calendar_occurrence_states');
    await previous.exec('DROP TABLE calendar_entries');
    await previous.exec('ALTER TABLE settings DROP COLUMN calendar_preferences_json');
    await previous.exec('ALTER TABLE transactions DROP COLUMN order_number');
    await previous.exec('ALTER TABLE transactions DROP COLUMN tracking_number');
    for (const column of ['invoice_number', 'invoice_code', 'invoice_date', 'amount_expression', 'gross_amount', 'subsidy_amount']) await previous.exec(`ALTER TABLE transactions DROP COLUMN ${column}`);
    await previous.exec('ALTER TABLE fixed_asset_events DROP COLUMN amount_expression');
    await previous.exec('ALTER TABLE fixed_asset_consumables DROP COLUMN amount_expression');
    await previous.exec('ALTER TABLE game_records DROP COLUMN settlement_amount_expression');
    await previous.exec('ALTER TABLE game_records DROP COLUMN fee_amount_expression');
    await previous.exec('ALTER TABLE fixed_asset_events DROP COLUMN operating_cost_json');
    for (const column of ['purchase_date_precision', 'storage_location_id', 'location_moves_json', 'return_deadline', 'price_protection_deadline', 'maintenance_due_date', 'maintenance_interval_days', 'reminder_days_before']) await previous.exec(`ALTER TABLE fixed_assets DROP COLUMN ${column}`);
    await previous.run("UPDATE schema_migrations SET version = 127, name = 'current_schema_2026_10_05_consumable_merchant'");
    await previous.close();
    const driver = await SqlJsDriver.open(snapshot);
    try {
      expect(await runMigrations(driver, log)).toBe(1);
      await assertCurrentSchema(driver);
      expect(await driver.all('SELECT id, name, storage_location_id FROM fixed_assets')).toEqual([{ id: 'kept', name: '厨房咖啡机', storage_location_id: null }]);
      expect(await runMigrations(driver, log)).toBe(0);
    } finally { await driver.close(); }
  });
  it('runs schema 116 and the exact-money Dashboard SQL contract in real sql.js', async () => {
    const driver = await SqlJsDriver.open(null);
    expect(await runMigrations(driver, log)).toBe(1);
    await expect(assertCurrentSchema(driver)).resolves.toBeUndefined();
    expect(await driver.all('SELECT version, name FROM schema_migrations')).toEqual([{
      version: CURRENT_SCHEMA_VERSION,
      name: CURRENT_SCHEMA_NAME,
    }]);

    const store = await createLedgerStore(driver, { logger: log });
    await store.assets.put({
      ...base(), id: 'CNY', code: 'CNY', name: '人民币', type: 'fiat', decimals: 2, isActive: true,
    } as never);
    await store.accounts.put({
      ...base(), id: 'bank', name: 'Bank', kind: 'bank', isActive: true,
    } as never);
    await store.categories.put({
      ...base(), id: 'expense-root', name: '支出', type: 'expense', isActive: true,
    } as never);
    await store.categories.put({
      ...base(), id: 'food', name: '餐饮', type: 'expense', parentId: 'expense-root', isActive: true,
    } as never);
    await saveTransaction(store, transaction('amount-low', '9007199254740992.01'));
    await saveTransaction(store, transaction('amount-fixed', '9007199254740992.02'));
    await saveTransaction(store, transaction('amount-exponent', '9.00719925474099202e+15'));

    const exact = await store.transactionBrowsePage({
      advanced: { groups: [{ conditions: [{
        field: 'amount', op: 'eq', value: '09007199254740992.0200',
      }] }] },
    });
    expect(new Set(exact.transactions.map((row) => row.id))).toEqual(
      new Set(['amount-fixed', 'amount-exponent']),
    );

    const dashboard = await store.dashboardTransactionReadModel({ activityLimit: 2 });
    const amounts = dashboard.balanceAggregates.find((row) => row.assetId === 'CNY')?.amounts ?? [];
    expect([...amounts].sort()).toEqual([
      '-9007199254740992.01',
      '-9007199254740992.02',
      '-9007199254740992.02',
    ].sort());
    expect(amounts.reduce((total, amount) => total.plus(amount), D(0)).toString())
      .toBe('-27021597764222976.05');
    expect(dashboard.reportAggregates.flatMap((row) => row.amounts).sort()).toEqual([
      '9007199254740992.01',
      '9007199254740992.02',
      '9007199254740992.02',
    ].sort());
    expect(dashboard.recentTransactions).toHaveLength(2);
    await store.close();
  });

  it('serializes root operations around a rolled-back transaction', async () => {
    const driver = await SqlJsDriver.open(null);
    await driver.exec('CREATE TABLE entries (value TEXT NOT NULL)');
    let releaseFailure!: () => void;
    let markFailureReady!: () => void;
    const failureMayContinue = new Promise<void>((resolve) => { releaseFailure = resolve; });
    const failureReady = new Promise<void>((resolve) => { markFailureReady = resolve; });

    const failed = driver.transaction(async (transaction) => {
      await transaction.run('INSERT INTO entries(value) VALUES (?)', ['will roll back']);
      markFailureReady();
      await failureMayContinue;
      throw new Error('planned rollback');
    }).catch((error: unknown) => error);
    await failureReady;
    let outsideWriteFinished = false;
    const outsideWrite = driver.run('INSERT INTO entries(value) VALUES (?)', ['must survive'])
      .then(() => { outsideWriteFinished = true; });
    await Promise.resolve();
    expect(outsideWriteFinished).toBe(false);

    releaseFailure();
    expect(await failed).toBeInstanceOf(Error);
    await outsideWrite;
    expect(await driver.all<{ value: string }>('SELECT value FROM entries')).toEqual([{ value: 'must survive' }]);
    await driver.close();
  });

  it('exports browser snapshots only after a transaction commits', async () => {
    const snapshots: Uint8Array[] = [];
    const driver = await SqlJsDriver.open(null, (bytes) => snapshots.push(bytes.slice()));
    await driver.exec('CREATE TABLE entries (value TEXT NOT NULL)');
    expect(snapshots).toHaveLength(1);

    let releaseCommit!: () => void;
    let markWriteReady!: () => void;
    const commitMayContinue = new Promise<void>((resolve) => { releaseCommit = resolve; });
    const writeReady = new Promise<void>((resolve) => { markWriteReady = resolve; });
    const transaction = driver.transaction(async (scope) => {
      await scope.run('INSERT INTO entries(value) VALUES (?)', ['committed']);
      markWriteReady();
      await commitMayContinue;
    });
    await writeReady;
    expect(snapshots).toHaveLength(1);

    releaseCommit();
    await transaction;
    expect(snapshots).toHaveLength(2);

    const committed = await SqlJsDriver.open(snapshots[1]);
    expect(await committed.all('SELECT value FROM entries')).toEqual([{ value: 'committed' }]);
    await committed.close();

    await driver.run('INSERT INTO entries(value) VALUES (?)', ['later']);
    expect(snapshots).toHaveLength(3);
    const reopened = await SqlJsDriver.open(snapshots[2]);
    expect(await reopened.all('SELECT value FROM entries ORDER BY rowid')).toEqual([
      { value: 'committed' }, { value: 'later' },
    ]);
    await reopened.close();
    await driver.close();
  });

  it('waits for each asynchronous IndexedDB write before starting the next root operation', async () => {
    let releaseFirstPersist!: () => void;
    let markFirstPersistStarted!: () => void;
    const firstPersistMayFinish = new Promise<void>((resolve) => { releaseFirstPersist = resolve; });
    const firstPersistStarted = new Promise<void>((resolve) => { markFirstPersistStarted = resolve; });
    let persistCalls = 0;
    let activePersists = 0;
    let maxActivePersists = 0;
    const driver = await SqlJsDriver.open(null, async () => {
      persistCalls += 1;
      activePersists += 1;
      maxActivePersists = Math.max(maxActivePersists, activePersists);
      if (persistCalls === 1) {
        markFirstPersistStarted();
        await firstPersistMayFinish;
      }
      activePersists -= 1;
    });

    const create = driver.exec('CREATE TABLE entries (value TEXT NOT NULL)');
    await firstPersistStarted;
    let insertFinished = false;
    const insert = driver.run('INSERT INTO entries(value) VALUES (?)', ['newest'])
      .then(() => { insertFinished = true; });
    await Promise.resolve();
    expect(insertFinished).toBe(false);

    releaseFirstPersist();
    await Promise.all([create, insert]);
    expect(persistCalls).toBe(2);
    expect(maxActivePersists).toBe(1);
    await driver.close();
  });

  it.each(['transaction', 'direct write'] as const)('fails closed after a %s snapshot write fails', async (mode) => {
    let persisted: Uint8Array | null = null;
    let rejectNextSave = false;
    let saveAttempts = 0;
    const driver = await SqlJsDriver.open(null, (bytes) => {
      saveAttempts += 1;
      if (rejectNextSave) throw new Error('IndexedDB quota exceeded');
      persisted = bytes.slice();
    });
    await driver.exec('CREATE TABLE entries (value TEXT NOT NULL)');
    await driver.run('INSERT INTO entries(value) VALUES (?)', ['saved']);
    rejectNextSave = true;

    const write = mode === 'transaction'
      ? driver.transaction(async (scope) => scope.run('INSERT INTO entries(value) VALUES (?)', ['unsaved']))
      : driver.run('INSERT INTO entries(value) VALUES (?)', ['unsaved']);
    await expect(write).rejects.toBeInstanceOf(SqlJsPersistenceError);
    const attemptsAfterFailure = saveAttempts;

    await expect(driver.all('SELECT value FROM entries')).rejects.toThrow('重新打开');
    await expect(driver.run('INSERT INTO entries(value) VALUES (?)', ['later'])).rejects.toThrow('重新打开');
    await expect(driver.transaction(async () => { throw new Error('must not run'); })).rejects.toThrow('重新打开');
    await driver.close();
    expect(saveAttempts).toBe(attemptsAfterFailure);

    const reopened = await SqlJsDriver.open(persisted);
    expect(await reopened.all('SELECT value FROM entries')).toEqual([{ value: 'saved' }]);
    await reopened.close();
  });

  it('releases its browser lifetime lock exactly once when closed', async () => {
    const onClose = vi.fn().mockResolvedValue(undefined);
    const driver = await SqlJsDriver.open(null, undefined, onClose);
    await driver.close();
    await driver.close();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not rewrite a rejected legacy snapshot after read-only schema inspection', async () => {
    const legacySnapshots: Uint8Array[] = [];
    const legacy = await SqlJsDriver.open(null, (bytes) => legacySnapshots.push(bytes.slice()));
    await legacy.exec('CREATE TABLE legacy_assets (id TEXT PRIMARY KEY, amount TEXT NOT NULL)');
    await legacy.run('INSERT INTO legacy_assets (id, amount) VALUES (?, ?)', ['old', '123.45']);
    await legacy.close();
    const original = legacySnapshots.at(-1)!;

    const rejectedWrites: Uint8Array[] = [];
    const rejected = await SqlJsDriver.open(original, (bytes) => rejectedWrites.push(bytes.slice()));
    await expect(createLedgerStore(rejected, { logger: log })).rejects.toThrow('重置本地开发数据');
    await rejected.close();

    expect(rejectedWrites).toHaveLength(0);
  });

  it('keeps installInitialSnapshot atomic on non-empty databases while replaceWithSnapshot catches up stale caches', async () => {
    let snapshotBytes: Uint8Array | undefined;
    const freshDriver = await SqlJsDriver.open(null, (bytes) => { snapshotBytes = bytes.slice(); });
    const freshStore = await createLedgerStore(freshDriver, { logger: log });
    await freshStore.assets.put({
      id: 'asset-fresh', createdAt: '', updatedAt: '', version: 1, isDeleted: false,
      code: 'USD', name: 'US Dollar', type: 'fiat', decimals: 2, isActive: true,
    });
    await freshStore.close();
    expect(snapshotBytes).toBeDefined();

    const staleDriver = await SqlJsDriver.open(null);
    const staleStore = await createLedgerStore(staleDriver, { logger: log });
    await staleStore.assets.put({
      id: 'asset-stale', createdAt: '', updatedAt: '', version: 1, isDeleted: false,
      code: 'OLD', name: 'Old', type: 'fiat', decimals: 2, isActive: true,
    });

    expect(await staleStore.installInitialSnapshot(snapshotBytes!)).toBe(false);
    expect(await staleStore.assets.get('asset-stale')).not.toBeNull();

    expect(await staleStore.replaceWithSnapshot(snapshotBytes!)).toBe(true);
    expect(await staleStore.assets.get('asset-stale')).toBeNull();
    expect((await staleStore.assets.get('asset-fresh'))?.code).toBe('USD');
    await staleStore.close();
  });
});
