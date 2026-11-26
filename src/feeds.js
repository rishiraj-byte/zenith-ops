// Live feeds. Endpoints and parsing follow GodsEye's audited sources (src/constants/dataSources.js,
// utils/adsbParser.js, layers/DisasterLayer.jsx, layers/HazardsLayer.jsx) plus Zenith AR's sky data.
import { S, emit, setStatus } from './store.js';
import { getText, getJSON, cachedText, cacheGet, cachePut } from './net.js';
import { D2R, R2D, destPoint, haversineKm, lookAngles } from './util.js';
import { precess, sunUnitEci } from './astro.js';

const satjs = () => window.satellite;

export const URLS = {
  celestrak: (g) => `https://celestrak.org/NORAD/elements/gp.php?GROUP=${encodeURIComponent(g)}&FORMAT=tle`,
  // Free community ADS-B APIs: non-commercial use, max 250 NM per query, about 1 request per second each.
  // (airplanes.live closed its free API to non-feeders in 2026 and now answers HTTP 403, so it is no longer used.)
  adsb: [
    { name: 'adsb.lol', host: 'api.adsb.lol', point: (la, lo, nm) => `https://api.adsb.lol/v2/lat/${la}/lon/${lo}/dist/${nm}`, mil: 'https://api.adsb.lol/v2/mil' },
    { name: 'adsb.fi', host: 'opendata.adsb.fi', point: (la, lo, nm) => `https://opendata.adsb.fi/api/v2/lat/${la}/lon/${lo}/dist/${nm}`, mil: 'https://opendata.adsb.fi/api/v2/mil', sq: (c) => `https://opendata.adsb.fi/api/v2/sqk/${c}` },
  ],
  // OpenSky Network: every aircraft it tracks worldwide in one call. Anonymous use = 400 credits/day and a global
  // call costs 4, so Zenith Ops takes one snapshot every 30 min (48 calls = 192 credits/day per device).
  opensky: 'https://opensky-network.org/api/states/all?extended=1',
  usgs: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson',
  eonet: 'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=1200',
  // GDACS SEARCH returns at most 100 events, so ask for cyclones only, over the last 30 days (API quickstart:
  // eventlist / fromdate / todate / alertlevel). Without filters, earthquakes and floods crowd the cyclones out.
  gdacs: (days = 30) => `https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=TC&fromdate=${new Date(Date.now() - days * 864e5).toISOString().slice(0, 10)}&todate=${new Date(Date.now() + 864e5).toISOString().slice(0, 10)}&alertlevel=green;orange;red`,
  gdelt: (q) => `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(q)}&mode=ArtList&format=json&maxrecords=30&sort=DateDesc&timespan=3d`,
  world: 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-110m.json',
  stars: 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/stars.6.json',
  starnames: 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/starnames.json',
  conLines: 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/constellations.lines.json',
  conNames: 'https://cdn.jsdelivr.net/npm/d3-celestial@0.7.35/data/constellations.json',
};

export const SAT_GROUPS = {
  visual: 'Brightest (~150)',
  stations: 'Space stations',
  weather: 'Weather',
  'gps-ops': 'GPS',
  starlink: 'Starlink (heavy)',
  active: 'All active (very heavy)',
};
const SNAPSHOT_FILTER = {
  stations: /\b(ISS|ZARYA|TIANHE|CSS|WENTIAN|MENGTIAN|SHENZHOU|TIANZHOU|CREW DRAGON|DRAGON|SOYUZ|PROGRESS)\b/,
  weather: /\b(NOAA|GOES|METEOR|METOP|FENGYUN|FY-|HIMAWARI|INSAT|ELEKTRO|DMSP|SUOMI|JPSS)\b/,
  'gps-ops': /\b(NAVSTAR|GPS)\b/,
  starlink: /STARLINK/,
  visual: /\b(ISS|ZARYA|TIANHE|CSS|HST|HUBBLE|ENVISAT|SL-16|SL-8|COSMOS 2|ATLAS|DELTA|ARIANE|H-2A|CZ-|NOAA|METOP|LACROSSE|LANDSAT|ERS|ALOS|SEASAT|TERRA|AQUA)\b/,
};

