import * as core from './core.js';
import { GitHubStore } from './github.js';
import { readSpreadsheet, splitHeader } from './sheets.js';
import * as offline from './offline.js';

// ---------- local storage ----------

const LS = { settings: 'trv.settings', cache: 'trv.cache', pending: 'trv.pending', filters: 'trv.filters', fx: 'trv.fx', loc: 'trv.location' };
const loadLS = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
const saveLS = (k, v) => localStorage.setItem(k, JSON.stringify(v));

// First run: borrow the GitHub username (and token, if it also covers travel-data) from the
// expenses app, which lives on the same site.
function initialSettings() {
  const own = loadLS(LS.settings, null);
  if (own) return own;
  const exp = loadLS('exp.settings', {});
  return { owner: exp.owner || '', repo: 'travel-data', branch: 'main', token: exp.token || '', borrowed: !!exp.token };
}

let settings = Object.assign({ owner: '', repo: 'travel-data', branch: 'main', token: '' }, initialSettings());
let remote = loadLS(LS.cache, null);
let pending = loadLS(LS.pending, []);
let state = core.emptyState();
let view = { tab: location.hash === '#proposals' ? 'proposals' : 'explore', trip: null };
let sync = { busy: false, error: null, last: 0, timer: null, retry: 0 };
let online = navigator.onLine !== false; // false once GitHub or the map can't be reached
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DEFAULT_FILTERS = { q: '', types: [], country: '', free: false, status: '', maxCost: '', costCcy: 'GBP', open: 'any', openAt: '', month: '', seasonalOnly: false, near: null, withinKm: '', withinMins: '', modes: ['walk', 'bus', 'tram', 'metro', 'train'], sort: '', lines: false, inView: true };
// Transport lines start hidden on every load; the toggle only lasts for the session.
let filters = Object.assign({}, DEFAULT_FILTERS, loadLS(LS.filters, {}), { lines: false });
let liveFx = loadLS(LS.fx, null);

const configured = () => settings.owner && settings.repo && settings.token;
const store = () => new GitHubStore(settings);
const fx = () => (state.fx && state.fx.date ? state.fx : liveFx || state.fx);

// ---------- state ----------

function rebuild() {
  const s = remote ? core.stateFromFiles(remote.files) : core.emptyState();
  const kept = [];
  for (const o of pending) {
    try { core.applyOp(s, o); kept.push(o); } catch (e) { toast(`Dropped "${core.describeOp(o)}": ${e.message}`, true); }
  }
  if (kept.length !== pending.length) { pending = kept; saveLS(LS.pending, pending); }
  state = s;
}

function act(o) {
  const result = core.applyOp(core.cloneState(state), o); // throws a readable error if invalid
  pending.push(o);
  saveLS(LS.pending, pending);
  rebuild();
  render();
  scheduleSync(800);
  return result;
}

// ---------- sync with GitHub ----------

function scheduleSync(ms = 1500) {
  clearTimeout(sync.timer);
  sync.timer = setTimeout(doSync, ms);
}

async function doSync() {
  if (!configured()) { renderStatus(); return; }
  if (sync.busy) { scheduleSync(); return; }
  sync.busy = true; sync.error = null; renderStatus();
  const before = remote?.sha;
  try {
    const gh = store();
    for (let attempt = 0; attempt < 5; attempt++) {
      const fresh = await gh.load(remote);
      remote = fresh;
      const sending = pending.slice();
      if (!sending.length) break;
      const s = core.stateFromFiles(fresh.files);
      const applied = [];
      for (const o of sending) {
        try { core.applyOp(s, o); applied.push(o); } catch (e) { toast(`Dropped "${core.describeOp(o)}": ${e.message}`, true); }
      }
      const changes = core.changedFiles(fresh.files, core.filesFromState(s));
      if (Object.keys(changes).length) {
        const msg = applied.length === 1 ? `${core.describeOp(applied[0], s)} (via dashboard)` : `${applied.length} changes (via dashboard)\n\n${applied.map((o) => core.describeOp(o, s)).join('\n')}`;
        try {
          const sha = await gh.commit(fresh.sha, changes, msg);
          remote = { sha, files: { ...fresh.files, ...changes } };
        } catch (e) {
          if (e.conflict) continue;
          throw e;
        }
      }
      pending = pending.filter((o) => !sending.includes(o));
      break;
    }
    saveLS(LS.pending, pending);
    if (remote?.sha !== before) {
      try { saveLS(LS.cache, remote); } catch { toast('This device is out of space, so the latest changes won\'t be here offline.', true); }
    }
    sync.last = Date.now();
    sync.retry = 0;
    setOnline(true);
  } catch (e) {
    // No status means the request never got an answer: no signal, or too weak to use.
    sync.error = e.status ? e.message : 'Offline';
    if (!e.status) setOnline(false);
    if (e.status === 401) sync.error = 'Token rejected (401). Check Settings.';
    if (e.status === 404) sync.error = 'Repo or branch not found (404). Check Settings and that the token can access travel-data.';
  } finally {
    sync.busy = false;
    const changed = remote?.sha !== before;
    rebuild();
    const typing = $('#main').contains(document.activeElement) && document.activeElement.matches('input, select, textarea');
    if (changed || (view.tab === 'settings' && !typing)) render(); else renderStatus();
    if (pending.length && !sync.error) scheduleSync();
    // Phones often don't announce a returning signal, so keep trying, less and less often.
    if (!online) scheduleSync(Math.min(300, 15 * 2 ** sync.retry++) * 1000);
  }
  if (!fx().date) loadLiveFx();
}

// Exchange rates for cost filters. The weekly Action saves fx.json in the data repo; until it
// has run, fetch today's rates straight from Frankfurter (ECB data, no key).
async function loadLiveFx() {
  if (liveFx && liveFx.date && Date.now() - (liveFx.fetched || 0) < 86400000) return;
  try {
    const r = await fetch('https://api.frankfurter.dev/v1/latest?base=USD');
    const j = await r.json();
    liveFx = { date: j.date, base: 'USD', rates: { USD: 1, ...j.rates }, fetched: Date.now() };
    saveLS(LS.fx, liveFx);
  } catch { /* cost filters just treat other currencies as unknown */ }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && pending.length) doSync();
  if (document.visibilityState === 'visible' && Date.now() - sync.last > 30000) doSync();
});
window.addEventListener('online', () => { sync.retry = 0; if (configured()) doSync(); else setOnline(true); });
window.addEventListener('offline', () => { sync.error = 'Offline'; setOnline(false); renderStatus(); });
// Unsaved changes are kept on this device, so there is no need to hold anyone back while offline.
window.addEventListener('beforeunload', (e) => { if (pending.length && online) { doSync(); e.preventDefault(); } });

function setOnline(on) {
  if (on === online) return;
  online = on;
  for (const m of maps) baseMap(m);
}

// ---------- helpers ----------

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const TYPE_LABEL = { scenic: 'Scenic', curiosity: 'Curiosity', active: 'Active', museum: 'Museum', experience: 'Experience', transport: 'Transport', hotel: 'Hotel', food: 'Food', town: 'Town' };
const MODE_COLOR = { walk: '#666', hike: '#2e7d32', bike: '#9e9d24', bus: '#f2a600', tram: '#00a888', metro: '#0b5cad', train: '#6a4ce2', funicular: '#ee7fac', cable_car: '#f47230', ferry: '#257de0', car: '#555', plane: '#c8312f', '': '#555' };
// Each mode has its own colour and line pattern; planes are also drawn as arcs.
const MODE_DASH = { walk: '1 5', hike: '6 3', bike: '3 3', bus: '6 4', tram: null, metro: null, train: null, funicular: '2 4', cable_car: '1 6', ferry: '8 6', car: '4 4', plane: '10 8', '': null };
const MODE_WEIGHT = { metro: 3, train: 3, ferry: 3, hike: 3, bike: 3 };
const LINE_OPACITY = 0.35; // transport lines stay in the background until a stop is clicked
function lineStyle(mode, { strong = false } = {}) {
  const w = MODE_WEIGHT[mode] || 2;
  return { color: MODE_COLOR[mode] || '#555', weight: strong ? w + 3 : w, opacity: strong ? 1 : LINE_OPACITY, dashArray: MODE_DASH[mode] || null, lineCap: 'round' };
}
// Lines take the short way round: a leg crossing the date line (e.g. Honolulu to Guam) is drawn
// westward past ±180, and a copy shifted by 360° is added so it shows on either side of the map.
function linePoints(a, b, mode) {
  let shift = 0;
  if (b.lng - a.lng > 180) shift = -360;
  else if (b.lng - a.lng < -180) shift = 360;
  const pts = arcPoints([a.lat, a.lng], [b.lat, b.lng + shift], mode);
  return shift ? [pts, pts.map(([la, ln]) => [la, ln - shift])] : pts;
}
function arcPoints(A, B, mode) {
  if (mode !== 'plane') return [A, B];
  const dx = B[1] - A[1], dy = B[0] - A[0];
  const len = Math.hypot(dx, dy);
  if (!len) return [A, B];
  const c = [(A[0] + B[0]) / 2 + (dx / len) * len * 0.18, (A[1] + B[1]) / 2 - (dy / len) * len * 0.18];
  const pts = [];
  for (let i = 0; i <= 24; i++) { const t = i / 24, u = 1 - t; pts.push([u * u * A[0] + 2 * u * t * c[0] + t * t * B[0], u * u * A[1] + 2 * u * t * c[1] + t * t * B[1]]); }
  return pts;
}
function linesLegend(modes) {
  return modes.map((m) => `<span class="line-key"><svg width="30" height="8" aria-hidden="true"><line x1="2" y1="4" x2="28" y2="4" stroke="${MODE_COLOR[m] || '#555'}" stroke-width="${(MODE_WEIGHT[m] || 2) + 1}" stroke-linecap="round" ${MODE_DASH[m] ? `stroke-dasharray="${MODE_DASH[m]}"` : ''}/></svg>${esc(core.MODE_LABEL[m] || modeName(m))}</span>`).join('');
}
const modeName = (m) => (m ? (core.MODE_LABEL[m] || m).toLowerCase() : '');
const kmText = (km) => (km == null ? '' : km < 1 ? `${Math.round(km * 1000)} m` : km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km).toLocaleString()} km`);
const countries = () => [...new Set(state.items.map((x) => x.location.country).filter(Boolean))].sort();
const currenciesUsed = () => [...new Set(['GBP', 'USD', 'EUR', 'MYR', ...state.items.map((x) => x.cost?.currency).filter(Boolean)])];
const itemById = (id) => state.items.find((x) => x.id === id);

let lastGeocode = 0;
async function geocode(q) {
  const wait = lastGeocode + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastGeocode = Date.now();
  if (!online) throw new Error('Looking up places needs a connection. You can type or paste the coordinates instead.');
  const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&accept-language=en&q=${encodeURIComponent(q)}`);
  if (!r.ok) throw new Error(`Place lookup failed (${r.status})`);
  const res = await r.json();
  if (!res.length) return null;
  const a = res[0].address || {};
  return { lat: Math.round(Number(res[0].lat) * 1e6) / 1e6, lng: Math.round(Number(res[0].lon) * 1e6) / 1e6, country: a.country || '', region: a.city || a.town || a.village || a.municipality || a.county || a.state || '', address: res[0].display_name };
}

function geoQueries(f) {
  const parts = (...xs) => xs.filter(Boolean).join(', ');
  // A bare name is only tried when there's no region or country to keep the match in the right place.
  return [...new Set([f.address && parts(f.address, f.country), parts(f.name, f.region, f.country), parts(f.name, f.country), !f.region && !f.country && f.name].filter(Boolean))];
}

async function lookupItemPlace(f) {
  for (const q of geoQueries(f)) { const g = await geocode(q); if (g) return { ...g, query: q }; }
  return null;
}

// ---------- render ----------

function renderStatus() {
  const el = $('#status');
  let cls = 'ok', text = 'Saved';
  if (!configured()) { cls = 'warn'; text = 'Not connected'; }
  else if (sync.busy) { cls = 'busy'; text = pending.length ? 'Saving…' : 'Loading…'; }
  else if (!online) { cls = 'off'; text = pending.length ? `Offline · ${pending.length} to sync` : 'Offline'; }
  else if (sync.error) { cls = 'err'; text = pending.length ? `${pending.length} unsaved · ${sync.error}` : sync.error; }
  else if (pending.length) { cls = 'busy'; text = `${pending.length} unsaved`; }
  el.className = `status ${cls}`;
  el.textContent = text;
  el.title = online ? sync.error || '' : 'Changes are kept on this device and saved to GitHub when you are back online.';
}

// ---------- base map ----------
// Online: OpenStreetMap's own tiles. Offline: the areas saved on this device (offline.js).

const OSM_ATTR = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

async function baseMap(map) {
  map.setMaxZoom(19);
  if (online) {
    if (!map._osm) {
      let bad = 0;
      map._osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: OSM_ATTR })
        .on('tileload', () => { bad = 0; })
        // The map can lose its signal before anything else notices.
        .on('tileerror', () => { if (++bad === 6 && online) doSync(); });
    }
    if (!map.hasLayer(map._osm)) map._osm.addTo(map);
    if (map._saved) { map._saved.remove(); map._saved = null; }
  } else if (!map._saved) {
    try {
      const layer = await offline.layer();
      if (online || !maps.includes(map) || map._saved) return;
      map._saved = layer.addTo(map);
      if (map._osm) map._osm.remove();
    } catch { /* no WebGL: keep whatever map pieces the browser still has */ }
  }
  offlineNote(map);
}

