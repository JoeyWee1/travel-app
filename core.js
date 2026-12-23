// Shared data model for Jeeves travel.
// Runs unchanged in the browser (the dashboard) and in Node (the CLI that OpenClaw uses).
// The same file lives at travel-app/core.js and travel-data/tools/core.mjs.
// If you change one, copy it over the other.
//
// Files in the data repo:
//   items.json  {items: [Item]}
//   trips.json  {trips: [Trip]}
//   fx.json     {date, base:'USD', rates:{USD:1, GBP:..}}  (optional, refreshed by the dashboard/CLI)
//   proposals.json {proposals: [Proposal]}  (optional; places sent by the Chrome extension, waiting for approval)
//
// Item: {
//   id, name, type, description, note, link, image, tags: [],
//   cost: {amount, currency, note} | null,        amount 0 = free, null amount = unknown
//   hours: "Mo-Fr 09:00-17:00; Sa 10:00-16:00",   simple opening hours ("24/7", "off" allowed)
//   season: "Dec-Feb" | "Jun-Aug, Dec" | "",        months it happens or runs (seasonal events, summer-only
//                                                   boats, winter festivals). Empty = all year (or see hours).
//   location: {country, region, address, lat, lng},
//   transport: {mode, connects: [itemId], duration_mins} | null   (only for type "transport")
//   status: '' (not seen yet) | 'done' (seen / done) | 'return' (seen, want to go back),  statusAt: ISO date of the mark
//   created, updated, source
// }
// Trip: { id, name, note, start, end, items: [itemId], created, updated }
// Proposal: { id, created, query, source: {url, title, context}, item: {loose item fields},
//   candidates: [{label, country, region, address, lat, lng, osm}] }

export const TYPES = ['scenic', 'curiosity', 'active', 'museum', 'experience', 'transport', 'hotel', 'food', 'town'];
export const MODES = ['walk', 'hike', 'bike', 'bus', 'tram', 'metro', 'train', 'funicular', 'cable_car', 'ferry', 'car', 'plane'];
// Seen / done marks. '' = not seen yet. "To do" means not seen yet OR marked to go back.
export const STATUSES = ['', 'done', 'return'];
export const STATUS_LABEL = { '': 'Not seen yet', done: 'Seen / done', return: 'Need to return' };
export const STATUS_FILTERS = { todo: 'To do (incl. return)', unseen: 'Not seen yet', seen: 'Seen (done or return)', done: 'Done', return: 'Need to return' };
const STATUS_WORDS = {
  return: ['return', 'need to return', 'go back', 'revisit', 'redo', 're do', 'again', 'come back', 'back'],
  done: ['done', 'seen', 'visited', 'been', 'been there', 'yes', 'y', 'x', 'true', '1', 'complete', 'completed', 'tick', 'ticked', 'did it'],
  '': ['', 'no', 'n', 'false', '0', 'todo', 'to do', 'not seen', 'not yet', 'unseen', 'want to go', 'none', 'clear'],
};
// Free text ("seen", "revisit", "✓") to a status; undefined if it can't be read.
export function guessStatus(v) {
  if (v === true) return 'done';
  if (v === false || v == null) return '';
  const raw = String(v).trim();
  if (/^[✓✔☑]/.test(raw)) return 'done';
  const n = norm(raw);
  for (const k of ['return', 'done', '']) if (STATUS_WORDS[k].includes(n)) return k;
  return undefined;
}
// Does an item pass a status filter ('todo' | 'unseen' | 'seen' | 'done' | 'return')?
export function statusMatches(it, f) {
  const st = it.status || '';
  if (!f) return true;
  if (f === 'todo') return st !== 'done';
  if (f === 'unseen') return st === '';
  if (f === 'seen') return st !== '';
  return st === f;
}

export const MODE_LABEL = { walk: 'Walk', hike: 'Multi-day hike', bike: 'Bike', bus: 'Bus', tram: 'Tram', metro: 'Metro', train: 'Train', funicular: 'Funicular', cable_car: 'Cable car', ferry: 'Ferry', car: 'Car', plane: 'Plane' };

// Rough door-to-door speeds used for travel time estimates.
//   speed km/h, detour = road/track distance per straight-line km, wait = fixed minutes added
export const MODE_SPEED = {
  walk: { speed: 4.5, detour: 1.25, wait: 0 },
  hike: { speed: 3, detour: 1.4, wait: 0 },
  bike: { speed: 15, detour: 1.3, wait: 0 },
  bus: { speed: 35, detour: 1.35, wait: 10 },
  tram: { speed: 18, detour: 1.3, wait: 5 },
  metro: { speed: 32, detour: 1.25, wait: 5 },
  funicular: { speed: 10, detour: 1.0, wait: 10 },
  cable_car: { speed: 15, detour: 1.0, wait: 10 },
  train: { speed: 70, detour: 1.25, wait: 10 },
  ferry: { speed: 25, detour: 1.15, wait: 20 },
  car: { speed: 60, detour: 1.3, wait: 5 },
  plane: { speed: 650, detour: 1.05, wait: 120 },
};
// Shortest straight-line trip each mode is used for directly (no one takes a train 1 km).
// Ferries, funiculars, cable cars, hikes and bike trails only count along your own saved links.
const MIN_DIRECT_KM = { walk: 0, car: 0, bus: 1, tram: 0.5, metro: 1, train: 15, plane: 300 };
// Modes that can take you from a station or stop to the place itself.
const LOCAL_MODES = ['walk', 'bus', 'tram', 'metro', 'car'];

// Words in imported spreadsheets (or typed by the agent) mapped to a type.
const TYPE_WORDS = {
  scenic: ['scenic', 'view', 'viewpoint', 'lookout', 'landscape', 'nature', 'park', 'lake', 'mountain', 'beach', 'waterfall', 'fjord', 'garden', 'sight', 'sightseeing'],
  curiosity: ['curiosity', 'curious', 'oddity', 'quirky', 'unusual', 'landmark', 'monument', 'church', 'cathedral', 'castle', 'building', 'architecture', 'historic', 'history', 'ruin'],
  active: ['active', 'hike', 'hiking', 'walk', 'trail', 'climb', 'ski', 'skiing', 'bike', 'cycling', 'kayak', 'sport', 'swim', 'adventure', 'outdoor'],
  museum: ['museum', 'gallery', 'exhibition', 'art'],
  experience: ['experience', 'tour', 'show', 'event', 'festival', 'market', 'activity', 'class', 'concert', 'spa', 'shopping', 'nightlife'],
  transport: ['transport', 'train', 'rail', 'railway', 'station', 'bus', 'tram', 'metro', 'subway', 'ferry', 'boat', 'flight', 'plane', 'airport', 'port', 'cable car', 'gondola', 'funicular', 'ropeway'],
  hotel: ['hotel', 'hostel', 'accommodation', 'stay', 'lodging', 'airbnb', 'cabin', 'camp', 'campsite', 'b&b', 'inn', 'guesthouse'],
  food: ['food', 'restaurant', 'cafe', 'café', 'bar', 'pub', 'bakery', 'eat', 'eating', 'drink', 'dining', 'street food', 'brewery', 'coffee'],
  town: ['town', 'city', 'village', 'hamlet', 'township', 'municipality', 'settlement', 'old town', 'town centre', 'city centre', 'downtown'],
};
// Checked in this order, so "aerial tramway" is a cable car before it can look like a tram.
const MODE_WORDS = {
  cable_car: ['cable car', 'cable_car', 'cablecar', 'gondola', 'aerial tramway', 'aerial lift', 'ropeway', 'cableway', 'chairlift', 'chair lift', 'luftseilbahn', 'seilbahn', 'telepherique', 'téléphérique'],
  funicular: ['funicular', 'cliff railway', 'standseilbahn', 'funiculaire', 'incline'],
  metro: ['metro', 'subway', 'underground', 'u-bahn', 'u bahn', 'tube'],
  tram: ['tram', 'tramway', 'streetcar', 'light rail', 'trolley'],
  bike: ['bike', 'bicycle', 'cycle', 'cycling', 'cycleway', 'cycle trail', 'cycle track', 'e-bike', 'ebike', 'mountain bike', 'mtb'],
  hike: ['hike', 'hiking', 'trek', 'tramp', 'tramping', 'hut to hut', 'multi-day', 'great walk'],
  walk: ['walk', 'foot', 'walking'], bus: ['bus', 'coach', 'shuttle'], train: ['train', 'rail', 'railway'],
  ferry: ['ferry', 'boat', 'cruise', 'ship'], car: ['car', 'drive', 'driving', 'taxi'], plane: ['plane', 'flight', 'fly', 'air', 'airport'],
};

