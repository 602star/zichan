import { Buffer } from 'node:buffer';
import { createHash, createPublicKey, randomBytes } from 'node:crypto';
import type { SqlDriver } from '@zichan/db';
import { canonicalJson } from '@zichan/core';
import { verifyFederatedCredential, type FederatedCredentialBundle } from '../federated-credential.js';
import {
  ServerStoreError,
  FEDERATED_ONLY_RECORD,
  commitCatalogDigest,
  nowIso,
  bool,
  jsonObject,
  userFromRow,
  replicaFromRow,
  type JsonRecord,
  type SyncUser,
  type UserReplica,
  type NodeReplicationGrant,
  type NodeReplicationLink,
  type NodeGroupMemberReport,
  type ReplicaGroupMember,
  type NodeReplicaInventory,
  type AttachmentPromiseCatalog,
  type AttachmentPromiseUpload,
  type ReplicaPhysicalStatus,
} from './types.js';
import { SyncServerAccountStore } from './accounts-sessions.js';

export class SyncServerFederationStore extends SyncServerAccountStore {
  async createNodeReplicationGrant(username: string, peerNodeId: string, peerPublicKey: string,
    expiresAt: string, renewable = false, replicaId?: string,
    syncGroupId?: string): Promise<NodeReplicationGrant> {
    await this.ready;
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(peerNodeId) || peerNodeId === this.serverId) {
      throw new ServerStoreError('INVALID_PEER', 400, '节点身份无效');
    }
    try {
      const key = createPublicKey({ key: Buffer.from(peerPublicKey, 'base64url'), format: 'der', type: 'spki' });
      if (key.asymmetricKeyType !== 'ed25519' || key.export({ format: 'der', type: 'spki' }).toString('base64url') !== peerPublicKey) throw new Error('invalid key');
    } catch { throw new ServerStoreError('INVALID_PEER_KEY', 400, '节点签名公钥无效'); }
    if (typeof renewable !== 'boolean') throw new ServerStoreError('INVALID_GRANT', 400, '复制授权续期设置无效');
    const at = nowIso();
    const end = Date.parse(expiresAt);
    if (!Number.isFinite(end) || end <= Date.now() || end > Date.now() + 30 * 86_400_000) {
      throw new ServerStoreError('INVALID_GRANT_EXPIRY', 400, '复制授权有效期无效');
    }
    return this.driver.transaction(async (driver) => {
      const replica = await this.accountReplicaRow(driver, username, replicaId);
      if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账号尚未绑定账本');
      if (syncGroupId) {
        const member = await driver.get<{ public_key: string }>(`SELECT m.public_key
          FROM server_sync_group g JOIN server_sync_group_members m ON m.group_id = g.group_id
          WHERE g.singleton = 1 AND g.role = 'main' AND g.group_id = ? AND m.node_id = ?`,
        [syncGroupId, peerNodeId]);
        if (member?.public_key !== peerPublicKey) throw new ServerStoreError('GROUP_MEMBER_REQUIRED', 403,
          '节点不属于当前服务器同步组');
      } else await this.assertLedgerAccessOnReplica(driver, username, replica.replica_id, 'manage');
      const owner = await driver.get<{ username: string }>(
        'SELECT username FROM sync_replicas WHERE replica_id = ?', [replica.replica_id]);
      if (!owner) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账本副本不存在');
      if (!syncGroupId && await driver.get('SELECT 1 FROM federated_account_bindings WHERE local_username = ?', [owner.username])) {
        throw new ServerStoreError('ISSUER_REQUIRED', 409, '请在统一账号身份节点签发副本授权');
      }
      const member = await driver.get<{ public_key: string; retired_at: string | null }>(`
        SELECT public_key, retired_at FROM ledger_replica_group_members WHERE replica_id = ? AND node_id = ?`,
      [replica.replica_id, peerNodeId]);
      if (member && member.public_key !== peerPublicKey) {
        throw new ServerStoreError('PEER_CHANGED', 409, '同一节点 ID 的签名公钥已改变，请使用新的节点身份');
      }
      if (member?.retired_at) {
        throw new ServerStoreError('REPLICA_MEMBER_RETIRED', 409,
          '该节点已明确移出副本组，不能用旧身份重新授权；请用新节点身份加入空副本');
      }
      await driver.run(`INSERT OR IGNORE INTO ledger_replica_group_members
        (replica_id, node_id, public_key, joined_at) VALUES (?, ?, ?, ?)`,
      [replica.replica_id, peerNodeId, peerPublicKey, at]);
      const grant: NodeReplicationGrant = {
        grantId: `grant-${randomBytes(16).toString('hex')}`,
        username: owner.username, ledgerId: replica.ledger_id,
        peerNodeId, peerPublicKey, createdAt: at, expiresAt, renewable,
      };
      await driver.run('INSERT INTO node_replication_grants (grant_id, username, ledger_id, peer_node_id, peer_public_key, created_at, expires_at, renewable) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [grant.grantId, owner.username, grant.ledgerId, peerNodeId, peerPublicKey, at, expiresAt, renewable ? 1 : 0]);
      return grant;
    });
  }

