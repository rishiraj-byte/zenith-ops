// Globe (orthographic) and flat map (equirectangular) on one canvas engine using d3-geo.
// No WebGL needed, so it also runs on PCs without a GPU.
import { S, on, select, selected, findEntity } from './store.js';
import { D2R, R2D, clamp, norm180, EARTH_R, haversineKm, destPoint } from './util.js';
import { subsolar } from './astro.js';
import { groundTrack, loadStormGeometry } from './feeds.js';
import { LAYER_DEFS } from './gelayers.js';
import { TILE, radarTileUrl } from './storm.js';
import { drawAircraftIcon } from './planes.js';
import { drawWx, WindLayer, loadWxGrid } from './wx.js';
import { SEV_COL } from './events.js';
import { baseOn, drawTileMesh, zoomFor } from './basemap.js';
import { openPlace } from './places.js';
import { myCamFeeds } from './live.js';
export const FONT = 'Saira Semi Condensed, Roboto Condensed, Ubuntu Sans, system-ui, sans-serif';
export const KMAX = { globe: 30000, flat: 60000 }; // deep enough for street level (tile zoom ~18)

// raster tiles: one shared cache (basemap.js) for base maps, radar and VIIRS
const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (clamp(lat, -85.05, 85.05) * D2R) / 2));

const d3 = () => window.d3;
export const STORM_COLORS = [[0, '#5aa9ff'], [34, '#3ddc84'], [64, '#ffd23f'], [83, '#ff9f1a'], [96, '#ff5d3a'], [113, '#ff2d55'], [137, '#d63cff']];
export const stormColor = (kts) => { let c = '#9aa4b2'; if (!Number.isFinite(kts)) return c; for (const [k, col] of STORM_COLORS) if (kts >= k) c = col; return c; };

// d3 draws on the sphere and wants clockwise rings: a counter-clockwise ring (the GeoJSON standard order) means
// "everything EXCEPT this shape". Feeds don't agree on
// winding, so one such polygon tints the whole globe/map, and with many layers on (god mode) the tints stack into
// solid colour. Reverse any ring that covers more than a hemisphere.
function fixWinding(geom) {
  if (!geom) return geom;
  const g = d3(), fixPoly = (rings) => rings.map((r) => (g.geoArea({ type: 'Polygon', coordinates: [r] }) > 2 * Math.PI ? r.slice().reverse() : r));
  if (geom.type === 'Polygon') return { ...geom, coordinates: fixPoly(geom.coordinates) };
  if (geom.type === 'MultiPolygon') return { ...geom, coordinates: geom.coordinates.map(fixPoly) };
  if (geom.type === 'GeometryCollection') return { ...geom, geometries: geom.geometries.map(fixWinding) };
  return geom;
}
export { fixWinding };

export class MapView {
  constructor(host, mode) {
    this.mode = mode; // 'globe' | 'flat'
    this.host = host;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'view-canvas';
    host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.k = 1;
    this.rot = [-S.observer.lon, -S.observer.lat * 0.6];
    this.cLon = S.observer.lon; this.cLat = 0;
    this.dirty = true; this.last = 0; this.hits = []; this.drawMs = 8; this.fullMs = 8; this.lightMs = 4; this.lightRun = false; this.lastInput = 0; this.fast = false;
    this.tracking = false;
    this.anim = null;
    this.trackCache = null;
    this.pointers = new Map();
    this.resize();
    this.bind();
    this.wind = new WindLayer(this);
    if (!S.wxOwner || !S.wxOwner.canvas?.isConnected) S.wxOwner = this;
    this.offs = [
      on('wx', () => (this.dirty = true)),
      on('sel', () => { this.trackCache = null; this.dirty = true; const e = selected(); if (e?.kind === 'storm') loadStormGeometry(e); }),
      on('data', () => (this.dirty = true)),
      on('focus', () => this.focusSelected()),
      on('fit', () => S.fit && this.fitBounds(S.fit)),
      on('observer', () => (this.dirty = true)),
      on('settings', () => (this.dirty = true)),
    ];
    this.onTile = () => (this.dirty = true);
    window.addEventListener('zops:tile', this.onTile);
  }

  destroy() { this.offs.forEach((f) => f()); window.removeEventListener('zops:tile', this.onTile); this.ro?.disconnect(); this.wind?.destroy(); this.canvas.remove(); if (S.wxOwner === this) S.wxOwner = null; }

