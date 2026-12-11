import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { LedgerCryptoSession, LedgerKeyEnvelope } from '@zichan/core';
import type { LedgerBackup } from '@zichan/db';
import { openCustodySecret } from './key-custody.js';
import {
  replayLedgerInline,
  type MaterializeWorkerInput,
} from './materializer-worker.js';
import {
  ServerStoreError,
  type StoredCommit,
  type SyncServerStore,
} from './store.js';

/** Pull page size while draining the commit log. */
const PULL_PAGE_SIZE = 200;
const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_MAX_CACHE_ENTRIES = 16;
const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_WORKER_THRESHOLD_COMMITS = 50;

export interface MaterializeSourceOptions {
  store: SyncServerStore;
  custodyKey: Buffer | (() => Buffer);
  serverId: string;
}

export interface MaterializedLedger {
  backup: LedgerBackup;
  commitCount: number;
  ledgerId: string;
  crypto: LedgerCryptoSession;
  /** The account's stored spelling, which is what the blob store namespaces objects under. */
  username: string;
}

export interface LedgerMaterializerOptions {
  maxConcurrent?: number;
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
  /** Minimum commit count to offload replay into a dedicated worker_threads Worker. */
  workerThreshold?: number;
  /** Explicit worker entry; defaults to the dedicated artifact, then the current server bundle. */
  workerPath?: string;
}

interface CacheEntry {
  value: MaterializedLedger;
  expiresAt: number;
}

function resolveDefaultWorkerPath(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, 'materializer-worker.mjs'),
    join(here, '..', 'dist', 'materializer-worker.mjs'),
  ];
  // Containers carry the dedicated worker. A self-contained server or desktop
  // bundle can also enter worker mode without adding files to the update format.
  return candidates.find((candidate) => existsSync(candidate))
    ?? (import.meta.url.endsWith('.mjs') ? fileURLToPath(import.meta.url) : undefined);
}

async function replayInWorker(
  workerPath: string,
  input: MaterializeWorkerInput,
): Promise<MaterializedLedger> {
  return new Promise<MaterializedLedger>((resolve, reject) => {
    const worker = new Worker(workerPath, { workerData: { ...input, zichanMaterializer: true } });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      void worker.terminate().catch(() => undefined);
      fn();
    };
    worker.once('message', (message: { ok: boolean; result?: MaterializedLedger; error?: string }) => {
      if (message?.ok && message.result) {
        finish(() => resolve(message.result!));
      } else {
        finish(() => reject(new Error(message?.error ?? 'Ledger materializer worker failed')));
      }
    });
    worker.once('error', (error) => {
      finish(() => reject(error));
    });
    worker.once('exit', (code) => {
      if (!settled) {
        finish(() => reject(new Error(`Ledger materializer worker exited with code ${code}`)));
      }
    });
  });
}

async function listAllCommits(
  store: SyncServerStore,
  username: string,
): Promise<StoredCommit[]> {
  const all: StoredCommit[] = [];
  let cursor = 0;
  for (;;) {
    const page = await store.listCommits(username, cursor, PULL_PAGE_SIZE);
    all.push(...page.commits);
    if (!page.hasMore || page.commits.length === 0) break;
    cursor = page.nextSeq;
  }
  return all;
}

/**
 * Isolated service for decrypting and replaying a managed account's commits into
 * a throwaway in-memory SQLite ledger. Shared by admin previews and scheduled user
 * reports, with bounded concurrency, single-flight deduplication, optional
 * worker_threads offloading for heavy replays, and a short-lived headSeq-keyed
 * LRU cache so repeated reads do not re-replay unchanged ledgers.
 */
export class LedgerMaterializer {
  private readonly maxConcurrent: number;
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly workerThreshold: number;
  private readonly explicitWorkerPath?: string;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<MaterializedLedger>>();
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private replayCount = 0;
  private workerReplays = 0;
  private inlineReplays = 0;
  private cacheHits = 0;

