// Offline support: cache the app and its data after the first visit.
const CACHE = 'night-sky-v1';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'js/app.js', 'js/astro.js', 'js/render.js', 'js/overlay.js',
  'js/data.js', 'js/wmm.js', 'js/tz.js', 'js/horizon.js', 'data/stars-a.csv', 'data/stars-b.csv', 'data/constellations.json',
  'data/bounds.json', 'data/dso.json', 'img/milkyway.jpg', 'img/moon.jpg', 'icons/icon-192.png', 'icons/icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request).then(hit => {
    const net = fetch(e.request).then(res => {
      if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => hit);
    return hit || net;
  }));
});
