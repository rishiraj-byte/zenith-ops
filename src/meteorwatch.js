// Meteor Watch (EXPERIMENTAL) — Zenith AR feature rebuilt for Zenith Ops.
// Frame-differences the AR camera at ~10 fps, finds short elongated brightenings (streaks),
// back-projects their end points onto the sky with the AR camera model and tests each active
// IMO shower radiant: a member's path, extended backwards, passes near its radiant.
// LIMITS: phone cameras are insensitive at night; only bright meteors (~mag 0 or brighter) are
// likely to register. Sky positions are only as good as the AR alignment (compass + FOV setting).
import { S, emit } from './store.js';
import { D2R, R2D } from './util.js';

const W = 320;                 // analysis width (px)
const nrm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const enu = (az, el) => { const a = az * D2R, e = el * D2R; return [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)]; };
const angDeg = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b)))) * R2D;
const toAzEl = (v) => ({ az: ((Math.atan2(v[0], v[1]) * R2D) + 360) % 360, el: Math.asin(Math.max(-1, Math.min(1, v[2]))) * R2D });

// Streak finder on a positive frame difference. Exported for tests.
export function findStreak(cur, prev, w, h, opts = {}) {
  const n = w * h; let sum = 0;
  for (let i = 0; i < n; i++) { const d = cur[i] - prev[i]; if (d > 0) sum += d; }
  const mean = sum / n;
  if (mean > (opts.moveMean || 6)) return { moving: true, mean };      // whole image brightened: exposure jump / camera moved
  const thr = Math.max(opts.minThr || 26, mean * 6 + 16);
  const mask = new Uint8Array(n); let cnt = 0;
  for (let i = 0; i < n; i++) if (cur[i] - prev[i] > thr) { mask[i] = 1; cnt++; }
  if (cnt > n * 0.02) return { moving: true, count: cnt };   // camera moved or exposure jumped
  if (cnt < 6) return null;
  // drop isolated pixels (twinkle / sensor noise): keep pixels with ≥ 2 lit neighbours
  const xs = [], ys = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x; if (!mask[i]) continue;
    const nb = mask[i - 1] + mask[i + 1] + mask[i - w] + mask[i + w] + mask[i - w - 1] + mask[i - w + 1] + mask[i + w - 1] + mask[i + w + 1];
    if (nb >= 2) { xs.push(x); ys.push(y); }
  }
  if (xs.length < 6) return null;
  let mx = 0, my = 0; for (let k = 0; k < xs.length; k++) { mx += xs[k]; my += ys[k]; } mx /= xs.length; my /= xs.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (let k = 0; k < xs.length; k++) { const dx = xs[k] - mx, dy = ys[k] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
  sxx /= xs.length; syy /= xs.length; sxy /= xs.length;
  const tr = sxx + syy, det = sxx * syy - sxy * sxy, disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc, l2 = Math.max(0.25, tr / 2 - disc);
  const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(ang), uy = Math.sin(ang);
  let tmin = Infinity, tmax = -Infinity;
  for (let k = 0; k < xs.length; k++) { const t = (xs[k] - mx) * ux + (ys[k] - my) * uy; if (t < tmin) tmin = t; if (t > tmax) tmax = t; }
  const len = tmax - tmin, elong = Math.sqrt(l1 / l2);
  const ok = len >= (opts.minLen || 10) && elong >= (opts.minElong || 4.5);
  return { ok, len, elong, n: xs.length, cx: mx, cy: my, ux, uy, p1: [mx + ux * tmin, my + uy * tmin], p2: [mx + ux * tmax, my + uy * tmax] };
}