// ---------- small helpers ----------

export function uid(prefix = '') {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function nowIso() { return new Date().toISOString(); }

function fail(msg) {
  const e = new Error(msg);
  e.validation = true;
  throw e;
}

function text(s, max = 500) {
  return String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').trim().slice(0, max);
}
const longText = (s) => text(s, 5000);

function optNumber(v, field) {
  if (v === undefined || v === null || v === '') return null;
  const n = typeof v === 'string' ? Number(v.replace(/,/g, '').trim()) : Number(v);
  if (!Number.isFinite(n)) fail(`${field} must be a number, got "${v}"`);
  return n;
}

export function checkCurrency(c) {
  const v = String(c || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(v)) fail(`currency must be a 3-letter code like NOK, got "${c}"`);
  return v;
}

function checkDate(d, field) {
  if (d === undefined || d === null || d === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || isNaN(Date.parse(d))) fail(`${field} must be YYYY-MM-DD, got "${d}"`);
  return d;
}

function checkUrl(u, field) {
  const v = text(u, 2000);
  if (!v) return '';
  if (!/^https?:\/\//i.test(v)) fail(`${field} must start with http:// or https://`);
  return v;
}

const FOLD = { 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'ß': 'ss', 'đ': 'd', 'ł': 'l', 'þ': 'th', 'ð': 'd', 'ı': 'i' };
const norm = (s) => String(s || '').toLowerCase().replace(/[øæœßđłþðı]/g, (ch) => FOLD[ch]).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// Best type for a free-text word like "Restaurant" or "hiking trail". null if nothing fits.
export function guessType(word) {
  const w = norm(word);
  if (!w) return null;
  if (TYPES.includes(w)) return w;
  for (const [t, words] of Object.entries(TYPE_WORDS)) if (words.includes(w)) return t;
  for (const [t, words] of Object.entries(TYPE_WORDS)) if (words.some((x) => w.split(' ').includes(x) || (x.includes(' ') && w.includes(x)))) return t;
  return null;
}

export function guessMode(word) {
  const w = norm(word);
  if (!w) return null;
  if (MODES.includes(w.replace(' ', '_'))) return w.replace(' ', '_');
  for (const [m, words] of Object.entries(MODE_WORDS)) if (words.some((x) => w === norm(x) || w.split(' ').includes(norm(x)) || (norm(x).includes(' ') && w.includes(norm(x))))) return m;
  return null;
}

// ---------- state <-> files ----------

export function emptyState() {
  return { items: [], trips: [], proposals: [], fx: { date: null, base: 'USD', rates: { USD: 1 } } };
}

export function stateFromFiles(files) {
  const s = emptyState();
  const j = (p, d) => {
    if (files[p] == null || files[p] === '') return d;
    try { return JSON.parse(files[p]); } catch (e) { throw new Error(`Could not parse ${p}: ${e.message}`); }
  };
  s.items = j('items.json', { items: [] }).items || [];
  s.trips = j('trips.json', { trips: [] }).trips || [];
  s.proposals = j('proposals.json', { proposals: [] }).proposals || [];
  s.hasProposalsFile = files['proposals.json'] != null;
  s.fx = Object.assign(emptyState().fx, j('fx.json', {}));
  return s;
}

const stringify = (v) => JSON.stringify(v, null, 2) + '\n';

export function filesFromState(s, { includeFx = false } = {}) {
  const out = { 'items.json': stringify({ items: s.items }), 'trips.json': stringify({ trips: s.trips }) };
  // Only written once it exists (the extension creates it), so other saves never touch it.
  if (s.hasProposalsFile || s.proposals.length) out['proposals.json'] = stringify({ proposals: s.proposals });
  if (includeFx) out['fx.json'] = stringify(s.fx);
  return out;
}

export function changedFiles(before, after) {
  const out = {};
  for (const [p, c] of Object.entries(after)) if (before[p] !== c) out[p] = c;
  return out;
}

export function cloneState(s) { return JSON.parse(JSON.stringify(s)); }

// ---------- lookups ----------

function findBy(list, ref, what) {
  if (ref && typeof ref === 'object') ref = ref.id;
  const r = String(ref ?? '').trim();
  if (!r) fail(`missing ${what}`);
  const byId = list.find((x) => x.id === r);
  if (byId) return byId;
  const n = norm(r);
  const exact = list.filter((x) => norm(x.name) === n);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) fail(`"${r}" matches several ${what}s: ${exact.map((x) => `${x.name} (${x.id})`).join(', ')}. Use the id.`);
  const starts = list.filter((x) => norm(x.name).startsWith(n));
  if (starts.length === 1) return starts[0];
  const part = list.filter((x) => norm(x.name).includes(n));
  if (part.length === 1) return part[0];
  if (part.length > 1) fail(`"${r}" matches several ${what}s: ${part.slice(0, 8).map((x) => `${x.name} (${x.id})`).join(', ')}. Be more specific or use the id.`);
  fail(`no ${what} called "${r}"`);
}

export const findItem = (s, ref) => findBy(s.items, ref, 'item');
export const findTrip = (s, ref) => findBy(s.trips, ref, 'trip');

// ---------- duplicate check ----------
// A new place is checked against saved ones by name similarity AND distance.
//   'same':    same name (after folding accents/punctuation) and close by, or no coordinates to compare.
//   'similar': name close enough (typo, extra word like "Museum", reordered words) and close by.
//              A different type needs a closer name.
// Places: "close by" is 2 km for the same name, 1 km for a similar name.
// Transport stops follow the stop rule: same mode, and within 200 m. A station and a
// ferry pier, or two different stations near each other, stay separate.
const NAME_FILLER = new Set(['the', 'a', 'an', 'of', 'and', 'at', 'in', 'on', 'de', 'du', 'des', 'la', 'le', 'les', 'el', 'los', 'di', 'del', 'der', 'die', 'das', 'von', 'van']);
const NAME_GENERIC = new Set(['museum', 'musee', 'museo', 'gallery', 'park', 'national', 'garden', 'gardens', 'church', 'cathedral', 'temple', 'shrine', 'castle', 'palace', 'tower', 'bridge', 'lake', 'mount', 'mt', 'mountain', 'beach', 'falls', 'waterfall', 'hotel', 'restaurant', 'cafe', 'bar', 'station', 'stop', 'pier', 'port', 'airport', 'square', 'market', 'street', 'st', 'road', 'centre', 'center', 'city', 'old', 'town', 'view', 'point', 'lookout', 'trail', 'walk', 'track', 'house']);
const nameWords = (s) => norm(s).split(' ').filter((w) => w && !NAME_FILLER.has(w)).map((w) => (w === 'saint' ? 'st' : w === 'mount' ? 'mt' : w));

function editDistance(a, b) {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

// 0..1: how alike two place names are. 1 = same name after folding.
export function nameSimilarity(a, b) {
  const wa = nameWords(a), wb = nameWords(b);
  if (!wa.length || !wb.length) return 0;
  const ja = wa.join(' '), jb = wb.join(' ');
  if (ja === jb) return 1;
  // Typos: character edits over the whole name, and the same words in another order.
  const edit = (x, y) => 1 - editDistance(x, y) / Math.max(x.length, y.length);
  let score = Math.max(edit(ja, jb), edit([...wa].sort().join(' '), [...wb].sort().join(' ')));
  // Same distinctive words, spaced differently ("Senso-ji" vs "Sensoji Temple").
  const da = wa.filter((w) => !NAME_GENERIC.has(w)), db = wb.filter((w) => !NAME_GENERIC.has(w));
  if (da.length && da.join('') === db.join('')) score = Math.max(score, 0.95);
  // Extra words: every word of the shorter name is in the longer one ("Louvre" vs
  // "Musée du Louvre", "Sky Tower" vs "Auckland Sky Tower"), allowing a small typo per word.
  // "Tokyo Tower" vs "Tokyo Skytree" doesn't count: "tower" is missing.
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  const wordMatch = (w) => long.some((x) => x === w || (w.length >= 5 && x.length >= 5 && edit(w, x) >= 0.8));
  if (short.some((w) => !NAME_GENERIC.has(w) && w.length >= 3) && short.every(wordMatch)) score = Math.max(score, 0.9);
  return Math.round(score * 100) / 100;
}

// Every saved place that might be the same as `item`, best match first:
// [{ item, match: 'same' | 'similar', similarity, km }]
export function similarItems(s, item) {
  const isStop = (x) => x.type === 'transport';
  const out = [];
  for (const x of s.items) {
    if (x.id === item.id || !x.name) continue;
    if (isStop(x) !== isStop(item)) continue;
    const mx = x.transport?.mode, mi = item.transport?.mode;
    if (isStop(item) && mx && mi && mx !== mi) continue;
    const sim = nameSimilarity(x.name, item.name);
    // A different type needs a closer name: "Times Square" (scenic) isn't "Times Square Ball Drop" (experience).
    if (sim < (x.type === item.type ? 0.8 : 0.95)) continue;
    const km = hasCoords(x) && hasCoords(item) ? distanceKm(x.location, item.location) : null;
    let match = null;
    if (isStop(item)) {
      // Stop rule: same name and same place (~200 m). Similar names only with coordinates.
      if (km != null ? km <= 0.2 : sim === 1) match = sim === 1 ? 'same' : 'similar';
    } else if (km == null) {
      // Nothing to measure: same name, or a very close name in the same country.
      const cx = norm(x.location?.country), ci = norm(item.location?.country);
      if (sim === 1) match = 'same';
      else if (sim >= 0.9 && (!cx || !ci || cx === ci)) match = 'similar';
    } else if (sim === 1 && km < 2) match = 'same';
    else if (km < 1) match = 'similar';
    if (match) out.push({ item: x, match, similarity: sim, km: km == null ? null : Math.round(km * 1000) / 1000 });
  }
  return out.sort((a, b) => (a.match === b.match ? 0 : a.match === 'same' ? -1 : 1) || b.similarity - a.similarity || (a.km ?? 99) - (b.km ?? 99));
}

// Places that are almost certainly the same as `item` (same name, same place).
export function duplicatesOf(s, item) {
  return similarItems(s, item).filter((m) => m.match === 'same').map((m) => m.item);
}

// One line for a possible duplicate, e.g. `"Musée du Louvre" in Paris, France (120 m away)`.
export function describeMatch(m) {
  const where = describePlace(m.item);
  const dist = m.km == null ? '' : m.km < 1 ? `${Math.round(m.km * 1000)} m away` : `${m.km.toFixed(1)} km away`;
  return `"${m.item.name}"${where ? ` in ${where}` : ''}${dist ? ` (${dist})` : ''}`;
}

// ---------- validation ----------

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// Builds a clean item from loose input (form, CLI flags, spreadsheet row). `base` is the
// existing item when updating: only the fields present in `f` change.
export function cleanItem(f, base = null, s = null) {
  const it = base ? cloneState(base) : { id: f.id || uid('it_'), name: '', type: 'scenic', description: '', note: '', link: '', image: '', tags: [], cost: null, hours: '', location: { country: '', region: '', address: '', lat: null, lng: null }, transport: null };
  const has = (k) => hasOwn(f, k) && f[k] !== undefined;
  if (has('name')) it.name = text(f.name, 200);
  if (!it.name) fail('name is required');
  if (has('type')) {
    const t = guessType(f.type);
    if (!t) fail(`type must be one of ${TYPES.join(', ')}, got "${f.type}"`);
    it.type = t;
  }
  if (has('status')) {
    const st = guessStatus(f.status);
    if (st === undefined) fail(`status must be done, return or empty (not seen yet), got "${f.status}"`);
    if (st !== (it.status || '')) it.statusAt = st ? nowIso() : '';
    it.status = st;
  }
  if (!it.status) { delete it.status; delete it.statusAt; }
  if (has('description')) it.description = longText(f.description);
  if (has('note')) it.note = longText(f.note);
  if (has('link')) it.link = checkUrl(f.link, 'link');
  if (has('image')) it.image = checkUrl(f.image, 'image');
  if (has('tags')) it.tags = (Array.isArray(f.tags) ? f.tags : String(f.tags || '').split(',')).map((x) => text(x, 40).toLowerCase()).filter(Boolean);
  if (has('hours')) {
    it.hours = text(f.hours, 300);
    if (it.hours && !parseHours(it.hours)) fail(`could not read opening hours "${it.hours}". Use a form like "Mo-Fr 09:00-17:00; Sa 10:00-16:00; Su off", or "24/7"`);
  }

  // cost: accept {amount, currency, note}, or flat cost / cost_amount / currency / cost_note
  const costIn = has('cost') && f.cost && typeof f.cost === 'object' ? f.cost : null;
  const flatAmount = has('cost_amount') ? f.cost_amount : has('cost') && !costIn ? f.cost : undefined;
  if (costIn || flatAmount !== undefined || has('currency') || has('cost_note')) {
    const c = Object.assign({ amount: null, currency: '', note: '' }, it.cost || {});
    let amount = costIn ? costIn.amount : flatAmount;
    if (amount !== undefined) {
      if (typeof amount === 'string' && /^\s*free\s*$/i.test(amount)) amount = 0;
      if (typeof amount === 'string') {
        // "NOK 150", "150 kr", "£12"
        const m = amount.match(/-?\d[\d,]*(\.\d+)?/);
        const ccy = amount.match(/\b[A-Z]{3}\b/);
        const sym = { '£': 'GBP', '€': 'EUR', 'RM': 'MYR', 'US$': 'USD', 'CHF': 'CHF' };
        const symHit = Object.keys(sym).find((k) => amount.includes(k));
        if (ccy && !c.currency) c.currency = ccy[0];
        else if (symHit && !c.currency && !has('currency')) c.currency = sym[symHit];
        if (!m && amount.trim()) { c.note = c.note || text(amount, 200); amount = null; } else amount = m ? m[0] : null;
      }
      c.amount = optNumber(amount, 'cost');
      if (c.amount != null && c.amount < 0) fail('cost must not be negative');
    }
    const ccy = costIn ? costIn.currency : f.currency;
    if (ccy !== undefined && ccy !== null && ccy !== '') c.currency = checkCurrency(ccy);
    const cnote = costIn ? costIn.note : f.cost_note;
    if (cnote !== undefined) c.note = text(cnote, 200);
    if (c.amount != null && c.amount > 0 && !c.currency) fail('cost needs a currency, e.g. --currency NOK');
    it.cost = c.amount == null && !c.note ? null : c;
  }

  // location: nested or flat
  const locIn = has('location') && f.location && typeof f.location === 'object' ? f.location : f;
  const loc = Object.assign({ country: '', region: '', address: '', lat: null, lng: null }, it.location || {});
  for (const k of ['country', 'region', 'address']) if (hasOwn(locIn, k) && locIn[k] !== undefined) loc[k] = text(locIn[k], 300);
  const latIn = hasOwn(locIn, 'lat') ? locIn.lat : undefined;
  const lngIn = hasOwn(locIn, 'lng') ? locIn.lng : hasOwn(locIn, 'lon') ? locIn.lon : undefined;
  if (latIn !== undefined) loc.lat = optNumber(latIn, 'lat');
  if (lngIn !== undefined) loc.lng = optNumber(lngIn, 'lng');
  if ((loc.lat == null) !== (loc.lng == null)) fail('give both lat and lng, or neither');
  if (loc.lat != null && (Math.abs(loc.lat) > 90 || Math.abs(loc.lng) > 180)) fail('lat must be within ±90 and lng within ±180');
  if (loc.lat != null) { loc.lat = Math.round(loc.lat * 1e6) / 1e6; loc.lng = Math.round(loc.lng * 1e6) / 1e6; }
  it.location = loc;

  // season (months), after location so "summer" / "winter" follow the hemisphere
  if (has('season')) {
    const raw = text(f.season, 120);
    if (!raw) it.season = '';
    else {
      const m = parseSeason(raw, loc.lat);
      if (!m) fail(`could not read season "${raw}". Use months like "Dec-Feb", "Jun-Aug, Dec" or "Jul", or words like "summer", "winter", "all year"`);
      it.season = m.size === 12 ? '' : formatMonths(m);
    }
  }
  if (!it.season) delete it.season;

  // transport
  if (it.type === 'transport') {
    const tIn = has('transport') && f.transport && typeof f.transport === 'object' ? f.transport : f;
    const t = Object.assign({ mode: '', connects: [], duration_mins: null }, it.transport || {});
    if (hasOwn(tIn, 'mode') && tIn.mode !== undefined) {
      const m = tIn.mode ? guessMode(tIn.mode) : '';
      if (tIn.mode && !m) fail(`mode must be one of ${MODES.join(', ')}, got "${tIn.mode}"`);
      t.mode = m || '';
    }
    if (hasOwn(tIn, 'connects') && tIn.connects !== undefined) {
      const refs = Array.isArray(tIn.connects) ? tIn.connects : String(tIn.connects || '').split(/[;|]/);
      t.connects = [];
      for (const r of refs.map((x) => (typeof x === 'string' ? x.trim() : x)).filter(Boolean)) {
        if (r === 'self' || r === it.id || (typeof r === 'string' && norm(r) === norm(it.name) && !(s && s.items.some((x) => x.id !== it.id && norm(x.name) === norm(r))))) { t.connects.push(it.id); continue; }
        if (!s) fail('cannot resolve transport links without data');
        const target = findItem(s, r);
        t.connects.push(target.id);
      }
    }
    if (hasOwn(tIn, 'duration_mins') && tIn.duration_mins !== undefined) t.duration_mins = optNumber(tIn.duration_mins, 'duration_mins');
    it.transport = t;
  } else {
    it.transport = null;
  }
  return it;
}

// ---------- ops ----------
// Every change is an op. The dashboard queues ops and replays them on fresh data if
// another device saved first, so ops carry their own ids and are idempotent.

export function makeOp(op, fields) {
  return { op, opId: uid('op_'), at: nowIso(), ...fields };
}

export function applyOp(s, o) {
  const now = o.at || nowIso();
  switch (o.op) {
    case 'addItem': {
      const id = o.item.id || (o.item.id = uid('it_'));
      if (s.items.some((x) => x.id === id)) return; // already applied
      const it = cleanItem(o.item, null, s);
      it.created = now; it.updated = now; it.source = o.source || 'app';
      s.items.push(it);
      return it;
    }
    case 'updateItem': {
      const base = findItem(s, o.ref);
      const it = cleanItem(o.fields, base, s);
      it.updated = now;
      s.items[s.items.indexOf(base)] = it;
      return it;
    }
    case 'setStatus': {
      // Mark seen / done / need to return. Idempotent: setting the same status again is a no-op.
      const it = findItem(s, o.ref);
      const st = guessStatus(o.status);
      if (st === undefined) fail(`status must be done, return or empty, got "${o.status}"`);
      if ((it.status || '') === st) return it;
      if (st) { it.status = st; it.statusAt = now; } else { delete it.status; delete it.statusAt; }
      it.updated = now;
      return it;
    }
    case 'deleteItem': {
      const it = s.items.find((x) => x.id === o.ref) || (o.ref && findItem(s, o.ref));
      s.items = s.items.filter((x) => x !== it);
      for (const x of s.items) if (x.transport) x.transport.connects = x.transport.connects.filter((c) => c !== it.id);
      for (const t of s.trips) t.items = t.items.filter((c) => c !== it.id);
      return it;
    }
    case 'importItems': {
      // Items are added in order; links between rows ("connects" by name) resolve
      // against rows added earlier in the same import, so stations come before routes.
      const added = [];
      const deferred = [];
      for (const raw of o.items) {
        if (s.items.some((x) => x.id === raw.id)) continue;
        const { connects, ...rest } = raw;
        const it = cleanItem(rest, null, s);
        it.created = now; it.updated = now; it.source = o.source || 'import';
        s.items.push(it);
        added.push(it);
        if (connects && (Array.isArray(connects) ? connects.length : String(connects).trim())) deferred.push([it, connects]);
      }
      for (const [it, connects] of deferred) {
        try { Object.assign(it, cleanItem({ connects }, it, s)); } catch (e) { it.note = `${it.note ? `${it.note}\n` : ''}Import: could not link transport (${e.message})`; }
      }
      return added;
    }
    case 'approveProposal': {
      // Adds the (possibly edited) item and removes the proposal, in one commit.
      const p = s.proposals.find((x) => x.id === o.ref);
      const id = o.item.id || (o.item.id = uid('it_'));
      let it = s.items.find((x) => x.id === id);
      if (!it) {
        if (!p) fail('that proposal is gone (approved or dismissed on another device)');
        it = cleanItem(o.item, null, s);
        it.created = now; it.updated = now; it.source = o.source || 'extension';
        s.items.push(it);
      }
      s.proposals = s.proposals.filter((x) => x.id !== o.ref);
      return it;
    }
    case 'dismissProposal': {
      s.proposals = s.proposals.filter((x) => x.id !== o.ref);
      return;
    }
    case 'addTrip': {
      if (s.trips.some((x) => x.id === o.id)) return;
      const name = text(o.name, 200);
      if (!name) fail('trip name is required');
      const t = { id: o.id || uid('tr_'), name, note: longText(o.note), start: checkDate(o.start, 'start'), end: checkDate(o.end, 'end'), items: [], created: now, updated: now };
      for (const r of o.items || []) { const it = findItem(s, r); if (!t.items.includes(it.id)) t.items.push(it.id); }
      s.trips.push(t);
      return t;
    }
    case 'updateTrip': {
      const t = findTrip(s, o.ref);
      if (o.name !== undefined) { t.name = text(o.name, 200); if (!t.name) fail('trip name is required'); }
      if (o.note !== undefined) t.note = longText(o.note);
      if (o.start !== undefined) t.start = checkDate(o.start, 'start');
      if (o.end !== undefined) t.end = checkDate(o.end, 'end');
      t.updated = now;
      return t;
    }
    case 'deleteTrip': {
      const t = findTrip(s, o.ref);
      s.trips = s.trips.filter((x) => x !== t);
      return t;
    }
    case 'addToTrip': {
      const t = findTrip(s, o.trip);
      const it = findItem(s, o.item);
      if (!t.items.includes(it.id)) { t.items.push(it.id); t.updated = now; }
      return t;
    }
    case 'removeFromTrip': {
      const t = findTrip(s, o.trip);
      const id = t.items.includes(o.item) ? o.item : findItem(s, o.item).id;
      t.items = t.items.filter((x) => x !== id);
      t.updated = now;
      return t;
    }
    case 'moveInTrip': {
      const t = findTrip(s, o.trip);
      const i = t.items.indexOf(o.item);
      const j = i + (o.by || 0);
      if (i < 0 || j < 0 || j >= t.items.length) return t;
      t.items.splice(i, 1);
      t.items.splice(j, 0, o.item);
      t.updated = now;
      return t;
    }
    case 'setFx': {
      s.fx = { date: o.fx.date, base: 'USD', rates: { USD: 1, ...o.fx.rates }, source: o.fx.source || 'frankfurter (ECB)' };
      return s.fx;
    }
    default: fail(`unknown op ${o.op}`);
  }
}

export function describeOp(o, s = null) {
  const name = (ref, find) => { try { return s ? find(s, ref).name : ref; } catch { return ref; } };
  switch (o.op) {
    case 'addItem': return `Add ${o.item.type || 'item'} "${o.item.name}"`;
    case 'updateItem': return `Update "${name(o.ref, findItem)}"`;
    case 'setStatus': return `Mark "${name(o.ref, findItem)}" ${o.status ? STATUS_LABEL[guessStatus(o.status)]?.toLowerCase() || o.status : 'not seen yet'}`;
    case 'deleteItem': return `Delete item ${o.name ? `"${o.name}"` : o.ref}`;
    case 'importItems': return `Import ${o.items.length} items${o.file ? ` from ${o.file}` : ''}`;
    case 'addTrip': return `New trip "${o.name}"`;
    case 'updateTrip': return `Update trip "${name(o.ref, findTrip)}"`;
    case 'deleteTrip': return `Delete trip ${o.name ? `"${o.name}"` : o.ref}`;
    case 'addToTrip': return `Add "${name(o.item, findItem)}" to trip "${name(o.trip, findTrip)}"`;
    case 'removeFromTrip': return `Remove "${name(o.item, findItem)}" from trip "${name(o.trip, findTrip)}"`;
    case 'moveInTrip': return `Reorder trip "${name(o.trip, findTrip)}"`;
    case 'setFx': return `Update exchange rates ${o.fx.date}`;
    case 'approveProposal': return `Approve proposal "${o.item.name}"`;
    case 'dismissProposal': return `Dismiss proposal${o.name ? ` "${o.name}"` : ''}`;
    default: return o.op;
  }
}

// ---------- geography ----------

export const hasCoords = (it) => it && it.location && it.location.lat != null && it.location.lng != null;

export function distanceKm(a, b) {
  const R = 6371;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Estimated minutes to cover a straight-line distance by one mode.
export function legMinutes(km, mode) {
  const m = MODE_SPEED[mode];
  if (!m) return Infinity;
  if (km < 0.05) return 0;
  return m.wait + (km * m.detour / m.speed) * 60;
}

function bestLeg(km, modes) {
  let best = { mins: Infinity, mode: null };
  for (const m of modes) {
    if (!(m in MIN_DIRECT_KM) || km < MIN_DIRECT_KM[m]) continue;
    const mins = legMinutes(km, m);
    if (mins < best.mins) best = { mins, mode: m };
  }
  return best;
}

// Travel times from `origin` ({lat,lng}) to every item with coordinates, using the allowed modes.
// Combines a direct trip with your own transport network: transport items that link stops
// (e.g. a "Glacier Express" train linking Chur, St. Moritz and Zermatt) are used as routes,
// with their duration_mins if set. Returns Map(itemId -> {mins, mode, via}).
export function travelTimes(s, origin, modes = ['walk', 'car']) {
  modes = modes.filter((m) => MODE_SPEED[m]);
  const local = modes.filter((m) => LOCAL_MODES.includes(m));
  const access = local.length ? local : ['walk'];
  const byId = new Map(s.items.map((x) => [x.id, x]));

  // Graph nodes: transport items with coordinates ("stops").
  const stops = s.items.filter((x) => x.type === 'transport' && hasCoords(x));
  const edges = new Map(stops.map((x) => [x.id, []]));
  for (const route of s.items) {
    const t = route.transport;
    if (route.type !== 'transport' || !t || !t.mode || !modes.includes(t.mode)) continue;
    // A route links its stops in order; a stop that is itself a route also links to its own location.
    const seq = [...new Set(t.connects.filter((id) => id !== route.id))].map((id) => byId.get(id)).filter(hasCoords);
    if (hasCoords(route) && !seq.includes(route)) seq.unshift(route);
    if (seq.length < 2) continue;
    const legs = [];
    for (let i = 0; i < seq.length - 1; i++) legs.push(distanceKm(seq[i].location, seq[i + 1].location));
    const total = legs.reduce((a, b) => a + b, 0);
    for (let i = 0; i < seq.length - 1; i++) {
      const mins = t.duration_mins && total > 0 ? (t.duration_mins * legs[i]) / total : legMinutes(legs[i], t.mode);
      for (const [a, b] of [[seq[i], seq[i + 1]], [seq[i + 1], seq[i]]]) {
        if (!edges.has(a.id)) edges.set(a.id, []);
        edges.get(a.id).push({ to: b.id, mins, mode: t.mode, via: route.name });
      }
    }
  }

  // Dijkstra from origin over stops. O(n^2) is fine for a personal list.
  const nodes = [...edges.keys()].map((id) => byId.get(id));
  const dist = new Map();
  const how = new Map();
  for (const n of nodes) {
    const leg = bestLeg(distanceKm(origin, n.location), access);
    dist.set(n.id, leg.mins);
    how.set(n.id, { mode: leg.mode, via: null });
  }
  const done = new Set();
  for (;;) {
    let u = null;
    for (const n of nodes) if (!done.has(n.id) && (u === null || dist.get(n.id) < dist.get(u))) u = n.id;
    if (u === null || dist.get(u) === Infinity) break;
    done.add(u);
    for (const e of edges.get(u) || []) {
      const d = dist.get(u) + e.mins;
      if (d < dist.get(e.to)) { dist.set(e.to, d); how.set(e.to, { mode: e.mode, via: e.via }); }
    }
  }

  const out = new Map();
  for (const it of s.items) {
    if (!hasCoords(it)) continue;
    const km0 = distanceKm(origin, it.location);
    let best = { ...bestLeg(km0, km0 <= 2 && !modes.includes('walk') ? [...modes, 'walk'] : modes), via: null };
    for (const n of nodes) {
      const base = dist.get(n.id);
      if (base === Infinity || !how.get(n.id).via) continue; // only stops reached through a route add anything
      const leg = bestLeg(distanceKm(n.location, it.location), access);
      if (base + leg.mins < best.mins) best = { mins: base + leg.mins, mode: how.get(n.id).mode, via: how.get(n.id).via };
    }
    if (best.mins < Infinity) out.set(it.id, { mins: Math.round(best.mins), mode: best.mode, via: best.via });
  }
  return out;
}

// ---------- opening hours ----------
// Supports the common part of the OpenStreetMap format:
//   "24/7"   "Mo-Fr 09:00-17:00; Sa 10:00-14:00; Su off"   "Tu,Th 10:00-12:00,13:00-18:00"
//   "Jun-Aug Mo-Su 10:00-18:00; Sep-May Sa,Su 11:00-15:00"
// Later rules override earlier ones for the days they name.

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function expandRange(spec, names) {
  const out = new Set();
  for (const part of spec.split(',')) {
    const [a, b] = part.split('-').map((x) => names.findIndex((n) => n.toLowerCase() === x.trim().slice(0, n.length).toLowerCase() && x.trim().length <= n.length + 6));
    if (a < 0 || (b !== undefined && b < 0)) return null;
    if (b === undefined) { out.add(a); continue; }
    for (let i = a; ; i = (i + 1) % names.length) { out.add(i); if (i === b) break; }
  }
  return out;
}

export function parseHours(str) {
  const src = String(str || '').trim();
  if (!src) return null;
  if (/^24\/7$/.test(src)) return { always: true, rules: [] };
  const rules = [];
  for (let raw of src.split(';').map((x) => x.trim()).filter(Boolean)) {
    let months = null, days = null;
    const mm = raw.match(/^((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?:\s*[-,]\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*)*)\s*:?\s*/i);
    if (mm) { months = expandRange(mm[1].replace(/\s+/g, ''), MONTHS); if (!months) return null; raw = raw.slice(mm[0].length); }
    const dm = raw.match(/^((?:Mo|Tu|We|Th|Fr|Sa|Su)(?:\s*[-,]\s*(?:Mo|Tu|We|Th|Fr|Sa|Su))*)\s*/i);
    if (dm) { days = expandRange(dm[1].replace(/\s+/g, ''), DAYS); if (!days) return null; raw = raw.slice(dm[0].length); }
    raw = raw.trim();
    let spans;
    if (/^(off|closed)$/i.test(raw)) spans = [];
    else if (/^24\/7$/.test(raw) || /^00:00-24:00$/.test(raw)) spans = [[0, 1440]];
    else {
      spans = [];
      for (const p of raw.split(',').map((x) => x.trim())) {
        const t = p.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})\+?$/);
        if (!t) return null;
        const a = +t[1] * 60 + +t[2];
        let b = +t[3] * 60 + +t[4];
        if (a > 1440 || b > 1440 + 720) return null;
        if (b <= a) b += 1440; // past midnight
        spans.push([a, b]);
      }
    }
    if (!months && !days && !spans.length && !/^(off|closed)$/i.test(raw)) return null;
    rules.push({ months, days, spans });
  }
  return rules.length ? { always: false, rules } : null;
}

