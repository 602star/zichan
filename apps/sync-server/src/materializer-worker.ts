import { parentPort, workerData } from 'node:worker_threads';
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
} from '@zichan/db/sync-replay';
import { openLedger } from '@zichan/db/node';
import type { StoredCommit } from './store.js';

const PULL_PAGE_SIZE = 200;

export interface MaterializeWorkerInput {
  serverId: string;
  ledgerId: string;
  username: string;
  secretValue: string;
  envelope: LedgerKeyEnvelope;
  rows: StoredCommit[];
}

export interface MaterializeWorkerOutput {
  backup: LedgerBackup;
  commitCount: number;
  ledgerId: string;
  crypto: LedgerCryptoSession;
  username: string;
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

function decryptingTransport(
  serverId: string,
  session: LedgerCryptoSession,
  ledgerId: string,
  rows: StoredCommit[],
): CommitTransport {
  const replicaId = `${serverId}-preview`;
  const streamEpoch = `${serverId}-preview-epoch`;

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
      const commits: PulledCommitRow[] = [];
      let nextSeq = afterSeq;
      for (const row of rows) {
        if (row.seq <= afterSeq) continue;
        commits.push({
          seq: row.seq,
          contentHash: row.contentHash,
          commit: await decryptCommit(session, ledgerId, row),
        });
        nextSeq = row.seq;
        if (commits.length >= limit) break;
      }
      const headSeq = rows.at(-1)?.seq ?? 0;
      return {
        commits,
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

export async function replayLedgerInline(
  input: MaterializeWorkerInput,
): Promise<MaterializeWorkerOutput> {
  const session = await unlockLedgerKeyEnvelope(input.secretValue, input.envelope);
  const ledger = await openLedger();
  try {
    await ledger.adoptLedgerId(input.ledgerId);
    const transport = decryptingTransport(input.serverId, session, input.ledgerId, input.rows);
    const connection = await connectReplica(ledger, transport);
    await pullReplica(ledger, transport, connection);
    await applyPendingCommits(ledger);
    const backup = await exportLedger(ledger);
    return {
      backup,
      commitCount: input.rows.length,
      ledgerId: input.ledgerId,
      crypto: session,
      username: input.username,
    };
  } finally {
    await ledger.close().catch(() => undefined);
  }
}

if (parentPort && workerData) {
  const data = workerData as Record<string, unknown>;
  if (data['zichanMaterializerPool'] === true) {
    parentPort.on('message', (message: { id: number; input: MaterializeWorkerInput }) => {
      void replayLedgerInline(message.input)
        .then((result) => parentPort!.postMessage({ id: message.id, ok: true, result }))
        .catch((error: unknown) => {
          parentPort!.postMessage({
            id: message.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    });
  } else {
    void replayLedgerInline(workerData as MaterializeWorkerInput)
      .then((result) => parentPort!.postMessage({ ok: true, result }))
      .catch((error: unknown) => {
        parentPort!.postMessage({
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }
}
