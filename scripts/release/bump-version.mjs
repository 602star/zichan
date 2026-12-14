import { access, readFile, readdir, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkReleaseConsistency } from './check-consistency.mjs';

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

async function exists(path) {
  try {
    await access(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function detectEol(content) {
  return content.includes('\r\n') ? '\r\n' : '\n';
}

function serializeJson(data, originalContent) {
  const eol = detectEol(originalContent);
  const trailingNewline = originalContent.endsWith('\n') ? eol : '';
  return JSON.stringify(data, null, 2).replaceAll('\n', eol) + trailingNewline;
}

async function workspacePackageFiles(root, patterns) {
  const files = [];
  for (const pattern of patterns) {
    if (!pattern.endsWith('/*') || pattern.slice(0, -2).includes('*')) {
      throw new Error(`Unsupported workspace pattern: ${pattern}`);
    }
    const directory = resolve(root, pattern.slice(0, -2));
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const packageFile = join(directory, entry.name, 'package.json');
      if (await exists(packageFile)) files.push(packageFile);
    }
  }
  return files.sort();
}

function replaceCargoPackageVersion(content, nextVersion) {
  const eol = detectEol(content);
  const lines = content.split(/\r?\n/);
  let inPackage = false;
  let updated = false;
  const nextLines = lines.map((line) => {
    const section = line.trim().match(/^\[([^\]]+)\]$/);
    if (section) {
      inPackage = section[1].trim() === 'package';
      return line;
    }
    if (inPackage && !updated && /^\s*version\s*=\s*"[^"]*"/.test(line)) {
      updated = true;
      return line.replace(/^(\s*version\s*=\s*")[^"]*(")/, `$1${nextVersion}$2`);
    }
    return line;
  });
  if (!updated) throw new Error('apps/desktop/src-tauri/Cargo.toml is missing [package] version');
  return nextLines.join(eol);
}

function replaceCargoLockProjectVersion(content, nextVersion) {
  const pattern = /(\[\[package\]\]\r?\nname\s*=\s*"zichan"\r?\nversion\s*=\s*")[^"]*(")/;
  if (!pattern.test(content)) {
    throw new Error('apps/desktop/src-tauri/Cargo.lock is missing package entry for zichan');
  }
  return content.replace(pattern, `$1${nextVersion}$2`);
}

function prependReleaseNotesHeader(content, nextVersion) {
  const eol = detectEol(content);
  const firstHeading = content.match(/^#\s+v?([^\s#]+)/m)?.[1]?.trim();
  if (firstHeading === nextVersion) return content;
  const trimmedStart = content.replace(/^(?:\r?\n)+/, '');
  return `# ${nextVersion}${eol}${eol}- 待补充发布说明。${eol}${eol}${trimmedStart}`;
}

export function normalizeTargetVersion(input) {
  if (typeof input !== 'string' || !input.trim()) {
    throw new Error('请提供目标版本号，例如：npm run release:bump -- 1.1.6');
  }
  const normalized = input.trim().replace(/^v/, '');
  if (!SEMVER.test(normalized)) {
    throw new Error(`版本号无效：${input}（需符合 SemVer，例如 1.1.6）`);
  }
  return normalized;
}

export async function bumpReleaseVersion(root, rawVersion, options = {}) {
  const nextVersion = normalizeTargetVersion(rawVersion);
  const dryRun = options.dryRun === true;
  const updateNotes = options.updateNotes !== false;
  const pendingWrites = [];

  const stageWrite = (filePath, previous, next) => {
    if (previous === next) return;
    pendingWrites.push({
      filePath,
      relativePath: relative(root, filePath).replaceAll('\\', '/'),
      next,
    });
  };

  const rootPkgPath = join(root, 'package.json');
  const rootPkgRaw = await readFile(rootPkgPath, 'utf8');
  const rootPkg = JSON.parse(rootPkgRaw);
  const previousVersion = rootPkg.version;
  rootPkg.version = nextVersion;
  stageWrite(rootPkgPath, rootPkgRaw, serializeJson(rootPkg, rootPkgRaw));

  const workspaceFiles = await workspacePackageFiles(root, rootPkg.workspaces ?? []);
  const workspaceRelDirs = [];
  for (const pkgPath of workspaceFiles) {
    const raw = await readFile(pkgPath, 'utf8');
    const pkg = JSON.parse(raw);
    pkg.version = nextVersion;
    stageWrite(pkgPath, raw, serializeJson(pkg, raw));
    workspaceRelDirs.push(dirname(pkgPath).slice(root.length + 1).replaceAll('\\', '/'));
  }

  const lockPath = join(root, 'package-lock.json');
  const lockRaw = await readFile(lockPath, 'utf8');
  const lock = JSON.parse(lockRaw);
  lock.version = nextVersion;
  if (lock.packages?.['']) lock.packages[''].version = nextVersion;
  for (const relDir of workspaceRelDirs) {
    if (lock.packages?.[relDir]) lock.packages[relDir].version = nextVersion;
  }
  stageWrite(lockPath, lockRaw, serializeJson(lock, lockRaw));

  const tauriConfPath = join(root, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json');
  const tauriConfRaw = await readFile(tauriConfPath, 'utf8');
  const tauriConf = JSON.parse(tauriConfRaw);
  tauriConf.version = nextVersion;
  stageWrite(tauriConfPath, tauriConfRaw, serializeJson(tauriConf, tauriConfRaw));

  const installedModePath = join(root, 'apps', 'desktop', 'src-tauri', 'installer', 'installed-mode.json');
  const installedModeRaw = await readFile(installedModePath, 'utf8');
  const installedMode = JSON.parse(installedModeRaw);
  installedMode.appVersion = nextVersion;
  stageWrite(installedModePath, installedModeRaw, serializeJson(installedMode, installedModeRaw));

  const cargoTomlPath = join(root, 'apps', 'desktop', 'src-tauri', 'Cargo.toml');
  const cargoTomlRaw = await readFile(cargoTomlPath, 'utf8');
  stageWrite(cargoTomlPath, cargoTomlRaw, replaceCargoPackageVersion(cargoTomlRaw, nextVersion));

  const cargoLockPath = join(root, 'apps', 'desktop', 'src-tauri', 'Cargo.lock');
  const cargoLockRaw = await readFile(cargoLockPath, 'utf8');
  stageWrite(cargoLockPath, cargoLockRaw, replaceCargoLockProjectVersion(cargoLockRaw, nextVersion));

  if (updateNotes) {
    const notesPath = join(root, 'docs', 'release-notes.md');
    const notesRaw = await readFile(notesPath, 'utf8');
    stageWrite(notesPath, notesRaw, prependReleaseNotesHeader(notesRaw, nextVersion));
  }

  if (!dryRun) {
    for (const item of pendingWrites) {
      await writeFile(item.filePath, item.next, 'utf8');
    }
  }

  return {
    previousVersion,
    version: nextVersion,
    dryRun,
    updatedFiles: pendingWrites.map((item) => item.relativePath),
  };
}

function parseArgs(argv) {
  const options = { dryRun: false, updateNotes: true, skipCheck: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (arg === '--no-notes') {
      options.updateNotes = false;
      continue;
    }
    if (arg === '--skip-check') {
      options.skipCheck = true;
      continue;
    }
    if (arg === '--root') {
      const value = argv[index + 1];
      if (!value) throw new Error('Missing value for --root');
      options.root = value;
      index += 1;
      continue;
    }
    if (arg.startsWith('-')) throw new Error(`Unknown argument: ${arg}`);
    if (options.version) throw new Error(`Unexpected extra argument: ${arg}`);
    options.version = arg;
  }
  return options;
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  const options = parseArgs(process.argv.slice(2));
  const root = options.root ?? resolve(dirname(scriptPath), '..', '..');
  const result = await bumpReleaseVersion(root, options.version, options);
  const mode = result.dryRun ? 'dry-run' : 'updated';
  console.log(`release bump (${mode}): ${result.previousVersion} -> ${result.version} (${result.updatedFiles.length} files)`);
  for (const file of result.updatedFiles) console.log(`  - ${file}`);
  if (!result.dryRun && !options.skipCheck) {
    const check = await checkReleaseConsistency(root);
    console.log(`release consistency ok: version=${check.version} schema=${check.schemaVersion} workspaces=${check.workspaceCount}`);
  }
}
