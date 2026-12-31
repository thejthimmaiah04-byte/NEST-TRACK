/* Service worker — keeps the app's files so it opens offline, and sends waiting entries
   when the signal returns while the app is closed (Android). */
importScripts('js/send.js');
const KIND = /trial/i.test(self.location.pathname) ? 'trial-' : ''; // a trial copy never clears the live app's files
const CACHE = KIND + 'rbm-v204';
const ASSETS = [
  './',
  './index.html',
  './css/styles.css',
  './js/i18n.js',
  './js/core.js',
  './js/app.js',
  './js/send.js',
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

// Sends the entries that were waiting when the app was left. It only delivers: the app sends the same packages
// again when it opens, the Sheet recognises each by its ID, and the answer then settles them. Nothing can be saved twice.
const DB = 'rattrack-v1' + (KIND ? '.trial' : '');
function readDB(store, key) {
  return new Promise((res, rej) => {
    const q = indexedDB.open(DB); q.onerror = () => rej(q.error);
    q.onsuccess = () => { const db = q.result; try { const r = db.transaction(store, 'readonly').objectStore(store).get(key); r.onsuccess = () => { db.close(); res(r.result); }; r.onerror = () => { db.close(); rej(r.error); }; } catch (e) { db.close(); res(null); } };
  });
}
async function sendWaiting() {
  const w = JSON.parse(await readDB('state', 'wait') || 'null'), key = await readDB('keys', 'apiKey');
  if (!w || !key || !w.outbox.length) return 0;
  const m = w.meta; if (!m.scriptUrl || !(m.serverVersion >= 9) || !m.moved201 || !m.lastSync) return 0;
  for (let i = 0; i < w.outbox.length; i += 50) {
    const r = await fetch(m.scriptUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: await signed(key, { client: w.app, since: m.lastSync, gen: m.gen || 0, now: Date.now(), ops: w.outbox.slice(i, i + 50) }, Date.now() + (m.clock || 0)) });
    const d = await r.json(); if (d.error || d.busy || d.reload) throw new Error(d.error || 'try later'); // the phone's system tries again
  }
  return w.outbox.length;
}
self.addEventListener('sync', e => { if (e.tag === 'send') e.waitUntil(new Promise(r => setTimeout(r, 4000)).then(sendWaiting)); }); // the app itself goes first
