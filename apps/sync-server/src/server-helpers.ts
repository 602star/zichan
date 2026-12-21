import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { PLAIN_HTTP_HOST_ALLOWLIST } from '@zichan/core';
import { headerValue, isRecord, MAX_BODY_BYTES } from './http-util.js';
import { ServerStoreError, type JsonRecord, type StoredCommit } from './store.js';

export const ACCESS_TOKEN_TTL_MS = 15 * 60 * 1000;
export const ADMIN_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const LEDGER_SESSION_IDLE_TTL_MS = 100 * 24 * 60 * 60 * 1000;
export const LEDGER_SESSION_ABSOLUTE_TTL_MS = 365 * 24 * 60 * 60 * 1000;
export const OPAQUE_LOGIN_TTL_MS = 60 * 1000;
export const OPAQUE_REGISTRATION_TTL_MS = 5 * 60 * 1000;
export const REQUEST_ID_BYTES = 8;

export function nowIso(): string {
  return new Date().toISOString();
}

/** The Web root must never contain the data directory: backups and keys live there. */
export function assertSeparateDirectories(dataDir: string, webDir: string): void {
  const inside = (parent: string, child: string) => child !== parent && child.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);
  if (inside(dataDir, webDir) || inside(webDir, dataDir)) {
    throw new Error('WEB_DIST 与服务器数据目录不能互相包含：备份与认证密钥文件不能通过 Web 静态服务暴露');
  }
}

declare const __ZICHAN_SERVER_VERSION__: string | undefined;

export function readServerVersion(): string {
  if (typeof __ZICHAN_SERVER_VERSION__ === 'string' && __ZICHAN_SERVER_VERSION__) return __ZICHAN_SERVER_VERSION__;
  try {
    const value = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return typeof value.version === 'string' && value.version ? value.version : 'dev';
  } catch {
    return 'dev';
  }
}

export function normalizeBasePath(raw?: string): string {
  const value = (raw ?? '').trim();
  if (!value || value === '/') return '';
  return (value.startsWith('/') ? value : `/${value}`).replace(/\/+$/, '');
}

export function initialEncryptedCommits(value: unknown, ledgerId: string, allowEmpty = false): Omit<StoredCommit, 'seq' | 'cipherBytes' | 'createdAt'>[] {
  if (!Array.isArray(value) || !allowEmpty && !value.length || value.length > 100) throw new ServerStoreError('INVALID_COMMIT', 400, 'initial encrypted commits required');
  const ids = new Set<string>();
  return value.map((row) => {
    if (!isRecord(row) || typeof row.commitId !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(row.commitId) || row.ledgerId !== ledgerId || typeof row.contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(row.contentHash) || !isRecord(row.encCommit) || row.encCommit.v !== 3 || typeof row.encCommit.keyId !== 'string' || !/^[A-Za-z0-9_-]{16,160}$/.test(row.encCommit.keyId) || typeof row.encCommit.iv !== 'string' || typeof row.encCommit.ct !== 'string' || row.encCommit.iv.length > 256 || row.encCommit.ct.length > MAX_BODY_BYTES || ids.has(row.commitId)) {
      throw new ServerStoreError('INVALID_COMMIT', 400, 'invalid initial encrypted commit');
    }
    ids.add(row.commitId);
    return { commitId: row.commitId, ledgerId, contentHash: row.contentHash, encCommit: row.encCommit };
  });
}

export function stripBasePath(path: string, basePath: string): string | null {
  if (!basePath) return path;
  if (path === basePath) return '/';
  return path.startsWith(`${basePath}/`) ? path.slice(basePath.length) || '/' : null;
}

export function decodePathname(path: string): string {
  try { return decodeURIComponent(path); } catch { return path; }
}

export function signToken(secret: string, payload: JsonRecord): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

export interface TokenClaims {
  displayName?: string;
  claimOwner?: boolean;
  ownerSetupOrigin?: string;
  passwordResetHash?: string;
  username?: string;
  sessionId?: string;
  replicaId?: string | null;
  purpose?: string;
  inviteCode?: string;
  exp?: number;
}

export function verifyToken(secret: string, token: string): TokenClaims | null {
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  if (!safeEqual(signature, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString()) as TokenClaims;
    return claims.exp && Date.now() > claims.exp ? null : claims;
  } catch {
    return null;
  }
}

export function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function opaqueHash(secret: string, value: string): string {
  return createHmac('sha256', secret).update(value).digest('base64');
}






export function applyCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = headerValue(req, 'origin');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  if (!origin) return;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,HEAD,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,X-Zichan-Client');
  res.setHeader('Access-Control-Expose-Headers', 'X-Zichan-Server-Version,X-Request-Id');
  res.setHeader('Access-Control-Max-Age', '600');
}


export const REQUIRED_IDENTITY_FILES = ['server.secret', 'server-id', 'opaque.server-setup'] as const;

export function readPersistedValue(path: string, name: string): string {
  const persisted = readFileSync(path, 'utf8').trim();
  if (!persisted) throw new Error(`同步服务器身份文件 ${name} 为空，拒绝自动重建`);
  return persisted;
}

export function assertServerIdentityComplete(dataDir: string | undefined): void {
  if (!dataDir || !existsSync(dataDir)) return;
  if (!statSync(dataDir).isDirectory()) throw new Error(`同步服务器数据路径不是目录：${dataDir}`);
  const entries = readdirSync(dataDir).filter((name) => name !== 'backup-executor.lock');
  if (!entries.length) return;

  const missing: string[] = REQUIRED_IDENTITY_FILES.filter((name) => !existsSync(join(dataDir, name)));
  const database = join(dataDir, 'server.sqlite');
  if (!existsSync(database)) missing.unshift('server.sqlite');
  if (missing.length) {
    throw new Error(`同步服务器数据目录不完整，缺少 ${missing.join('、')}；为保护现有身份，拒绝自动重建`);
  }
  if (!statSync(database).isFile() || statSync(database).size === 0) {
    throw new Error('同步服务器数据库为空或不是文件；为保护现有身份，拒绝自动重建');
  }
  for (const name of REQUIRED_IDENTITY_FILES) readPersistedValue(join(dataDir, name), name);
}

