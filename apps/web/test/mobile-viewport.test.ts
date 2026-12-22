import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMobileViewportSync } from '../src/ui/mobile-viewport.js';

type Listener = () => void;

class FakeTarget {
  private listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, fn: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: Listener) {
    this.listeners.get(type)?.delete(fn);
  }
  emit(type: string) {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
  count(type: string) {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function createRoot() {
  const props = new Map<string, string>();
  const attrs = new Map<string, string>();
  return {
    props,
    attrs,
    style: {
      setProperty: (k: string, v: string) => props.set(k, v),
      removeProperty: (k: string) => props.delete(k)
    },
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    removeAttribute: (k: string) => attrs.delete(k)
  };
}

describe('mobile viewport sync', () => {
  let root: ReturnType<typeof createRoot>;
  let win: FakeTarget & Record<string, unknown>;
  let doc: FakeTarget & Record<string, unknown>;
  let vv: FakeTarget & { height: number; offsetTop: number };

  beforeEach(() => {
    vi.useFakeTimers();
    root = createRoot();
    vv = Object.assign(new FakeTarget(), { height: 800, offsetTop: 0 });
    win = Object.assign(new FakeTarget(), {
      innerWidth: 390,
      innerHeight: 800,
      visualViewport: vv,
      matchMedia: () => ({ matches: true })
    });
    doc = Object.assign(new FakeTarget(), {
      documentElement: root,
      activeElement: null as unknown
    });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('Element', class {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function focusInput(matches: boolean) {
    const ElementCtor = (globalThis as { Element: new () => object }).Element;
    doc.activeElement = Object.assign(new ElementCtor(), { matches: () => matches });
    doc.emit('focusin');
  }

  it('publishes the visual viewport height and offset', () => {
    installMobileViewportSync();
    expect(root.props.get('--zc-vvh')).toBe('800px');
    expect(root.props.get('--zc-vv-top')).toBe('0px');

    vv.height = 500.4;
    vv.offsetTop = 12.2;
    vv.emit('resize');
    expect(root.props.get('--zc-vvh')).toBe('500px');
    expect(root.props.get('--zc-vv-top')).toBe('12px');
  });

  it('flags the keyboard only when an editable control is focused and the viewport shrinks', () => {
    installMobileViewportSync();

    vv.height = 480;
    vv.emit('resize');
    expect(root.attrs.has('data-keyboard-open')).toBe(false);

    focusInput(true);
    expect(root.attrs.get('data-keyboard-open')).toBe('true');

    focusInput(false);
    expect(root.attrs.has('data-keyboard-open')).toBe(false);
  });

  it('ignores small viewport changes such as browser chrome', () => {
    installMobileViewportSync();
    vv.height = 740;
    focusInput(true);
    expect(root.attrs.has('data-keyboard-open')).toBe(false);
  });

  it('removes listeners and injected state on cleanup', () => {
    const dispose = installMobileViewportSync();
    vv.height = 480;
    focusInput(true);
    dispose();

    expect(root.props.size).toBe(0);
    expect(root.attrs.size).toBe(0);
    expect(vv.count('resize')).toBe(0);
    expect(win.count('resize')).toBe(0);
    expect(doc.count('focusin')).toBe(0);
    expect(doc.count('focusout')).toBe(0);
  });

  it('publishes keyboard inset and scrolls occluded focused inputs into view', () => {
    installMobileViewportSync();
    expect(root.props.get('--zc-keyboard-inset')).toBe('0px');

    const ElementCtor = (globalThis as { Element: new () => object }).Element;
    const scrollIntoView = vi.fn();
    doc.activeElement = Object.assign(new ElementCtor(), {
      matches: () => true,
      getBoundingClientRect: () => ({ top: 460, bottom: 504 }),
      scrollIntoView,
    });
    vv.height = 480;
    vv.emit('resize');
    expect(root.props.get('--zc-keyboard-inset')).toBe('320px');

    vi.advanceTimersByTime(150);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });

    // An input already above the keyboard safe area does not trigger extra scrolling.
    scrollIntoView.mockClear();
    doc.activeElement = Object.assign(new ElementCtor(), {
      matches: () => true,
      getBoundingClientRect: () => ({ top: 120, bottom: 164 }),
      scrollIntoView,
    });
    doc.emit('focusin');
    vi.advanceTimersByTime(250);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it('keeps keyboard-open active on Android resizes-content and reclaims small bottom-bar viewport gaps', () => {
    installMobileViewportSync();
    // Simulate Android Chrome/Edge where opening the soft keyboard shrinks both
    // innerHeight and visualViewport.height below innerWidth in portrait, with
    // visualViewport.height lagging ~30px behind innerHeight near the bottom URL bar.
    win.innerHeight = 380;
    vv.height = 350;
    focusInput(true);
    expect(root.attrs.get('data-keyboard-open')).toBe('true');
    expect(root.props.get('--zc-vvh')).toBe('380px');
    expect(root.props.get('--zc-keyboard-inset')).toBe('420px');

    // A genuine rotation changes innerWidth and resets the baseline height.
    win.innerWidth = 800;
    win.innerHeight = 390;
    vv.height = 390;
    win.emit('resize');
    expect(root.attrs.has('data-keyboard-open')).toBe(false);
    expect(root.props.get('--zc-keyboard-inset')).toBe('0px');
  });
});
