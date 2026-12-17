// Keeps the app openable offline. Own files: newest from the network, cached copy as fallback.
const CACHE = 'peso-3a001b1d';
const SHELL = ['./', 'index.html', 'style.css', 'boot.js', 'app.js', 'firebase.js', 'firebase-config.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js', 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js', 'https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  const own = url.origin === location.origin && !url.pathname.startsWith('/__/');
  const fixed = (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) || url.hostname.startsWith('fonts.');
  if (!own && !fixed) return;
  const save = r => { if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); } return r; };
  e.respondWith(fixed
    ? caches.match(e.request).then(hit => hit || fetch(e.request).then(save))
    : fetch(e.request, {cache: 'no-cache'}).then(save).catch(() => caches.match(e.request, {ignoreSearch: true})));
});
