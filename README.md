# Zenith Ops

**A live situational-awareness console for the sky and the planet, as an Android app and an Ubuntu desktop app.**
Zenith Ops merges three projects into one app with linked views: **Zenith AR** (AR sky, flights, satellites and drones),
**Akvan** (a cyclone tracker) and **GodsEye** (open-source intelligence map layers). Select something in one view and it
is selected in every view. A built-in **Navigator** takes typed commands ("go to Tokyo", "show wind", "two views") and answers
simple questions from the live data, on the device, with no AI.

![God mode: globe, flat map and AR sky together](docs/screenshots/god-mode.jpg)

| Flat map | Storm Ops: cyclones, live conditions, landfall |
|---|---|
| ![Flat map](docs/screenshots/flat-map.jpg) | ![Storm Ops](docs/screenshots/storm-ops.jpg) |
| **AR sky: fisheye whole-sky dome** | **Phone on its side** |
| ![Fisheye AR sky](docs/screenshots/ar-fisheye.jpg) | ![Phone landscape](docs/screenshots/phone-landscape.jpg) |

<p align="center">
  <img src="docs/screenshots/phone-globe.jpg" width="28%" alt="Phone: globe">
  <img src="docs/screenshots/phone-settings.jpg" width="28%" alt="Phone: view settings with a filter">
  <img src="docs/screenshots/phone-navigator.jpg" width="28%" alt="Phone: Navigator">
</p>
<sub>Screenshots are from the automated test runs, which use sample feed data.</sub>

---

## What it does

```
ZENITH OPS
├── VIEWS ──── AR sky (camera · fisheye · 360°) · Flat map · Globe · City 3D · one, two or three at once, with or without God mode — all linked · portrait and landscape
├── MAPS ───── dark / street / light / satellite / hybrid / topo / OSM map ON the globe, the flat map and the City 3D ground — no API key
│              zoom to street level · tap any spot → address · nearby hospitals, fuel, ATMs… · Google Maps / Directions / Street View links
├── AIR ────── every aircraft worldwide (live ADS-B around the map + OpenSky world snapshot), silhouettes by type, drones (BLE Remote ID)
├── SPACE ──── satellites (SGP4 from CelesTrak TLEs), ISS, planets, Moon, Jupiter's moons, launches, fireballs, space weather
├── EARTH ──── cyclones: active + ended in the last 30 days (GDACS, NASA EONET; NHC / JTWC / JMA / IMD links), earthquakes (USGS), fires, volcanoes, air quality, buoys
├── WEATHER ── wind particles · pressure + isobars (H/L) · clouds · rain · temperature · 72 h slider · "coming up" scan
├── EVENTS ─── one board of conflicts, accidents, disasters, severe weather and quakes, ranked 1–5 (GDELT + alert feeds)
├── STELLAR ── IAU CBAT supernova / nova / comet reports marked in AR · Moon phases and conjunctions for 30 days
├── CITY 3D ── parametric OSM buildings (roof shapes, floors, colours) — vector tiles in ~0.3 s, full OSM detail after · tap a building for its data
├── LIVE ───── 18 news channels · 333 webcams re-checked live (22 Dec 2026) · any link you paste (YouTube, .m3u8, MJPEG, image, page) · auto-fallback when a stream ends
├── INTEL ──── area search ("what is inside Kolkata right now?"), camera wall, news wire
├── NAVIGATOR ─ typed commands + answers from the app's own live data · on the device · no AI, no server
├── UPDATES ── signed online updates from this repository: verified, applied at the next start, undone if a version does not start
├── DATA CHECK ─ one tap tests every feed on the device: answers? items? data age? second-source cross-checks
└── PLATFORMS ─ Android (WebView + Java bridge: camera, GPS, BLE, CORS-free fetch) · Ubuntu (.deb, Python launcher)
```

### Navigator
Tap the compass at the top right and type: "go to Tokyo", "show wind", "turn off the rain", "open events", "two views",
"landscape", "fisheye", "where is ISS", "what's overhead?", "any cyclones near me?". It is a command parser that runs on the
device. It uses no AI, needs no server and sends nothing anywhere.

### Online updates
From 5.4.0 on, installed apps (Android and PC) update themselves, so an installer is needed only for changes to the native part.
- The app reads `update/latest.json` from this repository 15 seconds after start and then every 6 hours. If the version is newer it
  downloads only the changed files. The update starts at the next launch, or at once with **Restart now**.
- The manifest names the exact commit to download from, is **signed** (RSA, SHA-256), and the app holds the public key, so write access to this repository alone is not enough to
  change what runs on a device. Every file must match its SHA-256. Older versions are refused.
- A version that fails to start is dropped and the previous one comes back by itself.
- Setup → App: check now, switch automatic updates off, or go back to the installed version.

