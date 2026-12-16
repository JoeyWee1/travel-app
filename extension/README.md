# Jeeves Travel: propose a place (Chrome extension)

Highlight the name of a place on any web page, right-click → **Propose “…” for Jeeves Travel**
(or press **Alt+Shift+P**). The extension looks it up and saves a proposal to
`proposals.json` in your travel-data repo. Open the dashboard's **Proposals** tab to check,
edit, approve or dismiss each one. Approving adds it to `items.json` like any other place.

What it fills in:

| Field | From |
|---|---|
| Location, address, country, region, coordinates | OpenStreetMap (Nominatim). Up to 5 matches are kept so you can pick another one in the dashboard if it guessed the wrong place. The text around your highlight and the page title help it choose. |
| Type (and transport for stations) | The OpenStreetMap tags (museum, restaurant, viewpoint, station…), or else the Wikipedia description |
| Description and photo | English Wikipedia (the article OpenStreetMap links to, or a search near the place) |
| Opening hours, website, free entry | OpenStreetMap tags, where they exist. Hours the dashboard can't read go into the note. |
| Link | The place's website, else its Wikipedia page, else the page you were on |
| Note | “Spotted on” with the page you were reading |

It also warns you if the place is already in your list, and skips it if it is already waiting
in Proposals.

## Install

1. Download this folder (or the zip from the project files) and unzip it somewhere it can stay.
2. Open `chrome://extensions`, turn on **Developer mode** (top right), click **Load unpacked**
   and pick the `extension` folder.
3. The settings page opens. Enter your GitHub username, `travel-data`, `main`, and the same
   fine-grained token the dashboard uses (Contents: Read and write on travel-data). Press
   **Save and test**.
4. Pin the extension if you like: its popup lets you type a name (with an optional "near"
   hint, e.g. "Kyoto") and shows your recent proposals.

The keyboard shortcut can be changed at `chrome://extensions/shortcuts`.

The token is kept in the extension's local storage in this browser only. Lookups go to
nominatim.openstreetmap.org, en.wikipedia.org and wikidata.org; saves go to api.github.com.
