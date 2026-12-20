import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import { statfsSync } from 'node:fs';
import { dirname } from 'node:path';
import type { SqlDriver } from '@zichan/db';
import { cursorValue, readCursor, resolveSort, type ResolvedSort } from '../list-sort.js';
import { logRequestContext, safeLogValue } from '../log-context.js';
import {
  LOG_SORT_OPTIONS,
  INVITE_STATE_SQL,
  INVITE_SORT_OPTIONS,
  ROLE_SQL,
  ServerStoreError,
  CURRENT_SERVER_SCHEMA,
  LOG_RETENTION,
  requiredReplicaMigrationBytes,
  unlimitedQuotaRole,
  nowIso,
  jsonObject,
  replicaFromRow,
  inviteFromRow,
  backupFromRow,
  type ServerLogLevel,
  type JsonRecord,
  type LedgerProtection,
  type UserReplica,
  type StoredCommit,
  type Invite,
  type ServerLog,
  type ServerStatus,
  type ServerBackupArchive,
  type LedgerReplacementCheckpoint,
} from './types.js';
import { SyncServerFederationStore } from './federation.js';

export class SyncServerReplicaStore extends SyncServerFederationStore {
  async createFederatedLoginState(state: string, linkId: string): Promise<void> {
    await this.ready;
    const link = await this.driver.get('SELECT 1 FROM node_replication_links WHERE link_id = ? AND enabled = 1', [linkId]);
    if (!link) throw new ServerStoreError('LINK_NOT_FOUND', 404, '统一登录节点链路不存在');
    const stateHash = createHash('sha256').update(state).digest('hex');
    await this.driver.run('DELETE FROM federated_login_intents WHERE expires_at <= ?', [nowIso()]);
    await this.driver.run('INSERT INTO federated_login_intents (state_hash, link_id, expires_at) VALUES (?, ?, ?)',
      [stateHash, linkId, new Date(Date.now() + 5 * 60_000).toISOString()]);
  }

  async consumeFederatedLoginState(state: string): Promise<string | undefined> {
    await this.ready;
    const stateHash = createHash('sha256').update(state).digest('hex');
    return this.driver.transaction(async (driver) => {
      const at = nowIso();
      const row = await driver.get<{ link_id: string }>(
        'SELECT link_id FROM federated_login_intents WHERE state_hash = ? AND used_at IS NULL AND expires_at > ?', [stateHash, at]);
      if (!row) return undefined;
      const result = await driver.run('UPDATE federated_login_intents SET used_at = ? WHERE state_hash = ? AND used_at IS NULL', [at, stateHash]);
      return result.changes === 1 ? row.link_id : undefined;
    });
  }

  async issueFederatedLoginCode(grantId: string, username: string, subjectAccountId: string, state: string): Promise<string> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const at = nowIso();
      const grant = await driver.get<{ username: string; ledger_id: string }>(
        'SELECT username, ledger_id FROM node_replication_grants WHERE grant_id = ? AND revoked_at IS NULL AND expires_at > ?', [grantId, at]);
      if (!grant) throw new ServerStoreError('GRANT_REVOKED', 403, '复制授权已失效');
      const account = await driver.get<{ account_id: string; disabled: number }>(`
        SELECT identity.account_id, user.disabled FROM sync_account_identities identity
        JOIN sync_users user ON user.username = identity.username WHERE identity.username = ?`, [username]);
      const ownerRoute = await driver.get<{ replica_id: string; ledger_id: string }>(`
        SELECT slot.replica_id, slot.ledger_id FROM ledger_account_routes route
        JOIN ledger_replica_slots slot ON slot.replica_id = route.replica_id
        WHERE route.username = ?`, [grant.username]);
      const foreignIdentity = await driver.get('SELECT 1 FROM federated_account_bindings WHERE local_username = ?', [username]);
      if (foreignIdentity) throw new ServerStoreError('ISSUER_REQUIRED', 403,
        '本节点不能替其他身份节点签发统一登录凭据');
      if (!account || Number(account.disabled) || account.account_id !== subjectAccountId
        || !ownerRoute || ownerRoute.ledger_id !== grant.ledger_id) {
        throw new ServerStoreError('LEDGER_ACCESS_DENIED', 403, '当前账号没有该账本的访问权');
      }
      await this.assertLedgerAccessOnReplica(driver, username, ownerRoute.replica_id, 'read');
      const code = randomBytes(32).toString('base64url');
      await driver.run('DELETE FROM federated_login_codes WHERE expires_at <= ?', [at]);
      await driver.run(`INSERT INTO federated_login_codes
        (code_hash, grant_id, username, subject_account_id, state, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
      [createHash('sha256').update(code).digest('hex'), grantId, username, subjectAccountId, state,
        new Date(Date.now() + 60_000).toISOString()]);
      return code;
    });
  }

  async consumeFederatedLoginCode(grantId: string, code: string, state: string): Promise<{ username: string; subjectAccountId: string } | undefined> {
    await this.ready;
    const codeHash = createHash('sha256').update(code).digest('hex');
    return this.driver.transaction(async (driver) => {
      const at = nowIso();
      const row = await driver.get<{ username: string; subject_account_id: string }>(
        `SELECT c.username, c.subject_account_id FROM federated_login_codes c
         JOIN node_replication_grants g ON g.grant_id = c.grant_id
         WHERE c.code_hash = ? AND c.grant_id = ? AND c.state = ? AND c.used_at IS NULL AND c.expires_at > ?
           AND g.revoked_at IS NULL AND g.expires_at > ?`, [codeHash, grantId, state, at, at]);
      if (!row) return undefined;
      const result = await driver.run('UPDATE federated_login_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL', [at, codeHash]);
      return result.changes === 1 ? { username: row.username, subjectAccountId: row.subject_account_id } : undefined;
    });
  }

  async bindReplica(username: string, ledgerId: string): Promise<UserReplica> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const routed = await driver.get<Record<string, unknown>>(`SELECT route.username, slot.ledger_id,
        slot.replica_id, slot.stream_epoch, slot.head_seq, slot.created_at, slot.updated_at
        FROM ledger_account_routes route JOIN ledger_replica_slots slot ON slot.replica_id = route.replica_id
        WHERE route.username = ?`, [username]);
      if (routed) {
        const replica = replicaFromRow(routed);
        if (replica.ledgerId !== ledgerId) throw new ServerStoreError('LEDGER_MISMATCH', 409, 'account is already bound to another ledger');
        return replica;
      }
      const row = await driver.get<Record<string, unknown>>('SELECT * FROM sync_replicas WHERE username = ?', [username]);
      if (row) {
        const replica = replicaFromRow(row);
        if (replica.ledgerId !== ledgerId) throw new ServerStoreError('LEDGER_MISMATCH', 409, 'account is already bound to another ledger');
        return replica;
      }
      const at = nowIso();
      const replica: UserReplica = {
        username, ledgerId,
        replicaId: `rep-${randomBytes(12).toString('hex')}`,
        streamEpoch: `epoch-${randomBytes(12).toString('hex')}`,
        headSeq: 0, createdAt: at, updatedAt: at,
      };
      await driver.run(
        'INSERT INTO sync_replicas (username, ledger_id, replica_id, stream_epoch, head_seq, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
        [username, ledgerId, replica.replicaId, replica.streamEpoch, at, at],
      );
      await driver.run(`UPDATE sync_sessions SET replica_id = ?, updated_at = ?
        WHERE username = ? AND kind = 'ledger' AND replica_id IS NULL`,
      [replica.replicaId, at, username]);
      return replica;
    });
  }

  protected async saveReplacementCheckpoint(driver: SqlDriver, username: string, replica: UserReplica, at: string): Promise<{
    mode: string; version: number; sealed_secret: string | null;
  } | undefined> {
    const activeEnvelope = await driver.get<{ keyring_id: string; generation: number; envelope_json: string }>(
      'SELECT keyring_id, generation, envelope_json FROM ledger_replica_key_envelopes WHERE replica_id = ? AND ledger_id = ?',
      [replica.replicaId, replica.ledgerId]);
    if (!activeEnvelope) throw new ServerStoreError('REPLACEMENT_BACKUP_INCOMPLETE', 409,
      '账本密钥包缺失，不能建立可恢复的替换检查点');
    const commitSize = await driver.get<{ bytes: number; count: number; first_seq: number | null;
      last_seq: number | null; wrong_ledger: number }>(`SELECT COALESCE(SUM(cipher_bytes), 0) AS bytes,
        COUNT(*) AS count, MIN(seq) AS first_seq, MAX(seq) AS last_seq,
        COALESCE(SUM(CASE WHEN ledger_id <> ? THEN 1 ELSE 0 END), 0) AS wrong_ledger
        FROM ledger_replica_commits WHERE replica_id = ?`, [replica.ledgerId, replica.replicaId]);
    if (Number(commitSize?.count) !== replica.headSeq || Number(commitSize?.wrong_ledger) !== 0
      || replica.headSeq > 0 && (Number(commitSize?.first_seq) !== 1
        || Number(commitSize?.last_seq) !== replica.headSeq)
    ) {
      throw new ServerStoreError('REPLACEMENT_BACKUP_INCOMPLETE', 409,
        '原账本提交副本尚未核对一致，不能安全替换');
    }
    const required = requiredReplicaMigrationBytes(Number(commitSize?.bytes ?? 0), Number(commitSize?.count ?? 0));
    if (required > 0n) {
      let available: bigint;
      try {
        const disk = statfsSync(dirname(this.databaseFile), { bigint: true });
        available = disk.bavail * disk.bsize;
      } catch {
        throw new ServerStoreError('REPLACEMENT_SPACE_UNKNOWN', 507, '无法检查备份空间，旧账本未替换');
      }
      if (available < required) throw new ServerStoreError('REPLACEMENT_SPACE_INSUFFICIENT', 507,
        `保存旧账本检查点需要约 ${required} 字节可用空间，旧账本未替换`);
    }
    const oldProtection = await driver.get<{
      mode: string; version: number; sealed_secret: string | null;
    }>('SELECT mode, version, sealed_secret FROM sync_key_custody WHERE username = ?', [username]);
    const checkpointId = `checkpoint-${randomBytes(16).toString('hex')}`;
    await driver.run(`INSERT INTO ledger_replacement_checkpoints
      (checkpoint_id, username, replica_id, ledger_id, stream_epoch, head_seq, envelope_json,
        protection_mode, protection_version, protection_sealed_secret, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [checkpointId, username, replica.replicaId, replica.ledgerId, replica.streamEpoch,
      replica.headSeq, activeEnvelope.envelope_json, oldProtection?.mode ?? null,
      oldProtection?.version ?? null, oldProtection?.sealed_secret ?? null, at]);
    await driver.run(`INSERT INTO ledger_replacement_checkpoint_commits
      (checkpoint_id, seq, commit_id, ledger_id, content_hash, enc_commit_json, cipher_bytes, created_at)
      SELECT ?, seq, commit_id, ledger_id, content_hash, enc_commit_json, cipher_bytes, created_at
      FROM ledger_replica_commits WHERE replica_id = ?`, [checkpointId, replica.replicaId]);
    const copied = await driver.get<{ count: number }>(
      'SELECT COUNT(*) AS count FROM ledger_replacement_checkpoint_commits WHERE checkpoint_id = ?', [checkpointId]);
    if (Number(copied?.count) !== replica.headSeq) throw new ServerStoreError('REPLACEMENT_BACKUP_INCOMPLETE', 409,
      '旧账本检查点不完整，旧账本未替换');
    return oldProtection;
  }

