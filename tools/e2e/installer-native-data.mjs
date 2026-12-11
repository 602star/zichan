import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium, expect } from './node_modules/@playwright/test/index.mjs';

const mode = process.argv[2] ?? 'probe';
const output = resolve(process.env.ZICHAN_INSTALLER_EVIDENCE_DIR ?? 'ci-artifacts/installer-native');
await mkdir(output, { recursive: true });
let browser;
const until = Date.now() + 90_000;
while (!browser && Date.now() < until) {
  try { browser = await chromium.connectOverCDP('http://127.0.0.1:19341', { timeout: 5_000 }); }
  catch { await new Promise((done) => setTimeout(done, 1_000)); }
}
assert.ok(browser, 'Installed native WebView2 did not expose its test CDP endpoint');
try {
  const page = browser.contexts().flatMap((context) => context.pages())
    .find((candidate) => candidate.url().includes('tauri.localhost'));
  assert.ok(page, 'Installed native Tauri page not found');
  page.setDefaultTimeout(30_000);
  const storage = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('desktop_storage_status'));
  assert.equal(storage.mode, 'installed');
  const result = { mode, url: page.url(), storage, body: (await page.locator('body').innerText()).slice(0, 2_000) };
  await page.screenshot({ path: join(output, `${mode}.png`), fullPage: true });
  await writeFile(join(output, `${mode}.json`), JSON.stringify(result, null, 2));
  assert.equal(mode, 'probe', `Unsupported native installer test mode: ${mode}`);
  console.log('PASS installed native WebView2 and real Tauri storage bridge');
} finally {
  await browser.close();
}
