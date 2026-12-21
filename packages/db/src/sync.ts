/**
 * @zichan/db/sync — HTTP transport, OPAQUE authentication, and causal-DAG commit
 * synchronization client separated from pure local SQLite persistence.
 */
export { requestJson, onHttpResponse, HttpRequestError, type HttpRequestOptions, type HttpResponseObservation } from './http-request.js';
export {
  httpCommitTransport,
  assertSecureSyncUrl,
  isLocalNetworkSyncUrl,
  registerAccount,
  loginAccount,
  completeMfaLogin,
  MfaRequiredError,
  refreshAccountSession,
  fetchAuthMe,
  fetchLedgerKeyEnvelope,
  putLedgerKeyEnvelope,
  type HttpTransportOptions,
  type RegisterAccountOptions,
  type RegisterAccountResult,
  type LoginAccountOptions,
  type MfaChallenge,
  type SyncAuthSession,
  type SyncAuthMe,
} from './http-transport.js';
export {
  applyPendingCommits,
  retryInvalidCommits,
  connectReplica,
  pullReplica,
  pushReplica,
  syncReplica,
  syncReplicas,
  resolveConflictGroup,
  memoryCommitTransport,
  type CommitTransport,
  type CommitSyncResult,
  type SyncReplicaTarget,
  type ReplicaSyncEndpointResult,
  type MultiReplicaSyncResult,
  type ApplyCommitsResult,
  type PulledCommitRow,
  type ReplicaConnection,
  type SyncConflictGroupRow,
  type SyncConflictBranchRow,
  type ResolveConflictInput,
} from './event-sync.js';
export {
  replicaKey,
  aggregateKey,
  type SyncReplicaIdentity,
  type SyncReplicaState,
  type StoredSyncCommit,
} from './sync-types.js';
