// CITY 3D — GodsEye's tilted city view rebuilt without WebGL/Cesium: OpenStreetMap buildings extruded on a 2-D canvas,
// lit by the real Sun, with live aircraft, Remote-ID drones, CCTV cameras and you placed at their true positions/heights.
// Road traffic is a SIMULATION (no live traffic feed).
// 5.3: buildings come FIRST from OpenFreeMap vector tiles (OpenStreetMap data, one CDN request per 2 km tile — about
// 0.25 s instead of 30 s+ from the Overpass servers), drawn at once. Overpass is then asked IN THE BACKGROUND (all servers
// in parallel) for the full OSM tags — roof shapes, levels, colours, names, building parts — and the city is upgraded when
// they arrive. Every building is a parametric mesh (buildings3d.js) driven by its tags and the view's parameters.
import { S, on, select, selected, saveSettings } from './store.js';
import { D2R, clamp, haversineKm, esc } from './util.js';
import { cachePut, cacheGet } from './net.js';
import { drawAircraftIcon } from './planes.js';
import { PARAM_DEFAULTS, buildingSpec, buildMesh, wallRoofColours, centroid } from './buildings3d.js';
import { ofmTile, lonLatToTile, tileToLonLat, ringArea } from './mvt.js';
import { raceOverpass } from './overpass.js';
import { gmapsSearchUrl, osmUrl } from './links.js';
import { baseOn, drawTileMesh } from './basemap.js';
import { myCamFeeds } from './live.js';

const ROADS = '^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$';
const ROAD_W = { motorway: 4, trunk: 3.5, primary: 3, secondary: 2.5, tertiary: 2, motorway_link: 2, trunk_link: 2, primary_link: 2, secondary_link: 1.6, tertiary_link: 1.4, minor: 1.1, service: 0.8 };
const TILE_ROADS = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service']);
const MAX_BUILDINGS = 6000;
const NO_CITY = ['body', 'star', 'dso', 'shower', 'sat', 'transient', 'jmoon'];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const nrm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
function pip(x, y, poly) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const a = poly[i], b = poly[j]; if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1] || 1e-9) + a[0]) c = !c; } return c; }

export function buildingHeight(tags) { // kept for the AR/flat views and tests: top of the building in metres
  const sp = buildingSpec(tags || {}, [[0, 0], [10, 0], [10, 10], [0, 10]]);
  return { h: sp.total, est: sp.est.includes('height') };
}

export function overpassQuery(lat, lon, r) {
  const a = `(around:${r},${lat.toFixed(6)},${lon.toFixed(6)})`;
  return `[out:json][timeout:40];(way["building"]${a};way["building:part"]${a};way["highway"~"${ROADS}"]${a};);out geom qt;`;
}

// z14 vector tiles that cover a circle of r metres
export function tilesFor(lat, lon, r, z = 14) {
  const dLat = r / 110540, dLon = r / (111320 * Math.cos(lat * D2R));
  const [x0, y0] = lonLatToTile(lon - dLon, lat + dLat, z), [x1, y1] = lonLatToTile(lon + dLon, lat - dLat, z), out = [];
  for (let x = Math.floor(x0); x <= Math.floor(x1); x++) for (let y = Math.floor(y0); y <= Math.floor(y1); y++) out.push([x, y]);
  return out;
}

