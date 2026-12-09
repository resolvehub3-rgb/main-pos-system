/**
 * Self-unregistering SamTill service worker cleanup stub.
 *
 * Browser PWA caching is disabled so stale app shells or JS modules never
 * intercept network requests or serve outdated login/runtime-config logic.
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const names = await caches.keys();
        await Promise.all(names.map((name) => caches.delete(name)));
      } catch {
        // Ignore CacheStorage errors
      }
      try {
        await self.registration.unregister();
      } catch {
        // Ignore unregister errors
      }
    })(),
  );
});
