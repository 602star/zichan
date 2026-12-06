/**
 * Progressive staged font loader for LXGW WenKai Screen.
 *
 * Loading order:
 *   1. login  - loaded automatically on first paint via CSS + SW precache (~142 KB)
 *   2. home   - preloaded when entering the app (or idle on login) (~117 KB)
 *   3. common - warmed in background once the home screen settles (~1.0 MB, 3 bundles)
 *   4. rare   - warmed serially at lowest priority after common finishes (skipped on save-data/2G)
 */
import { WENKAI_FONT_TIERS, type WenkaiFontTier } from './assets/fonts/wenkai-manifest.js';
import { isTauriRuntime } from './tauri.js';

const warmedUrls = new Set<string>();
const inFlightUrls = new Map<string, Promise<void>>();
let homeWarmupStarted = false;

interface NetworkInfoLike {
  saveData?: boolean;
  effectiveType?: string;
}

function shouldSkipBackgroundRareFonts(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (navigator.onLine === false) return true;
  const connection = (navigator as Navigator & { connection?: NetworkInfoLike }).connection;
  if (!connection) return false;
  if (connection.saveData) return true;
  return connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g';
}

function waitIdle(delayMs = 0, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve) => {
    const run = () => {
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(() => resolve(), { timeout: timeoutMs });
      } else {
        setTimeout(resolve, 60);
      }
    };
    if (delayMs > 0) setTimeout(run, delayMs);
    else run();
  });
}

function waitDocumentLoad(): Promise<void> {
  if (typeof document === 'undefined' || document.readyState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    window.addEventListener('load', () => resolve(), { once: true });
  });
}

async function warmFontUrl(url: string): Promise<void> {
  if (warmedUrls.has(url)) return;
  const existing = inFlightUrls.get(url);
  if (existing) return existing;
  const task = (async () => {
    try {
      const response = await fetch(url, { credentials: 'omit' });
      if (response.ok) {
        // Drain body so both HTTP cache and Service Worker runtime cache persist the full file.
        await response.arrayBuffer();
        warmedUrls.add(url);
      }
    } catch {
      // Offline or transient network error; browser unicode-range will still fetch on demand.
    } finally {
      inFlightUrls.delete(url);
    }
  })();
  inFlightUrls.set(url, task);
  return task;
}

/** Preload all font bundles in a given tier with bounded concurrency. */
export async function preloadFontTier(tier: WenkaiFontTier, concurrency = 2): Promise<void> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return;
  const urls = WENKAI_FONT_TIERS[tier];
  if (!urls.length) return;
  let cursor = 0;
  const workers = Math.min(concurrency, urls.length);
  await Promise.all(Array.from({ length: workers }, async () => {
    while (cursor < urls.length) {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const url = urls[cursor++]!;
      await warmFontUrl(url);
    }
  }));
}

/** Warm the home tier gently while the user is idle on the login screen. */
export function warmHomeFontOnLoginIdle(): void {
  if (typeof window === 'undefined' || isTauriRuntime()) return;
  void (async () => {
    await waitDocumentLoad();
    await waitIdle(1500, 5000);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    await preloadFontTier('home', 1);
  })();
}

/**
 * Start the full progressive font warmup when entering the main app:
 * home (immediate) -> settle -> common (2 concurrent) -> idle -> rare (1 serial).
 */
export function startAppFontWarmup(): void {
  if (typeof window === 'undefined' || isTauriRuntime() || homeWarmupStarted) return;
  homeWarmupStarted = true;
  void (async () => {
    // Stage 2: prioritize home-screen glyphs immediately upon entering the ledger.
    await preloadFontTier('home', 2);
    // Stage 3: after the home screen settles, download the common Hanzi bundles.
    await waitDocumentLoad();
    await waitIdle(1500, 5000);
    await preloadFontTier('common', 2);
    // Stage 4: finally trickle rare/extended glyph bundles in the background.
    if (shouldSkipBackgroundRareFonts()) return;
    await waitIdle(2500, 8000);
    for (const url of WENKAI_FONT_TIERS.rare) {
      if (shouldSkipBackgroundRareFonts()) return;
      await warmFontUrl(url);
      await waitIdle(150, 3000);
    }
  })();
}
