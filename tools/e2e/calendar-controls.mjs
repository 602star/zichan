import { readDateTime, expectDateTimeValue } from './date-time-controls.mjs';

export async function openCalendar(scope, label) {
  const field = scope.getByLabel(label, { exact: true });
  const input = await field.evaluate((node) => node.tagName === 'INPUT' || node.getAttribute('role') === 'group');
  if (input) await scope.getByRole('button', { name: `选择${label}`, exact: true }).click();
  else await field.click();
}

export async function readCalendarDate(scope, label) {
  return readDateTime(scope.getByLabel(label, { exact: true }));
}

export async function expectCalendarDate(scope, label, value) {
  await expectDateTimeValue(scope.getByLabel(label, { exact: true }), value);
}
