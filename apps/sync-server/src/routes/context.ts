import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ClientIdentity } from '@zichan/core';
import type { EncryptedBlobStore } from '../blob-store.js';
import type { createBrowserSessionCookies } from '../browser-session.js';
import type { createGroupReconciler } from '../group-replication.js';
import type { LedgerOpenSnapshots } from '../ledger-open-snapshots.js';
import type { createMfaService } from '../mfa.js';
import type { NodeIdentity } from '../node-identity.js';
import type { createNodeReplicationWorker } from '../node-replication.js';
import type { createRequestOrigin } from '../request-origin.js';
import type { createAdminRouter } from '../admin.js';
import type { createSettings } from '../settings.js';
import type { UserReportRunnerDeps } from '../user-reports.js';
import type { EmailTemplateKey } from '../email-templates.js';
import type { AccountRole, JsonRecord, ServerLog, SyncServerStore, SyncSession, SyncUser } from '../store.js';

export interface RouteRequest {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  apiPath: string;
  ip: string;
  requestId: string;
  requestStartedAt: number;
  client: ClientIdentity | undefined;
  isAdmin: boolean;
}

export interface AuthRouteRequest extends RouteRequest {
  auth: { user: SyncUser; session: SyncSession; role: AccountRole };
  user: SyncUser;
  session: SyncSession;
}

export interface SyncServerRouteContext {
  store: SyncServerStore;
  blobStore: EncryptedBlobStore;
  serverId: string;
  basePath: string;
  secret: string;
  ownerSetupToken: string;
  custodyEnabled: boolean;
  defaultProtection: 'managed';
  allowInsecureHttp: boolean;
  origin: ReturnType<typeof createRequestOrigin>;
  browserSession: ReturnType<typeof createBrowserSessionCookies>;
  settings: ReturnType<typeof createSettings>['settings'];
  admin: ReturnType<typeof createAdminRouter>;
  mfa: ReturnType<typeof createMfaService>;
  openSnapshots: LedgerOpenSnapshots;
  nodeReplication: ReturnType<typeof createNodeReplicationWorker>;
  groupReconciler: ReturnType<typeof createGroupReconciler>;
  getNodeIdentity: () => NodeIdentity;
  getCustodyKey: () => Buffer;
  getOpaqueServerSetup: () => string;
  getOpaqueServerPublicKey: () => string;
  log: (level: ServerLog['level'], action: string, message: string, meta?: Omit<ServerLog, 'id' | 'at' | 'level' | 'action' | 'message'>) => Promise<void>;
  allow: (ip: string, bucket: string, limit: number, windowMs: number) => Promise<{ allowed: boolean; retryAfterSeconds: number }>;
  ledgerWebAccess: () => Promise<boolean>;
  requireAdminMfa: () => boolean;
  publicSession: (session: SyncSession | undefined) => unknown;
  issueAccessToken: (session: SyncSession) => { accessToken: string; accessExpiresAt: string };
  createRefreshToken: (sessionId: string) => string;
  completeLogin: (input: {
    user: { username: string; accountId: string; opaqueRegistrationRecord: string };
    deviceId: string;
    deviceName: string;
    ip: string;
    adminContext: boolean;
    request: IncomingMessage;
    response: ServerResponse;
  }) => Promise<JsonRecord>;
  startupProtection: (user: { username: string; accountId: string }, replicaId?: string | null) => Promise<JsonRecord>;
  startupBundle: (user: { username: string; accountId: string; displayName?: string }, session: SyncSession) => Promise<JsonRecord>;
  deviceIdentityOf: (body: JsonRecord) => { deviceId: string; deviceName: string } | undefined;
  accountEmailAvailable: () => boolean;
  sendAccountMessage: (to: string, subject: string, body: string, html?: string) => Promise<void>;
  renderConfiguredEmail: (
    key: EmailTemplateKey,
    vars: Record<string, string | number | undefined>,
    opts?: { detailBlock?: string; tone?: 'accent' | 'warning' | 'danger' | 'positive' },
  ) => { enabled: boolean; subject: string; text: string; html: string };
  sendTemplateEmail: (
    to: string,
    key: EmailTemplateKey,
    vars: Record<string, string | number | undefined>,
    opts?: { detailBlock?: string; tone?: 'accent' | 'warning' | 'danger' | 'positive' },
  ) => Promise<boolean>;
  userReportDeps: UserReportRunnerDeps;
}
