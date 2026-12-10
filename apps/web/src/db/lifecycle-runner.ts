import type { LedgerKind } from '@zichan/core';
import { runDueScheduledTransactions, type SqlLedgerStore } from '@zichan/db';
import { suspendAutomaticBackups, type AutomaticBackupSuspension } from './backups.js';

const storeCloseFlights = new WeakMap<object, Promise<void>>();

type ClosableStore = Pick<SqlLedgerStore, 'close'>;
export type LifecycleErrorReporter = (message: string, detail: unknown) => void;

export type VoidSingleFlight = (task: () => Promise<void>) => Promise<void>;

/** Start the task synchronously and return the same Promise to every concurrent caller. */
export function createVoidSingleFlight(): VoidSingleFlight {
  let active: Promise<void> | null = null;
  return (task) => {
    if (active) return active;
    let flight: Promise<void>;
    try {
      flight = Promise.resolve(task());
    } catch (error) {
      flight = Promise.reject(error);
    }
    active = flight;
    void flight.then(
      () => { if (active === flight) active = null; },
      () => { if (active === flight) active = null; },
    );
    return flight;
  };
}

export async function closeStoreWhenCancelled(
  store: Pick<SqlLedgerStore, 'close'>,
  isCancelled: () => boolean,
): Promise<boolean> {
  if (!isCancelled()) return false;
  await closeStoreOnce(store);
  return true;
}

/** Await one shared close flight so retry cannot race a still-open SQLite connection. */
export function closeStoreOnce(store: Pick<SqlLedgerStore, 'close'>): Promise<void> {
  const existing = storeCloseFlights.get(store);
  if (existing) return existing;
  const flight = Promise.resolve().then(() => store.close()).catch((error) => {
    storeCloseFlights.delete(store);
    throw error;
  });
  storeCloseFlights.set(store, flight);
  return flight;
}

async function closeUniqueStores(stores: Array<ClosableStore | null | undefined>): Promise<void> {
  const unique = [...new Set(stores.filter((value): value is ClosableStore => !!value))];
  for (const current of unique) await closeStoreOnce(current);
}

/** Close every live ledger and clear published references before the key vault is locked. */
export async function closeStoresBeforeStorageLock(
  stores: Array<ClosableStore | null | undefined>,
  clearStores: () => void,
  lockStorage: () => Promise<void>,
): Promise<void> {
  await closeUniqueStores(stores);
  clearStores();
  await lockStorage();
}

export interface ResetStoreLifecycleOptions {
  stores: Array<ClosableStore | null | undefined>;
  clearStores: () => void;
  lockStorage: () => Promise<void>;
  resetPlatform: () => Promise<void>;
  suspendBackups?: () => AutomaticBackupSuspension;
}

/**
 * Pause and drain automatic backups before closing SQLite and deleting platform data.
 * A successful reset intentionally leaves backups paused until the document reloads.
 */
export async function resetStoreLifecycle(options: ResetStoreLifecycleOptions): Promise<void> {
  const suspension = (options.suspendBackups ?? suspendAutomaticBackups)();
  try {
    await suspension.drain();
    await closeUniqueStores(options.stores);
    options.clearStores();
    await options.lockStorage();
    await options.resetPlatform();
  } catch (error) {
    suspension.resume();
    throw error;
  }
}

export async function refreshLedgerKindSafely(
  store: Pick<SqlLedgerStore, 'settings'>,
  apply: (kind: LedgerKind) => void,
  report: LifecycleErrorReporter = (message, detail) => console.warn(message, detail),
): Promise<void> {
  try {
    const settings = await store.settings.list({ limit: 1 });
    apply(settings[0]?.ledgerKind === 'demo' ? 'demo' : 'personal');
  } catch (error) {
    report('setting subscription refresh failed', error);
  }
}

export async function runScheduledTransactionsSafely(
  store: SqlLedgerStore,
  onChanged: () => void,
  execute: typeof runDueScheduledTransactions = runDueScheduledTransactions,
  report: LifecycleErrorReporter = (message, detail) => console.warn(message, detail),
): Promise<void> {
  try {
    const result = await execute(store);
    if (result.created || result.skipped || result.failed) onChanged();
    if (result.errors.length) report('scheduled transaction execution failed', result.errors);
  } catch (error) {
    report('scheduled transaction execution rejected', error);
  }
}

