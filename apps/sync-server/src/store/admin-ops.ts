import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { cursorValue, readCursor, resolveSort, type ResolvedSort } from '../list-sort.js';
import { logRequestContext } from '../log-context.js';
import {
  SESSION_SORT_OPTIONS,
  JOB_SORT_OPTIONS,
  SYNC_EVENT_SORT_OPTIONS,
  BACKUP_SORT_OPTIONS,
  ROLE_SQL,
  ServerStoreError,
  CURRENT_SERVER_SCHEMA,
  unlimitedQuotaRole,
  nowIso,
  bool,
  jsonObject,
  jsonArray,
  type AccountRole,
  type ServerLogLevel,
  type JsonRecord,
  type AdminJobType,
  type AdminJobStatus,
  type AdminJob,
  type AdminJobEvent,
  type SyncEvent,
  type MetricBucket,
  type SystemMetricSample,
  type SystemMetricBucket,
  type DatabaseStats,
  type DatabaseTableUsage,
  type AdminMfaRecord,
  type AdminAlert,
  type ServerBackupRecord,
  type AccountSessionSummary,
} from './types.js';
import { SyncServerReplicaStore } from './replicas.js';

export class SyncServerStore extends SyncServerReplicaStore {
  async registrationGrowth(options: { from?: string; until?: string; granularity?: 'day' | 'month' } = {}): Promise<{
    granularity: 'day' | 'month';
    buckets: { at: string; accounts: number; invited: number }[];
    totals: { accounts: number; invited: number; uninvited: number };
  }> {
    await this.ready;
    const granularity = options.granularity === 'month' ? 'month' : 'day';
    // `2026-09-20` for a day, `2026-09` for a month: the bucket key is the date prefix itself.
    const width = granularity === 'month' ? 7 : 10;
    const clauses: string[] = [];
    const params: (string | number)[] = [width];
    if (options.from) { clauses.push('u.created_at >= ?'); params.push(options.from); }
    if (options.until) { clauses.push('u.created_at < ?'); params.push(options.until); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    // EXISTS rather than a join: an account must be counted once even if more than one row
    // somehow names it, and the count of accounts is the number the page reports.
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT substr(u.created_at, 1, ?) AS bucket, COUNT(*) AS accounts,
              SUM(CASE WHEN EXISTS (SELECT 1 FROM registration_invites i WHERE i.used_by = u.username) THEN 1 ELSE 0 END) AS invited
       FROM sync_users u ${where}
       GROUP BY bucket ORDER BY bucket`,
      params,
    );
    const buckets = rows.map((row) => ({
      at: String(row['bucket']),
      accounts: Number(row['accounts'] ?? 0),
      invited: Number(row['invited'] ?? 0),
    }));
    const accounts = buckets.reduce((sum, bucket) => sum + bucket.accounts, 0);
    const invited = buckets.reduce((sum, bucket) => sum + bucket.invited, 0);
    // "Uninvited" is a difference, not a category: it is open registration plus the owner the
    // deployment created, and nothing in the data separates those two.
    return { granularity, buckets, totals: { accounts, invited, uninvited: accounts - invited } };
  }

  /**
   * Invitations grouped by the day they were created, with how many were actually used.
   *
   * "How many people did that batch of invitations bring in" cannot be answered from the invite
   * list: that is one row per code, and adding up uses across pages by hand is exactly the manual
   * tally the failed-login view exists to avoid.
   *
   * Totals cover the whole history rather than the selected range — "how many did invitations
   * ever bring in" is the question the number is for — while `batches` is the range.
   */
  async inviteAttribution(options: { from?: string; until?: string; limit?: number } = {}): Promise<{
    batches: { at: string; issued: number; used: number }[];
    totals: { issued: number; used: number; available: number; revoked: number; expired: number };
  }> {
    await this.ready;
    const now = nowIso();
    // The state rules mirror `listInvitesPage` exactly, so the summary and the list cannot
    // disagree about what "available" means. An invitation with no policy row never expires.
    const totalsRow = await this.driver.get<Record<string, unknown>>(
      `SELECT COUNT(*) AS issued,
              COALESCE(SUM(CASE WHEN i.used_by IS NOT NULL THEN 1 ELSE 0 END), 0) AS used,
              COALESCE(SUM(CASE WHEN i.used_by IS NULL AND i.disabled = 1 THEN 1 ELSE 0 END), 0) AS revoked,
              COALESCE(SUM(CASE WHEN i.used_by IS NULL AND i.disabled = 0 AND p.expires_at <= ? THEN 1 ELSE 0 END), 0) AS expired,
              COALESCE(SUM(CASE WHEN i.used_by IS NULL AND i.disabled = 0 AND (p.expires_at IS NULL OR p.expires_at > ?) THEN 1 ELSE 0 END), 0) AS available
       FROM registration_invites i
       LEFT JOIN registration_invite_policy p ON p.code = i.code`,
      [now, now],
    );
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (options.from) { clauses.push('created_at >= ?'); params.push(options.from); }
    if (options.until) { clauses.push('created_at < ?'); params.push(options.until); }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(200, options.limit ?? 90));
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT substr(created_at, 1, 10) AS bucket, COUNT(*) AS issued,
              COALESCE(SUM(CASE WHEN used_by IS NOT NULL THEN 1 ELSE 0 END), 0) AS used
       FROM registration_invites ${where}
       GROUP BY bucket ORDER BY bucket DESC LIMIT ?`,
      [...params, limit],
    );
    return {
      batches: rows.map((row) => ({ at: String(row['bucket']), issued: Number(row['issued'] ?? 0), used: Number(row['used'] ?? 0) })),
      totals: {
        issued: Number(totalsRow?.['issued'] ?? 0),
        used: Number(totalsRow?.['used'] ?? 0),
        available: Number(totalsRow?.['available'] ?? 0),
        revoked: Number(totalsRow?.['revoked'] ?? 0),
        expired: Number(totalsRow?.['expired'] ?? 0),
      },
    };
  }

  async verify(): Promise<{ ok: boolean; result: string; journalMode: string; tempStore: string; schemaVersion: number }> {
    await this.ready;
    const check = await this.driver.get<Record<string, unknown>>('PRAGMA quick_check');
    const result = String(Object.values(check ?? {})[0] ?? 'unknown');
    const journal = await this.driver.get<{ journal_mode: string }>('PRAGMA journal_mode');
    const temp = await this.driver.get<{ temp_store: number }>('PRAGMA temp_store');
    return {
      ok: result === 'ok',
      result,
      journalMode: String(journal?.journal_mode ?? ''),
      tempStore: Number(temp?.temp_store) === 2 ? 'memory' : String(temp?.temp_store ?? ''),
      schemaVersion: CURRENT_SERVER_SCHEMA,
    };
  }

  async checkpoint(): Promise<void> {
    await this.ready;
    await this.driver.exec('PRAGMA wal_checkpoint(FULL);');
  }

  async vacuumInto(path: string): Promise<void> {
    await this.ready;
    await this.checkpoint();
    const quoted = await this.driver.get<{ value: string }>('SELECT quote(?) AS value', [path]);
    if (!quoted?.value) throw new Error('cannot quote SQLite backup path');
    await this.driver.exec(`VACUUM INTO ${quoted.value};`);
  }

  /** Lightweight readiness probe: constant-time reads instead of a whole-database check. */
  async probe(): Promise<{ ok: boolean; result: string; journalMode: string; tempStore: string; schemaVersion: number; migrations: number }> {
    await this.ready;
    const check = await this.driver.get<Record<string, unknown>>('SELECT 1 AS ok');
    const migrations = await this.driver.get<{ value: number }>('SELECT COUNT(*) AS value FROM server_schema_migrations');
    const schema = await this.driver.get<{ version: number }>('SELECT version FROM server_schema_migrations LIMIT 1');
    const journal = await this.driver.get<{ journal_mode: string }>('PRAGMA journal_mode');
    const temp = await this.driver.get<{ temp_store: number }>('PRAGMA temp_store');
    const migrationCount = Number(migrations?.value ?? 0);
    const reachable = Number(check?.['ok']) === 1;
    return {
      ok: reachable && migrationCount === 1,
      result: reachable ? (migrationCount === 1 ? 'ok' : 'schema-mismatch') : 'unavailable',
      journalMode: String(journal?.journal_mode ?? ''),
      tempStore: Number(temp?.temp_store) === 2 ? 'memory' : String(temp?.temp_store ?? ''),
      schemaVersion: Number(schema?.version ?? CURRENT_SERVER_SCHEMA),
      migrations: migrationCount,
    };
  }

