// sw.js: offline support. Caches the app's own files (including the sound model) on install,
// then serves them from the cache. It never contacts any other site.

const VERSION = 'bedside-v0.1.24';
const FILES = [
  './',
  'index.html',
  'app.css',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'icons/icon-512-maskable.png',
  'js/app.js',
  'js/pre-tf.js',
  'js/detector.js',
  'js/recorder.js',
  'js/capture-worklet.js',
  'js/night.js',
  'js/diagnose.js',
  'js/dsp.js',
  'js/db.js',
  'js/io.js',
  'js/stats.js',
  'js/sleep.js',
  'js/bands.js',
  'js/charts.js',
  'js/viewport.js',
  'js/dark.js',
  'vendor/tf.min.js',
  'model/yamnet/model.json',
  'model/yamnet/group1-shard1of4.bin',
  'model/yamnet/group1-shard2of4.bin',
  'model/yamnet/group1-shard3of4.bin',
  'model/yamnet/group1-shard4of4.bin',
  'model/yamnet/yamnet_class_map.csv',
];

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's own cache, and the version in the address gets past GitHub's delivery cache,
  // which can serve the old copy of a file for some minutes after a release. Each file is stored under its plain name.
  // If any file fails, the install fails and the phone keeps the version it has until the next try.
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(FILES.map((f) =>
    fetch(new Request(f + '?v=' + VERSION, { cache: 'reload' })).then((r) => {
      if (!r.ok) throw new Error(`${f}: ${r.status}`);
      return c.put(f, r);
    })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('bedside-') && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (e) => {
  if (e.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // never handle other sites
  if (url.pathname.includes('/tests/') || url.pathname.includes('/.private/')) return;
  // look only in this version's own cache, never in caches other pages on this origin may have made
  e.respondWith(
    caches.open(VERSION).then((c) => c.match(req, { ignoreSearch: true }).then((hit) => {
      if (hit) return hit;
      if (req.mode === 'navigate') return c.match('index.html').then((r) => r || fetch(req));
      return fetch(req);
    })),
  );
});
