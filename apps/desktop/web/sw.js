// Generated per build: the hash of every file, then each file with its SHA-256.
const CACHE = 'frilday-__VERSION__';
const FILES = __FILES__;

async function download([file, expected]) {
  const response = await fetch(new Request(file, { cache: 'reload' }));
  const body = await response.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', body);
  const actual = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  // A host can answer with another file, for example its start page for one that
  // is missing while a new version is being published.
  if (!response.ok || actual !== expected) throw new Error(`${file} is not from this version`);
  // The body is already decoded. A new response also forgets a redirect, such as
  // /index.html to /, which browsers refuse as the answer to opening the app.
  const headers = new Headers(response.headers);
  headers.delete('Content-Encoding');
  headers.delete('Content-Length');
  return [file, new Response(body, { headers })];
}

self.addEventListener('install', (event) => {
  // All or nothing: a partly downloaded version never becomes usable.
  event.waitUntil(
    Promise.all(FILES.map(download)).then(async (downloads) => {
      const cache = await caches.open(CACHE);
      await Promise.all(downloads.map(([file, response]) => cache.put(file, response)));
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name.startsWith('frilday-') && name !== CACHE)
            .map((name) => caches.delete(name)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'activate') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const key = request.mode === 'navigate' ? './index.html' : request;
      return (await cache.match(key, { ignoreSearch: true })) ?? fetch(request);
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients
      .matchAll({ type: 'window' })
      .then((clients) => (clients[0] ? clients[0].focus() : self.clients.openWindow('./'))),
  );
});
