// Zenith AR features: meteor showers (IMO 2026 working list), launches, asteroid flybys, fireballs,
// space weather (Kp + OVATION aurora), Messier objects, flight routes/airframes, SATCAT, Wikipedia.
import { S, emit, setStatus } from './store.js';
import { getJSON, cachedText } from './net.js';
import { D2R, R2D, norm360, haversineKm, EARTH_R } from './util.js';
import { bodiesEq, jd, precess } from './astro.js';
import { starHor } from './sky.js';

// IMO Meteor Shower Calendar 2026, Table 5 "Working List of Visual Meteor Showers" (J. Rendtel, IMO).
// [name, code, activity start, activity end, λ☉ max (J2000), RA°, Dec°, V km/s, r, ZHR (null = variable), max date label]
export const SHOWERS = [
  ['Quadrantids', 'QUA', '12-28', '01-12', 283.15, 230, 49, 41, 2.1, 80, 'Jan 03'],
  ['γ-Ursae Minorids', 'GUM', '01-10', '01-22', 298, 228, 67, 31, 3.0, 3, 'Jan 18'],
  ['α-Centaurids', 'ACE', '01-31', '02-20', 319.4, 211, -58, 58, 2.0, 6, 'Feb 08'],
  ['April Lyrids', 'LYR', '04-14', '04-30', 32.32, 271, 34, 49, 2.1, 18, 'Apr 22'],
  ['π-Puppids', 'PPU', '04-15', '04-28', 33.5, 110, -45, 18, 2.0, null, 'Apr 24'],
  ['η-Aquariids', 'ETA', '04-19', '05-28', 45.5, 338, -1, 66, 2.4, 50, 'May 06'],
  ['η-Lyrids', 'ELY', '05-03', '05-14', 50.0, 291, 43, 43, 3.0, 3, 'May 11'],
  ['Daytime Arietids', 'ARI', '05-14', '06-24', 76.7, 43, 24, 38, 2.8, 30, 'Jun 07'],
  ['June Bootids', 'JBO', '06-22', '07-02', 90.3, 221, 48, 18, 2.2, null, 'Jun 22'],
  ['July Pegasids', 'JPE', '07-01', '07-20', 108.0, 347, 11, 63, 3.0, 3, 'Jul 10'],
  ['July γ-Draconids', 'GDR', '07-25', '07-31', 125.13, 280, 51, 27, 3.0, 5, 'Jul 28'],
  ['S. δ-Aquariids', 'SDA', '07-12', '08-23', 128, 340, -16, 41, 2.5, 25, 'Jul 31'],
  ['α-Capricornids', 'CAP', '07-03', '08-15', 128, 307, -10, 23, 2.5, 5, 'Jul 31'],
  ['η-Eridanids', 'ERI', '07-31', '08-19', 135, 41, -11, 64, 3.0, 3, 'Aug 07'],
  ['Perseids', 'PER', '07-17', '08-24', 140.0, 48, 58, 59, 2.2, 100, 'Aug 13'],
  ['κ-Cygnids', 'KCG', '08-03', '08-28', 144, 286, 59, 23, 3.0, 3, 'Aug 17'],
  ['Aurigids', 'AUR', '08-28', '09-05', 158.6, 91, 39, 66, 2.5, 6, 'Sep 01'],
  ['Sep. ε-Perseids', 'SPE', '09-05', '09-21', 166.7, 48, 40, 64, 2.5, 8, 'Sep 09'],
  ['Sep. Lyncids', 'SLY', '09-10', '10-08', 170, 113, 56, 60, 3.0, 3, 'Sep 13'],
  ['Daytime Sextantids', 'DSX', '09-20', '10-06', 188, 156, -2, 32, 2.5, 5, 'Oct 01'],
  ['Oct. Camelopardalids', 'OCT', '10-05', '10-06', 192.58, 164, 79, 47, 2.5, 5, 'Oct 06'],
  ['Draconids', 'DRA', '10-06', '10-10', 195.4, 262, 54, 20, 2.6, 5, 'Oct 09'],
  ['ε-Geminids', 'EGE', '10-14', '10-27', 205, 102, 27, 70, 3.0, 3, 'Oct 18'],
  ['Orionids', 'ORI', '10-02', '11-07', 208, 95, 16, 66, 2.5, 20, 'Oct 21'],
  ['Leonis Minorids', 'LMI', '10-19', '10-27', 211, 162, 37, 62, 3.0, 2, 'Oct 24'],
  ['S. Taurids', 'STA', '09-20', '11-20', 223, 52, 15, 27, 2.3, 7, 'Nov 05'],
  ['N. Taurids', 'NTA', '10-20', '12-10', 230, 58, 22, 29, 2.3, 5, 'Nov 12'],
  ['Leonids', 'LEO', '11-06', '11-30', 235.27, 152, 22, 71, 2.5, 15, 'Nov 17'],
  ['α-Monocerotids', 'AMO', '11-15', '11-25', 239.32, 117, 1, 65, 2.4, null, 'Nov 22'],
  ['Nov. Orionids', 'NOO', '11-13', '12-06', 246, 91, 16, 44, 3.0, 3, 'Nov 28'],
  ['Phoenicids', 'PHO', '12-01', '12-05', 249.5, 8, -27, 15, 2.8, null, 'Dec 02'],
  ['Puppid-Velids', 'PUP', '12-01', '12-15', 255, 123, -45, 44, 2.9, 10, '(Dec 07)'],
  ['Monocerotids', 'MON', '12-01', '12-19', 257, 100, 8, 41, 3.0, 3, 'Dec 09'],
  ['σ-Hydrids', 'HYD', '12-03', '12-20', 257, 125, 2, 58, 3.0, 7, 'Dec 09'],
  ['Geminids', 'GEM', '12-04', '12-20', 262.2, 112, 33, 35, 2.6, 150, 'Dec 14'],
  ['Comae Berenicids', 'COM', '12-04', '01-30', 271, 164, 29, 65, 3.0, 3, 'Dec 23'],
  ['Ursids', 'URS', '12-17', '12-26', 270.7, 217, 76, 33, 2.8, 10, 'Dec 22'],
];

