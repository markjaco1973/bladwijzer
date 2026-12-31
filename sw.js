/* Service worker: houdt de app zelf op de telefoon, zodat hij ook offline opent.
   Boeken zelf staan in IndexedDB, niet hier.
   Online: altijd eerst de nieuwste versie van de server (dus updates komen direct door).
   Offline of traag netwerk: de bewaarde versie. */
const CACHE = 'bladwijzer-v9';
const ASSETS = [
  './', 'index.html', 'css/app.css',
  'js/config.js', 'js/store.js', 'js/drive.js', 'js/speech.js', 'js/tts.js', 'js/app.js',
  'vendor/jszip.min.js', 'vendor/epub.min.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', e => {
  // cache: 'reload' = langs de browsercache heen, zodat we nooit een oude kopie opslaan
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(networkFirst(req));
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const fromNet = fetch(req, { cache: 'no-cache' }).then(res => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  });
  // geef het netwerk 4 seconden; daarna (of offline) de bewaarde versie
  const timeout = new Promise(resolve => setTimeout(resolve, 4000));
  try {
    const res = await Promise.race([fromNet, timeout]);
    if (res) return res;
  } catch (_) { /* offline */ }
  const hit = await cache.match(req, { ignoreSearch: true });
  return hit || fromNet;
}
