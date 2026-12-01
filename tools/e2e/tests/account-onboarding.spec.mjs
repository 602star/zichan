import { restoreEntryDraft } from './helpers.mjs';
import { test, expect } from './fixtures.mjs';
import { openLedgerSection } from '../ledger-navigation.mjs';

test.beforeEach(async ({ page }) => page.setDefaultTimeout(15_000));
async function editRecord(page, title) {
  const edit = page.locator('.zc-record-expansion').getByRole('button', { name: '编辑流水', exact: true });
  if (!(await edit.isVisible())) await page.locator('.zc-transaction-summary-title').getByText(title, { exact: true }).click();
  await edit.click();
}

async function register(page) {
  await page.goto('/');
  await page.getByRole('button', { name: '注册新账号', exact: true }).click();
  await page.getByLabel('昵称', { exact: true }).fill('端到端测试用户');
  await page.getByLabel('服务器用户名').fill(`onboard-${crypto.randomUUID()}`);
  await page.getByLabel('服务器账号密码', { exact: true }).fill('E2E-onboarding-password');
  await page.getByLabel('确认账号密码', { exact: true }).fill('E2E-onboarding-password');
  await page.getByRole('button', { name: '注册并登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '你希望怎样开始记账？' })).toBeVisible({ timeout: 30000 });
}

test('default accounts first, then a wallet and historical attribution', async ({ page }) => {
  page.setDefaultTimeout(12_000);
  await register(page);
  await page.getByRole('button', { name: '开始记账', exact: true }).click();
  await page.getByRole('button', { name: '记第一笔', exact: true }).click();
  const entry = page.getByRole('dialog');
  await expect(entry).toBeVisible();
  await expect(entry.getByLabel('交易时间', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/account-onboarding-simple-entry.png', fullPage: true });
  await entry.getByLabel(/^金额/).fill('400');
  await entry.getByLabel(/^日期/).fill('2026-09-17');
  await entry.getByLabel('描述', { exact: true }).fill('昨日微信消费');
  await entry.getByRole('button', { name: '保存', exact: true }).last().click();
  await expect(entry).toBeHidden();
  await page.locator('.zc-sidebar [data-destination="accounts"] .zc-sidebar-nav-item').click();
  const list = page.getByRole('region', { name: '资金账户', exact: true });
  await expect(list.getByRole('button', { name: '默认支出账户', exact: true })).toBeVisible();
  await expect(list.getByRole('button', { name: '默认收入账户', exact: true })).toBeVisible();
  await expect(list.getByRole('row').filter({ hasText: '默认支出账户' })).toContainText('其他');
  await expect(page.getByRole('button', { name: '核对账单', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '添加银行卡 / 钱包' }).click();
  const setup = page.getByRole('dialog', { name: '添加银行卡或钱包' });
  await setup.getByLabel('账户类型').selectOption('wallet');
  await setup.getByLabel('账户名称').fill('微信零钱');
  await setup.getByLabel('当前余额').fill('1200');
  await setup.getByLabel('余额截至').fill('2026-09-18T14:30');
  await setup.getByLabel('今后支出默认使用这个账户').check();
  await setup.getByRole('button', { name: '保存并开始使用' }).click();
  await expect(setup).toBeHidden();
  await page.getByRole('button', { name: '核对账单', exact: true }).click();
  const reconcile = page.getByRole('dialog', { name: '核对账单' });
  await expect(reconcile.getByRole('combobox', { name: '账户', exact: true }).locator('option:checked')).toHaveText('微信零钱');
  await expect(reconcile.getByRole('combobox', { name: '账户', exact: true }).locator('option')).toHaveText(['微信零钱']);
  await page.screenshot({ path: 'test-results/account-reconcile-entry.png' });
  await reconcile.getByRole('button', { name: '关闭', exact: true }).last().click();
  await page.getByRole('button', { name: '整理以前的记录', exact: true }).first().click();
  const history = page.getByRole('dialog', { name: '整理以前的记录' });
  await history.getByLabel(/昨日微信消费/).check();
  await history.getByRole('button', { name: /预览 1 笔/ }).click();
  await expect(history.getByText('默认支出账户余额变化：+400 CNY')).toBeVisible();
  await history.getByRole('button', { name: '确认整理' }).click();
  await expect(history.getByText('已整理 1 笔记录', { exact: true })).toBeVisible();
  await history.getByRole('button', { name: '撤销刚才的整理' }).click();
  await expect(history.getByText('已撤销整理')).toBeVisible();
  await history.getByLabel(/昨日微信消费/).check();
  await history.getByRole('button', { name: /预览 1 笔/ }).click();
  await history.getByRole('button', { name: '确认整理' }).click();
  await history.getByRole('button', { name: '完成', exact: true }).click();
  await page.getByRole('tab', { name: '账户资料', exact: true }).click();
  await page.getByRole('button', { name: '从更早日期核算', exact: true }).click();
  const earlier = page.getByRole('dialog', { name: '从更早日期核算' });
  await earlier.getByLabel('更早的余额截至时间').fill('2026-09-16T08:00');
  await earlier.getByLabel('当时实际余额').fill('1500');
  await earlier.getByRole('button', { name: '预览核对差额' }).click();
  await expect(earlier.getByText('与原已知余额的差额：-100')).toBeVisible();
  await expect(earlier.getByRole('button', { name: '确认前移余额起点' })).toBeDisabled();
  await earlier.getByLabel('当时实际余额').fill('1600');
  await earlier.getByRole('button', { name: '预览核对差额' }).click();
  await earlier.getByRole('button', { name: '确认前移余额起点' }).click();
  await expect(earlier).toBeHidden();
  await page.screenshot({ path: 'test-results/account-onboarding-desktop.png', fullPage: true });
});

test('fund onboarding can be deferred on a phone without losing the initialized accounts', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await register(page);
  await page.screenshot({ path: 'test-results/account-onboarding-mobile-choice.png', fullPage: true });
  await page.getByRole('button', { name: '添加常用账户', exact: true }).click();
  await page.getByRole('button', { name: '添加账户', exact: true }).click();
  const setup = page.getByRole('dialog', { name: '添加银行卡或钱包' });
  await expect(setup).toBeVisible();
  await setup.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('button', { name: '预算', exact: true })).toBeVisible();
  await openLedgerSection(page, 'assets', 'accounts');
  await expect(page.getByRole('region', { name: '资金账户', exact: true }).getByRole('button', { name: '默认支出账户', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '资金账户', exact: true }).getByRole('button', { name: '默认收入账户', exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/account-onboarding-mobile-accounts.png', fullPage: true });
});

test('field preferences only control defaults; editing reveals existing notes and attachments', async ({ page }) => {
  await register(page);
  await page.getByRole('button', { name: '开始记账', exact: true }).click();
  await openLedgerSection(page, 'manage', 'fields');
  const fields = page.getByRole('region', { name: '记账常用字段', exact: true });
  await fields.getByRole('button', { name: '清空附加字段', exact: true }).click();
  await expect(fields.getByRole('button', { name: '清空附加字段', exact: true })).toBeEnabled();
  await openLedgerSection(page, 'transactions', 'records');
  await page.getByRole('button', { name: '+ 记账', exact: true }).click();
  let entry = page.getByRole('dialog');
  await expect(entry).toBeVisible();
  expect((await entry.boundingBox()).width).toBe(880);
  await expect(entry.getByRole('button', { name: '字段模式：常用', exact: true })).toBeVisible();
  await expect(entry.getByRole('checkbox', { name: '账户', exact: true })).toHaveCount(0);
  await expect(entry.getByRole('textbox', { name: '备注', exact: true })).toBeHidden();
  await entry.getByRole('button', { name: '字段模式：完整', exact: true }).click();
  await entry.getByRole('textbox', { name: '备注', exact: true }).fill('旧内容必须直接可见');
  await entry.getByLabel(/^金额/).fill('28');
  await entry.getByLabel('描述', { exact: true }).fill('字段展开检查');
  await entry.locator('input[type="file"]').first().setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64') });
  await entry.getByRole('button', { name: '保存', exact: true }).last().click();
  await expect(entry).toBeHidden();
  await editRecord(page, '字段展开检查');
  entry = page.getByRole('dialog', { name: '编辑 · 日常收支', exact: true });
  await expect(entry.getByRole('textbox', { name: '备注', exact: true })).toBeVisible();
  await expect(entry.getByRole('textbox', { name: '备注', exact: true })).toHaveValue('旧内容必须直接可见');
  await expect(entry.getByText('receipt.png', { exact: true })).toBeVisible();
  await expect(entry.getByRole('button', { name: '字段模式：常用', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(entry.getByRole('checkbox', { name: '备注', exact: true })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/transaction-edit-existing-fields.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await entry.boundingBox()).width).toBeLessThanOrEqual(390);
  await expect(entry.getByRole('button', { name: '保存', exact: true }).last()).toBeVisible();
  await page.screenshot({ path: 'test-results/transaction-edit-mobile.png' });
});

test('tags can be created, searched and removed; review flags survive editing', async ({ page }) => {
  await register(page);
  await page.getByRole('button', { name: '开始记账', exact: true }).click();
  await page.getByRole('button', { name: '记第一笔', exact: true }).click();
  let entry = page.getByRole('dialog');
  await entry.getByLabel(/^金额/).fill('18');
  await entry.getByLabel('描述', { exact: true }).fill('标签与核实检查');
  const input = entry.getByRole('textbox', { name: '标签', exact: true });
  await input.fill('朋友,聚餐');
  await input.press('Enter');
  await expect(entry.getByRole('button', { name: '移除标签 朋友,聚餐' })).toBeVisible();
  await entry.getByRole('button', { name: '字段模式：完整', exact: true }).click();
  await entry.getByRole('checkbox', { name: '待核实', exact: true }).check();
  await expect(entry.getByText('标记后仍计入收支和账户余额。核实完成后可取消勾选。')).toBeVisible();
  await entry.getByRole('button', { name: '保存', exact: true }).last().click();
  await expect(entry).toBeHidden();
  await editRecord(page, '标签与核实检查');
  entry = page.getByRole('dialog');
  await expect(entry.getByRole('checkbox', { name: '待核实', exact: true })).toBeChecked();
  await entry.getByRole('button', { name: '移除标签 朋友,聚餐' }).click();
  await entry.getByRole('textbox', { name: '标签', exact: true }).fill('朋友');
  await entry.getByRole('button', { name: '朋友,聚餐', exact: true }).click();
  await entry.getByRole('checkbox', { name: '待核实', exact: true }).uncheck();
  await page.screenshot({ path: 'test-results/transaction-tags-review.png' });
  await entry.getByRole('button', { name: '保存', exact: true }).last().click();
  await expect(entry).toBeHidden();
  await editRecord(page, '标签与核实检查');
  await expect(page.getByRole('dialog').getByRole('button', { name: '移除标签 朋友,聚餐' })).toBeVisible();
});

test('clear other filters preserves dates while resetting drill and advanced conditions', async ({ page }) => {
  await register(page);
  await page.getByRole('button', { name: '开始记账', exact: true }).click();
  await page.getByRole('button', { name: '记第一笔', exact: true }).click();
  const entry = page.getByRole('dialog');
  await entry.getByLabel(/^金额/).fill('18');
  await entry.getByLabel('描述', { exact: true }).fill('清除筛选检查');
  await entry.getByRole('button', { name: '保存', exact: true }).last().click();
  await expect(entry).toBeHidden();
  await page.getByTestId('composition-parent').locator('.zc-donut-legend-row.is-drillable').first().click();
  await expect(page.locator('.zc-drill-crumbs')).toBeVisible();
  const filterToggle = page.locator('.zc-transaction-filter-toggle');
  if (await filterToggle.getAttribute('aria-expanded') === 'false') await filterToggle.click();
  await page.getByLabel('流水类型', { exact: true }).selectOption('income');
  await page.getByLabel('流水账户', { exact: true }).selectOption({ label: '默认收入账户' });
  await page.getByLabel('流水状态', { exact: true }).selectOption('pending');
  await page.getByLabel('最低金额', { exact: true }).fill('100');
  await page.getByLabel('最高金额', { exact: true }).fill('200');
  await page.getByLabel('流水搜索', { exact: true }).fill('不会匹配');
  await page.getByRole('button', { name: '高级查询', exact: true }).click();
  await page.getByRole('button', { name: '含附件', exact: true }).click();
  await page.getByPlaceholder('筛选名称', { exact: true }).fill('保留的筛选方案');
  await page.getByRole('button', { name: '保存当前筛选', exact: true }).click();
  await expect(page.getByRole('button', { name: '保留的筛选方案', exact: true })).toBeVisible();
  const dateBeforeClear = await Promise.all(['开始日期', '结束日期'].map((label) => page.getByRole('button', { name: label, exact: true }).innerText()));
  const presetBeforeClear = await page.getByLabel('快捷时间范围', { exact: true }).inputValue();
  await page.getByRole('button', { name: '清除其他筛选', exact: true }).click();
  for (const label of ['流水类型', '流水账户', '流水标签', '流水状态']) {
    await expect(page.getByLabel(label, { exact: true })).toHaveValue('all');
  }
  await expect(page.getByLabel('流水交易对象', { exact: true })).toContainText('全部交易对象');
  for (const label of ['最低金额', '最高金额', '流水搜索']) {
    await expect(page.getByLabel(label, { exact: true })).toHaveValue('');
  }
  for (const [index, label] of ['开始日期', '结束日期'].entries()) {
    await expect(page.getByLabel(label, { exact: true })).toHaveText(dateBeforeClear[index]);
  }
  await expect(page.getByLabel('快捷时间范围', { exact: true })).toHaveValue(presetBeforeClear);
  await expect(page.locator('.zc-drill-crumbs')).toHaveCount(0);
  await expect(page.getByLabel('高级查询字段')).toHaveCount(0);
  await expect(page.getByText('清除筛选检查', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: '保留的筛选方案', exact: true }).click();
  await expect(page.getByLabel('流水搜索', { exact: true })).toHaveValue('不会匹配');
  await page.setViewportSize({ width: 390, height: 844 });
  if (await filterToggle.getAttribute('aria-expanded') === 'false') await filterToggle.click();
  await page.getByRole('button', { name: '清除其他筛选', exact: true }).click();
  await expect(page.getByLabel('流水搜索', { exact: true })).toHaveValue('');
  await expect(page.getByLabel('开始日期', { exact: true })).toHaveText(dateBeforeClear[0]);
  await expect(page.getByLabel('结束日期', { exact: true })).toHaveText(dateBeforeClear[1]);
  const timeRangeBtn = page.getByLabel('快捷时间范围', { exact: true });
  if (await timeRangeBtn.evaluate((node) => node.tagName) === 'SELECT') {
    await timeRangeBtn.selectOption('all');
  } else {
    await timeRangeBtn.click();
    await page.getByRole('option', { name: '全部时间', exact: true }).click();
  }
  await expect(page.getByLabel('开始日期', { exact: true })).toHaveText('选择日期');
  await expect(page.getByLabel('结束日期', { exact: true })).toHaveText('选择日期');
  if (await timeRangeBtn.evaluate((node) => node.tagName) === 'SELECT') {
    await expect(timeRangeBtn).toHaveValue('all');
  } else {
    await expect(timeRangeBtn).toContainText('全部时间');
  }
});

test('a newly defaulted account is used after a draft and its spending reaches balances and reconciliation', async ({ page }) => {
  await register(page);
  const today = await page.evaluate(() => new Date().toLocaleDateString('sv-SE'));
  const yesterday = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 1); return d.toLocaleDateString('sv-SE'); });
  await page.getByRole('button', { name: '开始记账', exact: true }).click();
  await page.getByRole('button', { name: '记第一笔', exact: true }).click();
  let entry = page.getByRole('dialog');
  await entry.getByLabel(/^金额/).fill('100');
  await entry.getByLabel(/^日期/).fill(yesterday);
  await entry.getByLabel('描述', { exact: true }).fill('起点前补记');
  await entry.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await page.getByRole('button', { name: '账户', exact: true }).click();
  await page.getByRole('button', { name: '添加银行卡 / 钱包', exact: true }).click();
  const setup = page.getByRole('dialog', { name: '添加银行卡或钱包' });
  expect(await setup.evaluate((node) => getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  await setup.getByLabel('账户名称').fill('默认测试银行卡');
  await setup.getByLabel('当前余额').fill('1000');
  await setup.getByLabel('余额截至').fill(`${today}T00:00`);
  await setup.getByLabel('今后支出默认使用这个账户').check();
  await setup.getByLabel('今后收入默认使用这个账户').check();
  await page.screenshot({ path: 'test-results/account-setup-opaque.png' });
  await setup.getByRole('button', { name: '保存并开始使用', exact: true }).click();
  await page.getByRole('button', { name: '记一笔', exact: true }).click();
  entry = page.getByRole('dialog');
  await expect(entry.getByLabel(/^金额/)).toHaveValue('');
  await expect(entry.getByLabel('收付款账户').locator('option:checked')).toHaveText('默认测试银行卡');
  await restoreEntryDraft(page, entry);
  await expect(entry.getByLabel('收付款账户').locator('option:checked')).toHaveText('默认测试银行卡');
  await expect(entry.getByText(/保存后不会再次扣减余额/)).toBeVisible();
  await entry.getByRole('button', { name: '保存', exact: true }).last().click();
  await expect(entry).toBeHidden();
  await expect(page.getByText('1,000.00 CNY', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: '核对账单', exact: true }).click();
  let reconcile = page.getByRole('dialog', { name: '核对账单' });
  await reconcile.getByLabel('账单期末余额').fill('1000');
  await expect(reconcile.getByText(/1 笔已包含在账户起始余额中/)).toBeVisible();
  await reconcile.getByRole('button', { name: '关闭', exact: true }).last().click();
  await page.getByRole('dialog', { name: '关闭未完成的对账', exact: true }).getByRole('button', { name: '放弃本次核对', exact: true }).click();
  await expect(reconcile).toBeHidden();
  await page.getByRole('button', { name: '流水', exact: true }).click();
  await page.getByRole('button', { name: '+ 记账', exact: true }).click();
  entry = page.getByRole('dialog');
  await expect(entry.getByLabel('收付款账户').locator('option:checked')).toHaveText('默认测试银行卡');
  await entry.getByLabel(/^类型/).selectOption('income');
  await expect(entry.getByLabel('收付款账户').locator('option:checked')).toHaveText('默认测试银行卡');
  await entry.getByLabel(/^类型/).selectOption('expense');
  await entry.getByLabel(/^金额/).fill('100');
  await entry.getByLabel('描述', { exact: true }).fill('起点后支出');
  await entry.getByRole('button', { name: '保存', exact: true }).last().click();
  await expect(entry).toBeHidden();
  await page.getByRole('button', { name: '账户', exact: true }).click();
  await expect(page.getByText('900.00 CNY', { exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: '核对账单', exact: true }).click();
  reconcile = page.getByRole('dialog', { name: '核对账单' });
  await reconcile.getByLabel('账单期末余额').fill('900');
  await expect(reconcile.getByText('起点后支出', { exact: true })).toBeVisible();
  await reconcile.getByRole('checkbox', { name: /起点后支出/ }).check();
  await reconcile.getByRole('button', { name: '完成对账', exact: true }).click();
  await expect(reconcile).toBeHidden();
  await page.getByRole('button', { name: '流水', exact: true }).click();
  await page.getByRole('button', { name: '+ 记账', exact: true }).click();
  entry = page.getByRole('dialog');
  await entry.getByLabel('收付款账户').selectOption({ label: '默认支出账户' });
  await entry.getByLabel(/^金额/).fill('2');
  await entry.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await page.getByRole('button', { name: '+ 记账', exact: true }).click();
  await restoreEntryDraft(page, entry);
  await expect(entry.getByLabel('收付款账户').locator('option:checked')).toHaveText('默认支出账户');
  await entry.getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByRole('button', { name: '保留草稿', exact: true }).click();
  await page.getByRole('button', { name: '+ 记账', exact: true }).click();
  await expect(entry.locator('.zc-entry-draft-list')).toBeVisible();
  await expect(entry.getByLabel('收付款账户').locator('option:checked')).toHaveText('默认测试银行卡');
  await expect(entry.getByLabel(/^金额/)).toHaveValue('');
});
