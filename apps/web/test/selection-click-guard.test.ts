import { describe, expect, it, vi } from 'vitest';
import { installSelectionClickGuard } from '../src/ui/selection-click-guard.js';
import { readBundledCss } from './helpers/read-css.js';

type Listener = (event: unknown) => void;

function createFakeWindow(selectedText: () => string) {
  const listeners = new Map<string, Set<Listener>>();
  const win = {
    addEventListener(type: string, listener: Listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: Listener) {
      listeners.get(type)?.delete(listener);
    },
    getSelection() {
      const text = selectedText();
      return {
        isCollapsed: text.length === 0,
        toString: () => text,
      };
    },
    dispatch(type: string, event: Record<string, unknown>) {
      for (const listener of listeners.get(type) ?? []) listener(event);
    },
  };
  return win;
}

describe('selection click guard', () => {
  it('suppresses clicks produced at the end of a mouse drag-selection', () => {
    let selected = '惠普z4g4';
    const win = createFakeWindow(() => selected);
    const cleanup = installSelectionClickGuard(win as unknown as Window);

    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    win.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 10, clientY: 20 });
    win.dispatch('click', { detail: 1, clientX: 48, clientY: 22, target: { tagName: 'DIV' }, preventDefault, stopPropagation });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);

    // Normal click without drag is never blocked even if unrelated text is selected.
    preventDefault.mockClear();
    stopPropagation.mockClear();
    win.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 100, clientY: 200 });
    win.dispatch('click', { detail: 1, clientX: 101, clientY: 200, target: { tagName: 'BUTTON' }, preventDefault, stopPropagation });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();

    // Keyboard activation (detail === 0) is never blocked.
    win.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 10, clientY: 20 });
    win.dispatch('click', { detail: 0, clientX: 80, clientY: 20, target: { tagName: 'BUTTON' }, preventDefault, stopPropagation });
    expect(preventDefault).not.toHaveBeenCalled();

    // Empty selection drag is never blocked.
    selected = '';
    win.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 10, clientY: 20 });
    win.dispatch('click', { detail: 1, clientX: 80, clientY: 20, target: { tagName: 'DIV' }, preventDefault, stopPropagation });
    expect(preventDefault).not.toHaveBeenCalled();

    cleanup();
  });

  it('uses high-contrast ::selection once and keeps workspace links selectable', () => {
    const css = readBundledCss(new URL('../src/styles.css', import.meta.url));
    const selectionBlocks = css.match(/::selection\s*\{[^}]*\}/g) ?? [];
    expect(selectionBlocks).toHaveLength(1);
    expect(selectionBlocks[0]).toContain('background: var(--accent)');
    expect(selectionBlocks[0]).toContain('color: var(--on-accent)');
    expect(css).toMatch(/\.zc-workspace-link\s*\{[^}]*user-select:\s*text/);
  });
});
