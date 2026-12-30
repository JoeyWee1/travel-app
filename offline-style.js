// The look of the saved offline map. It draws OpenMapTiles vector tiles (from OpenFreeMap) and,
// where nothing is saved, a simple world outline bundled with the app (world.json, Natural Earth).
// There are no sprites and no glyphs URL, so labels use the device's own fonts in every script.

const NAME = ['coalesce', ['get', 'name:latin'], ['get', 'name:en'], ['get', 'name']];
const BOTH = ['case', ['all', ['has', 'name:latin'], ['has', 'name:nonlatin']], ['concat', ['get', 'name:latin'], '\n', ['get', 'name:nonlatin']], NAME];
const FONT = ['system-ui', 'Roboto', 'sans-serif'];
const zoom = (...stops) => ['interpolate', ['exponential', 1.4], ['zoom'], ...stops];
const cls = (...names) => ['match', ['get', 'class'], names, true, false];
const LAND = '#f4f1ea';
const WATER = '#aad3df';

// `hasSaved`: with saved tiles the whole world is covered at low zoom, so land is the background
// and tiles paint the water. Without any, the background is sea and the bundled outline is land.
export function offlineStyle({ hasSaved, world, tiles }) {
  const layers = [{ id: 'bg', type: 'background', paint: { 'background-color': hasSaved ? LAND : WATER } }];
  const sources = {};
  const text = (extra) => ({ 'text-font': FONT, 'text-max-width': 8, ...extra });
  const halo = (color, width = 1.4) => ({ 'text-color': color, 'text-halo-color': 'rgba(255,255,255,0.9)', 'text-halo-width': width });

  if (!hasSaved) {
    sources.world = { type: 'geojson', data: world, maxzoom: 6 };
    layers.push(
      { id: 'w-land', type: 'fill', source: 'world', filter: ['==', ['get', 'k'], 'land'], paint: { 'fill-color': LAND, 'fill-outline-color': '#9bb8c2' } },
      { id: 'w-border', type: 'line', source: 'world', filter: ['==', ['get', 'k'], 'border'], paint: { 'line-color': '#a79bb0', 'line-width': 1 } },
      { id: 'w-label', type: 'symbol', source: 'world', filter: ['all', ['==', ['get', 'k'], 'label'], ['>=', ['get', 'size'], ['step', ['zoom'], 60, 2, 20, 4, 3, 5, 0]]], layout: text({ 'text-field': ['get', 'name'], 'text-size': 12, 'symbol-sort-key': ['-', 0, ['get', 'size']] }), paint: halo('#555') },
    );
    return { version: 8, sources, layers };
  }

  sources.t = { type: 'vector', tiles: [tiles], minzoom: 0, maxzoom: 14 };
  const add = (id, type, layer, rest) => layers.push({ id, type, source: 't', 'source-layer': layer, ...rest });
  const road = (id, filter, color, width, casing, minzoom = 4) => {
    const layout = { 'line-cap': 'round', 'line-join': 'round' };
    if (casing) add(`${id}-case`, 'line', 'transportation', { minzoom: Math.max(minzoom, 11), filter, layout, paint: { 'line-color': casing, 'line-width': zoom(11, width[1] + 1, 14, width[2] + 1.5, 18, width[3] + 3) } });
    add(id, 'line', 'transportation', { minzoom, filter, layout, paint: { 'line-color': color, 'line-width': zoom(5, width[0], 11, width[1], 14, width[2], 18, width[3]) } });
  };

  add('landcover', 'fill', 'landcover', { paint: { 'fill-color': ['match', ['get', 'class'], 'wood', '#c5dfb0', 'grass', '#d8e8c4', 'ice', '#eef7fb', 'sand', '#f3e6bf', 'wetland', '#cfe3d3', 'rock', '#e3dfd8', '#ebe8d6'], 'fill-opacity': 0.8 } });
  add('landuse', 'fill', 'landuse', { paint: { 'fill-color': ['match', ['get', 'class'], ['residential', 'suburb', 'neighbourhood'], '#e8e4de', ['commercial', 'retail', 'industrial', 'railway'], '#ebe1e1', ['school', 'university', 'college', 'hospital'], '#f1ead3', ['cemetery', 'pitch', 'stadium', 'playground'], '#cfe3c0', 'rgba(0,0,0,0)'], 'fill-opacity': 0.7 } });
  add('park', 'fill', 'park', { paint: { 'fill-color': '#bfe0a8', 'fill-opacity': 0.35 } });
  add('water', 'fill', 'water', { paint: { 'fill-color': WATER } });
  add('waterway', 'line', 'waterway', { minzoom: 8, paint: { 'line-color': WATER, 'line-width': zoom(8, 0.6, 14, 2, 18, 8) } });
  add('aeroway', 'line', 'aeroway', { minzoom: 11, filter: cls('runway', 'taxiway'), paint: { 'line-color': '#c9c5d6', 'line-width': zoom(11, 1, 14, ['match', ['get', 'class'], 'runway', 9, 2], 18, ['match', ['get', 'class'], 'runway', 60, 14]) } });
  add('building', 'fill', 'building', { minzoom: 14, paint: { 'fill-color': '#dad2c8', 'fill-outline-color': '#c5bbb0' } });

  add('path', 'line', 'transportation', { minzoom: 13, filter: cls('path', 'track'), paint: { 'line-color': '#b3745a', 'line-width': zoom(13, 0.8, 18, 3), 'line-dasharray': [3, 2] } });
  road('r-minor', cls('minor', 'service', 'minor_construction'), '#ffffff', [0, 0.6, 2, 14], '#cfc9c0', 12);
  road('r-tertiary', cls('tertiary'), '#ffffff', [0, 1, 3, 18], '#c4bdb3', 10);
  road('r-secondary', cls('secondary'), '#fbf3a8', [0, 1.4, 4, 20], '#c9bd72', 8);
  road('r-primary', cls('primary'), '#fcd6a4', [0.5, 2, 5, 22], '#d0a165', 7);
  road('r-trunk', cls('trunk'), '#f9b29c', [0.8, 2.4, 5.5, 24], '#cf7f66', 5);
  road('r-motorway', cls('motorway'), '#e892a2', [1, 2.8, 6, 26], '#c3566c', 5);
  add('rail', 'line', 'transportation', { minzoom: 8, filter: cls('rail', 'transit'), paint: { 'line-color': '#7d7d7d', 'line-width': zoom(8, 0.6, 14, 1.6, 18, 3) } });
  add('ferry', 'line', 'transportation', { minzoom: 8, filter: cls('ferry'), paint: { 'line-color': '#5b87c9', 'line-width': 1.2, 'line-dasharray': [4, 3] } });
  add('cable', 'line', 'transportation', { minzoom: 11, filter: cls('aerialway'), paint: { 'line-color': '#555', 'line-width': 1.2, 'line-dasharray': [1, 2] } });

  const adm = ['coalesce', ['get', 'admin_level'], 99];
  const sea = ['==', ['coalesce', ['get', 'maritime'], 0], 1];
  add('b-state', 'line', 'boundary', { minzoom: 4, filter: ['all', ['>', adm, 2], ['<=', adm, 4], ['!', sea]], paint: { 'line-color': '#b7a8c0', 'line-width': 0.8, 'line-dasharray': [3, 2] } });
  add('b-country', 'line', 'boundary', { filter: ['all', ['<=', adm, 2], ['!', sea]], paint: { 'line-color': '#9a86a8', 'line-width': zoom(2, 0.8, 10, 2) } });

  add('n-road', 'symbol', 'transportation_name', { minzoom: 13, layout: text({ 'symbol-placement': 'line', 'text-field': NAME, 'text-size': 11 }), paint: halo('#5a5148') });
  add('n-water', 'symbol', 'water_name', { minzoom: 3, layout: text({ 'text-field': NAME, 'text-size': 11 }), paint: halo('#33718a') });
  add('n-poi', 'symbol', 'poi', { minzoom: 15, filter: ['<=', ['coalesce', ['get', 'rank'], 99], 20], layout: text({ 'text-field': NAME, 'text-size': 10.5 }), paint: halo('#6b5d4d') });
  add('n-station', 'symbol', 'poi', { minzoom: 13, filter: cls('railway', 'bus', 'ferry_terminal'), layout: text({ 'text-field': NAME, 'text-size': 11, 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] }), paint: halo('#3a4fa0') });
  add('n-peak', 'symbol', 'mountain_peak', { minzoom: 10, layout: text({ 'text-field': ['concat', '▲ ', NAME, ['case', ['has', 'ele'], ['concat', '\n', ['to-string', ['get', 'ele']], ' m'], '']], 'text-size': 10.5 }), paint: halo('#7a4b2a') });
  add('n-airport', 'symbol', 'aerodrome_label', { minzoom: 9, layout: text({ 'text-field': NAME, 'text-size': 11 }), paint: halo('#6a5aa0') });
  const rank = { 'symbol-sort-key': ['coalesce', ['get', 'rank'], 99] };
  add('n-village', 'symbol', 'place', { minzoom: 10, filter: cls('village', 'hamlet', 'suburb', 'neighbourhood', 'quarter', 'island'), layout: text({ 'text-field': BOTH, 'text-size': 11.5, ...rank }), paint: halo('#4d4d4d') });
  add('n-town', 'symbol', 'place', { minzoom: 7, filter: cls('town'), layout: text({ 'text-field': BOTH, 'text-size': 13, ...rank }), paint: halo('#333') });
  add('n-city', 'symbol', 'place', { minzoom: 3, filter: cls('city'), layout: text({ 'text-field': BOTH, 'text-size': zoom(3, 11, 10, 17), ...rank }), paint: halo('#222', 1.6) });
  add('n-country', 'symbol', 'place', { maxzoom: 9, filter: cls('country'), layout: text({ 'text-field': ['coalesce', ['get', 'name:en'], NAME], 'text-size': zoom(1, 10, 6, 17), ...rank }), paint: halo('#5b4a68', 1.6) });
  return { version: 8, sources, layers };
}
