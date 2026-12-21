import type { IncomingMessage, ServerResponse } from 'node:http';
import type { EncryptedBlobStore } from '../../blob-store.js';
import type { JobRunner } from '../../jobs.js';
import { cursorMatchesSort, readCursor, resolveSort, type ResolvedSort, type SortOption } from '../../list-sort.js';
import type { MaintenanceState, WriteTracker } from '../../maintenance-mode.js';
import { maskChannel, parseAlertChannels, type EmailChannel } from '../../alert-channels.js';
import type { MetricsService } from '../../metrics.js';
import type { SettingsFacade } from '../../settings.js';
import {
  ServerStoreError,
  type AccountRole,
  type AdminJob,
  type AdminJobType,
  type JsonRecord,
  type ServerLog,
  type SyncServerStore,
  type SyncUser,
} from '../../store.js';
import type { MfaService } from '../../mfa.js';
import type { LedgerPreviewRegistry, LedgerPreviewSession } from '../../ledger-preview.js';
import type { createSystemMonitor } from '../../system-monitor.js';
import type { createUpdater } from '../../updater.js';

export interface AdminRouteRequest {
  req: IncomingMessage;
  res: ServerResponse;
  suffix: string;
  parts: string[];
  search: URLSearchParams;
  auth: AdminAuth;
  requestId: string;
}

export interface AdminRouteContext {
  deps: AdminRouterDeps;
  store: SyncServerStore;
  blobStore: EncryptedBlobStore;
  settings: SettingsFacade;
  metrics: MetricsService;
  jobs: JobRunner;
  log: AdminRouterDeps['log'];
  systemMonitor: AdminRouterDeps['systemMonitor'];
  updater: ReturnType<typeof createUpdater>;
  accountLabel: (accountId: string | null | undefined, cache: Map<string, string>) => Promise<string>;
  withIdempotency: (
    req: IncomingMessage,
    res: ServerResponse,
    action: string,
    payload: unknown,
    run: () => Promise<{ status: number; body: JsonRecord }>,
  ) => Promise<void>;
  assertManageTarget: (username: string, quota?: boolean) => Promise<SyncUser>;
  requireLedgerPreview: (username: string) => Promise<LedgerPreviewSession>;
  previewSummary: (preview: LedgerPreviewSession) => JsonRecord;
  assertJobAuthorized: (type: AdminJobType, accountId?: string) => Promise<SyncUser | undefined>;
  withOutcome: (job: AdminJob) => AdminJob & { outcome: string };
}

/** Task types that only the server owner may create, re-run or cancel. */
export const JOB_OWNER_ONLY: AdminJobType[] = ['backup.verify', 'restore.drill'];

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
  /** Optional SMTP transport override for deterministic testing. */
  emailSender?: (
    channel: EmailChannel,
    message: { to: string[]; subject: string; body: string; html?: string; fromName?: string; replyTo?: string },
  ) => Promise<void>;
}

export interface AdminAuth {
  user: { username: string; accountId: string; disabled: boolean };
  session: { id: string; createdAt: string; expiresAt: string; kind: string };
  role: AccountRole;
}

export const AUDIT_ACTIONS = [
  'role', 'state', 'commit-quota', 'blob-quota', 'registration', 'revoke-session',
  'invite-create', 'invite-state', 'password-reset-issue', 'password-reset-revoke', 'password-reset-complete',
  'password-change-authorize', 'owner-recovery-local', 'settings-save', 'settings-update', 'sessions-revoke-all',
  'alert-acknowledge', 'alert-silence', 'alert-unsilence',
  'mfa-enroll', 'mfa-disable', 'mfa-recovery-codes',
  'maintenance-on', 'maintenance-off',
  'ledger-preview-open',
];

export const SYNC_EVENT_CATEGORIES = ['session-invalid', 'quota-exceeded', 'protocol-incompatible', 'ledger-mismatch', 'server-storage-error', 'other'];

/** Quoting alone does not stop spreadsheet formula evaluation after CSV import. */
export function escapeSpreadsheetCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  const safe = /^[\u0000-\u0020\u007f\ufeff]*[=+\-@]/u.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function beginExport(res: ServerResponse, contentType: string, filename: string): void {
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
}

export async function writeExportChunk(res: ServerResponse, chunk: string): Promise<void> {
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
export function readListSort(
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
export function cursorGuard(search: URLSearchParams, sort: ResolvedSort): { ok: true } | { ok: false; code: string; error: string } {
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

export function optionalIso(value: string | null, name: string): string | undefined {
  if (value === null || value === '') return undefined;
  if (!Number.isFinite(Date.parse(value))) throw new ServerStoreError('INVALID_RANGE', 400, `${name} 不是有效时间`);
  return value;
}

export function readPageNumber(search: URLSearchParams): { page?: number; error?: string } {
  const raw = search.get('page');
  if (raw === null || raw === '') return {};
  const page = Number(raw);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100_000) return { error: 'page must be a positive integer' };
  return { page };
}


export function publicSession(session: Awaited<ReturnType<SyncServerStore['getSession']>>) {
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