// ── Satellites ────────────────────────────────────────────────────────────
function parseTle(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length - 1; ) {
    if (lines[i].startsWith('1 ') && lines[i + 1]?.startsWith('2 ')) { out.push({ name: 'NORAD ' + lines[i].slice(2, 7).trim(), l1: lines[i], l2: lines[i + 1] }); i += 2; continue; }
    if (lines[i + 1]?.startsWith('1 ') && lines[i + 2]?.startsWith('2 ')) { out.push({ name: lines[i].trim(), l1: lines[i + 1], l2: lines[i + 2] }); i += 3; continue; }
    i++;
  }
  return out;
}

function buildSats(tles) {
  const s = satjs();
  const now = Date.now();
  const out = [];
  for (const t of tles) {
    try {
      const rec = s.twoline2satrec(t.l1, t.l2);
      if (rec.error) continue;
      const epochMs = (rec.jdsatepoch + (rec.jdsatepochF || 0) - 2440587.5) * 86400000;
      out.push({ kind: 'sat', id: String(rec.satnum).trim(), name: t.name, satrec: rec, epochMs, tleAgeDays: (now - epochMs) / 86400000, l1: t.l1, l2: t.l2 });
    } catch (_) { /* bad record */ }
  }
  return out;
}

export async function loadSatellites(group = S.satGroup) {
  setStatus('sats', 'loading', { msg: SAT_GROUPS[group] || group });
  let tles, src, t;
  try {
    const r = await cachedText('tle.' + group, URLS.celestrak(group), { maxAgeMs: 6 * 3600e3, timeout: 30000 });
    tles = parseTle(r.text); src = r.src; t = r.t;
    if (!tles.length) throw new Error('empty TLE set');
  } catch (e) {
    // Offline: GodsEye's bundled CelesTrak snapshot (5 Jun 2026). Old elements => positions can be far off.
    const snap = await (await fetch('data/satellite-active.json')).json();
    const re = SNAPSHOT_FILTER[group];
    tles = snap.records.filter((r) => group === 'active' || (re && re.test(r.name))).map((r) => ({ name: r.name, l1: r.line1, l2: r.line2 }));
    src = 'bundled snapshot ' + String(snap.generatedAt).slice(0, 10); t = Date.parse(snap.generatedAt);
  }
  S.data.sats = buildSats(tles);
  updateSats(new Date(), true);
  const stale = S.data.sats.length ? S.data.sats.reduce((a, b) => a + b.tleAgeDays, 0) / S.data.sats.length : 0;
  setStatus('sats', 'ok', { n: S.data.sats.length, src, dataT: t, msg: `${SAT_GROUPS[group] || group} · mean TLE age ${stale.toFixed(1)} d` });
  emit('data', 'sats');
}

