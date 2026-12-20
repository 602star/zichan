import { dayOfInstant } from '@zichan/core';
import { ADMIN_BODY_BYTES, readBody, send } from '../../http-util.js';
import { isJobType, jobParamsFor } from '../../jobs.js';
import { importMaintenanceRecords } from '../../maintenance-records.js';
import { drainView, resolveMaintenance } from '../../maintenance-mode.js';
import { adminTimeWindow, AdminTimeWindowError } from '../../admin-time-window.js';
import { executorStatus } from '../../backup-executor-state.js';
import {
  BACKUP_SORT_OPTIONS,
  JOB_SORT_OPTIONS,
  SESSION_SORT_OPTIONS,
  SYNC_EVENT_SORT_OPTIONS,
  type JsonRecord,
  type MetricBucket,
} from '../../store.js';
import {
  SYNC_EVENT_CATEGORIES,
  cursorGuard,
  optionalIso,
  readListSort,
  readPageNumber,
  type AdminRouteContext,
  type AdminRouteRequest,
} from './helpers.js';

export async function handleAdminMonitoringRoutes(request: AdminRouteRequest, ctx: AdminRouteContext): Promise<void> {
  const { req, res, suffix, parts, search, auth, requestId } = request;
  const { deps, store, blobStore, settings, metrics, jobs, log, systemMonitor, withIdempotency , assertJobAuthorized, withOutcome } = ctx;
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
        observabilityDatabase: await store.observabilityDatabaseStats().catch(() => null),
        observabilityStorage: await store.observabilityStorageBytes(),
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
        observabilityDatabase: await store.observabilityDatabaseStats().catch(() => null),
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
      const { page: pageParam, error: pageError } = readPageNumber(search);
      if (pageError) return send(res, 400, { error: pageError });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listSessionsPage({
        limit,
        ...(accountId ? { accountId } : {}),
        ...(search.get('cursor') ? { cursor: search.get('cursor')! } : {}),
        ...(pageParam ? { page: pageParam } : {}),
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
      const { page: pageParam, error: pageError } = readPageNumber(search);
      if (pageError) return send(res, 400, { error: pageError });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listSyncEvents({
        limit,
        sort,
        ...(search.get('cursor') ? { cursor: search.get('cursor')! } : {}),
        ...(pageParam ? { page: pageParam } : {}),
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
      const { page: pageParam, error: pageError } = readPageNumber(search);
      if (pageError) return send(res, 400, { error: pageError });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listJobs({
        limit,
        ...(status ? { status } : {}),
        ...(search.get('type') ? { type: search.get('type')! } : {}),
        ...(search.get('accountId') ? { accountId: search.get('accountId')! } : {}),
        ...(search.get('cursor') ? { cursor: search.get('cursor')! } : {}),
        ...(pageParam ? { page: pageParam } : {}),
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
      const { page: pageParam, error: pageError } = readPageNumber(search);
      if (pageError) return send(res, 400, { error: pageError });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listBackupRecords(limit, {
        sort,
        ...(search.get('cursor') ? { cursor: search.get('cursor')! } : {}),
        ...(pageParam ? { page: pageParam } : {}),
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
}
