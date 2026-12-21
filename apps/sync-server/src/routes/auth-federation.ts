import { createHash, randomBytes } from 'node:crypto';
import * as opaque from '@serenity-kit/opaque';
import { normalizeSyncUsername } from '@zichan/core';
import { signFederatedCredential } from '../federated-credential.js';
import { createFederatedLoginIntent, decodeFederatedLoginIntent, encodeFederatedLoginIntent, verifyFederatedLoginIntent } from '../federated-login.js';
import { AUTH_BODY_BYTES, isRecord, readBody, send } from '../http-util.js';
import { loginFailure } from '../login-failure.js';
import { signedCall } from '../node-replication.js';
import { LEDGER_SESSION_ABSOLUTE_TTL_MS, LEDGER_SESSION_IDLE_TTL_MS, nowIso, OPAQUE_LOGIN_TTL_MS, OPAQUE_REGISTRATION_TTL_MS, opaqueHash, safeEqual, signToken, verifyToken } from '../server-helpers.js';
import { FEDERATED_ONLY_RECORD } from '../store.js';
import type { RouteRequest, SyncServerRouteContext } from './context.js';

export async function handleAuthFederationRoutes(request: RouteRequest, ctx: SyncServerRouteContext): Promise<void> {
  const { req, res, url, apiPath, ip } = request;
  const { store, serverId, basePath, secret, ownerSetupToken, origin, browserSession, mfa, getNodeIdentity, getOpaqueServerSetup, getOpaqueServerPublicKey, log, ledgerWebAccess, requireAdminMfa, publicSession, issueAccessToken, createRefreshToken, completeLogin, startupBundle, deviceIdentityOf, accountEmailAvailable, renderConfiguredEmail, sendAccountMessage, sendTemplateEmail } = ctx;
      if (req.method === 'GET' && apiPath === '/api/auth/federation/providers') {
        const links = await store.listNodeReplicationLinks();
        const peers = links.map((link) => ({ issuerNodeId: link.peerNodeId,
          issuerUrl: link.peerUrl, linkId: link.linkId, ledgerId: link.ledgerId }));
        return send(res, 200, { providers: peers });
      }
      if (req.method === 'GET' && apiPath === '/api/auth/federation/start') {
        if (!await ledgerWebAccess()) return send(res, 403,
          { code: 'LEDGER_WEB_ACCESS_DISABLED', error: '管理员已关闭通过本站网页记账' });
        const issuerNodeId = url.searchParams.get('issuer');
        const selectedLinkId = url.searchParams.get('link');
        const browserOrigin = origin.browserOrigin(req);
        if (!browserOrigin || !issuerNodeId) return send(res, 400, { error: '统一登录来源无效' });
        const links = (await store.listNodeReplicationLinks()).filter((link) => link.peerNodeId === issuerNodeId
          && (!selectedLinkId || link.linkId === selectedLinkId));
        if (links.length !== 1) return send(res, 409, { error: '统一登录节点不存在或账号不唯一' });
        const link = links[0]!;
        const callbackUrl = `${browserOrigin}${basePath}/api/auth/federation/callback`;
        const intent = createFederatedLoginIntent(getNodeIdentity(), issuerNodeId, link.grantId, callbackUrl);
        await store.createFederatedLoginState(intent.state, link.linkId);
        const secure = browserOrigin.startsWith('https://') ? '; Secure' : '';
        res.setHeader('Set-Cookie', `zichan_federation_state=${intent.state}; Path=${basePath || ''}/api/auth/federation; HttpOnly; SameSite=Lax; Max-Age=300${secure}`);
        const destination = new URL(`${link.peerUrl}/api/auth/federation/authorize`);
        destination.searchParams.set('request', encodeFederatedLoginIntent(intent));
        res.writeHead(302, { Location: destination.toString(), 'Cache-Control': 'no-store' });
        res.end();
        return;
      }
      if (req.method === 'GET' && apiPath === '/api/auth/federation/authorize') {
        const encoded = url.searchParams.get('request') ?? '';
        const intent = decodeFederatedLoginIntent(encoded);
        const grant = intent ? await store.getNodeReplicationGrant(intent.grantId) : undefined;
        if (!intent || !grant || grant.peerNodeId !== intent.targetNodeId || grant.revokedAt
          || grant.expiresAt <= nowIso() || !verifyFederatedLoginIntent(intent, grant.peerPublicKey, serverId, grant.grantId)) {
          return send(res, 403, { error: '统一登录目标未获授权或请求已过期' });
        }
        const refreshToken = browserSession.read(req);
        const sessionId = refreshToken?.split('.')[0];
        const session = sessionId ? await store.getSession(sessionId) : undefined;
        const account = session ? await store.getUser(session.username) : undefined;
        if (!refreshToken || !session || !account || account.disabled || session.revokedAt || session.expiresAt <= nowIso()
          || !safeEqual(session.refreshHash, opaqueHash(secret, refreshToken))) {
          const login = `${encodeURI(basePath)}/?federation=${encodeURIComponent(encoded)}`;
          res.writeHead(302, { Location: login, 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        const code = await store.issueFederatedLoginCode(grant.grantId, account.username, account.accountId, intent.state);
        const callback = new URL(intent.callbackUrl);
        callback.searchParams.set('state', intent.state);
        callback.searchParams.set('code', code);
        res.writeHead(302, { Location: callback.toString(), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        res.end();
        return;
      }
      if (req.method === 'GET' && apiPath === '/api/auth/federation/callback') {
        if (!await ledgerWebAccess()) return send(res, 403,
          { code: 'LEDGER_WEB_ACCESS_DISABLED', error: '管理员已关闭通过本站网页记账' });
        const state = url.searchParams.get('state') ?? '';
        const code = url.searchParams.get('code') ?? '';
        const stateCookie = (req.headers.cookie ?? '').split(';').map((part) => part.trim())
          .find((part) => part.startsWith('zichan_federation_state='))?.slice('zichan_federation_state='.length);
        if (!/^[A-Za-z0-9_-]{43}$/.test(state) || !/^[A-Za-z0-9_-]{43}$/.test(code) || stateCookie !== state) {
          return send(res, 403, { error: '统一登录状态无效' });
        }
        const linkId = await store.consumeFederatedLoginState(state);
        const link = linkId ? (await store.listNodeReplicationLinks()).find((item) => item.linkId === linkId) : undefined;
        if (!link) return send(res, 403, { error: '统一登录状态已过期或链路已停用' });
        const assertion = await signedCall(getNodeIdentity(), link, 'POST', '/api/v4/identity/exchange', JSON.stringify({ code, state }));
        const binding = await store.federatedAccount(link.username);
        if (assertion.issuerNodeId !== link.peerNodeId
          || typeof assertion.subjectAccountId !== 'string'
          || assertion.ledgerId !== link.ledgerId) {
          return send(res, 403, { error: '统一账号映射不匹配' });
        }
        if (!(binding?.issuerNodeId === link.peerNodeId
          && binding.subjectAccountId === assertion.subjectAccountId
          && binding.ledgerId === link.ledgerId)) {
          return send(res, 403, { error: '统一账号不属于当前账本' });
        }
        const memberUsername = link.username;
        const user = await store.getUser(memberUsername);
        if (!user || user.disabled) return send(res, 403, { error: '本地账号不可用' });
        const linkedReplica = await store.getReplicaForLedger(link.username, link.ledgerId);
        if (!linkedReplica || linkedReplica.ledgerId !== link.ledgerId) {
          return send(res, 409, { error: '统一登录账本副本已改变' });
        }
        const newSessionId = `session-${randomBytes(16).toString('hex')}`;
        const localRefreshToken = createRefreshToken(newSessionId);
        const localSession = await store.createSession({ expectedRegistrationRecord: user.opaqueRegistrationRecord,
          id: newSessionId, username: user.username, deviceId: `federated-${randomBytes(12).toString('hex')}`,
          deviceName: 'Federated Browser', refreshHash: opaqueHash(secret, localRefreshToken),
          expiresAt: new Date(Date.now() + LEDGER_SESSION_IDLE_TTL_MS).toISOString(), ip,
          replicaId: linkedReplica.replicaId });
        await store.noteLogin(user.username);
        browserSession.write(req, res, localRefreshToken, localSession.expiresAt);
        const sessionCookie = res.getHeader('Set-Cookie');
        res.setHeader('Set-Cookie', [String(sessionCookie),
          `zichan_federation_state=; Path=${basePath || ''}/api/auth/federation; HttpOnly; SameSite=Lax; Max-Age=0`]);
        await log('info', 'federated_login_success', 'Federated identity created a node-local session', {
          ip, username: user.username, detail: { issuerNodeId: link.peerNodeId, sessionId: newSessionId },
        });
        res.writeHead(303, { Location: `${encodeURI(basePath)}/`, 'Cache-Control': 'no-store' });
        res.end();
        return;
      }

      if (req.method === 'POST' && apiPath === '/api/auth/password-reset/email/request') {
        const body = await readBody(req, 1024);
        const username = typeof body.username === 'string' ? normalizeSyncUsername(body.username) : '';
        if (!/^[\p{L}\p{N}_.-]{2,64}$/u.test(username)) {
          return send(res, 400, { code: 'INVALID_USERNAME', error: '账号名无效' });
        }
        if (!accountEmailAvailable()) return send(res, 503,
          { code: 'EMAIL_UNAVAILABLE', error: '本站尚未配置账号找回邮件' });
        const code = randomBytes(32).toString('base64url');
        const codeHash = createHash('sha256').update(code).digest('hex');
        const issued = await store.issueEmailPasswordReset(username, codeHash,
          new Date(Date.now() + 15 * 60_000).toISOString());
        if (issued) {
          try {
            const rendered = renderConfiguredEmail('password_reset', {
              code,
              username,
              expiresMinutes: 15,
            });
            await sendAccountMessage(issued.email, rendered.subject, rendered.text, rendered.html);
          } catch (error) {
            await store.revokeEmailPasswordReset(issued.accountId, codeHash);
            await log('error', 'password_reset_email_failed', 'Password reset email delivery failed',
              { ip, username, detail: { error: String(error) } });
          }
        }
        res.setHeader('Cache-Control', 'no-store');
        return send(res, 200, { ok: true,
          message: '如果该账号已验证邮箱且未超过发送次数，重置码会发送到已验证邮箱。' });
      }
      if (req.method === 'POST' && (apiPath === '/api/auth/register/start' || apiPath === '/api/auth/password-reset/start')) {
        const resettingPassword = apiPath === '/api/auth/password-reset/start';
        const { username: rawUsername, displayName: rawDisplayName, registrationRequest, inviteCode, ownerSetupToken: suppliedSetup, initializeOwner, passwordResetCode } = await readBody(req, AUTH_BODY_BYTES);
        const username = typeof rawUsername === 'string' ? normalizeSyncUsername(rawUsername) : '';
        const displayName = typeof rawDisplayName === 'string' ? rawDisplayName.trim().normalize('NFC') : undefined;
        if (!/^[\p{L}\p{N}_.-]{2,64}$/u.test(username)
          || (rawDisplayName !== undefined && (typeof rawDisplayName !== 'string' || !displayName || Array.from(displayName).length > 24 || /[\p{Cc}\p{Cf}]/u.test(displayName)))
          || typeof registrationRequest !== 'string'
          || !registrationRequest
          || registrationRequest.length > AUTH_BODY_BYTES
          || (inviteCode != null && (typeof inviteCode !== 'string' || inviteCode.length > 256))) {
          return send(res, 400, { error: 'invalid registration fields' });
        }
        const normalizedInvite = typeof inviteCode === 'string' ? inviteCode : undefined;
        let passwordResetHash: string | undefined;
        if (resettingPassword) {
          if (typeof passwordResetCode !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(passwordResetCode)) return send(res, 403, { code: 'INVALID_PASSWORD_RESET', error: '重置码无效、已使用或已过期' });
          passwordResetHash = createHash('sha256').update(passwordResetCode).digest('hex');
          await store.assertPasswordReset(username, passwordResetHash);
        }
        const webSetup = initializeOwner === true;
        if (webSetup && (req.headers['x-zichan-session'] !== 'admin-cookie' || !browserSession.requested(req))) {
          return send(res, 403, { code: 'SESSION_ORIGIN_REJECTED', error: 'owner initialization requires the same-origin management page' });
        }
        const claimOwner = webSetup || suppliedSetup !== undefined;
        if (!webSetup && claimOwner && (typeof suppliedSetup !== 'string' || !safeEqual(suppliedSetup, ownerSetupToken))) {
          return send(res, 403, { code: 'INVALID_OWNER_SETUP', error: 'invalid owner setup secret' });
        }
        if (!resettingPassword) {
          if (!claimOwner && !await ledgerWebAccess()) return send(res, 403,
            { code: 'LEDGER_WEB_ACCESS_DISABLED', error: '管理员已关闭通过本站网页记账' });
          const group = !claimOwner ? await store.serverSyncGroup() : undefined;
          if (group?.role === 'member') {
            const checked = await signedCall(getNodeIdentity(), { peerUrl: group.mainUrl,
              peerPublicKey: group.mainPublicKey, grantId: group.groupId },
            'POST', '/api/v4/group/account/check', JSON.stringify({ username,
              ...(normalizedInvite ? { inviteCode: normalizedInvite } : {}) }));
            if (checked.groupId !== group.groupId || checked.serverId !== group.mainNodeId
              || checked.available !== true || !isRecord(checked.registrationPolicy)) {
              return send(res, 409, { code: 'GROUP_REGISTRATION_REJECTED', error: '主节点未核准账号注册' });
            }
            await store.applyJoinedRegistrationPolicy(group.mainNodeId,
              checked.registrationPolicy.mode as 'open' | 'invite' | 'closed',
              Number(checked.registrationPolicy.revision));
          }
          await store.assertRegistrationAllowed(normalizedInvite, claimOwner);
          if (await store.getUser(username) || await store.federatedPasswordCredential(username)) {
            return send(res, 409, { code: 'USER_EXISTS', error: 'user exists' });
          }
        }
        let registrationResponse: string;
        const registrationSetup = opaque.server.createSetup();
        try {
          registrationResponse = opaque.server.createRegistrationResponse({
            serverSetup: registrationSetup,
            userIdentifier: username,
            registrationRequest,
          }).registrationResponse;
        } catch {
          return send(res, 400, { error: 'invalid registration request' });
        }
        const expiresAt = Date.now() + OPAQUE_REGISTRATION_TTL_MS;
        const registrationToken = signToken(secret, {
          purpose: resettingPassword ? 'opaque-password-reset' : 'opaque-registration',
          ...(passwordResetHash ? { passwordResetHash } : {}),
          ...(claimOwner ? { claimOwner: true } : {}),
          ...(webSetup ? { ownerSetupOrigin: req.headers.origin } : {}),
          username,
          ...(displayName && !resettingPassword ? { displayName } : {}),
          ...(normalizedInvite ? { inviteCode: normalizedInvite } : {}),
          exp: expiresAt,
        });
        await store.savePendingOpaqueSetup(createHash('sha256').update(registrationToken).digest('hex'),
          username, registrationSetup, new Date(expiresAt).toISOString());
        return send(res, 200, {
          registrationResponse,
          registrationToken,
          serverId,
          serverPublicKey: getOpaqueServerPublicKey(),
          credentialServerPublicKey: opaque.server.getPublicKey(registrationSetup),
        });
      }
      if (req.method === 'POST' && (apiPath === '/api/auth/register/finish' || apiPath === '/api/auth/password-reset/finish')) {
        const resettingPassword = apiPath === '/api/auth/password-reset/finish';
        const { registrationToken, registrationRecord } = await readBody(req, AUTH_BODY_BYTES);
        const claims = typeof registrationToken === 'string' ? verifyToken(secret, registrationToken) : null;
        if (claims?.purpose !== (resettingPassword ? 'opaque-password-reset' : 'opaque-registration')
          || typeof claims.username !== 'string'
          || typeof registrationRecord !== 'string'
          || !registrationRecord
          || registrationRecord.length > AUTH_BODY_BYTES) {
          return send(res, 400, { error: 'invalid registration completion' });
        }
        if (claims.ownerSetupOrigin && (req.headers.origin !== claims.ownerSetupOrigin
          || req.headers['x-zichan-session'] !== 'admin-cookie' || !browserSession.requested(req))) {
          return send(res, 403, { code: 'SESSION_ORIGIN_REJECTED', error: 'owner initialization origin changed' });
        }
        const registrationSetup = await store.consumePendingOpaqueSetup(
          createHash('sha256').update(registrationToken as string).digest('hex'), claims.username);
        if (!registrationSetup) return send(res, 409,
          { code: 'REGISTRATION_EXPIRED', error: '注册或改密流程已过期，请重新开始' });
        if (resettingPassword) {
          if (typeof claims.passwordResetHash !== 'string') return send(res, 400, { error: 'invalid password reset completion' });
          await store.completePasswordReset(claims.username, claims.passwordResetHash,
            registrationRecord, registrationSetup);
          if (accountEmailAvailable()) {
            void store.accountEmail(claims.username).then(async (acctEmail) => {
              if (!acctEmail.email || !acctEmail.verifiedAt) return;
              await sendTemplateEmail(acctEmail.email, 'password_changed', {
                username: claims.username,
                ip: ip || '未知',
                time: new Date().toISOString().replace('T', ' ').slice(0, 19),
              }, { tone: 'warning' });
            }).catch((error) => log('warn', 'password_changed_email_failed', 'Password changed email delivery failed', {
              username: claims.username,
              detail: { reason: error instanceof Error ? error.message : String(error) },
            }));
          }
          res.setHeader('Cache-Control', 'no-store');
          return send(res, 200, { ok: true, serverId, role: await store.roleForUser(claims.username) });
        }
        const group = claims.claimOwner === true ? undefined : await store.serverSyncGroup();
        let groupAccountId: string | undefined;
        if (group?.role === 'member') {
          groupAccountId = `account-${randomBytes(16).toString('hex')}`;
          const bundle = { v: 1 as const, ledgerId: group.groupId,
            issuerNodeId: serverId, subjectAccountId: groupAccountId,
            username: claims.username, displayName: claims.displayName ?? claims.username,
            registrationRecord, serverSetup: registrationSetup,
            disabled: false, revision: 1 };
          const accepted = await signedCall(getNodeIdentity(), { peerUrl: group.mainUrl,
            peerPublicKey: group.mainPublicKey, grantId: group.groupId },
          'POST', '/api/v4/group/account', JSON.stringify({ bundle,
            issuerSignature: signFederatedCredential(getNodeIdentity(), bundle),
            ...(claims.inviteCode ? { inviteCode: claims.inviteCode } : {}) }));
          if (accepted.groupId !== group.groupId || accepted.serverId !== group.mainNodeId
            || accepted.issuerNodeId !== serverId || accepted.subjectAccountId !== groupAccountId
            || accepted.username !== claims.username) {
            return send(res, 409, { code: 'GROUP_REGISTRATION_REJECTED', error: '主节点账号确认无效' });
          }
        }
        const registration = await store.register(claims.username, registrationRecord, claims.inviteCode,
          claims.claimOwner === true, claims.displayName, registrationSetup, groupAccountId);
        await log('info', 'register_success', 'Registered sync user', {
          ip,
          username: claims.username,
          detail: { role: registration.role },
        });
        return send(res, 200, { ok: true, serverId, role: registration.role });
      }
      if (req.method === 'POST' && apiPath === '/api/auth/login/start') {
        const { username: rawUsername, startLoginRequest, sessionContext } = await readBody(req, AUTH_BODY_BYTES);
        const identifier = typeof rawUsername === 'string' ? normalizeSyncUsername(rawUsername) : '';
        const isEmail = identifier.length <= 254 && /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(identifier);
        if ((!/^[\p{L}\p{N}_.-]{2,64}$/u.test(identifier) && !isEmail)
          || typeof startLoginRequest !== 'string'
          || !startLoginRequest
          || startLoginRequest.length > AUTH_BODY_BYTES) {
          return send(res, 400, { error: 'invalid login fields' });
        }
        const username = isEmail ? await store.usernameForEmail(identifier) ?? identifier : identifier;
        const localUser = await store.getUser(username);
        const federatedCredential = sessionContext === 'ledger' || !localUser
          ? await store.federatedPasswordCredential(username) : undefined;
        const user = federatedCredential
          ? await store.getUser(federatedCredential.localUsername) : localUser;
        const loginRecord = federatedCredential
          ? federatedCredential.disabled ? undefined : federatedCredential.registrationRecord
          : user?.opaqueRegistrationRecord === FEDERATED_ONLY_RECORD
            ? undefined : user?.opaqueRegistrationRecord;
        const credentialServerId = federatedCredential?.issuerNodeId ?? serverId;
        const credentialSetup = federatedCredential?.serverSetup
          ?? (user ? await store.opaqueSetupForUser(user.username) : undefined) ?? getOpaqueServerSetup();
        let login: ReturnType<typeof opaque.server.startLogin>;
        try {
          login = opaque.server.startLogin({
            serverSetup: credentialSetup,
            registrationRecord: loginRecord,
            startLoginRequest,
            userIdentifier: username,
            identifiers: { client: username, server: credentialServerId },
          });
        } catch {
          return send(res, 400, { error: 'invalid login request' });
        }
        const loginState = await store.createOpaqueLoginState(
          user?.username ?? username,
          JSON.stringify({ state: login.serverLoginState,
            credentialHash: createHash('sha256').update(loginRecord ?? '').digest('hex'),
            clientIdentifier: username, serverIdentifier: credentialServerId,
            ...(isEmail ? { loginEmail: identifier } : {}),
            federated: Boolean(federatedCredential) }),
          ip,
          new Date(Date.now() + OPAQUE_LOGIN_TTL_MS).toISOString(),
        );
        return send(res, 200, {
          loginId: loginState.id,
          loginResponse: login.loginResponse,
          serverId,
          serverPublicKey: getOpaqueServerPublicKey(),
          credentialServerPublicKey: opaque.server.getPublicKey(credentialSetup),
          credentialServerId,
          credentialClientId: username,
        });
      }
      if (req.method === 'POST' && apiPath === '/api/auth/login/finish') {
        // Validate the transport up front: a cross-site management login is refused here, before
        // a second-factor challenge is even created. The session itself is written later, once
        // every factor has been proven.
        void browserSession.requested(req);
        const { loginId, finishLoginRequest, deviceId, deviceName } = await readBody(req, AUTH_BODY_BYTES);
        const consumed = typeof loginId === 'string'
          ? await store.consumeOpaqueLoginState(loginId)
          : { state: undefined, reason: 'invalid_state_id' as const };
        const loginState = consumed.state;
        const user = loginState ? await store.getUser(loginState.username) : undefined;
        let authenticated = false;
        let failureReason: string = consumed.reason ?? 'invalid_proof';
        if (loginState && typeof finishLoginRequest === 'string' && finishLoginRequest.length <= AUTH_BODY_BYTES) {
          try {
            const stored = JSON.parse(loginState.serverLoginState) as {
              state: string; credentialHash: string; clientIdentifier?: string;
              serverIdentifier?: string; federated?: boolean; loginEmail?: string;
            };
            // Reject every unproven exchange identically, including dummy records
            // for unknown accounts. Credential-change detail is safe only after
            // the client has proved knowledge of the credential used at start.
            opaque.server.finishLogin({
              serverLoginState: stored.state,
              finishLoginRequest,
              identifiers: { client: stored.clientIdentifier ?? loginState.username,
                server: stored.serverIdentifier ?? serverId },
            });
            if (!user) throw new Error('invalid proof');
            if (stored.loginEmail && await store.usernameForEmail(stored.loginEmail) !== loginState.username) {
              failureReason = 'credentials_changed';
              throw new Error('login email changed');
            }
            const credential = stored.federated && stored.clientIdentifier
              ? await store.federatedPasswordCredential(stored.clientIdentifier) : undefined;
            const currentRecord = credential && credential.localUsername === loginState.username
              && !credential.disabled ? credential.registrationRecord
              : stored.federated ? undefined : user?.opaqueRegistrationRecord;
            if (!currentRecord || stored.credentialHash !== createHash('sha256').update(currentRecord).digest('hex')) {
              failureReason = 'credentials_changed';
              throw new Error('credentials changed');
            }
            authenticated = true;
          } catch {
            authenticated = false;
          }
        } else if (loginState) {
          failureReason = 'invalid_finish_request';
        }
        if (!authenticated || !user) {
          const failure = loginFailure(failureReason);
          await log('warn', 'login_failed', 'Login failed', { ip, username: loginState?.username,
            status: failure.status, detail: { reason: failureReason, reasonCode: failure.code,
              ...(loginState ? { startIp: loginState.ip, finishIp: ip } : {}) } });
          return send(res, failure.status, { code: failure.code, error: failure.error });
        }
        if (user.disabled) {
          await log('warn', 'login_disabled', 'Disabled sync user attempted login', { ip, username: user.username, status: 403 });
          return send(res, 403, { error: 'user disabled' });
        }
        const identity = deviceIdentityOf({ deviceId, deviceName });
        if (!identity) return send(res, 400, { error: 'invalid device identity' });

        if (loginState && loginState.ip !== ip) await log('info', 'login_source_changed', 'Login source changed during password verification', {
          ip, username: user.username, detail: { startIp: loginState.ip, finishIp: ip },
        });
        const adminContext = req.headers['x-zichan-session'] === 'admin-cookie';
        // Second factor. The password is only half the proof for a management account, so a
        // session is not created yet: the console gets a short-lived challenge to answer.
        if (await mfa.requiredFor(user.username, { manage: adminContext, policy: requireAdminMfa() })) {
          const enrollment = await mfa.status(user.username);
          if (!enrollment.enabled) {
            await log('warn', 'login_mfa_enrollment_required', 'Administrator without MFA was refused at login', { ip, username: user.username, status: 403 });
            return send(res, 403, {
              code: 'MFA_ENROLLMENT_REQUIRED',
              error: '服务器要求管理员启用两步验证。请先在可信环境完成绑定，或由所有者暂时关闭该要求',
            });
          }
          const challenge = await mfa.createChallenge(user.username, adminContext, ip);
          await log('info', 'login_mfa_challenge', 'Password accepted, second factor requested', { ip, username: user.username });
          return send(res, 200, { mfaRequired: true, methods: ['totp'], ...challenge });
        }

        return send(res, 200, await completeLogin({
          user,
          deviceId: identity.deviceId,
          deviceName: identity.deviceName,
          ip,
          adminContext,
          request: req,
          response: res,
        }));
      }
      if (req.method === 'POST' && apiPath === '/api/auth/login/mfa') {
        const body = await readBody(req, AUTH_BODY_BYTES);
        const { challenge, code } = body;
        if (typeof challenge !== 'string' || typeof code !== 'string' || !code.trim()) {
          return send(res, 400, { error: 'invalid second factor request' });
        }
        const identity = deviceIdentityOf(body);
        if (!identity) return send(res, 400, { error: 'invalid device identity' });
        // The factor only guards management logins, so the console context is required here too.
        const adminContext = req.headers['x-zichan-session'] === 'admin-cookie';
        if (!adminContext) {
          return send(res, 400, { code: 'MFA_ADMIN_CONTEXT_REQUIRED', error: '两步验证只用于管理后台登录' });
        }
        const result = await mfa.verifyChallenge(challenge, code, adminContext);
        if (!result.ok) {
          const status = result.reason === 'expired' ? 410 : result.reason === 'consumed' ? 409 : result.reason === 'attempts' ? 429 : 401;
          await log('warn', 'login_mfa_failed', 'Second factor rejected', { ip, status, detail: { reason: result.reason ?? 'invalid' } });
          return send(res, status, {
            code: `MFA_${String(result.reason ?? 'invalid').toUpperCase()}`,
            error: '两步验证未通过，请重新核对验证码或使用恢复码',
          });
        }
        const user = await store.getUser(result.username ?? '');
        if (!user || user.disabled) {
          await log('warn', 'login_disabled', 'Disabled sync user attempted login', { ip, username: result.username, status: 403 });
          return send(res, 403, { error: 'user disabled' });
        }
        await log('info', 'login_mfa_success', 'Second factor accepted', { ip, username: user.username, detail: { method: result.method } });
        return send(res, 200, await completeLogin({
          user,
          deviceId: identity.deviceId,
          deviceName: identity.deviceName,
          ip,
          adminContext,
          request: req,
          response: res,
        }));
      }
      if (req.method === 'POST' && apiPath === '/api/auth/refresh') {
        const cookieSession = browserSession.requested(req);
        const body = await readBody(req, AUTH_BODY_BYTES);
        if (cookieSession && body.refreshToken !== undefined) return send(res, 400, { code: 'MIXED_SESSION_TRANSPORT', error: 'cookie sessions do not accept body tokens' });
        const refreshToken = cookieSession ? browserSession.read(req) : body.refreshToken;
        const sessionId = typeof refreshToken === 'string' ? refreshToken.split('.')[0] ?? '' : '';
        const session = sessionId ? await store.getSession(sessionId) : undefined;
        const user = session ? await store.getUser(session.username) : undefined;
        const suppliedHash = typeof refreshToken === 'string' ? opaqueHash(secret, refreshToken) : '';
        if (!session || !user || user.disabled || session.revokedAt || session.expiresAt <= nowIso()
          || !safeEqual(session.refreshHash, suppliedHash)) {
          const reason = !refreshToken ? 'cookie_missing_or_ambiguous' : !session ? 'session_missing'
            : !user ? 'user_missing' : user.disabled ? 'user_disabled' : session.revokedAt ? 'session_revoked'
              : session.expiresAt <= nowIso() ? 'session_expired' : 'refresh_mismatch';
          await log('warn', 'refresh_failed', 'Session refresh failed', { ip, username: user?.username, status: 401, detail: { reason } });
          // A stale refresh response may arrive after a newer login or refresh.
          // Clearing the cookie here would erase that newer, valid session.
          return send(res, 401, { code: 'SESSION_REFRESH_REQUIRED', error: '登录会话已失效，请重新登录' });
        }
        if (session.kind !== 'admin' && !await ledgerWebAccess()) return send(res, 403,
          { code: 'LEDGER_WEB_ACCESS_DISABLED', error: '管理员已关闭通过本站网页记账' });
        const nextRefreshToken = createRefreshToken(session.id);
        const nextExpiresAt = session.kind === 'ledger' ? new Date(Math.min(
          Date.now() + LEDGER_SESSION_IDLE_TTL_MS,
          Date.parse(session.createdAt) + LEDGER_SESSION_ABSOLUTE_TTL_MS,
        )).toISOString() : undefined;
        const rotated = await store.rotateSessionRefresh(session.id, session.refreshHash, opaqueHash(secret, nextRefreshToken), ip, nextExpiresAt);
        if (!rotated) return send(res, 401, { error: 'refresh token already used' });
        const replica = await store.getReplica(user.username, rotated.replicaId);
        if (cookieSession) browserSession.write(req, res, nextRefreshToken, rotated.kind === 'ledger' ? rotated.expiresAt : undefined);
        return send(res, 200, {
          ...issueAccessToken(rotated),
          ...await startupBundle(user, rotated),
          accountId: user.accountId,
          ...(cookieSession ? { sessionTransport: 'cookie' } : { refreshToken: nextRefreshToken }),
          session: publicSession(rotated),
          role: await store.roleForUser(user.username),
          ...(replica ? { ledgerId: replica.ledgerId, replicaId: replica.replicaId,
            streamEpoch: replica.streamEpoch } : {}),
        });
      }

      // Logout must still clear the HttpOnly cookie after an access token expires.
      if (req.method === 'POST' && apiPath === '/api/auth/logout' && browserSession.requested(req)) {
        const refreshToken = browserSession.read(req);
        const sessionId = refreshToken?.split('.')[0];
        const current = sessionId ? await store.getSession(sessionId) : undefined;
        if (current && refreshToken && safeEqual(current.refreshHash, opaqueHash(secret, refreshToken))) {
          await store.revokeSession(current.id, current.username);
          await log('info', 'logout', 'Browser session logged out', { ip, username: current.username, detail: { sessionId: current.id } });
        }
        browserSession.write(req, res);
        return send(res, 200, { ok: true });
      }
}
