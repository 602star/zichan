#!/usr/bin/env node
/**
 * Split LXGW WenKai Screen WOFF2 into 4 progressive loading tiers:
 *   1. login  - Login / auth / cold-start screens + ASCII & punctuation (precached by SW)
 *   2. home   - Dashboard, navigation & common home widgets (preloaded on entering app)
 *   3. common - Remaining web UI glyphs + GB2312 Level-1 common Hanzi (~3755 chars, large bundle)
 *   4. rare   - All remaining extended/rare glyphs from the full font (large bundles, loaded last)
 *
 * Also emits:
 *   - apps/web/src/assets/fonts/wenkai.css (unicode-range @font-face declarations)
 *   - apps/web/src/assets/fonts/wenkai-manifest.ts (tiered asset URLs for progressive warmup)
 */
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execSync } from 'node:child_process';

const ROOT = resolve(import.meta.dirname, '..');
const FONT_DIR = join(ROOT, 'apps', 'web', 'src', 'assets', 'fonts');
const SLICE_DIR = join(FONT_DIR, 'slices');
const SOURCE_FONT = join(FONT_DIR, 'wenkai-screen-1.530-full.woff2');
const CSS_OUT = join(FONT_DIR, 'wenkai.css');
const MANIFEST_OUT = join(FONT_DIR, 'wenkai-manifest.ts');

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

