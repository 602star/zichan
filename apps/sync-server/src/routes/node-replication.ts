import { isLedgerKeyEnvelope } from '@zichan/core';
import { decodeBlobPack, encodeBlobPack, MAX_BLOB_PACK_CHUNK_BYTES, MAX_BLOB_PACK_OBJECTS } from '../blob-pack.js';
import type { BlobReplicaState } from '../blob-store.js';
import { signFederatedCredential, verifyFederatedCredential } from '../federated-credential.js';
import { isRecord, MAX_BODY_BYTES, readBinaryBody, send, sendBinary } from '../http-util.js';
import { openCustodySecret } from '../key-custody.js';
import { signNodeResponse, verifyNodeRequest, type NodeRequestProof } from '../node-request-auth.js';
import { assessReplicaGroupHealth, buildReplicaGroupDirectory, parseNodeReplicaHealthReport } from '../replica-group-health.js';
import { assessReplicaReadiness } from '../replica-readiness.js';
import { initialEncryptedCommits, nowIso } from '../server-helpers.js';
import type { JsonRecord, StoredCommit } from '../store.js';
import type { RouteRequest, SyncServerRouteContext } from './context.js';

export async function handleNodeReplicationRoutes(request: RouteRequest, ctx: SyncServerRouteContext): Promise<void> {
  const { req, res, url, apiPath, ip } = request;
  const { store, blobStore, serverId, getNodeIdentity, getCustodyKey, getOpaqueServerSetup, log, allow } = ctx;
      const nodeBlobChunk = /^\/api\/v4\/replication\/blobs\/([a-f0-9]{64})\/chunks\/(\d+)$/.exec(apiPath);
      const nodeUploadChunk = /^\/api\/v4\/replication\/blobs\/uploads\/([a-f0-9]{32})\/chunks\/(\d+)$/.exec(apiPath);
      const nodeUploadComplete = /^\/api\/v4\/replication\/blobs\/uploads\/([a-f0-9]{32})\/complete$/.exec(apiPath);
      const nodePromisePage = /^\/api\/v4\/replication\/attachment-promise\/uploads\/([a-f0-9]{32})\/pages$/.exec(apiPath);
      const nodePromiseComplete = /^\/api\/v4\/replication\/attachment-promise\/uploads\/([a-f0-9]{32})\/complete$/.exec(apiPath);
      const nodeRoute = (apiPath === '/api/v4/replication/commits' && (req.method === 'GET' || req.method === 'POST'))
        || (apiPath === '/api/v4/identity/exchange' && req.method === 'POST')
        || (apiPath === '/api/v4/replication/key-envelope' && (req.method === 'GET' || req.method === 'POST'))
        || (apiPath === '/api/v4/replication/account-identity' && req.method === 'GET')
        || (apiPath === '/api/v4/replication/account-credential' && req.method === 'GET')
        || (apiPath === '/api/v4/replication/account-directory' && req.method === 'GET')
        || (apiPath === '/api/v4/replication/account-protection' && req.method === 'GET')
        || (apiPath === '/api/v4/replication/inventory' && req.method === 'GET')
        || (apiPath === '/api/v4/replication/health-report' && req.method === 'POST')
        || (apiPath === '/api/v4/replication/group-state' && req.method === 'GET')
        || (apiPath === '/api/v4/replication/group-policy' && req.method === 'GET')
        || (apiPath === '/api/v4/replication/member-status' && req.method === 'GET')
        || (apiPath === '/api/v4/replication/revoke' && req.method === 'POST')
        || (apiPath === '/api/v4/replication/attachment-promise' && req.method === 'GET')
        || (apiPath === '/api/v4/replication/attachment-promise/uploads' && req.method === 'POST')
        || (nodePromisePage && req.method === 'POST') || (nodePromiseComplete && req.method === 'POST')
        || (apiPath === '/api/v4/replication/blobs' && req.method === 'GET')
        || (apiPath === '/api/v4/replication/blobs/states' && (req.method === 'GET' || req.method === 'POST'))
        || (apiPath === '/api/v4/replication/blobs/status' && req.method === 'POST')
        || (apiPath === '/api/v4/replication/blobs/pack' && req.method === 'POST')
        || (apiPath === '/api/v4/replication/blobs/pack/read' && req.method === 'GET')
        || (apiPath === '/api/v4/replication/blobs/uploads' && req.method === 'POST')
        || (nodeBlobChunk && req.method === 'GET') || (nodeUploadChunk && req.method === 'PUT')
        || (nodeUploadComplete && req.method === 'POST');
      if (nodeRoute) {
        const requestBytes = req.method === 'POST' || req.method === 'PUT' ? await readBinaryBody(req, MAX_BODY_BYTES) : new Uint8Array();
        const rawProof = req.headers['x-zichan-node-proof'];
        let proof: NodeRequestProof | undefined;
        if (typeof rawProof === 'string' && rawProof.length <= 2048) {
          try { proof = JSON.parse(rawProof) as NodeRequestProof; } catch { /* Refuse malformed proof below. */ }
        }
        if (!proof || typeof proof.grantId !== 'string' || typeof proof.nodeId !== 'string'
          || typeof proof.signature !== 'string' || typeof proof.nonce !== 'string'
          || typeof proof.issuedAt !== 'string' || typeof proof.bodySha256 !== 'string') {
          return send(res, 401, { code: 'NODE_AUTH_REQUIRED', error: 'node authorization required' });
        }
        const signedJson = (result: unknown, status = 200) => {
          res.setHeader('X-Zichan-Node-Response', signNodeResponse(getNodeIdentity(), proof.nonce, Buffer.from(JSON.stringify(result))));
          return send(res, status, result);
        };
        const revocationRequest = apiPath === '/api/v4/replication/revoke' && req.method === 'POST';
        const memberStatusRequest = apiPath === '/api/v4/replication/member-status' && req.method === 'GET';
        const historicalRequest = revocationRequest || memberStatusRequest;
        const grant = await store.getNodeReplicationGrant(proof.grantId, historicalRequest);
        const replica = grant ? await store.getReplicaForLedger(grant.username, grant.ledgerId) : undefined;
        if (!grant || !replica || grant.ledgerId !== replica.ledgerId || grant.peerNodeId !== proof.nodeId
          || !historicalRequest && (grant.revokedAt || grant.expiresAt <= nowIso())
          || !verifyNodeRequest(proof, grant.peerPublicKey, req.method ?? 'GET', `${apiPath}${url.search}`, requestBytes)
          || !await (historicalRequest
            ? store.consumeNodeRevocationNonce(grant.grantId, proof.nonce, proof.nodeId)
            : store.consumeNodeReplicationNonce(grant.grantId, proof.nonce, proof.nodeId))) {
          if (!grant && !historicalRequest) {
            const oldGrant = await store.getNodeReplicationGrant(proof.grantId, true);
            const oldReplica = oldGrant ? await store.getReplicaForLedger(oldGrant.username, oldGrant.ledgerId) : undefined;
            const member = oldReplica && (await store.listReplicaGroupMembers(oldReplica.replicaId))
              .find((item) => item.nodeId === proof.nodeId && item.publicKey === oldGrant?.peerPublicKey);
            if (oldGrant && oldReplica && member?.retiredAt && oldGrant.peerNodeId === proof.nodeId
              && verifyNodeRequest(proof, oldGrant.peerPublicKey, req.method ?? 'GET', `${apiPath}${url.search}`, requestBytes)
              && await store.consumeNodeRevocationNonce(oldGrant.grantId, proof.nonce, proof.nodeId)) {
              return signedJson({ code: 'REPLICA_MEMBER_RETIRED', serverId,
                replicaId: oldReplica.replicaId, streamEpoch: oldReplica.streamEpoch,
                ledgerId: oldGrant.ledgerId, grantId: oldGrant.grantId,
                retiredNodeId: proof.nodeId, retiredAt: member.retiredAt }, 410);
            }
          }
          return send(res, 403, { code: 'NODE_AUTH_REJECTED', error: 'node authorization rejected' });
        }
        const grantRate = await allow(`grant:${grant.grantId}`, 'node-grant', 6_000, 60_000);
        if (!grantRate.allowed) {
          res.setHeader('Retry-After', String(grantRate.retryAfterSeconds));
          await log('warn', 'node_grant_rate_limited', 'Node grant request rate limited', {
            ip, status: 429, detail: { grantId: grant.grantId, peerNodeId: proof.nodeId },
          });
          return send(res, 429, { error: 'rate limited, slow down' });
        }
        if (!revocationRequest && req.method !== 'GET'
          && await store.replicaRetirement(replica.replicaId)) {
          return signedJson({ code: 'REPLICA_RETIRED', error: '本节点已移出副本组，禁止继续写入' }, 409);
        }
        if (revocationRequest) {
          if (Buffer.from(requestBytes).toString('utf8') !== '{}') {
            return send(res, 400, { code: 'INVALID_REVOCATION', error: 'invalid revocation request' });
          }
          await store.revokeNodeReplicationGrant(grant.username, grant.grantId);
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            grantId: grant.grantId, revoked: true });
        }
        if (memberStatusRequest) {
          const member = (await store.listReplicaGroupMembers(replica.replicaId))
            .find((item) => item.nodeId === proof.nodeId && item.publicKey === grant.peerPublicKey);
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            ledgerId: grant.ledgerId, grantId: grant.grantId,
            retiredNodeId: proof.nodeId, retiredAt: member?.retiredAt ?? null });
        }
        if (apiPath === '/api/v4/identity/exchange') {
          let body: unknown;
          try { body = JSON.parse(Buffer.from(requestBytes).toString('utf8')); } catch { /* Refuse below. */ }
          if (!isRecord(body) || typeof body.code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.code)
            || typeof body.state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.state)) {
            return send(res, 400, { error: 'invalid identity exchange' });
          }
          const redeemed = await store.consumeFederatedLoginCode(grant.grantId, body.code, body.state);
          if (!redeemed) return send(res, 403, { error: 'identity code expired or already used' });
          if (await store.federatedAccount(redeemed.username)) {
            return send(res, 403, { code: 'ISSUER_REQUIRED', error: '本节点不能替其他身份节点签发统一登录凭据' });
          }
          return signedJson({ issuerNodeId: serverId, subjectAccountId: redeemed.subjectAccountId,
            ledgerId: grant.ledgerId, username: redeemed.username });
        }
        if (apiPath === '/api/v4/replication/account-identity') {
          const account = await store.getUser(grant.username);
          if (!account) return send(res, 403, { error: 'issuer account missing' });
          const binding = await store.federatedAccount(account.username);
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            ledgerId: grant.ledgerId, issuerNodeId: binding?.issuerNodeId ?? serverId,
            subjectAccountId: binding?.subjectAccountId ?? account.accountId,
            username: await store.federatedSourceUsername(account.username) ?? account.username,
            disabled: account.disabled });
        }
        if (apiPath === '/api/v4/replication/group-policy') {
          const policy = await store.localRegistrationPolicy();
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            ledgerId: grant.ledgerId, registrationMode: policy.mode, revision: policy.revision });
        }
        if (apiPath === '/api/v4/replication/account-directory') {
          const account = await store.getUser(grant.username);
          if (!account || await store.federatedAccount(account.username)
            && (await store.serverSyncGroup())?.role !== 'main') return send(res, 403,
            { code: 'DIRECTORY_RELAY_REQUIRED', error: '账号目录必须由主节点提供' });
          for (const source of await store.pendingHubDirectoryUsers(grant.ledgerId)) {
            const bundle = { v: 1 as const, ledgerId: grant.ledgerId,
              issuerNodeId: serverId, subjectAccountId: source.accountId,
              username: source.username, displayName: source.displayName,
              registrationRecord: source.opaqueRegistrationRecord,
              serverSetup: await store.opaqueSetupForUser(source.username) ?? getOpaqueServerSetup(),
              disabled: source.disabled,
              revision: source.revision };
            await store.saveRelayedCredential(bundle, signFederatedCredential(getNodeIdentity(), bundle),
              getNodeIdentity().publicKey);
            await store.markHubDirectoryUserExported(grant.ledgerId, source.accountId, bundle.revision);
          }
          const page = await store.accountDirectoryPage(grant.ledgerId,
            Number(url.searchParams.get('after') ?? 0), Number(url.searchParams.get('limit') ?? 50));
          return signedJson({ serverId, replicaId: replica.replicaId,
            streamEpoch: replica.streamEpoch, ledgerId: grant.ledgerId, ...page });
        }
        if (apiPath === '/api/v4/replication/account-credential') {
          const primary = await store.getUser(grant.username);
          const primaryBinding = primary && await store.federatedAccount(primary.username);
          if (!primary || primaryBinding && (await store.serverSyncGroup())?.role !== 'main') {
            return send(res, 403, { code: 'ISSUER_REQUIRED', error: '账号原始身份节点不可用' });
          }
          const issuerNodeId = url.searchParams.get('issuerNodeId') ?? serverId;
          const subjectAccountId = url.searchParams.get('subjectAccountId') ?? primary.accountId;
          if (!/^[A-Za-z0-9_-]{8,128}$/.test(issuerNodeId)
            || !/^[A-Za-z0-9_-]{8,160}$/.test(subjectAccountId)) {
            return send(res, 400, { error: 'invalid account identity' });
          }
          const ownsLedger = issuerNodeId === (primaryBinding?.issuerNodeId ?? serverId)
            && subjectAccountId === (primaryBinding?.subjectAccountId ?? primary.accountId);
          if (!ownsLedger) return send(res, 403, { error: 'account is not bound to this ledger' });
          if (issuerNodeId !== serverId) {
            const relayed = await store.relayedCredential(grant.ledgerId, issuerNodeId, subjectAccountId);
            const pinned = (await store.listReplicaGroupMembers(replica.replicaId))
              .find((item) => item.nodeId === issuerNodeId && !item.retiredAt);
            const groupMember = (await store.serverSyncGroup())?.role === 'main'
              ? (await store.serverSyncGroupMembers()).find((item) => item.nodeId === issuerNodeId)
              : undefined;
            const issuerKey = pinned?.publicKey ?? groupMember?.publicKey;
            if (!relayed || !issuerKey || !verifyFederatedCredential(relayed.bundle,
              relayed.signature, issuerKey)) {
              return send(res, 404, { code: 'ISSUER_CREDENTIAL_PENDING', error: '成员身份节点凭据尚未上报中继' });
            }
            return signedJson({ serverId, replicaId: replica.replicaId,
              streamEpoch: replica.streamEpoch, ledgerId: grant.ledgerId,
              bundle: relayed.bundle, issuerSignature: relayed.signature });
          }
          const source = subjectAccountId === primary.accountId
            ? primary : await store.userByAccountId(subjectAccountId);
          if (!source || await store.federatedAccount(source.username)) {
            return send(res, 403, { code: 'ISSUER_REQUIRED', error: '账号凭据不属于此身份节点' });
          }
          const bundle = { v: 1 as const, ledgerId: grant.ledgerId,
            issuerNodeId: serverId, subjectAccountId,
            username: source.username, displayName: source.displayName,
            registrationRecord: source.opaqueRegistrationRecord,
            serverSetup: await store.opaqueSetupForUser(source.username) ?? getOpaqueServerSetup(),
            disabled: source.disabled,
            revision: source.revision };
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            ledgerId: grant.ledgerId, issuerNodeId: serverId, subjectAccountId,
            username: source.username, displayName: source.displayName,
            registrationRecord: source.opaqueRegistrationRecord,
            serverSetup: bundle.serverSetup, disabled: source.disabled,
            bundle, issuerSignature: signFederatedCredential(getNodeIdentity(), bundle) });
        }
        if (apiPath === '/api/v4/replication/account-protection') {
          const account = await store.getUser(grant.username);
          if (!account || await store.federatedAccount(account.username)
            && (await store.serverSyncGroup())?.role !== 'main') {
            return send(res, 403, { code: 'ISSUER_REQUIRED', error: '账本保护资料不属于此身份节点' });
          }
          const protection = await store.getLedgerProtection(account.username);
          const mode = protection?.mode === 'managed' ? protection.mode : null;
          const secretValue = mode === 'managed' && protection?.sealedSecret
            ? openCustodySecret(getCustodyKey(), `${serverId}:${account.accountId}`, protection.sealedSecret)
            : null;
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            ledgerId: grant.ledgerId, mode, secret: secretValue });
        }
        if (apiPath === '/api/v4/replication/inventory') {
          return signedJson(await store.replicaInventory(grant.username, grant.ledgerId, replica.replicaId));
        }
        if (apiPath === '/api/v4/replication/health-report' && req.method === 'POST') {
          if (requestBytes.byteLength > 16 * 1024) {
            return send(res, 413, { code: 'HEALTH_REPORT_TOO_LARGE', error: '节点健康报告过大' });
          }
          let body: unknown;
          try { body = JSON.parse(Buffer.from(requestBytes).toString('utf8')); } catch { /* Refuse below. */ }
          const report = parseNodeReplicaHealthReport(body, proof.nodeId, grant.ledgerId,
            replica.replicaId, replica.streamEpoch);
          if (!report) return send(res, 400, { code: 'INVALID_HEALTH_REPORT', error: '节点健康报告无效' });
          const acceptedAt = await store.recordNodeReplicaHealthReport(grant.grantId, proof.nodeId, report);
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            ledgerId: grant.ledgerId, acceptedAt });
        }
        if (apiPath === '/api/v4/replication/group-state' && req.method === 'GET') {
          const [inventory, physical, peers, links] = await Promise.all([
            store.replicaInventory(grant.username, grant.ledgerId, replica.replicaId),
            store.replicaPhysicalStatus(grant.username, grant.ledgerId),
            store.listReplicaGroupMembers(replica.replicaId),
            store.listNodeReplicationLinks(grant.username),
          ]);
          const activeLinks = (await Promise.all(links.map(async (link) =>
            await store.passiveGroupSourceLink(link) ? undefined : link)))
            .filter((link): link is NonNullable<typeof link> => Boolean(link));
          const localReadiness = assessReplicaReadiness({ inventory, physical,
            links: activeLinks.filter((link) => link.ledgerId === grant.ledgerId && link.enabled),
            verifiedLinkIds: new Set(), snapshotStable: true });
          const health = assessReplicaGroupHealth({ local: inventory, localReadiness,
            members: await store.listNodeGroupMemberReports(grant.username, grant.ledgerId) });
          const directory = buildReplicaGroupDirectory({ nodeId: serverId,
            publicKey: getNodeIdentity().publicKey, joinedAt: replica.createdAt }, peers);
          return signedJson({ serverId, replicaId: replica.replicaId,
            streamEpoch: replica.streamEpoch, ledgerId: grant.ledgerId, directory, health });
        }
        if (apiPath === '/api/v4/replication/attachment-promise' && req.method === 'GET') {
          const page = await store.attachmentPromisePage(grant.username,
            url.searchParams.get('after') ?? '', Number(url.searchParams.get('limit') ?? 2000), replica.replicaId);
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            ledgerId: grant.ledgerId, ...page, current: await store.attachmentPromiseIsCurrent(grant.username, replica.replicaId) });
        }
        if (apiPath === '/api/v4/replication/attachment-promise/uploads' && req.method === 'POST') {
          let body: unknown;
          try { body = JSON.parse(Buffer.from(requestBytes).toString('utf8')); } catch { /* Refuse below. */ }
          if (!isRecord(body) || !isRecord(body.catalog)) {
            return send(res, 400, { code: 'INVALID_ATTACHMENT_PROMISE', error: 'invalid attachment promise' });
          }
          const upload = await store.beginReplicatedAttachmentPromise(grant.username, proof.nodeId,
            body.catalog as unknown as { commitCount: number; commitHash: string; blobCount: number; blobHash: string },
            replica.replicaId);
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            ledgerId: grant.ledgerId, upload: upload ?? null });
        }
        if (nodePromisePage && req.method === 'POST') {
          let body: unknown;
          try { body = JSON.parse(Buffer.from(requestBytes).toString('utf8')); } catch { /* Refuse below. */ }
          if (!isRecord(body) || !Array.isArray(body.blobIds)) {
            return send(res, 400, { code: 'INVALID_ATTACHMENT_PROMISE_PAGE', error: 'invalid attachment promise page' });
          }
          const upload = await store.appendAttachmentPromisePage(grant.username,
            nodePromisePage[1]!, body.blobIds as string[], replica.replicaId, proof.nodeId);
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            ledgerId: grant.ledgerId, upload });
        }
        if (nodePromiseComplete && req.method === 'POST') {
          const catalog = await store.completeAttachmentPromise(grant.username,
            nodePromiseComplete[1]!, replica.replicaId, proof.nodeId);
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            ledgerId: grant.ledgerId, catalog });
        }
        if (apiPath === '/api/v4/replication/key-envelope') {
          if (req.method === 'GET') {
            return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
              ledgerId: grant.ledgerId, envelope: await store.getKeyEnvelope(grant.username, grant.ledgerId, 'node', replica.replicaId) ?? null });
          }
          const body = JSON.parse(Buffer.from(requestBytes).toString('utf8')) as JsonRecord;
          if (!isRecord(body) || !isLedgerKeyEnvelope(body.envelope) || body.envelope.ledgerId !== grant.ledgerId) {
            return send(res, 400, { error: 'invalid ledger key envelope' });
          }
          await store.putKeyEnvelope(grant.username, grant.ledgerId, String(body.envelope.keyringId), Number(body.envelope.generation), body.envelope, 'node', replica.replicaId);
          return signedJson({ ok: true, serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch });
        }
        if (req.method === 'GET' && apiPath === '/api/v4/replication/blobs') {
          const after = url.searchParams.get('after') ?? '';
          const requested = Number(url.searchParams.get('limit') ?? 20);
          if (after && !/^[a-f0-9]{64}$/.test(after) || !Number.isSafeInteger(requested) || requested < 1 || requested > 100) {
            return send(res, 400, { code: 'INVALID_CURSOR', error: 'invalid attachment cursor' });
          }
          return signedJson({ ledgerId: grant.ledgerId, serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            packV1: true, ...await blobStore.listPortableManifests(grant.username, grant.ledgerId, after, requested) });
        }
        if (apiPath === '/api/v4/replication/blobs/states') {
          if (req.method === 'GET') {
            const after = url.searchParams.get('after') ?? '';
            const requested = Number(url.searchParams.get('limit') ?? 20);
            if (after && !/^[a-f0-9]{64}$/.test(after) || !Number.isSafeInteger(requested) || requested < 1 || requested > 100) {
              return send(res, 400, { code: 'INVALID_CURSOR', error: 'invalid attachment state cursor' });
            }
            return signedJson({ ledgerId: grant.ledgerId, serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
              ...await blobStore.listReplicaStates(grant.username, grant.ledgerId, after, requested) });
          }
          let body: unknown;
          try { body = JSON.parse(Buffer.from(requestBytes).toString('utf8')); } catch { /* Refuse below. */ }
          if (!isRecord(body) || !Array.isArray(body.states) || body.states.length > 100) {
            return send(res, 400, { error: 'invalid attachment states' });
          }
          let changed = false;
          try {
            for (const value of body.states) {
              if (await blobStore.applyReplicaState(grant.username, grant.ledgerId, value as BlobReplicaState)) changed = true;
            }
          } finally {
            if (changed) await store.invalidateReplicaPhysicalStatus(grant.username, grant.ledgerId);
          }
          return signedJson({ ledgerId: grant.ledgerId, serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            accepted: body.states.length });
        }
        if (req.method === 'GET' && nodeBlobChunk) {
          const manifest = await blobStore.manifest(grant.username, grant.ledgerId, nodeBlobChunk[1]!);
          if (manifest?.v !== 2) return send(res, 404, { error: 'portable blob not found' });
          const chunk = await blobStore.chunk(grant.username, grant.ledgerId, nodeBlobChunk[1]!, Number(nodeBlobChunk[2]));
          if (!chunk) return send(res, 404, { error: 'blob chunk not found' });
          res.setHeader('X-Zichan-Node-Response', signNodeResponse(getNodeIdentity(), proof.nonce, chunk));
          return sendBinary(res, 200, chunk);
        }
        if (apiPath === '/api/v4/replication/blobs/status' && req.method === 'POST') {
          const body = JSON.parse(Buffer.from(requestBytes).toString('utf8')) as JsonRecord;
          if (!isRecord(body) || !Array.isArray(body.blobIds) || body.blobIds.length > 100
            || body.blobIds.some((id) => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))) {
            return send(res, 400, { error: 'invalid blob ids' });
          }
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            packV1: true, objects: await blobStore.status(grant.username, grant.ledgerId, body.blobIds as string[]) });
        }
        if (apiPath === '/api/v4/replication/blobs/pack' && req.method === 'POST') {
          let entries;
          try { entries = decodeBlobPack(requestBytes); }
          catch { return send(res, 400, { code: 'INVALID_BLOB_PACK', error: 'invalid encrypted attachment pack' }); }
          let changed = false;
          try {
            for (const entry of entries) {
              const plan = await blobStore.beginUpload(grant.username, grant.ledgerId, entry.manifest);
              if (plan.status === 'available') continue;
              if (!plan.uploadId) throw new Error('encrypted attachment pack upload session missing');
              if (plan.missingChunks.includes(0)) {
                await blobStore.putChunk(grant.username, plan.uploadId, 0, entry.chunk);
              }
              await blobStore.completeUpload(grant.username, plan.uploadId, 2);
              changed = true;
            }
          } finally {
            if (changed) await store.invalidateReplicaPhysicalStatus(grant.username, grant.ledgerId);
          }
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            ledgerId: grant.ledgerId, accepted: entries.map((entry) => entry.manifest.blobId) });
        }
        if (apiPath === '/api/v4/replication/blobs/pack/read' && req.method === 'GET') {
          const ids = url.searchParams.get('ids');
          const blobIds = ids?.split(',') ?? [];
          if (url.searchParams.size !== 1 || !ids || !blobIds.length
            || blobIds.length > MAX_BLOB_PACK_OBJECTS
            || blobIds.some((id) => !/^[a-f0-9]{64}$/.test(id))
            || new Set(blobIds).size !== blobIds.length) {
            return send(res, 400, { code: 'INVALID_BLOB_PACK_REQUEST', error: 'invalid encrypted attachment pack request' });
          }
          const states = await blobStore.status(grant.username, grant.ledgerId, blobIds);
          const entries = [];
          for (const blobId of blobIds) {
            if (states[blobId] !== 'available') return send(res, 409, { error: 'encrypted attachment is not available' });
            const manifest = await blobStore.manifest(grant.username, grant.ledgerId, blobId);
            if (manifest?.v !== 2 || manifest.chunkCount !== 1
              || manifest.cipherBytes > MAX_BLOB_PACK_CHUNK_BYTES) {
              return send(res, 409, { error: 'encrypted attachment cannot be packed' });
            }
            const chunk = await blobStore.chunk(grant.username, grant.ledgerId, blobId, 0);
            if (!chunk) return send(res, 409, { error: 'encrypted attachment chunk is not available' });
            entries.push({ manifest, chunk });
          }
          const pack = encodeBlobPack(entries);
          res.setHeader('X-Zichan-Node-Response', signNodeResponse(getNodeIdentity(), proof.nonce, pack));
          return sendBinary(res, 200, pack);
        }
        if (apiPath === '/api/v4/replication/blobs/uploads' && req.method === 'POST') {
          const body = JSON.parse(Buffer.from(requestBytes).toString('utf8')) as JsonRecord;
          if (!isRecord(body) || !isRecord(body.manifest) || body.manifest.v !== 2) return send(res, 400, { error: 'portable blob manifest required' });
          return signedJson({ serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            plan: await blobStore.beginUpload(grant.username, grant.ledgerId, body.manifest) });
        }
        if (req.method === 'PUT' && nodeUploadChunk) {
          await blobStore.putChunk(grant.username, nodeUploadChunk[1]!, Number(nodeUploadChunk[2]), requestBytes);
          return signedJson({ ok: true, serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch });
        }
        if (req.method === 'POST' && nodeUploadComplete) {
          const manifest = await blobStore.completeUpload(grant.username, nodeUploadComplete[1]!, 2);
          await store.invalidateReplicaPhysicalStatus(grant.username, grant.ledgerId);
          return signedJson({ ok: true, blobId: manifest.blobId, serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch });
        }
        if (req.method === 'GET') {
          const after = Number(url.searchParams.get('after') ?? 0);
          const requested = Number(url.searchParams.get('limit') ?? 200);
          if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(requested) || requested < 1 || requested > 200) {
            return send(res, 400, { code: 'INVALID_CURSOR', error: 'invalid replication cursor' });
          }
          const page = await store.listCommits(grant.username, after, requested, 'node', replica.replicaId);
          const selected: StoredCommit[] = [];
          let responseBytes = 0;
          for (const commit of page.commits) {
            const row = commit;
            const bytes = Buffer.byteLength(JSON.stringify(row));
            if (selected.length && responseBytes + bytes > 15 * 1024 * 1024) break;
            selected.push(row);
            responseBytes += bytes;
          }
          const result = { ledgerId: grant.ledgerId, serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch,
            requiredCapabilities: await store.listLedgerRequirements(grant.username, grant.ledgerId, replica.replicaId),
            commits: selected, headSeq: page.headSeq, nextSeq: selected.at(-1)?.seq ?? after,
            hasMore: (selected.at(-1)?.seq ?? after) < page.headSeq };
          return signedJson(result);
        }
        let body: JsonRecord;
        try {
          const parsed: unknown = JSON.parse(Buffer.from(requestBytes).toString('utf8'));
          if (!isRecord(parsed)) throw new Error('invalid payload');
          body = parsed;
        } catch { return send(res, 400, { code: 'INVALID_COMMIT', error: 'invalid replication batch' }); }
        const commits = initialEncryptedCommits(body.commits, grant.ledgerId, true);
        const requiredCapabilities = body.requiredCapabilities;
        if (!Array.isArray(requiredCapabilities) || requiredCapabilities.length > 32
          || requiredCapabilities.some((value) => typeof value !== 'string' || value.length > 80)) {
          return send(res, 400, { code: 'INVALID_CAPABILITY', error: 'invalid required capabilities' });
        }
        const pushed = await store.pushCommits(grant.username, commits, ['asset-cost-v2'], requiredCapabilities as string[], 'node', replica.replicaId);
        const result = { serverId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch, assigned: pushed.assigned, headSeq: pushed.replica.headSeq };
        return signedJson(result);
      }
}
