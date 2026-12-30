// Saved offline maps and photos.
//
// Map tiles come from OpenFreeMap, which allows offline downloads started by the user of up to
// 3,000 tiles and 50 MB each with 4 requests at a time (openstreetmap.org's own tile server does
// not allow offline use, so the normal online map is never copied). Tiles live in IndexedDB.
// Photos live in the `travel-photos` cache, which sw.js reads.

import { offlineStyle } from './offline-style.js';

const TILEJSON = 'https://tiles.openfreemap.org/planet';
export const ATTRIBUTION = '<a href="https://openfreemap.org">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const PHOTOS = 'travel-photos';
export const MAX_TILES = 3000;
export const MAX_BYTES = 50e6;
export const MAX_PHOTOS = 300;
const PARALLEL = 4;
export const MAX_ZOOM = 14; // the most detailed tiles there are; closer views enlarge them

// ---------- storage ----------

let dbp = null;
function db() {
  dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('travel-offline', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('tiles'); r.result.createObjectStore('areas', { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => { dbp = null; rej(r.error); };
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const out = fn(t.objectStore(store));
    t.oncomplete = () => res(out?.result);
    t.onabort = t.onerror = () => rej(t.error || new Error('Storage error'));
  });
}
const getTile = (key) => tx('tiles', 'readonly', (s) => s.get(key));

let areas = [];
let saved = new Set(); // keys of the tiles on this device
export const list = () => areas;
export const hasTiles = () => saved.size > 0;
export async function init() {
  try {
    areas = (await tx('areas', 'readonly', (s) => s.getAll())) || [];
    saved = new Set(await tx('tiles', 'readonly', (s) => s.getAllKeys()));
  } catch { areas = []; saved = new Set(); }
}

// ---------- which tiles ----------

const tileX = (lng, z) => Math.floor(((lng + 180) / 360) * 2 ** z);
const tileY = (lat, z) => {
  const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180;
  return Math.min(2 ** z - 1, Math.max(0, Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z)));
};
const wrap = (x, z) => ((x % 2 ** z) + 2 ** z) % 2 ** z;

function boxTiles(b, z) {
  const x0 = tileX(b.west, z), x1 = Math.min(tileX(b.east, z), x0 + 2 ** z - 1);
  const y0 = tileY(b.north, z), y1 = tileY(b.south, z);
  return { count: (x1 - x0 + 1) * (y1 - y0 + 1), keys: function* keys() { for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) yield `${z}/${wrap(x, z)}/${y}`; } };
}
function around({ lat, lng }, km) {
  const dLat = km / 111.3, dLng = km / (111.3 * Math.max(0.1, Math.cos((lat * Math.PI) / 180)));
  return { west: lng - dLng, east: lng + dLng, south: lat - dLat, north: lat + dLat };
}

// Average download size of one tile at each zoom, for planning. Sampled from OpenFreeMap in
// December 2026 around saved places (which sit in towns) and in the country between them.
const AREA_KB = [49, 113, 424, 250, 170, 150, 100, 110, 85, 90, 60, 38, 35, 30, 65];
const PLACE_KB = [49, 113, 424, 250, 170, 160, 100, 125, 110, 125, 77, 51, 49, 47, 100];
const RADIUS_KM = (z) => (z >= 14 ? 3 : z >= 12 ? 6 : 15);

// Chooses the tiles for an area: the whole world in outline, the area itself as closely as the
// limits allow, then street level around each saved place in it.
export function plan({ bounds, points = [] }) {
  const maxKB = (MAX_BYTES * 0.9) / 1000;
  const keys = new Set();
  let kb = 0;
  const add = (set, more, z, size = AREA_KB) => { for (const k of more) if (!set.has(k)) { set.add(k); kb += size[z]; } };
  for (let z = 0; z <= 2; z++) add(keys, boxTiles({ west: -180, east: 179.999, north: 85, south: -85 }, z).keys(), z);
  const share = points.length ? 0.5 : 1;
  let areaZoom = 2;
  for (let z = 3; z <= MAX_ZOOM; z++) {
    const box = boxTiles(bounds, z);
    if (keys.size + box.count > MAX_TILES * share || kb + box.count * AREA_KB[z] > maxKB * share) {
      // A small area may still fit whole when it is only the places' share that is in the way.
      if (z < 12 || keys.size + box.count > MAX_TILES || kb + box.count * AREA_KB[z] > maxKB) break;
    }
    add(keys, box.keys(), z);
    areaZoom = z;
  }
  let placeZoom = areaZoom;
  if (points.length && areaZoom < MAX_ZOOM) {
    const base = keys, baseKb = kb;
    search: for (let top = MAX_ZOOM; top > areaZoom; top--) {
      for (const f of [1, 0.6, 0.35, 0.15, 0]) {
        const set = new Set(base); kb = baseKb;
        for (let z = areaZoom + 1; z <= top; z++) for (const p of points) add(set, boxTiles(around(p, RADIUS_KM(z) * f), z).keys(), z, PLACE_KB);
        if (set.size <= MAX_TILES && kb <= maxKB) { set.forEach((k) => keys.add(k)); placeZoom = top; break search; }
        kb = baseKb;
      }
    }
  }
  return { tiles: [...keys], areaZoom, placeZoom, estimate: kb * 1000 };
}