  resize() {
    const r = this.host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, S.lowPower ? 1 : 2);
    this.w = Math.max(50, r.width); this.h = Math.max(50, r.height); this.dpr = dpr;
    this.canvas.width = Math.round(this.w * dpr); this.canvas.height = Math.round(this.h * dpr);
    this.canvas.style.width = this.w + 'px'; this.canvas.style.height = this.h + 'px';
    this.dirty = true;
  }

  // globe radius at ×1: fills the pane, with room for the rim
  unit() { return (Math.min(this.w, this.h) / 2) * 0.93; }
  // flat map: smallest zoom. "Fill the screen" keeps a tall pane covered from top to bottom instead of leaving black bars
  kMin() { return this.mode === 'globe' ? 0.6 : S.view.fill ? Math.max(1, (S.flatProj === 'mercator' ? 1 : 2) * this.h / this.w) : 1; }

  projection() {
    const g = d3();
    if (this.mode === 'globe') {
      const s = this.unit() * this.k;
      return g.geoOrthographic().rotate(this.rot).scale(s).translate([this.w / 2, this.h / 2]).clipAngle(90).precision(0.6);
    }
    this.k = Math.max(this.k, this.kMin());
    const s = (this.w / (2 * Math.PI)) * this.k;
    if (S.flatProj === 'mercator') {
      // keep the map inside ±85.05° (Web Mercator limit)
      const half = this.h / 2 / s, lim = Math.PI - half;
      let my = clamp(mercY(this.cLat), -Math.max(0, lim), Math.max(0, lim));
      this.cLat = (2 * Math.atan(Math.exp(my)) - Math.PI / 2) * R2D;
      this.ty = this.h / 2 + my * s; this.s = s;
      return g.geoMercator().rotate([-this.cLon, 0]).scale(s).translate([this.w / 2, this.ty]).precision(0.6);
    }
    const maxLat = Math.max(0, 90 - (this.h / 2 / s) * R2D);
    this.cLat = clamp(this.cLat, -maxLat, maxLat);
    return g.geoEquirectangular().rotate([-this.cLon, 0]).scale(s).translate([this.w / 2, this.h / 2 + this.cLat * D2R * s]).precision(0.6);
  }

  visible(lon, lat) {
    if (this.mode !== 'globe') return true;
    return d3().geoDistance([lon, lat], [-this.rot[0], -this.rot[1]]) < Math.PI / 2 - 0.01;
  }

  centerOn(lat, lon, k) {
    const from = this.mode === 'globe' ? [...this.rot] : [this.cLon, this.cLat];
    const to = this.mode === 'globe' ? [-lon, -lat] : [lon, lat];
    if (this.mode === 'globe') to[0] = from[0] + norm180(to[0] - from[0]);
    else to[0] = from[0] + norm180(to[0] - from[0]);
    const k0 = this.k, k1 = k ?? Math.max(this.k, this.mode === 'globe' ? 1.6 : 3);
    this.anim = { t0: performance.now(), dur: 700, from, to, k0, k1 };
  }

  // fly so that a lat/lon box fills the view (area search)
  fitBounds(b) {
    const wrap = (x) => ((((x + 180) % 360) + 360) % 360) - 180;
    let dLon = b.e - b.w; if (dLon < 0) dLon += 360; dLon = Math.max(0.02, Math.min(360, dLon));
    const dLat = Math.max(0.02, b.n - b.s), lat = (b.s + b.n) / 2, lon = wrap(b.w + dLon / 2);
    let k;
    if (this.mode === 'globe') {
      const ang = Math.max(dLat, dLon * Math.cos(lat * D2R)) * D2R;
      k = clamp(1.9 / Math.max(ang, 0.0005), 0.9, 4000);
    } else {
      const kx = (0.9 * 2 * Math.PI) / (dLon * D2R);
      const my = (p) => Math.log(Math.tan(Math.PI / 4 + clamp(p, -85, 85) * D2R / 2));
      const ky = S.flatProj === 'mercator' ? (0.9 * this.h * 2 * Math.PI) / (this.w * Math.max(1e-4, my(b.n) - my(b.s))) : (0.9 * this.h * 2 * Math.PI) / (this.w * dLat * D2R);
      k = clamp(Math.min(kx, ky), 1, 8000);
    }
    this.centerOn(lat, lon, k);
  }

  // the lat/lon box currently on screen (area scan)
  viewBounds() {
    const wrap = (x) => ((((x + 180) % 360) + 360) % 360) - 180;
    if (this.mode === 'globe') {
      const s = this.unit() * this.k, r = Math.min(89, Math.asin(Math.min(1, Math.hypot(this.w, this.h) / 2 / s)) * R2D); // circle around the whole screen
      const lat = -this.rot[1], lon = wrap(-this.rot[0]), dLon = Math.min(180, r / Math.max(0.05, Math.cos(lat * D2R)));
      return { s: Math.max(-90, lat - r), n: Math.min(90, lat + r), w: lon - dLon, e: lon + dLon };
    }
    const p = this.projection(), a = p.invert([0, 0]), z = p.invert([this.w, this.h]);
    if (!a || !z) return { s: -85, n: 85, w: -180, e: 180 };
    const spanLon = (this.w / (this.w / (2 * Math.PI) * this.k)) * R2D;
    return spanLon >= 360 ? { s: z[1], n: a[1], w: -180, e: 180 } : { s: z[1], n: a[1], w: a[0], e: a[0] + spanLon };
  }

  focusSelected() {
    const f = S.focus, e = f && findEntity(f.kind, f.id);
    if (e && Number.isFinite(e.lat)) this.centerOn(e.lat, e.lon, e.kind === 'place' ? Math.max(this.k, this.kForZoom(16)) : undefined);
  }
  // the zoom factor k at which base-map tiles of zoom z are shown at their native size
  kForZoom(z) { const px = 256 * 2 ** z / (2 * Math.PI); return this.mode === 'globe' ? px / this.unit() : px * 2 * Math.PI / this.w; }

  bind() {
    const c = this.canvas;
    c.style.touchAction = 'none';
    let down = null, pinch = null, longT = null;
    c.addEventListener('pointerdown', (ev) => { this.lastInput = performance.now(); S.wxOwner = this;
      c.setPointerCapture(ev.pointerId);
      this.pointers.set(ev.pointerId, { x: ev.offsetX, y: ev.offsetY });
      this.anim = null; this.tracking = false;
      if (this.pointers.size === 1) {
        down = { x: ev.offsetX, y: ev.offsetY, t: performance.now(), moved: false };
        clearTimeout(longT);
        longT = setTimeout(() => { if (down && !down.moved) { down.long = true; this.longPress(down.x, down.y); } }, 650);
      } else if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: this.k };
        down = null; clearTimeout(longT);
      }
    });
    c.addEventListener('pointermove', (ev) => { this.lastInput = performance.now();
      const p = this.pointers.get(ev.pointerId);
      if (!p) return;
      const dx = ev.offsetX - p.x, dy = ev.offsetY - p.y;
      p.x = ev.offsetX; p.y = ev.offsetY;
      if (pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.setZoom(pinch.k * (Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.d)));
        return;
      }
      if (!down) return;
      if (Math.abs(ev.offsetX - down.x) + Math.abs(ev.offsetY - down.y) > 6) { down.moved = true; clearTimeout(longT); }
      if (!down.moved) return;
      const proj = this.projection(), s = proj.scale();
      if (this.mode === 'globe') {
        const f = (R2D / s) * 1.0;
        this.rot = [this.rot[0] + dx * f, clamp(this.rot[1] - dy * f, -89, 89)];
      } else {
        this.cLon = norm180(this.cLon - (dx / s) * R2D);
        this.cLat = this.cLat + (dy / s) * R2D;
      }
      this.dirty = true;
    });
    const up = (ev) => {
      this.pointers.delete(ev.pointerId);
      clearTimeout(longT);
      if (this.pointers.size < 2) pinch = null;
      if (down && !down.moved && !down.long && performance.now() - down.t < 600) this.tap(down.x, down.y);
      down = null;
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (ev) => { ev.preventDefault(); this.lastInput = performance.now(); S.wxOwner = this; this.setZoom(this.k * Math.exp(-ev.deltaY * 0.0015)); }, { passive: false });
    c.addEventListener('dblclick', (ev) => { this.setZoom(this.k * 1.8); ev.preventDefault(); });
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.host);
  }

  setZoom(k) {
    this.k = this.mode === 'globe' ? clamp(k, this.kMin(), KMAX.globe) : clamp(k, this.kMin(), KMAX.flat);
    this.dirty = true;
  }

  tap(x, y) {
    let best = null, bd = 18;
    for (const h of this.hits) {
      const d = Math.hypot(h.x - x, h.y - y) - (h.r || 0);
      if (d < bd) { bd = d; best = h; }
    }
    if (best) { select(best.kind, best.id); return; }
    if (S.sel) { select(null); return; } // first tap on empty map clears the selection, the next one asks "what is here?"
    const ll = this.projection().invert([x, y]);
    if (ll && Number.isFinite(ll[0]) && (this.mode !== 'globe' || this.visible(ll[0], ll[1]))) openPlace(ll[1], norm180(ll[0]));
  }

  longPress(x, y) {
    const ll = this.projection().invert([x, y]);
    if (!ll || !Number.isFinite(ll[0])) return;
    if (this.mode === 'globe' && !this.visible(ll[0], ll[1])) return;
    openPlace(ll[1], norm180(ll[0])); // the place card has “Set as my location” (5.3.1: no more accidental moves)
  }

  drawGeLayers(ctx, path, P, inView, labels) {
    const g = d3();
    for (const [id, on] of Object.entries(S.geLayers || {})) {
      if (!on) continue;
      const items = S.data.layers[id]?.items; if (!items?.length) continue;
      const col0 = LAYER_DEFS[id]?.color || '#fff', many = items.length > 2500 && this.k < 6;
      // level of detail: sample big layers when zoomed out or while dragging (shapes come back when you stop)
      const cap = this.fast ? 600 : this.k < 4 ? 4000 : Infinity, step = items.length > cap ? Math.ceil(items.length / cap) : 1;
      for (let ix = 0; ix < items.length; ix += step) {
        const it = items[ix];
        if (it.poly && this.fast) { /* skip shapes while moving */ } else if (it.poly) {
          it._geo = it._geo || fixWinding({ type: 'Polygon', coordinates: [it.poly.concat([it.poly[0]])] });
          ctx.beginPath(); path(it._geo);
          ctx.globalAlpha = 0.12; ctx.fillStyle = it.color || col0; ctx.fill(); ctx.globalAlpha = 1;
          ctx.strokeStyle = it.color || col0; ctx.lineWidth = 1; ctx.stroke();
        } else if (it.circleKm && !this.fast) {
          it._circ = it._circ || g.geoCircle().center([it.lon, it.lat]).radius(it.circleKm / 111.195)(); // build once
          ctx.beginPath(); path(it._circ);
          ctx.globalAlpha = 0.14; ctx.fillStyle = col0; ctx.fill(); ctx.globalAlpha = 1; ctx.strokeStyle = col0; ctx.lineWidth = 1.2; ctx.stroke();
        }
        const p = P(it.lon, it.lat); if (!inView(p, 3)) continue;
        if (it.grid) {
          const v = Number(it.raw?.probability ?? it.raw?.aurora ?? 30);
          ctx.fillStyle = v >= 70 ? 'rgba(255,60,80,.55)' : v >= 50 ? 'rgba(255,210,63,.5)' : 'rgba(80,255,140,.4)';
          ctx.fillRect(p[0] - 2, p[1] - 2, 4, 4);
        } else if (many) { ctx.fillStyle = it.color || col0; ctx.fillRect(p[0] - 1, p[1] - 1, 2.2, 2.2); }
        else {
          ctx.beginPath(); ctx.arc(p[0], p[1], it.cam ? 2.6 : 3.4, 0, Math.PI * 2); ctx.fillStyle = it.color || col0; ctx.fill();
          ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.stroke();
        }
        if (!it.grid) this.hits.push({ x: p[0], y: p[1], r: 3, kind: 'ge', id: it.id });
        if (S.layers.labels && !many && this.k > 2.5 && items.length < 400) labels.push({ p, text: String(it.name).slice(0, 22), color: it.color || col0, pri: 0 });
      }
    }
  }

  frame(now) {
    this.frameWx(now);
    if (this.anim) {
      const a = this.anim, t = clamp((now - a.t0) / a.dur, 0, 1), e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const lerp = (u, v) => u + (v - u) * e;
      if (this.mode === 'globe') this.rot = [lerp(a.from[0], a.to[0]), lerp(a.from[1], a.to[1])];
      else { this.cLon = norm180(lerp(a.from[0], a.to[0])); this.cLat = lerp(a.from[1], a.to[1]); }
      this.k = Math.exp(lerp(Math.log(a.k0), Math.log(a.k1))); // zoom moves evenly over many levels
      if (t >= 1) { this.anim = null; this.tracking = true; }
      this.dirty = true;
    }
    if (this.mode === 'globe' && S.view.spin && !S.sel && !this.anim && this.k < 4 && now - this.lastInput > 4000) { this.rot = [this.rot[0] - Math.min(0.25, (now - (this.spinT || now)) * 0.0025), this.rot[1]]; this.dirty = true; }
    this.spinT = now;
    if (this.tracking) {
      const e = selected();
      if (e && Number.isFinite(e.lat) && (e.kind === 'sat' || e.kind === 'aircraft' || e.kind === 'drone')) {
        if (this.mode === 'globe') this.rot = [-e.lon, -e.lat]; else { this.cLon = e.lon; this.cLat = e.lat; }
      }
    }
    // Budget: a redraw may use at most ~1/3 of the time (~2/3 while you drag), so a slow phone stays responsive.
    // Light vs full frames are decided once per drag (not per frame), so the picture never alternates between the two.
    const busy = now - this.lastInput < 250 || !!this.anim, gap = now - this.last;
    if (!busy) this.lightRun = false;
    if (this.fast && !busy) this.dirty = true;                       // finish with a full-detail frame
    const cost = this.lightRun ? this.lightMs : this.fullMs;
    const due = this.dirty ? gap >= (busy ? Math.max(16, cost * 1.5) : Math.max(33, cost * 3)) : gap >= Math.max(1000, cost * 8);
    if (!due) return;
    if (busy && !this.lightRun && this.fullMs > 18) this.lightRun = true;
    this.fast = busy && !!this.lightRun;                             // lighter frames while dragging on slow devices
    const t0 = performance.now(); this.draw(); const dt = performance.now() - t0;
    if (this.fast) this.lightMs = this.lightMs * 0.7 + dt * 0.3; else this.fullMs = this.fullMs * 0.7 + dt * 0.3;
    this.drawMs = this.fullMs; this.dirty = false; this.last = now;
  }

  // weather: animate wind particles; reload the forecast grid when the view leaves it (or zooms well inside it)
  frameWx(now) {
    this.wind?.frame(now);
    if (!S.wx.mode || S.wxOwner !== this || now - this.lastInput < 900 || this.anim || now - (this._wxChk || 0) < 1500) return;
    this._wxChk = now;
    const b = this.viewBounds(), G = S.wx.grid;
    const span = (x) => Math.max(0.5, x.e - x.w);
    const inside = G && b.s >= G.s - 0.5 && b.n <= G.n + 0.5 && ((G.e - G.w >= 359) || (b.w >= G.w - 0.5 && b.e <= G.e + 0.5));
    const tooCoarse = G && span(b) < span(G) * 0.3 && span(G) > 6;
    if ((!G || !inside || tooCoarse) && now - (S.wx.reqT || 0) > 45000) { S.wx.reqT = now; loadWxGrid(b); }
  }

  // street / satellite / dark … tiles on this projection (globe: tiles cut into cells and bent onto the sphere)
  drawBase(ctx, proj, B) {
    this.baseDrawn = this.drawLayerTiles(ctx, proj, B.tile, B.max, 1);
    if (S.view.bright < 1) { ctx.fillStyle = `rgba(0,0,0,${(1 - S.view.bright).toFixed(2)})`; if (this.mode === 'globe') { ctx.beginPath(); ctx.arc(this.w / 2, this.h / 2, proj.scale(), 0, Math.PI * 2); ctx.fill(); } else ctx.fillRect(0, 0, this.w, this.h); }
    if (B.labels) this.drawLayerTiles(ctx, proj, B.labels, B.max, 0.95);
  }
  drawLayerTiles(ctx, proj, tileFn, maxZ, alpha) {
    const globe = this.mode === 'globe', s = proj.scale(), z = zoomFor(2 * Math.PI * s, maxZ);
    const merc = !globe && S.flatProj === 'mercator';
    const n = merc ? 1 : globe ? clamp(Math.ceil(360 / 2 ** z / (this.fast ? 9 : 4.5)), 1, 16) : (z < 6 ? (this.fast ? 2 : 4) : 1);
    const vb = this.viewBounds(), bounds = { s: Math.max(-85.05, vb.s), n: Math.min(85.05, vb.n), w: vb.w, e: vb.e < vb.w ? vb.e + 360 : vb.e };
    if (globe && bounds.e - bounds.w >= 179) { bounds.w = -180; bounds.e = 180; }
    // flat: work in longitudes that run on past ±180°, so tiles on both sides of the date line land where they belong
    if (!globe) { const half = (this.w / 2 / s) * R2D; bounds.w = this.cLon - half; bounds.e = this.cLon + half; }
    const project = globe ? (lon, lat) => (this.visible(lon, lat) ? proj([lon, lat]) : null) : (lon, lat) => [this.w / 2 + (lon - this.cLon) * D2R * s, proj([this.cLon, lat])[1]];
    this.baseZ = z;
    return drawTileMesh(ctx, project, { z, bounds, tileFn, n, alpha, dpr: this.dpr, maxTiles: this.fast ? 40 : 72, maxJump: Infinity });
  }

  draw() {
    const g = d3(), ctx = this.ctx, w = this.w, h = this.h, dpr = this.dpr, L = S.layers;
    const proj = this.projection();
    const path = g.geoPath(proj, ctx);
    const date = new Date(S.simTime || Date.now());
    this.hits = [];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);

    // ocean / sphere (with a base map: the map's own sea colour, so the polar caps the tiles can't reach match it)
    const B = baseOn(), sea = B?.sea || '#071a30';
    ctx.beginPath(); path({ type: 'Sphere' });
    if (this.mode === 'globe') {
      const r = proj.scale();
      // ocean: solid colour (land is always lighter, so the globe keeps its colours as it turns); rim glow without canvas shadows
      ctx.fillStyle = sea; ctx.fill();
      if (S.view.glow && r < Math.hypot(w, h)) { // thin atmosphere, fading outwards
        const a = ctx.createRadialGradient(w / 2, h / 2, r, w / 2, h / 2, r * 1.07); a.addColorStop(0, 'rgba(110,180,255,0.34)'); a.addColorStop(0.35, 'rgba(80,150,255,0.10)'); a.addColorStop(1, 'rgba(60,120,255,0)');
        ctx.beginPath(); ctx.arc(w / 2, h / 2, r * 1.07, 0, Math.PI * 2); ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2, true); ctx.fillStyle = a; ctx.fill();
      }
    } else { ctx.fillStyle = sea; ctx.fill(); }
    if (B?.south) { ctx.beginPath(); path(g.geoCircle().center([0, -90]).radius(4.96)()); ctx.fillStyle = B.south; ctx.fill(); } // Antarctic cap below 85.05°S (tiles stop there)

    // graticule (only without a base map: it would show through the polar caps)
    if (!B && !S.view.grid) { ctx.beginPath(); path(g.geoGraticule10()); ctx.strokeStyle = 'rgba(0,170,255,0.10)'; ctx.lineWidth = 0.7; ctx.stroke(); }

    const world = S.data.world;
    if (B) this.drawBase(ctx, proj, B);
    if (world && !B) {
      ctx.beginPath(); path(world.land); ctx.fillStyle = '#1c3850'; ctx.fill();
      ctx.strokeStyle = 'rgba(95,205,255,0.6)'; ctx.lineWidth = 0.7; ctx.stroke();
      if (L.borders) { ctx.beginPath(); path(world.borders); ctx.strokeStyle = 'rgba(95,205,255,0.24)'; ctx.lineWidth = 0.5; ctx.stroke(); }
    }
    if (S.view.grid) { ctx.beginPath(); path(g.geoGraticule10()); ctx.strokeStyle = 'rgba(170,200,230,0.16)'; ctx.lineWidth = 0.7; ctx.stroke(); }
    const tpl = (t) => (z, x, y) => t.replace('{z}', z).replace('{x}', x).replace('{y}', y); // overlays now draw on the globe too
    if (S.overlays.viirs) this.drawLayerTiles(ctx, proj, tpl(TILE.viirs(S.viirsDate || new Date().toISOString().slice(0, 10))), 9, 0.85);
    if (S.overlays.radar) { const r = radarTileUrl(); if (r) this.drawLayerTiles(ctx, proj, tpl(r), 7, 0.7); }

    // day / night
    if (L.night) {
      const ss = subsolar(date), anti = [norm180(ss.lon + 180), -ss.lat];
      ctx.beginPath(); path(g.geoCircle().center(anti).radius(90)()); ctx.fillStyle = 'rgba(0,2,12,0.36)'; ctx.fill();
      ctx.beginPath(); path(g.geoCircle().center(anti).radius(84)()); ctx.fillStyle = 'rgba(0,2,12,0.2)'; ctx.fill();
    }

    if (S.wx.mode && S.wx.grid) drawWx(ctx, proj, w, h, this.mode === 'globe', [-this.rot[0], -this.rot[1]], this.fast, (this.wxBuf = this.wxBuf || {}));

    const P = (lon, lat) => (this.visible(lon, lat) ? proj([lon, lat]) : null);
    const inView = (p, m = 20) => p && p[0] > -m && p[0] < w + m && p[1] > -m && p[1] < h + m;
    const sel = S.sel;
    const labels = [];

    // AR camera wedge (where the phone is pointing) - links AR with the maps
    if (S.ar && S.ar.active && Number.isFinite(S.ar.az)) {
      const o = S.observer, half = (S.ar.hfov || 60) / 2, len = 1500 * Math.max(0.2, 2 / this.k);
      const pts = [[o.lon, o.lat]];
      for (let a = -half; a <= half; a += half / 6) { const q = destPoint(o.lat, o.lon, S.ar.az + a, len); pts.push([q[1], q[0]]); }
      pts.push([o.lon, o.lat]);
      ctx.beginPath(); path({ type: 'Polygon', coordinates: [pts] });
      ctx.fillStyle = 'rgba(0,229,255,0.10)'; ctx.fill(); ctx.strokeStyle = 'rgba(0,229,255,0.5)'; ctx.lineWidth = 1; ctx.stroke();
    }

    // GodsEye layers (generic engine) + GDACS cyclone cones
    this.drawGeLayers(ctx, path, P, inView, labels);
    if (L.storms && S.storm?.gdacsMap) {
      for (const f of S.storm.gdacsMap.features || []) {
        const gt = f.geometry?.type; if (!gt || gt === 'Point') continue;
        const col = { Red: '#ff4d4f', Orange: '#ff9f1a', Green: '#3ddc84' }[f.properties?.alertlevel] || '#aaa';
        f._geo = f._geo || fixWinding(f.geometry);
        ctx.beginPath(); path(f._geo); ctx.strokeStyle = col; ctx.lineWidth = 1.2;
        if (gt.includes('Polygon')) { ctx.globalAlpha = 0.08; ctx.fillStyle = col; ctx.fill(); ctx.globalAlpha = 1; }
        ctx.stroke();
      }
    }
    // launches (pads) and fireballs (Zenith)
    if (L.launches) for (const l of S.sky?.launches || []) {
      const p = P(l.lon, l.lat); if (!inView(p)) continue;
      ctx.save(); ctx.translate(p[0], p[1]); ctx.fillStyle = '#c084fc'; ctx.beginPath(); ctx.moveTo(0, -8); ctx.lineTo(4, 4); ctx.lineTo(-4, 4); ctx.closePath(); ctx.fill(); ctx.restore();
      this.hits.push({ x: p[0], y: p[1], r: 6, kind: 'launch', id: l.id });
    }
    if (L.fireballs) for (const f of S.sky?.fireballs || []) {
      const p = P(f.lon, f.lat); if (!inView(p)) continue;
      const r = 3 + Math.min(8, Math.log10(1 + (f.impactKt || 0) * 10) * 3);
      ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,214,10,.35)'; ctx.fill(); ctx.strokeStyle = '#ffd60a'; ctx.stroke();
      this.hits.push({ x: p[0], y: p[1], r, kind: 'fireball', id: f.id });
    }

    // quakes
    // your own camera links with a location (always shown; green)
    for (const f of myCamFeeds()) {
      if (!Number.isFinite(f.lat)) continue; const p = P(f.lng, f.lat); if (!inView(p)) continue;
      ctx.fillStyle = '#34d399'; ctx.fillRect(p[0] - 5, p[1] - 3.5, 8, 7); ctx.beginPath(); ctx.moveTo(p[0] + 3, p[1]); ctx.lineTo(p[0] + 7, p[1] - 3.5); ctx.lineTo(p[0] + 7, p[1] + 3.5); ctx.closePath(); ctx.fill();
      this.hits.push({ x: p[0], y: p[1], r: 8, kind: 'mycam', id: f.id });
      if (L.labels && this.k > 20) labels.push({ p, text: String(f.name).slice(0, 22), color: '#34d399', pri: 1 });
    }
    // places: the tapped point (red pin) and nearby results (numbered amber pins) — tap one for its card
    for (const pl of [...(S.data.nearby?.items || []), ...(S.data.places || [])]) {
      const p = P(pl.lon, pl.lat); if (!inView(p)) continue;
      const isSel = sel && sel.kind === 'place' && sel.id === pl.id;
      if (pl.near) {
        ctx.beginPath(); ctx.arc(p[0], p[1] - 10, isSel ? 10 : 8.5, 0, Math.PI * 2); ctx.moveTo(p[0] - 4.5, p[1] - 4); ctx.lineTo(p[0], p[1]); ctx.lineTo(p[0] + 4.5, p[1] - 4);
        ctx.fillStyle = isSel ? '#ffd27a' : '#ffb020'; ctx.fill(); ctx.fillStyle = '#02060b'; ctx.font = 'bold 9.5px Saira Semi Condensed, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(String(pl.n || ''), p[0], p[1] - 6.8); ctx.textAlign = 'left';
        if (L.labels && (this.baseZ || 0) >= 14) labels.push({ p, text: String(pl.name).slice(0, 26), color: '#ffcf70', pri: 2 });
      } else {
        ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(p[0] - 7, p[1] - 14); ctx.arc(p[0], p[1] - 17, 7.5, Math.PI * 0.8, Math.PI * 2.2); ctx.closePath(); ctx.fillStyle = '#ff3b30'; ctx.fill();
        ctx.beginPath(); ctx.arc(p[0], p[1] - 17, 3, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
      }
      this.hits.push({ x: p[0], y: p[1] - 10, r: 9, kind: 'place', id: pl.id });
    }

    if (L.quakes) {
      for (const q of S.data.quakes) {
        const p = P(q.lon, q.lat); if (!inView(p)) continue;
        const r = (2 + Math.max(0, q.mag - 2.5) * 2.2) * S.view.marks, age = (Date.now() - q.time) / 86400e3;
        ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255,140,40,${0.15 + 0.35 * (1 - Math.min(1, age))})`; ctx.fill();
        ctx.strokeStyle = '#ff8c28'; ctx.lineWidth = 1; ctx.stroke();
        this.hits.push({ x: p[0], y: p[1], r, kind: 'quake', id: q.id });
        if (q.mag >= 5.5 && L.labels) labels.push({ p, text: 'M' + q.mag.toFixed(1), color: '#ffb36b' });
      }
    }

    // storms with track + GDACS geometry
    if (L.storms) {
      for (const s of S.data.storms) {
        const isSel = sel && sel.kind === 'storm' && sel.id === s.id;
        ctx.save(); if (s.past && !isSel) ctx.globalAlpha = 0.4; // ended storms: dimmed, labelled, never pulsing
        if (s.forecastGeo && isSel) {
          for (const f of s.forecastGeo.features || []) {
            const gt = f.geometry?.type; if (!gt) continue;
            f._geo = f._geo || fixWinding(f.geometry);
            ctx.beginPath(); path(f._geo);
            if (gt.includes('Polygon')) { ctx.fillStyle = 'rgba(255,59,48,0.10)'; ctx.fill(); ctx.setLineDash([4, 4]); ctx.strokeStyle = 'rgba(255,59,48,0.7)'; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]); }
            else if (gt.includes('Line')) { ctx.setLineDash([6, 4]); ctx.strokeStyle = '#ff6b6b'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]); }
            else { ctx.fillStyle = '#ff6b6b'; ctx.fill(); }
          }
        }
        if (s.track.length > 1) {
          for (let i = 1; i < s.track.length; i++) {
            const a = s.track[i - 1], b = s.track[i];
            ctx.beginPath(); path({ type: 'LineString', coordinates: [[a.lon, a.lat], [b.lon, b.lat]] });
            ctx.strokeStyle = stormColor(b.wind); ctx.lineWidth = isSel ? 3 : 2; ctx.stroke();
          }
          for (const t of s.track) { const p = P(t.lon, t.lat); if (inView(p)) { ctx.beginPath(); ctx.arc(p[0], p[1], isSel ? 3 : 2, 0, Math.PI * 2); ctx.fillStyle = stormColor(t.wind); ctx.fill(); } }
        }
        const p = P(s.lon, s.lat); if (!inView(p)) { ctx.restore(); continue; }
        drawCyclone(ctx, p[0], p[1], isSel ? 13 : 10, s.past ? '#8a9bb0' : stormColor(s.windKts), s.past ? 0 : performance.now());
        ctx.restore();
        this.hits.push({ x: p[0], y: p[1], r: 10, kind: 'storm', id: s.id });
        if (L.labels) labels.push({ p, text: shortStorm(s.name) + (s.past ? ' (ended)' : ''), color: s.past ? '#9fb0c4' : '#ff8a80', pri: s.past ? 7 : 3 });
      }
    }

    // live events board on the map: news diamonds (place guessed from the headline) + rings on critical events
    if (L.events && S.data.events?.length) {
      const seen = new Map();
      for (const ev of S.data.events) {
        if (!Number.isFinite(ev.lat) || (!ev.news && ev.sev < 5) || ev.sev < (S.evFilter?.min || 1) || S.evFilter?.cats?.[ev.cat]) continue;
        const p0 = P(ev.lon, ev.lat); if (!inView(p0, 8)) continue;
        const key = Math.round(p0[0] / 6) + ':' + Math.round(p0[1] / 6), n = seen.get(key) || 0; seen.set(key, n + 1);
        const a = n * 2.4, rr = n ? 7 * Math.sqrt(n) : 0, p = [p0[0] + Math.cos(a) * rr, p0[1] + Math.sin(a) * rr];
        const col = SEV_COL[ev.sev] || '#fff';
        if (ev.news) {
          ctx.save(); ctx.translate(p[0], p[1]); ctx.rotate(Math.PI / 4);
          const z = 3 + ev.sev * 0.7; ctx.fillStyle = col; ctx.globalAlpha = 0.9; ctx.fillRect(-z, -z, z * 2, z * 2);
          ctx.globalAlpha = 1; ctx.strokeStyle = 'rgba(0,0,0,.7)'; ctx.lineWidth = 1; ctx.strokeRect(-z, -z, z * 2, z * 2); ctx.restore();
        }
        if (ev.sev >= 5) { // critical: steady double ring (no animation, so the map only redraws when something changes)
          ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(p[0], p[1], 11, 0, Math.PI * 2); ctx.stroke();
          ctx.globalAlpha = 0.45; ctx.beginPath(); ctx.arc(p[0], p[1], 16, 0, Math.PI * 2); ctx.stroke(); ctx.globalAlpha = 1;
        }
        this.hits.push({ x: p[0], y: p[1], r: 6, kind: 'event', id: ev.id });
        if (L.labels && ev.sev >= 4 && this.k > 1.6) labels.push({ p, text: String(ev.title).slice(0, 34), color: col, pri: ev.sev });
      }
    }

    // aircraft
    if (L.aircraft && S.data.aircraft.length) {
      const list = S.data.aircraft, many = list.length > 2500 && this.k < 4;
      const ff = S.flightFilter;
      for (const a of list) {
        if (ff && a.flightClass && ff[a.flightClass] === false) continue;
        const p = P(a.lon, a.lat); if (!inView(p, 4)) continue;
        if (many) { ctx.fillStyle = a.military ? '#ff4d5e' : a.snap ? 'rgba(255,211,77,0.65)' : '#ffd34d'; ctx.fillRect(p[0] - 0.8, p[1] - 0.8, 1.8, 1.8); }
        else {
          let ang = 0;
          if (a.track !== null) { const q = destPoint(a.lat, a.lon, a.track, 30); const pq = proj([q[1], q[0]]); if (pq) ang = Math.atan2(pq[1] - p[1], pq[0] - p[0]); }
          const emerg = /^7[56]00|^7700$/.test(a.squawk || '');
          const size = (this.k >= 8 ? 24 : this.k >= 3 ? 19 : 15) * S.view.marks;
          drawAircraftIcon(ctx, p[0], p[1], (ang * 180) / Math.PI + 90, a, emerg ? '#ff3df5' : a.military ? '#ff4d5e' : '#ffd34d', size, a.snap ? 0.6 : 1);
          if (emerg) { ctx.beginPath(); ctx.arc(p[0], p[1], size * 0.6, 0, Math.PI * 2); ctx.strokeStyle = '#ff3df5'; ctx.lineWidth = 1.5; ctx.stroke(); }
        }
        this.hits.push({ x: p[0], y: p[1], r: many ? 3 : 6, kind: 'aircraft', id: a.id });
      }
    }

    // drones (Remote ID over Bluetooth LE — Android app); dashed line to the operator / take-off point
    if (L.drones && S.data.drones?.length) {
      for (const d of S.data.drones) {
        const p = P(d.lon, d.lat); if (!inView(p, 6)) continue;
        if (Number.isFinite(d.opLat) && (d.opLat || d.opLon)) {
          const o = P(d.opLon, d.opLat);
          if (o) { ctx.beginPath(); ctx.moveTo(o[0], o[1]); ctx.lineTo(p[0], p[1]); ctx.setLineDash([3, 3]); ctx.strokeStyle = 'rgba(52,211,153,0.7)'; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = '#34d399'; ctx.fillRect(o[0] - 3, o[1] - 3, 6, 6); }
        }
        drawDrone(ctx, p[0], p[1], d.status === 'Emergency' ? '#ff00ff' : '#34d399');
        this.hits.push({ x: p[0], y: p[1], r: 6, kind: 'drone', id: d.id });
        if (L.labels) labels.push({ p, text: d.name, color: '#34d399', pri: 6 });
      }
    }

    // satellites
    if (L.sats && S.data.sats.length) {
      const big = S.data.sats.length > 1500;
      for (const s of S.data.sats) {
        if (s.bad || !Number.isFinite(s.lat)) continue;
        const p = P(s.lon, s.lat); if (!inView(p, 4)) continue;
        const r = (big ? 1.1 : 1.9) * S.view.marks;
        ctx.fillStyle = s.sunlit ? '#e9f6ff' : '#6b7c8f';
        if (big) ctx.fillRect(p[0] - r, p[1] - r, r * 2, r * 2); else { ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2); ctx.fill(); }
        this.hits.push({ x: p[0], y: p[1], r: 3, kind: 'sat', id: s.id });
        if (!big && L.labels && /\b(ISS|TIANHE|CSS|HST)\b/.test(s.name)) labels.push({ p, text: s.name.replace(/\s*\(.*\)/, ''), color: '#bfe7ff', pri: 2 });
      }
    }

    // Sun / Moon sub-points
    if (L.planets) {
      for (const b of S.data.bodies) {
        if (b.id !== 'sun' && b.id !== 'moon') continue;
        const p = P(b.lon, b.lat); if (!inView(p)) continue;
        ctx.beginPath(); ctx.arc(p[0], p[1], b.id === 'sun' ? 7 : 6, 0, Math.PI * 2);
        ctx.fillStyle = b.color; ctx.globalAlpha = 0.9; ctx.fill(); ctx.globalAlpha = 1;
        this.hits.push({ x: p[0], y: p[1], r: 7, kind: 'body', id: b.id });
        if (L.labels) labels.push({ p, text: b.name + ' overhead', color: b.color, pri: 1 });
      }
    }

    // selection extras
    const e = selected();
    if (e && Number.isFinite(e.lat)) {
      if (e.kind === 'sat') {
        if (!this.trackCache || this.trackCache.id !== e.id || Date.now() - this.trackCache.t > 30000) this.trackCache = { id: e.id, t: Date.now(), pts: groundTrack(e, date) };
        const pts = this.trackCache.pts;
        const past = pts.filter((q) => q[2] <= 0).map((q) => [q[0], q[1]]), fut = pts.filter((q) => q[2] >= 0).map((q) => [q[0], q[1]]);
        ctx.beginPath(); path({ type: 'LineString', coordinates: past }); ctx.strokeStyle = 'rgba(191,231,255,0.35)'; ctx.lineWidth = 1.2; ctx.stroke();
        ctx.beginPath(); path({ type: 'LineString', coordinates: fut }); ctx.setLineDash([5, 4]); ctx.strokeStyle = '#bfe7ff'; ctx.stroke(); ctx.setLineDash([]);
        const fr = Math.acos(EARTH_R / (EARTH_R + Math.max(1, e.altKm))) * R2D;
        ctx.beginPath(); path(g.geoCircle().center([e.lon, e.lat]).radius(fr)()); ctx.fillStyle = 'rgba(191,231,255,0.06)'; ctx.fill(); ctx.strokeStyle = 'rgba(191,231,255,0.4)'; ctx.stroke();
      }
      // line from you to the target
      if (e.kind !== 'body' && e.kind !== 'star') {
        ctx.beginPath(); path({ type: 'LineString', coordinates: [[S.observer.lon, S.observer.lat], [e.lon, e.lat]] });
        ctx.setLineDash([2, 4]); ctx.strokeStyle = 'rgba(0,229,255,0.6)'; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
      }
      const p = P(e.lon, e.lat);
      if (p) {
        const t = performance.now() / 400;
        ctx.beginPath(); ctx.arc(p[0], p[1], 12 + Math.sin(t) * 2, 0, Math.PI * 2); ctx.strokeStyle = '#ff3b30'; ctx.lineWidth = 2; ctx.stroke();
        drawBrackets(ctx, p[0], p[1], 18);
        labels.push({ p, text: String(e.name || e.title || e.id).slice(0, 48), color: '#fff', pri: 9, bold: true });
        if (this.drawMs < 25) this.dirty = true; // animate the ring only where redraws are cheap
      }
    }

    // observer
    const op = P(S.observer.lon, S.observer.lat);
    if (op) {
      ctx.beginPath(); ctx.arc(op[0], op[1], 5, 0, Math.PI * 2); ctx.fillStyle = '#00e5ff'; ctx.fill();
      ctx.strokeStyle = '#001f24'; ctx.lineWidth = 2; ctx.stroke();
      ctx.beginPath(); ctx.arc(op[0], op[1], 10, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(0,229,255,0.5)'; ctx.lineWidth = 1; ctx.stroke();
    }

    drawLabels(ctx, labels, w, h);

    // scale bar (a round distance) + map credit
    const kmPerPx = EARTH_R / proj.scale(), raw = kmPerPx * 90, mag = 10 ** Math.floor(Math.log10(raw)), nice = [5, 2, 1].find((x) => x * mag <= raw) * mag, len = nice / kmPerPx;
    const narrow = w < 460, y0 = h - (narrow && B ? 26 : 12);
    ctx.strokeStyle = 'rgba(225,232,240,0.6)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(12.5, y0 - 4); ctx.lineTo(12.5, y0 + 0.5); ctx.lineTo(12.5 + len, y0 + 0.5); ctx.lineTo(12.5 + len, y0 - 4); ctx.stroke();
    ctx.fillStyle = 'rgba(225,232,240,0.75)'; ctx.font = `11px ${FONT}`; ctx.fillText((nice >= 1 ? nice.toLocaleString() + ' km' : Math.round(nice * 1000) + ' m') + (this.mode === 'flat' ? ' at the equator' : ''), 20 + len, y0 + 1);
    if (B) { ctx.font = `10px ${FONT}`; const tw = ctx.measureText(B.attr).width; ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(w - tw - 12, h - 15, tw + 12, 15); ctx.fillStyle = 'rgba(170,180,190,0.85)'; ctx.fillText(B.attr, w - tw - 6, h - 4); }
  }
}

function shortStorm(n) { return String(n || '').replace(/^(Tropical Cyclone|Tropical Storm|Typhoon|Hurricane|Super Typhoon|Cyclone)\s+/i, '').slice(0, 18); }

export function drawCyclone(ctx, x, y, r, color, t) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(-(t / 900) % (Math.PI * 2));
  ctx.strokeStyle = color; ctx.lineWidth = 2.2;
  for (let k = 0; k < 2; k++) { ctx.beginPath(); ctx.arc(0, 0, r, k * Math.PI, k * Math.PI + Math.PI * 0.75); ctx.stroke(); }
  ctx.beginPath(); ctx.arc(0, 0, r * 0.35, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
  ctx.restore();
}
export function drawDrone(ctx, x, y, color) { // quadcopter glyph
  ctx.save(); ctx.translate(x, y); ctx.strokeStyle = color; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(-5, -5); ctx.lineTo(5, 5); ctx.moveTo(5, -5); ctx.lineTo(-5, 5); ctx.stroke();
  for (const [a, b] of [[-5, -5], [5, -5], [-5, 5], [5, 5]]) { ctx.beginPath(); ctx.arc(a, b, 2.6, 0, Math.PI * 2); ctx.stroke(); }
  ctx.restore();
}

export function drawBrackets(ctx, x, y, s) {
  ctx.save(); ctx.strokeStyle = '#ff3b30'; ctx.lineWidth = 1.5; const k = s * 0.45;
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { ctx.beginPath(); ctx.moveTo(x + sx * s, y + sy * (s - k)); ctx.lineTo(x + sx * s, y + sy * s); ctx.lineTo(x + sx * (s - k), y + sy * s); ctx.stroke(); }
  ctx.restore();
}
export function drawLabels(ctx, labels, w, h) {
  labels.sort((a, b) => (b.pri || 0) - (a.pri || 0));
  const boxes = [];
  for (const l of labels) {
    const z = S.view.labels; ctx.font = `${l.bold ? 600 : 500} ${(l.bold ? 13 : 11.5) * z}px ${FONT}`;
    const tw = ctx.measureText(l.text).width, x = l.p[0] + 9, y = l.p[1] - 7;
    const b = [x - 3, y - 11 * z, x + tw + 3, y + 4 * z];
    if (b[2] > w || b[1] < 0) continue;
    if (boxes.some((o) => !(b[2] < o[0] || b[0] > o[2] || b[3] < o[1] || b[1] > o[3]))) continue;
    boxes.push(b);
    ctx.lineJoin = 'round'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.85)'; ctx.strokeText(l.text, x, y); // outline instead of a box: the map stays visible
    ctx.fillStyle = l.color || '#fff'; ctx.fillText(l.text, x, y);
  }
}
export { haversineKm };
