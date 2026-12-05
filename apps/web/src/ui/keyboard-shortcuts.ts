export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; getAttribute?: (name: string) => string | null; closest?: (sel: string) => unknown };
  const tag = (el.tagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  const role = el.getAttribute?.('role');
  if (role === 'textbox' || role === 'spinbutton' || role === 'combobox') return true;
  if (el.closest?.('[contenteditable="true"], [role="textbox"], [role="spinbutton"]')) return true;
  return false;
}

export function hasOpenModalDialog(doc: Document = document): boolean {
  return Boolean(doc.querySelector('[role="dialog"], [aria-modal="true"]'));
}

export function findPageSearchInput(doc: Document = document): HTMLInputElement | null {
  const candidates = doc.querySelectorAll<HTMLInputElement>(
    'main input[type="search"], main input[placeholder*="搜索"], main input[aria-label*="搜索"], input[type="search"], input[placeholder*="搜索"], input[aria-label*="搜索"]',
  );
  for (const input of candidates) {
    if (input.disabled || input.readOnly) continue;
    if (input.closest('[aria-hidden="true"], [hidden]')) continue;
    if (typeof input.offsetParent !== 'undefined' && input.offsetParent === null && !input.getClientRects?.().length) continue;
    return input;
  }
  return null;
}

export function installDesktopShortcuts(options: {
  onQuickTransaction: () => void;
  canAct?: () => boolean;
  win?: Window;
  doc?: Document;
}): () => void {
  const win = options.win ?? window;
  const doc = options.doc ?? document;
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (isEditableTarget(event.target)) return;
    if (hasOpenModalDialog(doc)) return;
    if (options.canAct && !options.canAct()) return;

    if (event.key === '/') {
      const search = findPageSearchInput(doc);
      if (!search) return;
      event.preventDefault();
      search.focus();
      search.select?.();
      return;
    }

    if (event.key === 'n' || event.key === 'N') {
      if (event.shiftKey) return;
      event.preventDefault();
      options.onQuickTransaction();
    }
  };
  win.addEventListener('keydown', onKeyDown);
  return () => win.removeEventListener('keydown', onKeyDown);
}