// true / false, or null when the hours are unknown or unreadable.
// `when` is {day: 0..6 (Mon=0), minutes: 0..1439, month: 0..11}.
export function isOpen(hoursStr, when) {
  const h = parseHours(hoursStr);
  if (!h) return null;
  if (h.always) return true;
  const spansFor = (day) => {
    let spans = null;
    for (const r of h.rules) {
      if (r.months && !r.months.has(when.month)) continue;
      if (r.days && !r.days.has(day)) continue;
      spans = r.spans;
    }
    return spans || [];
  };
  if (spansFor(when.day).some(([a, b]) => when.minutes >= a && when.minutes < b)) return true;
  const prev = (when.day + 6) % 7; // spans from yesterday that run past midnight
  return spansFor(prev).some(([a, b]) => b > 1440 && when.minutes + 1440 < b);
}

export function whenFromDate(d = new Date()) {
  return { day: (d.getDay() + 6) % 7, minutes: d.getHours() * 60 + d.getMinutes(), month: d.getMonth() };
}

// ---------- seasons ----------
// item.season holds the months something happens or runs, e.g. "Dec-Feb" or "May-Sep, Dec".
// Words are turned into months when the item is saved; summer/winter etc. follow the
// hemisphere of the place (southern when lat < 0).

export { MONTHS };
const SEASON_WORDS = {
  north: { spring: [2, 4], summer: [5, 7], autumn: [8, 10], fall: [8, 10], winter: [11, 1] },
  south: { spring: [8, 10], summer: [11, 1], autumn: [2, 4], fall: [2, 4], winter: [5, 7] },
};

