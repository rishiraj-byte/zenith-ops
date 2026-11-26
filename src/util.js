export const D2R = Math.PI / 180;
export const R2D = 180 / Math.PI;
export const EARTH_R = 6371.0088; // km, mean radius
export const norm360 = (a) => ((a % 360) + 360) % 360;
export const norm180 = (a) => { a = norm360(a); return a > 180 ? a - 360 : a; };
export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export function haversineKm(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * D2R, p2 = lat2 * D2R, dp = (lat2 - lat1) * D2R, dl = (lon2 - lon1) * D2R;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function bearingDeg(lat1, lon1, lat2, lon2) {
  const p1 = lat1 * D2R, p2 = lat2 * D2R, dl = (lon2 - lon1) * D2R;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return norm360(Math.atan2(y, x) * R2D);
}

// Point reached from (lat,lon) after distKm along bearing (great circle).
export function destPoint(lat, lon, brgDeg, distKm) {
  const d = distKm / EARTH_R, b = brgDeg * D2R, p1 = lat * D2R, l1 = lon * D2R;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [p2 * R2D, norm180(l2 * R2D)];
}

// Look angles (az/el, deg) and slant range (km) from observer to a point at altKm above the ellipsoid.
// Uses WGS84 ECEF so it is consistent with satellite.js look angles.
const WGS_A = 6378.137, WGS_F = 1 / 298.257223563, WGS_E2 = WGS_F * (2 - WGS_F);
export function geodeticToEcef(latDeg, lonDeg, hKm) {
  const p = latDeg * D2R, l = lonDeg * D2R, s = Math.sin(p);
  const N = WGS_A / Math.sqrt(1 - WGS_E2 * s * s);
  return [(N + hKm) * Math.cos(p) * Math.cos(l), (N + hKm) * Math.cos(p) * Math.sin(l), (N * (1 - WGS_E2) + hKm) * s];
}
export function lookAngles(obs, latDeg, lonDeg, hKm) {
  const o = geodeticToEcef(obs.lat, obs.lon, (obs.alt || 0) / 1000);
  const t = geodeticToEcef(latDeg, lonDeg, hKm);
  const dx = t[0] - o[0], dy = t[1] - o[1], dz = t[2] - o[2];
  const p = obs.lat * D2R, l = obs.lon * D2R;
  const e = -Math.sin(l) * dx + Math.cos(l) * dy;
  const n = -Math.sin(p) * Math.cos(l) * dx - Math.sin(p) * Math.sin(l) * dy + Math.cos(p) * dz;
  const u = Math.cos(p) * Math.cos(l) * dx + Math.cos(p) * Math.sin(l) * dy + Math.sin(p) * dz;
  const r = Math.hypot(e, n, u);
  return { az: norm360(Math.atan2(e, n) * R2D), el: Math.asin(u / r) * R2D, range: r };
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function fmtAge(ms) {
  if (!Number.isFinite(ms)) return '—';
  const s = Math.max(0, ms / 1000);
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86400).toFixed(1)} d`;
}

export function fmtLatLon(lat, lon) {
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
}

export function fmtTime(d, utc) {
  if (!(d instanceof Date) || isNaN(d)) return '—';
  return utc ? d.toISOString().slice(11, 16) + ' UTC' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (az) => COMPASS[Math.round(norm360(az) / 22.5) % 16];
