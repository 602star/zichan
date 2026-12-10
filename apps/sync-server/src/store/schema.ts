import { NodeSqliteDriver } from '@zichan/db/node';
import { OBS_SCHEMA } from '../observability.js';
import { LOG_WORKSPACE_SCHEMA, type LogWorkspaceStore } from '../log-workspace.js';
import {
  CURRENT_SERVER_SCHEMA,
  CURRENT_SERVER_SCHEMA_NAME,
  nowIso,
  type RegistrationMode,
} from './types.js';

export async function initializeSyncServerSchema(
  driver: NodeSqliteDriver,
  serverId: string,
  defaultRegistrationMode: RegistrationMode,
  logWorkspace: LogWorkspaceStore,
): Promise<void> {
    await driver.exec(`
PRAGMA temp_store = MEMORY;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA wal_autocheckpoint = 1000;
PRAGMA journal_size_limit = 67108864;`);
    const existingTables = (await driver.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )).map((row) => row.name);
    const hasServerSchema = existingTables.includes('server_schema_migrations');
    if (existingTables.length && !hasServerSchema) {
      const emptyBlobTables = new Set(['blob_objects', 'blob_replica_states',
        'blob_uploads', 'blob_user_quotas', 'blob_upload_chunks']);
      if (existingTables.some((table) => !emptyBlobTables.has(table))) {
        throw new Error('同步服务器数据库不是当前全新部署结构，请使用空数据目录重新部署');
      }
      for (const table of existingTables) {
        const count = await driver.get<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`);
        if (Number(count?.count ?? 0) > 0) {
          throw new Error('同步服务器数据库已有旧数据，请使用空数据目录重新部署');
        }
      }
    }
    if (hasServerSchema) {
      const marker = await driver.all<{ version: number; name: string }>(
        'SELECT version, name FROM server_schema_migrations',
      );
      if (marker.length !== 1 || marker[0]?.version !== CURRENT_SERVER_SCHEMA
        || marker[0]?.name !== CURRENT_SERVER_SCHEMA_NAME) {
        throw new Error('同步服务器数据库版本不匹配；开发期不升级旧库，请使用空数据目录重新部署');
      }
    }
    await driver.exec(`
CREATE TABLE IF NOT EXISTS server_schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS server_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_users (
  username TEXT PRIMARY KEY COLLATE NOCASE,
  display_name TEXT,
  opaque_registration_record TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS server_sync_group (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  group_id TEXT NOT NULL,
  main_node_id TEXT NOT NULL,
  main_public_key TEXT NOT NULL,
  main_url TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('main', 'member')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS server_sync_group_members (
  group_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  node_url TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  PRIMARY KEY (group_id, node_id)
);
CREATE TABLE IF NOT EXISTS server_sync_group_join_tokens (
  token_hash TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE TABLE IF NOT EXISTS server_sync_group_nonces (
  group_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (group_id, node_id, nonce)
);
CREATE TABLE IF NOT EXISTS server_sync_group_progress (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  last_attempt_at TEXT,
  last_success_at TEXT,
  last_error TEXT
);
CREATE TABLE IF NOT EXISTS server_sync_group_account_exports (
  account_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  exported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_user_opaque_setups (
  username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  server_setup TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_opaque_registration_setups (
  token_hash TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE,
  server_setup TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS server_ownership (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  username TEXT NOT NULL COLLATE NOCASE UNIQUE REFERENCES sync_users(username) ON DELETE RESTRICT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_account_identities (
  username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  account_id TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS federated_account_bindings (
  local_username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  issuer_node_id TEXT NOT NULL,
  subject_account_id TEXT NOT NULL,
  ledger_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  UNIQUE (issuer_node_id, subject_account_id)
);
CREATE TABLE IF NOT EXISTS federated_password_credentials (
  local_username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  source_username TEXT NOT NULL COLLATE NOCASE,
  issuer_node_id TEXT NOT NULL,
  subject_account_id TEXT NOT NULL,
  registration_record TEXT NOT NULL,
  server_setup TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  source_revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE (source_username)
);
CREATE TABLE IF NOT EXISTS relayed_account_credentials (
  ledger_id TEXT NOT NULL,
  issuer_node_id TEXT NOT NULL,
  subject_account_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  bundle_json TEXT NOT NULL,
  issuer_signature TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (ledger_id, issuer_node_id, subject_account_id)
);
CREATE TABLE IF NOT EXISTS account_directory_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ledger_id TEXT NOT NULL,
  issuer_node_id TEXT NOT NULL,
  subject_account_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_account_directory_log_ledger_seq ON account_directory_log(ledger_id, seq);
CREATE TABLE IF NOT EXISTS node_directory_cursors (
  link_id TEXT PRIMARY KEY REFERENCES node_replication_links(link_id) ON DELETE CASCADE,
  cursor INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS native_directory_exports (
  ledger_id TEXT NOT NULL,
  subject_account_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY (ledger_id, subject_account_id)
);
CREATE TABLE IF NOT EXISTS node_credential_exports (
  link_id TEXT NOT NULL REFERENCES node_replication_links(link_id) ON DELETE CASCADE,
  subject_account_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  exported_at TEXT NOT NULL,
  PRIMARY KEY (link_id, subject_account_id)
);
CREATE TABLE IF NOT EXISTS account_transfer_counters (
  username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  commit_push_requests INTEGER NOT NULL DEFAULT 0,
  commit_pull_requests INTEGER NOT NULL DEFAULT 0,
  commit_upload_bytes INTEGER NOT NULL DEFAULT 0,
  commit_download_bytes INTEGER NOT NULL DEFAULT 0,
  blob_upload_bytes INTEGER NOT NULL DEFAULT 0,
  blob_download_bytes INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_sync_runs (
  run_id TEXT NOT NULL,
  username TEXT NOT NULL COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  replica_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('converged', 'partial', 'failed')),
  pulled INTEGER NOT NULL,
  pushed INTEGER NOT NULL,
  attachment_uploads INTEGER NOT NULL,
  attachment_downloads INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  finished_at TEXT NOT NULL,
  PRIMARY KEY (username, run_id)
);
CREATE TABLE IF NOT EXISTS joined_group_registration_policy (
  source_node_id TEXT PRIMARY KEY,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  mode TEXT NOT NULL CHECK (mode IN ('open', 'invite', 'closed')),
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_account_sync_runs_user_at ON account_sync_runs(username, finished_at);
CREATE TABLE IF NOT EXISTS startup_timing_buckets (
  day TEXT NOT NULL,
  stage TEXT NOT NULL,
  latency_bucket INTEGER NOT NULL,
  samples INTEGER NOT NULL,
  duration_sum_ms INTEGER NOT NULL,
  PRIMARY KEY (day, stage, latency_bucket)
);
CREATE TABLE IF NOT EXISTS federated_login_intents (
  state_hash TEXT PRIMARY KEY,
  link_id TEXT NOT NULL REFERENCES node_replication_links(link_id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_federated_login_intents_expiry ON federated_login_intents (expires_at);
CREATE TABLE IF NOT EXISTS federated_login_codes (
  code_hash TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL REFERENCES node_replication_grants(grant_id) ON DELETE CASCADE,
  username TEXT NOT NULL COLLATE NOCASE,
  subject_account_id TEXT NOT NULL,
  state TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_federated_login_codes_expiry ON federated_login_codes (expires_at);
CREATE TABLE IF NOT EXISTS server_administrators (
  read_only INTEGER NOT NULL DEFAULT 0,
  username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  granted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS server_admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor_account_id TEXT NOT NULL,
  target_account_id TEXT,
  action TEXT NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  reason TEXT,
  request_id TEXT
);
CREATE TABLE IF NOT EXISTS registration_invite_policy (
  code TEXT PRIMARY KEY REFERENCES registration_invites(code) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_password_resets (
  account_id TEXT PRIMARY KEY REFERENCES sync_account_identities(account_id),
  code_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  issued_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_password_email_codes (
  code_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES sync_account_identities(account_id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  issued_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_password_email_limits (
  account_id TEXT PRIMARY KEY REFERENCES sync_account_identities(account_id) ON DELETE CASCADE,
  window_started_at TEXT NOT NULL,
  window_count INTEGER NOT NULL,
  last_requested_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_opaque_login_states (
  login_id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE,
  server_login_state TEXT NOT NULL,
  ip TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_opaque_login_states_expiry ON sync_opaque_login_states (expires_at);
CREATE TABLE IF NOT EXISTS sync_sessions (
  replica_id TEXT,
  session_id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  refresh_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  last_ip TEXT,
  revoked_at TEXT,
  kind TEXT NOT NULL DEFAULT 'ledger'
);
CREATE INDEX IF NOT EXISTS idx_sync_sessions_user ON sync_sessions (username, revoked_at, expires_at);
CREATE TABLE IF NOT EXISTS server_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_started_at INTEGER NOT NULL,
  hits INTEGER NOT NULL,
  blocked_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  scope TEXT,
  source TEXT
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_updated ON server_rate_limits (updated_at);
CREATE TABLE IF NOT EXISTS sync_replicas (
  username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  ledger_id TEXT NOT NULL,
  replica_id TEXT NOT NULL UNIQUE,
  stream_epoch TEXT NOT NULL,
  head_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Migration bridge: storage is still account-partitioned, but the replica
-- identity and sequence now have their own ledger slot. Legacy accounts route
-- to a slot without merging distinct histories that share a ledger ID.
CREATE TABLE IF NOT EXISTS ledger_replica_slots (
  replica_id TEXT PRIMARY KEY,
  ledger_id TEXT NOT NULL,
  stream_epoch TEXT NOT NULL,
  head_seq INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_replica_slots_ledger ON ledger_replica_slots (ledger_id);
CREATE TABLE IF NOT EXISTS ledger_account_routes (
  username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  replica_id TEXT NOT NULL REFERENCES ledger_replica_slots(replica_id),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_account_routes_slot ON ledger_account_routes (replica_id);
CREATE TRIGGER IF NOT EXISTS sync_replicas_slot_insert AFTER INSERT ON sync_replicas BEGIN
  INSERT INTO ledger_replica_slots (replica_id, ledger_id, stream_epoch, head_seq, created_at, updated_at)
    VALUES (NEW.replica_id, NEW.ledger_id, NEW.stream_epoch, NEW.head_seq, NEW.created_at, NEW.updated_at)
    ON CONFLICT(replica_id) DO UPDATE SET ledger_id = excluded.ledger_id,
      stream_epoch = excluded.stream_epoch, head_seq = excluded.head_seq, updated_at = excluded.updated_at;
  INSERT INTO ledger_account_routes (username, replica_id, created_at)
    VALUES (NEW.username, NEW.replica_id, NEW.created_at)
    ON CONFLICT(username) DO UPDATE SET replica_id = excluded.replica_id;
END;
CREATE TRIGGER IF NOT EXISTS sync_replicas_slot_update AFTER UPDATE ON sync_replicas BEGIN
  INSERT INTO ledger_replica_slots (replica_id, ledger_id, stream_epoch, head_seq, created_at, updated_at)
    VALUES (NEW.replica_id, NEW.ledger_id, NEW.stream_epoch, NEW.head_seq, NEW.created_at, NEW.updated_at)
    ON CONFLICT(replica_id) DO UPDATE SET ledger_id = excluded.ledger_id,
      stream_epoch = excluded.stream_epoch, head_seq = excluded.head_seq, updated_at = excluded.updated_at;
  INSERT INTO ledger_account_routes (username, replica_id, created_at)
    VALUES (NEW.username, NEW.replica_id, NEW.created_at)
    ON CONFLICT(username) DO UPDATE SET replica_id = excluded.replica_id;
  DELETE FROM ledger_account_routes WHERE username = OLD.username AND OLD.username <> NEW.username;
  DELETE FROM ledger_replica_slots WHERE replica_id = OLD.replica_id AND OLD.replica_id <> NEW.replica_id
    AND NOT EXISTS (SELECT 1 FROM ledger_account_routes WHERE replica_id = OLD.replica_id);
END;
CREATE TRIGGER IF NOT EXISTS sync_replicas_slot_delete AFTER DELETE ON sync_replicas BEGIN
  DELETE FROM ledger_account_routes WHERE username = OLD.username;
  DELETE FROM ledger_replica_slots WHERE replica_id = OLD.replica_id
    AND NOT EXISTS (SELECT 1 FROM ledger_account_routes WHERE replica_id = OLD.replica_id);
END;
CREATE TABLE IF NOT EXISTS node_replication_grants (
  grant_id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  ledger_id TEXT NOT NULL,
  peer_node_id TEXT NOT NULL,
  peer_public_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  renewable INTEGER NOT NULL DEFAULT 0,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_node_replication_grants_user ON node_replication_grants (username, ledger_id, revoked_at);
CREATE TABLE IF NOT EXISTS node_replication_nonces (
  grant_id TEXT NOT NULL REFERENCES node_replication_grants(grant_id) ON DELETE CASCADE,
  nonce TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (grant_id, nonce)
);
CREATE INDEX IF NOT EXISTS idx_node_replication_nonces_expiry ON node_replication_nonces (expires_at);
CREATE TABLE IF NOT EXISTS ledger_replica_group_members (
  replica_id TEXT NOT NULL REFERENCES ledger_replica_slots(replica_id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  public_key TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  retired_at TEXT,
  PRIMARY KEY (replica_id, node_id)
);
CREATE TABLE IF NOT EXISTS node_replica_health_reports (
  grant_id TEXT PRIMARY KEY REFERENCES node_replication_grants(grant_id) ON DELETE CASCADE,
  peer_node_id TEXT NOT NULL,
  peer_replica_id TEXT NOT NULL,
  peer_stream_epoch TEXT NOT NULL,
  source_replica_id TEXT NOT NULL,
  source_stream_epoch TEXT NOT NULL,
  report_json TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS node_replica_group_snapshots (
  link_id TEXT PRIMARY KEY REFERENCES node_replication_links(link_id) ON DELETE CASCADE,
  snapshot_json TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS node_replication_links (
  link_id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  ledger_id TEXT NOT NULL,
  local_stream_epoch TEXT NOT NULL,
  peer_url TEXT NOT NULL,
  peer_node_id TEXT NOT NULL,
  peer_public_key TEXT NOT NULL,
  peer_replica_id TEXT NOT NULL,
  peer_stream_epoch TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  pull_seq INTEGER NOT NULL DEFAULT 0,
  push_seq INTEGER NOT NULL DEFAULT 0,
  pull_blob_cursor TEXT NOT NULL DEFAULT '',
  push_blob_cursor TEXT NOT NULL DEFAULT '',
  pull_state_cursor TEXT NOT NULL DEFAULT '',
  push_state_cursor TEXT NOT NULL DEFAULT '',
  peer_head_seq INTEGER NOT NULL DEFAULT 0,
  local_head_seq INTEGER NOT NULL DEFAULT 0,
  peer_blob_objects INTEGER NOT NULL DEFAULT 0,
  local_blob_objects INTEGER NOT NULL DEFAULT 0,
  peer_blob_bytes INTEGER NOT NULL DEFAULT 0,
  local_blob_bytes INTEGER NOT NULL DEFAULT 0,
  pull_blob_scanned_bytes INTEGER NOT NULL DEFAULT 0,
  push_blob_scanned_bytes INTEGER NOT NULL DEFAULT 0,
  pull_blob_transferred_bytes INTEGER NOT NULL DEFAULT 0,
  push_blob_transferred_bytes INTEGER NOT NULL DEFAULT 0,
  peer_legacy_objects INTEGER NOT NULL DEFAULT 0,
  local_legacy_objects INTEGER NOT NULL DEFAULT 0,
  peer_tombstones INTEGER NOT NULL DEFAULT 0,
  local_tombstones INTEGER NOT NULL DEFAULT 0,
  pull_blob_sweep_at TEXT,
  push_blob_sweep_at TEXT,
  pull_state_sweep_at TEXT,
  push_state_sweep_at TEXT,
  inventory_matched_at TEXT,
  inventory_issue TEXT,
  inventory_blob_hash TEXT,
  physical_blob_hash TEXT,
  physical_verified_at TEXT,
  physical_scanned_at TEXT,
  physical_issue TEXT,
  last_success_at TEXT,
  last_error TEXT,
  sync_rounds INTEGER NOT NULL DEFAULT 0,
  converged_rounds INTEGER NOT NULL DEFAULT 0,
  partial_rounds INTEGER NOT NULL DEFAULT 0,
  failed_rounds INTEGER NOT NULL DEFAULT 0,
  last_round_duration_ms INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  revocation_pending INTEGER NOT NULL DEFAULT 0,
  remote_revoked_at TEXT,
  revocation_error TEXT,
  lifecycle_state TEXT NOT NULL DEFAULT 'JOINING',
  lifecycle_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (username, ledger_id, peer_node_id)
);
CREATE INDEX IF NOT EXISTS idx_node_replication_links_enabled ON node_replication_links (enabled, username);
CREATE TABLE IF NOT EXISTS replica_physical_status (
  username TEXT NOT NULL COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  ledger_id TEXT NOT NULL,
  blob_hash TEXT,
  verified_at TEXT,
  scanned_at TEXT,
  issue TEXT,
  PRIMARY KEY (username, ledger_id)
);
CREATE TABLE IF NOT EXISTS ledger_replica_requirements (
  replica_id TEXT NOT NULL REFERENCES ledger_replica_slots(replica_id) ON DELETE CASCADE,
  capability TEXT NOT NULL,
  PRIMARY KEY (replica_id, capability)
);
CREATE TABLE IF NOT EXISTS ledger_replica_blob_quotas (
  replica_id TEXT PRIMARY KEY REFERENCES ledger_replica_slots(replica_id) ON DELETE CASCADE,
  quota_bytes INTEGER NOT NULL CHECK (quota_bytes >= 1048576),
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger_replica_commits (
  replica_id TEXT NOT NULL REFERENCES ledger_replica_slots(replica_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  commit_id TEXT NOT NULL,
  ledger_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  enc_commit_json TEXT NOT NULL,
  cipher_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (replica_id, seq),
  UNIQUE (replica_id, commit_id)
);
CREATE INDEX IF NOT EXISTS idx_ledger_replica_commits_cursor ON ledger_replica_commits (replica_id, seq);
CREATE TABLE IF NOT EXISTS ledger_attachment_promises (
  replica_id TEXT PRIMARY KEY REFERENCES ledger_replica_slots(replica_id) ON DELETE CASCADE,
  commit_count INTEGER NOT NULL CHECK (commit_count >= 0),
  commit_hash TEXT NOT NULL,
  blob_count INTEGER NOT NULL CHECK (blob_count >= 0),
  blob_hash TEXT NOT NULL,
  published_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger_attachment_promise_items (
  replica_id TEXT NOT NULL REFERENCES ledger_attachment_promises(replica_id) ON DELETE CASCADE,
  blob_id TEXT NOT NULL,
  PRIMARY KEY (replica_id, blob_id)
);
CREATE TABLE IF NOT EXISTS ledger_attachment_promise_uploads (
  upload_id TEXT PRIMARY KEY,
  replica_id TEXT NOT NULL REFERENCES ledger_replica_slots(replica_id) ON DELETE CASCADE,
  username TEXT NOT NULL COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  source_node_id TEXT,
  commit_count INTEGER NOT NULL,
  commit_hash TEXT NOT NULL,
  expected_count INTEGER NOT NULL,
  expected_blob_hash TEXT,
  received_count INTEGER NOT NULL DEFAULT 0,
  last_blob_id TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachment_promise_uploads_expiry ON ledger_attachment_promise_uploads (expires_at);
CREATE INDEX IF NOT EXISTS idx_attachment_promise_uploads_source ON ledger_attachment_promise_uploads
  (replica_id, source_node_id, commit_hash, expected_blob_hash);
CREATE TABLE IF NOT EXISTS ledger_attachment_promise_upload_items (
  upload_id TEXT NOT NULL REFERENCES ledger_attachment_promise_uploads(upload_id) ON DELETE CASCADE,
  blob_id TEXT NOT NULL,
  PRIMARY KEY (upload_id, blob_id)
);
CREATE TABLE IF NOT EXISTS ledger_replica_key_envelopes (
  replica_id TEXT PRIMARY KEY REFERENCES ledger_replica_slots(replica_id) ON DELETE CASCADE,
  ledger_id TEXT NOT NULL,
  keyring_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  envelope_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_key_custody (
  username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('managed', 'relay')),
  version INTEGER NOT NULL,
  sealed_secret TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS registration_invites (
  code TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  used_by TEXT COLLATE NOCASE REFERENCES sync_users(username),
  used_at TEXT,
  disabled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS server_logs (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  level TEXT NOT NULL,
  action TEXT NOT NULL,
  message TEXT NOT NULL,
  ip TEXT,
  username TEXT COLLATE NOCASE,
  status INTEGER,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_server_logs_cursor ON server_logs (at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_server_logs_level ON server_logs (level, at DESC);
CREATE INDEX IF NOT EXISTS idx_server_logs_action ON server_logs (action, at DESC);
CREATE TABLE IF NOT EXISTS sync_user_quotas (
  username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  commit_quota_bytes INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_email_settings (
  username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  email TEXT,
  verified_at TEXT,
  pending_email TEXT,
  pending_hash TEXT,
  pending_expires_at TEXT,
  code_sent_at TEXT,
  code_attempts INTEGER NOT NULL DEFAULT 0,
  window_started_at TEXT,
  window_count INTEGER NOT NULL DEFAULT 0,
  notify_quota INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_account_email_login ON account_email_settings (email COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS account_email_outbox (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_account_email_outbox_due ON account_email_outbox (state, next_attempt_at);
CREATE TABLE IF NOT EXISTS account_notification_settings (
  username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  config_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_notification_deliveries (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL UNIQUE,
  username TEXT NOT NULL COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  period_key TEXT NOT NULL,
  status TEXT NOT NULL,
  channels_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_account_notification_deliveries_user ON account_notification_deliveries (username, created_at DESC);
CREATE TABLE IF NOT EXISTS ledger_backup_archives (
  username TEXT NOT NULL COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  replica_id TEXT NOT NULL REFERENCES ledger_replica_slots(replica_id) ON DELETE CASCADE,
  ledger_id TEXT NOT NULL,
  archive_id TEXT NOT NULL,
  blob_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  source_generation TEXT,
  deleted_at TEXT,
  PRIMARY KEY (username, replica_id, archive_id),
  UNIQUE (username, replica_id, blob_id)
);
CREATE INDEX IF NOT EXISTS idx_ledger_backup_archives_created
  ON ledger_backup_archives (username, replica_id, deleted_at, created_at DESC);
-- A replacement keeps the previous encrypted replica addressable for explicit
-- recovery. Ciphertext is copied into this checkpoint in the same SQLite
-- transaction as the replacement.
CREATE TABLE IF NOT EXISTS ledger_replacement_checkpoints (
  checkpoint_id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  replica_id TEXT NOT NULL REFERENCES ledger_replica_slots(replica_id),
  ledger_id TEXT NOT NULL,
  stream_epoch TEXT NOT NULL,
  head_seq INTEGER NOT NULL,
  envelope_json TEXT NOT NULL,
  protection_mode TEXT,
  protection_version INTEGER,
  protection_sealed_secret TEXT,
  created_at TEXT NOT NULL,
  restored_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_replacement_checkpoints_user
  ON ledger_replacement_checkpoints (username, created_at DESC);
CREATE TABLE IF NOT EXISTS ledger_replacement_checkpoint_commits (
  checkpoint_id TEXT NOT NULL REFERENCES ledger_replacement_checkpoints(checkpoint_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  commit_id TEXT NOT NULL,
  ledger_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  enc_commit_json TEXT NOT NULL,
  cipher_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (checkpoint_id, seq),
  UNIQUE (checkpoint_id, commit_id)
);
CREATE TABLE IF NOT EXISTS admin_jobs (
  job_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  params_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  target_account_id TEXT,
  started_at TEXT,
  finished_at TEXT,
  phase TEXT,
  processed INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  result_json TEXT,
  error_code TEXT,
  error_message TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  retry_of TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_jobs_created ON admin_jobs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_jobs_status ON admin_jobs (status, created_at);
CREATE TABLE IF NOT EXISTS admin_job_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id TEXT NOT NULL,
  at TEXT NOT NULL,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_job_events_job ON admin_job_events (job_id, id);
CREATE TABLE IF NOT EXISTS admin_alerts (
  alert_key TEXT PRIMARY KEY,
  rule TEXT NOT NULL,
  scope TEXT NOT NULL,
  severity TEXT NOT NULL,
  state TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  occurrences INTEGER NOT NULL DEFAULT 1,
  healthy_checks INTEGER NOT NULL DEFAULT 0,
  bad_streak INTEGER NOT NULL DEFAULT 0,
  detail_json TEXT,
  acknowledged_at TEXT,
  acknowledged_by TEXT,
  resolved_at TEXT,
  silenced_until TEXT,
  silenced_by TEXT,
  silence_reason TEXT,
  notified_at TEXT,
  notify_state TEXT,
  notify_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_alerts_state ON admin_alerts (state, last_seen_at DESC);
CREATE TABLE IF NOT EXISTS admin_audit_failures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor_account_id TEXT,
  target_account_id TEXT,
  action TEXT NOT NULL,
  code TEXT,
  message TEXT,
  reason TEXT,
  request_id TEXT,
  resolved_at TEXT,
  resolved_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_failures_at ON admin_audit_failures (at DESC);
CREATE TABLE IF NOT EXISTS admin_idempotency (
  idempotency_key TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  status INTEGER NOT NULL,
  body_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  actor_account_id TEXT,
  state TEXT NOT NULL DEFAULT 'complete'
);
CREATE INDEX IF NOT EXISTS idx_admin_idempotency_expiry ON admin_idempotency (expires_at);
CREATE TABLE IF NOT EXISTS server_metric_buckets (
  event_loop_max_ms REAL NOT NULL DEFAULT 0,
  cpu_percent REAL NOT NULL DEFAULT 0,
  external_bytes INTEGER NOT NULL DEFAULT 0,
  heap_used_bytes INTEGER NOT NULL DEFAULT 0,
  rss_bytes INTEGER NOT NULL DEFAULT 0,
  granularity TEXT NOT NULL,
  bucket_at TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  slow_requests INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  sync_push_ok INTEGER NOT NULL DEFAULT 0,
  sync_push_failed INTEGER NOT NULL DEFAULT 0,
  sync_pull_ok INTEGER NOT NULL DEFAULT 0,
  blob_ok INTEGER NOT NULL DEFAULT 0,
  blob_failed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (granularity, bucket_at)
);
CREATE TABLE IF NOT EXISTS system_metric_buckets (
  scope TEXT NOT NULL,
  granularity TEXT NOT NULL,
  bucket_at TEXT NOT NULL,
  sampled_at TEXT NOT NULL,
  cpu_percent REAL,
  memory_used_bytes INTEGER,
  memory_total_bytes INTEGER,
  disk_used_bytes INTEGER,
  disk_total_bytes INTEGER,
  disk_read_bytes_per_second REAL,
  disk_write_bytes_per_second REAL,
  network_rx_bytes_per_second REAL,
  network_tx_bytes_per_second REAL,
  PRIMARY KEY (scope, granularity, bucket_at)
);
CREATE TABLE IF NOT EXISTS traffic_page_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  visitor_hash TEXT NOT NULL,
  country TEXT,
  page TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_traffic_page_views_at ON traffic_page_views (at);
CREATE INDEX IF NOT EXISTS idx_traffic_page_views_country_at ON traffic_page_views (country, at);
CREATE TABLE IF NOT EXISTS sync_events (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  username TEXT COLLATE NOCASE,
  account_id TEXT,
  device_name TEXT,
  operation TEXT NOT NULL,
  outcome TEXT NOT NULL,
  result_code TEXT,
  category TEXT,
  commit_count INTEGER,
  bytes INTEGER,
  duration_ms INTEGER,
  request_id TEXT,
  client_kind TEXT,
  client_version TEXT,
  protocol_version TEXT
);
CREATE INDEX IF NOT EXISTS idx_sync_events_at ON sync_events (at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_events_username ON sync_events (username, at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_events_category ON sync_events (category, at DESC);
CREATE TABLE IF NOT EXISTS server_backup_records (
  retention_json TEXT,
  record_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  output_path TEXT,
  server_id TEXT,
  file_count INTEGER,
  total_bytes INTEGER,
  verified_at TEXT,
  verification_json TEXT,
  drill_json TEXT,
  error_message TEXT,
  note TEXT,
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_server_backup_records_created ON server_backup_records (created_at DESC);
CREATE TABLE IF NOT EXISTS server_maintenance_state (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_mfa (
  username TEXT PRIMARY KEY COLLATE NOCASE REFERENCES sync_users(username) ON DELETE CASCADE,
  -- Ciphertext, not the raw shared secret: a stolen database file alone does not yield
  -- working codes, because the key lives in server.secret next to it.
  secret_cipher TEXT NOT NULL,
  enabled_at TEXT NOT NULL,
  -- 1 only once a code from the authenticator proved the enrollment works.
  confirmed INTEGER NOT NULL DEFAULT 0,
  -- Highest time step already accepted; a code at or below it is a replay.
  last_step INTEGER NOT NULL DEFAULT -1,
  -- Unused recovery codes, stored as hashes and removed one at a time.
  recovery_json TEXT NOT NULL,
  enrolled_by TEXT
);
CREATE TABLE IF NOT EXISTS admin_mfa_challenges (
  challenge_id TEXT PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE,
  token_hash TEXT NOT NULL,
  ip TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_mfa_challenges_expiry ON admin_mfa_challenges (expires_at);`);
    // Rebuild the slot update trigger after checkpoint storage exists. Replacing a
    // personal ledger must not cascade-delete its attachment and backup catalogs.
    await driver.exec(`
DROP TRIGGER IF EXISTS sync_replicas_slot_update;
CREATE TRIGGER sync_replicas_slot_update AFTER UPDATE ON sync_replicas BEGIN
  INSERT INTO ledger_replica_slots (replica_id, ledger_id, stream_epoch, head_seq, created_at, updated_at)
    VALUES (NEW.replica_id, NEW.ledger_id, NEW.stream_epoch, NEW.head_seq, NEW.created_at, NEW.updated_at)
    ON CONFLICT(replica_id) DO UPDATE SET ledger_id = excluded.ledger_id,
      stream_epoch = excluded.stream_epoch, head_seq = excluded.head_seq, updated_at = excluded.updated_at;
  INSERT INTO ledger_account_routes (username, replica_id, created_at)
    VALUES (NEW.username, NEW.replica_id, NEW.created_at)
    ON CONFLICT(username) DO UPDATE SET replica_id = excluded.replica_id;
  DELETE FROM ledger_account_routes WHERE username = OLD.username AND OLD.username <> NEW.username;
  DELETE FROM ledger_replica_slots WHERE replica_id = OLD.replica_id AND OLD.replica_id <> NEW.replica_id
    AND NOT EXISTS (SELECT 1 FROM ledger_account_routes WHERE replica_id = OLD.replica_id)
    AND NOT EXISTS (SELECT 1 FROM ledger_replacement_checkpoints WHERE replica_id = OLD.replica_id);
END;`);
    await driver.exec(OBS_SCHEMA);
    await driver.exec(LOG_WORKSPACE_SCHEMA);
    const failureColumns = new Set(
      (await driver.all<{ name: string }>('PRAGMA table_info(admin_audit_failures)')).map((col) => col.name),
    );
    if (!failureColumns.has('resolved_at')) await driver.exec('ALTER TABLE admin_audit_failures ADD COLUMN resolved_at TEXT');
    if (!failureColumns.has('resolved_by')) await driver.exec('ALTER TABLE admin_audit_failures ADD COLUMN resolved_by TEXT');
    await logWorkspace.backfillLogins();
    if (!hasServerSchema) {
      await driver.run('INSERT INTO server_schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
        [CURRENT_SERVER_SCHEMA, CURRENT_SERVER_SCHEMA_NAME, nowIso()]);
    }
    const slotDrift = await driver.get(`SELECT 1 FROM sync_replicas owner
      LEFT JOIN ledger_account_routes route ON route.username = owner.username
      LEFT JOIN ledger_replica_slots slot ON slot.replica_id = route.replica_id
      WHERE route.replica_id IS NULL OR slot.replica_id IS NULL
        OR slot.replica_id <> owner.replica_id OR slot.ledger_id <> owner.ledger_id
        OR slot.stream_epoch <> owner.stream_epoch OR slot.head_seq <> owner.head_seq
      LIMIT 1`);
    if (slotDrift) throw new Error('账本副本槽位与账号绑定不一致，已停止启动');
    const envelopeDrift = await driver.get(`SELECT 1 FROM ledger_replica_key_envelopes envelope
      LEFT JOIN ledger_replica_slots slot ON slot.replica_id = envelope.replica_id
      WHERE slot.replica_id IS NULL OR slot.ledger_id <> envelope.ledger_id LIMIT 1`);
    if (envelopeDrift) throw new Error('账本副本密钥包与副本槽位账本不一致，已停止启动');
    await driver.transaction(async (driver) => {
      await driver.run(`UPDATE sync_sessions SET replica_id =
        (SELECT route.replica_id FROM ledger_account_routes route WHERE route.username = sync_sessions.username)
        WHERE replica_id IS NULL AND kind = 'ledger'`);
    });
    const at = nowIso();
    const persistedServer = await driver.get<{ value: string }>('SELECT value FROM server_meta WHERE key = ?', ['server_id']);
    if (persistedServer && persistedServer.value !== serverId) throw new Error('server-id 与 SQLite 主库不匹配');
    await driver.run('INSERT OR IGNORE INTO server_meta (key, value, updated_at) VALUES (?, ?, ?)', ['server_id', serverId, at]);
    await driver.run('INSERT OR IGNORE INTO server_meta (key, value, updated_at) VALUES (?, ?, ?)', ['registration_mode', defaultRegistrationMode, at]);
    await driver.run('INSERT OR IGNORE INTO server_meta (key, value, updated_at) VALUES (?, ?, ?)', ['registration_policy_revision', '1', at]);
}
