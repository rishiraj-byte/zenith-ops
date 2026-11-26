// CITY 3D — GodsEye's tilted city view rebuilt without WebGL/Cesium: OpenStreetMap buildings (Overpass API)
// extruded on a 2-D canvas, lit by the real Sun, with live aircraft, Remote-ID drones, CCTV cameras and
// you placed at their true positions/heights. Road traffic is a SIMULATION (no live traffic feed).
// v5: POST to several Overpass servers (the main one is overloaded in 2026), seamless reload when you pan
// past the loaded area, level of detail while moving, and the nearest public cameras in a strip.
import { S, on, select, selected } from './store.js';
import { D2R, clamp, haversineKm, esc } from './util.js';
import { getText, cachePut, cacheGet } from './net.js';
import { drawAircraftIcon } from './planes.js';

// OSM wiki "Public Overpass API instances" (checked Nov 2026): Private.coffee (formerly kumi.systems, no rate
// limit), the main FOSSGIS server (overloaded, 10 000 queries/day policy) and VK Maps.
export const OVERPASS = ['https://overpass.private.coffee/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const ROADS = '^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$';
const ROAD_W = { motorway: 4, trunk: 3.5, primary: 3, secondary: 2.5, tertiary: 2, motorway_link: 2, trunk_link: 2, primary_link: 2, secondary_link: 1.6, tertiary_link: 1.4 };
const MAX_BUILDINGS = 6000;
const NO_CITY = ['body', 'star', 'dso', 'shower', 'sat', 'transient', 'jmoon'];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const nrm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

export function buildingHeight(tags) {
  const num = (v) => { const m = /^\s*([\d.]+)\s*(m|ft|')?/.exec(String(v || '')); if (!m) return NaN; const x = parseFloat(m[1]); return m[2] === 'ft' || m[2] === "'" ? x * 0.3048 : x; };
  const h = num(tags.height); if (h > 0) return { h, est: false };
  const lv = num(tags['building:levels']); if (lv > 0) return { h: lv * 3.2 + (tags['roof:levels'] ? num(tags['roof:levels']) * 2 : 0), est: false };
  const b = tags.building;
  const guess = /^(house|detached|bungalow|semidetached_house|terrace|hut|cabin)$/.test(b) ? 7 : /^(garage|garages|shed|kiosk|carport|roof)$/.test(b) ? 3 : /^(apartments|office|commercial|hotel|hospital)$/.test(b) ? 18 : 9;
  return { h: guess, est: true };
}

export function overpassQuery(lat, lon, r) {
  return `[out:json][timeout:25];(way["building"](around:${r},${lat.toFixed(6)},${lon.toFixed(6)});way["highway"~"${ROADS}"](around:${r},${lat.toFixed(6)},${lon.toFixed(6)}););out geom;`;
}

// POST is what Overpass asks clients to use for queries; it is a CORS "simple request" (no preflight).
async function postOverpass(base, q, timeout) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(base, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally { clearTimeout(t); }
}

export class CityView {
  constructor(host) {
    this.host = host; host.classList.add('city-host');
    this.canvas = document.createElement('canvas'); this.canvas.className = 'view-canvas'; host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.ui = document.createElement('div'); this.ui.className = 'city-ui'; host.appendChild(this.ui);
    this.yaw = 20; this.pitch = 42; this.dist = 1100; this.target = [0, 0, 0];
    this.radius = [300, 500, 800, 1200].includes(S.cityRadius) ? S.cityRadius : 500; this.traffic = S.cityTraffic !== false;
    this.data = null; this.hits = []; this.dirty = true; this.last = 0; this.particles = []; this.drawMs = 10; this.lastInput = 0; this.errs = [];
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
  destroy() { S.aircraftFocus = null; this.offs.forEach((f) => f()); this.ro.disconnect(); this.canvas.remove(); this.ui.remove(); this.host.classList.remove('city-host'); }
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
  moveTo(c) { this.center = c; this.target = [0, 0, 0]; this.load(true); }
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

  renderUi() {
    const st = this.status || '', camsOn = S.geLayers?.cctv;
    const cams = camsOn ? this.nearbyCams() : [];
    const thumb = (x) => { const f = x.raw || {}, img = f.url || f.fallbackUrl; return img && !/youtube|m3u8/i.test(img) ? `<img src="${esc(img)}" alt="" loading="lazy" onerror="this.remove()">` : '<span class="ph">▶</span>'; };
    this.ui.innerHTML = `<div class="row"><b>CITY 3D</b><span class="dim2">${esc(this.center.label)}</span>
      <select data-c="radius" title="Area loaded around the centre">${[300, 500, 800, 1200].map((r) => `<option value="${r}" ${r === this.radius ? 'selected' : ''}>${r} m</option>`).join('')}</select>
      <button data-c="here">My location</button><button data-c="sel">Selected</button>
      <label><input type="checkbox" data-c="traffic" ${this.traffic ? 'checked' : ''}> traffic sim</label>
      ${this.failed ? '<button data-c="retry" class="warn">Retry</button>' : ''}</div>
      <div class="dim">${esc(st)}</div>
      <div class="city-cams">${!camsOn ? '<button data-c="camson">Show public cameras nearby</button>' : cams.length ? cams.map(([x, d]) => `<button class="ccam" data-k="ge" data-id="${esc(x.id)}" title="${esc(x.name)}">${thumb(x)}<i>${d < 10 ? d.toFixed(1) : Math.round(d)} km</i></button>`).join('') : `<span class="dim">${S.data.layers.cctv?.items ? 'No public cameras within 30 km' : 'Loading camera networks…'}</span>`}</div>`;
  }
  bindUi() {
    this.ui.addEventListener('change', (ev) => {
      const c = ev.target.dataset.c;
      if (c === 'radius') { this.radius = Number(ev.target.value); S.cityRadius = this.radius; this.load(true); }
      if (c === 'traffic') { this.traffic = ev.target.checked; S.cityTraffic = this.traffic; this.dirty = true; }
    });
    this.ui.addEventListener('click', (ev) => {
      const cam = ev.target.closest('[data-k][data-id]'); if (cam) { select(cam.dataset.k, cam.dataset.id); return; }
      const c = ev.target.closest('[data-c]')?.dataset.c;
      if (c === 'here') this.moveTo({ lat: S.observer.lat, lon: S.observer.lon, label: 'your location' });
      if (c === 'sel') { const p = this.pickCenter(); if (p.label === 'your location' && selected()) { this.status = 'Select a place, aircraft, drone or camera first (not a sky object).'; this.renderUi(); return; } this.moveTo(p); }
      if (c === 'retry') this.load(true);
      if (c === 'camson') window.dispatchEvent(new Event('zops:cams-on'));
    });
  }

  async fetchOsm(lat, lon, r) {
    const q = overpassQuery(lat, lon, r), errs = [];
    for (const base of OVERPASS) {
      const host = new URL(base).host;
      this.status = `Loading OpenStreetMap buildings + roads within ${r} m from ${host}…`; this.renderUi();
      try { const t = await postOverpass(base, q, 30000); const js = JSON.parse(t); if (!Array.isArray(js.elements)) throw new Error(js.remark || 'bad reply'); return { txt: t, js, src: host }; }
      catch (e1) {
        try { const t = await getText(`${base}?data=${encodeURIComponent(q)}`, { timeout: 30000 }); const js = JSON.parse(t); if (!Array.isArray(js.elements)) throw new Error(js.remark || 'bad reply'); return { txt: t, js, src: host }; }
        catch (e2) { errs.push(`${host}: ${e2.message || e1.message}`); }
      }
    }
    throw new Error(errs.join(' · '));
  }

  async load(keepOld = false) {
    const { lat, lon } = this.center, r = this.radius, id = (this.loadId = (this.loadId || 0) + 1);
    const key = `osm3d:${lat.toFixed(4)},${lon.toFixed(4)},${r}`;
    S.aircraftFocus = haversineKm(lat, lon, S.observer.lat, S.observer.lon) > 150 ? { lat, lon } : null;
    if (!keepOld || !this.data) { this.data = null; this.particles = []; }
    this.failed = false; this.status = `Loading OpenStreetMap buildings + roads within ${r} m…`; this.renderUi(); this.dirty = true;
    const t0 = performance.now();
    try {
      const cached = await cacheGet(key);
      let js = null, src = 'cache';
      if (cached && Date.now() - cached.t < 14 * 86400e3) { try { js = JSON.parse(cached.text); } catch (_) { js = null; } }
      if (!js) { const got = await this.fetchOsm(lat, lon, r); js = got.js; src = got.src; cachePut(key, got.txt); }
      if (id !== this.loadId) return; // superseded
      this.ingest(js);
      const est = this.data.buildings.filter((b) => b.est).length;
      this.status = `${this.data.buildings.length.toLocaleString()} buildings${this.data.capped ? ` (nearest ${MAX_BUILDINGS.toLocaleString()} of ${this.data.capped.toLocaleString()})` : ''} · ${this.data.roads.length.toLocaleString()} roads · © OpenStreetMap contributors (${src}, ${Math.round(performance.now() - t0)} ms)` +
        (est ? ` · HEIGHT ESTIMATED for ${est} buildings without height/levels tags` : '') + (this.traffic ? ' · road traffic = SIMULATION, NOT LIVE DATA' : '');
    } catch (e) {
      if (id !== this.loadId) return;
      this.failed = true; this.status = 'City data unavailable — every OpenStreetMap server failed: ' + e.message + '. The public servers are often overloaded; press Retry in a minute.';
      if (!this.data) this.data = { buildings: [], roads: [] };
    }
    this.renderUi(); this.dirty = true;
  }

  ingest(js) {
    let buildings = [];
    const roads = [];
    for (const el of js.elements || []) {
      if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
      const pts = el.geometry.map((g) => this.enu(g.lat, g.lon));
      const t = el.tags || {};
      if (t.building && pts.length >= 4) {
        if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
        let area = 0; for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; area += p[0] * q[1] - q[0] * p[1]; }
        if (area < 0) pts.reverse(); // make counter-clockwise → outward wall normals
        const { h, est } = buildingHeight(t);
        const minH = Number(t.min_height) > 0 ? Number(t.min_height) : 0;
        let cx = 0, cy = 0; pts.forEach((p) => { cx += p[0]; cy += p[1]; }); cx /= pts.length; cy /= pts.length;
        buildings.push({ id: el.id, pts, h: Math.max(h, minH + 1), minH, est, c: [cx, cy, h / 2], name: t.name || '', tags: t });
      } else if (t.highway) {
        let len = 0; const cum = [0]; for (let i = 1; i < pts.length; i++) { len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); cum.push(len); }
        roads.push({ id: el.id, pts, cum, len, cls: t.highway, name: t.name || '', oneway: t.oneway === 'yes' || /motorway/.test(t.highway) });
      }
    }
    let capped = 0;
    if (buildings.length > MAX_BUILDINGS) { capped = buildings.length; buildings = buildings.sort((a, b) => Math.hypot(a.c[0], a.c[1]) - Math.hypot(b.c[0], b.c[1])).slice(0, MAX_BUILDINGS); }
    this.data = { buildings, roads, capped, maxH: buildings.reduce((m, b) => Math.max(m, b.h), 10) };
    // simulated traffic: particles proportional to road length and class
    const parts = [];
    for (const r of roads) {
      const dens = /motorway|trunk/.test(r.cls) ? 1 / 45 : /primary|secondary/.test(r.cls) ? 1 / 70 : 1 / 160;
      const n = Math.min(40, Math.floor(r.len * dens));
      for (let i = 0; i < n; i++) parts.push({ r, s: Math.random() * r.len, v: (/motorway|trunk/.test(r.cls) ? 22 : /primary|secondary/.test(r.cls) ? 12 : 7) * (0.7 + Math.random() * 0.6), dir: r.oneway || Math.random() < 0.5 ? 1 : -1 });
    }
    this.particles = parts.slice(0, S.lowPower ? 900 : 2500);
  }

  // panned past the loaded area → load the next area there, keeping the current buildings until it arrives
  maybeRecenter() {
    const dx = this.target[0], dy = this.target[1];
    if (Math.hypot(dx, dy) < this.radius * 0.6 || !this.data) return;
    const c = this.unenu(dx, dy);
    const shift = (p) => { p[0] -= dx; p[1] -= dy; };
    for (const b of this.data.buildings) { b.pts.forEach(shift); b.c[0] -= dx; b.c[1] -= dy; }
    for (const r of this.data.roads) r.pts.forEach(shift);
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
  tap(x, y) { let best = null, bd = 18; for (const h of this.hits) { const d = Math.hypot(h.x - x, h.y - y) - (h.r || 0); if (d < bd) { bd = d; best = h; } } if (best) select(best.kind, best.id); }

  camera() {
    const y = this.yaw * D2R, p = this.pitch * D2R, T = this.target;
    const eye = [T[0] - Math.sin(y) * Math.cos(p) * this.dist, T[1] - Math.cos(y) * Math.cos(p) * this.dist, T[2] + Math.sin(p) * this.dist];
    const F = nrm(sub(T, eye)), R = nrm(cross(F, [0, 0, 1])), U = cross(R, F);
    const f = this.h / 2 / Math.tan(30 * D2R);
    return { eye, F, R, U, f };
  }

  frame(now) {
    // traffic animation slows down (and pauses) on slow devices so the app stays responsive
    const anim = this.traffic && this.particles.length && this.drawMs < 90;
    const gap = anim ? Math.max(S.lowPower ? 200 : 66, this.drawMs * 3) : 2000;
    const busy = now - this.lastInput < 250;
    if ((this.dirty && now - this.last > (busy ? Math.max(16, this.drawMs * 1.4) : 33)) || (anim && now - this.last > gap) || now - this.last > 2000) {
      this.fast = busy && this.drawMs > 28;
      const t0 = performance.now(); this.draw(now); this.drawMs = this.drawMs * 0.7 + (performance.now() - t0) * 0.3;
      this.dirty = false; this.last = now;
    }
  }

  draw(now) {
    const ctx = this.ctx, w = this.w, h = this.h, cam = this.camera(), { eye, F, R, U, f } = cam;
    const P = (v) => { const d = sub(v, eye), z = dot(d, F); if (z < 2) return null; return [w / 2 + (f * dot(d, R)) / z, h / 2 - (f * dot(d, U)) / z, z]; };
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const sun = S.data.bodies.find((b) => b.id === 'sun'), day = sun && sun.el > -4;
    const sky = ctx.createLinearGradient(0, 0, 0, h); sky.addColorStop(0, day ? '#0f2a44' : '#01040a'); sky.addColorStop(1, day ? '#06111d' : '#000');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h);
    this.hits = [];
    // ground disc + range rings every 100 m
    const T = this.target, rr = this.radius;
    const ring = (rad, cx = 0, cy = 0) => { const pts = []; for (let a = 0; a <= 360; a += 6) { const q = P([cx + Math.sin(a * D2R) * rad, cy + Math.cos(a * D2R) * rad, 0]); if (q) pts.push(q); } return pts; };
    const g0 = ring(rr * 1.05);
    if (g0.length > 3) { ctx.beginPath(); g0.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath(); ctx.fillStyle = day ? '#08131d' : '#03070c'; ctx.fill(); ctx.strokeStyle = 'rgba(0,180,255,0.35)'; ctx.lineWidth = 1; ctx.stroke(); }
    ctx.strokeStyle = 'rgba(0,180,255,0.08)';
    for (let k = 100; k < rr; k += 100) { const q = ring(k); if (q.length > 3) { ctx.beginPath(); q.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.stroke(); } }
    const D = this.data;
    if (!D) { ctx.fillStyle = '#9fd4ff'; ctx.font = '13px ui-monospace, monospace'; ctx.fillText(this.status || 'Loading…', 16, h - 20); return; }
    // roads
    ctx.lineCap = 'round';
    for (const r of D.roads) {
      ctx.beginPath(); let started = false;
      for (const p of r.pts) { const q = P(p); if (!q) { started = false; continue; } if (!started) { ctx.moveTo(q[0], q[1]); started = true; } else ctx.lineTo(q[0], q[1]); }
      ctx.strokeStyle = /motorway|trunk|primary/.test(r.cls) ? 'rgba(0,150,230,0.55)' : 'rgba(60,110,150,0.45)'; ctx.lineWidth = Math.max(0.6, (ROAD_W[r.cls] || 1.1) * 900 / this.dist); ctx.stroke();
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
    // buildings → faces sorted far to near, lit by the real Sun direction; colour by height (taller = brighter)
    const sd = sun ? nrm([Math.sin(sun.az * D2R) * Math.cos(sun.el * D2R), Math.cos(sun.az * D2R) * Math.cos(sun.el * D2R), Math.sin(Math.max(sun.el, 5) * D2R)]) : [0, 0, 1];
    const faces = [], fast = this.fast, maxH = D.maxH || 60;
    for (const b of D.buildings) {
      const rp = P([b.c[0], b.c[1], b.h]); // cheap cull: roof centre far off-screen
      if (!rp || rp[0] < -w * 0.5 || rp[0] > w * 1.5 || rp[1] < -h * 0.5 || rp[1] > h * 1.6) continue;
      const n = b.pts.length;
      if (!fast) for (let i = 0; i < n; i++) {
        const p = b.pts[i], q = b.pts[(i + 1) % n], nx = q[1] - p[1], ny = -(q[0] - p[0]), nl = Math.hypot(nx, ny) || 1;
        const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (b.minH + b.h) / 2];
        if ((mid[0] - eye[0]) * nx + (mid[1] - eye[1]) * ny >= 0) continue; // back face
        const lit = day ? 0.35 + 0.65 * Math.max(0, (nx * sd[0] + ny * sd[1]) / nl) : 0.3;
        faces.push({ d: Math.hypot(mid[0] - eye[0], mid[1] - eye[1], mid[2] - eye[2]), v: [[p[0], p[1], b.minH], [q[0], q[1], b.minH], [q[0], q[1], b.h], [p[0], p[1], b.h]], lit, b });
      }
      faces.push({ d: Math.hypot(b.c[0] - eye[0], b.c[1] - eye[1], b.h - eye[2]) - 0.01, v: b.pts.map((p) => [p[0], p[1], b.h]), lit: day ? 0.95 : 0.4, b, roof: true });
    }
    faces.sort((a, b) => b.d - a.d);
    for (const fc of faces) {
      const qs = fc.v.map(P); if (qs.some((q) => !q)) continue;
      ctx.beginPath(); qs.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath();
      const hk = clamp(fc.b.h / Math.max(30, maxH), 0, 1), k = fc.lit;
      const base = fc.b.est ? [70, 95, 120] : [70 + 90 * hk, 130 + 80 * hk, 170 + 70 * hk];
      ctx.fillStyle = day ? `rgb(${base[0] * k | 0},${base[1] * k | 0},${base[2] * k | 0})` : `rgb(${(12 + 30 * hk) * (0.6 + k) | 0},${(26 + 50 * hk) * (0.6 + k) | 0},${(40 + 70 * hk) * (0.6 + k) | 0})`;
      ctx.fill(); ctx.strokeStyle = fc.roof ? 'rgba(0,200,255,0.35)' : 'rgba(0,170,255,0.14)'; ctx.lineWidth = fc.roof ? 0.8 : 0.5; ctx.stroke();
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
    const e = selected();
    if (e && Number.isFinite(e.lat) && !NO_CITY.includes(e.kind)) {
      const hM = e.kind === 'aircraft' ? (e.altFt || 0) * 0.3048 : e.kind === 'drone' ? (e.altKm || 0) * 1000 : 3;
      const g = this.enu(e.lat, e.lon, hM), q = P(g);
      if (q) { ctx.strokeStyle = '#ff3b30'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(q[0], q[1], 13 + Math.sin(now / 300) * 2, 0, Math.PI * 2); ctx.stroke(); labels.push([q[0] + 16, q[1] + 16, e.name || e.title, '#fff']); this.dirty = true; }
    }
    ctx.font = '11px ui-monospace, monospace';
    for (const [x, y, t, c] of labels) { ctx.fillStyle = 'rgba(0,8,16,0.7)'; ctx.fillRect(x - 2, y - 10, ctx.measureText(t).width + 4, 13); ctx.fillStyle = c; ctx.fillText(t, x, y); }
    // north arrow + footer
    const na = P([T[0], T[1] + this.dist * 0.15, 0]), nb = P(T);
    if (na && nb) { ctx.strokeStyle = '#ffb020'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(nb[0], nb[1]); ctx.lineTo(na[0], na[1]); ctx.stroke(); ctx.fillStyle = '#ffb020'; ctx.fillText('N', na[0] + 4, na[1]); }
    ctx.fillStyle = 'rgba(150,210,255,0.6)'; ctx.fillText(`CITY 3D · yaw ${this.yaw.toFixed(0)}° tilt ${this.pitch.toFixed(0)}° · ${Math.round(this.dist)} m · drag rotate · shift/right-drag or two fingers pan (new area loads when you pass the edge) · wheel/pinch zoom · © OpenStreetMap`, 8, h - 8);
  }
}