export function loadPersistedValue(dataDir: string, name: string, provided: string | undefined, create: () => string): string {
  const path = join(dataDir, name);
  const configured = provided?.trim();
  if (existsSync(path)) {
    const persisted = readPersistedValue(path, name);
    if (configured && configured !== persisted) throw new Error(`${name} 与现有服务器数据目录不匹配`);
    return persisted;
  }
  const value = configured || create();
  if (!value.trim()) throw new Error(`${name} 不能是空值`);
  try {
    writeFileSync(path, value, { mode: 0o600, flag: 'wx' });
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const persisted = readPersistedValue(path, name);
    if (configured && configured !== persisted) throw new Error(`${name} 与并发创建的服务器身份不匹配`);
    return persisted;
  }
}

export const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.wasm': 'application/wasm', '.woff': 'font/woff', '.woff2': 'font/woff2', '.mjs': 'text/javascript; charset=utf-8',
};

export function fileIfExists(file: string): string | undefined {
  try {
    const stats = statSync(file);
    if (stats.isFile()) return file;
    if (stats.isDirectory()) {
      const index = join(file, 'index.html');
      return statSync(index).isFile() ? index : undefined;
    }
  } catch { return undefined; }
  return undefined;
}

export function safeResolve(root: string, path: string): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(path); } catch { return null; }
  const target = resolve(root, decoded.replace(/^\/+/, ''));
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
  return target === root || target.startsWith(prefix) ? target : null;
}

/**
 * CSP for the hosted web app.
 *
 * `connect-src` gates every sync request a second time, in the browser, after
 * `assertSecureSyncUrl` has already run. Loopback HTTP is listed explicitly
 * because the LAN path legitimately syncs to a plain-HTTP address over there;
 * `https:` stays open for public deployments.
 *
 * The reviewed plain-HTTP hosts have to be spliced in from the shared list.
 * Without them the app gate admits an address and the browser then refuses the
 * fetch, which surfaces as an unexplained connection failure. A port wildcard is
 * used because the deployment picks its own port and the host is already an
 * explicit plaintext exception.
 */
export const CONNECT_SRC = [
  "'self'",
  'https:',
  'http://localhost:*',
  'http://127.0.0.1:*',
  'http://[::1]:*',
  ...PLAIN_HTTP_HOST_ALLOWLIST.map((host) => `http://${host}:*`),
].join(' ');

export function webAppCsp(allowInsecureHttp: boolean): string {
  return [
    "default-src 'self'",
    // A local HTTP deployment may connect to any RFC1918 address chosen in the
    // browser. CSP cannot express IP ranges; transport-policy still rejects
    // unapproved public HTTP destinations before credentials are sent.
    `connect-src ${CONNECT_SRC}${allowInsecureHttp ? ' http:' : ''}`,
    "img-src 'self' blob: data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function serveWeb(req: IncomingMessage, res: ServerResponse, path: string, webDir?: string,
  allowInsecureHttp = false): boolean {
  if (!webDir || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
  if (path === '/api' || path.startsWith('/api/')) return false;
  const root = resolve(webDir);
  const staticPath = path === '/admin' || path === '/admin/' ? '/'
    : path.startsWith('/admin/') ? path.slice(6) : path;
  const target = safeResolve(root, staticPath);
  if (!target) { res.writeHead(403); res.end('forbidden'); return true; }
  let file = fileIfExists(target);
  if (!file && extname(target) === '' && (path === '/' || path === '/admin' || path.startsWith('/admin/'))) {
    file = fileIfExists(join(root, 'index.html'));
  }
  const gzipFile = !file ? fileIfExists(`${target}.gz`) : null;
  if (!file && !gzipFile) { res.writeHead(404); res.end('not found'); return true; }
  const logicalFile = file ?? target;
  const acceptsGzip = !!gzipFile && (req.headers['accept-encoding'] ?? '').split(',').some((entry) => {
    const [coding, ...parameters] = entry.trim().toLowerCase().split(';');
    return coding === 'gzip' && !parameters.some((parameter) => /^\s*q\s*=\s*0(?:\.0*)?\s*$/.test(parameter));
  });
  let body: Buffer | undefined;
  if (req.method !== 'HEAD') {
    try { body = gzipFile ? acceptsGzip ? readFileSync(gzipFile) : gunzipSync(readFileSync(gzipFile), { maxOutputLength: 64 * 1024 * 1024 }) : readFileSync(file!); }
    catch { res.writeHead(500, { 'Cache-Control': 'no-store' }); res.end('web resource unavailable'); return true; }
  }
  res.writeHead(200, {
    'Content-Type': MIME[extname(logicalFile).toLowerCase()] ?? 'application/octet-stream',
    'Cache-Control': logicalFile.endsWith('index.html') || logicalFile.endsWith('sw.js') || /[\\/]ocr[\\/](?:manifest|resources)\.json$/.test(logicalFile) ? 'no-cache' : 'public, max-age=31536000, immutable',
    ...(gzipFile ? { Vary: 'Accept-Encoding' } : {}),
    ...(acceptsGzip ? { 'Content-Encoding': 'gzip' } : {}),
    'Content-Security-Policy': webAppCsp(allowInsecureHttp),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  if (req.method === 'HEAD') res.end(); else res.end(body);
  return true;
}