// Set of month numbers (0 = Jan), or null when it can't be read. lat picks the hemisphere for words.
export function parseSeason(str, lat = null) {
  let src = String(str || '').trim().toLowerCase();
  if (!src) return null;
  if (/^(all ?year|all year round|year[- ]round|always|any|every month|jan-dec)$/.test(src)) return new Set(MONTHS.map((_, i) => i));
  const words = SEASON_WORDS[lat != null && lat < 0 ? 'south' : 'north'];
  const out = new Set();
  for (let part of src.split(/\s*(?:[,;&+\/]|\band\b)\s*/).filter(Boolean)) {
    part = part.replace(/^(late|early|mid|mid-)\s*/, '').replace(/\s*(only|months?|season)$/, '').trim();
    if (!part) continue;
    const w = part.match(/^(spring|summer|autumn|fall|winter)$/);
    if (w) { const [a, b] = words[w[1]]; for (let i = a; ; i = (i + 1) % 12) { out.add(i); if (i === b) break; } continue; }
    const r = part.replace(/\s*(?:-|–|to|until|till|through)\s*/g, '-').replace(/\s+/g, '');
    const m = expandRange(r, MONTHS);
    if (!m || !m.size) return null;
    for (const i of m) out.add(i);
  }
  return out.size ? out : null;
}

