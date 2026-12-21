import { createHash, createHmac, randomBytes, randomInt } from 'node:crypto';
import { normalizeSyncUsername } from '@zichan/core';
import { readBody, send } from '../http-util.js';
import { logRequestContext } from '../log-context.js';
import { parseStartupTiming } from '../startup-timing.js';
import { ServerStoreError } from '../store.js';
import {
  defaultUserNotificationPreferences,
  maskUserNotificationPreferences,
  mergeUserNotificationSecrets,
  parseUserNotificationPreferences,
  previewUserNotification,
  sendTestUserNotification,
  USER_NOTIFICATION_KINDS,
  type UserNotificationKind,
} from '../user-reports.js';
import type { AuthRouteRequest, SyncServerRouteContext } from './context.js';

export async function handleAccountProfileRoutes(request: AuthRouteRequest, ctx: SyncServerRouteContext): Promise<void> {
  const { req, res, apiPath, ip, requestId, auth, user, session, isAdmin } = request;
  const { store, blobStore, secret, browserSession, admin, log, allow, publicSession, accountEmailAvailable, renderConfiguredEmail, sendAccountMessage, sendTemplateEmail, userReportDeps } = ctx;
      if (req.method === 'GET' && apiPath === '/api/auth/me') {
        const replica = await store.getReplica(user.username, session.replicaId);
        const federatedIdentity = await store.federatedAccount(user.username);
        return send(res, 200, {
          username: user.username,
          loginUsername: await store.federatedSourceUsername(user.username) ?? user.username,
          displayName: user.displayName,
          role: auth.role,
          accountId: user.accountId,
          federatedIdentity: federatedIdentity ?? null,
          disabled: false,
          session: publicSession(session),
          ...(replica ? {
            ledgerId: replica.ledgerId,
            replicaId: replica.replicaId,
            streamEpoch: replica.streamEpoch,
          } : {}),
        });
      }
      if (req.method === 'PUT' && apiPath === '/api/auth/profile') {
        if (await store.federatedAccount(user.username)) return send(res, 403,
          { code: 'ISSUER_REQUIRED', error: '统一账号昵称请在创建账号的身份源节点修改' });
        const body = await readBody(req, 1024);
        const displayName = typeof body.displayName === 'string' ? body.displayName.trim().normalize('NFC') : '';
        if (!displayName || Array.from(displayName).length > 24 || /[\p{Cc}\p{Cf}]/u.test(displayName)) {
          return send(res, 400, { code: 'INVALID_DISPLAY_NAME', error: '昵称请填写 1 至 24 个字符，不能包含控制字符' });
        }
        await store.setDisplayName(user.username, displayName);
        return send(res, 200, { username: user.username, displayName });
      }
      if (req.method === 'POST' && apiPath === '/api/v4/sync-runs') {
        const runReplica = await store.getReplica(user.username, session.replicaId);
        if (!runReplica) throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind a ledger first');
        const body = await readBody(req, 2048);
        await store.recordAccountSyncRun(user.username, runReplica.replicaId, {
          runId: String(body.runId ?? ''),
          outcome: String(body.outcome ?? '') as 'converged' | 'partial' | 'failed',
          pulled: Number(body.pulled), pushed: Number(body.pushed),
          attachmentUploads: Number(body.attachmentUploads),
          attachmentDownloads: Number(body.attachmentDownloads),
          durationMs: Number(body.durationMs),
        });
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && apiPath === '/api/v4/diagnostics/ledger-open') {
        if (session.kind !== 'ledger') return send(res, 403, { error: 'ledger session required' });
        const body = await readBody(req, 8192);
        const timing = parseStartupTiming(body);
        if (!timing) return send(res, 400, { error: 'invalid startup timing' });
        if (!await allow(user.accountId, 'ledger-open-timing', 120, 24 * 60 * 60 * 1000)) {
          return send(res, 429, { error: 'too many startup timings' });
        }
        await store.recordStartupTiming(timing);
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && apiPath === '/api/auth/usage') {
        const currentReplica = await store.getReplica(user.username, session.replicaId);
        const [commits, attachments, transfer] = await Promise.all([
          store.commitUsage(user.username, session.replicaId),
          blobStore.usage(user.username, currentReplica?.ledgerId),
          store.accountTransfer(user.username),
        ]);
        res.setHeader('Cache-Control', 'no-store');
        return send(res, 200, { commits, attachments, transfer });
      }
      if (apiPath === '/api/auth/email' || apiPath.startsWith('/api/auth/email/')) res.setHeader('Cache-Control', 'no-store');
      if (apiPath === '/api/auth/email' || apiPath.startsWith('/api/auth/email/')) {
        if (await store.federatedAccount(user.username)) {
          if (req.method === 'GET' && apiPath === '/api/auth/email') {
            return send(res, 200, { federated: true, available: false, quotaNotifications: false });
          }
          return send(res, 403,
            { code: 'ISSUER_REQUIRED', error: '统一账号邮箱请在创建账号的身份源节点管理' });
        }
      }
      if (req.method === 'GET' && apiPath === '/api/auth/email') {
        return send(res, 200, { ...await store.accountEmail(user.username), available: accountEmailAvailable() });
      }
      if (req.method === 'PUT' && apiPath === '/api/auth/email') {
        const body = await readBody(req, 1024);
        const email = typeof body.email === 'string' ? normalizeSyncUsername(body.email) : '';
        if (email.length > 254 || !/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(email)) return send(res, 400, { code: 'INVALID_EMAIL', error: '请输入有效邮箱地址' });
        await store.bindAccountEmail(user.username, email);
        await log('info', 'account_email_bound', 'Account login email bound', { username: user.username });
        return send(res, 200, { ...await store.accountEmail(user.username), available: accountEmailAvailable() });
      }
      if (req.method === 'POST' && apiPath === '/api/auth/email/request') {
        const body = await readBody(req, 1024);
        const email = typeof body.email === 'string' ? normalizeSyncUsername(body.email) : '';
        if (email.length > 254 || !/^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(email)) return send(res, 400, { code: 'INVALID_EMAIL', error: '请输入有效邮箱地址' });
        if (!accountEmailAvailable()) return send(res, 503, { code: 'EMAIL_UNAVAILABLE', error: '服务器尚未配置可用的邮件发送渠道' });
        const code = randomInt(100_000_000).toString().padStart(8, '0');
        const hash = createHmac('sha256', secret).update(`${user.username}:${code}`).digest('hex');
        await store.startEmailVerification(user.username, email, hash);
        try {
          const rendered = renderConfiguredEmail('email_verify', {
            code,
            username: user.username,
            expiresMinutes: 10,
          });
          await sendAccountMessage(email, rendered.subject, rendered.text, rendered.html);
        } catch (error) {
          await store.clearPendingEmailVerification(user.username, hash);
          await log('warn', 'account_email_verification_send_failed', 'Account email verification delivery failed', { username: user.username, detail: { reason: error instanceof Error ? error.message : String(error) } });
          return send(res, 503, { code: 'EMAIL_SEND_FAILED', error: '邮件发送失败，请稍后重试' });
        }
        await log('info', 'account_email_verification_sent', 'Account email verification sent', { username: user.username });
        return send(res, 200, { pendingEmail: email, expiresInSeconds: 600 });
      }
      if (req.method === 'POST' && apiPath === '/api/auth/email/verify') {
        const body = await readBody(req, 1024);
        if (typeof body.code !== 'string' || !/^\d{8}$/.test(body.code)) return send(res, 400, { code: 'INVALID_EMAIL_CODE', error: '请输入邮件中的 8 位验证码' });
        const hash = createHmac('sha256', secret).update(`${user.username}:${body.code}`).digest('hex');
        await store.completeEmailVerification(user.username, hash);
        await log('info', 'account_email_verified', 'Account email verified', { username: user.username });
        const verified = await store.accountEmail(user.username);
        if (verified.email && accountEmailAvailable()) {
          const serverUrl = `${req.headers['x-forwarded-proto'] ?? 'http'}://${req.headers.host ?? ''}`;
          void sendTemplateEmail(verified.email, 'welcome', {
            username: user.username,
            serverUrl,
          }).catch((error) => log('warn', 'welcome_email_failed', 'Welcome email delivery failed', {
            username: user.username,
            detail: { reason: error instanceof Error ? error.message : String(error) },
          }));
        }
        return send(res, 200, verified);
      }
      if (req.method === 'PUT' && apiPath === '/api/auth/email/preferences') {
        const body = await readBody(req, 1024);
        if (typeof body.quotaNotifications !== 'boolean') return send(res, 400, { error: '通知开关无效' });
        await store.setQuotaEmailNotifications(user.username, body.quotaNotifications);
        return send(res, 200, await store.accountEmail(user.username));
      }
      if (req.method === 'DELETE' && apiPath === '/api/auth/email') {
        await store.removeAccountEmail(user.username);
        await log('info', 'account_email_removed', 'Account email removed', { username: user.username });
        return send(res, 200, await store.accountEmail(user.username));
      }
      if (apiPath === '/api/auth/notifications' || apiPath === '/api/auth/notifications/test' || apiPath === '/api/auth/notifications/preview') {
        res.setHeader('Cache-Control', 'no-store');
      }
      if (req.method === 'GET' && apiPath === '/api/auth/notifications') {
        const raw = await store.getNotificationSettings(user.username);
        const prefs = raw
          ? maskUserNotificationPreferences(parseUserNotificationPreferences(JSON.parse(raw)))
          : defaultUserNotificationPreferences();
        const emailInfo = await store.accountEmail(user.username);
        const protection = await store.getLedgerProtection(user.username);
        const deliveries = (await store.listNotificationDeliveries(user.username, 15)).map((row) => ({
          id: row.id,
          eventKey: row.eventKey,
          kind: row.kind,
          periodKey: row.periodKey,
          status: row.status,
          channels: JSON.parse(row.channelsJson) as unknown[],
          summary: row.summary,
          createdAt: row.createdAt,
        }));
        return send(res, 200, {
          preferences: prefs,
          emailAvailable: accountEmailAvailable(),
          emailVerified: Boolean(emailInfo.email && emailInfo.verifiedAt),
          email: emailInfo.email ?? null,
          custodyManaged: Boolean(protection?.mode === 'managed' && protection.sealedSecret),
          recentDeliveries: deliveries,
        });
      }
      if (req.method === 'PUT' && apiPath === '/api/auth/notifications') {
        const body = await readBody(req, 32 * 1024);
        const existingRaw = await store.getNotificationSettings(user.username);
        const existing = existingRaw ? parseUserNotificationPreferences(JSON.parse(existingRaw)) : undefined;
        let next;
        try {
          next = mergeUserNotificationSecrets(parseUserNotificationPreferences(body), existing);
        } catch (error) {
          return send(res, 400, { code: 'INVALID_NOTIFICATION_SETTINGS', error: error instanceof Error ? error.message : String(error) });
        }
        await store.saveNotificationSettings(user.username, JSON.stringify(next));
        await log('info', 'account_notifications_updated', 'Account notification settings updated', { username: user.username });
        const emailInfo = await store.accountEmail(user.username);
        const protection = await store.getLedgerProtection(user.username);
        return send(res, 200, {
          preferences: maskUserNotificationPreferences(next),
          emailAvailable: accountEmailAvailable(),
          emailVerified: Boolean(emailInfo.email && emailInfo.verifiedAt),
          email: emailInfo.email ?? null,
          custodyManaged: Boolean(protection?.mode === 'managed' && protection.sealedSecret),
        });
      }
      if (req.method === 'POST' && apiPath === '/api/auth/notifications/preview') {
        const body = await readBody(req, 4096);
        const kind = typeof body.kind === 'string' ? body.kind : 'monthly';
        if (!USER_NOTIFICATION_KINDS.includes(kind as UserNotificationKind)) {
          return send(res, 400, { code: 'INVALID_NOTIFICATION_KIND', error: '预览类型无效' });
        }
        try {
          const preview = await previewUserNotification(userReportDeps, user.username, kind as UserNotificationKind);
          return send(res, 200, preview);
        } catch (error) {
          if (error instanceof ServerStoreError) {
            return send(res, error.status, { code: error.code, error: error.message });
          }
          return send(res, 500, { code: 'NOTIFICATION_PREVIEW_FAILED', error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (req.method === 'POST' && apiPath === '/api/auth/notifications/test') {
        const body = await readBody(req, 4096);
        const kind = typeof body.kind === 'string' ? body.kind : 'monthly';
        if (!USER_NOTIFICATION_KINDS.includes(kind as UserNotificationKind)) {
          return send(res, 400, { code: 'INVALID_NOTIFICATION_KIND', error: '测试类型无效' });
        }
        try {
          const result = await sendTestUserNotification(userReportDeps, user.username, kind as UserNotificationKind);
          await log('info', 'account_notifications_tested', 'Account notification test sent', {
            username: user.username,
            detail: { kind, status: result.status },
          });
          return send(res, 200, result);
        } catch (error) {
          if (error instanceof ServerStoreError) {
            return send(res, error.status, { code: error.code, error: error.message });
          }
          return send(res, 500, { code: 'NOTIFICATION_TEST_FAILED', error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (isAdmin) {
        const context = logRequestContext.getStore();
        if (context) { context.actorId = user.accountId; context.role = auth.role; }
        if (auth.role === 'member') {
          await log('warn', 'admin_forbidden', 'Member attempted an administrative request', {
            ip,
            username: auth.user.username,
            status: 403,
            detail: { requestId },
          });
          return send(res, 403, { code: 'ADMIN_REQUIRED', error: 'administrator role required', requestId });
        }
        return await admin.handle(req, res, apiPath, {
          user: { username: user.username, accountId: user.accountId, disabled: user.disabled },
          session: { id: session.id, createdAt: session.createdAt, expiresAt: session.expiresAt, kind: session.kind },
          role: auth.role,
        }, requestId);
      }

      if (req.method === 'POST' && apiPath === '/api/auth/password-change/authorize') {
        const code = randomBytes(32).toString('base64url');
        const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
        await store.issueAccountRecovery(createHash('sha256').update(code).digest('hex'), expiresAt, session.id);
        return send(res, 200, { code, expiresAt });
      }

      if (req.method === 'GET' && apiPath === '/api/auth/devices') {
        return send(res, 200, { devices: (await store.listSessions(user.username)).map(publicSession), currentSessionId: session.id });
      }
      const revokeDevice = /^\/api\/auth\/devices\/([^/]+)\/revoke$/.exec(apiPath);
      if (req.method === 'POST' && revokeDevice) {
        const revoked = await store.revokeSession(revokeDevice[1]!, user.username);
        if (!revoked) return send(res, 404, { error: 'session not found' });
        await log('info', 'device_revoked', 'User revoked a sync device session', { ip, username: user.username, detail: { sessionId: revoked.id, deviceId: revoked.deviceId } });
        return send(res, 200, { device: publicSession(revoked) });
      }
      if (req.method === 'POST' && apiPath === '/api/auth/logout') {
        const cookieSession = browserSession.requested(req);
        await store.revokeSession(session.id, user.username);
        if (cookieSession) browserSession.write(req, res);
        await log('info', 'logout', 'Sync session logged out', { ip, username: user.username, detail: { sessionId: session.id } });
        return send(res, 200, { ok: true });
      }
}