// Which active shower (if any) a sky path belongs to. a → b is the direction of travel when known.
export function classifyPath(a, b, showers, knownDirection) {
  const n = nrm(cross(a, b)); let best = null;
  for (const sh of showers || []) {
    if (!Number.isFinite(sh.az)) continue;
    const r = enu(sh.az, sh.el);
    const off = Math.asin(Math.min(1, Math.abs(dot(n, r)))) * R2D;          // radiant ↔ path great circle
    const orders = knownDirection ? [[a, b]] : [[a, b], [b, a]];
    for (const [s, e] of orders) {
      if (!(angDeg(r, s) < angDeg(r, e))) continue;                           // must travel away from the radiant
      if (angDeg(r, s) > 100) continue;
      if (off < 8 && (!best || off < best.off)) best = { code: sh.code, name: sh.name, off, start: s, end: e };
    }
  }
  return best;
}

export class MeteorWatch {
  constructor(ar) {
    this.ar = ar; this.on = false; this.prev = null; this.event = null; this.lastMove = 0;
    this.cv = document.createElement('canvas'); this.ctx = this.cv.getContext('2d', { willReadFrequently: true });
    S.meteorLog = S.meteorLog || [];
    try { if (!S.meteorLog.length) S.meteorLog = JSON.parse(localStorage.getItem('zops.meteorlog') || '[]'); } catch (_) { /* ignore */ }
  }
  start() { if (this.on) return; this.on = true; this.prev = null; this.timer = setInterval(() => this.step(), 100); S.meteorWatch = { on: true, frames: 0, moving: false }; emit('meteorwatch'); }
  stop() { this.on = false; clearInterval(this.timer); this.prev = null; S.meteorWatch = { on: false }; emit('meteorwatch'); }

  // analysis px → screen px (video is drawn with object-fit: cover)
  toScreen(p, H) {
    const v = this.ar.video, vw = v.videoWidth, vh = v.videoHeight, w = this.ar.w, h = this.ar.h;
    const sc = Math.max(w / vw, h / vh), ox = (w - vw * sc) / 2, oy = (h - vh * sc) / 2;
    return [ox + (p[0] * vw / W) * sc, oy + (p[1] * vh / H) * sc];
  }
  // screen px → sky direction (ENU) with the current AR camera model
  toSky(x, y) {
    const { B } = this.ar.look(), h = this.ar.h, w = this.ar.w;
    const f = h / 2 / Math.tan((S.fovV * D2R) / 2);
    const dx = (x - w / 2) / f, dy = (y - h / 2) / f;
    return nrm([B.F[0] + dx * B.R[0] - dy * B.U[0], B.F[1] + dx * B.R[1] - dy * B.U[1], B.F[2] + dx * B.R[2] - dy * B.U[2]]);
  }

  step() {
    const v = this.ar.video; if (!this.on || !v || !v.videoWidth || v.readyState < 2) return;
    const H = Math.max(2, Math.round((W * v.videoHeight) / v.videoWidth));
    if (this.cv.width !== W || this.cv.height !== H) { this.cv.width = W; this.cv.height = H; this.prev = null; }
    this.ctx.drawImage(v, 0, 0, W, H);
    const px = this.ctx.getImageData(0, 0, W, H).data, g = new Uint8Array(W * H);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8;
    const prev = this.prev; this.prev = g;
    S.meteorWatch.frames++;
    if (!prev) return;
    const r = findStreak(g, prev, W, H);
    const now = performance.now();
    if (r?.moving) { this.lastMove = now; S.meteorWatch.moving = true; return; }
    S.meteorWatch.moving = now - this.lastMove < 1500;
    if (S.meteorWatch.moving) return;                        // wait until the phone is still
    if (r && r.ok) {
      const seg = { t: now, p1: this.toScreen(r.p1, H), p2: this.toScreen(r.p2, H), c: this.toScreen([r.cx, r.cy], H), elong: r.elong };
      const ev = this.event;
      if (ev && now - ev.last < 450) { ev.segs.push(seg); ev.last = now; }
      else { if (ev) this.finish(ev); this.event = { t0: now, last: now, segs: [seg], wall: Date.now(), thumb: this.thumb(r, H) }; }
    } else if (this.event && now - this.event.last > 450) { this.finish(this.event); this.event = null; }
  }