// Months back to text: {11,0,1} -> "Dec-Feb", {4,5,6,11} -> "May-Jul, Dec".
export function formatMonths(set) {
  const on = (i) => set.has(((i % 12) + 12) % 12);
  if (MONTHS.every((_, i) => on(i))) return 'All year';
  let start = 0;
  while (on(start)) start++; // begin just after a gap so runs over New Year stay together
  const parts = [];
  for (let k = 1; k <= 12; k++) {
    const i = (start + k) % 12;
    if (on(i) && !on(i - 1)) {
      let j = i;
      while (on(j + 1)) j = (j + 1) % 12;
      parts.push(i === j ? MONTHS[i] : `${MONTHS[i]}-${MONTHS[j]}`);
    }
  }
  return parts.join(', ');
}

// Months an item happens or is open: its season, else months its opening hours leave open
// ("Jun-Aug Mo-Su 10:00-18:00; Sep-May off" -> Jun-Aug). null = all year / unknown.
export function seasonMonths(it) {
  if (it.season) return parseSeason(it.season, it.location?.lat);
  const h = it.hours ? parseHours(it.hours) : null;
  if (!h || h.always || !h.rules.some((r) => r.months)) return null;
  const out = new Set();
  for (let m = 0; m < 12; m++) {
    for (let d = 0; d < 7; d++) {
      let spans = null;
      for (const r of h.rules) { if (r.months && !r.months.has(m)) continue; if (r.days && !r.days.has(d)) continue; spans = r.spans; }
      if (spans && spans.length) { out.add(m); break; }
    }
  }
  return out.size === 12 || !out.size ? null : out;
}

