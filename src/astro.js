// Sun, Moon and planets: Paul Schlyter's low-precision method ("How to compute planetary positions").
// Accuracy is about 1-2 arcmin for Sun/Moon and inner planets; outer planets without perturbation
// terms can be off by up to ~0.3° (Jupiter) / ~1° (Saturn). Stars: J2000 catalog precessed to date.
import { D2R, R2D, norm360, EARTH_R } from './util.js';

const sind = (x) => Math.sin(x * D2R), cosd = (x) => Math.cos(x * D2R);
const atan2d = (y, x) => Math.atan2(y, x) * R2D;

export const jd = (date) => date.getTime() / 86400000 + 2440587.5;
export const dayNum = (date) => jd(date) - 2451543.5; // Schlyter's d (0.0 = 1999 Dec 31 0h UT)

export function gmstDeg(date) {
  // IAU 1982 GMST, degrees
  const J = jd(date), T = (J - 2451545.0) / 36525;
  return norm360(280.46061837 + 360.98564736629 * (J - 2451545.0) + 0.000387933 * T * T - (T * T * T) / 38710000);
}

const ELEMENTS = {
  mercury: (d) => [48.3313 + 3.24587e-5 * d, 7.0047 + 5.0e-8 * d, 29.1241 + 1.01444e-5 * d, 0.387098, 0.205635 + 5.59e-10 * d, 168.6562 + 4.0923344368 * d],
  venus: (d) => [76.6799 + 2.4659e-5 * d, 3.3946 + 2.75e-8 * d, 54.891 + 1.38374e-5 * d, 0.72333, 0.006773 - 1.302e-9 * d, 48.0052 + 1.6021302244 * d],
  mars: (d) => [49.5574 + 2.11081e-5 * d, 1.8497 - 1.78e-8 * d, 286.5016 + 2.92961e-5 * d, 1.523688, 0.093405 + 2.516e-9 * d, 18.6021 + 0.5240207766 * d],
  jupiter: (d) => [100.4542 + 2.76854e-5 * d, 1.303 - 1.557e-7 * d, 273.8777 + 1.64505e-5 * d, 5.20256, 0.048498 + 4.469e-9 * d, 19.895 + 0.0830853001 * d],
  saturn: (d) => [113.6634 + 2.3898e-5 * d, 2.4886 - 1.081e-7 * d, 339.3939 + 2.97661e-5 * d, 9.55475, 0.055546 - 9.499e-9 * d, 316.967 + 0.0334442282 * d],
  uranus: (d) => [74.0005 + 1.3978e-5 * d, 0.7733 + 1.9e-8 * d, 96.6612 + 3.0565e-5 * d, 19.18171 - 1.55e-8 * d, 0.047318 + 7.45e-9 * d, 142.5905 + 0.011725806 * d],
  neptune: (d) => [131.7806 + 3.0173e-5 * d, 1.77 - 2.55e-7 * d, 272.8461 - 6.027e-6 * d, 30.05826 + 3.313e-8 * d, 0.008606 + 2.15e-9 * d, 260.2471 + 0.005995147 * d],
};

function kepler(M, e) {
  let E = M + e * R2D * sind(M) * (1 + e * cosd(M));
  for (let i = 0; i < 20; i++) {
    const dE = (E - e * R2D * sind(E) - M) / (1 - e * cosd(E));
    E -= dE;
    if (Math.abs(dE) < 1e-6) break;
  }
  return E;
}

// Heliocentric (planets) or geocentric (Sun, Moon) ecliptic rectangular coords.
function orbitXYZ(N, i, w, a, e, M) {
  const E = kepler(norm360(M), e);
  const xv = a * (cosd(E) - e), yv = a * Math.sqrt(1 - e * e) * sind(E);
  const v = atan2d(yv, xv), r = Math.hypot(xv, yv);
  const x = r * (cosd(N) * cosd(v + w) - sind(N) * sind(v + w) * cosd(i));
  const y = r * (sind(N) * cosd(v + w) + cosd(N) * sind(v + w) * cosd(i));
  const z = r * sind(v + w) * sind(i);
  return { x, y, z, r, v };
}

function sunGeo(d) {
  const w = 282.9404 + 4.70935e-5 * d, e = 0.016709 - 1.151e-9 * d, M = norm360(356.047 + 0.9856002585 * d);
  const E = kepler(M, e);
  const xv = cosd(E) - e, yv = Math.sqrt(1 - e * e) * sind(E);
  const v = atan2d(yv, xv), r = Math.hypot(xv, yv);
  const lon = norm360(v + w);
  return { x: r * cosd(lon), y: r * sind(lon), z: 0, r, lon, M, w };
}