let satCursor = 0;
// Propagates satellites. For big sets only a slice is updated per call so phones/i3 stay smooth.
export function updateSats(date, all = false) {
  const s = satjs(), list = S.data.sats;
  if (!list.length || !s) return;
  const gmst = s.gstime(date);
  const obs = S.observer;
  const obsGd = { latitude: obs.lat * D2R, longitude: obs.lon * D2R, height: (obs.alt || 0) / 1000 };
  const sun = sunUnitEci(date);
  const n = all ? list.length : Math.min(list.length, list.length > 3000 ? Math.ceil(list.length / 4) : list.length);
  for (let k = 0; k < n; k++) {
    const sat = list[(satCursor + k) % list.length];
    const pv = s.propagate(sat.satrec, date);
    if (!pv || !pv.position || typeof pv.position === 'boolean' || !Number.isFinite(pv.position.x)) { sat.bad = true; continue; }
    const p = pv.position, v = pv.velocity;
    const gd = s.eciToGeodetic(p, gmst);
    sat.lat = gd.latitude * R2D; sat.lon = s.degreesLong(gd.longitude); sat.altKm = gd.height;
    sat.speed = Math.hypot(v.x, v.y, v.z);
    const look = s.ecfToLookAngles(obsGd, s.eciToEcf(p, gmst));
    sat.az = (look.azimuth * R2D + 360) % 360; sat.el = look.elevation * R2D; sat.range = look.rangeSat;
    // Cylindrical Earth-shadow test
    const dot = p.x * sun[0] + p.y * sun[1] + p.z * sun[2];
    const px = p.x - dot * sun[0], py = p.y - dot * sun[1], pz = p.z - dot * sun[2];
    sat.sunlit = !(dot < 0 && Math.hypot(px, py, pz) < 6378.137);
    sat.bad = false; sat.t = date.getTime();
  }
  satCursor = (satCursor + n) % list.length;
}

// Ground track for a satellite, minutes before/after now.
export function groundTrack(sat, date, minsBack = 45, minsAhead = 90, stepMin = 1) {
  const s = satjs(), pts = [];
  for (let m = -minsBack; m <= minsAhead; m += stepMin) {
    const d = new Date(date.getTime() + m * 60000);
    const pv = s.propagate(sat.satrec, d);
    if (!pv || !pv.position || typeof pv.position === 'boolean') continue;
    const gd = s.eciToGeodetic(pv.position, s.gstime(d));
    pts.push([s.degreesLong(gd.longitude), gd.latitude * R2D, m]);
  }
  return pts;
}

// Next pass above minEl for the observer (search 24 h, 30 s steps).
export function nextPass(sat, from, minEl = 10) {
  const s = satjs(), obs = S.observer;
  const obsGd = { latitude: obs.lat * D2R, longitude: obs.lon * D2R, height: (obs.alt || 0) / 1000 };
  let inPass = false, rise = null, maxEl = -90, maxT = null;
  for (let k = 0; k < 2880; k++) {
    const d = new Date(from.getTime() + k * 30000);
    const pv = s.propagate(sat.satrec, d);
    if (!pv || !pv.position || typeof pv.position === 'boolean') return null;
    const el = s.ecfToLookAngles(obsGd, s.eciToEcf(pv.position, s.gstime(d))).elevation * R2D;
    if (el >= minEl) {
      if (!inPass) { inPass = true; rise = d; }
      if (el > maxEl) { maxEl = el; maxT = d; }
    } else if (inPass) {
      return { rise, set: d, maxEl, maxT };
    }
  }
  return inPass ? { rise, set: null, maxEl, maxT } : null;
}

// ── Aircraft (ADS-B mirrors, GodsEye parser) ───────────────────────────────
const FT = 0.3048, KT = 0.514444;
function parseAc(ac, provider) {
  const lon = Number(ac.lon), lat = Number(ac.lat);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const baro = typeof ac.alt_baro === 'number' ? ac.alt_baro : null;
  const geom = typeof ac.alt_geom === 'number' ? ac.alt_geom : null;
  if (ac.alt_baro === 'ground' || (Number.isFinite(geom) && geom < 120)) return null;
  const gs = Number(ac.gs), trk = Number(ac.track);
  return {
    kind: 'aircraft', id: String(ac.hex || `${lon}:${lat}`).toLowerCase(),
    name: String(ac.flight || ac.r || ac.hex || 'UNKNOWN').trim(),
    reg: ac.r || '', type: ac.t || '', desc: ac.desc || '', operator: ac.ownOp || '', category: ac.category || '',
    squawk: ac.squawk || '', military: !!(ac.dbFlags & 1),
    lat0: lat, lon0: lon, lat, lon,
    altFt: Number.isFinite(baro) ? baro : geom, altKm: (Number.isFinite(baro) ? baro : Number.isFinite(geom) ? geom : 30000) * FT / 1000,
    gsKt: Number.isFinite(gs) ? gs : null, track: Number.isFinite(trk) ? trk : null,
    vsFpm: Number.isFinite(ac.baro_rate) ? ac.baro_rate : Number.isFinite(ac.geom_rate) ? ac.geom_rate : null,
    seenS: Number.isFinite(ac.seen_pos) ? ac.seen_pos : Number.isFinite(ac.seen) ? ac.seen : 0,
    provider,
  };
}

