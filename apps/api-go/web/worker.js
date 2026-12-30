// The Go service prepends the build ID and exact list of public shell paths.
// Switch future navigations only after the entire shell has been verified.
const prefix = "nodeira-shell-";
const cacheName = prefix + build;

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const results = await Promise.allSettled(paths.map(async path => {
      const response = await fetch(path,{cache:"no-store",credentials:"omit",redirect:"error"});
      if (!response.ok || response.headers.get("X-Nodeira-Build") !== build)
        throw Error("Incomplete browser update");
      await cache.put(path,response);
    }));
    const failed = results.find(r=>r.status==="rejected");
    if (failed) {
      // Wait for every put before removing the incomplete build.
      await caches.delete(cacheName);
      throw failed.reason;
    }
    // Open tabs keep their in-memory editors. Never navigate a client on
    // its behalf, even when it is running an older version of the app.
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
    }
  })());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("Authorization")) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !paths.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(url.pathname) ?? fetch(request);
  })());
});
