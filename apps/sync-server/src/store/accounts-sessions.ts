import { Buffer } from 'node:buffer';
import { createHash, createPublicKey, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { SqlDriver } from '@zichan/db';
import { cursorValue, readCursor, resolveSort, type ResolvedSort } from '../list-sort.js';
import { MAINTENANCE_KEY } from '../maintenance-mode.js';
import { logRequestContext } from '../log-context.js';
import {
  AUDIT_SORT_OPTIONS,
  USER_SORT_OPTIONS,
  ROLE_SQL,
  ServerStoreError,
  nowIso,
  bool,
  userFromRow,
  opaqueLoginStateFromRow,
  sessionFromRow,
  type RegistrationMode,
  type AccountRole,
  type JsonRecord,
  type SyncUser,
  type OpaqueLoginState,
  type OpaqueLoginConsumeResult,
  type SyncSession,
  type AdminMutation,
  type ServerSyncGroup,
  type ServerSyncGroupMember,
} from './types.js';
import { SyncServerStoreCore } from './core.js';

export class SyncServerAccountStore extends SyncServerStoreCore {
  async registrationMode(): Promise<RegistrationMode> {
    await this.ready;
    const owner = await this.driver.get<{ singleton: number }>('SELECT singleton FROM server_ownership WHERE singleton = 1');
    if (!owner) return 'closed';
    const group = await this.serverSyncGroup();
    if (group?.role === 'member') {
      const policy = await this.driver.get<{ mode: RegistrationMode }>(
        'SELECT mode FROM joined_group_registration_policy WHERE source_node_id = ?', [group.mainNodeId]);
      return policy?.mode ?? 'closed';
    }
    const joined = await this.driver.all<{ source_node_id: string; mode: RegistrationMode }>(`
      SELECT p.source_node_id, p.mode FROM joined_group_registration_policy p
      WHERE EXISTS (SELECT 1 FROM node_replication_links l
        JOIN federated_account_bindings f ON f.local_username = l.username AND f.ledger_id = l.ledger_id
        WHERE l.peer_node_id = p.source_node_id AND l.enabled = 1)
      ORDER BY p.source_node_id`);
    if (joined.length > 1) return 'closed';
    if (joined[0]) return joined[0].mode;
    return (await this.localRegistrationPolicy()).mode;
  }

  async serverSyncGroup(): Promise<ServerSyncGroup | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>(
      'SELECT * FROM server_sync_group WHERE singleton = 1');
    return row ? { groupId: String(row['group_id']), mainNodeId: String(row['main_node_id']),
      mainPublicKey: String(row['main_public_key']), mainUrl: String(row['main_url']),
      role: String(row['role']) as 'main' | 'member', createdAt: String(row['created_at']) } : undefined;
  }

  async serverSyncGroupMembers(): Promise<ServerSyncGroupMember[]> {
    await this.ready;
    const group = await this.serverSyncGroup();
    if (!group) return [];
    const rows = await this.driver.all<Record<string, unknown>>(`SELECT * FROM server_sync_group_members
      WHERE group_id = ? ORDER BY joined_at, node_id`, [group.groupId]);
    return rows.map((row) => ({ nodeId: String(row['node_id']), publicKey: String(row['public_key']),
      nodeUrl: String(row['node_url']), joinedAt: String(row['joined_at']) }));
  }

  async consumeServerSyncGroupNonce(groupId: string, nodeId: string, nonce: string): Promise<boolean> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const at = nowIso();
      await driver.run('DELETE FROM server_sync_group_nonces WHERE expires_at <= ?', [at]);
      const member = await driver.get('SELECT 1 FROM server_sync_group_members WHERE group_id = ? AND node_id = ?',
        [groupId, nodeId]);
      if (!member || await driver.get('SELECT 1 FROM server_sync_group_nonces WHERE group_id = ? AND node_id = ? AND nonce = ?',
        [groupId, nodeId, nonce])) return false;
      await driver.run(`INSERT INTO server_sync_group_nonces (group_id, node_id, nonce, expires_at)
        VALUES (?, ?, ?, ?)`, [groupId, nodeId, nonce, new Date(Date.now() + 5 * 60_000).toISOString()]);
      return true;
    });
  }

  async serverSyncGroupProgress(): Promise<{ lastAttemptAt?: string; lastSuccessAt?: string;
    lastError?: string }> {
    await this.ready;
    const row = await this.driver.get<{ last_attempt_at: string | null;
      last_success_at: string | null; last_error: string | null }>(
      'SELECT last_attempt_at, last_success_at, last_error FROM server_sync_group_progress WHERE singleton = 1');
    return { ...(row?.last_attempt_at ? { lastAttemptAt: row.last_attempt_at } : {}),
      ...(row?.last_success_at ? { lastSuccessAt: row.last_success_at } : {}),
      ...(row?.last_error ? { lastError: row.last_error } : {}) };
  }

  async recordServerSyncGroupProgress(error?: unknown): Promise<void> {
    await this.ready;
    const at = nowIso();
    await this.driver.run(`INSERT INTO server_sync_group_progress
      (singleton, last_attempt_at, last_success_at, last_error) VALUES (1, ?, ?, ?)
      ON CONFLICT(singleton) DO UPDATE SET last_attempt_at = excluded.last_attempt_at,
        last_success_at = COALESCE(excluded.last_success_at, server_sync_group_progress.last_success_at),
        last_error = excluded.last_error`,
    [at, error ? null : at, error ? String(error).slice(0, 500) : null]);
  }

  async groupAccountExportRevision(accountId: string): Promise<number> {
    await this.ready;
    const row = await this.driver.get<{ revision: number }>(
      'SELECT revision FROM server_sync_group_account_exports WHERE account_id = ?', [accountId]);
    return Number(row?.revision ?? 0);
  }

  async markGroupAccountExported(accountId: string, revision: number): Promise<void> {
    await this.ready;
    await this.driver.run(`INSERT INTO server_sync_group_account_exports
      (account_id, revision, exported_at) VALUES (?, ?, ?)
      ON CONFLICT(account_id) DO UPDATE SET revision = MAX(revision, excluded.revision),
        exported_at = excluded.exported_at`, [accountId, revision, nowIso()]);
  }

  async applyServerSyncGroupMembers(members: ServerSyncGroupMember[]): Promise<void> {
    await this.ready;
    const group = await this.serverSyncGroup();
    if (!group || group.role !== 'member' || members.length > 1000
      || !members.some((member) => member.nodeId === group.mainNodeId
        && member.publicKey === group.mainPublicKey && member.nodeUrl === group.mainUrl)) {
      throw new ServerStoreError('INVALID_GROUP_DIRECTORY', 409, '同步组节点目录无效');
    }
    await this.driver.transaction(async (driver) => {
      const seen = new Set<string>();
      for (const member of members) {
        if (!/^[A-Za-z0-9_-]{8,128}$/.test(member.nodeId) || seen.has(member.nodeId)
          || typeof member.publicKey !== 'string' || typeof member.nodeUrl !== 'string'
          || !Number.isFinite(Date.parse(member.joinedAt))) {
          throw new ServerStoreError('INVALID_GROUP_DIRECTORY', 409, '同步组节点目录无效');
        }
        seen.add(member.nodeId);
        const prior = await driver.get<{ public_key: string }>(`SELECT public_key FROM server_sync_group_members
          WHERE group_id = ? AND node_id = ?`, [group.groupId, member.nodeId]);
        if (prior && prior.public_key !== member.publicKey) {
          throw new ServerStoreError('GROUP_NODE_CHANGED', 409, '节点签名身份变化，已停止同步');
        }
        await driver.run(`INSERT OR IGNORE INTO server_sync_group_members
          (group_id, node_id, public_key, node_url, joined_at) VALUES (?, ?, ?, ?, ?)`,
        [group.groupId, member.nodeId, member.publicKey, member.nodeUrl, member.joinedAt]);
      }
    });
  }

  async createServerSyncGroup(mainUrl: string, mainPublicKey: string): Promise<ServerSyncGroup> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      if (await driver.get('SELECT 1 FROM server_sync_group WHERE singleton = 1')) {
        throw new ServerStoreError('GROUP_EXISTS', 409, '本站已经加入同步组');
      }
      const groupId = `group-${randomBytes(16).toString('hex')}`;
      const at = nowIso();
      await driver.run(`INSERT INTO server_sync_group
        (singleton, group_id, main_node_id, main_public_key, main_url, role, created_at)
        VALUES (1, ?, ?, ?, ?, 'main', ?)`, [groupId, this.serverId, mainPublicKey, mainUrl, at]);
      await driver.run(`INSERT INTO server_sync_group_members
        (group_id, node_id, public_key, node_url, joined_at) VALUES (?, ?, ?, ?, ?)`,
      [groupId, this.serverId, mainPublicKey, mainUrl, at]);
      return { groupId, mainNodeId: this.serverId, mainPublicKey, mainUrl, role: 'main', createdAt: at };
    });
  }

  async issueServerSyncGroupJoinToken(): Promise<{ token: string; expiresAt: string }> {
    await this.ready;
    const group = await this.serverSyncGroup();
    if (!group || group.role !== 'main') throw new ServerStoreError('GROUP_MAIN_REQUIRED', 409, '请在同步组主节点操作');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 20 * 60_000).toISOString();
    await this.driver.run(`INSERT INTO server_sync_group_join_tokens
      (token_hash, group_id, expires_at) VALUES (?, ?, ?)`,
    [createHash('sha256').update(token).digest('hex'), group.groupId, expiresAt]);
    return { token, expiresAt };
  }

  async acceptServerSyncGroupMember(token: string, member: Omit<ServerSyncGroupMember, 'joinedAt'>):
    Promise<{ group: ServerSyncGroup; member: ServerSyncGroupMember }> {
    await this.ready;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token) || !/^[A-Za-z0-9_-]{8,128}$/.test(member.nodeId)
      || member.nodeId === this.serverId) throw new ServerStoreError('INVALID_GROUP_JOIN', 400, '同步组加入参数无效');
    try {
      const key = createPublicKey({ key: Buffer.from(member.publicKey, 'base64url'), format: 'der', type: 'spki' });
      if (key.asymmetricKeyType !== 'ed25519'
        || key.export({ format: 'der', type: 'spki' }).toString('base64url') !== member.publicKey) throw new Error('key');
    } catch { throw new ServerStoreError('INVALID_GROUP_JOIN', 400, '节点公钥无效'); }
    return this.driver.transaction(async (driver) => {
      const row = await driver.get<Record<string, unknown>>('SELECT * FROM server_sync_group WHERE singleton = 1');
      if (!row || row['role'] !== 'main') throw new ServerStoreError('GROUP_MAIN_REQUIRED', 409, '请在同步组主节点操作');
      const group: ServerSyncGroup = { groupId: String(row['group_id']), mainNodeId: this.serverId,
        mainPublicKey: String(row['main_public_key']), mainUrl: String(row['main_url']),
        role: 'main', createdAt: String(row['created_at']) };
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const at = nowIso();
      const issued = await driver.get<{ used_at: string | null; expires_at: string }>(`
        SELECT used_at, expires_at FROM server_sync_group_join_tokens
        WHERE token_hash = ? AND group_id = ?`, [tokenHash, group.groupId]);
      const prior = await driver.get<{ public_key: string; node_url: string; joined_at: string }>(`
        SELECT public_key, node_url, joined_at FROM server_sync_group_members
        WHERE group_id = ? AND node_id = ?`, [group.groupId, member.nodeId]);
      if (issued?.used_at && prior?.public_key === member.publicKey
        && prior.node_url === member.nodeUrl) {
        return { group, member: { ...member, joinedAt: prior.joined_at } };
      }
      const used = await driver.run(`UPDATE server_sync_group_join_tokens SET used_at = ?
        WHERE token_hash = ? AND group_id = ? AND used_at IS NULL AND expires_at > ?`,
      [at, tokenHash, group.groupId, at]);
      if (used.changes !== 1) throw new ServerStoreError('INVALID_GROUP_JOIN', 403, '加入码无效、已使用或过期');
      if (await driver.get('SELECT 1 FROM server_sync_group_members WHERE group_id = ? AND node_id = ?',
        [group.groupId, member.nodeId])) throw new ServerStoreError('GROUP_NODE_EXISTS', 409, '节点已加入同步组');
      await driver.run(`INSERT INTO server_sync_group_members
        (group_id, node_id, public_key, node_url, joined_at) VALUES (?, ?, ?, ?, ?)`,
      [group.groupId, member.nodeId, member.publicKey, member.nodeUrl, at]);
      return { group, member: { ...member, joinedAt: at } };
    });
  }

  async joinServerSyncGroup(group: ServerSyncGroup, localUrl: string,
    localPublicKey: string): Promise<void> {
    await this.ready;
    if (group.role !== 'main' || group.mainNodeId === this.serverId
      || !/^[A-Za-z0-9_-]{16,128}$/.test(group.groupId)) {
      throw new ServerStoreError('INVALID_GROUP_JOIN', 400, '主节点组身份无效');
    }
    await this.driver.transaction(async (driver) => {
      if (await driver.get('SELECT 1 FROM server_sync_group WHERE singleton = 1')) {
        throw new ServerStoreError('GROUP_EXISTS', 409, '本站已经加入同步组');
      }
      const at = nowIso();
      await driver.run(`INSERT INTO server_sync_group
        (singleton, group_id, main_node_id, main_public_key, main_url, role, created_at)
        VALUES (1, ?, ?, ?, ?, 'member', ?)`,
      [group.groupId, group.mainNodeId, group.mainPublicKey, group.mainUrl, at]);
      await driver.run(`INSERT INTO server_sync_group_members
        (group_id, node_id, public_key, node_url, joined_at) VALUES (?, ?, ?, ?, ?)`,
      [group.groupId, group.mainNodeId, group.mainPublicKey, group.mainUrl, group.createdAt]);
      await driver.run(`INSERT INTO server_sync_group_members
        (group_id, node_id, public_key, node_url, joined_at) VALUES (?, ?, ?, ?, ?)`,
      [group.groupId, this.serverId, localPublicKey, localUrl, at]);
    });
  }

  async localRegistrationPolicy(): Promise<{ mode: RegistrationMode; revision: number }> {
    await this.ready;
    const row = await this.driver.get<{ value: string }>('SELECT value FROM server_meta WHERE key = ?', ['registration_mode']);
    const revision = await this.driver.get<{ value: string }>('SELECT value FROM server_meta WHERE key = ?', ['registration_policy_revision']);
    return { mode: row?.value === 'invite' || row?.value === 'closed' ? row.value : 'open',
      revision: Number(revision?.value ?? 1) };
  }

  async registrationPolicySource(): Promise<string | null> {
    await this.ready;
    const group = await this.serverSyncGroup();
    if (group?.role === 'member') return group.mainNodeId;
    const peers = await this.driver.all<{ source_node_id: string }>(`
      SELECT DISTINCT p.source_node_id FROM joined_group_registration_policy p
      JOIN node_replication_links l ON l.peer_node_id = p.source_node_id AND l.enabled = 1
      JOIN federated_account_bindings f ON f.local_username = l.username AND f.ledger_id = l.ledger_id`);
    return peers.length === 1 ? peers[0]!.source_node_id : peers.length ? 'conflict' : null;
  }

  async applyJoinedRegistrationPolicy(sourceNodeId: string, mode: RegistrationMode,
    revision: number): Promise<void> {
    await this.ready;
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(sourceNodeId) || !['open', 'invite', 'closed'].includes(mode)
      || !Number.isSafeInteger(revision) || revision < 1) throw new Error('同步组注册策略无效');
    await this.driver.transaction(async (driver) => {
      const group = await driver.get<{ main_node_id: string; role: string }>(
        'SELECT main_node_id, role FROM server_sync_group WHERE singleton = 1');
      if (group?.role === 'member' && group.main_node_id !== sourceNodeId) {
        throw new ServerStoreError('GROUP_POLICY_CONFLICT', 409, '注册策略来源不是同步组主节点');
      }
      await driver.run(`DELETE FROM joined_group_registration_policy WHERE source_node_id NOT IN (
        SELECT DISTINCT l.peer_node_id FROM node_replication_links l
        JOIN federated_account_bindings f ON f.local_username = l.username AND f.ledger_id = l.ledger_id
        WHERE l.enabled = 1) AND source_node_id <> ?`,
      [group?.role === 'member' ? group.main_node_id : '']);
      const peers = await driver.all<{ source_node_id: string }>(
        'SELECT source_node_id FROM joined_group_registration_policy');
      if (peers.some((peer) => peer.source_node_id !== sourceNodeId)) {
        throw new ServerStoreError('GROUP_POLICY_CONFLICT', 409, '本站已属于另一主节点的注册策略，请先由管理员拆组');
      }
      const current = await driver.get<{ revision: number; mode: RegistrationMode }>(
        'SELECT revision, mode FROM joined_group_registration_policy WHERE source_node_id = ?', [sourceNodeId]);
      if (current && current.revision > revision) throw new ServerStoreError('GROUP_POLICY_ROLLBACK', 409, '组策略版本回退');
      if (current && current.revision === revision) {
        if (current.mode !== mode) throw new ServerStoreError('GROUP_POLICY_COLLISION', 409, '同版本组策略内容不同');
        return;
      }
      await driver.run(`INSERT INTO joined_group_registration_policy (source_node_id, revision, mode, updated_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(source_node_id) DO UPDATE SET
          revision = excluded.revision, mode = excluded.mode, updated_at = excluded.updated_at`,
      [sourceNodeId, revision, mode, nowIso()]);
    });
  }

  async setRegistrationMode(mode: RegistrationMode): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      const group = await driver.get<{ role: string }>('SELECT role FROM server_sync_group WHERE singleton = 1');
      if (group?.role === 'member') throw new ServerStoreError('GROUP_POLICY_OWNED', 409,
        '本站注册策略由同步组主节点统一管理');
      if (await driver.get(`SELECT 1 FROM joined_group_registration_policy p WHERE EXISTS (
        SELECT 1 FROM node_replication_links l JOIN federated_account_bindings f
          ON f.local_username = l.username AND f.ledger_id = l.ledger_id
        WHERE l.peer_node_id = p.source_node_id AND l.enabled = 1) LIMIT 1`)) {
        throw new ServerStoreError('GROUP_POLICY_OWNED', 409, '本站注册策略由同步组主节点统一管理');
      }
      const at = nowIso();
      await driver.run('INSERT OR REPLACE INTO server_meta (key, value, updated_at) VALUES (?, ?, ?)', ['registration_mode', mode, at]);
      await driver.run(`UPDATE server_meta SET value = CAST(value AS INTEGER) + 1, updated_at = ?
        WHERE key = 'registration_policy_revision'`, [at]);
    });
  }

  async assertRegistrationAllowed(inviteCode?: string, claimOwner = false): Promise<void> {
    await this.ready;
    const owner = await this.ownerUsername();
    if (claimOwner) {
      if (owner) throw new ServerStoreError('OWNER_ALREADY_CLAIMED', 409, 'server owner has already been initialized');
      return;
    }
    if (!owner) throw new ServerStoreError('OWNER_SETUP_REQUIRED', 403, 'server operator must initialize the owner with the setup secret');
    const mode = await this.registrationMode();
    if (mode === 'closed') throw new ServerStoreError('REGISTRATION_CLOSED', 403, 'registration closed');
    if (mode !== 'invite') return;
    if (!inviteCode) throw new ServerStoreError('INVITE_REQUIRED', 403, 'invite required');
    if ((await this.serverSyncGroup())?.role === 'member') return;
    const invite = await this.driver.get<Record<string, unknown>>(
      'SELECT * FROM registration_invites WHERE code = ?',
      [inviteCode],
    );
    const policy = await this.driver.get<{ expires_at: string }>('SELECT expires_at FROM registration_invite_policy WHERE code = ?', [inviteCode]);
    if (!invite || bool(invite['disabled']) || invite['used_by'] != null || policy && policy.expires_at <= nowIso()) {
      throw new ServerStoreError('INVALID_INVITE', 403, 'invalid invite');
    }
  }

  async getUser(username: string): Promise<SyncUser | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>('SELECT u.*, i.account_id FROM sync_users u JOIN sync_account_identities i ON i.username = u.username WHERE u.username = ?', [username]);
    return row ? userFromRow(row) : undefined;
  }

  async nodePublicKey(): Promise<string | undefined> {
    await this.ready;
    const row = await this.driver.get<{ value: string }>('SELECT value FROM server_meta WHERE key = ?', ['node_signing_public_key']);
    return row?.value;
  }

  async opaqueSetupForUser(username: string): Promise<string | undefined> {
    await this.ready;
    const row = await this.driver.get<{ server_setup: string }>(
      'SELECT server_setup FROM sync_user_opaque_setups WHERE username = ?', [username]);
    return row?.server_setup;
  }

  async savePendingOpaqueSetup(tokenHash: string, username: string, setup: string, expiresAt: string): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      await driver.run('DELETE FROM sync_opaque_registration_setups WHERE expires_at <= ?', [nowIso()]);
      await driver.run(`INSERT INTO sync_opaque_registration_setups
        (token_hash, username, server_setup, expires_at) VALUES (?, ?, ?, ?)`,
      [tokenHash, username, setup, expiresAt]);
    });
  }

  async consumePendingOpaqueSetup(tokenHash: string, username: string): Promise<string | undefined> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const row = await driver.get<{ server_setup: string }>(
        'SELECT server_setup FROM sync_opaque_registration_setups WHERE token_hash = ? AND username = ? AND expires_at > ?',
        [tokenHash, username, nowIso()]);
      if (row) await driver.run('DELETE FROM sync_opaque_registration_setups WHERE token_hash = ?', [tokenHash]);
      return row?.server_setup;
    });
  }

  async bindNodePublicKey(publicKey: string): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      const row = await driver.get<{ value: string }>('SELECT value FROM server_meta WHERE key = ?', ['node_signing_public_key']);
      if (row && row.value !== publicKey) throw new Error('节点签名公钥与服务器数据库记录不一致');
      if (!row) await driver.run('INSERT INTO server_meta (key, value, updated_at) VALUES (?, ?, ?)', ['node_signing_public_key', publicKey, nowIso()]);
    });
  }

  async ownerUsername(): Promise<string | undefined> {
    await this.ready;
    const row = await this.driver.get<{ username: string }>(
      'SELECT username FROM server_ownership WHERE singleton = 1',
    );
    return row?.username;
  }

  async roleForUser(username: string): Promise<AccountRole> {
    await this.ready;
    const owner = await this.driver.get<{ singleton: number }>(
      'SELECT singleton FROM server_ownership WHERE username = ?',
      [username],
    );
    if (owner) return 'owner';
    const administrator = await this.driver.get<{ read_only: number }>('SELECT read_only FROM server_administrators WHERE username = ?', [username]);
    if (!administrator) return 'member';
    return Number(administrator.read_only ?? 0) === 1 ? 'viewer' : 'admin';
  }

  async register(
    username: string,
    opaqueRegistrationRecord: string,
    inviteCode?: string,
    claimOwner = false,
    displayName?: string,
    opaqueServerSetup?: string,
    groupAccountId?: string,
  ): Promise<{ role: AccountRole }> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const existingOwner = await driver.get<{ singleton: number }>('SELECT singleton FROM server_ownership WHERE singleton = 1');
      if (claimOwner && existingOwner) throw new ServerStoreError('OWNER_ALREADY_CLAIMED', 409, 'server owner has already been initialized');
      if (!claimOwner && !existingOwner) throw new ServerStoreError('OWNER_SETUP_REQUIRED', 403, 'server operator must initialize the owner with the setup secret');
      const group = await driver.get<{ group_id: string; role: string }>(
        'SELECT group_id, role FROM server_sync_group WHERE singleton = 1');
      if (groupAccountId && (group?.role !== 'member' || claimOwner
        || !/^[A-Za-z0-9_-]{8,160}$/.test(groupAccountId))) {
        throw new ServerStoreError('INVALID_GROUP_ACCOUNT', 403, '同步组账号身份无效');
      }
      const modeRow = await driver.get<{ value: string }>('SELECT value FROM server_meta WHERE key = ?', ['registration_mode']);
      const groupPolicy = group?.role === 'member' ? await driver.get<{ mode: string }>(
        'SELECT mode FROM joined_group_registration_policy WHERE source_node_id = (SELECT main_node_id FROM server_sync_group WHERE singleton = 1)') : undefined;
      const mode = groupAccountId ? 'open' : claimOwner
        ? 'open'
        : group?.role === 'member' ? groupPolicy?.mode ?? 'closed'
          : modeRow?.value === 'invite' || modeRow?.value === 'closed' ? modeRow.value : 'open';
      if (mode === 'closed') throw new ServerStoreError('REGISTRATION_CLOSED', 403, 'registration closed');
      let invite: Record<string, unknown> | undefined;
      if (mode === 'invite' && !groupAccountId) {
        if (!inviteCode) throw new ServerStoreError('INVITE_REQUIRED', 403, 'invite required');
        invite = await driver.get<Record<string, unknown>>('SELECT * FROM registration_invites WHERE code = ?', [inviteCode]);
        const policy = await driver.get<{ expires_at: string }>('SELECT expires_at FROM registration_invite_policy WHERE code = ?', [inviteCode]);
        if (!invite || bool(invite['disabled']) || invite['used_by'] != null || policy && policy.expires_at <= nowIso()) throw new ServerStoreError('INVALID_INVITE', 403, 'invalid invite');
      }
      if (await driver.get('SELECT username FROM sync_users WHERE username = ?', [username])) throw new ServerStoreError('USER_EXISTS', 409, 'user exists');
      if (await driver.get('SELECT 1 FROM federated_password_credentials WHERE source_username = ?', [username])) {
        throw new ServerStoreError('USER_EXISTS', 409, '该账号名已属于同步组内的统一账号');
      }
      const at = nowIso();
      await driver.run(
        'INSERT INTO sync_users (username, display_name, opaque_registration_record, disabled, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)',
        [username, displayName ?? username, opaqueRegistrationRecord, at, at],
      );
      await driver.run('INSERT INTO sync_account_identities (username, account_id) VALUES (?, ?)',
        [username, groupAccountId ?? `account-${randomBytes(16).toString('hex')}`]);
      if (opaqueServerSetup) await driver.run(
        'INSERT INTO sync_user_opaque_setups (username, server_setup, updated_at) VALUES (?, ?, ?)',
        [username, opaqueServerSetup, at]);
      if (claimOwner) await driver.run(
        'INSERT INTO server_ownership (singleton, username, created_at) VALUES (1, ?, ?)',
        [username, at],
      );
      if (inviteCode && !groupAccountId) await driver.run('UPDATE registration_invites SET used_by = ?, used_at = ? WHERE code = ?', [username, at, inviteCode]);
      const assignedOwner = await driver.get<{ username: string }>(
        'SELECT username FROM server_ownership WHERE singleton = 1',
      );
      return { role: assignedOwner?.username === username ? 'owner' : 'member' };
    });
  }

  async setDisplayName(username: string, displayName: string): Promise<void> {
    await this.ready;
    await this.driver.run('UPDATE sync_users SET display_name = ?, revision = revision + 1, updated_at = ? WHERE username = ?',
      [displayName, nowIso(), username]);
  }

  async accountEmail(username: string): Promise<{ email?: string; verifiedAt?: string; pendingEmail?: string; quotaNotifications: boolean }> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>('SELECT email, verified_at, pending_email, notify_quota FROM account_email_settings WHERE username = ?', [username]);
    return {
      ...(row?.['email'] == null ? {} : { email: String(row['email']) }),
      ...(row?.['verified_at'] == null ? {} : { verifiedAt: String(row['verified_at']) }),
      ...(row?.['pending_email'] == null ? {} : { pendingEmail: String(row['pending_email']) }),
      quotaNotifications: Number(row?.['notify_quota'] ?? 0) === 1,
    };
  }

  /** Legacy duplicate notification addresses must never select an arbitrary login account. */
  async usernameForEmail(email: string): Promise<string | undefined> {
    await this.ready;
    const rows = await this.driver.all<{ username: string }>(
      'SELECT username FROM account_email_settings WHERE email = ? COLLATE NOCASE LIMIT 2', [email]);
    return rows.length === 1 ? rows[0]!.username : undefined;
  }

  protected async assertEmailAvailable(driver: SqlDriver, username: string, email: string): Promise<void> {
    if (await driver.get('SELECT 1 FROM account_email_settings WHERE email = ? COLLATE NOCASE AND username <> ?', [email, username])) {
      throw new ServerStoreError('EMAIL_IN_USE', 409, '该邮箱已绑定其他账号，请使用其他邮箱');
    }
  }

  async bindAccountEmail(username: string, email: string): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      await this.assertEmailAvailable(driver, username, email);
      const previous = await driver.get<{ email: string | null }>('SELECT email FROM account_email_settings WHERE username = ?', [username]);
      if (previous?.email === email) return;
      await driver.run(`INSERT INTO account_email_settings (username, email) VALUES (?, ?)
        ON CONFLICT(username) DO UPDATE SET email = excluded.email, verified_at = NULL,
          pending_email = NULL, pending_hash = NULL, pending_expires_at = NULL, code_attempts = 0, notify_quota = 0`,
      [username, email]);
      await driver.run("UPDATE account_email_outbox SET state = 'skipped' WHERE username = ? AND state = 'pending'", [username]);
      // A reset sent to an old address must not survive a change of login email.
      await driver.run('DELETE FROM account_password_email_codes WHERE account_id = (SELECT account_id FROM sync_account_identities WHERE username = ?)', [username]);
    });
  }

  async startEmailVerification(username: string, email: string, codeHash: string): Promise<void> {
    await this.ready;
    const at = nowIso();
    await this.driver.transaction(async (driver) => {
      await this.assertEmailAvailable(driver, username, email);
      const row = await driver.get<Record<string, unknown>>('SELECT * FROM account_email_settings WHERE username = ?', [username]);
      if (row?.['email'] === email && row['verified_at']) throw new ServerStoreError('EMAIL_ALREADY_VERIFIED', 409, '该邮箱已验证');
      if (row?.['code_sent_at'] && Date.parse(String(row['code_sent_at'])) > Date.now() - 60_000) throw new ServerStoreError('EMAIL_RATE_LIMIT', 429, '请一分钟后再发送验证码');
      const sameWindow = row?.['window_started_at'] && Date.parse(String(row['window_started_at'])) > Date.now() - 24 * 60 * 60_000;
      const count = sameWindow ? Number(row?.['window_count'] ?? 0) : 0;
      if (count >= 5) throw new ServerStoreError('EMAIL_DAILY_LIMIT', 429, '今天的验证码发送次数已达上限');
      await driver.run(
        `INSERT INTO account_email_settings (username, pending_email, pending_hash, pending_expires_at, code_sent_at, code_attempts, window_started_at, window_count)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(username) DO UPDATE SET pending_email = excluded.pending_email, pending_hash = excluded.pending_hash,
           pending_expires_at = excluded.pending_expires_at, code_sent_at = excluded.code_sent_at,
           code_attempts = 0, window_started_at = excluded.window_started_at, window_count = excluded.window_count`,
        [username, email, codeHash, new Date(Date.now() + 10 * 60_000).toISOString(), at, sameWindow ? String(row['window_started_at']) : at, count + 1],
      );
    });
  }

  async clearPendingEmailVerification(username: string, codeHash: string): Promise<void> {
    await this.ready;
    await this.driver.run(
      `UPDATE account_email_settings SET pending_email = NULL, pending_hash = NULL, pending_expires_at = NULL, code_attempts = 0
       WHERE username = ? AND pending_hash = ?`,
      [username, codeHash],
    );
  }

  async completeEmailVerification(username: string, codeHash: string): Promise<void> {
    await this.ready;
    const result = await this.driver.transaction(async (driver) => {
      const row = await driver.get<Record<string, unknown>>('SELECT * FROM account_email_settings WHERE username = ?', [username]);
      if (!row?.['pending_email'] || !row['pending_hash'] || !row['pending_expires_at'] || String(row['pending_expires_at']) <= nowIso()) return 'expired';
      if (Number(row['code_attempts'] ?? 0) >= 5) return 'attempts';
      await driver.run('UPDATE account_email_settings SET code_attempts = code_attempts + 1 WHERE username = ?', [username]);
      const expected = Buffer.from(String(row['pending_hash']), 'hex');
      const actual = Buffer.from(codeHash, 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return 'invalid';
      await this.assertEmailAvailable(driver, username, String(row['pending_email']));
      await driver.run(
        `UPDATE account_email_settings SET email = pending_email, verified_at = ?, pending_email = NULL, pending_hash = NULL,
         pending_expires_at = NULL, code_attempts = 0, notify_quota = 0 WHERE username = ?`,
        [nowIso(), username],
      );
      await driver.run("UPDATE account_email_outbox SET state = 'skipped' WHERE username = ? AND state = 'pending'", [username]);
      await driver.run('DELETE FROM account_password_email_codes WHERE account_id = (SELECT account_id FROM sync_account_identities WHERE username = ?)', [username]);
      return 'verified';
    });
    if (result !== 'verified') throw new ServerStoreError('EMAIL_CODE_INVALID', 400, result === 'attempts' ? '验证码尝试次数已达上限，请重新发送' : '验证码无效或已过期');
  }

  async setQuotaEmailNotifications(username: string, enabled: boolean): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      const result = await driver.run('UPDATE account_email_settings SET notify_quota = ? WHERE username = ? AND email IS NOT NULL AND verified_at IS NOT NULL', [enabled ? 1 : 0, username]);
      if (!result.changes) throw new ServerStoreError('EMAIL_NOT_VERIFIED', 400, '请先验证邮箱');
      if (!enabled) await driver.run("UPDATE account_email_outbox SET state = 'skipped' WHERE username = ? AND state = 'pending'", [username]);
    });
  }

  async removeAccountEmail(username: string): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      await driver.run(`UPDATE account_email_settings SET email = NULL, verified_at = NULL, pending_email = NULL,
        pending_hash = NULL, pending_expires_at = NULL, notify_quota = 0 WHERE username = ?`, [username]);
      await driver.run("UPDATE account_email_outbox SET state = 'skipped' WHERE username = ? AND state = 'pending'", [username]);
      await driver.run('DELETE FROM account_password_email_codes WHERE account_id = (SELECT account_id FROM sync_account_identities WHERE username = ?)', [username]);
    });
  }

  async getNotificationSettings(username: string): Promise<string | undefined> {
    await this.ready;
    const row = await this.driver.get<{ config_json: string }>(
      'SELECT config_json FROM account_notification_settings WHERE username = ?',
      [username],
    );
    return row?.config_json;
  }

  async saveNotificationSettings(username: string, configJson: string): Promise<void> {
    await this.ready;
    const at = nowIso();
    await this.driver.run(
      `INSERT INTO account_notification_settings (username, config_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(username) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`,
      [username, configJson, at],
    );
  }

  async listNotificationSettings(): Promise<Array<{ username: string; configJson: string }>> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT n.username, n.config_json
       FROM account_notification_settings n
       JOIN sync_users u ON u.username = n.username
       WHERE u.disabled = 0`,
    );
    return rows.map((row) => ({
      username: String(row['username']),
      configJson: String(row['config_json']),
    }));
  }

  async hasNotificationDelivery(eventKey: string): Promise<boolean> {
    await this.ready;
    const row = await this.driver.get<{ found: number }>(
      'SELECT 1 AS found FROM account_notification_deliveries WHERE event_key = ?',
      [eventKey],
    );
    return Boolean(row?.found);
  }

  async lastInactivityDeliveryDay(username: string): Promise<string | undefined> {
    await this.ready;
    const row = await this.driver.get<{ period_key: string }>(
      `SELECT period_key FROM account_notification_deliveries
       WHERE username = ? AND kind = 'inactivity' AND status IN ('sent', 'partial')
       ORDER BY created_at DESC LIMIT 1`,
      [username],
    );
    if (!row?.period_key) return undefined;
    const match = /^inactivity:(\d{4}-\d{2}-\d{2})$/.exec(row.period_key);
    return match?.[1];
  }

  async recordNotificationDelivery(input: {
    eventKey: string;
    username: string;
    kind: string;
    periodKey: string;
    status: string;
    channelsJson: string;
    summary: string;
  }): Promise<void> {
    await this.ready;
    await this.driver.run(
      `INSERT OR IGNORE INTO account_notification_deliveries
        (id, event_key, username, kind, period_key, status, channels_json, summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `notif-${randomBytes(12).toString('hex')}`,
        input.eventKey,
        input.username,
        input.kind,
        input.periodKey,
        input.status,
        input.channelsJson,
        input.summary,
        nowIso(),
      ],
    );
  }

  async listNotificationDeliveries(username: string, limit = 15): Promise<Array<{
    id: string;
    eventKey: string;
    kind: string;
    periodKey: string;
    status: string;
    channelsJson: string;
    summary: string;
    createdAt: string;
  }>> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT id, event_key, kind, period_key, status, channels_json, summary, created_at
       FROM account_notification_deliveries
       WHERE username = ?
       ORDER BY created_at DESC
       LIMIT ?`,
      [username, Math.max(1, Math.min(50, limit))],
    );
    return rows.map((row) => ({
      id: String(row['id']),
      eventKey: String(row['event_key']),
      kind: String(row['kind']),
      periodKey: String(row['period_key']),
      status: String(row['status']),
      channelsJson: String(row['channels_json']),
      summary: String(row['summary']),
      createdAt: String(row['created_at']),
    }));
  }

  async enqueueQuotaEmail(username: string, eventKey: string, subject: string, body: string): Promise<void> {
    await this.ready;
    const at = nowIso();
    await this.driver.run(
      `INSERT OR IGNORE INTO account_email_outbox (id, event_key, username, subject, body, next_attempt_at, created_at)
       SELECT ?, ?, username, ?, ?, ?, ? FROM account_email_settings
       WHERE username = ? AND email IS NOT NULL AND verified_at IS NOT NULL AND notify_quota = 1`,
      [`mail-${randomBytes(16).toString('hex')}`, eventKey, subject, body, at, at, username],
    );
  }

  async dueAccountEmails(limit = 20): Promise<{ id: string; username: string; email?: string; subject: string; body: string; attempts: number; enabled: boolean }[]> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT o.id, o.username, o.subject, o.body, o.attempts, s.email, s.verified_at, s.notify_quota
       FROM account_email_outbox o LEFT JOIN account_email_settings s ON s.username = o.username
       WHERE o.state = 'pending' AND o.next_attempt_at <= ? ORDER BY o.created_at LIMIT ?`,
      [nowIso(), limit],
    );
    return rows.map((row) => ({
      id: String(row['id']), username: String(row['username']), subject: String(row['subject']), body: String(row['body']),
      attempts: Number(row['attempts'] ?? 0),
      ...(row['email'] == null ? {} : { email: String(row['email']) }),
      enabled: row['verified_at'] != null && Number(row['notify_quota'] ?? 0) === 1,
    }));
  }

  async finishAccountEmail(id: string, outcome: 'sent' | 'skipped' | 'failed', attempts = 0): Promise<void> {
    await this.ready;
    const nextAttempts = attempts + 1;
    const state = outcome === 'failed' && nextAttempts < 5 ? 'pending' : outcome;
    const next = new Date(Date.now() + Math.min(60, 2 ** attempts) * 60_000).toISOString();
    await this.driver.run('UPDATE account_email_outbox SET state = ?, attempts = ?, next_attempt_at = ?, sent_at = ? WHERE id = ?', [state, nextAttempts, next, outcome === 'sent' ? nowIso() : null, id]);
  }

  async noteLogin(username: string): Promise<void> {
    await this.ready;
    const at = nowIso();
    await this.driver.run('UPDATE sync_users SET last_login_at = ?, updated_at = ? WHERE username = ?', [at, at, username]);
  }

  async createOpaqueLoginState(
    username: string,
    serverLoginState: string,
    ip: string,
    expiresAt: string,
  ): Promise<OpaqueLoginState> {
    await this.ready;
    const loginState: OpaqueLoginState = {
      id: `login-${randomBytes(16).toString('hex')}`,
      username,
      serverLoginState,
      ip,
      expiresAt,
      createdAt: nowIso(),
    };
    await this.driver.transaction(async (driver) => {
      await driver.run(
        'DELETE FROM sync_opaque_login_states WHERE expires_at < ? OR used_at IS NOT NULL',
        [loginState.createdAt],
      );
      await driver.run(
        `INSERT INTO sync_opaque_login_states
         (login_id, username, server_login_state, ip, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          loginState.id,
          loginState.username,
          loginState.serverLoginState,
          loginState.ip,
          loginState.expiresAt,
          loginState.createdAt,
        ],
      );
    });
    return loginState;
  }

  async consumeOpaqueLoginState(id: string): Promise<OpaqueLoginConsumeResult> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const row = await driver.get<Record<string, unknown>>(
        'SELECT * FROM sync_opaque_login_states WHERE login_id = ?',
        [id],
      );
      if (!row) return { reason: 'missing' };
      const loginState = opaqueLoginStateFromRow(row);
      const usedAt = nowIso();
      if (loginState.usedAt) return { reason: 'already_used' };
      if (loginState.expiresAt <= usedAt) return { reason: 'expired' };
      // The OPAQUE proof authenticates this exchange. Network addresses are audit
      // metadata: a CDN hop or a mobile connection may change between requests.
      const result = await driver.run(
        'UPDATE sync_opaque_login_states SET used_at = ? WHERE login_id = ? AND used_at IS NULL',
        [usedAt, id],
      );
      return result.changes === 1 ? { state: loginState } : { reason: 'raced' };
    });
  }

  async createSession(input: {
    expectedRegistrationRecord?: string;
    id: string;
    username: string;
    deviceId: string;
    deviceName: string;
    refreshHash: string;
    expiresAt: string;
    ip?: string;
    /** Management-console logins are recorded as `admin` so session lists can separate them. */
    kind?: string;
    /** A federated login can enter the ledger that issued its node grant. */
    replicaId?: string;
  }): Promise<SyncSession> {
    await this.ready;
    const at = nowIso();
    const session: SyncSession = {
      id: input.id,
      username: input.username,
      deviceId: input.deviceId,
      deviceName: input.deviceName,
      refreshHash: input.refreshHash,
      createdAt: at,
      updatedAt: at,
      expiresAt: input.expiresAt,
      lastSeenAt: at,
      kind: input.kind === 'admin' ? 'admin' : 'ledger',
      ...(input.ip ? { lastIp: input.ip } : {}),
    };
    await this.driver.transaction(async (driver) => {
      if (input.expectedRegistrationRecord !== undefined) {
        const user = await driver.get<{ opaque_registration_record: string; disabled: number }>('SELECT opaque_registration_record, disabled FROM sync_users WHERE username = ?', [input.username]);
        if (!user || user.disabled || user.opaque_registration_record !== input.expectedRegistrationRecord) throw new ServerStoreError('CREDENTIALS_CHANGED', 401, '账号凭据已变化，请重新登录');
      }
      await driver.run(
        `UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ?
         WHERE username = ? AND device_id = ? AND revoked_at IS NULL`,
        [at, at, session.username, session.deviceId],
      );
      if (session.kind === 'ledger') {
        const route = input.replicaId
          ? await driver.get<{ replica_id: string }>(
            'SELECT replica_id FROM ledger_account_routes WHERE username = ? AND replica_id = ?',
            [session.username, input.replicaId])
          : await driver.get<{ replica_id: string }>(
            'SELECT replica_id FROM ledger_account_routes WHERE username = ?', [session.username]);
        if (input.replicaId && !route) throw new ServerStoreError('LEDGER_ACCESS_DENIED', 403,
          '当前账号没有此账本的访问权限');
        if (route) session.replicaId = route.replica_id;
      }
      await driver.run(
        `INSERT INTO sync_sessions
         (session_id, username, device_id, device_name, refresh_hash, created_at, updated_at, expires_at, last_seen_at, last_ip, kind, replica_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          session.id, session.username, session.deviceId, session.deviceName, session.refreshHash,
          session.createdAt, session.updatedAt, session.expiresAt, session.lastSeenAt, session.lastIp ?? null,
          session.kind, session.replicaId ?? null,
        ],
      );
    });
    return session;
  }

  async getSession(id: string): Promise<SyncSession | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>('SELECT * FROM sync_sessions WHERE session_id = ?', [id]);
    return row ? sessionFromRow(row) : undefined;
  }

  async rotateSessionRefresh(id: string, expectedHash: string, nextHash: string, ip?: string, nextExpiresAt?: string): Promise<SyncSession | undefined> {
    await this.ready;
    const at = nowIso();
    const result = await this.driver.run(
      `UPDATE sync_sessions
       SET refresh_hash = ?, updated_at = ?, last_seen_at = ?, last_ip = ?, expires_at = COALESCE(?, expires_at)
       WHERE session_id = ? AND refresh_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
      [nextHash, at, at, ip ?? null, nextExpiresAt ?? null, id, expectedHash, at],
    );
    return result.changes === 1 ? this.getSession(id) : undefined;
  }

  async touchSession(id: string, ip?: string): Promise<void> {
    await this.ready;
    const at = nowIso();
    await this.driver.run(
      `UPDATE sync_sessions SET last_seen_at = ?, updated_at = ?, last_ip = ?
       WHERE session_id = ? AND revoked_at IS NULL AND expires_at > ?`,
      [at, at, ip ?? null, id, at],
    );
  }

  async listSessions(username: string): Promise<SyncSession[]> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>(
      'SELECT * FROM sync_sessions WHERE username = ? ORDER BY last_seen_at DESC, created_at DESC',
      [username],
    );
    return rows.map(sessionFromRow);
  }

  async revokeSession(id: string, username?: string): Promise<SyncSession | undefined> {
    await this.ready;
    const at = nowIso();
    const result = await this.driver.run(
      `UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ?
       WHERE session_id = ?${username ? ' AND username = ?' : ''}`,
      username ? [at, at, id, username] : [at, at, id],
    );
    return result.changes === 1 ? this.getSession(id) : undefined;
  }

  async takeRateLimit(
    bucketKey: string,
    limit: number,
    windowMs: number,
    /** What the bucket protects, e.g. `auth` — recorded for the console, not for decisions. */
    scope?: string,
    /** Who the bucket belongs to (a source IP). Recorded, never used to make a decision. */
    source?: string,
  ): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    await this.ready;
    const now = Date.now();
    return this.driver.transaction(async (driver) => {
      const row = await driver.get<{ window_started_at: number; hits: number; blocked_until: number }>(
        'SELECT window_started_at, hits, blocked_until FROM server_rate_limits WHERE bucket_key = ?',
        [bucketKey],
      );
      if (row && Number(row.blocked_until) > now) {
        return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((Number(row.blocked_until) - now) / 1000)) };
      }
      const windowStartedAt = !row || now - Number(row.window_started_at) >= windowMs ? now : Number(row.window_started_at);
      const hits = !row || windowStartedAt === now ? 1 : Number(row.hits) + 1;
      const allowed = hits <= limit;
      const blockedUntil = allowed ? 0 : windowStartedAt + windowMs;
      await driver.run(
        `INSERT OR REPLACE INTO server_rate_limits
         (bucket_key, window_started_at, hits, blocked_until, updated_at, scope, source)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [bucketKey, windowStartedAt, hits, blockedUntil, now, scope ?? null, source ?? null],
      );
      if (randomInt(0, 100) < 1) {
        await driver.run('DELETE FROM server_rate_limits WHERE updated_at < ?', [now - 7 * 24 * 60 * 60 * 1000]);
      }
      return {
        allowed,
        retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((blockedUntil - now) / 1000)),
      };
    });
  }

  /**
   * Failed authentication attempts, grouped by source address.
   *
   * A brute-force attempt is visible as one address accumulating failures across many accounts,
   * so the grouping is by source and the account names are kept as evidence rather than as the
   * key. Reading the run log for this does not work: it is capped, and a line-level view makes
   * "is this one attacker or one careless user" a manual count.
   */
  async failedLoginsBySource(options: {
    from?: string;
    until?: string;
    /** Only addresses at or above this many failures; keeps a long tail out of the view. */
    minFailures?: number;
    limit?: number;
  } = {}): Promise<{
    sources: { source: string; failures: number; accountCount: number; accounts: string[]; firstAt: string; lastAt: string }[];
    /** Every recorded failure in range, including addresses below the threshold. */
    total: number;
    /** How many distinct addresses are in the view, not just on this page. */
    sourceCount: number;
  }> {
    await this.ready;
    const clauses = ['action IN (\'login_failed\', \'login_disabled\', \'login_mfa_failed\')'];
    const params: (string | number)[] = [];
    if (options.from) { clauses.push('at >= ?'); params.push(options.from); }
    if (options.until) { clauses.push('at < ?'); params.push(options.until); }
    // A log line with no IP cannot be attributed to a source, so it is excluded rather than
    // grouped under a placeholder that would look like a real address.
    clauses.push("COALESCE(ip, '') <> ''");
    const where = `WHERE ${clauses.join(' AND ')}`;
    const rows = await this.obsDriver.all<Record<string, unknown>>(
      `SELECT ip AS source, COUNT(*) AS failures, MIN(at) AS first_at, MAX(at) AS last_at,
              COUNT(DISTINCT CASE WHEN COALESCE(username, '') <> '' THEN username END) AS account_count
       FROM server_logs ${where}
       GROUP BY ip HAVING COUNT(*) >= ? ORDER BY failures DESC, last_at DESC LIMIT ?`,
      [...params, Math.max(1, options.minFailures ?? 1), Math.max(1, Math.min(options.limit ?? 100, 500))],
    );
    const totals = await this.obsDriver.get<{ total: number; source_count: number }>(
      `SELECT COUNT(*) AS total, COUNT(DISTINCT ip) AS source_count FROM server_logs ${where}`,
      params,
    );
    // The account names are the evidence an operator reads; they are fetched only for the
    // addresses that survived the filter, so the cost stays proportional to what is shown.
    const sources = await Promise.all(rows.map(async (row) => {
      const accounts = await this.obsDriver.all<{ username: string }>(
        `SELECT DISTINCT username FROM server_logs ${where} AND ip = ? AND COALESCE(username, '') <> '' LIMIT 10`,
        [...params, String(row['source'])],
      );
      return {
        source: String(row['source']),
        failures: Number(row['failures'] ?? 0),
        accountCount: Number(row['account_count'] ?? 0),
        accounts: accounts.map((entry) => entry.username),
        firstAt: String(row['first_at']),
        lastAt: String(row['last_at']),
      };
    }));
    return { sources, total: Number(totals?.total ?? 0), sourceCount: Number(totals?.source_count ?? 0) };
  }

  /**
   * Rate-limit buckets, currently blocked first.
   *
   * The table is written on every throttled request and was never readable from the console, so
   * "is this address being limited right now" had no answer that did not involve SQL. A bucket
   * with no `scope`/`source` predates those columns: it is reported as unknown rather than
   * parsed out of the key.
   */
  async listRateLimits(options: { activeOnly?: boolean; limit?: number } = {}): Promise<{
    buckets: { bucketKey: string; scope: string | null; source: string | null; hits: number; windowStartedAt: string; blockedUntil: string | null; updatedAt: string }[];
    active: number;
    tracked: number;
  }> {
    await this.ready;
    const now = Date.now();
    const clauses = options.activeOnly ? ['blocked_until > ?'] : [];
    const params: number[] = options.activeOnly ? [now] : [];
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT * FROM server_rate_limits ${where} ORDER BY blocked_until DESC, updated_at DESC LIMIT ?`,
      [...params, Math.max(1, Math.min(options.limit ?? 200, 1_000))],
    );
    const counts = await this.driver.get<{ active: number; tracked: number }>(
      'SELECT SUM(CASE WHEN blocked_until > ? THEN 1 ELSE 0 END) AS active, COUNT(*) AS tracked FROM server_rate_limits',
      [now],
    );
    return {
      buckets: rows.map((row) => ({
        bucketKey: String(row['bucket_key']),
        scope: row['scope'] == null ? null : String(row['scope']),
        source: row['source'] == null ? null : String(row['source']),
        hits: Number(row['hits'] ?? 0),
        windowStartedAt: new Date(Number(row['window_started_at'] ?? 0)).toISOString(),
        blockedUntil: Number(row['blocked_until'] ?? 0) > now ? new Date(Number(row['blocked_until'])).toISOString() : null,
        updatedAt: new Date(Number(row['updated_at'] ?? 0)).toISOString(),
      })),
      active: Number(counts?.active ?? 0),
      tracked: Number(counts?.tracked ?? 0),
    };
  }

  /**
   * Accounts, newest-first by default, with a cursor that follows the ordering.
   *
   * The sort is resolved by the caller from a whitelist (`userSortOptions`) because a sort name
   * arrives in a query string; this method only turns it into SQL. Rows are ordered by name today,
   * but the cursor was a plain `username > ?`, so adding a sortable column meant every existing
   * page silently mis-paged until the cursor followed suit.
   */
  async listUsers(after = '', limit = 100, filters: {
    search?: string;
    role?: string;
    state?: string;
    protection?: string;
    /** Capacity state is derived from the encrypted-commit quota, which is the billed one. */
    quota?: string;
    sort?: ResolvedSort;
    page?: number;
  } = {}): Promise<{ users: JsonRecord[]; nextCursor?: string; total: number; page: number; totalPages: number }> {
    await this.ready;
    const sort = filters.sort ?? resolveSort(USER_SORT_OPTIONS, null, 'created', null);
    // The cursor is compared against the ordering expression, so the two are built together.
    const cursor = readCursor(after);
    const cursorClause = cursor ? sort.cursor(sort.value(cursor.value), cursor.id) : undefined;
    const pageNumber = !cursorClause && filters.page && filters.page > 1 ? Math.floor(filters.page) : 1;
    const offset = cursorClause ? 0 : (pageNumber - 1) * limit;
    const filterWhere = `WHERE (? = '' OR instr(lower(u.username), lower(?)) > 0 OR instr(lower(COALESCE(u.display_name, '')), lower(?)) > 0 OR i.account_id = ?)
         AND (? = '' OR ${ROLE_SQL} = ?)
         AND (? = '' OR u.disabled = ?)
         AND (? = '' OR COALESCE(k.mode, 'none') = ?)`;
    const filterHaving = `HAVING (? = ''
         OR (? = 'over' AND ${ROLE_SQL} NOT IN ('owner', 'admin') AND COALESCE(SUM(c.cipher_bytes), 0) >= COALESCE(q.commit_quota_bytes, ?))
         OR (? = 'warning' AND ${ROLE_SQL} NOT IN ('owner', 'admin') AND COALESCE(SUM(c.cipher_bytes), 0) >= COALESCE(q.commit_quota_bytes, ?) * 0.9
             AND COALESCE(SUM(c.cipher_bytes), 0) < COALESCE(q.commit_quota_bytes, ?))
         OR (? = 'ok' AND (${ROLE_SQL} IN ('owner', 'admin') OR COALESCE(SUM(c.cipher_bytes), 0) < COALESCE(q.commit_quota_bytes, ?) * 0.9)))`;
    const filterParams = [
      filters.search ?? '', filters.search ?? '', filters.search ?? '', filters.search ?? '',
      filters.role ?? '', filters.role ?? '',
      filters.state ?? '', filters.state === 'disabled' ? 1 : 0,
      filters.protection ?? '', filters.protection ?? '',
    ];
    const havingParams = [
      filters.quota ?? '', filters.quota ?? '', this.defaultCommitQuotaBytes,
      filters.quota ?? '', this.defaultCommitQuotaBytes, this.defaultCommitQuotaBytes,
      filters.quota ?? '', this.defaultCommitQuotaBytes,
    ];
    const fromJoins = `FROM sync_users u
       JOIN sync_account_identities i ON i.username = u.username
       LEFT JOIN server_administrators a ON a.username = u.username
       LEFT JOIN server_ownership o ON o.username = u.username
       LEFT JOIN sync_replicas r ON r.username = u.username
       LEFT JOIN ledger_replica_commits c ON c.replica_id = r.replica_id
       LEFT JOIN sync_user_quotas q ON q.username = u.username
       LEFT JOIN sync_key_custody k ON k.username = u.username`;
    const totalRow = await this.driver.get<{ total: number }>(
      `SELECT COUNT(*) AS total FROM (SELECT u.username ${fromJoins} ${filterWhere} GROUP BY u.username ${filterHaving})`,
      [...filterParams, ...havingParams],
    );
    const total = Number(totalRow?.total ?? 0);
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT u.username, u.display_name, i.account_id, u.disabled, u.created_at, u.updated_at, u.last_login_at,
              ${ROLE_SQL} AS role,
              r.ledger_id, r.replica_id, COALESCE(r.head_seq, 0) AS commit_count,
              COALESCE(SUM(c.cipher_bytes), 0) AS commit_bytes,
              CASE WHEN ${ROLE_SQL} IN ('owner', 'admin') THEN NULL ELSE COALESCE(q.commit_quota_bytes, ?) END AS commit_quota_bytes,
              u.revision,
              k.mode AS protection_mode,
              u.last_sync_at AS last_sync_at,
              (SELECT COUNT(*) FROM sync_sessions s
               WHERE s.username = u.username AND s.revoked_at IS NULL AND s.expires_at > ?) AS active_device_count
       ${fromJoins}
       ${filterWhere}
         ${cursorClause ? `AND ${cursorClause.sql}` : ''}
       GROUP BY u.username
       ${filterHaving}
       ORDER BY ${sort.orderBy}
       LIMIT ? OFFSET ?`,
      [
        this.defaultCommitQuotaBytes, nowIso(),
        ...filterParams,
        ...(cursorClause ? cursorClause.params : []),
        ...havingParams,
        limit + 1,
        offset,
      ],
    );
    const page = rows.slice(0, limit).map((row) => ({
      accountId: String(row['account_id']), username: String(row['username']), displayName: row['display_name'] == null ? null : String(row['display_name']), disabled: bool(row['disabled']),
      role: row['role'] === 'owner' ? 'owner' : row['role'] === 'admin' ? 'admin' : row['role'] === 'viewer' ? 'viewer' : 'member',
      createdAt: String(row['created_at']), updatedAt: String(row['updated_at']),
      lastLoginAt: row['last_login_at'] ?? null, ledgerId: row['ledger_id'] ?? null,
      replicaId: row['replica_id'] ?? null, commitCount: Number(row['commit_count'] ?? 0),
      commitBytes: Number(row['commit_bytes'] ?? 0), commitQuotaBytes: row['commit_quota_bytes'] == null ? null : Number(row['commit_quota_bytes']),
      activeDeviceCount: Number(row['active_device_count'] ?? 0),
      revision: Number(row['revision'] ?? 1),
      protectionMode: row['protection_mode'] == null ? null : String(row['protection_mode']),
      lastSyncAt: row['last_sync_at'] == null ? null : String(row['last_sync_at']),
      quotaState: row['commit_quota_bytes'] == null ? 'ok' : Number(row['commit_bytes'] ?? 0) >= Number(row['commit_quota_bytes']) ? 'over'
        : Number(row['commit_bytes'] ?? 0) >= Number(row['commit_quota_bytes']) * 0.9 ? 'warning' : 'ok',
    }));
    // The cursor carries the sort it belongs to: reusing it under another ordering would return
    // a stable, plausible, wrong page instead of an error.
    const last = rows.length > limit ? rows[limit - 1] : undefined;
    return {
      users: page,
      ...(last ? { nextCursor: sort.write(cursorValue(last, sort), String(last['username'] ?? '')) } : {}),
      total,
      page: pageNumber,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async setUserDisabled(username: string, disabled: boolean): Promise<SyncUser | undefined> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      const existing = await driver.get<{ username: string }>('SELECT username FROM sync_users WHERE username = ?', [username]);
      if (!existing) return;
      if (disabled) {
        const owner = await driver.get<{ username: string }>('SELECT username FROM server_ownership WHERE singleton = 1');
        if (owner?.username === existing.username) {
          throw new ServerStoreError('OWNER_CANNOT_BE_DISABLED', 409, 'server owner cannot be disabled');
        }
      }
      const at = nowIso();
      await driver.run('UPDATE sync_users SET disabled = ?, revision = revision + 1, updated_at = ? WHERE username = ?',
        [disabled ? 1 : 0, at, username]);
      if (disabled) await driver.run('UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE username = ?', [at, at, username]);
    });
    return this.getUser(username);
  }

  async userByAccountId(accountId: string): Promise<SyncUser | undefined> {
    await this.ready;
    const row = await this.driver.get<{ username: string }>('SELECT username FROM sync_account_identities WHERE account_id = ?', [accountId]);
    return row ? this.getUser(row.username) : undefined;
  }

  async pendingNativeDirectoryUsers(linkId: string, limit = 50): Promise<SyncUser[]> {
    await this.ready;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('账号目录批次无效');
    const rows = await this.driver.all<{ username: string }>(`
      SELECT u.username FROM sync_users u
      JOIN sync_account_identities i ON i.username = u.username
      LEFT JOIN federated_account_bindings f ON f.local_username = u.username
      LEFT JOIN server_ownership o ON o.username = u.username
      LEFT JOIN server_administrators a ON a.username = u.username
      LEFT JOIN node_credential_exports e ON e.link_id = ? AND e.subject_account_id = i.account_id
      WHERE f.local_username IS NULL AND o.username IS NULL AND a.username IS NULL
        AND (e.revision IS NULL OR e.revision < u.revision)
      ORDER BY u.username LIMIT ?`, [linkId, limit]);
    const users = await Promise.all(rows.map((row) => this.getUser(row.username)));
    return users.filter((user): user is SyncUser => Boolean(user));
  }

  async pendingHubDirectoryUsers(ledgerId: string, limit = 50): Promise<SyncUser[]> {
    await this.ready;
    const rows = await this.driver.all<{ username: string }>(`
      SELECT u.username FROM sync_users u
      JOIN sync_account_identities i ON i.username = u.username
      LEFT JOIN federated_account_bindings f ON f.local_username = u.username
      LEFT JOIN server_ownership o ON o.username = u.username
      LEFT JOIN server_administrators a ON a.username = u.username
      LEFT JOIN native_directory_exports e ON e.ledger_id = ? AND e.subject_account_id = i.account_id
      WHERE f.local_username IS NULL AND o.username IS NULL AND a.username IS NULL
        AND (e.revision IS NULL OR e.revision < u.revision)
      ORDER BY u.username LIMIT ?`, [ledgerId, limit]);
    const users = await Promise.all(rows.map((row) => this.getUser(row.username)));
    return users.filter((user): user is SyncUser => Boolean(user));
  }

  async markHubDirectoryUserExported(ledgerId: string, accountId: string, revision: number): Promise<void> {
    await this.ready;
    await this.driver.run(`INSERT INTO native_directory_exports
      (ledger_id, subject_account_id, revision) VALUES (?, ?, ?)
      ON CONFLICT(ledger_id, subject_account_id) DO UPDATE SET
        revision = MAX(native_directory_exports.revision, excluded.revision)`,
    [ledgerId, accountId, revision]);
  }

  async nodeDirectoryCursor(linkId: string): Promise<number> {
    await this.ready;
    const row = await this.driver.get<{ cursor: number }>(
      'SELECT cursor FROM node_directory_cursors WHERE link_id = ?', [linkId]);
    return Number(row?.cursor ?? 0);
  }

  async advanceNodeDirectoryCursor(linkId: string, cursor: number): Promise<void> {
    await this.ready;
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error('账号目录游标无效');
    await this.driver.run(`INSERT INTO node_directory_cursors (link_id, cursor) VALUES (?, ?)
      ON CONFLICT(link_id) DO UPDATE SET cursor = MAX(node_directory_cursors.cursor, excluded.cursor)`,
    [linkId, cursor]);
  }

  async markDirectoryUserExported(linkId: string, accountId: string, revision: number): Promise<void> {
    await this.ready;
    await this.driver.run(`INSERT INTO node_credential_exports
      (link_id, subject_account_id, revision, exported_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(link_id, subject_account_id) DO UPDATE SET
        revision = MAX(node_credential_exports.revision, excluded.revision),
        exported_at = excluded.exported_at`,
    [linkId, accountId, revision, nowIso()]);
  }

  /** Authorization, mutation, session invalidation and durable audit share one transaction. */
  async mutateAdmin(
    actorSessionId: string,
    mutation: AdminMutation,
    options: { reason?: string; requestId?: string; expectedVersion?: number } = {},
  ): Promise<{ revoked: boolean; revokedSessions: number }> {
    await this.ready;
    let revoked = false;
    let revokedSessions = 0;
    await this.driver.transaction(async (driver) => {
      const at = nowIso();
      const roleSql = `SELECT u.username, u.disabled, i.account_id,
        ${ROLE_SQL} AS role
        FROM sync_users u JOIN sync_account_identities i ON i.username = u.username
        LEFT JOIN server_ownership o ON o.username = u.username
        LEFT JOIN server_administrators a ON a.username = u.username`;
      const session = await driver.get<{ username: string; created_at: string }>(
        'SELECT username, created_at FROM sync_sessions WHERE session_id = ? AND revoked_at IS NULL AND expires_at > ?', [actorSessionId, at]);
      const actor = session ? await driver.get<{ username: string; disabled: number; account_id: string; role: AccountRole }>(`${roleSql} WHERE u.username = ?`, [session.username]) : undefined;
      if (!actor || actor.disabled || actor.role === 'member') throw new ServerStoreError('ADMIN_REQUIRED', 403, 'administrator session required');
      // Read-only operators can see everything this console shows, but change nothing.
      if (actor.role === 'viewer') throw new ServerStoreError('READ_ONLY_ROLE', 403, '只读运维角色不能执行管理变更');
      let targetId = 'accountId' in mutation ? mutation.accountId : undefined;
      let targetSession: Record<string, unknown> | undefined;
      if (mutation.action === 'revoke-session') {
        targetSession = await driver.get<Record<string, unknown>>('SELECT s.*, i.account_id FROM sync_sessions s JOIN sync_account_identities i ON i.username = s.username WHERE s.session_id = ?', [mutation.sessionId]);
        if (!targetSession) throw new ServerStoreError('NOT_FOUND', 404, 'session not found');
        targetId = String(targetSession['account_id']);
      }
      const target = targetId ? await driver.get<{ username: string; disabled: number; account_id: string; role: AccountRole }>(`${roleSql} WHERE i.account_id = ?`, [targetId]) : undefined;
      if (targetId && !target) throw new ServerStoreError('NOT_FOUND', 404, 'account not found');
      if (target && (mutation.action === 'password-reset-issue' || mutation.action === 'role')
        && await driver.get('SELECT 1 FROM federated_account_bindings WHERE local_username = ?', [target.username])) {
        throw new ServerStoreError('FEDERATED_IDENTITY_MANAGED', 409, '统一账号的密码和节点管理角色不能在副本节点设置');
      }
      const quotaMutation = mutation.action === 'commit-quota' || mutation.action === 'blob-quota';
      // A preview only reads. It is the one management act an administrator may perform on any
      // account, so the privileged-target guard below must not apply to it.
      const readOnlyMutation = mutation.action === 'ledger-preview-open';
      // Everyone keeps control of their own devices: an owner (or administrator) may revoke
      // their own other sessions after re-authenticating, while other privileged accounts
      // stay protected. The current session ends through logout instead.
      const selfSessions = Boolean(target && target.account_id === actor.account_id
        && (mutation.action === 'revoke-session' || mutation.action === 'sessions-revoke-all'));
      if (mutation.action === 'mfa-enroll' || mutation.action === 'mfa-disable' || mutation.action === 'mfa-recovery-codes') {
        // The factor belongs to the account it protects, so this is the one management change no
        // role can make on someone else's behalf.
        if (!target || target.account_id !== actor.account_id) {
          throw new ServerStoreError('PROTECTED_ACCOUNT', 403, '两步验证只能由账号本人管理，不能由他人代操作');
        }
      } else if (target && !selfSessions && !readOnlyMutation && ((!quotaMutation && target.role === 'owner') || actor.role === 'admin' && target.role !== 'member')) {
        throw new ServerStoreError('PROTECTED_ACCOUNT', 403, 'cannot manage this privileged account');
      }
      if ((mutation.action === 'role' || mutation.action === 'registration' || mutation.action === 'settings-save') && actor.role !== 'owner') {
        throw new ServerStoreError('OWNER_REQUIRED', 403, 'server owner required');
      }
      // Optimistic concurrency: two administrators editing the same account must not silently overwrite each other.
      if (options.expectedVersion !== undefined && target) {
        const current = await driver.get<{ revision: number }>('SELECT revision FROM sync_users WHERE username = ?', [target.username]);
        if (Number(current?.revision ?? 1) !== options.expectedVersion) {
          throw new ServerStoreError('STALE_WRITE', 409, '账号数据已被其他管理员修改，请刷新后重试');
        }
      }
      if (selfSessions && mutation.action === 'revoke-session' && mutation.sessionId === actorSessionId) {
        throw new ServerStoreError('CURRENT_SESSION', 409, '不能撤销当前正在使用的会话，请使用退出结束它');
      }
      let before: unknown = null;
      let after: unknown = null;
      if (mutation.action === 'registration' || mutation.action === 'invite-create'
        || mutation.action === 'invite-state') {
        const group = await driver.get<{ role: string }>('SELECT role FROM server_sync_group WHERE singleton = 1');
        if (group?.role === 'member') throw new ServerStoreError('GROUP_POLICY_OWNED', 409,
          '同步组注册和邀请码只在主节点管理');
      }
      if (mutation.action === 'password-reset-issue') {
        if (target!.disabled) throw new ServerStoreError('ACCOUNT_DISABLED', 409, 'enable the account before issuing a reset');
        if (!/^[a-f0-9]{64}$/.test(mutation.codeHash) || !Number.isFinite(Date.parse(mutation.expiresAt)) || mutation.expiresAt <= at || Date.parse(mutation.expiresAt) > Date.now() + 16 * 60_000) throw new ServerStoreError('INVALID_RESET', 400, 'invalid reset policy');
        await driver.run('INSERT OR REPLACE INTO account_password_resets (account_id, code_hash, expires_at, issued_at) VALUES (?, ?, ?, ?)', [target!.account_id, mutation.codeHash, mutation.expiresAt, at]);
        after = { expiresAt: mutation.expiresAt };
      } else if (mutation.action === 'password-reset-revoke') {
        // Revoking a pending code is a management change, so it is audited like issuing one.
        const pending = await driver.get<{ account_id: string }>('SELECT account_id FROM account_password_resets WHERE account_id = ?', [target!.account_id]);
        revoked = Boolean(pending);
        before = { hadPendingCode: revoked };
        after = { hadPendingCode: false };
        await driver.run('DELETE FROM account_password_resets WHERE account_id = ?', [target!.account_id]);
      } else if (mutation.action === 'role') {
        if (mutation.role !== 'member' && mutation.role !== 'admin' && mutation.role !== 'viewer') throw new ServerStoreError('INVALID_ROLE', 400, 'invalid role');
        if (target!.disabled) throw new ServerStoreError('ACCOUNT_DISABLED', 409, 'enable the account before changing its role');
        before = { role: target!.role }; after = { role: mutation.role };
        if (mutation.role === 'admin') {
          await driver.run('INSERT INTO server_administrators (username, granted_at, read_only) VALUES (?, ?, 0) ON CONFLICT(username) DO UPDATE SET read_only = 0', [target!.username, at]);
        } else if (mutation.role === 'viewer') {
          await driver.run('INSERT INTO server_administrators (username, granted_at, read_only) VALUES (?, ?, 1) ON CONFLICT(username) DO UPDATE SET read_only = 1', [target!.username, at]);
        }
        else await driver.run('DELETE FROM server_administrators WHERE username = ?', [target!.username]);
        await driver.run('UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE username = ?', [at, at, target!.username]);
      } else if (mutation.action === 'state') {
        before = { disabled: bool(target!.disabled) }; after = { disabled: mutation.disabled };
        await driver.run('UPDATE sync_users SET disabled = ?, updated_at = ? WHERE username = ?', [mutation.disabled ? 1 : 0, at, target!.username]);
        if (mutation.disabled) await driver.run('UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE username = ?', [at, at, target!.username]);
      } else if (mutation.action === 'commit-quota') {
        if (mutation.bytes !== null && (!Number.isSafeInteger(mutation.bytes) || mutation.bytes < 1024 ** 2 || mutation.bytes > 1024 ** 4)) throw new ServerStoreError('INVALID_QUOTA', 400, 'invalid quota');
        before = await driver.get('SELECT commit_quota_bytes FROM sync_user_quotas WHERE username = ?', [target!.username]) ?? null;
        after = { bytes: mutation.bytes };
        if (mutation.bytes === null) await driver.run('DELETE FROM sync_user_quotas WHERE username = ?', [target!.username]);
        else await driver.run('INSERT OR REPLACE INTO sync_user_quotas (username, commit_quota_bytes, updated_at) VALUES (?, ?, ?)', [target!.username, mutation.bytes, at]);
      } else if (mutation.action === 'blob-quota') {
        if (mutation.bytes !== null && (!Number.isSafeInteger(mutation.bytes) || mutation.bytes < 1024 ** 2 || mutation.bytes > 1024 ** 4)) throw new ServerStoreError('INVALID_QUOTA', 400, 'invalid quota');
        // Blob metadata shares server.sqlite; mutate through this transaction, not the second connection.
        before = await driver.get('SELECT quota_bytes FROM blob_user_quotas WHERE username = ?', [target!.username]) ?? null;
        after = { bytes: mutation.bytes };
        if (mutation.bytes === null) {
          await driver.run('DELETE FROM blob_user_quotas WHERE username = ?', [target!.username]);
          await driver.run(`DELETE FROM ledger_replica_blob_quotas WHERE replica_id IN
            (SELECT replica_id FROM sync_replicas WHERE username = ?)`, [target!.username]);
        } else {
          await driver.run('INSERT OR REPLACE INTO blob_user_quotas (username, quota_bytes, updated_at) VALUES (?, ?, ?)', [target!.username, mutation.bytes, at]);
          await driver.run(`INSERT INTO ledger_replica_blob_quotas (replica_id, quota_bytes, updated_at)
            SELECT replica_id, ?, ? FROM sync_replicas WHERE username = ?
            ON CONFLICT(replica_id) DO UPDATE SET quota_bytes = excluded.quota_bytes,
              updated_at = excluded.updated_at`, [mutation.bytes, at, target!.username]);
        }
      } else if (mutation.action === 'revoke-session') {
        before = { sessionId: mutation.sessionId, revokedAt: targetSession!['revoked_at'] }; after = { sessionId: mutation.sessionId, revokedAt: at };
        await driver.run('UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE session_id = ?', [at, at, mutation.sessionId]);
      } else if (mutation.action === 'registration') {
        if (!['open', 'invite', 'closed'].includes(mutation.mode)) throw new ServerStoreError('INVALID_MODE', 400, 'invalid registration mode');
        if (await driver.get(`SELECT 1 FROM joined_group_registration_policy p WHERE EXISTS (
          SELECT 1 FROM node_replication_links l JOIN federated_account_bindings f
            ON f.local_username = l.username AND f.ledger_id = l.ledger_id
          WHERE l.peer_node_id = p.source_node_id AND l.enabled = 1) LIMIT 1`)) {
          throw new ServerStoreError('GROUP_POLICY_OWNED', 409, '本站注册策略由同步组主节点统一管理');
        }
        before = await driver.get('SELECT value FROM server_meta WHERE key = ?', ['registration_mode']) ?? null;
        after = { mode: mutation.mode };
        await driver.run('INSERT OR REPLACE INTO server_meta (key, value, updated_at) VALUES (?, ?, ?)', ['registration_mode', mutation.mode, at]);
        await driver.run(`UPDATE server_meta SET value = CAST(value AS INTEGER) + 1, updated_at = ?
          WHERE key = 'registration_policy_revision'`, [at]);
      } else if (mutation.action === 'invite-create') {
        if (!/^[A-Za-z0-9_-]{8,128}$/.test(mutation.code) || !Number.isFinite(Date.parse(mutation.expiresAt)) || mutation.expiresAt <= at) throw new ServerStoreError('INVALID_INVITE', 400, 'invalid invite or expiry');
        if (await driver.get('SELECT code FROM registration_invites WHERE code = ?', [mutation.code])) throw new ServerStoreError('INVITE_EXISTS', 409, 'invite exists');
        await driver.run('INSERT INTO registration_invites (code, created_at, disabled) VALUES (?, ?, 0)', [mutation.code, at]);
        await driver.run('INSERT INTO registration_invite_policy (code, expires_at) VALUES (?, ?)', [mutation.code, mutation.expiresAt]);
        after = { expiresAt: mutation.expiresAt, inviteFingerprint: createHash('sha256').update(mutation.code).digest('hex') }; // Never put usable invitation secrets in audit logs.
      } else if (mutation.action === 'settings-save') {
        if (!Array.isArray(mutation.keys) || !mutation.keys.length || mutation.keys.some((key) => typeof key !== 'string')) {
          throw new ServerStoreError('INVALID_SETTING', 400, 'invalid settings keys');
        }
        after = { keys: mutation.keys };
      } else if (mutation.action === 'sessions-revoke-all') {
        // The mutation and its audit record stay in one transaction: a rejected call must not
        // leave sessions revoked without a trace.
        before = { accountId: mutation.accountId };
        const result = await driver.run(
          `UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ?
           WHERE revoked_at IS NULL AND username = ?${mutation.keepSessionId ? ' AND session_id <> ?' : ''}`,
          mutation.keepSessionId
            ? [at, at, target!.username, mutation.keepSessionId]
            : [at, at, target!.username],
        );
        revokedSessions = Number(result.changes ?? 0);
        after = { revoked: revokedSessions, keptCurrentSession: Boolean(mutation.keepSessionId) };
      } else if (mutation.action === 'invite-state') {
        const invite = await driver.get<{ disabled: number; used_by: string | null }>('SELECT disabled, used_by FROM registration_invites WHERE code = ?', [mutation.code]);
        if (!invite) throw new ServerStoreError('NOT_FOUND', 404, 'invite not found');
        if (invite.used_by) throw new ServerStoreError('INVITE_USED', 409, 'used invite cannot be changed');
        before = { disabled: bool(invite.disabled) }; after = { disabled: mutation.disabled, inviteFingerprint: createHash('sha256').update(mutation.code).digest('hex') };
        await driver.run('UPDATE registration_invites SET disabled = ? WHERE code = ?', [mutation.disabled ? 1 : 0, mutation.code]);
      } else if (mutation.action === 'alert-acknowledge' || mutation.action === 'alert-silence' || mutation.action === 'alert-unsilence') {
        // The alert change and its audit record share this transaction: a rejected request must
        // not be able to silence an alert without leaving a trace.
        const alert = await driver.get<Record<string, unknown>>('SELECT * FROM admin_alerts WHERE alert_key = ?', [mutation.key]);
        if (!alert) throw new ServerStoreError('NOT_FOUND', 404, 'alert not found');
        before = { acknowledgedAt: alert['acknowledged_at'] ?? null, silencedUntil: alert['silenced_until'] ?? null };
        if (mutation.action === 'alert-acknowledge') {
          await driver.run('UPDATE admin_alerts SET acknowledged_at = COALESCE(acknowledged_at, ?), acknowledged_by = COALESCE(acknowledged_by, ?) WHERE alert_key = ?', [at, actor.account_id, mutation.key]);
          after = { key: mutation.key, acknowledgedAt: at };
        } else if (mutation.action === 'alert-silence') {
          if (!Number.isSafeInteger(mutation.hours) || mutation.hours < 1 || mutation.hours > 720) {
            throw new ServerStoreError('INVALID_SILENCE', 400, 'silence window must be 1-720 hours');
          }
          const until = new Date(Date.now() + mutation.hours * 3_600_000).toISOString();
          await driver.run('UPDATE admin_alerts SET silenced_until = ?, silenced_by = ?, silence_reason = ? WHERE alert_key = ?', [until, actor.account_id, options.reason ?? null, mutation.key]);
          after = { key: mutation.key, silencedUntil: until, hours: mutation.hours };
        } else {
          await driver.run('UPDATE admin_alerts SET silenced_until = NULL, silenced_by = NULL, silence_reason = NULL WHERE alert_key = ?', [mutation.key]);
          after = { key: mutation.key, silencedUntil: null };
        }
      } else if (mutation.action === 'ledger-preview-open') {
        // Reading a decrypted ledger changes no state, but it still has to be recorded: the
        // audit row is the only durable trace that the plaintext was viewed.
        after = { previewId: mutation.previewId };
      } else if (mutation.action === 'maintenance-on' || mutation.action === 'maintenance-off') {
        // Stored in the same key/value table the settings use, and written inside this transaction
        // so the flag and its audit record cannot diverge.
        const previous = await driver.get<{ value_json: string }>('SELECT value_json FROM server_maintenance_state WHERE key = ?', [MAINTENANCE_KEY]);
        const previousState = previous ? JSON.parse(previous.value_json) as JsonRecord : {};
        const next = mutation.action === 'maintenance-on'
          ? { enabled: true, message: mutation.message, until: mutation.until, startedAt: at, startedBy: actor.username }
          : { enabled: false, message: '', until: null, startedAt: null, startedBy: null };
        await driver.run('INSERT OR REPLACE INTO server_maintenance_state (key, value_json, updated_at) VALUES (?, ?, ?)', [MAINTENANCE_KEY, JSON.stringify(next), at]);
        before = { enabled: previousState['enabled'] === true, until: previousState['until'] ?? null };
        after = { enabled: next.enabled, until: next.until, message: next.message };
      }
      if (target && (mutation.action === 'role' || mutation.action === 'state')) await driver.run('DELETE FROM account_password_resets WHERE account_id = ?', [target.account_id]);
      // A preview changes nothing about the account, so it must not advance the revision:
      // doing so would make a concurrent administrator's save look stale.
      if (target && mutation.action !== 'ledger-preview-open') await driver.run('UPDATE sync_users SET revision = revision + 1 WHERE username = ?', [target.username]);
      const context = logRequestContext.getStore();
      await driver.run('INSERT INTO server_admin_audit (at, actor_account_id, target_account_id, action, before_json, after_json, reason, request_id, actor_role, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [at, actor.account_id, targetId ?? null, mutation.action, JSON.stringify(before), JSON.stringify(after), options.reason ?? null, context?.requestId ?? options.requestId ?? null, context?.role ?? null, context?.ip ?? null]);
    });
    return { revoked, revokedSessions };
  }

  async listAdminAudit(options: {
    cursor?: string;
    limit?: number;
    search?: string;
    action?: string;
    actorAccountId?: string;
    targetAccountId?: string;
    from?: string;
    until?: string;
    sort?: ResolvedSort;
  } = {}): Promise<{ entries: JsonRecord[]; nextCursor?: string }> {
    await this.ready;
    const sort = options.sort ?? resolveSort(AUDIT_SORT_OPTIONS, null, 'at', null);
    const limit = Math.max(1, Math.min(200, options.limit ?? 50));
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (options.search) { clauses.push("instr(lower(action || ' ' || actor_account_id || ' ' || COALESCE(target_account_id, '')), lower(?)) > 0"); params.push(options.search); }
    if (options.action) { clauses.push('action = ?'); params.push(options.action); }
    if (options.actorAccountId) { clauses.push('actor_account_id = ?'); params.push(options.actorAccountId); }
    if (options.targetAccountId) { clauses.push('target_account_id = ?'); params.push(options.targetAccountId); }
    if (options.from) { clauses.push('at >= ?'); params.push(options.from); }
    if (options.until) { clauses.push('at < ?'); params.push(options.until); }
    // The cursor is compared against the ordering expression, so the two are built together.
    const cursor = readCursor(options.cursor);
    const cursorClause = cursor ? sort.cursor(sort.value(cursor.value), cursor.id) : undefined;
    if (cursorClause) clauses.push(cursorClause.sql);
    let sql = 'SELECT * FROM server_admin_audit';
    if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
    sql += ` ORDER BY ${sort.orderBy} LIMIT ?`;
    const rows = await this.driver.all<Record<string, unknown>>(sql, [...params, ...(cursorClause ? cursorClause.params : []), limit + 1]);
    const lastRow = rows.length > limit ? rows[limit - 1] : undefined;
    return {
      entries: rows.slice(0, limit).map((row) => ({ id: row['id'], at: row['at'], actorAccountId: row['actor_account_id'], targetAccountId: row['target_account_id'], action: row['action'], reason: row['reason'], requestId: row['request_id'], before: JSON.parse(String(row['before_json'])), after: JSON.parse(String(row['after_json'])) })),
      // The cursor carries the sort it belongs to, so it cannot be reused under another ordering.
      ...(lastRow ? { nextCursor: sort.write(cursorValue(lastRow, sort), String(lastRow['id'])) } : {}),
    };
  }

  async assertPasswordReset(username: string, codeHash: string): Promise<void> {
    await this.ready;
    const row = await this.driver.get(`SELECT r.account_id FROM (
      SELECT r.account_id, r.code_hash, r.expires_at FROM account_password_resets r
      UNION ALL SELECT e.account_id, e.code_hash, e.expires_at FROM account_password_email_codes e
    ) r JOIN sync_account_identities i ON i.account_id = r.account_id
    JOIN sync_users u ON u.username = i.username
    WHERE i.username = ? AND r.code_hash = ? AND r.expires_at > ? AND u.disabled = 0`,
    [username, codeHash, nowIso()]);
    if (!row) throw new ServerStoreError('INVALID_PASSWORD_RESET', 403, '重置码无效、已使用或已过期，请联系管理员重新审核');
  }

  /** Returns no address for unknown, unverified, federated, disabled or rate-limited accounts. */
  async issueEmailPasswordReset(username: string, codeHash: string, expiresAt: string): Promise<{
    accountId: string; email: string;
  } | null> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const at = nowIso();
      const account = await driver.get<{ account_id: string; email: string }>(`
        SELECT i.account_id, e.email FROM sync_users u
        JOIN sync_account_identities i ON i.username = u.username
        JOIN account_email_settings e ON e.username = u.username
        LEFT JOIN federated_account_bindings f ON f.local_username = u.username
        WHERE u.username = ? AND u.disabled = 0 AND f.local_username IS NULL
          AND e.email IS NOT NULL AND e.verified_at IS NOT NULL`, [username]);
      if (!account || !/^[a-f0-9]{64}$/.test(codeHash)
        || Date.parse(expiresAt) > Date.now() + 16 * 60_000 || expiresAt <= at) return null;
      const limit = await driver.get<{ window_started_at: string; window_count: number;
        last_requested_at: string }>(
        'SELECT * FROM account_password_email_limits WHERE account_id = ?', [account.account_id]);
      if (limit && Date.parse(limit.last_requested_at) > Date.now() - 10 * 60_000) return null;
      const sameWindow = limit && Date.parse(limit.window_started_at) > Date.now() - 24 * 60 * 60_000;
      const count = sameWindow ? Number(limit.window_count) : 0;
      if (count >= 5) return null;
      await driver.run(`INSERT INTO account_password_email_limits
        (account_id, window_started_at, window_count, last_requested_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(account_id) DO UPDATE SET window_started_at = excluded.window_started_at,
          window_count = excluded.window_count, last_requested_at = excluded.last_requested_at`,
      [account.account_id, sameWindow ? limit.window_started_at : at, count + 1, at]);
      await driver.run('DELETE FROM account_password_email_codes WHERE account_id = ? OR expires_at <= ?',
        [account.account_id, at]);
      await driver.run(`INSERT INTO account_password_email_codes
        (code_hash, account_id, expires_at, issued_at) VALUES (?, ?, ?, ?)`,
      [codeHash, account.account_id, expiresAt, at]);
      await driver.run(`INSERT INTO server_admin_audit
        (at, actor_account_id, target_account_id, action, before_json, after_json)
        VALUES (?, ?, ?, 'password-reset-email-issued', '{}', ?)`,
      [at, account.account_id, account.account_id, JSON.stringify({ expiresAt })]);
      return { accountId: account.account_id, email: account.email };
    });
  }

  async revokeEmailPasswordReset(accountId: string, codeHash: string): Promise<void> {
    await this.ready;
    await this.driver.run('DELETE FROM account_password_email_codes WHERE account_id = ? AND code_hash = ?',
      [accountId, codeHash]);
  }

  /** Local operator recovery or a recently authenticated user's own password change. */
  async issueAccountRecovery(codeHash: string, expiresAt: string, actorSessionId?: string): Promise<string> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const at = nowIso();
      if (!/^[a-f0-9]{64}$/.test(codeHash) || expiresAt <= at || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) > Date.now() + 16 * 60_000) throw new ServerStoreError('INVALID_RESET', 400, 'invalid reset policy');
      const actor = actorSessionId
        ? await driver.get<{ username: string; account_id: string }>(`SELECT u.username, i.account_id FROM sync_sessions s JOIN sync_users u ON u.username = s.username JOIN sync_account_identities i ON i.username = u.username WHERE s.session_id = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND s.created_at > ? AND u.disabled = 0`, [actorSessionId, at, new Date(Date.now() - 5 * 60_000).toISOString()])
        : await driver.get<{ username: string; account_id: string }>('SELECT o.username, i.account_id FROM server_ownership o JOIN sync_account_identities i ON i.username = o.username WHERE o.singleton = 1');
      if (!actor) throw new ServerStoreError('RECENT_LOGIN_REQUIRED', 403, actorSessionId ? '请重新验证当前账号密码' : '服务器尚未创建所有者');
      if (await driver.get('SELECT 1 FROM federated_account_bindings WHERE local_username = ?', [actor.username])) {
        throw new ServerStoreError('FEDERATED_IDENTITY_MANAGED', 409, '统一账号的密码必须在身份节点管理');
      }
      await driver.run('INSERT OR REPLACE INTO account_password_resets (account_id, code_hash, expires_at, issued_at) VALUES (?, ?, ?, ?)', [actor.account_id, codeHash, expiresAt, at]);
      await driver.run('INSERT INTO server_admin_audit (at, actor_account_id, target_account_id, action, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?)', [at, actor.account_id, actor.account_id, actorSessionId ? 'password-change-authorize' : 'owner-recovery-local', '{}', JSON.stringify({ expiresAt, localOperator: !actorSessionId })]);
      return actor.username;
    });
  }

  async completePasswordReset(username: string, codeHash: string, registrationRecord: string,
    opaqueServerSetup?: string): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      const at = nowIso();
      const row = await driver.get<{ account_id: string }>(`SELECT r.account_id FROM (
        SELECT account_id, code_hash, expires_at FROM account_password_resets
        UNION ALL SELECT account_id, code_hash, expires_at FROM account_password_email_codes
      ) r JOIN sync_account_identities i ON i.account_id = r.account_id
      JOIN sync_users u ON u.username = i.username
      WHERE i.username = ? AND r.code_hash = ? AND r.expires_at > ? AND u.disabled = 0`,
      [username, codeHash, at]);
      if (!row) throw new ServerStoreError('INVALID_PASSWORD_RESET', 403, '重置码无效、已使用或已过期，请联系管理员重新审核');
      if (await driver.get('SELECT 1 FROM federated_account_bindings WHERE local_username = ?', [username])) {
        throw new ServerStoreError('FEDERATED_IDENTITY_MANAGED', 409, '统一账号的密码必须在身份节点管理');
      }
      await driver.run('UPDATE sync_users SET opaque_registration_record = ?, revision = revision + 1, updated_at = ? WHERE username = ?',
        [registrationRecord, at, username]);
      if (opaqueServerSetup) await driver.run(`INSERT INTO sync_user_opaque_setups
        (username, server_setup, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(username) DO UPDATE SET server_setup = excluded.server_setup, updated_at = excluded.updated_at`,
      [username, opaqueServerSetup, at]);
      await driver.run('UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE username = ?', [at, at, username]);
      await driver.run('DELETE FROM sync_opaque_login_states WHERE username = ?', [username]);
      await driver.run('DELETE FROM account_password_resets WHERE account_id = ?', [row.account_id]);
      await driver.run('DELETE FROM account_password_email_codes WHERE account_id = ?', [row.account_id]);
      await driver.run('INSERT INTO server_admin_audit (at, actor_account_id, target_account_id, action, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?)', [at, row.account_id, row.account_id, 'password-reset-complete', '{}', '{"sessionsRevoked":true}']);
    });
  }

}