let acBusy = false, extraT = 0, extraList = [];
const lastHit = {};
// at most one request per second per provider (their published limit)
export async function paced(host, fn) {
  const wait = (lastHit[host] || 0) + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastHit[host] = Date.now();
  return fn();
}
const acList = (j) => j?.ac || j?.aircraft || [];

// OpenSky state vectors → the same aircraft objects as ADS-B Exchange-style feeds
const OS_CAT = { 2: 'A1', 3: 'A2', 4: 'A3', 5: 'A4', 6: 'A5', 7: 'A6', 8: 'A7', 9: 'B1', 10: 'B2', 11: 'B3', 12: 'B4', 14: 'B6', 15: 'B7' };
export function parseOpenSky(j) {
  const out = [], t = Number.isFinite(j?.time) ? j.time * 1000 : Date.now();
  for (const s of j?.states || []) {
    const lon = s[5], lat = s[6]; if (!Number.isFinite(lon) || !Number.isFinite(lat) || s[8]) continue;
    const baroM = Number.isFinite(s[7]) ? s[7] : Number.isFinite(s[13]) ? s[13] : null;
    if (Number.isFinite(baroM) && baroM < 40) continue;
    const fixT = Number.isFinite(s[3]) ? s[3] * 1000 : Number.isFinite(s[4]) ? s[4] * 1000 : t;
    out.push({
      kind: 'aircraft', id: String(s[0]).toLowerCase(), name: String(s[1] || '').trim() || String(s[0]).toUpperCase(),
      reg: '', type: '', desc: '', operator: '', country: s[2] || '', category: OS_CAT[s[17]] || '', squawk: s[14] || '', military: false,
      lat0: lat, lon0: lon, lat, lon,
      altFt: Number.isFinite(baroM) ? Math.round(baroM / FT) : null, altKm: (Number.isFinite(baroM) ? baroM : 9000) / 1000,
      gsKt: Number.isFinite(s[9]) ? s[9] / KT : null, track: Number.isFinite(s[10]) ? s[10] : null,
      vsFpm: Number.isFinite(s[11]) ? s[11] * 196.85 : null, seenS: Math.max(0, (t - fixT) / 1000),
      provider: 'OpenSky snapshot', snap: true, fixT,
    });
  }
  return out;
}
const SNAP = { list: [], t: 0, err: '', busy: false, tryT: Number(localStorage.getItem('zops.osTry')) || 0, nextMin: 30 };
export const openSkyState = () => SNAP;
async function loadOpenSkySnapshot() {
  const now = Date.now();
  if (SNAP.busy || (SNAP.list.length && now - SNAP.tryT < SNAP.nextMin * 60e3)) return;
  SNAP.busy = true;
  try {
    const c = await cacheGet('opensky');
    let text = null, t = 0;
    if (c && now - c.t < 30 * 60e3) { text = c.text; t = c.t; }
    else if (now - SNAP.tryT >= SNAP.nextMin * 60e3) {
      SNAP.tryT = now; try { localStorage.setItem('zops.osTry', String(now)); } catch (_) { /* ignore */ }
      try { text = await getText(URLS.opensky, { timeout: 45000 }); t = now; cachePut('opensky', text); SNAP.err = ''; SNAP.nextMin = 30; }
      catch (e) { SNAP.err = e.message; SNAP.nextMin = /429/.test(e.message) ? 60 : 10; if (c) { text = c.text; t = c.t; } }
    } else if (c) { text = c.text; t = c.t; }
    if (text) { const j = JSON.parse(text); SNAP.list = parseOpenSky(j); SNAP.t = Number.isFinite(j.time) ? j.time * 1000 : t; }
  } catch (e) { SNAP.err = e.message; } finally { SNAP.busy = false; }
}