  /** Deep check. Deliberately kept out of readiness and HTTP request paths. */
  async integrityCheck(): Promise<{ ok: boolean; result: string; schemaVersion: number; checkedAt: string }> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>('PRAGMA integrity_check');
    const result = rows.map((row) => String(Object.values(row)[0] ?? '')).join('; ') || 'unknown';
    const schema = await this.driver.get<{ version: number }>('SELECT version FROM server_schema_migrations LIMIT 1');
    return { ok: result === 'ok', result,
      schemaVersion: Number(schema?.version ?? CURRENT_SERVER_SCHEMA), checkedAt: nowIso() };
  }

  /**
   * Structure readings that are safe to take on a timer.
   *
   * Every statement here is either a constant-time pragma or a read of the small analyzer
   * table. The per-table page breakdown deliberately lives in `databaseTableUsage`, because
   * that one walks the whole file: measured at ~250 ms on a 125 MiB database, which is far
   * too long to put inside a 30-second sampling loop.
   */
  protected async readDatabaseStats(driver: typeof this.driver, analyzedAt: string | null): Promise<DatabaseStats> {
    const pragma = async (name: string): Promise<Record<string, unknown> | undefined> =>
      driver.get<Record<string, unknown>>(`PRAGMA ${name}`);
    const [
      pageCount, pageSize, freelist, journal, autoVacuum, synchronous,
      tempStore, cacheSize, mmap, autocheckpoint, journalLimit, busyTimeout, encoding,
    ] = await Promise.all([
      pragma('page_count'), pragma('page_size'), pragma('freelist_count'), pragma('journal_mode'),
      pragma('auto_vacuum'), pragma('synchronous'), pragma('temp_store'), pragma('cache_size'),
      pragma('mmap_size'), pragma('wal_autocheckpoint'), pragma('journal_size_limit'),
      pragma('busy_timeout'), pragma('encoding'),
    ]);
    const pages = Number(pageCount?.['page_count'] ?? 0);
    const size = Number(pageSize?.['page_size'] ?? 0);
    const free = Number(freelist?.['freelist_count'] ?? 0);
    // `PRAGMA cache_size` is negative when it counts KiB rather than pages. Both forms are
    // converted so the page shows a size, not a number whose unit depends on how it was set.
    const cacheRaw = Number(cacheSize?.['cache_size'] ?? 0);
    const cacheSizeKiB = cacheRaw === 0 ? null
      : cacheRaw < 0 ? Math.abs(cacheRaw)
        : Math.round((cacheRaw * size) / 1024);
    // The analyzer table only exists after `ANALYZE`; a missing one means "never analyzed".
    const analyzed = await driver.get<{ value: number }>('SELECT COUNT(*) AS value FROM sqlite_stat1')
      .catch(() => undefined);
    return {
      pageCount: pages,
      pageSize: size,
      freelistBytes: free * size,
      freelistRatio: pages > 0 ? Number((free / pages).toFixed(4)) : 0,
      logicalBytes: pages * size,
      journalMode: String(journal?.['journal_mode'] ?? ''),
      autoVacuum: autoVacuum?.['auto_vacuum'] === 0 || autoVacuum?.['auto_vacuum'] === '0' ? 'none'
        : autoVacuum?.['auto_vacuum'] === 1 || autoVacuum?.['auto_vacuum'] === '1' ? 'full' : 'incremental',
      synchronous: ({ 0: 'off', 1: 'normal', 2: 'full', 3: 'extra' } as Record<number, string>)[Number(synchronous?.['synchronous'] ?? -1)] ?? 'unknown',
      tempStore: Number(tempStore?.['temp_store']) === 2 ? 'memory'
        : Number(tempStore?.['temp_store']) === 1 ? 'file' : 'default',
      cacheSizeKiB,
      mmapBytes: Number(mmap?.['mmap_size'] ?? 0),
      walAutocheckpointPages: Number(autocheckpoint?.['wal_autocheckpoint'] ?? 0),
      journalSizeLimitBytes: Number(journalLimit?.['journal_size_limit'] ?? 0),
      busyTimeoutMs: Number(busyTimeout?.['timeout'] ?? 0),
      encoding: String(encoding?.['encoding'] ?? ''),
      analyzedTables: Number(analyzed?.value ?? 0),
      analyzedAt,
    };
  }

  async databaseStats(): Promise<DatabaseStats> {
    await this.ready;
    const analyzedAt = (await this.maintenanceState('verification:analyze'))?.['checkedAt'] as string | undefined ?? null;
    return this.readDatabaseStats(this.driver, analyzedAt);
  }

  async observabilityDatabaseStats(): Promise<DatabaseStats> {
    await this.ready;
    const analyzedAt = (await this.maintenanceState('verification:analyze'))?.['checkedAt'] as string | undefined ?? null;
    return this.readDatabaseStats(this.obsDriver, analyzedAt);
  }

  /** On-disk size of the observability database and its WAL / shared-memory side files. */
  async observabilityStorageBytes(): Promise<{ databaseBytes: number; walBytes: number; shmBytes: number }> {
    const file = this.observabilityDatabaseFile;
    if (file === ':memory:' || file.startsWith('file:')) return { databaseBytes: 0, walBytes: 0, shmBytes: 0 };
    const size = (path: string) => statSync(path).size;
    const read = (path: string) => { try { return size(path); } catch { return 0; } };
    return { databaseBytes: read(file), walBytes: read(`${file}-wal`), shmBytes: read(`${file}-shm`) };
  }

  /**
   * Per-table page usage. This is the expensive read: `dbstat` walks every page in the file.
   * It is never called from the sampling loop, only from an explicit refresh or a job.
   */
  async databaseTableUsage(): Promise<{ tables: DatabaseTableUsage[]; scannedAt: string; durationMs: number }> {
    await this.ready;
    const startedAt = Date.now();
    const scanDriver = async (driver: typeof this.driver, database: 'main' | 'observability'): Promise<DatabaseTableUsage[]> => {
      const rows = await driver.all<Record<string, unknown>>(
        `SELECT name, SUM(pgsize) AS bytes, COUNT(*) AS pages
         FROM dbstat GROUP BY name ORDER BY bytes DESC, name ASC`,
      );
      const list: DatabaseTableUsage[] = [];
      for (const row of rows) {
        const name = String(row['name']);
        const index = /^sqlite_autoindex_(.+)_\d+$/.exec(name) ?? /^idx_[^_]*_(.+)$/.exec(name);
        list.push({
          name,
          kind: name.startsWith('sqlite_') && !name.startsWith('sqlite_autoindex') ? 'other'
            : name.startsWith('idx_') || name.startsWith('sqlite_autoindex') ? 'index' : 'table',
          bytes: Number(row['bytes'] ?? 0),
          pages: Number(row['pages'] ?? 0),
          rowCount: index ? null : await this.tableRowCount(name, driver),
          database,
        });
      }
      return list;
    };
    const [mainTables, obsTables] = await Promise.all([
      scanDriver(this.driver, 'main'),
      scanDriver(this.obsDriver, 'observability'),
    ]);
    const tables = [...mainTables, ...obsTables].sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
    return { tables, scannedAt: nowIso(), durationMs: Date.now() - startedAt };
  }

  /** Row counts are read only for names that exist in the schema, so the value cannot inject SQL. */
  protected async tableRowCount(name: string, driver = this.driver): Promise<number | null> {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return null;
    const known = await driver.get<{ value: number }>(
      "SELECT COUNT(*) AS value FROM sqlite_schema WHERE type = 'table' AND name = ?",
      [name],
    );
    if (!known || Number(known.value) === 0) return null;
    const row = await driver.get<{ value: number }>(`SELECT COUNT(*) AS value FROM "${name}"`);
    return row ? Number(row.value) : null;
  }

  /** `ANALYZE` is what makes the query planner keep using the indexes as the tables grow. */
  async analyze(): Promise<{ tables: number; observabilityTables: number; durationMs: number; checkedAt: string }> {
    await this.ready;
    const startedAt = Date.now();
    await this.driver.exec('ANALYZE');
    await this.obsDriver.exec('ANALYZE').catch(() => undefined);
    const mainAnalyzed = await this.driver.get<{ value: number }>('SELECT COUNT(*) AS value FROM sqlite_stat1');
    const obsAnalyzed = await this.obsDriver.get<{ value: number }>('SELECT COUNT(*) AS value FROM sqlite_stat1').catch(() => undefined);
    const tables = Number(mainAnalyzed?.value ?? 0);
    const observabilityTables = Number(obsAnalyzed?.value ?? 0);
    const checkedAt = nowIso();
    await this.setMaintenanceState('verification:analyze', { checkedAt, tables, observabilityTables });
    return { tables, observabilityTables, durationMs: Date.now() - startedAt, checkedAt };
  }

  async maintenanceState(key: string): Promise<JsonRecord | undefined> {
    await this.ready;
    const row = await this.driver.get<{ value_json: string }>('SELECT value_json FROM server_maintenance_state WHERE key = ?', [key]);
    return row ? jsonObject(row.value_json) : undefined;
  }

  async setMaintenanceState(key: string, value: JsonRecord): Promise<void> {
    await this.ready;
    await this.driver.run(
      'INSERT OR REPLACE INTO server_maintenance_state (key, value_json, updated_at) VALUES (?, ?, ?)',
      [key, JSON.stringify(value), nowIso()],
    );
  }

  async getMfa(username: string): Promise<AdminMfaRecord | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>('SELECT * FROM admin_mfa WHERE username = ?', [username]);
    return row ? this.mapMfa(row) : undefined;
  }

  async saveMfa(record: Omit<AdminMfaRecord, 'lastStep'> & { lastStep?: number }): Promise<void> {
    await this.ready;
    await this.driver.run(
      `INSERT INTO admin_mfa (username, secret_cipher, enabled_at, confirmed, last_step, recovery_json, enrolled_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(username) DO UPDATE SET secret_cipher = excluded.secret_cipher, confirmed = excluded.confirmed, enabled_at = excluded.enabled_at,
         last_step = excluded.last_step, recovery_json = excluded.recovery_json, enrolled_by = excluded.enrolled_by`,
      [
        record.username, record.secretCipher, record.enabledAt, record.confirmed ? 1 : 0, record.lastStep ?? -1,
        JSON.stringify(record.recoveryHashes), record.enrolledBy ?? null,
      ],
    );
  }

  async deleteMfa(username: string): Promise<void> {
    await this.ready;
    await this.driver.run('DELETE FROM admin_mfa WHERE username = ?', [username]);
  }

  /**
   * Consumes one time step. Returns false when the step was already used, so replaying a
   * code that is still inside its validity window cannot open a second session.
   */
  async recordMfaStep(username: string, step: number): Promise<boolean> {
    await this.ready;
    const result = await this.driver.run('UPDATE admin_mfa SET last_step = ? WHERE username = ? AND last_step < ?', [step, username, step]);
    return Number(result.changes ?? 0) > 0;
  }

  /** Removes one recovery code; the read-modify-write shares a transaction so two uses cannot both succeed. */
  async consumeMfaRecoveryCode(username: string, codeHash: string): Promise<boolean> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const row = await driver.get<{ recovery_json: string }>('SELECT recovery_json FROM admin_mfa WHERE username = ?', [username]);
      if (!row) return false;
      const hashes = jsonArray(row.recovery_json);
      if (!hashes.includes(codeHash)) return false;
      const remaining = hashes.filter((entry) => entry !== codeHash);
      await driver.run('UPDATE admin_mfa SET recovery_json = ? WHERE username = ?', [JSON.stringify(remaining), username]);
      return true;
    });
  }

  /** Owner plus every administrator: the set that a "require MFA" policy applies to. */
  async listAdminUsernames(): Promise<string[]> {
    await this.ready;
    const rows = await this.driver.all<{ username: string }>(`
      SELECT o.username FROM server_ownership o
      UNION
      SELECT a.username FROM server_administrators a
    `);
    return rows.map((row) => String(row.username));
  }

  async countMfaEnrolled(): Promise<number> {
    await this.ready;
    const row = await this.driver.get<{ value: number }>('SELECT COUNT(*) AS value FROM admin_mfa');
    return Number(row?.value ?? 0);
  }

  async createMfaChallenge(input: { id: string; username: string; tokenHash: string; ip?: string; expiresAt: string }): Promise<void> {
    await this.ready;
    // Expired challenges are cleared here: they are only useful for a few minutes and there is
    // no scheduled job that would otherwise collect them.
    await this.driver.run('DELETE FROM admin_mfa_challenges WHERE expires_at <= ?', [nowIso()]);
    await this.driver.run(
      'INSERT INTO admin_mfa_challenges (challenge_id, username, token_hash, ip, attempts, expires_at) VALUES (?, ?, ?, ?, 0, ?)',
      [input.id, input.username, input.tokenHash, input.ip ?? null, input.expiresAt],
    );
  }

  async getMfaChallenge(id: string): Promise<{ username: string; tokenHash: string; attempts: number; expiresAt: string; consumedAt?: string } | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>('SELECT * FROM admin_mfa_challenges WHERE challenge_id = ?', [id]);
    if (!row) return undefined;
    return {
      username: String(row['username']),
      tokenHash: String(row['token_hash']),
      attempts: Number(row['attempts'] ?? 0),
      expiresAt: String(row['expires_at']),
      ...(row['consumed_at'] == null ? {} : { consumedAt: String(row['consumed_at']) }),
    };
  }

  async noteMfaChallengeAttempt(id: string): Promise<number> {
    await this.ready;
    await this.driver.run('UPDATE admin_mfa_challenges SET attempts = attempts + 1 WHERE challenge_id = ?', [id]);
    const row = await this.driver.get<{ attempts: number }>('SELECT attempts FROM admin_mfa_challenges WHERE challenge_id = ?', [id]);
    return Number(row?.attempts ?? 0);
  }

  async consumeMfaChallenge(id: string): Promise<void> {
    await this.ready;
    await this.driver.run('UPDATE admin_mfa_challenges SET consumed_at = ? WHERE challenge_id = ? AND consumed_at IS NULL', [nowIso(), id]);
  }

  protected mapMfa(row: Record<string, unknown>): AdminMfaRecord {
    return {
      username: String(row['username']),
      secretCipher: String(row['secret_cipher']),
      confirmed: bool(row['confirmed']),
      enabledAt: String(row['enabled_at']),
      lastStep: Number(row['last_step'] ?? -1),
      recoveryHashes: jsonArray(row['recovery_json']),
      ...(row['enrolled_by'] == null ? {} : { enrolledBy: String(row['enrolled_by']) }),
    };
  }

  /** Last observed system reading per bucket; null remains missing data, never a fabricated zero. */
  async recordSystemMetricSample(sample: SystemMetricSample, at = new Date()): Promise<void> {
    await this.ready;
    const buckets: [string, string][] = [
      ['minute', new Date(Math.floor(at.getTime() / 60_000) * 60_000).toISOString()],
      ['hour', new Date(Math.floor(at.getTime() / 3_600_000) * 3_600_000).toISOString()],
    ];
    await this.obsDriver.transaction(async (driver) => {
      for (const [granularity, bucketAt] of buckets) {
        await driver.run(
          `INSERT INTO system_metric_buckets
           (scope, granularity, bucket_at, sampled_at, cpu_percent, memory_used_bytes, memory_total_bytes,
            disk_used_bytes, disk_total_bytes, disk_read_bytes_per_second, disk_write_bytes_per_second,
            network_rx_bytes_per_second, network_tx_bytes_per_second)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(scope, granularity, bucket_at) DO UPDATE SET
             sampled_at = excluded.sampled_at,
             cpu_percent = excluded.cpu_percent,
             memory_used_bytes = excluded.memory_used_bytes,
             memory_total_bytes = excluded.memory_total_bytes,
             disk_used_bytes = excluded.disk_used_bytes,
             disk_total_bytes = excluded.disk_total_bytes,
             disk_read_bytes_per_second = excluded.disk_read_bytes_per_second,
             disk_write_bytes_per_second = excluded.disk_write_bytes_per_second,
             network_rx_bytes_per_second = excluded.network_rx_bytes_per_second,
             network_tx_bytes_per_second = excluded.network_tx_bytes_per_second`,
          [sample.scope, granularity, bucketAt, at.toISOString(), sample.cpuPercent,
            sample.memoryUsedBytes, sample.memoryTotalBytes, sample.diskUsedBytes, sample.diskTotalBytes,
            sample.diskReadBytesPerSecond, sample.diskWriteBytesPerSecond,
            sample.networkRxBytesPerSecond, sample.networkTxBytesPerSecond],
        );
      }
    });
  }

  async listSystemMetricBuckets(scope: SystemMetricSample['scope'], granularity: 'minute' | 'hour', from: string, until: string): Promise<SystemMetricBucket[]> {
    await this.ready;
    const rows = await this.obsDriver.all<Record<string, unknown>>(
      'SELECT * FROM system_metric_buckets WHERE scope = ? AND granularity = ? AND bucket_at >= ? AND bucket_at < ? ORDER BY bucket_at',
      [scope, granularity, from, until],
    );
    const optional = (row: Record<string, unknown>, key: string): number | null => row[key] == null ? null : Number(row[key]);
    return rows.map((row) => ({
      scope, bucketAt: String(row['bucket_at']), sampledAt: String(row['sampled_at']),
      cpuPercent: optional(row, 'cpu_percent'),
      memoryUsedBytes: optional(row, 'memory_used_bytes'), memoryTotalBytes: optional(row, 'memory_total_bytes'),
      diskUsedBytes: optional(row, 'disk_used_bytes'), diskTotalBytes: optional(row, 'disk_total_bytes'),
      diskReadBytesPerSecond: optional(row, 'disk_read_bytes_per_second'),
      diskWriteBytesPerSecond: optional(row, 'disk_write_bytes_per_second'),
      networkRxBytesPerSecond: optional(row, 'network_rx_bytes_per_second'),
      networkTxBytesPerSecond: optional(row, 'network_tx_bytes_per_second'),
    }));
  }

  /** One sample per request is aggregated into a minute and an hour bucket. */
  async recordServiceSample(sample: Partial<Omit<MetricBucket, 'bucketAt'>>, at = new Date()): Promise<void> {
    await this.ready;
    const buckets: [string, string][] = [
      ['minute', new Date(Math.floor(at.getTime() / 60_000) * 60_000).toISOString()],
      ['hour', new Date(Math.floor(at.getTime() / 3_600_000) * 3_600_000).toISOString()],
    ];
    await this.obsDriver.transaction(async (driver) => {
      for (const [granularity, bucketAt] of buckets) {
        await driver.run(
          `INSERT INTO server_metric_buckets
           (granularity, bucket_at, requests, errors, slow_requests, duration_ms,
            sync_push_ok, sync_push_failed, sync_pull_ok, blob_ok, blob_failed,
            rss_bytes, heap_used_bytes, external_bytes, cpu_percent, event_loop_max_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(granularity, bucket_at) DO UPDATE SET
             requests = requests + excluded.requests,
             errors = errors + excluded.errors,
             slow_requests = slow_requests + excluded.slow_requests,
             duration_ms = duration_ms + excluded.duration_ms,
             sync_push_ok = sync_push_ok + excluded.sync_push_ok,
             sync_push_failed = sync_push_failed + excluded.sync_push_failed,
             sync_pull_ok = sync_pull_ok + excluded.sync_pull_ok,
             blob_ok = blob_ok + excluded.blob_ok,
             blob_failed = blob_failed + excluded.blob_failed,
             -- Resource readings are point-in-time, so the bucket keeps the highest one seen.
             -- Adding them up like the counters above would be a number without meaning.
             rss_bytes = max(rss_bytes, excluded.rss_bytes),
             heap_used_bytes = max(heap_used_bytes, excluded.heap_used_bytes),
             external_bytes = max(external_bytes, excluded.external_bytes),
             cpu_percent = max(cpu_percent, excluded.cpu_percent),
             event_loop_max_ms = max(event_loop_max_ms, excluded.event_loop_max_ms)`,
          [
            granularity, bucketAt,
            sample.requests ?? 0, sample.errors ?? 0, sample.slowRequests ?? 0, sample.durationMs ?? 0,
            sample.syncPushOk ?? 0, sample.syncPushFailed ?? 0, sample.syncPullOk ?? 0,
            sample.blobOk ?? 0, sample.blobFailed ?? 0,
            sample.rssBytes ?? 0, sample.heapUsedBytes ?? 0, sample.externalBytes ?? 0,
            sample.cpuPercent ?? 0, sample.eventLoopMaxMs ?? 0,
          ],
        );
      }
    });
  }

  async listMetricBuckets(granularity: 'minute' | 'hour', from: string, until: string): Promise<MetricBucket[]> {
    await this.ready;
    const rows = await this.obsDriver.all<Record<string, unknown>>(
      'SELECT * FROM server_metric_buckets WHERE granularity = ? AND bucket_at >= ? AND bucket_at < ? ORDER BY bucket_at',
      [granularity, from, until],
    );
    return rows.map((row) => ({
      bucketAt: String(row['bucket_at']),
      requests: Number(row['requests'] ?? 0),
      errors: Number(row['errors'] ?? 0),
      slowRequests: Number(row['slow_requests'] ?? 0),
      durationMs: Number(row['duration_ms'] ?? 0),
      syncPushOk: Number(row['sync_push_ok'] ?? 0),
      syncPushFailed: Number(row['sync_push_failed'] ?? 0),
      syncPullOk: Number(row['sync_pull_ok'] ?? 0),
      blobOk: Number(row['blob_ok'] ?? 0),
      blobFailed: Number(row['blob_failed'] ?? 0),
      rssBytes: Number(row['rss_bytes'] ?? 0),
      heapUsedBytes: Number(row['heap_used_bytes'] ?? 0),
      externalBytes: Number(row['external_bytes'] ?? 0),
      cpuPercent: Number(row['cpu_percent'] ?? 0),
      eventLoopMaxMs: Number(row['event_loop_max_ms'] ?? 0),
    }));
  }

  /** A page view is a browser-reported visit, never an API request or a person record. */
  async recordPageView(visitorHash: string, page: string, country: string | null, at = new Date(), eventId?: string): Promise<void> {
    await this.ready;
    await this.obsDriver.transaction(async (driver) => {
      if (eventId) {
        const inserted = await driver.run('INSERT OR IGNORE INTO obs_traffic_ids(event_id, at) VALUES (?, ?)', [eventId, at.toISOString()]);
        if (!inserted.changes) return;
      }
      await driver.run('INSERT INTO traffic_page_views (at, visitor_hash, country, page) VALUES (?, ?, ?, ?)', [at.toISOString(), visitorHash, country, page]);
    });
  }

  async trafficSummary(from: string, until: string, granularity: 'minute' | 'hour' | 'day', country?: string): Promise<{
    pv: number; uv: number; observedSince: string | null;
    dataAsOf: string | null; sessions: number; activeVisitors5m: number; activeVisitors30m: number; geoUnknownRatio: number | null;
    buckets: { bucketAt: string; pv: number; uv: number }[];
    countries: { country: string | null; pv: number; uv: number }[];
    pages: { page: string; pv: number; uv: number }[];
  }> {
    await this.ready;
    const countryClause = country ? country === 'unknown' ? ' AND country IS NULL' : ' AND country = ?' : '';
    const countryParams = country && country !== 'unknown' ? [country] : [];
    const bounds = [from, until, ...countryParams];
    const where = `at >= ? AND at < ?${countryClause}`;
    const total = await this.obsDriver.get<{ pv: number; uv: number; observed_since: string | null; data_as_of: string | null; unknown: number }>(
      `SELECT COUNT(*) AS pv, COUNT(DISTINCT visitor_hash) AS uv, MIN(at) AS observed_since, MAX(at) AS data_as_of, SUM(CASE WHEN country IS NULL THEN 1 ELSE 0 END) AS unknown FROM traffic_page_views WHERE ${where}`, bounds);
    const active = await this.obsDriver.get<{ five: number; thirty: number }>(`SELECT
      COUNT(DISTINCT CASE WHEN at >= ? THEN visitor_hash END) AS five, COUNT(DISTINCT visitor_hash) AS thirty
      FROM traffic_page_views WHERE at >= ? AND at < ?${countryClause}`,
    [new Date(Date.parse(until) - 300000).toISOString(), new Date(Date.parse(until) - 1800000).toISOString(), until, ...countryParams]);
    const sessions = await this.obsDriver.get<{ count: number }>(`WITH visits AS (
      SELECT at, LAG(at) OVER (PARTITION BY visitor_hash ORDER BY at, rowid) AS previous_at
      FROM traffic_page_views WHERE at >= ? AND at < ?${countryClause})
      SELECT COUNT(*) AS count FROM visits WHERE at >= ? AND
      (previous_at IS NULL OR (julianday(at)-julianday(previous_at))*86400 >= 1799.999)`,
    [new Date(Date.parse(from) - 1800000).toISOString(), until, ...countryParams, from]);
    const expression = granularity === 'minute'
      ? "strftime('%Y-%m-%dT%H:%M:00.000Z', at)"
      : granularity === 'hour' ? "strftime('%Y-%m-%dT%H:00:00.000Z', at)"
        : "strftime('%Y-%m-%dT00:00:00.000Z', at)";
    const buckets = await this.obsDriver.all<{ bucket_at: string; pv: number; uv: number }>(
      `SELECT ${expression} AS bucket_at, COUNT(*) AS pv, COUNT(DISTINCT visitor_hash) AS uv
       FROM traffic_page_views WHERE ${where} GROUP BY bucket_at ORDER BY bucket_at`, bounds);
    const countries = await this.obsDriver.all<{ country: string | null; pv: number; uv: number }>(
      `SELECT country, COUNT(*) AS pv, COUNT(DISTINCT visitor_hash) AS uv
       FROM traffic_page_views WHERE ${where} GROUP BY country ORDER BY pv DESC LIMIT 50`, bounds);
    const pages = await this.obsDriver.all<{ page: string; pv: number; uv: number }>(
      `SELECT page, COUNT(*) AS pv, COUNT(DISTINCT visitor_hash) AS uv
       FROM traffic_page_views WHERE ${where} GROUP BY page ORDER BY pv DESC LIMIT 50`, bounds);
    return {
      pv: Number(total?.pv ?? 0), uv: Number(total?.uv ?? 0), observedSince: total?.observed_since ?? null,
      dataAsOf: total?.data_as_of ?? null, sessions: Number(sessions?.count ?? 0),
      activeVisitors5m: Number(active?.five ?? 0), activeVisitors30m: Number(active?.thirty ?? 0),
      geoUnknownRatio: total?.pv ? Number(total.unknown) / total.pv : null,
      buckets: buckets.map((row) => ({ bucketAt: row.bucket_at, pv: Number(row.pv), uv: Number(row.uv) })),
      countries: countries.map((row) => ({ country: row.country, pv: Number(row.pv), uv: Number(row.uv) })),
      pages: pages.map((row) => ({ page: row.page, pv: Number(row.pv), uv: Number(row.uv) })),
    };
  }

  async pruneMetrics(now = new Date(), minuteDays = 7, hourDays = 90): Promise<{ removed: number }> {
    await this.ready;
    const minuteCutoff = new Date(now.getTime() - minuteDays * 24 * 60 * 60 * 1000).toISOString();
    const hourCutoff = new Date(now.getTime() - hourDays * 24 * 60 * 60 * 1000).toISOString();
    const minutes = await this.obsDriver.run("DELETE FROM server_metric_buckets WHERE granularity = 'minute' AND bucket_at < ?", [minuteCutoff]);
    const hours = await this.obsDriver.run("DELETE FROM server_metric_buckets WHERE granularity = 'hour' AND bucket_at < ?", [hourCutoff]);
    const systemMinutes = await this.obsDriver.run("DELETE FROM system_metric_buckets WHERE granularity = 'minute' AND bucket_at < ?", [minuteCutoff]);
    const systemHours = await this.obsDriver.run("DELETE FROM system_metric_buckets WHERE granularity = 'hour' AND bucket_at < ?", [hourCutoff]);
    const traffic = await this.obsDriver.run('DELETE FROM traffic_page_views WHERE at < ?', [hourCutoff]);
    const startup = await this.obsDriver.run('DELETE FROM startup_timing_buckets WHERE day < ?', [hourCutoff.slice(0, 10)]);
    const removed = Number(minutes.changes ?? 0) + Number(hours.changes ?? 0) + Number(systemMinutes.changes ?? 0) + Number(systemHours.changes ?? 0) + Number(traffic.changes ?? 0) + Number(startup.changes ?? 0);
    if (removed > 0) await this.obsDriver.exec('PRAGMA incremental_vacuum(200);').catch(() => {});
    return { removed };
  }

  /** Anonymous daily histograms: no username, account, device, IP or ledger identifier is stored. */
  async ledgerOpenCandidates(): Promise<string[]> {
    await this.ready;
    return (await this.driver.all<{ username: string }>(`SELECT u.username FROM sync_users u
      JOIN sync_replicas r ON r.username = u.username JOIN sync_key_custody k ON k.username = u.username
      WHERE u.disabled = 0 AND k.mode = 'managed' AND r.head_seq > 0`)).map(row => row.username);
  }

  async recordStartupTiming(timing: { totalMs: number; stages: { name: string; durationMs: number }[]; kind?: 'ready' | 'failure' | 'background' }): Promise<void> {
    await this.ready;
    const day = nowIso().slice(0, 10);
    const thresholds = [100, 250, 500, 1_000, 2_000, 5_000, 10_000, 30_000, 60_000, 120_000, 300_000, 600_000];
    await this.obsDriver.transaction(async (driver) => {
      const firstRestore = timing.stages.some((stage) => stage.name === 'local.importLedger' || stage.name === 'local.installSnapshot');
      const stages = timing.kind === 'background' ? timing.stages.filter(stage => stage.name.startsWith('background.'))
        : timing.kind === 'failure' ? [{ name: 'failure.total', durationMs: timing.totalMs }, ...timing.stages]
          : [{ name: 'total', durationMs: timing.totalMs },
            ...(firstRestore ? [{ name: 'first_restore_total', durationMs: timing.totalMs }] : []),
            ...(!firstRestore && timing.stages.some(stage => stage.name === 'local.cacheOpen')
              ? [{ name: 'cache_total', durationMs: timing.totalMs }] : []), ...timing.stages];
      for (const stage of stages) {
        const bucket = thresholds.findIndex((limit) => stage.durationMs <= limit);
        await driver.run(`INSERT INTO startup_timing_buckets (day, stage, latency_bucket, samples, duration_sum_ms)
          VALUES (?, ?, ?, 1, ?) ON CONFLICT(day, stage, latency_bucket) DO UPDATE SET
          samples = samples + 1, duration_sum_ms = duration_sum_ms + excluded.duration_sum_ms`,
        [day, stage.name, bucket < 0 ? thresholds.length : bucket, stage.durationMs]);
      }
    });
  }

  async startupTimingSummary(fromDay: string, untilDay?: string): Promise<{ stage: string; latencyBucket: number; samples: number; durationSumMs: number }[]> {
    await this.ready;
    const rows = await this.obsDriver.all<{ stage: string; latency_bucket: number; samples: number; duration_sum_ms: number }>(
      `SELECT stage, latency_bucket, SUM(samples) AS samples, SUM(duration_sum_ms) AS duration_sum_ms
       FROM startup_timing_buckets WHERE day >= ?${untilDay ? ' AND day < ?' : ''} GROUP BY stage, latency_bucket ORDER BY stage, latency_bucket`, [fromDay, ...(untilDay ? [untilDay] : [])]);
    return rows.map((row) => ({ stage: row.stage, latencyBucket: row.latency_bucket,
      samples: Number(row.samples), durationSumMs: Number(row.duration_sum_ms) }));
  }

  /** Diagnostic events get their own retention so log trimming cannot erase them. */
  async recordSyncEvent(event: Omit<SyncEvent, 'id' | 'at'> & { at?: string }): Promise<void> {
    await this.ready;
    const at = event.at ?? nowIso();
    await this.obsDriver.run(
      `INSERT OR REPLACE INTO sync_events
       (id, at, username, account_id, device_name, operation, outcome, result_code, category, commit_count, bytes, duration_ms, request_id, client_kind, client_version, protocol_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomBytes(12).toString('hex'), at, event.username ?? null, event.accountId ?? null, event.deviceName ?? null,
        event.operation, event.outcome, event.resultCode ?? null, event.category ?? null,
        event.commitCount ?? null, event.bytes ?? null, event.durationMs ?? null, event.requestId ?? null,
        event.clientKind ?? null, event.clientVersion ?? null, event.protocolVersion ?? null,
      ],
    );
    if (event.outcome === 'ok' && event.username) {
      await this.driver.run(
        'UPDATE sync_users SET last_sync_at = CASE WHEN last_sync_at IS NULL OR last_sync_at < ? THEN ? ELSE last_sync_at END WHERE username = ?',
        [at, at, event.username],
      );
    }
  }

  /** Encrypted payload bytes transferred by this account on this node; retries count as traffic. */
  async recordAccountTransfer(username: string, kind: 'commit-push' | 'commit-pull' | 'blob-upload' | 'blob-download',
    bytes: number): Promise<void> {
    await this.ready;
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('invalid transfer byte count');
    const fields = {
      'commit-push': ['commit_push_requests', 'commit_upload_bytes'],
      'commit-pull': ['commit_pull_requests', 'commit_download_bytes'],
      'blob-upload': [null, 'blob_upload_bytes'],
      'blob-download': [null, 'blob_download_bytes'],
    } as const;
    const [requestColumn, byteColumn] = fields[kind];
    const requestUpdate = requestColumn ? `${requestColumn} = ${requestColumn} + 1,` : '';
    await this.driver.run(`INSERT INTO account_transfer_counters (username, ${byteColumn},
        ${requestColumn ? `${requestColumn}, ` : ''}updated_at)
      VALUES (?, ?, ${requestColumn ? '1, ' : ''}?)
      ON CONFLICT(username) DO UPDATE SET ${requestUpdate}
        ${byteColumn} = ${byteColumn} + excluded.${byteColumn}, updated_at = excluded.updated_at`,
    [username, bytes, nowIso()]);
  }

  async accountTransfer(username: string): Promise<{
    commitPushRequests: number; commitPullRequests: number;
    commitUploadBytes: number; commitDownloadBytes: number;
    blobUploadBytes: number; blobDownloadBytes: number;
    syncRuns: number; convergedRuns: number; partialRuns: number; failedRuns: number;
  }> {
    await this.ready;
    const [row, runs] = await Promise.all([
      this.driver.get<Record<string, unknown>>('SELECT * FROM account_transfer_counters WHERE username = ?', [username]),
      this.driver.get<Record<string, unknown>>(`SELECT COUNT(*) AS total,
        SUM(CASE WHEN outcome = 'converged' THEN 1 ELSE 0 END) AS converged,
        SUM(CASE WHEN outcome = 'partial' THEN 1 ELSE 0 END) AS partial,
        SUM(CASE WHEN outcome = 'failed' THEN 1 ELSE 0 END) AS failed
        FROM account_sync_runs WHERE username = ?`, [username]),
    ]);
    return {
      commitPushRequests: Number(row?.['commit_push_requests'] ?? 0),
      commitPullRequests: Number(row?.['commit_pull_requests'] ?? 0),
      commitUploadBytes: Number(row?.['commit_upload_bytes'] ?? 0),
      commitDownloadBytes: Number(row?.['commit_download_bytes'] ?? 0),
      blobUploadBytes: Number(row?.['blob_upload_bytes'] ?? 0),
      blobDownloadBytes: Number(row?.['blob_download_bytes'] ?? 0),
      syncRuns: Number(runs?.['total'] ?? 0),
      convergedRuns: Number(runs?.['converged'] ?? 0),
      partialRuns: Number(runs?.['partial'] ?? 0),
      failedRuns: Number(runs?.['failed'] ?? 0),
    };
  }

  async recordAccountSyncRun(username: string, replicaId: string, input: {
    runId: string; outcome: 'converged' | 'partial' | 'failed'; pulled: number; pushed: number;
    attachmentUploads: number; attachmentDownloads: number; durationMs: number;
  }): Promise<void> {
    await this.ready;
    if (!(/^[a-f0-9-]{36}$/.test(input.runId) || /^[0-9A-HJKMNP-TV-Z]{26}$/.test(input.runId))
      || !['converged', 'partial', 'failed'].includes(input.outcome)
      || [input.pulled, input.pushed, input.attachmentUploads, input.attachmentDownloads, input.durationMs]
        .some((value) => !Number.isSafeInteger(value) || value < 0)) {
      throw new ServerStoreError('INVALID_SYNC_RUN', 400, '同步轮次报告无效');
    }
    await this.driver.run(`INSERT OR IGNORE INTO account_sync_runs
      (run_id, username, replica_id, outcome, pulled, pushed, attachment_uploads,
        attachment_downloads, duration_ms, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [input.runId, username, replicaId, input.outcome, input.pulled, input.pushed,
      input.attachmentUploads, input.attachmentDownloads, input.durationMs, nowIso()]);
  }

  async listSyncEvents(options: {
    limit: number;
    cursor?: string;
    page?: number;
    username?: string;
    accountId?: string;
    category?: string;
    outcome?: string;
    from?: string;
    until?: string;
    sort?: ResolvedSort;
  }): Promise<{ events: SyncEvent[]; nextCursor?: string; total: number; page: number; totalPages: number }> {
    await this.ready;
    const sort = options.sort ?? resolveSort(SYNC_EVENT_SORT_OPTIONS, null, 'at', null);
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (options.username) { clauses.push('username = ?'); params.push(options.username); }
    if (options.accountId) { clauses.push('account_id = ?'); params.push(options.accountId); }
    if (options.category) { clauses.push('category = ?'); params.push(options.category); }
    if (options.outcome) { clauses.push('outcome = ?'); params.push(options.outcome); }
    if (options.from) { clauses.push('at >= ?'); params.push(options.from); }
    if (options.until) { clauses.push('at < ?'); params.push(options.until); }
    const totalRow = await this.obsDriver.get<{ total: number }>(
      `SELECT COUNT(*) AS total FROM sync_events${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''}`,
      params,
    );
    const total = Number(totalRow?.total ?? 0);
    // The cursor is compared against the ordering expression, so the two are built together.
    const cursor = readCursor(options.cursor);
    const cursorClause = cursor ? sort.cursor(sort.value(cursor.value), cursor.id) : undefined;
    const pageNumber = !cursorClause && options.page && options.page > 1 ? Math.floor(options.page) : 1;
    const offset = cursorClause ? 0 : (pageNumber - 1) * options.limit;
    const queryClauses = cursorClause ? [...clauses, cursorClause.sql] : clauses;
    let sql = 'SELECT * FROM sync_events';
    if (queryClauses.length) sql += ` WHERE ${queryClauses.join(' AND ')}`;
    sql += ` ORDER BY ${sort.orderBy} LIMIT ? OFFSET ?`;
    const rows = await this.obsDriver.all<Record<string, unknown>>(sql, [...params, ...(cursorClause ? cursorClause.params : []), options.limit + 1, offset]);
    const events = rows.slice(0, options.limit).map((row): SyncEvent => ({
      id: String(row['id']),
      at: String(row['at']),
      ...(row['username'] == null ? {} : { username: String(row['username']) }),
      ...(row['account_id'] == null ? {} : { accountId: String(row['account_id']) }),
      ...(row['device_name'] == null ? {} : { deviceName: String(row['device_name']) }),
      operation: String(row['operation']),
      outcome: row['outcome'] === 'ok' ? 'ok' : 'error',
      ...(row['result_code'] == null ? {} : { resultCode: String(row['result_code']) }),
      ...(row['category'] == null ? {} : { category: String(row['category']) as SyncEvent['category'] }),
      ...(row['commit_count'] == null ? {} : { commitCount: Number(row['commit_count']) }),
      ...(row['bytes'] == null ? {} : { bytes: Number(row['bytes']) }),
      ...(row['duration_ms'] == null ? {} : { durationMs: Number(row['duration_ms']) }),
      ...(row['request_id'] == null ? {} : { requestId: String(row['request_id']) }),
      ...(row['client_kind'] == null ? {} : { clientKind: String(row['client_kind']) }),
      ...(row['client_version'] == null ? {} : { clientVersion: String(row['client_version']) }),
      ...(row['protocol_version'] == null ? {} : { protocolVersion: String(row['protocol_version']) }),
    }));
    // The cursor carries the sort it belongs to, so it cannot be reused under another ordering.
    const lastRow = rows.length > options.limit ? rows[options.limit - 1] : undefined;
    const last = events.at(-1);
    return {
      events,
      ...(lastRow && last ? { nextCursor: sort.write(cursorValue(lastRow, sort), last.id) } : {}),
      total,
      page: pageNumber,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    };
  }

  async pruneSyncEvents(retention = 20_000): Promise<{ removed: number }> {
    await this.ready;
    const result = await this.obsDriver.run(
      `DELETE FROM sync_events WHERE id IN (
         SELECT id FROM sync_events ORDER BY at DESC, id DESC LIMIT -1 OFFSET ?
       )`,
      [retention],
    );
    return { removed: Number(result.changes ?? 0) };
  }

  /** Accounts at or above a fraction of their quota, used by the capacity alert rule. */
  async capacityWarnings(ratio: number): Promise<{
    username: string; accountId: string; scope: 'commit' | 'blobs'; usedBytes: number; quotaBytes: number;
  }[]> {
    await this.ready;
    const hasBlobTables = await this.driver.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'blob_objects'");
    const blobBytes = hasBlobTables
      ? `(SELECT username, SUM(bytes) AS bytes FROM (
          SELECT COALESCE(slot_owner.username, legacy_owner.username, object.username) AS username,
            object.cipher_bytes AS bytes FROM blob_objects object
            LEFT JOIN sync_replicas slot_owner ON slot_owner.replica_id = object.replica_id
            LEFT JOIN sync_replicas legacy_owner ON object.replica_id IS NULL
              AND legacy_owner.username = object.username AND legacy_owner.ledger_id = object.ledger_id
          UNION ALL
          SELECT COALESCE(slot_owner.username, legacy_owner.username, upload.username) AS username,
            upload.cipher_bytes AS bytes FROM blob_uploads upload
            LEFT JOIN sync_replicas slot_owner ON slot_owner.replica_id = upload.replica_id
            LEFT JOIN sync_replicas legacy_owner ON upload.replica_id IS NULL
              AND legacy_owner.username = upload.username AND legacy_owner.ledger_id = upload.ledger_id
        ) GROUP BY username)`
      : '(SELECT NULL AS username, 0 AS bytes WHERE 0)'
    ;
    const blobQuotas = hasBlobTables ? 'blob_user_quotas' : null;
    const replicaBlobQuotas = hasBlobTables && await this.driver.get(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ledger_replica_blob_quotas'")
      ? 'ledger_replica_blob_quotas' : null;
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT u.username, i.account_id, ${ROLE_SQL} AS role,
              COALESCE(c.bytes, 0) AS commit_bytes, COALESCE(q.commit_quota_bytes, ?) AS commit_quota,
              COALESCE(b.bytes, 0) AS blob_bytes,
              COALESCE(rbq.quota_bytes, bq.quota_bytes, ?) AS blob_quota
       FROM sync_users u
       JOIN sync_account_identities i ON i.username = u.username
       LEFT JOIN server_administrators a ON a.username = u.username
       LEFT JOIN server_ownership o ON o.username = u.username
       LEFT JOIN (SELECT owner.username, SUM(commit_row.cipher_bytes) AS bytes
         FROM ledger_replica_commits commit_row JOIN sync_replicas owner
           ON owner.replica_id = commit_row.replica_id GROUP BY owner.username) c ON c.username = u.username
       LEFT JOIN sync_user_quotas q ON q.username = u.username
       LEFT JOIN ${blobBytes} b ON b.username = u.username
       LEFT JOIN ${blobQuotas ? blobQuotas : '(SELECT NULL AS username, 0 AS quota_bytes WHERE 0)'} bq ON bq.username = u.username
       LEFT JOIN ${replicaBlobQuotas ? replicaBlobQuotas : '(SELECT NULL AS replica_id, 0 AS quota_bytes WHERE 0)'} rbq
         ON rbq.replica_id = (SELECT replica_id FROM sync_replicas WHERE username = u.username)
       WHERE u.disabled = 0`,
      [this.defaultCommitQuotaBytes, this.defaultBlobQuotaBytes],
    );
    const warnings: { username: string; accountId: string; scope: 'commit' | 'blobs'; usedBytes: number; quotaBytes: number }[] = [];
    for (const row of rows) {
      if (unlimitedQuotaRole(row['role'])) continue;
      const username = String(row['username']);
      const accountId = String(row['account_id']);
      const commitQuota = Number(row['commit_quota'] ?? 0);
      const commitUsed = Number(row['commit_bytes'] ?? 0);
      if (commitQuota > 0 && commitUsed >= commitQuota * ratio) {
        warnings.push({ username, accountId, scope: 'commit', usedBytes: commitUsed, quotaBytes: commitQuota });
      }
      const blobQuota = Number(row['blob_quota'] ?? 0);
      const blobUsed = Number(row['blob_bytes'] ?? 0);
      if (blobQuota > 0 && blobUsed >= blobQuota * ratio) {
        warnings.push({ username, accountId, scope: 'blobs', usedBytes: blobUsed, quotaBytes: blobQuota });
      }
    }
    return warnings;
  }

  /** Sustained sync failures: only server-visible outcomes, never client offline gaps. */
  async recentSyncErrorCount(minutes: number): Promise<number> {
    await this.ready;
    const row = await this.obsDriver.get<{ value: number }>(
      "SELECT COUNT(*) AS value FROM sync_events WHERE outcome = 'error' AND at >= ?",
      [new Date(Date.now() - minutes * 60_000).toISOString()],
    );
    return Number(row?.value ?? 0);
  }

  async countActiveSessions(username?: string): Promise<number> {
    await this.ready;
    const row = username
      ? await this.driver.get<{ value: number }>(
        'SELECT COUNT(*) AS value FROM sync_sessions WHERE username = ? AND revoked_at IS NULL AND expires_at > ?',
        [username, nowIso()],
      )
      : await this.driver.get<{ value: number }>(
        'SELECT COUNT(*) AS value FROM sync_sessions WHERE revoked_at IS NULL AND expires_at > ?',
        [nowIso()],
      );
    return Number(row?.value ?? 0);
  }

  /** Sessions are the management unit; the previous account-page unit is gone. */
  async listSessionsPage(options: {
    limit: number;
    accountId?: string;
    cursor?: string;
    search?: string;
    state?: string;
    kind?: string;
    memberOnly?: boolean;
    page?: number;
    sort?: ResolvedSort;
  }): Promise<{ sessions: AccountSessionSummary[]; nextCursor?: string; total: number; page: number; totalPages: number }> {
    const sort = options.sort ?? resolveSort(SESSION_SORT_OPTIONS, null, 'lastSeen', null);
    await this.ready;
    const at = nowIso();
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (options.memberOnly) {
      clauses.push(`${ROLE_SQL} = 'member'`);
    }
    if (options.accountId) {
      clauses.push('i.account_id = ?');
      params.push(options.accountId);
    }
    if (options.search) {
      clauses.push('(instr(lower(s.username), lower(?)) > 0 OR i.account_id = ? OR instr(lower(s.device_name), lower(?)) > 0)');
      params.push(options.search, options.search, options.search);
    }
    if (options.state === 'active') { clauses.push('s.revoked_at IS NULL AND s.expires_at > ?'); params.push(at); }
    else if (options.state === 'revoked') clauses.push('s.revoked_at IS NOT NULL');
    else if (options.state === 'expired') { clauses.push('s.revoked_at IS NULL AND s.expires_at <= ?'); params.push(at); }
    if (options.kind) { clauses.push('s.kind = ?'); params.push(options.kind); }
    const fromClause = `FROM sync_sessions s
      JOIN sync_account_identities i ON i.username = s.username
      LEFT JOIN server_administrators a ON a.username = s.username
      LEFT JOIN server_ownership o ON o.username = s.username`;
    const totalRow = await this.driver.get<{ total: number }>(
      `SELECT COUNT(*) AS total ${fromClause}${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''}`,
      params,
    );
    const total = Number(totalRow?.total ?? 0);
    // The cursor is compared against the ordering expression, so the two are built together.
    const cursor = readCursor(options.cursor);
    const cursorClause = cursor ? sort.cursor(sort.value(cursor.value), cursor.id) : undefined;
    const pageNumber = !cursorClause && options.page && options.page > 1 ? Math.floor(options.page) : 1;
    const offset = cursorClause ? 0 : (pageNumber - 1) * options.limit;
    const queryClauses = cursorClause ? [...clauses, cursorClause.sql] : clauses;
    let sql = `SELECT s.*, i.account_id,
        ${ROLE_SQL} AS role
      ${fromClause}`;
    if (queryClauses.length) sql += ` WHERE ${queryClauses.join(' AND ')}`;
    sql += ` ORDER BY ${sort.orderBy} LIMIT ? OFFSET ?`;
    const rows = await this.driver.all<Record<string, unknown>>(sql, [...params, ...(cursorClause ? cursorClause.params : []), options.limit + 1, offset]);
    const sessions = rows.slice(0, options.limit).map((row): AccountSessionSummary => ({
      id: String(row['session_id']),
      username: String(row['username']),
      accountId: String(row['account_id']),
      role: row['role'] === 'owner' ? 'owner' : row['role'] === 'admin' ? 'admin' : row['role'] === 'viewer' ? 'viewer' : 'member',
      deviceId: String(row['device_id']),
      deviceName: String(row['device_name']),
      kind: String(row['kind'] ?? 'ledger'),
      createdAt: String(row['created_at']),
      lastSeenAt: String(row['last_seen_at']),
      expiresAt: String(row['expires_at']),
      ...(row['last_ip'] == null ? {} : { lastIp: String(row['last_ip']) }),
      ...(row['revoked_at'] == null ? {} : { revokedAt: String(row['revoked_at']) }),
      active: row['revoked_at'] == null && String(row['expires_at']) > at,
    }));
    // The cursor carries the sort it belongs to, so a cursor cannot be reused under another one.
    const lastRow = rows.length > options.limit ? rows[options.limit - 1] : undefined;
    const last = sessions.at(-1);
    return {
      sessions,
      ...(lastRow && last ? { nextCursor: sort.write(cursorValue(lastRow, sort), last.id) } : {}),
      total,
      page: pageNumber,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    };
  }

  /**
   * The management-console sign-ins an operator wants to see at a glance: who got in, when, and
   * from where.
   *
   * Read from the sessions rather than the run log on purpose. The log is a capped, trimmed
   * stream — the oldest entries are deleted to keep the table bounded — so "who signed in last
   * week" would silently lose its answer as the log rolls over. A session row lives as long as the
   * session does, and the console context is already recorded on it (`kind = 'admin'`), so the
   * answer is exact for as long as it matters.
   */
  async recentAdminLogins(limit: number): Promise<{
    sessionId: string; username: string; role: AccountRole; at: string; ip?: string; active: boolean;
  }[]> {
    await this.ready;
    const at = nowIso();
    const rows = await this.driver.all<Record<string, unknown>>(
      `SELECT s.session_id, s.username, s.created_at, s.expires_at, s.revoked_at, s.last_ip,
          ${ROLE_SQL} AS role
        FROM sync_sessions s
        LEFT JOIN server_administrators a ON a.username = s.username
        LEFT JOIN server_ownership o ON o.username = s.username
        WHERE s.kind = 'admin'
        ORDER BY s.created_at DESC, s.session_id DESC
        LIMIT ?`,
      [Math.max(1, Math.min(50, Math.trunc(limit)))],
    );
    return rows.map((row) => ({
      sessionId: String(row['session_id']),
      username: String(row['username']),
      role: row['role'] === 'owner' ? 'owner' : row['role'] === 'admin' ? 'admin' : row['role'] === 'viewer' ? 'viewer' : 'member',
      at: String(row['created_at']),
      ...(row['last_ip'] == null ? {} : { ip: String(row['last_ip']) }),
      active: row['revoked_at'] == null && String(row['expires_at']) > at,
    }));
  }

  /** Every account-scoped read a single detail page needs, without exposing ledger bytes. */
  async accountDetail(accountId: string): Promise<JsonRecord | undefined> {
    await this.ready;
    const at = nowIso();
    const row = await this.driver.get<Record<string, unknown>>(
      `SELECT u.username, u.display_name, i.account_id, u.disabled, u.created_at, u.updated_at, u.last_login_at, u.revision,
              ${ROLE_SQL} AS role,
              r.ledger_id, r.replica_id, COALESCE(r.head_seq, 0) AS commit_count,
              (SELECT COUNT(*) FROM ledger_replica_commits c WHERE c.replica_id = r.replica_id) AS stored_commits,
              (SELECT COALESCE(SUM(c.cipher_bytes), 0) FROM ledger_replica_commits c WHERE c.replica_id = r.replica_id) AS commit_bytes,
              CASE WHEN ${ROLE_SQL} IN ('owner', 'admin') THEN NULL ELSE COALESCE(q.commit_quota_bytes, ?) END AS commit_quota_bytes,
              e.email, e.verified_at, e.pending_email,
              c2.mode AS protection_mode, c2.version AS protection_version
       FROM sync_account_identities i
       JOIN sync_users u ON u.username = i.username
       LEFT JOIN server_administrators a ON a.username = u.username
       LEFT JOIN server_ownership o ON o.username = u.username
       LEFT JOIN sync_replicas r ON r.username = u.username
       LEFT JOIN sync_user_quotas q ON q.username = u.username
       LEFT JOIN account_email_settings e ON e.username = u.username
       LEFT JOIN sync_key_custody c2 ON c2.username = u.username
       WHERE i.account_id = ?`,
      [this.defaultCommitQuotaBytes, accountId],
    );
    if (!row) return undefined;
    const username = String(row['username']);
    const sessions = await this.driver.all<Record<string, unknown>>(
      `SELECT s.*, i.account_id,
              ${ROLE_SQL} AS role
       FROM sync_sessions s
       JOIN sync_account_identities i ON i.username = s.username
       LEFT JOIN server_administrators a ON a.username = s.username
       LEFT JOIN server_ownership o ON o.username = s.username
       WHERE s.username = ? ORDER BY s.last_seen_at DESC, s.session_id DESC LIMIT 100`,
      [username],
    );
    const events = await this.listSyncEvents({ limit: 20, accountId });
    const audit = await this.driver.all<Record<string, unknown>>(
      "SELECT id, at, actor_account_id, target_account_id, action, before_json, after_json, reason, request_id FROM server_admin_audit WHERE target_account_id = ? OR actor_account_id = ? ORDER BY id DESC LIMIT 20",
      [accountId, accountId],
    );
    const jobs = await this.driver.all<Record<string, unknown>>(
      'SELECT * FROM admin_jobs WHERE target_account_id = ? ORDER BY created_at DESC LIMIT 20',
      [accountId],
    );
    const activeSessions = sessions.filter((session) => session['revoked_at'] == null && String(session['expires_at']) > at).length;
    return {
      account: {
        username,
        accountId,
        displayName: row['display_name'] == null ? null : String(row['display_name']),
        email: row['email'] == null ? null : String(row['email']),
        emailVerifiedAt: row['verified_at'] == null ? null : String(row['verified_at']),
        pendingEmail: row['pending_email'] == null ? null : String(row['pending_email']),
        role: row['role'] === 'owner' ? 'owner' : row['role'] === 'admin' ? 'admin' : row['role'] === 'viewer' ? 'viewer' : 'member',
        disabled: bool(row['disabled']),
        createdAt: String(row['created_at']),
        updatedAt: String(row['updated_at']),
        lastLoginAt: row['last_login_at'] ?? null,
        version: Number(row['revision'] ?? 1),
        protection: row['protection_mode'] == null
          ? null
          : { mode: String(row['protection_mode']), version: Number(row['protection_version'] ?? 0) },
      },
      capacity: {
        commitBytes: Number(row['commit_bytes'] ?? 0),
        commitQuotaBytes: row['commit_quota_bytes'] == null ? null : Number(row['commit_quota_bytes']),
        commitCount: Number(row['stored_commits'] ?? 0),
        headSeq: Number(row['commit_count'] ?? 0),
        ledgerId: row['ledger_id'] ?? null,
        replicaId: row['replica_id'] ?? null,
      },
      sessions: sessions.map((session) => ({
        id: String(session['session_id']),
        username,
        accountId,
        role: session['role'] === 'owner' ? 'owner' : session['role'] === 'admin' ? 'admin' : 'member',
        deviceId: String(session['device_id']),
        deviceName: String(session['device_name']),
        kind: String(session['kind'] ?? 'ledger'),
        createdAt: String(session['created_at']),
        lastSeenAt: String(session['last_seen_at']),
        expiresAt: String(session['expires_at']),
        lastIp: session['last_ip'] ?? null,
        revokedAt: session['revoked_at'] ?? null,
        active: session['revoked_at'] == null && String(session['expires_at']) > at,
      })),
      activeSessionCount: activeSessions,
      sync: { recent: events.events, transfer: await this.accountTransfer(username) },
      audit: audit.map((entry) => ({
        id: Number(entry['id']),
        at: String(entry['at']),
        actorAccountId: String(entry['actor_account_id']),
        targetAccountId: entry['target_account_id'] ?? null,
        action: String(entry['action']),
        reason: entry['reason'] ?? null,
        requestId: entry['request_id'] ?? null,
        before: JSON.parse(String(entry['before_json'])),
        after: JSON.parse(String(entry['after_json'])),
      })),
      jobs: jobs.map((job) => this.mapJob(job)),
    };
  }

  async countActiveSessionsForAccount(accountId: string): Promise<number> {
    await this.ready;
    const row = await this.driver.get<{ value: number }>(
      `SELECT COUNT(*) AS value FROM sync_sessions s
       JOIN sync_account_identities i ON i.username = s.username
       WHERE i.account_id = ? AND s.revoked_at IS NULL AND s.expires_at > ?`,
      [accountId, nowIso()],
    );
    return Number(row?.value ?? 0);
  }

  protected mapJob(row: Record<string, unknown>): AdminJob {
    const status = String(row['status']);
    return {
      jobId: String(row['job_id']),
      type: String(row['type']) as AdminJobType,
      params: jsonObject(row['params_json']),
      status: (['queued', 'running', 'succeeded', 'failed', 'cancelled', 'interrupted'].includes(status) ? status : 'failed') as AdminJobStatus,
      createdAt: String(row['created_at']),
      createdBy: String(row['created_by']),
      ...(row['target_account_id'] == null ? {} : { targetAccountId: String(row['target_account_id']) }),
      ...(row['started_at'] == null ? {} : { startedAt: String(row['started_at']) }),
      ...(row['finished_at'] == null ? {} : { finishedAt: String(row['finished_at']) }),
      ...(row['phase'] == null ? {} : { phase: String(row['phase']) }),
      processed: Number(row['processed'] ?? 0),
      total: Number(row['total'] ?? 0),
      ...(row['result_json'] == null ? {} : { result: jsonObject(row['result_json']) }),
      ...(row['error_code'] == null ? {} : { errorCode: String(row['error_code']) }),
      ...(row['error_message'] == null ? {} : { errorMessage: String(row['error_message']) }),
      cancelRequested: bool(row['cancel_requested']),
      ...(row['retry_of'] == null ? {} : { retryOf: String(row['retry_of']) }),
    };
  }

  async createJob(input: {
    type: AdminJobType;
    params?: JsonRecord;
    createdBy: string;
    targetAccountId?: string;
    retryOf?: string;
  }): Promise<AdminJob> {
    await this.ready;
    const job: AdminJob = {
      jobId: `job-${randomBytes(12).toString('hex')}`,
      type: input.type,
      params: input.params ?? {},
      status: 'queued',
      createdAt: nowIso(),
      createdBy: input.createdBy,
      ...(input.targetAccountId ? { targetAccountId: input.targetAccountId } : {}),
      processed: 0,
      total: 0,
      cancelRequested: false,
      ...(input.retryOf ? { retryOf: input.retryOf } : {}),
    };
    const context = logRequestContext.getStore();
    await this.driver.run(
      `INSERT INTO admin_jobs
       (job_id, type, params_json, status, created_at, created_by, target_account_id, processed, total, cancel_requested, retry_of, instance_id, request_id)
       VALUES (?, ?, ?, 'queued', ?, ?, ?, 0, 0, 0, ?, ?, ?)`,
      [job.jobId, job.type, JSON.stringify(job.params), job.createdAt, job.createdBy, job.targetAccountId ?? null, job.retryOf ?? null, context?.instanceId ?? null, context?.requestId ?? null],
    );
    return job;
  }

  async getJob(jobId: string): Promise<AdminJob | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>('SELECT * FROM admin_jobs WHERE job_id = ?', [jobId]);
    return row ? this.mapJob(row) : undefined;
  }

  async listJobs(options: { limit: number; status?: string; type?: string; cursor?: string; page?: number; accountId?: string; sort?: ResolvedSort }): Promise<{ jobs: AdminJob[]; nextCursor?: string; total: number; page: number; totalPages: number }> {
    const sort = options.sort ?? resolveSort(JOB_SORT_OPTIONS, null, 'created', null);
    await this.ready;
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (options.status) { clauses.push('status = ?'); params.push(options.status); }
    if (options.type) { clauses.push('type = ?'); params.push(options.type); }
    // Targeted account: the field is only ever set for account-scoped task types, so this
    // filter is exactly "tasks that name this account".
    if (options.accountId) { clauses.push('target_account_id = ?'); params.push(options.accountId); }
    const totalRow = await this.driver.get<{ total: number }>(
      `SELECT COUNT(*) AS total FROM admin_jobs${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''}`,
      params,
    );
    const total = Number(totalRow?.total ?? 0);
    // The cursor is compared against the ordering expression, so the two are built together.
    const cursor = readCursor(options.cursor);
    const cursorClause = cursor ? sort.cursor(sort.value(cursor.value), cursor.id) : undefined;
    const pageNumber = !cursorClause && options.page && options.page > 1 ? Math.floor(options.page) : 1;
    const offset = cursorClause ? 0 : (pageNumber - 1) * options.limit;
    const queryClauses = cursorClause ? [...clauses, cursorClause.sql] : clauses;
    let sql = 'SELECT * FROM admin_jobs';
    if (queryClauses.length) sql += ` WHERE ${queryClauses.join(' AND ')}`;
    sql += ` ORDER BY ${sort.orderBy} LIMIT ? OFFSET ?`;
    const rows = await this.driver.all<Record<string, unknown>>(sql, [...params, ...(cursorClause ? cursorClause.params : []), options.limit + 1, offset]);
    const jobs = rows.slice(0, options.limit).map((row) => this.mapJob(row));
    // The cursor carries the sort it belongs to, so it cannot be reused under another ordering.
    const lastRow = rows.length > options.limit ? rows[options.limit - 1] : undefined;
    const last = jobs.at(-1);
    return {
      jobs,
      ...(lastRow && last ? { nextCursor: sort.write(cursorValue(lastRow, sort), last.jobId) } : {}),
      total,
      page: pageNumber,
      totalPages: Math.max(1, Math.ceil(total / options.limit)),
    };
  }

  async countJobsByStatus(): Promise<Record<string, number>> {
    await this.ready;
    const rows = await this.driver.all<{ status: string; value: number }>('SELECT status, COUNT(*) AS value FROM admin_jobs GROUP BY status');
    return Object.fromEntries(rows.map((row) => [String(row.status), Number(row.value)]));
  }

  /** Claims at most one heavy job: the first phase runs a single maintenance worker. */
  async claimNextJob(): Promise<AdminJob | undefined> {
    await this.ready;
    return this.driver.transaction(async (driver) => {
      const running = await driver.get<{ job_id: string }>("SELECT job_id FROM admin_jobs WHERE status = 'running' LIMIT 1");
      if (running) return undefined;
      const next = await driver.get<Record<string, unknown>>(
        "SELECT * FROM admin_jobs WHERE status = 'queued' ORDER BY created_at, job_id LIMIT 1",
      );
      if (!next) return undefined;
      const at = nowIso();
      const claimed = await driver.run(
        "UPDATE admin_jobs SET status = 'running', started_at = ?, phase = 'starting', instance_id = ? WHERE job_id = ? AND status = 'queued'",
        [at, this.logWorkspace.instanceId, String(next['job_id'])],
      );
      if (Number(claimed.changes ?? 0) !== 1) return undefined;
      return this.mapJob({ ...next, status: 'running', started_at: at, phase: 'starting' });
    });
  }

  async updateJobProgress(jobId: string, patch: { phase?: string; processed?: number; total?: number }): Promise<void> {
    await this.ready;
    const assignments: string[] = [];
    const params: (string | number)[] = [];
    if (patch.phase !== undefined) { assignments.push('phase = ?'); params.push(patch.phase); }
    if (patch.processed !== undefined) { assignments.push('processed = ?'); params.push(patch.processed); }
    if (patch.total !== undefined) { assignments.push('total = ?'); params.push(patch.total); }
    if (!assignments.length) return;
    params.push(jobId);
    await this.driver.run(`UPDATE admin_jobs SET ${assignments.join(', ')} WHERE job_id = ?`, params);
  }

  async finishJob(jobId: string, outcome: {
    status: Exclude<AdminJobStatus, 'queued' | 'running'>;
    result?: JsonRecord;
    errorCode?: string;
    errorMessage?: string;
  }): Promise<void> {
    await this.ready;
    await this.driver.run(
      'UPDATE admin_jobs SET status = ?, finished_at = ?, result_json = ?, error_code = ?, error_message = ?, cancel_requested = CASE WHEN ? = \'cancelled\' THEN 1 ELSE cancel_requested END WHERE job_id = ?',
      [
        outcome.status, nowIso(),
        outcome.result === undefined ? null : JSON.stringify(outcome.result),
        outcome.errorCode ?? null, outcome.errorMessage ?? null,
        outcome.status, jobId,
      ],
    );
  }

  /**
   * Whether the operator who queued a job may still act. The job runner asks this immediately
   * before the work starts: queued work must not run for someone who has since been demoted,
   * disabled or removed.
   */
  async jobCreatorCanRun(username: string): Promise<boolean> {
    await this.ready;
    const row = await this.driver.get<{ disabled: number; role: string }>(
      `SELECT u.disabled, ${ROLE_SQL} AS role
       FROM sync_users u
       LEFT JOIN server_ownership o ON o.username = u.username
       LEFT JOIN server_administrators a ON a.username = u.username
       WHERE u.username = ?`,
      [username],
    );
    if (!row) return false;
    if (bool(row.disabled)) return false;
    return row.role === 'owner' || row.role === 'admin';
  }

  /**
   * Stops a job that must not run, without pretending it succeeded or failed on its own merits.
   * The reason is recorded on the job and in its event log, so the operator sees why nothing ran.
   */
  async abandonJob(jobId: string, reason: string): Promise<void> {
    await this.ready;
    await this.finishJob(jobId, { status: 'cancelled', errorCode: 'ACTOR_NOT_PERMITTED', errorMessage: reason });
    await this.appendJobEvent(jobId, 'warn', reason);
  }

  async requestJobCancel(jobId: string): Promise<AdminJob | undefined> {
    await this.ready;
    const job = await this.getJob(jobId);
    if (!job) return undefined;
    if (job.status === 'queued') {
      await this.driver.run("UPDATE admin_jobs SET cancel_requested = 1, status = 'cancelled', finished_at = ? WHERE job_id = ? AND status = 'queued'", [nowIso(), jobId]);
    } else if (job.status === 'running') {
      await this.driver.run('UPDATE admin_jobs SET cancel_requested = 1 WHERE job_id = ? AND status = \'running\'', [jobId]);
    }
    return this.getJob(jobId);
  }

  async jobCancelRequested(jobId: string): Promise<boolean> {
    await this.ready;
    const row = await this.driver.get<{ cancel_requested: number }>('SELECT cancel_requested FROM admin_jobs WHERE job_id = ?', [jobId]);
    return bool(row?.cancel_requested);
  }

  async appendJobEvent(jobId: string, level: ServerLogLevel, message: string, detail?: JsonRecord): Promise<void> {
    await this.ready;
    await this.driver.run(
      'INSERT INTO admin_job_events (job_id, at, level, message, detail_json) VALUES (?, ?, ?, ?, ?)',
      [jobId, nowIso(), level, message, detail ? JSON.stringify(detail) : null],
    );
  }

  async listJobEvents(jobId: string, limit = 50): Promise<AdminJobEvent[]> {
    await this.ready;
    const rows = await this.driver.all<Record<string, unknown>>(
      'SELECT * FROM admin_job_events WHERE job_id = ? ORDER BY id DESC LIMIT ?',
      [jobId, Math.max(1, Math.min(200, limit))],
    );
    return rows.reverse().map((row) => ({
      id: Number(row['id']),
      jobId: String(row['job_id']),
      at: String(row['at']),
      level: String(row['level']) as ServerLogLevel,
      message: String(row['message']),
      ...(row['detail_json'] == null ? {} : { detail: jsonObject(row['detail_json']) }),
    }));
  }

  /**
   * A restart loses the executor. Only jobs with a checkpoint resume; the rest are
   * reported as interrupted so a crash is never shown as success.
   */
  async markInterruptedJobs(): Promise<{ interrupted: string[]; resumed: string[] }> {
    await this.ready;
    const at = nowIso();
    const running = await this.driver.all<Record<string, unknown>>("SELECT * FROM admin_jobs WHERE status = 'running'");
    const interrupted: string[] = [];
    const resumed: string[] = [];
    for (const row of running) {
      const job = this.mapJob(row);
      await this.driver.run(
        "UPDATE admin_jobs SET status = 'interrupted', finished_at = ?, error_code = 'EXECUTION_INTERRUPTED', error_message = ? WHERE job_id = ? AND status = 'running'",
        [at, '服务在任务执行期间退出，未完成的部分不会标记为成功', job.jobId],
      );
      interrupted.push(job.jobId);
      // Only blob verification keeps a resumable checkpoint; everything else stays manual.
      if (job.type === 'blobs.verify' && job.result && typeof job.result['lastKey'] === 'string') {
        const resumedJob = await this.createJob({
          type: job.type,
          params: { ...job.params, resumeFrom: String(job.result['lastKey']) },
          createdBy: job.createdBy,
          ...(job.targetAccountId ? { targetAccountId: job.targetAccountId } : {}),
          retryOf: job.jobId,
        });
        resumed.push(resumedJob.jobId);
        await this.appendJobEvent(resumedJob.jobId, 'info', '已从中断任务的检查点继续执行');
      }
    }
    return { interrupted, resumed };
  }

  async upsertAlert(input: {
    key: string;
    rule: string;
    scope: string;
    severity: AdminAlert['severity'];
    active: boolean;
    detail?: JsonRecord;
  }): Promise<AdminAlert> {
    await this.ready;
    const at = nowIso();
    return this.driver.transaction(async (driver) => {
      const row = await driver.get<Record<string, unknown>>('SELECT * FROM admin_alerts WHERE alert_key = ?', [input.key]);
      const current = row
        ? {
          occurrences: Number(row['occurrences'] ?? 0),
          healthyChecks: Number(row['healthy_checks'] ?? 0),
          badStreak: Number(row['bad_streak'] ?? 0),
          state: String(row['state']),
        }
        : undefined;
      let occurrences = current?.occurrences ?? 0;
      let healthyChecks = current?.healthyChecks ?? 0;
      let badStreak = current?.badStreak ?? 0;
      let state: AdminAlert['state'] = (current?.state as AdminAlert['state']) ?? 'pending';
      let resolvedAt: string | null = row?.['resolved_at'] == null ? null : String(row['resolved_at']);
      if (input.active) {
        occurrences += 1;
        healthyChecks = 0;
        // Only consecutive bad samples activate an alert: a healthy sample in between resets the
        // streak, so "bad → healthy → bad" stays pending instead of counting as two in a row.
        badStreak += 1;
        state = badStreak >= 2 ? 'active' : 'pending';
        resolvedAt = null;
      } else if (current && current.state !== 'resolved') {
        badStreak = 0;
        healthyChecks += 1;
        if (healthyChecks >= 2) { state = 'resolved'; resolvedAt = at; }
      }
      await driver.run(
        `INSERT INTO admin_alerts
         (alert_key, rule, scope, severity, state, first_seen_at, last_seen_at, occurrences, healthy_checks, bad_streak, detail_json, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(alert_key) DO UPDATE SET
           severity = excluded.severity, state = excluded.state, last_seen_at = excluded.last_seen_at,
           occurrences = excluded.occurrences, healthy_checks = excluded.healthy_checks,
           bad_streak = excluded.bad_streak,
           detail_json = excluded.detail_json, resolved_at = excluded.resolved_at`,
        [
          input.key, input.rule, input.scope, input.severity, state, row?.['first_seen_at'] == null ? at : String(row['first_seen_at']),
          at, occurrences, healthyChecks, badStreak, input.detail ? JSON.stringify(input.detail) : null, resolvedAt,
        ],
      );
      const saved = await driver.get<Record<string, unknown>>('SELECT * FROM admin_alerts WHERE alert_key = ?', [input.key]);
      return this.mapAlert(saved!);
    });
  }

  protected mapAlert(row: Record<string, unknown>): AdminAlert {
    const state = String(row['state']);
    const severity = String(row['severity']);
    return {
      key: String(row['alert_key']),
      rule: String(row['rule']),
      scope: String(row['scope']),
      severity: severity === 'critical' ? 'critical' : 'warning',
      state: (['pending', 'active', 'resolved'].includes(state) ? state : 'pending') as AdminAlert['state'],
      firstSeenAt: String(row['first_seen_at']),
      lastSeenAt: String(row['last_seen_at']),
      occurrences: Number(row['occurrences'] ?? 0),
      consecutive: Number(row['bad_streak'] ?? 0),
      ...(row['detail_json'] == null ? {} : { detail: jsonObject(row['detail_json']) }),
      ...(row['acknowledged_at'] == null ? {} : { acknowledgedAt: String(row['acknowledged_at']) }),
      ...(row['acknowledged_by'] == null ? {} : { acknowledgedBy: String(row['acknowledged_by']) }),
      ...(row['resolved_at'] == null ? {} : { resolvedAt: String(row['resolved_at']) }),
      ...(row['silenced_until'] == null ? {} : { silencedUntil: String(row['silenced_until']) }),
      ...(row['silenced_by'] == null ? {} : { silencedBy: String(row['silenced_by']) }),
      ...(row['silence_reason'] == null ? {} : { silenceReason: String(row['silence_reason']) }),
      ...(row['notified_at'] == null ? {} : { lastNotifiedAt: String(row['notified_at']) }),
      ...(row['notify_state'] == null ? {} : { notifyState: String(row['notify_state']) as AdminAlert['notifyState'] }),
      ...(row['notify_error'] == null ? {} : { notifyError: String(row['notify_error']) }),
    };
  }

  async listAlerts(options: { state?: string; limit?: number } = {}): Promise<AdminAlert[]> {
    await this.ready;
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (options.state) { clauses.push('state = ?'); params.push(options.state); }
    let sql = 'SELECT * FROM admin_alerts';
    if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
    sql += ' ORDER BY CASE state WHEN \'active\' THEN 0 WHEN \'pending\' THEN 1 ELSE 2 END, last_seen_at DESC LIMIT ?';
    params.push(options.limit ?? 100);
    return (await this.driver.all<Record<string, unknown>>(sql, params)).map((row) => this.mapAlert(row));
  }

  async getAlert(key: string): Promise<AdminAlert | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>('SELECT * FROM admin_alerts WHERE alert_key = ?', [key]);
    return row ? this.mapAlert(row) : undefined;
  }

  /** Records the last external notification attempt next to the alert it belongs to. */
  async recordAlertNotification(key: string, result: { state: 'sent' | 'failed' | 'skipped'; error?: string }): Promise<void> {
    await this.ready;
    await this.driver.run('UPDATE admin_alerts SET notified_at = ?, notify_state = ?, notify_error = ? WHERE alert_key = ?', [nowIso(), result.state, result.error ?? null, key]);
  }

  /**
   * Store-level primitive: the management API writes through `mutateAdmin`, so an
   * acknowledgement made from the console also lands in the durable audit trail.
   */
  async acknowledgeAlert(key: string, actorAccountId: string): Promise<AdminAlert | undefined> {
    await this.ready;
    await this.driver.run(
      "UPDATE admin_alerts SET acknowledged_at = ?, acknowledged_by = ? WHERE alert_key = ? AND acknowledged_at IS NULL",
      [nowIso(), actorAccountId, key],
    );
    const row = await this.driver.get<Record<string, unknown>>('SELECT * FROM admin_alerts WHERE alert_key = ?', [key]);
    return row ? this.mapAlert(row) : undefined;
  }

  /** Failed attempts live outside the rolled-back transaction that produced them. */
  async recordAdminFailure(input: {
    actorAccountId?: string;
    targetAccountId?: string;
    action: string;
    code?: string;
    message?: string;
    reason?: string;
    requestId?: string;
    /** Operator-configurable cap; defaults to the historical hard-coded 2000. */
    retention?: number;
  }): Promise<void> {
    try {
      await this.ready;
      const context = logRequestContext.getStore();
      await this.driver.run(
        `INSERT INTO admin_audit_failures (at, actor_account_id, target_account_id, action, code, message, reason, request_id, actor_role, ip)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          nowIso(), input.actorAccountId ?? null, input.targetAccountId ?? null, input.action,
          input.code ?? null, input.message ?? null, input.reason ?? null,
          context?.requestId ?? input.requestId ?? null, context?.role ?? null, context?.ip ?? null,
        ],
      );
      await this.pruneAdminFailures(input.retention ?? 2_000);
    } catch {
      // Diagnostics must never turn a handled management failure into a server error.
    }
  }

  /**
   * Audit retention.
   *
   * `server_admin_audit` is the table an operator reads to answer "who changed what, when", so it
   * needs a bound of its own: it used to grow without limit while logs, metrics and sync events
   * were all trimmed. The default is deliberately far above the log retention, because trimming
   * the audit trail is a last resort, not routine housekeeping.
   */
  async pruneAdminAudit(retention = 50_000): Promise<{ removed: number }> {
    await this.ready;
    const result = await this.driver.run(
      `DELETE FROM server_admin_audit WHERE id IN (
         SELECT id FROM server_admin_audit ORDER BY id DESC LIMIT -1 OFFSET ?
       )`,
      [retention],
    );
    return { removed: Number(result.changes ?? 0) };
  }

  /**
   * Rejected management attempts. This used to be a hard-coded 2000 that no operator could
   * change; the cap is now a setting, and the write path trims against it.
   */
  async pruneAdminFailures(retention = 2_000): Promise<{ removed: number }> {
    await this.ready;
    const result = await this.driver.run(
      `DELETE FROM admin_audit_failures WHERE id IN (
         SELECT id FROM admin_audit_failures ORDER BY id DESC LIMIT -1 OFFSET ?
       )`,
      [retention],
    );
    return { removed: Number(result.changes ?? 0) };
  }

  async listAdminFailures(limit = 50, options?: { unresolvedOnly?: boolean }): Promise<JsonRecord[]> {
    await this.ready;
    const sql = options?.unresolvedOnly
      ? 'SELECT * FROM admin_audit_failures WHERE resolved_at IS NULL ORDER BY id DESC LIMIT ?'
      : 'SELECT * FROM admin_audit_failures ORDER BY id DESC LIMIT ?';
    return (await this.driver.all<Record<string, unknown>>(sql, [limit]))
      .map((row) => ({
        id: Number(row['id']), at: String(row['at']), actorAccountId: row['actor_account_id'] ?? null,
        targetAccountId: row['target_account_id'] ?? null, action: String(row['action']),
        code: row['code'] ?? null, message: row['message'] ?? null, reason: row['reason'] ?? null,
        requestId: row['request_id'] ?? null,
        resolvedAt: row['resolved_at'] ?? null,
        resolvedBy: row['resolved_by'] ?? null,
      }));
  }

  async resolveAdminFailure(id: number, actorAccountId: string): Promise<{ found: boolean; resolvedAt: string }> {
    await this.ready;
    const existing = await this.driver.get<{ id: number; resolved_at: string | null }>(
      'SELECT id, resolved_at FROM admin_audit_failures WHERE id = ?',
      [id],
    );
    if (!existing) return { found: false, resolvedAt: '' };
    const resolvedAt = existing.resolved_at ?? nowIso();
    if (!existing.resolved_at) {
      await this.driver.run(
        'UPDATE admin_audit_failures SET resolved_at = ?, resolved_by = ? WHERE id = ? AND resolved_at IS NULL',
        [resolvedAt, actorAccountId, id],
      );
    }
    return { found: true, resolvedAt };
  }

  async resolveAllAdminFailures(actorAccountId: string): Promise<{ resolved: number; resolvedAt: string }> {
    await this.ready;
    const resolvedAt = nowIso();
    const result = await this.driver.run(
      'UPDATE admin_audit_failures SET resolved_at = ?, resolved_by = ? WHERE resolved_at IS NULL',
      [resolvedAt, actorAccountId],
    );
    return { resolved: result.changes, resolvedAt };
  }

  /**
   * Claims an idempotency key before the work starts, so two concurrent requests with the
   * same key cannot both perform it. The row keeps the requesting operator and stays
   * `in-progress` until the result is committed: a caller that arrives after a crash in
   * that window is told to verify the outcome instead of silently repeating the work.
   */
  async claimIdempotency(key: string, fingerprint: string, actorAccountId: string, ttlMs = 24 * 60 * 60 * 1000): Promise<
    | { state: 'claimed' }
    | { state: 'replay'; status: number; body: JsonRecord }
    | { state: 'mismatch' }
    | { state: 'actor-mismatch' }
    | { state: 'in-progress' }
  > {
    await this.ready;
    const at = new Date();
    const expiresAt = new Date(at.getTime() + ttlMs).toISOString();
    return this.driver.transaction(async (driver) => {
      const insert = await driver.run(
        `INSERT INTO admin_idempotency (idempotency_key, fingerprint, status, body_json, created_at, expires_at, actor_account_id, state)
         VALUES (?, ?, 0, '{}', ?, ?, ?, 'in-progress')
         ON CONFLICT(idempotency_key) DO NOTHING`,
        [key, fingerprint, at.toISOString(), expiresAt, actorAccountId],
      );
      if (Number(insert.changes ?? 0) === 1) return { state: 'claimed' };
      const existing = await driver.get<Record<string, unknown>>('SELECT * FROM admin_idempotency WHERE idempotency_key = ?', [key]);
      if (!existing) return { state: 'claimed' };
      if (String(existing['expires_at']) <= at.toISOString()) {
        // An expired record never blocks a fresh attempt.
        await driver.run('DELETE FROM admin_idempotency WHERE idempotency_key = ?', [key]);
        await driver.run(
          `INSERT INTO admin_idempotency (idempotency_key, fingerprint, status, body_json, created_at, expires_at, actor_account_id, state)
           VALUES (?, ?, 0, '{}', ?, ?, ?, 'in-progress')`,
          [key, fingerprint, at.toISOString(), expiresAt, actorAccountId],
        );
        return { state: 'claimed' };
      }
      if (String(existing['fingerprint']) !== fingerprint) return { state: 'mismatch' };
      // The record belongs to whoever claimed it: another operator reusing the key gets told
      // instead of being handed someone else's recorded result.
      if (String(existing['actor_account_id'] ?? '') !== '' && String(existing['actor_account_id']) !== actorAccountId) return { state: 'actor-mismatch' };
      if (String(existing['state'] ?? '') !== 'complete') return { state: 'in-progress' };
      return { state: 'replay', status: Number(existing['status']), body: jsonObject(existing['body_json']) };
    });
  }

  async completeIdempotency(key: string, status: number, body: JsonRecord): Promise<void> {
    await this.ready;
    const at = new Date();
    await this.driver.run(
      "UPDATE admin_idempotency SET status = ?, body_json = ?, state = 'complete' WHERE idempotency_key = ?",
      [status, JSON.stringify(body), key],
    );
    await this.driver.run('DELETE FROM admin_idempotency WHERE expires_at <= ?', [at.toISOString()]);
  }

  /** Releases a claim whose work failed before it produced a result, so a retry can proceed. */
  async releaseIdempotency(key: string): Promise<void> {
    await this.ready;
    await this.driver.run("DELETE FROM admin_idempotency WHERE idempotency_key = ? AND state <> 'complete'", [key]);
  }

  /** Persists resumable progress on a running job; a finished job is never overwritten. */
  async checkpointJob(jobId: string, checkpoint: JsonRecord): Promise<void> {
    await this.ready;
    await this.driver.transaction(async (driver) => {
      const row = await driver.get<{ result_json: string | null; status: string }>(
        'SELECT result_json, status FROM admin_jobs WHERE job_id = ?',
        [jobId],
      );
      if (!row || String(row.status) !== 'running') return;
      const merged = { ...jsonObject(row.result_json), ...checkpoint };
      await driver.run('UPDATE admin_jobs SET result_json = ? WHERE job_id = ? AND status = \'running\'', [JSON.stringify(merged), jobId]);
    });
  }

  async upsertBackupRecord(record: ServerBackupRecord): Promise<void> {
    await this.ready;
    await this.driver.run(
      `INSERT INTO server_backup_records
       (record_id, kind, status, created_at, finished_at, output_path, server_id, file_count, total_bytes,
        verified_at, verification_json, drill_json, error_message, note, created_by,
        retention_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(record_id) DO UPDATE SET
         kind = excluded.kind, status = excluded.status, finished_at = excluded.finished_at,
         output_path = excluded.output_path, server_id = excluded.server_id, file_count = excluded.file_count,
         total_bytes = excluded.total_bytes, verified_at = excluded.verified_at,
         verification_json = excluded.verification_json, drill_json = excluded.drill_json,
         retention_json = excluded.retention_json,
         error_message = excluded.error_message, note = excluded.note`,
      [
        record.recordId, record.kind, record.status, record.createdAt, record.finishedAt ?? null,
        record.outputPath ?? null, record.serverId ?? null, record.fileCount ?? null, record.totalBytes ?? null,
        record.verifiedAt ?? null,
        record.verification === undefined ? null : JSON.stringify(record.verification),
        record.drill === undefined ? null : JSON.stringify(record.drill),
        record.errorMessage ?? null, record.note ?? null, record.createdBy ?? null,
        record.retention === undefined ? null : JSON.stringify(record.retention),
      ],
    );
  }

  async getBackupRecord(recordId: string): Promise<ServerBackupRecord | undefined> {
    await this.ready;
    const row = await this.driver.get<Record<string, unknown>>('SELECT * FROM server_backup_records WHERE record_id = ?', [recordId]);
    return row ? this.mapBackupRecord(row) : undefined;
  }

  /**
   * The newest record that succeeded and passed verification, and the newest one verified.
   *
   * These are asked directly rather than derived from a page of recent records. Deriving them
   * was wrong in a way that mattered: with a nightly backup and a broken deployment, the newest
   * page can be entirely failures, so "last successful backup" looked empty and the overdue
   * alert fired on a server that had backed up successfully every night until that week.
   */
  async latestBackupSummary(): Promise<{
    lastAttempt: { recordId: string; status: string; createdAt: string; errorMessage?: string; verificationOk?: boolean } | null;
    lastSuccess: { recordId: string; createdAt: string } | null;
    lastVerified: { recordId: string; verifiedAt: string } | null;
    lastRetention: { recordId: string; createdAt: string; note?: string; retention?: JsonRecord } | null;
  }> {
    await this.ready;
    // "Succeeded" means created *and* not rejected by verification: a record whose verification
    // failed is a failed backup even though its creation succeeded.
    const success = await this.driver.get<{ record_id: string; created_at: string }>(
      `SELECT record_id, created_at FROM server_backup_records
       WHERE status = 'completed' AND kind != 'drill' AND retention_json IS NULL
         AND (verification_json IS NULL OR json_extract(verification_json, '$.ok') IS NOT 0)
       ORDER BY created_at DESC, record_id DESC LIMIT 1`,
    );
    const verified = await this.driver.get<{ record_id: string; verified_at: string }>(
      `SELECT record_id, verified_at FROM server_backup_records
       WHERE verified_at IS NOT NULL AND kind != 'drill' AND retention_json IS NULL
         AND verification_json IS NOT NULL
         AND json_extract(verification_json, '$.ok') IS 1
       ORDER BY verified_at DESC, record_id DESC LIMIT 1`,
    );
    const attempt = await this.driver.get<Record<string, unknown>>(
      `SELECT record_id, status, created_at, error_message, verification_json FROM server_backup_records
       WHERE status != 'planned' AND kind != 'drill' AND retention_json IS NULL
       ORDER BY created_at DESC, record_id DESC LIMIT 1`,
    );
    const verification = attempt?.['verification_json'] == null ? undefined : jsonObject(attempt['verification_json']);
    // The newest retention run, for the same reason: it is asked about by date, not by page.
    // Its note and outcome travel with it: the page reported "已清理 N 份" before the list was
    // paged, and paging must not cost the operator that answer.
    const retention = await this.driver.get<{ record_id: string; created_at: string; note: string | null; retention_json: string | null }>(
      `SELECT record_id, created_at, note, retention_json FROM server_backup_records
       WHERE retention_json IS NOT NULL
       ORDER BY created_at DESC, record_id DESC LIMIT 1`,
    );
    return {
      lastAttempt: attempt ? {
        recordId: String(attempt['record_id']), status: String(attempt['status']), createdAt: String(attempt['created_at']),
        ...(attempt['error_message'] == null ? {} : { errorMessage: String(attempt['error_message']) }),
        ...(typeof verification?.['ok'] === 'boolean' ? { verificationOk: verification['ok'] } : {}),
      } : null,
      lastSuccess: success ? { recordId: String(success.record_id), createdAt: String(success.created_at) } : null,
      lastVerified: verified ? { recordId: String(verified.record_id), verifiedAt: String(verified.verified_at) } : null,
      lastRetention: retention
        ? {
          recordId: String(retention.record_id),
          createdAt: String(retention.created_at),
          ...(retention.note == null ? {} : { note: String(retention.note) }),
          ...(retention.retention_json == null ? {} : { retention: jsonObject(retention.retention_json) }),
        }
        : null,
    };
  }

  /**
   * Backup records, newest first, with a cursor.
   *
   * This used to take a fixed 50 with no way past them, so a deployment that backs up nightly
   * could only ever see the last few weeks — and "when did the last *successful* backup happen"
   * could be answered wrongly when the newest 50 were all failures.
   *
   * The cursor is `created_at|record_id`, matching the sort key, so paging is stable even when
   * several records share a timestamp.
   */
  async listBackupRecords(limit = 50, options: {
    cursor?: string;
    page?: number;
    status?: string;
    kind?: string;
    sort?: ResolvedSort;
  } = {}): Promise<{ backups: ServerBackupRecord[]; nextCursor?: string; total: number; page: number; totalPages: number }> {
    await this.ready;
    const sort = options.sort ?? resolveSort(BACKUP_SORT_OPTIONS, null, 'created', null);
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (options.status) { clauses.push('status = ?'); params.push(options.status); }
    if (options.kind) { clauses.push('kind = ?'); params.push(options.kind); }
    const totalRow = await this.driver.get<{ total: number }>(
      `SELECT COUNT(*) AS total FROM server_backup_records${clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''}`,
      params,
    );
    const total = Number(totalRow?.total ?? 0);
    // The cursor is applied after the filters so paging stays consistent within a filtered view.
    const cursor = readCursor(options.cursor);
    const cursorClause = cursor ? sort.cursor(sort.value(cursor.value), cursor.id) : undefined;
    const pageSize = Math.max(1, Math.min(200, limit));
    const pageNumber = !cursorClause && options.page && options.page > 1 ? Math.floor(options.page) : 1;
    const offset = cursorClause ? 0 : (pageNumber - 1) * pageSize;
    const queryClauses = cursorClause ? [...clauses, cursorClause.sql] : clauses;
    let sql = 'SELECT * FROM server_backup_records';
    if (queryClauses.length) sql += ` WHERE ${queryClauses.join(' AND ')}`;
    sql += ` ORDER BY ${sort.orderBy} LIMIT ? OFFSET ?`;
    const rows = await this.driver.all<Record<string, unknown>>(sql, [...params, ...(cursorClause ? cursorClause.params : []), pageSize + 1, offset]);
    const page = rows.slice(0, pageSize).map((row) => this.mapBackupRecord(row));
    const lastRow = rows.length > pageSize ? rows[pageSize - 1] : undefined;

    return {
      backups: page,
      ...(lastRow ? { nextCursor: sort.write(cursorValue(lastRow, sort), String(lastRow['record_id'])) } : {}),
      total,
      page: pageNumber,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  protected mapBackupRecord(row: Record<string, unknown>): ServerBackupRecord {
    const kind = String(row['kind']);
    const status = String(row['status']);
    return {
      recordId: String(row['record_id']),
      kind: (['manual', 'scheduled', 'drill'].includes(kind) ? kind : 'manual') as ServerBackupRecord['kind'],
      status: (['completed', 'failed', 'planned'].includes(status) ? status : 'failed') as ServerBackupRecord['status'],
      createdAt: String(row['created_at']),
      ...(row['finished_at'] == null ? {} : { finishedAt: String(row['finished_at']) }),
      ...(row['output_path'] == null ? {} : { outputPath: String(row['output_path']) }),
      ...(row['server_id'] == null ? {} : { serverId: String(row['server_id']) }),
      ...(row['file_count'] == null ? {} : { fileCount: Number(row['file_count']) }),
      ...(row['total_bytes'] == null ? {} : { totalBytes: Number(row['total_bytes']) }),
      ...(row['verified_at'] == null ? {} : { verifiedAt: String(row['verified_at']) }),
      ...(row['verification_json'] == null ? {} : { verification: jsonObject(row['verification_json']) }),
      ...(row['drill_json'] == null ? {} : { drill: jsonObject(row['drill_json']) }),
      ...(row['retention_json'] == null ? {} : { retention: jsonObject(row['retention_json']) }),
      ...(row['error_message'] == null ? {} : { errorMessage: String(row['error_message']) }),
      ...(row['note'] == null ? {} : { note: String(row['note']) }),
      ...(row['created_by'] == null ? {} : { createdBy: String(row['created_by']) }),
    };
  }

  async close(): Promise<void> {
    const initialized = await this.ready.then(() => true, () => false);
    if (initialized) {
      await this.obsDriver.exec('PRAGMA wal_checkpoint(TRUNCATE);').catch(() => undefined);
      await this.checkpoint().catch(() => undefined);
    }
    await this.obsDriver.close().catch(() => undefined);
    await this.driver.close();
  }
}
