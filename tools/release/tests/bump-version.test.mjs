import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { bumpReleaseVersion, normalizeTargetVersion } from '../../../scripts/release/bump-version.mjs';
import { checkReleaseConsistency } from '../../../scripts/release/check-consistency.mjs';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'zichan-release-bump-'));
  for (const path of [
    '.node-version',
    'package.json',
    'package-lock.json',
    'apps/desktop/package.json',
    'apps/web/package.json',
    'apps/sync-server/package.json',
    'packages/core/package.json',
    'packages/db/package.json',
    'packages/logger/package.json',
    'apps/desktop/src-tauri/tauri.conf.json',
    'apps/desktop/src-tauri/tauri.installer.conf.json',
    'apps/desktop/src-tauri/tauri.update-test.conf.json',
    'apps/desktop/src-tauri/installer/update-test.pub',
    'apps/desktop/src-tauri/tauri.linux-release.conf.json',
    'apps/desktop/src-tauri/installer/installed-mode.json',
    'apps/desktop/src-tauri/tauri.windows.conf.json',
    'apps/desktop/src-tauri/Cargo.toml',
    'apps/desktop/src-tauri/Cargo.lock',
    'apps/desktop/src-tauri/src/portable.rs',
    'packages/db/src/migrations.ts',
    'packages/db/test/schema-baseline.test.ts',
    'apps/web/test/sqljs-driver.test.ts',
    'apps/web/test/tauri-sql-driver.test.ts',
    'scripts/release/webview2-runtime.lock.json',
    'docs/portable/README-便携版.txt',
    'docs/portable/NOTICE.txt',
    'docs/db.md',
    'docs/release-notes.md',
  ]) {
    await cp(join(repositoryRoot, ...path.split('/')), join(root, ...path.split('/')), { recursive: true });
  }
  const migrations = await readFile(join(root, 'packages', 'db', 'src', 'migrations.ts'), 'utf8');
  const schemaVersion = migrations.match(/CURRENT_SCHEMA_VERSION\s*=\s*(\d+)/)?.[1];
  const schemaName = migrations.match(/CURRENT_SCHEMA_NAME\s*=\s*'([^']+)'/)?.[1];
  await writeFile(join(root, 'docs', 'db.md'), `${schemaName} (version ${schemaVersion})\n`);
  return root;
}

test('normalizes leading v prefix and rejects invalid semver strings', () => {
  assert.equal(normalizeTargetVersion('v1.2.3'), '1.2.3');
  assert.equal(normalizeTargetVersion('1.2.3-rc.1'), '1.2.3-rc.1');
  assert.throws(() => normalizeTargetVersion(''), /请提供目标版本号/);
  assert.throws(() => normalizeTargetVersion('1.2'), /版本号无效/);
});

test('updates all release version files and passes release consistency check', async () => {
  const root = await fixture();
  try {
    const dryRun = await bumpReleaseVersion(root, 'v9.8.7', { dryRun: true });
    assert.equal(dryRun.version, '9.8.7');
    assert.equal(dryRun.dryRun, true);
    assert.ok(dryRun.updatedFiles.length >= 12);
    assert.notEqual(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version, '9.8.7');

    const bumped = await bumpReleaseVersion(root, 'v9.8.7');
    assert.equal(bumped.version, '9.8.7');
    assert.ok(bumped.updatedFiles.includes('package.json'));
    assert.ok(bumped.updatedFiles.includes('package-lock.json'));
    assert.ok(bumped.updatedFiles.includes('apps/desktop/src-tauri/Cargo.toml'));
    assert.ok(bumped.updatedFiles.includes('apps/desktop/src-tauri/Cargo.lock'));
    assert.ok(bumped.updatedFiles.includes('apps/desktop/src-tauri/tauri.conf.json'));
    assert.ok(bumped.updatedFiles.includes('apps/desktop/src-tauri/installer/installed-mode.json'));
    assert.ok(bumped.updatedFiles.includes('docs/release-notes.md'));

    const check = await checkReleaseConsistency(root, { tag: 'v9.8.7' });
    assert.equal(check.version, '9.8.7');

    // Re-running with the same version is idempotent and does not duplicate release-notes headings.
    const repeat = await bumpReleaseVersion(root, '9.8.7');
    assert.deepEqual(repeat.updatedFiles, []);
    const notes = await readFile(join(root, 'docs', 'release-notes.md'), 'utf8');
    assert.equal((notes.match(/^# 9\.8\.7$/gm) ?? []).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
