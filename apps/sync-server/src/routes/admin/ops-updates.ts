import { createHash } from 'node:crypto';
import { ServerStoreError } from '../../store.js';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ADMIN_BODY_BYTES, pathParts, readBody, send, sendDownload } from '../../http-util.js';
import { redactForExport } from '../../log-redaction.js';
import { summarizeRequests } from '../../observability.js';
import { adminTimeWindow, AdminTimeWindowError } from '../../admin-time-window.js';
import { LogQueryError, logCsv, parseLogQuery, LOG_EXPORT_FIELDS } from '../../log-workspace.js';
import { readContainerLogs } from '../../container-log-source.js';
import {
  type AdminRouteContext,
  type AdminRouteRequest,
} from './helpers.js';

export async function handleAdminOpsRoutes(request: AdminRouteRequest, ctx: AdminRouteContext): Promise<void> {
  const { req, res, suffix, parts, search, auth, requestId } = request;
  const { deps, store, blobStore, metrics, log, updater, withIdempotency } = ctx;
    if (req.method === 'GET' && suffix.startsWith('/log-workspace/')) {
      const [category, operation] = suffix.slice('/log-workspace/'.length).split('/');
      try {
        if (operation && operation !== 'export') return send(res, 404, { error: 'unknown log operation' });
        const exportQuery = new URLSearchParams(search);
        if (operation === 'export') { exportQuery.delete('cursor'); exportQuery.delete('page'); exportQuery.delete('id'); }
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
        const mainPingMs = performance.now() - started;
        const obsStarted = performance.now();
        const obsStats = await store.observabilityDatabaseStats().catch(() => null);
        const obsPingMs = performance.now() - obsStarted;
        const fileSize = async (path: string) => stat(path).then((info) => info.size, () => 0);
        const obsFile = store.observabilityDatabaseFile;
        const [obsDbBytes, obsWalBytes, obsShmBytes] = obsFile === ':memory:' ? [0, 0, 0] : await Promise.all([
          fileSize(obsFile), fileSize(`${obsFile}-wal`), fileSize(`${obsFile}-shm`),
        ]);
        return send(res, 200, envelope({ engine: 'sqlite', available: true, pingMs: mainPingMs, ...database,
          observability: obsStats ? {
            available: true, pingMs: obsPingMs, ...obsStats,
            databaseBytes: obsDbBytes, walBytes: obsWalBytes, shmBytes: obsShmBytes,
          } : { available: false },
          unsupportedFields: ['pgPool', 'pgStatActivity', 'queryP95', 'busyCount'], note: '轻量 PRAGMA 探针（含主库与独立监控日志库）。慢 SQL 与 BUSY 计数尚未接入统一 SQL 包装层；完整校验与表扫描请在存储维护中手动执行。' }, 'sqlite_pragma', new Date().toISOString()));
      }
      return send(res, 404, { code: 'OBS_NOT_FOUND', error: 'unknown observability endpoint' });
    }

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
      request.suffix = `/${group}/${encodeURIComponent(target.username)}/${parts[2] === 'state' ? 'disable' : parts[2]}`;
      request.parts = pathParts(request.suffix);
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
}
