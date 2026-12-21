/** Encrypted sync storage with optional account key custody and transactional SQLite WAL. */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { logRequestContext, logComponent } from './log-context.js';
import { createHmac, randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import * as opaque from '@serenity-kit/opaque';
import { unlockLedgerKeyEnvelope, type LedgerKeyEnvelope } from '@zichan/core';
import { loadCustodyKey, openCustodySecret, sealCustodySecret } from './key-custody.js';
import { loadNodeIdentity, verifyNodeSignature, type NodeIdentity } from './node-identity.js';
import { createNodeReplicationWorker, normalizeNodePeerUrl } from './node-replication.js';
import { createGroupReconciler } from './group-replication.js';
import { LedgerPreviewRegistry } from './ledger-preview.js';
import { LedgerMaterializer } from './ledger-materializer.js';
import { EncryptedBlobStore } from './blob-store.js';
import { assertNoPendingLocalReplicaRetirement } from './replica-retirement-guard.js';
import { createAdminRouter } from './admin.js';
import { createSystemMonitor } from './system-monitor.js';
import { createRequestOrigin } from './request-origin.js';
import { createBrowserSessionCookies } from './browser-session.js';
import { LedgerOpenSnapshots } from './ledger-open-snapshots.js';
import {
  bearerToken,
  errorCode,
  errorStatus,
  isRecord,
  syncEventCategory,
  clientIdentity,
  readBody,
  send,
} from './http-util.js';
import { createJobHandlers } from './job-handlers.js';
import { createJobRunner } from './jobs.js';
import { createHashOffload } from './hash-offload.js';
import { parseAlertChannels, type EmailChannel } from './alert-channels.js';
import { sendEmail } from './smtp-client.js';
import {
  parseEmailBranding,
  parseEmailTemplateOverrides,
  renderEmailTemplate,
  type EmailTemplateKey,
} from './email-templates.js';
import {
  runDueUserNotifications,
  type PushDeliverer,
} from './user-reports.js';
import { importMaintenanceRecords } from './maintenance-records.js';
import { MAINTENANCE_KEY, createWriteTracker, isClientWrite, resolveMaintenance, type MaintenanceState } from './maintenance-mode.js';
import { createMetricsService } from './metrics.js';
import { createSettings } from './settings.js';
import { createMfaService } from './mfa.js';
import {
  ServerStoreError,
  SyncServerStore,
  type JsonRecord,
  type RegistrationMode,
  type ServerLog,
  type SyncSession,
} from './store.js';
import {
  ACCESS_TOKEN_TTL_MS,
  ADMIN_SESSION_TTL_MS,
  LEDGER_SESSION_IDLE_TTL_MS,
  REQUEST_ID_BYTES,
  applyCors,
  assertSeparateDirectories,
  assertServerIdentityComplete,
  decodePathname,
  loadPersistedValue,
  normalizeBasePath,
  nowIso,
  opaqueHash,
  readServerVersion,
  serveWeb,
  signToken,
  stripBasePath,
  verifyToken,
} from './server-helpers.js';
import type { SyncServerRouteContext } from './routes/context.js';
import { handleGroupReplicationRoutes } from './routes/group-replication.js';
import { handleNodeReplicationRoutes } from './routes/node-replication.js';
import { handleAuthFederationRoutes } from './routes/auth-federation.js';
import { handleAccountProfileRoutes } from './routes/account-profile.js';
import { handleLedgerSyncRoutes } from './routes/ledger-sync.js';

export type { RegistrationMode } from './store.js';

export interface SyncServerOptions {
  /** Explicit deployment policy; a same-origin address is not an official-server identity. */
  custodyKeyPath?: string;
  /** Deployment-only secret. Never include it in health, logs or connection links. */
  ownerSetupToken?: string;
  dataDir?: string;
  attachmentQuotaBytes?: number;
  attachmentMaxFileBytes?: number;
  attachmentTrashRetentionMs?: number;
  commitQuotaBytes?: number;
  secret?: string;
  serverId?: string;
  opaqueServerSetup?: string;
  registrationMode?: RegistrationMode;
  enableSync?: boolean;
  webDir?: string;
  enableWeb?: boolean;
  basePath?: string;
  trustedProxies?: string[];
  /** Header overwritten by the trusted edge with an ISO 3166-1 alpha-2 country code. */
  trafficCountryHeader?: string;
  allowInsecureHttp?: boolean;
  /** Injectable delivery for integration tests; deployments use the configured SMTP channel. */
  accountEmailSender?: (to: string, subject: string, body: string, html?: string) => Promise<void>;
  /** Injectable webhook/Bark delivery for user report integration tests. */
  notificationPushSender?: PushDeliverer;
  /** Optional clock override for deterministic scheduled report tests. */
  notificationClock?: () => Date;
}

export interface SyncServer {
  backupPlan: () => Promise<import('./backup-executor.js').BackupPlan>;
  adminAccessPath: () => string;
  server: Server;
  serverId: string;
  dataDir: string;
  ready: Promise<void>;
  /** Resolves once recovery, record import and sampling have started. */
  started: Promise<void>;
  /** Drain pending account mail immediately; the background worker also runs every minute. */
  flushAccountEmails: () => Promise<void>;
  /** Run one user report & inactivity notification pass immediately. */
  flushUserNotifications: () => Promise<{ processedUsers: number; deliveries: number }>;
  /** Run one outbound node replication pass immediately. */
  flushNodeReplication: () => Promise<void>;
  flushGroupReplication: () => Promise<void>;
  flushOpenSnapshots: () => Promise<void>;
  close: () => Promise<void>;
}

export function createSyncServer(options: SyncServerOptions = {}): SyncServer {
  const enableSync = options.enableSync !== false;
  const enableWeb = options.enableWeb ?? Boolean(options.webDir);
  const basePath = normalizeBasePath(options.basePath);
  const trustedProxies = options.trustedProxies ?? [];
  if (options.trafficCountryHeader && !/^(?:x-[a-z0-9-]+|cf-ipcountry)$/i.test(options.trafficCountryHeader)) {
    throw new Error('TRAFFIC_COUNTRY_HEADER must be a dedicated proxy header');
  }
  const allowInsecureHttp = options.allowInsecureHttp === true;
  const origin = createRequestOrigin(trustedProxies, allowInsecureHttp);
  const browserSession = createBrowserSessionCookies(basePath, origin.browserOrigin);
  const requestedDataDir = options.dataDir ? resolve(options.dataDir) : undefined;
  if (requestedDataDir) assertNoPendingLocalReplicaRetirement(requestedDataDir);
  assertServerIdentityComplete(requestedDataDir);
  let store: SyncServerStore;
  const blobStore = new EncryptedBlobStore({
    dataDir: requestedDataDir,
    enforceFreshServerSchema: true,
    quotaBytes: options.attachmentQuotaBytes,
    maxBlobBytes: options.attachmentMaxFileBytes,
    trashRetentionMs: options.attachmentTrashRetentionMs,
    isUnlimitedAccount: async (username) => {
      const role = await store.roleForUser(username);
      return role === 'owner' || role === 'admin';
    },
  });
  const dataDir = blobStore.dataDir;
  if (enableWeb && options.webDir) assertSeparateDirectories(dataDir, resolve(options.webDir));
  const startedAt = Date.now();
  const serverVersion = readServerVersion();
  const secret = loadPersistedValue(dataDir, 'server.secret', options.secret, () => randomBytes(32).toString('hex'));
  const ownerSetupToken = loadPersistedValue(dataDir, 'owner-setup.secret', options.ownerSetupToken, () => randomBytes(32).toString('hex'));
  if (ownerSetupToken.length < 32) throw new Error('owner-setup.secret must contain at least 32 characters');
  const serverId = loadPersistedValue(dataDir, 'server-id', options.serverId, () => `srv-${randomBytes(8).toString('hex')}`);
  blobStore.setReplicationNodeId(serverId);
  // Both stores use separate SQLite connections to the same file. Initialize
  // them in sequence so catalog recovery cannot hold a write transaction while
  // the server schema connection synchronously waits for that lock.
  store = new SyncServerStore(
    join(dataDir, 'server.sqlite'),
    options.registrationMode ?? 'invite',
    serverId,
    options.commitQuotaBytes,
    blobStore.ready,
    options.attachmentQuotaBytes,
  );
  blobStore.setReplicaIdResolver(async (username, ledgerId) => {
    const replica = await store.getReplicaForLedger(username, ledgerId);
    if (!replica) {
      throw new ServerStoreError('REPLICA_UNBOUND', 409, 'bind this ledger before uploading an attachment');
    }
    return replica.replicaId;
  });
  const custodyEnabled = true;
  const defaultProtection = 'managed';
  let custodyKey: Buffer;
  let opaqueServerSetup = '';
  let opaqueServerPublicKey = '';
  let nodePublicKey = '';
  let nodeIdentity: NodeIdentity;
  const ready = Promise.all([blobStore.ready, store.ready, opaque.ready]).then(async () => {
    nodeIdentity = loadNodeIdentity(dataDir, serverId, await store.nodePublicKey());
    await store.bindNodePublicKey(nodeIdentity.publicKey);
    nodePublicKey = nodeIdentity.publicKey;
    custodyKey = loadCustodyKey(options.custodyKeyPath ?? join(dataDir, 'custody.key'), await store.hasCustodySecrets());
    opaqueServerSetup = loadPersistedValue(
      dataDir,
      'opaque.server-setup',
      options.opaqueServerSetup,
      () => opaque.server.createSetup(),
    );
    opaqueServerPublicKey = opaque.server.getPublicKey(opaqueServerSetup);
  });
  const nodeReplication = createNodeReplicationWorker(store, blobStore, () => nodeIdentity,
    async (link, mode, secretValue) => {
      const binding = await store.federatedAccount(link.username);
      const user = await store.getUser(link.username);
      if (!binding || !user) {
        throw new Error('副本账号身份已改变，拒绝导入账本保护资料');
      }
      let sealed: string | null = null;
      if (mode === 'managed') {
        if (!secretValue) throw new Error('同步账本缺少托管密钥');
        const envelope = await store.getKeyEnvelope(link.username, link.ledgerId, 'node');
        if (!envelope) throw new Error('账本密钥包尚未复制，拒绝导入托管密钥');
        await unlockLedgerKeyEnvelope(secretValue, envelope as unknown as LedgerKeyEnvelope);
        const scope = `${serverId}:${user.accountId}`;
        const current = await store.getLedgerProtection(link.username);
        if (current?.mode === 'managed' && current.sealedSecret) {
          try {
            if (openCustodySecret(custodyKey, scope, current.sealedSecret) === secretValue) {
              sealed = current.sealedSecret;
            }
          } catch { /* Replace a stale local seal only after checking the replicated envelope. */ }
        }
        sealed ??= sealCustodySecret(custodyKey, scope, secretValue);
      }
      await store.importFederatedLedgerProtection(link.username, binding.issuerNodeId,
        link.ledgerId, mode, sealed!);
    });
  const groupReconciler = createGroupReconciler(store, () => nodeIdentity, () => opaqueServerSetup,
    async (username, accountId) => {
      const protection = await store.getLedgerProtection(username);
      if (protection?.mode !== 'managed') return null;
      if (!protection.sealedSecret) throw new Error('本站托管账本没有可复制的密钥');
      return { mode: 'managed', secret: openCustodySecret(custodyKey,
        `${serverId}:${accountId}`, protection.sealedSecret) };
    });
  const nodeReplicationTimer = setInterval(() => {
    void ready.then(() => Promise.allSettled([groupReconciler.run(), nodeReplication.run()])).catch(() => undefined);
  }, 10_000);
  const ledgerMaterializer = new LedgerMaterializer();
  const ledgerPreview = new LedgerPreviewRegistry({
        store,
        serverId,
        custodyKey: () => custodyKey,
        materializer: ledgerMaterializer,
        // Attachments live in the blob store, not in the commit log: the preview can list them
        // from the backup but needs these two to actually open one.
        readManifest: async ({ username, ledgerId, blobId }) =>
          blobStore.manifest(username, ledgerId, blobId),
        readChunk: async ({ username, ledgerId, blobId, index }) =>
          blobStore.chunk(username, ledgerId, blobId, index),
      });
  const log = async (level: ServerLog['level'], action: string, message: string, meta: Omit<ServerLog, 'id' | 'at' | 'level' | 'action' | 'message'> = {}) => {
    const context = logRequestContext.getStore();
    if (action === 'login_mfa_success' && context) context.authMethod = meta.detail?.['method'] === 'recovery' ? 'recovery_code' : 'totp';
    await store.appendLog({ id: randomBytes(12).toString('hex'), at: nowIso(), level, action, message, ...meta,
      ip: meta.ip ?? context?.ip,
      detail: { serviceId: 'sync-server', environment: process.env.NODE_ENV ?? 'development', instanceId: store.logWorkspace.instanceId,
        component: logComponent(action), ...(context ? { requestId: context.requestId, userAgent: context.userAgent,
          authMethod: context.authMethod, peerIp: context.peerIp, trustedProxy: context.trustedProxy, ipSource: context.ipSource } : {}),
        ...(meta.username && /login|logout|device|session/.test(action) ? { identifierHash: createHmac('sha256', secret).update(meta.username).digest('hex') } : {}), ...meta.detail } });
  };
  // The bucket key stays the primary key; `scope`/`source` are recorded alongside it so the
  // console can show what is being throttled without parsing the key (an IPv6 source contains
  // colons, so splitting on them would attribute the bucket to the wrong address).
  const allow = (ip: string, bucket: string, limit: number, windowMs: number) =>
    store.takeRateLimit(`${ip}:${bucket}`, limit, windowMs, bucket, ip);
  blobStore.onCleanupResult = (status) => {
    void log(status.lastOk ? 'info' : 'error', 'blob_cleanup', status.lastOk
      ? 'Scheduled attachment cleanup completed'
      : 'Scheduled attachment cleanup failed', {
      detail: {
        removedObjects: status.lastRemovedObjects,
        removedUploads: status.lastRemovedUploads,
        freedBytes: status.lastFreedBytes,
        consecutiveFailures: status.consecutiveFailures,
        error: status.lastError ?? null,
      },
    }).catch(() => undefined);
  };
  const publicSession = (session: Awaited<ReturnType<typeof store.getSession>>) => session ? {
    id: session.id,
    username: session.username,
    deviceId: session.deviceId,
    deviceName: session.deviceName,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    expiresAt: session.expiresAt,
    lastSeenAt: session.lastSeenAt,
    lastIp: session.lastIp ?? null,
    revokedAt: session.revokedAt ?? null,
    replicaId: session.replicaId ?? null,
    active: !session.revokedAt && session.expiresAt > nowIso(),
  } : undefined;
  const issueAccessToken = (session: SyncSession) => {
    const expiresAtMs = Date.now() + ACCESS_TOKEN_TTL_MS;
    return {
      accessToken: signToken(secret, { username: session.username, sessionId: session.id,
        replicaId: session.replicaId ?? null,
        exp: expiresAtMs }),
      accessExpiresAt: new Date(expiresAtMs).toISOString(),
    };
  };
  const createRefreshToken = (sessionId: string) => `${sessionId}.${randomBytes(32).toString('base64url')}`;

  const authenticateRequest = async (req: IncomingMessage) => {
    const claims = verifyToken(secret, bearerToken(req));
    const user = claims?.username ? await store.getUser(claims.username) : undefined;
    const session = claims?.sessionId ? await store.getSession(claims.sessionId) : undefined;
    if (!user || user.disabled || !session || session.username !== user.username
      || session.revokedAt || session.expiresAt <= nowIso()
      || claims?.replicaId != null && claims.replicaId !== session.replicaId) return undefined;
    return { user, session, role: await store.roleForUser(user.username) };
  };

  const runtimeSettings = createSettings(store, process.env, {
    defaults: {
      ...(options.commitQuotaBytes === undefined ? {} : { defaultCommitQuotaBytes: options.commitQuotaBytes }),
      ...(options.attachmentQuotaBytes === undefined ? {} : { defaultBlobQuotaBytes: options.attachmentQuotaBytes }),
      ...(options.attachmentMaxFileBytes === undefined ? {} : { attachmentMaxFileBytes: options.attachmentMaxFileBytes }),
      ...(options.attachmentTrashRetentionMs === undefined ? {} : { attachmentTrashRetentionMs: options.attachmentTrashRetentionMs }),
    },
    onChange: (values) => {
      store.setDefaultQuotas(Number(values['defaultCommitQuotaBytes']), Number(values['defaultBlobQuotaBytes']));
      blobStore.setStoragePolicy(Number(values['defaultBlobQuotaBytes']), Number(values['attachmentMaxFileBytes']),
        Number(values['attachmentTrashRetentionMs']));
    },
  });
  const settings = runtimeSettings.settings;
  store.setLogRetentionProvider(() => Number(settings.effective('logRetention')));
  const accountEmailChannel = (): EmailChannel | undefined => parseAlertChannels(settings.effective('alertChannels'))
    .find((channel): channel is EmailChannel => channel.kind === 'email' && channel.enabled);
  const accountEmailAvailable = (): boolean => {
    if (options.accountEmailSender) return true;
    try { return Boolean(accountEmailChannel()); } catch { return false; }
  };
  const sendAccountMessage = async (to: string, subject: string, body: string, html?: string): Promise<void> => {
    if (options.accountEmailSender) return options.accountEmailSender(to, subject, body, html);
    const channel = accountEmailChannel();
    if (!channel) throw new Error('服务器尚未配置邮件发送渠道');
    const branding = parseEmailBranding(settings.effective('emailBranding'));
    await sendEmail(
      { ...channel, requireTls: true },
      { to: [to], subject, body, ...(html ? { html } : {}), fromName: branding.fromName, replyTo: branding.replyTo || undefined },
    );
  };
  const renderConfiguredEmail = (
    key: EmailTemplateKey,
    vars: Record<string, string | number | undefined>,
    opts: { detailBlock?: string; tone?: 'accent' | 'warning' | 'danger' | 'positive' } = {},
  ) => renderEmailTemplate(key, vars, {
    branding: parseEmailBranding(settings.effective('emailBranding')),
    overrides: parseEmailTemplateOverrides(settings.effective('emailTemplates')),
    ...opts,
  });
  const sendTemplateEmail = async (
    to: string,
    key: EmailTemplateKey,
    vars: Record<string, string | number | undefined>,
    opts: { detailBlock?: string; tone?: 'accent' | 'warning' | 'danger' | 'positive' } = {},
  ): Promise<boolean> => {
    const rendered = renderConfiguredEmail(key, vars, opts);
    if (!rendered.enabled) return false;
    await sendAccountMessage(to, rendered.subject, rendered.text, rendered.html);
    return true;
  };

  /**
   * Maintenance mode is read per request rather than cached: the flag is written from the admin
   * router in this same process, and a cached "off" would keep letting writes in after an operator
   * declared a window. It is a single indexed primary-key read on the request path.
   */
  const maintenanceState = async (): Promise<MaintenanceState | undefined> => {
    const raw = await store.maintenanceState(MAINTENANCE_KEY);
    if (!raw) return undefined;
    return {
      enabled: raw['enabled'] === true,
      message: typeof raw['message'] === 'string' ? raw['message'] : '',
      until: typeof raw['until'] === 'string' ? raw['until'] : null,
      startedAt: typeof raw['startedAt'] === 'string' ? raw['startedAt'] : null,
      startedBy: typeof raw['startedBy'] === 'string' ? raw['startedBy'] : null,
    };
  };
  const maintenance = { read: maintenanceState };
  const writeTracker = createWriteTracker();

  const mfa = createMfaService({ store, serverSecret: secret });
  /** MFA is required for management console logins when the deployment asks for it. */
  const requireAdminMfa = (): boolean => String(settings.effective('requireAdminMfa')) === 'on';
  const ledgerWebAccess = async (): Promise<boolean> => {
    await runtimeSettings.load();
    return String(settings.effective('ledgerWebAccess')) === 'on';
  };

  const openSnapshots = new LedgerOpenSnapshots({ store, serverId, directory: join(dataDir, 'ledger-open'),
    custodyKey: () => custodyKey,
    onError: (error, context) => { void log('warn', 'ledger_open_snapshot_failed', '账本打开快照生成失败',
      { username: context?.username, detail: { error: error instanceof Error ? error.message : String(error) } }).catch(() => undefined); },
  });
  const snapshotTimer = setInterval(() => { void ready.then(() => openSnapshots.warm()).catch(() => undefined); }, 30_000);
  snapshotTimer.unref();
  void ready.then(() => openSnapshots.warm()).catch(() => undefined);

  const startupProtection = async (user: { username: string; accountId: string }, replicaId?: string | null) => {
    const bound = await store.getReplica(user.username, replicaId ?? undefined);
    const selected = await store.getReplica(user.username);
    const protection = !bound || bound.replicaId === selected?.replicaId ? await store.getLedgerProtection(user.username) : undefined;
    return { mode: protection?.mode ?? (bound ? 'relay' : null), version: protection?.version ?? 0,
      defaultMode: defaultProtection, custodyEnabled,
      secret: protection?.mode === 'managed' && protection.sealedSecret
        ? openCustodySecret(custodyKey, `${serverId}:${user.accountId}`, protection.sealedSecret) : null,
      envelope: bound && bound.replicaId === selected?.replicaId
        ? await store.getKeyEnvelope(user.username, bound.ledgerId, 'account', bound.replicaId) ?? null : null,
      replica: bound ? { serverId, ...bound } : null };
  };
  const startupBundle = async (user: { username: string; accountId: string; displayName?: string }, session: SyncSession) => {
    if (session.kind !== 'ledger') return {};
    const protection = await startupProtection(user, session.replicaId);
    const replica = protection.replica;
    return { protection, account: { username: user.username, accountId: user.accountId, displayName: user.displayName,
      role: await store.roleForUser(user.username), disabled: false, session: publicSession(session),
      federatedIdentity: await store.federatedAccount(user.username) ?? null,
      ...(replica ? { ledgerId: replica.ledgerId, replicaId: replica.replicaId, streamEpoch: replica.streamEpoch } : {}) } };
  };

  /**
   * Issues the session once every factor is satisfied. Both login paths end here: the only
   * difference between them is how they proved the account, not what they get afterwards.
   */
  const completeLogin = async (input: {
    user: { username: string; accountId: string; opaqueRegistrationRecord: string };
    deviceId: string;
    deviceName: string;
    ip: string;
    adminContext: boolean;
    request: IncomingMessage;
    response: ServerResponse;
  }): Promise<JsonRecord> => {
    if (!input.adminContext && !await ledgerWebAccess()) {
      throw new ServerStoreError('LEDGER_WEB_ACCESS_DISABLED', 403, '管理员已关闭通过本站网页记账');
    }
    const cookieSession = browserSession.requested(input.request);
    const sessionId = `session-${randomBytes(16).toString('hex')}`;
    const refreshToken = createRefreshToken(sessionId);
    const existingSessions = await store.listSessions(input.user.username);
    const isNewDevice = existingSessions.length > 0 && !existingSessions.some((item) => item.deviceId === input.deviceId);
    const session = await store.createSession({
      expectedRegistrationRecord: input.user.opaqueRegistrationRecord,
      id: sessionId,
      username: input.user.username,
      deviceId: input.deviceId,
      deviceName: input.deviceName,
      refreshHash: opaqueHash(secret, refreshToken),
      expiresAt: new Date(Date.now() + (input.adminContext ? ADMIN_SESSION_TTL_MS : LEDGER_SESSION_IDLE_TTL_MS)).toISOString(),
      ip: input.ip,
      kind: input.adminContext ? 'admin' : 'ledger',
    });
    await store.noteLogin(input.user.username);
    if (isNewDevice && accountEmailAvailable()) {
      void store.accountEmail(input.user.username).then(async (acctEmail) => {
        if (!acctEmail.email || !acctEmail.verifiedAt) return;
        await sendTemplateEmail(acctEmail.email, 'new_device_login', {
          username: input.user.username,
          deviceName: input.deviceName,
          ip: input.ip || '未知',
          time: new Date().toISOString().replace('T', ' ').slice(0, 19),
        }, { tone: 'warning' });
      }).catch((error) => log('warn', 'new_device_login_email_failed', 'New device login email failed', {
        username: input.user.username,
        detail: { reason: error instanceof Error ? error.message : String(error) },
      }));
    }
    await log('info', 'login_success', 'Sync user logged in', { ip: input.ip, username: input.user.username, detail: { sessionId: session.id, deviceId: session.deviceId, deviceName: session.deviceName, accountId: input.user.accountId, actorType: input.adminContext ? 'administrator' : 'user', mfa: ['totp', 'recovery_code'].includes(logRequestContext.getStore()?.authMethod ?? '') } });
    const replica = await store.getReplica(input.user.username);
    if (cookieSession) browserSession.write(input.request, input.response, refreshToken, session.kind === 'ledger' ? session.expiresAt : undefined);
    return {
      ...issueAccessToken(session),
      ...await startupBundle(input.user, session),
      accountId: input.user.accountId,
      ...(cookieSession ? { sessionTransport: 'cookie' } : { refreshToken }),
      session: publicSession(session) as unknown as JsonRecord,
      role: await store.roleForUser(input.user.username),
      ...(replica ? { ledgerId: replica.ledgerId, replicaId: replica.replicaId,
        streamEpoch: replica.streamEpoch } : {}),
    };
  };

  /** Shared device identity validation; both login steps accept the same shape. */
  const deviceIdentityOf = (body: JsonRecord): { deviceId: string; deviceName: string } | undefined => {
    const { deviceId, deviceName } = body;
    if (typeof deviceId !== 'string' || !/^[A-Za-z0-9_.:-]{8,128}$/.test(deviceId)
      || typeof deviceName !== 'string' || !deviceName.trim() || deviceName.length > 120) return undefined;
    return { deviceId, deviceName: deviceName.trim() };
  };
  const hashOffload = createHashOffload();
  const jobHandlers = createJobHandlers({ store, blobStore, dataDir, settings, log, hashOffload });
  const jobs = createJobRunner({ store, log, handlers: jobHandlers });
  const systemMonitor = createSystemMonitor();
  const metrics = createMetricsService({
    store,
    blobStore,
    settings,
    log,
    onCapacityActive: async (warning, episode) => {
      const category = warning.scope === 'commit' ? '加密记录' : '附件';
      const percent = Math.round(warning.usedBytes / warning.quotaBytes * 100);
      await store.enqueueQuotaEmail(
        warning.username,
        `quota:${warning.username}:${warning.scope}:${episode}`,
        `资产账本${category}容量提醒`,
        `您的${category}存储用量已达到配额的 ${percent}%。请登录“我的账号”查看用量与剩余空间。\n\n此邮件不包含账本记录或附件内容。`,
      );
    },
    // Alerts only need the newest records to answer "latest attempt / latest success / latest
    // verified"; the paginated view is the console's, not the sampler's. The success/verified
    // answers come from `latestBackupSummary` below, which is queried over the whole table.
    listBackupRecords: async () => {
      const { lastAttempt } = await store.latestBackupSummary();
      return lastAttempt ? [lastAttempt] : [];
    },
    startedAt,
    systemMonitor,
  });
  const admin = createAdminRouter({
    store,
    blobStore,
    settings: runtimeSettings,
    metrics,
    systemMonitor,
    jobs,
    mfa,
    log,
    maintenance,
    writeTracker,
    syncGroup: {
      create: async (mainUrl) => store.createServerSyncGroup(normalizeNodePeerUrl(mainUrl), nodeIdentity.publicKey),
      join: async (mainUrl, localUrl, token) => {
        const peerUrl = normalizeNodePeerUrl(mainUrl);
        const advertisedUrl = normalizeNodePeerUrl(localUrl);
        const healthResponse = await fetch(`${peerUrl}/api/health`, {
          redirect: 'error', signal: AbortSignal.timeout(10_000),
        });
        const health = await healthResponse.json() as JsonRecord;
        if (!healthResponse.ok || typeof health.serverId !== 'string'
          || typeof health.nodePublicKey !== 'string' || health.serverId === serverId) {
          throw new ServerStoreError('INVALID_GROUP_MAIN', 409, '主节点身份无效');
        }
        const response = await fetch(`${peerUrl}/api/v4/group/join`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, nodeId: serverId, publicKey: nodeIdentity.publicKey,
            nodeUrl: advertisedUrl,
            signature: nodeIdentity.sign(Buffer.from(JSON.stringify([
              token, serverId, nodeIdentity.publicKey, advertisedUrl]))) }),
        });
        const result = await response.json() as JsonRecord;
        if (!response.ok || !isRecord(result.group) || !isRecord(result.member)
          || typeof result.signature !== 'string') {
          throw new ServerStoreError('GROUP_JOIN_FAILED', 409, String(result.error ?? '主节点未接受加入'));
        }
        const group = result.group;
        const member = result.member;
        const payload = Buffer.from(JSON.stringify([group, member]));
        if (group.role !== 'main' || group.mainNodeId !== health.serverId
          || group.mainPublicKey !== health.nodePublicKey || group.mainUrl !== peerUrl
          || member.nodeId !== serverId || member.publicKey !== nodeIdentity.publicKey
          || member.nodeUrl !== advertisedUrl
          || !verifyNodeSignature(health.nodePublicKey, payload, result.signature)) {
          throw new ServerStoreError('GROUP_JOIN_FAILED', 409, '主节点签名或加入身份不匹配');
        }
        await store.joinServerSyncGroup(group as unknown as import('./store.js').ServerSyncGroup,
          advertisedUrl, nodeIdentity.publicKey);
        return store.serverSyncGroup();
      },
    },
    dataDir,
    databaseFile: store.databaseFile,
    serverId,
    version: serverVersion,
    enableSync,
    enableWeb,
    trafficCountryConfigured: Boolean(options.trafficCountryHeader),
    basePath,
    defaultProtection,
    custodyEnabled,
    ledgerPreview,
    allowInsecureHttp,
    accessTokenMinutes: ACCESS_TOKEN_TTL_MS / 60_000,
    sessionDays: LEDGER_SESSION_IDLE_TTL_MS / 86_400_000,
    ...(options.accountEmailSender ? {
      emailSender: async (_channel, message) => {
        for (const to of message.to) await options.accountEmailSender!(to, message.subject, message.body, message.html);
      },
    } : {}),
  });
  // Recovery, deployment-record import and sampling all start after the stores are ready.
  // The queue is also re-kicked on a slow timer: a task that stayed `queued` because the
  // worker stopped after a failed write must not wait for someone to open the console.
  let accountEmailFlight: Promise<void> | undefined;
  const processAccountEmails = (): void => {
    if (accountEmailFlight) return;
    accountEmailFlight = (async () => {
      for (const item of await store.dueAccountEmails()) {
        if (!item.enabled || !item.email) {
          await store.finishAccountEmail(item.id, 'skipped', item.attempts);
          continue;
        }
        try {
          const rendered = renderConfiguredEmail('general_notice', {
            title: item.subject,
            body: item.body,
            time: new Date().toISOString().replace('T', ' ').slice(0, 19),
          }, { tone: 'warning' });
          await sendAccountMessage(item.email, rendered.subject, rendered.text, rendered.html);
          await store.finishAccountEmail(item.id, 'sent', item.attempts);
        } catch (error) {
          await store.finishAccountEmail(item.id, 'failed', item.attempts);
          await log('warn', 'account_email_delivery_failed', 'Account email delivery failed', { username: item.username, detail: { reason: error instanceof Error ? error.message : String(error) } });
        }
      }
    })().catch((error) => log('warn', 'account_email_worker_failed', 'Account email worker failed', { detail: { reason: error instanceof Error ? error.message : String(error) } }))
      .then(() => undefined).finally(() => { accountEmailFlight = undefined; });
  };
  const accountEmailTimer = setInterval(processAccountEmails, 60_000);
  accountEmailTimer.unref?.();
  const userReportDeps = {
    store,
    previewOptions: { store, custodyKey: () => custodyKey, serverId, materializer: ledgerMaterializer },
    emailAvailable: accountEmailAvailable,
    sendEmail: sendAccountMessage,
    ...(options.notificationPushSender ? { sendPush: options.notificationPushSender } : {}),
    ...(options.notificationClock ? { now: options.notificationClock } : {}),
    log: (level: 'info' | 'warn' | 'error', action: string, message: string, meta?: Record<string, unknown>) => log(level, action, message, meta),
  };
  let userNotificationsFlight: Promise<{ processedUsers: number; deliveries: number }> | undefined;
  const runUserNotifications = (): Promise<{ processedUsers: number; deliveries: number }> => {
    if (userNotificationsFlight) return userNotificationsFlight;
    userNotificationsFlight = runDueUserNotifications(userReportDeps)
      .catch(async (error) => {
        await log('warn', 'user_notifications_worker_failed', 'User notification scheduler failed', {
          detail: { reason: error instanceof Error ? error.message : String(error) },
        }).catch(() => undefined);
        return { processedUsers: 0, deliveries: 0 };
      })
      .finally(() => { userNotificationsFlight = undefined; });
    return userNotificationsFlight;
  };
  const userNotificationsTimer = setInterval(() => { void runUserNotifications(); }, 15 * 60_000);
  userNotificationsTimer.unref?.();
  const queueWatchdog = setInterval(() => jobs.kick(), 60_000);
  queueWatchdog.unref?.();
  const started = ready.then(async () => {
    // An unparseable environment override must stop the boot, not be replaced by a default.
    await runtimeSettings.load();
    try {
      const recovery = await jobs.recover();
      await importMaintenanceRecords(store, dataDir);
      metrics.start();
      processAccountEmails();
      if (recovery.interrupted.length) {
        console.log(`jobs: ${recovery.interrupted.length} interrupted task(s) recorded as interrupted, ${recovery.resumed.length} resumed from a checkpoint`);
      }
      const queued = (await store.countJobsByStatus())['queued'] ?? 0;
      if (queued) console.log(`jobs: ${queued} queued task(s) scheduled at startup`);
    } catch (error) {
      await log('warn', 'startup_tasks_failed', 'Startup recovery tasks failed', {
        detail: { error: error instanceof Error ? error.message : String(error) },
      }).catch(() => undefined);
    }
  });
  // Handled here so a caller that never observes `started` cannot crash the process,
  // while `service.started` still rejects for the launcher.
  void started.catch(() => undefined);

  const routeCtx: SyncServerRouteContext = {
    store,
    blobStore,
    serverId,
    basePath,
    secret,
    ownerSetupToken,
    custodyEnabled,
    defaultProtection,
    allowInsecureHttp,
    origin,
    browserSession,
    settings,
    admin,
    mfa,
    openSnapshots,
    nodeReplication,
    groupReconciler,
    getNodeIdentity: () => nodeIdentity,
    getCustodyKey: () => custodyKey,
    getOpaqueServerSetup: () => opaqueServerSetup,
    getOpaqueServerPublicKey: () => opaqueServerPublicKey,
    log,
    allow,
    ledgerWebAccess,
    requireAdminMfa,
    publicSession,
    issueAccessToken,
    createRefreshToken,
    completeLogin,
    startupProtection,
    startupBundle,
    deviceIdentityOf,
    accountEmailAvailable,
    sendAccountMessage,
    renderConfiguredEmail,
    sendTemplateEmail,
    userReportDeps,
  };

  const server = createServer((req, res) => logRequestContext.run({
    requestId: `req-${randomBytes(REQUEST_ID_BYTES).toString('hex')}`, ...origin.clientAddress(req),
    userAgent: (req.headers['user-agent'] ?? '').slice(0, 512), method: req.method ?? 'GET', instanceId: store.logWorkspace.instanceId,
  }, async () => {
    applyCors(req, res);
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = decodePathname(url.pathname);
    const routedPath = stripBasePath(path, basePath);
    const ip = logRequestContext.getStore()!.ip;
    // One id per request binds the response, the log line and any diagnostic record.
    const requestId = logRequestContext.getStore()!.requestId;
    logRequestContext.getStore()!.authMethod = routedPath?.includes('/mfa') ? 'totp' : routedPath?.includes('federated') ? 'federated' : routedPath?.includes('/logout') || routedPath?.includes('/devices') ? 'session' : routedPath?.startsWith('/api/auth/') ? 'opaque' : undefined;
    const requestStartedAt = Date.now();
    let responseHeadMs: number | undefined;
    const writeHead = res.writeHead.bind(res);
    res.writeHead = ((...args: Parameters<typeof writeHead>) => { responseHeadMs ??= Date.now() - requestStartedAt; return writeHead(...args); }) as typeof res.writeHead;
    // Set once the request is accepted as a client write, so the outer `finally` can release the
    // count even when the handler throws. A leaked count would make the console claim a write is
    // still in flight forever, which is exactly the signal an operator uses to decide it is safe
    // to stop the process.
    let countedWrite = false;
    // Self-reported, informational only: an unreadable value is treated as "not reported".
    const client = clientIdentity(req);
    res.setHeader('X-Request-Id', requestId);
    if (routedPath && routedPath.startsWith('/api')) {
      res.setHeader('X-Zichan-Server-Version', serverVersion);
    }
    res.once('finish', () => {
      if (!routedPath || !routedPath.startsWith('/api')) return;
      let sourceOrigin: string | undefined;
      try { if (typeof req.headers.origin === 'string') sourceOrigin = new URL(req.headers.origin).origin.slice(0, 200); } catch { /* Invalid source is not persisted. */ }
      metrics.http.observe(routedPath, req.method ?? 'GET', res.statusCode, Date.now() - requestStartedAt, { ip, requestId, userAgent: (req.headers['user-agent'] ?? '').slice(0, 512), origin: sourceOrigin, ttfbMs: responseHeadMs });
      metrics.observeRequest({
        durationMs: Date.now() - requestStartedAt,
        status: res.statusCode,
        kind: routedPath.startsWith('/api/admin') ? 'admin'
          : routedPath.startsWith('/api/v3/blobs') ? 'blob'
          : routedPath.startsWith('/api/auth') ? 'auth'
          : routedPath.startsWith('/api/v3/commits') ? 'sync' : 'other',
        ...(routedPath.startsWith('/api/v3/commits') ? { operation: req.method === 'POST' ? 'push' as const : 'pull' as const } : {}),
      });
    });
    try {
      if ((routedPath === '/livez' || routedPath === '/healthz') && req.method === 'GET') return send(res, 200, { ok: true });
      await ready;
      if (routedPath === '/readyz' && req.method === 'GET') {
        const healthy = await Promise.race([store.ownerUsername().then(() => true).catch(() => false), new Promise<boolean>((resolveProbe) => { const probeTimer = setTimeout(() => resolveProbe(false), 2000); probeTimer.unref(); })]);
        return send(res, healthy ? 200 : 503, { ok: healthy });
      }
      if (routedPath === '/api/health' && req.method === 'GET') {
        // Identity, protocol and policy only. Aggregates belong to /api/admin/overview,
        // which reads a cached snapshot instead of scanning tables on every handshake.
        const claimed = await store.ownerUsername() !== undefined;
        const capabilities = [
          'account-roles-v1',
          'account-identity-v1',
          'owner-setup-v1',
          'admin-session-v1',
          'device-sessions-v1',
          'same-origin-session-v1',
          'server-management-v1',
          'password-reset-v1',
          ...(accountEmailAvailable() ? ['password-reset-email-v1'] : []),
          'encrypted-blobs-v1',
          'portable-blobs-v2',
          'node-replication-v1',
          'encrypted-commits-v3',
          'ledger-key-envelope-v1',
          'ledger-protection-v1',
          'managed-key-custody-v1',
          'ledger-replacement-v1',
          'multi-origin-web-v1',
          'opaque-pake-v1',
          'sqlite-wal-v3',
          'admin-console-v2',
          'admin-jobs-v1',
          'admin-metrics-v1',
          'admin-resources-v1',
          'sync-diagnostics-v1',
        ];
        return send(res, 200, {
          ok: true,
          serverId,
          version: serverVersion,
          serverPublicKey: opaqueServerPublicKey,
          nodePublicKey,
          claimed,
          protocols: [3],
          capabilities,
          syncEnabled: enableSync,
          webEnabled: enableWeb && Boolean(options.webDir),
          registrationMode: await store.registrationMode(),
          ledgerWebAccess: await ledgerWebAccess(),
          attachmentMaxFileBytes: Number(settings.effective('attachmentMaxFileBytes')),
          accountProtection: defaultProtection,
          basePath,
          security: {
            httpsRequired: !allowInsecureHttp,
            adminHttpsRequired: !allowInsecureHttp,
            accessTokenMinutes: ACCESS_TOKEN_TTL_MS / 60_000,
            sessionDays: LEDGER_SESSION_IDLE_TTL_MS / 86_400_000,
          },
        });
      }
      if (routedPath === '/api/ready' && req.method === 'GET') {
        // Read-only and constant-time: the container healthcheck runs this every 30s.
        // The whole-database check moved to the maintenance job `database.integrity-check`.
        const probe = await store.probe();
        return send(res, probe.ok ? 200 : 503, { ok: probe.ok, serverId, mode: 'light', database: probe });
      }
      if (basePath && (path === '/api' || path.startsWith('/api/'))) return send(res, 404, { error: 'not found' });
      // Without a configured segment, /admin is the permanent management entry.
      // With one, /admin only discovers it before the first owner is created.
      const requestedAdminPage = !routedPath?.startsWith('/api/')
        && /(?:^|\/)admin(?:\/|$)/.test(routedPath ?? path);
      let webPath = routedPath;
      if (requestedAdminPage) {
        await runtimeSettings.load();
        const accessPath = String(settings.effective('adminAccessPath'));
        const adminPrefix = accessPath ? `/${accessPath}/admin` : '/admin';
        if (accessPath && (routedPath === '/admin' || routedPath === '/admin/')
          && (req.method === 'GET' || req.method === 'HEAD')
          && enableWeb && options.webDir
          && await store.ownerUsername() === undefined) {
          res.writeHead(302, {
            Location: `${basePath}${adminPrefix}/`,
            'Cache-Control': 'no-store',
          });
          res.end();
          return;
        }
        if (!routedPath || routedPath !== adminPrefix && !routedPath.startsWith(`${adminPrefix}/`)) {
          return send(res, 404, { error: 'not found' });
        }
        webPath = routedPath.slice(adminPrefix.length) ? `/admin${routedPath.slice(adminPrefix.length)}` : '/admin';
      }
      if (webPath && serveWeb(req, res, webPath, enableWeb ? options.webDir : undefined, allowInsecureHttp)) return;
      if (!routedPath && serveWeb(req, res, path, enableWeb ? options.webDir : undefined, allowInsecureHttp)) return;
      if (!routedPath) return send(res, 404, { error: 'not found' });
      const apiPath = routedPath;
      if (apiPath !== '/api' && !apiPath.startsWith('/api/')) return send(res, 404, { error: 'not found' });
      if (!enableSync && (apiPath === '/api' || apiPath.startsWith('/api/'))) return send(res, 503, { error: 'sync api disabled' });
      // Maintenance refuses client writes only. Admin routes must stay open or the mode could
      // never be cleared, and auth must stay open so people can still sign in while it is on.
      if (isClientWrite(req.method ?? 'GET', apiPath)) {
        const view = resolveMaintenance(await maintenance.read());
        if (view.active) {
          res.setHeader('Retry-After', view.until ? String(Math.max(1, Math.ceil((Date.parse(view.until) - Date.now()) / 1000))) : '600');
          await log('warn', 'maintenance_write_refused', 'Client write refused during the maintenance window', {
            ip, status: 503, detail: { method: req.method, path: apiPath, requestId },
          });
          return send(res, 503, { code: 'MAINTENANCE', error: view.message, ...(view.until ? { until: view.until } : {}), requestId });
        }
        writeTracker.begin();
        countedWrite = true;
      }
      const isAdmin = apiPath === '/api/admin' || apiPath.startsWith('/api/admin/');
      if (isAdmin && !origin.secureTransport(req, allowInsecureHttp)) {
        return send(res, 426, { code: 'HTTPS_REQUIRED', error: 'HTTPS is required for remote administration' });
      }
      if (!origin.secureTransport(req, allowInsecureHttp)) return send(res, 426, { code: 'HTTPS_REQUIRED', error: 'HTTPS is required for remote synchronization' });
      const isAuth = apiPath.startsWith('/api/auth/');
      // The signed-in UI reads its account identity during page restores and
      // replica checks. Keep login attempts tight without locking out normal
      // authenticated browsing after twenty such reads in a minute.
      const isAccountRead = apiPath === '/api/auth/me' && req.method === 'GET';
      const isBlob = apiPath.startsWith('/api/v3/blobs')
        || apiPath.startsWith('/api/v4/ledger/attachment-promise');
      const isNode = apiPath.startsWith('/api/v4/replication/')
        || apiPath.startsWith('/api/v4/group/') || apiPath === '/api/v4/identity/exchange';
      const rate = await allow(
        ip,
        isAuth ? `auth:${apiPath}` : isAdmin ? 'admin' : isBlob ? 'blob' : isNode ? 'node' : 'api',
        // Several trusted replicas can share one NAT address during initial copy.
        // Keep an IP ceiling for unauthenticated traffic; verified grants get a separate quota below.
        // A single signed-in ledger page reads several independent replica,
        // member and sync endpoints; the former 120/min shared API bucket
        // throttled normal three-node use. Auth, admin and node buckets remain
        // separate and keep their tighter or protocol-specific ceilings.
        isAccountRead ? 120 : isAuth ? 20 : isBlob ? 600 : isNode ? 12_000 : isAdmin ? 120 : 600,
        60_000,
      );
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSeconds));
        await log('warn', 'rate_limited', 'API request rate limited', { ip, status: 429 });
        return send(res, 429, { error: 'rate limited, slow down' });
      }

      if (apiPath === '/api/traffic/view' && req.method === 'POST') {
        const browserOrigin = origin.browserOrigin(req);
        if (!browserOrigin || req.headers.origin !== browserOrigin) return send(res, 403, { error: 'same-origin browser required' });
        const body = await readBody(req, 512);
        const visitorId = body.visitorId;
        const page = body.page;
        if (typeof visitorId !== 'string' || !/^[a-f0-9-]{36}$/.test(visitorId)
          || typeof page !== 'string' || !/^\/(?:app|admin)(?:\/[a-z0-9-]{1,48})?$/.test(page)) {
          return send(res, 400, { error: 'invalid traffic view' });
        }
        if (body.eventId !== undefined && (typeof body.eventId !== 'string' || !/^[a-f0-9-]{36}$/.test(body.eventId))) return send(res, 400, { error: 'invalid event id' });
        if (/bot|crawler|spider|headless|uptime|healthcheck/i.test(req.headers['user-agent'] ?? '')) return send(res, 202, { accepted: false, excluded: 'known_bot' });
        const countryHeader = options.trafficCountryHeader?.toLowerCase();
        const rawCountry = countryHeader && origin.trustedPeer(req) ? req.headers[countryHeader] : undefined;
        const country = typeof rawCountry === 'string' && /^[A-Z]{2}$/.test(rawCountry) && !['XX', 'ZZ'].includes(rawCountry) ? rawCountry : null;
        const visitorHash = createHmac('sha256', secret).update(visitorId).digest('hex');
        await store.recordPageView(visitorHash, page, country, new Date(), typeof body.eventId === 'string' ? body.eventId : undefined);
        return send(res, 202, { accepted: true });
      }

      const routeRequest = { req, res, url, apiPath, ip, requestId, requestStartedAt, client, isAdmin };
      await handleGroupReplicationRoutes(routeRequest, routeCtx);
      if (res.writableEnded) return;
      await handleNodeReplicationRoutes(routeRequest, routeCtx);
      if (res.writableEnded) return;
      await handleAuthFederationRoutes(routeRequest, routeCtx);
      if (res.writableEnded) return;
      const auth = await authenticateRequest(req);
      if (!auth) {
        return send(res, 401, { error: 'unauthorized' });
      }
      const { user, session } = auth;
      if (req.method === 'GET' && apiPath === '/api/v4/group/status') {
        const group = await store.serverSyncGroup();
        const members = group ? await store.serverSyncGroupMembers() : [];
        return send(res, 200, { joined: Boolean(group),
          ...(group ? { localNodeId: serverId, memberCount: members.length,
            members: members.map((member) => {
              let label: string;
              try { label = new URL(member.nodeUrl).host; }
              catch { label = `服务器 ${member.nodeId.slice(0, 8)}`; }
              return { nodeId: member.nodeId, label };
            }) } : {}) });
      }
      if (!await ledgerWebAccess() && (session.kind !== 'admin'
        || apiPath.startsWith('/api/v3/') || apiPath.startsWith('/api/v4/'))) {
        return send(res, 403, { code: 'LEDGER_WEB_ACCESS_DISABLED',
          error: '管理员已关闭通过本站网页记账' });
      }
      if (Date.now() - Date.parse(session.lastSeenAt) > 5 * 60 * 1000) await store.touchSession(session.id, ip);

      const authRouteRequest = { ...routeRequest, auth, user, session };
      await handleAccountProfileRoutes(authRouteRequest, routeCtx);
      if (res.writableEnded) return;
      await handleLedgerSyncRoutes(authRouteRequest, routeCtx);
      if (res.writableEnded) return;
      return send(res, 404, { error: 'not found' });
    } catch (error) {
      const isBlob = Boolean(routedPath?.startsWith('/api/v3/blobs'));
      const status = errorStatus(error, isBlob);
      const code = errorCode(error);
      const message = error instanceof Error ? error.message : String(error);
      await log(
        status >= 500 ? 'error' : 'warn',
        isBlob ? 'blob_request_failed' : 'request_failed',
        isBlob ? 'Encrypted attachment request failed' : 'Server request failed',
        { ip, status, detail: { method: req.method, path: routedPath?.replace(/(\/invites\/)[^/]+/g, '$1<redacted>').replace(/[a-f0-9]{32,64}/g, '<opaque-id>'), code, error: message, requestId } },
      ).catch(() => undefined);
      // Server-visible sync failures feed the diagnostics page; client offline gaps stay out of scope.
      if (routedPath?.startsWith('/api/v3')) {
        await store.recordSyncEvent({
          operation: isBlob ? 'blob' : 'commit',
          outcome: 'error',
          ...(code ? { resultCode: code } : {}),
          category: syncEventCategory(code, status),
          durationMs: Date.now() - requestStartedAt,
          requestId,
          ...(client ? { clientKind: client.kind, clientVersion: client.version, protocolVersion: client.protocol } : {}),
        }).catch(() => undefined);
      }
      return send(res, status, { ...(code ? { code } : {}), error: message, requestId });
    } finally {
      if (countedWrite) writeTracker.end();
    }
  }));
  // Keep idle keep-alive sockets open longer than typical proxy/undici pools
  // and high-load OPAQUE handshake pauses to avoid read ECONNRESET races.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;

  return {
    server,
    adminAccessPath: () => String(settings.effective('adminAccessPath')),
    serverId,
    dataDir,
    ready,
    started,
    flushAccountEmails: async () => { processAccountEmails(); await accountEmailFlight; },
    flushUserNotifications: async () => { await ready; return runUserNotifications(); },
    flushNodeReplication: async () => { await ready; await nodeReplication.drain(); await nodeReplication.run(); await nodeReplication.drain(); },
    flushGroupReplication: async () => { await ready; await groupReconciler.run(); },
    flushOpenSnapshots: async () => { await ready; await openSnapshots.warm(); await openSnapshots.drain(); },
    backupPlan: async () => {
      await runtimeSettings.load();
      return { enabled: settings.effective('backupAutoEnabled') === 'on', directory: String(settings.effective('backupDirectory')),
        window: String(settings.effective('backupWindow')), serverId };
    },
    close: async () => {
      nodeReplication.stop();
      groupReconciler.stop();
      clearInterval(queueWatchdog);
      clearInterval(accountEmailTimer);
      clearInterval(userNotificationsTimer);
      clearInterval(nodeReplicationTimer);
      clearInterval(snapshotTimer);
      await openSnapshots.close();
      await nodeReplication.drain();
      await groupReconciler.drain();
      await metrics.stop();
      await accountEmailFlight;
      // Workers keep the process alive and hold their own heap; a shutdown that leaves them running
      // would make the process appear to hang after the server has closed.
      await ledgerMaterializer.close();
      await hashOffload.close();
      await started.catch(() => undefined);
      if (server.listening) await new Promise<void>((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
      await jobs.stop();
      await store.close();
      await blobStore.close();
    },
  };
}