export async function loadAircraft(global) {
  if (acBusy) return;
  acBusy = true;
  // CITY 3D far from you > centre of the map you are looking at > you
  const o = S.aircraftFocus || (global && S.mapFocus) || S.observer;
  const lat = o.lat.toFixed(3), lon = o.lon.toFixed(3), nm = 250;
  try {
    if (global) loadOpenSkySnapshot(); // in the background: worldwide picture every 30 min
    let payload = null, prov = null; const errs = [];
    for (const p of URLS.adsb) {
      try { payload = await paced(p.host, () => getJSON(p.point(lat, lon, nm), { timeout: 20000 })); prov = p; break; }
      catch (e) { errs.push(`${p.name}: ${e.message}`); }
    }
    let list = [];
    if (payload) {
      const t0 = Number.isFinite(payload.now) ? payload.now : Date.now();
      list = acList(payload).map((a) => parseAc(a, prov.name)).filter(Boolean);
      list.forEach((a) => { a.fixT = t0 - a.seenS * 1000; });
    } else if (!global || !SNAP.list.length) throw new Error(errs.join('; '));
    // maps: worldwide military + emergency squawks, refreshed once a minute, one request per second
    if (global) {
      if (prov && Date.now() - extraT > 60000) {
        extraT = Date.now(); const got = [], sq = URLS.adsb.find((p) => p.sq);
        const jobs = [[prov.mil, true, prov], ...(sq ? ['7700', '7600', '7500'].map((c) => [sq.sq(c), false, sq]) : [])];
        for (const [url, mil, pv] of jobs) {
          try {
            const j = await paced(pv.host, () => getJSON(url, { timeout: 15000 })), now = Number.isFinite(j.now) ? j.now : Date.now();
            for (const raw of acList(j)) { const a = parseAc(raw, pv.name); if (!a) continue; a.military = a.military || mil; a.fixT = now - a.seenS * 1000; got.push(a); }
          } catch (_) { /* optional extras */ }
        }
        if (got.length) extraList = got;
      }
      const have = new Map(list.map((a) => [a.id, a]));
      for (const a of extraList) { const o2 = have.get(a.id); if (o2) { o2.military = o2.military || a.military; continue; } list.push(a); have.set(a.id, a); }
      // OpenSky worldwide snapshot fills in everything outside the live 250 NM circle
      for (const a of SNAP.list) { if (have.has(a.id)) continue; const c = { ...a }; list.push(c); have.set(c.id, c); }
    }
    S.data.aircraft = list;
    S.data.aircraftScope = global ? 'global' : 'local';
    const where = S.aircraftFocus ? 'around the City 3D centre' : global && S.mapFocus ? 'around the map centre' : 'around you';
    const snapTxt = global && SNAP.list.length ? ` + ${SNAP.list.length.toLocaleString()} worldwide from the OpenSky snapshot of ${new Date(SNAP.t).toISOString().slice(11, 16)} UTC` : global && SNAP.err ? ` · OpenSky: ${SNAP.err}` : '';
    setStatus('aircraft', payload ? 'ok' : 'stale', { n: list.length, src: prov ? prov.name : 'OpenSky', msg: `${payload ? `live ${where}, 250 NM` : 'live feeds unreachable (' + errs.join('; ') + ')'}${global && payload ? ' + worldwide military/emergency' : ''}${snapTxt}` });
    emit('data', 'aircraft');
  } catch (e) {
    setStatus('aircraft', S.data.aircraft.length ? 'stale' : 'error', { msg: e.message });
  } finally { acBusy = false; }
}