// Sun's geocentric ecliptic longitude referred to the J2000 equinox (what IMO uses for λ☉).
export function solarLonJ2000(date) {
  const T = (jd(date) - 2451545.0) / 36525;
  return norm360(bodiesEq(date).sun.eclLon - 1.3970 * T);
}
// Time when λ☉(J2000) next reaches lam (searched from `from`, within ~1 year).
export function timeOfSolarLon(lam, from) {
  let t = from.getTime();
  const d0 = norm360(lam - solarLonJ2000(new Date(t)));
  t += (d0 / 0.98561) * 86400e3;
  for (let i = 0; i < 4; i++) { const d = ((lam - solarLonJ2000(new Date(t)) + 540) % 360) - 180; t += (d / 0.98561) * 86400e3; }
  return new Date(t);
}
function inPeriod(sh, date) {
  const md = (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
  const [a, b] = [sh[2], sh[3]].map((s) => Number(s.slice(0, 2)) * 100 + Number(s.slice(3)));
  return a <= b ? md >= a && md <= b : md >= a || md <= b;
}
// Hourly rate seen by one observer: HR = ZHR(λ) · sin(h_radiant) / r^(6.5 − LM).
// ZHR(λ) = ZHR_max · 10^(−0.2·|λ − λmax|) is a GENERIC PROFILE (real showers differ), radiant drift ignored.
export function meteorStatus(date = new Date(), lm = 5.5) {
  const lam = solarLonJ2000(date);
  const active = [];
  for (const sh of SHOWERS) {
    if (!inPeriod(sh, date)) continue;
    const [name, code, , , lmax, ra0, dec0, v, r, zhr, peak] = sh;
    const [ra, dec] = precess(ra0, dec0, date);
    const h = starHor(ra, dec);
    const dl = Math.abs(((lam - lmax + 540) % 360) - 180);
    const zhrNow = zhr ? zhr * Math.pow(10, -0.2 * dl) : null;
    const hr = zhrNow && h.el > 0 ? (zhrNow * Math.sin(h.el * D2R)) / Math.pow(r, 6.5 - lm) : 0;
    active.push({ kind: 'shower', id: code, name, code, ra, dec, az: h.az, el: h.el, v, r, zhr, zhrNow, hr, peak, lmax, daysFromPeak: ((((lam - lmax + 540) % 360) - 180) / 0.98561) });
  }
  const upcoming = SHOWERS.map((sh) => ({ name: sh[0], code: sh[1], zhr: sh[9], at: timeOfSolarLon(sh[4], date) }))
    .sort((a, b) => a.at - b.at);
  return { lam, active: active.sort((a, b) => b.hr - a.hr), upcoming };
}

// ── Live sky data ─────────────────────────────────────────────────────────
const U = {
  launches: 'https://ll.thespacedevs.com/2.3.0/launches/upcoming/?limit=25',
  cad: 'https://ssd-api.jpl.nasa.gov/cad.api?dist-max=0.05&date-min=now&date-max=%2B60&sort=date&fullname=true',
  fireball: 'https://ssd-api.jpl.nasa.gov/fireball.api?limit=40',
  kp: 'https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json',
  ovation: 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json',
  messier: 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/messier.json',
  meteo: (lat, lon) => `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}&current=cloud_cover,temperature_2m,relative_humidity_2m,wind_speed_10m,visibility&timezone=auto`,
  route: (cs) => `https://api.adsbdb.com/v0/callsign/${encodeURIComponent(cs)}`,
  airframe: (hex) => `https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(hex)}`,
  satcat: (id) => `https://celestrak.org/satcat/records.php?CATNR=${encodeURIComponent(id)}&FORMAT=json`,
  wiki: (t) => `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(t.replace(/ /g, '_'))}`,
};
export const ZURLS = U;

S.sky = { launches: [], neo: [], fireballs: [], kp: null, aurora: null, weather: null, messier: [] };

async function json(key, url, maxAgeMs, timeout = 25000) {
  const r = await cachedText(key, url, { maxAgeMs, timeout });
  return { data: JSON.parse(r.text), src: r.src, t: r.t };
}

export async function loadLaunches() {
  try {
    const { data, src } = await json('ll2', U.launches, 30 * 60e3);
    const now = Date.now();
    S.sky.launches = (data.results || []).map((x) => {
      const pad = x.pad || {}, loc = pad.location || {}, cfg = x.rocket?.configuration || {}, mis = x.mission || {};
      return {
        kind: 'launch', id: 'L' + x.id, name: x.name, net: Date.parse(x.net), wStart: Date.parse(x.window_start), wEnd: Date.parse(x.window_end),
        status: x.status?.name || x.status?.abbrev || '', provider: x.launch_service_provider?.name || '', rocket: cfg.full_name || cfg.name || '',
        mission: mis.name || '', desc: mis.description || '', orbit: mis.orbit?.name || mis.orbit?.abbrev || '', missionType: mis.type || '',
        pad: pad.name || '', location: loc.name || '', country: loc.country?.name || loc.country_code || '',
        lat: parseFloat(pad.latitude), lon: parseFloat(pad.longitude), webcast: !!x.webcast_live, video: (x.vid_urls || [])[0]?.url || '',
        img: typeof x.image === 'object' ? x.image?.thumbnail_url || x.image?.image_url || '' : x.image || '',
      };
    }).filter((x) => Number.isFinite(x.net) && x.net > now - 6 * 3600e3);
    setStatus('launches', 'ok', { n: S.sky.launches.length, src: 'Launch Library 2 · ' + src });
  } catch (e) { setStatus('launches', 'error', { msg: e.message }); }
  emit('data', 'sky');
}

export async function loadNeo() {
  try {
    const { data } = await json('cad', U.cad, 6 * 3600e3);
    const f = data.fields || [], ix = (k) => f.indexOf(k);
    S.sky.neo = (data.data || []).map((d) => {
      const au = parseFloat(d[ix('dist')]), h = parseFloat(d[ix('h')]);
      return {
        kind: 'neo', id: d[ix('des')], name: String(ix('fullname') >= 0 ? d[ix('fullname')] : d[ix('des')]).trim(),
        at: Date.parse(String(d[ix('cd')]).replace(/(\d{4})-(\w{3})-(\d{2}) (\d{2}:\d{2})/, '$2 $3 $1 $4 UTC')), cd: d[ix('cd')],
        au, km: au * 149597870.7, ld: (au * 149597870.7) / 384400, vRel: parseFloat(d[ix('v_rel')]), h,
        // Diameter range from absolute magnitude H for albedo 0.25 .. 0.05 (standard conversion)
        diamM: Number.isFinite(h) ? [(1329 / Math.sqrt(0.25)) * Math.pow(10, -h / 5) * 1000, (1329 / Math.sqrt(0.05)) * Math.pow(10, -h / 5) * 1000] : null,
      };
    });
    setStatus('neo', 'ok', { n: S.sky.neo.length, src: 'JPL CNEOS CAD' });
  } catch (e) { setStatus('neo', 'error', { msg: e.message }); }
  emit('data', 'sky');
}

export async function loadFireballs() {
  try {
    const { data } = await json('fireball', U.fireball, 6 * 3600e3);
    const f = data.fields || [], ix = (k) => f.indexOf(k);
    S.sky.fireballs = (data.data || []).map((d, i) => {
      const lat = parseFloat(d[ix('lat')]) * (d[ix('lat-dir')] === 'S' ? -1 : 1), lon = parseFloat(d[ix('lon')]) * (d[ix('lon-dir')] === 'W' ? -1 : 1);
      return { kind: 'fireball', id: 'FB' + i + '-' + d[ix('date')], name: 'Fireball ' + d[ix('date')], date: Date.parse(d[ix('date')].replace(' ', 'T') + 'Z'), energyE10J: parseFloat(d[ix('energy')]), impactKt: parseFloat(d[ix('impact-e')]), lat, lon, altKm: parseFloat(d[ix('alt')]), vel: parseFloat(d[ix('vel')]) };
    }).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lon));
    setStatus('fireballs', 'ok', { n: S.sky.fireballs.length, src: 'JPL CNEOS' });
  } catch (e) { setStatus('fireballs', 'error', { msg: e.message }); }
  emit('data', 'sky');
}