Publishing: `tools/publish_update.py` (its header shows the commands). The private key is never in this repository.

### Live data check
Setup → **Check live data** (or tell the Navigator "check live data") tests every feed on the device itself, over its own network.
For each tab it reports whether the feed answered, how many items arrived and how old the newest data is. Two values are
compared with an independent second source:
- the local Open-Meteo temperature against the nearest airport METAR;
- aircraft near you, as seen by both adsb.lol and adsb.fi.

It also checks that the ISS altitude computed from the orbit data is inside 370–460 km. Rows are marked ok / to watch / failing.

### Storm Ops (the Akvan tracker)
Shows active cyclones worldwide plus storms that **ended in the last 30 days**. For example, Cyclone Akvan (Bay of Bengal,
Nov 2026) stays selectable after landfall, with its track, its GDACS report and news. Ended storms are dimmed and marked
"(ended)" on the maps. They never appear as live events or in the AR sky.

## Architecture

```mermaid
flowchart LR
  subgraph App["Web app (src/ → www/app.js, esbuild)"]
    Views["AR · Flat · Globe · City 3D"] <--> Store["Shared state + selection"]
    Store <--> Feeds["Feeds: aircraft, satellites, storms,<br/>quakes, events, weather, CBAT"]
    Store <--> Nav["Navigator<br/>(commands, on the device)"]
    Boot["boot.js: verifies and starts<br/>the newest version"] --> Views
  end
  Feeds -->|"Android: ZNative.fetch<br/>(allow-listed hosts)"| Net[(Public data APIs)]
  Feeds -->|"PC: /proxy (allow-listed)"| Net
  Repo[("This repository:<br/>signed update manifest")] --> Boot
  subgraph Android["Android (Java WebView shell)"]
    Bridge["Camera · GPS · BLE Remote ID · native fetch"]
  end
  subgraph PC["Ubuntu (Python launcher)"]
    Launcher["127.0.0.1 server · Chrome app window · .deb"]
  end
  Bridge --- App
  Launcher --- App
```

| Folder | What is in it |
|---|---|
| `src/` | The app: views (`arview`, `mapview`, `cityview`), feeds, weather, events, stellar, navigator, view settings, updates, panels |
| `src/ge/` | Layers and services adapted from GodsEye (Apache-2.0, see Credits) |
| `www/` | What ships: `index.html`, `style.css`, the built `app.js`, offline data (stars, world map, manifests) |
| `pc/` | Python launcher (no npm, no GPU needed), `.deb` builder, desktop entry |
| `android/` | WebView shell (`MainActivity.java`), build script that needs only the Android SDK command-line tools |
| `tests/` | Unit tests (Node) and end-to-end browser tests (Playwright) with mocked feeds |

## Install and run

**Ubuntu / Debian PC**
```bash
bash pc/build_deb.sh                              # → dist/zenith-ops_<version>_all.deb
sudo apt install ./dist/zenith-ops_*_all.deb      # then open "Zenith Ops" from the app grid, or run: zenith-ops
```
Or run straight from the folder: `python3 pc/zenith_ops.py` (opens a Chrome/Chromium app window; any browser works).
If the screen flickers on your graphics driver: `zenith-ops --safe-graphics`.

**Android**
```bash
bash android/build_apk.sh                         # needs ANDROID_HOME (SDK build-tools + platform 35) and a JDK
adb install -r dist/ZenithOps.apk
```
The script creates a signing key in `android/keys/` on first run (set `KS_PASS` to choose its password). Keys are not in
this repo; keep yours safe, app updates must be signed with the same key.

**Rebuild the web bundle after editing `src/`**
```bash
npx esbuild src/main.js --bundle --minify --format=iife --target=es2019 --sourcemap --outfile=www/app.js
```

**Optional keys** (Setup → Keys, stored only on the device): AISStream (ships), YouTube Data API (webcam discovery),
Guardian Open Platform (news), Firebase RTDB (shared cache).

### New in 5.4
- **Redesigned interface**: new logo and icon set, black neutral surfaces, one accent colour you can choose, a bottom dock on phones, a
  landscape layout, and maps that move aside for an open panel.
- **One, two or three views**, in God mode too. **Rotate** locks the Android app to landscape or portrait.
- **Setup has a filter** (search and sections) and 14 view settings: brightness, label, marker and text size, grid, atmosphere, turning
  globe, readouts and more.
- **Map fixes**: no gaps towards the poles on the globe, no blank parts across the date line, and the flat map fills a phone screen.
- **Online updates** (above).
- The AI assistant connection of earlier versions was removed from this repository, along with its relay in the PC launcher and the
  Android app. WebView debugging is off.

