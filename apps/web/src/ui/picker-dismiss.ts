import { useEffect, useRef, type FocusEvent, type MouseEvent, type RefObject } from 'react';

/**
 * In macOS and iOS Safari (WebKit), clicking or tapping a `<button>` inside a
 * combobox popover does not transfer focus to the button, so the `<input>`
 * blurs with `relatedTarget === null` before `click` fires. Keep the popover
 * open while a pointer/touch interaction started inside the picker.
 */
export function shouldClosePickerOnBlur(
  containsRelatedTarget: boolean,
  hasRelatedTarget: boolean,
  interactingInside: boolean,
): boolean {
  if (containsRelatedTarget) return false;
  if (!hasRelatedTarget && interactingInside) return false;
  return true;
}

export function usePickerDismiss(
  open: boolean,
  onClose: () => void,
): {
  rootRef: RefObject<HTMLDivElement>;
  onPointerDownCapture: () => void;
  onTouchStartCapture: () => void;
  onBlur: (event: FocusEvent<HTMLDivElement>) => void;
  onSuggestionsMouseDown: (event: MouseEvent<HTMLElement>) => void;
} {
  const rootRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const interactingInside = useRef(false);
  const resetTimer = useRef<number | null>(null);

  const clearResetTimer = () => {
    if (resetTimer.current !== null) {
      window.clearTimeout(resetTimer.current);
      resetTimer.current = null;
    }
  };

  const markInteractingInside = () => {
    interactingInside.current = true;
    clearResetTimer();
    resetTimer.current = window.setTimeout(() => {
      interactingInside.current = false;
      resetTimer.current = null;
    }, 300);
  };

  useEffect(() => clearResetTimer, []);

  useEffect(() => {
    if (!open) {
      interactingInside.current = false;
      clearResetTimer();
      return;
    }
    const onOutsideInteraction = (event: Event) => {
      const target = event.target as Node | null;
      if (target && rootRef.current?.contains(target)) return;
      interactingInside.current = false;
      clearResetTimer();
      onCloseRef.current();
    };
    document.addEventListener('pointerdown', onOutsideInteraction, true);
    document.addEventListener('touchstart', onOutsideInteraction, true);
    return () => {
      document.removeEventListener('pointerdown', onOutsideInteraction, true);
      document.removeEventListener('touchstart', onOutsideInteraction, true);
    };
  }, [open]);

  return {
    rootRef,
    onPointerDownCapture: markInteractingInside,
    onTouchStartCapture: markInteractingInside,
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      const related = event.relatedTarget as Node | null;
      const containsRelated = Boolean(related && event.currentTarget.contains(related));
      if (shouldClosePickerOnBlur(containsRelated, Boolean(related), interactingInside.current)) {
        onCloseRef.current();
      }
    },
    onSuggestionsMouseDown: (event: MouseEvent<HTMLElement>) => {
      // On touch devices, allow the input to blur so tapping browse/filter controls
      // dismisses the soft keyboard while `interactingInside` keeps the panel open.
      if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches) return;
      // Prevent desktop Safari from blurring the combobox input before click
      // when clicking buttons inside the suggestions panel.
      event.preventDefault();
    },
  };
}