export async function loadSpaceWeather() {
  try {
    const { data } = await json('kp', U.kp, 20 * 60e3);
    let rows = Array.isArray(data) ? data : [];
    if (Array.isArray(rows[0])) { const hdr = rows[0]; rows = rows.slice(1).map((r) => Object.fromEntries(hdr.map((h, i) => [h, r[i]]))); }
    const last = rows[rows.length - 1];
    S.sky.kp = last ? { kp: parseFloat(last.Kp ?? last.kp), t: Date.parse(String(last.time_tag).replace(' ', 'T') + (String(last.time_tag).endsWith('Z') ? '' : 'Z')), series: rows.slice(-24).map((r) => parseFloat(r.Kp ?? r.kp)) } : null;
  } catch (e) { setStatus('kp', 'error', { msg: e.message }); }
  try {
    const { data } = await json('ovation', U.ovation, 9 * 60e3, 40000);
    const grid = new Uint8Array(360 * 181);
    for (const c of data.coordinates || []) {
      const lo = ((Math.round(c[0]) % 360) + 360) % 360, la = Math.round(c[1]) + 90;
      if (la >= 0 && la <= 180) grid[lo * 181 + la] = Math.max(0, Math.min(100, Math.round(c[2])));
    }
    S.sky.aurora = { grid, obsT: Date.parse(data['Observation Time']), fcT: Date.parse(data['Forecast Time']) };
    setStatus('kp', 'ok', { msg: 'SWPC Kp + OVATION' });
  } catch (e) { setStatus('kp', 'error', { msg: e.message }); }
  emit('data', 'sky');
}
// OVATION probability overhead, and the best value within ~9° of latitude poleward (aurora visible low on the horizon).
export function auroraForObserver(lat, lon) {
  const A = S.sky.aurora; if (!A) return null;
  const at = (la, lo) => A.grid[(((Math.round(lo) % 360) + 360) % 360) * 181 + Math.max(0, Math.min(180, Math.round(la) + 90))];
  let horizon = 0; const dir = lat >= 0 ? 1 : -1;
  for (let d = 1; d <= 9; d++) horizon = Math.max(horizon, at(lat + dir * d, lon));
  return { overhead: at(lat, lon), horizon };
}