  constructor(options: LedgerMaterializerOptions = {}) {
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
    this.maxEntries = Math.max(0, options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
    this.ttlMs = Math.max(0, options.ttlMs ?? DEFAULT_CACHE_TTL_MS);
    this.now = options.now ?? (() => Date.now());
    this.workerThreshold = Math.max(0, options.workerThreshold ?? DEFAULT_WORKER_THRESHOLD_COMMITS);
    this.explicitWorkerPath = options.workerPath;
  }

  stats(): {
    active: number;
    queued: number;
    cached: number;
    replays: number;
    workerReplays: number;
    inlineReplays: number;
    cacheHits: number;
  } {
    return {
      active: this.active,
      queued: this.waiters.length,
      cached: this.cache.size,
      replays: this.replayCount,
      workerReplays: this.workerReplays,
      inlineReplays: this.inlineReplays,
      cacheHits: this.cacheHits,
    };
  }

  clear(): void {
    this.cache.clear();
  }

  private async acquire(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    this.active += 1;
  }

  private release(): void {
    this.active -= 1;
    const next = this.waiters.shift();
    if (next) next();
  }

  private readCache(key: string): MaterializedLedger | undefined {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.cache.delete(key);
      return undefined;
    }
    this.cache.delete(key);
    this.cache.set(key, entry);
    this.cacheHits += 1;
    return entry.value;
  }

  private writeCache(key: string, value: MaterializedLedger): void {
    if (this.maxEntries <= 0 || this.ttlMs <= 0) return;
    const now = this.now();
    for (const [existingKey, existing] of this.cache) {
      if (existing.expiresAt <= now) this.cache.delete(existingKey);
    }
    this.cache.delete(key);
    while (this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    this.cache.set(key, { value, expiresAt: now + this.ttlMs });
  }

  async materialize(
    options: MaterializeSourceOptions,
    username: string,
  ): Promise<MaterializedLedger> {
    const { store, serverId } = options;
    const custodyKey = typeof options.custodyKey === 'function' ? options.custodyKey() : options.custodyKey;
    const user = await store.getUser(username);
    if (!user) throw new ServerStoreError('UNKNOWN_USER', 404, '账号不存在');

    const custody = await store.getLedgerProtection(user.username);
    if (custody?.mode !== 'managed' || !custody.sealedSecret) {
      throw new ServerStoreError(
        'NOT_CUSTODIED',
        409,
        '该账号不是托管模式，服务器无法解密',
      );
    }
    const replica = await store.getReplica(user.username);
    if (!replica) {
      throw new ServerStoreError('REPLICA_UNBOUND', 409, '该账号还没有绑定账本');
    }
    const envelope = await store.getKeyEnvelope(user.username, replica.ledgerId);
    if (!envelope) {
      throw new ServerStoreError('ENVELOPE_MISSING', 409, '该账号缺少账本密钥包');
    }

    const cacheKey = [
      serverId,
      store.databaseFile,
      user.username,
      replica.ledgerId,
      replica.streamEpoch,
      String(replica.headSeq),
      String(custody.version),
      String((envelope as Record<string, unknown>)['generation'] ?? ''),
    ].join('\0');

    const cached = this.readCache(cacheKey);
    if (cached) return cached;

    const existingFlight = this.inFlight.get(cacheKey);
    if (existingFlight) return existingFlight;

    const flight = (async (): Promise<MaterializedLedger> => {
      await this.acquire();
      try {
        const afterWait = this.readCache(cacheKey);
        if (afterWait) return afterWait;

        const custodyScope = `${serverId}:${user.accountId}`;
        const secretValue = openCustodySecret(
          custodyKey,
          custodyScope,
          custody.sealedSecret!,
        );
        const rows = await listAllCommits(store, user.username);
        const input: MaterializeWorkerInput = {
          serverId,
          ledgerId: replica.ledgerId,
          username: user.username,
          secretValue,
          envelope: envelope as unknown as LedgerKeyEnvelope,
          rows,
        };

        const workerPath = this.explicitWorkerPath ?? resolveDefaultWorkerPath();
        const useWorker = Boolean(workerPath && existsSync(workerPath) && rows.length >= this.workerThreshold);
        const result = useWorker
          ? await replayInWorker(workerPath!, input)
          : await replayLedgerInline(input);

        this.replayCount += 1;
        if (useWorker) this.workerReplays += 1;
        else this.inlineReplays += 1;
        this.writeCache(cacheKey, result);
        return result;
      } finally {
        this.release();
      }
    })();

    this.inFlight.set(cacheKey, flight);
    try {
      return await flight;
    } finally {
      if (this.inFlight.get(cacheKey) === flight) this.inFlight.delete(cacheKey);
    }
  }
}

export const defaultLedgerMaterializer = new LedgerMaterializer();
