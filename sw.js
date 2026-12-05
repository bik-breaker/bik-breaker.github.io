// bik-breaker offline shell. Bump VERSION on every change, or the phone keeps the old copy.
// The API is never cached: every cross-origin request (the laptop) is left alone.
const VERSION = 'breaker-shell-v3';                               // app.js BUILD carries the same string: bump both together
const SHELL = ['./', 'index.html', 'app.js', 'app.css', 'manifest.webmanifest', 'visor.webp',
  'icon-192.png', 'icon-512.png', 'maskable-192.png', 'maskable-512.png', 'badge-96.png', 'favicon.png', 'apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(async cache => {
    for (const path of SHELL){                                     // all or nothing: one bad file fails the install
      const r = await fetch(path, { cache: 'reload' });
      if (!r.ok) throw new Error(`${path} ${r.status}`);
      await cache.put(path, r);
    }
  }).then(() => self.skipWaiting()));                              // take over at once; the page's version pill offers the reload
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('breaker-shell-') && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const PRACTICE = ['127.0.0.1', 'localhost'].includes(location.hostname);   // the Mac's practice laptop: always fresh files

self.addEventListener('fetch', e => {
  if (PRACTICE) return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET' || url.pathname.includes('/api/') || url.pathname.startsWith('/dev/')) return;
  e.respondWith(caches.open(VERSION).then(async cache => {
    const hit = await cache.match(e.request, { ignoreSearch: true }) || (e.request.mode === 'navigate' && await cache.match('index.html'));
    return hit || fetch(e.request);
  }));
});

self.addEventListener('message', e => {
  if (e.data?.type === 'VERSION') (e.ports[0] || e.source)?.postMessage({ type: 'VERSION', version: VERSION });   // the stamp that can't lie
  if (e.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => new URL(c.url).origin === location.origin);
    return open ? open.focus() : self.clients.openWindow('./');
  }));
});
