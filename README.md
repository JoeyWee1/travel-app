# Jeeves Travel

A map dashboard for places to see and do. Your data lives in a separate private repo,
[travel-data](https://github.com/JoeyWee1/travel-data); this repo is code only, served by
GitHub Pages at **https://joeywee1.github.io/travel-app/**. It works the same way as the
expenses app: vanilla JS, no build step, installable on Android and the PC, and every
change is a commit to the data repo so all devices (and Jeeves on OpenClaw) stay in step.

- **Explore**: every place on an OpenStreetMap map, from world view down to street level,
  coloured by type, with transport links drawn between stations. Search by words, filter by
  type, country, cost (converted between currencies), free only, seen / to do, open now or open at a time, and **season**: what's happening in a given month (festivals,
  summer-only boats, winter events), or seasonal things only.
  Mark any place **Seen** or **Need to return** from its pin or details; "To do" lists places not seen
  yet plus the ones to go back to.
  Pick a place, your location or the map centre and filter by distance, or by estimated
  travel time using the modes you choose (walk, hike, bike, bus, tram, metro, train, funicular, cable car, ferry, car, plane). Travel times
  also use your own saved routes (e.g. a Glacier Express linking Chur, St. Moritz and Zermatt).
- **Trips**: add any place to a trip; each trip gets its own numbered map, ordering, and a
  link to open the route in Google Maps.
- **Import**: Excel (.xlsx) or CSV. Columns are matched by heading and you can adjust the
  matching; missing coordinates can be looked up. After import the data is stored in the
  data repo's own JSON format.
- **Add / edit**: all item fields, "Find on map" lookup, transport mode and links.
- **Proposals**: places sent from the Chrome extension in [`extension/`](extension/README.md).
  Highlight a place name on any page, right-click → Propose; it arrives here looked up and
  filled in (location, type, description, photo, hours). Approve, edit and approve, or dismiss.

## Offline

- The app, your places, trips and notes open without a signal. Changes are queued on the device
  and committed once GitHub can be reached again; on a weak signal the stored copy opens after
  about 3 seconds.
- Street maps and photos are saved per area: **Save** on the Explore map saves what is in view,
  **Save offline** on a trip saves its places. **Settings → Offline** lists, updates and deletes them.
- Without a saved area the map shows a bundled world outline (`world.json`, Natural Earth).
- Saved maps are vector tiles from [OpenFreeMap](https://openfreemap.org), which allows
  user-started offline downloads of up to 3,000 tiles and 50 MB with 4 parallel requests. Keep
  those limits in `offline.js`. OpenStreetMap's own tile server doesn't allow offline use, so its
  tiles are never stored by the app.
- Needs a connection: looking up places or photos, exchange rates, and opening links.
- Bump `CACHE` in `sw.js` whenever app files change. The expenses and miles apps share this
  site's storage, so a service worker must only delete its own caches.

See [SETUP.md](SETUP.md) for the steps to turn it on.

`core.js` and `sheets.js` are shared with the CLI in travel-data (`tools/core.mjs`,
`tools/sheets.mjs`). If you change one, copy it to the other. Leaflet,
Leaflet.markercluster, MapLibre GL JS and its Leaflet plugin are vendored under `vendor/`
(BSD-2 / MIT / BSD-3 / ISC).
