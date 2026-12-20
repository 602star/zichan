import { describeAudit } from '../../audit-description.js';
import { ADMIN_BODY_BYTES, readBody, send } from '../../http-util.js';
import { resolveSort } from '../../list-sort.js';
import { drainView, resolveMaintenance } from '../../maintenance-mode.js';
import { mergeChannelSecrets, parseAlertChannels, SECRET_PLACEHOLDER } from '../../alert-channels.js';
import { redactForExport, redactText } from '../../log-redaction.js';
import { SETTING_FIELDS } from '../../settings.js';
import {
  AUDIT_SORT_OPTIONS,
  LOG_SORT_OPTIONS,
  type JsonRecord,
} from '../../store.js';
import {
  AUDIT_ACTIONS,
  beginExport,
  cursorGuard,
  escapeSpreadsheetCsvCell,
  maskChannelList,
  optionalIso,
  readListSort,
  writeExportChunk,
  type AdminRouteContext,
  type AdminRouteRequest,
} from './helpers.js';

export async function handleAdminSettingsAuditRoutes(request: AdminRouteRequest, ctx: AdminRouteContext): Promise<void> {
  const { req, res, suffix, parts, search, auth, requestId } = request;
  const { deps, store, blobStore, settings, jobs, log, accountLabel, withIdempotency , assertJobAuthorized, withOutcome, assertManageTarget } = ctx;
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
        observabilityStorage: await store.observabilityStorageBytes(),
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
}