  thumb(r, H) {
    try {
      const c = document.createElement('canvas'); c.width = 160; c.height = 90;
      const cx = Math.min(Math.max(r.cx - 80, 0), W - 160), cy = Math.min(Math.max(r.cy - 45, 0), H - 90);
      c.getContext('2d').drawImage(this.cv, cx, cy, 160, 90, 0, 0, 160, 90);
      return c.toDataURL('image/jpeg', 0.7);
    } catch (_) { return null; }
  }

  finish(ev) {
    const dur = ev.last - ev.t0;
    if (dur > 3000) return;                                   // slow movers: aircraft, satellites, clouds
    const pts = ev.segs.flatMap((s) => [s.p1, s.p2]);
    const s0 = ev.segs[0], dx = s0.p2[0] - s0.p1[0], dy = s0.p2[1] - s0.p1[1], L = Math.hypot(dx, dy) || 1, ux = dx / L, uy = dy / L;
    let tmin = Infinity, tmax = -Infinity, pmin = null, pmax = null;
    for (const p of pts) { const t = (p[0] - s0.c[0]) * ux + (p[1] - s0.c[1]) * uy; if (t < tmin) { tmin = t; pmin = p; } if (t > tmax) { tmax = t; pmax = p; } }
    let a = pmin, b = pmax, known = false;
    if (ev.segs.length >= 2) { // travel direction from the first to the last segment centre
      const last = ev.segs[ev.segs.length - 1], mv = (last.c[0] - s0.c[0]) * ux + (last.c[1] - s0.c[1]) * uy;
      if (Math.abs(mv) > 2) { known = true; if (mv < 0) [a, b] = [b, a]; }
    }
    const va = this.toSky(a[0], a[1]), vb = this.toSky(b[0], b[1]);
    const lenDeg = angDeg(va, vb);
    if (lenDeg < 1) return;
    const sh = classifyPath(va, vb, S.meteors?.active || [], known);
    const A = toAzEl(sh ? sh.start : va), Bp = toAzEl(sh ? sh.end : vb);
    const det = { id: 'mw' + ev.wall, t: ev.wall, durMs: Math.round(dur) + 100, frames: ev.segs.length, lenDeg, from: A, to: Bp, direction: known || !!sh,
      shower: sh ? sh.code : 'SPO', showerName: sh ? sh.name : 'sporadic (no active radiant fits)', offDeg: sh ? sh.off : null,
      screen: [a, b], thumb: ev.thumb, aligned: !!this.ar.useSensor() };
    S.meteorLog.unshift(det); S.meteorLog.length = Math.min(S.meteorLog.length, 100);
    try { localStorage.setItem('zops.meteorlog', JSON.stringify(S.meteorLog.slice(0, 50).map(({ thumb, ...x }) => x))); } catch (_) { /* full */ }
    this.flash = { det, t: performance.now() };
    emit('meteor', det);
  }

  // overlay for the AR canvas
  draw(ctx, w, h) {
    if (!this.on) return;
    const f = this.flash;
    if (f && performance.now() - f.t < 4000) {
      const [a, b] = f.det.screen, al = 1 - (performance.now() - f.t) / 4000;
      ctx.strokeStyle = `rgba(125,211,252,${al})`; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
      ctx.fillStyle = `rgba(255,255,255,${al})`; ctx.font = '600 12px Saira Semi Condensed, system-ui, sans-serif';
      ctx.fillText(`☄ ${f.det.shower} ${f.det.lenDeg.toFixed(1)}°`, b[0] + 6, b[1] - 6);
    }
    const st = S.meteorWatch || {};
    ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fillRect(8, h - 46, 250, 22);
    ctx.fillStyle = st.moving ? '#ffb74d' : '#7dd3fc'; ctx.font = '600 11px Saira Semi Condensed, system-ui, sans-serif';
    ctx.fillText(`☄ METEOR WATCH (EXPERIMENTAL) · ${st.moving ? 'HOLD STILL' : 'watching'} · ${S.meteorLog.length} logged`, 14, h - 31);
  }
}
