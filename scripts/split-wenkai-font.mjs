#!/usr/bin/env node
/**
 * Split LXGW WenKai Screen WOFF2 into unicode-range slices using cn-font-split.
 *
 * - wenkai-login.woff2: ASCII + common punctuation + every glyph used on the
 *   login / auth / cold-start screens (~70 KB), precached by the Service Worker.
 * - wenkai-N.woff2: UI & extended glyph slices (~150-220 KB each), loaded on
 *   demand via CSS unicode-range and cached at runtime by the Service Worker.
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execSync } from 'node:child_process';

const ROOT = resolve(import.meta.dirname, '..');
const FONT_DIR = join(ROOT, 'apps', 'web', 'src', 'assets', 'fonts');
const SLICE_DIR = join(FONT_DIR, 'slices');
const SOURCE_FONT = join(FONT_DIR, 'wenkai-screen-1.530-full.woff2');
const CSS_OUT = join(FONT_DIR, 'wenkai.css');

const LOGIN_FILES = [
  join(ROOT, 'apps', 'web', 'index.html'),
  join(ROOT, 'apps', 'web', 'src', 'main.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'WebAccountApp.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'FirstServerConnectionGate.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'PasswordRecovery.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'OfflineAccountGate.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'OfflineShellStatus.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'AccountLedgerGate.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'AccountProtectionGate.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'BrandMark.tsx'),
];

const BASE_PUNCTUATION = '¥€£$·—…“”‘’，。、；：？！（）【】《》「」『』～％＋－×÷＝°—–•·›‹→←↑↓✓✕';

function collectCodepoints(paths) {
  const cps = new Set();
  for (const file of paths) {
    if (!existsSync(file)) continue;
    for (const ch of readFileSync(file, 'utf8')) {
      const cp = ch.codePointAt(0);
      if (cp !== undefined && cp >= 0x20) cps.add(cp);
    }
  }
  return cps;
}

function walkSourceFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkSourceFiles(full, out);
    else if (/\.(ts|tsx|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

function resolveCnFontSplit() {
  try {
    const req = createRequire(import.meta.url);
    return req('cn-font-split');
  } catch {
    const cacheRoot = execSync('npm config get cache', { encoding: 'utf8' }).trim();
    const npxDir = join(cacheRoot, '_npx');
    if (existsSync(npxDir)) {
      for (const dir of readdirSync(npxDir)) {
        const candidate = join(npxDir, dir, 'node_modules', 'cn-font-split');
        if (existsSync(candidate)) {
          const req = createRequire(join(candidate, 'package.json'));
          return req(candidate);
        }
      }
    }
    throw new Error('cn-font-split not found. Run `npx --yes cn-font-split --version` once first.');
  }
}

const { fontSplit } = resolveCnFontSplit();

if (!existsSync(SOURCE_FONT)) {
  console.error(`Source font not found: ${SOURCE_FONT}`);
  process.exit(1);
}

const loginCps = new Set();
for (let cp = 0x20; cp < 0x7f; cp += 1) loginCps.add(cp);
for (const ch of BASE_PUNCTUATION) loginCps.add(ch.codePointAt(0));
for (const cp of collectCodepoints(LOGIN_FILES)) loginCps.add(cp);

const allUiCps = collectCodepoints(walkSourceFiles(join(ROOT, 'apps', 'web', 'src')));
const extraUiCps = [...allUiCps].filter((cp) => !loginCps.has(cp)).sort((a, b) => a - b);

const uiChunks = [];
for (let i = 0; i < extraUiCps.length; i += 500) {
  uiChunks.push(extraUiCps.slice(i, i + 500));
}

if (existsSync(SLICE_DIR)) rmSync(SLICE_DIR, { recursive: true, force: true });
mkdirSync(SLICE_DIR, { recursive: true });

await fontSplit({
  input: new Uint8Array(readFileSync(SOURCE_FONT)),
  outDir: SLICE_DIR,
  subsets: [[...loginCps].sort((a, b) => a - b), ...uiChunks],
  subsetRemainChars: true,
  chunkSize: 350 * 1024,
  renameOutputFont: 'wenkai-[index].[ext]',
  testHtml: false,
  reporter: false,
  css: {
    fontFamily: 'LXGW WenKai Screen',
    fontWeight: '400',
    fontStyle: 'normal',
    fontDisplay: 'swap',
    commentBase: false,
    commentNameTable: false,
    commentUnicodes: false,
    compress: false,
  },
});

const rawCssPath = join(SLICE_DIR, 'result.css');
let css = readFileSync(rawCssPath, 'utf8');

// Rename the login subset slices (index 0 and index 1) to wenkai-login-*.woff2
// so offline-build.ts precaches only the tiny login font slices (~155 KB total).
for (const [idx, targetName] of [[0, 'wenkai-login-1.woff2'], [1, 'wenkai-login-2.woff2']]) {
  const src = join(SLICE_DIR, `wenkai-${idx}.woff2`);
  const dst = join(SLICE_DIR, targetName);
  if (existsSync(src)) {
    renameSync(src, dst);
    css = css.replaceAll(`./wenkai-${idx}.woff2`, `./slices/${targetName}`);
  }
}
css = css.replaceAll('./wenkai-', './slices/wenkai-');

const header = '/* Split from LXGW WenKai Screen v1.530 (SIL OFL 1.1) by scripts/split-wenkai-font.mjs */\n';
writeFileSync(CSS_OUT, header + css.trim() + '\n', 'utf8');

for (const temp of ['result.css', 'index.proto']) {
  const target = join(SLICE_DIR, temp);
  if (existsSync(target)) rmSync(target);
}

const files = readdirSync(SLICE_DIR).filter((name) => name.endsWith('.woff2'));
const totalBytes = files.reduce((sum, name) => sum + statSync(join(SLICE_DIR, name)).size, 0);
const loginFiles = files.filter((name) => name.startsWith('wenkai-login-'));
const loginBytes = loginFiles.reduce((sum, name) => sum + statSync(join(SLICE_DIR, name)).size, 0);
console.log(`Generated ${files.length} slices (${(totalBytes / 1024 / 1024).toFixed(2)} MB total)`);
console.log(`Login slices: ${loginFiles.join(', ')} (${(loginBytes / 1024).toFixed(1)} KB, ${loginCps.size} codepoints)`);
