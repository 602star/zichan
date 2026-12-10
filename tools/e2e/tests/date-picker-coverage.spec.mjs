import { fillDateTime, expectDateTimeValue, expectDateTimeFocused, pressDateTime } from '../date-time-controls.mjs';
import { expectCalendarDate } from '../calendar-controls.mjs';
import { test, expect } from './fixtures.mjs';
import { openLedger } from './helpers.mjs';
import { openLedgerSection } from '../ledger-navigation.mjs';

test.setTimeout(60_000);
test.beforeEach(async ({ page }) => page.setDefaultTimeout(12_000));

for (const device of [
  { name: 'desktop', viewport: { width: 1280, height: 900 }, hasTouch: false, isMobile: false },
  { name: 'phone', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
]) {
  test.describe(device.name, () => {
    test.use({ viewport: device.viewport, hasTouch: device.hasTouch, isMobile: device.isMobile });

    test('balance timestamps and history filters use app pickers and preserve seconds', async ({ page }, testInfo) => {
      await openLedger(page);
      await openLedgerSection(page, 'transactions', 'accounts');
      await page.getByRole('button', { name: device.hasTouch ? '+ 添加账户' : '添加银行卡 / 钱包', exact: true }).click();
      const form = page.getByRole('dialog', { name: '添加银行卡或钱包', exact: true });
      await form.getByLabel('账户名称', { exact: true }).fill('日期适配钱包');
      await form.getByLabel('当前余额', { exact: true }).fill('100');
      const date = form.getByLabel('余额日期', { exact: true });
      const time = form.getByLabel('余额时间', { exact: true });
      const openTime = () => device.hasTouch ? time.click() : form.getByRole('button', { name: '选择余额时间', exact: true }).click();
      if (!device.hasTouch) {
        await fillDateTime(time, '10:20:30');
        await time.click();
        await expect(page.getByRole('dialog', { name: '选择余额时间', exact: true })).toBeHidden();
        await expectDateTimeValue(time, '10:20:30');
      }
      await openTime();
      let picker = page.getByRole('dialog', { name: '选择余额时间', exact: true });
      await picker.getByRole('button', { name: '12时', exact: true }).click();
      await picker.getByRole('button', { name: '34分', exact: true }).click();
      await picker.getByRole('button', { name: '56秒', exact: true }).click();
      await page.screenshot({ path: testInfo.outputPath('balance-time.png') });
      await picker.getByRole('button', { name: '确定时间', exact: true }).click();
      if (device.hasTouch) await expectDateTimeFocused(time);
      else await expect(form.getByRole('button', { name: '选择余额时间', exact: true })).toBeFocused();
      if (device.hasTouch) await date.click();
      else await form.getByRole('button', { name: '选择余额日期', exact: true }).click();
      picker = page.getByRole('dialog', { name: '选择余额日期', exact: true });
      await picker.getByRole('button', { name: '昨天', exact: true }).click();
      await picker.getByRole('button', { name: /^确定日期/ }).click();
      await openTime();
      picker = page.getByRole('dialog', { name: '选择余额时间', exact: true });
      await expect(picker.locator('output')).toHaveText('12:34:56');
      await picker.getByRole('button', { name: '取消', exact: true }).click();
      if (!device.hasTouch) {
        await pressDateTime(time, 'Alt+ArrowDown');
        await expect(picker).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(picker).toBeHidden();
        await expectDateTimeFocused(time);
      }
      await form.getByRole('button', { name: '保存并开始使用', exact: true }).click();
      await expect(form).toBeHidden();
      await page.getByRole('button', { name: '整理以前的记录', exact: true }).first().click();
      const history = page.getByRole('dialog', { name: '整理以前的记录', exact: true });
      await history.getByRole('button', { name: /^(?:选择)?开始日期$/ }).click();
      picker = page.getByRole('dialog', { name: '开始日期', exact: true });
      await expect(picker).toBeVisible();
      await picker.getByRole('button', { name: '今天', exact: true }).click();
      await history.getByRole('button', { name: /^(?:选择)?开始日期$/ }).click();
      await page.getByRole('dialog', { name: '开始日期', exact: true }).getByRole('button', { name: '清除', exact: true }).click();
      await expectCalendarDate(history, '开始日期', '');
      await page.screenshot({ path: testInfo.outputPath('history-dates.png') });
      await history.getByRole('button', { name: '完成', exact: true }).click();
    });

    test('ledger date and advanced date/time queries open app panels', async ({ page }, testInfo) => {
      await openLedger(page);
      await openLedgerSection(page, 'settings', 'ledger');
      const more = page.getByRole('button', { name: /^更多结算选项/ });
      if (await more.isVisible()) await more.click();
      await page.getByRole('button', { name: /^(?:选择)?账本日$/ }).click();
      let picker = page.getByRole('dialog', { name: '账本日', exact: true });
      await expect(picker).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('ledger-date.png') });
      await picker.getByRole('button', { name: '关闭日期选择', exact: true }).click();
      await openLedgerSection(page, 'transactions', 'records');
      await page.getByRole('button', { name: /^筛选/ }).click();
      await page.getByRole('button', { name: /^高级查询/ }).click();
      await page.getByRole('button', { name: '+ 条件组 OR', exact: true }).click();
      const row = page.locator('.zc-advanced-condition-row').first();
      await row.getByLabel('高级查询字段').selectOption('time');
      if (device.hasTouch) await row.getByLabel('高级查询值').click();
      else await row.getByRole('button', { name: '选择高级查询值', exact: true }).click();
      picker = page.getByRole('dialog', { name: '选择高级查询值', exact: true });
      await picker.getByRole('button', { name: '23时', exact: true }).click();
      await picker.getByRole('button', { name: '59分', exact: true }).click();
      await expect(picker.locator('output')).toHaveText('23:59');
      await page.screenshot({ path: testInfo.outputPath('advanced-time.png') });
      await picker.getByRole('button', { name: '确定时间', exact: true }).click();
      const value = row.getByLabel('高级查询值', { exact: true });
      if (device.hasTouch) await expect(value).toHaveText('23:59');
      else await expectDateTimeValue(value, '23:59');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(device.viewport.width);
    });
  });
}
