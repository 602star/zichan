import { describeAudit } from './audit-description.js';
export { describeAudit } from './audit-description.js';
/**
 * Management API.
 *
 * Every route here is administrative: the role checks in `handle` gate the whole
 * surface, target-scoped authorization stays on the server, and no route can read
 * plaintext ledger data. The owner-only signed update route requests a supervised restart.
 */
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dayOfInstant } from '@zichan/core';
import type { EncryptedBlobStore } from './blob-store.js';
import { ADMIN_BODY_BYTES, pathParts, readBody, send, sendDownload } from './http-util.js';
import { isJobType, jobOutcome, jobParamsFor, type JobRunner } from './jobs.js';
import { cursorMatchesSort, readCursor, resolveSort, type ResolvedSort, type SortOption } from './list-sort.js';
import { importMaintenanceRecords } from './maintenance-records.js';
import { drainView, resolveMaintenance, type MaintenanceState, type WriteTracker } from './maintenance-mode.js';
import { maskChannel, mergeChannelSecrets, parseAlertChannels, SECRET_PLACEHOLDER } from './alert-channels.js';
import { redactForExport, redactText } from './log-redaction.js';
import type { MetricsService } from './metrics.js';
import { summarizeRequests } from './observability.js';
import { adminTimeWindow, AdminTimeWindowError } from './admin-time-window.js';
import { LogQueryError, logCsv, parseLogQuery, LOG_EXPORT_FIELDS } from './log-workspace.js';
import { readContainerLogs } from './container-log-source.js';
import { SETTING_FIELDS, type SettingsFacade } from './settings.js';
import { executorStatus } from './backup-executor-state.js';
import {
  ServerStoreError,
  AUDIT_SORT_OPTIONS,
  BACKUP_SORT_OPTIONS,
  INVITE_SORT_OPTIONS,
  JOB_SORT_OPTIONS,
  LOG_SORT_OPTIONS,
  SESSION_SORT_OPTIONS,
  SYNC_EVENT_SORT_OPTIONS,
  USER_SORT_OPTIONS,
  type AccountRole,
  type AdminAlert,
  type AdminJob,
  type AdminJobType,
  type JsonRecord,
  type MetricBucket,
  type RegistrationMode,
  type ServerLog,
  type SyncServerStore,
} from './store.js';
import type { MfaService } from './mfa.js';
import type { LedgerPreviewRegistry, LedgerPreviewSession } from './ledger-preview.js';
import type { createSystemMonitor } from './system-monitor.js';
import { createUpdater } from './updater.js';

/** Task types that only the server owner may create, re-run or cancel. */
const JOB_OWNER_ONLY: AdminJobType[] = ['backup.verify', 'restore.drill'];

export interface AdminRouterDeps {
  store: SyncServerStore;
  blobStore: EncryptedBlobStore;
  settings: SettingsFacade;
  metrics: MetricsService;
  systemMonitor: ReturnType<typeof createSystemMonitor>;
  mfa: MfaService;
  jobs: JobRunner;
  log: (level: ServerLog['level'], action: string, message: string, meta?: Omit<ServerLog, 'id' | 'at' | 'level' | 'action' | 'message'>) => Promise<void>;
  /** Reads the declared maintenance window; the same reader the request gate uses. */
  maintenance: { read: () => Promise<MaintenanceState | undefined> };
  /** Counts client writes in flight, so the console can say whether stopping is safe. */
  writeTracker: WriteTracker;
  syncGroup: {
    create: (mainUrl: string) => Promise<unknown>;
    join: (mainUrl: string, localUrl: string, token: string) => Promise<unknown>;
  };
  dataDir: string;
  databaseFile: string;
  serverId: string;
  version: string;
  enableSync: boolean;
  enableWeb: boolean;
  trafficCountryConfigured?: boolean;
  basePath: string;
  defaultProtection: string;
  custodyEnabled: boolean;
  /** Undefined when the server holds no custody key, which disables previews entirely. */
  ledgerPreview?: LedgerPreviewRegistry;
  allowInsecureHttp: boolean;
  accessTokenMinutes: number;
  sessionDays: number;
}

interface AdminAuth {
  user: { username: string; accountId: string; disabled: boolean };
  session: { id: string; createdAt: string; expiresAt: string; kind: string };
  role: AccountRole;
}

const AUDIT_ACTIONS = [
  'role', 'state', 'commit-quota', 'blob-quota', 'registration', 'revoke-session',
  'invite-create', 'invite-state', 'password-reset-issue', 'password-reset-revoke', 'password-reset-complete',
  'password-change-authorize', 'owner-recovery-local', 'settings-save', 'settings-update', 'sessions-revoke-all',
  'alert-acknowledge', 'alert-silence', 'alert-unsilence',
  'mfa-enroll', 'mfa-disable', 'mfa-recovery-codes',
  'maintenance-on', 'maintenance-off',
  'ledger-preview-open',
];

const SYNC_EVENT_CATEGORIES = ['session-invalid', 'quota-exceeded', 'protocol-incompatible', 'ledger-mismatch', 'server-storage-error', 'other'];

/** Quoting alone does not stop spreadsheet formula evaluation after CSV import. */
export function escapeSpreadsheetCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const safe = /^[\u0000-\u0020\u007f\ufeff]*[=+\-@]/u.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function beginExport(res: ServerResponse, contentType: string, filename: string): void {
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
}

async function writeExportChunk(res: ServerResponse, chunk: string): Promise<void> {
  if (res.destroyed) throw new Error('导出连接已关闭');
  if (res.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => { cleanup(); resolve(); };
    const onClose = () => { cleanup(); reject(new Error('导出连接已关闭')); };
    const cleanup = () => { res.off('drain', onDrain); res.off('close', onClose); };
    res.once('drain', onDrain);
    res.once('close', onClose);
  });
}

/**
 * Reads the sort/direction pair shared by every cursor-paginated list.
 *
 * An unknown sort name falls back to the list's default: page and server deploy separately, and a
 * page that knows a newer column must not break the list against an older server. A direction is
 * a closed set of two, so a third value is a typo worth reporting instead of silently reversing.
 * The resolved sort is always echoed in the response, so the page shows what the server did.
 */
function readListSort(
  search: URLSearchParams,
  options: Record<string, SortOption>,
  fallback: string,
  fallbackDirection: 'asc' | 'desc' = 'desc',
): { sort: ResolvedSort; error?: string } {
  const direction = search.get('dir') ?? '';
  if (direction && direction !== 'asc' && direction !== 'desc') return { sort: resolveSort(options, null, fallback, null, fallbackDirection), error: 'dir must be asc or desc' };
  return { sort: resolveSort(options, search.get('sort'), fallback, direction, fallbackDirection) };
}

/**
 * Refuses a cursor that cannot be used with the resolved ordering.
 *
 * Two things are refused, and both would otherwise return a page that looks fine:
 *
 * - a cursor that cannot be parsed at all. Falling back to "no cursor" silently serves page one
 *   again, so an operator clicking "next" on a corrupted link sees the first page and no error;
 * - a cursor issued under a different ordering. Reinterpreting it returns a page that is stable,
 *   plausible and wrong, which is worse than an error because nothing about it looks broken.
 */
function cursorGuard(search: URLSearchParams, sort: ResolvedSort): { ok: true } | { ok: false; code: string; error: string } {
  const raw = search.get('cursor');
  if (!raw) return { ok: true };
  const cursor = readCursor(raw);
  if (!cursor) return { ok: false, code: 'INVALID_CURSOR', error: '翻页游标无法识别，请从第一页重新开始' };
  if (!cursorMatchesSort(cursor, sort)) {
    return { ok: false, code: 'CURSOR_SORT_MISMATCH', error: '翻页游标与当前排序不一致，请从第一页重新开始' };
  }
  return { ok: true };
}


/**
 * Masks any SMTP password inside a stored channel list.
 *
 * Operates on the raw string so it can be applied both to the stored value and to the resolved
 * one. An invalid list is hidden rather than returned verbatim because it may still contain a
 * password or device key.
 */
export function maskChannelList(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return typeof value === 'string' ? value : '';
  try {
    return JSON.stringify(parseAlertChannels(value).map(maskChannel));
  } catch { return ''; }
}

