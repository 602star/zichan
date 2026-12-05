import { describe, expect, it, vi } from 'vitest';
import { installDesktopShortcuts, isEditableTarget } from '../src/ui/keyboard-shortcuts.js';

function fakeEnv() {
  const listeners = new Map<string, ((event: KeyboardEvent) => void)[]>();
  const win = {
    addEventListener: (type: string, fn: (event: KeyboardEvent) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    removeEventListener: (type: string, fn: (event: KeyboardEvent) => void) => {
      listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== fn));
    },
  } as unknown as Window;

  const focus = vi.fn();
  const select = vi.fn();
  let modalOpen = false;
  let hasSearch = true;
  const searchInput = {
    disabled: false,
    readOnly: false,
    closest: () => null,
    offsetParent: {},
    focus,
    select,
  };
  const doc = {
    querySelector: (selector: string) => (modalOpen && selector.includes('dialog') ? {} : null),
    querySelectorAll: () => (hasSearch ? [searchInput] : []),
  } as unknown as Document;

  const fire = (init: Partial<KeyboardEvent> & { key: string; target?: unknown }) => {
    const preventDefault = vi.fn();
    const event = {
      defaultPrevented: false,
      isComposing: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: { tagName: 'BODY', closest: () => null, getAttribute: () => null },
      preventDefault,
      ...init,
    } as unknown as KeyboardEvent;
    for (const fn of listeners.get('keydown') ?? []) fn(event);
    return { preventDefault };
  };

  return {
    win,
    doc,
    focus,
    select,
    fire,
    setModalOpen: (v: boolean) => { modalOpen = v; },
    setHasSearch: (v: boolean) => { hasSearch = v; },
  };
}

describe('desktop keyboard shortcuts', () => {
  it('focuses page search on / and triggers quick transaction on n', () => {
    const env = fakeEnv();
    const onQuick = vi.fn();
    const dispose = installDesktopShortcuts({ onQuickTransaction: onQuick, win: env.win, doc: env.doc });

    const slash = env.fire({ key: '/' });
    expect(slash.preventDefault).toHaveBeenCalledOnce();
    expect(env.focus).toHaveBeenCalledOnce();
    expect(env.select).toHaveBeenCalledOnce();

    const n = env.fire({ key: 'n' });
    expect(n.preventDefault).toHaveBeenCalledOnce();
    expect(onQuick).toHaveBeenCalledOnce();

    dispose();
    env.fire({ key: 'n' });
    expect(onQuick).toHaveBeenCalledOnce();
  });

  it('ignores shortcuts while editing fields, holding modifiers, or when a modal dialog is open', () => {
    const env = fakeEnv();
    const onQuick = vi.fn();
    installDesktopShortcuts({ onQuickTransaction: onQuick, win: env.win, doc: env.doc });

    expect(isEditableTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', getAttribute: () => 'spinbutton' } as unknown as EventTarget)).toBe(true);

    env.fire({ key: 'n', target: { tagName: 'INPUT' } });
    env.fire({ key: 'n', ctrlKey: true });
    env.fire({ key: 'n', metaKey: true });
    env.setModalOpen(true);
    env.fire({ key: 'n' });
    env.fire({ key: '/' });
    expect(onQuick).not.toHaveBeenCalled();
    expect(env.focus).not.toHaveBeenCalled();
  });
});
