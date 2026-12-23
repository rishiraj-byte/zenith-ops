// WEATHER — wind, pressure, clouds, rain and temperature fields with a 72-hour forecast slider.
// Data: Open-Meteo forecast API (CC BY 4.0), one request for a coarse grid (≤ 120 points) over the map view,
// cached for an hour. A coarse grid shows the large-scale picture (fronts, lows, monsoon flow), not local detail.
import { S, emit } from './store.js';
import { esc, haversineKm, fmtLatLon } from './util.js';
import { getJSON, cacheGet, cachePut } from './net.js';
import { ALL_CITIES } from './ge/constants/cities.js';

const D2R = Math.PI / 180;
const VARS = ['wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m', 'pressure_msl', 'cloud_cover', 'precipitation', 'temperature_2m'];
export const WX_MODES = [['wind', 'Wind'], ['pressure', 'Pressure'], ['clouds', 'Clouds'], ['rain', 'Rain'], ['temp', 'Temp']];
// Open-Meteo's free tier allows 10,000 calls a day for non-commercial use, and a request for many locations is weighted
// like one call per location. A 108-point grid ≈ 108 calls, so Zenith Ops allows itself 40 fresh grids a day (≈ 4,300 calls).
const DAY_BUDGET = 40;
function budget() {
  const d = new Date().toISOString().slice(0, 10); let b = null;
  try { b = JSON.parse(localStorage.getItem('zops.wxBudget') || 'null'); } catch (_) { b = null; }
  return b && b.d === d ? b : { d, n: 0 };
}
S.wx = S.wx || { mode: S.wxMode || null, hour: 0, play: false, grid: null, status: '' };

const wrap = (x) => ((((x + 180) % 360) + 360) % 360) - 180;
let loading = null;