const HOME_FILES = [
  join(ROOT, 'apps', 'web', 'src', 'App.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'LedgerApp.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'screens', 'Dashboard.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'selectors', 'dashboard.ts'),
  join(ROOT, 'apps', 'web', 'src', 'selectors', 'dashboard-agenda.ts'),
  join(ROOT, 'apps', 'web', 'src', 'selectors', 'task-center.ts'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'DashboardAgenda.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'DashboardRecent.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'HomeCalendar.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'Card.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'DateRangeBar.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'TimeRangeSelect.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'ui', 'LedgerCutoffNotice.tsx'),
  join(ROOT, 'apps', 'web', 'src', 'navigationPreferences.ts'),
  join(ROOT, 'apps', 'web', 'src', 'entity-labels.ts'),
  join(ROOT, 'apps', 'web', 'src', 'transactionMeta.ts'),
  join(ROOT, 'apps', 'web', 'src', 'format.ts'),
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

/** Decode GB2312 Level-1 common Hanzi (rows 16..55, 3755 characters). */
function gb2312Level1Codepoints() {
  const decoder = new TextDecoder('gb18030');
  const cps = new Set();
  const buf = new Uint8Array(2);
  for (let row = 16; row <= 55; row += 1) {
    const maxCol = row === 55 ? 89 : 94;
    for (let col = 1; col <= maxCol; col += 1) {
      buf[0] = 0xa0 + row;
      buf[1] = 0xa0 + col;
      const ch = decoder.decode(buf);
      if (ch.length === 1) {
        const cp = ch.codePointAt(0);
        if (cp !== undefined && cp >= 0x4e00 && cp <= 0x9fff) cps.add(cp);
      }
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

async function runTierSplit(fontSplit, inputBytes, outDir, prefix, subsets, options = {}) {
  mkdirSync(outDir, { recursive: true });
  await fontSplit({
    input: inputBytes,
    outDir,
    subsets,
    subsetRemainChars: options.subsetRemainChars ?? false,
    autoSubset: options.autoSubset ?? false,
    languageAreas: false,
    chunkSize: options.chunkSize ?? 2 * 1024 * 1024,
    renameOutputFont: `${prefix}-[index].[ext]`,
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
  const css = readFileSync(join(outDir, 'result.css'), 'utf8');
  for (const temp of ['result.css', 'index.proto']) {
    const target = join(outDir, temp);
    if (existsSync(target)) rmSync(target);
  }
  return css;
}

/** Extract individual @font-face blocks with their filenames from cn-font-split CSS. */
function parseFontFaceBlocks(css) {
  const blocks = [];
  const regex = /@font-face\s*\{[^}]+\}/g;
  let match;
  while ((match = regex.exec(css)) !== null) {
    const block = match[0];
    const urlMatch = block.match(/url\(["']?\.\/([^"')]+)["']?\)/);
    if (urlMatch) blocks.push({ file: urlMatch[1], block });
  }
  return blocks;
}

const { fontSplit } = resolveCnFontSplit();

if (!existsSync(SOURCE_FONT)) {
  console.error(`Source font not found: ${SOURCE_FONT}`);
  process.exit(1);
}

const inputBytes = new Uint8Array(readFileSync(SOURCE_FONT));

// Tier 1: login screens + ASCII + common punctuation
const loginSet = new Set();
for (let cp = 0x20; cp < 0x7f; cp += 1) loginSet.add(cp);
for (const ch of BASE_PUNCTUATION) loginSet.add(ch.codePointAt(0));
for (const cp of collectCodepoints(LOGIN_FILES)) loginSet.add(cp);

// Tier 2: home / dashboard / navigation (minus login)
const homeSet = new Set();
for (const cp of collectCodepoints(HOME_FILES)) {
  if (!loginSet.has(cp)) homeSet.add(cp);
}

// Tier 3: remaining web UI + GB2312 Level-1 common Hanzi (minus login & home)
const commonSet = new Set();
for (const cp of collectCodepoints(walkSourceFiles(join(ROOT, 'apps', 'web', 'src')))) {
  if (!loginSet.has(cp) && !homeSet.has(cp)) commonSet.add(cp);
}
for (const cp of gb2312Level1Codepoints()) {
  if (!loginSet.has(cp) && !homeSet.has(cp)) commonSet.add(cp);
}

const loginCps = [...loginSet].sort((a, b) => a - b);
const homeCps = [...homeSet].sort((a, b) => a - b);
const commonCps = [...commonSet].sort((a, b) => a - b);

if (existsSync(SLICE_DIR)) rmSync(SLICE_DIR, { recursive: true, force: true });
mkdirSync(SLICE_DIR, { recursive: true });

/** Expand a CSS unicode-range string into a Set of codepoints. */
function expandUnicodeRange(block) {
  const match = block.match(/unicode-range\s*:\s*([^;]+)/i);
  const cps = new Set();
  if (!match) return cps;
  for (const part of match[1].split(',')) {
    const trimmed = part.trim().replace(/^U\+/i, '');
    if (!trimmed) continue;
    if (trimmed.includes('-')) {
      const [startHex, endHex] = trimmed.split('-');
      const start = parseInt(startHex, 16);
      const end = parseInt(endHex, 16);
      for (let cp = start; cp <= end; cp += 1) cps.add(cp);
    } else {
      cps.add(parseInt(trimmed, 16));
    }
  }
  return cps;
}

/** Classify a generated slice strictly by which tier owns its primary codepoints. */
function classifySlice(block, loginSet, homeSet, commonSet) {
  const cps = expandUnicodeRange(block);
  let loginHits = 0;
  let homeHits = 0;
  let commonHits = 0;
  let rareHits = 0;
  for (const cp of cps) {
    // Ignore combining diacritical marks that cn-font-split attaches to every slice.
    if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0xfe20 && cp <= 0xfe2d) || cp === 0) continue;
    if (loginSet.has(cp)) loginHits += 1;
    else if (homeSet.has(cp)) homeHits += 1;
    else if (commonSet.has(cp)) commonHits += 1;
    else rareHits += 1;
  }
  if (loginHits > 0 && loginHits >= homeHits && loginHits >= commonHits && loginHits >= rareHits) return 'login';
  if (homeHits > 0 && homeHits >= commonHits && homeHits >= rareHits) return 'home';
  if (commonHits > 0 && commonHits >= rareHits) return 'common';
  return 'rare';
}

// Run one unified split with languageAreas=false & large chunkSize so every tier
// is guaranteed mutually exclusive with full remaining-glyph coverage.
const tierSubsets = [loginCps, homeCps, commonCps];

const tempDir = join(SLICE_DIR, '_tmp');
const rawCss = await runTierSplit(fontSplit, inputBytes, tempDir, 'raw', tierSubsets, {
  subsetRemainChars: true,
  autoSubset: true,
  chunkSize: 1800 * 1024,
});

const parsed = parseFontFaceBlocks(rawCss);
// cn-font-split outputs CSS blocks in reverse index order; sort by numeric index ascending.
parsed.sort((a, b) => {
  const ai = Number(a.file.match(/raw-(\d+)\.woff2/)?.[1] ?? 0);
  const bi = Number(b.file.match(/raw-(\d+)\.woff2/)?.[1] ?? 0);
  return ai - bi;
});

const tierFiles = { login: [], home: [], common: [], rare: [] };
const tierCounts = { login: 0, home: 0, common: 0, rare: 0 };
const finalBlocks = [];

for (const { file, block } of parsed) {
  const srcPath = join(tempDir, file);
  const tier = classifySlice(block, loginSet, homeSet, commonSet);
  tierCounts[tier] += 1;
  const targetName = `wenkai-${tier}-${tierCounts[tier]}.woff2`;
  const dstPath = join(SLICE_DIR, targetName);
  writeFileSync(dstPath, readFileSync(srcPath));
  tierFiles[tier].push(targetName);
  finalBlocks.push(block.replace(`./${file}`, `./slices/${targetName}`));
}

rmSync(tempDir, { recursive: true, force: true });

// Reverse blocks in CSS so earlier tiers (login, home) appear last and take highest cascade precedence.
const cssHeader = '/* 4-tier progressive split of LXGW WenKai Screen v1.530 (SIL OFL 1.1) by scripts/split-wenkai-font.mjs */\n';
writeFileSync(CSS_OUT, cssHeader + finalBlocks.reverse().join('\n') + '\n', 'utf8');

// Emit TypeScript manifest with Vite ?url imports so font-loader.ts can progressively warm tiers.
const imports = [];
const varNames = { login: [], home: [], common: [], rare: [] };
let counter = 0;
for (const tier of ['login', 'home', 'common', 'rare']) {
  for (const name of tierFiles[tier]) {
    counter += 1;
    const varName = `f${counter}`;
    imports.push(`import ${varName} from './slices/${name}?url';`);
    varNames[tier].push(varName);
  }
}

const manifestSource = `/* Auto-generated by scripts/split-wenkai-font.mjs. Do not edit manually. */
${imports.join('\n')}

export type WenkaiFontTier = 'login' | 'home' | 'common' | 'rare';

export const WENKAI_FONT_TIERS: Record<WenkaiFontTier, readonly string[]> = {
  login: [${varNames.login.join(', ')}],
  home: [${varNames.home.join(', ')}],
  common: [${varNames.common.join(', ')}],
  rare: [${varNames.rare.join(', ')}],
};
`;
writeFileSync(MANIFEST_OUT, manifestSource, 'utf8');

for (const tier of ['login', 'home', 'common', 'rare']) {
  const bytes = tierFiles[tier].reduce((sum, name) => sum + statSync(join(SLICE_DIR, name)).size, 0);
  console.log(`Tier ${tier.padEnd(6)}: ${tierFiles[tier].length} file(s), ${(bytes / 1024).toFixed(1)} KB -> ${tierFiles[tier].join(', ')}`);
}
