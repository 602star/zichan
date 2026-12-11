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
const DEFAULT_MAX_CONCURRENT = 1;
const DEFAULT_MAX_CACHE_ENTRIES = 4;
const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_WORKER_THRESHOLD_COMMITS = 50;
const DEFAULT_WORKER_IDLE_MS = 30_000;
const DEFAULT_WORKER_MAX_OLD_GENERATION_MB = 192;

export interface MaterializeSourceOptions {
  store: SyncServerStore;
  custodyKey: Buffer | (() => Buffer);
  serverId: string;
}

export interface MaterializeCallOptions {
  /** Set false for background batch scans (e.g. scheduled reports) so decrypted ledgers are not retained in RAM. */
  cache?: boolean;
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
  /** Idle duration before terminating the reusable replay worker to reclaim its V8 heap. */
  workerIdleMs?: number;
  /** Upper bound for the replay worker's V8 old-generation heap in MiB. */
  workerMaxOldGenerationMb?: number;
}

interface CacheEntry {
  value: MaterializedLedger;
  expiresAt: number;
}

interface PendingWorkerJob {
  id: number;
  resolve: (result: MaterializedLedger) => void;
  reject: (error: Error) => void;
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
 * reports, with bounded concurrency, single-flight deduplication, a reusable
 * idle-reclaimed worker_threads Worker for heavy replays, and a short-lived
 * headSeq-keyed LRU cache with active expiration sweeping.
 */
export class LedgerMaterializer {
  private readonly maxConcurrent: number;
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly workerThreshold: number;
  private readonly explicitWorkerPath?: string;
  private readonly workerIdleMs: number;
  private readonly workerMaxOldGenerationMb: number;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<MaterializedLedger>>();
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private replayCount = 0;
  private workerReplays = 0;
  private inlineReplays = 0;
  private cacheHits = 0;
  private sweepTimer: ReturnType<typeof setTimeout> | undefined;
  private worker: Worker | undefined;
  private workerScriptPath: string | undefined;
  private workerIdleTimer: ReturnType<typeof setTimeout> | undefined;
  private workerJob: PendingWorkerJob | undefined;
  private nextWorkerJobId = 1;
  private workerChain: Promise<void> = Promise.resolve();

