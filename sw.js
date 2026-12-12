/* Service worker: houdt de app zelf op de telefoon, zodat hij ook offline opent.
   Boeken zelf staan in IndexedDB, niet hier. */
const CACHE = 'bladwijzer-v1';
const ASSETS = [
  './', 'index.html', 'css/app.css',
  'js/config.js', 'js/store.js', 'js/drive.js', 'js/app.js',
  'vendor/jszip.min.js', 'vendor/epub.min.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* Eerst uit de cache (snel + offline), op de achtergrond verversen voor de volgende keer. */
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async cache => {
      const hit = await cache.match(req, { ignoreSearch: true });
      const net = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    })
  );
});
