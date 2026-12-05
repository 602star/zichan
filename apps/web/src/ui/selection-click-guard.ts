const DRAG_THRESHOLD_PX = 4;

function hasNonEmptySelection(win: Window): boolean {
  const selection = win.getSelection?.();
  return Boolean(selection && !selection.isCollapsed && selection.toString().length > 0);
}

function isTextControl(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const tagName = (target as { tagName?: string }).tagName;
  return tagName === 'INPUT' || tagName === 'TEXTAREA';
}

/**
 * Suppresses synthetic clicks produced at the end of a mouse drag-selection so
 * copying text from clickable rows or link-style buttons does not open dialogs
 * or trigger navigation. Normal clicks and keyboard activation are unaffected.
 */
export function installSelectionClickGuard(win: Window = window): () => void {
  let down: { x: number; y: number } | null = null;

  const onPointerDown = (event: PointerEvent) => {
    if (event.pointerType === 'mouse' && event.button === 0) {
      down = { x: event.clientX, y: event.clientY };
    } else {
      down = null;
    }
  };

  const onClick = (event: MouseEvent) => {
    const start = down;
    down = null;
    if (!start || event.detail === 0 || isTextControl(event.target)) return;
    const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
    if (moved >= DRAG_THRESHOLD_PX && hasNonEmptySelection(win)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onBlur = () => {
    down = null;
  };

  win.addEventListener('pointerdown', onPointerDown, true);
  win.addEventListener('click', onClick, true);
  win.addEventListener('blur', onBlur);

  return () => {
    win.removeEventListener('pointerdown', onPointerDown, true);
    win.removeEventListener('click', onClick, true);
    win.removeEventListener('blur', onBlur);
  };
}