export class CityView {
  constructor(host) {
    this.host = host; host.classList.add('city-host');
    this.canvas = document.createElement('canvas'); this.canvas.className = 'view-canvas'; host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.ui = document.createElement('div'); this.ui.className = 'city-ui'; host.appendChild(this.ui);
    this.yaw = 20; this.pitch = 42; this.dist = 1100; this.target = [0, 0, 0];
    this.radius = [300, 500, 800, 1200].includes(S.cityRadius) ? S.cityRadius : 500; this.traffic = S.cityTrafficSim === true;
    this.P = { ...PARAM_DEFAULTS, ...(S.city3d || {}) };
    this.data = null; this.hits = []; this.faceHits = []; this.pick = null; this.dirty = true; this.last = 0; this.particles = [];
    this.drawMs = 10; this.fullMs = 10; this.lightMs = 5; this.lightRun = false; this.lastInput = 0;
    this.center = this.pickCenter();
    this.resize(); this.bind();
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host);
    this.offs = [on('sel', () => (this.dirty = true)), on('data', (k) => { this.dirty = true; if (k === 'ge:cctv' || k === 'ge:traffic') this.renderUi(); }), on('focus', () => this.onFocus()),
      on('fit', () => { // area search: recentre when the searched area is city-sized
        const b = S.fit; if (!b || haversineKm(b.s, b.w, b.n, b.e) > 80) return;
        this.moveTo({ lat: (b.s + b.n) / 2, lon: (b.w + b.e) / 2, label: S.area?.name || 'searched area' });
      }),
      on('observer', () => { // follow you (GPS fix / manual move) while the view is centred on "your location"
        if (this.center.label === 'your location' && haversineKm(S.observer.lat, S.observer.lon, this.center.lat, this.center.lon) * 1000 > this.radius * 0.25) this.moveTo({ lat: S.observer.lat, lon: S.observer.lon, label: 'your location' });
        this.dirty = true;
      })];
    this.renderUi(); this.load();
  }
  destroy() { this.dead = true; S.aircraftFocus = null; this.offs.forEach((f) => f()); this.ro.disconnect(); this.canvas.remove(); this.ui.remove(); this.host.classList.remove('city-host'); }
  resize() {
    const r = this.host.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, S.lowPower ? 1 : 2);
    this.w = Math.max(50, r.width); this.h = Math.max(50, r.height); this.dpr = dpr;
    this.canvas.width = Math.round(this.w * dpr); this.canvas.height = Math.round(this.h * dpr);
    this.canvas.style.width = this.w + 'px'; this.canvas.style.height = this.h + 'px'; this.dirty = true;
  }
  pickCenter() {
    const e = selected();
    if (e && Number.isFinite(e.lat) && Number.isFinite(e.lon) && !NO_CITY.includes(e.kind)) return { lat: e.lat, lon: e.lon, label: e.name || e.title };
    return { lat: S.observer.lat, lon: S.observer.lon, label: 'your location' };
  }
  onFocus() {
    const e = selected(); if (!e || !Number.isFinite(e.lat) || NO_CITY.includes(e.kind)) return;
    if (haversineKm(e.lat, e.lon, this.center.lat, this.center.lon) * 1000 > this.radius * 0.6) this.moveTo({ lat: e.lat, lon: e.lon, label: e.name || e.title });
  }
  centerOn(lat, lon) { this.moveTo({ lat, lon, label: 'map point' }); }
  moveTo(c) { this.center = c; this.target = [0, 0, 0]; this.pick = null; this.load(true); }
  enu(lat, lon, hM = 0) { const c = this.center; return [(lon - c.lon) * Math.cos(c.lat * D2R) * 111320, (lat - c.lat) * 110540, hM]; }
  unenu(x, y) { const c = this.center; return { lat: c.lat + y / 110540, lon: c.lon + x / (Math.cos(c.lat * D2R) * 111320) }; }

  // nearest public cameras (CCTV + traffic layers) to the view centre
  nearbyCams(maxKm = 30, n = 8) {
    const all = [...(S.data.layers.cctv?.items || []), ...(S.data.layers.traffic?.items || []).filter((x) => x.cam)], seen = new Set(), out = [];
    for (const x of all) {
      if (!x.cam || !Number.isFinite(x.lat)) continue;
      const k = x.raw?.url || x.raw?.videoUrl || `${x.lat.toFixed(4)},${x.lon.toFixed(4)}`; if (seen.has(k)) continue; seen.add(k);
      const d = haversineKm(this.center.lat, this.center.lon, x.lat, x.lon); if (d <= maxKm) out.push([x, d]);
    }
    return out.sort((a, b) => a[1] - b[1]).slice(0, n);
  }

  buildingHtml(b) {
    const s = b.spec, t = b.tags || {}, ll = this.unenu(b.c[0], b.c[1]), f1 = (x) => (Math.round(x * 10) / 10).toLocaleString();
    const type = t.building && t.building !== 'yes' ? t.building : t['building:part'] && t['building:part'] !== 'yes' ? t['building:part'] : t.amenity || t.shop || 'building';
    const est = s.est.length ? `<div class="warn2">ESTIMATED (not in OpenStreetMap): ${esc(s.est.join(', '))}</div>` : '';
    const rows = [
      ['Height', `${f1(s.total * this.P.scale)} m to the top${this.P.scale !== 1 ? ` (×${this.P.scale} view scale; real ${f1(s.total)} m)` : ''}`],
      ['Walls', `${f1(s.minH)}–${f1(s.wallTop)} m${s.minH > 0 ? ' (raised part: starts above the ground)' : ''}`],
      ['Floors', `${s.floors}${t['building:levels'] ? '' : ' (from height ÷ ' + this.P.levelH + ' m)'}`],
      ['Roof', `${esc(s.shape)}${s.roofH > 0.1 ? `, ${f1(s.roofH)} m high` : ''}${s.approx ? ' · ' + esc(s.approx) : ''}${b.src === 'tile' ? ' (roof shapes arrive with the OSM detail)' : ''}`],
      s.colour || s.material ? ['Facade', esc([s.colour, s.material].filter(Boolean).join(' · '))] : null,
      s.roofColour || s.roofMaterial ? ['Roof finish', esc([s.roofColour, s.roofMaterial].filter(Boolean).join(' · '))] : null,
      t['addr:street'] ? ['Address', esc([t['addr:housenumber'], t['addr:street'], t['addr:city']].filter(Boolean).join(' '))] : null,
    ].filter(Boolean);
    return `<div class="city-bld"><div class="bh"><b>${esc(b.name || type)}</b><button data-c="bclose" title="Close">✕</button></div>
      ${rows.map(([k, v]) => `<div><span class="dim2">${k}</span> ${v}</div>`).join('')}${est}
      <div class="links">${b.id && b.src === 'osm' ? `<a target="_blank" rel="noopener" href="https://www.openstreetmap.org/way/${b.id}">OSM way ${b.id}</a> · ` : `<a target="_blank" rel="noopener" href="${osmUrl(ll.lat, ll.lon, 19)}">OpenStreetMap</a> · `}<a target="_blank" rel="noopener" href="${gmapsSearchUrl(ll.lat, ll.lon)}">Google Maps</a> · <span class="dim2">${ll.lat.toFixed(5)}, ${ll.lon.toFixed(5)}</span></div></div>`;
  }

  renderUi() {
    const st = this.status || '', camsOn = S.geLayers?.cctv, P = this.P;
    const cams = camsOn ? this.nearbyCams() : [];
    const thumb = (x) => { const f = x.raw || {}, img = f.url || f.fallbackUrl; return img && !/youtube|m3u8/i.test(img) ? `<img src="${esc(img)}" alt="" loading="lazy" onerror="this.remove()">` : '<span class="ph">▶</span>'; };
    this.ui.innerHTML = `<div class="row"><b>CITY 3D</b><span class="dim2">${esc(this.center.label)}</span>
      <select data-c="radius" title="Area loaded around the centre">${[300, 500, 800, 1200].map((r) => `<option value="${r}" ${r === this.radius ? 'selected' : ''}>${r} m</option>`).join('')}</select>
      <button data-c="here">My location</button><button data-c="sel">Selected</button>
      <label><input type="checkbox" data-c="traffic" ${this.traffic ? 'checked' : ''}> traffic sim</label>
      <button data-c="params" class="${this.showParams ? 'on' : ''}" title="Building parameters">Buildings ▾</button>
      ${this.failed ? '<button data-c="retry" class="warn">Retry</button>' : ''}</div>
      ${this.showParams ? `<div class="row cparams">
        <select data-c="style" title="Parametric: roofs and floors from the OSM tags · Blocks: plain boxes (fastest)"><option value="param" ${P.style === 'param' ? 'selected' : ''}>Parametric</option><option value="blocks" ${P.style === 'blocks' ? 'selected' : ''}>Blocks</option></select>
        <label title="Height of one floor, used where OSM gives floors but no height">floor <input type="range" data-c="levelH" min="2.6" max="4.5" step="0.1" value="${P.levelH}"><output>${P.levelH.toFixed(1)} m</output></label>
        <label title="Exaggerate heights (display only)">height <input type="range" data-c="scale" min="1" max="3" step="0.25" value="${P.scale}"><output>×${P.scale}</output></label>
        <label><input type="checkbox" data-c="roofs" ${P.roofs ? 'checked' : ''}> roofs</label>
        <label><input type="checkbox" data-c="floors" ${P.floors ? 'checked' : ''}> floor lines</label>
        <select data-c="colour" title="Building colours"><option value="osm" ${P.colour === 'osm' ? 'selected' : ''}>Real colours (OSM)</option><option value="type" ${P.colour === 'type' ? 'selected' : ''}>By type</option><option value="height" ${P.colour === 'height' ? 'selected' : ''}>By height</option></select>
      </div>` : ''}
      <div class="dim">${esc(st)}</div>
      ${this.pick ? this.buildingHtml(this.pick) : ''}
      <div class="city-cams">${!camsOn ? '<button data-c="camson">Show public cameras nearby</button>' : cams.length ? cams.map(([x, d]) => `<button class="ccam" data-k="ge" data-id="${esc(x.id)}" title="${esc(x.name)}">${thumb(x)}<i>${d < 10 ? d.toFixed(1) : Math.round(d)} km</i></button>`).join('') : `<span class="dim">${S.data.layers.cctv?.items ? 'No public cameras within 30 km' : 'Loading camera networks…'}</span>`}</div>`;
  }
  setParam(k, v) {
    this.P = { ...this.P, [k]: v }; S.city3d = { ...this.P }; saveSettings();
    this.rebuild(); this.dirty = true;
  }
  bindUi() {
    this.ui.addEventListener('input', (ev) => {
      const c = ev.target.dataset.c;
      if (c === 'levelH' || c === 'scale') { const v = Number(ev.target.value); ev.target.nextElementSibling.textContent = c === 'scale' ? '×' + v : v.toFixed(1) + ' m'; clearTimeout(this._pt); this._pt = setTimeout(() => this.setParam(c, v), 120); }
    });
    this.ui.addEventListener('change', (ev) => {
      const c = ev.target.dataset.c;
      if (c === 'radius') { this.radius = Number(ev.target.value); S.cityRadius = this.radius; saveSettings(); this.load(true); }
      if (c === 'traffic') {
        this.traffic = ev.target.checked; S.cityTrafficSim = this.traffic; saveSettings(); this.dirty = true;
        const tag = ' · road traffic = SIMULATION, NOT LIVE DATA'; this.status = (this.status || '').replace(tag, '') + (this.traffic ? tag : ''); this.renderUi();
      }
      if (c === 'style' || c === 'colour') this.setParam(c, ev.target.value);
      if (c === 'roofs' || c === 'floors') this.setParam(c, ev.target.checked);
    });
    this.ui.addEventListener('click', (ev) => {
      const cam = ev.target.closest('[data-k][data-id]'); if (cam) { select(cam.dataset.k, cam.dataset.id); return; }
      const c = ev.target.closest('[data-c]')?.dataset.c;
      if (c === 'here') this.moveTo({ lat: S.observer.lat, lon: S.observer.lon, label: 'your location' });
      if (c === 'sel') { const p = this.pickCenter(); if (p.label === 'your location' && selected()) { this.status = 'Select a place, aircraft, drone or camera first (not a sky object).'; this.renderUi(); return; } this.moveTo(p); }
      if (c === 'retry') this.load(true);
      if (c === 'camson') window.dispatchEvent(new Event('zops:cams-on'));
      if (c === 'params') { this.showParams = !this.showParams; this.renderUi(); }
      if (c === 'bclose') { this.pick = null; this.renderUi(); this.dirty = true; }
    });
  }

  // ── loading: vector tiles first (fast), Overpass detail second (slow, optional) ──────────────────────────────────
  async load(keepOld = false) {
    const { lat, lon } = this.center, r = this.radius, id = (this.loadId = (this.loadId || 0) + 1);
    S.aircraftFocus = haversineKm(lat, lon, S.observer.lat, S.observer.lon) > 150 ? { lat, lon } : null;
    if (!keepOld || !this.data) { this.data = null; this.particles = []; }
    this.failed = false; this.detail = null; this.dirty = true;
    const t0 = performance.now(), okey = `osm3d3:${lat.toFixed(3)},${lon.toFixed(3)},${r}`;
    // 1) OSM detail already cached for this spot → use it straight away
    try {
      const c = await cacheGet(okey);
      if (c && Date.now() - c.t < 14 * 86400e3) { const js = JSON.parse(c.text); if (id !== this.loadId) return; this.ingestOsm(js); this.detail = 'cache'; this.setStatus(t0, 'OpenStreetMap detail (saved on this device)'); return; }
    } catch (_) { /* no cache */ }
    // 2) vector tiles
    this.status = `Loading buildings within ${r} m (OpenFreeMap vector tiles)…`; this.renderUi();
    let tilesOk = false;
    try {
      const T = await Promise.all(tilesFor(lat, lon, r * 1.05).map(([x, y]) => ofmTile(14, x, y, ['building', 'transportation']).then((t) => ({ x, y, t }))));
      if (id !== this.loadId) return;
      this.ingestTiles(T, r); tilesOk = true;
      this.setStatus(t0, 'OpenFreeMap vector tiles');
    } catch (e) {
      if (id !== this.loadId) return;
      this.status = `Vector tiles failed (${e.message}); asking the OpenStreetMap Overpass servers…`; this.renderUi();
    }
    // 3) Overpass detail in the background (roof shapes, levels, names, parts)
    if (r > 800 && tilesOk) { this.detail = 'skipped'; this.setStatus(t0, 'OpenFreeMap vector tiles'); return; } // 1.2 km of full OSM detail is too heavy for the public servers
    this.detail = 'loading'; this.setStatus(t0, tilesOk ? 'OpenFreeMap vector tiles' : '');
    try {
      const got = await raceOverpass(overpassQuery(lat, lon, r), { timeout: tilesOk ? 60000 : 40000 });
      if (id !== this.loadId || this.dead) return;
      cachePut(okey, got.txt);
      const pickId = this.pick?.id; this.ingestOsm(got.js); this.detail = got.src;
      if (pickId) this.pick = this.data.buildings.find((b) => b.id === pickId) || null;
      this.setStatus(t0, 'OpenStreetMap detail via ' + got.src);
    } catch (e) {
      if (id !== this.loadId || this.dead) return;
      this.detail = 'failed';
      if (!tilesOk) { this.failed = true; if (!this.data) this.data = { buildings: [], roads: [] }; this.status = 'City data unavailable — vector tiles and every Overpass server failed: ' + e.message + '. Press Retry.'; this.renderUi(); }
      else this.setStatus(t0, 'OpenFreeMap vector tiles', 'roof shapes/names not loaded: Overpass servers busy');
    }
  }
  setStatus(t0, src, note) {
    const D = this.data; if (!D) return;
    const est = D.buildings.filter((b) => b.spec.est.includes('height')).length;
    const det = this.detail === 'loading' ? ' · loading roof shapes, floors and names from OpenStreetMap Overpass in the background…' : this.detail === 'skipped' ? ' · roof shapes/names: choose 800 m or less' : '';
    this.status = `${D.buildings.length.toLocaleString()} buildings${D.capped ? ` (nearest ${MAX_BUILDINGS.toLocaleString()} of ${D.capped.toLocaleString()})` : ''} · ${D.roads.length.toLocaleString()} roads · © OpenStreetMap contributors${src ? ` (${src}, ${Math.round(performance.now() - t0).toLocaleString()} ms)` : ''}` +
      (est ? ` · HEIGHT ESTIMATED for ${est.toLocaleString()} buildings with no height or floors in OSM` : '') + (this.traffic ? ' · road traffic = SIMULATION, NOT LIVE DATA' : '') + det + (note ? ' · ' + note : '');
    this.renderUi(); this.dirty = true;
  }

  // vector tiles: each exterior ring of the building layer is one building (OpenFreeMap merges buildings of equal height
  // into one multipolygon). render_height 5 with no min height is the OpenMapTiles value for "no height in OSM"
  // (6 135 of 6 181 buildings in central Kolkata carried exactly 5) → treated as untagged.
  ingestTiles(T, r) {
    const buildings = [], roads = [], keep = r * 1.08;
    for (const { x, y, t } of T) {
      const B = t.building, R = t.transportation;
      if (B) for (const f of B.features) {
        if (f.type !== 3 || f.props.hide_3d) continue;
        const rh = Number(f.props.render_height), rmin = Number(f.props.render_min_height) || 0;
        const tags = { building: 'yes' }; if (rh > 0 && !(rh === 5 && !rmin)) tags.height = String(rh); if (rmin > 0) tags.min_height = String(rmin); if (f.props.colour) tags['building:colour'] = f.props.colour;
        for (const ring of f.geom) {
          if (ring.length < 4 || ringArea(ring) <= 0) continue; // holes (courtyards) are skipped
          const pts = ring.map(([px, py]) => { const [lo, la] = tileToLonLat(14, x, y, B.extent, px, py); return this.enu(la, lo); });
          const b = this.makeBuilding(pts, tags, null, 'tile'); if (b && Math.hypot(b.c[0], b.c[1]) <= keep) buildings.push(b);
        }
      }
      if (R) for (const f of R.features) {
        if (f.type !== 2 || !TILE_ROADS.has(f.props.class)) continue;
        for (const line of f.geom) {
          const pts = line.map(([px, py]) => { const [lo, la] = tileToLonLat(14, x, y, R.extent, px, py); return this.enu(la, lo); });
          if (pts.some((p) => Math.hypot(p[0], p[1]) <= keep * 1.3)) roads.push(this.makeRoad(pts, f.props.class === 'minor' ? 'residential' : f.props.class, '', f.props.oneway === 1));
        }
      }
    }
    this.finish(buildings, roads);
  }

  ingestOsm(js) {
    const buildings = [], roads = [];
    for (const el of js.elements || []) {
      if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
      const t = el.tags || {}, pts = el.geometry.map((g) => this.enu(g.lat, g.lon));
      if ((t.building || t['building:part']) && pts.length >= 4) { const b = this.makeBuilding(pts, t, el.id, 'osm'); if (b) buildings.push(b); }
      else if (t.highway) roads.push(this.makeRoad(pts, t.highway, t.name || '', t.oneway === 'yes' || /motorway/.test(t.highway)));
    }
    // a building outline with building:part ways inside is drawn by its parts (OSM Simple 3D Buildings rule)
    const parts = buildings.filter((b) => b.part);
    if (parts.length) for (const b of buildings) {
      if (b.part) continue;
      const [x0, y0, x1, y1] = b.bb;
      if (parts.some((p) => p.c[0] >= x0 && p.c[0] <= x1 && p.c[1] >= y0 && p.c[1] <= y1 && pip(p.c[0], p.c[1], b.pts))) b.hidden = true;
    }
    this.finish(buildings.filter((b) => !b.hidden), roads);
  }

  makeBuilding(pts, tags, id, src) {
    if (pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    if (pts.length < 3) return null;
    let area = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; area += p[0] * q[1] - q[0] * p[1]; }
    if (Math.abs(area) < 4) return null; // < 2 m²
    if (area < 0) pts.reverse(); // counter-clockwise → outward wall normals
    const c = centroid(pts); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
    return { id, src, pts, c, bb: [x0, y0, x1, y1], tags, part: !!tags['building:part'], name: tags.name || '' };
  }
  makeRoad(pts, cls, name, oneway) {
    let len = 0; const cum = [0]; for (let i = 1; i < pts.length; i++) { len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); cum.push(len); }
    return { pts, cum, len, cls, name, oneway };
  }
  finish(buildings, roads) {
    let capped = 0;
    if (buildings.length > MAX_BUILDINGS) { capped = buildings.length; buildings = buildings.sort((a, b) => Math.hypot(a.c[0], a.c[1]) - Math.hypot(b.c[0], b.c[1])).slice(0, MAX_BUILDINGS); }
    this.data = { buildings, roads, capped };
    this.rebuild();
    // simulated traffic: particles proportional to road length and class
    const parts = [];
    for (const r of roads) {
      const dens = /motorway|trunk/.test(r.cls) ? 1 / 45 : /primary|secondary/.test(r.cls) ? 1 / 70 : 1 / 160;
      const n = Math.min(40, Math.floor(r.len * dens));
      for (let i = 0; i < n; i++) parts.push({ r, s: Math.random() * r.len, v: (/motorway|trunk/.test(r.cls) ? 22 : /primary|secondary/.test(r.cls) ? 12 : 7) * (0.7 + Math.random() * 0.6), dir: r.oneway || Math.random() < 0.5 ? 1 : -1 });
    }
    this.particles = parts.slice(0, S.lowPower ? 900 : 2500);
  }
  // (re)generate every building mesh from its tags + the current parameters
  rebuild() {
    const D = this.data; if (!D) return;
    let maxH = 10;
    for (const b of D.buildings) {
      b.spec = buildingSpec(b.tags, b.pts, this.P); b.mesh = buildMesh(b.pts, b.spec, this.P); b.h = b.mesh.peak; maxH = Math.max(maxH, b.h);
    }
    D.maxH = maxH;
  }

  // panned past the loaded area → load the next area there, keeping the current buildings until it arrives
  maybeRecenter() {
    const dx = this.target[0], dy = this.target[1];
    if (Math.hypot(dx, dy) < this.radius * 0.6 || !this.data) return;
    const c = this.unenu(dx, dy);
    const shift = (p) => { p[0] -= dx; p[1] -= dy; };
    for (const b of this.data.buildings) { b.pts.forEach(shift); b.c[0] -= dx; b.c[1] -= dy; b.bb = [b.bb[0] - dx, b.bb[1] - dy, b.bb[2] - dx, b.bb[3] - dy]; }
    for (const r of this.data.roads) r.pts.forEach(shift);
    this.rebuild();
    this.center = { lat: c.lat, lon: c.lon, label: 'panned area' }; this.target = [0, 0, 0];
    this.load(true);
  }

  bind() {
    const c = this.canvas; c.style.touchAction = 'none'; const ptr = new Map(); let down = null, pinch = null;
    c.addEventListener('pointerdown', (ev) => { this.lastInput = performance.now(); c.setPointerCapture(ev.pointerId); ptr.set(ev.pointerId, { x: ev.offsetX, y: ev.offsetY }); if (ptr.size === 1) down = { x: ev.offsetX, y: ev.offsetY, t: performance.now(), moved: false, pan: ev.button === 2 || ev.shiftKey || ev.pointerType === 'touch' && this.panMode }; else if (ptr.size === 2) { const [a, b] = [...ptr.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), dist: this.dist, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 }; down = null; } });
    c.addEventListener('pointermove', (ev) => {
      const p = ptr.get(ev.pointerId); if (!p) return; this.lastInput = performance.now();
      const dx = ev.offsetX - p.x, dy = ev.offsetY - p.y; p.x = ev.offsetX; p.y = ev.offsetY;
      if (pinch && ptr.size === 2) { // pinch = zoom, two-finger drag = pan
        const [a, b] = [...ptr.values()], mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        this.dist = clamp(pinch.dist * pinch.d / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), 150, 9000);
        this.pan(mx - pinch.mx, my - pinch.my); pinch.mx = mx; pinch.my = my; this.dirty = true; return;
      }
      if (!down) return; if (Math.abs(ev.offsetX - down.x) + Math.abs(ev.offsetY - down.y) > 5) down.moved = true;
      if (!down.moved) return;
      if (down.pan) this.pan(dx, dy);
      else { this.yaw = (this.yaw - dx * 0.35 + 360) % 360; this.pitch = clamp(this.pitch + dy * 0.25, 12, 88); }
      this.dirty = true;
    });
    const up = (ev) => { ptr.delete(ev.pointerId); if (ptr.size < 2) pinch = null; if (down && !down.moved && performance.now() - down.t < 600) this.tap(down.x, down.y); down = null; this.maybeRecenter(); };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('contextmenu', (ev) => ev.preventDefault());
    c.addEventListener('wheel', (ev) => { ev.preventDefault(); this.lastInput = performance.now(); this.dist = clamp(this.dist * Math.exp(ev.deltaY * 0.0012), 150, 9000); this.dirty = true; }, { passive: false });
    this.bindUi();
  }
  pan(dx, dy) { // grab-pan along the ground: right = (cos y, −sin y), forward = (sin y, cos y)
    const k = this.dist / 900, y = this.yaw * D2R;
    this.target[0] += (-Math.cos(y) * dx + Math.sin(y) * dy) * k; this.target[1] += (Math.sin(y) * dx + Math.cos(y) * dy) * k;
  }
  // live objects first (aircraft, drones, cameras), then the nearest building face under the finger
  tap(x, y) {
    let best = null, bd = 18; for (const h of this.hits) { const d = Math.hypot(h.x - x, h.y - y) - (h.r || 0); if (d < bd) { bd = d; best = h; } }
    if (best) { select(best.kind, best.id); return; }
    for (let i = this.faceHits.length - 1; i >= 0; i--) { const f = this.faceHits[i]; if (pip(x, y, f.qs)) { this.pick = f.b; this.renderUi(); this.dirty = true; return; } }
    if (this.pick) { this.pick = null; this.renderUi(); this.dirty = true; }
  }

  camera() {
    const y = this.yaw * D2R, p = this.pitch * D2R, T = this.target;
    const eye = [T[0] - Math.sin(y) * Math.cos(p) * this.dist, T[1] - Math.cos(y) * Math.cos(p) * this.dist, T[2] + Math.sin(p) * this.dist];
    const F = nrm(sub(T, eye)), R = nrm(cross(F, [0, 0, 1])), U = cross(R, F);
    const f = this.h / 2 / Math.tan(30 * D2R);
    return { eye, F, R, U, f };
  }

  frame(now) {
    // light frames (roofs only, no traffic) are chosen once per drag on slow devices, so the picture never flickers
    // between the two; traffic animation slows down (and pauses) on slow devices so the app stays responsive
    const busy = now - this.lastInput < 250;
    if (!busy) this.lightRun = false;
    if (this.fast && !busy) this.dirty = true;
    const anim = this.traffic && this.particles.length && this.fullMs < 90;
    const gap = anim ? Math.max(S.lowPower ? 200 : 66, this.fullMs * 3) : 2000;
    const cost = this.lightRun ? this.lightMs : this.fullMs;
    if ((this.dirty && now - this.last > (busy ? Math.max(16, cost * 1.4) : 33)) || (anim && now - this.last > gap) || now - this.last > 2000) {
      if (busy && !this.lightRun && this.fullMs > 28) this.lightRun = true;
      this.fast = busy && this.lightRun;
      const t0 = performance.now(); this.draw(now); const dt = performance.now() - t0;
      if (this.fast) this.lightMs = this.lightMs * 0.7 + dt * 0.3; else this.fullMs = this.fullMs * 0.7 + dt * 0.3;
      this.drawMs = this.fullMs; this.dirty = false; this.last = now;
    }
  }

  draw(now) {
    const ctx = this.ctx, w = this.w, h = this.h, cam = this.camera(), { eye, F, R, U, f } = cam;
    const P = (v) => { const d = sub(v, eye), z = dot(d, F); if (z < 2) return null; return [w / 2 + (f * dot(d, R)) / z, h / 2 - (f * dot(d, U)) / z, z]; };
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const sun = S.data.bodies.find((b) => b.id === 'sun'), day = sun && sun.el > -4;
    const sky = ctx.createLinearGradient(0, 0, 0, h); sky.addColorStop(0, day ? '#0b1d30' : '#010307'); sky.addColorStop(1, day ? '#040b14' : '#000');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
    this.hits = [];
    // ground disc + range rings every 100 m
    const T = this.target, rr = this.radius;
    const ring = (rad, cx = 0, cy = 0) => { const pts = []; for (let a = 0; a <= 360; a += 6) { const q = P([cx + Math.sin(a * D2R) * rad, cy + Math.cos(a * D2R) * rad, 0]); if (q) pts.push(q); } return pts; };
    const g0 = ring(rr * 1.05);
    if (g0.length > 3) { ctx.beginPath(); g0.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath(); ctx.fillStyle = day ? '#060e16' : '#020509'; ctx.fill(); ctx.strokeStyle = 'rgba(0,180,255,0.3)'; ctx.lineWidth = 1; ctx.stroke(); }
    ctx.strokeStyle = 'rgba(0,180,255,0.07)';
    for (let k = 100; k < rr; k += 100) { const q = ring(k); if (q.length > 3) { ctx.beginPath(); q.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke(); } }
    // the base map on the ground (same choice as the globe and flat map), clipped to the loaded disc
    const BM = baseOn();
    if (BM && g0.length > 3) {
      const lat0 = this.center.lat, mpp = Math.max(0.05, this.dist / f) * 0.9;
      const z = clamp(Math.round(Math.log2(156543.03 * Math.cos(lat0 * D2R) / mpp)), 11, BM.max);
      const r = rr * 1.06, dLat = r / 110540, dLon = r / (111320 * Math.cos(lat0 * D2R));
      ctx.save(); ctx.beginPath(); g0.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath(); ctx.clip();
      const proj = (lon, lat) => { const q = P(this.enu(lat, lon, 0)); return q ? [q[0], q[1]] : null; };
      const opts = { z, bounds: { s: this.center.lat - dLat, n: this.center.lat + dLat, w: this.center.lon - dLon, e: this.center.lon + dLon }, n: this.fast ? 3 : 6, dpr: this.dpr, alpha: day ? 0.92 : 0.7, maxTiles: this.fast ? 24 : 48 };
      this.groundTiles = drawTileMesh(ctx, proj, { ...opts, tileFn: BM.tile });
      if (BM.labels) drawTileMesh(ctx, proj, { ...opts, tileFn: BM.labels });
      ctx.restore(); ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    }
    const D = this.data;
    if (!D) { ctx.fillStyle = '#9fd4ff'; ctx.font = '13px Saira Semi Condensed, system-ui, sans-serif'; ctx.fillText(this.status || 'Loading…', 16, h - 20); return; }
    // roads (the base map already shows them)
    ctx.lineCap = 'round';
    if (!BM) for (const r of D.roads) {
      ctx.beginPath(); let started = false;
      for (const p of r.pts) { const q = P(p); if (!q) { started = false; continue; } if (!started) { ctx.moveTo(q[0], q[1]); started = true; } else ctx.lineTo(q[0], q[1]); }
      ctx.strokeStyle = /motorway|trunk|primary/.test(r.cls) ? 'rgba(0,150,230,0.5)' : 'rgba(60,110,150,0.4)'; ctx.lineWidth = Math.max(0.6, (ROAD_W[r.cls] || 1.1) * 900 / this.dist); ctx.stroke();
    }
    // traffic particles (simulation) — advanced in real time
    if (this.traffic && this.particles.length && !this.fast) {
      const dt = Math.min(0.5, (now - (this.lastT || now)) / 1000); this.lastT = now;
      for (const pt of this.particles) {
        const r = pt.r; pt.s += pt.v * dt * pt.dir; if (pt.s > r.len) pt.s -= r.len; if (pt.s < 0) pt.s += r.len;
        let i = 1; while (i < r.cum.length - 1 && r.cum[i] < pt.s) i++;
        const a = r.pts[i - 1], b = r.pts[i], seg = r.cum[i] - r.cum[i - 1] || 1, u = (pt.s - r.cum[i - 1]) / seg;
        const q = P([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, 1]); if (!q) continue;
        ctx.fillStyle = pt.dir > 0 ? 'rgba(255,240,200,0.9)' : 'rgba(255,80,60,0.9)'; ctx.fillRect(q[0] - 1.2, q[1] - 1.2, 2.4, 2.4);
      }
    }
    // buildings: parametric mesh faces, back faces culled, sorted far → near, lit by the real Sun
    const sd = sun ? nrm([Math.sin(sun.az * D2R) * Math.cos(sun.el * D2R), Math.cos(sun.az * D2R) * Math.cos(sun.el * D2R), Math.sin(Math.max(sun.el, 5) * D2R)]) : [0, 0, 1];
    const faces = [], fast = this.fast, maxH = D.maxH || 60, PR = this.P, colMode = PR.colour;
    const facing = (fc) => { const v = fc.v[0], n = fc.n; return (eye[0] - v[0]) * n[0] + (eye[1] - v[1]) * n[1] + (eye[2] - v[2]) * n[2] > 0; };
    const fdist = (v) => { let x = 0, y = 0, z = 0; for (const p of v) { x += p[0]; y += p[1]; z += p[2]; } const n = v.length; return Math.hypot(x / n - eye[0], y / n - eye[1], z / n - eye[2]); };
    for (const b of D.buildings) {
      const M = b.mesh; if (!M) continue;
      const rp = P([b.c[0], b.c[1], M.peak]); // cheap cull: roof centre far off-screen
      if (!rp || rp[0] < -w * 0.6 || rp[0] > w * 1.6 || rp[1] < -h * 0.6 || rp[1] > h * 1.7) continue;
      const hk = clamp(b.h / Math.max(30, maxH), 0, 1);
      if (!b.col || b.col.mode !== colMode || b.col.hk !== hk) b.col = { mode: colMode, hk, ...wallRoofColours(b, colMode, hk) };
      for (const fc of M.roof) if (facing(fc) && (!fast || !fc.under)) faces.push({ d: fdist(fc.v) - 0.02, fc, b, roof: true });
      if (!fast) for (const fc of M.walls) if (facing(fc)) faces.push({ d: fdist(fc.v), fc, b, roof: false });
    }
    faces.sort((a, b) => b.d - a.d);
    this.faceHits = fast ? this.faceHits : [];
    const floorLines = PR.floors && PR.style !== 'blocks' && !fast, lh = (PR.levelH || 3.2) * (PR.scale || 1);
    for (const it of faces) {
      const fc = it.fc, qs = fc.v.map(P); if (qs.some((q) => !q)) continue;
      ctx.beginPath(); qs.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath();
      const n = fc.n, k = day ? 0.36 + 0.64 * Math.max(0, n[0] * sd[0] + n[1] * sd[1] + n[2] * sd[2]) : 0.28 + 0.12 * Math.max(0, n[2]);
      const base = it.roof && !fc.gable ? it.b.col.roof : it.b.col.wall;
      const kk = day ? k : k * 0.55;
      ctx.fillStyle = `rgb(${base[0] * kk | 0},${base[1] * kk | 0},${base[2] * kk | 0})`; ctx.fill();
      const picked = it.b === this.pick;
      ctx.strokeStyle = picked ? '#ffb020' : it.roof ? 'rgba(0,200,255,0.28)' : 'rgba(0,170,255,0.1)'; ctx.lineWidth = picked ? 1.6 : it.roof ? 0.7 : 0.5; ctx.stroke();
      if (!fast) this.faceHits.push({ b: it.b, qs });
      // floor lines on walls (nearby buildings only)
      if (floorLines && fc.wall && it.d < 900) {
        const M = it.b.mesh, top = Math.min(fc.v[2][2], fc.v[3][2]), p0 = fc.v[0], p1 = fc.v[1];
        if ((top - M.minH) / lh < 60) {
          ctx.beginPath();
          for (let z = M.minH + lh; z < top - 0.4; z += lh) { const a = P([p0[0], p0[1], z]), c = P([p1[0], p1[1], z]); if (a && c) { ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]); } }
          ctx.strokeStyle = day ? 'rgba(0,0,0,0.22)' : 'rgba(0,190,255,0.16)'; ctx.lineWidth = 0.6; ctx.stroke();
        }
      }
    }
    const labels = [];
    // live objects: you, drones, aircraft, CCTV cameras
    const mark = (lat, lon, hM, color, kind, id, text, size = 4) => {
      const g = this.enu(lat, lon, 0), top = P([g[0], g[1], hM]), bot = P(g);
      if (!top) return null;
      if (bot && hM > 2) { ctx.beginPath(); ctx.moveTo(bot[0], bot[1]); ctx.lineTo(top[0], top[1]); ctx.strokeStyle = color + '88'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]); }
      if (size) { ctx.beginPath(); ctx.arc(top[0], top[1], size, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill(); }
      if (kind) this.hits.push({ x: top[0], y: top[1], r: (size || 6) + 3, kind, id });
      if (text) labels.push([top[0] + 9, top[1] - 6, text, color]);
      return top;
    };
    mark(S.observer.lat, S.observer.lon, 2, '#00e5ff', null, null, 'YOU', 5);
    const nearKm = Math.max(2, this.radius / 1000 * 6), cc = this.unenu(T[0], T[1]);
    for (const d of S.data.drones || []) if (haversineKm(d.lat, d.lon, cc.lat, cc.lon) < nearKm) mark(d.lat, d.lon, Math.max(1, (d.altKm || 0) * 1000 - (S.observer.alt || 0)), '#34d399', 'drone', d.id, `${d.name} ${Math.round((d.altKm || 0) * 1000)} m`, 5);
    if (S.layers.aircraft) for (const a of S.data.aircraft) {
      if (!Number.isFinite(a.lat) || haversineKm(a.lat, a.lon, cc.lat, cc.lon) > 15) continue;
      const hM = a.altFt ? a.altFt * 0.3048 : 0, top = mark(a.lat, a.lon, hM, a.military ? '#ff4d5e' : '#ffd34d', 'aircraft', a.id, `${a.name} ${a.altFt ? Math.round(a.altFt) + ' ft' : 'gnd'}`, 0);
      if (!top) continue;
      let hd = 0;
      if (Number.isFinite(a.track)) { const g = this.enu(a.lat, a.lon, hM), q = P([g[0] + Math.sin(a.track * D2R) * 300, g[1] + Math.cos(a.track * D2R) * 300, hM]); if (q) hd = (Math.atan2(q[1] - top[1], q[0] - top[0]) * 180) / Math.PI + 90; }
      drawAircraftIcon(ctx, top[0], top[1], hd, a, a.military ? '#ff4d5e' : '#ffd34d', 22, a.snap ? 0.6 : 1);
    }
    for (const c of S.data.layers.cctv?.items || []) if (haversineKm(c.lat, c.lon, cc.lat, cc.lon) * 1000 < this.radius * 1.2) {
      const top = mark(c.lat, c.lon, 8, '#ff5cf0', 'ge', c.id, '', 0);
      if (top) { ctx.fillStyle = '#ff5cf0'; ctx.fillRect(top[0] - 5, top[1] - 3, 8, 6); ctx.beginPath(); ctx.moveTo(top[0] + 3, top[1]); ctx.lineTo(top[0] + 7, top[1] - 3); ctx.lineTo(top[0] + 7, top[1] + 3); ctx.closePath(); ctx.fill(); }
    }
    for (const f of myCamFeeds()) if (Number.isFinite(f.lat) && haversineKm(f.lat, f.lng, cc.lat, cc.lon) * 1000 < this.radius * 1.3) mark(f.lat, f.lng, 8, '#34d399', 'mycam', f.id, f.name.slice(0, 24), 4);
    for (const pl of [...(S.data.nearby?.items || []), ...(S.data.places || [])]) { // tapped point + nearby places
      if (haversineKm(pl.lat, pl.lon, cc.lat, cc.lon) * 1000 > this.radius * 1.3) continue;
      mark(pl.lat, pl.lon, 14, pl.near ? '#ffb020' : '#ff3b30', 'place', pl.id, pl.near ? `${pl.n}. ${pl.name}`.slice(0, 28) : '', 5);
    }
    const e = selected();
    if (e && Number.isFinite(e.lat) && !NO_CITY.includes(e.kind)) {
      const hM = e.kind === 'aircraft' ? (e.altFt || 0) * 0.3048 : e.kind === 'drone' ? (e.altKm || 0) * 1000 : 3;
      const g = this.enu(e.lat, e.lon, hM), q = P(g);
      if (q) { ctx.strokeStyle = '#ff3b30'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(q[0], q[1], 13 + Math.sin(now / 300) * 2, 0, Math.PI * 2); ctx.stroke(); labels.push([q[0] + 16, q[1] + 16, e.name || e.title, '#fff']); this.dirty = true; }
    }
    ctx.font = '11px Saira Semi Condensed, system-ui, sans-serif';
    for (const [x, y, t, c] of labels) { ctx.fillStyle = 'rgba(0,4,9,0.75)'; ctx.fillRect(x - 2, y - 10, ctx.measureText(t).width + 4, 13); ctx.fillStyle = c; ctx.fillText(t, x, y); }
    // north arrow + footer
    const na = P([T[0], T[1] + this.dist * 0.15, 0]), nb = P(T);
    if (na && nb) { ctx.strokeStyle = '#ffb020'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(nb[0], nb[1]); ctx.lineTo(na[0], na[1]); ctx.stroke(); ctx.fillStyle = '#ffb020'; ctx.fillText('N', na[0] + 4, na[1]); }
    ctx.fillStyle = 'rgba(150,210,255,0.55)'; ctx.fillText(`CITY 3D · yaw ${this.yaw.toFixed(0)}° tilt ${this.pitch.toFixed(0)}° · ${Math.round(this.dist)} m · drag rotate · tap a building for its data · shift/right-drag or two fingers pan · wheel/pinch zoom · © OpenStreetMap · OpenFreeMap`, 8, h - 8);
  }
}
