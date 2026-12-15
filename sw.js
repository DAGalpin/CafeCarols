const CACHE_NAME = 'cafe-carolers-web-v18';

const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './js/app.js',
  './js/musicTheory.js',
  './js/synth.js',
  './js/sf2Player.js',
  './js/searchEngine.js',
  './js/thumbBrowser.js',
  './js/paginationEngine.js',
  './js/wakeLock.js',
  './js/scoreEngine.js',
  './js/pianoKeyboard.js',
  './js/sheetViewer.js',
  './assets/logo.png',
  './assets/logo-192.png',
  './assets/logo-512.png',
  './assets/cafecarols_songbook.json',
  './assets/cafecarols_scores.json',
  './assets/grand_piano.sf2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Cache-first for same-origin static assets (including lazily fetched sheet music pages)
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((resp) => {
        if (resp && resp.status === 200) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return resp;
      });
    })
  );
});
