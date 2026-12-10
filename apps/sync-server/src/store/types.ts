import { createHash } from 'node:crypto';
import type { SqlDriver } from '@zichan/db';
import type { SortOption } from '../list-sort.js';

/**
 * Sortable columns of the account list.
 *
 * Every expression is NULL-safe on purpose: SQLite puts NULLs first in ASC and last in DESC, and
 * `col > NULL` is NULL rather than true, so a page whose last row had a NULL value would stop
 * paging without any error. Coalescing gives every row a total position instead.
 *
 * Aggregates are not allowed here: the cursor comparison is a WHERE fragment, and an aggregate
 * cannot appear there. `usage` is therefore a correlated subquery rather than SUM(...).
 *
 * Timestamps are compared in the format they are stored in. `expires_at` is an ISO string with a
 * `T` separator, and `T` (0x54) sorts after the space (0x20) in `datetime('now')`, so the two are
 * not interchangeable: on the same calendar day, an instant that has already passed compares as
 * still ahead of `now`. `strftime` produces the stored format instead.
 */
/** Sortable columns of the session list. `name` is the account, not the device. */
export const SESSION_SORT_OPTIONS: Record<string, SortOption> = {
  lastSeen: { expr: 's.last_seen_at', tiebreaker: 's.session_id', column: 'last_seen_at' },
  created: { expr: 's.created_at', tiebreaker: 's.session_id', column: 'created_at' },
  expires: { expr: 's.expires_at', tiebreaker: 's.session_id', column: 'expires_at' },
  name: { expr: 's.username COLLATE NOCASE', tiebreaker: 's.session_id', column: 'username' },
  device: { expr: 's.device_name COLLATE NOCASE', tiebreaker: 's.session_id', column: 'device_name' },
};

/** Sortable columns of the run log. */
export const LOG_SORT_OPTIONS: Record<string, SortOption> = {
  at: { expr: 'at', tiebreaker: 'id', column: 'at' },
  level: { expr: 'level', tiebreaker: 'id', column: 'level' },
  severity: { expr: "CASE level WHEN 'error' THEN 3 WHEN 'warn' THEN 2 WHEN 'info' THEN 1 ELSE 0 END", tiebreaker: 'id', column: 'level_rank', numeric: true },
  action: { expr: 'action COLLATE NOCASE', tiebreaker: 'id', column: 'action' },
  username: { expr: "COALESCE(username, '') COLLATE NOCASE", tiebreaker: 'id', column: 'username' },
};

/** Sortable columns of the task list. */
export const JOB_SORT_OPTIONS: Record<string, SortOption> = {
  created: { expr: 'created_at', tiebreaker: 'job_id', column: 'created_at' },
  status: { expr: 'status', tiebreaker: 'job_id', column: 'status' },
  type: { expr: 'type', tiebreaker: 'job_id', column: 'type' },
};

/** Sortable columns of the sync diagnostic list. */
export const SYNC_EVENT_SORT_OPTIONS: Record<string, SortOption> = {
  at: { expr: 'at', tiebreaker: 'id', column: 'at' },
  account: { expr: "COALESCE(username, '') COLLATE NOCASE", tiebreaker: 'id', column: 'username' },
  device: { expr: "COALESCE(device_name, '') COLLATE NOCASE", tiebreaker: 'id', column: 'device_name' },
  operation: { expr: 'operation COLLATE NOCASE', tiebreaker: 'id', column: 'operation' },
  duration: { expr: 'COALESCE(duration_ms, -1)', tiebreaker: 'id', numeric: true, column: 'duration_ms' },
  commits: { expr: 'COALESCE(commit_count, -1)', tiebreaker: 'id', numeric: true, column: 'commit_count' },
};

/** Sortable columns of the backup record list. */
export const BACKUP_SORT_OPTIONS: Record<string, SortOption> = {
  created: { expr: 'created_at', tiebreaker: 'record_id', column: 'created_at' },
  status: { expr: 'status', tiebreaker: 'record_id', column: 'status' },
  kind: { expr: 'kind', tiebreaker: 'record_id', column: 'kind' },
  files: { expr: 'COALESCE(file_count, -1)', tiebreaker: 'record_id', numeric: true, column: 'file_count' },
  size: { expr: 'COALESCE(total_bytes, -1)', tiebreaker: 'record_id', numeric: true, column: 'total_bytes' },
};

