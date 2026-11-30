import { useEffect } from 'react';

export interface BodyScrollTarget {
  style: {
    overflow: string;
  };
}

interface ScrollLockState {
  count: number;
  previousOverflow: string;
}

const scrollLocks = new WeakMap<BodyScrollTarget, ScrollLockState>();

/**
 * Lock one scroll target until every overlapping owner has released it.
 * The release callback is idempotent so React cleanup order cannot leave the
 * page permanently locked when nested dialogs unmount together.
 */
export function acquireBodyScrollLock(target: BodyScrollTarget): () => void {
  let state = scrollLocks.get(target);
  if (!state) {
    state = {
      count: 0,
      previousOverflow: target.style.overflow,
    };
    scrollLocks.set(target, state);
  }
  state.count += 1;
  target.style.overflow = 'hidden';

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = scrollLocks.get(target);
    if (!current) return;
    current.count -= 1;
    if (current.count > 0) return;
    target.style.overflow = current.previousOverflow;
    scrollLocks.delete(target);
  };
}

export interface ScrollLockDocument {
  scrollingElement?: Element | null;
  documentElement: BodyScrollTarget;
  body: BodyScrollTarget;
}

/**
 * Resolve the single viewport scroll container to lock.
 * Locking both `<html>` and `<body>` with `overflow: hidden` turns `<body>`
 * into a nested scroll container at `scrollTop = 0`, which snaps every
 * `position: sticky` ancestor (`.zc-sidebar`, `.zc-app-header`, etc.) back to
 * the top of the document and leaves a cut-off gap whenever the page is
 * scrolled before a dialog opens.
 */
export function resolveScrollLockTarget(doc: ScrollLockDocument): BodyScrollTarget {
  const scroller = doc.scrollingElement;
  if (scroller && 'style' in scroller) {
    return scroller as unknown as BodyScrollTarget;
  }
  return doc.documentElement ?? doc.body;
}

export function useBodyScrollLock(active = true): void {
  useEffect(() => {
    if (!active) return undefined;
    return acquireBodyScrollLock(resolveScrollLockTarget(document));
  }, [active]);
}
