import { test, expect } from './fixtures.mjs';
import { openLedger } from './helpers.mjs';

test('bundled font slices load common and extended Chinese and remain cached offline after use', async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openLedger(page);
  const fonts = await page.evaluate(async () => {
    const common = await document.fonts.load('16px "LXGW WenKai Screen"', '账簿收支');
    const extended = await document.fonts.load('16px "LXGW WenKai Screen"', '龘');
    return {
      common: common.map((font) => font.status), extended: extended.map((font) => font.status),
      urls: performance.getEntriesByType('resource').filter((entry) => /\.woff2(?:\?|$)/.test(entry.name)).map((entry) => entry.name),
    };
  });
  expect(fonts.common.length).toBeGreaterThan(0);
  expect(fonts.extended.length).toBeGreaterThan(0);
  expect([...fonts.common, ...fonts.extended].every((status) => status === 'loaded')).toBe(true);
  expect(fonts.urls.some((url) => /wenkai-(?:login|home|common|rare)-\d+-/.test(url))).toBe(true);
  expect(fonts.urls.some((url) => url.includes('-full-'))).toBe(false);
  expect(fonts.urls.every((url) => new URL(url).origin === new URL(page.url()).origin)).toBe(true);
  for (const width of [1280, 390, 320, 2560, 3200]) {
    await page.setViewportSize({ width, height: 900 });
    const text = await page.evaluate(() => {
      const style = getComputedStyle(document.body);
      const caption = document.createElement('span');
      caption.style.fontSize = 'var(--fs-caption)';
      document.body.append(caption);
      const captionSize = parseFloat(getComputedStyle(caption).fontSize);
      caption.remove();
      return { family: style.fontFamily, synthesis: style.fontSynthesis, size: parseFloat(style.fontSize), caption: captionSize, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
    });
    expect(text.family).toContain('LXGW WenKai Screen');
    expect(text.synthesis).toBe('none');
    expect(text.size).toBeGreaterThanOrEqual(16);
    expect(text.caption).toBeGreaterThanOrEqual(14);
    expect(text.overflow).toBe(false);
    if (width === 1280 || width === 390) await page.screenshot({ path: test.info().outputPath(`wenkai-${width}.png`) });
  }
  // The initial offline shell contains login glyphs; other slices are cached on demand.
  await expect.poll(async () => page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    const keys = await caches.keys();
    for (const key of keys.filter((name) => name.startsWith('zichan-shell:'))) {
      const urls = (await (await caches.open(key)).keys()).map((request) => request.url);
      if (urls.some((url) => /wenkai-login-.*\.woff2$/.test(url))) return true;
    }
    return false;
  })).toBe(true);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const fetchFonts = () => page.evaluate(async (urls) => Promise.all(urls.map(async (url) =>
    (await fetch(url, { cache: 'no-store' })).ok)), fonts.urls);
  expect((await fetchFonts()).every(Boolean)).toBe(true);
  await context.setOffline(true);
  expect((await fetchFonts()).every(Boolean)).toBe(true);
});
