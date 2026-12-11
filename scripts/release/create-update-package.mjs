import { createHash, sign } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { gzipSync } from 'node:zlib';

const unsigned = process.argv[2] === '--unsigned';
const [privateKeyPath, outputDirectory] = unsigned ? [undefined, process.argv[3]] : process.argv.slice(2);
if (!outputDirectory || !unsigned && !privateKeyPath) {
  console.error('用法：node scripts/release/create-update-package.mjs <Ed25519 私钥 PEM> <输出目录> | --unsigned <输出目录>');
  process.exit(2);
}
const root = resolve(import.meta.dirname, '../..');
const version = JSON.parse(await readFile(join(root, 'apps/sync-server/package.json'), 'utf8')).version;
if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version)) throw new Error('更新包仅支持稳定版本号');
const storeSource = await readFile(join(root, 'apps/sync-server/src/store/types.ts'), 'utf8')
  .catch(() => readFile(join(root, 'apps/sync-server/src/store.ts'), 'utf8'));
const schemaVersion = /export const CURRENT_SERVER_SCHEMA = (\d+);/.exec(storeSource)?.[1];
const schemaName = /export const CURRENT_SERVER_SCHEMA_NAME = '([^']+)';/.exec(storeSource)?.[1];
if (!schemaVersion || !schemaName) throw new Error('无法读取服务器 schema 标识');
const files = [];
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) await collect(path);
    else if (entry.isFile()) {
      const name = relative(root, path).split(sep).join('/');
      // Deployed updaters reject additional dist entries. server.mjs includes its
      // own worker entry, while container images retain the dedicated worker file.
      if (name.startsWith('apps/sync-server/dist/') && !/^apps\/sync-server\/dist\/(?:server|maintenance)\.mjs$/.test(name)) continue;
      const bundlePath = name.startsWith('apps/sync-server/dist/')
        ? name.replace('apps/sync-server/', '')
        : name.replace('apps/web/', 'web-');
      const data = await readFile(path);
      // Keep the v1 protocol and reduce transfer size. Large public Web resources
      // are stored as gzip sidecars; the target server serves the original URLs.
      const compressible = bundlePath.startsWith('web-dist/') && !/\.(?:html|json)$/.test(bundlePath) && !bundlePath.endsWith('/sw.js') && data.length >= 1024;
      const packed = compressible ? gzipSync(data, { level: 9 }) : data;
      files.push(packed.length < data.length ? { path: `${bundlePath}.gz`, data: packed.toString('base64') } : { path: bundlePath, data: data.toString('base64') });
    } else throw new Error(`不支持符号链接：${path}`);
  }
}
await collect(join(root, 'apps/sync-server/dist'));
await collect(join(root, 'apps/web/dist'));
files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
for (const required of ['dist/server.mjs', 'dist/maintenance.mjs', 'web-dist/index.html']) {
  if (!files.some((file) => file.path === required)) throw new Error(`更新包缺少 ${required}，请先运行 npm run build:server`);
}
const artifact = `zichan-${version}.json`;
const bytes = Buffer.from(JSON.stringify({ format: 'zichan-release-v1', version,
  schema: { version: Number(schemaVersion), name: schemaName }, files }));
if (bytes.length > 512 * 1024 * 1024) throw new Error('更新包超过 512 MiB');
// This bridge release must still be installable by the 64 MiB legacy updater.
if (version === '0.7.6' && bytes.length > 64 * 1024 * 1024) throw new Error('0.7.6 过渡更新包必须不超过 64 MiB');
await mkdir(resolve(outputDirectory), { recursive: true });
await writeFile(join(resolve(outputDirectory), artifact), bytes, { flag: 'wx', mode: 0o644 });
if (unsigned) {
  console.log(`已创建未签名候选包 ${artifact}`);
  process.exit(0);
}
const feed = {
  format: 'zichan-update-feed-v1', version, artifact,
  sha256: createHash('sha256').update(bytes).digest('hex'),
};
const signature = sign(null,
  Buffer.from(`${feed.format}\n${feed.version}\n${feed.artifact}\n${feed.sha256}\n`),
  await readFile(resolve(privateKeyPath), 'utf8')).toString('base64');
const signedFeed = JSON.stringify({ ...feed, signature }) + '\n';
await writeFile(join(resolve(outputDirectory), `zichan-${version}.feed.json`), signedFeed, { flag: 'wx', mode: 0o644 });
await writeFile(join(resolve(outputDirectory), 'latest.json'), signedFeed);
console.log(`已创建 ${artifact}，SHA256 ${feed.sha256}`);