export async function loadLocalWeather() {
  try {
    const o = S.observer;
    const j = await getJSON(U.meteo(o.lat, o.lon), { timeout: 15000 });
    S.sky.weather = j.current || null; S.sky.weatherOffset = Number(j.utc_offset_seconds) || 0; // current.time is local to the place
    setStatus('meteo', 'ok', { msg: 'Open-Meteo (model)' });
  } catch (e) { setStatus('meteo', 'error', { msg: e.message }); }
  emit('data', 'sky');
}

export async function loadMessier() {
  try {
    const r = await cachedText('messier', U.messier, { maxAgeMs: 3650 * 86400e3, bundled: 'data/messier.json' });
    const now = new Date();
    S.sky.messier = (JSON.parse(r.text).features || []).map((f) => {
      const [ra, dec] = precess(norm360(f.geometry.coordinates[0]), f.geometry.coordinates[1], now);
      const p = f.properties || {};
      return { kind: 'dso', id: f.id, name: f.id + (p.alt ? ' · ' + p.alt : ''), short: f.id, alt: p.alt || '', desig: p.desig || '', type: p.type || '', mag: Number(p.mag), dim: p.dim || '', ra, dec };
    });
    emit('data', 'stars');
  } catch (_) { /* optional */ }
}
export const DSO_TYPES = { gg: 'Galaxy', g: 'Galaxy', s: 'Spiral galaxy', s0: 'Lenticular galaxy', sd: 'Spiral galaxy', i: 'Irregular galaxy', e: 'Elliptical galaxy', oc: 'Open cluster', gc: 'Globular cluster', dn: 'Dark nebula', bn: 'Bright nebula', sfr: 'Star-forming region', rn: 'Reflection nebula', pn: 'Planetary nebula', snr: 'Supernova remnant', en: 'Emission nebula', 'oc+en': 'Cluster with nebula', ast: 'Asterism', 'ds*': 'Double star' };