  constructor(options: LedgerMaterializerOptions = {}) {
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
    this.maxEntries = Math.max(0, options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
    this.ttlMs = Math.max(0, options.ttlMs ?? DEFAULT_CACHE_TTL_MS);
    this.now = options.now ?? (() => Date.now());
    this.workerThreshold = Math.max(0, options.workerThreshold ?? DEFAULT_WORKER_THRESHOLD_COMMITS);
    this.explicitWorkerPath = options.workerPath;
    this.workerIdleMs = Math.max(0, options.workerIdleMs ?? DEFAULT_WORKER_IDLE_MS);
    this.workerMaxOldGenerationMb = Math.max(
      64,
      options.workerMaxOldGenerationMb ?? DEFAULT_WORKER_MAX_OLD_GENERATION_MB,
    );
  }

  stats(): {
    active: number;
    queued: number;
    cached: number;
    replays: number;
    workerReplays: number;
    inlineReplays: number;
    cacheHits: number;
    workerActive: boolean;
  } {
    return {
      active: this.active,
      queued: this.waiters.length,
      cached: this.cache.size,
      replays: this.replayCount,
      workerReplays: this.workerReplays,
      inlineReplays: this.inlineReplays,
      cacheHits: this.cacheHits,
      workerActive: Boolean(this.worker),
    };
  }

  clear(): void {
    this.cache.clear();
    if (this.sweepTimer) {
      clearTimeout(this.sweepTimer);
      this.sweepTimer = undefined;
    }
  }

  async close(): Promise<void> {
    this.clear();
    await this.terminateWorker(new Error('Ledger materializer closed'));
  }

  private scheduleSweep(): void {
    if (this.sweepTimer) {
      clearTimeout(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    if (this.cache.size === 0) return;
    let earliest = Infinity;
    for (const entry of this.cache.values()) {
      if (entry.expiresAt < earliest) earliest = entry.expiresAt;
    }
    if (!Number.isFinite(earliest)) return;
    const delayMs = Math.max(1, earliest - this.now());
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = undefined;
      this.sweepExpired();
    }, delayMs);
    this.sweepTimer.unref?.();
  }

  private sweepExpired(): void {
    const now = this.now();
    for (const [key, entry] of this.cache) {
      if (entry.expiresAt <= now) this.cache.delete(key);
    }
    this.scheduleSweep();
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
      this.scheduleSweep();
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
    this.scheduleSweep();
  }

  private clearWorkerIdleTimer(): void {
    if (this.workerIdleTimer) {
      clearTimeout(this.workerIdleTimer);
      this.workerIdleTimer = undefined;
    }
  }

  private scheduleWorkerIdleTermination(): void {
    this.clearWorkerIdleTimer();
    if (!this.worker || this.workerJob) return;
    if (this.workerIdleMs <= 0) {
      void this.terminateWorker();
      return;
    }
    this.workerIdleTimer = setTimeout(() => {
      this.workerIdleTimer = undefined;
      if (!this.workerJob) void this.terminateWorker();
    }, this.workerIdleMs);
    this.workerIdleTimer.unref?.();
  }

  private async terminateWorker(reason?: Error): Promise<void> {
    this.clearWorkerIdleTimer();
    const currentWorker = this.worker;
    const pending = this.workerJob;
    this.worker = undefined;
    this.workerScriptPath = undefined;
    this.workerJob = undefined;
    if (pending) {
      pending.reject(reason ?? new Error('Ledger materializer worker terminated'));
    }
    if (currentWorker) {
      await currentWorker.terminate().catch(() => undefined);
    }
  }

  private ensureWorker(workerPath: string): Worker {
    if (this.worker && this.workerScriptPath === workerPath) {
      this.clearWorkerIdleTimer();
      return this.worker;
    }
    if (this.worker) {
      void this.terminateWorker();
    }
    const worker = new Worker(workerPath, {
      workerData: { zichanMaterializerPool: true },
      resourceLimits: {
        maxOldGenerationSizeMb: this.workerMaxOldGenerationMb,
      },
    });
    worker.unref?.();
    worker.on('message', (message: { id?: number; ok?: boolean; result?: MaterializedLedger; error?: string }) => {
      const job = this.workerJob;
      if (!job || (message?.id !== undefined && message.id !== job.id)) return;
      this.workerJob = undefined;
      if (message?.ok && message.result) {
        job.resolve(message.result);
      } else {
        job.reject(new Error(message?.error ?? 'Ledger materializer worker failed'));
      }
      this.scheduleWorkerIdleTermination();
    });
    worker.on('error', (error) => {
      const job = this.workerJob;
      if (this.worker === worker) {
        this.worker = undefined;
        this.workerScriptPath = undefined;
        this.workerJob = undefined;
        this.clearWorkerIdleTimer();
      }
      if (job) job.reject(error instanceof Error ? error : new Error(String(error)));
    });
    worker.on('exit', (code) => {
      const job = this.workerJob;
      if (this.worker === worker) {
        this.worker = undefined;
        this.workerScriptPath = undefined;
        this.workerJob = undefined;
        this.clearWorkerIdleTimer();
      }
      if (job) job.reject(new Error(`Ledger materializer worker exited with code ${code}`));
    });
    this.worker = worker;
    this.workerScriptPath = workerPath;
    return worker;
  }

  private replayInWorker(
    workerPath: string,
    input: MaterializeWorkerInput,
  ): Promise<MaterializedLedger> {
    const run = async (): Promise<MaterializedLedger> => {
      const worker = this.ensureWorker(workerPath);
      const id = this.nextWorkerJobId++;
      return new Promise<MaterializedLedger>((resolve, reject) => {
        this.workerJob = { id, resolve, reject };
        worker.postMessage({ id, input });
      });
    };
    const next = this.workerChain.then(run, run);
    this.workerChain = next.then(() => undefined, () => undefined);
    return next;
  }

  async materialize(
    options: MaterializeSourceOptions,
    username: string,
    callOptions: MaterializeCallOptions = {},
  ): Promise<MaterializedLedger> {
    const useCache = callOptions.cache !== false;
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

    if (useCache) {
      const cached = this.readCache(cacheKey);
      if (cached) return cached;
    }

    const existingFlight = this.inFlight.get(cacheKey);
    if (existingFlight) return existingFlight;

    const flight = (async (): Promise<MaterializedLedger> => {
      await this.acquire();
      try {
        if (useCache) {
          const afterWait = this.readCache(cacheKey);
          if (afterWait) return afterWait;
        }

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
          ? await this.replayInWorker(workerPath!, input)
          : await replayLedgerInline(input);

        this.replayCount += 1;
        if (useWorker) this.workerReplays += 1;
        else this.inlineReplays += 1;
        if (useCache) this.writeCache(cacheKey, result);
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
