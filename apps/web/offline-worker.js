/* Public application resources only. Account APIs and user files never enter Cache Storage. */
const scope = self.registration.scope;
const prefix = `zichan-shell:${new URL(scope).pathname}:`;
const cacheName = `${prefix}__VERSION__`;
const urls = __ASSETS__.map((name) => new URL(name, scope).href);
const assets = new Set(urls);
const shell = new URL('index.html', scope).href;
const assetPath = new URL('assets/', scope).pathname;
const ocrPrefix = `zichan-ocr:${new URL(scope).pathname}:`;
const ocrCacheName = `${ocrPrefix}__OCR_VERSION__`;
const ocrAssets = new Set(__OCR_ASSETS__.map((name) => new URL(name, scope).href));
const entryPaths = new Set([new URL(scope).pathname, new URL(shell).pathname]);
async function supportsInPlaceUpdate(worker) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timeout = setTimeout(() => { channel.port1.close(); resolve(false); }, 500);
    channel.port1.onmessage = (event) => {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(event.data === true);
    };
    try {
      worker.postMessage({ type: 'ZICHAN_UPDATE_PROTOCOL' }, [channel.port2]);
    } catch {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(false);
    }
  });
}
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const existingKeys = (await caches.keys()).filter((key) => key.startsWith(prefix) && key !== cacheName);
    const existingCaches = await Promise.all(existingKeys.map((key) => caches.open(key)));
    // Reuse unchanged content-hashed assets from existing caches or HTTP cache,
    // and bound concurrency so background precaching does not saturate mobile connections.
    let cursor = 0;
    const workerCount = Math.min(4, urls.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (cursor < urls.length) {
        const url = urls[cursor++];
        const isHashedAsset = new URL(url).pathname.startsWith(assetPath);
        let reused = false;
        if (isHashedAsset) {
          for (const prev of existingCaches) {
            const hit = await prev.match(url);
            if (hit) { await cache.put(url, hit.clone()); reused = true; break; }
          }
        }
        if (reused) continue;
        const req = new Request(url, { cache: isHashedAsset ? 'default' : 'reload', credentials: 'omit' });
        const res = await fetch(req);
        if (!res.ok) throw new Error(`Failed to precache ${url}: ${res.status}`);
        await cache.put(url, res);
      }
    }));
    // The old worker has no update button. Activate this migration release so
    // those pages can get the new UI with one ordinary refresh.
    if (self.registration.active && !(await supportsInPlaceUpdate(self.registration.active))) await self.skipWaiting();
  })());
});
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
async function clientVersion(client) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timeout = setTimeout(() => { channel.port1.close(); resolve(null); }, 1000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(typeof event.data === 'string' ? event.data : null);
    };
    try {
      client.postMessage({ type: 'ZICHAN_SHELL_VERSION_REQUEST' }, [channel.port2]);
    } catch {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(null);
    }
  });
}
async function pruneUnusedCaches() {
  // The active worker must never delete a release being installed or waiting.
  if (self.registration.installing || self.registration.waiting) return;
  const candidates = (await caches.keys()).filter((key) => key.startsWith(prefix) && key !== cacheName);
  const clients = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .filter((client) => client.url.startsWith(scope));
  const versions = await Promise.all(clients.map(clientVersion));
  // An older page may not understand the version request. Keep its resources.
  if (versions.some((version) => !version) || self.registration.installing || self.registration.waiting) return;
  const needed = new Set([cacheName, ...versions.map((version) => `${prefix}${version}`)]);
  for (const key of candidates) if (!needed.has(key)) await caches.delete(key);
}
self.addEventListener('message', (event) => {
  if (event.data?.type === 'ZICHAN_UPDATE_PROTOCOL') {
    event.ports[0]?.postMessage(true);
  } else if (event.data?.type === 'ZICHAN_SKIP_WAITING') {
    event.waitUntil(self.skipWaiting());
  } else if (event.data?.type === 'ZICHAN_PRUNE_CACHES') {
    event.waitUntil(pruneUnusedCaches());
  }
});
self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== new URL(scope).origin || /\/(api|admin)(\/|$)/.test(url.pathname)) return;
  if (request.mode === 'navigate' && entryPaths.has(url.pathname)) {
    event.respondWith((async () => (await (await caches.open(cacheName)).match(shell)) || fetch(request))());
  } else if (ocrAssets.has(request.url)) {
    event.respondWith((async () => {
      if (request.cache === 'reload' || request.cache === 'no-cache') return fetch(request);
      const cached = await (await caches.open(ocrCacheName)).match(request);
      if (cached) return cached;
      return fetch(request);
    })());
  } else if (assets.has(request.url)) {
    event.respondWith((async () => (await (await caches.open(cacheName)).match(request)) || fetch(request))());
  } else if (url.pathname.startsWith(assetPath)) {
    event.respondWith((async () => {
      const current = await caches.open(cacheName);
      const currentHit = await current.match(request);
      if (currentHit) return currentHit;
      for (const key of await caches.keys()) {
        if (!key.startsWith(prefix) || key === cacheName) continue;
        const cached = await (await caches.open(key)).match(request);
        if (cached) return cached;
      }
      const res = await fetch(request);
      if (res.ok) await current.put(request, res.clone());
      return res;
    })());
  }
});
