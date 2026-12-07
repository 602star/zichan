import { withSharedBrowserTaskLock } from './db/shared-browser-driver.js';

let syncTail: Promise<unknown> = Promise.resolve();
let attachmentTail: Promise<unknown> = Promise.resolve();

/** Serialize commit synchronization in this document. */
export function withSyncLock<T>(operation: () => Promise<T>): Promise<T> {
  const run = () => withSharedBrowserTaskLock('sync', operation);
  const task = syncTail.then(run, run);
  syncTail = task.catch(() => undefined);
  return task;
}

/** Serialize attachment transfers separately so large uploads cannot block commit sync. */
export function withAttachmentSyncLock<T>(operation: () => Promise<T>): Promise<T> {
  const run = () => withSharedBrowserTaskLock('attachment-sync', operation);
  const task = attachmentTail.then(run, run);
  attachmentTail = task.catch(() => undefined);
  return task;
}
