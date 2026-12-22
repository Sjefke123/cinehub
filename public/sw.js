// Caches the app shell so the app opens (and downloaded films play) without a connection.
const CACHE = 'shell-v12';
const SHELL = ['/', '/app.css', '/js/main.js', '/js/ui.js', '/js/views.js', '/js/more.js', '/js/player.js', '/js/downloads.js', '/js/upscale.js', '/js/admin.js',
  '/vendor/hls.min.js', '/manifest.webmanifest', '/icons/icon.svg', '/icons/google.svg', '/icons/icon-192.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('/'))));
});
