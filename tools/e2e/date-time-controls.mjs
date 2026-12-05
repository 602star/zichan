import { expect } from '@playwright/test';

const controlOf = (locator) => locator.and(locator.page().locator(':not([role="spinbutton"]):not(input[type="hidden"])'));

export async function fillDateTime(locator, value) {
  const control = controlOf(locator);
  if (await control.getAttribute('role') !== 'group') return control.fill(value);
  const segments = control.getByRole('spinbutton');
  const parts = value.split(/[-:]/);
  if (!value) {
    for (const segment of await segments.all()) await segment.press('Backspace');
    return;
  }
  for (let index = 0; index < parts.length; index++) {
    const segment = segments.nth(index);
    await segment.click();
    await segment.pressSequentially(parts[index]);
  }
}

export async function readDateTime(locator) {
  const control = controlOf(locator);
  if (await control.getAttribute('role') !== 'group') {
    return control.evaluate((node) => {
      const text = node.tagName === 'INPUT' ? node.value : node.textContent.trim();
      return /^YYYY/.test(text) || text === '选择日期' ? '' : text.replaceAll('/', '-');
    });
  }
  const date = (await control.getByRole('spinbutton').first().getAttribute('aria-label'))?.endsWith('年');
  const parts = await control.getByRole('spinbutton').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-valuenow')));
  return parts.some((part) => part === null) ? '' : parts.map((part, index) => part.padStart(date && index === 0 ? 4 : 2, '0')).join(date ? '-' : ':');
}

export async function expectDateTimeValue(locator, value) {
  const control = controlOf(locator);
  if (await control.getAttribute('role') === 'group') await expect.poll(() => readDateTime(control)).toBe(value);
  else if (await control.evaluate((node) => node.tagName === 'INPUT')) await expect(control).toHaveValue(value);
  else await expect.poll(() => readDateTime(control)).toBe(value);
}

export async function expectDateTimeFocused(locator) {
  const control = controlOf(locator);
  if (await control.getAttribute('role') === 'group') await expect(control.getByRole('spinbutton').first()).toBeFocused();
  else await expect(control).toBeFocused();
}

export async function pressDateTime(locator, key) {
  const control = controlOf(locator);
  await (await control.getAttribute('role') === 'group' ? control.getByRole('spinbutton').first() : control).press(key);
}
