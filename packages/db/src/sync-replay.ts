/**
 * @zichan/db/sync-replay — Lightweight commit replay primitives without HTTP
 * transport or OPAQUE authentication dependencies. Used by server workers to
 * avoid bundling @serenity-kit/opaque into replay threads.
 */
export {
  applyPendingCommits,
  connectReplica,
  pullReplica,
  type CommitTransport,
  type PulledCommitRow,
  type ReplicaConnection,
} from './event-sync.js';
export {
  type SyncReplicaIdentity,
} from './sync-types.js';
