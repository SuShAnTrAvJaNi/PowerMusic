/*
 * PowerMusic service worker.
 *
 * Cache-first for same-origin resources inside the app scope. The precache list and build id
 * are injected by scripts/gen-precache.mjs after `vite build`. The placeholders below keep this
 * file valid JavaScript during development, where it is never registered.
 */

const PRECACHE_URLS = /*@precache*/ [];
const BUILD_ID = /*@build-id*/ 'dev';

const CACHE_PREFIX = 'powermusic-';
const CACHE_NAME = `${CACHE_PREFIX}${BUILD_ID}`;

// sw.js sits at the root of the app scope, so its own directory is the scope.
const SCOPE = new URL('./', self.location.href);
const INDEX_URL = new URL('index.html', SCOPE).href;

self.addEventListener('install', (event) => {
  event.waitUntil(precache());
});

async function precache() {
  const cache = await caches.open(CACHE_NAME);
  const requests = PRECACHE_URLS.map(
    (path) => new Request(new URL(path, SCOPE).href, { cache: 'reload' }),
  );
  await cache.addAll(requests);
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

// The page posts SKIP_WAITING when the user chooses to apply an update.
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Never proxy cross-origin traffic. The app makes no external runtime requests.
  if (url.origin !== self.location.origin) return;
  if (!url.href.startsWith(SCOPE.href)) return;

  event.respondWith(cacheFirst(request));
});

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  const isNavigation = request.mode === 'navigate';
  const key = isNavigation ? INDEX_URL : request.url;

  const cached = await cache.match(key);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      await cache.put(key, response.clone());
    }
    return response;
  } catch (error) {
    if (isNavigation) {
      const shell = await cache.match(INDEX_URL);
      if (shell) return shell;
    }
    throw error;
  }
}
