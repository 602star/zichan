import { NodeSqliteDriver } from '@zichan/db/node';
import { ObservabilityStore } from '../observability.js';
import { LogWorkspaceStore } from '../log-workspace.js';
import {
  DEFAULT_COMMIT_QUOTA_BYTES,
  DEFAULT_BLOB_QUOTA_BYTES,
  LOG_RETENTION,
  type RegistrationMode,
} from './types.js';
import { initializeSyncServerSchema } from './schema.js';
import {
  initializeObservabilityDatabase,
  resolveObservabilityDatabaseFile,
} from './observability-schema.js';

export class SyncServerStoreCore {
  readonly ready: Promise<void>;
  readonly observabilityDatabaseFile: string;
  readonly observability: ObservabilityStore;
  readonly logWorkspace: LogWorkspaceStore;
  protected readonly driver: NodeSqliteDriver;
  protected obsDriver: NodeSqliteDriver;
  protected logWrites = 0;
  protected lastLogPruneAt = 0;
  protected logRetention = () => LOG_RETENTION;

  /** Keep write-path trimming aligned with the current deployment setting. */
  setLogRetentionProvider(provider: () => number): void {
    this.logRetention = provider;
  }

  constructor(
    readonly databaseFile: string,
    protected readonly defaultRegistrationMode: RegistrationMode,
    protected readonly serverId: string,
    protected defaultCommitQuotaBytes = DEFAULT_COMMIT_QUOTA_BYTES,
    initializeAfter?: Promise<unknown>,
    protected defaultBlobQuotaBytes = DEFAULT_BLOB_QUOTA_BYTES,
    observabilityDatabaseFile?: string,
  ) {
    this.observabilityDatabaseFile = observabilityDatabaseFile ?? resolveObservabilityDatabaseFile(databaseFile);
    this.driver = new NodeSqliteDriver(databaseFile);
    this.obsDriver = new NodeSqliteDriver(this.observabilityDatabaseFile);
    this.observability = new ObservabilityStore(this.obsDriver);
    this.logWorkspace = new LogWorkspaceStore(this.driver, this.obsDriver);
    this.ready = initializeAfter
      ? initializeAfter.then(() => this.initialize())
      : this.initialize();
  }

  setDefaultQuotas(commitBytes: number, blobBytes: number): void {
    this.defaultCommitQuotaBytes = commitBytes;
    this.defaultBlobQuotaBytes = blobBytes;
  }

  protected async initialize(): Promise<void> {
    await initializeSyncServerSchema(this.driver, this.serverId, this.defaultRegistrationMode);
    const { driver: obsDriver } = await initializeObservabilityDatabase(this.obsDriver, this.observabilityDatabaseFile);
    if (obsDriver !== this.obsDriver) {
      this.obsDriver = obsDriver;
      this.observability.setDriver(obsDriver);
      this.logWorkspace.setObsDriver(obsDriver);
    }
    await this.logWorkspace.backfillLogins();
  }
}