/**
 * Sortable columns of the management audit.
 *
 * Ordered by `at` rather than `id`: the page shows a time, and sorting by a surrogate key that
 * merely happens to agree with it would look right until two entries share a timestamp. `id` is
 * the tiebreaker, so the ordering is still total.
 */
export const AUDIT_SORT_OPTIONS: Record<string, SortOption> = {
  at: { expr: 'at', tiebreaker: 'id', column: 'at' },
  action: { expr: 'action COLLATE NOCASE', tiebreaker: 'id', column: 'action' },
  actor: { expr: 'actor_account_id COLLATE NOCASE', tiebreaker: 'id', column: 'actor_account_id' },
  target: { expr: "COALESCE(target_account_id, '') COLLATE NOCASE", tiebreaker: 'id', column: 'target_account_id' },
};

/**
 * Sortable columns of the invitation list.
 *
 * The invitation code itself is deliberately not sortable. The cursor carries the sort value, and
 * this list's cursor is numeric for a reason: a pagination URL ends up in browser history, in
 * referrer headers and in whatever the operator pastes into a chat. Sorting by code would put a
 * live single-use credential there. `created`, `expires` and `state` all answer the questions an
 * operator actually has ("what did we hand out, what is about to lapse, what is still usable"),
 * and none of them is a secret.
 *
 * `expires_at` lives in the policy table, so the ordering joins it in. `state` reuses the very
 * expression the filter uses, so the two cannot disagree about what "available" means.
 */
export const INVITE_STATE_SQL = `CASE WHEN i.used_by IS NOT NULL THEN 'used'
  WHEN i.disabled = 1 THEN 'revoked'
  WHEN p.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') THEN 'expired' ELSE 'available' END`;

export const INVITE_SORT_OPTIONS: Record<string, SortOption> = {
  created: { expr: 'i.created_at', tiebreaker: 'i.rowid', column: 'created_at' },
  expires: { expr: "COALESCE(p.expires_at, '')", tiebreaker: 'i.rowid', column: 'expires_at' },
  state: { expr: INVITE_STATE_SQL, tiebreaker: 'i.rowid', column: 'invite_state' },
};

export const USER_SORT_OPTIONS: Record<string, SortOption> = {
  created: { expr: 'u.created_at', tiebreaker: 'u.username', column: 'created_at' },
  name: { expr: 'u.username COLLATE NOCASE', tiebreaker: 'u.username', column: 'username' },
  lastLogin: { expr: "COALESCE(u.last_login_at, '')", tiebreaker: 'u.username', column: 'last_login_at' },
  lastSync: { expr: "COALESCE((SELECT MAX(e.at) FROM sync_events e WHERE e.username = u.username AND e.outcome = 'ok'), '')", tiebreaker: 'u.username', column: 'last_sync_at' },
  devices: { expr: "(SELECT COUNT(*) FROM sync_sessions s WHERE s.username = u.username AND s.revoked_at IS NULL AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))", tiebreaker: 'u.username', numeric: true, column: 'active_device_count' },
  usage: { expr: 'COALESCE((SELECT SUM(c.cipher_bytes) FROM ledger_replica_commits c JOIN sync_replicas primary_replica ON primary_replica.replica_id = c.replica_id WHERE primary_replica.username = u.username), 0)', tiebreaker: 'u.username', numeric: true, column: 'commit_bytes' },
};

export type RegistrationMode = 'open' | 'invite' | 'closed';
export type AccountRole = 'owner' | 'admin' | 'viewer' | 'member';

/**
 * One expression decides every role: ownership wins, then an administrator grant — which is
 * read-only when flagged. Every SQL path and `roleForUser` share it, so the console, the API
 * and the task runner cannot disagree about what a given account may do.
 */
export const ROLE_SQL = "CASE WHEN o.username IS NOT NULL THEN 'owner' WHEN a.username IS NOT NULL THEN (CASE WHEN a.read_only = 1 THEN 'viewer' ELSE 'admin' END) ELSE 'member' END";
export type ServerLogLevel = 'info' | 'warn' | 'error';
export type JsonRecord = Record<string, unknown>;
export interface LedgerProtection {
  mode: 'managed' | 'relay';
  version: number;
  sealedSecret: string | null;
}

