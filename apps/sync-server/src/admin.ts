import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pathParts, send } from './http-util.js';
import { jobOutcome } from './jobs.js';
import type { LedgerPreviewSession } from './ledger-preview.js';
import { ServerStoreError, type AdminJob, type AdminJobType, type JsonRecord } from './store.js';
import { createUpdater } from './updater.js';
import {
  escapeSpreadsheetCsvCell,
  JOB_OWNER_ONLY,
  maskChannelList,
  type AdminAuth,
  type AdminRouteContext,
  type AdminRouteRequest,
  type AdminRouterDeps,
} from './routes/admin/helpers.js';
import { handleAdminEmailRoutes } from './routes/admin/email-templates.js';
import { handleAdminOpsRoutes } from './routes/admin/ops-updates.js';
import { handleAdminMonitoringRoutes } from './routes/admin/monitoring.js';
import { handleAdminSettingsAuditRoutes } from './routes/admin/settings-audit.js';
import { handleAdminUsersInvitesRoutes } from './routes/admin/users-invites.js';

export { describeAudit } from './audit-description.js';
export { escapeSpreadsheetCsvCell, maskChannelList, type AdminRouterDeps };

export function createAdminRouter(deps: AdminRouterDeps) {
  const { store, blobStore, settings, metrics, jobs, log } = deps;
  const systemMonitor = deps.systemMonitor;
  const updater = createUpdater(deps.version, deps.dataDir);

  const accountLabel = async (accountId: string | null | undefined, cache: Map<string, string>): Promise<string> => {
    if (!accountId) return '';
    const cached = cache.get(accountId);
    if (cached) return cached;
    const user = await store.userByAccountId(accountId);
    const label = user ? user.username : accountId;
    cache.set(accountId, label);
    return label;
  };

  const handleRoute = async (req: IncomingMessage, res: ServerResponse, apiPath: string, auth: AdminAuth, requestId: string): Promise<void> => {
    const suffix = apiPath.slice('/api/admin'.length) || '/';
    const parts = pathParts(suffix);
    const search = new URL(req.url ?? '/', 'http://localhost').searchParams;

    const withIdempotency = async (
      req: IncomingMessage,
      res: ServerResponse,
      action: string,
      payload: unknown,
      run: () => Promise<{ status: number; body: JsonRecord }>,
    ): Promise<void> => {
      const rawKey = req.headers['idempotency-key'];
      const key = Array.isArray(rawKey) ? rawKey[0] : rawKey;
      if (!key) {
        const result = await run();
        send(res, result.status, result.body);
        return;
      }
      if (!/^[A-Za-z0-9._:-]{8,128}$/.test(key)) {
        send(res, 400, { code: 'INVALID_IDEMPOTENCY_KEY', error: '幂等键格式无效' });
        return;
      }
      const fingerprint = createHash('sha256').update(`${action}:${JSON.stringify(payload ?? {})}`).digest('hex');
      const claim = await store.claimIdempotency(key, fingerprint, auth.user.accountId);
      if (claim.state === 'mismatch') {
        send(res, 409, { code: 'IDEMPOTENCY_KEY_REUSED', error: '该幂等键曾用于不同的请求参数，已拒绝' });
        return;
      }
      if (claim.state === 'actor-mismatch') {
        send(res, 409, { code: 'IDEMPOTENCY_ACTOR_MISMATCH', error: '该幂等键已由另一个管理账号占用；请为本账号生成新的幂等键' });
        return;
      }
      if (claim.state === 'in-progress') {
        send(res, 409, { code: 'IDEMPOTENCY_IN_PROGRESS', error: '同一幂等键的请求仍在处理中；请刷新核实结果，不要重复提交' });
        return;
      }
      if (claim.state === 'replay') {
        send(res, claim.status, { ...claim.body, replayed: true });
        return;
      }
      try {
        const result = await run();
        await store.completeIdempotency(key, result.status, result.body);
        send(res, result.status, result.body);
      } catch (error) {
        // Work that produced no result must not block a later attempt with the same key.
        await store.releaseIdempotency(key).catch(() => undefined);
        throw error;
      }
    };

    const request: AdminRouteRequest = { req, res, suffix, parts, search, auth, requestId };
    const assertManageTarget = async (username: string, quota = false) => {
      const target = await store.getUser(username);
      if (!target) throw new ServerStoreError('NOT_FOUND', 404, 'account not found');
      const role = await store.roleForUser(target.username);
      if ((!quota && role === 'owner') || auth.role !== 'owner' && role !== 'member') throw new ServerStoreError('PROTECTED_ACCOUNT', 403, 'cannot manage this privileged account');
      return target;
    };

    const requireLedgerPreview = async (username: string): Promise<LedgerPreviewSession> => {
      const registry = deps.ledgerPreview;
      if (!registry) throw new ServerStoreError('PREVIEW_UNAVAILABLE', 409, '此服务器未配置托管主密钥，无法预览用户账本');
      return registry.open(username, auth.user.username);
    };

    const previewSummary = (preview: LedgerPreviewSession) => ({
      previewId: preview.id,
      username: preview.username,
      ledgerId: preview.ledgerId,
      transactionCount: preview.transactionCount,
      attachmentCount: preview.attachmentCount,
      commitCount: preview.commitCount,
      openedAt: new Date(preview.createdAt).toISOString(),
      expiresAt: new Date(preview.expiresAt).toISOString(),
    });

    const assertJobAuthorized = async (type: AdminJobType, accountId?: string) => {
      if (auth.role === 'viewer') throw new ServerStoreError('READ_ONLY_ROLE', 403, '只读运维角色不能创建、重试或取消任务');
      if (JOB_OWNER_ONLY.includes(type) && auth.role !== 'owner') {
        throw new ServerStoreError('OWNER_REQUIRED', 403, '该任务需要所有者权限');
      }
      if (!accountId) return undefined;
      const target = await store.userByAccountId(accountId);
      if (!target) throw new ServerStoreError('NOT_FOUND', 404, 'account not found');
      if (auth.role !== 'owner' && await store.roleForUser(target.username) !== 'member') {
        throw new ServerStoreError('PROTECTED_ACCOUNT', 403, 'cannot manage this privileged account');
      }
      return target;
    };

    const withOutcome = (job: AdminJob) => ({ ...job, outcome: jobOutcome(job) });

    const ctx: AdminRouteContext = {
      deps, store, blobStore, settings, metrics, jobs, log, systemMonitor, updater, accountLabel, withIdempotency,
      assertManageTarget, requireLedgerPreview, previewSummary, assertJobAuthorized, withOutcome,
    };

    await handleAdminEmailRoutes(request, ctx);
    if (res.writableEnded) return;
    await handleAdminOpsRoutes(request, ctx);
    if (res.writableEnded) return;
    await handleAdminMonitoringRoutes(request, ctx);
    if (res.writableEnded) return;
    await handleAdminSettingsAuditRoutes(request, ctx);
    if (res.writableEnded) return;
    await handleAdminUsersInvitesRoutes(request, ctx);
    if (res.writableEnded) return;
    return send(res, 404, { error: 'unknown admin route' });
  };

  /**
   * Records every refused or rolled-back management change before rethrowing.
   *
   * The table existed but nothing wrote to it, so the failure panels stayed empty and a
   * rejected attempt (read-only operator, protected account, stale version) left a log line at
   * most. Only requests that actually got past authentication are recorded, and the record is
   * best-effort: a diagnostic must never replace the real error.
   */
  const handle = async (req: IncomingMessage, res: ServerResponse, apiPath: string, auth: AdminAuth, requestId: string): Promise<void> => {
    const noteFailure = async (action: string, error: unknown, targetAccountId?: string): Promise<void> => {
      const code = error instanceof ServerStoreError ? error.code : 'INTERNAL_ERROR';
      const text = error instanceof Error ? error.message : String(error);
      await store.recordAdminFailure({
        actorAccountId: auth.user.accountId,
        ...(targetAccountId ? { targetAccountId } : {}),
        action,
        code,
        message: text,
        requestId,
        retention: Number(settings.settings.effective('auditFailureRetention')),
      });
    };

    if (req.method === 'GET' || req.method === 'HEAD') return handleRoute(req, res, apiPath, auth, requestId);
    try {
      return await handleRoute(req, res, apiPath, auth, requestId);
    } catch (error) {
      const suffix = apiPath.slice('/api/admin'.length) || '/';
      const parts = pathParts(suffix);
      // Prefer the account the change targeted: that is what an operator looks up.
      const target = parts[0] === 'accounts' && parts[1]
        ? (await store.userByAccountId(parts[1]).catch(() => undefined))?.accountId
        : undefined;
      await noteFailure(parts[0] ?? 'unknown', error, target).catch(() => undefined);
      throw error;
    }
  };

  return { handle };
}

export type AdminRouter = ReturnType<typeof createAdminRouter>;
