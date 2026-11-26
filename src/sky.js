// Per-tick sky state shared by AR (alt/az) and the maps (sub-points of Sun/Moon/planets).
import { S } from './store.js';
import { bodiesEq, gmstDeg, eqToHor, refraction, parallaxAlt, BODY_INFO } from './astro.js';
import { norm180, D2R, R2D } from './util.js';
import { moonOffsetsEcliptic } from './jupmoons.js';

export function updateBodies(date) {
  const eq = bodiesEq(date);
  const gmst = gmstDeg(date);
  const lst = gmst + S.observer.lon;
  S.lst = lst;
  S.gmst = gmst;
  const prev = new Map(S.data.bodies.map((b) => [b.id, b]));
  S.data.bodies = Object.keys(BODY_INFO).map((id) => {
    const e = eq[id], info = BODY_INFO[id];
    const h = eqToHor(e.ra, e.dec, S.observer.lat, lst);
    let alt = h.alt;
    if (id === 'moon') alt = parallaxAlt(alt, e.rEarth);
    const appAlt = alt + refraction(alt);
    const b = prev.get(id) || { kind: 'body', id };
    return Object.assign(b, {
      name: info.name, color: info.color, size: info.size, mag: info.mag,
      ra: e.ra, dec: e.dec, az: h.az, el: appAlt, geoAlt: alt,
      distAU: e.distAU, distKm: e.distKm, illum: e.illum, waxing: e.waxing,
      lat: e.dec, lon: norm180(e.ra - gmst), // point on Earth where the body is overhead
    });
  });
}

// Jupiter's Galilean moons on the sky: ecliptic offsets from Jupiter → RA/Dec → alt/az (Meeus 13.1–13.4).
export function updateJupiterMoons(date) {
  const j = S.data.bodies.find((b) => b.id === 'jupiter'); if (!j) return;
  const d = date.getTime() / 86400000 + 2440587.5 - 2451543.5, eps = (23.4393 - 3.563e-7 * d) * D2R;
  const a = j.ra * D2R, de = j.dec * D2R;
  const lam = Math.atan2(Math.sin(a) * Math.cos(eps) + Math.tan(de) * Math.sin(eps), Math.cos(a));
  const bet = Math.asin(Math.sin(de) * Math.cos(eps) - Math.cos(de) * Math.sin(eps) * Math.sin(a));
  const g = moonOffsetsEcliptic(date), prev = new Map((S.data.jmoons || []).map((m) => [m.id, m]));
  S.data.jmoonInfo = { semidiamArcsec: g.semidiamArcsec, De: g.De, deltaAU: g.deltaAU };
  S.data.jmoons = g.offsets.map((m) => {
    const l = lam + (m.dLonCosLat * D2R) / Math.cos(bet), b = bet + m.dLat * D2R;
    const ra = (Math.atan2(Math.sin(l) * Math.cos(eps) - Math.tan(b) * Math.sin(eps), Math.cos(l)) * R2D + 360) % 360;
    const dec = Math.asin(Math.sin(b) * Math.cos(eps) + Math.cos(b) * Math.sin(eps) * Math.sin(l)) * R2D;
    const h = starHor(ra, dec);
    return Object.assign(prev.get(m.id) || { kind: 'jmoon', id: m.id }, { name: m.name, X: m.X, Y: m.Y, behind: m.behind, hidden: m.hidden, transit: m.transit, ra, dec, az: h.az, el: h.el, sepArcsec: Math.hypot(m.X, m.Y) * g.semidiamArcsec });
  });
}

// Apparent alt/az of a star (or any RA/Dec) for the current observer.
export function starHor(ra, dec) {
  const h = eqToHor(ra, dec, S.observer.lat, S.lst ?? 0);
  return { az: h.az, el: h.alt + refraction(h.alt) };
}

// Keep a selected star's alt/az current even when it is off-screen (for arrows + info card).
export function updateSelectedStar() {
  if (!S.sel) return;
  if (S.sel.kind === 'dso') { const m = (S.sky?.messier || []).find((x) => x.id === S.sel.id); if (m) { const h = starHor(m.ra, m.dec); m.az = h.az; m.el = h.el; } return; }
  if (S.sel.kind !== 'star' || !S.data.stars) return;
  const st = S.data.stars.list.find((x) => x.id === S.sel.id);
  if (st) { const h = starHor(st.ra, st.dec); st.az = h.az; st.el = h.el; }
}