export async function loadWxGrid(b, force = false) {
  const world = b.e - b.w >= 300;
  const s = Math.max(-85, b.s), n = Math.min(85, b.n), w = world ? -180 : b.w, e = world ? 180 : b.e;
  const small = window.matchMedia?.('(max-width: 720px)').matches;
  const nx = world ? 20 : small ? 10 : 12, ny = world ? 9 : small ? 7 : 9;
  const lats = [], lons = [];
  for (let j = 0; j < ny; j++) lats.push(s + ((n - s) * j) / (ny - 1));
  for (let i = 0; i < nx; i++) lons.push(w + ((e - w) * i) / (nx - 1));
  const key = `wx:${s.toFixed(1)},${n.toFixed(1)},${w.toFixed(1)},${e.toFixed(1)},${nx}x${ny}`, N0 = nx * ny;
  if (loading) return loading;
  loading = (async () => {
    try {
      S.wx.status = 'Loading the forecast grid…'; emit('wx');
      let rows = null; const c = !force && (await cacheGet(key));
      if (c && Date.now() - c.t < 3600e3) rows = JSON.parse(c.text);
      if (!rows) {
        const B = budget();
        if (B.n >= DAY_BUDGET) throw new Error(`today's forecast budget is used (${DAY_BUDGET} grids ≈ ${DAY_BUDGET * N0} Open-Meteo calls of the free 10,000/day); cached areas still work`);
        B.n++; try { localStorage.setItem('zops.wxBudget', JSON.stringify(B)); } catch (_) { /* ignore */ }
        const la = [], lo = [];
        for (const y of lats) for (const x of lons) { la.push(y.toFixed(2)); lo.push(wrap(x).toFixed(2)); }
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${la.join(',')}&longitude=${lo.join(',')}&hourly=${VARS.join(',')}&forecast_days=3&timezone=GMT&wind_speed_unit=ms`;
        const j = await getJSON(url, { timeout: 30000 });
        rows = Array.isArray(j) ? j : [j];
        if (j?.error) throw new Error(j.reason || 'Open-Meteo error');
        cachePut(key, JSON.stringify(rows));
      }
      const times = (rows[0]?.hourly?.time || []).map((t) => Date.parse(t + 'Z'));
      const nt = times.length, N = nx * ny, F = () => new Float32Array(nt * N);
      const G = { nx, ny, lats, lons, w, e, s, n, times, u: F(), v: F(), ws: F(), wg: F(), p: F(), c: F(), r: F(), t: F(), t0: Date.now() };
      rows.forEach((row, k) => {
        const H = row.hourly || {};
        for (let ti = 0; ti < nt; ti++) {
          const ix = ti * N + k, sp = H.wind_speed_10m?.[ti] ?? 0, dir = (H.wind_direction_10m?.[ti] ?? 0) * D2R;
          G.ws[ix] = sp; G.u[ix] = -sp * Math.sin(dir); G.v[ix] = -sp * Math.cos(dir); // "from" direction → flow vector
          G.wg[ix] = H.wind_gusts_10m?.[ti] ?? sp; G.p[ix] = H.pressure_msl?.[ti] ?? NaN; G.c[ix] = H.cloud_cover?.[ti] ?? 0;
          G.r[ix] = H.precipitation?.[ti] ?? 0; G.t[ix] = H.temperature_2m?.[ti] ?? NaN;
        }
      });
      S.wx.grid = G; S.wx.bbox = { ...b };
      S.wx.status = `${N} grid points · ${nt} hours · every ${Math.round(haversineKm(lats[0], lons[0], lats[0], lons[1]))} km · Open-Meteo · ${budget().n}/${DAY_BUDGET} fresh grids today`;
      emit('wx'); emit('data', 'wx');
    } catch (e) { S.wx.status = 'Forecast unavailable: ' + e.message; emit('wx'); }
    finally { loading = null; }
  })();
  return loading;
}

// index of the current hour in the grid + slider offset (fractional for smooth playback)
export function wxTime() {
  const G = S.wx.grid; if (!G) return null;
  let i0 = G.times.findIndex((t) => t > Date.now()); i0 = i0 <= 0 ? 0 : i0 - 1;
  const tf = Math.min(G.times.length - 1, i0 + S.wx.hour);
  return { tf, t: G.times[0] + tf * 3600e3, i0 };
}

// bilinear sample of a field at lat/lon (and fractional time)
export function sample(field, lat, lon, tf) {
  const G = S.wx.grid; if (!G) return NaN;
  const span = G.e - G.w, dl = span >= 359 ? wrap(lon - G.w + 180) + 180 : ((lon - G.w) % 360 + 360) % 360;
  const fx = (dl / span) * (G.nx - 1), fy = ((lat - G.s) / (G.n - G.s)) * (G.ny - 1);
  if (fx < 0 || fx > G.nx - 1 || fy < 0 || fy > G.ny - 1) return NaN;
  const x0 = Math.min(G.nx - 2, Math.floor(fx)), y0 = Math.min(G.ny - 2, Math.floor(fy)), ax = fx - x0, ay = fy - y0;
  const N = G.nx * G.ny, A = G[field];
  const at = (ti) => {
    const b0 = ti * N, i = (yy, xx) => A[b0 + yy * G.nx + xx];
    return (i(y0, x0) * (1 - ax) + i(y0, x0 + 1) * ax) * (1 - ay) + (i(y0 + 1, x0) * (1 - ax) + i(y0 + 1, x0 + 1) * ax) * ay;
  };
  const t0 = Math.floor(tf), t1 = Math.min(G.times.length - 1, t0 + 1), k = tf - t0;
  return k > 0 ? at(t0) * (1 - k) + at(t1) * k : at(t0);
}

// bicubic (Catmull-Rom) sample: rounder isobars and a smoother field than bilinear on a coarse grid
const cr = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
export function sampleSmooth(field, lat, lon, tf) {
  const G = S.wx.grid; if (!G) return NaN;
  const span = G.e - G.w, dl = span >= 359 ? wrap(lon - G.w + 180) + 180 : ((lon - G.w) % 360 + 360) % 360;
  const fx = (dl / span) * (G.nx - 1), fy = ((lat - G.s) / (G.n - G.s)) * (G.ny - 1);
  if (fx < 0 || fx > G.nx - 1 || fy < 0 || fy > G.ny - 1) return NaN;
  const x1 = Math.min(G.nx - 2, Math.floor(fx)), y1 = Math.min(G.ny - 2, Math.floor(fy)), tx = fx - x1, ty = fy - y1, N = G.nx * G.ny, A = G[field];
  const cx = (x) => Math.max(0, Math.min(G.nx - 1, x)), cy = (y) => Math.max(0, Math.min(G.ny - 1, y));
  const at = (ti) => {
    const b0 = ti * N, row = (yy) => { const r = cy(yy) * G.nx + b0; return cr(A[r + cx(x1 - 1)], A[r + x1], A[r + x1 + 1], A[r + cx(x1 + 2)], tx); };
    return cr(row(y1 - 1), row(y1), row(y1 + 1), row(y1 + 2), ty);
  };
  const t0 = Math.floor(tf), t1 = Math.min(G.times.length - 1, t0 + 1), k = tf - t0;
  let v = k > 0 ? at(t0) * (1 - k) + at(t1) * k : at(t0);
  if (!Number.isFinite(v)) return sample(field, lat, lon, tf);
  if (field === 'r' || field === 'c' || field === 'ws' || field === 'wg') v = Math.max(0, field === 'c' ? Math.min(100, v) : v);
  return v;
}

const ramp = (stops, v) => {
  if (!(v >= stops[0][0])) return stops[0][1];
  for (let i = 1; i < stops.length; i++) if (v <= stops[i][0]) { const [a, ca] = stops[i - 1], [b, cb] = stops[i], k = (v - a) / (b - a); return ca.map((x, j) => Math.round(x + (cb[j] - x) * k)); }
  return stops[stops.length - 1][1];
};
const TEMP = [[-30, [80, 0, 160]], [-10, [40, 90, 255]], [0, [70, 200, 255]], [10, [90, 230, 140]], [20, [250, 230, 80]], [30, [255, 140, 40]], [40, [230, 30, 30]], [50, [140, 0, 30]]];
const WIND = [[0, [40, 120, 200]], [5, [60, 200, 200]], [10, [90, 230, 120]], [15, [240, 230, 60]], [20, [255, 140, 40]], [28, [240, 40, 60]], [40, [200, 0, 160]]];
export const LEGENDS = {
  wind: { unit: 'm/s', stops: WIND }, temp: { unit: '°C', stops: TEMP },
  rain: { unit: 'mm/h', stops: [[0.1, [120, 180, 255]], [1, [60, 120, 255]], [4, [40, 220, 120]], [10, [250, 200, 40]], [25, [240, 40, 60]]] },
  clouds: { unit: '% cover', stops: [[0, [200, 210, 220]], [100, [250, 252, 255]]] },
  pressure: { unit: 'hPa', stops: [[980, [130, 60, 220]], [1000, [60, 140, 255]], [1013, [90, 200, 200]], [1025, [240, 200, 80]], [1040, [240, 90, 40]]] },
};

// field raster + isobars for a map view (called from MapView.draw with its projection)
export function drawWx(ctx, proj, w, h, isGlobe, center, coarse = false, buf = {}) {
  const mode = S.wx.mode, G = S.wx.grid, T = wxTime(); if (!mode || !G || !T) return;
  const step = (window.matchMedia?.('(max-width: 720px)').matches ? 14 : 10) * (coarse ? 2 : 1), g = window.d3;
  const cols = Math.ceil(w / step), rows = Math.ceil(h / step);
  // one small buffer per map view (globe and flat map no longer fight over one canvas, resizing it every frame)
  const off = buf.cv || (buf.cv = document.createElement('canvas'));
  if (off.width !== cols || off.height !== rows) { off.width = cols; off.height = rows; buf.img = null; }
  const octx = off.getContext('2d');
  if (!buf.img) buf.img = octx.createImageData(cols, rows);
  const img = buf.img, D = img.data; D.fill(0);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const ll = proj.invert([(i + 0.5) * step, (j + 0.5) * step]); if (!ll || !Number.isFinite(ll[0])) continue;
      if (isGlobe && g.geoDistance(ll, center) > Math.PI / 2 - 0.02) continue;
      const lon = ll[0], lat = ll[1];
      let col = null, a = 0;
      if (mode === 'clouds') { const v = sampleSmooth('c', lat, lon, T.tf); if (v > 8) { col = [235, 240, 248]; a = Math.min(0.62, (v / 100) * 0.62); } }
      else if (mode === 'rain') { const v = sampleSmooth('r', lat, lon, T.tf); if (v >= 0.1) { col = ramp(LEGENDS.rain.stops, v); a = Math.min(0.62, 0.3 + v / 40); } }
      else if (mode === 'temp') { const v = sampleSmooth('t', lat, lon, T.tf); if (Number.isFinite(v)) { col = ramp(TEMP, v); a = 0.4; } }
      else if (mode === 'wind') { const v = sampleSmooth('ws', lat, lon, T.tf); if (Number.isFinite(v)) { col = ramp(WIND, v); a = 0.3; } }
      else if (mode === 'pressure') { const v = sampleSmooth('p', lat, lon, T.tf); if (Number.isFinite(v)) { col = ramp(LEGENDS.pressure.stops, v); a = 0.24; } }
      if (col) { const k = (j * cols + i) * 4; D[k] = col[0]; D[k + 1] = col[1]; D[k + 2] = col[2]; D[k + 3] = Math.round(a * 255); }
    }
  }
  octx.putImageData(img, 0, 0);
  ctx.save(); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(off, 0, 0, cols * step, rows * step); ctx.restore();
  if (mode === 'pressure') drawIsobars(ctx, proj, T.tf, isGlobe, center);
}

function drawIsobars(ctx, proj, tf, isGlobe, center) {
  const G = S.wx.grid, g = window.d3, N = G.nx * G.ny, fine = 5; // refine the grid 5× with bicubic sampling for round isobars
  const nx = (G.nx - 1) * fine + 1, ny = (G.ny - 1) * fine + 1, vals = new Float32Array(nx * ny);
  const lonAt = (i) => G.w + ((G.e - G.w) * i) / (nx - 1), latAt = (j) => G.s + ((G.n - G.s) * j) / (ny - 1);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) vals[j * nx + i] = sampleSmooth('p', latAt(j), wrap(lonAt(i)), tf);
  let lo = Infinity, hi = -Infinity; for (const v of vals) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  const P = (lon, lat) => { if (isGlobe && g.geoDistance([lon, lat], center) > Math.PI / 2) return null; return proj([lon, lat]); };
  ctx.lineWidth = 1.1;
  for (let lev = Math.ceil(lo / 4) * 4; lev <= hi; lev += 4) {
    ctx.strokeStyle = lev % 8 === 0 ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.4)'; ctx.beginPath();
    let labelAt = null;
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) { // marching squares
      const a = vals[j * nx + i], b = vals[j * nx + i + 1], c = vals[(j + 1) * nx + i + 1], d = vals[(j + 1) * nx + i];
      if (![a, b, c, d].every(Number.isFinite)) continue;
      const pts = [];
      const edge = (v1, v2, x1, y1, x2, y2) => { if ((v1 < lev) !== (v2 < lev)) { const k = (lev - v1) / (v2 - v1); pts.push([x1 + (x2 - x1) * k, y1 + (y2 - y1) * k]); } };
      edge(a, b, i, j, i + 1, j); edge(b, c, i + 1, j, i + 1, j + 1); edge(c, d, i + 1, j + 1, i, j + 1); edge(d, a, i, j + 1, i, j);
      for (let q = 0; q + 1 < pts.length; q += 2) {
        const p1 = P(wrap(lonAt(pts[q][0])), latAt(pts[q][1])), p2 = P(wrap(lonAt(pts[q + 1][0])), latAt(pts[q + 1][1]));
        if (p1 && p2 && Math.abs(p1[0] - p2[0]) < 200) { ctx.moveTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]); if (!labelAt) labelAt = p1; }
      }
    }
    ctx.stroke();
    if (labelAt) { ctx.font = '10px Saira Semi Condensed, system-ui, sans-serif'; ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.fillText(String(lev), labelAt[0] + 3, labelAt[1] - 3); }
  }
  // highs and lows on the original grid
  ctx.font = '700 15px Saira Semi Condensed, system-ui, sans-serif'; ctx.textAlign = 'center';
  for (let j = 1; j < G.ny - 1; j++) for (let i = 1; i < G.nx - 1; i++) {
    const v = G.p[Math.floor(tf) * N + j * G.nx + i]; if (!Number.isFinite(v)) continue;
    let max = true, min = true;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { if (!di && !dj) continue; const o = G.p[Math.floor(tf) * N + (j + dj) * G.nx + i + di]; if (o >= v) max = false; if (o <= v) min = false; }
    if (!max && !min) continue;
    const p = P(wrap(G.lons[i]), G.lats[j]); if (!p) continue;
    ctx.fillStyle = max ? '#5ab0ff' : '#ff5a6e'; ctx.fillText(max ? 'H' : 'L', p[0], p[1]);
    ctx.font = '10px Saira Semi Condensed, system-ui, sans-serif'; ctx.fillText(Math.round(v), p[0], p[1] + 12); ctx.font = '700 15px Saira Semi Condensed, system-ui, sans-serif';
  }
  ctx.textAlign = 'left';
}

// animated wind particles on their own canvas above a map view
export class WindLayer {
  constructor(view) { this.view = view; this.cv = document.createElement('canvas'); this.cv.className = 'view-canvas wx-wind'; this.cv.style.pointerEvents = 'none'; view.host.appendChild(this.cv); this.ctx = this.cv.getContext('2d'); this.parts = []; this.sig = ''; this.last = 0; }
  destroy() { this.cv.remove(); }
  frame(now) {
    const v = this.view, on = S.wx.mode === 'wind' && S.wx.grid;
    if (!on) { if (this.parts.length) { this.parts = []; this.ctx.clearRect(0, 0, this.cv.width, this.cv.height); } return; }
    const small = window.matchMedia?.('(max-width: 720px)').matches, gap = small ? 50 : 33;
    if (now - this.last < gap) return;
    const dt = Math.min(0.1, (now - (this.last || now)) / 1000); this.last = now;
    const w = v.w, h = v.h, dpr = 1;
    if (this.cv.width !== w || this.cv.height !== h) { this.cv.width = w; this.cv.height = h; this.cv.style.width = w + 'px'; this.cv.style.height = h + 'px'; }
    const proj = v.projection(), T = wxTime(); if (!T) return;
    const sig = [v.k.toFixed(3), (v.rot || []).join(), v.cLat, v.cLon, w, h, S.wx.hour].join('|');
    const ctx = this.ctx, g = window.d3, globe = v.mode === 'globe', center = globe ? [-v.rot[0], -v.rot[1]] : null;
    if (sig !== this.sig) { this.sig = sig; ctx.clearRect(0, 0, w, h); this.parts = []; }
    const want = small ? 450 : 1300;
    const spawn = () => { for (let tries = 0; tries < 6; tries++) { const ll = proj.invert([Math.random() * w, Math.random() * h]); if (ll && Number.isFinite(ll[0]) && (!globe || g.geoDistance(ll, center) < 1.45)) return { lon: ll[0], lat: ll[1], age: Math.random() * 60 }; } return null; };
    while (this.parts.length < want) { const p = spawn(); if (!p) break; this.parts.push(p); }
    ctx.globalCompositeOperation = 'destination-in'; ctx.fillStyle = 'rgba(0,0,0,0.9)'; ctx.fillRect(0, 0, w, h); ctx.globalCompositeOperation = 'source-over';
    const pxPerDeg = ((globe ? (Math.min(w, h) / 2) * 0.92 : w / (2 * Math.PI)) * v.k * Math.PI) / 180;
    const speedPx = 28 / Math.max(0.02, pxPerDeg); // degrees per second for a 10 m/s wind ≈ 28 px/s
    ctx.lineWidth = 1.3;
    for (let i = 0; i < this.parts.length; i++) {
      const p = this.parts[i];
      const u = sample('u', p.lat, p.lon, T.tf), vv = sample('v', p.lat, p.lon, T.tf);
      if (!Number.isFinite(u) || p.age > 80) { this.parts[i] = spawn() || p; continue; }
      const a = proj([p.lon, p.lat]);
      p.lon = wrap(p.lon + ((u / 10) * speedPx * dt) / Math.max(0.2, Math.cos(p.lat * D2R))); p.lat += (vv / 10) * speedPx * dt; p.age++;
      const b = proj([p.lon, p.lat]);
      if (!a || !b || Math.abs(a[0] - b[0]) > 40 || (globe && g.geoDistance([p.lon, p.lat], center) > 1.5)) { this.parts[i] = spawn() || p; continue; }
      const c = ramp(WIND, Math.hypot(u, vv)); ctx.strokeStyle = `rgba(${c[0]},${c[1]},${c[2]},0.9)`;
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    }
  }
}

// forecast scan: the strongest weather coming to this area in the next 72 h
export function severeAhead() {
  const G = S.wx.grid; if (!G) return [];
  const N = G.nx * G.ny, out = [], i0 = wxTime().i0;
  const near = (lat, lon) => { let best = null, bd = 1e9; for (const c of ALL_CITIES) { const d = haversineKm(lat, lon, c.latitude, c.longitude); if (d < bd) { bd = d; best = c; } } return best && bd < 400 ? `${best.name} (${Math.round(bd)} km)` : fmtLatLon(lat, lon); };
  const rules = [['wg', (v) => v >= 20, 'Damaging wind gusts', (v) => `${Math.round(v * 3.6)} km/h gusts`, (v) => (v >= 33 ? 5 : v >= 25 ? 4 : 3)],
    ['r', (v) => v >= 8, 'Heavy rain', (v) => `${v.toFixed(1)} mm/h`, (v) => (v >= 25 ? 5 : v >= 15 ? 4 : 3)],
    ['p', (v) => v <= 990, 'Deep low pressure', (v) => `${Math.round(v)} hPa`, (v) => (v <= 970 ? 5 : v <= 980 ? 4 : 3)],
    ['t', (v) => v >= 40, 'Extreme heat', (v) => `${v.toFixed(0)} °C`, (v) => (v >= 45 ? 5 : 4)],
    ['t', (v) => v <= -25, 'Extreme cold', (v) => `${v.toFixed(0)} °C`, () => 4]];
  for (const [f, test, title, fmt, sev] of rules) {
    for (let k = 0; k < N; k++) {
      let best = null;
      for (let ti = i0; ti < G.times.length; ti++) { const v = G[f][ti * N + k]; if (Number.isFinite(v) && test(v) && (!best || (f === 'p' || title === 'Extreme cold' ? v < best.v : v > best.v))) best = { v, ti }; }
      if (best) { const lat = G.lats[Math.floor(k / G.nx)], lon = wrap(G.lons[k % G.nx]); out.push({ title, value: fmt(best.v), sev: sev(best.v), t: G.times[best.ti], hour: best.ti - i0, lat, lon, where: near(lat, lon) }); }
    }
  }
  out.sort((a, b) => b.sev - a.sev || a.t - b.t);
  const kept = [], my = (G.s + G.n) / 2, gap = Math.max(haversineKm(my, G.lons[0], my, G.lons[1]), haversineKm(G.lats[0], G.lons[0], G.lats[1], G.lons[0]));
  const R = Math.max(600, gap * 1.6); // one entry per hazard per neighbourhood of the grid
  for (const a of out) if (!kept.some((k) => k.title === a.title && haversineKm(k.lat, k.lon, a.lat, a.lon) < R)) kept.push(a);
  return kept.slice(0, 18);
}

export function renderWx(el) {
  const T = wxTime(), G = S.wx.grid, m = S.wx.mode;
  const when = T ? new Date(T.t) : null;
  const leg = m && LEGENDS[m] ? `<div class="wx-legend"><span>${LEGENDS[m].stops.map(([v, c]) => `<i style="background:rgb(${c.join(',')})" title="${v} ${LEGENDS[m].unit}"></i>`).join('')}</span><small>${LEGENDS[m].stops[0][0]} → ${LEGENDS[m].stops[LEGENDS[m].stops.length - 1][0]} ${LEGENDS[m].unit}</small></div>` : '';
  const ahead = severeAhead();
  el.innerHTML = `<div class="seg wx-modes"><button data-wx="off" class="${m ? '' : 'on'}">Off</button>${WX_MODES.map(([k, t]) => `<button data-wx="${k}" class="${m === k ? 'on' : ''}">${t}</button>`).join('')}</div>
    <div class="wx-time"><button data-wxplay title="Play the forecast">${S.wx.play ? '❚❚' : '▶'}</button><input id="wxHour" type="range" min="0" max="${G ? Math.max(0, G.times.length - 1 - (T?.i0 || 0)) : 71}" value="${S.wx.hour}"><b class="num">${S.wx.hour ? '+' + S.wx.hour + ' h' : 'Now'}</b></div>
    <div class="hint">${when ? when.toUTCString().replace(':00 GMT', ' UTC') : 'Pick a field to load the forecast for the map view.'}</div>${leg}
    <div class="dim">${esc(S.wx.status || '')}</div>
    <div class="seg"><button data-wxload>Reload for this map view</button></div>
    <div class="dh sm">Coming up in this area · next 72 h</div>
    ${G ? (ahead.length ? ahead.map((a) => `<button class="li ev" data-wxgo="${a.hour}" data-lat="${a.lat}" data-lon="${a.lon}"><i class="sevdot s${a.sev}"></i>${esc(a.title)} · ${esc(a.value)}<small>${a.hour <= 0 ? 'now' : 'in ' + a.hour + ' h'} · ${esc(a.where)}</small></button>`).join('') : '<div class="hint">No damaging wind, heavy rain, deep lows or extreme temperatures in the forecast for this area.</div>') : '<div class="hint">Load a field first.</div>'}
    <div class="hint">Forecast data: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0). Coarse grid; for warnings, follow your national weather service.</div>`;
}