// Says on the map itself why it looks different or has no detail.
function offlineNote(map) {
  if (!map._note) {
    map._note = L.control({ position: 'bottomleft' });
    map._note.onAdd = () => L.DomUtil.create('div', 'offline-note');
    map._note.addTo(map);
    map.on('moveend', () => offlineNote(map));
  }
  const el = map._note.getContainer();
  el.hidden = online;
  if (online || !map._loaded) return;
  const c = map.getCenter().wrap(), z = map.getZoom();
  el.textContent = z > 5 && offline.savedZoomAt(c.lat, c.lng) < Math.min(z - 4, 12) ? 'Offline · this area isn\'t saved' : 'Offline map';
}

function refreshSavedMaps() {
  for (const m of maps) if (m._saved) { m._saved.remove(); m._saved = null; baseMap(m); }
}

let maps = [];
let lastExploreView = null; // keeps the explore map where it was across re-renders
// ---------- my location (opt-in) ----------
// Nothing asks for location permission until the user turns this on in Settings.
// The position stays in this browser; it is never written to GitHub.
let locOn = loadLS(LS.loc, false);
let myPos = null;
let locWatch = null;
function startLocation() {
  if (!locOn || locWatch != null) return;
  if (!navigator.geolocation) { toast('Location is not available in this browser', true); return; }
  locWatch = navigator.geolocation.watchPosition((p) => {
    const first = !myPos;
    myPos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy };
    drawMyLocation();
    if (first && view.tab === 'explore' && !document.getElementById('settings-form')) updateLocateButton();
  }, (e) => {
    toast(e.code === 1 ? 'Location permission was denied. Allow it in your browser settings, or turn the toggle off.' : `Couldn't get your location: ${e.message}`, true);
  }, { enableHighAccuracy: true, maximumAge: 30000, timeout: 30000 });
}
function stopLocation() {
  if (locWatch != null && navigator.geolocation) navigator.geolocation.clearWatch(locWatch);
  locWatch = null; myPos = null;
  drawMyLocation();
}
function drawMyLocation() {
  for (const m of maps) {
    if (!m._me) m._me = L.layerGroup().addTo(m);
    m._me.clearLayers();
    if (!myPos) continue;
    L.circle([myPos.lat, myPos.lng], { radius: myPos.acc || 0, color: '#1a73e8', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(m._me);
    L.circleMarker([myPos.lat, myPos.lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#1a73e8', fillOpacity: 1 }).bindTooltip('You are here').addTo(m._me);
  }
}
function updateLocateButton() {
  const b = document.querySelector('.locate-btn');
  if (b) b.hidden = !locOn;
}

function dropMaps() {
  if (explore && explore.map) { try { lastExploreView = { center: explore.map.getCenter(), zoom: explore.map.getZoom() }; } catch { /* not laid out */ } }
  explore = null;
  for (const m of maps) m.remove();
  maps = [];
}

function render() {
  renderStatus();
  const pc = $('#prop-count');
  pc.hidden = !state.proposals.length; pc.textContent = state.proposals.length;
  for (const b of document.querySelectorAll('nav [data-tab]')) b.classList.toggle('active', b.dataset.tab === view.tab);
  $('.fab').hidden = !configured() || view.tab === 'settings' || view.tab === 'import' || view.tab === 'proposals';
  const main = $('#main');
  if (!configured() && view.tab !== 'settings') {
    dropMaps();
    main.innerHTML = `<section class="card empty"><h2>Connect your travel data</h2><p>Open <b>Settings</b> and enter your GitHub username, the private <b>travel-data</b> repo, and an access token that can read and write it.</p><button class="primary" data-action="tab" data-tab="settings">Open settings</button></section>`;
    return;
  }
  if (view.tab === 'explore') return renderExplore(main);
  dropMaps();
  if (view.tab === 'trips') return view.trip ? renderTrip(main) : renderTrips(main);
  if (view.tab === 'import') return renderImport(main);
  if (view.tab === 'proposals') return renderProposals(main);
  return renderSettings(main);
}

// ---------- explore ----------

let explore = null; // { map, markers, lines, origin, fit }
let fitNext = false; // fit the map to the results on the next explore render

function renderExplore(main) {
  if (explore && explore.fit) fitNext = true;
  dropMaps();
  const keepView = lastExploreView && !fitNext ? lastExploreView : null;
  fitNext = false;
  const cs = countries();
  main.innerHTML = `
    <div class="explore">
      <aside class="card filters" id="filters">
        <div class="sheet-head"><h2>Filters</h2><button class="primary" data-action="closeFilters" id="filters-done">Show places</button></div>
        <h3>Search</h3>
        <input id="f-q" type="search" placeholder="Name, note, tag, place…" value="${esc(filters.q)}" autocomplete="off">
        <h3>Type</h3>
        <div class="chips">${core.TYPES.map((t) => `<button class="chip t-${t} ${filters.types.includes(t) ? 'on' : ''}" data-action="toggleType" data-type="${t}">${TYPE_LABEL[t]}</button>`).join('')}</div>
        ${cs.length > 1 ? `<h3>Country</h3><select id="f-country"><option value="">All countries</option>${cs.map((c) => `<option ${c === filters.country ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>` : ''}
        <h3>Cost</h3>
        <div class="inline"><input id="f-maxcost" type="number" min="0" step="any" inputmode="decimal" placeholder="Max cost" value="${esc(filters.maxCost)}">
          <select id="f-ccy" class="shrink" style="width:90px">${currenciesUsed().map((c) => `<option ${c === filters.costCcy ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
        <label class="check"><input id="f-free" type="checkbox" ${filters.free ? 'checked' : ''}> Free only</label>
        <h3>Seen / to do</h3>
        <select id="f-status"><option value="">All places</option>${Object.entries(core.STATUS_FILTERS).map(([k, l]) => `<option value="${k}" ${filters.status === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
        <h3>Opening hours</h3>
        <select id="f-open"><option value="any">Any time</option><option value="now" ${filters.open === 'now' ? 'selected' : ''}>Open now</option><option value="at" ${filters.open === 'at' ? 'selected' : ''}>Open at…</option></select>
        <input id="f-openat" type="datetime-local" value="${esc(filters.openAt)}" ${filters.open === 'at' ? '' : 'hidden'} style="margin-top:6px">
        <h3>Season</h3>
        <select id="f-month"><option value="">Any time of year</option><option value="now" ${filters.month === 'now' ? 'selected' : ''}>Happening this month (${core.MONTHS[new Date().getMonth()]})</option>${core.MONTHS.map((m, i) => `<option value="${i}" ${filters.month === String(i) ? 'selected' : ''}>Happening in ${MONTH_NAMES[i]}</option>`).join('')}</select>
        <label class="check"><input id="f-seasonal" type="checkbox" ${filters.seasonalOnly ? 'checked' : ''}> Seasonal events and places only</label>
        <h3>Near</h3>
        ${filters.near ? `<div class="inline"><span><b>${esc(filters.near.name)}</b></span><button class="shrink" data-action="clearNear">Clear</button></div>` : `
        <div class="inline"><input id="f-near" placeholder="Place or one of your items" autocomplete="off"><button data-action="setNear">Go</button></div>
        <div class="row" style="margin-top:6px">${locOn ? '<button data-action="nearMe">My location</button>' : ''}<button data-action="nearMapCentre">Map centre</button></div>${locOn ? '' : '<p class="muted small">Turn on “Show my location” in Settings to search near you.</p>'}`}
        ${filters.near ? `
        <div class="inline" style="margin-top:8px"><input id="f-km" type="number" min="0" step="any" placeholder="Within km" value="${esc(filters.withinKm)}"><input id="f-mins" type="number" min="0" step="5" placeholder="Within min" value="${esc(filters.withinMins)}"></div>
        <div class="chips" style="margin-top:8px">${core.MODES.map((m) => `<button class="chip plain ${filters.modes.includes(m) ? 'on' : ''}" data-action="toggleMode" data-mode="${m}">${core.MODE_LABEL[m]}</button>`).join('')}</div>
        <p class="muted small">Travel times are estimates from distance and typical speeds, plus your own transport links (e.g. a train line you saved).</p>` : ''}
        <h3>Sort</h3>
        <select id="f-sort"><option value="">Best</option>${['name', 'distance', 'time', 'cost'].map((s) => `<option value="${s}" ${filters.sort === s ? 'selected' : ''}>${cap(s)}</option>`).join('')}</select>
        <label class="check"><input id="f-lines" type="checkbox" ${filters.lines ? 'checked' : ''}> Show transport lines on map</label>
        <div class="row" style="margin-top:12px"><button data-action="resetFilters">Reset filters</button></div>
      </aside>
      <section>
        <div class="mobile-bar"><button data-action="openFilters" id="filters-btn">Filters</button><input id="m-q" type="search" placeholder="Search places…" value="${esc(filters.q)}" autocomplete="off"></div>
        <div id="map" class="map"></div>
        <div class="legend">${core.TYPES.map((t) => `<span class="typebadge t-${t}">${TYPE_LABEL[t]}</span>`).join('')}<span class="typebadge legend-st"><span class="pin-mini st-done"></span>Seen</span><span class="typebadge legend-st"><span class="pin-mini st-return"></span>Need to return</span></div>
        <div class="legend lines-legend" id="lines-legend" hidden></div>
        <div class="card results" id="results"></div>
      </section>
    </div>`;

  const map = L.map('map', { worldCopyJump: true });
  maps.push(map);
  baseMap(map);
  const markers = L.markerClusterGroup({ showCoverageOnHover: false, maxClusterRadius: 45 });
  const lines = L.layerGroup();
  const origin = L.layerGroup();
  const highlight = L.layerGroup();
  map.addLayer(markers); map.addLayer(lines); map.addLayer(origin); map.addLayer(highlight);
  explore = { map, markers, lines, origin, highlight, fit: !keepView };
  let listTimer;
  map.on('moveend zoomend', () => { clearTimeout(listTimer); listTimer = setTimeout(renderList, 120); });
  map.on('popupclose', clearRouteHighlight);
  const LinesToggle = L.Control.extend({
    onAdd() {
      const b = L.DomUtil.create('button', 'lines-toggle');
      b.type = 'button';
      b.innerHTML = '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M2 14 Q9 2 16 14" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3 2"/><circle cx="2" cy="14" r="2" fill="currentColor"/><circle cx="16" cy="14" r="2" fill="currentColor"/></svg><span>Lines</span>';
      L.DomEvent.disableClickPropagation(b);
      L.DomEvent.on(b, 'click', () => {
        filters.lines = !filters.lines; saveLS(LS.filters, filters);
        const cb = document.getElementById('f-lines'); if (cb) cb.checked = filters.lines;
        updateResults();
      });
      return b;
    },
  });
  new LinesToggle({ position: 'topright' }).addTo(map);
  const Locate = L.Control.extend({
    onAdd() {
      const b = L.DomUtil.create('button', 'lines-toggle locate-btn');
      b.type = 'button'; b.title = 'Go to my location'; b.hidden = !locOn;
      b.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="currentColor"/><circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.5"/></svg><span>Me</span>';
      L.DomEvent.disableClickPropagation(b);
      L.DomEvent.on(b, 'click', () => { if (myPos) map.setView([myPos.lat, myPos.lng], Math.max(map.getZoom(), 13)); else toast('Waiting for your location…'); });
      return b;
    },
  });
  new Locate({ position: 'topright' }).addTo(map);
  const SaveArea = L.Control.extend({
    onAdd() {
      const b = L.DomUtil.create('button', 'lines-toggle save-area');
      b.type = 'button'; b.title = 'Save this part of the map for offline use';
      b.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v8M4.5 7 8 10.5 11.5 7M2.5 13.5h11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Save</span>';
      L.DomEvent.disableClickPropagation(b);
      L.DomEvent.on(b, 'click', () => saveAreaDialog(viewArea(map)));
      return b;
    },
  });
  new SaveArea({ position: 'topright' }).addTo(map);
  drawMyLocation();
  if (keepView) map.setView(keepView.center, keepView.zoom); else map.setView([30, 10], 2);
  map.on('popupopen', (e) => { e.popup.getElement().querySelectorAll('[data-action]').forEach((b) => b.addEventListener('click', () => map.closePopup())); });

  const onInput = (id, key, fn = (el) => el.value) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener(el.type === 'search' || el.type === 'number' ? 'input' : 'change', () => { filters[key] = fn(el); filtersChanged(); });
  };
  onInput('f-q', 'q');
  const mq = document.getElementById('m-q');
  if (mq) mq.addEventListener('input', () => { filters.q = mq.value; const fq = document.getElementById('f-q'); if (fq) fq.value = mq.value; filtersChanged(); });
  const fq0 = document.getElementById('f-q');
  if (fq0 && mq) fq0.addEventListener('input', () => { mq.value = fq0.value; });
  onInput('f-country', 'country');
  onInput('f-maxcost', 'maxCost');
  onInput('f-ccy', 'costCcy');
  onInput('f-free', 'free', (el) => el.checked);
  onInput('f-status', 'status');
  onInput('f-km', 'withinKm');
  onInput('f-mins', 'withinMins');
  onInput('f-sort', 'sort');
  onInput('f-lines', 'lines', (el) => el.checked);
  onInput('f-openat', 'openAt');
  onInput('f-month', 'month');
  onInput('f-seasonal', 'seasonalOnly', (el) => el.checked);
  document.getElementById('f-open').addEventListener('change', (e) => {
    filters.open = e.target.value;
    $('#f-openat').hidden = filters.open !== 'at';
    if (filters.open === 'at' && !filters.openAt) { const d = new Date(); d.setMinutes(0); filters.openAt = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); $('#f-openat').value = filters.openAt; }
    filtersChanged();
  });
  document.getElementById('f-near')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); handlers.setNear(); } });
  updateResults();
}

let typingTimer = null;
function activeFilterCount() {
  return [filters.q, filters.types.length, filters.country, filters.free, filters.status, filters.maxCost !== '', filters.open !== 'any', filters.month !== '' && filters.month != null, filters.seasonalOnly, filters.near].filter(Boolean).length;
}

function filtersChanged() {
  saveLS(LS.filters, filters);
  if (explore) explore.fit = true;
  clearTimeout(typingTimer);
  typingTimer = setTimeout(updateResults, 150);
}

function currentSearch() {
  const f = {
    q: filters.q, types: filters.types, country: filters.country, free: filters.free, status: filters.status || undefined,
    maxCost: filters.maxCost === '' ? null : filters.maxCost, costCurrency: filters.costCcy, fx: fx(),
    sort: filters.sort || undefined,
  };
  if (filters.open === 'now') f.openAt = core.whenFromDate(new Date());
  if (filters.month === 'now') f.month = new Date().getMonth();
  else if (filters.month !== '' && filters.month != null) f.month = Number(filters.month);
  if (filters.seasonalOnly) f.seasonalOnly = true;
  if (filters.open === 'at' && filters.openAt) f.openAt = core.whenFromDate(new Date(filters.openAt));
  if (filters.near) {
    f.near = filters.near;
    if (filters.withinKm) f.withinKm = filters.withinKm;
    if (filters.withinMins) f.withinMins = filters.withinMins;
    f.modes = filters.modes.length ? filters.modes : ['walk'];
    if (filters.withinMins && !f.sort) f.sort = 'time';
  }
  return f;
}

function pinIcon(type, label = '', status = '') {
  return L.divIcon({ className: '', html: `<div class="pin t-${type}${label ? ' num' : ''}${status ? ` st-${status}` : ''}">${label}</div>`, iconSize: [22, 22], iconAnchor: label ? [11, 11] : [2, 22], popupAnchor: [8, -20] });
}

// Clicking a station or route highlights every route connected to it (whatever the filters),
// dims the other transport lines, and rings the stops those routes serve.
function highlightRoutes(itemId, { fit = false } = {}) {
  if (!explore) return;
  clearRouteHighlight();
  const it = itemById(itemId);
  if (!it) return;
  const routes = core.routesFor(state, it);
  const { highlight, lines, map } = explore;
  lines.eachLayer((l) => l.setStyle({ opacity: 0.12 }));
  const pts = [];
  const stopIds = new Set();
  for (const rt of routes) {
    const seq = rt.stops.filter(core.hasCoords);
    for (let i = 0; i < seq.length - 1; i++) {
      const pl = linePoints(seq[i].location, seq[i + 1].location, rt.mode);
      L.polyline(pl, { color: '#fff', weight: (MODE_WEIGHT[rt.mode] || 2) + 7, opacity: 0.9, interactive: false }).addTo(highlight);
      L.polyline(pl, lineStyle(rt.mode, { strong: true }))
        .bindTooltip(`${rt.route.name}${rt.mode ? ` (${modeName(rt.mode)})` : ''}${rt.route.transport.duration_mins ? ` · ${core.formatMins(rt.route.transport.duration_mins)}` : ''}`, { sticky: true }).addTo(highlight);
    }
    for (const st of seq) { stopIds.add(st.id); pts.push([st.location.lat, st.location.lng]); }
  }
  if (core.hasCoords(it)) { stopIds.add(it.id); pts.push([it.location.lat, it.location.lng]); }
  for (const id of stopIds) {
    const st = itemById(id);
    L.circleMarker([st.location.lat, st.location.lng], { radius: 14, color: id === it.id ? '#111' : '#00876c', weight: 3, fill: false, interactive: false }).addTo(highlight);
    if (id !== it.id) L.tooltip({ permanent: true, direction: 'right', offset: [12, 0], className: 'stop-label' }).setLatLng([st.location.lat, st.location.lng]).setContent(esc(st.name)).addTo(highlight);
  }
  if (fit && pts.length) {
    if (pts.length === 1) map.setView(pts[0], 13); else map.fitBounds(pts, { padding: [40, 40], maxZoom: 14 });
  }
  return routes;
}

// "Find on map": scroll the map into view, zoom in on the place and open its pin.
// A route with no pin of its own shows its stops instead.
function findOnMap(id) {
  const it = itemById(id);
  if (!it) return;
  if (view.tab !== 'explore' || !explore) { view = { tab: 'explore', trip: null }; render(); }
  if (!explore) return;
  const { map, markers, highlight } = explore;
  const el = document.getElementById('map');
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.top < 60 || r.bottom > window.innerHeight) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  map.closePopup();
  if (!core.hasCoords(it)) { highlightRoutes(id, { fit: true }); return; }
  const ll = [it.location.lat, it.location.lng];
  const mk = explore.markerById && explore.markerById.get(id);
  map.once('moveend', () => {
    if (mk && markers.hasLayer(mk)) { markers.zoomToShowLayer(mk, () => mk.openPopup()); return; }
    // Hidden by the current filters: ring the spot so it can still be found.
    clearRouteHighlight();
    L.circleMarker(ll, { radius: 14, color: '#111', weight: 3, fill: false, interactive: false }).addTo(highlight);
    L.tooltip({ permanent: true, direction: 'right', offset: [12, 0], className: 'stop-label' }).setLatLng(ll).setContent(esc(it.name)).addTo(highlight);
  });
  map.flyTo(ll, Math.max(map.getZoom(), 16), { duration: 0.8 });
}

function clearRouteHighlight() {
  if (!explore || !explore.highlight) return;
  explore.highlight.clearLayers();
  explore.lines.eachLayer((l) => l.setStyle({ opacity: LINE_OPACITY }));
}

function routesHtml(it) {
  const routes = core.routesFor(state, it);
  if (!routes.length) return '';
  return `<div class="small" style="margin-top:6px">${routes.map((rt) => `<div><b style="display:inline">${esc(rt.route.name)}</b>${rt.mode ? ` (${esc(modeName(rt.mode))})` : ''}: ${esc(rt.stops.map((x) => x.name).join(' → ') || 'no stops yet')}${rt.roundTrip ? ' (round trip)' : ''}</div>`).join('')}</div>`;
}

function popupHtml(it, r = {}) {
  const bits = [TYPE_LABEL[it.type], core.describePlace(it), r.km != null ? kmText(r.km) : '', r.mins != null ? `~${core.formatMins(r.mins)} by ${modeName(r.mode)}` : '', core.describeCost(it)].filter(Boolean);
  return `<b>${esc(it.name)}</b><div class="small muted">${esc(bits.join(' · '))}</div>${routesHtml(it)}${it.description ? `<div class="small" style="margin-top:4px">${esc(it.description.slice(0, 160))}${it.description.length > 160 ? '…' : ''}</div>` : ''}${statusBadge(it)}<div class="popup-actions"><button class="link" data-action="openItem" data-id="${it.id}">Details</button>${statusButtons(it, 'link')}${navLink(it)}</div>`;
}

function statusBadge(it) {
  return it.status ? `<span class="stbadge st-${it.status}">${esc(core.STATUS_LABEL[it.status])}</span>` : '';
}

// Quick buttons to mark a place. Pressing the current mark again clears it.
function statusButtons(it, cls = '') {
  const b = (st, label) => `<button class="${cls} stbtn ${it.status === st ? 'on' : ''}" data-action="setStatus" data-id="${it.id}" data-status="${it.status === st ? '' : st}" title="${it.status === st ? 'Clear mark' : esc(core.STATUS_LABEL[st])}">${label}</button>`;
  return b('done', it.status === 'done' ? '✓ Seen' : 'Mark seen') + b('return', it.status === 'return' ? '↻ Return' : 'Need to return');
}

// Google Maps directions from wherever you are now. On a phone this hands off to the Maps app,
// ready to start navigation. Uses the pin if there is one, else the address text.
function navUrl(it) {
  const loc = it.location || {};
  const dest = core.hasCoords(it) ? `${loc.lat},${loc.lng}` : [it.name, loc.address, loc.region, loc.country].filter(Boolean).join(', ');
  if (!core.hasCoords(it) && !loc.address) return null;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`;
}

function navLink(it, cls = 'navlink') {
  const url = navUrl(it);
  return url ? `<a class="${cls}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Navigate ↗</a>` : '';
}

function updateResults() {
  if (!explore) return;
  let rows;
  try { rows = core.search(state, currentSearch()); } catch (e) { toast(e.message, true); rows = []; }
  const { map, markers, lines, origin } = explore;
  markers.clearLayers(); lines.clearLayers(); origin.clearLayers();
  explore.markerById = new Map();
  const pts = [];
  const onRoute = new Set(state.items.flatMap((x) => (x.type === 'transport' && x.transport ? x.transport.connects : [])));
  for (const r of rows) {
    if (!core.hasCoords(r.item)) continue;
    const ll = [r.item.location.lat, r.item.location.lng];
    pts.push(ll);
    const mk = L.marker(ll, { icon: pinIcon(r.item.type, '', r.item.status), title: r.item.name }).bindPopup(popupHtml(r.item, r));
    if (r.item.type === 'transport' || onRoute.has(r.item.id)) mk.on('popupopen', () => highlightRoutes(r.item.id));
    markers.addLayer(mk);
    explore.markerById.set(r.item.id, mk);
  }
  const shownModes = new Set();
  if (filters.lines) {
    for (const ln of core.transportLines(state, rows.map((r) => r.item))) {
      shownModes.add(ln.mode || '');
      L.polyline(linePoints(ln.from, ln.to, ln.mode), lineStyle(ln.mode)).bindTooltip(`${ln.name}${ln.mode ? ` (${modeName(ln.mode)})` : ''}`, { sticky: true }).addTo(lines);
    }
  }
  const lg = document.getElementById('lines-legend');
  if (lg) { lg.innerHTML = linesLegend([...shownModes].filter(Boolean)); lg.hidden = !shownModes.size; }
  const tb = document.querySelector('.lines-toggle');
  if (tb) { tb.classList.toggle('on', !!filters.lines); tb.title = filters.lines ? 'Hide transport lines' : 'Show transport lines'; }
  if (filters.near) {
    const c = [filters.near.lat, filters.near.lng];
    L.marker(c, { icon: L.divIcon({ className: '', html: '<div class="origin-pin"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }), title: filters.near.name }).addTo(origin);
    if (filters.withinKm) L.circle(c, { radius: Number(filters.withinKm) * 1000, color: '#111', weight: 1, fillOpacity: 0.04 }).addTo(origin);
    pts.push(c);
  }
  if (explore.fit) {
    explore.fit = false;
    if (pts.length === 1) map.setView(pts[0], 13);
    else if (pts.length > 1) map.fitBounds(pts, { padding: [30, 30], maxZoom: 15 });
  }

  explore.rows = rows;
  const fb = document.getElementById('filters-btn');
  if (fb) { const n = activeFilterCount(); fb.textContent = n ? `Filters (${n})` : 'Filters'; fb.classList.toggle('on', n > 0); }
  const fd = document.getElementById('filters-done');
  if (fd) fd.textContent = `Show ${rows.length} ${rows.length === 1 ? 'place' : 'places'}`;
  renderList();
}

// A route row (e.g. "Train from A to B") has no pin of its own: it is placed by its stops.
function routeStops(it) {
  if (!it || it.type !== 'transport' || !it.transport || core.hasCoords(it)) return [];
  return core.routesFor(state, it).filter((rt) => rt.route.id === it.id).flatMap((rt) => rt.stops).filter(core.hasCoords);
}
const onMap = (it) => core.hasCoords(it) || routeStops(it).length > 0;

// The list follows the map: only places inside the current view are listed (unless switched off).
function renderList() {
  if (!explore || !explore.rows || !document.getElementById('results')) return;
  const all = explore.rows;
  const noCoords = all.filter((r) => !onMap(r.item)).length;
  let rows = all;
  let inView = false;
  if (filters.inView && explore.map._loaded) {
    const b = explore.map.getBounds();
    const inB = (it) => [0, 360, -360].some((d) => b.contains([it.location.lat, it.location.lng + d]));
    rows = all.filter((r) => (core.hasCoords(r.item) ? inB(r.item) : routeStops(r.item).some(inB)));
    inView = rows.length < all.length - noCoords;
  }
  const shown = rows.slice(0, 300);
  const fxNote = filters.maxCost !== '' && !fx().date ? '<p class="muted small">Exchange rates not loaded yet, so items priced in other currencies are kept as unknown cost.</p>' : '';
  $('#results').innerHTML = `
    <div class="row between"><h3>${rows.length} ${rows.length === 1 ? 'place' : 'places'}${filters.near ? ` near ${esc(filters.near.name)}` : ''}${inView ? ` in view <span class="muted small">of ${all.length}</span>` : ''}</h3>
      <span class="row" style="gap:12px">
      ${noCoords && !filters.near ? `<button class="link small" data-action="tab" data-tab="import">${noCoords} not on the map: fix in Import</button>` : ''}
      <label class="check small" style="display:flex;gap:5px;align-items:center;margin:0"><input type="checkbox" id="f-inview" ${filters.inView ? 'checked' : ''}> List only places in map view</label></span></div>
    ${fxNote}
    ${!state.items.length ? '<p class="muted">Nothing saved yet. Add a place with the + button, import a spreadsheet, or ask Jeeves to add one.</p>' : ''}
    ${shown.map((r) => resultRow(r)).join('')}
    ${rows.length > shown.length ? `<p class="muted small">Showing the first ${shown.length}. Narrow the filters to see the rest.</p>` : ''}`;
}

function resultRow(r) {
  const it = r.item;
  const meta = [core.describePlace(it), core.describeCost(it)].filter(Boolean).join(' · ');
  const stops = r.fix ? [] : routeStops(it);
  const side = r.fix ? ['<span class="neg">No map pin</span>'] : stops.length ? [`Route · ${stops.length} stops`] : [r.km != null ? kmText(r.km) : '', r.mins != null ? `~${core.formatMins(r.mins)} ${modeName(r.mode)}${r.via ? ` via ${r.via}` : ''}` : '', r.open === true ? '<span class="pos">Open</span>' : r.open === false ? '<span class="neg">Closed</span>' : '', seasonBadge(it)].filter(Boolean);
  const find = !r.fix && onMap(it) ? `<button class="findmap" data-action="findOnMap" data-id="${it.id}" title="Zoom the map to ${esc(it.name)}"><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1a5 5 0 0 0-5 5c0 3.6 5 9 5 9s5-5.4 5-9a5 5 0 0 0-5-5z" fill="currentColor"/><circle cx="8" cy="6" r="1.8" fill="#fff"/></svg><span>Find on map</span></button>` : '';
  return `<div class="result t-${it.type}${it.status ? ` st-${it.status}` : ''}" role="button" tabindex="0" data-action="openItem" data-id="${it.id}">
    ${it.image ? `<img class="thumb" src="${esc(it.image)}" data-initial="${esc(it.name.charAt(0).toUpperCase())}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="thumb">${esc(it.name.charAt(0).toUpperCase())}</span>`}
    <span><span class="title">${esc(it.name)}</span><br><span class="typebadge">${TYPE_LABEL[it.type]}${it.transport?.mode ? ` · ${modeName(it.transport.mode)}` : ''}</span>${statusBadge(it)}${meta ? `<span class="meta"> · ${esc(meta)}</span>` : ''}
      ${it.description ? `<br><span class="meta">${esc(it.description.slice(0, 140))}${it.description.length > 140 ? '…' : ''}</span>` : ''}</span>
    <span class="side">${side.length ? `<span>${side.map((x) => (x.startsWith('<') ? x : esc(x))).join('<br>')}</span>` : ''}${find}</span>
  </div>`;
}

// ---------- seasons ----------

// "Dec-Feb", green when it's on this month, grey when not.
function seasonBadge(it) {
  const txt = core.describeSeason(it);
  if (!txt) return '';
  const now = core.inSeason(it, new Date().getMonth());
  return `<span class="${now ? 'pos' : 'muted'}" title="${now ? 'On this month' : 'Not on this month'}">${esc(txt)}</span>`;
}

// ---------- item detail ----------

function openItem(id) {
  const it = itemById(id);
  if (!it) return;
  const trips = state.trips.filter((t) => t.items.includes(it.id));
  const open = it.hours ? core.isOpen(it.hours, core.whenFromDate(new Date())) : null;
  const conn = it.transport?.connects.map((c) => (c === it.id ? 'itself (round trip)' : itemById(c)?.name || '?')) || [];
  const usedBy = state.items.filter((x) => x.transport && x.id !== it.id && x.transport.connects.includes(it.id));
  const dlg = $('#dialog');
  dlg.className = 'wide';
  const ll = core.hasCoords(it) ? `${it.location.lat},${it.location.lng}` : null;
  dlg.innerHTML = `<div class="detail t-${it.type}">
    ${it.image ? `<img class="hero-img" src="${esc(it.image)}" alt="" referrerpolicy="no-referrer">` : ''}
    <div class="row between"><h2 style="margin:0">${esc(it.name)}</h2><span class="typebadge">${TYPE_LABEL[it.type]}${it.transport?.mode ? ` · ${modeName(it.transport.mode)}` : ''}</span></div>
    ${it.description ? `<p>${esc(it.description)}</p>` : ''}
    <dl>
      ${core.describePlace(it) || it.location.address ? `<dt>Where</dt><dd>${esc([it.location.address, core.describePlace(it)].filter(Boolean).join('\n'))}</dd>` : ''}
      ${ll ? `<dt>Coordinates</dt><dd>${esc(ll.replace(',', ', '))}</dd>` : '<dt>Map</dt><dd class="neg">No coordinates yet. Edit it and use “Find on map”.</dd>'}
      ${it.cost ? `<dt>Cost</dt><dd>${esc(core.describeCost(it))}</dd>` : ''}
      ${it.hours ? `<dt>Hours</dt><dd>${esc(it.hours)}${open === true ? ' · <span class="pos">open now</span>' : open === false ? ' · <span class="neg">closed now</span>' : ''}</dd>` : ''}
      ${core.describeSeason(it) ? `<dt>Season</dt><dd>${esc(core.describeSeason(it))}${core.inSeason(it, new Date().getMonth()) ? ' · <span class="pos">on this month</span>' : ' · <span class="neg">not this month</span>'}${!it.season ? ' <span class="muted small">(from opening hours)</span>' : ''}</dd>` : ''}
      <dt>Seen?</dt><dd>${esc(core.STATUS_LABEL[it.status || ''])}${it.statusAt ? ` <span class="muted small">(marked ${esc(it.statusAt.slice(0, 10))})</span>` : ''}</dd>
      ${it.note ? `<dt>My note</dt><dd>${esc(it.note)}</dd>` : ''}
      ${it.link ? `<dt>Link</dt><dd><a href="${esc(it.link)}" target="_blank" rel="noopener noreferrer">${esc(it.link)}</a></dd>` : ''}
      ${it.tags?.length ? `<dt>Tags</dt><dd>${esc(it.tags.join(', '))}</dd>` : ''}
      ${conn.length ? `<dt>Connects</dt><dd>${esc(conn.join(' → '))}${it.transport.duration_mins ? ` (${core.formatMins(it.transport.duration_mins)})` : ''}</dd>` : ''}
      ${usedBy.length ? `<dt>Served by</dt><dd>${usedBy.map((x) => `<button class="link" data-action="openItem" data-id="${x.id}">${esc(x.name)}</button>`).join(', ')}</dd>` : ''}
      ${trips.length ? `<dt>In trips</dt><dd>${trips.map((t) => `<button class="link" data-action="openTrip" data-id="${t.id}">${esc(t.name)}</button>`).join(', ')}</dd>` : ''}
    </dl>
    <div class="row wrap">
      ${navUrl(it) ? `<a class="btn primary" href="${esc(navUrl(it))}" target="_blank" rel="noopener noreferrer">Navigate in Google Maps</a>` : ''}
      <button${navUrl(it) ? '' : ' class="primary"'} data-action="addToTrip" data-id="${it.id}">Add to trip</button>
      ${statusButtons(it)}
      ${onMap(it) ? `<button data-action="findOnMap" data-id="${it.id}">Show on map</button>` : ''}
      ${ll ? `<button data-action="nearItem" data-id="${it.id}">What's near here</button>` : ''}
      ${core.routesFor(state, it).some((rt) => rt.stops.some(core.hasCoords)) ? `<button data-action="showRoutes" data-id="${it.id}">Show routes on map</button>` : ''}
      <button data-action="editItem" data-id="${it.id}">Edit</button>
      <button class="danger" data-action="deleteItem" data-id="${it.id}">Delete</button>
      <button data-close>Close</button>
    </div>
    <p class="muted small">Added ${esc((it.created || '').slice(0, 10))}${it.source ? ` via ${esc(it.source)}` : ''}${it.updated && it.updated !== it.created ? ` · updated ${esc(it.updated.slice(0, 10))}` : ''}</p>
  </div>`;
  dlg.querySelector('[data-close]').onclick = () => dlg.close();
  if (!dlg.open) dlg.showModal();
}

// ---------- item form ----------

function itemForm(id = null, { prefill = null, proposal = null } = {}) {
  const it = id ? itemById(id) : null;
  const v = it || prefill || { name: '', type: filters.types.length === 1 ? filters.types[0] : 'scenic', description: '', note: '', link: '', image: '', tags: [], cost: null, hours: '', location: { country: filters.country || '', region: '', address: '', lat: null, lng: null }, transport: null };
  const transportItems = state.items.filter((x) => x.type === 'transport' && x.id !== id);
  const otherStops = state.items.filter((x) => x.type !== 'transport' && x.id !== id).sort((a, b) => a.name.localeCompare(b.name));
  const conn = v.transport?.connects || [];
  const dlg = $('#dialog');
  dlg.className = 'wide';
  dlg.innerHTML = `<form class="form" novalidate>
    <h2>${it ? `Edit ${esc(it.name)}` : proposal ? 'Check and approve' : 'Add a place'}</h2>
    <div class="two">
      <label>Name<input name="name" required value="${esc(v.name)}" autocomplete="off"></label>
      <label>Type<select name="type">${core.TYPES.map((t) => `<option value="${t}" ${t === v.type ? 'selected' : ''}>${TYPE_LABEL[t]}</option>`).join('')}</select></label>
    </div>
    <label>Description<textarea name="description" rows="3">${esc(v.description)}</textarea></label>
    <label>My note<textarea name="note" rows="2">${esc(v.note)}</textarea></label>
    <fieldset><legend>Where</legend>
      <div class="two"><label>Country<input name="country" value="${esc(v.location.country)}" list="country-list" autocomplete="off"><datalist id="country-list">${countries().map((c) => `<option value="${esc(c)}">`).join('')}</datalist></label>
        <label>Region or city<input name="region" value="${esc(v.location.region)}" autocomplete="off"></label></div>
      <label>Address<input name="address" value="${esc(v.location.address)}" autocomplete="off"></label>
      <div class="two"><label>Latitude<input name="lat" type="number" step="any" value="${esc(v.location.lat ?? '')}"></label><label>Longitude<input name="lng" type="number" step="any" value="${esc(v.location.lng ?? '')}"></label></div>
      <div class="row"><button type="button" data-find>Find on map</button><span class="muted small" data-find-result>Looks up the address, or the name and place, on OpenStreetMap. You can also paste "lat, lng" into Latitude.</span></div>
    </fieldset>
    <fieldset><legend>Cost, hours and season</legend>
      <div class="three"><label>Cost<input name="cost_amount" type="number" min="0" step="any" value="${esc(v.cost?.amount ?? '')}" placeholder="0 = free"></label>
        <label>Currency<input name="currency" value="${esc(v.cost?.currency || '')}" list="ccy-list" maxlength="3" autocomplete="off" style="text-transform:uppercase"><datalist id="ccy-list">${currenciesUsed().map((c) => `<option value="${c}">`).join('')}</datalist></label>
        <label>Cost note<input name="cost_note" value="${esc(v.cost?.note || '')}" placeholder="e.g. free on Sundays"></label></div>
      <label>Opening hours<input name="hours" value="${esc(v.hours)}" placeholder="Mo-Fr 09:00-17:00; Sa 10:00-16:00; Su off" autocomplete="off"><span class="hint">Also "24/7", or seasons like "Jun-Aug Mo-Su 10:00-18:00; Sep-May off". Leave blank if unknown.</span></label>
      <label>Season<input name="season" value="${esc(v.season || '')}" placeholder="e.g. Dec-Feb, Jun-Aug, summer" autocomplete="off"><span class="hint">Months it happens or runs, for festivals, seasonal boats or winter-only events. Words like "summer" follow the hemisphere. Leave blank if it's all year.</span></label>
    </fieldset>
    <fieldset data-transport ${v.type === 'transport' ? '' : 'hidden'}><legend>Transport</legend>
      <div class="two"><label>Mode<select name="mode"><option value="">Station or stop (no mode)</option>${core.MODES.map((m) => `<option value="${m}" ${v.transport?.mode === m ? 'selected' : ''}>${core.MODE_LABEL[m]}</option>`).join('')}</select></label>
        <label>Duration, minutes<input name="duration_mins" type="number" min="0" step="1" value="${esc(v.transport?.duration_mins ?? '')}"></label></div>
      <label>Connects to (in order; Ctrl/long-press for several)<select name="connects" multiple>
        <option value="self" ${it && conn.includes(it.id) ? 'selected' : ''}>This item itself (round trip)</option>
        <optgroup label="Stations and stops">${transportItems.map((x) => `<option value="${x.id}" ${conn.includes(x.id) ? 'selected' : ''}>${esc(x.name)}${core.describePlace(x) ? ` (${esc(core.describePlace(x))})` : ''}</option>`).join('')}</optgroup>
        <optgroup label="Other places (e.g. huts on a hike)">${otherStops.map((x) => `<option value="${x.id}" ${conn.includes(x.id) ? 'selected' : ''}>${esc(x.name)}${core.describePlace(x) ? ` (${esc(core.describePlace(x))})` : ''}</option>`).join('')}</optgroup>
      </select><span class="hint">E.g. a "Glacier Express" train linking the Chur, St. Moritz and Zermatt stations, a multi-day hike linking its huts in order, or a bike trail linking its start and end.</span></label>
    </fieldset>
    <div class="two"><label>Link<input name="link" type="url" value="${esc(v.link)}" placeholder="https://…"></label><label>Image URL<input name="image" type="url" value="${esc(v.image)}" placeholder="https://…"></label></div>
    <label>Tags<input name="tags" value="${esc((v.tags || []).join(', '))}" placeholder="rainy day, kids, sunset"></label>
    <p class="error" hidden></p>
    <div class="row end"><button type="button" data-close>Cancel</button><button class="primary" type="submit">${it ? 'Save' : proposal ? 'Approve' : 'Add'}</button></div>
  </form>`;
  const form = dlg.querySelector('form');
  const err = form.querySelector('.error');
  form.querySelector('[data-close]').onclick = () => dlg.close();
  form.type.addEventListener('change', () => { form.querySelector('[data-transport]').hidden = form.type.value !== 'transport'; });
  form.lat.addEventListener('paste', (e) => {
    const t = (e.clipboardData || window.clipboardData).getData('text');
    const m = t.match(/(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)/);
    if (m) { e.preventDefault(); form.lat.value = m[1]; form.lng.value = m[2]; }
  });
  form.querySelector('[data-find]').addEventListener('click', async () => {
    const out = form.querySelector('[data-find-result]');
    if (!form.name.value.trim() && !form.address.value.trim()) { out.textContent = 'Enter a name or address first.'; return; }
    out.textContent = 'Looking up…';
    try {
      const g = await lookupItemPlace({ name: form.name.value.trim(), address: form.address.value.trim(), region: form.region.value.trim(), country: form.country.value.trim() });
      if (!g) { out.textContent = 'Not found. Try adding the city or a fuller address.'; return; }
      form.lat.value = g.lat; form.lng.value = g.lng;
      if (!form.country.value) form.country.value = g.country;
      if (!form.region.value) form.region.value = g.region;
      out.textContent = `Found: ${g.address}`;
    } catch (e) { out.textContent = e.message; }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const f = Object.fromEntries([...fd.entries()].filter(([k]) => k !== 'connects'));
    f.lat = f.lat === '' ? null : f.lat; f.lng = f.lng === '' ? null : f.lng;
    if (f.type === 'transport') {
      f.connects = fd.getAll('connects').map((x) => (x === 'self' ? (it ? it.id : 'self') : x));
      if (f.duration_mins === '') f.duration_mins = null;
    }
    if (f.cost_amount === '' && !f.cost_note) { f.cost_amount = null; f.cost_note = ''; }
    else if (f.cost_amount === '') f.cost_amount = null;
    if (!f.currency) delete f.currency;
    try {
      if (it) act(core.makeOp('updateItem', { ref: it.id, fields: f }));
      else {
        const draft = core.cleanItem({ ...f, connects: undefined }, null, null);
        const dups = core.similarItems(state, draft);
        if (dups.length && !form.dataset.dupOk) {
          form.dataset.dupOk = '1';
          const list = dups.slice(0, 3).map(core.describeMatch).join(', ');
          throw new Error(`${dups[0].match === 'same' ? 'You already have' : 'This looks like'} ${list}. Press ${proposal ? 'Approve' : 'Add'} again to add it anyway.`);
        }
        const newId = core.uid('it_');
        const item = { id: newId, ...f, connects: f.connects?.map((x) => (x === 'self' ? newId : x)) };
        if (proposal) act(core.makeOp('approveProposal', { ref: proposal, item, source: 'extension' }));
        else act(core.makeOp('addItem', { item, source: 'dashboard' }));
        toast(core.hasCoords(state.items.find((x) => x.id === newId)) ? 'Added' : 'Added. It has no coordinates, so it is not on the map yet.');
      }
      dlg.close();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });
  if (!dlg.open) dlg.showModal();
  form.name.focus();
}

// ---------- trips ----------

function tripPicker(itemId) {
  const it = itemById(itemId);
  const dlg = $('#dialog');
  dlg.className = '';
  const already = new Set(state.trips.filter((t) => t.items.includes(itemId)).map((t) => t.id));
  dlg.innerHTML = `<form class="form">
    <h2>Add ${esc(it.name)} to a trip</h2>
    ${state.trips.length ? `<label>Trip<select name="trip">${state.trips.map((t) => `<option value="${t.id}" ${already.has(t.id) ? 'disabled' : ''}>${esc(t.name)}${already.has(t.id) ? ' (already in it)' : ''}</option>`).join('')}<option value="__new">New trip…</option></select></label>` : '<input type="hidden" name="trip" value="__new">'}
    <label data-new ${state.trips.length ? 'hidden' : ''}>New trip name<input name="name" placeholder="e.g. Norway summer 2027"></label>
    <p class="error" hidden></p>
    <div class="row end"><button type="button" data-close>Cancel</button><button class="primary" type="submit">Add</button></div>
  </form>`;
  const form = dlg.querySelector('form');
  const first = state.trips.find((t) => !already.has(t.id));
  if (form.trip.tagName === 'SELECT') { form.trip.value = first ? first.id : '__new'; form.querySelector('[data-new]').hidden = form.trip.value !== '__new'; form.trip.addEventListener('change', () => { form.querySelector('[data-new]').hidden = form.trip.value !== '__new'; }); }
  form.querySelector('[data-close]').onclick = () => dlg.close();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    try {
      let tripId = form.trip.value;
      if (tripId === '__new') {
        tripId = core.uid('tr_');
        act(core.makeOp('addTrip', { id: tripId, name: form.name.value, items: [itemId] }));
      } else act(core.makeOp('addToTrip', { trip: tripId, item: itemId }));
      dlg.close();
      toast(`Added to ${state.trips.find((t) => t.id === tripId).name}`);
    } catch (ex) { const p = form.querySelector('.error'); p.textContent = ex.message; p.hidden = false; }
  });
  if (!dlg.open) dlg.showModal();
}

function tripForm(id = null) {
  const t = id ? state.trips.find((x) => x.id === id) : null;
  const dlg = $('#dialog');
  dlg.className = '';
  dlg.innerHTML = `<form class="form">
    <h2>${t ? 'Edit trip' : 'New trip'}</h2>
    <label>Name<input name="name" required value="${esc(t?.name || '')}"></label>
    <div class="two"><label>Start<input name="start" type="date" value="${esc(t?.start || '')}"></label><label>End<input name="end" type="date" value="${esc(t?.end || '')}"></label></div>
    <label>Note<textarea name="note" rows="3">${esc(t?.note || '')}</textarea></label>
    <p class="error" hidden></p>
    <div class="row end"><button type="button" data-close>Cancel</button><button class="primary" type="submit">${t ? 'Save' : 'Create'}</button></div>
  </form>`;
  const form = dlg.querySelector('form');
  form.querySelector('[data-close]').onclick = () => dlg.close();
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(form));
    try {
      if (t) act(core.makeOp('updateTrip', { ref: t.id, ...v }));
      else { const nid = core.uid('tr_'); act(core.makeOp('addTrip', { id: nid, ...v })); view = { tab: 'trips', trip: nid }; render(); }
      dlg.close();
    } catch (ex) { const p = form.querySelector('.error'); p.textContent = ex.message; p.hidden = false; }
  });
  dlg.showModal();
}

function renderTrips(main) {
  main.innerHTML = `
    <div class="row between"><h2>Trips</h2><button class="primary" data-action="newTrip">New trip</button></div>
    ${state.trips.length ? `<section class="trip-list">${state.trips.map((t) => {
      const its = core.tripItems(state, t);
      const places = [...new Set(its.map((x) => x.location.region || x.location.country).filter(Boolean))].slice(0, 4);
      return `<button class="card acct" data-action="openTrip" data-id="${t.id}">
        <div class="name">${esc(t.name)}</div>
        <div class="muted small">${t.start ? `${esc(t.start)}${t.end ? ` to ${esc(t.end)}` : ''} · ` : ''}${its.length} ${its.length === 1 ? 'place' : 'places'}</div>
        ${places.length ? `<div class="small" style="margin-top:6px">${esc(places.join(', '))}</div>` : ''}
      </button>`;
    }).join('')}</section>` : '<section class="card empty"><p>No trips yet. Open any place on the Explore map and choose <b>Add to trip</b>, or make one here.</p></section>'}`;
}

function renderTrip(main) {
  const t = state.trips.find((x) => x.id === view.trip);
  if (!t) { view.trip = null; return renderTrips(main); }
  const its = core.tripItems(state, t);
  const withLL = its.filter(core.hasCoords);
  const gmaps = withLL.length >= 2 ? `https://www.google.com/maps/dir/${withLL.slice(0, 10).map((x) => `${x.location.lat},${x.location.lng}`).join('/')}` : null;
  main.innerHTML = `
    <button class="link" data-action="back">← Trips</button>
    <div class="row between"><div><h2>${esc(t.name)}</h2><div class="muted">${t.start ? `${esc(t.start)}${t.end ? ` to ${esc(t.end)}` : ''} · ` : ''}${its.length} ${its.length === 1 ? 'place' : 'places'}</div></div>
      <div class="row wrap">${withLL.length ? `<button data-action="saveTrip" data-id="${t.id}">${offline.list().some((a) => a.id === `trip:${t.id}` && a.complete) ? 'Saved offline ✓' : 'Save offline'}</button>` : ''}<button data-action="editTrip" data-id="${t.id}">Edit</button><button class="danger" data-action="deleteTrip" data-id="${t.id}">Delete</button></div></div>
    ${t.note ? `<p>${esc(t.note)}</p>` : ''}
    ${withLL.length ? '<div id="tripmap" class="map small"></div>' : ''}
    ${gmaps ? `<p class="small"><a href="${gmaps}" target="_blank" rel="noopener noreferrer">Open the route in Google Maps</a>${withLL.length > 10 ? ' (first 10 stops)' : ''}</p>` : ''}
    <section class="card">
      ${its.length ? its.map((it, i) => `<div class="trip-row t-${it.type}">
        <span class="n">${i + 1}</span>
        <span><button class="link" data-action="openItem" data-id="${it.id}">${esc(it.name)}</button><div class="muted small">${esc([TYPE_LABEL[it.type], core.describePlace(it), core.describeCost(it), i > 0 && core.hasCoords(it) && core.hasCoords(its[i - 1]) ? `${kmText(core.distanceKm(its[i - 1].location, it.location))} from previous` : ''].filter(Boolean).join(' · '))}</div></span>
        <span class="row"><button class="icon" title="Move up" aria-label="Move up" data-action="moveTrip" data-id="${it.id}" data-by="-1" ${i === 0 ? 'disabled' : ''}>↑</button><button class="icon" title="Move down" aria-label="Move down" data-action="moveTrip" data-id="${it.id}" data-by="1" ${i === its.length - 1 ? 'disabled' : ''}>↓</button><button class="icon" title="Remove from trip" aria-label="Remove from trip" data-action="removeFromTrip" data-id="${it.id}">✕</button></span>
      </div>`).join('') : '<p class="muted">No places yet. Find places on the Explore map and choose <b>Add to trip</b>.</p>'}
      ${its.length < t.items.length ? `<p class="muted small">${t.items.length - its.length} item(s) in this trip were deleted.</p>` : ''}
    </section>`;
  if (withLL.length) {
    const map = L.map('tripmap');
    maps.push(map);
    setTimeout(drawMyLocation, 0);
    baseMap(map);
    const pts = [];
    its.forEach((it, i) => {
      if (!core.hasCoords(it)) return;
      const ll = [it.location.lat, it.location.lng];
      pts.push(ll);
      L.marker(ll, { icon: pinIcon(it.type, String(i + 1)), title: it.name }).bindPopup(popupHtml(it)).addTo(map);
    });
    if (pts.length > 1) L.polyline(pts, { color: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(), weight: 3, opacity: 0.7, dashArray: '8 6' }).addTo(map);
    for (const ln of core.transportLines(state, its)) L.polyline(linePoints(ln.from, ln.to, ln.mode), { ...lineStyle(ln.mode), opacity: 0.6 }).bindTooltip(ln.name, { sticky: true }).addTo(map);
    if (pts.length === 1) map.setView(pts[0], 12); else map.fitBounds(pts, { padding: [30, 30], maxZoom: 14 });
    map.on('popupopen', (e) => { e.popup.getElement().querySelectorAll('[data-action]').forEach((b) => b.addEventListener('click', () => map.closePopup())); });
  }
}

// ---------- saved offline areas ----------

const mb = (n) => (n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const inBounds = (it, b) => core.hasCoords(it) && it.location.lat >= b.south && it.location.lat <= b.north && [0, 360, -360].some((d) => it.location.lng + d >= b.west && it.location.lng + d <= b.east);

function viewArea(map) {
  const v = map.getBounds();
  const bounds = { west: v.getWest(), east: Math.min(v.getEast(), v.getWest() + 359.99), south: v.getSouth(), north: v.getNorth() };
  const count = {};
  for (const it of state.items) if (inBounds(it, bounds)) for (const k of [it.location.region, it.location.country]) if (k) count[k] = (count[k] || 0) + 1;
  const its = state.items.filter((it) => inBounds(it, bounds)).length;
  // Named after the town if nearly everything is in one, else the country.
  const regions = new Set(state.items.map((it) => it.location.region));
  const best = Object.entries(count).filter(([, n]) => n >= its * 0.6).sort((a, b) => regions.has(b[0]) - regions.has(a[0]) || b[1] - a[1])[0];
  return { id: core.uid('area_'), kind: 'view', name: best ? best[0] : '', bounds };
}

function tripArea(t) {
  const pts = core.tripItems(state, t).filter(core.hasCoords).map((x) => x.location);
  const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
  const pad = 0.05;
  return { id: `trip:${t.id}`, kind: 'trip', trip: t.id, name: t.name, bounds: { west: Math.min(...lngs) - pad, east: Math.max(...lngs) + pad, south: Math.min(...lats) - pad, north: Math.max(...lats) + pad } };
}

// What to download for an area as things are now: places may have been added since it was saved.
function areaJob(a) {
  const trip = a.trip && state.trips.find((t) => t.id === a.trip);
  const base = trip && core.tripItems(state, trip).some(core.hasCoords) ? { ...a, ...tripArea(trip) } : a;
  const its = trip ? core.tripItems(state, trip) : state.items.filter((it) => inBounds(it, base.bounds));
  return { id: base.id, kind: base.kind, trip: base.trip || null, name: base.name, bounds: base.bounds, points: its.filter(core.hasCoords).map((x) => ({ lat: x.location.lat, lng: x.location.lng })), photos: its.map((x) => x.image).filter((u) => /^https:/.test(u || '')) };
}

const detailText = (z) => (z >= 14 ? 'every street' : z >= 12 ? 'most roads and paths' : z >= 9 ? 'main roads and towns' : 'only cities and motorways');

function saveAreaDialog(area, { refresh = false } = {}) {
  if (!online) { toast('Saving a map needs a connection', true); return; }
  const job = areaJob(area);
  const p = offline.plan(job);
  const photos = Math.min(new Set(job.photos).size, offline.MAX_PHOTOS);
  const existing = offline.list().find((a) => a.id === area.id);
  const dlg = $('#dialog');
  dlg.className = '';
  dlg.innerHTML = `<form class="form">
    <h2>${existing ? 'Update offline copy' : 'Save for offline'}</h2>
    <label>Name<input name="name" required maxlength="60" value="${esc(job.name)}" placeholder="e.g. Kyoto" ${job.kind === 'trip' ? 'readonly' : ''}></label>
    <p style="margin:0">The map will show <b>${detailText(p.areaZoom)}</b> across the whole area${p.placeZoom > p.areaZoom ? `, and <b>${detailText(p.placeZoom)}</b> around your ${plural(job.points.length, 'place')}` : ''}.${p.areaZoom < 12 && job.kind === 'view' ? ' Zoom in first if you want more detail everywhere.' : ''}</p>
    <p class="muted small" style="margin:0">About ${mb(p.estimate)} of map${photos ? `, plus ${plural(photos, 'photo')}` : ''}. Wi-Fi is best. Keep the app open until it finishes.</p>
    <div data-prog hidden><div class="progress"><div style="width:0"></div></div><p class="muted small" data-msg style="margin:6px 0 0"></p></div>
    <p class="error" hidden></p>
    <div class="row end"><button type="button" data-close>Cancel</button><button class="primary" type="submit">${existing ? 'Update' : 'Save'}</button></div>
  </form>`;
  const form = dlg.querySelector('form');
  const cancel = form.querySelector('[data-close]');
  const err = form.querySelector('.error');
  const ctl = new AbortController();
  let running = false;
  cancel.onclick = () => { if (running) ctl.abort(); else dlg.close(); };
  dlg.addEventListener('close', () => ctl.abort(), { once: true });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (running) return;
    running = true;
    form.querySelector('[type=submit]').disabled = true;
    cancel.textContent = 'Stop';
    err.hidden = true;
    form.querySelector('[data-prog]').hidden = false;
    const bar = form.querySelector('.progress > div'), msg = form.querySelector('[data-msg]');
    msg.textContent = 'Starting…';
    const lock = await navigator.wakeLock?.request('screen').catch(() => null);
    try {
      const a = await offline.save({ ...job, name: form.name.value.trim() }, { signal: ctl.signal, refresh, onProgress: ({ done, total, bytes }) => { bar.style.width = `${(done / total) * 100}%`; msg.textContent = `${done.toLocaleString()} of ${total.toLocaleString()} · ${mb(bytes)} downloaded`; } });
      if (a.complete) toast(`${a.name} is ready offline${a.photoFails ? ` (${plural(a.photoFails, 'photo')} couldn't be saved)` : ''}`);
      else toast(`${a.problem} Settings → Offline has what was saved.`, true);
      if (form.isConnected && dlg.open) dlg.close();
      if (view.tab !== 'explore') render();
    } catch (ex) {
      err.textContent = `Couldn't save: ${ex.message}`; err.hidden = false;
      form.querySelector('[type=submit]').disabled = false; cancel.textContent = 'Cancel';
    } finally { running = false; lock?.release().catch(() => {}); }
  });
  if (!dlg.open) dlg.showModal();
}

function offlineCard() {
  const areas = offline.list();
  return `<section class="card" id="offline-card">
      <h3>Offline</h3>
      <p class="muted small">Your places, trips and notes always work without a signal, and changes you make are saved to GitHub once you're back online. Street maps and photos need saving first: open the area on the Explore map and press <b>Save</b>, or press <b>Save offline</b> on a trip.</p>
      ${areas.map((a) => `<div class="offline-row">
        <div><b>${esc(a.name)}</b><div class="muted small">${a.kind === 'trip' ? 'Trip · ' : ''}${mb(a.bytes)} on this device${a.savedAt ? ` · saved ${esc(a.savedAt.slice(0, 10))}` : ''}${a.photos.length ? ` · ${plural(a.photos.length, 'photo')}` : ''}</div>${a.complete ? '' : `<div class="neg small">Not finished. ${esc(a.problem)}</div>`}</div>
        <div class="row"><button data-action="updateArea" data-id="${esc(a.id)}">${a.complete ? 'Update' : 'Finish'}</button><button class="danger" data-action="deleteArea" data-id="${esc(a.id)}">Delete</button></div>
      </div>`).join('') || '<p class="muted">No areas saved on this device yet.</p>'}
    </section>`;
}

// ---------- proposals (from the Chrome extension) ----------

const propPick = {}; // proposal id -> chosen candidate index (until approved)

// The proposal as item fields, with the chosen candidate's location, ready for the form or
// for approving as it is. Opening hours the dashboard can't read move into the note.
function proposalFields(p) {
  const f = core.cloneState(p.item || {});
  f.location = Object.assign({ country: '', region: '', address: '', lat: null, lng: null }, f.location || {});
  const c = propPick[p.id] != null ? p.candidates?.[propPick[p.id]] : null;
  if (c) f.location = { country: c.country || '', region: c.region || '', address: c.address || '', lat: c.lat, lng: c.lng };
  if (f.hours && !core.parseHours(f.hours)) {
    f.note = [f.note, `Opening hours (OpenStreetMap): ${f.hours}`].filter(Boolean).join('\n');
    f.hours = '';
  }
  f.tags = f.tags || [];
  f.cost = f.cost || null;
  f.transport = f.type === 'transport' ? Object.assign({ mode: '', connects: [], duration_mins: null }, f.transport || {}) : null;
  return f;
}

function proposalDuplicate(p) {
  if (p.duplicateOf && itemById(p.duplicateOf.id)) return itemById(p.duplicateOf.id);
  try { return core.similarItems(state, core.cleanItem({ ...proposalFields(p), id: 'x' }))[0]?.item || null; } catch { return null; }
}

function approveProposal(p) {
  const f = proposalFields(p);
  const { transport, ...rest } = f;
  const item = { id: core.uid('it_'), ...rest, ...(f.type === 'transport' ? { mode: transport.mode, duration_mins: transport.duration_mins } : {}) };
  act(core.makeOp('approveProposal', { ref: p.id, item, source: 'extension' }));
}

function renderProposals(main) {
  const ps = state.proposals.slice().sort((a, b) => String(b.created).localeCompare(String(a.created)));
  const ready = ps.filter((p) => core.hasCoords(proposalFields(p)) && !proposalDuplicate(p));
  main.innerHTML = `
    <div class="row between"><h2>Proposals</h2>${ready.length > 1 ? `<button data-action="approveAllProposals">Approve all ${ready.length} with a location</button>` : ''}</div>
    ${ps.length ? `${ps.some((p) => core.hasCoords(proposalFields(p))) ? '<div id="propmap" class="map small"></div>' : ''}
      <section class="proposals">${ps.map(proposalCard).join('')}</section>`
    : `<section class="card empty"><p>No proposals waiting.</p><p class="muted">Install the <b>Jeeves Travel</b> Chrome extension (in this repo's <code>extension</code> folder), then highlight a place name on any page and right-click → <b>Propose for Jeeves Travel</b>. It is looked up and appears here for you to approve.</p></section>`}`;
  for (const sel of main.querySelectorAll('select[data-pick]')) {
    sel.addEventListener('change', () => { propPick[sel.dataset.pick] = Number(sel.value); render(); });
  }
  if (!main.querySelector('#propmap')) return;
  const map = L.map('propmap');
  maps.push(map);
  baseMap(map);
  const pts = [];
  ps.forEach((p, i) => {
    const f = proposalFields(p);
    if (!core.hasCoords(f)) return;
    const ll = [f.location.lat, f.location.lng];
    pts.push(ll);
    L.marker(ll, { icon: pinIcon(f.type, String(i + 1)), title: f.name }).on('click', () => document.getElementById(`prop-${p.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })).bindTooltip(esc(f.name)).addTo(map);
  });
  if (pts.length === 1) map.setView(pts[0], 12); else map.fitBounds(pts, { padding: [30, 30], maxZoom: 14 });
}

function proposalCard(p, i) {
  const f = proposalFields(p);
  const dup = proposalDuplicate(p);
  const place = [f.location.region, f.location.country].filter(Boolean).join(', ');
  const cands = p.candidates || [];
  const src = p.source || {};
  return `<article class="card proposal t-${f.type}" id="prop-${esc(p.id)}">
    ${f.image ? `<img class="thumb" src="${esc(f.image)}" data-initial="${i + 1}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="thumb">${i + 1}</span>`}
    <div class="body">
      <div class="row between"><h3 style="margin:0">${core.hasCoords(f) ? `<span class="muted">${i + 1}.</span> ` : ''}${esc(f.name)}</h3><span class="typebadge">${TYPE_LABEL[f.type] || esc(f.type)}${f.transport?.mode ? ` · ${modeName(f.transport.mode)}` : ''}</span></div>
      <div class="muted small">${place ? esc(place) : '<span class="neg">Location not found. Use Edit and approve, or pick a match below.</span>'}${f.hours ? ` · ${esc(f.hours)}` : ''}${f.cost && f.cost.amount === 0 ? ' · free' : ''}</div>
      ${f.description ? `<p class="small">${esc(f.description.slice(0, 280))}${f.description.length > 280 ? '…' : ''}</p>` : ''}
      ${dup ? `<p class="small neg">You may already have <button class="link" data-action="openItem" data-id="${dup.id}">${esc(dup.name)}</button>${core.describePlace(dup) ? ` in ${esc(core.describePlace(dup))}` : ''}.</p>` : ''}
      ${cands.length > 1 ? `<label class="small muted pick">Not the right place? <select data-pick="${esc(p.id)}">${cands.map((c, ci) => `<option value="${ci}" ${(propPick[p.id] ?? 0) === ci ? 'selected' : ''}>${esc(c.address)}${c.osm ? ` (${esc(c.osm.replace('/', ': ').replace(/_/g, ' '))})` : ''}</option>`).join('')}</select></label>` : ''}
      <p class="small muted">${src.url ? `Spotted on <a href="${esc(src.url)}" target="_blank" rel="noopener noreferrer">${esc(src.title || src.url)}</a>` : 'Proposed'} · ${esc(String(p.created || '').slice(0, 10))}${f.link && f.link !== src.url ? ` · <a href="${esc(f.link)}" target="_blank" rel="noopener noreferrer">link</a>` : ''}</p>
      <div class="row wrap" style="margin:0">
        <button class="primary" data-action="approveProposal" data-id="${esc(p.id)}">Approve</button>
        <button data-action="editProposal" data-id="${esc(p.id)}">Edit and approve</button>
        <button class="danger" data-action="dismissProposal" data-id="${esc(p.id)}">Dismiss</button>
      </div>
    </div>
  </article>`;
}

// ---------- import ----------

let imp = null; // { file, book, sheet, headers, body, map, defaultType, currency, geocode }

function missingCoordsHtml() {
  const miss = state.items.filter((it) => !onMap(it)).sort((a, b) => a.name.localeCompare(b.name));
  return `<h2 style="margin-top:22px">Places missing coordinates (${miss.length})</h2>
    <section class="card results">
      ${miss.length ? `<p class="muted small">These aren't on the map yet. Click one to see its details, then Edit (use “Find on map” or type the latitude and longitude) or Delete it.</p>${miss.map((it) => resultRow({ item: it, fix: true })).join('')}` : '<p class="muted">Every place has a map pin.</p>'}
    </section>`;
}

// ---------- photo finder (free photos from Wikimedia Commons, looked up from this device) ----------

let photoQ = null; // review: { ids, i, cands, loading } | auto: { auto: true, done, set, total }
const PHOTO_STOP = new Set('the of and de la le du des der die das station stop walk track museum park new old house beach river airport road island bridge street centre center bay point square market restaurant hotel trail tower church lake valley village city castle temple shrine falls mount mt national start end top base cafe bar food hut jpg jpeg png file img dsc'.split(' '));
const photoToks = (s) => new Set(String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]{3,}/g)?.filter((w) => !PHOTO_STOP.has(w)) || []);
const photoMissing = () => state.items.filter((it) => !it.image && core.hasCoords(it));
const commonsUrl = (file) => `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file.replace(/ /g, '_'))}?width=800`;

// Nearby Commons photos for a place, best first: file name matches the place's own name (not just its town), then nearest.
async function commonsNear(it) {
  const { lat, lng } = it.location;
  const r = ['scenic', 'town', 'active'].includes(it.type) ? 1000 : 400;
  const u = `https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=geosearch&ggscoord=${lat}%7C${lng}&ggsradius=${r}&ggsnamespace=6&ggslimit=40&prop=imageinfo%7Ccoordinates&colimit=max&iiprop=url&iiurlwidth=320`;
  let d;
  for (let a = 0; ; a++) {
    // Commons sometimes asks busy clients to slow down; wait and try again a few times.
    try { const res = await fetch(u); if (res.ok) { d = await res.json(); break; } if (a >= 3) throw new Error(`Wikimedia Commons answered ${res.status}`); } catch (ex) { if (a >= 3) throw new Error(`Couldn't reach Wikimedia Commons (${ex.message})`); }
    await new Promise((r) => setTimeout(r, 1500 * (a + 1)));
  }
  const own = photoToks(it.name);
  for (const w of photoToks([it.location.region, it.location.address, it.location.country].join(' '))) own.delete(w);
  return Object.values(d.query?.pages || {})
    .filter((p) => /\.(jpe?g|png|webp)$/i.test(p.title) && p.imageinfo?.[0]?.thumburl)
    .map((p) => {
      const c = p.coordinates?.[0];
      const file = p.title.replace(/^File:/, '');
      const hit = [...photoToks(file)].some((w) => own.has(w));
      return { file, thumb: p.imageinfo[0].thumburl, dist: c ? Math.round(core.distanceKm({ lat, lng }, { lat: c.lat, lng: c.lon }) * 1000) : null, match: hit };
    })
    .sort((a, b) => (b.match - a.match) || ((a.dist ?? 1e9) - (b.dist ?? 1e9)))
    .slice(0, 9);
}

function photosHtml() {
  const miss = photoMissing();
  const head = `<h2 style="margin-top:22px">Places without a photo (${miss.length})</h2>`;
  if (photoQ?.auto) {
    return `${head}<section class="card"><p>Checking ${photoQ.done} of ${photoQ.total}… added ${photoQ.set} photo(s).</p><div class="progress"><div style="width:${(photoQ.done / Math.max(1, photoQ.total)) * 100}%"></div></div><div class="row" style="margin-top:10px"><button data-action="photoStop">Stop</button></div></section>`;
  }
  if (photoQ) {
    const it = state.items.find((x) => x.id === photoQ.ids[photoQ.i]);
    if (!it) { photoQ = null; return photosHtml(); }
    const cands = photoQ.cands || [];
    return `${head}<section class="card">
      <div class="row between"><h3>${esc(it.name)}</h3><span class="muted small">${photoQ.i + 1} of ${photoQ.ids.length}</span></div>
      <p class="muted small">${esc([it.location.region, it.location.country].filter(Boolean).join(', '))}. Tap a photo to use it.</p>
      ${photoQ.loading ? '<p class="muted">Looking for photos nearby…</p>' : photoQ.error ? `<p class="neg small">${esc(photoQ.error)}</p>` : cands.length ? `<div class="photo-grid">${cands.map((c, n) => `<button class="photo-pick${c.match ? ' match' : ''}" data-action="photoPick" data-n="${n}" title="${esc(c.file)}"><img src="${esc(c.thumb)}" alt="" loading="lazy"><span>${c.match ? 'Name match · ' : ''}${c.dist != null ? `${c.dist} m` : ''}</span></button>`).join('')}</div>` : '<p class="muted">No photos on Wikimedia Commons near this pin.</p>'}
      <div class="row" style="margin-top:10px"><button data-action="photoSkip">Skip</button><button data-action="photoStop">Stop</button></div>
    </section>`;
  }
  return `${head}<section class="card">
    <p class="small">Looks for free photos on Wikimedia Commons taken near each pin. <b>Fill confident matches</b> adds a photo by itself only when the file name matches the place. <b>Review one by one</b> shows the nearby photos so you can pick or skip.</p>
    <div class="row"><button class="primary" data-action="photoAuto" ${miss.length ? '' : 'disabled'}>Fill confident matches</button><button data-action="photoReview" ${miss.length ? '' : 'disabled'}>Review one by one</button></div>
  </section>`;
}

async function photoLoad() {
  const it = state.items.find((x) => x.id === photoQ.ids[photoQ.i]);
  Object.assign(photoQ, { loading: true, error: '', cands: [] });
  render();
  try { photoQ.cands = await commonsNear(it); } catch (ex) { photoQ.error = ex.message; }
  if (photoQ) { photoQ.loading = false; render(); }
}

function photoNext() {
  photoQ.i++;
  if (photoQ.i >= photoQ.ids.length) { photoQ = null; toast('Reviewed every place without a photo'); render(); return; }
  photoLoad();
}

async function photoAuto() {
  const miss = photoMissing();
  photoQ = { auto: true, done: 0, set: 0, total: miss.length };
  render();
  for (const it of miss) {
    if (!photoQ?.auto) break;
    try {
      const best = (await commonsNear(it))[0];
      if (best?.match) {
        const o = core.makeOp('updateItem', { ref: it.id, fields: { image: commonsUrl(best.file) } });
        core.applyOp(core.cloneState(state), o);
        pending.push(o); saveLS(LS.pending, pending); rebuild();
        photoQ.set++;
      }
    } catch { /* skip this one */ }
    photoQ.done++;
    if (photoQ.done % 5 === 0 || photoQ.done === photoQ.total) render();
    await new Promise((r) => setTimeout(r, 250));
  }
  const n = photoQ?.set || 0;
  photoQ = null;
  scheduleSync(500);
  toast(`Added ${n} photo(s). Use Review one by one for the rest.`);
  render();
}

function renderImport(main) {
  if (!imp) {
    main.innerHTML = `
      <h2>Import a spreadsheet</h2>
      <section class="card">
        <p>Pick an Excel (.xlsx) or CSV file. Each row becomes a place. Columns are matched by their headings (Name, Type or Category, City, Country, Latitude, Longitude, Price, Currency, Opening hours, Season, Link, Notes…) and you can fix the matching before anything is saved.</p>
        <p class="muted small">Once imported, the places are stored in your travel-data repo in its own format; the spreadsheet isn't needed any more.</p>
        <input type="file" id="imp-file" accept=".xlsx,.csv,.tsv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv">
      </section>
      ${photosHtml()}
      ${missingCoordsHtml()}`;
    $('#imp-file').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const book = await readSpreadsheet(new Uint8Array(await file.arrayBuffer()), file.name, inflateRaw);
        if (!book.sheets.length) throw new Error('No sheets found in that file');
        imp = { file: file.name, book, defaultType: 'scenic', currency: '', geocode: true };
        pickSheet(book.sheets.find((s) => s.rows.length > 1)?.name || book.sheets[0].name);
        render();
      } catch (ex) { toast(ex.message, true); }
    });
    return;
  }
  const { items, problems } = core.rowsToItems(imp.body, imp.map, { defaultType: imp.defaultType, defaultCurrency: imp.currency });
  const dupNames = new Set(), similar = new Map();
  for (const r of items) {
    let m = [];
    try { m = core.similarItems(state, core.cleanItem({ ...r, connects: undefined }, null, null)); } catch { /* row problems are listed separately */ }
    if (m[0]?.match === 'same') dupNames.add(r.id); else if (m.length) similar.set(r.id, m[0]);
  }
  const fresh = items.filter((r) => !dupNames.has(r.id));
  const noLL = fresh.filter((r) => !(r.lat != null && r.lat !== '') && !isRouteRow(r)).length;
  const unknownTypes = imp.map.type != null ? [...new Set(imp.body.map((r) => String(r[imp.map.type] ?? '').trim()).filter((x) => x && !core.guessType(x)))] : [];
  const fieldLabel = { name: 'Name *', type: 'Type', description: 'Description', note: 'Note', link: 'Link', image: 'Image URL', cost: 'Cost', currency: 'Currency', cost_note: 'Cost note', hours: 'Opening hours', season: 'Season (months)', country: 'Country', region: 'Region / city', address: 'Address', lat: 'Latitude', lng: 'Longitude', coords: 'Coordinates ("lat, lng")', status: 'Seen / return', tags: 'Tags', mode: 'Transport mode', connects: 'Connects to (names, ; separated)', duration_mins: 'Duration (min)' };
  main.innerHTML = `
    <div class="row between"><h2>Import ${esc(imp.file)}</h2><button data-action="cancelImport">Start over</button></div>
    <section class="card">
      <div class="row wrap">
        ${imp.book.sheets.length > 1 ? `<label class="form">Sheet<select id="imp-sheet">${imp.book.sheets.map((s) => `<option ${s.name === imp.sheet ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>` : ''}
        <label class="form">Type when the row has none<select id="imp-type">${core.TYPES.map((t) => `<option value="${t}" ${t === imp.defaultType ? 'selected' : ''}>${TYPE_LABEL[t]}</option>`).join('')}</select></label>
        <label class="form">Currency when the row has none<input id="imp-ccy" value="${esc(imp.currency)}" maxlength="3" placeholder="e.g. NOK" style="text-transform:uppercase"></label>
      </div>
      <h3>Columns</h3>
      <table class="map-table"><tbody>${core.IMPORT_FIELDS.map((f) => `<tr><td>${fieldLabel[f]}</td><td><select data-field="${f}"><option value="">(none)</option>${imp.headers.map((h, i) => `<option value="${i}" ${imp.map[f] === i ? 'selected' : ''}>${esc(h || `Column ${i + 1}`)}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>
      ${unknownTypes.length ? `<p class="small">Type values I couldn't match, which become <b>${TYPE_LABEL[imp.defaultType]}</b>: ${esc(unknownTypes.slice(0, 12).join(', '))}${unknownTypes.length > 12 ? '…' : ''}</p>` : ''}
    </section>
    <section class="card">
      <h3>Preview: ${fresh.length} new place(s)${dupNames.size ? `, ${dupNames.size} already saved (skipped)` : ''}</h3>
      ${similar.size ? `<details open><summary class="neg">${similar.size} new place(s) look like ones you already have. They will still be imported.</summary><ul class="small">${[...similar].slice(0, 30).map(([id, m]) => `<li>${esc(items.find((r) => r.id === id).name)} looks like ${esc(core.describeMatch(m))}</li>`).join('')}</ul></details>` : ''}
      <div class="preview"><table><thead><tr><th>Name</th><th>Type</th><th>Place</th><th>Cost</th><th>Lat, lng</th></tr></thead><tbody>
        ${fresh.slice(0, 50).map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.type)}${r.mode ? ` (${esc(r.mode)})` : ''}</td><td>${esc([r.region, r.country].filter(Boolean).join(', '))}</td><td>${esc(r.cost ?? '')} ${esc(r.currency || '')}</td><td>${r.lat ? `${esc(r.lat)}, ${esc(r.lng)}` : '<span class="muted">none</span>'}</td></tr>`).join('')}
      </tbody></table></div>
      ${fresh.length > 50 ? `<p class="muted small">…and ${fresh.length - 50} more.</p>` : ''}
      ${problems.length ? `<details><summary>${problems.length} note(s) about rows</summary><ul class="small">${problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></details>` : ''}
      ${noLL ? `<label class="check" style="display:flex;gap:6px;align-items:center;margin:10px 0"><input type="checkbox" id="imp-geo" ${imp.geocode ? 'checked' : ''}> Look up coordinates for the ${noLL} place(s) without them (about ${Math.ceil(noLL * 1.1 / 60)} min, using OpenStreetMap)</label>` : ''}
      <div class="progress" id="imp-progress" hidden><div></div></div>
      <p class="muted small" id="imp-msg"></p>
      <div class="row"><button class="primary" data-action="runImport" ${fresh.length && imp.map.name != null ? '' : 'disabled'}>Import ${fresh.length} place(s)</button></div>
    </section>`;
  $('#imp-sheet')?.addEventListener('change', (e) => { pickSheet(e.target.value); render(); });
  $('#imp-type').addEventListener('change', (e) => { imp.defaultType = e.target.value; render(); });
  $('#imp-ccy').addEventListener('change', (e) => { imp.currency = e.target.value.trim().toUpperCase(); try { if (imp.currency) core.checkCurrency(imp.currency); } catch (ex) { toast(ex.message, true); imp.currency = ''; } render(); });
  $('#imp-geo')?.addEventListener('change', (e) => { imp.geocode = e.target.checked; });
  main.querySelectorAll('[data-field]').forEach((sel) => sel.addEventListener('change', () => {
    const f = sel.dataset.field;
    if (sel.value === '') delete imp.map[f]; else imp.map[f] = Number(sel.value);
    render();
  }));
}

function pickSheet(name) {
  const sh = imp.book.sheets.find((s) => s.name === name);
  const { headers, body } = splitHeader(sh.rows);
  Object.assign(imp, { sheet: name, headers, body, map: core.guessColumns(headers) });
}

const isRouteRow = (r) => r.type === 'transport' && r.connects && String(r.connects).trim() !== '';

async function runImport() {
  const { items } = core.rowsToItems(imp.body, imp.map, { defaultType: imp.defaultType, defaultCurrency: imp.currency });
  const fresh = items.filter((r) => !core.duplicatesOf(state, core.cleanItem({ ...r, connects: undefined }, null, null)).length);
  const btn = document.querySelector('[data-action="runImport"]');
  btn.disabled = true;
  // Routes (rows that link stops) are placed by their stops, so they're never looked up.
  const need = imp.geocode ? fresh.filter((r) => !(r.lat != null && r.lat !== '') && !isRouteRow(r)) : [];
  if (need.length) {
    const bar = $('#imp-progress'); const msg = $('#imp-msg');
    bar.hidden = false;
    let found = 0;
    for (let i = 0; i < need.length; i++) {
      msg.textContent = `Looking up ${i + 1} of ${need.length}: ${need[i].name}`;
      try { const g = await lookupItemPlace(need[i]); if (g) { Object.assign(need[i], { lat: g.lat, lng: g.lng }); if (!need[i].country) need[i].country = g.country; if (!need[i].region) need[i].region = g.region; found++; } } catch { /* keep going */ }
      bar.firstElementChild.style.width = `${((i + 1) / need.length) * 100}%`;
    }
    msg.textContent = `Found coordinates for ${found} of ${need.length}.`;
  }
  try {
    act(core.makeOp('importItems', { items: fresh, file: imp.file, source: 'import' }));
    toast(`Imported ${fresh.length} place(s)`);
    imp = null;
    filters = { ...DEFAULT_FILTERS };
    saveLS(LS.filters, filters);
    fitNext = true;
    view = { tab: 'explore', trip: null };
    render();
  } catch (ex) { toast(ex.message, true); btn.disabled = false; }
}

async function inflateRaw(data) {
  const ds = new DecompressionStream('deflate-raw');
  const out = new Blob([data]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

// ---------- settings ----------

function renderSettings(main) {
  main.innerHTML = `
    <h2>Settings</h2>
    <form class="card form" id="settings-form">
      <label>GitHub username<input name="owner" value="${esc(settings.owner)}" required autocomplete="off" autocapitalize="off"></label>
      <label>Data repo name<input name="repo" value="${esc(settings.repo)}" required autocomplete="off" autocapitalize="off"></label>
      <label>Branch<input name="branch" value="${esc(settings.branch)}" required autocapitalize="off"></label>
      <label>Access token<input name="token" type="password" value="${esc(settings.token)}" required autocomplete="off" placeholder="github_pat_…"></label>
      ${settings.borrowed ? '<p class="small">This token was copied from the expenses app on this device. It works here once you add <b>travel-data</b> to that token\'s repository access on GitHub.</p>' : ''}
      <p class="muted small">Use a fine-grained token that can access travel-data with Contents: Read and write. It is stored only in this browser.</p>
      <div class="row"><button class="primary" type="submit">Save and connect</button></div>
    </form>
    <section class="card">
      <h3>Location</h3>
      <label class="check" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="set-loc" ${locOn ? 'checked' : ''}> Show my location on the map</label>
      <p class="muted small">Off by default. When you turn it on, your browser asks for location permission. Your position is only used on this device to draw the blue dot and for "near my location" searches; it is never saved to GitHub. Turning this off stops tracking straight away.</p>
    </section>
    ${offlineCard()}
    <section class="card">
      <h3>Sync</h3>
      <p class="muted">${state.items.length} place(s), ${state.trips.length} trip(s). ${pending.length ? `${pending.length} change(s) waiting to be saved.` : 'Everything is saved.'} ${sync.error ? `Last error: ${esc(sync.error)}` : ''}</p>
      <p class="muted small">Exchange rates: ${fx().date ? `${esc(fx().date)}${state.fx.date ? '' : ' (fetched live; the weekly Action will save them)'}` : 'not loaded'}.</p>
      <div class="row wrap">
        <button data-action="pull">Sync now</button>
        <button data-action="export">Download backup</button>
        ${pending.length ? '<button class="danger" data-action="discard">Discard unsaved changes</button>' : ''}
      </div>
      ${pending.length ? `<ul class="small">${pending.map((o) => `<li>${esc(core.describeOp(o, state))}</li>`).join('')}</ul>` : ''}
    </section>`;
  $('#set-loc').addEventListener('change', (e) => {
    locOn = e.target.checked; saveLS(LS.loc, locOn);
    if (locOn) { startLocation(); toast('Location on'); } else { stopLocation(); toast('Location off'); }
  });
  $('#settings-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    settings = { owner: f.get('owner').trim(), repo: f.get('repo').trim(), branch: f.get('branch').trim() || 'main', token: f.get('token').trim() };
    saveLS(LS.settings, settings);
    remote = null; saveLS(LS.cache, null);
    rebuild();
    toast('Connecting…');
    doSync().then(() => { if (!sync.error) { toast('Connected'); view = { tab: 'explore', trip: null }; render(); } });
  });
}

// ---------- events ----------

document.addEventListener('change', (e) => {
  if (e.target.id !== 'f-inview') return;
  filters.inView = e.target.checked; saveLS(LS.filters, filters); renderList();
});

const handlers = {
  async setNear() {
    const q = $('#f-near')?.value.trim();
    if (!q) return;
    let place = null;
    try { const it = core.findItem(state, q); if (core.hasCoords(it)) place = { name: it.name, lat: it.location.lat, lng: it.location.lng }; } catch { /* not one of ours */ }
    if (!place) {
      try { const g = await geocode(q); if (g) place = { name: q, lat: g.lat, lng: g.lng }; } catch (e) { toast(e.message, true); return; }
    }
    if (!place) { toast(`Couldn't find "${q}"`, true); return; }
    setNear(place);
  },
  nearMe() {
    if (!locOn) { toast('Turn on “Show my location” in Settings first', true); return; }
    if (myPos) { setNear({ name: 'my location', lat: myPos.lat, lng: myPos.lng }); return; }
    if (!navigator.geolocation) { toast('Location is not available in this browser', true); return; }
    navigator.geolocation.getCurrentPosition((p) => setNear({ name: 'my location', lat: p.coords.latitude, lng: p.coords.longitude }), (e) => toast(`Couldn't get your location: ${e.message}`, true), { enableHighAccuracy: false, timeout: 15000 });
  },
  nearMapCentre() {
    const c = explore.map.getCenter();
    setNear({ name: 'map centre', lat: Math.round(c.lat * 1e5) / 1e5, lng: Math.round(c.lng * 1e5) / 1e5 });
  },
};

function setNear(place) {
  filters.near = place;
  if (!filters.withinKm && !filters.withinMins) filters.withinKm = '25';
  saveLS(LS.filters, filters);
  fitNext = true;
  render();
}

document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.result[role="button"]')) { e.preventDefault(); e.target.click(); }
});

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-action],[data-tab]');
  if (!b || b.disabled) return;
  const a = b.dataset.action || 'tab';
  const id = b.dataset.id;
  try {
    switch (a) {
      case 'tab':
        view = { tab: b.dataset.tab, trip: null };
        if (location.hash) history.replaceState(null, '', location.pathname + location.search);
        render(); window.scrollTo(0, 0); break;
      case 'toggleType': {
        const t = b.dataset.type;
        filters.types = filters.types.includes(t) ? filters.types.filter((x) => x !== t) : [...filters.types, t];
        b.classList.toggle('on');
        filtersChanged();
        break;
      }
      case 'toggleMode': {
        const m = b.dataset.mode;
        filters.modes = filters.modes.includes(m) ? filters.modes.filter((x) => x !== m) : [...filters.modes, m];
        b.classList.toggle('on');
        filtersChanged();
        break;
      }
      case 'clearNear': filters.near = null; filters.withinKm = ''; filters.withinMins = ''; saveLS(LS.filters, filters); fitNext = true; render(); break;
      case 'resetFilters': filters = { ...DEFAULT_FILTERS }; saveLS(LS.filters, filters); fitNext = true; render(); break;
      case 'openItem': openItem(id); break;
      case 'openFilters': document.body.classList.add('filters-open'); break;
      case 'closeFilters': document.body.classList.remove('filters-open'); if (explore) setTimeout(() => explore.map.invalidateSize(), 50); break;
      case 'addItem': itemForm(); break;
      case 'editItem': itemForm(id); break;
      case 'deleteItem': {
        const it = itemById(id);
        if (confirm(`Delete "${it.name}"? It is also removed from trips and transport links.`)) { act(core.makeOp('deleteItem', { ref: id, name: it.name })); $('#dialog').close(); }
        break;
      }
      case 'setStatus': {
        const it = itemById(id);
        act(core.makeOp('setStatus', { ref: id, status: b.dataset.status || '' }));
        toast(b.dataset.status ? `${it.name}: ${core.STATUS_LABEL[b.dataset.status].toLowerCase()}` : `${it.name}: mark cleared`);
        if ($('#dialog').open) openItem(id);
        break;
      }
      case 'addToTrip': tripPicker(id); break;
      case 'showRoutes': {
        $('#dialog').close();
        if (view.tab !== 'explore') { view = { tab: 'explore', trip: null }; render(); }
        highlightRoutes(id, { fit: true });
        break;
      }
      case 'findOnMap': {
        if ($('#dialog').open) $('#dialog').close();
        findOnMap(id);
        break;
      }
      case 'nearItem': {
        const it = itemById(id);
        $('#dialog').close();
        filters.q = ''; filters.types = []; filters.country = '';
        view = { tab: 'explore', trip: null };
        setNear({ name: it.name, lat: it.location.lat, lng: it.location.lng });
        break;
      }
      case 'openTrip': if ($('#dialog').open) $('#dialog').close(); view = { tab: 'trips', trip: id }; render(); window.scrollTo(0, 0); break;
      case 'newTrip': tripForm(); break;
      case 'editTrip': tripForm(id); break;
      case 'deleteTrip': {
        const t = state.trips.find((x) => x.id === id);
        if (confirm(`Delete the trip "${t.name}"? The places themselves are kept.`)) { act(core.makeOp('deleteTrip', { ref: id, name: t.name })); view.trip = null; render(); }
        break;
      }
      case 'back': view.trip = null; render(); break;
      case 'moveTrip': act(core.makeOp('moveInTrip', { trip: view.trip, item: id, by: Number(b.dataset.by) })); break;
      case 'removeFromTrip': act(core.makeOp('removeFromTrip', { trip: view.trip, item: id })); break;
      case 'approveProposal': {
        const p = state.proposals.find((x) => x.id === id);
        if (!p) break;
        const dup = proposalDuplicate(p);
        if (dup && !confirm(`You may already have "${dup.name}". Add "${p.item.name}" anyway?`)) break;
        approveProposal(p);
        toast(core.hasCoords(proposalFields(p)) ? `Added ${p.item.name}` : `Added ${p.item.name}. It has no coordinates, so it is not on the map yet.`);
        break;
      }
      case 'editProposal': {
        const p = state.proposals.find((x) => x.id === id);
        if (p) itemForm(null, { prefill: proposalFields(p), proposal: p.id });
        break;
      }
      case 'dismissProposal': {
        const p = state.proposals.find((x) => x.id === id);
        if (p) { act(core.makeOp('dismissProposal', { ref: p.id, name: p.item?.name })); toast(`Dismissed ${p.item?.name || ''}`); }
        break;
      }
      case 'approveAllProposals': {
        const ready = state.proposals.filter((p) => core.hasCoords(proposalFields(p)) && !proposalDuplicate(p));
        if (!confirm(`Add all ${ready.length} proposals that have a location? Duplicates and ones without a location stay here.`)) break;
        let n = 0;
        for (const p of ready) { try { approveProposal(p); n++; } catch (e) { toast(`${p.item.name}: ${e.message}`, true); } }
        toast(`Added ${n}`);
        break;
      }
      case 'cancelImport': imp = null; render(); break;
      case 'runImport': runImport(); break;
      case 'photoAuto': photoAuto(); break;
      case 'photoReview': { const ids = photoMissing().map((x) => x.id); if (ids.length) { photoQ = { ids, i: 0 }; photoLoad(); } break; }
      case 'photoSkip': photoNext(); break;
      case 'photoStop': photoQ = null; scheduleSync(500); render(); break;
      case 'photoPick': {
        const c = photoQ?.cands?.[Number(b.dataset.n)];
        if (c) { act(core.makeOp('updateItem', { ref: photoQ.ids[photoQ.i], fields: { image: commonsUrl(c.file) } })); photoNext(); }
        break;
      }
      case 'pull': sync.retry = 0; doSync(); break;
      case 'saveTrip': { const t = state.trips.find((x) => x.id === id); if (t) saveAreaDialog(tripArea(t)); break; }
      case 'updateArea': { const ar = offline.list().find((x) => x.id === id); if (ar) saveAreaDialog(ar, { refresh: ar.complete }); break; }
      case 'deleteArea': {
        const ar = offline.list().find((x) => x.id === id);
        if (ar && confirm(`Delete the offline copy of "${ar.name}"? Your places are not affected.`)) offline.remove(id).then(() => { toast('Deleted'); refreshSavedMaps(); render(); }, (ex) => toast(ex.message, true));
        break;
      }
      case 'discard': if (confirm('Discard all unsaved changes on this device?')) { pending = []; saveLS(LS.pending, pending); rebuild(); render(); } break;
      case 'export': {
        const blob = new Blob([JSON.stringify(core.filesFromState(state, { includeFx: true }), null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        Object.assign(document.createElement('a'), { href: url, download: `travel-backup-${new Date().toISOString().slice(0, 10)}.json` }).click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        break;
      }
      default: if (handlers[a]) handlers[a]();
    }
  } catch (err) { toast(err.message, true); }
});

// Clicking the dimmed area outside a detail card closes it. Forms are left alone so a stray
// click can't throw away what you typed.
{
  const dlg = document.getElementById('dialog');
  let downOutside = false;
  const outside = (e) => { const r = dlg.getBoundingClientRect(); return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom; };
  dlg.addEventListener('pointerdown', (e) => { downOutside = e.target === dlg && outside(e); });
  dlg.addEventListener('click', (e) => {
    if (downOutside && e.target === dlg && outside(e) && !dlg.querySelector('form')) dlg.close();
    downOutside = false;
  });
}

function toast(msg, isErr = false) {
  const el = document.createElement('div');
  el.className = `toast ${isErr ? 'err' : ''}`;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), isErr ? 6000 : 2500);
}

// ---------- start ----------

// A photo that can't load (offline and not saved, or a dead link) gives way to the place's initial.
document.addEventListener('error', (e) => {
  const im = e.target;
  if (im.tagName !== 'IMG') return;
  if (im.matches('.hero-img')) im.remove();
  else if (im.matches('.thumb')) { const s = document.createElement('span'); s.className = 'thumb'; s.textContent = im.dataset.initial || ''; im.replaceWith(s); }
}, true);

async function start() {
  await Promise.race([offline.init(), new Promise((r) => setTimeout(r, 2000))]);
  startLocation();
  rebuild();
  render();
  doSync();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
}
window.addEventListener('hashchange', () => { if (location.hash === '#proposals') { view = { tab: 'proposals', trip: null }; render(); } });
// Leaflet loads with `defer`, which runs before this module.
if (window.L) start(); else window.addEventListener('DOMContentLoaded', start);
