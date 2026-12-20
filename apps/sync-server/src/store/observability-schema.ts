import { existsSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { NodeSqliteDriver } from '@zichan/db/node';
import { OBS_SCHEMA } from '../observability.js';
import { LOG_WORKSPACE_SCHEMA } from '../log-workspace.js';
import { nowIso } from './types.js';

export const OBSERVABILITY_DATABASE_NAME = 'observability.sqlite';
export const CURRENT_OBS_SCHEMA = 1;
export const CURRENT_OBS_SCHEMA_NAME = 'observability-v1';

export function resolveObservabilityDatabaseFile(mainDatabaseFile: string): string {
  if (mainDatabaseFile === ':memory:' || mainDatabaseFile.startsWith('file:')) {
    return mainDatabaseFile;
  }
  return join(dirname(mainDatabaseFile), OBSERVABILITY_DATABASE_NAME);
}

const OBSERVABILITY_CORE_SCHEMA = `
CREATE TABLE IF NOT EXISTS obs_schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS server_logs (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  level TEXT NOT NULL,
  action TEXT NOT NULL,
  message TEXT NOT NULL,
  ip TEXT,
  username TEXT COLLATE NOCASE,
  status INTEGER,
  detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_server_logs_cursor ON server_logs (at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_server_logs_level ON server_logs (level, at DESC);
CREATE INDEX IF NOT EXISTS idx_server_logs_action ON server_logs (action, at DESC);
CREATE TABLE IF NOT EXISTS sync_events (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  username TEXT COLLATE NOCASE,
  account_id TEXT,
  device_name TEXT,
  operation TEXT NOT NULL,
  outcome TEXT NOT NULL,
  result_code TEXT,
  category TEXT,
  commit_count INTEGER,
  bytes INTEGER,
  duration_ms INTEGER,
  request_id TEXT,
  client_kind TEXT,
  client_version TEXT,
  protocol_version TEXT
);
CREATE INDEX IF NOT EXISTS idx_sync_events_at ON sync_events (at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_events_username ON sync_events (username, at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_events_category ON sync_events (category, at DESC);
CREATE TABLE IF NOT EXISTS server_metric_buckets (
  event_loop_max_ms REAL NOT NULL DEFAULT 0,
  cpu_percent REAL NOT NULL DEFAULT 0,
  external_bytes INTEGER NOT NULL DEFAULT 0,
  heap_used_bytes INTEGER NOT NULL DEFAULT 0,
  rss_bytes INTEGER NOT NULL DEFAULT 0,
  granularity TEXT NOT NULL,
  bucket_at TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  slow_requests INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  sync_push_ok INTEGER NOT NULL DEFAULT 0,
  sync_push_failed INTEGER NOT NULL DEFAULT 0,
  sync_pull_ok INTEGER NOT NULL DEFAULT 0,
  blob_ok INTEGER NOT NULL DEFAULT 0,
  blob_failed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (granularity, bucket_at)
);
CREATE TABLE IF NOT EXISTS system_metric_buckets (
  scope TEXT NOT NULL,
  granularity TEXT NOT NULL,
  bucket_at TEXT NOT NULL,
  sampled_at TEXT NOT NULL,
  cpu_percent REAL,
  memory_used_bytes INTEGER,
  memory_total_bytes INTEGER,
  disk_used_bytes INTEGER,
  disk_total_bytes INTEGER,
  disk_read_bytes_per_second REAL,
  disk_write_bytes_per_second REAL,
  network_rx_bytes_per_second REAL,
  network_tx_bytes_per_second REAL,
  PRIMARY KEY (scope, granularity, bucket_at)
);
CREATE TABLE IF NOT EXISTS traffic_page_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  visitor_hash TEXT NOT NULL,
  country TEXT,
  page TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_traffic_page_views_at ON traffic_page_views (at);
CREATE INDEX IF NOT EXISTS idx_traffic_page_views_country_at ON traffic_page_views (country, at);
CREATE TABLE IF NOT EXISTS startup_timing_buckets (
  day TEXT NOT NULL,
  stage TEXT NOT NULL,
  latency_bucket INTEGER NOT NULL,
  samples INTEGER NOT NULL,
  duration_sum_ms INTEGER NOT NULL,
  PRIMARY KEY (day, stage, latency_bucket)
);
`;

async function applyObservabilitySchema(driver: NodeSqliteDriver): Promise<void> {
  await driver.exec(`
PRAGMA temp_store = MEMORY;
PRAGMA auto_vacuum = INCREMENTAL;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 3000;
PRAGMA wal_autocheckpoint = 1000;
PRAGMA journal_size_limit = 67108864;`);
  await driver.exec(OBSERVABILITY_CORE_SCHEMA);
  await driver.exec(OBS_SCHEMA);
  await driver.exec(LOG_WORKSPACE_SCHEMA);
  const ensureColumn = async (table: string, column: string, definition: string): Promise<void> => {
    const columns = new Set((await driver.all<{ name: string }>(`PRAGMA table_info(${table})`)).map((col) => col.name));
    if (!columns.has(column)) await driver.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };
  await ensureColumn('obs_http_events', 'instance_id', 'TEXT');
  await ensureColumn('obs_http_events', 'user_agent', 'TEXT');
  await ensureColumn('obs_http_events', 'origin', 'TEXT');
  await ensureColumn('obs_http_events', 'ttfb_ms', 'REAL');
  await driver.run(
    'INSERT OR IGNORE INTO obs_schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
    [CURRENT_OBS_SCHEMA, CURRENT_OBS_SCHEMA_NAME, nowIso()],
  );
}

function quarantineCorruptObservabilityFiles(databaseFile: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${databaseFile}${suffix}`;
    if (existsSync(file)) {
      renameSync(file, `${file}.corrupt.${stamp}`);
    }
  }
}

/**
 * Initializes the dedicated observability SQLite database. If an existing on-disk file is
 * corrupted, it is quarantined and recreated so telemetry storage never blocks server startup.
 */
export async function initializeObservabilityDatabase(
  driver: NodeSqliteDriver,
  databaseFile: string,
): Promise<{ driver: NodeSqliteDriver; recovered: boolean }> {
  const isMemory = databaseFile === ':memory:' || databaseFile.startsWith('file:');
  try {
    if (!isMemory && existsSync(databaseFile)) {
      const check = await driver.get<Record<string, unknown>>('PRAGMA quick_check');
      const result = String(Object.values(check ?? {})[0] ?? 'unknown');
      if (result !== 'ok') {
        throw new Error(`observability quick_check failed: ${result}`);
      }
    }
    await applyObservabilitySchema(driver);
    return { driver, recovered: false };
  } catch (error) {
    if (isMemory) throw error;
    await driver.close().catch(() => {});
    quarantineCorruptObservabilityFiles(databaseFile);
    process.stderr.write(
      `[observability] corrupted database quarantined and recreated: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    const fresh = new NodeSqliteDriver(databaseFile);
    await applyObservabilitySchema(fresh);
    return { driver: fresh, recovered: true };
  }
}
