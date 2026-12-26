/* Service worker — caches the app shell so it opens offline.
   Data itself lives in localStorage; this only caches the static files. */
const KIND = /trial/i.test(self.location.pathname) ? 'trial-' : ''; // a trial copy never clears the live app's files
const CACHE = KIND + 'rbm-v202';
const ASSETS = [
  './',
  './index.html',
  './css/styles.css',
  './js/i18n.js',
  './js/core.js',
  './js/app.js',
  './js/sync.js',
  './js/flows.js',
  './js/insights.js',
  './manifest.webmanifest',
  './RODENT APP LOGO.jpg',
  './icons/icon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k.startsWith(KIND + 'rbm-')).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  // Never cache the Apps Script sync calls or any cross-origin POST.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;

  // Files come only from this version's cache, so old and new code are never mixed.
  // A release changes CACHE (tools/build.js checks it); the new set is downloaded whole, then takes over.
  e.respondWith(caches.open(CACHE).then(c => c.match(req, { ignoreSearch: true })).then(hit => hit || fetch(req)));
});