  /** Replace only the explicitly confirmed replica, including its initial encrypted data. */
  async replaceReplica(username: string, sessionId: string, expected: { ledgerId: string; streamEpoch: string }, envelope: JsonRecord, commits: Omit<StoredCommit, 'seq' | 'cipherBytes' | 'createdAt'>[], protection?: Omit<LedgerProtection, 'version'>): Promise<UserReplica> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const at = nowIso();
      const actor = await driver.get<{ replica_id: string | null }>(
        'SELECT replica_id FROM sync_sessions WHERE username = ? AND session_id = ? AND revoked_at IS NULL AND expires_at > ?',
        [username, sessionId, at]);
      if (!actor) throw new ServerStoreError('SESSION_REVOKED', 401, '请重新登录后再替换账本');
      const row = await driver.get<Record<string, unknown>>('SELECT * FROM sync_replicas WHERE username = ?', [username]);
      const current = row ? replicaFromRow(row) : undefined;
      if (current && actor.replica_id && actor.replica_id !== current.replicaId) {
        throw new ServerStoreError('LEGACY_REPLACEMENT_SCOPE', 409, '不能用另一个账本的会话替换旧账本');
      }
      const ledgerId = String(envelope.ledgerId);
      // A lost response can be retried without deleting any newly synchronized commits.
      if (current?.ledgerId === ledgerId) {
        const stored = await driver.get<{ envelope_json: string }>(
          'SELECT envelope_json FROM ledger_replica_key_envelopes WHERE replica_id = ?', [current.replicaId]);
        if (stored?.envelope_json === JSON.stringify(envelope)) return current;
      }
      if (!current || current.ledgerId !== expected.ledgerId || current.streamEpoch !== expected.streamEpoch || ledgerId === current.ledgerId) {
        throw new ServerStoreError('LEDGER_MISMATCH', 409, '服务器账本已变化，请重新登录并确认要替换的账本');
      }
      const quota = await driver.get<{ commit_quota_bytes: number }>('SELECT commit_quota_bytes FROM sync_user_quotas WHERE username = ?', [username]);
      const quotaRole = await driver.get<{ role: string }>(`SELECT ${ROLE_SQL} AS role FROM sync_users u LEFT JOIN server_administrators a ON a.username = u.username LEFT JOIN server_ownership o ON o.username = u.username WHERE u.username = ?`, [username]);
      const bytes = commits.reduce((sum, commit) => sum + Buffer.byteLength(JSON.stringify(commit.encCommit)), 0);
      if (!unlimitedQuotaRole(quotaRole?.role) && bytes > Number(quota?.commit_quota_bytes ?? this.defaultCommitQuotaBytes)) throw new ServerStoreError('COMMIT_QUOTA_EXCEEDED', 507, 'encrypted commit quota exceeded');
      const oldProtection = await this.saveReplacementCheckpoint(driver, username, current, at);
      await driver.run('DELETE FROM ledger_replica_commits WHERE replica_id = ?', [current.replicaId]);
      await driver.run('DELETE FROM ledger_replica_key_envelopes WHERE replica_id = ?', [current.replicaId]);
      const next = { ...current, ledgerId, replicaId: `rep-${randomBytes(12).toString('hex')}`, streamEpoch: `epoch-${randomBytes(12).toString('hex')}`, headSeq: commits.length, updatedAt: at };
      await driver.run('UPDATE sync_replicas SET ledger_id = ?, replica_id = ?, stream_epoch = ?, head_seq = ?, updated_at = ? WHERE username = ?', [ledgerId, next.replicaId, next.streamEpoch, next.headSeq, at, username]);
      await driver.run('DELETE FROM replica_physical_status WHERE username = ? AND ledger_id IN (?, ?)',
        [username, current.ledgerId, ledgerId]);
      await driver.run(`INSERT INTO ledger_replica_blob_quotas (replica_id, quota_bytes, updated_at)
        SELECT ?, quota_bytes, ? FROM ledger_replica_blob_quotas WHERE replica_id = ?`,
      [next.replicaId, at, current.replicaId]);
      await driver.run(`INSERT INTO ledger_replica_key_envelopes
        (replica_id, ledger_id, keyring_id, generation, envelope_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
      [next.replicaId, ledgerId, String(envelope.keyringId), Number(envelope.generation), JSON.stringify(envelope), at]);
      if (protection) {
        await driver.run('INSERT INTO sync_key_custody (username, mode, version, sealed_secret, updated_at) VALUES (?, ?, 1, ?, ?) ON CONFLICT(username) DO UPDATE SET mode = excluded.mode, version = sync_key_custody.version + 1, sealed_secret = excluded.sealed_secret, updated_at = excluded.updated_at', [username, protection.mode, protection.sealedSecret, at]);
      } else if (oldProtection) {
        throw new ServerStoreError('CUSTODY_REQUIRED', 409, '替换账本必须提供托管密钥');
      }
      for (const [index, commit] of commits.entries()) {
        if (commit.ledgerId !== ledgerId) throw new ServerStoreError('LEDGER_MISMATCH', 409, 'initial commit belongs to another ledger');
        const encoded = JSON.stringify(commit.encCommit);
        await driver.run(`INSERT INTO ledger_replica_commits
          (replica_id, seq, commit_id, ledger_id, content_hash, enc_commit_json, cipher_bytes, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [next.replicaId, index + 1, commit.commitId, ledgerId, commit.contentHash,
          encoded, Buffer.byteLength(encoded), at]);
      }
      await driver.run('UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE username = ? AND session_id <> ?', [at, at, username, sessionId]);
      await driver.run('UPDATE node_replication_links SET enabled = 0, updated_at = ? WHERE username = ? AND ledger_id = ?', [at, username, current.ledgerId]);
      await driver.run('UPDATE node_replication_grants SET revoked_at = COALESCE(revoked_at, ?) WHERE username = ? AND ledger_id = ?', [at, username, current.ledgerId]);
      await driver.run('UPDATE sync_sessions SET replica_id = ?, updated_at = ? WHERE session_id = ?',
        [next.replicaId, at, sessionId]);
      return next;
    });
  }

  async getKeyEnvelope(username: string, ledgerId: string, access: 'account' | 'node' = 'account',
    replicaId?: string): Promise<JsonRecord | undefined> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (access === 'account' && replica?.ledgerId === ledgerId) {
      await this.assertLedgerAccessOnReplica(this.driver, username, replica.replicaId, 'read');
    }
    if (!replica || replica.ledgerId !== ledgerId) return undefined;
    const row = await this.driver.get<{ envelope_json: string }>(
      'SELECT envelope_json FROM ledger_replica_key_envelopes WHERE replica_id = ? AND ledger_id = ?',
      [replica.replicaId, ledgerId]);
    return row ? jsonObject(row.envelope_json) : undefined;
  }

  async putKeyEnvelope(
    username: string,
    ledgerId: string,
    keyringId: string,
    generation: number,
    envelope: JsonRecord,
    access: 'account' | 'node' = 'account',
    replicaId?: string,
  ): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      const replica = await this.accountReplicaRow(driver, username, replicaId);
      if (replica?.ledger_id !== ledgerId) throw new ServerStoreError('LEDGER_MISMATCH', 409, 'account is bound to another ledger');
      if (access === 'account') await this.assertLedgerAccessOnReplica(driver, username, replica.replica_id, 'manage');
      const legacyOwner = await driver.get<{ username: string }>('SELECT username FROM sync_replicas WHERE replica_id = ?', [replica.replica_id]);
      if (legacyOwner?.username !== username) {
        throw new ServerStoreError('KEY_ENVELOPE_OWNER_REQUIRED', 403, '共享副本旧密钥包只能由原账号维护');
      }
      const current = await driver.get<{ keyring_id: string; generation: number; envelope_json: string }>(
        'SELECT keyring_id, generation, envelope_json FROM ledger_replica_key_envelopes WHERE replica_id = ?',
        [replica.replica_id],
      );
      const serialized = JSON.stringify(envelope);
      if (current) {
        if (current.keyring_id !== keyringId) throw new ServerStoreError('KEYRING_MISMATCH', 409, 'a different ledger keyring is already stored');
        if (Number(current.generation) > generation) throw new ServerStoreError('STALE_KEY_ENVELOPE', 409, 'a newer key envelope is already stored');
        if (Number(current.generation) === generation && current.envelope_json !== serialized) {
          throw new ServerStoreError('KEY_ENVELOPE_COLLISION', 409, 'same key generation has different ciphertext');
        }
        if (Number(current.generation) === generation) return;
      }
      await driver.run(
        `INSERT OR REPLACE INTO ledger_replica_key_envelopes
         (replica_id, ledger_id, keyring_id, generation, envelope_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [replica.replica_id, ledgerId, keyringId, generation, serialized, nowIso()],
      );
    });
  }

  async putBackupArchive(
    username: string,
    ledgerId: string,
    archive: Omit<ServerBackupArchive, 'ledgerId'>,
    replicaId?: string,
  ): Promise<ServerBackupArchive> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (replica?.ledgerId !== ledgerId) {
      throw new ServerStoreError('LEDGER_MISMATCH', 409, '备份账本与当前会话不匹配');
    }
    const existing = await this.driver.get<Record<string, unknown>>(
      `SELECT * FROM ledger_backup_archives
       WHERE username = ? AND replica_id = ? AND archive_id = ?`,
      [username, replica.replicaId, archive.archiveId],
    );
    if (existing) {
      const current = backupFromRow(existing);
      if (current.blobId !== archive.blobId || current.sizeBytes !== archive.sizeBytes) {
        throw new ServerStoreError('BACKUP_ID_COLLISION', 409, 'backup archive id already has different content');
      }
      if (existing['deleted_at'] != null) {
        await this.driver.run(
          `UPDATE ledger_backup_archives SET deleted_at = NULL
           WHERE username = ? AND replica_id = ? AND archive_id = ?`,
          [username, replica.replicaId, archive.archiveId],
        );
      }
      return { ...current, label: archive.label };
    }
    await this.driver.run(
      `INSERT INTO ledger_backup_archives
       (username, replica_id, ledger_id, archive_id, blob_id, created_at, reason, kind, label,
        size_bytes, source_generation, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
      [
        username,
        replica.replicaId,
        ledgerId,
        archive.archiveId,
        archive.blobId,
        archive.createdAt,
        archive.reason,
        archive.kind,
        archive.label,
        archive.sizeBytes,
        archive.sourceGeneration ?? null,
      ],
    );
    return { ...archive, ledgerId };
  }

  async listBackupArchives(
    username: string,
    ledgerId: string,
    limit = 100,
    replicaId?: string,
  ): Promise<ServerBackupArchive[]> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (replica?.ledgerId !== ledgerId) {
      throw new ServerStoreError('LEDGER_MISMATCH', 409, '备份账本与当前会话不匹配');
    }
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT * FROM ledger_backup_archives
       WHERE username = ? AND replica_id = ? AND deleted_at IS NULL
       ORDER BY created_at DESC, archive_id DESC LIMIT ?`,
      [username, replica.replicaId, Math.max(1, Math.min(500, Math.trunc(limit)))],
    );
    return rows.map(backupFromRow);
  }

  async removeBackupArchive(
    username: string,
    ledgerId: string,
    archiveId: string,
    replicaId?: string,
  ): Promise<ServerBackupArchive | undefined> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (replica?.ledgerId !== ledgerId) {
      throw new ServerStoreError('LEDGER_MISMATCH', 409, '备份账本与当前会话不匹配');
    }
    return this.driver.transaction(async (driver) => {
      const row = await driver.get<Record<string, unknown>>(
        `SELECT * FROM ledger_backup_archives
         WHERE username = ? AND replica_id = ? AND archive_id = ? AND deleted_at IS NULL`,
        [username, replica.replicaId, archiveId],
      );
      if (!row) return undefined;
      await driver.run(
        `UPDATE ledger_backup_archives SET deleted_at = ?
         WHERE username = ? AND replica_id = ? AND archive_id = ? AND deleted_at IS NULL`,
        [nowIso(), username, replica.replicaId, archiveId],
      );
      return backupFromRow(row);
    });
  }

  async listReplacementCheckpoints(username: string): Promise<LedgerReplacementCheckpoint[]> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>(`SELECT checkpoint.checkpoint_id,
      checkpoint.ledger_id, checkpoint.replica_id, checkpoint.stream_epoch,
      checkpoint.head_seq, checkpoint.created_at, checkpoint.restored_at
      FROM ledger_replacement_checkpoints checkpoint
      JOIN ledger_replica_slots slot ON slot.replica_id = checkpoint.replica_id
        AND slot.ledger_id = checkpoint.ledger_id
        AND slot.stream_epoch = checkpoint.stream_epoch
        AND slot.head_seq = checkpoint.head_seq
      WHERE checkpoint.username = ? AND checkpoint.replica_id <>
        COALESCE((SELECT replica_id FROM sync_replicas WHERE username = ?), '')
        AND NOT EXISTS (SELECT 1 FROM ledger_replica_commits active
          WHERE active.replica_id = checkpoint.replica_id)
      ORDER BY checkpoint.created_at DESC, checkpoint.checkpoint_id DESC LIMIT 30`, [username, username]);
    return rows.map((row) => ({
      checkpointId: String(row['checkpoint_id']), ledgerId: String(row['ledger_id']),
      replicaId: String(row['replica_id']), streamEpoch: String(row['stream_epoch']),
      headSeq: Number(row['head_seq']), createdAt: String(row['created_at']),
      ...(row['restored_at'] ? { restoredAt: String(row['restored_at']) } : {}),
    }));
  }

  /** Restore an encrypted personal replica without discarding the currently active one. */
  async restoreReplacementCheckpoint(username: string, sessionId: string,
    expected: { ledgerId: string; streamEpoch: string }, checkpointId: string): Promise<UserReplica> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const at = nowIso();
      const actor = await driver.get<{ replica_id: string | null }>(
        'SELECT replica_id FROM sync_sessions WHERE username = ? AND session_id = ? AND revoked_at IS NULL AND expires_at > ?',
        [username, sessionId, at]);
      if (!actor) throw new ServerStoreError('SESSION_REVOKED', 401, '请重新登录后再恢复账本');
      const row = await driver.get<Record<string, unknown>>('SELECT * FROM sync_replicas WHERE username = ?', [username]);
      const current = row ? replicaFromRow(row) : undefined;
      if (!current || actor.replica_id && actor.replica_id !== current.replicaId) {
        throw new ServerStoreError('LEGACY_REPLACEMENT_SCOPE', 409, '只能恢复此账号当前的个人账本');
      }
      const checkpoint = await driver.get<{
        checkpoint_id: string; replica_id: string; ledger_id: string; stream_epoch: string;
        head_seq: number; envelope_json: string; protection_mode: string | null;
        protection_sealed_secret: string | null;
      }>(`SELECT * FROM ledger_replacement_checkpoints
        WHERE checkpoint_id = ? AND username = ?`, [checkpointId, username]);
      if (!checkpoint) throw new ServerStoreError('CHECKPOINT_NOT_FOUND', 404, '找不到此账号的替换前检查点');
      if (current.replicaId === checkpoint.replica_id) return current;
      if (current.ledgerId !== expected.ledgerId || current.streamEpoch !== expected.streamEpoch) {
        throw new ServerStoreError('LEDGER_MISMATCH', 409, '当前账本已变化，请刷新后重新确认恢复');
      }
      const target = await driver.get<{ ledger_id: string; stream_epoch: string; head_seq: number }>(
        'SELECT ledger_id, stream_epoch, head_seq FROM ledger_replica_slots WHERE replica_id = ?', [checkpoint.replica_id]);
      const targetRoutes = await driver.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM ledger_account_routes WHERE replica_id = ?', [checkpoint.replica_id]);
      const targetCommits = await driver.get<{ count: number }>(
        'SELECT COUNT(*) AS count FROM ledger_replica_commits WHERE replica_id = ?', [checkpoint.replica_id]);
      const saved = await driver.get<{ count: number; first_seq: number | null; last_seq: number | null; wrong_ledger: number }>(`
        SELECT COUNT(*) AS count, MIN(seq) AS first_seq, MAX(seq) AS last_seq,
          COALESCE(SUM(CASE WHEN ledger_id <> ? THEN 1 ELSE 0 END), 0) AS wrong_ledger
        FROM ledger_replacement_checkpoint_commits WHERE checkpoint_id = ?`,
      [checkpoint.ledger_id, checkpointId]);
      if (!target || target.ledger_id !== checkpoint.ledger_id || target.stream_epoch !== checkpoint.stream_epoch
        || Number(target.head_seq) !== Number(checkpoint.head_seq) || Number(targetRoutes?.count) !== 0
        || Number(targetCommits?.count) !== 0 || Number(saved?.count) !== Number(checkpoint.head_seq)
        || Number(saved?.wrong_ledger) !== 0 || Number(checkpoint.head_seq) > 0
          && (Number(saved?.first_seq) !== 1 || Number(saved?.last_seq) !== Number(checkpoint.head_seq))) {
        throw new ServerStoreError('CHECKPOINT_INCOMPLETE', 409, '旧副本检查点或附件目录已变化，请从整机备份恢复');
      }
      const envelope = jsonObject(checkpoint.envelope_json);
      if (envelope.ledgerId !== checkpoint.ledger_id || typeof envelope.keyringId !== 'string'
        || !Number.isSafeInteger(envelope.generation)) {
        throw new ServerStoreError('CHECKPOINT_INCOMPLETE', 409, '旧账本密钥包检查失败');
      }
      await this.saveReplacementCheckpoint(driver, username, current, at);
      await driver.run('DELETE FROM ledger_replica_commits WHERE replica_id = ?', [current.replicaId]);
      await driver.run('DELETE FROM ledger_replica_key_envelopes WHERE replica_id = ?', [current.replicaId]);
      await driver.run(`UPDATE sync_replicas SET ledger_id = ?, replica_id = ?, stream_epoch = ?,
         head_seq = ?, updated_at = ? WHERE username = ?`,
      [checkpoint.ledger_id, checkpoint.replica_id, checkpoint.stream_epoch, checkpoint.head_seq, at, username]);
      await driver.run('DELETE FROM replica_physical_status WHERE username = ? AND ledger_id IN (?, ?)',
        [username, current.ledgerId, checkpoint.ledger_id]);
      await driver.run(`INSERT INTO ledger_replica_key_envelopes
        (replica_id, ledger_id, keyring_id, generation, envelope_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
      [checkpoint.replica_id, checkpoint.ledger_id, String(envelope.keyringId),
        Number(envelope.generation), checkpoint.envelope_json, at]);
      await driver.run(`INSERT INTO ledger_replica_commits
        (replica_id, seq, commit_id, ledger_id, content_hash, enc_commit_json, cipher_bytes, created_at)
        SELECT ?, seq, commit_id, ledger_id, content_hash, enc_commit_json, cipher_bytes, created_at
        FROM ledger_replacement_checkpoint_commits WHERE checkpoint_id = ? ORDER BY seq`,
      [checkpoint.replica_id, checkpointId]);
      if (checkpoint.protection_mode) {
        await driver.run(`INSERT INTO sync_key_custody
          (username, mode, version, sealed_secret, updated_at) VALUES (?, ?, 1, ?, ?)
          ON CONFLICT(username) DO UPDATE SET mode = excluded.mode,
            version = sync_key_custody.version + 1,
            sealed_secret = excluded.sealed_secret, updated_at = excluded.updated_at`,
        [username, checkpoint.protection_mode, checkpoint.protection_sealed_secret, at]);
      } else {
        await driver.run('DELETE FROM sync_key_custody WHERE username = ?', [username]);
      }
      await driver.run('UPDATE ledger_replacement_checkpoints SET restored_at = ? WHERE checkpoint_id = ?', [at, checkpointId]);
      await driver.run('UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE username = ? AND session_id <> ?', [at, at, username, sessionId]);
      await driver.run('UPDATE sync_sessions SET replica_id = ?, updated_at = ? WHERE session_id = ?',
        [checkpoint.replica_id, at, sessionId]);
      await driver.run('UPDATE node_replication_links SET enabled = 0, updated_at = ? WHERE username = ? AND ledger_id = ?',
        [at, username, current.ledgerId]);
      await driver.run('UPDATE node_replication_grants SET revoked_at = COALESCE(revoked_at, ?) WHERE username = ? AND ledger_id = ?',
        [at, username, current.ledgerId]);
      return { ...current, ledgerId: checkpoint.ledger_id, replicaId: checkpoint.replica_id,
        streamEpoch: checkpoint.stream_epoch, headSeq: Number(checkpoint.head_seq), updatedAt: at };
    });
  }

  async listCommits(username: string, after: number, limit: number, access: 'account' | 'node' = 'account',
    replicaId?: string): Promise<{ commits: StoredCommit[]; headSeq: number; nextSeq: number; hasMore: boolean }> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
    if (access === 'account') await this.assertLedgerAccessOnReplica(this.driver, username, replica.replicaId, 'read');
    const rows = await this.driver.all<Record<string, unknown>>(`SELECT * FROM ledger_replica_commits WHERE replica_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
      [replica.replicaId, after, limit]);
    const commits = rows.map((row): StoredCommit => ({
      seq: Number(row['seq']), commitId: String(row['commit_id']), ledgerId: String(row['ledger_id']),
      contentHash: String(row['content_hash']), encCommit: jsonObject(row['enc_commit_json']),
      cipherBytes: Number(row['cipher_bytes']), createdAt: String(row['created_at']),
    }));
    const nextSeq = commits.at(-1)?.seq ?? after;
    return { commits, headSeq: replica.headSeq, nextSeq, hasMore: nextSeq < replica.headSeq };
  }

  async listLedgerRequirements(username: string, ledgerId: string, replicaId?: string): Promise<string[]> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (!replica || replica.ledgerId !== ledgerId) return [];
    const rows = await this.driver.all<{ capability: string }>(
      `SELECT capability FROM ledger_replica_requirements
       WHERE replica_id = ? ORDER BY capability`, [replica.replicaId]);
    return rows.map((row) => row.capability);
  }

  async pushCommits(username: string, incoming: Omit<StoredCommit, 'seq' | 'cipherBytes' | 'createdAt'>[], capabilities: string[] = [], requiredCapabilities: string[] = [], access: 'account' | 'node' = 'account', replicaId?: string): Promise<{ assigned: { commitId: string; seq: number; contentHash: string }[]; replica: UserReplica }> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const replicaRow = replicaId
        ? await driver.get<Record<string, unknown>>(`SELECT membership.username, slot.ledger_id,
          slot.replica_id, slot.stream_epoch, slot.head_seq, slot.created_at, slot.updated_at
          FROM ledger_account_routes membership JOIN ledger_replica_slots slot ON slot.replica_id = membership.replica_id
          WHERE membership.username = ? AND membership.replica_id = ?`, [username, replicaId])
        : await driver.get<Record<string, unknown>>(`SELECT route.username, slot.ledger_id,
          slot.replica_id, slot.stream_epoch, slot.head_seq, slot.created_at, slot.updated_at
          FROM ledger_account_routes route JOIN ledger_replica_slots slot ON slot.replica_id = route.replica_id
          WHERE route.username = ?`, [username]);
      if (!replicaRow) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
      const replica = replicaFromRow(replicaRow);
      if (await driver.get('SELECT 1 FROM server_meta WHERE key = ?',
        [`replica_retired:${replica.replicaId}`])) {
        throw new ServerStoreError('REPLICA_RETIRED', 409, '本节点已移出副本组，当前账本禁止继续写入');
      }
      if (access === 'account') await this.assertLedgerAccessOnReplica(driver, username, replica.replicaId, 'write');
      const requirements = await driver.all<{ capability: string }>('SELECT capability FROM ledger_replica_requirements WHERE replica_id = ?', [replica.replicaId]);
      if (requiredCapabilities.some((capability) => capability !== 'asset-cost-v2')) throw new ServerStoreError('UNSUPPORTED_CAPABILITY', 409, 'server upgrade required');
      const required = new Set([...requirements.map((row) => row.capability), ...requiredCapabilities]);
      if ([...required].some((capability) => !capabilities.includes(capability))) throw new ServerStoreError('CLIENT_UPGRADE_REQUIRED', 409, '该账本需要 asset-cost-v2，请升级客户端后再写入');
      const storageOwner = await driver.get<{ username: string }>('SELECT username FROM sync_replicas WHERE replica_id = ?', [replica.replicaId]);
      const billingUsername = storageOwner?.username ?? username;
      for (const capability of requiredCapabilities) {
        await driver.run('INSERT OR IGNORE INTO ledger_replica_requirements (replica_id, capability) VALUES (?, ?)',
          [replica.replicaId, capability]);
      }
      const quotaRow = await driver.get<{ commit_quota_bytes: number }>('SELECT commit_quota_bytes FROM sync_user_quotas WHERE username = ?', [billingUsername]);
      const quotaRole = await driver.get<{ role: string }>(`SELECT ${ROLE_SQL} AS role FROM sync_users u LEFT JOIN server_administrators a ON a.username = u.username LEFT JOIN server_ownership o ON o.username = u.username WHERE u.username = ?`, [billingUsername]);
      const usedRow = await driver.get<{ bytes: number }>('SELECT COALESCE(SUM(cipher_bytes), 0) AS bytes FROM ledger_replica_commits WHERE replica_id = ?', [replica.replicaId]);
      const quota = Number(quotaRow?.commit_quota_bytes ?? this.defaultCommitQuotaBytes);
      let projected = Number(usedRow?.bytes ?? 0);
      let headSeq = replica.headSeq;
      const assigned: { commitId: string; seq: number; contentHash: string }[] = [];
      for (const item of incoming) {
        if (item.ledgerId !== replica.ledgerId) throw new ServerStoreError('LEDGER_MISMATCH', 409, 'account is bound to another ledger');
        const existing = await driver.get<{ seq: number; content_hash: string }>('SELECT seq, content_hash FROM ledger_replica_commits WHERE replica_id = ? AND commit_id = ?', [replica.replicaId, item.commitId]);
        if (existing) {
          if (existing.content_hash !== item.contentHash) throw new ServerStoreError('COMMIT_ID_COLLISION', 409, `commit ${item.commitId} has different content`);
          assigned.push({ commitId: item.commitId, seq: Number(existing.seq), contentHash: existing.content_hash });
          continue;
        }
        const encoded = JSON.stringify(item.encCommit);
        const bytes = Buffer.byteLength(encoded);
        if (!unlimitedQuotaRole(quotaRole?.role) && projected + bytes > quota) throw new ServerStoreError('COMMIT_QUOTA_EXCEEDED', 507, 'encrypted commit quota exceeded');
        headSeq += 1;
        projected += bytes;
        const at = nowIso();
        await driver.run(`INSERT INTO ledger_replica_commits
          (replica_id, seq, commit_id, ledger_id, content_hash, enc_commit_json, cipher_bytes, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [replica.replicaId, headSeq, item.commitId, item.ledgerId, item.contentHash, encoded, bytes, at]);
        assigned.push({ commitId: item.commitId, seq: headSeq, contentHash: item.contentHash });
      }
      const at = nowIso();
      if (storageOwner) {
        // Keep the primary account route's head aligned with the canonical slot.
        await driver.run('UPDATE sync_replicas SET head_seq = ?, updated_at = ? WHERE replica_id = ?', [headSeq, at, replica.replicaId]);
      } else {
        await driver.run('UPDATE ledger_replica_slots SET head_seq = ?, updated_at = ? WHERE replica_id = ?', [headSeq, at, replica.replicaId]);
      }
      await driver.run('UPDATE sync_users SET updated_at = ? WHERE username = ?', [at, username]);
      return { assigned, replica: { ...replica, headSeq, updatedAt: at } };
    });
  }

  async setCommitQuota(username: string, quotaBytes?: number): Promise<void> {
    await this.ready;
    if (quotaBytes === undefined) await this.driver.run('DELETE FROM sync_user_quotas WHERE username = ?', [username]);
    else await this.driver.run('INSERT OR REPLACE INTO sync_user_quotas (username, commit_quota_bytes, updated_at) VALUES (?, ?, ?)', [username, quotaBytes, nowIso()]);
  }

  async commitUsage(username: string, replicaId?: string): Promise<{ usedBytes: number; quotaBytes: number | null; commitCount: number }> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (replicaId && !replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账本不属于当前账号');
    const owner = replica ? await this.driver.get<{ username: string }>('SELECT username FROM sync_replicas WHERE replica_id = ?', [replica.replicaId]) : undefined;
    const billingUsername = owner?.username ?? username;
    const usageKey = replica?.replicaId ?? '';
    const row = await this.driver.get<{ used_bytes: number; quota_bytes: number; commit_count: number }>(
      `SELECT
        (SELECT COALESCE(SUM(cipher_bytes), 0) FROM ledger_replica_commits WHERE replica_id = ?) AS used_bytes,
        (SELECT COUNT(*) FROM ledger_replica_commits WHERE replica_id = ?) AS commit_count,
        COALESCE((SELECT commit_quota_bytes FROM sync_user_quotas WHERE username = ?), ?) AS quota_bytes`,
      [usageKey, usageKey, billingUsername, this.defaultCommitQuotaBytes],
    );
    return {
      usedBytes: Number(row?.used_bytes ?? 0),
      quotaBytes: unlimitedQuotaRole(await this.roleForUser(billingUsername)) ? null : Number(row?.quota_bytes ?? this.defaultCommitQuotaBytes),
      commitCount: Number(row?.commit_count ?? 0),
    };
  }

  async listInvites(): Promise<Invite[]> {
    await this.ready;
    return (await this.driver.all<Record<string, unknown>>('SELECT i.*, p.expires_at FROM registration_invites i LEFT JOIN registration_invite_policy p ON p.code = i.code ORDER BY i.created_at DESC')).map(inviteFromRow);
  }

  async getInvite(code: string): Promise<Invite | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>('SELECT i.*, p.expires_at FROM registration_invites i LEFT JOIN registration_invite_policy p ON p.code = i.code WHERE i.code = ?', [code]);
    return row ? inviteFromRow(row) : undefined;
  }

  async createInvite(code: string): Promise<Invite> {
    await this.ready;
    if (await this.getInvite(code)) throw new ServerStoreError('INVITE_EXISTS', 409, 'invite exists');
    const invite: Invite = { code, createdAt: nowIso(), disabled: false };
    await this.driver.run('INSERT INTO registration_invites (code, created_at, disabled) VALUES (?, ?, 0)', [code, invite.createdAt]);
    return invite;
  }

  async setInviteDisabled(code: string, disabled: boolean): Promise<Invite | undefined> {
    await this.ready;
    await this.driver.run('UPDATE registration_invites SET disabled = ? WHERE code = ?', [disabled ? 1 : 0, code]);
    return this.getInvite(code);
  }

  /** Trimming is batched: one DELETE per log write made every line pay for the whole table. */
  async pruneLogs(retention = LOG_RETENTION): Promise<{ removed: number }> {
    await this.ready;
    const result = await this.obsDriver.run(
      `DELETE FROM server_logs WHERE id IN (
         SELECT id FROM server_logs ORDER BY at DESC, id DESC LIMIT -1 OFFSET ?
       )`,
      [retention],
    );
    return { removed: Number(result.changes ?? 0) };
  }

  async appendLog(log: ServerLog): Promise<void> {
    await this.ready;
    log = safeLogValue(log) as ServerLog;
    await this.obsDriver.transaction(async (driver) => {
    await driver.run(
      `INSERT INTO server_logs (id, at, level, action, message, ip, username, status, detail_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [log.id, log.at, log.level, log.action, log.message, log.ip ?? null, log.username ?? null, log.status ?? null, log.detail ? JSON.stringify(log.detail) : null],
    );
    await this.logWorkspace.recordLogin(log.action === 'rate_limited' && logRequestContext.getStore()?.authMethod ? { ...log, action: 'auth_rate_limited' } : log, driver);
    });
    this.logWrites += 1;
    const now = Date.now();
    if (this.logWrites >= 200 || now - this.lastLogPruneAt >= 60_000) {
      this.logWrites = 0;
      this.lastLogPruneAt = now;
      await this.pruneLogs(this.logRetention());
    }
  }

  async listLogs(options: {
    limit: number;
    level?: string;
    from?: string;
    until?: string;
    cursor?: string;
    requestId?: string;
    search?: string;
    /** Exact account name, as recorded on the log line. */
    username?: string;
    action?: string;
    sort?: ResolvedSort;
  }): Promise<{ logs: ServerLog[]; nextCursor?: string }> {
    const sort = options.sort ?? resolveSort(LOG_SORT_OPTIONS, null, 'at', null);
    await this.ready;
    const clauses: string[] = [];
    const params: (string | number | null)[] = [];
    if (options.level) { clauses.push('level = ?'); params.push(options.level); }
    if (options.username) { clauses.push('username = ?'); params.push(options.username); }
    if (options.action) { clauses.push('action = ?'); params.push(options.action); }
    if (options.search) {
      clauses.push("instr(lower(action || ' ' || message || ' ' || COALESCE(detail_json, '')), lower(?)) > 0");
      params.push(options.search);
    }
    if (options.from) { clauses.push('at >= ?'); params.push(options.from); }
    if (options.until) { clauses.push('at < ?'); params.push(options.until); }
    // The cursor is compared against the ordering expression, so the two are built together.
    const cursor = readCursor(options.cursor);
    const cursorClause = cursor ? sort.cursor(sort.value(cursor.value), cursor.id) : undefined;
    if (cursorClause) { clauses.push(cursorClause.sql); params.push(...cursorClause.params); }
    // Request IDs are correlation keys: a prefix match can attach another request's evidence.
    if (options.requestId) {
      const normalized = options.requestId.trim().toLowerCase();
      if (normalized) {
        if (normalized.startsWith('req-')) {
          clauses.push("lower(json_extract(detail_json, '$.requestId')) = ?");
          params.push(normalized);
        } else {
          clauses.push("lower(json_extract(detail_json, '$.requestId')) IN (?, ?)");
          params.push(normalized, `req-${normalized}`);
        }
      }
    }
    let sql = "SELECT *, CASE level WHEN 'error' THEN 3 WHEN 'warn' THEN 2 WHEN 'info' THEN 1 ELSE 0 END AS level_rank FROM server_logs";
    if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
    sql += ` ORDER BY ${sort.orderBy} LIMIT ?`;
    params.push(options.limit + 1);
    const rows = await this.obsDriver.all<Record<string, unknown>>(sql, params);
    const page = rows.slice(0, options.limit).map((row): ServerLog => ({
      id: String(row['id']), at: String(row['at']), level: String(row['level']) as ServerLogLevel,
      action: String(row['action']), message: String(row['message']),
      ...(row['ip'] == null ? {} : { ip: String(row['ip']) }),
      ...(row['username'] == null ? {} : { username: String(row['username']) }),
      ...(row['status'] == null ? {} : { status: Number(row['status']) }),
      ...(row['detail_json'] == null ? {} : { detail: jsonObject(row['detail_json']) }),
    }));
    // The cursor carries the sort it belongs to, so it cannot be reused under another ordering.
    const lastRow = rows.length > options.limit ? rows[options.limit - 1] : undefined;
    const last = page.at(-1);
    return {
      logs: page,
      ...(lastRow && last ? { nextCursor: sort.write(cursorValue(lastRow, sort), last.id) } : {}),
    };
  }

  /** Aggregate the retained log, not the current cursor page, for an honest error trend. */
  async logLevelTrend(from: string, until: string, granularity: 'minute' | 'hour' | 'day'): Promise<{
    bucketAt: string; info: number; warn: number; error: number;
  }[]> {
    await this.ready;
    const bucket = granularity === 'minute'
      ? "substr(at, 1, 16) || ':00.000Z'"
      : granularity === 'hour'
        ? "substr(at, 1, 13) || ':00:00.000Z'"
        : "substr(at, 1, 10) || 'T00:00:00.000Z'";
    const rows = await this.obsDriver.all<Record<string, unknown>>(
      `SELECT ${bucket} AS bucket_at,
        SUM(CASE WHEN level = 'info' THEN 1 ELSE 0 END) AS info,
        SUM(CASE WHEN level = 'warn' THEN 1 ELSE 0 END) AS warn,
        SUM(CASE WHEN level = 'error' THEN 1 ELSE 0 END) AS error
       FROM server_logs WHERE at >= ? AND at < ?
       GROUP BY bucket_at ORDER BY bucket_at`, [from, until]);
    return rows.map((row) => ({
      bucketAt: String(row['bucket_at']),
      info: Number(row['info'] ?? 0), warn: Number(row['warn'] ?? 0), error: Number(row['error'] ?? 0),
    }));
  }


  /** Distinct actions seen in the retained log, for the console filter. */
  async listLogActions(limit = 200): Promise<string[]> {
    await this.ready;
    const rows = await this.obsDriver.all<{ action: string }>('SELECT DISTINCT action FROM server_logs ORDER BY action LIMIT ?', [Math.max(1, Math.min(500, limit))]);
    return rows.map((row) => String(row.action));
  }

  async status(): Promise<ServerStatus> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>(
      `SELECT
        (SELECT username FROM server_ownership WHERE singleton = 1) AS owner_username,
        (SELECT COUNT(*) FROM sync_users) AS user_count,
        (SELECT COUNT(*) FROM sync_users WHERE disabled = 1) AS disabled_user_count,
        (SELECT COUNT(*) FROM registration_invites) AS invite_count,
        (SELECT COUNT(*) FROM ledger_replica_commits) AS commit_count,
        (SELECT COALESCE(SUM(cipher_bytes), 0) FROM ledger_replica_commits) AS commit_bytes,
        (SELECT COUNT(*) FROM sync_sessions WHERE revoked_at IS NULL AND expires_at > ?) AS active_session_count`,
      [nowIso()],
    );
    const journal = await this.driver.get<{ journal_mode: string }>('PRAGMA journal_mode');
    const temp = await this.driver.get<{ temp_store: number }>('PRAGMA temp_store');
    return {
      claimed: row?.['owner_username'] != null,
      ...(row?.['owner_username'] == null ? {} : { ownerUsername: String(row['owner_username']) }),
      registrationMode: await this.registrationMode(),
      userCount: Number(row?.['user_count'] ?? 0), disabledUserCount: Number(row?.['disabled_user_count'] ?? 0),
      inviteCount: Number(row?.['invite_count'] ?? 0), commitCount: Number(row?.['commit_count'] ?? 0),
      commitBytes: Number(row?.['commit_bytes'] ?? 0), activeSessionCount: Number(row?.['active_session_count'] ?? 0),
      journalMode: String(journal?.journal_mode ?? ''),
      tempStore: Number(temp?.temp_store) === 2 ? 'memory' : String(temp?.temp_store ?? ''),
      schemaVersion: CURRENT_SERVER_SCHEMA,
    };
  }

  async hasCustodySecrets(): Promise<boolean> {
    await this.ready;
    return Boolean(await this.driver.get('SELECT username FROM sync_key_custody WHERE sealed_secret IS NOT NULL LIMIT 1'));
  }

  async getLedgerProtection(username: string): Promise<LedgerProtection | undefined> {
    await this.ready;
    const row = await this.driver.get<{ mode: LedgerProtection['mode']; version: number; sealed_secret: string | null }>('SELECT mode, version, sealed_secret FROM sync_key_custody WHERE username = ?', [username]);
    return row ? { mode: row.mode, version: Number(row.version), sealedSecret: row.sealed_secret } : undefined;
  }

  async importFederatedLedgerProtection(username: string, issuerNodeId: string,
    ledgerId: string, mode: 'managed', sealedSecret: string): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      const bound = await driver.get<{ issuer_node_id: string; ledger_id: string }>(
        'SELECT issuer_node_id, ledger_id FROM federated_account_bindings WHERE local_username = ?', [username]);
      const replica = await driver.get('SELECT 1 FROM sync_replicas WHERE username = ? AND ledger_id = ?',
        [username, ledgerId]);
      if (!bound || bound.issuer_node_id !== issuerNodeId || !replica) {
        throw new ServerStoreError('FEDERATED_IDENTITY_CHANGED', 409, '统一账号账本保护身份不匹配');
      }
      const current = await driver.get<{ mode: string; sealed_secret: string | null }>(
        'SELECT mode, sealed_secret FROM sync_key_custody WHERE username = ?', [username]);
      if (current?.mode === mode && current.sealed_secret === sealedSecret) return;
      await driver.run(`INSERT INTO sync_key_custody (username, mode, version, sealed_secret, updated_at)
        VALUES (?, ?, 1, ?, ?)
        ON CONFLICT(username) DO UPDATE SET mode = excluded.mode,
          version = sync_key_custody.version + 1, sealed_secret = excluded.sealed_secret,
          updated_at = excluded.updated_at`, [username, mode, sealedSecret, nowIso()]);
      if (current && current.mode !== 'relay') {
        const at = nowIso();
        await driver.run('UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE username = ?',
          [at, at, username]);
      }
    });
  }

  /** Compare-and-swap custody and the matching envelope together, under the live session. */
  async setLedgerProtection(username: string, sessionId: string, expectedVersion: number, next: Omit<LedgerProtection, 'version'>, envelope: JsonRecord): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      const session = await driver.get<{ revoked_at: string | null; expires_at: string;
        replica_id: string | null; kind: string }>(
        'SELECT revoked_at, expires_at, replica_id, kind FROM sync_sessions WHERE session_id = ? AND username = ?',
        [sessionId, username]);
      if (!session || session.revoked_at || session.expires_at <= nowIso()) throw new ServerStoreError('UNAUTHORIZED', 401, 'session expired');
      const current = await driver.get<{ version: number }>('SELECT version FROM sync_key_custody WHERE username = ?', [username]);
      if (Number(current?.version ?? 0) !== expectedVersion) throw new ServerStoreError('PROTECTION_CHANGED', 409, '保护设置已变化，请重新读取');
      let replica = await driver.get<{ ledger_id: string; replica_id: string }>(
        'SELECT ledger_id, replica_id FROM sync_replicas WHERE username = ?', [username]);
      if (replica && replica.ledger_id !== envelope.ledgerId) throw new ServerStoreError('LEDGER_MISMATCH', 409, 'account is bound to another ledger');
      if (replica && session.replica_id && session.replica_id !== replica.replica_id) {
        throw new ServerStoreError('LEGACY_PROTECTION_SCOPE', 409, '此保护设置属于另一个账本');
      }
      const oldEnvelope = replica ? await driver.get<{ envelope_json: string; generation: number; keyring_id: string }>(
        'SELECT envelope_json, generation, keyring_id FROM ledger_replica_key_envelopes WHERE replica_id = ?',
        [replica.replica_id]) : undefined;
      if (oldEnvelope && (oldEnvelope.keyring_id !== envelope.keyringId || Number(oldEnvelope.generation) > Number(envelope.generation)
        || Number(oldEnvelope.generation) === Number(envelope.generation) && oldEnvelope.envelope_json !== JSON.stringify(envelope))) {
        throw new ServerStoreError('KEY_ENVELOPE_COLLISION', 409, '账本密钥已变化，请重新同步');
      }
      const at = nowIso();
      if (!replica) {
        replica = { ledger_id: String(envelope.ledgerId), replica_id: `rep-${randomBytes(12).toString('hex')}` };
        await driver.run('INSERT INTO sync_replicas (username, ledger_id, replica_id, stream_epoch, head_seq, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
          [username, replica.ledger_id, replica.replica_id, `epoch-${randomBytes(12).toString('hex')}`, at, at]);
        if (session.kind === 'ledger') await driver.run(
          'UPDATE sync_sessions SET replica_id = ?, updated_at = ? WHERE session_id = ?',
          [replica.replica_id, at, sessionId]);
      }
      await driver.run(`INSERT OR REPLACE INTO ledger_replica_key_envelopes
        (replica_id, ledger_id, keyring_id, generation, envelope_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
      [replica.replica_id, String(envelope.ledgerId), String(envelope.keyringId),
        Number(envelope.generation), JSON.stringify(envelope), at]);
      await driver.run('INSERT OR REPLACE INTO sync_key_custody (username, mode, version, sealed_secret, updated_at) VALUES (?, ?, ?, ?, ?)', [username, next.mode, expectedVersion + 1, next.sealedSecret, at]);
      if (oldEnvelope && Number(envelope.generation) > Number(oldEnvelope.generation)) {
        await driver.run('UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE username = ? AND session_id <> ?', [at, at, username, sessionId]);
      }
    });
  }

  /**
   * Invitations, newest first by default.
   *
   * The cursor is still numeric-by-default in the sense that it never carries the invitation code:
   * `cursor_id` is `rowid`, and every sort option uses `rowid` as its tiebreaker, so a cursor
   * holds an ordering key plus an integer identity, never the credential. The list is paged by the
   * ordering the operator asked for, and the cursor follows that ordering.
   */
  async listInvitesPage(cursor = '', limit = 25, state = '', sort?: ResolvedSort, pageParam?: number): Promise<{ invites: Invite[]; nextCursor?: string; total: number; page: number; totalPages: number }> {
    await this.ready;
    const resolved = sort ?? resolveSort(INVITE_SORT_OPTIONS, null, 'created', null);
    const parsed = readCursor(cursor);
    const cursorClause = parsed ? resolved.cursor(resolved.value(parsed.value), parsed.id) : undefined;
    const pageNumber = !cursorClause && pageParam && pageParam > 1 ? Math.floor(pageParam) : 1;
    const offset = cursorClause ? 0 : (pageNumber - 1) * limit;
    const totalRow = await this.driver.get<{ total: number }>(
      `SELECT COUNT(*) AS total
       FROM registration_invites i
       LEFT JOIN registration_invite_policy p ON p.code = i.code
       WHERE (? = '' OR ${INVITE_STATE_SQL} = ?)`,
      [state, state],
    );
    const total = Number(totalRow?.total ?? 0);
    const rows = await this.driver.all<Record<string, unknown>>(
      // `expires_at` lives on the policy row, so the join supplies it for both the state and the page.
      `SELECT i.*, i.rowid AS cursor_id, p.expires_at, ${INVITE_STATE_SQL} AS invite_state
       FROM registration_invites i
       LEFT JOIN registration_invite_policy p ON p.code = i.code
       WHERE (? = '' OR ${INVITE_STATE_SQL} = ?)
         ${cursorClause ? `AND ${cursorClause.sql}` : ''}
       ORDER BY ${resolved.orderBy} LIMIT ? OFFSET ?`,
      [state, state, ...(cursorClause ? cursorClause.params : []), limit + 1, offset],
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      invites: page.map(inviteFromRow),
      // The tiebreaker is the rowid, so a cursor never lands mid-tie and never names a code.
      ...(rows.length > limit && last
        ? { nextCursor: resolved.write(cursorValue(last, resolved), String(last['cursor_id'])) }
        : {}),
      total,
      page: pageNumber,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  /**
   * Runs one statement against the same connection the store uses.
   *
   * Exists for tests that need to seed rows the public API deliberately cannot create (an
   * invitation whose policy already expired, a record backdated to a past day). A second
   * connection to the same file would work too, but then the store's own reads could race the
   * write; going through the store keeps one connection and one ordering.
   */
  async seed(sql: string, params: (string | number | null)[] = []): Promise<void> {
    await this.ready;
    const target = /\b(server_logs|sync_events|server_metric_buckets|system_metric_buckets|traffic_page_views|startup_timing_buckets|obs_\w+)\b/i.test(sql)
      ? this.obsDriver
      : this.driver;
    await target.run(sql, params);
  }

  /**
   * New accounts over time, and how many of them came from an invitation.
   *
   * The console counted requests only, so "are we growing, and which batch of invitations did
   * it" had no answer at all. Registration time is the account's own `created_at`; attribution
   * is the invitation that names the account as its user, which is the only link that exists
   * between an account and how it got in.
   *
   * Buckets are UTC, like the metric buckets, and are rendered in local time by the console.
   */
}
