// AR sky view. Sensor mode (phone): camera + absolute device orientation.
// Touch mode (PC / no compass): drag to look around, pinch/scroll to zoom.
import { S, on, select, selected, emit, saveSettings } from './store.js';
import { D2R, R2D, clamp, norm360, norm180, bearingDeg, haversineKm, compass, destPoint, lookAngles } from './util.js';
import { drawAircraftIcon } from './planes.js';
import { starHor } from './sky.js';
import { drawBrackets, drawLabels, drawCyclone, stormColor, drawDrone } from './mapview.js';

const enu = (az, el) => { const a = az * D2R, e = el * D2R; return [Math.sin(a) * Math.cos(e), Math.cos(a) * Math.cos(e), Math.sin(e)]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const nrm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const rotU = (v, deg) => { const t = deg * D2R, c = Math.cos(t), s = Math.sin(t); return [v[0] * c + v[1] * s, -v[0] * s + v[1] * c, v[2]]; };

function bvColor(bv) {
  if (!Number.isFinite(bv)) return '#ffffff';
  if (bv < 0) return '#aac8ff'; if (bv < 0.3) return '#d6e4ff'; if (bv < 0.6) return '#fbf8ff';
  if (bv < 0.9) return '#fff1d6'; if (bv < 1.3) return '#ffd9a8'; return '#ffbf86';
}

export class ARView {
  constructor(host) {
    this.host = host;
    this.video = document.createElement('video');
    Object.assign(this.video, { autoplay: true, muted: true, playsInline: true });
    this.video.setAttribute('playsinline', '');
    this.video.className = 'ar-video';
    host.appendChild(this.video);
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'view-canvas';
    host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.az = 180; this.alt = 25; // touch-mode look direction
    this.basis = null; this.sensor = false; this.lastSensor = 0;
    this.hits = []; this.dirty = true; this.last = 0; this.zoom = 1;
    this.pointers = new Map();
    S.ar = { active: true, az: this.az, alt: this.alt, hfov: 60 };
    this.resize();
    this.bindTouch();
    this.onOri = (e) => this.orientation(e);
    if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', this.onOri);
    else window.addEventListener('deviceorientation', this.onOri);
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host);
    this.offs = [on('sel', () => (this.dirty = true)), on('settings', () => (this.dirty = true)), on('data', () => (this.dirty = true))];
  }

  destroy() {
    this.offs.forEach((f) => f());
    window.removeEventListener('deviceorientationabsolute', this.onOri);
    window.removeEventListener('deviceorientation', this.onOri);
    this.meteor?.stop(); this.stopCamera(); this.ro.disconnect(); this.canvas.remove(); this.video.remove();
    S.ar = { active: false };
  }

  resize() {
    const r = this.host.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, S.lowPower ? 1 : 2);
    this.w = Math.max(50, r.width); this.h = Math.max(50, r.height); this.dpr = dpr;
    this.canvas.width = Math.round(this.w * dpr); this.canvas.height = Math.round(this.h * dpr);
    this.canvas.style.width = this.w + 'px'; this.canvas.style.height = this.h + 'px';
    this.dirty = true;
  }

  async startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera API not available (needs https or the app)');
    this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    this.video.srcObject = this.stream;
    this.host.classList.add('cam-on');
    this.dirty = true;
  }
  stopCamera() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null; this.video.srcObject = null; this.host.classList.remove('cam-on');
  }
  get cameraOn() { return !!this.stream; }

  orientation(e) {
    if (e.alpha === null || e.beta === null) return;
    const absolute = e.type === 'deviceorientationabsolute' || e.absolute === true;
    if (!absolute && !S.ar.allowRelative) { S.ar.noCompass = true; return; }
    const a = e.alpha * D2R, b = e.beta * D2R, g = e.gamma * D2R;
    const cA = Math.cos(a), sA = Math.sin(a), cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);
    // W3C: R = Rz(alpha) Rx(beta) Ry(gamma); columns = device x, y, z axes in East-North-Up
    const X = [cA * cG - sA * sB * sG, sA * cG + cA * sB * sG, -cB * sG];
    const Y = [-sA * cB, cA * cB, sB];
    const Z = [cA * sG + sA * sB * cG, sA * sG - cA * sB * cG, cB * cG];
    const th = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * D2R;
    const c = Math.cos(th), s = Math.sin(th);
    const right = [c * X[0] - s * Y[0], c * X[1] - s * Y[1], c * X[2] - s * Y[2]];
    const up = [s * X[0] + c * Y[0], s * X[1] + c * Y[1], s * X[2] + c * Y[2]];
    const fwd = [-Z[0], -Z[1], -Z[2]];
    const k = 0.25;
    const nv = { right, up, fwd };
    if (!this.raw) this.raw = nv;
    else for (const key of Object.keys(nv)) this.raw[key] = this.raw[key].map((v, i) => v + (nv[key][i] - v) * k);
    const F = nrm(this.raw.fwd), R = nrm(cross(F, this.raw.up)), U = cross(R, F);
    this.basis = { F: rotU(F, S.headingOffset), R: rotU(R, S.headingOffset), U: rotU(U, S.headingOffset) };
    this.sensor = true; this.lastSensor = performance.now(); S.ar.noCompass = false;
    this.dirty = true;
  }

  touchBasis() {
    const F = enu(this.az, this.alt), a = this.az * D2R;
    const R = [Math.cos(a), -Math.sin(a), 0];
    return { F, R, U: cross(R, F) };
  }

  bindTouch() {
    const c = this.canvas; c.style.touchAction = 'none';
    let down = null, pinch = null;
    c.addEventListener('pointerdown', (ev) => {
      c.setPointerCapture(ev.pointerId); this.pointers.set(ev.pointerId, { x: ev.offsetX, y: ev.offsetY });
      if (this.pointers.size === 1) down = { x: ev.offsetX, y: ev.offsetY, t: performance.now(), moved: false };
      else if (this.pointers.size === 2) { const [p, q] = [...this.pointers.values()]; pinch = { d: Math.hypot(p.x - q.x, p.y - q.y), f: S.fovV, z: this.zoom }; down = null; }
    });
    c.addEventListener('pointermove', (ev) => {
      const p = this.pointers.get(ev.pointerId); if (!p) return;
      const dx = ev.offsetX - p.x, dy = ev.offsetY - p.y; p.x = ev.offsetX; p.y = ev.offsetY;
      if (pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()], k = pinch.d / Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        if ((S.arMode || 'camera') === 'camera') this.setFov(pinch.f * k); else { this.zoom = clamp(pinch.z / k, 1, 8); this.dirty = true; }
        return;
      }
      if (!down) return;
      if (Math.abs(ev.offsetX - down.x) + Math.abs(ev.offsetY - down.y) > 6) down.moved = true;
      if (down.moved && !this.useSensor()) {
        const m = S.arMode || 'camera';
        const degPerPx = m === 'pano' ? (this.panoSpan || 360) / this.w : m === 'fisheye' ? 180 / (Math.min(this.w, this.h) * this.zoom) : S.fovV / this.h;
        this.az = norm360(this.az - dx * degPerPx); this.alt = clamp(this.alt + dy * degPerPx, -30, 90); this.dirty = true;
      }
    });
    const up = (ev) => { this.pointers.delete(ev.pointerId); if (this.pointers.size < 2) pinch = null; if (down && !down.moved && performance.now() - down.t < 600) this.tap(down.x, down.y); down = null; };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      if ((S.arMode || 'camera') === 'camera') this.setFov(S.fovV * Math.exp(ev.deltaY * 0.0012));
      else { this.zoom = clamp(this.zoom * Math.exp(-ev.deltaY * 0.0012), 1, 8); this.dirty = true; }
    }, { passive: false });
  }
  setFov(f) { S.fovV = clamp(f, 2, 110); emit('settings'); this.dirty = true; }
  useSensor() { return this.sensor && !S.ar.touchOnly && performance.now() - this.lastSensor < 1500; }

  tap(x, y) {
    let best = null, bd = 20;
    for (const h of this.hits) { const d = Math.hypot(h.x - x, h.y - y) - (h.r || 0); if (d < bd) { bd = d; best = h; } }
    select(best ? best.kind : null, best ? best.id : null);
  }

  // Align: the selected object is centred in the reticle -> correct the compass.
  alignToSelected() {
    const e = selected(); const B = this.basis;
    if (!e || !Number.isFinite(e.az) || !B) return false;
    const F = rotU(B.F, -S.headingOffset);
    const camAz = norm360(Math.atan2(F[0], F[1]) * R2D);
    S.headingOffset = norm180(e.az - camAz);
    saveSettings(); emit('settings');
    return true;
  }

  look() { // current view direction (for map wedge + readout)
    const B = this.useSensor() ? this.basis : this.touchBasis();
    return { B, az: norm360(Math.atan2(B.F[0], B.F[1]) * R2D), alt: Math.asin(clamp(B.F[2], -1, 1)) * R2D };
  }

  frame(now) {
    const live = this.useSensor() || this.cameraOn;
    const gap = live ? Math.max(33, (this.drawMs || 8) * 2.5) : 1000; // adapt the frame rate to how long a frame takes
    if (this.dirty || now - this.last > gap) { const t0 = performance.now(); this.draw(); this.drawMs = (this.drawMs || 8) * 0.7 + (performance.now() - t0) * 0.3; this.dirty = false; this.last = now; }
  }

  draw() {
    const ctx = this.ctx, w = this.w, h = this.h, L = S.layers;
    const { B, az: camAz, alt: camAlt } = this.look();
    const mode = S.arMode || 'camera', cam = mode === 'camera';
    const f = h / 2 / Math.tan((S.fovV * D2R) / 2);
    const hfov = 2 * Math.atan(w / 2 / f) * R2D;
    Object.assign(S.ar, { active: true, az: camAz, alt: camAlt, hfov: cam ? hfov : 90, sensor: this.useSensor(), mode });
    let proj, P, fish = null, pano = null;
    if (cam) {
      proj = (v) => { const z = dot(v, B.F); if (z < 0.02) return null; return [w / 2 + (f * dot(v, B.R)) / z, h / 2 - (f * dot(v, B.U)) / z]; };
      P = (az, el) => proj(enu(az, el));
    } else if (mode === 'fisheye') {
      // whole sky dome, zenith in the middle, horizon on the circle; the way you face is at the top (as a camera pointed straight up sees it)
      // keep the dome clear of the heading read-out and the AR tool bar (top on phones, bottom on wider screens)
      const narrow = w < 560, padT = narrow ? 150 : 66, padB = narrow ? 24 : 66, avail = Math.max(120, h - padT - padB);
      const R = (Math.min(w * 0.94, avail) / 2) * 0.96 * this.zoom, cx = w / 2, cy = padT + avail / 2;
      fish = this.fish = { R, cx, cy };
      P = (az, el) => { if (el < -12) return null; const r = (R * (90 - el)) / 90, a = (az - camAz) * D2R; return [cx - r * Math.sin(a), cy - r * Math.cos(a)]; };
      proj = (v) => P(Math.atan2(v[0], v[1]) * R2D, Math.asin(clamp(v[2], -1, 1)) * R2D);
    } else {
      // 360° panorama: all azimuths across the screen (150° in portrait — turn the phone sideways for all 360°)
      const wide = w / h >= 1.15, span = (wide ? 360 : 150) / this.zoom, sx = w / span, sy = Math.min(h / (105 / this.zoom), sx * (wide ? 2.2 : 2.6));
      const vr = h / sy, top = this.zoom > 1 ? clamp(camAlt + vr / 2, -15 + vr, 92) : 92; // 2° above the zenith so overhead objects stay visible
      this.panoSpan = span; pano = { span, sx, sy, top, y0: (top - 0) * sy };
      P = (az, el) => { if (el < top - vr - 2) return null; const rel = norm180(az - camAz); if (Math.abs(rel) > span / 2 + 1) return null; return [w / 2 + rel * sx, (top - el) * sy]; };
      proj = (v) => P(Math.atan2(v[0], v[1]) * R2D, Math.asin(clamp(v[2], -1, 1)) * R2D);
    }
    const jump = (a, b) => !cam && (Math.abs(a[0] - b[0]) > w * 0.45 || Math.abs(a[1] - b[1]) > h * 0.45);
    const inV = (p, m = 30) => p && p[0] > -m && p[0] < w + m && p[1] > -m && p[1] < h + m;
    // Zenith "sky loading region": what is computed/drawn (full sphere, sky hemisphere, facing half, view cone)
    const Fh = nrm([B.F[0], B.F[1], 0]), coneCos = Math.cos(((Math.hypot(S.fovV, hfov) / 2 + 10) * Math.PI) / 180);
    const inRegion = (az, el) => {
      const R = S.arRegion;
      if (!cam) return el > -12;
      if (R === 'full') return true;
      if (el < -2) return false;
      if (R === 'hemisphere') return true;
      const v = enu(az, el);
      return R === 'facing' ? v[0] * Fh[0] + v[1] * Fh[1] > -0.05 : dot(v, B.F) > coneCos;
    };
    this.hits = [];
    const labels = [];
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const sun = S.data.bodies.find((b) => b.id === 'sun');
    if (!this.cameraOn || !cam) {
      const sa = sun ? sun.el : -30;
      const top = sa > 0 ? '#123a5e' : sa > -6 ? '#0b2038' : sa > -12 ? '#061222' : '#02060d';
      let g;
      if (fish) { g = ctx.createRadialGradient(fish.cx, fish.cy, 0, fish.cx, fish.cy, fish.R); g.addColorStop(0, '#01040a'); g.addColorStop(1, top); }
      else { g = ctx.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#01040a'); g.addColorStop(pano ? clamp(pano.y0 / h, 0.05, 1) : 1, top); }
      ctx.fillStyle = cam ? (() => { const q = ctx.createLinearGradient(0, 0, 0, h); q.addColorStop(0, top); q.addColorStop(1, '#000'); return q; })() : g;
      ctx.fillRect(0, 0, w, h);
    }

    // ground below horizon
    const hz = [];
    for (let a = 0; a <= 360; a += 3) { const p = P(a, 0); if (p) hz.push(p); }
    if (fish) {
      ctx.beginPath(); ctx.rect(0, 0, w, h); ctx.arc(fish.cx, fish.cy, fish.R, 0, Math.PI * 2, true); ctx.fillStyle = 'rgba(4,8,12,0.94)'; ctx.fill('evenodd');
      ctx.strokeStyle = 'rgba(0,170,255,0.12)'; ctx.lineWidth = 1;
      for (let a = 0; a < 360; a += 30) { const p = P(a, 0); if (p) { ctx.beginPath(); ctx.moveTo(fish.cx, fish.cy); ctx.lineTo(p[0], p[1]); ctx.stroke(); } }
    } else if (pano) {
      if (pano.y0 < h) { ctx.fillStyle = 'rgba(6,9,12,0.92)'; ctx.fillRect(0, pano.y0, w, h - pano.y0); }
    } else if (!this.cameraOn) {
      const below = P(camAz, -60) || P(camAz, -20);
      if (hz.length > 1 && camAlt < 60) {
        ctx.beginPath(); hz.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
        ctx.lineTo(hz[hz.length - 1][0], h + 2000); ctx.lineTo(hz[0][0], h + 2000); ctx.closePath();
        ctx.fillStyle = 'rgba(10,6,4,0.85)'; if (below) ctx.fill();
      }
    }

    // alt/az grid
    ctx.lineWidth = 1;
    for (const el of [-30, 0, 15, 30, 45, 60, 75]) {
      ctx.beginPath(); let pen = false;
      let lp = null;
      for (let a = 0; a <= 360; a += 2) { const p = P(a, el); if (p && inV(p, 400)) { (pen && !jump(lp, p)) ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]); pen = true; lp = p; } else pen = false; }
      ctx.strokeStyle = el === 0 ? 'rgba(0,190,255,0.85)' : 'rgba(120,200,255,0.09)'; ctx.lineWidth = el === 0 ? 1.5 : 1; ctx.stroke();
    }
    ctx.font = '600 12px Saira Semi Condensed, system-ui, sans-serif'; ctx.textAlign = 'center';
    for (let a = 0; a < 360; a += 15) {
      const p = P(a, 0); if (!inV(p)) continue;
      const card = a % 90 === 0 ? 'NESW'[a / 90] : a % 45 === 0 ? compass(a) : '';
      ctx.fillStyle = card ? '#ffb020' : 'rgba(170,215,255,0.6)';
      ctx.fillRect(p[0] - 0.5, p[1] - 6, 1, 12);
      const lp = fish ? P(a, -9) : null;
      if (lp) ctx.fillText(card || String(a), lp[0], lp[1] + 4); else ctx.fillText(card || String(a), p[0], p[1] + 20);
    }
    ctx.textAlign = 'left';

    // constellations
    const st = S.data.stars;
    if (st && L.constellations) {
      ctx.strokeStyle = 'rgba(120,180,255,0.35)'; ctx.lineWidth = 1; ctx.beginPath();
      for (const c of st.lines) for (const seg of c.segs) {
        let prev = null;
        for (const [ra, dec] of seg) {
          const hh = starHor(ra, dec), p = P(hh.az, hh.el);
          if (p && prev && inV(p, 600) && inV(prev, 600) && !jump(prev, p)) { ctx.moveTo(prev[0], prev[1]); ctx.lineTo(p[0], p[1]); }
          prev = p;
        }
      }
      ctx.stroke();
      if (L.labels) for (const l of st.labels) { const hh = starHor(l.ra, l.dec); const p = P(hh.az, hh.el); if (inV(p, 0)) labels.push({ p, text: l.name.toUpperCase(), color: 'rgba(140,190,255,0.75)', pri: 0 }); }
    }
    // stars
    if (st && L.stars) {
      const lim = S.starMag;
      for (const s of st.list) {
        if (s.mag > lim) break;
        const hh = starHor(s.ra, s.dec); if (!inRegion(hh.az, hh.el)) continue;
        const p = P(hh.az, hh.el); if (!inV(p, 2)) continue;
        s.az = hh.az; s.el = hh.el;
        const r = clamp(2.6 - 0.42 * s.mag, 0.6, 4);
        ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2); ctx.fillStyle = bvColor(s.bv); ctx.fill();
        if (s.mag < 3.5 || s.proper) this.hits.push({ x: p[0], y: p[1], r: 2, kind: 'star', id: s.id });
        if (L.labels && s.proper && s.mag < 2.2) labels.push({ p, text: s.name, color: 'rgba(255,255,255,0.75)', pri: 1 });
      }
    }

    // Messier deep-sky objects (Zenith)
    if (L.dso && S.sky?.messier?.length) {
      for (const m of S.sky.messier) {
        const hh = starHor(m.ra, m.dec); m.az = hh.az; m.el = hh.el;
        if (!inRegion(hh.az, hh.el) || m.mag > S.starMag + 4) continue;
        const p = P(hh.az, hh.el); if (!inV(p, 4)) continue;
        ctx.strokeStyle = 'rgba(200,170,255,.85)'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.ellipse(p[0], p[1], 6, 4, 0.6, 0, Math.PI * 2); ctx.stroke();
        this.hits.push({ x: p[0], y: p[1], r: 6, kind: 'dso', id: m.id });
        if (L.labels) labels.push({ p, text: m.short, color: 'rgba(200,170,255,.9)', pri: 1 });
      }
    }
    // Active meteor-shower radiants with live expected rate (Zenith)
    if (L.meteors && S.meteors?.active) {
      for (const r of S.meteors.active) {
        const p = P(r.az, r.el); if (!inV(p, 10)) continue;
        ctx.save(); ctx.translate(p[0], p[1]); ctx.strokeStyle = '#7dd3fc'; ctx.lineWidth = 1.2;
        for (let k = 0; k < 8; k++) { const a = (k * Math.PI) / 4; ctx.beginPath(); ctx.moveTo(Math.cos(a) * 5, Math.sin(a) * 5); ctx.lineTo(Math.cos(a) * 13, Math.sin(a) * 13); ctx.stroke(); }
        ctx.restore();
        this.hits.push({ x: p[0], y: p[1], r: 10, kind: 'shower', id: r.id });
        labels.push({ p, text: `${r.code}${r.el > 0 ? ` ~${r.hr.toFixed(r.hr < 10 ? 1 : 0)}/h` : ' (below horizon)'}`, color: '#7dd3fc', pri: 4 });
      }
    }

    // Sun, Moon, planets
    if (L.planets) {
      for (const b of S.data.bodies) {
        const p = P(b.az, b.el); if (!inV(p)) continue;
        const r = b.size;
        if (b.id === 'sun') { ctx.beginPath(); ctx.arc(p[0], p[1], r * 2.2, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,213,74,0.18)'; ctx.fill(); }
        ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2); ctx.fillStyle = b.color; ctx.fill();
        if (b.id === 'moon' && Number.isFinite(b.illum)) { // crude phase shading
          ctx.save(); ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, Math.PI * 2); ctx.clip();
          ctx.fillStyle = 'rgba(0,0,0,0.7)'; const off = (b.waxing ? -1 : 1) * r * 2 * b.illum;
          ctx.beginPath(); ctx.arc(p[0] + off, p[1], r, 0, Math.PI * 2); ctx.fill(); ctx.restore();
        }
        this.hits.push({ x: p[0], y: p[1], r: r + 4, kind: 'body', id: b.id });
        labels.push({ p, text: b.name, color: b.color, pri: 5 });
      }
    }

    // satellites above the horizon
    if (L.sats) {
      const dark = !sun || sun.el < -6;
      for (const s of S.data.sats) {
        if (s.bad || !(s.el > 0) || !inRegion(s.az, s.el)) continue;
        const p = P(s.az, s.el); if (!inV(p, 4)) continue;
        const vis = s.sunlit && dark;
        ctx.fillStyle = vis ? '#ffffff' : s.sunlit ? '#bfe7ff' : '#5c6b7a';
        ctx.beginPath(); ctx.arc(p[0], p[1], vis ? 3 : 2, 0, Math.PI * 2); ctx.fill();
        this.hits.push({ x: p[0], y: p[1], r: 3, kind: 'sat', id: s.id });
        if (L.labels && (vis || /\b(ISS|TIANHE|CSS|HST)\b/.test(s.name))) labels.push({ p, text: s.name, color: '#bfe7ff', pri: 3 });
      }
    }

    // aircraft
    if (L.aircraft) {
      for (const a of S.data.aircraft) {
        if (!(a.el > 0.5) || a.range > 350 || !inRegion(a.az, a.el)) continue;
        if (S.flightFilter && a.flightClass && S.flightFilter[a.flightClass] === false) continue;
        const p = P(a.az, a.el); if (!inV(p, 6)) continue;
        let hd = 0;
        if (a.track !== null && Number.isFinite(a.track)) { const q = destPoint(a.lat, a.lon, a.track, 2), la = lookAngles(S.observer, q[0], q[1], a.altKm), p2 = P(la.az, la.el); if (p2 && !jump(p, p2)) hd = (Math.atan2(p2[1] - p[1], p2[0] - p[0]) * 180) / Math.PI + 90; }
        drawAircraftIcon(ctx, p[0], p[1], hd, a, a.military ? '#ff4d5e' : '#ffd34d', cam ? 20 : 16, a.snap ? 0.6 : 1);
        this.hits.push({ x: p[0], y: p[1], r: 6, kind: 'aircraft', id: a.id });
        if (L.labels) labels.push({ p, text: `${a.name} ${a.altFt ? Math.round(a.altFt / 100) * 100 + 'ft' : ''} ${a.range.toFixed(0)}km`, color: '#ffc94a', pri: 4 });
      }
    }

    // drones (Remote ID) at their broadcast position/height
    if (L.drones) {
      for (const d of S.data.drones || []) {
        if (!Number.isFinite(d.az) || d.range > 20 || !(d.el > -8)) continue;
        const p = P(d.az, d.el); if (!inV(p, 6)) continue;
        drawDrone(ctx, p[0], p[1], d.status === 'Emergency' ? '#ff00ff' : '#34d399');
        this.hits.push({ x: p[0], y: p[1], r: 7, kind: 'drone', id: d.id });
        labels.push({ p, text: `${d.name} ${Math.round((d.altKm || 0) * 1000)} m · ${(d.range * 1000).toFixed(0)} m away`, color: '#34d399', pri: 7 });
      }
    }

    // Jupiter's Galilean moons (appear when zoomed in far enough to separate them from the disc)
    if (L.planets && S.data.jmoons?.length) {
      const jb = S.data.bodies.find((b) => b.id === 'jupiter'), pj = jb && P(jb.az, jb.el);
      if (pj && inV(pj, 60)) {
        for (const m of S.data.jmoons) {
          if (m.hidden) continue;
          const p = P(m.az, m.el); if (!p || Math.hypot(p[0] - pj[0], p[1] - pj[1]) < jb.size + 3) continue;
          ctx.beginPath(); ctx.arc(p[0], p[1], 1.8, 0, Math.PI * 2); ctx.fillStyle = '#fff5e0'; ctx.fill();
          this.hits.push({ x: p[0], y: p[1], r: 4, kind: 'jmoon', id: m.id });
          if (L.labels) labels.push({ p, text: m.name, color: '#f3d9b1', pri: 2 });
        }
      }
    }

    // exploding / flaring stars reported to the IAU CBAT (positions from their designations)
    if (L.transients !== false && S.stellar?.transients?.length) {
      for (const t of S.stellar.transients) {
        if (!t.hasPos) continue;
        const hh = starHor(t.raD ?? t.ra, t.decD ?? t.dec); t.az = hh.az; t.el = hh.el;
        if (!inRegion(hh.az, hh.el)) continue;
        const p = P(hh.az, hh.el); if (!inV(p, 8)) continue;
        ctx.save(); ctx.translate(p[0], p[1]); ctx.strokeStyle = t.type === 'Supernova' ? '#ff5cf0' : '#ffb020'; ctx.lineWidth = 1.4;
        ctx.beginPath(); for (let k = 0; k < 4; k++) { const an = (k * Math.PI) / 2; ctx.moveTo(Math.cos(an) * 2.5, Math.sin(an) * 2.5); ctx.lineTo(Math.cos(an) * 8, Math.sin(an) * 8); } ctx.stroke();
        ctx.beginPath(); ctx.arc(0, 0, 11, 0, Math.PI * 2); ctx.globalAlpha = 0.5; ctx.stroke(); ctx.restore();
        this.hits.push({ x: p[0], y: p[1], r: 9, kind: 'transient', id: t.id });
        if (L.labels) labels.push({ p, text: t.type, color: t.type === 'Supernova' ? '#ff5cf0' : '#ffb020', pri: 3 });
      }
    }

    // storms on the horizon (bearing from you)
    if (L.storms) {
      for (const s of S.data.storms) {
        if (s.past) continue; // ended storms are not in your sky
        const d = haversineKm(S.observer.lat, S.observer.lon, s.lat, s.lon);
        if (d > 3000) continue;
        const brg = bearingDeg(S.observer.lat, S.observer.lon, s.lat, s.lon);
        s.az = brg; s.el = 0; s.distKm = d;
        const p = P(brg, 2); if (!inV(p)) continue;
        drawCyclone(ctx, p[0], p[1] - 10, 9, stormColor(s.windKts), performance.now());
        this.hits.push({ x: p[0], y: p[1] - 10, r: 10, kind: 'storm', id: s.id });
        labels.push({ p: [p[0], p[1] - 10], text: `${s.name.replace(/^(Tropical Cyclone|Cyclone|Typhoon|Hurricane)\s+/i, '')} ${Math.round(d)} km`, color: '#ff8a80', pri: 6 });
        this.dirty = true;
      }
    }

    // selection: brackets, or an arrow toward it
    const e = selected();
    if (e) {
      let az = e.az, el = e.el;
      if (e.kind === 'quake' || (e.kind === 'storm' && !Number.isFinite(az))) { az = bearingDeg(S.observer.lat, S.observer.lon, e.lat, e.lon); el = 0; }
      if (Number.isFinite(az)) {
        const p = P(az, el);
        if (inV(p, -10)) { drawBrackets(ctx, p[0], p[1], 16); labels.push({ p, text: e.name || e.title, color: '#fff', pri: 9, bold: true }); }
        else if (!cam) {
          ctx.fillStyle = '#fff'; ctx.font = '600 12px Saira Semi Condensed, system-ui, sans-serif'; ctx.textAlign = 'center';
          ctx.fillText(`${e.name || e.title} is below the horizon (alt ${el.toFixed(0)}°)`, w / 2, h - 18); ctx.textAlign = 'left';
        } else {
          const v = enu(az, el), x = dot(v, B.R), y = dot(v, B.U);
          const ang = Math.atan2(-y, x), cx = w / 2, cy = h / 2, rr = Math.min(w, h) * 0.38;
          const ax = cx + Math.cos(ang) * rr, ay = cy + Math.sin(ang) * rr;
          ctx.save(); ctx.translate(ax, ay); ctx.rotate(ang);
          ctx.beginPath(); ctx.moveTo(16, 0); ctx.lineTo(-8, 10); ctx.lineTo(-3, 0); ctx.lineTo(-8, -10); ctx.closePath();
          ctx.fillStyle = '#ff3b30'; ctx.fill(); ctx.restore();
          ctx.fillStyle = '#fff'; ctx.font = '600 12px Saira Semi Condensed, system-ui, sans-serif'; ctx.textAlign = 'center';
          ctx.fillText(`${e.name}  az ${az.toFixed(0)}° alt ${el.toFixed(0)}°`, ax, ay + (ay > cy ? -18 : 28)); ctx.textAlign = 'left';
        }
        this.dirty = true;
      }
    }

    const wx = S.sky?.weather;
    if (wx && (!cam || !this.cameraOn) && wx.cloud_cover >= 40) { ctx.fillStyle = `rgba(150,165,185,${(((wx.cloud_cover - 40) / 60) * 0.14).toFixed(3)})`; if (fish) { ctx.beginPath(); ctx.arc(fish.cx, fish.cy, fish.R, 0, Math.PI * 2); ctx.fill(); } else ctx.fillRect(0, 0, w, pano ? pano.y0 : h); }

    drawLabels(ctx, labels, w, h);

    // reticle (camera) / facing marker (fisheye, panorama) + readout
    ctx.strokeStyle = 'rgba(160,220,255,0.75)'; ctx.lineWidth = 1;
    if (cam) {
      ctx.beginPath(); ctx.arc(w / 2, h / 2, 14, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(w / 2 - 24, h / 2); ctx.lineTo(w / 2 - 16, h / 2); ctx.moveTo(w / 2 + 16, h / 2); ctx.lineTo(w / 2 + 24, h / 2); ctx.stroke();
    } else if (fish) {
      const tp = P(camAz, 0); if (tp) { ctx.fillStyle = '#00c8ff'; ctx.beginPath(); ctx.moveTo(tp[0], tp[1] + 2); ctx.lineTo(tp[0] - 7, tp[1] + 14); ctx.lineTo(tp[0] + 7, tp[1] + 14); ctx.closePath(); ctx.fill(); }
      ctx.beginPath(); ctx.arc(fish.cx, fish.cy, 3, 0, Math.PI * 2); ctx.stroke();
    } else { ctx.setLineDash([3, 5]); ctx.beginPath(); ctx.moveTo(w / 2, 0); ctx.lineTo(w / 2, h); ctx.stroke(); ctx.setLineDash([]); }
    const boxH = wx ? 56 : 40;
    ctx.fillStyle = 'rgba(2,10,18,0.72)'; ctx.fillRect(8, 8, 236, boxH); ctx.fillStyle = '#00b4ff'; ctx.fillRect(8, 8, 2, boxH);
    ctx.fillStyle = '#e6f6ff'; ctx.font = '600 12px Saira Semi Condensed, system-ui, sans-serif';
    ctx.fillText(`HDG ${camAz.toFixed(0).padStart(3, '0')}° ${compass(camAz).padEnd(3)}  ALT ${camAlt.toFixed(0)}°`, 16, 24);
    ctx.font = '10px Saira Semi Condensed, system-ui, sans-serif'; ctx.fillStyle = 'rgba(190,225,255,0.75)';
    const how = this.useSensor() ? `SENSOR${S.headingOffset ? ` · align ${S.headingOffset > 0 ? '+' : ''}${S.headingOffset.toFixed(1)}°` : ''}` : S.ar.noCompass ? 'TOUCH · no compass found' : 'TOUCH · drag to look';
    const view = cam ? `FOV ${S.fovV.toFixed(S.fovV < 10 ? 1 : 0)}°` : fish ? `FISHEYE ×${this.zoom.toFixed(1)}` : `${Math.round(pano.span)}° PANO`;
    ctx.fillText(`${how} · ${view}`, 16, 40);
    if (wx) { ctx.fillStyle = wx.cloud_cover >= 75 ? '#ffb020' : 'rgba(190,225,255,0.75)'; ctx.fillText(`SKY ${Math.round(wx.cloud_cover)}% cloud · ${Math.round(wx.temperature_2m)}°C · vis ${Number.isFinite(wx.visibility) ? Math.round(wx.visibility / 1000) + ' km' : '—'}${wx.cloud_cover >= 75 ? ' · stars likely hidden' : ''}`, 16, 54); }
    this.meteor?.draw(ctx, w, h);
    emit('arlook');
  }
}
