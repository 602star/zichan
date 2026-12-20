import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NodeSqliteDriver } from '@zichan/db/node';
import { SyncServerStore } from '../src/store.js';
import { createServerBackup, verifyServerBackup } from '../src/backup.js';

describe('dedicated observability SQLite database', () => {
  it('isolates log and telemetry tables in observability.sqlite with tailored PRAGMAs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zichan-obs-split-'));
    const store = new SyncServerStore(join(dir, 'server.sqlite'), 'invite', 'srv-obs-split');
    try {
      await store.ready;
      expect(store.observabilityDatabaseFile).toBe(join(dir, 'observability.sqlite'));
      expect(existsSync(store.observabilityDatabaseFile)).toBe(true);

      const mainStats = await store.databaseStats();
      const obsStats = await store.observabilityDatabaseStats();
      expect(mainStats.synchronous).toBe('full');
      expect(obsStats.synchronous).toBe('normal');
      expect(obsStats.autoVacuum).toBe('incremental');

      await store.appendLog({
        id: 'log-split-1',
        at: new Date().toISOString(),
        level: 'info',
        action: 'split_probe',
        message: 'stored in observability db',
      });
      await store.recordPageView('visitor-hash-1', '/app', 'CN');

      const mainDriver = new NodeSqliteDriver(join(dir, 'server.sqlite'));
      const obsDriver = new NodeSqliteDriver(store.observabilityDatabaseFile);
      try {
        const mainTables = (await mainDriver.all<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table'",
        )).map((row) => row.name);
        const obsTables = (await obsDriver.all<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table'",
        )).map((row) => row.name);

        expect(mainTables).toContain('sync_users');
        expect(mainTables).toContain('server_admin_audit');
        expect(mainTables).toContain('admin_jobs');
        expect(mainTables).toContain('admin_alerts');
        expect(mainTables).not.toContain('server_logs');
        expect(mainTables).not.toContain('obs_http_buckets');
        expect(mainTables).not.toContain('traffic_page_views');
        expect(mainTables).not.toContain('sync_events');

        expect(obsTables).toContain('server_logs');
        expect(obsTables).toContain('obs_http_buckets');
        expect(obsTables).toContain('obs_login_events');
        expect(obsTables).toContain('traffic_page_views');
        expect(obsTables).toContain('sync_events');
        expect(obsTables).not.toContain('sync_users');
        expect(obsTables).not.toContain('server_admin_audit');
      } finally {
        await mainDriver.close();
        await obsDriver.close();
      }

      const usage = await store.databaseTableUsage();
      expect(usage.tables.find((t) => t.name === 'sync_users')?.database).toBe('main');
      expect(usage.tables.find((t) => t.name === 'server_logs')?.database).toBe('observability');
    } finally {
      await store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('quarantines and recreates a corrupted observability.sqlite without blocking startup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zichan-obs-corrupt-'));
    const mainPath = join(dir, 'server.sqlite');
    const first = new SyncServerStore(mainPath, 'invite', 'srv-corrupt');
    try {
      await first.ready;
    } finally {
      await first.close();
    }

    writeFileSync(join(dir, 'observability.sqlite'), 'not a valid sqlite database file', 'utf8');

    const recovered = new SyncServerStore(mainPath, 'invite', 'srv-corrupt');
    try {
      await recovered.ready;
      await recovered.appendLog({
        id: 'log-after-recover',
        at: new Date().toISOString(),
        level: 'info',
        action: 'recover_probe',
        message: 'recovered cleanly',
      });
      const listed = await recovered.listLogs({ limit: 10, action: 'recover_probe' });
      expect(listed.logs).toHaveLength(1);
      const files = readdirSync(dir);
      expect(files.some((name) => name.startsWith('observability.sqlite.corrupt.'))).toBe(true);
    } finally {
      await recovered.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('excludes observability.sqlite from default backups and includes it when requested', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zichan-obs-backup-'));
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir, { recursive: true });
    const store = new SyncServerStore(join(dataDir, 'server.sqlite'), 'invite', 'srv-obs-backup');
    try {
      await store.ready;
      writeFileSync(join(dataDir, 'server-id'), 'srv-obs-backup\n', 'utf8');
      writeFileSync(join(dataDir, 'server.secret'), 'a'.repeat(64) + '\n', 'utf8');
      writeFileSync(join(dataDir, 'opaque.server-setup'), 'setup-secret\n', 'utf8');
    } finally {
      await store.close();
    }

    try {
      const defaultOut = join(dir, 'backup-default');
      const defaultManifest = await createServerBackup(dataDir, defaultOut);
      expect(defaultManifest.files.some((f) => f.path === 'server.sqlite')).toBe(true);
      expect(defaultManifest.files.some((f) => f.path === 'observability.sqlite')).toBe(false);
      expect((await verifyServerBackup(defaultOut)).ok).toBe(true);

      const fullOut = join(dir, 'backup-with-obs');
      const fullManifest = await createServerBackup(dataDir, fullOut, { includeObservability: true });
      expect(fullManifest.files.some((f) => f.path === 'observability.sqlite')).toBe(true);
      expect((await verifyServerBackup(fullOut)).ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