// true when the item runs in `month` (0..11); items with no season count as all year.
export function inSeason(it, month) {
  const m = seasonMonths(it);
  return !m || m.has(month);
}

// "Dec-Feb", or '' for all year / unknown.
export function describeSeason(it) {
  const m = seasonMonths(it);
  return m ? formatMonths(m) : '';
}

// ---------- money ----------

export function convert(amount, from, to, fx) {
  if (amount == null) return null;
  if (!from || from === to) return amount;
  const r = fx && fx.rates;
  if (!r || !r[from] || !r[to]) return null;
  return (amount / r[from]) * r[to];
}

// Cost in `ccy`, or null if unknown / no rate. Free is 0.
export function costIn(it, ccy, fx) {
  if (!it.cost || it.cost.amount == null) return null;
  if (it.cost.amount === 0) return 0;
  return convert(it.cost.amount, it.cost.currency, ccy, fx);
}

// ---------- search ----------
// One search used by both the dashboard and the CLI, so "what is there to do near X"
// gives the same answer in WhatsApp as on the map.
//
// q: words matched against name, description, note, tags, place
// types: [type]; country, region: text match; trip: trip ref (only its items)
// maxCost + costCurrency (+ fx): keep items that cost at most this (unknown cost kept unless knownCostOnly)
// free: only free items
// status: 'todo' (not done, incl. need to return) | 'unseen' | 'seen' | 'done' | 'return'
// openAt: {day, minutes, month} keep items open then (unknown hours kept unless knownHoursOnly)
// month: 0..11 keep items happening that month (all-year items kept unless seasonalOnly)
// seasonalOnly: only items with a season (or seasonal opening hours)
// near: {lat,lng}; withinKm: straight-line radius; withinMins + modes: estimated travel time
// sort: 'name' | 'distance' | 'time' | 'cost' (default: time/distance when near, else name)
export function search(s, f = {}) {
  let list = s.items.slice();
  const words = norm(f.q).split(' ').filter(Boolean);
  if (words.length) {
    list = list.filter((it) => {
      const hay = norm([it.name, it.description, it.note, (it.tags || []).join(' '), it.location.country, it.location.region, it.location.address, it.type, it.transport?.mode].join(' '));
      return words.every((w) => hay.includes(w));
    });
  }
  if (f.types && f.types.length) list = list.filter((it) => f.types.includes(it.type));
  if (f.country) list = list.filter((it) => norm(it.location.country).includes(norm(f.country)));
  if (f.region) list = list.filter((it) => norm(it.location.region).includes(norm(f.region)) || norm(it.location.address).includes(norm(f.region)));
  if (f.trip) { const t = findTrip(s, f.trip); list = list.filter((it) => t.items.includes(it.id)); }
  if (f.free) list = list.filter((it) => it.cost && it.cost.amount === 0);
  if (f.status) list = list.filter((it) => statusMatches(it, f.status));
  if (f.seasonalOnly) list = list.filter((it) => seasonMonths(it));
  if (f.month != null && f.month !== '') list = list.filter((it) => inSeason(it, Number(f.month)));
  if (f.maxCost != null && f.maxCost !== '') {
    const max = Number(f.maxCost);
    list = list.filter((it) => {
      const c = costIn(it, f.costCurrency || it.cost?.currency, f.fx || s.fx);
      return c == null ? !f.knownCostOnly : c <= max + 1e-9;
    });
  }
  const open = new Map();
  if (f.openAt) {
    for (const it of list) open.set(it.id, isOpen(it.hours, f.openAt));
    list = list.filter((it) => (open.get(it.id) === null ? !f.knownHoursOnly : open.get(it.id)));
  }
  let rows = list.map((it) => ({ item: it, km: null, mins: null, mode: null, via: null, open: open.has(it.id) ? open.get(it.id) : null }));
  if (f.near) {
    const times = f.withinMins || f.sort === 'time' ? travelTimes(s, f.near, f.modes && f.modes.length ? f.modes : ['walk', 'car']) : null;
    rows = rows.filter((r) => hasCoords(r.item)).map((r) => {
      r.km = distanceKm(f.near, r.item.location);
      if (times && times.has(r.item.id)) Object.assign(r, times.get(r.item.id));
      return r;
    });
    if (f.withinKm) rows = rows.filter((r) => r.km <= Number(f.withinKm));
    if (f.withinMins) rows = rows.filter((r) => r.mins != null && r.mins <= Number(f.withinMins));
  }
  const sort = f.sort || (f.near ? (f.withinMins ? 'time' : 'distance') : 'name');
  const cmp = {
    name: (a, b) => a.item.name.localeCompare(b.item.name),
    distance: (a, b) => (a.km ?? Infinity) - (b.km ?? Infinity),
    time: (a, b) => (a.mins ?? Infinity) - (b.mins ?? Infinity) || (a.km ?? Infinity) - (b.km ?? Infinity),
    cost: (a, b) => (costIn(a.item, f.costCurrency || 'USD', f.fx || s.fx) ?? Infinity) - (costIn(b.item, f.costCurrency || 'USD', f.fx || s.fx) ?? Infinity),
  }[sort] || ((a, b) => a.item.name.localeCompare(b.item.name));
  rows.sort(cmp);
  return rows;
}