// Dead-reckon aircraft between polls (max 3 min).
export function updateAircraft(date) {
  const now = date.getTime(), obs = S.observer;
  for (const a of S.data.aircraft) {
    // live fixes: up to 3 min; OpenSky snapshot: up to 15 min for cruising aircraft (flagged as estimated)
    const age = Math.max(0, (now - (a.fixT || now)) / 1000), dt = Math.min(a.snap && a.gsKt > 150 ? 900 : 180, age);
    a.est = a.snap && age > 180;
    if (a.gsKt && a.track !== null && dt > 0) {
      const p = destPoint(a.lat0, a.lon0, a.track, (a.gsKt * KT * dt) / 1000);
      a.lat = p[0]; a.lon = p[1];
    }
    if (S.data.aircraftScope === 'local' || haversineKm(obs.lat, obs.lon, a.lat, a.lon) < 600) {
      const la = lookAngles(obs, a.lat, a.lon, a.altKm);
      a.az = la.az; a.el = la.el; a.range = la.range;
    } else { a.el = -90; }
  }
}

// ── Storms: NASA EONET severe storms (with track) + GDACS tropical cyclones ─
// GDACS names storms like "Tropical Cyclone AKVAN-26": base name "akvan" for matching, "Tropical Cyclone Akvan" for display.
export const stormBaseName = (n) => String(n || '').replace(/^(super\s+)?(severe\s+)?(very\s+severe\s+)?(tropical\s+(cyclone|storm|depression)|cyclonic\s+storm|cyclone|typhoon|hurricane|storm)\s+/i, '').replace(/-\d{2}$/, '').trim().toLowerCase();
export const prettyStormName = (n) => String(n || '').replace(/\b([A-Z][A-Z'-]{2,}?)(-\d{2})?\b(?![a-z])/g, (m, w) => w[0] + w.slice(1).toLowerCase()).trim();
export const activeStorms = () => S.data.storms.filter((st) => !st.past);
export async function loadStorms() {
  setStatus('storms', 'loading');
  const storms = [];
  const errs = [];
  try {
    const p = await getJSON(URLS.eonet, { timeout: 25000 });
    for (const ev of p.events || []) {
      const cats = (ev.categories || []).map((c) => c.id);
      if (!cats.includes('severeStorms')) continue;
      const track = (ev.geometry || [])
        .filter((g) => g.type === 'Point' && Array.isArray(g.coordinates))
        .map((g) => ({ lon: g.coordinates[0], lat: g.coordinates[1], t: Date.parse(g.date), wind: Number(g.magnitudeValue), unit: g.magnitudeUnit || '' }))
        .filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lon))
        .sort((a, b) => a.t - b.t);
      if (!track.length) continue;
      const last = track[track.length - 1];
      storms.push({
        kind: 'storm', id: 'eonet-' + ev.id, name: ev.title, lat: last.lat, lon: last.lon, track,
        windKts: last.unit === 'kts' && Number.isFinite(last.wind) ? last.wind : null, updated: last.t,
        sources: (ev.sources || []).map((s) => ({ id: s.id, url: s.url })), link: ev.link, alert: null,
      });
    }
  } catch (e) { errs.push('EONET: ' + e.message); }
  try {
    const g = await getJSON(URLS.gdacs(30), { timeout: 25000 });
    const byId = new Map(); // one entry per storm: its latest episode
    for (const f of g.features || []) {
      const pr = f.properties || {};
      if (String(pr.eventtype).toUpperCase() !== 'TC') continue;
      const mod = Date.parse(pr.datemodified || pr.todate || pr.fromdate) || 0, prev = byId.get(pr.eventid);
      if (!prev || mod >= prev.mod) byId.set(pr.eventid, { f, pr, mod });
    }
    for (const { f, pr, mod } of byId.values()) {
      const c = f.geometry?.coordinates;
      if (!Array.isArray(c)) continue;
      const lon = Number(c[0]), lat = Number(c[1]);
      if (!Number.isFinite(lat)) continue;
      const to = Date.parse(pr.todate) || mod, cur = String(pr.iscurrent).toLowerCase();
      const active = cur === 'true' || (cur !== 'false' && Date.now() - to < 36 * 3600e3);
      if (!active && !(Date.now() - to < 30 * 864e5)) continue;
      const sev = pr.severitydata || {};
      const g0 = {
        alert: pr.alertlevel || null, country: pr.country || '', severity: sev.severitytext || '',
        report: pr?.url?.report || pr?.url?.details || null, geometryUrl: pr?.url?.geometry || null,
        from: pr.fromdate, to: pr.todate, gdacsName: pr.name || pr.eventname || '', eventId: pr.eventid,
        peakKmh: String(sev.severityunit || '').toLowerCase() === 'km/h' && Number.isFinite(Number(sev.severity)) ? Number(sev.severity) : null,
      };
      const base = stormBaseName(pr.eventname || pr.name);
      const sameName = (st) => base && stormBaseName(st.name) === base;
      // an ended storm only merges with a same-named one; a live one also with an EONET storm within 600 km
      const near = storms.find((st) => sameName(st) || (active && !st.past && haversineKm(st.lat, st.lon, lat, lon) < 600));
      if (near) Object.assign(near, { gdacs: g0, alert: g0.alert, country: g0.country });
      else {
        storms.push({
          kind: 'storm', id: 'gdacs-' + pr.eventid, name: prettyStormName(pr.name || `Tropical Cyclone ${pr.eventname || ''}`), lat, lon,
          track: [{ lat, lon, t: mod }], windKts: null, updated: mod, sources: [{ id: 'GDACS', url: g0.report }], gdacs: g0, alert: g0.alert, country: g0.country,
          past: !active, ended: active ? null : to,
        });
      }
    }
  } catch (e) { errs.push('GDACS: ' + e.message); }
  storms.forEach((st) => { st.past = !!st.past; });
  S.data.storms = storms;
  const live = storms.filter((st) => !st.past).length;
  setStatus('storms', errs.length === 2 ? 'error' : errs.length ? 'partial' : 'ok', { n: live, recent: storms.length - live, msg: errs.join('; ') || `EONET + GDACS · ${live} active, ${storms.length - live} ended in the last 30 days` });
  emit('data', 'storms');
}

// GDACS track/forecast geometry for one storm (loaded when the storm is selected).
export async function loadStormGeometry(storm) {
  if (!storm?.gdacs?.geometryUrl || storm.forecastGeo !== undefined) return;
  storm.forecastGeo = null;
  try { storm.forecastGeo = await getJSON(storm.gdacs.geometryUrl, { timeout: 25000 }); emit('data', 'storms'); }
  catch (e) { storm.forecastGeoErr = e.message; }
}

// ── Earthquakes (USGS) ─────────────────────────────────────────────────────
export async function loadQuakes() {
  try {
    const p = await getJSON(URLS.usgs, { timeout: 20000 });
    S.data.quakes = (p.features || []).map((f) => ({
      kind: 'quake', id: f.id, name: f.properties?.title || `M${f.properties?.mag}`, mag: Number(f.properties?.mag),
      place: f.properties?.place || '', time: f.properties?.time, url: f.properties?.url, tsunami: f.properties?.tsunami,
      lon: f.geometry?.coordinates?.[0], lat: f.geometry?.coordinates?.[1], depth: f.geometry?.coordinates?.[2],
    })).filter((q) => Number.isFinite(q.lat));
    setStatus('quakes', 'ok', { n: S.data.quakes.length, src: 'USGS', msg: 'M2.5+ past day' });
    emit('data', 'quakes');
  } catch (e) { setStatus('quakes', S.data.quakes.length ? 'stale' : 'error', { msg: e.message }); }
}

// ── News for a storm (GDELT, same API the Akvan tracker used) ─────────────
export async function loadNews(query) {
  const p = await getJSON(URLS.gdelt(query), { timeout: 20000 });
  return (p.articles || []).map((a) => ({
    title: a.title, url: a.url, domain: a.domain,
    t: /^\d{8}T\d{6}Z$/.test(a.seendate || '') ? Date.parse(a.seendate.replace(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/, '$1-$2-$3T$4:$5:$6Z')) : null,
  }));
}

// ── Static-ish data: world map + star catalog ──────────────────────────────
export async function loadWorld() {
  try {
    const r = await cachedText('world110', URLS.world, { maxAgeMs: 365 * 86400e3, bundled: 'data/countries-110m.json' });
    const topo = JSON.parse(r.text);
    S.data.world = {
      land: window.topojson.feature(topo, topo.objects.land),
      borders: window.topojson.mesh(topo, topo.objects.countries, (a, b) => a !== b),
      countries: window.topojson.feature(topo, topo.objects.countries),
    };
    setStatus('world', 'ok', { src: r.src });
    emit('data', 'world');
  } catch (e) { setStatus('world', 'error', { msg: 'map outline needs internet once: ' + e.message }); }
}

const normRa = (x) => ((x % 360) + 360) % 360;
export async function loadStars() {
  try {
    const opt = { maxAgeMs: 3650 * 86400e3 };
    const [st, nm, cl, cn] = await Promise.all([
      cachedText('stars6', URLS.stars, { ...opt, bundled: 'data/stars.6.json' }),
      cachedText('starnames', URLS.starnames, { ...opt, bundled: 'data/starnames.json' }).catch(() => null),
      cachedText('conlines', URLS.conLines, { ...opt, bundled: 'data/constellations.lines.json' }).catch(() => null),
      cachedText('connames', URLS.conNames, { ...opt, bundled: 'data/constellations.json' }).catch(() => null),
    ]);
    const now = new Date();
    const names = nm ? JSON.parse(nm.text) : {};
    const conName = {};
    if (cn) for (const f of JSON.parse(cn.text).features || []) conName[f.id] = f.properties?.en || f.properties?.name || f.id;
    const list = [];
    for (const f of JSON.parse(st.text).features || []) {
      const c = f.geometry?.coordinates;
      if (!c) continue;
      const [ra, dec] = precess(normRa(c[0]), c[1], now);
      const n = names[f.id] || {};
      const label = n.name || (n.bayer || n.flam ? `${n.bayer || n.flam} ${n.c || ''}`.trim() : '');
      list.push({ kind: 'star', id: 'HIP' + f.id, hip: f.id, ra, dec, mag: Number(f.properties?.mag), bv: Number(f.properties?.bv), name: label || `HIP ${f.id}`, proper: !!n.name, con: n.c ? conName[n.c] || n.c : '' });
    }
    list.sort((a, b) => a.mag - b.mag);
    const lines = [];
    const labels = [];
    if (cl) {
      for (const f of JSON.parse(cl.text).features || []) {
        let sx = 0, sy = 0, sz = 0;
        const segs = (f.geometry?.coordinates || []).map((seg) => seg.map(([r, d]) => {
          const p = precess(normRa(r), d, now);
          sx += Math.cos(p[1] * D2R) * Math.cos(p[0] * D2R); sy += Math.cos(p[1] * D2R) * Math.sin(p[0] * D2R); sz += Math.sin(p[1] * D2R);
          return p;
        }));
        lines.push({ id: f.id, segs });
        labels.push({ id: f.id, name: conName[f.id] || f.id, ra: normRa(Math.atan2(sy, sx) * R2D), dec: Math.atan2(sz, Math.hypot(sx, sy)) * R2D });
      }
    }
    S.data.stars = { list, lines, labels };
    setStatus('stars', 'ok', { n: list.length, src: st.src });
    emit('data', 'stars');
  } catch (e) { setStatus('stars', 'error', { msg: 'star catalog needs internet once: ' + e.message }); }
}