const obliquity = (d) => 23.4393 - 3.563e-7 * d;

function eclToEq(x, y, z, d) {
  const ec = obliquity(d);
  const xe = x, ye = y * cosd(ec) - z * sind(ec), ze = y * sind(ec) + z * cosd(ec);
  return { ra: norm360(atan2d(ye, xe)), dec: atan2d(ze, Math.hypot(xe, ye)), dist: Math.hypot(xe, ye, ze) };
}

function moonGeo(d, sun) {
  const N = 125.1228 - 0.0529538083 * d, i = 5.1454, w = 318.0634 + 0.1643573223 * d;
  const a = 60.2666, e = 0.0549, M = norm360(115.3654 + 13.0649929509 * d);
  const o = orbitXYZ(N, i, w, a, e, M);
  let lon = atan2d(o.y, o.x), lat = atan2d(o.z, Math.hypot(o.x, o.y)), r = o.r;
  const Ms = sun.M, Mm = M, Ls = norm360(Ms + sun.w), Lm = norm360(Mm + w + N);
  const D = Lm - Ls, F = Lm - N;
  lon += -1.274 * sind(Mm - 2 * D) + 0.658 * sind(2 * D) - 0.186 * sind(Ms) - 0.059 * sind(2 * Mm - 2 * D)
    - 0.057 * sind(Mm - 2 * D + Ms) + 0.053 * sind(Mm + 2 * D) + 0.046 * sind(2 * D - Ms) + 0.041 * sind(Mm - Ms)
    - 0.035 * sind(D) - 0.031 * sind(Mm + Ms) - 0.015 * sind(2 * F - 2 * D) + 0.011 * sind(Mm - 4 * D);
  lat += -0.173 * sind(F - 2 * D) - 0.055 * sind(Mm - F - 2 * D) - 0.046 * sind(Mm + F - 2 * D) + 0.033 * sind(F + 2 * D) + 0.017 * sind(2 * Mm + F);
  r += -0.58 * cosd(Mm - 2 * D) - 0.46 * cosd(2 * D);
  return { x: r * cosd(lon) * cosd(lat), y: r * sind(lon) * cosd(lat), z: r * sind(lat), r, lon: norm360(lon), lat };
}

export const BODY_INFO = {
  sun: { name: 'Sun', color: '#ffd54a', mag: -26.7, size: 10 },
  moon: { name: 'Moon', color: '#e8e8e8', mag: -12, size: 9 },
  mercury: { name: 'Mercury', color: '#c9b79c', mag: 0, size: 4 },
  venus: { name: 'Venus', color: '#fff1c4', mag: -4, size: 6 },
  mars: { name: 'Mars', color: '#ff7b54', mag: 0.5, size: 5 },
  jupiter: { name: 'Jupiter', color: '#f3d9b1', mag: -2.2, size: 6 },
  saturn: { name: 'Saturn', color: '#e6cf8a', mag: 0.6, size: 5 },
  uranus: { name: 'Uranus', color: '#a6e3e9', mag: 5.7, size: 3 },
  neptune: { name: 'Neptune', color: '#7da7ff', mag: 7.8, size: 3 },
};

// Equatorial coords (of date) of all solar-system bodies.
export function bodiesEq(date) {
  const d = dayNum(date);
  const sun = sunGeo(d);
  const out = {};
  out.sun = { ...eclToEq(sun.x, sun.y, 0, d), distAU: sun.r, eclLon: sun.lon };
  const m = moonGeo(d, sun);
  const meq = eclToEq(m.x, m.y, m.z, d);
  const elong = Math.acos(Math.max(-1, Math.min(1, cosd(m.lat) * cosd(m.lon - sun.lon)))) * R2D;
  // waxing if Moon's ecliptic longitude is ahead of the Sun's by 0..180
  const waxing = norm360(m.lon - sun.lon) < 180;
  out.moon = { ...meq, distKm: m.r * 6378.14, rEarth: m.r, illum: (1 - cosd(elong)) / 2, elong, waxing };
  for (const k of Object.keys(ELEMENTS)) {
    const [N, i, w, a, e, M] = ELEMENTS[k](d);
    const h = orbitXYZ(N, i, w, a, e, M);
    const gx = h.x + sun.x, gy = h.y + sun.y, gz = h.z;
    out[k] = { ...eclToEq(gx, gy, gz, d), distAU: Math.hypot(gx, gy, gz), helioAU: h.r };
  }
  return out;
}

