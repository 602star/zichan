import { expect } from '@playwright/test';

export async function openCalendar(scope, label) {
  const field = scope.getByLabel(label, { exact: true });
  const input = await field.evaluate((node) => node.tagName === 'INPUT');
  if (input) await scope.getByRole('button', { name: `选择${label}`, exact: true }).click();
  else await field.click();
}

export async function readCalendarDate(scope, label) {
  return scope.getByLabel(label, { exact: true }).evaluate((node) => node.tagName === 'INPUT' ? node.value : node.textContent.trim());
}

export async function expectCalendarDate(scope, label, value) {
  const field = scope.getByLabel(label, { exact: true });
  if (await field.evaluate((node) => node.tagName === 'INPUT')) await expect(field).toHaveValue(value);
  else await expect(field).toHaveText(value || '选择日期');
}
