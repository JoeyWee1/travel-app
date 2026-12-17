// Turns a highlighted place name into a proposal: OpenStreetMap (Nominatim) for the place,
// coordinates, type and opening hours; Wikipedia for a description and a photo.
// No keys needed. Runs in the extension's service worker (and in Node for testing).

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const WIKI = 'https://en.wikipedia.org';

let lastNominatim = 0;
async function nominatim(path) {
  const wait = lastNominatim + 1100 - Date.now(); // Nominatim's limit is one request a second
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatim = Date.now();
  const r = await fetch(`${NOMINATIM}${path}`, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`OpenStreetMap lookup failed (${r.status})`);
  return r.json();
}

async function getJson(url) {
  const r = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!r.ok) return null;
  return r.json();
}

export function cleanSelection(s) {
  return String(s || '').replace(/\s+/g, ' ').replace(/^[\s"'“”‘’(\[«•\-–—:,.]+|[\s"'“”‘’)\]»•\-–—:,.;!?]+$/g, '').trim().slice(0, 150);
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

// ---------- type from OpenStreetMap tags ----------

const FOOD = ['restaurant', 'cafe', 'bar', 'pub', 'fast_food', 'food_court', 'ice_cream', 'biergarten', 'bakery', 'confectionery', 'deli', 'chocolate', 'coffee', 'tea', 'pastry', 'wine', 'brewery', 'winery', 'distillery', 'cheese'];
const HOTEL = ['hotel', 'hostel', 'guest_house', 'motel', 'apartment', 'chalet', 'alpine_hut', 'camp_site', 'caravan_site', 'wilderness_hut'];

const TOWN = ['city', 'town', 'village', 'hamlet', 'suburb', 'quarter', 'neighbourhood', 'municipality'];

export function typeFromOsm(cat, type, extratags = {}) {
  const t = type || '';
  if (cat === 'place' && TOWN.includes(t)) return { type: 'town' };
  if (FOOD.includes(t) && ['amenity', 'shop', 'craft', 'industrial'].includes(cat)) return { type: 'food' };
  if (cat === 'tourism') {
    if (t === 'museum' || t === 'gallery') return { type: 'museum' };
    if (t === 'viewpoint' || t === 'picnic_site') return { type: 'scenic' };
    if (HOTEL.includes(t)) return { type: 'hotel' };
    if (['theme_park', 'zoo', 'aquarium'].includes(t)) return { type: 'experience' };
    return { type: 'curiosity' };
  }
  if (cat === 'railway' && ['station', 'halt', 'stop', 'tram_stop', 'funicular'].includes(t)) {
    const st = extratags.station || '';
    const mode = st === 'subway' ? 'metro' : st === 'funicular' || t === 'funicular' ? 'funicular' : st === 'light_rail' || t === 'tram_stop' ? 'tram' : '';
    return { type: 'transport', mode };
  }
  if (cat === 'aerialway') return { type: 'transport', mode: '' };
  if (cat === 'aeroway' && ['aerodrome', 'terminal'].includes(t)) return { type: 'transport', mode: '' };
  if (cat === 'amenity' && ['ferry_terminal', 'bus_station'].includes(t)) return { type: 'transport', mode: '' };
  if (cat === 'public_transport' && t === 'station') return { type: 'transport', mode: '' };
  if (cat === 'amenity') {
    if (['theatre', 'cinema', 'arts_centre', 'marketplace', 'nightclub', 'casino', 'planetarium', 'public_bath', 'spa'].includes(t)) return { type: 'experience' };
    if (['place_of_worship', 'monastery', 'fountain', 'clock', 'townhall', 'library'].includes(t)) return { type: 'curiosity' };
  }
  if (cat === 'shop') return { type: 'experience' };
  if (cat === 'natural' || cat === 'waterway' || cat === 'mountain_pass') return { type: 'scenic' };
  if (cat === 'leisure') {
    if (['park', 'garden', 'nature_reserve', 'beach_resort'].includes(t)) return { type: 'scenic' };
    if (['water_park', 'amusement_arcade', 'escape_game', 'miniature_golf'].includes(t)) return { type: 'experience' };
    return { type: 'active' };
  }
  if (cat === 'route' || (cat === 'highway' && ['path', 'footway', 'track'].includes(t))) return { type: 'active' };
  if (['historic', 'building', 'man_made', 'memorial', 'heritage', 'bridge'].includes(cat)) return { type: 'curiosity' };
  if (cat === 'boundary' && t === 'national_park') return { type: 'scenic' };
  if (cat === 'landuse' && t === 'religious') return { type: 'curiosity' };
  return null;
}

// Last resort: words in the Wikipedia description ("Buddhist temple in Kyoto, Japan").
const WORDS = [
  ['museum', /\b(museum|gallery)\b/], ['food', /\b(restaurant|caf[eé]|bakery|bar|pub|brewery|food|eatery)\b/],
  ['hotel', /\b(hotel|hostel|lodge|inn|resort)\b/], ['transport', /\b(station|airport|railway line|cable car|funicular|ferry)\b/],
  ['active', /\b(trail|hike|hiking|ski|climb)\b/], ['scenic', /\b(lake|mountain|waterfall|fjord|park|garden|beach|island|valley|glacier|viewpoint|canyon|river|bay|volcano)\b/],
  ['experience', /\b(market|festival|theatre|theater|zoo|aquarium|theme park|onsen|spa)\b/],
  ['curiosity', /\b(temple|shrine|church|cathedral|castle|palace|monument|tower|bridge|building|mosque|fort|ruins?|statue|square)\b/],
  ['town', /\b(city|town|village|hamlet|municipality|commune|borough|suburb|neighbou?rhood)\b/],
];
export function typeFromWords(s) {
  const t = String(s || '').toLowerCase();
  for (const [type, re] of WORDS) if (re.test(t)) return type;
  return null;
}

// ---------- Nominatim ----------

function region(a = {}) {
  return a.city || a.town || a.village || a.municipality || a.hamlet || a.suburb || a.county || a.state || '';
}

function candidateFrom(r) {
  const a = r.address || {};
  return {
    label: r.display_name,
    name: r.name || (r.namedetails && (r.namedetails['name:en'] || r.namedetails.name)) || '',
    country: a.country || '', region: region(a), address: r.display_name,
    lat: Math.round(Number(r.lat) * 1e6) / 1e6, lng: Math.round(Number(r.lon) * 1e6) / 1e6,
    osm: `${r.category || r.class}/${r.type}`,
    importance: r.importance || 0,
    extratags: r.extratags || {},
  };
}

async function searchPlaces(q) {
  const res = await nominatim(`/search?format=jsonv2&limit=6&addressdetails=1&extratags=1&namedetails=1&accept-language=en&q=${encodeURIComponent(q)}`);
  return (res || []).map(candidateFrom);
}

async function reversePlace(lat, lng) {
  const r = await nominatim(`/reverse?format=jsonv2&zoom=16&addressdetails=1&extratags=1&namedetails=1&accept-language=en&lat=${lat}&lon=${lng}`);
  return r && !r.error ? candidateFrom(r) : null;
}

// Prefer the candidate whose town, region or country is mentioned around the selection.
function rank(cands, context) {
  const ctx = ` ${norm(context)} `;
  const mentioned = (s) => { const n = norm(s); return n && n.length > 2 && ctx.includes(` ${n} `); };
  const score = (c) => {
    const parts = c.address.split(',').map((x) => x.trim());
    let s = c.importance;
    if (mentioned(c.country)) s += 0.5;
    if (mentioned(c.region)) s += 0.8;
    else if (parts.slice(1).some(mentioned)) s += 0.4;
    if (/^(boundary|place)\//.test(c.osm)) s -= 0.15; // a town of the same name is rarely what was meant
    return s;
  };
  return cands.map((c) => ({ c, s: score(c) })).sort((a, b) => b.s - a.s).map((x) => x.c);
}

// ---------- Wikipedia ----------

async function wikiSummary(title) {
  const j = await getJson(`${WIKI}/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}?redirect=true`);
  if (!j || j.type === 'disambiguation' || !j.extract) return null;
  return j;
}

async function enTitleFromWikidata(qid) {
  const j = await getJson(`https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(qid)}&props=sitelinks&sitefilter=enwiki&format=json&origin=*`);
  return j?.entities?.[qid]?.sitelinks?.enwiki?.title || null;
}

async function wikiSearch(q) {
  const j = await getJson(`${WIKI}/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=4&format=json&origin=*`);
  return (j?.query?.search || []).map((x) => x.title);
}

const kmBetween = (a, b) => {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

async function findWiki(name, place, extratags, context) {
  // 1. The OpenStreetMap object usually links its own article.
  const wp = extratags.wikipedia || '';
  if (/^en:/.test(wp)) { const s = await wikiSummary(wp.slice(3)); if (s) return s; }
  if (extratags.wikidata) {
    const t = await enTitleFromWikidata(extratags.wikidata).catch(() => null);
    if (t) { const s = await wikiSummary(t); if (s) return s; }
  }
  // 2. Search, and keep only an article about a place near the one we found.
  const hint = place?.region || place?.country || '';
  const titles = await wikiSearch(hint ? `${name} ${hint}` : name).catch(() => []);
  for (const t of titles.slice(0, 3)) {
    const s = await wikiSummary(t);
    if (!s || !s.coordinates) continue;
    const ll = { lat: s.coordinates.lat, lng: s.coordinates.lon };
    if (place ? kmBetween(ll, place) < 25 : norm(s.title).includes(norm(name)) || norm(name).includes(norm(s.title))) return s;
  }
  return null;
}

function shortExtract(s, max = 600) {
  const t = String(s || '').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = cut.lastIndexOf('. ');
  return end > 120 ? cut.slice(0, end + 1) : `${cut.trim()}…`;
}

// ---------- the whole thing ----------

// { query, hint, context, url, title } -> proposal (see core.js for the format)
export async function buildProposal({ query, hint = '', context = '', url = '', title = '' }) {
  const name = cleanSelection(query);
  if (!name) throw new Error('Nothing selected');
  const q = hint ? `${name}, ${hint}` : name;
  let cands = await searchPlaces(q);
  if (!cands.length && !hint) {
    // "Ponte Vecchio in Florence" style selections: try the first part on its own.
    const short = name.split(/\s+(?:in|at|near|,)\s+|,\s*/)[0];
    if (short && short !== name) cands = await searchPlaces(short);
  }
  cands = rank(cands, `${hint} ${context} ${title}`);
  let best = cands[0] || null;

  const wiki = await findWiki(best?.name || name, best, best?.extratags || {}, context).catch(() => null);
  if (!best && wiki?.coordinates) best = await reversePlace(wiki.coordinates.lat, wiki.coordinates.lon).catch(() => null);
  if (best && wiki?.coordinates && !cands.length) { best.lat = wiki.coordinates.lat; best.lng = wiki.coordinates.lon; }

  const tags = best?.extratags || {};
  const [cat, osmType] = (best?.osm || '/').split('/');
  const guess = (best && typeFromOsm(cat, osmType, tags)) || { type: typeFromWords(`${wiki?.description || ''} ${name}`) || typeFromWords(wiki?.extract) || 'curiosity' };
  const wikiUrl = wiki?.content_urls?.desktop?.page || '';
  const website = tags.website || tags['contact:website'] || '';
  const link = website || wikiUrl || url;
  const img = wiki?.originalimage && wiki.originalimage.width <= 2400 ? wiki.originalimage.source : wiki?.thumbnail?.source || '';
  const displayName = best?.name && norm(best.name) !== norm(name) && norm(best.name).includes(norm(name)) ? best.name : name;

  const item = {
    name: displayName,
    type: guess.type,
    description: shortExtract(wiki?.extract || tags.description || ''),
    note: url && link !== url ? `Spotted on: ${title || url}\n${url}` : '',
    link,
    image: img,
    tags: [],
    hours: tags.opening_hours || '',
    location: best ? { country: best.country, region: best.region, address: best.address, lat: best.lat, lng: best.lng } : { country: '', region: '', address: '', lat: null, lng: null },
  };
  if (guess.type === 'transport') item.transport = { mode: guess.mode || '', connects: [], duration_mins: null };
  if (tags.fee === 'no') item.cost = { amount: 0, currency: '', note: '' };

  const strip = ({ extratags, importance, ...c }) => c;
  return {
    id: `pr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
    created: new Date().toISOString(),
    query: name,
    hint,
    source: { url, title, context: String(context || '').replace(/\s+/g, ' ').trim().slice(0, 400) },
    item,
    candidates: cands.slice(0, 5).map(strip),
    found: { osm: best?.osm || '', wikipedia: wikiUrl },
  };
}

// Same name and within 2 km of something already in the list (or already proposed).
export function findDuplicate(list, item) {
  const n = norm(item.name);
  const near = (x) => !item.location?.lat || !x.location?.lat || kmBetween(x.location, item.location) < 2;
  return list.find((x) => norm(x.name) === n && near(x)) || null;
}