// Precess J2000 RA/Dec (deg) to date with the standard annual-rate approximation (good to a few arcsec over decades).
export function precess(raDeg, decDeg, date) {
  const t = (jd(date) - 2451545.0) / 365.25;
  const m = 46.1244 / 3600, n = 20.0431 / 3600; // deg/yr
  const ra = raDeg + (m + n * sind(raDeg) * Math.tan(decDeg * D2R)) * t;
  const dec = decDeg + n * cosd(raDeg) * t;
  return [norm360(ra), dec];
}

// Equatorial -> horizontal. Returns az (deg from N, eastward), alt (deg, geometric), and ENU unit vector.
export function eqToHor(raDeg, decDeg, latDeg, lstDeg) {
  const H = (lstDeg - raDeg) * D2R, dec = decDeg * D2R, lat = latDeg * D2R;
  const E = -Math.cos(dec) * Math.sin(H);
  const N = Math.sin(dec) * Math.cos(lat) - Math.cos(dec) * Math.cos(H) * Math.sin(lat);
  const U = Math.sin(dec) * Math.sin(lat) + Math.cos(dec) * Math.cos(H) * Math.cos(lat);
  return { az: norm360(Math.atan2(E, N) * R2D), alt: Math.asin(Math.max(-1, Math.min(1, U))) * R2D };
}

// Horizontal -> equatorial (inverse of eqToHor).
export function horToEq(azDeg, altDeg, latDeg, lstDeg) {
  const az = azDeg * D2R, alt = altDeg * D2R, lat = latDeg * D2R;
  const E = Math.cos(alt) * Math.sin(az), N = Math.cos(alt) * Math.cos(az), U = Math.sin(alt);
  const dec = Math.asin(N * Math.cos(lat) + U * Math.sin(lat));
  const y = -E, x = U * Math.cos(lat) - N * Math.sin(lat); // = cos(dec) sinH, cos(dec) cosH
  const H = Math.atan2(y, x) * R2D;
  return { ra: norm360(lstDeg - H), dec: dec * R2D };
}

// Bennett (1982) refraction, degrees to add to geometric altitude. Standard 10 °C, 1010 hPa.
export function refraction(altDeg) {
  if (altDeg < -1.5) return 0;
  const h = Math.max(altDeg, -1.5);
  return (1 / Math.tan((h + 7.31 / (h + 4.4)) * D2R)) / 60;
}

// Topocentric altitude of a body at geocentric distance rEarth (in Earth radii): parallax correction.
export const parallaxAlt = (altDeg, rEarth) => altDeg - Math.asin(1 / rEarth) * R2D * Math.cos(altDeg * D2R);

// Subsolar point (lat, lon) - used for day/night shading on the maps.
export function subsolar(date) {
  const s = bodiesEq(date).sun;
  return { lat: s.dec, lon: ((s.ra - gmstDeg(date) + 540) % 360) - 180 };
}

// Sun position as an ECI unit vector (equator of date) - for satellite eclipse tests.
export function sunUnitEci(date) {
  const s = bodiesEq(date).sun;
  return [cosd(s.dec) * cosd(s.ra), cosd(s.dec) * sind(s.ra), sind(s.dec)];
}

// Next rise / set (alt crossing h0) within 36 h by sampling every 10 min + bisection. fn(date) -> alt deg.
export function riseSet(fn, start, h0 = -0.833) {
  const step = 10 * 60000, out = { rise: null, set: null };
  let t0 = start.getTime(), a0 = fn(new Date(t0)) - h0;
  for (let k = 1; k <= 216 && (!out.rise || !out.set); k++) {
    const t1 = start.getTime() + k * step, a1 = fn(new Date(t1)) - h0;
    if ((a0 < 0) !== (a1 < 0)) {
      let lo = t0, hi = t1, alo = a0;
      for (let j = 0; j < 18; j++) {
        const mid = (lo + hi) / 2, am = fn(new Date(mid)) - h0;
        if ((alo < 0) === (am < 0)) { lo = mid; alo = am; } else hi = mid;
      }
      const when = new Date((lo + hi) / 2);
      if (a0 < 0 && !out.rise) out.rise = when;
      if (a0 >= 0 && !out.set) out.set = when;
    }
    t0 = t1; a0 = a1;
  }
  return out;
}

export const EARTH_RADIUS_KM = EARTH_R;
