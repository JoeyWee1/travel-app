// Makes the app open offline and serves saved photos. Bump CACHE whenever app files change.
// Data comes from GitHub (app.js keeps the last copy), saved map tiles are read by offline.js.
//
// The expenses and miles apps live on the same site and share this cache storage, so only
// ever delete caches that start with this app's own prefix.
const CACHE = 'travel-v20';
const PHOTOS = 'travel-photos';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'core.js', 'github.js', 'sheets.js', 'offline.js', 'offline-style.js', 'world.json', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'vendor/markercluster/leaflet.markercluster.js', 'vendor/markercluster/MarkerCluster.css', 'vendor/markercluster/MarkerCluster.Default.css',
  'vendor/maplibre/maplibre-gl.mjs', 'vendor/maplibre/maplibre-gl-worker.mjs', 'vendor/maplibre/leaflet-maplibre-gl.js'];
const WAIT_MS = 3000; // on a weak signal, open the stored copy rather than hang
let weakUntil = 0; // after one slow file, don't wait again for each of the others

const fillShell = () => caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'no-cache' }))));

self.addEventListener('install', (e) => {
  e.waitUntil(fillShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => /^travel-v\d+$/.test(k) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Something else on the site may have cleared the stored app; put it back while online.
async function repairShell() {
  const c = await caches.open(CACHE);
  if ((await c.keys()).length < SHELL.length) await fillShell();
}

// The stored files always belong to one version: they are written together at install and never
// one by one, so an offline start can't mix old and new code.
async function stored(req) {
  const c = await caches.open(CACHE);
  return (await c.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? c.match('index.html') : undefined);
}

// Network first for the app files (so updates show up), stored copy when offline or slow.
async function appFile(req) {
  if (Date.now() < weakUntil) { const hit = await stored(req); if (hit) return hit; }
  const net = fetch(req, { cache: 'no-cache' });
  net.catch(() => {});
  let timer;
  const slow = new Promise((res) => { timer = setTimeout(res, WAIT_MS); });
  try {
    const r = await Promise.race([net, slow]);
    if (r && r.status < 500) return r;
    if (!r) weakUntil = Date.now() + 20000;
  } catch { /* offline */ } finally { clearTimeout(timer); }
  return (await stored(req)) || net;
}

async function photo(req) {
  const hit = await caches.open(PHOTOS).then((c) => c.match(req.url));
  if (!hit) return fetch(req);
  if (hit.type !== 'opaque') return hit;
  // A copy we weren't allowed to look inside might be an error page, so prefer the live one.
  return fetch(req).catch(() => hit);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    if (!url.pathname.startsWith(new URL(self.registration.scope).pathname)) return;
    e.respondWith(appFile(req));
    if (req.mode === 'navigate') e.waitUntil(repairShell().catch(() => {}));
  } else if (req.destination === 'image' && url.hostname !== 'tile.openstreetmap.org') {
    e.respondWith(photo(req));
  }
});