// The closest saved zoom covering a spot, or -1.
export function savedZoomAt(lat, lng) {
  for (let z = MAX_ZOOM; z >= 0; z--) if (saved.has(`${z}/${wrap(tileX(lng, z), z)}/${tileY(lat, z)}`)) return z;
  return -1;
}

// ---------- downloading ----------

async function pool(jobs, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < jobs.length) await fn(jobs[i++]); }));
}
const timed = (signal, ms) => AbortSignal.any([signal, AbortSignal.timeout(ms)]);
const isFull = (e) => e?.name === 'QuotaExceededError';

// Saves (or, with `refresh`, downloads again) one area. Anything already on the device is kept,
// so finishing an interrupted download carries on where it stopped.
export async function save({ id, name, kind, trip = null, bounds, points = [], photos = [] }, { signal, onProgress = () => {}, refresh = false } = {}) {
  const old = areas.find((a) => a.id === id);
  const p = plan({ bounds, points });
  const urls = [...new Set(photos)].slice(0, MAX_PHOTOS);
  // Written down first, so an interrupted download still shows up in Settings.
  const area = { id, name, kind, trip, bounds, tiles: p.tiles, photos: urls, areaZoom: p.areaZoom, placeZoom: p.placeZoom, bytes: old?.bytes || 0, savedAt: old?.savedAt || null, complete: false, problem: '' };
  await putArea(area);
  navigator.storage?.persist?.().catch(() => {});

  const need = refresh ? p.tiles : p.tiles.filter((k) => !saved.has(k));
  const cache = await caches.open(PHOTOS);
  const have = new Set((await cache.keys()).map((r) => r.url));
  const needPhotos = urls.filter((u) => refresh || !have.has(new URL(u).href));
  const total = need.length + needPhotos.length;
  // `bytes` is space used here; tiles arrive compressed, so `wire` (downloaded) is about a third.
  let done = 0, bytes = 0, wire = 0, photoBytes = 0, failed = 0, photoFails = 0, stop = '';
  const tick = () => onProgress({ done: ++done, total, bytes: wire + photoBytes });

  try {
    if (need.length) {
      const tj = await fetch(TILEJSON, { signal: timed(signal, 20000) });
      if (!tj.ok) throw new Error(`The map server answered ${tj.status}`);
      const template = (await tj.json()).tiles[0];
      let inRow = 0;
      await pool(need, PARALLEL, async (key) => {
        if (stop || signal.aborted) return;
        const [z, x, y] = key.split('/');
        const url = template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
        for (let attempt = 0; ; attempt++) {
          try {
            const r = await fetch(url, { signal: timed(signal, 30000) });
            if (r.status !== 404 && r.status !== 204) { // those mean there is nothing there
              if (!r.ok) throw new Error(`The map server answered ${r.status}`);
              const buf = await r.arrayBuffer();
              wire += Number(r.headers.get('content-length')) || buf.byteLength;
              bytes += buf.byteLength;
              await tx('tiles', 'readwrite', (s) => s.put(buf, key));
              saved.add(key);
            }
            inRow = 0;
            break;
          } catch (e) {
            if (signal.aborted) return;
            if (isFull(e)) { stop = 'This device is out of space.'; return; }
            if (attempt < 1) { await new Promise((res) => setTimeout(res, 1000)); continue; }
            failed++;
            if (++inRow >= 8) stop = 'The connection dropped.';
            break;
          }
        }
        if (wire > MAX_BYTES) stop = 'Reached the 50 MB limit for one download. Press Finish to carry on.';
        tick();
      });
    }
    if (!stop && !signal.aborted && needPhotos.length) {
      const direct = await commonsThumbs(needPhotos, signal);
      await pool(needPhotos, PARALLEL, async (url) => {
        if (stop || signal.aborted) return;
        try {
          const r = await fetchPhoto(direct.get(url) || url, signal);
          bytes += r.size;
          photoBytes += r.size;
          await cache.put(url, r.response);
        } catch (e) {
          if (isFull(e)) stop = 'This device is out of space.'; else photoFails++;
        }
        tick();
      });
    }
  } catch (e) {
    if (!signal.aborted) stop = e.status || /answered/.test(e.message) ? e.message : 'The connection dropped.';
  }
  if (signal.aborted) stop = 'Stopped before it finished.';
  else if (!stop && failed) stop = `${failed} map piece${failed === 1 ? '' : 's'} didn't download.`;
  area.complete = !stop;
  area.problem = stop;
  area.photoFails = photoFails;
  area.bytes = refresh ? bytes : area.bytes + bytes;
  if (area.complete) area.savedAt = new Date().toISOString();
  await putArea(area);
  // Drop what the area no longer uses (for example a place that left the trip).
  if (old) await prune(old);
  return area;
}