// Items a trip refers to, in trip order (missing ones skipped).
export function tripItems(s, trip) {
  const t = typeof trip === 'object' ? trip : findTrip(s, trip);
  return t.items.map((id) => s.items.find((x) => x.id === id)).filter(Boolean);
}

// Transport links to draw on a map: [{from, to, mode, name}] between items with coordinates.
export function transportLines(s, items = s.items) {
  const ids = new Set(items.map((x) => x.id));
  const byId = new Map(s.items.map((x) => [x.id, x]));
  const out = [];
  for (const r of s.items) {
    const t = r.transport;
    if (r.type !== 'transport' || !t || !t.connects.length) continue;
    const seq = t.connects.filter((id) => id !== r.id).map((id) => byId.get(id)).filter(hasCoords);
    if (hasCoords(r) && !seq.includes(r)) seq.unshift(r);
    for (let i = 0; i < seq.length - 1; i++) {
      if (!ids.has(seq[i].id) && !ids.has(seq[i + 1].id) && !ids.has(r.id)) continue;
      out.push({ from: seq[i].location, to: seq[i + 1].location, mode: t.mode, name: r.name, route: r.id, fromId: seq[i].id, toId: seq[i + 1].id });
    }
  }
  return out;
}

// Routes an item belongs to: the routes it is (if it links stops), and the routes that stop
// at it. [{route, mode, stops: [items in order, including the route itself if it has coordinates], roundTrip}]
export function routesFor(s, itemRef) {
  const it = typeof itemRef === 'object' ? itemRef : findItem(s, itemRef);
  const byId = new Map(s.items.map((x) => [x.id, x]));
  const out = [];
  for (const r of s.items) {
    const t = r.transport;
    if (r.type !== 'transport' || !t || !t.connects.length) continue;
    if (r.id !== it.id && !t.connects.includes(it.id)) continue;
    const stops = t.connects.filter((id) => id !== r.id).map((id) => byId.get(id)).filter(Boolean);
    if (hasCoords(r) && !stops.includes(r)) stops.unshift(r);
    out.push({ route: r, mode: t.mode, stops, roundTrip: t.connects.includes(r.id) });
  }
  return out;
}

