import { randomBytes } from 'node:crypto';
import { createLedgerKeyEnvelope, isLedgerKeyEnvelope, newId, unlockLedgerKeyEnvelope, type LedgerKeyEnvelope } from '@zichan/core';
import { ADMIN_BODY_BYTES, AUTH_BODY_BYTES, isRecord, MAX_BODY_BYTES, readBinaryBody, readBody, send, sendBinary } from '../http-util.js';
import { openCustodySecret, sealCustodySecret } from '../key-custody.js';
import { isClientWrite } from '../maintenance-mode.js';
import { confirmPeerGrantRevocation, normalizeNodePeerUrl, probeNodePeer, signedCall, verifyNodeReplicaInventory } from '../node-replication.js';
import { assessForwardedReplicaGroupHealth, assessReplicaGroupHealth, assessReplicaGroupMember, parseNodeReplicaGroupSnapshot } from '../replica-group-health.js';
import { assessReplicaReadiness } from '../replica-readiness.js';
import { initialEncryptedCommits, nowIso } from '../server-helpers.js';
import { ServerStoreError, type JsonRecord, type NodeReplicationLink, type StoredCommit } from '../store.js';
import type { AuthRouteRequest, SyncServerRouteContext } from './context.js';

export async function handleLedgerSyncRoutes(request: AuthRouteRequest, ctx: SyncServerRouteContext): Promise<void> {
  const { req, res, url, apiPath, ip, requestId, requestStartedAt, client, user, session } = request;
  const { store, blobStore, serverId, custodyEnabled, defaultProtection, openSnapshots, nodeReplication, getNodeIdentity, getCustodyKey, log } = ctx;
      const replica = await store.getReplica(user.username, session.replicaId);
      const blobUsername = user.username;
      if (!replica && session.replicaId && (apiPath === '/api/v3/commits'
        || apiPath.startsWith('/api/v3/blobs/') || apiPath.startsWith('/api/v4/ledger/'))) {
        throw new ServerStoreError('LEDGER_ACCESS_DENIED', 403, '当前账号已失去此账本的访问权限');
      }
      if (replica && req.method !== 'GET' && req.method !== 'HEAD'
        && (isClientWrite(req.method ?? 'GET', apiPath) || apiPath.startsWith('/api/v4/ledger/'))
        && await store.replicaRetirement(replica.replicaId)) {
        return send(res, 409, { code: 'REPLICA_RETIRED',
          error: '本节点已移出副本组，当前账本禁止继续写入；请改用仍在组内的节点', requestId });
      }
      let secondarySelected = false;
      if (replica && session.replicaId) {
        const primary = await store.getReplica(user.username);
        secondarySelected = primary?.replicaId !== replica.replicaId;
        const legacyScoped = apiPath.startsWith('/api/v3/protection') && req.method !== 'GET'
          || apiPath === '/api/v3/key-envelope' && req.method !== 'GET'
          || apiPath === '/api/v3/replica/bind'
          || apiPath === '/api/v3/replica/replace'
          || apiPath.startsWith('/api/v3/replica/recovery');
        if (secondarySelected && legacyScoped) {
          throw new ServerStoreError('REPLICA_SCOPE_PENDING', 409,
            '此接口尚未完成多账本迁移，不能操作当前选择的第二账本');
        }
      }

      if (apiPath === '/api/v4/ledger/group-members' && req.method === 'GET') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        await store.assertLedgerAccess(user.username, 'manage', session.replicaId);
        res.setHeader('Cache-Control', 'no-store');
        return send(res, 200, { members: await store.listReplicaGroupMembers(replica.replicaId) });
      }
      const retireGroupMember = /^\/api\/v4\/ledger\/group-members\/([A-Za-z0-9_-]{8,128})$/.exec(apiPath);
      if (retireGroupMember && req.method === 'DELETE') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        await store.assertLedgerAccess(user.username, 'manage', session.replicaId);
        const nodeId = retireGroupMember[1]!;
        const activeMember = (await store.listReplicaGroupMembers(replica.replicaId))
          .some((member) => member.nodeId === nodeId && !member.retiredAt);
        if (!activeMember) return send(res, 404,
          { code: 'GROUP_MEMBER_MISSING', error: '副本组成员不存在或已移出' });
        const body = await readBody(req, 4096);
        const before = await store.replicaInventory(blobUsername, replica.ledgerId);
        const [physical, reports] = await Promise.all([
          store.replicaPhysicalStatus(blobUsername, replica.ledgerId),
          store.listNodeGroupMemberReports(blobUsername, replica.ledgerId),
        ]);
        const after = await store.replicaInventory(blobUsername, replica.ledgerId);
        const member = reports.find((item) => item.peerNodeId === nodeId);
        const memberHealth = member && assessReplicaGroupMember(after, member);
        const survivors = reports.filter((item) => item.peerNodeId !== nodeId)
          .map((item) => assessReplicaGroupMember(after, item));
        const localHealth = assessReplicaReadiness({ inventory: after, physical, links: [],
          verifiedLinkIds: new Set(), snapshotStable: JSON.stringify(before) === JSON.stringify(after) });
        const unverified = memberHealth?.state !== 'READY' || localHealth.state !== 'READY'
          || !survivors.length || survivors.some((item) => item.state !== 'READY');
        if (unverified && (body.confirmUnverifiedRemoval !== true || body.nodeId !== nodeId)) {
          return send(res, 409, { code: 'GROUP_MEMBER_NOT_VERIFIED',
            error: '移出后的副本组尚未核实为完整且有冗余；可能有未同步写入。核查后明确确认才能移出。',
            memberState: memberHealth?.state ?? 'MISSING', memberIssue: memberHealth?.issue,
            localIssues: localHealth.issues,
            survivingMembers: survivors });
        }
        const retired = await store.retireReplicaGroupMember(user.username, replica.replicaId, nodeId);
        if (!retired) return send(res, 404, { code: 'GROUP_MEMBER_MISSING', error: '副本组成员不存在或已移出' });
        await log('info', 'replica_group_member_retired', 'Ledger replica group member retired', {
          ip, username: user.username, detail: { ledgerId: replica.ledgerId, nodeId,
            unverified, memberState: memberHealth?.state ?? 'MISSING', localState: localHealth.state },
        });
        return send(res, 200, { ok: true, unverified });
      }
      if ((apiPath === '/api/v4/ledger/readiness' || apiPath === '/api/v4/ledger/group-health')
        && req.method === 'GET') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        await store.assertLedgerAccess(user.username, 'read', session.replicaId);
        res.setHeader('Cache-Control', 'no-store');
        const before = await store.replicaInventory(blobUsername, replica.ledgerId);
        const linksFor = () => store.listNodeReplicationLinks(blobUsername)
          .then((rows) => rows.filter((link) => link.ledgerId === replica.ledgerId && link.enabled));
        const links = await linksFor();
        const verifiedLinkIds = new Set<string>();
        const peerErrors = new Map<string, string>();
        await Promise.all(links.map(async (link) => {
          try {
            if (await verifyNodeReplicaInventory(store, getNodeIdentity(), link, before)) verifiedLinkIds.add(link.linkId);
          } catch (error) {
            peerErrors.set(link.linkId, error instanceof Error ? error.message : String(error));
          }
        }));
        const [after, physical, currentLinks] = await Promise.all([
          store.replicaInventory(blobUsername, replica.ledgerId),
          store.replicaPhysicalStatus(blobUsername, replica.ledgerId), linksFor(),
        ]);
        const topology = (rows: typeof links) => rows.map((link) =>
          [link.linkId, link.grantId, link.peerNodeId, link.peerReplicaId,
            link.localStreamEpoch, link.peerStreamEpoch]).sort((left, right) => String(left[0]).localeCompare(String(right[0])));
        const localReadiness = assessReplicaReadiness({ inventory: after, physical, links: currentLinks,
          verifiedLinkIds, peerErrors,
          snapshotStable: JSON.stringify(before) === JSON.stringify(after)
            && JSON.stringify(topology(links)) === JSON.stringify(topology(currentLinks)) });
        if (await store.replicaRetirement(replica.replicaId)) {
          localReadiness.state = 'VERIFYING';
          localReadiness.issues.push('本节点已移出副本组，禁止继续写入');
        }
        if (apiPath === '/api/v4/ledger/readiness') return send(res, 200, localReadiness);
        const members = await store.listNodeGroupMemberReports(blobUsername, replica.ledgerId);
        if (members.length || currentLinks.length === 0) {
          return send(res, 200, assessReplicaGroupHealth({ local: after, localReadiness, members }));
        }
        if (currentLinks.length === 1) {
          const link = currentLinks[0]!;
          const saved = await store.nodeGroupSnapshot(link.linkId);
          const snapshot = saved && parseNodeReplicaGroupSnapshot(saved.snapshot, link.peerNodeId,
            link.peerPublicKey, link.peerReplicaId, link.peerStreamEpoch, replica.ledgerId,
            serverId, getNodeIdentity().publicKey);
          if (saved && snapshot) {
            return send(res, 200, assessForwardedReplicaGroupHealth(snapshot,
              saved.receivedAt, serverId, localReadiness));
          }
        }
        return send(res, 200, { state: 'VERIFYING', checkedAt: nowIso(), ledgerId: replica.ledgerId,
          coordinatorNodeId: currentLinks[0]?.peerNodeId ?? serverId,
          memberCount: currentLinks.length + 1, readyCount: 0,
          issues: [...localReadiness.issues, currentLinks.length > 1
            ? '本节点存在多条出站链路，无法确认唯一的组目录来源'
            : '尚未收到中继签名副本组目录'],
          members: [{ nodeId: serverId, state: localReadiness.state },
            ...currentLinks.map((link) => ({ nodeId: link.peerNodeId, state: 'MISSING' }))] });
      }
      if (apiPath === '/api/v4/ledger/attachment-promise' && req.method === 'GET') {
        res.setHeader('Cache-Control', 'no-store');
        return send(res, 200, await store.attachmentPromisePage(user.username,
          url.searchParams.get('after') ?? '', Number(url.searchParams.get('limit') ?? 2000), session.replicaId));
      }
      if (apiPath === '/api/v4/ledger/attachment-promise/uploads' && req.method === 'POST') {
        const body = await readBody(req, 4096);
        return send(res, 201, await store.beginAttachmentPromise(user.username,
          Number(body.expectedCount), session.replicaId));
      }
      const promiseUpload = /^\/api\/v4\/ledger\/attachment-promise\/uploads\/([a-f0-9]{32})$/.exec(apiPath);
      if (promiseUpload && req.method === 'GET') {
        res.setHeader('Cache-Control', 'no-store');
        const upload = await store.attachmentPromiseUpload(user.username, promiseUpload[1]!, session.replicaId);
        return upload ? send(res, 200, upload) : send(res, 404, { code: 'ATTACHMENT_PROMISE_UPLOAD_MISSING' });
      }
      const promisePage = /^\/api\/v4\/ledger\/attachment-promise\/uploads\/([a-f0-9]{32})\/pages$/.exec(apiPath);
      if (promisePage && req.method === 'POST') {
        const body = await readBody(req, 256 * 1024);
        return send(res, 200, await store.appendAttachmentPromisePage(user.username,
          promisePage[1]!, body.blobIds as string[], session.replicaId));
      }
      const promiseComplete = /^\/api\/v4\/ledger\/attachment-promise\/uploads\/([a-f0-9]{32})\/complete$/.exec(apiPath);
      if (promiseComplete && req.method === 'POST') {
        return send(res, 200, { catalog: await store.completeAttachmentPromise(user.username,
          promiseComplete[1]!, session.replicaId) });
      }

      if (req.method === 'POST' && apiPath === '/api/v4/replication/join') {
        const role = await store.roleForUser(user.username);
        if (role !== 'owner' && role !== 'admin') return send(res, 403, { code: 'NODE_ADMIN_REQUIRED', error: '只有节点管理员可以加入账本副本' });
        const body = await readBody(req, 4096);
        if (typeof body.peerUrl !== 'string' || typeof body.peerNodeId !== 'string'
          || typeof body.peerPublicKey !== 'string' || typeof body.grantId !== 'string'
          || typeof body.ledgerId !== 'string' || body.peerNodeId === serverId
          || !/^[A-Za-z0-9_-]{8,128}$/.test(body.peerNodeId)
          || !/^[A-Za-z0-9_-]{16,160}$/.test(body.grantId)
          || !/^[A-Za-z0-9_-]{16,128}$/.test(body.ledgerId)) {
          return send(res, 400, { code: 'INVALID_JOIN', error: '副本加入参数无效' });
        }
        let peerUrl: string;
        try { peerUrl = normalizeNodePeerUrl(body.peerUrl); }
        catch (error) { return send(res, 400, { code: 'INVALID_PEER_URL', error: String(error) }); }
        const input = { peerUrl, peerNodeId: body.peerNodeId, peerPublicKey: body.peerPublicKey,
          grantId: body.grantId, ledgerId: body.ledgerId };
        const peer = await probeNodePeer(getNodeIdentity(), input);
        const [account, keyResponse] = await Promise.all([
          signedCall(getNodeIdentity(), input, 'GET', '/api/v4/replication/account-identity'),
          signedCall(getNodeIdentity(), input, 'GET', '/api/v4/replication/key-envelope'),
        ]);
        const peerMatches = (value: JsonRecord) => value.serverId === input.peerNodeId
          && value.replicaId === peer.peerReplicaId && value.streamEpoch === peer.peerStreamEpoch
          && value.ledgerId === input.ledgerId;
        if (!peerMatches(account) || !peerMatches(keyResponse)
          || typeof account.issuerNodeId !== 'string'
          || typeof account.subjectAccountId !== 'string'
          || !/^[A-Za-z0-9_-]{8,160}$/.test(account.subjectAccountId)
          || !isLedgerKeyEnvelope(keyResponse.envelope)
          || keyResponse.envelope.ledgerId !== input.ledgerId) {
          return send(res, 409, { code: 'PEER_BOOTSTRAP_MISMATCH', error: '源节点账本、账号或密钥包身份不匹配' });
        }
        if (account.issuerNodeId !== input.peerNodeId) {
          const group = await store.serverSyncGroup();
          const issuer = (await store.serverSyncGroupMembers()).find((item) =>
            item.nodeId === account.issuerNodeId);
          if (group?.role !== 'member' || group.mainNodeId !== input.peerNodeId || !issuer) {
            return send(res, 403, { code: 'GROUP_ISSUER_REQUIRED',
              error: '中继账本的原始身份节点不属于本站同步组' });
          }
        }
        const link = await store.provisionFederatedReplica({ ...input, ...peer,
          issuerNodeId: account.issuerNodeId, subjectAccountId: account.subjectAccountId,
          envelope: keyResponse.envelope });
        await log('info', 'node_replica_provisioned', 'Node administrator created a federated ledger replica', {
          ip, username: user.username, detail: { linkId: link.linkId, ledgerId: link.ledgerId,
            peerNodeId: link.peerNodeId, replicaUsername: link.username },
        });
        void nodeReplication.run().catch(() => undefined);
        return send(res, 201, { link, replicaUsername: link.username });
      }

      if (req.method === 'GET' && apiPath === '/api/v4/replication/links') {
        const role = await store.roleForUser(user.username);
        const nodeAdmin = role === 'owner' || role === 'admin';
        if (!nodeAdmin || secondarySelected) {
          if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
          await store.assertLedgerAccess(user.username, 'manage', session.replicaId);
        }
        return send(res, 200, { links: await store.listNodeReplicationLinks(nodeAdmin && !secondarySelected
          ? undefined : blobUsername, true) });
      }
      const renewNodeLink = /^\/api\/v4\/replication\/links\/([A-Za-z0-9_-]+)\/grant$/.exec(apiPath);
      if (req.method === 'PUT' && renewNodeLink) {
        const body = await readBody(req, 4096);
        if (typeof body.grantId !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(body.grantId)) {
          return send(res, 400, { error: '复制授权无效' });
        }
        const role = await store.roleForUser(user.username);
        const nodeAdmin = role === 'owner' || role === 'admin';
        if (!nodeAdmin || secondarySelected) {
          if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
          await store.assertLedgerAccess(user.username, 'manage', session.replicaId);
        }
        const link = (await store.listNodeReplicationLinks(nodeAdmin && !secondarySelected
          ? undefined : blobUsername, true))
          .find((item) => item.linkId === renewNodeLink[1]);
        const linkReplica = link ? await store.getReplicaForLedger(link.username, link.ledgerId) : undefined;
        if (!link || !linkReplica || linkReplica.ledgerId !== link.ledgerId || linkReplica.streamEpoch !== link.localStreamEpoch) {
          return send(res, 404, { error: '复制链路不存在或本地副本已改变' });
        }
        if (link.revocationPending) return send(res, 409, { code: 'REVOCATION_PENDING', error: '旧授权撤销尚未确认' });
        if (body.grantId === link.grantId) return send(res, 409, { code: 'NEW_GRANT_REQUIRED', error: '续签须提供新授权' });
        const peer = await probeNodePeer(getNodeIdentity(), { peerUrl: link.peerUrl, peerNodeId: link.peerNodeId,
          peerPublicKey: link.peerPublicKey, grantId: body.grantId, ledgerId: link.ledgerId });
        await confirmPeerGrantRevocation(getNodeIdentity(), link);
        const updated = await store.renewNodeReplicationLink(link.username, link.linkId, body.grantId,
          link.peerNodeId, link.peerPublicKey, peer.peerReplicaId, peer.peerStreamEpoch);
        void nodeReplication.run().catch(() => undefined);
        return send(res, 200, { link: updated });
      }
      if (req.method === 'POST' && apiPath === '/api/v4/replication/links') {
        const body = await readBody(req, 4096);
        if (!replica || typeof body.peerUrl !== 'string' || typeof body.peerNodeId !== 'string'
          || typeof body.peerPublicKey !== 'string' || typeof body.grantId !== 'string'
          || body.peerNodeId === serverId || !/^[A-Za-z0-9_-]{8,128}$/.test(body.peerNodeId)
          || !/^[A-Za-z0-9_-]{16,160}$/.test(body.grantId)) {
          return send(res, 400, { code: 'INVALID_LINK', error: '节点复制链路参数无效' });
        }
        await store.assertLedgerAccess(user.username, 'manage', session.replicaId);
        let peerUrl: string;
        try { peerUrl = normalizeNodePeerUrl(body.peerUrl); }
        catch (error) { return send(res, 400, { code: 'INVALID_PEER_URL', error: String(error) }); }
        const input = { peerUrl, peerNodeId: body.peerNodeId, peerPublicKey: body.peerPublicKey,
          grantId: body.grantId, ledgerId: replica.ledgerId };
        const peer = await probeNodePeer(getNodeIdentity(), input);
        const link = await store.createNodeReplicationLink({ ...input, ...peer,
          username: blobUsername, localStreamEpoch: replica.streamEpoch });
        await log('info', 'node_replication_linked', 'Ledger replica linked to peer node', {
          ip, username: user.username, detail: { linkId: link.linkId, ledgerId: link.ledgerId, peerNodeId: link.peerNodeId },
        });
        void nodeReplication.run().catch(() => undefined);
        return send(res, 201, { link });
      }
      const rescanNodeLink = /^\/api\/v4\/replication\/links\/([A-Za-z0-9_-]+)\/rescan$/.exec(apiPath);
      if (req.method === 'POST' && rescanNodeLink) {
        const role = await store.roleForUser(user.username);
        const nodeAdmin = role === 'owner' || role === 'admin';
        if (!nodeAdmin || secondarySelected) {
          if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
          await store.assertLedgerAccess(user.username, 'manage', session.replicaId);
        }
        const link = (await store.listNodeReplicationLinks(nodeAdmin && !secondarySelected
          ? undefined : blobUsername, true))
          .find((item) => item.linkId === rescanNodeLink[1]);
        if (!link) return send(res, 404, { code: 'LINK_NOT_FOUND', error: '复制链路不存在' });
        await nodeReplication.pause();
        let updated: NodeReplicationLink;
        try { updated = await store.rescanNodeReplicationLink(link.username, link.linkId); }
        finally { nodeReplication.resume(); }
        await log('info', 'node_replication_rescan_requested', 'Node replica full rescan requested', {
          ip, username: user.username, detail: { linkId: link.linkId,
            ledgerId: link.ledgerId, peerNodeId: link.peerNodeId },
        });
        void nodeReplication.run().catch(() => undefined);
        return send(res, 202, { link: updated });
      }
      const disableNodeLink = /^\/api\/v4\/replication\/links\/([A-Za-z0-9_-]+)$/.exec(apiPath);
      if (req.method === 'DELETE' && disableNodeLink) {
        const role = await store.roleForUser(user.username);
        const nodeAdmin = role === 'owner' || role === 'admin';
        if (!nodeAdmin || secondarySelected) {
          if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
          await store.assertLedgerAccess(user.username, 'manage', session.replicaId);
        }
        const link = (await store.listNodeReplicationLinks(nodeAdmin && !secondarySelected
          ? undefined : blobUsername, true))
          .find((item) => item.linkId === disableNodeLink[1]);
        if (!link || !await store.disableNodeReplicationLink(link.username, link.linkId)) return send(res, 404, { error: '复制链路不存在' });
        void nodeReplication.run().catch(() => undefined);
        return send(res, 200, { ok: true, revocationPending: true });
      }

      if (req.method === 'GET' && apiPath === '/api/v4/replication/grants') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        await store.assertLedgerAccess(user.username, 'manage', session.replicaId);
        return send(res, 200, { grants: await store.listNodeReplicationGrants(blobUsername) });
      }
      if (req.method === 'POST' && apiPath === '/api/v4/replication/grants') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        const body = await readBody(req, 4096);
        if (typeof body.peerNodeId !== 'string' || typeof body.peerPublicKey !== 'string' || typeof body.expiresAt !== 'string'
          || body.renewable !== undefined && typeof body.renewable !== 'boolean') {
          return send(res, 400, { code: 'INVALID_GRANT', error: '节点授权参数无效' });
        }
        const grant = await store.createNodeReplicationGrant(user.username, body.peerNodeId, body.peerPublicKey,
          body.expiresAt, body.renewable === true, session.replicaId);
        await log('info', 'node_replication_granted', 'Ledger account authorized a replica node', {
          ip, username: user.username, detail: { grantId: grant.grantId, ledgerId: grant.ledgerId,
            peerNodeId: grant.peerNodeId, renewable: grant.renewable },
        });
        return send(res, 201, { grantId: grant.grantId, ledgerId: grant.ledgerId,
          peerNodeId: grant.peerNodeId, expiresAt: grant.expiresAt, renewable: grant.renewable });
      }
      const revokeNodeGrant = /^\/api\/v4\/replication\/grants\/([A-Za-z0-9_-]+)$/.exec(apiPath);
      if (req.method === 'DELETE' && revokeNodeGrant) {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        await store.assertLedgerAccess(user.username, 'manage', session.replicaId);
        const revoked = await store.revokeNodeReplicationGrant(blobUsername, revokeNodeGrant[1]!);
        if (!revoked) return send(res, 404, { error: '复制授权不存在或已撤销' });
        await log('info', 'node_replication_revoked', 'Ledger account revoked a replica node', {
          ip, username: user.username, detail: { grantId: revokeNodeGrant[1] },
        });
        return send(res, 200, { ok: true });
      }

      if (replica && apiPath.startsWith('/api/v3/')) {
        const readOnly = req.method === 'GET' || req.method === 'HEAD'
          || req.method === 'POST' && apiPath === '/api/v3/blobs/status';
        const management = apiPath === '/api/v3/key-envelope'
          || apiPath.startsWith('/api/v3/protection/')
          || apiPath === '/api/v3/protection'
          || apiPath === '/api/v3/replica/replace'
          || apiPath.startsWith('/api/v3/replica/recovery');
        await store.assertLedgerAccess(user.username, management ? 'manage' : readOnly ? 'read' : 'write', session.replicaId);
      }
      const custodyScope = `${serverId}:${user.accountId}`;
      const protectionResponse = async () => {
        const bound = await store.getReplica(user.username, session.replicaId);
        const legacy = await store.getReplica(user.username);
        const legacySelected = !bound || bound.replicaId === legacy?.replicaId;
        const protection = legacySelected ? await store.getLedgerProtection(user.username) : undefined;
        return {
          mode: protection?.mode ?? (bound ? 'relay' : null), version: protection?.version ?? 0,
          defaultMode: defaultProtection, custodyEnabled,
          secret: protection?.mode === 'managed' && protection.sealedSecret ? openCustodySecret(getCustodyKey(), custodyScope, protection.sealedSecret) : null,
          envelope: bound && legacySelected
            ? await store.getKeyEnvelope(user.username, bound.ledgerId, 'account', session.replicaId) ?? null : null,
          replica: bound ? { serverId, ...bound } : null,
        };
      };
      if (req.method === 'GET' && apiPath === '/api/v4/ledger-open-snapshot') {
        if (!replica || session.kind !== 'ledger') return send(res, 403, { error: 'ledger session required' });
        await store.assertLedgerAccess(user.username, 'read', session.replicaId);
        const snapshot = await openSnapshots.read(user.username, replica.replicaId);
        res.setHeader('Cache-Control', 'no-store');
        return send(res, snapshot ? 200 : 202, snapshot ?? { status: 'preparing', retryAfterMs: 500 });
      }
      if (req.method === 'GET' && apiPath === '/api/v3/protection') return send(res, 200, await protectionResponse());
      if (req.method === 'POST' && apiPath === '/api/v3/protection/replace') {
        const body = await readBody(req, 512 * 1024);
        if (!replica || body.confirmation !== '替换旧账本' || body.expectedLedgerId !== replica.ledgerId || body.expectedStreamEpoch !== replica.streamEpoch) return send(res, 409, { error: '请确认当前旧账本后重试' });
        if (body.mode !== undefined && body.mode !== 'managed') return send(res, 400, { error: '保护方式无效' });
        const secretValue = randomBytes(32).toString('base64url');
        const envelope = (await createLedgerKeyEnvelope(newId(), secretValue)).envelope;
        if (!isLedgerKeyEnvelope(envelope) || envelope.ledgerId === replica.ledgerId) return send(res, 400, { error: '新账本密钥包无效' });
        await store.replaceReplica(user.username, session.id, { ledgerId: replica.ledgerId, streamEpoch: replica.streamEpoch }, envelope as unknown as JsonRecord, [], { mode: 'managed', sealedSecret: sealCustodySecret(getCustodyKey(), custodyScope, secretValue) });
        await log('info', 'replica_replaced', 'User replaced ledger and custody policy', { ip, username: user.username, detail: { mode: 'managed' } });
        return send(res, 200, await protectionResponse());
      }
      if (req.method === 'POST' && apiPath === '/api/v3/protection/initialize') {
        const body = await readBody(req, 512 * 1024);
        if (await store.getLedgerProtection(user.username)) return send(res, 200, await protectionResponse());
        if (replica) throw new ServerStoreError('ALREADY_BOUND', 409, '已有账本请使用保护设置接口');
        if (body.mode !== undefined && body.mode !== 'managed') return send(res, 400, { error: '保护方式无效' });
        const importing = body.envelope !== undefined || body.secret !== undefined;
        if (importing && (!isLedgerKeyEnvelope(body.envelope) || typeof body.secret !== 'string'
          || body.secret.length < 32 || body.secret.length > 256)) return send(res, 400, { error: '账本密钥包无效' });
        const secretValue = importing ? body.secret as string : randomBytes(32).toString('base64url');
        const envelope = importing ? body.envelope : (await createLedgerKeyEnvelope(newId(), secretValue)).envelope;
        if (importing) {
          try { await unlockLedgerKeyEnvelope(secretValue, envelope as unknown as LedgerKeyEnvelope); }
          catch { return send(res, 400, { error: '托管凭据无法解锁此账本' }); }
        }
        try {
          await store.setLedgerProtection(user.username, session.id, 0, { mode: 'managed', sealedSecret: sealCustodySecret(getCustodyKey(), custodyScope, secretValue) }, envelope as unknown as JsonRecord);
        } catch (error) {
          if (!(error instanceof ServerStoreError) || error.code !== 'PROTECTION_CHANGED') throw error;
        }
        return send(res, 200, await protectionResponse());
      }
      if (req.method === 'PUT' && apiPath === '/api/v3/protection') {
        const { mode, version, envelope, secret: secretValue, confirmation } = await readBody(req, 512 * 1024);
        if (!replica || !isLedgerKeyEnvelope(envelope) || envelope.ledgerId !== replica.ledgerId || !Number.isSafeInteger(version)
          || mode !== 'managed') return send(res, 400, { error: '保护设置无效' });
        if (confirmation !== '允许此服务器解密账本' || typeof secretValue !== 'string' || secretValue.length < 32 || secretValue.length > 256) return send(res, 400, { error: '请确认托管授权并提供有效密钥' });
        try { await unlockLedgerKeyEnvelope(secretValue, envelope as unknown as LedgerKeyEnvelope); }
        catch { return send(res, 400, { error: '托管凭据无法解锁此密钥包' }); }
        await store.setLedgerProtection(user.username, session.id, Number(version), { mode: 'managed', sealedSecret: sealCustodySecret(getCustodyKey(), custodyScope, secretValue) }, envelope);
        await log('info', 'ledger_protection_updated', 'Updated ledger custody policy', { username: user.username, ip, detail: { mode } });
        return send(res, 200, await protectionResponse());
      }

      if (req.method === 'GET' && apiPath === '/api/v3/replica/recovery') {
        const current = await store.getReplica(user.username, session.replicaId);
        if (!current) throw new ServerStoreError('REPLICA_UNBOUND', 409, '当前账号没有可恢复的个人账本');
        return send(res, 200, { current: { serverId, ...current },
          checkpoints: await store.listReplacementCheckpoints(user.username) });
      }
      if (req.method === 'POST' && apiPath === '/api/v3/replica/recovery/restore') {
        const { checkpointId, expectedLedgerId, expectedStreamEpoch, confirmation } = await readBody(req, 16 * 1024);
        if (confirmation !== '恢复旧账本' || typeof checkpointId !== 'string'
          || !/^checkpoint-[a-f0-9]{32}$/.test(checkpointId)
          || typeof expectedLedgerId !== 'string' || typeof expectedStreamEpoch !== 'string') {
          return send(res, 400, { code: 'INVALID_LEDGER_RECOVERY', error: '请确认恢复点和当前账本身份' });
        }
        const restored = await store.restoreReplacementCheckpoint(user.username, session.id,
          { ledgerId: expectedLedgerId, streamEpoch: expectedStreamEpoch }, checkpointId);
        await log('info', 'replica_restored', 'User restored an encrypted ledger checkpoint', {
          ip, username: user.username, detail: { checkpointId, ledgerId: restored.ledgerId },
        });
        return send(res, 200, { serverId, ledgerId: restored.ledgerId, replicaId: restored.replicaId,
          streamEpoch: restored.streamEpoch, headSeq: restored.headSeq });
      }
      if (req.method === 'POST' && apiPath === '/api/v3/replica/replace') {
        const { expectedLedgerId, expectedStreamEpoch, confirmation, envelope, commits, secret: secretValue } = await readBody(req, MAX_BODY_BYTES);
        if (confirmation !== '替换旧账本' || typeof expectedLedgerId !== 'string' || typeof expectedStreamEpoch !== 'string' || !isLedgerKeyEnvelope(envelope) || envelope.ledgerId === expectedLedgerId) {
          return send(res, 400, { code: 'INVALID_LEDGER_REPLACEMENT', error: '请明确确认旧账本并提供完整的新账本密钥和初始数据' });
        }
        const initial = initialEncryptedCommits(commits, String(envelope.ledgerId));
        if (typeof secretValue !== 'string' || secretValue.length < 32 || secretValue.length > 256) return send(res, 400, { error: '缺少账本托管密钥' });
        try { await unlockLedgerKeyEnvelope(secretValue, envelope as unknown as LedgerKeyEnvelope); }
        catch { return send(res, 400, { error: '托管凭据无法解锁此账本' }); }
        const bound = await store.replaceReplica(user.username, session.id, { ledgerId: expectedLedgerId, streamEpoch: expectedStreamEpoch }, envelope, initial,
          { mode: 'managed', sealedSecret: sealCustodySecret(getCustodyKey(), custodyScope, secretValue) });
        await log('info', 'replica_replaced', 'User replaced encrypted ledger', { ip, username: user.username, detail: { previousLedgerId: expectedLedgerId, ledgerId: bound.ledgerId } });
        return send(res, 200, { serverId, ledgerId: bound.ledgerId, replicaId: bound.replicaId, streamEpoch: bound.streamEpoch });
      }
      if (req.method === 'GET' && apiPath === '/api/v3/replica') {
        if (!replica) return send(res, 200, { serverId, bound: false, headSeq: 0,
          serverManagedReplication: false, capabilities: ['asset-cost-v2'] });
        const links = (await store.listNodeReplicationLinks(blobUsername))
          .filter((link) => link.ledgerId === replica.ledgerId)
          .map((link) => ({ peerNodeId: link.peerNodeId, localStreamEpoch: link.localStreamEpoch,
            peerStreamEpoch: link.peerStreamEpoch, enabled: link.enabled,
            lastSuccessAt: link.lastSuccessAt, lastError: link.lastError,
            inventoryMatchedAt: link.inventoryMatchedAt, inventoryIssue: link.inventoryIssue }));
        const groupMembers = await store.listReplicaGroupMembers(replica.replicaId);
        return send(res, 200, {
          serverId, bound: true, ledgerId: replica.ledgerId, replicaId: replica.replicaId,
          streamEpoch: replica.streamEpoch, headSeq: replica.headSeq, capabilities: ['asset-cost-v2'],
          // Preserve server-managed routing during bootstrap, outages and grant revocation.
          serverManagedReplication: links.length > 0 || groupMembers.length > 0,
          physical: await store.replicaPhysicalStatus(blobUsername, replica.ledgerId), links,
        });
      }
      if (req.method === 'GET' && apiPath === '/api/v4/ledger/browser-inventory') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        await store.assertLedgerAccess(user.username, 'read', session.replicaId);
        const inventory = await store.replicaInventory(blobUsername, replica.ledgerId, replica.replicaId);
        return send(res, 200, { serverId, replicaId: replica.replicaId,
          streamEpoch: replica.streamEpoch, ledgerId: replica.ledgerId,
          commitCount: inventory.commitCount, commitHash: inventory.commitHash,
          promisedBlobCount: inventory.promisedBlobCount, promisedBlobHash: inventory.promisedBlobHash,
          missingPromisedBlobCount: inventory.missingPromisedBlobCount,
          attachmentPromiseCurrent: inventory.attachmentPromiseCurrent });
      }
      if (req.method === 'POST' && apiPath === '/api/v3/replica/bind') {
        const { ledgerId } = await readBody(req, AUTH_BODY_BYTES);
        if (typeof ledgerId !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(ledgerId)) return send(res, 400, { code: 'INVALID_LEDGER_ID', error: 'invalid ledger id' });
        const bound = await store.bindReplica(user.username, ledgerId);
        await log('info', 'replica_bound', 'Bound sync account to ledger', { ip, username: user.username, detail: { ledgerId } });
        return send(res, 200, { ok: true, serverId, ledgerId: bound.ledgerId, replicaId: bound.replicaId, streamEpoch: bound.streamEpoch, headSeq: bound.headSeq });
      }
      if (req.method === 'GET' && apiPath === '/api/v3/key-envelope') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        return send(res, 200, { envelope: await store.getKeyEnvelope(user.username, replica.ledgerId,
          'account', session.replicaId) ?? null });
      }
      if (req.method === 'PUT' && apiPath === '/api/v3/key-envelope') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        const { envelope } = await readBody(req, 512 * 1024);
        if (!isLedgerKeyEnvelope(envelope) || envelope.ledgerId !== replica.ledgerId) return send(res, 400, { code: 'INVALID_KEY_ENVELOPE', error: 'invalid ledger key envelope' });
        const custody = await store.getLedgerProtection(user.username);
        if (custody?.mode === 'managed' && custody.sealedSecret) {
          try { await unlockLedgerKeyEnvelope(openCustodySecret(getCustodyKey(), custodyScope, custody.sealedSecret), envelope as unknown as LedgerKeyEnvelope); }
          catch { return send(res, 409, { error: '托管凭据不匹配，请通过保护设置更新密钥' }); }
        }
        await store.putKeyEnvelope(user.username, replica.ledgerId, String(envelope.keyringId),
          Number(envelope.generation), envelope, 'account', session.replicaId);
        await log('info', 'key_envelope_updated', 'Updated encrypted ledger key envelope', { ip, username: user.username, detail: { ledgerId: replica.ledgerId, generation: envelope.generation } });
        return send(res, 200, { ok: true, generation: envelope.generation });
      }
      if (req.method === 'POST' && apiPath === '/api/v3/blobs/status') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        const { blobIds } = await readBody(req, ADMIN_BODY_BYTES);
        if (!Array.isArray(blobIds) || blobIds.length > 500 || blobIds.some((value) => typeof value !== 'string')) return send(res, 400, { error: 'invalid blob ids' });
        const [objects, usage] = await Promise.all([blobStore.status(blobUsername, replica.ledgerId, blobIds as string[]), blobStore.usage(blobUsername, replica.ledgerId)]);
        return send(res, 200, { objects, usage });
      }
      if (req.method === 'GET' && apiPath === '/api/v3/blobs/usage') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        return send(res, 200, { usage: await blobStore.usage(blobUsername, replica.ledgerId) });
      }
      if (req.method === 'POST' && apiPath === '/api/v3/blobs/uploads') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        const { manifest } = await readBody(req, 2 * 1024 * 1024);
        const plan = await blobStore.beginUpload(blobUsername, replica.ledgerId, manifest);
        await log('info', plan.status === 'available' ? 'blob_deduplicated' : 'blob_upload_started', 'Encrypted attachment upload initialized', { ip, username: user.username, detail: { status: plan.status, chunks: plan.missingChunks.length } });
        return send(res, plan.status === 'available' ? 200 : 201, plan);
      }
      const uploadChunk = /^\/api\/v3\/blobs\/uploads\/([a-f0-9]{32})\/chunks\/(\d+)$/.exec(apiPath);
      if (req.method === 'PUT' && uploadChunk) {
        const chunk = await readBinaryBody(req);
        await blobStore.putChunk(blobUsername, uploadChunk[1]!, Number(uploadChunk[2]), chunk);
        await store.recordAccountTransfer(user.username, 'blob-upload', chunk.byteLength);
        return send(res, 200, { ok: true });
      }
      const uploadComplete = /^\/api\/v3\/blobs\/uploads\/([a-f0-9]{32})\/complete$/.exec(apiPath);
      if (req.method === 'POST' && uploadComplete) { const manifest = await blobStore.completeUpload(blobUsername, uploadComplete[1]!); if (replica && manifest.v === 2) await store.invalidateReplicaPhysicalStatus(blobUsername, replica.ledgerId); await log('info', 'blob_upload_completed', 'Encrypted attachment upload completed', { ip, username: user.username, detail: { chunks: manifest.chunkCount, bytes: manifest.cipherBytes } }); return send(res, 200, { ok: true, blobId: manifest.blobId }); }
      const blobManifest = /^\/api\/v3\/blobs\/([a-f0-9]{64})\/manifest$/.exec(apiPath);
      if (req.method === 'GET' && blobManifest) { if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first'); const manifest = await blobStore.manifest(blobUsername, replica.ledgerId, blobManifest[1]!); return manifest ? send(res, 200, { manifest }) : send(res, 404, { error: 'blob not found' }); }
      const blobChunk = /^\/api\/v3\/blobs\/([a-f0-9]{64})\/chunks\/(\d+)$/.exec(apiPath);
      if ((req.method === 'GET' || req.method === 'HEAD') && blobChunk) {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        const chunk = await blobStore.chunk(blobUsername, replica.ledgerId, blobChunk[1]!, Number(blobChunk[2]));
        if (!chunk) return send(res, 404, { error: 'blob chunk not found' });
        if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(chunk.byteLength) }); res.end(); return; }
        await store.recordAccountTransfer(user.username, 'blob-download', chunk.byteLength);
        return sendBinary(res, 200, chunk);
      }
      const blobRestore = /^\/api\/v3\/blobs\/([a-f0-9]{64})\/restore$/.exec(apiPath);
      if (req.method === 'POST' && blobRestore) { if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first'); const restored = await blobStore.restore(blobUsername, replica.ledgerId, blobRestore[1]!); if (restored) await store.invalidateReplicaPhysicalStatus(blobUsername, replica.ledgerId); return send(res, restored ? 200 : 404, restored ? { ok: true } : { error: 'blob not found in trash' }); }
      const blobObject = /^\/api\/v3\/blobs\/([a-f0-9]{64})$/.exec(apiPath);
      if (req.method === 'DELETE' && blobObject) { if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first'); const removed = await blobStore.remove(blobUsername, replica.ledgerId, blobObject[1]!); if (removed) await store.invalidateReplicaPhysicalStatus(blobUsername, replica.ledgerId); return send(res, 200, { ok: true, removed }); }

      if (req.method === 'GET' && apiPath === '/api/v3/backups') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        const requested = Number(url.searchParams.get('limit') ?? 100);
        const limit = Number.isSafeInteger(requested) ? Math.max(1, Math.min(500, requested)) : 100;
        return send(res, 200, { backups: await store.listBackupArchives(user.username, replica.ledgerId, limit,
          session.replicaId) });
      }
      if (req.method === 'POST' && apiPath === '/api/v3/backups') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        const { archive } = await readBody(req, 256 * 1024);
        if (!isRecord(archive)
          || typeof archive.archiveId !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(archive.archiveId)
          || typeof archive.blobId !== 'string' || !/^[a-f0-9]{64}$/.test(archive.blobId)
          || typeof archive.createdAt !== 'string' || !Number.isFinite(Date.parse(archive.createdAt))
          || (archive.reason !== 'auto' && archive.reason !== 'manual' && archive.reason !== 'pre-import')
          || (archive.kind !== 'portable' && archive.kind !== 'device')
          || typeof archive.label !== 'string' || archive.label.length > 160
          || !Number.isSafeInteger(archive.sizeBytes) || Number(archive.sizeBytes) < 128
          || (archive.sourceGeneration != null
            && (typeof archive.sourceGeneration !== 'string'
              || !/^[A-Za-z0-9:_-]{1,256}$/.test(archive.sourceGeneration)))) {
          return send(res, 400, { code: 'INVALID_BACKUP', error: 'invalid encrypted backup metadata' });
        }
        const manifest = await blobStore.manifest(blobUsername, replica.ledgerId, archive.blobId);
        if (!manifest || manifest.cipherBytes !== Number(archive.sizeBytes)) {
          return send(res, 409, { code: 'BACKUP_BLOB_MISSING', error: 'encrypted backup blob is missing or has a different size' });
        }
        const saved = await store.putBackupArchive(user.username, replica.ledgerId, {
          archiveId: archive.archiveId,
          blobId: archive.blobId,
          createdAt: archive.createdAt,
          reason: archive.reason,
          kind: archive.kind,
          label: archive.label,
          sizeBytes: Number(archive.sizeBytes),
          ...(archive.sourceGeneration ? { sourceGeneration: archive.sourceGeneration } : {}),
        }, session.replicaId);
        await log('info', 'backup_uploaded', 'Encrypted backup archive registered', {
          ip,
          username: user.username,
          detail: { archiveId: saved.archiveId, bytes: saved.sizeBytes, reason: saved.reason },
        });
        return send(res, 201, { backup: saved });
      }
      const backupObject = /^\/api\/v3\/backups\/([A-Za-z0-9_-]{16,160})$/.exec(apiPath);
      if (req.method === 'DELETE' && backupObject) {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        const removed = await store.removeBackupArchive(user.username, replica.ledgerId, backupObject[1]!,
          session.replicaId);
        if (!removed) return send(res, 404, { error: 'backup not found' });
        await blobStore.remove(blobUsername, replica.ledgerId, removed.blobId);
        await log('info', 'backup_deleted', 'Encrypted backup archive moved to trash', {
          ip,
          username: user.username,
          detail: { archiveId: removed.archiveId, bytes: removed.sizeBytes },
        });
        return send(res, 200, { ok: true });
      }

      if (req.method === 'GET' && apiPath === '/api/v3/commits') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        const after = Number(url.searchParams.get('after') ?? 0);
        const requested = Number(url.searchParams.get('limit') ?? 200);
        if (!Number.isSafeInteger(after) || after < 0) return send(res, 400, { error: 'invalid cursor' });
        const page = await store.listCommits(user.username, after, Number.isSafeInteger(requested) ? Math.max(1, Math.min(200, requested)) : 200,
          'account', session.replicaId);
        const payload = { ...page, commits: page.commits, serverId, replicaId: replica.replicaId,
          streamEpoch: replica.streamEpoch,
 };
        const transferBytes = Buffer.byteLength(JSON.stringify(payload));
        await store.recordAccountTransfer(user.username, 'commit-pull', transferBytes);
        await store.recordSyncEvent({
          operation: 'pull',
          outcome: 'ok',
          username: user.username,
          accountId: user.accountId,
          deviceName: session.deviceName,
          commitCount: page.commits.length,
          bytes: transferBytes,
          durationMs: Date.now() - requestStartedAt,
          requestId,
          ...(client ? { clientKind: client.kind, clientVersion: client.version, protocolVersion: client.protocol } : {}),
        });
        return send(res, 200, payload);
      }
      if (req.method === 'POST' && apiPath === '/api/v3/commits') {
        if (!replica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        const { commits, capabilities = [], requiredCapabilities = [] } = await readBody(req, MAX_BODY_BYTES);
        if (!Array.isArray(capabilities) || !Array.isArray(requiredCapabilities)
          || capabilities.length > 32 || requiredCapabilities.length > 32
          || [...capabilities, ...requiredCapabilities].some((value) => typeof value !== 'string' || value.length > 80)) return send(res, 400, { error: 'invalid capabilities' });
        if (!Array.isArray(commits) || commits.length > 100) return send(res, 400, { error: 'invalid commit batch' });
        const incoming: Omit<StoredCommit, 'seq' | 'cipherBytes' | 'createdAt'>[] = [];
        const batchIds = new Map<string, string>();
        for (const row of commits) {
          if (!isRecord(row) || typeof row.commitId !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(row.commitId) || row.ledgerId !== replica.ledgerId || typeof row.contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(row.contentHash) || !isRecord(row.encCommit) || row.encCommit.v !== 3 || typeof row.encCommit.keyId !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(row.encCommit.keyId) || typeof row.encCommit.iv !== 'string' || typeof row.encCommit.ct !== 'string' || row.encCommit.iv.length > 256 || row.encCommit.ct.length > MAX_BODY_BYTES) return send(res, 400, { code: 'INVALID_COMMIT', error: 'invalid encrypted commit' });
          const previous = batchIds.get(row.commitId);
          if (previous) return send(res, previous === row.contentHash ? 400 : 409, { code: previous === row.contentHash ? 'DUPLICATE_COMMIT_ID' : 'COMMIT_ID_COLLISION', error: `duplicate commit ${row.commitId}` });
          batchIds.set(row.commitId, row.contentHash);
          incoming.push({ commitId: row.commitId, ledgerId: row.ledgerId, contentHash: row.contentHash, encCommit: row.encCommit });
        }
        const result = await store.pushCommits(user.username, incoming, capabilities as string[], requiredCapabilities as string[],
          'account', session.replicaId);
        openSnapshots.schedule(user.username);
        if (result.assigned.length > 0) void nodeReplication.run().catch(() => undefined);
        const transferBytes = Buffer.byteLength(JSON.stringify({ commits, capabilities, requiredCapabilities }));
        await store.recordAccountTransfer(user.username, 'commit-push', transferBytes);
        if (result.assigned.length) await log('info', 'commits_pushed', 'Received encrypted commits', { ip, username: user.username, detail: { count: result.assigned.length, requestId } });
        await store.recordSyncEvent({
          operation: 'push',
          outcome: 'ok',
          username: user.username,
          accountId: user.accountId,
          deviceName: session.deviceName,
          commitCount: result.assigned.length,
          bytes: transferBytes,
          durationMs: Date.now() - requestStartedAt,
          requestId,
          ...(client ? { clientKind: client.kind, clientVersion: client.version, protocolVersion: client.protocol } : {}),
        });
        return send(res, 200, { assigned: result.assigned, headSeq: result.replica.headSeq, serverId, replicaId: result.replica.replicaId, streamEpoch: result.replica.streamEpoch });
      }
}
