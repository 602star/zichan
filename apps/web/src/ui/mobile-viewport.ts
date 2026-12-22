/**
 * Mobile viewport & virtual keyboard synchronization.
 *
 * - Keeps `--zc-vvh` aligned with `window.visualViewport.height` so full-screen
 *   dialogs stay above the soft keyboard on iOS Safari (which ignores
 *   `interactive-widget=resizes-content`) as well as Android WebView/Chrome.
 * - Sets `data-keyboard-open="true"` on `<html>` while an editable control is
 *   focused and the visual viewport has shrunk significantly, allowing CSS to
 *   hide the fixed bottom navigation bar so it never floats above the keyboard.
 */

const EDITABLE_SELECTOR = 'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]):not([type="range"]):not([type="color"]), textarea, [contenteditable="true"]';

function getFocusedEditable(doc: Document): Element | null {
  const active = doc.activeElement;
  if (!active || !(active instanceof Element)) return null;
  return active.matches(EDITABLE_SELECTOR) ? active : null;
}

function revealFocusedEditable(active: Element, viewportHeight: number, offsetTop: number): void {
  if (typeof active.getBoundingClientRect !== 'function' || typeof active.scrollIntoView !== 'function') return;
  const rect = active.getBoundingClientRect();
  const safeTop = offsetTop + 16;
  // Keep a small buffer below the input so an error hint or submit button stays reachable.
  const safeBottom = Math.max(safeTop + 44, offsetTop + viewportHeight - 64);
  if (rect.bottom > safeBottom || rect.top < safeTop) {
    active.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

function readScreenOrientation(): string {
  const type = typeof window !== 'undefined' ? window.screen?.orientation?.type : undefined;
  if (!type) return '';
  return type.startsWith('landscape') ? 'landscape' : 'portrait';
}

export function installMobileViewportSync(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined;
  const root = document.documentElement;
  let lastWidth = window.innerWidth;
  let lastScreenOrientation = readScreenOrientation();
  let baselineHeight = Math.max(window.innerHeight, window.visualViewport?.height ?? window.innerHeight);

  let revealTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleReveal = (active: Element, currentHeight: number, offsetTop: number) => {
    clearTimeout(revealTimer);
    revealTimer = setTimeout(() => {
      if (getFocusedEditable(document) !== active) return;
      revealFocusedEditable(active, currentHeight, offsetTop);
    }, 120);
  };

  const sync = () => {
    const currentWidth = window.innerWidth;
    const screenOrientation = readScreenOrientation();
    const layoutHeight = Math.round(window.innerHeight);
    const visualHeight = Math.round(window.visualViewport?.height ?? window.innerHeight);
    // On Android Chrome/Edge with `interactive-widget=resizes-content`, the layout
    // viewport (`window.innerHeight`) already shrinks above the soft keyboard, while
    // `visualViewport.height` can report 20-40px less around the bottom URL bar,
    // leaving an empty strip under full-screen modals. Reclaim that strip when layout
    // and visual heights are close, while keeping `visualHeight` on iOS Safari where
    // `layoutHeight` remains behind the keyboard.
    const currentHeight = Math.abs(layoutHeight - visualHeight) <= 80
      ? Math.max(layoutHeight, visualHeight)
      : visualHeight;
    const offsetTop = Math.max(0, Math.round(window.visualViewport?.offsetTop ?? 0));
    // Never infer rotation from `innerWidth > innerHeight`: on Android Chrome/Edge
    // with `interactive-widget=resizes-content`, opening the soft keyboard shrinks
    // `innerHeight` below `innerWidth` (e.g. 390x350) while still in portrait.
    const rotated = (Boolean(screenOrientation) && screenOrientation !== lastScreenOrientation)
      || Math.abs(currentWidth - lastWidth) > 80;
    if (rotated) {
      lastWidth = currentWidth;
      lastScreenOrientation = screenOrientation;
      baselineHeight = currentHeight;
    } else if (currentHeight > baselineHeight) {
      baselineHeight = currentHeight;
    }
    root.style.setProperty('--zc-vvh', `${currentHeight}px`);
    root.style.setProperty('--zc-vv-top', `${offsetTop}px`);

    const compact = window.matchMedia?.('(max-width: 767px)').matches === true;
    const active = getFocusedEditable(document);
    const keyboardInset = Math.max(0, baselineHeight - currentHeight);
    const keyboardOpen = compact && Boolean(active) && (keyboardInset > 120);
    root.style.setProperty('--zc-keyboard-inset', keyboardOpen ? `${keyboardInset}px` : '0px');
    if (keyboardOpen && active) {
      root.setAttribute('data-keyboard-open', 'true');
      scheduleReveal(active, currentHeight, offsetTop);
    } else {
      clearTimeout(revealTimer);
      root.removeAttribute('data-keyboard-open');
    }
  };

  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  const onFocusChange = () => {
    clearTimeout(focusTimer);
    sync();
    // Mobile soft keyboards animate over ~150-300ms after focusin/focusout.
    focusTimer = setTimeout(sync, 220);
  };

  sync();
  const vv = window.visualViewport;
  vv?.addEventListener('resize', sync);
  vv?.addEventListener('scroll', sync);
  window.addEventListener('resize', sync);
  document.addEventListener('focusin', onFocusChange);
  document.addEventListener('focusout', onFocusChange);

  return () => {
    clearTimeout(focusTimer);
    clearTimeout(revealTimer);
    vv?.removeEventListener('resize', sync);
    vv?.removeEventListener('scroll', sync);
    window.removeEventListener('resize', sync);
    document.removeEventListener('focusin', onFocusChange);
    document.removeEventListener('focusout', onFocusChange);
    root.removeAttribute('data-keyboard-open');
    root.style.removeProperty('--zc-vvh');
    root.style.removeProperty('--zc-vv-top');
    root.style.removeProperty('--zc-keyboard-inset');
  };
}
