import { isLedgerKeyEnvelope, unlockLedgerKeyEnvelope, type LedgerKeyEnvelope } from '@zichan/core';
import { parseFederatedCredential, signFederatedCredential, verifyFederatedCredential } from '../federated-credential.js';
import { isRecord, readBinaryBody, readBody, send } from '../http-util.js';
import { sealCustodySecret } from '../key-custody.js';
import { verifyNodeSignature } from '../node-identity.js';
import { normalizeNodePeerUrl } from '../node-replication.js';
import { signNodeResponse, verifyNodeRequest, type NodeRequestProof } from '../node-request-auth.js';
import type { RouteRequest, SyncServerRouteContext } from './context.js';

export async function handleGroupReplicationRoutes(request: RouteRequest, ctx: SyncServerRouteContext): Promise<void> {
  const { req, res, url, apiPath } = request;
  const { store, serverId, getNodeIdentity, getCustodyKey, getOpaqueServerSetup, allow } = ctx;
      if (apiPath === '/api/v4/group/join' && req.method === 'POST') {
        const body = await readBody(req, 4096);
        if (typeof body.token !== 'string' || typeof body.nodeId !== 'string'
          || typeof body.publicKey !== 'string' || typeof body.nodeUrl !== 'string'
          || typeof body.signature !== 'string') {
          return send(res, 400, { code: 'INVALID_GROUP_JOIN', error: '同步组加入参数无效' });
        }
        const nodeUrl = normalizeNodePeerUrl(body.nodeUrl);
        if (!verifyNodeSignature(body.publicKey, Buffer.from(JSON.stringify([
          body.token, body.nodeId, body.publicKey, nodeUrl])), body.signature)) {
          return send(res, 403, { code: 'INVALID_GROUP_JOIN', error: '节点签名身份无效' });
        }
        const accepted = await store.acceptServerSyncGroupMember(body.token,
          { nodeId: body.nodeId, publicKey: body.publicKey, nodeUrl });
        const signature = getNodeIdentity().sign(Buffer.from(JSON.stringify([accepted.group, accepted.member])));
        return send(res, 201, { ...accepted, signature });
      }
      if ((apiPath === '/api/v4/group/catalog' && req.method === 'GET')
        || (apiPath === '/api/v4/group/accounts' && req.method === 'GET')
        || (apiPath === '/api/v4/group/announce' && req.method === 'POST')
        || (apiPath === '/api/v4/group/account' && req.method === 'POST')
        || (apiPath === '/api/v4/group/account/check' && req.method === 'POST')) {
        const group = await store.serverSyncGroup();
        if (!group || group.role !== 'main') return send(res, 409,
          { code: 'GROUP_MAIN_REQUIRED', error: '本站不是同步组主节点' });
        const bytes = req.method === 'POST' ? await readBinaryBody(req, 64 * 1024) : new Uint8Array();
        let proof: NodeRequestProof | undefined;
        const rawProof = req.headers['x-zichan-node-proof'];
        if (typeof rawProof === 'string' && rawProof.length <= 2048) {
          try { proof = JSON.parse(rawProof) as NodeRequestProof; } catch { /* Reject below. */ }
        }
        const member = proof && (await store.serverSyncGroupMembers())
          .find((item) => item.nodeId === proof.nodeId);
        if (!proof || !member || member.nodeId === serverId || proof.grantId !== group.groupId
          || !verifyNodeRequest(proof, member.publicKey, req.method ?? 'GET',
            `${apiPath}${url.search}`, bytes)
          || !await store.consumeServerSyncGroupNonce(group.groupId, member.nodeId, proof.nonce)) {
          return send(res, 403, { code: 'GROUP_NODE_REJECTED', error: '同步组节点身份无效' });
        }
        const groupRate = await allow(`group:${member.nodeId}`, 'group-node', 6_000, 60_000);
        if (!groupRate.allowed) return send(res, 429,
          { code: 'GROUP_NODE_RATE_LIMIT', error: '节点目录请求过于频繁' });
        const signedGroupJson = (value: unknown, status = 200) => {
          res.setHeader('X-Zichan-Node-Response', signNodeResponse(getNodeIdentity(),
            proof.nonce, Buffer.from(JSON.stringify(value))));
          return send(res, status, value);
        };
        if (apiPath === '/api/v4/group/catalog') {
          const policy = await store.localRegistrationPolicy();
          const catalog = await store.groupLedgerCatalog(url.searchParams.get('after') ?? '',
            Number(url.searchParams.get('limit') ?? 50), member.nodeId, member.publicKey);
          return signedGroupJson({ groupId: group.groupId, serverId,
            members: await store.serverSyncGroupMembers(), registrationPolicy: policy, ...catalog });
        }
        if (apiPath === '/api/v4/group/accounts') {
          const after = url.searchParams.get('after') ?? '';
          const limit = Number(url.searchParams.get('limit') ?? 50);
          if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || after.length > 300) {
            return send(res, 400, { code: 'INVALID_GROUP_PAGE', error: '账号目录分页参数无效' });
          }
          const rows = await store.groupAccountRows(after, limit + 1);
          const selected = rows.slice(0, limit);
          const accounts = [];
          for (const row of selected) {
            if (row.issuerNodeId === serverId) {
              const bundle = { v: 1 as const, ledgerId: group.groupId,
                issuerNodeId: serverId, subjectAccountId: row.subjectAccountId,
                username: row.user.username, displayName: row.user.displayName,
                registrationRecord: row.user.opaqueRegistrationRecord,
                serverSetup: await store.opaqueSetupForUser(row.user.username) ?? getOpaqueServerSetup(),
                disabled: row.user.disabled,
                revision: row.user.revision };
              accounts.push({ bundle, issuerSignature: signFederatedCredential(getNodeIdentity(), bundle) });
            } else {
              const relayed = await store.relayedCredential(group.groupId,
                row.issuerNodeId, row.subjectAccountId);
              if (relayed) accounts.push({ bundle: relayed.bundle, issuerSignature: relayed.signature });
            }
          }
          return signedGroupJson({ groupId: group.groupId, serverId,
            members: await store.serverSyncGroupMembers(),
            registrationPolicy: await store.localRegistrationPolicy(), accounts,
            next: selected.at(-1)?.key ?? after, hasMore: rows.length > limit });
        }
        if (apiPath === '/api/v4/group/account/check') {
          let body: unknown;
          try { body = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { /* Reject below. */ }
          if (!isRecord(body) || typeof body.username !== 'string'
            || !/^[\p{L}\p{N}_.-]{2,64}$/u.test(body.username)
            || body.inviteCode !== undefined && typeof body.inviteCode !== 'string') {
            return send(res, 400, { code: 'INVALID_GROUP_ACCOUNT', error: '账号注册信息无效' });
          }
          await store.assertGroupUsernameAvailable(body.username, body.inviteCode);
          return signedGroupJson({ groupId: group.groupId, serverId,
            registrationPolicy: await store.localRegistrationPolicy(), available: true });
        }
        if (apiPath === '/api/v4/group/account') {
          let body: unknown;
          try { body = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { /* Reject below. */ }
          if (!isRecord(body) || typeof body.issuerSignature !== 'string'
            || body.inviteCode !== undefined && typeof body.inviteCode !== 'string'
            || body.preExistingAt !== undefined && typeof body.preExistingAt !== 'string') {
            return send(res, 400, { code: 'INVALID_GROUP_ACCOUNT', error: '账号凭据无效' });
          }
          let bundle;
          try { bundle = parseFederatedCredential(body.bundle); }
          catch { return send(res, 400, { code: 'INVALID_GROUP_ACCOUNT', error: '账号凭据格式无效' }); }
          if (bundle.ledgerId !== group.groupId || bundle.issuerNodeId !== member.nodeId) {
            return send(res, 403, { code: 'INVALID_GROUP_ACCOUNT', error: '账号签发节点不匹配' });
          }
          const username = await store.acceptGroupAccount(bundle, body.issuerSignature,
            member.publicKey, body.inviteCode, body.preExistingAt);
          return signedGroupJson({ groupId: group.groupId, serverId,
            issuerNodeId: bundle.issuerNodeId, subjectAccountId: bundle.subjectAccountId,
            username: bundle.username, localUsername: username });
        }
        let body: unknown;
        try { body = JSON.parse(Buffer.from(bytes).toString('utf8')); }
        catch { return send(res, 400, { code: 'INVALID_GROUP_ANNOUNCEMENT', error: '账本登记格式无效' }); }
        if (!isRecord(body) || typeof body.ledgerId !== 'string'
          || typeof body.replicaId !== 'string' || typeof body.streamEpoch !== 'string'
          || typeof body.grantId !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(body.ledgerId)
          || !/^[A-Za-z0-9_-]{8,160}$/.test(body.replicaId)
          || !/^[A-Za-z0-9_-]{8,160}$/.test(body.streamEpoch)
          || !/^[A-Za-z0-9_-]{16,160}$/.test(body.grantId)
          || !isLedgerKeyEnvelope(body.envelope) || body.envelope.ledgerId !== body.ledgerId
          || !isRecord(body.protection)
          || body.protection.mode !== 'managed'
          || (typeof body.protection.secret !== 'string'
            || !body.protection.secret)
          || typeof body.issuerSignature !== 'string') {
          return send(res, 400, { code: 'INVALID_GROUP_ANNOUNCEMENT', error: '账本登记参数无效' });
        }
        let bundle;
        try { bundle = parseFederatedCredential(body.bundle); }
        catch { return send(res, 400, { code: 'INVALID_GROUP_CREDENTIAL', error: '账号凭据无效' }); }
        if (bundle.ledgerId !== body.ledgerId || bundle.issuerNodeId !== member.nodeId
          || !verifyFederatedCredential(bundle, body.issuerSignature, member.publicKey)) {
          return send(res, 403, { code: 'INVALID_GROUP_CREDENTIAL', error: '账本账号签发身份无效' });
        }
        const existing = (await store.listReplicaSlots()).find((item) => item.ledgerId === body.ledgerId);
        if (!existing) {
          await store.provisionFederatedReplica({ issuerNodeId: member.nodeId,
            subjectAccountId: bundle.subjectAccountId, ledgerId: body.ledgerId,
            envelope: body.envelope, peerUrl: member.nodeUrl, peerNodeId: member.nodeId,
            peerPublicKey: member.publicKey, peerReplicaId: body.replicaId,
            peerStreamEpoch: body.streamEpoch, grantId: body.grantId });
        } else {
          const bound = await store.federatedAccount(existing.username);
          const link = (await store.listNodeReplicationLinks(existing.username)).find((item) =>
            item.ledgerId === body.ledgerId && item.peerNodeId === member.nodeId);
          if (bound?.issuerNodeId !== member.nodeId
            || bound.subjectAccountId !== bundle.subjectAccountId || !link
            || link.peerReplicaId !== body.replicaId || link.peerStreamEpoch !== body.streamEpoch) {
            return send(res, 409, { code: 'GROUP_LEDGER_COLLISION', error: '账本 ID 已由另一副本占用' });
          }
          if (link.grantId !== body.grantId) await store.renewNodeReplicationLink(
            existing.username, link.linkId, body.grantId, member.nodeId,
            member.publicKey, body.replicaId, body.streamEpoch);
        }
        const owner = (await store.listReplicaSlots()).find((item) => item.ledgerId === body.ledgerId)!;
        const replica = await store.getReplica(owner.username);
        if (!replica) throw new Error('同步组账本副本丢失');
        let sealedProtection: string | null = null;
        if (body.protection.mode === 'managed') {
          await unlockLedgerKeyEnvelope(body.protection.secret as string,
            body.envelope as unknown as LedgerKeyEnvelope);
          sealedProtection = sealCustodySecret(getCustodyKey(),
            `${serverId}:${bundle.subjectAccountId}`, body.protection.secret as string);
        }
        await store.importFederatedLedgerProtection(owner.username, member.nodeId,
          body.ledgerId, 'managed', sealedProtection!);
        await store.importFederatedPasswordCredential({ localUsername: owner.username,
          sourceUsername: bundle.username, displayName: bundle.displayName,
          issuerNodeId: member.nodeId, subjectAccountId: bundle.subjectAccountId,
          registrationRecord: bundle.registrationRecord, serverSetup: bundle.serverSetup,
          disabled: bundle.disabled, sourceRevision: bundle.revision });
        await store.saveRelayedCredential(bundle, body.issuerSignature, member.publicKey);
        const grant = await store.ensureGroupNodeReplicationGrant(group.groupId, owner.username,
          member.nodeId, member.publicKey, replica.replicaId);
        return signedGroupJson({ groupId: group.groupId, serverId,
          ledgerId: body.ledgerId, replicaId: replica.replicaId,
          streamEpoch: replica.streamEpoch, grantId: grant.grantId });
      }
}
