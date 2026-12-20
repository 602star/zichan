import { ADMIN_BODY_BYTES, readBody, send, sendDownload } from '../../http-util.js';
import {
  ServerStoreError,
  INVITE_SORT_OPTIONS,
  USER_SORT_OPTIONS,
  type JsonRecord,
  type RegistrationMode,
} from '../../store.js';
import {
  cursorGuard,
  publicSession,
  readListSort,
  readPageNumber,
  type AdminRouteContext,
  type AdminRouteRequest,
} from './helpers.js';

export async function handleAdminUsersInvitesRoutes(request: AdminRouteRequest, ctx: AdminRouteContext): Promise<void> {
  let { req, res, suffix, parts, search, auth, requestId } = request;
  const { deps, store, log, withIdempotency , assertManageTarget, requireLedgerPreview, previewSummary } = ctx;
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
      const { page: pageParam, error: pageError } = readPageNumber(search);
      if (pageError) return send(res, 400, { error: pageError });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      const page = await store.listUsers(search.get('cursor') ?? '', limit, { search: (search.get('search') ?? '').slice(0, 128), role, state, protection, quota, sort, ...(pageParam ? { page: pageParam } : {}) });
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
      const { page: pageParam, error: pageError } = readPageNumber(search);
      if (pageError) return send(res, 400, { error: pageError });
      const guard = cursorGuard(search, sort);
      if (!guard.ok) return send(res, 400, { code: guard.code, error: guard.error });
      res.setHeader('Cache-Control', 'no-store');
      const page = await store.listInvitesPage(cursor, limit, state, sort, pageParam);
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
}
