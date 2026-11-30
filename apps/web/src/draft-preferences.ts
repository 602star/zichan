import { accountLocalStorage } from './account-storage.js';

const KEY = 'zichan.restore-entry-draft.v1';
const CLOSE_KEY = 'zichan.entry-close-draft-behavior.v1';

export type EntryCloseDraftBehavior = 'ask' | 'discard' | 'keep';

export function readRestoreEntryDraft(): boolean {
  try { return accountLocalStorage.getItem(KEY) === 'true'; } catch { return false; }
}
export function writeRestoreEntryDraft(enabled: boolean): void {
  accountLocalStorage.setItem(KEY, String(enabled));
}

export function readEntryCloseDraftBehavior(): EntryCloseDraftBehavior {
  try {
    const raw = accountLocalStorage.getItem(CLOSE_KEY);
    return raw === 'discard' || raw === 'keep' ? raw : 'ask';
  } catch {
    return 'ask';
  }
}

export function writeEntryCloseDraftBehavior(behavior: EntryCloseDraftBehavior): void {
  accountLocalStorage.setItem(CLOSE_KEY, behavior);
}
