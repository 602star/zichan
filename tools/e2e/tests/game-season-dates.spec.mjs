import { test, expect } from './fixtures.mjs';
import { openLedger } from './helpers.mjs';
import { openLedgerSection } from '../ledger-navigation.mjs';

for (const device of [
  { name: 'desktop', viewport: { width: 1280, height: 900 }, hasTouch: false, isMobile: false },
  { name: 'phone', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
]) {
  test.describe(device.name, () => {
    test.use({ viewport: device.viewport, hasTouch: device.hasTouch, isMobile: device.isMobile });

    test('season dates use the shared calendar and keep optional end dates and range validation', async ({ page }, testInfo) => {
      await openLedger(page);
      await openLedgerSection(page, 'game');
      await page.getByLabel('游戏名称').fill('日历测试游戏');
      await page.getByRole('button', { name: '开始记录', exact: true }).click();
      await page.getByRole('button', { name: '+ 赛季', exact: true }).click();
      const form = page.getByRole('dialog', { name: '新增 · 游戏赛季', exact: true });
      await form.getByLabel('赛季名称').fill('日历赛季');
      await form.getByRole('button', { name: '开始日期', exact: true }).click();
      let calendar = page.getByRole('dialog', { name: '开始日期', exact: true });
      await expect(calendar).toBeVisible();
      await expect(calendar.getByRole('button', { name: '清除', exact: true })).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath('season-calendar.png') });
      const selected = calendar.locator('button[aria-pressed="true"]');
      const start = await selected.getAttribute('aria-label');
      await selected.click();
      await expect(form.getByRole('button', { name: '开始日期', exact: true })).toHaveText(start);
      await form.getByLabel('结束日期', { exact: true }).click();
      calendar = page.getByRole('dialog', { name: '结束日期', exact: true });
      await calendar.getByRole('button', { name: '上一页', exact: true }).click();
      const earlier = await calendar.locator('.zc-calendar-grid-day button').first().getAttribute('aria-label');
      await calendar.getByRole('button', { name: earlier, exact: true }).click();
      await form.getByRole('button', { name: '保存', exact: true }).click();
      await expect(form.getByText('结束日期不能早于开始日期', { exact: true })).toBeVisible();
      await expect(form.getByLabel('结束日期', { exact: true })).toHaveAttribute('aria-invalid', 'true');
      await form.getByLabel('结束日期', { exact: true }).click();
      await page.getByRole('dialog', { name: '结束日期', exact: true }).getByRole('button', { name: '清除', exact: true }).click();
      await expect(form.getByLabel('结束日期', { exact: true })).toContainText('选择日期');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(device.viewport.width);
      await page.screenshot({ path: testInfo.outputPath('season-form.png') });
      await form.getByRole('button', { name: '保存', exact: true }).click();
      await expect(form).toBeHidden();
      await expect(page.getByRole('button', { name: /日历赛季/ })).toHaveAttribute('aria-pressed', 'true');
    });
  });
}