function optionalIso(value: string | null, name: string): string | undefined {
  if (value === null || value === '') return undefined;
  if (!Number.isFinite(Date.parse(value))) throw new ServerStoreError('INVALID_RANGE', 400, `${name} 不是有效时间`);
  return value;
}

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
    let suffix = apiPath.slice('/api/admin'.length) || '/';
    let parts = pathParts(suffix);
    const search = new URL(req.url ?? '/', 'http://localhost').searchParams;

    if (req.method === 'GET' && suffix.startsWith('/log-workspace/')) {
      const [category, operation] = suffix.slice('/log-workspace/'.length).split('/');
      try {
        if (operation && operation !== 'export') return send(res, 404, { error: 'unknown log operation' });
        const exportQuery = new URLSearchParams(search);
        if (operation === 'export') { exportQuery.delete('cursor'); exportQuery.delete('id'); }
        const query = parseLogQuery(category ?? '', operation === 'export' ? exportQuery : search);
        const page = query.category === 'containers' ? await readContainerLogs(deps.dataDir, query, operation === 'export' ? 5000 : undefined)
          : await store.logWorkspace.query(query, operation === 'export' ? 5000 : undefined);
        const meta = { source: query.category === 'containers' ? 'host_docker_logs_snapshot' : query.category === 'login' ? 'sqlite_authentication_audit' : query.category === 'operations' ? 'sqlite_management_audit' : query.category === 'tasks' ? 'sqlite_task_runs' : query.category === 'access' ? 'sqlite_http_error_and_slow_index' : 'sqlite_system_logs',
          sourceState: 'sourceState' in page ? page.sourceState : 'available', generatedAt: new Date().toISOString(),
          dataAsOf: 'sampledAt' in page ? page.sampledAt : new Date().toISOString(), from: query.from, until: query.until,
          warnings: 'warnings' in page ? page.warnings : query.category === 'access' ? ['仅索引 4xx/5xx 或耗时至少 1 秒的请求；普通响应仅参与聚合。响应头提交耗时在服务器测量，不包含客户端网络传输。'] : query.category === 'login' ? ['密码、第二因子挑战、最终登录、退出和会话撤销分别记录；同一认证流程可产生多种事件。旧记录缺失的设备或请求信息无法补造。'] : ['旧记录缺失的来源、实例或角色显示为未记录。'],
          containers: 'containers' in page ? page.containers : [] };
        if (operation === 'export') {
          if (meta.sourceState === 'error' || meta.sourceState === 'unconfigured') return send(res, 409, { code: 'LOG_SOURCE_UNAVAILABLE', error: '当前日志来源不可用，无法导出' });
          const format = search.get('format') ?? 'json';
          if (!['csv', 'json'].includes(format)) throw new LogQueryError('导出格式须为 csv 或 json');
          await store.logWorkspace.recordReadAudit(auth.user.accountId, 'logs-export', { category: query.category, from: query.from, until: query.until, filters: query.filters, rows: page.entries.length, truncated: page.hasMore, format });
          res.setHeader('X-Log-Export-Truncated', String(page.hasMore));
          const output = format === 'csv' ? logCsv(query.category, page.entries) : JSON.stringify({ meta, fields: LOG_EXPORT_FIELDS[query.category], truncated: page.hasMore, rows: page.entries }, null, 2);
          return sendDownload(res, 200, Buffer.from(output), format === 'csv' ? 'text/csv' : 'application/json', `${query.category}-logs.${format}`);
        }
        return send(res, 200, { ...page, meta });
      } catch (error) {
        if (error instanceof LogQueryError) return send(res, 400, { code: error.code, error: error.message });
        throw error;
      }
    }

    if (req.method === 'GET' && suffix.startsWith('/ops/')) {
      let window;
      try { window = adminTimeWindow(search, { presets: ['15m', '1h', '24h', '7d', '30d', '90d'], maxDays: 90, buckets: 'minute' }); }
      catch (error) { if (error instanceof AdminTimeWindowError) return send(res, 400, { code: 'OBS_INVALID_RANGE', error: error.message }); throw error; }
      const { from, until } = window;
      const envelope = (data: unknown, source: string, dataAsOf: string | null, stale = false) => ({ data, meta: { generatedAt: new Date().toISOString(), dataAsOf, source, stale, samplingIntervalSeconds: 30 }, error: null });
      if (suffix === '/ops/host') {
        try {
          const path = join(deps.dataDir, 'host-observability.json');
          if ((await stat(path)).size > 1048576) throw new Error('invalid host reading');
          const raw = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
          const at = typeof raw['sampledAt'] === 'string' && Number.isFinite(Date.parse(raw['sampledAt'])) ? raw['sampledAt'] : null;
          if (!at) throw new Error('invalid host timestamp');
          return send(res, 200, envelope(redactForExport(raw), 'independent_host_timer', at, Date.now() - Date.parse(at) > 180000));
        } catch {
          return send(res, 200, envelope(null, 'independent_host_timer', null, true));
        }
      }
      if (suffix === '/ops/logs/access') {
        const filters = Object.fromEntries(['requestId', 'route', 'status', 'ip', 'cursor'].map((key) => [key, search.get(key) ?? undefined]));
        if (Object.values(filters).some((v) => v && v.length > 200) || (filters.status && !/^[1-5]\d\d$/.test(filters.status))) return send(res, 400, { code: 'OBS_INVALID_FILTER', error: 'invalid access filter' });
        return send(res, 200, envelope(await store.observability.accessEvents(from.toISOString(), until.toISOString(), filters), 'http_error_and_slow_response_index', metrics.http.health().lastSuccessAt));
      }
      if (suffix === '/ops/requests/summary') {
        const route = search.get('route') ?? undefined;
        if (route && (!/^\/api\/[a-zA-Z0-9/:._-]{1,150}$/.test(route))) return send(res, 400, { code: 'OBS_INVALID_ROUTE', error: 'invalid route template' });
        const report = await store.observability.httpWindowReport(from.toISOString(), until.toISOString(), route);
        const { spanMs, bucketMs, sourceResolution } = report;
        const groups = new Map<string, typeof report.routes>();
        const times = new Map<string, typeof report.buckets>();
        for (const row of report.routes) {
          const key = `${row.method} ${row.route}`;
          groups.set(key, [...(groups.get(key) ?? []), row]);
        }
        for (const row of report.buckets) times.set(row.bucketAt, [...(times.get(row.bucketAt) ?? []), row]);
        const health = metrics.http.health();
        return send(res, 200, envelope({ windowStart: report.from, windowEnd: report.until,
          bucketMs, sourceResolution, observedSince: report.observedSince,
          retention: { minuteDays: 7, hourDays: 90 },
          ...summarizeRequests(report.totals, spanMs),
          routes: [...groups.entries()].map(([key, group]) => ({ key, route: group[0]!.route, method: group[0]!.method, ...summarizeRequests(group, spanMs) })).sort((a, b) => b.totalRequests - a.totalRequests).slice(0, 50),
          buckets: [...times.entries()].map(([bucketAt, group]) => {
            const start = Math.max(Date.parse(bucketAt), Date.parse(report.from));
            const end = Math.min(Date.parse(bucketAt) + bucketMs, Date.parse(report.until));
            return { bucketAt, ...summarizeRequests(group, Math.max(1, end - start)) };
          }),
          collector: health, note: '响应完成时计数，每 30 秒批量落库。排除健康探针、静态资源、访问上报和本页监控查询；重启或队列写入失败可能丢失少量指标。分位数为固定桶近似值，超过 10 秒的溢出桶显示下界 10000 ms。' }, 'http_finish_histogram', health.lastSuccessAt,
        !health.lastSuccessAt || Date.now() - Date.parse(health.lastSuccessAt) > 90000));
      }
      if (suffix === '/ops/jobs/heartbeats') {
        return send(res, 200, envelope({ jobs: await store.observability.heartbeats(), http: metrics.http.health() }, 'sqlite_heartbeats', new Date().toISOString()));
      }
      if (suffix === '/ops/notifications/deliveries') return send(res, 200, envelope({ deliveries: await store.observability.deliveries() }, 'sqlite_notification_outbox', new Date().toISOString()));
      if (suffix === '/ops/runtime/current') {
        const snapshot = await metrics.current();
        return send(res, 200, envelope({ serviceId: 'sync-server', instanceId: metrics.http.instanceId, process: snapshot.process, uptimeSeconds: snapshot.uptimeSeconds }, 'node_process', snapshot.sampledAt, snapshot.stale));
      }
      if (suffix === '/ops/database/current') {
        const started = performance.now();
        const database = await store.databaseStats();
        return send(res, 200, envelope({ engine: 'sqlite', available: true, pingMs: performance.now() - started, ...database,
          unsupportedFields: ['pgPool', 'pgStatActivity', 'queryP95', 'busyCount'], note: '轻量 PRAGMA 探针。慢 SQL 与 BUSY 计数尚未接入统一 SQL 包装层；完整校验与表扫描请在存储维护中手动执行。' }, 'sqlite_pragma', new Date().toISOString()));
      }
      return send(res, 404, { code: 'OBS_NOT_FOUND', error: 'unknown observability endpoint' });
    }

    /**
     * Write routes accept an optional idempotency key so a timeout cannot duplicate work.
     *
     * The key is claimed *before* the work runs and keeps the requesting operator: two
     * concurrent requests with the same key can no longer both execute it, and a request that
     * arrives while the first one is still running is told to verify the outcome instead of
     * silently repeating the work.
     */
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

    if (suffix === '/updates/status' && req.method === 'GET') {
      return send(res, 200, await updater.status());
    }
    if (suffix === '/updates/check' && req.method === 'GET') {
      return send(res, 200, await updater.check());
    }
    if (suffix === '/updates/versions' && req.method === 'GET') {
      return send(res, 200, await updater.versions());
    }
    if (suffix === '/updates/history' && req.method === 'GET') {
      return send(res, 200, { entries: await updater.history() });
    }
    if (suffix === '/updates/apply' && req.method === 'POST') {
      if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '只有服务器所有者可以更新服务' });
      if (!updater.enabled) return send(res, 409, { code: 'UPDATE_DISABLED', error: '此部署未启用自更新' });
      const body = await readBody(req, 1024);
      if (typeof body.version !== 'string') return send(res, 400, { code: 'INVALID_VERSION', error: '请选择签名清单中的版本' });
      let result: Awaited<ReturnType<typeof updater.apply>>;
      try { result = await updater.apply(body.version, auth.user.username); }
      catch (error) {
        throw new ServerStoreError('UPDATE_CONFLICT', 409, error instanceof Error ? error.message : String(error));
      }
      await log('info', 'server_update_requested', 'Signed server update requested', {
        username: auth.user.username, detail: { taskId: result.taskId, version: body.version },
      });
      return send(res, 202, result);
    }
    if (suffix === '/updates/rollback' && req.method === 'POST') {
      if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '只有服务器所有者可以回滚服务' });
      if (!updater.enabled) return send(res, 409, { code: 'UPDATE_DISABLED', error: '此部署未启用自更新' });
      const body = await readBody(req, 1024);
      if (typeof body.version !== 'string') return send(res, 400, { code: 'INVALID_VERSION', error: '请选择已安装的历史版本' });
      let result: Awaited<ReturnType<typeof updater.rollback>>;
      try { result = await updater.rollback(body.version, auth.user.username); }
      catch (error) {
        throw new ServerStoreError('UPDATE_CONFLICT', 409, error instanceof Error ? error.message : String(error));
      }
      await log('warn', 'server_update_rollback_requested', 'Signed server rollback requested', {
        username: auth.user.username, detail: { taskId: result.taskId, version: body.version },
      });
      return send(res, 202, result);
    }

    const assertManageTarget = async (username: string, quota = false) => {
      const target = await store.getUser(username);
      if (!target) throw new ServerStoreError('NOT_FOUND', 404, 'account not found');
      const role = await store.roleForUser(target.username);
      if ((!quota && role === 'owner') || auth.role !== 'owner' && role !== 'member') throw new ServerStoreError('PROTECTED_ACCOUNT', 403, 'cannot manage this privileged account');
      return target;
    };

    if (suffix === '/sync-group' && req.method === 'GET') {
      return send(res, 200, { group: await store.serverSyncGroup(),
        members: await store.serverSyncGroupMembers(),
        ledgerCount: (await store.listReplicaSlots()).length,
        progress: await store.serverSyncGroupProgress() });
    }
    if (suffix === '/sync-group/create' && req.method === 'POST') {
      if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '仅服务器所有者可以创建同步组' });
      const body = await readBody(req, 2048);
      if (typeof body.mainUrl !== 'string') return send(res, 400, { error: '请填写本站访问地址' });
      const group = await deps.syncGroup.create(body.mainUrl);
      return send(res, 201, { group });
    }
    if (suffix === '/sync-group/join-token' && req.method === 'POST') {
      if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '仅服务器所有者可以邀请节点' });
      return send(res, 201, await store.issueServerSyncGroupJoinToken());
    }
    if (suffix === '/sync-group/join' && req.method === 'POST') {
      if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '仅服务器所有者可以加入同步组' });
      const body = await readBody(req, 4096);
      if (typeof body.mainUrl !== 'string' || typeof body.localUrl !== 'string'
        || typeof body.token !== 'string') return send(res, 400, { error: '同步组加入信息无效' });
      const group = await deps.syncGroup.join(body.mainUrl, body.localUrl, body.token);
      return send(res, 201, { group });
    }

    /**
     * A preview needs a custody key the server may not have. Saying so plainly beats an
     * empty ledger view that reads as if the account has no data.
     */
    const requireLedgerPreview = async (username: string): Promise<LedgerPreviewSession> => {
      const registry = deps.ledgerPreview;
      if (!registry) throw new ServerStoreError('PREVIEW_UNAVAILABLE', 409, '此服务器未配置托管主密钥，无法预览用户账本');
      return registry.open(username, auth.user.username);
    };

    /** What the console shows before it loads the ledger itself. */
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

    /**
     * Creating, re-running and cancelling a task share one rule, evaluated against the
     * *current* operator: re-running an old task must not bypass an owner-only type or the
     * protection around a privileged target account.
     */
    const assertJobAuthorized = async (type: AdminJobType, accountId?: string) => {
      // A read-only operator can watch tasks but not change the server through one.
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

    /** The console shows "finished" and "found problems" separately. */
    const withOutcome = (job: AdminJob) => ({ ...job, outcome: jobOutcome(job) });

    // New management URLs use immutable IDs. Legacy URLs below keep the same guards.
    if (parts[0] === 'accounts' && parts.length === 3) {
      const target = await store.userByAccountId(parts[1]!);
      if (!target) return send(res, 404, { error: 'account not found' });
      if (req.method === 'POST' && parts[2] === 'password-reset') {
        const body = await readBody(req, ADMIN_BODY_BYTES);
        const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
        const code = (await import('node:crypto')).randomBytes(32).toString('base64url');
        const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
        await store.mutateAdmin(auth.session.id, { action: 'password-reset-issue', accountId: target.accountId, codeHash: createHash('sha256').update(code).digest('hex'), expiresAt }, { reason, requestId });
        res.setHeader('Cache-Control', 'no-store');
        return send(res, 200, { code, expiresAt, username: target.username });
      }

      if (req.method === 'POST' && parts[2] === 'role') {
        const body = await readBody(req, ADMIN_BODY_BYTES);
        if (body.role !== 'admin' && body.role !== 'member' && body.role !== 'viewer') return send(res, 400, { error: 'invalid role' });
        return void await withIdempotency(req, res, `role:${target.accountId}`, body, async () => {
          await store.mutateAdmin(auth.session.id, { action: 'role', accountId: target.accountId, role: body.role as 'admin' | 'viewer' | 'member' }, { reason: typeof body.reason === 'string' ? body.reason.slice(0, 200) : undefined, requestId, expectedVersion: Number.isSafeInteger(body.expectedVersion) ? Number(body.expectedVersion) : undefined });
          return { status: 200, body: { ok: true } };
        });
      }
      if (req.method === 'GET' && parts[2] === 'usage') {
        const replica = await store.getReplica(target.username);
        const usage = await blobStore.usage(target.username, replica?.ledgerId);
        return send(res, 200, usage);
      }
      const routes: Record<string, string> = { state: 'users', devices: 'users', blobs: 'quotas', commits: 'quotas' };
      const group = routes[parts[2]!];
      if (!group) return send(res, 404, { error: 'not found' });
      suffix = `/${group}/${encodeURIComponent(target.username)}/${parts[2] === 'state' ? 'disable' : parts[2]}`;
      parts = pathParts(suffix);
    }

    if (req.method === 'POST' && parts[0] === 'accounts' && parts[2] === 'password-reset' && parts[3] === 'revoke') {
      const target = await store.userByAccountId(parts[1]!);
      if (!target) return send(res, 404, { error: 'account not found' });
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
      const { revoked } = await store.mutateAdmin(auth.session.id, { action: 'password-reset-revoke', accountId: target.accountId }, { reason, requestId });
      await log('info', 'password_reset_revoked', 'Revoked an unused password reset code', { username: target.username, detail: { changedBy: auth.user.username } });
      return send(res, 200, { ok: true, revoked });
    }

    if (req.method === 'GET' && suffix === '/overview') {
      const snapshot = await metrics.current();
      const jobs_ = await store.listJobs({ limit: 5 });
      const pending = await store.listAdminFailures(5, { unresolvedOnly: true });
      const counts = await store.countJobsByStatus();
      return send(res, 200, {
        serverId: deps.serverId,
        version: deps.version,
        snapshot,
        alerts: snapshot.alerts.items,
        recentJobs: jobs_.jobs,
        recentFailures: pending,
        recentAdminLogins: await store.recentAdminLogins(5),
        // The same reader the write gate uses, so the page cannot report "维护中" for a window
        // that has already expired — or claim normal operation while writes are being refused.
        maintenance: resolveMaintenance(await deps.maintenance.read()),
        drain: drainView(deps.writeTracker, { running: counts['running'] ?? 0, queued: counts['queued'] ?? 0 }),
        capabilities: { sessionsPagination: true, jobs: true, metrics: true, syncDiagnostics: true, alerts: true, resources: true, databaseStats: true, maintenance: true },
      });
    }

    /**
     * Resource and database diagnostics.
     *
     * `tables=1` adds the per-table page breakdown, which is the one expensive read here
     * (`dbstat` walks the whole file, ~250 ms on a 125 MiB database). It is opt-in so the
     * page can poll cheaply and ask for the breakdown only when someone wants it.
     */
    let historyWindow;
    if (req.method === 'GET' && ['/system/metrics', '/metrics', '/traffic'].includes(suffix)) {
      try { historyWindow = adminTimeWindow(search, { presets: ['1h', '24h', '7d', '30d', '90d'], maxDays: 90, buckets: suffix === '/traffic' ? undefined : 'trend' }); }
      catch (error) { if (error instanceof AdminTimeWindowError) return send(res, 400, { code: 'ADMIN_INVALID_WINDOW', error: error.message }); throw error; }
    }
    if (req.method === 'GET' && suffix === '/system/metrics') {
      const { range, granularity, from, until } = historyWindow!;
      const bucketMs = granularity === 'minute' ? 60_000 : 3_600_000;
      const system = await systemMonitor.read();
      const rawBuckets = await store.listSystemMetricBuckets(system.scope, granularity === 'minute' ? 'minute' : 'hour',
        new Date(Math.floor(from.getTime() / bucketMs) * bucketMs).toISOString(), until.toISOString());
      const daily = new Map<string, (typeof rawBuckets)[number]>();
      if (granularity === 'day') for (const bucket of rawBuckets) {
        const day = `${bucket.bucketAt.slice(0, 10)}T00:00:00.000Z`;
        daily.set(day, { ...bucket, bucketAt: day });
      }
      const buckets = granularity === 'day' ? [...daily.values()] : rawBuckets;
      return send(res, 200, {
        range, granularity, from: from.toISOString(), until: until.toISOString(),
        scope: system.scope, buckets,
        note: '每个分桶保存最后一次采样；缺失读数保持空白。服务重启前的同范围历史仍从 SQLite 读取。',
      });
    }

    if (req.method === 'GET' && suffix === '/system') {
      return send(res, 200, await systemMonitor.read());
    }

    if (req.method === 'GET' && suffix === '/resources') {
      const snapshot = await metrics.current();
      const wantTables = search.get('tables') === '1';
      const tables = wantTables ? await store.databaseTableUsage() : null;
      const system = wantTables ? null : await systemMonitor.read();
      // A fresh reading on demand: an operator opening the page should not see a 30-second-old
      // number and wonder whether it is current.
      const reading = wantTables ? undefined : metrics.runtime.sample();
      const identity = metrics.runtime.identity();
      return send(res, 200, {
        serverId: deps.serverId,
        version: deps.version,
        uptimeSeconds: snapshot.uptimeSeconds,
        sampledAt: snapshot.sampledAt,
        stale: snapshot.stale,
        process: reading
          ? {
            ...snapshot.process,
            rssBytes: reading.rssBytes,
            heapTotalBytes: reading.heapTotalBytes,
            heapUsedBytes: reading.heapUsedBytes,
            externalBytes: reading.externalBytes,
            arrayBuffersBytes: reading.arrayBuffersBytes,
            cpuPercent: reading.cpuPercent,
            eventLoopMeanMs: reading.eventLoopMeanMs,
            eventLoopMaxMs: reading.eventLoopMaxMs,
            eventLoopP99Ms: reading.eventLoopP99Ms,
            available: true,
          }
          : snapshot.process,
        database: snapshot.database,
        storage: {
          databaseBytes: snapshot.storage.databaseBytes,
          walBytes: snapshot.storage.walBytes,
          shmBytes: snapshot.storage.shmBytes,
          diskTotalBytes: snapshot.storage.diskTotalBytes,
          diskFreeBytes: snapshot.storage.diskFreeBytes,
        },
        tables,
        system,
        identity,
        thresholds: {
          memoryWarnBytes: Number(settings.settings.effective('memoryWarnBytes')) * 1024 * 1024,
          eventLoopLagWarnMs: Number(settings.settings.effective('eventLoopLagWarnMs')),
          cpuWarnPercent: Number(settings.settings.effective('cpuWarnPercent')),
        },
        // Stated on the page rather than left to the reader: this process is the server, and
        // in the desktop build the shell around it is not counted here.
        note: '这里只统计同步服务器进程本身；桌面外壳、浏览器渲染进程与 SQLite 页缓存之外的系统占用不在此列。',
      });
    }

    if (req.method === 'GET' && suffix === '/database/stats') {
      const snapshot = await metrics.current();
      return send(res, 200, {
        database: snapshot.database,
        storage: {
          databaseBytes: snapshot.storage.databaseBytes,
          walBytes: snapshot.storage.walBytes,
          shmBytes: snapshot.storage.shmBytes,
        },
        verification: snapshot.verification.database ?? null,
        analyze: await store.maintenanceState('verification:analyze') ?? null,
        note: '结构读数全部来自常量时间的 PRAGMA；表级占用需要单独扫描整库，见「表与索引占用」。',
      });
    }

    if (req.method === 'POST' && suffix === '/database/analyze') {
      // Same authorization path as every other task type, so the read-only rule cannot drift.
      await assertJobAuthorized('database.analyze');
      return void await withIdempotency(req, res, 'database.analyze', {}, async () => {
        const job = await store.createJob({ type: 'database.analyze', params: {}, createdBy: auth.user.username });
        jobs.kick();
        return { status: 202, body: { job: withOutcome(job) } };
      });
    }

    if (req.method === 'GET' && suffix === '/metrics') {
      const { range, granularity, from, until } = historyWindow!;
      const rawBuckets = granularity === 'minute'
        ? await store.listMetricBuckets('minute', from.toISOString(), until.toISOString())
        : await store.listMetricBuckets('hour', from.toISOString(), until.toISOString());
      const daily = new Map<string, MetricBucket>();
      if (granularity === 'day') for (const bucket of rawBuckets) {
        const day = `${bucket.bucketAt.slice(0, 10)}T00:00:00.000Z`;
        const current = daily.get(day);
        if (!current) { daily.set(day, { ...bucket, bucketAt: day }); continue; }
        current.requests += bucket.requests;
        current.errors += bucket.errors;
        current.slowRequests += bucket.slowRequests;
        current.durationMs += bucket.durationMs;
        current.syncPushOk += bucket.syncPushOk;
        current.syncPushFailed += bucket.syncPushFailed;
        current.syncPullOk += bucket.syncPullOk;
        current.blobOk += bucket.blobOk;
        current.blobFailed += bucket.blobFailed;
        current.rssBytes = Math.max(current.rssBytes, bucket.rssBytes);
        current.heapUsedBytes = Math.max(current.heapUsedBytes, bucket.heapUsedBytes);
        current.externalBytes = Math.max(current.externalBytes, bucket.externalBytes);
        current.cpuPercent = Math.max(current.cpuPercent, bucket.cpuPercent);
        current.eventLoopMaxMs = Math.max(current.eventLoopMaxMs, bucket.eventLoopMaxMs);
      }
      const buckets = granularity === 'day' ? [...daily.values()] : rawBuckets;
      const totals = buckets.reduce((accumulator, bucket) => ({
        requests: accumulator.requests + bucket.requests,
        errors: accumulator.errors + bucket.errors,
        slowRequests: accumulator.slowRequests + bucket.slowRequests,
        durationMs: accumulator.durationMs + bucket.durationMs,
        syncPushOk: accumulator.syncPushOk + bucket.syncPushOk,
        syncPushFailed: accumulator.syncPushFailed + bucket.syncPushFailed,
        syncPullOk: accumulator.syncPullOk + bucket.syncPullOk,
        blobOk: accumulator.blobOk + bucket.blobOk,
        blobFailed: accumulator.blobFailed + bucket.blobFailed,
      }), { requests: 0, errors: 0, slowRequests: 0, durationMs: 0, syncPushOk: 0, syncPushFailed: 0, syncPullOk: 0, blobOk: 0, blobFailed: 0 });
      // Resource readings are peaks, not counters: the range summary reports the maximum seen
      // and the last bucket's level, never a sum that would be meaningless.
      const resourcePeak = buckets.reduce((accumulator, bucket) => ({
        rssBytes: Math.max(accumulator.rssBytes, bucket.rssBytes),
        heapUsedBytes: Math.max(accumulator.heapUsedBytes, bucket.heapUsedBytes),
        externalBytes: Math.max(accumulator.externalBytes, bucket.externalBytes),
        cpuPercent: Math.max(accumulator.cpuPercent, bucket.cpuPercent),
        eventLoopMaxMs: Math.max(accumulator.eventLoopMaxMs, bucket.eventLoopMaxMs),
      }), { rssBytes: 0, heapUsedBytes: 0, externalBytes: 0, cpuPercent: 0, eventLoopMaxMs: 0 });
      return send(res, 200, {
        range,
        granularity,
        from: from.toISOString(),
        until: until.toISOString(),
        buckets,
        totals: {
          ...totals,
          errorRate: totals.requests ? Number((totals.errors / totals.requests).toFixed(4)) : null,
          averageMs: totals.requests ? Math.round(totals.durationMs / totals.requests) : null,
        },
        resourcePeak,
        observedSince: buckets[0]?.bucketAt ?? null,
        note: '指标从本次上线开始积累；尚未采集的时间范围内没有数据，不等同于零。资源读数为该分桶内的峰值，不是累加值。',
      });
    }

    if (req.method === 'GET' && suffix === '/startup-timing') {
      let window;
      try { window = adminTimeWindow(search, { presets: ['7d', '30d', '90d'], defaultRange: '7d', maxDays: 90, buckets: 'day' }); }
      catch (error) { if (error instanceof AdminTimeWindowError) return send(res, 400, { code: 'ADMIN_INVALID_WINDOW', error: error.message }); throw error; }
      const { range, from, until } = window;
      const fromDay = dayOfInstant(from, 'UTC'); const untilDay = dayOfInstant(until, 'UTC');
      return send(res, 200, { range, fromDay, untilDay, buckets: await store.startupTimingSummary(fromDay, untilDay) });
    }

    if (req.method === 'GET' && suffix === '/traffic') {
      const { range, from, until } = historyWindow!;
      const trafficGranularity = historyWindow!.spanMs <= 3_600_000 ? 'minute' : historyWindow!.spanMs <= 86_400_000 ? 'hour' : 'day';
      const country = search.get('country') ?? undefined;
      if (country && country !== 'unknown' && !/^[A-Z]{2}$/.test(country)) return send(res, 400, { error: 'invalid country' });
      return send(res, 200, {
        range, from: from.toISOString(), until: until.toISOString(),
        granularity: trafficGranularity,
        ...await store.trafficSummary(from.toISOString(), until.toISOString(), trafficGranularity, country),
        generatedAt: new Date().toISOString(), source: 'first_party_page_views', country: country ?? null,
        uvMethod: 'first_party_browser_distinct', onlineMethod: 'last_page_view_window',
        botExclusion: 'known_user_agents_and_health_probes',
        countryAvailable: Boolean(deps.trafficCountryConfigured),
        note: 'PV 为浏览器上报的页面进入和后台路由切换；UV 为去重浏览器标识，不等于人数。只保留小时级指标配置对应的天数。',
      });
    }

    if (req.method === 'GET' && parts[0] === 'accounts' && parts.length === 2) {
      const detail = await store.accountDetail(parts[1]!);
      if (!detail) return send(res, 404, { error: 'account not found' });
      const username = String((detail['account'] as JsonRecord)['username']);
      const replica = await store.getReplica(username);
      const usage = await blobStore.usage(username, replica?.ledgerId);
      return send(res, 200, {
        ...detail,
        capacity: {
          ...(detail['capacity'] as JsonRecord),
          blobUsedBytes: usage.usedBytes,
          blobQuotaBytes: usage.quotaBytes,
          blobObjectCount: usage.objectCount,
          blobTrashBytes: usage.trashBytes,
          blobStagingBytes: usage.stagingBytes,
          quotaNote: usage.quotaBytes === null
            ? '所有者和管理员无限额；单文件大小与服务器实际磁盘空间仍有限制。'
            : '提交、有效附件、回收站与暂存上传都计入各自配额；降低上限不会删除已有数据，只限制后续上传。',
        },
      });
    }

    if (req.method === 'GET' && suffix === '/sessions') {
      const accountId = search.get('accountId') ?? '';
      if (accountId.length > 128) return send(res, 400, { error: 'accountId must not exceed 128 characters' });
      const limit = Number(search.get('limit') ?? 25);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return send(res, 400, { error: 'limit must be between 1 and 200' });
      const state = search.get('state') ?? '';
      const kind = search.get('kind') ?? '';
      const searchTerm = search.get('search') ?? '';
      if (!['', 'active', 'revoked', 'expired'].includes(state) || !['', 'ledger', 'admin'].includes(kind)) return send(res, 400, { error: 'invalid session filter' });
      if (searchTerm.length > 128) return send(res, 400, { error: 'search must not exceed 128 characters' });
      const { sort, error } = readListSort(search, SESSION_SORT_OPTIONS, 'lastSeen');
      if (error) return send(res, 400, { error });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listSessionsPage({
        limit,
        ...(accountId ? { accountId } : {}),
        ...(search.get('cursor') ? { cursor: search.get('cursor')! } : {}),
        ...(searchTerm ? { search: searchTerm } : {}),
        ...(state ? { state } : {}),
        ...(kind ? { kind } : {}),
        memberOnly: auth.role !== 'owner',
        sort,
      });
      return send(res, 200, {
        ...page,
        sort: { key: sort.key, direction: sort.direction },
        paginationUnit: 'session',
        note: '设备名与客户端信息由客户端上报；不通过 IP 推断地理位置。',
      });
    }

    if (req.method === 'POST' && parts[0] === 'accounts' && parts[2] === 'sessions' && parts[3] === 'revoke') {
      const target = await store.userByAccountId(parts[1]!);
      if (!target) return send(res, 404, { error: 'account not found' });
      const body = await readBody(req, ADMIN_BODY_BYTES);
      // Revoking the actor's own sessions keeps the current one: it ends through logout, so the
      // operator never lands in an unclear state halfway through the request.
      const isSelf = target.accountId === auth.user.accountId;
      const { revokedSessions } = await store.mutateAdmin(
        auth.session.id,
        { action: 'sessions-revoke-all', accountId: target.accountId, ...(isSelf ? { keepSessionId: auth.session.id } : {}) },
        { requestId },
      );
      await log('info', 'sessions_revoked', 'Revoked every manageable session of an account', {
        username: target.username,
        detail: { revoked: revokedSessions, changedBy: auth.user.username, note: typeof body.note === 'string' ? body.note.slice(0, 200) : undefined },
      });
      return send(res, 200, { ok: true, revoked: revokedSessions });
    }

    if (req.method === 'GET' && suffix === '/sync-events') {
      const limit = Number(search.get('limit') ?? 50);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return send(res, 400, { error: 'limit must be between 1 and 200' });
      const category = search.get('category') ?? '';
      const outcome = search.get('outcome') ?? '';
      if (category && !SYNC_EVENT_CATEGORIES.includes(category)) return send(res, 400, { error: 'invalid category' });
      if (outcome && !['ok', 'error'].includes(outcome)) return send(res, 400, { error: 'invalid outcome' });
      const from = optionalIso(search.get('from'), 'from');
      const until = optionalIso(search.get('until'), 'until');
      const accountId = search.get('accountId') ?? undefined;
      const { sort, error } = readListSort(search, SYNC_EVENT_SORT_OPTIONS, 'at');
      if (error) return send(res, 400, { error });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listSyncEvents({
        limit,
        sort,
        ...(search.get('cursor') ? { cursor: search.get('cursor')! } : {}),
        ...(accountId ? { accountId } : {}),
        ...(search.get('username') ? { username: search.get('username')! } : {}),
        ...(category ? { category } : {}),
        ...(outcome ? { outcome } : {}),
        ...(from ? { from } : {}),
        ...(until ? { until } : {}),
      });
      return send(res, 200, {
        ...page,
        sort: { key: sort.key, direction: sort.direction },
        coverage: '仅覆盖服务端可见的同步结果；客户端离线期间的失败需要客户端诊断上报后才会出现。长时间没有同步不代表故障。',
      });
    }

    if (req.method === 'GET' && suffix === '/jobs') {
      const limit = Number(search.get('limit') ?? 25);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return send(res, 400, { error: 'limit must be between 1 and 200' });
      const status = search.get('status') ?? '';
      if (status && !['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted'].includes(status)) return send(res, 400, { error: 'invalid status' });
      const { sort, error } = readListSort(search, JOB_SORT_OPTIONS, 'created');
      if (error) return send(res, 400, { error });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listJobs({
        limit,
        ...(status ? { status } : {}),
        ...(search.get('type') ? { type: search.get('type')! } : {}),
        ...(search.get('accountId') ? { accountId: search.get('accountId')! } : {}),
        ...(search.get('cursor') ? { cursor: search.get('cursor')! } : {}),
        sort,
      });
      return send(res, 200, { ...page, jobs: page.jobs.map(withOutcome), sort: { key: sort.key, direction: sort.direction } });
    }

    if (req.method === 'POST' && suffix === '/jobs') {
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const type = body.type;
      if (!isJobType(type)) return send(res, 400, { code: 'JOB_TYPE_INVALID', error: '不支持的任务类型' });
      const accountId = typeof body.accountId === 'string' ? body.accountId : undefined;
      // Validate the closed parameter set first so a malformed value is a client error,
      // not an account lookup miss.
      const params = jobParamsFor(type, body);
      await assertJobAuthorized(type, accountId);
      return void await withIdempotency(req, res, `jobs:${type}:${accountId ?? ''}`, body, async () => {
        const job = await store.createJob({
          type,
          params: { ...params, ...(accountId ? { accountId } : {}) },
          createdBy: auth.user.username,
          ...(accountId ? { targetAccountId: accountId } : {}),
        });
        await log('info', 'job_created', 'Maintenance job queued', { username: auth.user.username, detail: { jobId: job.jobId, type: job.type } });
        jobs.kick();
        return { status: 202, body: { job: withOutcome(job) } };
      });
    }

    if (parts[0] === 'jobs' && parts[1]) {
      const jobId = parts[1];
      if (req.method === 'GET' && parts.length === 2) {
        const job = await store.getJob(jobId);
        if (!job) return send(res, 404, { error: 'job not found' });
        return send(res, 200, { job: withOutcome(job), events: await store.listJobEvents(jobId, 50) });
      }
      if (req.method === 'POST' && parts[2] === 'cancel') {
        const job = await store.getJob(jobId);
        if (!job) return send(res, 404, { error: 'job not found' });
        await assertJobAuthorized(job.type, job.targetAccountId);
        const cancelled = await store.requestJobCancel(jobId);
        if (!cancelled) return send(res, 404, { error: 'job not found' });
        if (cancelled.status === 'queued') jobs.kick();
        await log('info', 'job_cancel_requested', 'Maintenance job cancellation requested', { username: auth.user.username, detail: { jobId } });
        return send(res, 200, { job: withOutcome(cancelled) });
      }
      if (req.method === 'POST' && parts[2] === 'retry') {
        const job = await store.getJob(jobId);
        if (!job) return send(res, 404, { error: 'job not found' });
        if (job.status === 'running' || job.status === 'queued') return send(res, 409, { code: 'JOB_ACTIVE', error: '任务仍在执行，不能重新执行' });
        // Re-authorize from the stored task, not from whoever created it back then.
        await assertJobAuthorized(job.type, job.targetAccountId);
        return void await withIdempotency(req, res, `job-retry:${jobId}`, {}, async () => {
          const created = await store.createJob({
            type: job.type,
            params: job.params,
            createdBy: auth.user.username,
            ...(job.targetAccountId ? { targetAccountId: job.targetAccountId } : {}),
            retryOf: jobId,
          });
          await store.appendJobEvent(created.jobId, 'info', `由 ${jobId} 重新执行`);
          jobs.kick();
          return { status: 202, body: { job: withOutcome(created) } };
        });
      }
      return send(res, 404, { error: 'not found' });
    }

    if (req.method === 'GET' && suffix === '/backups') {
      await importMaintenanceRecords(store, deps.dataDir);
      const limit = Number(search.get('limit') ?? 25);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return send(res, 400, { error: 'limit must be between 1 and 200' });
      const status = search.get('status') ?? '';
      if (status && !['completed', 'failed', 'planned'].includes(status)) return send(res, 400, { error: 'invalid status' });
      const kind = search.get('kind') ?? '';
      if (kind && !['manual', 'scheduled', 'drill'].includes(kind)) return send(res, 400, { error: 'invalid kind' });
      const { sort, error } = readListSort(search, BACKUP_SORT_OPTIONS, 'created');
      if (error) return send(res, 400, { error });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listBackupRecords(limit, {
        sort,
        ...(search.get('cursor') ? { cursor: search.get('cursor')! } : {}),
        ...(status ? { status } : {}),
        ...(kind ? { kind } : {}),
      });
      // The newest success / verification / retention run are queried, not read off this page:
      // with a filter applied, or simply with enough recent failures, the page may not contain
      // them, and reporting "never" for something that happened last week is worse than useless.
      const summary = await store.latestBackupSummary();
      return send(res, 200, {
        ...page,
        sort: { key: sort.key, direction: sort.direction },
        summary,
        executor: executorStatus(deps.dataDir),
        note: '备份与恢复由部署侧维护程序在服务停止时执行，后台只登记与展示结果；不提供浏览器下载整套服务器备份。',
      });
    }

    /**
     * Failed authentication attempts, grouped by source address.
     *
     * This is its own view rather than a filter on the run log: the log is capped and shows
     * one line per attempt, so "is one address trying many accounts" cannot be read off it.
     * Readable by the read-only operator — it is diagnostic, not a change.
     */
    if (req.method === 'GET' && suffix === '/auth-failures') {
      const from = optionalIso(search.get('from'), 'from');
      const until = optionalIso(search.get('until'), 'until');
      const minFailures = Number(search.get('minFailures') ?? 1);
      if (!Number.isSafeInteger(minFailures) || minFailures < 1 || minFailures > 10_000) return send(res, 400, { error: 'minFailures must be between 1 and 10000' });
      const result = await store.failedLoginsBySource({
        ...(from ? { from } : {}),
        ...(until ? { until } : {}),
        minFailures,
        limit: 200,
      });
      // Whether an address is currently throttled comes from the limiter, not from the failure
      // count: the two answer different questions and guessing one from the other would be wrong.
      const limits = await store.listRateLimits({ limit: 1_000 });
      const blocked = new Set(limits.buckets.filter((bucket) => bucket.blockedUntil && bucket.source).map((bucket) => bucket.source));
      return send(res, 200, {
        ...result,
        sources: result.sources.map((source) => ({ ...source, throttled: blocked.has(source.source) })),
        note: '只统计服务端记录到的登录失败：账号被禁用、第二因子被拒，以及到达服务端的密码校验失败。来源 IP 取自连接或可信代理头，没有来源地址的记录不计入；客户端在本地就判定为密码错误、因而根本没有发出请求的尝试不会出现在这里。',
      });
    }

    /** Rate-limit buckets: what is being throttled right now, and what has been seen recently. */
    if (req.method === 'GET' && suffix === '/rate-limits') {
      const activeOnly = search.get('active') === '1';
      return send(res, 200, {
        ...await store.listRateLimits({ activeOnly }),
        note: '限流桶在每次受限请求时写入，超过上限的地址在窗口结束前被拒绝；这里只读展示，不提供手动解封。',
      });
    }

    if (req.method === 'GET' && suffix === '/alerts') {
      const state = search.get('state') ?? '';
      if (state && !['pending', 'active', 'resolved'].includes(state)) return send(res, 400, { error: 'invalid state' });
      return send(res, 200, { alerts: await store.listAlerts({ ...(state ? { state } : {}) }) });
    }

    if (req.method === 'POST' && suffix === '/alerts/test-notification') {
      if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '仅服务器所有者可以测试通知渠道' });
      return void await withIdempotency(req, res, 'alerts:test-notification', {}, async () => {
        const result = await metrics.testNotifications();
        await log(result.state === 'failed' ? 'warn' : 'info', 'alert_notification_test', 'Alert notification channel test', {
          username: auth.user.username, detail: { state: result.state, ...(result.error ? { error: result.error } : {}) },
        });
        return { status: 200, body: result };
      });
    }

    if (req.method === 'POST' && suffix === '/failures/resolve-all') {
      if (auth.role === 'viewer') return send(res, 403, { code: 'READ_ONLY_ROLE', error: '只读运维角色不能标记失败操作' });
      const result = await store.resolveAllAdminFailures(auth.user.accountId);
      await log('info', 'admin_failures_resolved', 'Resolved pending admin failure reminders', {
        username: auth.user.username,
        detail: { resolved: result.resolved },
      });
      return send(res, 200, { ok: true, ...result });
    }

    if (req.method === 'POST' && parts[0] === 'failures' && parts[2] === 'resolve') {
      if (auth.role === 'viewer') return send(res, 403, { code: 'READ_ONLY_ROLE', error: '只读运维角色不能标记失败操作' });
      const failureId = Number(parts[1]);
      if (!Number.isSafeInteger(failureId) || failureId <= 0) return send(res, 400, { error: 'invalid failure id' });
      const result = await store.resolveAdminFailure(failureId, auth.user.accountId);
      if (!result.found) return send(res, 404, { error: 'failure not found' });
      await log('info', 'admin_failure_resolved', 'Resolved an admin failure reminder', {
        username: auth.user.username,
        detail: { failureId },
      });
      return send(res, 200, { ok: true, id: failureId, resolvedAt: result.resolvedAt });
    }

    if (req.method === 'POST' && parts[0] === 'alerts' && parts[2] === 'acknowledge') {
      const key = parts[1] ?? '';
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
      // Acknowledgement is a management act: it shares the audited transaction.
      await store.mutateAdmin(auth.session.id, { action: 'alert-acknowledge', key }, { reason, requestId });
      const alert = await store.getAlert(key);
      if (!alert) return send(res, 404, { error: 'alert not found' });
      await log('info', 'alert_acknowledged', 'Alert acknowledged', { username: auth.user.username, detail: { key } });
      return send(res, 200, { alert });
    }

    if (req.method === 'POST' && parts[0] === 'alerts' && parts[2] === 'silence') {
      const key = parts[1] ?? '';
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const hours = body.hours === undefined ? 24 : Number(body.hours);
      if (!Number.isSafeInteger(hours) || hours < 1 || hours > 720) return send(res, 400, { code: 'INVALID_SILENCE', error: '静默时长必须是 1–720 小时' });
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
      // Silence is a recorded decision with an end time, not a deleted alert:
      // the rule keeps evaluating and the history stays visible.
      await store.mutateAdmin(auth.session.id, { action: 'alert-silence', key, hours }, { reason, requestId });
      await log('info', 'alert_silenced', 'Alert silenced', { username: auth.user.username, detail: { key, hours } });
      const alert = await store.getAlert(key);
      if (!alert) return send(res, 404, { error: 'alert not found' });
      return send(res, 200, { alert });
    }

    if (req.method === 'POST' && parts[0] === 'alerts' && parts[2] === 'unsilence') {
      const key = parts[1] ?? '';
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
      await store.mutateAdmin(auth.session.id, { action: 'alert-unsilence', key }, { reason, requestId });
      await log('info', 'alert_unsilenced', 'Alert silence cleared', { username: auth.user.username, detail: { key } });
      const alert = await store.getAlert(key);
      if (!alert) return send(res, 404, { error: 'alert not found' });
      return send(res, 200, { alert });
    }

    if (req.method === 'GET' && suffix === '/mfa') {
      const status = await deps.mfa.status(auth.user.username);
      const missing = await deps.mfa.administratorsWithoutMfa();
      return send(res, 200, {
        ...status,
        // Visibility for the policy: an operator can see who would be locked out before
        // switching the requirement on.
        required: String(settings.settings.effective('requireAdminMfa')) === 'on',
        administratorsWithoutMfa: missing,
        note: '两步验证保护的是管理后台登录：同一账号在本机记账端的登录不受影响。本地维护程序（所有者恢复）不要求验证码，那是需要服务器物理/文件系统访问权限的应急路径。',
      });
    }

    if (req.method === 'POST' && parts[0] === 'mfa' && parts[1] === 'enroll') {
      const existing = await deps.mfa.status(auth.user.username);
      if (existing.enabled) {
        return send(res, 409, { code: 'MFA_ALREADY_ENABLED', error: '两步验证已启用；如需重新绑定请先关闭' });
      }
      const enrollment = await deps.mfa.beginEnrollment(auth.user.username, auth.user.username);
      await log('info', 'mfa_enroll_started', 'Second factor enrollment started', { username: auth.user.username });
      // The secret is returned once, to the account that is enrolling it.
      return send(res, 200, enrollment);
    }

    if (req.method === 'POST' && parts[0] === 'mfa' && parts[1] === 'confirm') {
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const result = await deps.mfa.confirmEnrollment(auth.user.username, typeof body.code === 'string' ? body.code : '');
      if (!result.ok) {
        await log('warn', 'mfa_enroll_failed', 'Second factor confirmation failed', { username: auth.user.username, status: 400, detail: { reason: result.reason } });
        return send(res, 400, {
          code: result.reason === 'not-enrolled' ? 'MFA_NOT_ENROLLED' : 'MFA_CODE_INVALID',
          error: result.reason === 'not-enrolled' ? '请先开始绑定，再输入验证码' : '验证码不正确；请确认设备时间准确后重试',
        });
      }
      await store.mutateAdmin(auth.session.id, { action: 'mfa-enroll', accountId: auth.user.accountId }, { requestId: body.requestId as string | undefined });
      await log('info', 'mfa_enrolled', 'Second factor enabled for an administrator', { username: auth.user.username });
      // Recovery codes are shown exactly once, at the moment they are created.
      return send(res, 200, { ok: true, recoveryCodes: result.recoveryCodes });
    }

    if (req.method === 'POST' && parts[0] === 'mfa' && parts[1] === 'recovery-codes') {
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const result = await deps.mfa.regenerateRecoveryCodes(auth.user.username, typeof body.code === 'string' ? body.code : '');
      if (!result.ok) {
        await log('warn', 'mfa_recovery_regenerate_failed', 'Recovery code regeneration refused', { username: auth.user.username, status: 400 });
        return send(res, 400, { code: 'MFA_CODE_INVALID', error: '需要当前的验证码或一个未使用的恢复码才能重新生成' });
      }
      await store.mutateAdmin(auth.session.id, { action: 'mfa-recovery-codes', accountId: auth.user.accountId }, { requestId: body.requestId as string | undefined });
      await log('info', 'mfa_recovery_regenerated', 'Recovery codes regenerated', { username: auth.user.username });
      return send(res, 200, { ok: true, recoveryCodes: result.recoveryCodes });
    }

    if (req.method === 'POST' && parts[0] === 'mfa' && parts[1] === 'disable') {
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const policy = String(settings.settings.effective('requireAdminMfa')) === 'on';
      if (policy) {
        // With the policy on, disabling would immediately lock this administrator out; the
        // requirement has to be lifted first, which the owner can do from settings.
        return send(res, 409, { code: 'MFA_REQUIRED_BY_POLICY', error: '服务器要求管理员启用两步验证；请先由所有者关闭该要求' });
      }
      const result = await deps.mfa.disable(auth.user.username, typeof body.code === 'string' ? body.code : '');
      if (!result.ok) {
        await log('warn', 'mfa_disable_failed', 'Second factor disable refused', { username: auth.user.username, status: 400 });
        return send(res, 400, { code: 'MFA_CODE_INVALID', error: '关闭两步验证需要当前验证码或一个未使用的恢复码' });
      }
      await store.mutateAdmin(auth.session.id, { action: 'mfa-disable', accountId: auth.user.accountId }, { requestId: body.requestId as string | undefined });
      await log('info', 'mfa_disabled', 'Second factor disabled', { username: auth.user.username });
      return send(res, 200, { ok: true });
    }

    if (req.method === 'GET' && suffix === '/storage') {
      const composition = await blobStore.storageComposition();
      const diskFree = composition.diskFreeBytes;
      const diskTotal = composition.diskTotalBytes;
      return send(res, 200, {
        ...composition,
        cleanup: blobStore.cleanupStatus(),
        // Reported from the deployment record; the console never selects a backup path.
        backupDirectory: (await store.listBackupRecords(1)).backups[0]?.outputPath ?? null,
        note: '逻辑配额占用与物理磁盘占用分开显示；备份目录不在 Web 静态服务范围内。',
        diskFreeRatio: diskFree !== null && diskTotal ? Number((diskFree / diskTotal).toFixed(4)) : null,
      });
    }

    if (req.method === 'GET' && suffix === '/settings') {
      const stored: Record<string, number | string> = {};
      for (const field of SETTING_FIELDS) {
        const raw = await store.maintenanceState(`setting:${field.name}`);
        if (raw && raw['value'] !== undefined) stored[field.name] = raw['value'] as number | string;
      }
      return send(res, 200, {
        // A stored SMTP password is never echoed back: this page is screenshotted into support
        // threads. The placeholder means "unchanged" if it is saved again as-is.
        settings: SETTING_FIELDS.map((field) => settings.settings.resolve(field)).map((field) => (
          field.name === 'alertChannels' ? { ...field, value: maskChannelList(field.value) } : field
        )),
        stored: Object.fromEntries(Object.entries(stored).map(([name, value]) => [
          name,
          name === 'alertChannels' ? maskChannelList(value) : value,
        ])),
        environment: {
          registrationMode: await store.registrationMode(),
          accountProtection: deps.defaultProtection,
          custodyEnabled: deps.custodyEnabled,
          syncEnabled: deps.enableSync,
          webEnabled: deps.enableWeb,
          basePath: deps.basePath,
          httpsRequired: !deps.allowInsecureHttp,
          dataDir: deps.dataDir,
          databaseFile: deps.databaseFile,
        },
        secrets: {
          syncSecret: 'configured',
          ownerSetupToken: 'configured',
          custodyKey: 'configured',
        },
        version: { server: deps.version, schema: (await store.status()).schemaVersion },
        security: { accessTokenMinutes: deps.accessTokenMinutes, sessionDays: deps.sessionDays },
      });
    }

    if (req.method === 'POST' && suffix === '/settings') {
      if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '仅服务器所有者可以修改系统设置' });
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const updates = body.settings;
      if (typeof updates !== 'object' || updates === null || Array.isArray(updates)) return send(res, 400, { code: 'INVALID_SETTINGS', error: 'settings 必须是一个对象' });
      // Requiring a second factor is only safe if every administrator already has one: with the
      // policy on and a missing factor, that account can no longer sign in at all.
      if ((updates as JsonRecord)['requireAdminMfa'] === 'on'
        || (updates as JsonRecord)['requireAdminMfa'] === null && process.env.ADMIN_REQUIRE_MFA?.trim() === 'on') {
        const missing = await deps.mfa.administratorsWithoutMfa();
        if (missing.length) {
          return send(res, 409, {
            code: 'MFA_ENROLLMENT_INCOMPLETE',
            error: `启用前请先让这些管理员完成两步验证绑定：${missing.join('、')}`,
          });
        }
      }
      return void await withIdempotency(req, res, 'settings', updates, async () => {
        const incoming = updates as Record<string, unknown>;
        // A masked password coming back means "unchanged": keeping it verbatim would store the
        // placeholder as the real password and silently break the relay.
        if (typeof incoming['alertChannels'] === 'string' && incoming['alertChannels'].includes(SECRET_PLACEHOLDER)) {
          const storedValue = String(settings.settings.effective('alertChannels'));
          try {
            const next = parseAlertChannels(incoming['alertChannels']);
            const kept = mergeChannelSecrets(next, storedValue ? parseAlertChannels(storedValue) : []);
            incoming['alertChannels'] = JSON.stringify(kept);
          } catch (error) {
            return { status: 400, body: { code: 'INVALID_SETTING', error: error instanceof Error ? error.message : String(error) } };
          }
        }
        const saved = await settings.settings.save(incoming as Record<string, unknown>);
        await store.mutateAdmin(auth.session.id, { action: 'settings-save', keys: Object.keys(updates as JsonRecord) }, { requestId });
        await log('info', 'settings_updated', 'Runtime settings updated', { username: auth.user.username, detail: { keys: Object.keys(updates as JsonRecord) } });
        return { status: 200, body: { settings: saved.map((field) => field.name === 'alertChannels'
          ? { ...field, value: maskChannelList(field.value) } : field) } };
      });
    }

    /**
     * Declares or clears the maintenance window.
     *
     * Owner-only, and gated on a fresh login: this is the switch that decides whether the whole
     * fleet can write, so it belongs with role changes and session revocation rather than with
     * ordinary settings. The deployment-side procedure is still what stops the process; this
     * declares the window and closes the write gate.
     */
    if (suffix === '/maintenance') {
      if (auth.role !== 'owner') return send(res, 403, { code: 'OWNER_REQUIRED', error: '仅服务器所有者可以声明维护窗口' });
      if (req.method === 'GET') {
        const view = resolveMaintenance(await deps.maintenance.read());
        const counts = await store.countJobsByStatus();
        return send(res, 200, {
          maintenance: view,
          drain: drainView(deps.writeTracker, { running: counts['running'] ?? 0, queued: counts['queued'] ?? 0 }),
          procedure: {
            backupCommand: 'npm run server:backup -- --output <目录>',
            note: '后台不执行停服备份与生产恢复：这些流程必须先停掉服务本身。此页声明窗口并判断现在停机是否会中断写入。',
          },
        });
      }
      if (req.method === 'POST') {
        const body = await readBody(req, ADMIN_BODY_BYTES);
        const enabled = body.enabled;
        if (typeof enabled !== 'boolean') return send(res, 400, { code: 'INVALID_MAINTENANCE', error: 'enabled 必须是布尔值' });
        const rawMessage = typeof body.message === 'string' ? body.message.trim() : '';
        if (rawMessage.length > 300) return send(res, 400, { code: 'INVALID_MAINTENANCE', error: '维护说明不能超过 300 个字符' });
        // An unparseable or already-past end time is refused rather than stored: either one would
        // declare a window that silently does not apply, which looks identical to a working one.
        let until: string | null = null;
        if (typeof body.until === 'string' && body.until.trim()) {
          const parsed = Date.parse(body.until);
          if (!Number.isFinite(parsed)) return send(res, 400, { code: 'INVALID_MAINTENANCE', error: '结束时间无法识别，请使用 ISO 8601 时间' });
          if (parsed <= Date.now()) return send(res, 400, { code: 'INVALID_MAINTENANCE', error: '结束时间必须晚于当前时间' });
          until = new Date(parsed).toISOString();
        }
        return void await withIdempotency(req, res, `maintenance:${String(enabled)}`, { enabled, until, message: rawMessage }, async () => {
          await store.mutateAdmin(
            auth.session.id,
            enabled
              ? { action: 'maintenance-on', until, message: rawMessage }
              : { action: 'maintenance-off' },
            { reason: typeof body.reason === 'string' ? body.reason.slice(0, 200) : undefined, requestId },
          );
          await log(enabled ? 'warn' : 'info', enabled ? 'maintenance_enabled' : 'maintenance_disabled',
            enabled ? 'Maintenance window declared; client writes are refused' : 'Maintenance window cleared; client writes resumed',
            { username: auth.user.username, detail: { until } });
          const view = resolveMaintenance(await deps.maintenance.read());
          const counts = await store.countJobsByStatus();
          return { status: 200, body: { maintenance: view, drain: drainView(deps.writeTracker, { running: counts['running'] ?? 0, queued: counts['queued'] ?? 0 }) } };
        });
      }
    }

    if (req.method === 'GET' && suffix === '/audit') {
      const limit = Number(search.get('limit') ?? 50);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) return send(res, 400, { error: 'limit must be between 1 and 200' });
      const term = search.get('search')?.trim() ?? '';
      if (term.length > 128) return send(res, 400, { error: 'search must not exceed 128 characters' });
      const action = search.get('action') ?? '';
      if (action && !AUDIT_ACTIONS.includes(action)) return send(res, 400, { error: 'invalid action' });
      const from = optionalIso(search.get('from'), 'from');
      const until = optionalIso(search.get('until'), 'until');
      const { sort, error } = readListSort(search, AUDIT_SORT_OPTIONS, 'at');
      if (error) return send(res, 400, { error });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listAdminAudit({
        sort,
        ...(search.get('cursor') ? { cursor: search.get('cursor')! } : {}),
        limit,
        ...(term ? { search: term } : {}),
        ...(action ? { action } : {}),
        ...(search.get('actor') ? { actorAccountId: search.get('actor')! } : {}),
        ...(search.get('target') ? { targetAccountId: search.get('target')! } : {}),
        ...(from ? { from } : {}),
        ...(until ? { until } : {}),
      });
      const cache = new Map<string, string>();
      const entries = await Promise.all(page.entries.map(async (entry) => {
        const actor = await accountLabel(entry['actorAccountId'] as string, cache);
        const target = await accountLabel(entry['targetAccountId'] as string | null, cache);
        return {
          ...entry,
          actorName: actor,
          targetName: target,
          summary: describeAudit({ action: String(entry['action']), before: entry['before'], after: entry['after'], reason: entry['reason'] as string | null }, actor, target),
        };
      }));
      return send(res, 200, {
        entries,
        actions: AUDIT_ACTIONS,
        sort: { key: sort.key, direction: sort.direction },
        ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
      });
    }

    if (req.method === 'GET' && suffix === '/audit/export') {
      const format = search.get('format') ?? 'json';
      if (format !== 'json' && format !== 'csv') return send(res, 400, { error: 'format must be json or csv' });
      const action = search.get('action') ?? '';
      if (action && !AUDIT_ACTIONS.includes(action)) return send(res, 400, { error: 'invalid action' });
      const term = search.get('search')?.trim() ?? '';
      if (term.length > 128) return send(res, 400, { error: 'search must not exceed 128 characters' });
      const from = optionalIso(search.get('from'), 'from');
      const until = optionalIso(search.get('until'), 'until');
      const cache = new Map<string, string>();
      const exportSort = resolveSort(AUDIT_SORT_OPTIONS, 'at', 'at', 'desc');
      await log('info', 'audit_export_started', 'Management audit export started', {
        username: auth.user.username,
        detail: { format, action: action || 'all' },
      });
      const headers = ['at', 'action', 'actorAccountId', 'actorName', 'targetAccountId', 'targetName', 'reason', 'requestId', 'summary'];
      beginExport(res, format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8', format === 'json' ? 'management-audit.json' : 'management-audit.csv');
      try {
        await writeExportChunk(res, format === 'json'
          ? `{"exportedAt":${JSON.stringify(new Date().toISOString())},"rows":[`
          : `\ufeff${headers.join(',')}\n`);
        let cursor: string | undefined;
        let written = 0;
        for (;;) {
          const chunk = await store.listAdminAudit({
            sort: exportSort, ...(cursor ? { cursor } : {}), limit: 200,
            ...(action ? { action } : {}), ...(term ? { search: term } : {}),
            ...(search.get('actor') ? { actorAccountId: search.get('actor')! } : {}),
            ...(search.get('target') ? { targetAccountId: search.get('target')! } : {}),
            ...(from ? { from } : {}), ...(until ? { until } : {}),
          });
          const lines: string[] = [];
          for (const entry of chunk.entries) {
            const actor = await accountLabel(entry['actorAccountId'] as string, cache);
            const target = await accountLabel(entry['targetAccountId'] as string | null, cache);
            const row: Record<string, unknown> = {
              at: entry['at'], action: entry['action'], actorAccountId: entry['actorAccountId'],
              actorName: actor, targetAccountId: entry['targetAccountId'] ?? '', targetName: target,
              reason: entry['reason'] ?? '', requestId: entry['requestId'] ?? '',
              before: JSON.stringify(entry['before']), after: JSON.stringify(entry['after']),
              summary: describeAudit({ action: String(entry['action']), before: entry['before'], after: entry['after'], reason: entry['reason'] as string | null }, actor, target),
            };
            lines.push(format === 'json' ? `${written ? ',' : ''}${JSON.stringify(row)}`
              : `${headers.map((header) => escapeSpreadsheetCsvCell(row[header])).join(',')}\n`);
            written += 1;
          }
          if (lines.length) await writeExportChunk(res, lines.join(''));
          if (!chunk.nextCursor) break;
          cursor = chunk.nextCursor;
        }
        await log('info', 'audit_exported', 'Management audit exported', {
          username: auth.user.username,
          detail: { format, rows: written, action: action || 'all' },
        });
        res.end(format === 'json' ? `],"exportedCount":${written}}\n` : '');
      } catch (error) { res.destroy(error instanceof Error ? error : new Error(String(error))); }
      return;
    }

    if (req.method === 'GET' && suffix === '/audit/failures') {
      return send(res, 200, { failures: await store.listAdminFailures(50), note: '失败尝试单独记录，不与已回滚的事务审计混在一起。' });
    }

    if (req.method === 'GET' && suffix === '/database/verify') {
      const recorded = await store.maintenanceState('verification:database');
      return send(res, 200, {
        verification: recorded ?? { ok: null, result: 'not-run', note: '尚未执行深度校验，请在任务中心创建数据库完整性校验任务。' },
        mode: 'recorded',
      });
    }

    if (req.method === 'POST' && suffix === '/database/verify') {
      return void await withIdempotency(req, res, 'database.verify', {}, async () => {
        const job = await store.createJob({ type: 'database.integrity-check', params: {}, createdBy: auth.user.username });
        jobs.kick();
        return { status: 202, body: { job: withOutcome(job) } };
      });
    }

    if (req.method === 'GET' && suffix === '/quotas') {
      const limit = Number(search.get('limit') ?? 100);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) return send(res, 400, { error: 'limit must be between 1 and 500' });
      const { users, nextCursor } = await store.listUsers(search.get('cursor') ?? '', limit);
      return send(res, 200, {
        users: await Promise.all(users.map(async (user) => {
          const username = String(user['username']);
          const replica = await store.getReplica(username);
          const usage = await blobStore.usage(username, replica?.ledgerId);
          return { username, ...usage };
        })),
        dataDir: deps.dataDir,
        nextCursor,
      });
    }

    if (req.method === 'POST' && suffix === '/quotas/blobs/verify') {
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const accountId = typeof body.accountId === 'string' ? body.accountId : undefined;
      await assertJobAuthorized('blobs.verify', accountId);
      return void await withIdempotency(req, res, `blobs.verify:${accountId ?? 'all'}`, body, async () => {
        const job = await store.createJob({
          type: 'blobs.verify',
          params: accountId ? { accountId } : {},
          createdBy: auth.user.username,
          ...(accountId ? { targetAccountId: accountId } : {}),
        });
        jobs.kick();
        return { status: 202, body: { job: withOutcome(job) } };
      });
    }

    if (req.method === 'POST' && parts[0] === 'quotas' && parts[2] === 'blobs') {
      const username = parts[1] ?? '';
      const target = await assertManageTarget(username, true);
      const body = await readBody(req, ADMIN_BODY_BYTES);
      if (body.quotaBytes !== null && (!Number.isSafeInteger(body.quotaBytes)
        || Number(body.quotaBytes) < 1024 * 1024 || Number(body.quotaBytes) > 1024 ** 4)) {
        return send(res, 400, { error: 'invalid quotaBytes' });
      }
      return void await withIdempotency(req, res, `blob-quota:${target.accountId}`, body, async () => {
        await store.mutateAdmin(
          auth.session.id,
          { action: 'blob-quota', accountId: target.accountId, bytes: body.quotaBytes === null ? null : Number(body.quotaBytes) },
          { reason: typeof body.reason === 'string' ? body.reason.slice(0, 200) : undefined, requestId, expectedVersion: Number.isSafeInteger(body.expectedVersion) ? Number(body.expectedVersion) : undefined },
        );
        const usage = await blobStore.usage(username);
        await log('info', 'blob_quota_changed', 'Attachment quota changed', {
          username,
          detail: { quotaBytes: usage.quotaBytes, changedBy: auth.user.username },
        });
        return { status: 200, body: { username, usage } };
      });
    }

    if (req.method === 'POST' && parts[0] === 'quotas' && parts[2] === 'commits') {
      const username = parts[1] ?? '';
      const target = await assertManageTarget(username, true);
      const body = await readBody(req, ADMIN_BODY_BYTES);
      if (body.commitQuotaBytes !== null && (!Number.isSafeInteger(body.commitQuotaBytes)
        || Number(body.commitQuotaBytes) < 1024 * 1024 || Number(body.commitQuotaBytes) > 1024 ** 4)) {
        return send(res, 400, { error: 'invalid commitQuotaBytes' });
      }
      return void await withIdempotency(req, res, `commit-quota:${target.accountId}`, body, async () => {
        await store.mutateAdmin(
          auth.session.id,
          { action: 'commit-quota', accountId: target.accountId, bytes: body.commitQuotaBytes === null ? null : Number(body.commitQuotaBytes) },
          { reason: typeof body.reason === 'string' ? body.reason.slice(0, 200) : undefined, requestId, expectedVersion: Number.isSafeInteger(body.expectedVersion) ? Number(body.expectedVersion) : undefined },
        );
        await log('info', 'commit_quota_changed', 'Encrypted commit quota changed', {
          username,
          detail: { commitQuotaBytes: body.commitQuotaBytes, changedBy: auth.user.username },
        });
        return { status: 200, body: { ok: true } };
      });
    }

    /**
     * Run log export.
     *
     * The audit could be exported and the run log could not, so handing a failure to someone
     * else meant a screenshot. This mirrors the audit export — same formats, same filters, same
     * cap — and adds the redaction the audit export relies on being unnecessary: log detail is
     * free-form, so secrets are removed by key name *and* by value shape rather than by trusting
     * every current log call site.
     */
    if (req.method === 'GET' && suffix === '/logs/export') {
      const format = search.get('format') ?? 'json';
      if (format !== 'json' && format !== 'csv') return send(res, 400, { error: 'format must be json or csv' });
      const from = optionalIso(search.get('from'), 'from');
      const until = optionalIso(search.get('until'), 'until');
      const level = search.get('level') ?? '';
      if (level && !['debug', 'info', 'warn', 'error'].includes(level)) return send(res, 400, { error: 'invalid level' });
      const term = (search.get('search') ?? '').trim();
      if (term.length > 128) return send(res, 400, { error: 'search must not exceed 128 characters' });
      const username = (search.get('username') ?? '').trim();
      if (username.length > 64) return send(res, 400, { error: 'username must not exceed 64 characters' });
      const requestId = (search.get('requestId') ?? '').trim();
      if (requestId.length > 64) return send(res, 400, { error: 'requestId must not exceed 64 characters' });
      const action = (search.get('action') ?? '').trim();
      if (action.length > 64) return send(res, 400, { error: 'action must not exceed 64 characters' });

      await log('info', 'logs_export_started', 'Run log export started', {
        username: auth.user.username,
        detail: { format, level: level || 'all', redacted: true },
      });
      const redaction = '导出的日志已按字段名与取值形态脱敏：令牌、密钥、邀请码与重置码不会出现在文件里；账号 ID、任务 ID 与请求 ID 保留，否则导出无法与后台对应。';
      const headers = ['at', 'level', 'action', 'message', 'ip', 'username', 'status', 'requestId', 'detail'];
      beginExport(res, format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8', format === 'json' ? 'run-log.json' : 'run-log.csv');
      try {
        await writeExportChunk(res, format === 'json'
          ? `{"exportedAt":${JSON.stringify(new Date().toISOString())},"redaction":${JSON.stringify(redaction)},"rows":[`
          : `\ufeff${headers.join(',')}\n`);
        let cursor: string | undefined;
        let written = 0;
        for (;;) {
          const chunk = await store.listLogs({
            limit: 200,
            ...(level ? { level } : {}), ...(from ? { from } : {}),
            ...(until ? { until } : {}), ...(term ? { search: term } : {}),
            ...(requestId ? { requestId } : {}), ...(username ? { username } : {}),
            ...(action ? { action } : {}), ...(cursor ? { cursor } : {}),
          });
          const lines: string[] = [];
          for (const entry of chunk.logs) {
            const detailRequestId = typeof entry.detail?.['requestId'] === 'string' ? entry.detail['requestId'] : '';
            const row: Record<string, unknown> = {
              at: entry.at, level: entry.level, action: entry.action,
              message: redactText(entry.message), ip: entry.ip ?? '',
              username: entry.username ?? '', status: entry.status ?? '',
              requestId: detailRequestId,
              detail: entry.detail ? JSON.stringify(redactForExport(entry.detail)) : '',
            };
            lines.push(format === 'json' ? `${written ? ',' : ''}${JSON.stringify(row)}`
              : `${headers.map((header) => escapeSpreadsheetCsvCell(row[header])).join(',')}\n`);
            written += 1;
          }
          if (lines.length) await writeExportChunk(res, lines.join(''));
          if (!chunk.nextCursor) break;
          cursor = chunk.nextCursor;
        }
        await log('info', 'logs_exported', 'Run log exported', {
          username: auth.user.username,
          detail: { format, rows: written, level: level || 'all', redacted: true },
        });
        res.end(format === 'json' ? `],"exportedCount":${written}}\n` : '');
      } catch (error) { res.destroy(error instanceof Error ? error : new Error(String(error))); }
      return;
    }

    if (req.method === 'GET' && suffix === '/logs/summary') {
      const range = search.get('range') ?? '24h';
      if (!['1h', '24h', '7d', '30d', '90d'].includes(range)) return send(res, 400, { error: 'range must be 1h, 24h, 7d, 30d or 90d' });
      const spanMs = range === '1h' ? 3_600_000 : range === '24h' ? 86_400_000
        : (range === '7d' ? 7 : range === '30d' ? 30 : 90) * 86_400_000;
      const granularity = range === '1h' ? 'minute' : range === '24h' ? 'hour' : 'day';
      const until = new Date();
      const from = new Date(until.getTime() - spanMs);
      const buckets = await store.logLevelTrend(from.toISOString(), until.toISOString(), granularity);
      const totals = buckets.reduce((sum, bucket) => ({
        info: sum.info + bucket.info, warn: sum.warn + bucket.warn, error: sum.error + bucket.error,
      }), { info: 0, warn: 0, error: 0 });
      return send(res, 200, {
        range, granularity, from: from.toISOString(), until: until.toISOString(), buckets, totals,
        note: '趋势只统计当前保留的运行日志；早于保留上限的记录已经裁剪，空白分桶不等于服务没有运行。',
      });
    }

    if (req.method === 'GET' && suffix === '/logs') {
      const limit = Math.min(Math.max(Number(search.get('limit') ?? 100), 1), 5_000);
      if (!Number.isSafeInteger(limit)) return send(res, 400, { error: 'invalid limit' });
      const from = optionalIso(search.get('from'), 'from');
      const until = optionalIso(search.get('until'), 'until');
      const username = (search.get('username') ?? '').trim();
      if (username.length > 64) return send(res, 400, { error: 'username must not exceed 64 characters' });
      const term = (search.get('search') ?? '').trim();
      if (term.length > 128) return send(res, 400, { error: 'search must not exceed 128 characters' });
      const requestId = (search.get('requestId') ?? '').trim();
      if (requestId.length > 64) return send(res, 400, { error: 'requestId must not exceed 64 characters' });
      const { sort, error } = readListSort(search, LOG_SORT_OPTIONS, 'at');
      if (error) return send(res, 400, { error });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listLogs({
        limit,
        sort,
        ...(search.get('level') ? { level: search.get('level')! } : {}),
        ...(from ? { from } : {}),
        ...(until ? { until } : {}),
        ...(search.get('cursor') ? { cursor: search.get('cursor')! } : {}),
        ...(requestId ? { requestId } : {}),
        ...(username ? { username } : {}),
        ...(term ? { search: term } : {}),
        ...(search.get('action') ? { action: search.get('action')! } : {}),
      });
      // The action list comes from the table, so the filter stays correct as actions are added.
      return send(res, 200, { ...page, actions: await store.listLogActions(), sort: { key: sort.key, direction: sort.direction } });
    }

    if (req.method === 'GET' && suffix === '/users') {
      const limit = Math.min(Math.max(Number(search.get('limit') ?? 100), 1), 500);
      if (!Number.isSafeInteger(limit)) return send(res, 400, { error: 'invalid limit' });
      const role = search.get('role') ?? '';
      const state = search.get('state') ?? '';
      const protection = search.get('protection') ?? '';
      const quota = search.get('quota') ?? '';
      if (!['', 'owner', 'admin', 'viewer', 'member'].includes(role) || !['', 'enabled', 'disabled'].includes(state)) return send(res, 400, { error: 'invalid filter' });
      if (!['', 'managed', 'relay', 'none'].includes(protection) || !['', 'ok', 'warning', 'over'].includes(quota)) return send(res, 400, { error: 'invalid filter' });
      const { sort, error } = readListSort(search, USER_SORT_OPTIONS, 'created');
      if (error) return send(res, 400, { error });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listUsers(search.get('cursor') ?? '', limit, { search: (search.get('search') ?? '').slice(0, 128), role, state, protection, quota, sort });
      // The resolved sort is echoed so the page shows what the server actually did, not what it
      // asked for.
      return send(res, 200, { ...page, sort: { key: sort.key, direction: sort.direction } });
    }

    if (req.method === 'GET' && suffix === '/devices') {
      const limit = Number(search.get('limit') ?? 100);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) return send(res, 400, { error: 'limit must be between 1 and 500' });
      const term = search.get('search') ?? '';
      if (term.length > 128) return send(res, 400, { error: 'search must not exceed 128 characters' });
      const { users, nextCursor } = await store.listUsers(search.get('cursor') ?? '', limit, { search: term, ...(auth.role === 'admin' ? { role: 'member' } : {}) });
      const devices = (await Promise.all(users.filter((user) => auth.role === 'owner' || user['role'] === 'member').map(async (user) =>
        (await store.listSessions(String(user['username']))).map((session) => ({ ...publicSession(session), accountId: user['accountId'], role: user['role'] }))))).flat();
      return send(res, 200, { devices, nextCursor, paginationUnit: 'account' });
    }

    /**
     * Reports the preview already open for an account, if any.
     *
     * This must never open one. `registry.open` decrypts the user's ledger and replay it; a GET
     * that did that would turn a page load into an unaudited read with no fresh-login check and
     * no recorded reason — the exact act POST is guarded for. A GET answers "is there one?", and
     * `undefined` is the honest answer to "no".
     */
    if (req.method === 'GET' && parts[0] === 'users' && parts[2] === 'preview') {
      const username = decodeURIComponent(parts[1] ?? '');
      if (!await store.getUser(username)) return send(res, 404, { error: 'user not found' });
      if (auth.role !== 'owner') await assertManageTarget(username);
      const preview = deps.ledgerPreview?.find(username);
      if (!preview) return send(res, 404, { code: 'PREVIEW_NOT_OPEN', error: '当前没有打开的预览' });
      return send(res, 200, previewSummary(preview));
    }

    /**
     * Opening a preview decrypts a user's ledger, so it counts as a sensitive act: a fresh
     * login is required and the operator's reason is recorded before any data is returned.
     */
    if (req.method === 'POST' && parts[0] === 'users' && parts[2] === 'preview') {
      const username = decodeURIComponent(parts[1] ?? '');
      return void await withIdempotency(req, res, `ledger-preview:${username}`, {}, async () => {
        const target = await store.getUser(username);
        if (!target) return { status: 404, body: { error: 'user not found' } };
        if (auth.role !== 'owner') await assertManageTarget(username);
        const { reason } = await readBody(req, ADMIN_BODY_BYTES);
        const preview = await requireLedgerPreview(username);
        const summary = previewSummary(preview);
        await store.mutateAdmin(auth.session.id, {
          action: 'ledger-preview-open', accountId: target.accountId, previewId: preview.id,
        }, { reason: typeof reason === 'string' ? reason : '', requestId });
        await log('warn', 'ledger_preview_opened', 'Operator opened a ledger preview', {
          username,
          detail: { previewId: preview.id, by: auth.user.username, transactions: summary.transactionCount },
        });
        return { status: 201, body: summary };
      });
    }

    if (req.method === 'GET' && parts[0] === 'previews' && parts[2] === 'backup') {
      const previewId = decodeURIComponent(parts[1] ?? '');
      const preview = deps.ledgerPreview?.read(previewId);
      // An expired or unknown id is not a transient failure: the operator has to open a new
      // preview instead of retrying this one.
      if (!preview) return send(res, 410, { code: 'PREVIEW_EXPIRED', error: '预览已过期，请重新打开' });
      return send(res, 200, preview.backup as unknown as JsonRecord);
    }

    /**
     * One attachment body, decrypted on the way out.
     *
     * The bytes are the user's own file and cannot be handed over without opening them here: the
     * operator's console holds no ledger key. The request names a content hash, never a blob id —
     * the id is derived from the preview's own key material, so this can only ever reach an object
     * this ledger can already decrypt. The response is a download, never inline: nothing renders a
     * user's arbitrary file inside the admin page.
     */
    if (req.method === 'GET' && parts[0] === 'previews' && parts[2] === 'attachments') {
      const previewId = decodeURIComponent(parts[1] ?? '');
      const sha256 = decodeURIComponent(parts[3] ?? '').toLowerCase();
      const opened = await deps.ledgerPreview?.decryptAttachment(previewId, sha256);
      // Undefined covers both "no such session" and "session ended mid-request"; either way the
      // operator has to reopen the preview rather than retry this one.
      if (!opened) return send(res, 410, { code: 'PREVIEW_EXPIRED', error: '预览已过期，请重新打开' });
      // Reading a file is an act worth recording: the log records *that* it was looked at, never
      // the contents.
      await log('warn', 'ledger_preview_attachment_read', 'Operator downloaded a previewed attachment', {
        username: opened.session.username,
        detail: { previewId, by: auth.user.username, sha256: sha256.slice(0, 16), bytes: opened.file.bytes.byteLength },
      });
      return sendDownload(res, 200, opened.file.bytes, opened.file.mimeType, opened.file.fileName);
    }

    if (req.method === 'DELETE' && parts[0] === 'previews') {
      const previewId = decodeURIComponent(parts[1] ?? '');
      const preview = deps.ledgerPreview?.read(previewId);
      if (!preview) return send(res, 200, { ok: true });
      deps.ledgerPreview?.close(previewId);
      await log('info', 'ledger_preview_closed', 'Operator closed a ledger preview', {
        username: preview.username,
        detail: { previewId, by: auth.user.username },
      });
      return send(res, 200, { ok: true });
    }

    if (req.method === 'GET' && parts[0] === 'users' && parts[2] === 'devices') {
      const username = parts[1] ?? '';
      if (!await store.getUser(username)) return send(res, 404, { error: 'user not found' });
      if (auth.role !== 'owner') await assertManageTarget(username);
      return send(res, 200, { devices: (await store.listSessions(username)).map(publicSession) });
    }

    if (req.method === 'POST' && parts[0] === 'sessions' && parts[2] === 'revoke') {
      const sessionId = parts[1] ?? '';
      return void await withIdempotency(req, res, `revoke-session:${sessionId}`, {}, async () => {
        await store.mutateAdmin(auth.session.id, { action: 'revoke-session', sessionId }, { requestId });
        const targetSession = await store.getSession(sessionId);
        if (!targetSession) throw new ServerStoreError('NOT_FOUND', 404, 'session not found');
        await log('info', 'device_revoked', 'Revoked sync device session', {
          username: targetSession.username,
          detail: { sessionId: targetSession.id, deviceId: targetSession.deviceId, changedBy: auth.user.username },
        });
        return { status: 200, body: { device: publicSession(targetSession) } };
      });
    }

    if (req.method === 'POST' && parts[0] === 'users' && parts[2] === 'disable') {
      const username = parts[1] ?? '';
      if (username.toLocaleLowerCase() === auth.user.username.toLocaleLowerCase()) {
        return send(res, 409, { code: 'OWNER_CANNOT_BE_DISABLED', error: 'administrator cannot disable the current account' });
      }
      const body = await readBody(req, ADMIN_BODY_BYTES);
      if (typeof body.disabled !== 'boolean') return send(res, 400, { error: 'disabled must be a boolean' });
      const target = await assertManageTarget(username);
      return void await withIdempotency(req, res, `state:${target.accountId}:${String(body.disabled)}`, body, async () => {
        const affected = body.disabled ? await store.countActiveSessionsForAccount(target.accountId) : 0;
        await store.mutateAdmin(
          auth.session.id,
          { action: 'state', accountId: target.accountId, disabled: body.disabled as boolean },
          { reason: typeof body.reason === 'string' ? body.reason.slice(0, 200) : undefined, requestId, expectedVersion: Number.isSafeInteger(body.expectedVersion) ? Number(body.expectedVersion) : undefined },
        );
        const targetUser = (await store.getUser(username))!;
        await log('info', targetUser.disabled ? 'user_disabled' : 'user_enabled', targetUser.disabled ? 'Disabled sync user' : 'Enabled sync user', {
          username,
          detail: { changedBy: auth.user.username, revokedSessions: affected },
        });
        return {
          status: 200,
          body: {
            user: {
              username: targetUser.username,
              role: await store.roleForUser(targetUser.username),
              disabled: targetUser.disabled,
              createdAt: targetUser.createdAt,
              updatedAt: targetUser.updatedAt,
              lastLoginAt: targetUser.lastLoginAt ?? null,
            },
            revokedSessions: affected,
          },
        };
      });
    }

    if (req.method === 'GET' && suffix === '/registration/growth') {
      const range = search.get('range') ?? '90d';
      if (!['30d', '90d', '365d', 'all'].includes(range)) return send(res, 400, { error: 'range must be 30d, 90d, 365d or all' });
      const granularity = search.get('granularity') ?? (range === '365d' || range === 'all' ? 'month' : 'day');
      if (granularity !== 'day' && granularity !== 'month') return send(res, 400, { error: 'granularity must be day or month' });
      const spanMs = range === '30d' ? 30 : range === '90d' ? 90 : range === '365d' ? 365 : null;
      const until = new Date();
      const from = spanMs === null ? undefined : new Date(until.getTime() - spanMs * 86_400_000);
      const [growth, attribution] = await Promise.all([
        store.registrationGrowth({
          granularity,
          ...(from ? { from: from.toISOString() } : {}),
          until: until.toISOString(),
        }),
        // Attribution covers the whole history on purpose: "how many did invitations ever bring
        // in" is the question, and the range only narrows the per-batch view.
        store.inviteAttribution(from ? { from: from.toISOString() } : {}),
      ]);
      res.setHeader('Cache-Control', 'no-store');
      return send(res, 200, {
        range,
        granularity,
        from: from ? from.toISOString() : null,
        until: until.toISOString(),
        growth,
        attribution,
      });
    }

    if (req.method === 'GET' && suffix === '/invites') {
      const cursor = search.get('cursor') ?? '';
      const limit = Number(search.get('limit') ?? 25);
      const state = search.get('state') ?? '';
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !['', 'available', 'used', 'revoked', 'expired'].includes(state)) {
        return send(res, 400, { error: 'invalid invitation pagination or filter' });
      }
      const { sort, error } = readListSort(search, INVITE_SORT_OPTIONS, 'created');
      if (error) return send(res, 400, { error });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      res.setHeader('Cache-Control', 'no-store');
      const page = await store.listInvitesPage(cursor, limit, state, sort);
      // The cursor is `sort~dir~key|rowid`; the key is a date or a state, never the code.
      return send(res, 200, { ...page, sort: { key: sort.key, direction: sort.direction } });
    }

    if (req.method === 'POST' && suffix === '/invites') {
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const code = typeof body.code === 'string' && body.code.trim() ? body.code.trim() : (await import('node:crypto')).randomBytes(12).toString('base64url');
      const days = body.days === undefined ? 7 : Number(body.days);
      if (!Number.isInteger(days) || days < 1 || days > 30) return send(res, 400, { error: 'invite expiry must be 1–30 days' });
      return void await withIdempotency(req, res, 'invite-create', body, async () => {
        await store.mutateAdmin(
          auth.session.id,
          { action: 'invite-create', code, expiresAt: new Date(Date.now() + days * 86_400_000).toISOString() },
          { reason: typeof body.reason === 'string' ? body.reason.slice(0, 200) : undefined, requestId },
        );
        const invite = await store.getInvite(code);
        await log('info', 'invite_created', 'Created registration invite', { username: auth.user.username });
        return { status: 200, body: { invite } };
      });
    }

    if (req.method === 'POST' && parts[0] === 'invites' && parts[2] === 'disable') {
      const code = parts[1] ?? '';
      const body = await readBody(req, ADMIN_BODY_BYTES);
      if (typeof body.disabled !== 'boolean') return send(res, 400, { error: 'disabled must be a boolean' });
      return void await withIdempotency(req, res, `invite-state:${code}:${String(body.disabled)}`, body, async () => {
        await store.mutateAdmin(auth.session.id, { action: 'invite-state', code, disabled: body.disabled as boolean }, { requestId });
        const invite = await store.getInvite(code);
        if (!invite) throw new ServerStoreError('NOT_FOUND', 404, 'invite not found');
        await log('info', invite.disabled ? 'invite_disabled' : 'invite_enabled', invite.disabled ? 'Disabled invite' : 'Enabled invite', { username: auth.user.username });
        return { status: 200, body: { invite } };
      });
    }

    if (req.method === 'GET' && suffix === '/registration') return send(res, 200, {
      mode: await store.registrationMode(), sourceNodeId: await store.registrationPolicySource(),
    });
    if (req.method === 'POST' && suffix === '/registration') {
      const body = await readBody(req, ADMIN_BODY_BYTES);
      const mode = body.mode;
      if (mode !== 'open' && mode !== 'invite' && mode !== 'closed') return send(res, 400, { error: 'invalid registration mode' });
      return void await withIdempotency(req, res, 'registration', body, async () => {
        await store.mutateAdmin(auth.session.id, { action: 'registration', mode: mode as RegistrationMode }, { reason: typeof body.reason === 'string' ? body.reason.slice(0, 200) : undefined, requestId });
        await log('info', 'registration_mode_changed', 'Changed registration mode', { username: auth.user.username, detail: { mode } });
        return { status: 200, body: { mode } };
      });
    }

    return send(res, 404, { error: 'not found' });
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

function publicSession(session: Awaited<ReturnType<SyncServerStore['getSession']>>) {
  return session ? {
    id: session.id,
    username: session.username,
    deviceId: session.deviceId,
    deviceName: session.deviceName,
    kind: session.kind,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    expiresAt: session.expiresAt,
    lastSeenAt: session.lastSeenAt,
    lastIp: session.lastIp ?? null,
    revokedAt: session.revokedAt ?? null,
    active: !session.revokedAt && session.expiresAt > new Date().toISOString(),
  } : undefined;
}

export type AdminRouter = ReturnType<typeof createAdminRouter>;
export type { AdminAlert, AdminAuth };