  async ensureGroupNodeReplicationGrant(groupId: string, username: string,
    peerNodeId: string, peerPublicKey: string, replicaId: string): Promise<NodeReplicationGrant> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账本副本不存在');
    const existing = (await this.listNodeReplicationGrants(username)).find((grant) =>
      grant.ledgerId === replica.ledgerId && grant.peerNodeId === peerNodeId && grant.peerPublicKey === peerPublicKey
      && grant.renewable && Date.parse(grant.expiresAt) > Date.now() + 86_400_000);
    if (existing) return existing;
    return this.createNodeReplicationGrant(username, peerNodeId, peerPublicKey,
      new Date(Date.now() + 30 * 86_400_000).toISOString(), true, replicaId, groupId);
  }

  async ensureNativeGroupSourceGrant(username: string, replicaId: string,
    peerNodeId: string, peerPublicKey: string): Promise<NodeReplicationGrant> {
    await this.ready;
    if (await this.federatedAccount(username)) throw new ServerStoreError('ISSUER_REQUIRED', 409,
      '只能向主节点登记本站创建的账本');
    const replica = await this.getReplica(username, replicaId);
    if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账本副本不存在');
    const existing = (await this.listNodeReplicationGrants(username)).find((grant) =>
      grant.ledgerId === replica.ledgerId && grant.peerNodeId === peerNodeId
      && grant.peerPublicKey === peerPublicKey && grant.renewable
      && Date.parse(grant.expiresAt) > Date.now() + 86_400_000);
    if (existing) return existing;
    return this.createNodeReplicationGrant(username, peerNodeId, peerPublicKey,
      new Date(Date.now() + 30 * 86_400_000).toISOString(), true, replicaId);
  }

  async groupLedgerCatalog(after: string, limit: number, peerNodeId: string,
    peerPublicKey: string): Promise<{ ledgers: Array<{
      ledgerId: string; issuerNodeId: string; subjectAccountId: string;
      replicaId: string; streamEpoch: string; envelope: JsonRecord; grantId: string;
    }>; next: string; hasMore: boolean }> {
    await this.ready;
    const group = await this.serverSyncGroup();
    if (!group || group.role !== 'main' || !/^[A-Za-z0-9_-]{8,128}$/.test(peerNodeId)
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new ServerStoreError('INVALID_GROUP_CATALOG', 400, '同步组账本目录请求无效');
    }
    const rows = await this.driver.all<{ username: string; ledger_id: string;
      replica_id: string; stream_epoch: string; envelope_json: string }>(`
      SELECT r.username, r.ledger_id, r.replica_id, r.stream_epoch, e.envelope_json
      FROM sync_replicas r JOIN ledger_replica_key_envelopes e ON e.replica_id = r.replica_id
      WHERE r.ledger_id > ? ORDER BY r.ledger_id LIMIT ?`, [after, limit + 1]);
    const selected = rows.slice(0, limit);
    const groupMembers = await this.serverSyncGroupMembers();
    const ledgers = [];
    for (const row of selected) {
      const user = await this.getUser(row.username);
      if (!user) continue;
      const binding = await this.federatedAccount(row.username);
      if (binding && !groupMembers.some((member) =>
        member.nodeId === binding.issuerNodeId)) {
        throw new ServerStoreError('GROUP_LEDGER_ISSUER_PENDING', 409,
          `账本 ${row.ledger_id} 的原始身份节点尚未加入服务器同步组`);
      }
      const grant = await this.ensureGroupNodeReplicationGrant(group.groupId, row.username,
        peerNodeId, peerPublicKey, row.replica_id);
      ledgers.push({ ledgerId: row.ledger_id,
        issuerNodeId: binding?.issuerNodeId ?? this.serverId,
        subjectAccountId: binding?.subjectAccountId ?? user.accountId,
        replicaId: row.replica_id, streamEpoch: row.stream_epoch,
        envelope: jsonObject(row.envelope_json), grantId: grant.grantId });
    }
    return { ledgers, next: selected.at(-1)?.ledger_id ?? after, hasMore: rows.length > limit };
  }

  async groupAccountRows(after: string, limit: number): Promise<Array<{
    user: SyncUser; issuerNodeId: string; subjectAccountId: string; key: string;
  }>> {
    await this.ready;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 101) throw new Error('账号目录页大小无效');
    const rows = await this.driver.all<Record<string, unknown>>(`SELECT u.*, i.account_id,
      COALESCE(f.issuer_node_id, ?) AS issuer_node_id,
      COALESCE(f.subject_account_id, i.account_id) AS subject_account_id,
      COALESCE(f.issuer_node_id, ?) || '/' || COALESCE(f.subject_account_id, i.account_id) AS account_key
      FROM sync_users u JOIN sync_account_identities i ON i.username = u.username
      LEFT JOIN federated_account_bindings f ON f.local_username = u.username
      WHERE account_key > ? ORDER BY account_key LIMIT ?`,
    [this.serverId, this.serverId, after, limit]);
    return rows.map((row) => ({ user: userFromRow(row), issuerNodeId: String(row['issuer_node_id']),
      subjectAccountId: String(row['subject_account_id']), key: String(row['account_key']) }));
  }

  async assertGroupUsernameAvailable(username: string, inviteCode?: string): Promise<void> {
    await this.ready;
    const group = await this.serverSyncGroup();
    if (!group || group.role !== 'main') throw new ServerStoreError('GROUP_MAIN_REQUIRED', 409,
      '仅主节点可以核准同步组注册');
    await this.assertRegistrationAllowed(inviteCode);
    if (await this.getUser(username) || await this.federatedPasswordCredential(username)) {
      throw new ServerStoreError('USER_EXISTS', 409, '同步组内已有同名账号');
    }
  }

  async acceptGroupAccount(bundle: FederatedCredentialBundle, signature: string,
    issuerPublicKey: string, inviteCode?: string, preExistingAt?: string): Promise<string> {
    await this.ready;
    if (!verifyFederatedCredential(bundle, signature, issuerPublicKey)) {
      throw new ServerStoreError('INVALID_ISSUER_SIGNATURE', 403, '账号签发方签名无效');
    }
    return this.driver.transaction(async (driver) => {
      const group = await driver.get<{ group_id: string; role: string }>(
        'SELECT group_id, role FROM server_sync_group WHERE singleton = 1');
      const member = group && await driver.get<{ public_key: string }>(`
        SELECT public_key FROM server_sync_group_members
        WHERE group_id = ? AND node_id = ?`, [group.group_id, bundle.issuerNodeId]);
      if (group?.role !== 'main' || bundle.ledgerId !== group.group_id
        || member?.public_key !== issuerPublicKey || bundle.issuerNodeId === this.serverId) {
        throw new ServerStoreError('INVALID_GROUP_ACCOUNT', 403, '账号签发节点不属于同步组');
      }
      const existing = await driver.get<{ local_username: string }>(`SELECT local_username
        FROM federated_account_bindings WHERE issuer_node_id = ? AND subject_account_id = ?`,
      [bundle.issuerNodeId, bundle.subjectAccountId]);
      const username = existing?.local_username ?? `replica_${createHash('sha256')
        .update(`${bundle.issuerNodeId}\0${bundle.subjectAccountId}`).digest('hex').slice(0, 40)}`;
      const other = await driver.get<{ local_username: string }>(
        'SELECT local_username FROM federated_password_credentials WHERE source_username = ?', [bundle.username]);
      const native = await driver.get<{ username: string }>('SELECT username FROM sync_users WHERE username = ?',
        [bundle.username]);
      if (other && other.local_username !== username || native && native.username !== username) {
        throw new ServerStoreError('GROUP_USERNAME_CONFLICT', 409, '同步组内已有同名账号');
      }
      const at = nowIso();
      if (!existing) {
        if (await driver.get('SELECT 1 FROM sync_users WHERE username = ?', [username])
          || await driver.get('SELECT 1 FROM sync_account_identities WHERE account_id = ?',
            [bundle.subjectAccountId])) throw new ServerStoreError('FEDERATED_IDENTITY_COLLISION', 409,
          '同步组账号身份冲突');
        // This path is signed by the already joined server. It imports accounts
        // that predate group membership without comparing clocks across hosts.
        const legacy = Boolean(preExistingAt && Number.isFinite(Date.parse(preExistingAt)));
        if (!legacy) {
          const policy = await driver.get<{ value: string }>('SELECT value FROM server_meta WHERE key = ?',
            ['registration_mode']);
          const mode = policy?.value === 'closed' || policy?.value === 'invite' ? policy.value : 'open';
          if (mode === 'closed') throw new ServerStoreError('REGISTRATION_CLOSED', 403, '同步组已关闭注册');
          if (mode === 'invite') {
            if (!inviteCode) throw new ServerStoreError('INVITE_REQUIRED', 403, '需要主节点邀请码');
            const invite = await driver.get<{ disabled: number; used_by: string | null }>(
              'SELECT disabled, used_by FROM registration_invites WHERE code = ?', [inviteCode]);
            const expiry = await driver.get<{ expires_at: string }>(
              'SELECT expires_at FROM registration_invite_policy WHERE code = ?', [inviteCode]);
            if (!invite || invite.disabled || invite.used_by || expiry && expiry.expires_at <= at) {
              throw new ServerStoreError('INVALID_INVITE', 403, '邀请码无效或已使用');
            }
          }
        }
        await driver.run(`INSERT INTO sync_users (username, display_name, opaque_registration_record,
          disabled, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)`,
        [username, bundle.displayName, FEDERATED_ONLY_RECORD, at, at]);
        await driver.run('INSERT INTO sync_account_identities (username, account_id) VALUES (?, ?)',
          [username, bundle.subjectAccountId]);
        await driver.run(`INSERT INTO federated_account_bindings
          (local_username, issuer_node_id, subject_account_id, ledger_id, created_at, verified_at)
          VALUES (?, ?, ?, ?, ?, ?)`,
        [username, bundle.issuerNodeId, bundle.subjectAccountId, group.group_id, at, at]);
        if (!legacy && inviteCode) await driver.run(`UPDATE registration_invites
          SET used_by = ?, used_at = ? WHERE code = ? AND used_by IS NULL`, [username, at, inviteCode]);
      }
      const previous = await driver.get<{ source_username: string; registration_record: string;
        server_setup: string; disabled: number; source_revision: number }>(`
        SELECT source_username, registration_record, server_setup, disabled, source_revision
        FROM federated_password_credentials WHERE local_username = ?`, [username]);
      if (previous && (previous.source_username !== bundle.username
        || previous.source_revision > bundle.revision)) throw new ServerStoreError('FEDERATED_CREDENTIAL_ROLLBACK', 409,
        '账号名或凭据版本回退');
      const changed = previous && (previous.registration_record !== bundle.registrationRecord
        || previous.server_setup !== bundle.serverSetup || Boolean(previous.disabled) !== bundle.disabled);
      if (previous && previous.source_revision === bundle.revision && changed) {
        throw new ServerStoreError('FEDERATED_CREDENTIAL_COLLISION', 409, '同版本账号凭据不同');
      }
      await driver.run(`INSERT INTO federated_password_credentials
        (local_username, source_username, issuer_node_id, subject_account_id,
         registration_record, server_setup, disabled, source_revision, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(local_username) DO UPDATE SET registration_record = excluded.registration_record,
          server_setup = excluded.server_setup, disabled = excluded.disabled,
          source_revision = excluded.source_revision, updated_at = excluded.updated_at`,
      [username, bundle.username, bundle.issuerNodeId, bundle.subjectAccountId,
        bundle.registrationRecord, bundle.serverSetup, bundle.disabled ? 1 : 0, bundle.revision, at]);
      await driver.run('UPDATE sync_users SET display_name = ? WHERE username = ?',
        [bundle.displayName, username]);
      if (changed) {
        await driver.run('UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE username = ?',
          [at, at, username]);
        await driver.run('DELETE FROM sync_opaque_login_states WHERE username = ?', [username]);
      }
      const encoded = canonicalJson(bundle);
      const relayed = await driver.get<{ revision: number; bundle_json: string }>(`
        SELECT revision, bundle_json FROM relayed_account_credentials
        WHERE ledger_id = ? AND issuer_node_id = ? AND subject_account_id = ?`,
      [group.group_id, bundle.issuerNodeId, bundle.subjectAccountId]);
      if (relayed && (relayed.revision > bundle.revision
        || relayed.revision === bundle.revision && relayed.bundle_json !== encoded)) {
        throw new ServerStoreError('FEDERATED_CREDENTIAL_COLLISION', 409, '账号签名资料版本冲突');
      }
      if (!relayed || relayed.revision < bundle.revision) {
        await driver.run(`INSERT INTO relayed_account_credentials
          (ledger_id, issuer_node_id, subject_account_id, revision, bundle_json, issuer_signature, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(ledger_id, issuer_node_id, subject_account_id) DO UPDATE SET
            revision = excluded.revision, bundle_json = excluded.bundle_json,
            issuer_signature = excluded.issuer_signature, updated_at = excluded.updated_at`,
        [group.group_id, bundle.issuerNodeId, bundle.subjectAccountId,
          bundle.revision, encoded, signature, at]);
      }
      return username;
    });
  }

  async getNodeReplicationGrant(grantId: string, forRevocation = false): Promise<NodeReplicationGrant | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>(`
      SELECT g.* FROM node_replication_grants g
      JOIN sync_users u ON u.username = g.username AND u.disabled = 0
      JOIN sync_replicas r ON r.username = g.username AND r.ledger_id = g.ledger_id
      ${forRevocation ? '' : `JOIN ledger_replica_group_members m ON m.replica_id = r.replica_id
        AND m.node_id = g.peer_node_id AND m.public_key = g.peer_public_key AND m.retired_at IS NULL`}
      WHERE g.grant_id = ?`, [grantId]);
    return row ? {
      grantId: String(row['grant_id']), username: String(row['username']), ledgerId: String(row['ledger_id']),
      peerNodeId: String(row['peer_node_id']), peerPublicKey: String(row['peer_public_key']),
      createdAt: String(row['created_at']), expiresAt: String(row['expires_at']), renewable: Number(row['renewable']) === 1,
      ...(row['revoked_at'] ? { revokedAt: String(row['revoked_at']) } : {}),
    } : undefined;
  }

  async listNodeReplicationGrants(username: string): Promise<NodeReplicationGrant[]> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>(`
      SELECT g.* FROM node_replication_grants g
      JOIN sync_replicas r ON r.username = g.username AND r.ledger_id = g.ledger_id
      JOIN ledger_replica_group_members m ON m.replica_id = r.replica_id
        AND m.node_id = g.peer_node_id AND m.public_key = g.peer_public_key AND m.retired_at IS NULL
      WHERE g.username = ? AND g.revoked_at IS NULL AND g.expires_at > ?
      ORDER BY g.created_at DESC`, [username, nowIso()]);
    return rows.map((row) => ({
      grantId: String(row['grant_id']), username: String(row['username']), ledgerId: String(row['ledger_id']),
      peerNodeId: String(row['peer_node_id']), peerPublicKey: String(row['peer_public_key']),
      createdAt: String(row['created_at']), expiresAt: String(row['expires_at']), renewable: Number(row['renewable']) === 1,
    }));
  }

  async recordNodeReplicaHealthReport(grantId: string, peerNodeId: string, report: JsonRecord): Promise<string> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const at = nowIso();
      const grant = await driver.get<{ peer_node_id: string; username: string; ledger_id: string }>(`
        SELECT g.peer_node_id, g.username, g.ledger_id FROM node_replication_grants g
        JOIN sync_users u ON u.username = g.username AND u.disabled = 0
        JOIN sync_replicas r ON r.username = g.username AND r.ledger_id = g.ledger_id
        JOIN ledger_replica_group_members m ON m.replica_id = r.replica_id
          AND m.node_id = g.peer_node_id AND m.public_key = g.peer_public_key AND m.retired_at IS NULL
        WHERE g.grant_id = ? AND g.revoked_at IS NULL AND g.expires_at > ?`, [grantId, at]);
      if (!grant || grant.peer_node_id !== peerNodeId) {
        throw new ServerStoreError('NODE_AUTH_REJECTED', 403, '节点授权已失效');
      }
      const source = await driver.get<{ replica_id: string; stream_epoch: string }>(`
        SELECT slot.replica_id, slot.stream_epoch FROM ledger_account_routes route
        JOIN ledger_replica_slots slot ON slot.replica_id = route.replica_id
        WHERE route.username = ? AND slot.ledger_id = ?`, [grant.username, grant.ledger_id]);
      if (!source || report['sourceReplicaId'] !== source.replica_id
        || report['sourceStreamEpoch'] !== source.stream_epoch) {
        throw new ServerStoreError('PEER_REPLICA_CHANGED', 409, '源节点副本或流世代已改变');
      }
      const inventory = report['inventory'] as JsonRecord;
      const previous = await driver.get<{ peer_replica_id: string; peer_stream_epoch: string;
        source_replica_id: string; source_stream_epoch: string }>(`
        SELECT peer_replica_id, peer_stream_epoch, source_replica_id, source_stream_epoch
        FROM node_replica_health_reports WHERE grant_id = ?`, [grantId]);
      if (previous && (previous.peer_replica_id !== inventory['replicaId']
        || previous.peer_stream_epoch !== inventory['streamEpoch']
        || previous.source_replica_id !== source.replica_id
        || previous.source_stream_epoch !== source.stream_epoch)) {
        throw new ServerStoreError('PEER_REPLICA_CHANGED', 409, '对端副本或流世代已改变，须重新授权');
      }
      await driver.run(`INSERT INTO node_replica_health_reports
        (grant_id, peer_node_id, peer_replica_id, peer_stream_epoch, source_replica_id,
         source_stream_epoch, report_json, received_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (grant_id) DO UPDATE SET report_json = excluded.report_json,
          received_at = excluded.received_at`,
      [grantId, peerNodeId, String(inventory['replicaId']), String(inventory['streamEpoch']),
        source.replica_id, source.stream_epoch, JSON.stringify(report), at]);
      return at;
    });
  }

  async listNodeGroupMemberReports(username: string, ledgerId: string): Promise<NodeGroupMemberReport[]> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>(`
      SELECT m.node_id, m.public_key, m.joined_at, g.grant_id,
        h.report_json, h.received_at, h.source_replica_id, h.source_stream_epoch,
        slot.replica_id, slot.stream_epoch,
        EXISTS (SELECT 1 FROM node_replication_grants conflicting
          WHERE conflicting.username = owner.username AND conflicting.ledger_id = slot.ledger_id
            AND conflicting.peer_node_id = m.node_id AND conflicting.peer_public_key <> m.public_key
            AND conflicting.revoked_at IS NULL AND conflicting.expires_at > ?) AS identity_conflict
      FROM ledger_replica_group_members m
      JOIN sync_replicas owner ON owner.replica_id = m.replica_id
      JOIN ledger_replica_slots slot ON slot.replica_id = m.replica_id
      LEFT JOIN node_replication_grants g ON g.grant_id = (
        SELECT candidate.grant_id FROM node_replication_grants candidate
        WHERE candidate.username = owner.username AND candidate.ledger_id = slot.ledger_id
          AND candidate.peer_node_id = m.node_id AND candidate.peer_public_key = m.public_key
          AND candidate.revoked_at IS NULL AND candidate.expires_at > ?
        ORDER BY candidate.created_at DESC, candidate.grant_id DESC LIMIT 1)
      LEFT JOIN node_replica_health_reports h ON h.grant_id = g.grant_id
      WHERE owner.username = ? AND slot.ledger_id = ? AND m.retired_at IS NULL
      ORDER BY m.joined_at, m.node_id`, [nowIso(), nowIso(), username, ledgerId]);
    return rows.map((row) => {
      let report: JsonRecord | undefined;
      if (row['report_json'] && row['source_replica_id'] === row['replica_id']
        && row['source_stream_epoch'] === row['stream_epoch']) {
        try {
          const parsed: unknown = JSON.parse(String(row['report_json']));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) report = parsed as JsonRecord;
        } catch { /* A malformed stored report is treated as missing. */ }
      }
      return {
        peerNodeId: String(row['node_id']), peerPublicKey: String(row['public_key']),
        joinedAt: String(row['joined_at']),
        ...(row['grant_id'] ? { grantId: String(row['grant_id']) } : {}),
        ...(Number(row['identity_conflict']) === 1 ? { identityConflict: true } : {}),
        ...(report ? { report, receivedAt: String(row['received_at']) } : {}),
      };
    });
  }

  async listReplicaGroupMembers(replicaId: string): Promise<ReplicaGroupMember[]> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>(`
      SELECT node_id, public_key, joined_at, retired_at FROM ledger_replica_group_members
      WHERE replica_id = ? ORDER BY joined_at, node_id`, [replicaId]);
    return rows.map((row) => ({ nodeId: String(row['node_id']), publicKey: String(row['public_key']),
      joinedAt: String(row['joined_at']),
      ...(row['retired_at'] ? { retiredAt: String(row['retired_at']) } : {}) }));
  }

  async replicaRetirement(replicaId: string): Promise<{
    sourceNodeId: string; retiredAt: string; observedAt: string;
  } | undefined> {
    await this.ready;
    const row = await this.driver.get<{ value: string }>(
      'SELECT value FROM server_meta WHERE key = ?', [`replica_retired:${replicaId}`]);
    return row ? JSON.parse(row.value) as { sourceNodeId: string; retiredAt: string; observedAt: string } : undefined;
  }

  /** A pinned peer signed the removal. The fence is permanent until the replica is retired locally. */
  async fenceRetiredReplica(link: NodeReplicationLink, sourceNodeId: string,
    retiredAt: string): Promise<void> {
    await this.ready;
    if (sourceNodeId !== link.peerNodeId || !Number.isFinite(Date.parse(retiredAt))) {
      throw new ServerStoreError('INVALID_REPLICA_RETIREMENT', 409, '副本移出证明无效');
    }
    await this.driver.transaction(async (driver) => {
      const current = await driver.get<{ replica_id: string; peer_node_id: string;
        peer_public_key: string; grant_id: string; local_stream_epoch: string }>(`
        SELECT slot.replica_id, link.peer_node_id, link.peer_public_key, link.grant_id,
          link.local_stream_epoch FROM node_replication_links link
        JOIN ledger_account_routes route ON route.username = link.username
        JOIN ledger_replica_slots slot ON slot.replica_id = route.replica_id
        WHERE link.link_id = ? AND link.ledger_id = slot.ledger_id`, [link.linkId]);
      if (!current || current.peer_node_id !== sourceNodeId
        || current.peer_public_key !== link.peerPublicKey || current.grant_id !== link.grantId
        || current.local_stream_epoch !== link.localStreamEpoch) {
        throw new ServerStoreError('PEER_REPLICA_CHANGED', 409, '副本链路身份已改变，拒绝应用移出证明');
      }
      const at = nowIso();
      await driver.run(`INSERT OR IGNORE INTO server_meta (key, value, updated_at)
        VALUES (?, ?, ?)`, [`replica_retired:${current.replica_id}`,
        JSON.stringify({ sourceNodeId, retiredAt, observedAt: at }), at]);
      await driver.run(`UPDATE node_replication_links SET enabled = 0, revocation_pending = 0,
        lifecycle_state = 'REVOKED', lifecycle_checked_at = ?,
        last_error = '本节点已被中继移出副本组；本地写入已封锁', updated_at = ?
        WHERE username IN (SELECT username FROM ledger_account_routes WHERE replica_id = ?)
          AND ledger_id = ?`, [at, at, current.replica_id, link.ledgerId]);
    });
  }

  async recordNodeGroupSnapshot(linkId: string, snapshot: JsonRecord): Promise<string> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const link = await driver.get<{ peer_node_id: string; peer_replica_id: string;
        peer_stream_epoch: string; local_stream_epoch: string; username: string; ledger_id: string }>(`
        SELECT peer_node_id, peer_replica_id, peer_stream_epoch, local_stream_epoch,
          username, ledger_id FROM node_replication_links WHERE link_id = ? AND enabled = 1`, [linkId]);
      if (!link || snapshot['serverId'] !== link.peer_node_id
        || snapshot['replicaId'] !== link.peer_replica_id
        || snapshot['streamEpoch'] !== link.peer_stream_epoch
        || snapshot['ledgerId'] !== link.ledger_id) {
        throw new ServerStoreError('PEER_REPLICA_CHANGED', 409, '副本组目录来源或世代已改变');
      }
      const local = await driver.get<{ stream_epoch: string }>(`
        SELECT slot.stream_epoch FROM ledger_account_routes route
        JOIN ledger_replica_slots slot ON slot.replica_id = route.replica_id
        WHERE route.username = ? AND slot.ledger_id = ?`, [link.username, link.ledger_id]);
      if (!local || local.stream_epoch !== link.local_stream_epoch) {
        throw new ServerStoreError('LOCAL_REPLICA_CHANGED', 409, '本地副本世代已改变');
      }
      const old = await driver.get<{ snapshot_json: string }>(
        'SELECT snapshot_json FROM node_replica_group_snapshots WHERE link_id = ?', [linkId]);
      if (old) {
        const prior = JSON.parse(old.snapshot_json) as { directory: { members: ReplicaGroupMember[] } };
        const next = snapshot['directory'] as { members: ReplicaGroupMember[] };
        const byId = new Map(next.members.map((member) => [member.nodeId, member]));
        for (const member of prior.directory.members) {
          const current = byId.get(member.nodeId);
          if (!current || current.publicKey !== member.publicKey || current.joinedAt !== member.joinedAt
            || member.retiredAt && current.retiredAt !== member.retiredAt) {
            throw new ServerStoreError('GROUP_DIRECTORY_ROLLBACK', 409, '中继副本组目录回退或节点身份已改变');
          }
        }
      }
      const at = nowIso();
      await driver.run(`INSERT INTO node_replica_group_snapshots (link_id, snapshot_json, received_at)
        VALUES (?, ?, ?) ON CONFLICT (link_id) DO UPDATE SET
          snapshot_json = excluded.snapshot_json, received_at = excluded.received_at`,
      [linkId, canonicalJson(snapshot), at]);
      const directory = snapshot['directory'] as { members: ReplicaGroupMember[] };
      for (const member of directory.members) {
        if (member.retiredAt && member.nodeId !== this.serverId) {
          await this.disableFederatedIssuer(driver, link.ledger_id, member.nodeId, at);
        }
      }
      return at;
    });
  }

  async nodeGroupSnapshot(linkId: string): Promise<{ snapshot: JsonRecord; receivedAt: string } | undefined> {
    await this.ready;
    const row = await this.driver.get<{ snapshot_json: string; received_at: string }>(`
      SELECT snapshot_json, received_at FROM node_replica_group_snapshots WHERE link_id = ?`, [linkId]);
    return row ? { snapshot: jsonObject(row.snapshot_json), receivedAt: row.received_at } : undefined;
  }

  async invalidateNodeGroupSnapshot(linkId: string): Promise<void> {
    await this.ready;
    await this.driver.run(`UPDATE node_replica_group_snapshots SET received_at = ? WHERE link_id = ?`,
      ['1970-01-01T00:00:00.000Z', linkId]);
  }

  async retireReplicaGroupMember(username: string, replicaId: string, nodeId: string): Promise<boolean> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const replica = await this.accountReplicaRow(driver, username, replicaId);
      if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账号尚未绑定账本');
      await this.assertLedgerAccessOnReplica(driver, username, replica.replica_id, 'manage');
      const owner = await driver.get<{ username: string }>(
        'SELECT username FROM sync_replicas WHERE replica_id = ?', [replica.replica_id]);
      if (!owner) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账本副本不存在');
      const at = nowIso();
      const result = await driver.run(`UPDATE ledger_replica_group_members SET retired_at = ?
        WHERE replica_id = ? AND node_id = ? AND retired_at IS NULL`, [at, replica.replica_id, nodeId]);
      if (result.changes === 0) return false;
      await driver.run(`UPDATE node_replication_grants SET revoked_at = COALESCE(revoked_at, ?)
        WHERE username = ? AND ledger_id = ? AND peer_node_id = ?`,
      [at, owner.username, replica.ledger_id, nodeId]);
      await this.disableFederatedIssuer(driver, replica.ledger_id, nodeId, at);
      return true;
    });
  }

  protected async disableFederatedIssuer(driver: SqlDriver, ledgerId: string,
    issuerNodeId: string, at: string): Promise<void> {
    await driver.run(`UPDATE sync_users SET disabled = 1, updated_at = ?
      WHERE disabled = 0 AND username IN (
        SELECT local_username FROM federated_account_bindings
        WHERE ledger_id = ? AND issuer_node_id = ?)`, [at, ledgerId, issuerNodeId]);
    await driver.run(`UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ?
      WHERE username IN (SELECT local_username FROM federated_account_bindings
        WHERE ledger_id = ? AND issuer_node_id = ?)`, [at, at, ledgerId, issuerNodeId]);
  }

  async consumeNodeReplicationNonce(grantId: string, nonce: string, peerNodeId: string): Promise<boolean> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const at = nowIso();
      const grant = await driver.get<{ peer_node_id: string; expires_at: string; renewable: number }>(`
        SELECT g.peer_node_id, g.expires_at, g.renewable FROM node_replication_grants g
        JOIN sync_users u ON u.username = g.username AND u.disabled = 0
        JOIN sync_replicas r ON r.username = g.username AND r.ledger_id = g.ledger_id
        JOIN ledger_replica_group_members m ON m.replica_id = r.replica_id
          AND m.node_id = g.peer_node_id AND m.public_key = g.peer_public_key AND m.retired_at IS NULL
        WHERE g.grant_id = ? AND g.revoked_at IS NULL AND g.expires_at > ?`, [grantId, at]);
      if (!grant || grant.peer_node_id !== peerNodeId) return false;
      await driver.run('DELETE FROM node_replication_nonces WHERE expires_at <= ?', [at]);
      const existing = await driver.get('SELECT 1 FROM node_replication_nonces WHERE grant_id = ? AND nonce = ?', [grantId, nonce]);
      if (existing) return false;
      await driver.run('INSERT INTO node_replication_nonces (grant_id, nonce, expires_at) VALUES (?, ?, ?)',
        [grantId, nonce, new Date(Date.now() + 10 * 60_000).toISOString()]);
      // Renewable grants are sliding inactivity leases. A valid signed request
      // extends only its own grant, and only after the replay nonce is consumed.
      if (grant.renewable === 1 && Date.parse(grant.expires_at) < Date.now() + 7 * 86_400_000) {
        await driver.run(`UPDATE node_replication_grants SET expires_at = ?
          WHERE grant_id = ? AND peer_node_id = ? AND renewable = 1 AND revoked_at IS NULL AND expires_at > ?`,
        [new Date(Date.now() + 30 * 86_400_000).toISOString(), grantId, peerNodeId, at]);
      }
      return true;
    });
  }

  /** Revocation acknowledgements remain retryable after the grant is already revoked. */
  async consumeNodeRevocationNonce(grantId: string, nonce: string, peerNodeId: string): Promise<boolean> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const grant = await driver.get<{ peer_node_id: string }>(`SELECT peer_node_id
        FROM node_replication_grants WHERE grant_id = ?`, [grantId]);
      if (!grant || grant.peer_node_id !== peerNodeId) return false;
      const at = nowIso();
      await driver.run('DELETE FROM node_replication_nonces WHERE expires_at <= ?', [at]);
      const existing = await driver.get('SELECT 1 FROM node_replication_nonces WHERE grant_id = ? AND nonce = ?',
        [grantId, nonce]);
      if (existing) return false;
      await driver.run('INSERT INTO node_replication_nonces (grant_id, nonce, expires_at) VALUES (?, ?, ?)',
        [grantId, nonce, new Date(Date.now() + 10 * 60_000).toISOString()]);
      return true;
    });
  }

  async revokeNodeReplicationGrant(username: string, grantId: string): Promise<boolean> {
    await this.ready;
    const result = await this.driver.run('UPDATE node_replication_grants SET revoked_at = ? WHERE grant_id = ? AND username = ? AND revoked_at IS NULL',
      [nowIso(), grantId, username]);
    return result.changes > 0;
  }

  protected nodeLinkFromRow(row: Record<string, unknown>): NodeReplicationLink {
    const enabled = bool(row['enabled']);
    const checkedAt = row['lifecycle_checked_at'] ? String(row['lifecycle_checked_at']) : undefined;
    const recorded = String(row['lifecycle_state'] ?? 'JOINING');
    const now = Date.now();
    const recent = (value: unknown) => value && Number.isFinite(Date.parse(String(value)))
      && now - Date.parse(String(value)) <= 60_000 && Date.parse(String(value)) <= now + 30_000;
    const behind = Number(row['pull_seq']) < Number(row['peer_head_seq'])
      || Number(row['push_seq']) < Number(row['local_head_seq'])
      || Boolean(row['pull_blob_cursor'] || row['push_blob_cursor']
        || row['pull_state_cursor'] || row['push_state_cursor']);
    const readyEvidence = recent(checkedAt) && recent(row['last_success_at'])
      && recent(row['inventory_matched_at']) && !behind
      && !row['last_error'] && !row['inventory_issue'] && !row['physical_issue']
      && row['inventory_blob_hash'] && row['physical_blob_hash'] === row['inventory_blob_hash']
      && row['physical_verified_at'];
    const lifecycleState = !enabled
      ? bool(row['revocation_pending']) ? 'REVOKING'
        : row['remote_revoked_at'] || recorded === 'REVOKED' ? 'REVOKED' : 'STOPPED'
      : recorded === 'READY' && !readyEvidence ? behind ? 'CATCHING_UP' : 'VERIFYING' : recorded;
    return {
      linkId: String(row['link_id']), username: String(row['username']), ledgerId: String(row['ledger_id']),
      localStreamEpoch: String(row['local_stream_epoch']), peerUrl: String(row['peer_url']),
      peerNodeId: String(row['peer_node_id']), peerPublicKey: String(row['peer_public_key']),
      peerReplicaId: String(row['peer_replica_id']), peerStreamEpoch: String(row['peer_stream_epoch']),
      grantId: String(row['grant_id']), pullSeq: Number(row['pull_seq']), pushSeq: Number(row['push_seq']),
      pullBlobCursor: String(row['pull_blob_cursor'] ?? ''), pushBlobCursor: String(row['push_blob_cursor'] ?? ''),
      pullStateCursor: String(row['pull_state_cursor'] ?? ''), pushStateCursor: String(row['push_state_cursor'] ?? ''),
      peerHeadSeq: Number(row['peer_head_seq'] ?? 0), localHeadSeq: Number(row['local_head_seq'] ?? 0),
      peerBlobObjects: Number(row['peer_blob_objects'] ?? 0), localBlobObjects: Number(row['local_blob_objects'] ?? 0),
      peerBlobBytes: Number(row['peer_blob_bytes'] ?? 0), localBlobBytes: Number(row['local_blob_bytes'] ?? 0),
      pullBlobScannedBytes: Number(row['pull_blob_scanned_bytes'] ?? 0),
      pushBlobScannedBytes: Number(row['push_blob_scanned_bytes'] ?? 0),
      pullBlobTransferredBytes: Number(row['pull_blob_transferred_bytes'] ?? 0),
      pushBlobTransferredBytes: Number(row['push_blob_transferred_bytes'] ?? 0),
      peerLegacyObjects: Number(row['peer_legacy_objects'] ?? 0), localLegacyObjects: Number(row['local_legacy_objects'] ?? 0),
      peerTombstones: Number(row['peer_tombstones'] ?? 0), localTombstones: Number(row['local_tombstones'] ?? 0),
      ...(row['pull_blob_sweep_at'] ? { pullBlobSweepAt: String(row['pull_blob_sweep_at']) } : {}),
      ...(row['push_blob_sweep_at'] ? { pushBlobSweepAt: String(row['push_blob_sweep_at']) } : {}),
      ...(row['pull_state_sweep_at'] ? { pullStateSweepAt: String(row['pull_state_sweep_at']) } : {}),
      ...(row['push_state_sweep_at'] ? { pushStateSweepAt: String(row['push_state_sweep_at']) } : {}),
      ...(row['inventory_matched_at'] ? { inventoryMatchedAt: String(row['inventory_matched_at']) } : {}),
      ...(row['inventory_issue'] ? { inventoryIssue: String(row['inventory_issue']) } : {}),
      ...(row['inventory_blob_hash'] ? { inventoryBlobHash: String(row['inventory_blob_hash']) } : {}),
      ...(row['physical_blob_hash'] ? { physicalBlobHash: String(row['physical_blob_hash']) } : {}),
      ...(row['physical_verified_at'] ? { physicalVerifiedAt: String(row['physical_verified_at']) } : {}),
      ...(row['physical_scanned_at'] ? { physicalScannedAt: String(row['physical_scanned_at']) } : {}),
      ...(row['physical_issue'] ? { physicalIssue: String(row['physical_issue']) } : {}),
      ...(row['last_success_at'] ? { lastSuccessAt: String(row['last_success_at']) } : {}),
      ...(row['last_error'] ? { lastError: String(row['last_error']) } : {}),
      syncRounds: Number(row['sync_rounds'] ?? 0),
      convergedRounds: Number(row['converged_rounds'] ?? 0),
      partialRounds: Number(row['partial_rounds'] ?? 0),
      failedRounds: Number(row['failed_rounds'] ?? 0),
      lastRoundDurationMs: Number(row['last_round_duration_ms'] ?? 0),
      enabled,
      revocationPending: bool(row['revocation_pending']),
      ...(row['remote_revoked_at'] ? { remoteRevokedAt: String(row['remote_revoked_at']) } : {}),
      ...(row['revocation_error'] ? { revocationError: String(row['revocation_error']) } : {}),
      lifecycleState: lifecycleState as NodeReplicationLink['lifecycleState'],
      ...(checkedAt ? { lifecycleCheckedAt: checkedAt } : {}),
    };
  }

  async createNodeReplicationLink(input: Omit<NodeReplicationLink, 'linkId' | 'pullSeq' | 'pushSeq' | 'pullBlobCursor' | 'pushBlobCursor' | 'pullStateCursor' | 'pushStateCursor' | 'peerHeadSeq' | 'localHeadSeq' | 'peerBlobObjects' | 'localBlobObjects' | 'peerBlobBytes' | 'localBlobBytes' | 'pullBlobScannedBytes' | 'pushBlobScannedBytes' | 'pullBlobTransferredBytes' | 'pushBlobTransferredBytes' | 'peerLegacyObjects' | 'localLegacyObjects' | 'peerTombstones' | 'localTombstones' | 'pullBlobSweepAt' | 'pushBlobSweepAt' | 'pullStateSweepAt' | 'pushStateSweepAt' | 'inventoryMatchedAt' | 'inventoryIssue' | 'inventoryBlobHash' | 'physicalBlobHash' | 'physicalVerifiedAt' | 'physicalScannedAt' | 'physicalIssue' | 'enabled' | 'lastSuccessAt' | 'lastError' | 'syncRounds' | 'convergedRounds' | 'partialRounds' | 'failedRounds' | 'lastRoundDurationMs' | 'revocationPending' | 'remoteRevokedAt' | 'revocationError' | 'lifecycleState' | 'lifecycleCheckedAt'>): Promise<NodeReplicationLink> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const replica = await driver.get<{ ledger_id: string; replica_id: string; stream_epoch: string; head_seq: number }>(
        'SELECT ledger_id, replica_id, stream_epoch, head_seq FROM sync_replicas WHERE username = ?', [input.username]);
      if (!replica || replica.ledger_id !== input.ledgerId || replica.stream_epoch !== input.localStreamEpoch) {
        throw new ServerStoreError('REPLICA_CHANGED', 409, '本地账本副本已改变');
      }
      if (Number(replica.head_seq) !== 0) throw new ServerStoreError('TARGET_NOT_EMPTY', 409, '加入节点的账本副本必须为空，不能自动合并已有提交');
      const hasBlobTables = await driver.get(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'blob_objects'");
      if (hasBlobTables) {
        for (const table of ['blob_objects', 'blob_replica_states', 'blob_uploads']) {
          const occupied = await driver.get(`SELECT 1 FROM ${table}
            WHERE replica_id = ? OR (username = ? AND ledger_id = ?) LIMIT 1`,
          [replica.replica_id, input.username, input.ledgerId]);
          if (occupied) throw new ServerStoreError('TARGET_NOT_EMPTY', 409,
            '加入节点的账本副本仍有附件、删除状态或未完成上传，不能自动合并');
        }
      }
      const existing = await driver.get('SELECT 1 FROM node_replication_links WHERE username = ? AND ledger_id = ? AND peer_node_id = ?', [input.username, input.ledgerId, input.peerNodeId]);
      if (existing) throw new ServerStoreError('LINK_EXISTS', 409, '此账本与节点已有复制链路');
      const at = nowIso();
      const linkId = `link-${randomBytes(16).toString('hex')}`;
      await driver.run(`INSERT INTO node_replication_links
        (link_id, username, ledger_id, local_stream_epoch, peer_url, peer_node_id, peer_public_key, peer_replica_id, peer_stream_epoch, grant_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [linkId, input.username, input.ledgerId, input.localStreamEpoch, input.peerUrl, input.peerNodeId,
        input.peerPublicKey, input.peerReplicaId, input.peerStreamEpoch, input.grantId, at, at]);
      const row = await driver.get<Record<string, unknown>>(
        'SELECT * FROM node_replication_links WHERE link_id = ?', [linkId]);
      return this.nodeLinkFromRow(row!);
    });
  }

  async createNativeGroupSourceLink(username: string, ledgerId: string,
    peer: { peerUrl: string; peerNodeId: string; peerPublicKey: string;
      peerReplicaId: string; peerStreamEpoch: string; grantId: string }): Promise<NodeReplicationLink> {
    await this.ready;
    const group = await this.serverSyncGroup();
    if (group?.role !== 'member' || group.mainNodeId !== peer.peerNodeId
      || group.mainPublicKey !== peer.peerPublicKey || group.mainUrl !== peer.peerUrl
      || await this.federatedAccount(username)) {
      throw new ServerStoreError('GROUP_SOURCE_REQUIRED', 403, '仅本站原生账本可以主动同步到主节点');
    }
    return this.driver.transaction(async (driver) => {
      const replica = await driver.get<{ replica_id: string; stream_epoch: string }>(
        'SELECT replica_id, stream_epoch FROM sync_replicas WHERE username = ? AND ledger_id = ?',
        [username, ledgerId]);
      if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账本副本不存在');
      const existing = await driver.get<Record<string, unknown>>(`SELECT * FROM node_replication_links
        WHERE username = ? AND ledger_id = ? AND peer_node_id = ?`, [username, ledgerId, peer.peerNodeId]);
      if (existing) {
        const link = this.nodeLinkFromRow(existing);
        if (link.peerReplicaId !== peer.peerReplicaId || link.peerStreamEpoch !== peer.peerStreamEpoch
          || link.peerPublicKey !== peer.peerPublicKey) throw new ServerStoreError('PEER_CHANGED', 409,
            '主节点副本身份已改变，不能自动覆盖旧链路');
        if (link.grantId !== peer.grantId) await driver.run(`UPDATE node_replication_links
          SET grant_id = ?, updated_at = ? WHERE link_id = ?`, [peer.grantId, nowIso(), link.linkId]);
        return { ...link, grantId: peer.grantId };
      }
      const at = nowIso();
      const linkId = `link-${randomBytes(16).toString('hex')}`;
      await driver.run(`INSERT INTO node_replication_links
        (link_id, username, ledger_id, local_stream_epoch, peer_url, peer_node_id, peer_public_key,
         peer_replica_id, peer_stream_epoch, grant_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [linkId, username, ledgerId, replica.stream_epoch, peer.peerUrl, peer.peerNodeId,
        peer.peerPublicKey, peer.peerReplicaId, peer.peerStreamEpoch, peer.grantId, at, at]);
      const row = await driver.get<Record<string, unknown>>('SELECT * FROM node_replication_links WHERE link_id = ?', [linkId]);
      return this.nodeLinkFromRow(row!);
    });
  }

  async provisionFederatedReplica(input: {
    issuerNodeId: string; subjectAccountId: string; ledgerId: string; envelope: JsonRecord;
    peerUrl: string; peerNodeId: string; peerPublicKey: string; peerReplicaId: string;
    peerStreamEpoch: string; grantId: string;
  }): Promise<NodeReplicationLink> {
    await this.ready;
    const { issuerNodeId, subjectAccountId, ledgerId, envelope } = input;
    if (issuerNodeId === this.serverId
      || !/^[A-Za-z0-9_-]{8,128}$/.test(issuerNodeId)
      || !/^[A-Za-z0-9_-]{8,160}$/.test(subjectAccountId)
      || !/^[A-Za-z0-9_-]{16,128}$/.test(ledgerId)
      || envelope['ledgerId'] !== ledgerId || typeof envelope['keyringId'] !== 'string'
      || !Number.isSafeInteger(envelope['generation']) || Number(envelope['generation']) < 1) {
      throw new ServerStoreError('INVALID_FEDERATED_REPLICA', 400, '统一账号副本参数无效');
    }
    const username = `replica_${createHash('sha256').update(`${issuerNodeId}\0${subjectAccountId}`).digest('hex').slice(0, 40)}`;
    return this.driver.transaction(async (driver) => {
      const existing = await driver.get<{ local_username: string }>(`
        SELECT local_username FROM federated_account_bindings
        WHERE issuer_node_id = ? AND subject_account_id = ?`, [issuerNodeId, subjectAccountId]);
      if (existing && existing.local_username !== username
        || await driver.get('SELECT 1 FROM sync_replicas WHERE ledger_id = ?', [ledgerId])
        || await driver.get('SELECT 1 FROM sync_replicas WHERE username = ?', [username])
        || !existing && (await driver.get('SELECT 1 FROM sync_users WHERE username = ?', [username])
          || await driver.get('SELECT 1 FROM sync_account_identities WHERE account_id = ?', [subjectAccountId]))) {
        throw new ServerStoreError('FEDERATED_REPLICA_EXISTS', 409, '此账本或统一账号已在本节点存在，请检查现有副本');
      }
      const at = nowIso();
      const replicaId = `rep-${randomBytes(12).toString('hex')}`;
      const streamEpoch = `epoch-${randomBytes(12).toString('hex')}`;
      const linkId = `link-${randomBytes(16).toString('hex')}`;
      if (!existing) {
        await driver.run('INSERT INTO sync_users (username, display_name, opaque_registration_record, disabled, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)',
          [username, '统一账号', FEDERATED_ONLY_RECORD, at, at]);
        await driver.run('INSERT INTO sync_account_identities (username, account_id) VALUES (?, ?)', [username, subjectAccountId]);
      }
      await driver.run('INSERT INTO sync_replicas (username, ledger_id, replica_id, stream_epoch, head_seq, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)',
        [username, ledgerId, replicaId, streamEpoch, at, at]);
      await driver.run(`INSERT INTO ledger_replica_key_envelopes
        (replica_id, ledger_id, keyring_id, generation, envelope_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)`,
      [replicaId, ledgerId, String(envelope['keyringId']), Number(envelope['generation']), JSON.stringify(envelope), at]);
      await driver.run('INSERT INTO sync_key_custody (username, mode, version, sealed_secret, updated_at) VALUES (?, ?, 1, NULL, ?)',
        [username, 'relay', at]);
      if (!existing) await driver.run(`INSERT INTO federated_account_bindings
        (local_username, issuer_node_id, subject_account_id, ledger_id, created_at, verified_at)
        VALUES (?, ?, ?, ?, ?, ?)`, [username, issuerNodeId, subjectAccountId, ledgerId, at, at]);
      const syncGroup = await driver.get<{ group_id: string }>(`SELECT group_id FROM server_sync_group
        WHERE singleton = 1 AND role = 'main'`);
      const sourceMember = syncGroup && await driver.get<{ public_key: string }>(`SELECT public_key
        FROM server_sync_group_members WHERE group_id = ? AND node_id = ?`,
      [syncGroup.group_id, input.peerNodeId]);
      if (sourceMember?.public_key === input.peerPublicKey) {
        await driver.run(`INSERT OR IGNORE INTO ledger_replica_group_members
          (replica_id, node_id, public_key, joined_at) VALUES (?, ?, ?, ?)`,
        [replicaId, input.peerNodeId, input.peerPublicKey, at]);
      }
      await driver.run(`INSERT INTO node_replication_links
        (link_id, username, ledger_id, local_stream_epoch, peer_url, peer_node_id, peer_public_key,
         peer_replica_id, peer_stream_epoch, grant_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [linkId, username, ledgerId, streamEpoch, input.peerUrl, input.peerNodeId, input.peerPublicKey,
        input.peerReplicaId, input.peerStreamEpoch, input.grantId, at, at]);
      const row = await driver.get<Record<string, unknown>>('SELECT * FROM node_replication_links WHERE link_id = ?', [linkId]);
      return this.nodeLinkFromRow(row!);
    });
  }

  /** A group account can log in locally before its own ledger arrives. */
  async provisionFederatedDirectoryAccount(ledgerId: string, issuerNodeId: string,
    subjectAccountId: string): Promise<string> {
    await this.ready;
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(ledgerId)
      || !/^[A-Za-z0-9_-]{8,128}$/.test(issuerNodeId)
      || !/^[A-Za-z0-9_-]{8,160}$/.test(subjectAccountId)
      || issuerNodeId === this.serverId) {
      throw new ServerStoreError('FEDERATED_IDENTITY_CHANGED', 403, '统一账号身份无效');
    }
    return this.driver.transaction(async (driver) => {
      const existing = await driver.get<{ local_username: string }>(`
        SELECT local_username FROM federated_account_bindings
        WHERE issuer_node_id = ? AND subject_account_id = ?`, [issuerNodeId, subjectAccountId]);
      if (existing) return existing.local_username;
      const username = `replica_${createHash('sha256')
        .update(`${issuerNodeId}\0${subjectAccountId}`).digest('hex').slice(0, 40)}`;
      if (await driver.get('SELECT 1 FROM sync_users WHERE username = ?', [username])
        || await driver.get('SELECT 1 FROM sync_account_identities WHERE account_id = ?', [subjectAccountId])) {
        throw new ServerStoreError('FEDERATED_IDENTITY_COLLISION', 409, '统一账号身份与本地账号冲突');
      }
      const at = nowIso();
      await driver.run(`INSERT INTO sync_users (username, display_name, opaque_registration_record,
        disabled, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)`,
      [username, '同步组账号', FEDERATED_ONLY_RECORD, at, at]);
      await driver.run('INSERT INTO sync_account_identities (username, account_id) VALUES (?, ?)',
        [username, subjectAccountId]);
      await driver.run(`INSERT INTO federated_account_bindings
        (local_username, issuer_node_id, subject_account_id, ledger_id, created_at, verified_at)
        VALUES (?, ?, ?, ?, ?, ?)`, [username, issuerNodeId, subjectAccountId, ledgerId, at, at]);
      return username;
    });
  }

  async listNodeReplicationLinks(username?: string, includeDisabled = username !== undefined): Promise<NodeReplicationLink[]> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>(
      username ? 'SELECT * FROM node_replication_links WHERE username = ? ORDER BY created_at'
        : includeDisabled ? 'SELECT * FROM node_replication_links ORDER BY created_at'
          : 'SELECT * FROM node_replication_links WHERE enabled = 1 ORDER BY created_at',
      username ? [username] : [],
    );
    return rows.map((row) => this.nodeLinkFromRow(row));
  }

  async passiveGroupSourceLink(link: NodeReplicationLink): Promise<boolean> {
    await this.ready;
    const group = await this.serverSyncGroup();
    if (group?.role !== 'main') return false;
    const binding = await this.federatedAccount(link.username);
    if (binding?.issuerNodeId !== link.peerNodeId) return false;
    return (await this.serverSyncGroupMembers()).some((member) =>
      member.nodeId === link.peerNodeId && member.publicKey === link.peerPublicKey);
  }

  async pendingNodeRevocations(): Promise<NodeReplicationLink[]> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>(`SELECT * FROM node_replication_links
      WHERE enabled = 0 AND revocation_pending = 1 ORDER BY updated_at LIMIT 100`);
    return rows.map((row) => this.nodeLinkFromRow(row));
  }

  async listReplicaSlots(): Promise<{ username: string; ledgerId: string }[]> {
    await this.ready;
    const rows = await this.driver.all<{ username: string; ledger_id: string }>(
      'SELECT username, ledger_id FROM sync_replicas ORDER BY username, ledger_id');
    return rows.map((row) => ({ username: row.username, ledgerId: row.ledger_id }));
  }

  async replicaPhysicalStatus(username: string, ledgerId: string): Promise<ReplicaPhysicalStatus> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>(
      'SELECT * FROM replica_physical_status WHERE username = ? AND ledger_id = ?', [username, ledgerId]);
    return row ? {
      ...(row['blob_hash'] ? { blobHash: String(row['blob_hash']) } : {}),
      ...(row['verified_at'] ? { verifiedAt: String(row['verified_at']) } : {}),
      ...(row['scanned_at'] ? { scannedAt: String(row['scanned_at']) } : {}),
      ...(row['issue'] ? { issue: String(row['issue']) } : {}),
    } : {};
  }

  async recordReplicaPhysicalStatus(username: string, ledgerId: string, blobHash: string, issue?: string,
    expected?: Pick<UserReplica, 'replicaId' | 'streamEpoch'>): Promise<void> {
    await this.ready;
    if (!/^[a-f0-9]{64}$/.test(blobHash)) throw new ServerStoreError('INVALID_INVENTORY_HASH', 400, '副本目录哈希无效');
    const at = nowIso();
    await this.driver.transaction(async (driver) => {
      if (expected) {
        const current = await driver.get<{ replica_id: string; stream_epoch: string }>(`
          SELECT slot.replica_id, slot.stream_epoch FROM ledger_account_routes route
          JOIN ledger_replica_slots slot ON slot.replica_id = route.replica_id
          WHERE route.username = ? AND slot.ledger_id = ?`, [username, ledgerId]);
        if (!current || current.replica_id !== expected.replicaId
          || current.stream_epoch !== expected.streamEpoch) {
          throw new ServerStoreError('REPLICA_CHANGED', 409, '物理校验期间账本副本已改变');
        }
      }
      await driver.run(`INSERT INTO replica_physical_status
        (username, ledger_id, blob_hash, verified_at, scanned_at, issue) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (username, ledger_id) DO UPDATE SET blob_hash = excluded.blob_hash,
          verified_at = excluded.verified_at, scanned_at = excluded.scanned_at, issue = excluded.issue`,
      [username, ledgerId, blobHash, issue ? null : at, at, issue ?? null]);
      await driver.run(`UPDATE node_replication_links SET physical_blob_hash = ?, physical_verified_at = ?,
        physical_scanned_at = ?, physical_issue = ?, lifecycle_state = 'VERIFYING',
        lifecycle_checked_at = ?, updated_at = ?
        WHERE username = ? AND ledger_id = ? AND enabled = 1`,
      [blobHash, issue ? null : at, at, issue ?? null, at, at, username, ledgerId]);
    });
  }

  async invalidateReplicaPhysicalStatus(username: string, ledgerId: string): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      await driver.run(`UPDATE replica_physical_status SET blob_hash = NULL, verified_at = NULL,
        scanned_at = NULL, issue = NULL WHERE username = ? AND ledger_id = ?`, [username, ledgerId]);
      await driver.run(`UPDATE node_replication_links SET physical_blob_hash = NULL,
        physical_verified_at = NULL, physical_scanned_at = NULL, physical_issue = NULL,
        lifecycle_state = 'VERIFYING', lifecycle_checked_at = ?, updated_at = ?
        WHERE username = ? AND ledger_id = ? AND enabled = 1`,
      [nowIso(), nowIso(), username, ledgerId]);
    });
  }

  async recordReplicaPhysicalFailure(username: string, ledgerId: string, issue: string): Promise<void> {
    await this.ready;
    const at = nowIso();
    const detail = issue.slice(0, 400);
    await this.driver.transaction(async (driver) => {
      await driver.run(`INSERT INTO replica_physical_status
        (username, ledger_id, blob_hash, verified_at, scanned_at, issue) VALUES (?, ?, NULL, NULL, ?, ?)
        ON CONFLICT (username, ledger_id) DO UPDATE SET blob_hash = NULL,
          verified_at = NULL, scanned_at = excluded.scanned_at, issue = excluded.issue`,
      [username, ledgerId, at, detail]);
      await driver.run(`UPDATE node_replication_links SET physical_blob_hash = NULL,
        physical_verified_at = NULL, physical_scanned_at = ?, physical_issue = ?,
        lifecycle_state = 'VERIFYING', lifecycle_checked_at = ?, updated_at = ?
        WHERE username = ? AND ledger_id = ? AND enabled = 1`,
      [at, detail, at, at, username, ledgerId]);
    });
  }

  /** A consistent SQLite snapshot of the logical replica catalog, independent of local sequence order. */
  async replicaInventory(username: string, ledgerId: string, replicaId?: string): Promise<NodeReplicaInventory> {
    await this.ready;
    const scopedReplicaId = replicaId ?? (await this.getReplicaForLedger(username, ledgerId))?.replicaId;
    if (!scopedReplicaId) throw new ServerStoreError('REPLICA_INCOMPLETE', 409, '账本副本或密钥包缺失');
    return this.driver.transaction(async (driver) => {
      const replica = await driver.get<{ replica_id: string; stream_epoch: string; head_seq: number;
        account_id: string }>(`
        SELECT slot.replica_id, slot.stream_epoch, slot.head_seq, i.account_id
        FROM ledger_account_routes route
        JOIN ledger_replica_slots slot ON slot.replica_id = route.replica_id
        JOIN sync_account_identities i ON i.username = route.username
        WHERE route.username = ? AND slot.ledger_id = ? AND slot.replica_id = ?`,
      [username, ledgerId, scopedReplicaId]);
      if (!replica) throw new ServerStoreError('REPLICA_INCOMPLETE', 409, '账本副本或密钥包缺失');
      const key = await driver.get<{ keyring_id: string; generation: number; envelope_json: string }>(
        `SELECT keyring_id, generation, envelope_json FROM ledger_replica_key_envelopes
         WHERE replica_id = ? AND ledger_id = ?`, [replica.replica_id, ledgerId]);
      if (!key) throw new ServerStoreError('REPLICA_INCOMPLETE', 409, '账本副本或密钥包缺失');
      // A federated identity belongs to the account. Group replication stores
      // the group ID in this row, which can differ from the replica ledger ID.
      const binding = await driver.get<{ issuer_node_id: string; subject_account_id: string }>(
        'SELECT issuer_node_id, subject_account_id FROM federated_account_bindings WHERE local_username = ?', [username]);
      const issuerNodeId = binding?.issuer_node_id ?? this.serverId;
      const subjectAccountId = binding?.subject_account_id ?? replica.account_id;
      const requirements = await driver.all<{ capability: string }>(
        `SELECT capability FROM ledger_replica_requirements
         WHERE replica_id = ? ORDER BY capability`, [replica.replica_id]);
      const scan = async (sql: string, fields: string[], scopeParams: string[]): Promise<{ count: number; digest: string }> => {
        const hash = createHash('sha256');
        let after = '';
        let count = 0;
        while (true) {
          const rows = await driver.all<Record<string, unknown>>(sql, [...scopeParams, after, 500]);
          for (const row of rows) {
            hash.update(JSON.stringify(fields.map((field) => field.endsWith('_json')
              ? canonicalJson(JSON.parse(String(row[field]))) : row[field])));
            hash.update('\n');
            after = String(row['blob_id'] ?? row['commit_id']);
            count += 1;
          }
          if (rows.length < 500) break;
        }
        return { count, digest: hash.digest('hex') };
      };
      const commits = await commitCatalogDigest(driver, replica.replica_id);
      const storedCommits = await driver.get<{ count: number; first_seq: number | null;
        last_seq: number | null; wrong_ledger: number }>(`SELECT COUNT(*) AS count,
          MIN(seq) AS first_seq, MAX(seq) AS last_seq,
          COALESCE(SUM(CASE WHEN ledger_id <> ? THEN 1 ELSE 0 END), 0) AS wrong_ledger
          FROM ledger_replica_commits WHERE replica_id = ?`, [ledgerId, replica.replica_id]);
      const blobScope = '(ledger_id = ? AND (replica_id = ? OR (replica_id IS NULL AND username = ?)))';
      const blobParams = [ledgerId, replica.replica_id, username];
      const blobs = await scan(`SELECT blob_id, manifest_json FROM blob_objects
        WHERE ${blobScope} AND state = 'available'
          AND json_extract(manifest_json, '$.v') = 2 AND blob_id > ? ORDER BY blob_id LIMIT ?`,
      ['blob_id', 'manifest_json'], blobParams);
      const states = await scan(`SELECT blob_id, state, counter, writer_node_id FROM blob_replica_states
        WHERE ${blobScope} AND blob_id > ? ORDER BY blob_id LIMIT ?`,
      ['blob_id', 'state', 'counter', 'writer_node_id'], blobParams);
      const [trash, legacy] = await Promise.all([
        driver.get<{ count: number }>(`SELECT COUNT(*) AS count FROM blob_replica_states
          WHERE ${blobScope} AND state = 'trash'`, blobParams),
        driver.get<{ count: number }>(`SELECT COUNT(*) AS count FROM blob_objects
          WHERE ${blobScope} AND state = 'available' AND json_extract(manifest_json, '$.v') = 1
            AND NOT EXISTS (SELECT 1 FROM ledger_backup_archives archive
              WHERE archive.username = blob_objects.username
                AND archive.ledger_id = blob_objects.ledger_id
                AND (blob_objects.replica_id IS NULL OR archive.replica_id = blob_objects.replica_id)
                AND archive.blob_id = blob_objects.blob_id)`, blobParams),
      ]);
      const promise = await driver.get<{ commit_count: number; commit_hash: string;
        blob_count: number; blob_hash: string }>(
        'SELECT commit_count, commit_hash, blob_count, blob_hash FROM ledger_attachment_promises WHERE replica_id = ?',
        [replica.replica_id]);
      const missingPromise = promise ? await driver.get<{ count: number }>(`
        SELECT COUNT(*) AS count FROM ledger_attachment_promise_items required
        WHERE required.replica_id = ? AND NOT EXISTS (
          SELECT 1 FROM blob_objects object WHERE object.ledger_id = ?
            AND object.blob_id = required.blob_id AND object.state = 'available'
            AND json_extract(object.manifest_json, '$.v') = 2
            AND (object.replica_id = ? OR (object.replica_id IS NULL AND object.username = ?))
        )`, [replica.replica_id, ledgerId, replica.replica_id, username]) : undefined;
      return {
        serverId: this.serverId, replicaId: replica.replica_id, streamEpoch: replica.stream_epoch, ledgerId,
        issuerNodeId, subjectAccountId,
        keyringId: key.keyring_id, keyGeneration: Number(key.generation),
        keyEnvelopeHash: createHash('sha256').update(canonicalJson(JSON.parse(key.envelope_json))).digest('hex'),
        requirementsHash: createHash('sha256').update(canonicalJson(requirements.map((row) => row.capability))).digest('hex'),
        commitCount: commits.count, commitHash: commits.digest,
        commitStreamComplete: Number(storedCommits?.count) === Number(replica.head_seq)
          && Number(storedCommits?.wrong_ledger) === 0
          && (Number(replica.head_seq) === 0 || Number(storedCommits?.first_seq) === 1
            && Number(storedCommits?.last_seq) === Number(replica.head_seq)) ? 1 : 0,
        attachmentPromisePresent: promise ? 1 : 0,
        attachmentPromiseCurrent: promise?.commit_count === commits.count
          && promise.commit_hash === commits.digest ? 1 : 0,
        promisedBlobCount: promise?.blob_count ?? 0,
        promisedBlobHash: promise?.blob_hash ?? createHash('sha256').digest('hex'),
        missingPromisedBlobCount: Number(missingPromise?.count ?? 0),
        blobCount: blobs.count, blobHash: blobs.digest,
        tombstoneCount: Number(trash?.count ?? 0), stateHash: states.digest,
        legacyBlobCount: Number(legacy?.count ?? 0),
      };
    });
  }

  /** Start a paged attachment reference claim at the server's current logical commit frontier. */
  async beginAttachmentPromise(username: string, expectedCount: number,
    replicaId?: string): Promise<AttachmentPromiseUpload> {
    await this.ready;
    if (!Number.isSafeInteger(expectedCount) || expectedCount < 0 || expectedCount > 10_000_000) {
      throw new ServerStoreError('INVALID_ATTACHMENT_PROMISE', 400, '附件承诺数量无效');
    }
    const replica = await this.getReplica(username, replicaId);
    if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账本副本不存在');
    return this.driver.transaction(async (driver) => {
      await this.assertLedgerAccessOnReplica(driver, username, replica.replicaId, 'write');
      const commits = await commitCatalogDigest(driver, replica.replicaId);
      const upload: AttachmentPromiseUpload = {
        uploadId: randomBytes(16).toString('hex'), commitCount: commits.count,
        commitHash: commits.digest, expectedCount, receivedCount: 0, lastBlobId: '',
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      };
      await driver.run('DELETE FROM ledger_attachment_promise_uploads WHERE expires_at <= ?', [nowIso()]);
      await driver.run(`INSERT INTO ledger_attachment_promise_uploads
        (upload_id, replica_id, username, commit_count, commit_hash, expected_count,
          received_count, last_blob_id, expires_at) VALUES (?, ?, ?, ?, ?, ?, 0, '', ?)`,
      [upload.uploadId, replica.replicaId, username, upload.commitCount, upload.commitHash,
        expectedCount, upload.expiresAt]);
      return upload;
    });
  }

  /** A peer resumes the same bounded upload after reconnecting; the signed source is pinned. */
  async beginReplicatedAttachmentPromise(username: string, sourceNodeId: string,
    catalog: Pick<AttachmentPromiseCatalog, 'commitCount' | 'commitHash' | 'blobCount' | 'blobHash'>,
    replicaId?: string): Promise<AttachmentPromiseUpload | null> {
    await this.ready;
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(sourceNodeId)
      || !Number.isSafeInteger(catalog.commitCount) || catalog.commitCount < 0
      || !Number.isSafeInteger(catalog.blobCount) || catalog.blobCount < 0 || catalog.blobCount > 10_000_000
      || !/^[a-f0-9]{64}$/.test(catalog.commitHash) || !/^[a-f0-9]{64}$/.test(catalog.blobHash)) {
      throw new ServerStoreError('INVALID_ATTACHMENT_PROMISE', 400, '节点附件承诺目录无效');
    }
    const replica = await this.getReplica(username, replicaId);
    if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账本副本不存在');
    return this.driver.transaction(async (driver) => {
      await this.assertLedgerAccessOnReplica(driver, username, replica.replicaId, 'write');
      const commits = await commitCatalogDigest(driver, replica.replicaId);
      if (commits.count !== catalog.commitCount || commits.digest !== catalog.commitHash) {
        throw new ServerStoreError('ATTACHMENT_PROMISE_STALE', 409, '节点提交目录尚未收敛');
      }
      const existing = await driver.get<{ commit_count: number; commit_hash: string;
        blob_count: number; blob_hash: string }>(
        'SELECT * FROM ledger_attachment_promises WHERE replica_id = ?', [replica.replicaId]);
      if (existing?.commit_count === catalog.commitCount && existing.commit_hash === catalog.commitHash) {
        if (existing.blob_count !== catalog.blobCount || existing.blob_hash !== catalog.blobHash) {
          throw new ServerStoreError('ATTACHMENT_PROMISE_CONFLICT', 409, '同一提交前沿已有不同附件承诺目录');
        }
        return null;
      }
      await driver.run('DELETE FROM ledger_attachment_promise_uploads WHERE expires_at <= ?', [nowIso()]);
      const staged = await driver.get<Record<string, unknown>>(`SELECT * FROM ledger_attachment_promise_uploads
        WHERE replica_id = ? AND username = ? AND source_node_id = ? AND commit_count = ?
          AND commit_hash = ? AND expected_count = ? AND expected_blob_hash = ? AND expires_at > ?
        ORDER BY expires_at DESC LIMIT 1`,
      [replica.replicaId, username, sourceNodeId, catalog.commitCount, catalog.commitHash,
        catalog.blobCount, catalog.blobHash, nowIso()]);
      if (staged) return {
        uploadId: String(staged['upload_id']), commitCount: catalog.commitCount,
        commitHash: catalog.commitHash, expectedCount: catalog.blobCount,
        receivedCount: Number(staged['received_count']), lastBlobId: String(staged['last_blob_id']),
        expiresAt: String(staged['expires_at']),
      };
      const upload: AttachmentPromiseUpload = {
        uploadId: randomBytes(16).toString('hex'), commitCount: catalog.commitCount,
        commitHash: catalog.commitHash, expectedCount: catalog.blobCount, receivedCount: 0,
        lastBlobId: '', expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      };
      await driver.run(`INSERT INTO ledger_attachment_promise_uploads
        (upload_id, replica_id, username, source_node_id, commit_count, commit_hash,
          expected_count, expected_blob_hash, received_count, last_blob_id, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '', ?)`,
      [upload.uploadId, replica.replicaId, username, sourceNodeId, catalog.commitCount,
        catalog.commitHash, catalog.blobCount, catalog.blobHash, upload.expiresAt]);
      return upload;
    });
  }

  async attachmentPromiseUpload(username: string, uploadId: string,
    replicaId?: string, sourceNodeId?: string): Promise<AttachmentPromiseUpload | undefined> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (!replica) return;
    await this.assertLedgerAccessOnReplica(this.driver, username, replica.replicaId, 'write');
    const row = await this.driver.get<Record<string, unknown>>(`SELECT * FROM ledger_attachment_promise_uploads
      WHERE upload_id = ? AND replica_id = ? AND username = ? AND source_node_id IS ? AND expires_at > ?`,
    [uploadId, replica.replicaId, username, sourceNodeId ?? null, nowIso()]);
    return row ? {
      uploadId, commitCount: Number(row['commit_count']), commitHash: String(row['commit_hash']),
      expectedCount: Number(row['expected_count']), receivedCount: Number(row['received_count']),
      lastBlobId: String(row['last_blob_id']), expiresAt: String(row['expires_at']),
    } : undefined;
  }

  async appendAttachmentPromisePage(username: string, uploadId: string, blobIds: string[],
    replicaId?: string, sourceNodeId?: string): Promise<AttachmentPromiseUpload> {
    await this.ready;
    if (!Array.isArray(blobIds) || blobIds.length < 1 || blobIds.length > 2000
      || blobIds.some((blobId) => typeof blobId !== 'string' || !/^[a-f0-9]{64}$/.test(blobId))) {
      throw new ServerStoreError('INVALID_ATTACHMENT_PROMISE_PAGE', 400, '附件承诺页面无效');
    }
    const replica = await this.getReplica(username, replicaId);
    if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账本副本不存在');
    return this.driver.transaction(async (driver) => {
      await this.assertLedgerAccessOnReplica(driver, username, replica.replicaId, 'write');
      const row = await driver.get<Record<string, unknown>>(`SELECT * FROM ledger_attachment_promise_uploads
        WHERE upload_id = ? AND replica_id = ? AND username = ? AND source_node_id IS ? AND expires_at > ?`,
      [uploadId, replica.replicaId, username, sourceNodeId ?? null, nowIso()]);
      if (!row) throw new ServerStoreError('ATTACHMENT_PROMISE_UPLOAD_MISSING', 404, '附件承诺上传已过期或不存在');
      let last = String(row['last_blob_id']);
      for (const blobId of blobIds) {
        if (blobId <= last) throw new ServerStoreError('INVALID_ATTACHMENT_PROMISE_PAGE', 409, '附件承诺必须按对象 ID 严格递增');
        last = blobId;
      }
      const receivedCount = Number(row['received_count']) + blobIds.length;
      if (receivedCount > Number(row['expected_count'])) {
        throw new ServerStoreError('INVALID_ATTACHMENT_PROMISE_PAGE', 409, '附件承诺超过声明数量');
      }
      for (const blobId of blobIds) {
        await driver.run('INSERT INTO ledger_attachment_promise_upload_items (upload_id, blob_id) VALUES (?, ?)',
          [uploadId, blobId]);
      }
      await driver.run(`UPDATE ledger_attachment_promise_uploads
        SET received_count = ?, last_blob_id = ? WHERE upload_id = ?`, [receivedCount, last, uploadId]);
      return {
        uploadId, commitCount: Number(row['commit_count']), commitHash: String(row['commit_hash']),
        expectedCount: Number(row['expected_count']), receivedCount, lastBlobId: last,
        expiresAt: String(row['expires_at']),
      };
    });
  }

  /** Publish only a complete, current frontier; a conflicting claim never silently wins. */
  async completeAttachmentPromise(username: string, uploadId: string,
    replicaId?: string, sourceNodeId?: string): Promise<AttachmentPromiseCatalog> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账本副本不存在');
    return this.driver.transaction(async (driver) => {
      await this.assertLedgerAccessOnReplica(driver, username, replica.replicaId, 'write');
      const row = await driver.get<Record<string, unknown>>(`SELECT * FROM ledger_attachment_promise_uploads
        WHERE upload_id = ? AND replica_id = ? AND username = ? AND source_node_id IS ? AND expires_at > ?`,
      [uploadId, replica.replicaId, username, sourceNodeId ?? null, nowIso()]);
      if (!row) throw new ServerStoreError('ATTACHMENT_PROMISE_UPLOAD_MISSING', 404, '附件承诺上传已过期或不存在');
      const expectedCount = Number(row['expected_count']);
      if (Number(row['received_count']) !== expectedCount) {
        throw new ServerStoreError('ATTACHMENT_PROMISE_INCOMPLETE', 409, '附件承诺页面尚未传完');
      }
      const commits = await commitCatalogDigest(driver, replica.replicaId);
      if (commits.count !== Number(row['commit_count']) || commits.digest !== row['commit_hash']) {
        throw new ServerStoreError('ATTACHMENT_PROMISE_STALE', 409, '上传期间账本提交发生变化，请重新核对附件引用');
      }
      const hash = createHash('sha256');
      let after = '';
      let count = 0;
      while (true) {
        const page = await driver.all<{ blob_id: string }>(`SELECT blob_id FROM ledger_attachment_promise_upload_items
          WHERE upload_id = ? AND blob_id > ? ORDER BY blob_id LIMIT 500`, [uploadId, after]);
        for (const item of page) {
          hash.update(item.blob_id);
          hash.update('\n');
          after = item.blob_id;
          count += 1;
        }
        if (page.length < 500) break;
      }
      if (count !== expectedCount) throw new ServerStoreError('ATTACHMENT_PROMISE_INCOMPLETE', 409, '附件承诺目录数量不一致');
      const blobHash = hash.digest('hex');
      if (row['expected_blob_hash'] != null && row['expected_blob_hash'] !== blobHash) {
        throw new ServerStoreError('ATTACHMENT_PROMISE_HASH_MISMATCH', 409, '节点附件承诺摘要不匹配');
      }
      const existing = await driver.get<{ commit_count: number; commit_hash: string; blob_count: number;
        blob_hash: string; published_at: string }>(
        'SELECT * FROM ledger_attachment_promises WHERE replica_id = ?', [replica.replicaId]);
      if (existing && (existing.commit_count > commits.count
        || existing.commit_count === commits.count && (existing.commit_hash !== commits.digest
          || existing.blob_count !== count || existing.blob_hash !== blobHash))) {
        throw new ServerStoreError('ATTACHMENT_PROMISE_CONFLICT', 409, '同一提交前沿已有不同附件承诺目录');
      }
      if (existing?.commit_count === commits.count) {
        await driver.run('DELETE FROM ledger_attachment_promise_uploads WHERE upload_id = ?', [uploadId]);
        return { commitCount: existing.commit_count, commitHash: existing.commit_hash,
          blobCount: existing.blob_count, blobHash: existing.blob_hash, publishedAt: existing.published_at };
      }
      const publishedAt = nowIso();
      await driver.run('DELETE FROM ledger_attachment_promise_items WHERE replica_id = ?', [replica.replicaId]);
      await driver.run(`INSERT INTO ledger_attachment_promises
        (replica_id, commit_count, commit_hash, blob_count, blob_hash, published_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (replica_id) DO UPDATE SET commit_count = excluded.commit_count,
          commit_hash = excluded.commit_hash, blob_count = excluded.blob_count,
          blob_hash = excluded.blob_hash, published_at = excluded.published_at`,
      [replica.replicaId, commits.count, commits.digest, count, blobHash, publishedAt]);
      await driver.run(`INSERT INTO ledger_attachment_promise_items (replica_id, blob_id)
        SELECT ?, blob_id FROM ledger_attachment_promise_upload_items WHERE upload_id = ?`,
      [replica.replicaId, uploadId]);
      await driver.run('DELETE FROM ledger_attachment_promise_uploads WHERE upload_id = ?', [uploadId]);
      return { commitCount: commits.count, commitHash: commits.digest,
        blobCount: count, blobHash, publishedAt };
    });
  }

  async attachmentPromisePage(username: string, after = '', limit = 2000,
    replicaId?: string): Promise<{ catalog: AttachmentPromiseCatalog | null;
      blobIds: string[]; nextId: string; hasMore: boolean }> {
    await this.ready;
    if (after && !/^[a-f0-9]{64}$/.test(after) || !Number.isSafeInteger(limit) || limit < 1 || limit > 2000) {
      throw new ServerStoreError('INVALID_ATTACHMENT_PROMISE_PAGE', 400, '附件承诺游标或页面大小无效');
    }
    const replica = await this.getReplica(username, replicaId);
    if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, '账本副本不存在');
    return this.driver.transaction(async (driver) => {
      await this.assertLedgerAccessOnReplica(driver, username, replica.replicaId, 'read');
      const row = await driver.get<{ commit_count: number; commit_hash: string; blob_count: number;
        blob_hash: string; published_at: string }>(
        'SELECT * FROM ledger_attachment_promises WHERE replica_id = ?', [replica.replicaId]);
      if (!row) return { catalog: null, blobIds: [], nextId: after, hasMore: false };
      const ids = await driver.all<{ blob_id: string }>(`SELECT blob_id FROM ledger_attachment_promise_items
        WHERE replica_id = ? AND blob_id > ? ORDER BY blob_id LIMIT ?`, [replica.replicaId, after, limit + 1]);
      const blobIds = ids.slice(0, limit).map((item) => item.blob_id);
      return {
        catalog: { commitCount: row.commit_count, commitHash: row.commit_hash,
          blobCount: row.blob_count, blobHash: row.blob_hash, publishedAt: row.published_at },
        blobIds, nextId: blobIds.at(-1) ?? after, hasMore: ids.length > limit,
      };
    });
  }

  /** Commits are append-only, so the validated claim stays current until head_seq advances. */
  async attachmentPromiseIsCurrent(username: string, replicaId?: string): Promise<boolean> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (!replica) return false;
    const row = await this.driver.get<{ commit_count: number }>(
      'SELECT commit_count FROM ledger_attachment_promises WHERE replica_id = ?', [replica.replicaId]);
    return row?.commit_count === replica.headSeq;
  }

  async updateNodeReplicationLink(linkId: string, update: { pullSeq?: number; pushSeq?: number; pullBlobCursor?: string; pushBlobCursor?: string;
    pullStateCursor?: string; pushStateCursor?: string; pullStateSwept?: boolean; pushStateSwept?: boolean;
    peerHeadSeq?: number; localHeadSeq?: number; peerBlobObjects?: number; localBlobObjects?: number;
    peerBlobBytes?: number; localBlobBytes?: number; pullBlobScannedBytes?: number; pushBlobScannedBytes?: number;
    pullBlobTransferredBytes?: number; pushBlobTransferredBytes?: number;
    peerLegacyObjects?: number; localLegacyObjects?: number; peerTombstones?: number; localTombstones?: number;
    pullBlobSwept?: boolean; pushBlobSwept?: boolean;
    inventoryMatched?: boolean; inventoryIssue?: string | null; inventoryBlobHash?: string;
    error?: string | null }): Promise<void> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>('SELECT * FROM node_replication_links WHERE link_id = ? AND enabled = 1', [linkId]);
    if (!row) return;
    const link = this.nodeLinkFromRow(row);
    const pullSeq = update.pullSeq ?? link.pullSeq;
    const pushSeq = update.pushSeq ?? link.pushSeq;
    if (!Number.isSafeInteger(pullSeq) || pullSeq < link.pullSeq || !Number.isSafeInteger(pushSeq) || pushSeq < link.pushSeq) {
      throw new ServerStoreError('INVALID_CURSOR', 400, '复制游标不能倒退');
    }
    const pullBlobCursor = update.pullBlobCursor ?? link.pullBlobCursor;
    const pushBlobCursor = update.pushBlobCursor ?? link.pushBlobCursor;
    const pullStateCursor = update.pullStateCursor ?? link.pullStateCursor;
    const pushStateCursor = update.pushStateCursor ?? link.pushStateCursor;
    if ([pullBlobCursor, pushBlobCursor, pullStateCursor, pushStateCursor].some((cursor) => cursor && !/^[a-f0-9]{64}$/.test(cursor))) {
      throw new ServerStoreError('INVALID_CURSOR', 400, '附件复制游标无效');
    }
    const at = nowIso();
    const lifecycleState = link.lifecycleState === 'JOINING'
      && (update.error === undefined || update.error === null)
      ? 'BOOTSTRAPPING' : link.lifecycleState === 'READY' ? 'VERIFYING' : link.lifecycleState;
    const counters = [update.peerHeadSeq ?? link.peerHeadSeq, update.localHeadSeq ?? link.localHeadSeq,
      update.peerBlobObjects ?? link.peerBlobObjects, update.localBlobObjects ?? link.localBlobObjects,
      update.peerBlobBytes ?? link.peerBlobBytes, update.localBlobBytes ?? link.localBlobBytes,
      update.pullBlobScannedBytes ?? link.pullBlobScannedBytes, update.pushBlobScannedBytes ?? link.pushBlobScannedBytes,
      update.pullBlobTransferredBytes ?? link.pullBlobTransferredBytes,
      update.pushBlobTransferredBytes ?? link.pushBlobTransferredBytes,
      update.peerLegacyObjects ?? link.peerLegacyObjects, update.localLegacyObjects ?? link.localLegacyObjects,
      update.peerTombstones ?? link.peerTombstones, update.localTombstones ?? link.localTombstones];
    if (counters.some((value) => !Number.isSafeInteger(value) || value < 0)) throw new ServerStoreError('INVALID_REPLICATION_STATUS', 400, '复制进度无效');
    await this.driver.run(`UPDATE node_replication_links SET pull_seq = ?, push_seq = ?, pull_blob_cursor = ?, push_blob_cursor = ?,
      pull_state_cursor = ?, push_state_cursor = ?,
      peer_head_seq = ?, local_head_seq = ?, peer_blob_objects = ?, local_blob_objects = ?,
      peer_blob_bytes = ?, local_blob_bytes = ?, pull_blob_scanned_bytes = ?, push_blob_scanned_bytes = ?,
      pull_blob_transferred_bytes = COALESCE(?, pull_blob_transferred_bytes),
      push_blob_transferred_bytes = COALESCE(?, push_blob_transferred_bytes),
      peer_legacy_objects = ?, local_legacy_objects = ?,
      peer_tombstones = ?, local_tombstones = ?,
      pull_blob_sweep_at = ?, push_blob_sweep_at = ?, pull_state_sweep_at = ?, push_state_sweep_at = ?,
      inventory_matched_at = ?, inventory_issue = ?, inventory_blob_hash = ?,
       last_error = ?, last_success_at = ?, lifecycle_state = ?, lifecycle_checked_at = ?,
       updated_at = ? WHERE link_id = ? AND enabled = 1`,
    [pullSeq, pushSeq, pullBlobCursor, pushBlobCursor, pullStateCursor, pushStateCursor,
      ...counters.slice(0, 8),
      update.pullBlobTransferredBytes ?? null, update.pushBlobTransferredBytes ?? null,
      ...counters.slice(10),
      update.pullBlobSwept ? at : link.pullBlobSweepAt ?? null, update.pushBlobSwept ? at : link.pushBlobSweepAt ?? null,
      update.pullStateSwept ? at : link.pullStateSweepAt ?? null, update.pushStateSwept ? at : link.pushStateSweepAt ?? null,
      update.inventoryMatched ? at : link.inventoryMatchedAt ?? null,
      update.inventoryIssue === undefined ? link.inventoryIssue ?? null : update.inventoryIssue,
      update.inventoryBlobHash ?? link.inventoryBlobHash ?? null,
      update.error === undefined ? link.lastError ?? null : update.error,
       update.error === undefined || update.error === null ? at : link.lastSuccessAt ?? null,
       lifecycleState, at, at, linkId]);
  }

  async recordNodeReplicationRound(linkId: string, outcome: 'converged' | 'partial' | 'failed',
    durationMs: number): Promise<void> {
    await this.ready;
    if (!Number.isSafeInteger(durationMs) || durationMs < 0) {
      throw new ServerStoreError('INVALID_REPLICATION_STATUS', 400, '复制轮次耗时无效');
    }
    const column = outcome === 'converged' ? 'converged_rounds'
      : outcome === 'partial' ? 'partial_rounds' : 'failed_rounds';
    await this.driver.run(`UPDATE node_replication_links SET sync_rounds = sync_rounds + 1,
      ${column} = ${column} + 1, last_round_duration_ms = ?, updated_at = ?
      WHERE link_id = ?`, [durationMs, nowIso(), linkId]);
  }

  /** Count acknowledged ciphertext chunks, including chunks of an unfinished object. */
  async recordNodeBlobTransfer(linkId: string, direction: 'pull' | 'push', bytes: number): Promise<void> {
    await this.ready;
    if (!Number.isSafeInteger(bytes) || bytes <= 0) {
      throw new ServerStoreError('INVALID_REPLICATION_STATUS', 400, '附件传输字节数无效');
    }
    const column = direction === 'pull' ? 'pull_blob_transferred_bytes' : 'push_blob_transferred_bytes';
    const result = await this.driver.run(`UPDATE node_replication_links
      SET ${column} = ${column} + ?, updated_at = ?
      WHERE link_id = ? AND enabled = 1 AND ${column} <= ?`,
    [bytes, nowIso(), linkId, Number.MAX_SAFE_INTEGER - bytes]);
    if (result.changes !== 1) {
      const row = await this.driver.get<{ enabled: number }>(
        'SELECT enabled FROM node_replication_links WHERE link_id = ?', [linkId]);
      if (row?.enabled) throw new ServerStoreError('INVALID_REPLICATION_STATUS', 409, '附件传输计数超出安全范围');
    }
  }

  async recordNodeLinkLifecycle(linkId: string,
    state: 'BOOTSTRAPPING' | 'CATCHING_UP' | 'VERIFYING' | 'READY'): Promise<void> {
    await this.ready;
    const at = nowIso();
    await this.driver.run(`UPDATE node_replication_links SET lifecycle_state = ?,
      lifecycle_checked_at = ?, updated_at = ? WHERE link_id = ? AND enabled = 1`,
    [state, at, at, linkId]);
  }

  /** Revisit the whole peer catalog without changing either replica's data or grant. */
  async rescanNodeReplicationLink(username: string, linkId: string): Promise<NodeReplicationLink> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const row = await driver.get<Record<string, unknown>>(
        'SELECT * FROM node_replication_links WHERE username = ? AND link_id = ?', [username, linkId]);
      if (!row) throw new ServerStoreError('LINK_NOT_FOUND', 404, '复制链路不存在');
      const link = this.nodeLinkFromRow(row);
      if (!link.enabled || link.revocationPending) {
        throw new ServerStoreError('LINK_DISABLED', 409, '已停止或正在撤销的链路不能重新扫描');
      }
      const replica = await driver.get<{ ledger_id: string; stream_epoch: string }>(
        'SELECT ledger_id, stream_epoch FROM sync_replicas WHERE username = ?', [username]);
      if (!replica || replica.ledger_id !== link.ledgerId
        || replica.stream_epoch !== link.localStreamEpoch) {
        throw new ServerStoreError('REPLICA_CHANGED', 409, '本地账本副本已改变');
      }
      const at = nowIso();
      await driver.run(`UPDATE node_replication_links SET
        pull_seq = 0, push_seq = 0, pull_blob_cursor = '', push_blob_cursor = '',
        pull_state_cursor = '', push_state_cursor = '',
        peer_head_seq = 0, local_head_seq = 0,
        peer_blob_objects = 0, local_blob_objects = 0,
        peer_blob_bytes = 0, local_blob_bytes = 0,
        pull_blob_scanned_bytes = 0, push_blob_scanned_bytes = 0,
        peer_legacy_objects = 0, local_legacy_objects = 0,
        peer_tombstones = 0, local_tombstones = 0,
        pull_blob_sweep_at = NULL, push_blob_sweep_at = NULL,
        pull_state_sweep_at = NULL, push_state_sweep_at = NULL,
        inventory_matched_at = NULL, inventory_issue = NULL, inventory_blob_hash = NULL,
        physical_blob_hash = NULL, physical_verified_at = NULL,
        physical_scanned_at = NULL, physical_issue = NULL,
        last_error = NULL, lifecycle_state = 'BOOTSTRAPPING',
        lifecycle_checked_at = ?, updated_at = ?
        WHERE username = ? AND link_id = ? AND enabled = 1`,
      [at, at, username, linkId]);
      await driver.run(`UPDATE replica_physical_status SET blob_hash = NULL,
        verified_at = NULL, scanned_at = NULL, issue = NULL
        WHERE username = ? AND ledger_id = ?`, [username, link.ledgerId]);
      await driver.run(`UPDATE node_replication_links SET physical_blob_hash = NULL,
        physical_verified_at = NULL, physical_scanned_at = NULL, physical_issue = NULL,
        lifecycle_state = 'VERIFYING', lifecycle_checked_at = ?, updated_at = ?
        WHERE username = ? AND ledger_id = ? AND link_id <> ? AND enabled = 1`,
      [at, at, username, link.ledgerId, linkId]);
      await driver.run(`UPDATE node_replica_group_snapshots SET received_at = ? WHERE link_id = ?`,
        ['1970-01-01T00:00:00.000Z', linkId]);
      await driver.run('DELETE FROM node_directory_cursors WHERE link_id = ?', [linkId]);
      await driver.run('DELETE FROM node_credential_exports WHERE link_id = ?', [linkId]);
      const updated = await driver.get<Record<string, unknown>>(
        'SELECT * FROM node_replication_links WHERE link_id = ?', [linkId]);
      return this.nodeLinkFromRow(updated!);
    });
  }

  async invalidateNodePhysicalVerification(linkId: string): Promise<void> {
    await this.ready;
    const link = await this.driver.get<{ username: string; ledger_id: string }>(
      'SELECT username, ledger_id FROM node_replication_links WHERE link_id = ? AND enabled = 1', [linkId]);
    if (link) await this.invalidateReplicaPhysicalStatus(link.username, link.ledger_id);
  }

  async disableNodeReplicationLink(username: string, linkId: string): Promise<boolean> {
    await this.ready;
    const row = await this.driver.get<{ enabled: number }>(`SELECT enabled FROM node_replication_links
      WHERE username = ? AND link_id = ?`, [username, linkId]);
    if (!row) return false;
      if (Number(row.enabled) === 1) await this.driver.run(`UPDATE node_replication_links
       SET enabled = 0, revocation_pending = 1, remote_revoked_at = NULL,
         revocation_error = NULL, lifecycle_state = 'REVOKING', lifecycle_checked_at = ?,
         updated_at = ? WHERE username = ? AND link_id = ? AND enabled = 1`,
    [nowIso(), nowIso(), username, linkId]);
    return true;
  }

  async recordNodeRevocationResult(linkId: string, error?: string): Promise<void> {
    await this.ready;
    await this.driver.run(error ? `UPDATE node_replication_links SET revocation_error = ?,
      lifecycle_state = 'REVOKING', lifecycle_checked_at = ?, updated_at = ?
      WHERE link_id = ? AND enabled = 0 AND revocation_pending = 1`
      : `UPDATE node_replication_links SET revocation_pending = 0, remote_revoked_at = ?,
        revocation_error = NULL, lifecycle_state = 'REVOKED', lifecycle_checked_at = ?,
        updated_at = ? WHERE link_id = ? AND enabled = 0 AND revocation_pending = 1`,
    error ? [error.slice(0, 500), nowIso(), nowIso(), linkId]
      : [nowIso(), nowIso(), nowIso(), linkId]);
  }

  async renewNodeReplicationLink(username: string, linkId: string, grantId: string,
    peerNodeId: string, peerPublicKey: string, peerReplicaId: string, peerStreamEpoch: string): Promise<NodeReplicationLink> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const row = await driver.get<Record<string, unknown>>('SELECT * FROM node_replication_links WHERE username = ? AND link_id = ?', [username, linkId]);
      if (!row) throw new ServerStoreError('LINK_NOT_FOUND', 404, '复制链路不存在');
      const link = this.nodeLinkFromRow(row);
      if (link.revocationPending) {
        throw new ServerStoreError('REVOCATION_PENDING', 409,
          '旧授权尚未确认撤销，不能覆盖待处理撤销任务');
      }
      if (!link.enabled && grantId === link.grantId) {
        throw new ServerStoreError('NEW_GRANT_REQUIRED', 409, '已停止的链路必须使用新的授权重新加入');
      }
      if (link.peerNodeId !== peerNodeId || link.peerPublicKey !== peerPublicKey
        || link.peerReplicaId !== peerReplicaId || link.peerStreamEpoch !== peerStreamEpoch) {
        throw new ServerStoreError('PEER_CHANGED', 409, '对端身份或副本世代已改变，不能续签旧链路');
      }
      await driver.run(`UPDATE node_replication_links SET grant_id = ?, enabled = 1, last_error = NULL,
        revocation_pending = 0, remote_revoked_at = NULL, revocation_error = NULL,
        lifecycle_state = 'JOINING', lifecycle_checked_at = NULL,
        last_success_at = NULL, inventory_matched_at = NULL,
        updated_at = ? WHERE link_id = ?`, [grantId, nowIso(), linkId]);
      return { ...link, grantId, enabled: true, lastError: undefined,
        revocationPending: false, remoteRevokedAt: undefined, revocationError: undefined,
        lifecycleState: 'JOINING', lifecycleCheckedAt: undefined };
    });
  }

  async getReplica(username: string, replicaId?: string): Promise<UserReplica | undefined> {
    await this.ready;
    const row = replicaId
      ? await this.driver.get<Record<string, unknown>>(`SELECT membership.username, slot.ledger_id,
        slot.replica_id, slot.stream_epoch, slot.head_seq, slot.created_at, slot.updated_at
        FROM ledger_account_routes membership JOIN ledger_replica_slots slot ON slot.replica_id = membership.replica_id
        WHERE membership.username = ? AND membership.replica_id = ?`, [username, replicaId])
      : await this.driver.get<Record<string, unknown>>(`SELECT route.username, slot.ledger_id,
        slot.replica_id, slot.stream_epoch, slot.head_seq, slot.created_at, slot.updated_at
        FROM ledger_account_routes route JOIN ledger_replica_slots slot ON slot.replica_id = route.replica_id
        WHERE route.username = ?`, [username]);
    return row ? replicaFromRow(row) : undefined;
  }

  async getReplicaForLedger(username: string, ledgerId: string): Promise<UserReplica | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>(`SELECT membership.username, slot.ledger_id,
      slot.replica_id, slot.stream_epoch, slot.head_seq, slot.created_at, slot.updated_at
      FROM ledger_account_routes membership JOIN ledger_replica_slots slot ON slot.replica_id = membership.replica_id
      WHERE membership.username = ? AND slot.ledger_id = ?`, [username, ledgerId]);
    return row ? replicaFromRow(row) : undefined;
  }

  protected accountReplicaRow(driver: SqlDriver, username: string, replicaId?: string): Promise<{
    replica_id: string; ledger_id: string; account_id: string;
  } | undefined> {
    return driver.get<{ replica_id: string; ledger_id: string; account_id: string }>(`
      SELECT slot.replica_id, slot.ledger_id, identity.account_id
      FROM ledger_account_routes membership JOIN ledger_replica_slots slot ON slot.replica_id = membership.replica_id
      JOIN sync_account_identities identity ON identity.username = membership.username
      WHERE membership.username = ?${replicaId ? ' AND membership.replica_id = ?' : ''}`,
    replicaId ? [username, replicaId] : [username]);
  }

  protected async assertLedgerAccessOnReplica(driver: SqlDriver, username: string, replicaId: string,
    mode: 'read' | 'write' | 'manage'): Promise<void> {
    const route = await driver.get('SELECT 1 FROM ledger_account_routes WHERE username = ? AND replica_id = ?',
      [username, replicaId]);
    if (!route) throw new ServerStoreError('REPLICA_UNBOUND', 403, '当前账号没有此账本');
    if (mode !== 'read' && await driver.get('SELECT 1 FROM server_meta WHERE key = ?',
      [`replica_retired:${replicaId}`])) {
      throw new ServerStoreError('REPLICA_RETIRED', 409, '本节点已移出副本组，当前账本禁止继续写入');
    }
  }

  async assertLedgerAccess(username: string, mode: 'read' | 'write' | 'manage', replicaId?: string): Promise<void> {
    await this.ready;
    const replica = await this.getReplica(username, replicaId);
    if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
    await this.assertLedgerAccessOnReplica(this.driver, username, replica.replicaId, mode);
  }

  async bindFederatedAccount(username: string, ledgerId: string, issuerNodeId: string, subjectAccountId: string): Promise<void> {
    await this.ready;
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(issuerNodeId) || !/^[A-Za-z0-9_-]{8,160}$/.test(subjectAccountId)) {
      throw new ServerStoreError('INVALID_FEDERATED_IDENTITY', 400, '统一账号标识无效');
    }
    await this.driver.transaction(async (driver) => {
      const replica = await driver.get<{ ledger_id: string }>('SELECT ledger_id FROM sync_replicas WHERE username = ?', [username]);
      if (replica?.ledger_id !== ledgerId) throw new ServerStoreError('LEDGER_MISMATCH', 409, '统一账号账本不匹配');
      const existing = await driver.get<{ issuer_node_id: string; subject_account_id: string; ledger_id: string }>(
        'SELECT issuer_node_id, subject_account_id, ledger_id FROM federated_account_bindings WHERE local_username = ?', [username]);
      if (existing && (existing.issuer_node_id !== issuerNodeId || existing.subject_account_id !== subjectAccountId)) {
        throw new ServerStoreError('FEDERATED_IDENTITY_CHANGED', 409, '本地账号已绑定不同的统一身份');
      }
      const other = await driver.get<{ local_username: string }>(
        'SELECT local_username FROM federated_account_bindings WHERE issuer_node_id = ? AND subject_account_id = ?', [issuerNodeId, subjectAccountId]);
      if (other && other.local_username !== username) throw new ServerStoreError('FEDERATED_IDENTITY_COLLISION', 409, '统一身份已绑定另一个本地账号');
      const at = nowIso();
      if (existing) await driver.run('UPDATE federated_account_bindings SET verified_at = ? WHERE local_username = ?', [at, username]);
      else await driver.run(`INSERT INTO federated_account_bindings
        (local_username, issuer_node_id, subject_account_id, ledger_id, created_at, verified_at)
        VALUES (?, ?, ?, ?, ?, ?)`, [username, issuerNodeId, subjectAccountId, ledgerId, at, at]);
    });
  }

  async federatedAccount(username: string): Promise<{ issuerNodeId: string; subjectAccountId: string; ledgerId: string } | undefined> {
    await this.ready;
    const row = await this.driver.get<{ issuer_node_id: string; subject_account_id: string; ledger_id: string }>(
      'SELECT issuer_node_id, subject_account_id, ledger_id FROM federated_account_bindings WHERE local_username = ?', [username]);
    return row ? { issuerNodeId: row.issuer_node_id, subjectAccountId: row.subject_account_id, ledgerId: row.ledger_id } : undefined;
  }

  /** A signed replica grant carries a password credential only for an account bound to that ledger. */
  async importFederatedPasswordCredential(input: {
    localUsername: string; sourceUsername: string; displayName: string;
    issuerNodeId: string; subjectAccountId: string;
    registrationRecord: string; serverSetup: string; disabled: boolean; sourceRevision: number;
  }): Promise<void> {
    await this.ready;
    if (!/^[\p{L}\p{N}_.-]{2,64}$/u.test(input.sourceUsername)
      || !input.displayName || Array.from(input.displayName).length > 24
      || /[\p{Cc}\p{Cf}]/u.test(input.displayName)
      || !/^[A-Za-z0-9_-]{8,128}$/.test(input.issuerNodeId)
      || !/^[A-Za-z0-9_-]{8,160}$/.test(input.subjectAccountId)
      || !input.registrationRecord || input.registrationRecord === FEDERATED_ONLY_RECORD
      || input.registrationRecord.length > 16_384 || !input.serverSetup
      || input.serverSetup.length > 16_384 || !Number.isSafeInteger(input.sourceRevision)
      || input.sourceRevision < 0) {
      throw new ServerStoreError('INVALID_FEDERATED_CREDENTIAL', 400, '统一账号凭据格式无效');
    }
    await this.driver.transaction(async (driver) => {
      const binding = await driver.get<{ issuer_node_id: string; subject_account_id: string }>(
        'SELECT issuer_node_id, subject_account_id FROM federated_account_bindings WHERE local_username = ?',
        [input.localUsername]);
      if (!binding || binding.issuer_node_id !== input.issuerNodeId
        || binding.subject_account_id !== input.subjectAccountId) {
        throw new ServerStoreError('FEDERATED_IDENTITY_CHANGED', 409, '统一账号凭据与本地身份绑定不符');
      }
      const other = await driver.get<{ local_username: string }>(
        'SELECT local_username FROM federated_password_credentials WHERE source_username = ?',
        [input.sourceUsername]);
      if (other && other.local_username !== input.localUsername) {
        throw new ServerStoreError('GROUP_USERNAME_CONFLICT', 409,
          `账号名 ${input.sourceUsername} 已被另一统一账号使用；请先由管理员处理冲突`);
      }
      const previous = await driver.get<{ source_username: string; registration_record: string;
        server_setup: string; disabled: number; source_revision: number }>(
        'SELECT source_username, registration_record, server_setup, disabled, source_revision FROM federated_password_credentials WHERE local_username = ?',
        [input.localUsername]);
      if (previous && previous.source_username !== input.sourceUsername) {
        throw new ServerStoreError('FEDERATED_USERNAME_CHANGED', 409, '统一账号登录名发生变化，需管理员迁移身份');
      }
      if (previous && input.sourceRevision > 0 && previous.source_revision > input.sourceRevision) {
        throw new ServerStoreError('FEDERATED_CREDENTIAL_ROLLBACK', 409, '统一账号凭据版本回退');
      }
      const changed = previous && (previous.registration_record !== input.registrationRecord
        || previous.server_setup !== input.serverSetup
        || Boolean(previous.disabled) !== input.disabled);
      const local = await driver.get<{ display_name: string }>(
        'SELECT display_name FROM sync_users WHERE username = ?', [input.localUsername]);
      if (previous && !changed && local?.display_name === input.displayName
        && previous.source_revision >= input.sourceRevision) return;
      if (previous && input.sourceRevision > 0 && previous.source_revision === input.sourceRevision
        && (changed || local?.display_name !== input.displayName)) {
        throw new ServerStoreError('FEDERATED_CREDENTIAL_COLLISION', 409, '同版本统一账号凭据不一致');
      }
      const at = nowIso();
      await driver.run(`INSERT INTO federated_password_credentials
        (local_username, source_username, issuer_node_id, subject_account_id,
          registration_record, server_setup, disabled, source_revision, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(local_username) DO UPDATE SET source_username = excluded.source_username,
          registration_record = excluded.registration_record, server_setup = excluded.server_setup,
          disabled = excluded.disabled, source_revision = excluded.source_revision,
          updated_at = excluded.updated_at`,
      [input.localUsername, input.sourceUsername, input.issuerNodeId, input.subjectAccountId,
        input.registrationRecord, input.serverSetup, input.disabled ? 1 : 0,
        Math.max(input.sourceRevision, previous?.source_revision ?? 0), at]);
      await driver.run('UPDATE sync_users SET display_name = ? WHERE username = ?',
        [input.displayName, input.localUsername]);
      if (changed) {
        await driver.run('UPDATE sync_sessions SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE username = ?',
          [at, at, input.localUsername]);
        await driver.run('DELETE FROM sync_opaque_login_states WHERE username = ?', [input.localUsername]);
      }
    });
  }

  async federatedPasswordCredential(sourceUsername: string): Promise<{
    localUsername: string; sourceUsername: string; issuerNodeId: string; subjectAccountId: string;
    registrationRecord: string; serverSetup: string; disabled: boolean;
  } | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>(
      'SELECT * FROM federated_password_credentials WHERE source_username = ?', [sourceUsername]);
    return row ? {
      localUsername: String(row['local_username']), sourceUsername: String(row['source_username']),
      issuerNodeId: String(row['issuer_node_id']), subjectAccountId: String(row['subject_account_id']),
      registrationRecord: String(row['registration_record']), serverSetup: String(row['server_setup']),
      disabled: bool(row['disabled']),
    } : undefined;
  }

  async federatedSourceUsername(localUsername: string): Promise<string | undefined> {
    await this.ready;
    const row = await this.driver.get<{ source_username: string }>(
      'SELECT source_username FROM federated_password_credentials WHERE local_username = ?', [localUsername]);
    return row?.source_username;
  }

  async saveRelayedCredential(bundle: FederatedCredentialBundle, signature: string,
    issuerPublicKey: string): Promise<void> {
    await this.ready;
    if (!verifyFederatedCredential(bundle, signature, issuerPublicKey)) {
      throw new ServerStoreError('INVALID_ISSUER_SIGNATURE', 403, '账号凭据签发方签名无效');
    }
    await this.driver.transaction(async (driver) => {
      const existing = await driver.get<{ revision: number; bundle_json: string; issuer_signature: string }>(`
        SELECT revision, bundle_json, issuer_signature FROM relayed_account_credentials
        WHERE ledger_id = ? AND issuer_node_id = ? AND subject_account_id = ?`,
      [bundle.ledgerId, bundle.issuerNodeId, bundle.subjectAccountId]);
      const encoded = canonicalJson(bundle);
      if (existing && existing.revision > bundle.revision) {
        throw new ServerStoreError('FEDERATED_CREDENTIAL_ROLLBACK', 409, '统一账号凭据版本回退');
      }
      if (existing && existing.revision === bundle.revision) {
        if (existing.bundle_json !== encoded || existing.issuer_signature !== signature) {
          throw new ServerStoreError('FEDERATED_CREDENTIAL_COLLISION', 409, '同版本统一账号凭据不一致');
        }
        return;
      }
      await driver.run(`INSERT INTO relayed_account_credentials
        (ledger_id, issuer_node_id, subject_account_id, revision, bundle_json, issuer_signature, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(ledger_id, issuer_node_id, subject_account_id) DO UPDATE SET
          revision = excluded.revision, bundle_json = excluded.bundle_json,
          issuer_signature = excluded.issuer_signature, updated_at = excluded.updated_at`,
      [bundle.ledgerId, bundle.issuerNodeId, bundle.subjectAccountId,
        bundle.revision, encoded, signature, nowIso()]);
      await driver.run(`INSERT INTO account_directory_log
        (ledger_id, issuer_node_id, subject_account_id, revision, recorded_at)
        VALUES (?, ?, ?, ?, ?)`,
      [bundle.ledgerId, bundle.issuerNodeId, bundle.subjectAccountId, bundle.revision, nowIso()]);
    });
  }

  async relayedCredential(ledgerId: string, issuerNodeId: string,
    subjectAccountId: string): Promise<{ bundle: FederatedCredentialBundle; signature: string } | undefined> {
    await this.ready;
    const row = await this.driver.get<{ bundle_json: string; issuer_signature: string }>(`
      SELECT bundle_json, issuer_signature FROM relayed_account_credentials
      WHERE ledger_id = ? AND issuer_node_id = ? AND subject_account_id = ?`,
    [ledgerId, issuerNodeId, subjectAccountId]);
    return row ? { bundle: JSON.parse(row.bundle_json) as FederatedCredentialBundle,
      signature: row.issuer_signature } : undefined;
  }

  async accountDirectoryPage(ledgerId: string, after: number, limit = 50): Promise<{
    entries: Array<{ seq: number; bundle: FederatedCredentialBundle; signature: string }>;
    nextSeq: number; headSeq: number; hasMore: boolean;
  }> {
    await this.ready;
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit)
      || limit < 1 || limit > 50) throw new ServerStoreError('INVALID_CURSOR', 400, '账号目录游标无效');
    const head = await this.driver.get<{ seq: number }>(
      'SELECT MAX(seq) AS seq FROM account_directory_log WHERE ledger_id = ?', [ledgerId]);
    const rows = await this.driver.all<{ seq: number; bundle_json: string; issuer_signature: string }>(`
      SELECT log.seq, credential.bundle_json, credential.issuer_signature
      FROM account_directory_log log JOIN relayed_account_credentials credential
        ON credential.ledger_id = log.ledger_id AND credential.issuer_node_id = log.issuer_node_id
          AND credential.subject_account_id = log.subject_account_id
      WHERE log.ledger_id = ? AND log.seq > ? ORDER BY log.seq LIMIT ?`,
    [ledgerId, after, limit]);
    const nextSeq = rows.at(-1)?.seq ?? after;
    return { entries: rows.map((row) => ({ seq: row.seq,
      bundle: JSON.parse(row.bundle_json) as FederatedCredentialBundle,
      signature: row.issuer_signature })), nextSeq, headSeq: Number(head?.seq ?? 0),
      hasMore: nextSeq < Number(head?.seq ?? 0) };
  }

}
