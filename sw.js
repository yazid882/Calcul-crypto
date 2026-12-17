// Calcul-crypto service worker — offline cache of the app shell.
const CACHE = 'calcul-crypto-v2';
const ASSETS = [
  './', './index.html', './css/style.css',
  './js/app.js', './js/calc.js', './js/db.js', './js/i18n.js', './js/platform.js', './js/api.js',
  './manifest.webmanifest', './icons/icon.svg',
];
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  // Live prices must never come from cache.
  if (['api.coingecko.com','api.alternative.me','open.er-api.com'].includes(new URL(event.request.url).hostname)) return;
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request)),
  );
});