async function putArea(area) {
  await tx('areas', 'readwrite', (s) => s.put(area));
  areas = [...areas.filter((a) => a.id !== area.id), area].sort((a, b) => a.name.localeCompare(b.name));
}

async function prune(gone) {
  const tiles = new Set(areas.flatMap((a) => a.tiles)), photos = new Set(areas.flatMap((a) => a.photos));
  const drop = gone.tiles.filter((k) => !tiles.has(k));
  await tx('tiles', 'readwrite', (s) => { drop.forEach((k) => s.delete(k)); });
  drop.forEach((k) => saved.delete(k));
  const cache = await caches.open(PHOTOS);
  for (const u of gone.photos) if (!photos.has(u)) await cache.delete(u);
}

export async function remove(id) {
  const gone = areas.find((a) => a.id === id);
  if (!gone) return;
  await tx('areas', 'readwrite', (s) => s.delete(id));
  areas = areas.filter((a) => a.id !== id);
  await prune(gone);
}

// ---------- photos ----------

// Commons "Special:FilePath" links redirect through a page that scripts may not read, so ask the
// Commons API for the real thumbnail addresses (50 at a time).
async function commonsThumbs(urls, signal) {
  const out = new Map();
  const byTitle = new Map();
  for (const u of urls) {
    const m = u.match(/^https:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\/([^?#]+)/);
    if (!m) continue;
    try { byTitle.set(`File:${decodeURIComponent(m[1]).replace(/_/g, ' ')}`, u); } catch { /* odd link: fetched as it is */ }
  }
  const titles = [...byTitle.keys()];
  for (let i = 0; i < titles.length; i += 50) {
    try {
      const q = new URLSearchParams({ action: 'query', format: 'json', origin: '*', prop: 'imageinfo', iiprop: 'url', iiurlwidth: '800', titles: titles.slice(i, i + 50).join('|') });
      const r = await fetch(`https://commons.wikimedia.org/w/api.php?${q}`, { signal: timed(signal, 20000) });
      const d = await r.json();
      const original = new Map((d.query.normalized || []).map((n) => [n.to, n.from]));
      for (const pg of Object.values(d.query.pages || {})) {
        const u = byTitle.get(pg.title) || byTitle.get(original.get(pg.title));
        const thumb = pg.imageinfo?.[0]?.thumburl;
        if (u && thumb) out.set(u, thumb);
      }
    } catch { /* those photos are fetched as they are */ }
  }
  return out;
}

async function fetchPhoto(url, signal) {
  const opts = { referrerPolicy: 'no-referrer', credentials: 'omit' };
  let r = null;
  try { r = await fetch(url, { ...opts, mode: 'cors', signal: timed(signal, 30000) }); } catch (e) { if (signal.aborted) throw e; }
  if (!r) {
    // The site doesn't let scripts read its pictures. A copy can still be kept and shown.
    return { response: await fetch(url, { ...opts, mode: 'no-cors', signal: timed(signal, 30000) }), size: 0 };
  }
  if (!r.ok) throw new Error(`${r.status}`);
  const blob = await shrink(await r.blob());
  return { response: new Response(blob, { headers: { 'Content-Type': blob.type || 'image/jpeg' } }), size: blob.size };
}

// Some links are full-size originals of many MB; the app never shows them that large.
async function shrink(blob, max = 1000) {
  if (blob.size < 400000 || /svg|gif/.test(blob.type)) return blob;
  try {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * k), height: Math.round(bmp.height * k) });
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const small = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.82));
    return small && small.size < blob.size ? small : blob;
  } catch { return blob; }
}

// ---------- drawing ----------

let engine = null;
function loadEngine() {
  engine ||= (async () => {
    const gl = await import('./vendor/maplibre/maplibre-gl.mjs');
    window.maplibregl = gl;
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'vendor/maplibre/leaflet-maplibre-gl.js';
      s.onload = res; s.onerror = () => rej(new Error('Offline map code did not load'));
      document.head.append(s);
    });
    // A missing tile must be an error: the map then enlarges the closest saved one instead.
    gl.addProtocol('saved', async ({ url }) => {
      const buf = await getTile(url.slice('saved://'.length));
      if (!buf) throw new Error('Not saved');
      return { data: buf };
    });
  })().catch((e) => { engine = null; throw e; });
  return engine;
}

// A Leaflet layer showing the saved map, or the bundled world outline if nothing is saved.
export async function layer() {
  await loadEngine();
  const hasSaved = hasTiles();
  const gl = window.L.maplibreGL({
    style: offlineStyle({ hasSaved, world: new URL('world.json', location.href).href, tiles: 'saved://{z}/{x}/{y}' }),
    attributionControl: { customAttribution: hasSaved ? ATTRIBUTION : 'Natural Earth' },
    fadeDuration: 0,
  });
  gl.on('add', () => gl.getMaplibreMap().on('error', () => { /* tiles that aren't saved */ }));
  return gl;
}
