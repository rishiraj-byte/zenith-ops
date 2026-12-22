# Zenith Ops

**A live situational-awareness console for the sky and the planet, as an Android app and an Ubuntu desktop app.**
Zenith Ops merges three projects into one app with linked views: **Zenith AR** (AR sky, flights, satellites and drones),
**Akvan** (a cyclone tracker) and **GodsEye** (open-source intelligence map layers). Select something in one view and it
is selected in every view. **Zadien**, a built-in assistant, answers questions from the live data and drives the app
("go to Tokyo", "show wind", "open events").

![God mode: globe, flat map and AR sky together](docs/screenshots/god-mode.jpg)

| Weather: pressure + isobars, 72 h slider | AR sky: fisheye whole-sky dome |
|---|---|
| ![Pressure field with isobars](docs/screenshots/weather-pressure.jpg) | ![Fisheye AR sky](docs/screenshots/ar-fisheye.jpg) |
| **Storm Ops: cyclones, live conditions, landfall** | **Zadien assistant driving the map** |
| ![Storm Ops](docs/screenshots/storm-ops.jpg) | ![Zadien assistant](docs/screenshots/zadien-assistant.jpg) |

<p align="center">
  <img src="docs/screenshots/phone-ar.jpg" width="45%" alt="Phone: AR sky with the Moon">
  <img src="docs/screenshots/phone-zadien.jpg" width="25%" alt="Phone: Zadien bottom sheet">
</p>
<sub>Screenshots are from the automated test runs, which use sample feed data.</sub>

---

## What it does

```
ZENITH OPS
├── VIEWS ──── AR sky (camera · fisheye · 360°) · Flat map · Globe · City 3D · Split · God mode — all linked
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
├── ZADIEN ─── chat + navigator · brains: Zadien server → local AI (Ollama, e.g. Qwen) → built-in navigator
├── DATA CHECK ─ one tap tests every feed on the device: answers? items? data age? second-source cross-checks
└── PLATFORMS ─ Android (WebView + Java bridge: camera, GPS, BLE, CORS-free fetch) · Ubuntu (.deb, Python launcher)
```

### Zadien, the assistant
Tap **Zadien** at the top right.
- **Plain commands run at once, no AI needed:** "go to Tokyo", "show wind", "turn off the rain", "open events",
  "show the globe", "fisheye", "show planes", "where is ISS".
- **Questions go to the brain you choose** under *Connections*. The app sends a compact picture of what is live right now:
  time, location, view, selection, local weather, what is in the sky, nearest aircraft, storms, quakes, top events and
  sky events.
- **The AI can act.** A reply may end with `ACTION {"do":"goto","place":"Paris"}` and the app runs it. Allowed actions:
  `goto`, `view`, `weather`, `panel`, `find`, `armode`, `layer`.
- **Brains:** *Auto* tries Zadien (your own assistant server; OpenAI-style, Ollama-style or simple JSON API, detected
  automatically), then a **local Ollama model** on the same device, then the built-in navigator.
- **Local only:** the app talks only to the device itself, the home network or Tailscale. The PC launcher's `/ai` relay and
  the Android bridge both check every address the host name resolves to.

Local AI on Android uses Ollama in Termux:
```bash
pkg install ollama
ollama serve &
ollama pull qwen2.5:1.5b     # or any model you already have
```
Then in Zenith Ops, open Zadien → Connections → Local AI → **Test + list models**.

### Live data check
Setup → **Check live data** (or tell Zadien "check live data") tests every feed on the device itself, over its own network.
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
    Store <--> Zadien["Zadien assistant<br/>(chat + navigator)"]
  end
  Feeds -->|"Android: ZNative.fetch<br/>(allow-listed hosts)"| Net[(Public data APIs)]
  Feeds -->|"PC: /proxy (allow-listed)"| Net
  Zadien -->|"Android: ZNative.ai · PC: /ai relay<br/>(local / Tailscale only)"| AI[("Zadien server<br/>or Ollama")]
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
| `src/` | The app: views (`arview`, `mapview`, `cityview`), feeds, weather, events, stellar, assistant, panels |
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
331 automated checks:
- `node tests/node_test.mjs`: 60 unit checks, including the vector-tile decoder, parametric roofs, live-link parsing and safety, plus Galilean moons against Meeus Example 44.a, Remote ID frames, Moon
  phases against published times, OpenSky parsing, weather sampling, the local-AI address guard, navigator command parsing, storm-name matching and the GDACS cyclone query.
- `python3 -I tests/browser_test.py` … `browser_test10.py`: 271 end-to-end checks in headless Chromium through the real PC
  launcher, with every feed mocked in its service's real format. They cover every layer, the views, Storm Ops, weather,
  events, fisheye/360°, City 3D, phone layouts, the Zadien assistant against mock Zadien and Ollama servers, recently ended cyclones, the live data check, god mode with every layer on, and (5.3) maps on the globe / flat map / City 3D ground, place cards and nearby places, City 3D loading order, the camera player and
  the PC media proxy.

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
- d3-array, d3-geo, topojson-client (ISC), satellite.js (MIT), hls.js (Apache-2.0): texts in `licenses/`.
- Zenith Ops' own code: no open-source license has been chosen yet, so all rights are reserved by the author.

Built by **Rj** ([@rishiraj-byte](https://github.com/rishiraj-byte)).