export interface SyncUser {
  accountId: string;
  username: string;
  displayName: string;
  opaqueRegistrationRecord: string;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string;
  /** Bumped on every administrative mutation; used as the optimistic-concurrency token. */
  revision: number;
}

export interface OpaqueLoginState {
  id: string;
  username: string;
  serverLoginState: string;
  ip: string;
  expiresAt: string;
  createdAt: string;
  usedAt?: string;
}

export type OpaqueLoginConsumeResult =
  | { state: OpaqueLoginState; reason?: never }
  | { state?: never; reason: 'missing' | 'already_used' | 'expired' | 'raced' };

export interface SyncSession {
  id: string;
  username: string;
  deviceId: string;
  deviceName: string;
  refreshHash: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  lastSeenAt: string;
  lastIp?: string;
  revokedAt?: string;
  /** `admin` for management-console logins, `ledger` for accounting devices. */
  kind: string;
  /** Selected ledger slot for this node-local session. Admin sessions have none. */
  replicaId?: string;
}

export interface UserReplica {
  username: string;
  ledgerId: string;
  replicaId: string;
  streamEpoch: string;
  headSeq: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredCommit {
  seq: number;
  commitId: string;
  ledgerId: string;
  contentHash: string;
  encCommit: JsonRecord;
  cipherBytes: number;
  createdAt: string;

}

export interface Invite {
  code: string;
  createdAt: string;
  usedBy?: string;
  usedAt?: string;
  disabled: boolean;
  expiresAt?: string;
}

export type AdminMutation =
  | { action: 'password-reset-issue'; accountId: string; codeHash: string; expiresAt: string }
  | { action: 'password-reset-revoke'; accountId: string }
  | { action: 'role'; accountId: string; role: 'admin' | 'viewer' | 'member' }
  | { action: 'state'; accountId: string; disabled: boolean }
  | { action: 'commit-quota'; accountId: string; bytes: number | null }
  | { action: 'blob-quota'; accountId: string; bytes: number | null }
  | { action: 'revoke-session'; sessionId: string }
  | { action: 'registration'; mode: RegistrationMode }
  /** Records an allow-listed settings change; carries no target account. */
  | { action: 'settings-save'; keys: string[] }
  | { action: 'sessions-revoke-all'; accountId: string; keepSessionId?: string }
  | { action: 'invite-create'; code: string; expiresAt: string }
  | { action: 'invite-state'; code: string; disabled: boolean }
  /** Alert lifecycle: acknowledgement and silence are audited like any other management act. */
  | { action: 'alert-acknowledge'; key: string }
  | { action: 'alert-silence'; key: string; hours: number }
  /** Second-factor changes on the actor's own account; audited like any other security change. */
  | { action: 'mfa-enroll'; accountId: string }
  /** Reading a user's decrypted ledger is a management act and is recorded as one. */
  | { action: 'ledger-preview-open'; accountId: string; previewId: string }
  | { action: 'mfa-disable'; accountId: string }
  | { action: 'mfa-recovery-codes'; accountId: string }
  | { action: 'alert-unsilence'; key: string }
  /**
   * Maintenance windows are audited like any other management act: "who took sync down, and when"
   * is exactly the question the audit trail exists to answer.
   */
  | { action: 'maintenance-on'; until: string | null; message: string }
  | { action: 'maintenance-off' };

export interface ServerLog {
  id: string;
  at: string;
  level: ServerLogLevel;
  action: string;
  message: string;
  ip?: string;
  username?: string;
  status?: number;
  detail?: JsonRecord;
}

export interface ServerStatus {
  claimed: boolean;
  ownerUsername?: string;
  registrationMode: RegistrationMode;
  userCount: number;
  disabledUserCount: number;
  inviteCount: number;
  commitCount: number;
  commitBytes: number;
  activeSessionCount: number;
  journalMode: string;
  tempStore: string;
  schemaVersion: number;
}

export interface ServerBackupArchive {
  archiveId: string;
  ledgerId: string;
  blobId: string;
  createdAt: string;
  reason: 'auto' | 'manual' | 'pre-import';
  kind: 'portable' | 'device';
  label: string;
  sizeBytes: number;
  sourceGeneration?: string;
}

export type AdminJobType =
  | 'database.integrity-check'
  | 'database.analyze'
  | 'blobs.verify'
  | 'storage.cleanup'
  | 'logs.prune'
  | 'metrics.prune'
  | 'audit.prune'
  | 'backup.verify'
  | 'restore.drill';
export type AdminJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';

export interface AdminJob {
  jobId: string;
  type: AdminJobType;
  params: JsonRecord;
  status: AdminJobStatus;
  createdAt: string;
  createdBy: string;
  targetAccountId?: string;
  startedAt?: string;
  finishedAt?: string;
  phase?: string;
  processed: number;
  total: number;
  result?: JsonRecord;
  errorCode?: string;
  errorMessage?: string;
  cancelRequested: boolean;
  retryOf?: string;
}

export interface AdminJobEvent {
  id: number;
  jobId: string;
  at: string;
  level: ServerLogLevel;
  message: string;
  detail?: JsonRecord;
}

/** Server-visible sync outcome. Client-side offline failures are out of scope by design. */
export type SyncEventCategory =
  | 'session-invalid'
  | 'quota-exceeded'
  | 'protocol-incompatible'
  | 'ledger-mismatch'
  | 'server-storage-error'
  | 'other';

export interface SyncEvent {
  id: string;
  at: string;
  username?: string;
  accountId?: string;
  deviceName?: string;
  operation: string;
  outcome: 'ok' | 'error';
  resultCode?: string;
  category?: SyncEventCategory;
  commitCount?: number;
  bytes?: number;
  durationMs?: number;
  requestId?: string;
  /**
   * What the client said it was. Self-reported, so it is diagnostic evidence, not proof:
   * it answers "is this an old build" without the server having to trust it for anything.
   * All three are absent for clients that send no client header at all.
   */
  clientKind?: string;
  clientVersion?: string;
  protocolVersion?: string;
}

export interface MetricBucket {
  bucketAt: string;
  requests: number;
  errors: number;
  slowRequests: number;
  durationMs: number;
  syncPushOk: number;
  syncPushFailed: number;
  syncPullOk: number;
  blobOk: number;
  blobFailed: number;
  /**
   * Resource readings are point-in-time values, not counters, so the trend stores the peak
   * seen inside the bucket. Summing them the way request counters are summed would produce a
   * number that means nothing.
   */
  rssBytes: number;
  heapUsedBytes: number;
  externalBytes: number;
  cpuPercent: number;
  eventLoopMaxMs: number;
}

export interface SystemMetricSample {
  scope: 'host' | 'container';
  cpuPercent: number | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
  diskUsedBytes: number | null;
  diskTotalBytes: number | null;
  diskReadBytesPerSecond: number | null;
  diskWriteBytesPerSecond: number | null;
  networkRxBytesPerSecond: number | null;
  networkTxBytesPerSecond: number | null;
}

export interface SystemMetricBucket extends SystemMetricSample {
  bucketAt: string;
  sampledAt: string;
}

/** Point-in-time database structure readings; the expensive per-table breakdown is not here. */
export interface DatabaseStats {
  pageCount: number;
  pageSize: number;
  /** Bytes in pages SQLite has freed but not returned: what a VACUUM would reclaim. */
  freelistBytes: number;
  freelistRatio: number;
  /** Logical size of the main database file, derived from the page counters. */
  logicalBytes: number;
  journalMode: string;
  autoVacuum: string;
  synchronous: string;
  tempStore: string;
  cacheSizeKiB: number | null;
  mmapBytes: number;
  walAutocheckpointPages: number;
  journalSizeLimitBytes: number;
  busyTimeoutMs: number;
  encoding: string;
  /** Rows SQLite considers "large" per table, from the analyzer tables. */
  analyzedTables: number;
  /** When `ANALYZE` last ran, derived from `sqlite_stat1` timestamps when available. */
  analyzedAt: string | null;
}

/** Per-table page usage from `dbstat`. Only produced on demand: it scans the whole file. */
export interface DatabaseTableUsage {
  name: string;
  kind: 'table' | 'index' | 'other';
  bytes: number;
  pages: number;
  rowCount: number | null;
}

/** An administrator's enrolled second factor. The secret is stored encrypted. */
export interface AdminMfaRecord {
  username: string;
  secretCipher: string;
  /** False while enrollment is half-finished; such a record never gates login. */
  confirmed: boolean;
  enabledAt: string;
  lastStep: number;
  /** Hashes of the recovery codes that have not been used yet. */
  recoveryHashes: string[];
  enrolledBy?: string;
}

export interface AdminAlert {
  key: string;
  rule: string;
  scope: string;
  severity: 'warning' | 'critical';
  state: 'pending' | 'active' | 'resolved';
  firstSeenAt: string;
  lastSeenAt: string;
  occurrences: number;
  /** Bad samples in a row; only two in a row activate the alert. */
  consecutive: number;
  /** Silence stops external notifications and lowers priority; the record itself stays. */
  silencedUntil?: string;
  silencedBy?: string;
  silenceReason?: string;
  /** Last external notification attempt for this alert. */
  lastNotifiedAt?: string;
  notifyState?: 'sent' | 'failed' | 'skipped';
  notifyError?: string;
  detail?: JsonRecord;
  acknowledgedAt?: string;
  acknowledgedBy?: string;
  resolvedAt?: string;
}

export interface ServerBackupRecord {
  recordId: string;
  kind: 'manual' | 'scheduled' | 'drill';
  status: 'completed' | 'failed' | 'planned';
  createdAt: string;
  finishedAt?: string;
  outputPath?: string;
  serverId?: string;
  fileCount?: number;
  totalBytes?: number;
  verifiedAt?: string;
  verification?: JsonRecord;
  drill?: JsonRecord;
  /** Result of a retention run over the backup location this record lives in. */
  retention?: JsonRecord;
  errorMessage?: string;
  note?: string;
  createdBy?: string;
}

export interface AccountSessionSummary {
  id: string;
  username: string;
  accountId?: string;
  role: AccountRole;
  deviceId: string;
  deviceName: string;
  kind: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  lastIp?: string;
  revokedAt?: string;
  active: boolean;
}

export class ServerStoreError extends Error {
  constructor(readonly code: string, readonly status: number, message: string,
    readonly commitId?: string) {
    super(message);
  }
}

export const CURRENT_SERVER_SCHEMA = 27;
export const CURRENT_SERVER_SCHEMA_NAME = 'single_user_replica_storage_v27';
export function supportedServerSchema(version: number, name: string): boolean {
  return version === CURRENT_SERVER_SCHEMA && name === CURRENT_SERVER_SCHEMA_NAME;
}
export const DEFAULT_COMMIT_QUOTA_BYTES = 20 * 1024 * 1024 * 1024;
export const DEFAULT_BLOB_QUOTA_BYTES = 20 * 1024 * 1024 * 1024;
export const LOG_RETENTION = 5_000;

/** The v13 bridge retains the old commits until all account reads have moved. */
export function requiredReplicaMigrationBytes(cipherBytes: number, commitCount: number): bigint {
  if (!Number.isSafeInteger(cipherBytes) || cipherBytes < 0
    || !Number.isSafeInteger(commitCount) || commitCount < 0) {
    throw new Error('无法安全估算账本副本迁移空间，已停止启动');
  }
  if (!commitCount) return 0n;
  // Allow for the second copy, its indexes, page overhead and WAL activity.
  return 2n * (BigInt(cipherBytes) + BigInt(commitCount) * 512n) + 64n * 1024n * 1024n;
}

export interface LedgerReplacementCheckpoint {
  checkpointId: string;
  ledgerId: string;
  replicaId: string;
  streamEpoch: string;
  headSeq: number;
  createdAt: string;
  restoredAt?: string;
}

/** Stable across nodes even when a client encrypts the same commit more than once. */
export async function commitCatalogDigest(driver: SqlDriver, replicaId: string): Promise<{ count: number; digest: string }> {
  const hash = createHash('sha256');
  let after = '';
  let count = 0;
  while (true) {
    const rows = await driver.all<Record<string, unknown>>(`SELECT commit_id, ledger_id, content_hash FROM ledger_replica_commits
      WHERE replica_id = ? AND commit_id > ? ORDER BY commit_id LIMIT 500`, [replicaId, after]);
    for (const row of rows) {
      hash.update(JSON.stringify([row['commit_id'], row['ledger_id'], row['content_hash']]));
      hash.update('\n');
      after = String(row['commit_id']);
      count += 1;
    }
    if (rows.length < 500) break;
  }
  return { count, digest: hash.digest('hex') };
}

export function unlimitedQuotaRole(role: unknown): boolean {
  return role === 'owner' || role === 'admin';
}

export interface NodeReplicationGrant {
  grantId: string;
  username: string;
  ledgerId: string;
  peerNodeId: string;
  peerPublicKey: string;
  createdAt: string;
  expiresAt: string;
  renewable: boolean;
  revokedAt?: string;
}

export interface NodeReplicationLink {
  linkId: string;
  username: string;
  ledgerId: string;
  localStreamEpoch: string;
  peerUrl: string;
  peerNodeId: string;
  peerPublicKey: string;
  peerReplicaId: string;
  peerStreamEpoch: string;
  grantId: string;
  pullSeq: number;
  pushSeq: number;
  pullBlobCursor: string;
  pushBlobCursor: string;
  pullStateCursor: string;
  pushStateCursor: string;
  peerHeadSeq: number;
  localHeadSeq: number;
  peerBlobObjects: number;
  localBlobObjects: number;
  peerBlobBytes: number;
  localBlobBytes: number;
  pullBlobScannedBytes: number;
  pushBlobScannedBytes: number;
  pullBlobTransferredBytes: number;
  pushBlobTransferredBytes: number;
  peerLegacyObjects: number;
  localLegacyObjects: number;
  peerTombstones: number;
  localTombstones: number;
  pullBlobSweepAt?: string;
  pushBlobSweepAt?: string;
  pullStateSweepAt?: string;
  pushStateSweepAt?: string;
  inventoryMatchedAt?: string;
  inventoryIssue?: string;
  inventoryBlobHash?: string;
  physicalBlobHash?: string;
  physicalVerifiedAt?: string;
  physicalScannedAt?: string;
  physicalIssue?: string;
  lastSuccessAt?: string;
  lastError?: string;
  syncRounds: number;
  convergedRounds: number;
  partialRounds: number;
  failedRounds: number;
  lastRoundDurationMs: number;
  enabled: boolean;
  revocationPending: boolean;
  remoteRevokedAt?: string;
  revocationError?: string;
  lifecycleState: 'JOINING' | 'BOOTSTRAPPING' | 'CATCHING_UP' | 'VERIFYING' | 'READY'
    | 'REVOKING' | 'REVOKED' | 'STOPPED';
  lifecycleCheckedAt?: string;
}

export interface NodeGroupMemberReport {
  peerNodeId: string;
  peerPublicKey: string;
  joinedAt: string;
  grantId?: string;
  identityConflict?: boolean;
  report?: JsonRecord;
  receivedAt?: string;
}

export interface ServerSyncGroup {
  groupId: string;
  mainNodeId: string;
  mainPublicKey: string;
  mainUrl: string;
  role: 'main' | 'member';
  createdAt: string;
}

export interface ServerSyncGroupMember {
  nodeId: string;
  publicKey: string;
  nodeUrl: string;
  joinedAt: string;
}

export interface ReplicaGroupMember {
  nodeId: string;
  publicKey: string;
  joinedAt: string;
  retiredAt?: string;
}

export interface NodeReplicaInventory {
  serverId: string;
  replicaId: string;
  streamEpoch: string;
  ledgerId: string;
  issuerNodeId: string;
  subjectAccountId: string;
  keyringId: string;
  keyGeneration: number;
  keyEnvelopeHash: string;
  requirementsHash: string;
  commitCount: number;
  commitHash: string;
  commitStreamComplete: number;
  attachmentPromisePresent: number;
  attachmentPromiseCurrent: number;
  promisedBlobCount: number;
  promisedBlobHash: string;
  missingPromisedBlobCount: number;
  blobCount: number;
  blobHash: string;
  tombstoneCount: number;
  stateHash: string;
  legacyBlobCount: number;
}

export interface AttachmentPromiseCatalog {
  commitCount: number;
  commitHash: string;
  blobCount: number;
  blobHash: string;
  publishedAt: string;
}

export interface AttachmentPromiseUpload {
  uploadId: string;
  commitCount: number;
  commitHash: string;
  expectedCount: number;
  receivedCount: number;
  lastBlobId: string;
  expiresAt: string;
}

export interface ReplicaPhysicalStatus {
  blobHash?: string;
  verifiedAt?: string;
  scannedAt?: string;
  issue?: string;
}

/** A federated replica account has no local password; only an issuer assertion can create its session. */
export const FEDERATED_ONLY_RECORD = '!federated-only!';

export function nowIso(): string {
  return new Date().toISOString();
}

export function bool(value: unknown): boolean {
  return Number(value) === 1 || value === true;
}

export function jsonObject(value: unknown): JsonRecord {
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as JsonRecord : {};
  } catch {
    return {};
  }
}

