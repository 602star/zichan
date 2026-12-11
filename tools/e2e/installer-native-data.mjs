import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { chromium, expect } from './node_modules/@playwright/test/index.mjs';
import { openLedgerSection } from './ledger-navigation.mjs';

// Attach to the installed, unmodified release executable and its real native
// SQLCipher, Stronghold and attachment storage. No browser database substitutes.
const mode = process.argv[2] ?? 'probe';
const output = resolve(process.env.ZICHAN_INSTALLER_EVIDENCE_DIR ?? 'ci-artifacts/installer-native');
const password = 'Installer-fixture-2026';
const baselineFile = join(output, 'baseline.json');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
await mkdir(output, { recursive: true });
let browser;
let page;
const errors = [];
async function sql(query) {
  return page.evaluate(async (query) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const db = await invoke('native_sql_database_url');
    return invoke('native_sql_select', { db, query, values: [] });
  }, query);
}
async function unlock() {
  if (mode === 'seed') {
    await page.getByRole('button', { name: /纯本地使用/ }).click();
    await page.getByLabel('账本密码', { exact: true }).fill(password);
    await page.getByLabel('再输入一次').fill(password);
    await page.getByRole('button', { name: '创建并打开', exact: true }).click();
    await page.getByRole('button', { name: '开始记账', exact: true }).click();
  } else {
    await page.getByLabel('账本密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '解锁', exact: true }).click();
  }
  await expect(page.locator('.zc-app-shell')).toBeVisible({ timeout: 60_000 });
  const quick = page.getByRole('dialog', { name: '记一笔支出', exact: true });
  if (await quick.isVisible()) await quick.getByRole('button', { name: '取消', exact: true }).click();
}
async function expense(amount, description) {
  await openLedgerSection(page, 'transactions');
  await page.getByRole('button', { name: /^\+ 记(账|支出)$/ }).click();
  const form = page.getByRole('dialog', { name: '新增 · 日常收支', exact: true });
  await form.getByRole('textbox', { name: /^金额/ }).fill(amount);
  await form.getByLabel('描述', { exact: true }).fill(description);
  await form.getByRole('button', { name: '保存', exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText(description, { exact: true }).first()).toBeVisible();
}
function pdf() {
  const content = 'BT /F1 24 Tf 40 150 Td (Installer receipt 26.80) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 300] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let body = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(body)); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const offset = Buffer.byteLength(body);
  body += `xref\n0 6\n0000000000 65535 f \n${offsets.map((value) => `${String(value).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  return Buffer.from(body);
}
async function settings(creating) {
  await openLedgerSection(page, 'settings', 'ledger');
  const more = page.getByRole('button', { name: /更多结算选项/ });
  if (await more.isVisible() && await more.getAttribute('aria-expanded') === 'false') await more.click();
  for (const [label, value] of [['默认卖出匹配方式', 'lifo'], ['退款统计归属', 'refund_date'], ['账本日维护方式', 'manual']]) {
    const input = page.getByLabel(label, { exact: true });
    if (creating) await input.selectOption(value);
    await expect(input).toHaveValue(value);
  }
  const calendar = page.getByRole('region', { name: '日历显示与导入导出', exact: true });
  for (const [label, value] of [['每周开始', '0'], ['默认视图', 'week']]) {
    const input = calendar.getByRole('combobox', { name: label, exact: true });
    if (creating) await input.selectOption(value);
    await expect(input).toHaveValue(value);
  }
  const lunar = calendar.getByLabel('农历', { exact: true });
  if (creating) await lunar.check();
  await expect(lunar).toBeChecked();
  await openLedgerSection(page, 'settings', 'appearance');
  for (const label of ['青檀纸 · 松烟', '深色']) {
    const radio = page.getByRole('radio', { name: label, exact: true });
    if (creating) await radio.click();
    await expect(radio).toHaveAttribute('aria-checked', 'true');
  }
}
async function snapshot() {
  return {
    transactions: await sql('SELECT id, date, type, amount, asset_id, account_id, description FROM transactions WHERE is_deleted=0 ORDER BY id'),
    fixedAssets: await sql('SELECT * FROM fixed_assets WHERE is_deleted=0 ORDER BY id'),
    fixedEvents: await sql('SELECT * FROM fixed_asset_events WHERE is_deleted=0 ORDER BY id'),
    attachments: await sql('SELECT * FROM attachments WHERE is_deleted=0 ORDER BY id'),
    settings: await sql('SELECT id, default_lot_method, refund_attribution_mode, as_of_mode, base_currency_asset_id, expense_default_account_id, income_default_account_id, timezone, calendar_preferences_json, transaction_form_optional_fields, transaction_default_asset_id, investment_cost_asset_id, fixed_asset_default_currency_asset_id, game_default_settlement_asset_id FROM settings WHERE is_deleted=0 ORDER BY id'),
    appearance: await page.evaluate(() => localStorage.getItem('zichan.appearance.v1')),
  };
}
async function verifyAttachments(expected) {
  await openLedgerSection(page, 'manage', 'attachments');
  for (const file of expected) {
    await page.getByRole('button', { name: `预览 ${file.name}`, exact: true }).last().click();
    const viewer = page.getByRole('dialog', { name: `附件预览 · ${file.name}`, exact: true });
    const link = viewer.getByRole('link', { name: '保存', exact: true });
    await expect(link).toBeVisible();
    // Read the very Blob passed to the real preview / download link. Tauri's
    // production CSP permits blob images but intentionally disallows blob fetch.
    const bytes = await link.evaluate(async (element) => {
      const blob = window.__installerObservedBlobs.get(element.href);
      if (!blob) throw new Error('Native attachment preview Blob was not observed');
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    });
    assert.equal(sha(Buffer.from(bytes)), file.sha256, `Decrypted attachment mismatch: ${file.name}`);
    if (file.name.endsWith('.png')) {
      const img = viewer.getByRole('img', { name: file.name, exact: true });
      await expect(img).toBeVisible();
      assert.equal(await img.evaluate((element) => element.naturalWidth), 640);
    } else {
      await expect(viewer.getByRole('img', { name: 'PDF 第 1 页', exact: true })).toBeVisible();
      assert.ok(await viewer.locator('canvas').evaluate((element) => element.width > 0 && element.height > 0));
    }
    await page.screenshot({ path: join(output, `${mode}-${file.name}.png`) });
    await viewer.getByRole('button', { name: '关闭附件预览', exact: true }).click();
  }
}
try {
  const until = Date.now() + 90_000;
  while (!browser && Date.now() < until) {
    try { browser = await chromium.connectOverCDP('http://127.0.0.1:19341', { timeout: 5_000 }); }
    catch { await new Promise((done) => setTimeout(done, 1_000)); }
  }
  assert.ok(browser, 'Installed native WebView2 did not expose its test CDP endpoint');
  const pageDeadline = Date.now() + 30_000;
  while (!page && Date.now() < pageDeadline) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => /tauri[.:]/.test(candidate.url()));
    if (!page) await new Promise((done) => setTimeout(done, 200));
  }
  assert.ok(page, `Installed native Tauri page not found: ${browser.contexts().flatMap((context) => context.pages()).map((candidate) => candidate.url()).join(', ')}`);
  page.setDefaultTimeout(30_000);
  page.on('pageerror', (error) => errors.push(error.message));
  const storage = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('desktop_storage_status'));
  assert.equal(storage.mode, 'installed');
  const application = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('client_update_status'));
  if (process.env.ZICHAN_INSTALLER_EXPECTED_VERSION) assert.equal(application.currentVersion, process.env.ZICHAN_INSTALLER_EXPECTED_VERSION, 'Wrong native executable version is running');
  await page.evaluate(() => {
    window.__installerObservedBlobs = new Map();
    const original = URL.createObjectURL;
    URL.createObjectURL = function (blob) {
      const url = original.call(this, blob);
      window.__installerObservedBlobs.set(url, blob);
      return url;
    };
  });
  if (mode === 'probe') {
    await writeFile(join(output, 'probe.json'), JSON.stringify({ storage, url: page.url(), body: await page.locator('body').innerText() }, null, 2));
  } else {
    await unlock();
    const cipher = await sql('PRAGMA cipher_version');
    assert.ok(cipher.length && Object.values(cipher[0]).some((value) => typeof value === 'string' && value.length), 'Native SQLCipher is unavailable');
    const integrity = await sql('PRAGMA integrity_check');
    assert.deepEqual(integrity.map((row) => Object.values(row)[0]), ['ok']);
    if (mode === 'seed') {
      await expense('12.34', '安装器升级旧账目 A');
      await expense('56.78', '安装器升级旧账目 B');
      await openLedgerSection(page, 'fixed');
      await page.getByRole('button', { name: '+ 新增物品', exact: true }).click();
      const form = page.getByRole('dialog', { name: '新增 · 物品资产', exact: true });
      await form.getByLabel(/^名称/).fill('旧版物品与附件');
      await form.getByLabel(/^购买金额/).fill('26.80');
      await form.locator('summary').filter({ hasText: '更多信息' }).click();
      const image = Buffer.from(await page.evaluate(() => {
        const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360;
        const ctx = canvas.getContext('2d'); ctx.fillStyle = '#f3eee3'; ctx.fillRect(0, 0, 640, 360);
        ctx.fillStyle = '#b63226'; ctx.font = '32px sans-serif'; ctx.fillText('Old receipt / 26.80', 40, 120);
        return canvas.toDataURL('image/png').split(',')[1];
      }), 'base64');
      const files = [{ name: '旧账本图片.png', mimeType: 'image/png', buffer: image }, { name: '旧账本发票.pdf', mimeType: 'application/pdf', buffer: pdf() }];
      await form.getByLabel('发票 / 购买凭证', { exact: true }).setInputFiles(files);
      await form.getByRole('button', { name: '保存', exact: true }).click();
      await expect(form).toBeHidden();
      await settings(true);
      const data = await snapshot();
      assert.equal(data.transactions.filter((row) => row.description?.startsWith('安装器升级旧账目')).length, 2);
      assert.equal(data.attachments.length, 2);
      assert.ok(data.fixedEvents.some((row) => ['26.8', '26.80'].includes(row.amount_base)), 'Old item purchase amount missing');
      const expected = files.map((file) => ({ name: file.name, sha256: sha(file.buffer) }));
      await verifyAttachments(expected);
      await writeFile(baselineFile, JSON.stringify({ storage, application, data, files: expected }, null, 2));
    } else {
      assert.ok(['verify-upgrade', 'verify-restart', 'verify-reinstall'].includes(mode));
      const previous = JSON.parse(await readFile(baselineFile, 'utf8'));
      assert.deepEqual(storage, previous.storage, 'Installed storage location or profile changed');
      await settings(false);
      const current = await snapshot();
      const oldIds = new Set(previous.data.transactions.map((row) => row.id));
      assert.deepEqual(current.transactions.filter((row) => oldIds.has(row.id)), previous.data.transactions, 'Old ledger transactions changed');
      for (const key of ['fixedAssets', 'fixedEvents', 'attachments', 'settings', 'appearance']) assert.deepEqual(current[key], previous.data[key], `Lost ${key}`);
      await openLedgerSection(page, 'transactions');
      for (const label of ['安装器升级旧账目 A', '安装器升级旧账目 B']) await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
      await verifyAttachments(previous.files);
      if (mode === 'verify-upgrade') await expense('9.87', '升级后新增账目');
      else assert.equal(current.transactions.find((row) => row.description === '升级后新增账目')?.amount, '9.87');
      await writeFile(join(output, `${mode}.json`), JSON.stringify({ storage, application, data: current, errors }, null, 2));
    }
  }
  assert.deepEqual(errors, []);
  await page.screenshot({ path: join(output, `${mode}.png`), fullPage: true });
  console.log(`PASS installed native data acceptance: ${mode}`);
} catch (error) {
  await writeFile(join(output, `${mode}-failure.txt`), `${error.stack}\n${page ? await page.locator('body').innerText().catch(() => '') : ''}\n${JSON.stringify(errors)}`);
  if (page) await page.screenshot({ path: join(output, `${mode}-failure.png`), fullPage: true }).catch(() => {});
  throw error;
} finally {
  if (browser) await browser.close();
}
