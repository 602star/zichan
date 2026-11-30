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

function isEditableFocused(doc: Document): boolean {
  const active = doc.activeElement;
  if (!active || !(active instanceof Element)) return false;
  return active.matches(EDITABLE_SELECTOR);
}

export function installMobileViewportSync(): () => void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return () => undefined;
  const root = document.documentElement;
  let lastOrientation = window.innerWidth > window.innerHeight ? 'landscape' : 'portrait';
  let baselineHeight = Math.max(window.innerHeight, window.visualViewport?.height ?? window.innerHeight);

  const sync = () => {
    const orientation = window.innerWidth > window.innerHeight ? 'landscape' : 'portrait';
    const currentHeight = Math.round(window.visualViewport?.height ?? window.innerHeight);
    const offsetTop = Math.max(0, Math.round(window.visualViewport?.offsetTop ?? 0));
    if (orientation !== lastOrientation) {
      lastOrientation = orientation;
      baselineHeight = currentHeight;
    } else if (currentHeight > baselineHeight) {
      baselineHeight = currentHeight;
    }
    root.style.setProperty('--zc-vvh', `${currentHeight}px`);
    root.style.setProperty('--zc-vv-top', `${offsetTop}px`);

    const compact = window.matchMedia?.('(max-width: 767px)').matches === true;
    const keyboardOpen = compact && isEditableFocused(document) && (baselineHeight - currentHeight > 120);
    if (keyboardOpen) root.setAttribute('data-keyboard-open', 'true');
    else root.removeAttribute('data-keyboard-open');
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
    vv?.removeEventListener('resize', sync);
    vv?.removeEventListener('scroll', sync);
    window.removeEventListener('resize', sync);
    document.removeEventListener('focusin', onFocusChange);
    document.removeEventListener('focusout', onFocusChange);
    root.removeAttribute('data-keyboard-open');
    root.style.removeProperty('--zc-vvh');
    root.style.removeProperty('--zc-vv-top');
  };
}