/** String-array column (recovery-code hashes): anything unexpected reads as "none left". */
export function jsonArray(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

export function userFromRow(row: Record<string, unknown>): SyncUser {
  return {
    accountId: String(row['account_id']),
    username: String(row['username']),
    displayName: typeof row['display_name'] === 'string' && row['display_name'].trim() ? String(row['display_name']) : String(row['username']),
    opaqueRegistrationRecord: String(row['opaque_registration_record']),
    disabled: bool(row['disabled']),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
    ...(row['last_login_at'] == null ? {} : { lastLoginAt: String(row['last_login_at']) }),
    revision: Number(row['revision'] ?? 1),
  };
}

export function opaqueLoginStateFromRow(row: Record<string, unknown>): OpaqueLoginState {
  return {
    id: String(row['login_id']),
    username: String(row['username']),
    serverLoginState: String(row['server_login_state']),
    ip: String(row['ip']),
    expiresAt: String(row['expires_at']),
    createdAt: String(row['created_at']),
    ...(row['used_at'] == null ? {} : { usedAt: String(row['used_at']) }),
  };
}

export function sessionFromRow(row: Record<string, unknown>): SyncSession {
  return {
    id: String(row['session_id']),
    username: String(row['username']),
    deviceId: String(row['device_id']),
    deviceName: String(row['device_name']),
    refreshHash: String(row['refresh_hash']),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
    expiresAt: String(row['expires_at']),
    lastSeenAt: String(row['last_seen_at']),
    ...(row['last_ip'] == null ? {} : { lastIp: String(row['last_ip']) }),
    ...(row['revoked_at'] == null ? {} : { revokedAt: String(row['revoked_at']) }),
    kind: String(row['kind'] ?? 'ledger'),
    ...(row['replica_id'] == null ? {} : { replicaId: String(row['replica_id']) }),
  };
}

export function replicaFromRow(row: Record<string, unknown>): UserReplica {
  return {
    username: String(row['username']),
    ledgerId: String(row['ledger_id']),
    replicaId: String(row['replica_id']),
    streamEpoch: String(row['stream_epoch']),
    headSeq: Number(row['head_seq'] ?? 0),
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function inviteFromRow(row: Record<string, unknown>): Invite {
  return {
    code: String(row['code']),
    createdAt: String(row['created_at']),
    disabled: bool(row['disabled']),
    ...(row['expires_at'] == null ? {} : { expiresAt: String(row['expires_at']) }),
    ...(row['used_by'] == null ? {} : { usedBy: String(row['used_by']) }),
    ...(row['used_at'] == null ? {} : { usedAt: String(row['used_at']) }),
  };
}

export function backupFromRow(row: Record<string, unknown>): ServerBackupArchive {
  const reason = String(row['reason']);
  const kind = String(row['kind']);
  if (!['auto', 'manual', 'pre-import'].includes(reason)
    || !['portable', 'device'].includes(kind)) {
    throw new Error('server backup catalog contains an invalid enum');
  }
  return {
    archiveId: String(row['archive_id']),
    ledgerId: String(row['ledger_id']),
    blobId: String(row['blob_id']),
    createdAt: String(row['created_at']),
    reason: reason as ServerBackupArchive['reason'],
    kind: kind as ServerBackupArchive['kind'],
    label: String(row['label']),
    sizeBytes: Number(row['size_bytes']),
    ...(row['source_generation'] == null ? {} : { sourceGeneration: String(row['source_generation']) }),
  };
}

