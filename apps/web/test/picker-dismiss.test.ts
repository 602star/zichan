import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { shouldClosePickerOnBlur } from '../src/ui/picker-dismiss.js';

describe('Safari-safe picker blur dismiss', () => {
  it('keeps the picker open when focus moves inside the picker', () => {
    expect(shouldClosePickerOnBlur(true, true, false)).toBe(false);
    expect(shouldClosePickerOnBlur(true, true, true)).toBe(false);
  });

  it('keeps the picker open on Safari button taps where relatedTarget is null during internal interaction', () => {
    expect(shouldClosePickerOnBlur(false, false, true)).toBe(false);
  });

  it('closes the picker when focus moves to an outside element or blurs without internal interaction', () => {
    expect(shouldClosePickerOnBlur(false, true, false)).toBe(true);
    expect(shouldClosePickerOnBlur(false, true, true)).toBe(true);
    expect(shouldClosePickerOnBlur(false, false, false)).toBe(true);
  });

  it('wires PayeePicker, TagPicker, and LocationPicker with click reopen and dismiss protection', () => {
    const payeeSource = readFileSync(new URL('../src/ui/PayeePicker.tsx', import.meta.url), 'utf8');
    const tagSource = readFileSync(new URL('../src/ui/TagPicker.tsx', import.meta.url), 'utf8');
    const locationSource = readFileSync(new URL('../src/ui/LocationPicker.tsx', import.meta.url), 'utf8');
    for (const source of [payeeSource, tagSource, locationSource]) {
      expect(source).toContain('usePickerDismiss(');
      expect(source).toContain('onPointerDownCapture={dismiss.onPointerDownCapture}');
      expect(source).toContain('onTouchStartCapture={dismiss.onTouchStartCapture}');
      expect(source).toContain('onClick={() => setOpen(true)}');
    }
    expect(payeeSource).toContain('onMouseDown={dismiss.onSuggestionsMouseDown}');
    expect(locationSource).toContain('onMouseDown={dismiss.onSuggestionsMouseDown}');
    expect(payeeSource).toContain('<ActionSheet');
    expect(tagSource).toContain('<ActionSheet');
  });
});
