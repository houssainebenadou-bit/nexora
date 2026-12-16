/* NEXORA service worker.
 *
 * Strategy:
 * - API and auth requests: NETWORK ONLY. Responses (and any token-bearing
 *   traffic) are never cached, so business data is never served stale or
 *   leaked from a shared cache.
 * - Navigations: network-first, falling back to the cached app shell, then
 *   to the offline page.
 * - Static assets (JS/CSS/fonts/icons/manifest): stale-while-revalidate.
 * Offline business data (catalogue cache + sync queue) lives in IndexedDB
 * (app/lib/offline.ts), never in this cache, and tokens are never stored.
 */
const CACHE = "nexora-shell-v2";
const SHELL = ["/", "/offline.html", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

function isApiRequest(url) {
  // Same-origin /api/* and the API origin used in local/Docker setups.
  return (
    url.pathname.startsWith("/api/") ||
    url.pathname.includes("/auth/") ||
    url.port === "4000"
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return; // mutations: network only, untouched

  const url = new URL(request.url);
  if (isApiRequest(url)) return; // network only: never cache API/auth data

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put("/", copy)).catch(() => {});
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE);
          return (await cache.match("/")) || (await cache.match("/offline.html"));
        }),
    );
    return;
  }

  if (url.origin !== self.location.origin) return; // e.g. Google Fonts: let the browser handle it

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      const network = fetch(request)
        .then((response) => {
          if (response.ok) cache.put(request, response.clone()).catch(() => {});
          return response;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});
