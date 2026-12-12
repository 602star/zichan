import { spawn } from 'node:child_process';
import { access, appendFile, copyFile, cp, link, mkdir, open, readFile, readlink, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { verifiedPreUpdateBackup } from './pre-update-backup.mjs';

const runtime = process.env.ZICHAN_UPDATE_RUNTIME_DIR || '/app/runtime';
const bootstrapSource = process.env.ZICHAN_BOOTSTRAP_RELEASE_DIR || '/app/bootstrap/release';
const releases = join(runtime, 'releases');
const current = join(runtime, 'current');
const pendingFile = join(runtime, 'pending.json');
const statusFile = join(runtime, 'update-result.json');
const historyFile = join(runtime, 'update-history.jsonl');
const versionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const targetPattern = /^releases\/v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const taskPattern = /^[a-f0-9-]{36}$/;
let child;
let stopping = false;

async function exists(path) {
  try { await access(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function compareVersions(left, right) {
  const l = left.split('.').map(BigInt);
  const r = right.split('.').map(BigInt);
  for (let i = 0; i < 3; i++) {
    if (l[i] > r[i]) return 1;
    if (l[i] < r[i]) return -1;
  }
  return 0;
}

async function readBootstrapVersion() {
  try {
    const packageJson = JSON.parse(await readFile(join(bootstrapSource, 'package.json'), 'utf8'));
    if (!versionPattern.test(packageJson.version)) throw new Error('镜像初始版本无效');
    return packageJson.version;
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function atomicJson(path, value) {
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  await rename(temp, path);
}

async function recordResult(update, state, error) {
  const at = new Date().toISOString();
  const result = { taskId: update.taskId, version: update.version, state,
    operation: update.operation || 'update', backupPath: update.backupPath, error, at };
  await atomicJson(statusFile, result);
  await appendFile(historyFile, JSON.stringify({ state, currentVersion: state === 'success' ? update.version : update.from.slice('releases/v'.length),
    fromVersion: update.from.slice('releases/v'.length),
    targetVersion: update.version, taskId: update.taskId, operation: result.operation, actor: update.actor,
    backupPath: update.backupPath, error, updatedAt: at }) + '\n', { mode: 0o600 });
}

async function activate(target) {
  if (!targetPattern.test(target)) throw new Error('安装版本路径无效');
  await stat(join(runtime, target, 'dist', 'server.mjs'));
  const temp = join(runtime, `.current-${randomUUID()}`);
  await symlink(target, temp, 'dir');
  await rename(temp, current);
}

async function syncBootstrapRelease(currentTarget) {
  const bootstrapVersion = await readBootstrapVersion();
  if (!bootstrapVersion) return;
  const currentVersion = currentTarget.slice('releases/v'.length);
  const cmp = compareVersions(bootstrapVersion, currentVersion);
  if (cmp < 0) return;

  if (cmp === 0) {
    const workerSrc = join(bootstrapSource, 'dist', 'materializer-worker.mjs');
    const workerDst = join(runtime, currentTarget, 'dist', 'materializer-worker.mjs');
    if (await exists(workerSrc) && !(await exists(workerDst))) {
      const temp = `${workerDst}.${randomUUID()}.tmp`;
      await copyFile(workerSrc, temp);
      await rename(temp, workerDst);
      console.log(`Update launcher: backfilled dist/materializer-worker.mjs for v${currentVersion} from container image`);
    }
    return;
  }

  // Image carries a newer stable release than runtime/current.
  // Respect any existing pending task or previous failed attempt for this exact transition.
  if (await exists(pendingFile)) return;
  const attemptMarker = join(runtime, `image-upgrade-${currentVersion}-to-${bootstrapVersion}.json`);
  if (await exists(attemptMarker)) {
    console.log(`Update launcher: skipping previously attempted image upgrade v${currentVersion} -> v${bootstrapVersion}`);
    return;
  }
  for (const entry of ['server.mjs', 'maintenance.mjs']) {
    if (!(await stat(join(bootstrapSource, 'dist', entry))).isFile()) {
      throw new Error(`镜像缺少程序文件：${entry}`);
    }
  }
  const taskId = randomUUID();
  const target = `releases/v${bootstrapVersion}`;
  const targetDir = join(runtime, target);
  const staging = join(runtime, `.bootstrap-${taskId}`);
  await cp(bootstrapSource, staging, { recursive: true, errorOnExist: true, force: false });
  if (await exists(targetDir)) await rename(targetDir, `${targetDir}.before-${taskId}`);
  await rename(staging, targetDir);
  const update = {
    taskId,
    from: currentTarget,
    to: target,
    version: bootstrapVersion,
    operation: 'update',
    actor: 'image-rebuild',
    at: new Date().toISOString(),
  };
  const tempPending = join(runtime, `.pending-image-${taskId}.json`);
  const handle = await open(tempPending, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(update));
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await link(tempPending, pendingFile);
  } finally {
    await unlink(tempPending);
  }
  await writeFile(attemptMarker, JSON.stringify(update), { flag: 'wx', mode: 0o600 });
  console.log(`Update launcher: staged image upgrade v${currentVersion} -> v${bootstrapVersion}`);
}

async function initialize() {
  await mkdir(releases, { recursive: true });
  try { await readlink(current); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const bootstrapVersion = await readBootstrapVersion();
    if (!bootstrapVersion) throw new Error('镜像初始版本缺失');
    const target = `releases/v${bootstrapVersion}`;
    const staging = join(runtime, `.bootstrap-${randomUUID()}`);
    await cp(bootstrapSource, staging, { recursive: true, errorOnExist: true, force: false });
    await rm(join(runtime, target), { recursive: true, force: true });
    await rename(staging, join(runtime, target));
    await activate(target);
  }
  const currentTarget = await trustedCurrent();
  await syncBootstrapRelease(currentTarget);
}

async function trustedCurrent() {
  const target = await readlink(current);
  if (!targetPattern.test(target)) throw new Error('当前版本链接无效');
  await stat(join(runtime, target, 'dist', 'server.mjs'));
  return target;
}

async function pending() {
  try {
    const value = JSON.parse(await readFile(pendingFile, 'utf8'));
    if (!taskPattern.test(value.taskId) || !targetPattern.test(value.from) || !targetPattern.test(value.to)
      || !versionPattern.test(value.version)
      || value.to !== `releases/v${value.version}`) throw new Error('待确认更新状态无效');
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

async function ready(version, exited) {
  const rawBase = (process.env.BASE_PATH || '').replace(/\/$/, '');
  const base = rawBase && !rawBase.startsWith('/') ? `/${rawBase}` : rawBase;
  const port = Number(process.env.PORT || 8787);
  for (let attempt = 0; attempt < 60 && !stopping && !exited(); attempt++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}${base}/api/health`,
        { signal: AbortSignal.timeout(1000), cache: 'no-store' });
      if (response.ok && (await response.json()).version === version) {
        const probe = await fetch(`http://127.0.0.1:${port}${base}/api/ready`,
          { signal: AbortSignal.timeout(1000), cache: 'no-store' });
        if (probe.ok) return true;
      }
    } catch { /* The new process may still be booting. */ }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

async function run() {
  await initialize();
  while (!stopping) {
    const target = await trustedCurrent();
    const update = await pending();
    if (update && target === update.from) {
      await activate(update.to);
      continue;
    }
    if (update && target !== update.to) throw new Error('待确认版本与当前链接不一致');
    if (update) {
      try {
        if (process.env.ZICHAN_UPDATE_REQUIRE_BACKUP === '1') {
          update.backupPath = await verifiedPreUpdateBackup({ runtime, update,
            backupRoot: process.env.ADMIN_BACKUP_DIRECTORY, dataDir: process.env.DATA_DIR || '/state/server' });
        }
      } catch (error) {
        await activate(update.from);
        await recordResult(update, 'failed', `切换前备份失败：${error instanceof Error ? error.message : String(error)}`);
        await rm(pendingFile);
        continue;
      }
    }
    if (stopping) break;
    const supervisorMaxOldSpaceMb = Number(process.env.ZICHAN_SUPERVISOR_MAX_OLD_SPACE_MB || 128);
    const supervisorArgs = Number.isSafeInteger(supervisorMaxOldSpaceMb) && supervisorMaxOldSpaceMb >= 32
      ? [`--max-old-space-size=${supervisorMaxOldSpaceMb}`, join(runtime, target, 'dist', 'server.mjs')]
      : [join(runtime, target, 'dist', 'server.mjs')];
    child = spawn(process.execPath, supervisorArgs, {
      env: { ...process.env, WEB_DIST: join(runtime, target, 'web-dist'),
        ZICHAN_UPDATE_RUNTIME_DIR: runtime, ZICHAN_UPDATE_LAUNCHER: '1' },
      stdio: 'inherit',
    });
    let exited = false;
    const completion = new Promise((resolve) => {
      child.once('exit', (code, signal) => { exited = true; resolve({ code, signal }); });
      child.once('error', (error) => { exited = true; resolve({ error }); });
    });
    if (update) {
      const healthy = await ready(update.version, () => exited);
      if (healthy) {
        await recordResult(update, 'success');
        await rm(pendingFile);
      } else if (!stopping) {
        if (!exited) { child.kill('SIGTERM'); await completion; }
        await activate(update.from);
        await recordResult(update, 'failed', '目标版本未在 60 秒内通过健康检查，已切回先前版本');
        await rm(pendingFile);
        continue;
      }
    }
    const result = await completion;
    if (stopping) break;
    if (await pending()) continue;
    throw new Error(`服务进程退出：${JSON.stringify(result)}`);
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => { stopping = true; child?.kill(signal); });
}
run().catch((error) => {
  console.error('Update launcher:', error);
  child?.kill('SIGTERM');
  process.exitCode = 1;
});
