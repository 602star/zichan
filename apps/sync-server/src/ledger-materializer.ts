import {
  decryptJson,
  unlockLedgerKeyEnvelope,
  wireSyncCommit,
  type LedgerCryptoSession,
  type LedgerKeyEnvelope,
  type SyncCommitV2,
} from '@zichan/core';
import { exportLedger, type LedgerBackup } from '@zichan/db';
import {
  applyPendingCommits,
  connectReplica,
  pullReplica,
  type CommitTransport,
  type PulledCommitRow,
  type SyncReplicaIdentity,
} from '@zichan/db/sync';
import { openLedger } from '@zichan/db/node';
import { openCustodySecret } from './key-custody.js';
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
}

interface CacheEntry {
  value: MaterializedLedger;
  expiresAt: number;
}

function decryptingTransport(
  serverId: string,
  session: LedgerCryptoSession,
  ledgerId: string,
  rows: StoredCommit[],
): CommitTransport {
  const replicaId = `${serverId}-preview`;
  const streamEpoch = `${serverId}-preview-epoch`;
  const decrypted: PulledCommitRow[] = [];

  return {
    connect: async (boundLedgerId: string) => {
      if (boundLedgerId !== ledgerId) {
        throw new Error(`同步服务器绑定的是其他账本：${boundLedgerId}`);
      }
      return {
        serverId,
        replicaId,
        streamEpoch,
        ledgerId,
        headSeq: rows.at(-1)?.seq ?? 0,
      };
    },
    pullCommits: async (
      _identity: SyncReplicaIdentity,
      afterSeq: number,
      limit = PULL_PAGE_SIZE,
    ) => {
      const pending = rows.filter((row) => row.seq > afterSeq);
      const page = pending.slice(0, limit);
      for (const row of page) {
        decrypted.push({
          seq: row.seq,
          contentHash: row.contentHash,
          commit: await decryptCommit(session, ledgerId, row),
        });
      }
      const headSeq = rows.at(-1)?.seq ?? 0;
      const nextSeq = page.at(-1)?.seq ?? afterSeq;
      return {
        commits: decrypted.filter((row) => row.seq > afterSeq),
        nextSeq,
        headSeq,
        hasMore: nextSeq < headSeq,
      };
    },
    pushCommits: async () => {
      throw new Error('预览会话是只读的，不会向服务器回传提交');
    },
  };
}

async function decryptCommit(
  session: LedgerCryptoSession,
  ledgerId: string,
  row: StoredCommit,
): Promise<SyncCommitV2> {
  const plaintext = await decryptJson<SyncCommitV2>(
    session,
    row.encCommit as never,
    {
      protocol: 2,
      ledgerId,
      commitId: row.commitId,
      contentHash: row.contentHash,
    },
  );
  return wireSyncCommit(plaintext);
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
 * reports, with bounded concurrency, single-flight deduplication, and a short-lived
 * headSeq-keyed LRU cache so repeated reads do not re-replay unchanged ledgers.
 */
export class LedgerMaterializer {
  private readonly maxConcurrent: number;
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<MaterializedLedger>>();
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  private replayCount = 0;
  private cacheHits = 0;

  constructor(options: LedgerMaterializerOptions = {}) {
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
    this.maxEntries = Math.max(0, options.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES);
    this.ttlMs = Math.max(0, options.ttlMs ?? DEFAULT_CACHE_TTL_MS);
    this.now = options.now ?? (() => Date.now());
  }

  stats(): { active: number; queued: number; cached: number; replays: number; cacheHits: number } {
    return {
      active: this.active,
      queued: this.waiters.length,
      cached: this.cache.size,
      replays: this.replayCount,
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
    // Refresh LRU recency.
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
        // Re-check cache in case another flight populated it while queued.
        const afterWait = this.readCache(cacheKey);
        if (afterWait) return afterWait;

        const custodyScope = `${serverId}:${user.accountId}`;
        const secretValue = openCustodySecret(
          custodyKey,
          custodyScope,
          custody.sealedSecret!,
        );
        const session = await unlockLedgerKeyEnvelope(
          secretValue,
          envelope as unknown as LedgerKeyEnvelope,
        );
        const rows = await listAllCommits(store, user.username);

        // Replay into a throwaway in-memory database. Passing no filename keeps plaintext off disk.
        const ledger = await openLedger();
        try {
          await ledger.adoptLedgerId(replica.ledgerId);
          const transport = decryptingTransport(serverId, session, replica.ledgerId, rows);
          const connection = await connectReplica(ledger, transport);
          await pullReplica(ledger, transport, connection);
          await applyPendingCommits(ledger);
          const backup = await exportLedger(ledger);
          this.replayCount += 1;
          const result: MaterializedLedger = {
            backup,
            commitCount: rows.length,
            ledgerId: replica.ledgerId,
            crypto: session,
            username: user.username,
          };
          this.writeCache(cacheKey, result);
          return result;
        } finally {
          await ledger.close().catch(() => undefined);
        }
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