### New in 5.3
- **Maps inside every view** (5.3.1): the base map (dark, streets, light, satellite, hybrid, topo, OpenStreetMap — chosen in the **Map**
  panel on the left) is drawn on the globe (each tile bent onto the sphere), on the flat map and on the City 3D ground; the globe and
  flat map zoom to street level. Tap an empty spot for its address (OpenStreetMap Nominatim) and **Nearby** places (OpenStreetMap
  via OpenFreeMap); Google Maps, Directions and Street View open as links. No API key is used anywhere.
- **Base maps moved off CARTO** (5.3.1): CARTO's free basemap tiles now return an "API KEY REQUIRED" image (checked 22 Dec 2026);
  tiles now come from Esri ArcGIS Online and OpenStreetMap, which need no key. VIIRS true-colour overlay moved from Suomi-NPP (no
  tiles after early Dec 2026) to NOAA-20.
- **City 3D loads in well under a second**: buildings come from OpenFreeMap vector tiles first; the Overpass servers (slow or down
  — measured 22 Dec 2026: one answered in 28 s, the others failed) are asked in parallel in the background for roof shapes and names.
- **Live video fixed**: the camera card no longer rebuilds the player every second; YouTube links become proper embeds; an ended
  stream falls back to the channel's current live stream; 355 dead YouTube webcams, 73 dead HLS streams and 13 dead web players removed
  from the bundled list; news channels re-checked; paste any live link (safety rules in the Live panel); PC launcher plays streams
  whose servers block browsers (CORS) through a token-protected media proxy.
- Darker interface; road-traffic simulation in City 3D now off unless you turn it on (it is not live data).

## Tests
362 automated checks:
- `node tests/node_test.mjs`: 57 unit checks, including the vector-tile decoder, parametric roofs, live-link parsing and safety, Galilean
  moons against Meeus Example 44.a, Remote ID frames, Moon phases against published times, OpenSky parsing, weather sampling, navigator
  command parsing, storm-name matching and the GDACS cyclone query.
- `python3 tests/browser_test.py` … `browser_test11.py`: 305 end-to-end checks in headless Chromium through the real PC launcher, with every
  feed mocked in its service's real format. They cover every layer, the views, Storm Ops, weather, events, fisheye/360°, City 3D, phone
  layouts, the Navigator, the live data check, God mode in one, two and three views, map coverage measured pixel by pixel, the view
  settings, and online updates including wrong signatures, altered files, downgrades, damaged downloads and versions that crash.

## Data sources
ADS-B: [adsb.lol](https://api.adsb.lol), [adsb.fi](https://opendata.adsb.fi), [OpenSky Network](https://opensky-network.org) ·
Satellites: [CelesTrak](https://celestrak.org) · Weather: [Open-Meteo](https://open-meteo.com) ·
Quakes: [USGS](https://earthquake.usgs.gov) · Cyclones and disasters: [GDACS](https://www.gdacs.org), [NASA EONET](https://eonet.gsfc.nasa.gov) ·
Events: [GDELT](https://api.gdeltproject.org) · Space weather: [NOAA SWPC](https://services.swpc.noaa.gov) ·
Fireballs: [NASA JPL](https://ssd-api.jpl.nasa.gov) · Launches: [The Space Devs](https://ll.thespacedevs.com) ·
Transients: [IAU CBAT](https://www.cbat.eps.harvard.edu) · Maps and buildings: [OpenStreetMap](https://www.openstreetmap.org)
(Nominatim, Overpass), [OpenFreeMap](https://openfreemap.org) vector tiles, [Esri ArcGIS Online](https://www.arcgis.com) basemaps and OpenStreetMap
raster tiles, [Esri World Imagery](https://www.arcgis.com/home/item.html?id=10df2279f9684e4a9f6a7f08febac2a9) ·
Webcams: [worldcams.tv](https://worldcams.tv) list (GodsEye), YouTube · Stars and world map: d3-celestial and world-atlas data, loaded from jsDelivr. Each service's own terms apply; the app keeps within the free limits (for example OpenSky's daily
credits and an Open-Meteo grid budget).

## Credits and licenses
- **GodsEye**, Copyright 2026 Vrushank, Apache License 2.0. Its layers and services are adapted in `src/ge/` and
  `src/gelayers.js`, with changes for Zenith Ops (see `src/ge/NOTICE.md`). Full text: `licenses/GodsEye-Apache-2.0.txt`.
- d3-array, d3-geo, topojson-client (ISC), satellite.js (MIT), hls.js (Apache-2.0): texts in `licenses/`. Typeface: Saira Semi Condensed (SIL Open Font License 1.1), text in `www/licenses/`.
- Zenith Ops' own code: no open-source license has been chosen yet, so all rights are reserved by the author.

Built by **Rj** ([@rishiraj-byte](https://github.com/rishiraj-byte)).