// ── Lookups for the info card (cached per session) ───────────────────────
const memo = new Map();
async function once(key, fn) { if (!memo.has(key)) memo.set(key, fn().catch((e) => ({ error: e.message }))); return memo.get(key); }

export function flightRoute(a) {
  const cs = String(a.name || '').trim();
  if (!/^[A-Z0-9]{3,8}$/.test(cs)) return Promise.resolve({ error: 'no callsign' });
  return once('route:' + cs, async () => {
    const r = (await getJSON(U.route(cs), { timeout: 15000 })).response?.flightroute;
    if (!r) return { error: 'unknown route' };
    const o = r.origin || {}, d = r.destination || {};
    let check = null;
    if (Number.isFinite(o.latitude) && Number.isFinite(d.latitude)) {
      // Plausibility: the plane should be roughly on the way (detour < 35% of the route length)
      const full = haversineKm(o.latitude, o.longitude, d.latitude, d.longitude);
      const via = haversineKm(o.latitude, o.longitude, a.lat, a.lon) + haversineKm(a.lat, a.lon, d.latitude, d.longitude);
      check = full > 0 ? (via - full) / full : null;
    }
    return { airline: r.airline?.name || '', from: `${o.iata_code || o.icao_code || ''} ${o.municipality || o.name || ''}`.trim(), to: `${d.iata_code || d.icao_code || ''} ${d.municipality || d.name || ''}`.trim(), detour: check };
  });
}
export function airframe(hex) {
  return once('af:' + hex, async () => (await getJSON(U.airframe(hex), { timeout: 15000 })).response?.aircraft || { error: 'not in adsbdb' });
}
export function satcat(id) {
  return once('satcat:' + id, async () => { const r = await getJSON(U.satcat(id), { timeout: 15000 }); return (Array.isArray(r) ? r[0] : r) || { error: 'not found' }; });
}
export function wiki(title) {
  return once('wiki:' + title, async () => {
    const j = await getJSON(U.wiki(title), { timeout: 12000 });
    if (!j || j.type === 'disambiguation' || !j.extract) return { error: 'no article' };
    return { title: j.title, extract: j.extract, thumb: j.thumbnail?.source || '', url: j.content_urls?.desktop?.page || '' };
  });
}

// ── Satellite visibility helpers for "Tonight" ───────────────────────────
export function visibleNow() {
  const sun = S.data.bodies.find((b) => b.id === 'sun');
  if (!sun || sun.el > -6) return [];
  return S.data.sats.filter((s) => s.el > 10 && s.sunlit).sort((a, b) => b.el - a.el).slice(0, 12);
}

export const EARTH = EARTH_R;
export { R2D };
