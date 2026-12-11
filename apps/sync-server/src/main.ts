import { isMainThread, workerData } from 'node:worker_threads';

// Signed updates must remain readable by deployed updaters that only accept
// server.mjs and maintenance.mjs. The server bundle doubles as the replay worker.
if (!isMainThread && (workerData?.zichanMaterializer === true || workerData?.zichanMaterializerPool === true)) {
  await import('./materializer-worker.js');
} else {
  await import('./server-main.js');
}