export function describeCost(it) {
  if (!it.cost) return '';
  const { amount, currency, note } = it.cost;
  const a = amount === 0 ? 'Free' : amount != null ? `${currency} ${Number(amount).toLocaleString('en-GB', { maximumFractionDigits: 2 })}` : '';
  return [a, note].filter(Boolean).join(' · ');
}

export function describePlace(it) {
  const l = it.location || {};
  return [l.region, l.country].filter(Boolean).join(', ');
}

export function formatMins(m) {
  if (m == null) return '';
  if (m < 60) return `${Math.round(m)} min`;
  const h = Math.floor(m / 60), r = Math.round(m % 60);
  return r ? `${h} h ${r} min` : `${h} h`;
}

// ---------- spreadsheet import ----------
// Maps loose column headers to item fields.
export const COLUMN_GUESSES = {
  name: ['name', 'title', 'place', 'attraction', 'what', 'item', 'thing'],
  type: ['type', 'category', 'kind', 'cat'],
  description: ['description', 'desc', 'details', 'about', 'summary'],
  note: ['note', 'notes', 'comment', 'comments', 'remarks', 'tips', 'my notes'],
  link: ['link', 'url', 'website', 'web', 'site', 'booking'],
  image: ['image', 'photo', 'picture', 'img', 'image url'],
  cost: ['cost', 'price', 'fee', 'entry', 'admission', 'ticket', 'entrance fee', 'cost amount'],
  currency: ['currency', 'ccy', 'cur'],
  cost_note: ['cost note', 'price note', 'cost notes'],
  hours: ['hours', 'opening hours', 'open', 'opening', 'opening times', 'times'],
  season: ['season', 'seasons', 'months', 'when', 'season months', 'time of year', 'best time'],
  country: ['country', 'nation'],
  region: ['region', 'city', 'town', 'area', 'state', 'province', 'county', 'location'],
  address: ['address', 'addr', 'street'],
  lat: ['lat', 'latitude'],
  lng: ['lng', 'lon', 'long', 'longitude'],
  coords: ['coords', 'coordinates', 'coord', 'gps', 'lat lng', 'latlng', 'lat long'],
  tags: ['tags', 'tag', 'keywords', 'labels'],
  mode: ['mode', 'transport mode', 'by'],
  connects: ['connects', 'links', 'stops', 'route', 'connects to', 'link to'],
  duration_mins: ['duration', 'duration mins', 'minutes', 'travel time', 'mins'],
  status: ['status', 'seen', 'done', 'visited', 'been', 'seen done', 'been there'],
};
export const IMPORT_FIELDS = Object.keys(COLUMN_GUESSES);

export function guessColumns(headers) {
  const map = {};
  const used = new Set();
  for (const pass of ['exact', 'contains']) {
    for (const [field, words] of Object.entries(COLUMN_GUESSES)) {
      if (map[field] != null) continue;
      const i = headers.findIndex((h, idx) => {
        if (used.has(idx)) return false;
        const n = norm(h);
        return pass === 'exact' ? words.includes(n) : words.some((w) => w.length > 3 && n.includes(w));
      });
      if (i >= 0) { map[field] = i; used.add(i); }
    }
  }
  return map;
}

// Turns spreadsheet rows into loose item input. `map` is {field: columnIndex}.
// `defaultType` is used when the type column is empty or unrecognised.
export function rowsToItems(rows, map, { defaultType = 'scenic', defaultCurrency = '' } = {}) {
  const out = [];
  const problems = [];
  rows.forEach((row, n) => {
    const get = (f) => (map[f] == null || map[f] === '' ? undefined : row[map[f]]);
    const v = (f) => { const x = get(f); return x == null ? undefined : String(x).trim(); };
    const name = v('name');
    if (!name) return;
    const raw = { id: uid('it_'), name, type: guessType(v('type')) || defaultType };
    const stIn = get('status');
    if (stIn !== undefined && String(stIn).trim() !== '') {
      const st = guessStatus(stIn);
      if (st === undefined) problems.push(`Row ${n + 2} "${name}": could not read status "${stIn}" (use done, return or leave empty)`);
      else if (st) raw.status = st;
    }
    for (const f of ['description', 'note', 'hours', 'season', 'country', 'region', 'address', 'tags', 'mode', 'connects', 'duration_mins', 'cost_note']) if (v(f)) raw[f] = v(f);
    if (raw.type === 'transport' && !raw.mode && guessMode(v('type'))) raw.mode = guessMode(v('type'));
    const link = v('link'); if (link) raw.link = /^https?:\/\//i.test(link) ? link : `https://${link}`;
    const image = v('image'); if (image && /^https?:\/\//i.test(image)) raw.image = image;
    const cost = get('cost'); if (cost !== undefined && String(cost).trim() !== '') raw.cost = typeof cost === 'number' ? cost : String(cost).trim();
    const ccy = v('currency') || defaultCurrency; if (ccy) raw.currency = ccy;
    let lat = v('lat'), lng = v('lng');
    const coords = v('coords');
    if ((!lat || !lng) && coords) { const m = coords.match(/(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)/); if (m) { lat = m[1]; lng = m[2]; } }
    if (lat && lng) { raw.lat = lat; raw.lng = lng; }
    const check = (r) => { const { connects, ...rest } = r; cleanItem(rest, null, null); };
    const fieldOf = (msg) => {
      if (/opening hours/.test(msg)) return ['hours'];
      if (/season/.test(msg)) return ['season'];
      if (/^(lat|give both lat)/.test(msg)) return ['lat', 'lng'];
      if (/currency/.test(msg)) return ['currency'];
      const m = msg.match(/^(\w+)/);
      return m ? [m[1]] : [];
    };
    for (let tries = 0; tries < 6; tries++) {
      try { check(raw); out.push(raw); return; } catch (e) {
        const fields = fieldOf(e.message).filter((f) => f in raw && f !== 'name');
        if (!fields.length) { problems.push(`Row ${n + 2} (${name}) skipped: ${e.message}`); return; }
        problems.push(`Row ${n + 2} (${name}): ${e.message}. Kept the row without it.`);
        for (const f of fields) {
          if (f === 'hours') raw.note = [raw.note, `Hours: ${raw.hours}`].filter(Boolean).join('\n');
          if (f === 'season') raw.note = [raw.note, `Season: ${raw.season}`].filter(Boolean).join('\n');
          if (f === 'cost') raw.cost_note = String(raw.cost);
          if (f === 'currency' && raw.cost != null) { raw.cost_note = `${raw.cost} ${raw.currency}`; delete raw.cost; }
          delete raw[f];
        }
      }
    }
  });
  return { items: out, problems };
}
