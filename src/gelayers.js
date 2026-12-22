// All GodsEye layers, driven by GodsEye's own fetch + parse code (src/ge/*, extracted unchanged).
// Every item is adapted to one shape so the globe, flat map, AR view and info card can all use it:
//   { kind:'ge', layer, id, name, lat, lon, color, poly?:[[lon,lat],...], circleKm?, fields:{...}, raw }
import { S, emit, setStatus } from './store.js';
import { API_URLS, POLL_INTERVALS, LAYER_DEFS, SURVEILLANCE_PRIMARY_LAYERS } from './ge/constants/dataSources.js';
import { RESTRICTED_AIRSPACE, FORBIDDEN_ZONES } from './ge/constants/staticData.js';
import { WORLDCAMS_FEEDS } from './ge/constants/worldcamsFeeds.js';
import { myCamFeeds } from './live.js';
import * as AQ from './ge/layers/AirQualityLayer.js';
import * as AP from './ge/layers/AirportsLayer.js';
import * as AH from './ge/layers/AviationHazardsLayer.js';
import * as CF from './ge/layers/ConflictLayer.js';
import * as DI from './ge/layers/DisasterLayer.js';
import * as FI from './ge/layers/FireHotspotsLayer.js';
import * as HZ from './ge/layers/HazardsLayer.js';
import * as MT from './ge/layers/MetarLayer.js';
import * as MB from './ge/layers/MilitaryBasesLayer.js';
import * as OB from './ge/layers/OceanBuoysLayer.js';
import * as PG from './ge/layers/PowerGridLayer.js';
import * as SS from './ge/layers/SeismicStationsLayer.js';
import * as SF from './ge/layers/SolarFlaresLayer.js';
import * as SW from './ge/layers/SpaceWeatherLayer.js';
import * as VO from './ge/layers/VolcanoesLayer.js';
import * as WA from './ge/layers/WeatherAlertsLayer.js';
import * as WX from './ge/layers/WeatherLayer.js';
import * as AC from './ge/layers/AircraftLayer.js';
import * as TR from './ge/layers/TrafficLayer.js';
import * as MAR from './ge/layers/MaritimeLayer.js';
import { normalizeCaltransFeed, normalize511Feeds, normalizeTflFeeds, mergeFeeds, prioritizeFeeds } from './ge/services/cctvFeeds.js';
import { discoverYouTubeLiveFeeds } from './ge/services/feedDiscovery.js';
import { getText, getJSON, cacheGet, cachePut, cachedText } from './net.js';

// Extra open camera networks (v4), both published as open data by road authorities:
// Fintraffic Digitraffic weather cameras (Finland, CC BY 4.0; images refresh about every 10 min) and
// LTA traffic cameras via data.gov.sg (Singapore Open Data Licence; API key optional, rate-limited without).
const DIGITRAFFIC_CAMS = 'https://tie.digitraffic.fi/api/weathercam/v1/stations';
const SG_TRAFFIC_IMAGES = 'https://api.data.gov.sg/v1/transport/traffic-images';
export function digitrafficFeeds(geo) {
  return (geo?.features || []).flatMap((f) => {
    const p = f.properties || {}, c = f.geometry?.coordinates || [];
    if (p.collectionStatus && p.collectionStatus !== 'GATHERING') return [];
    const live = (p.presets || []).filter((x) => x && x.inCollection);
    if (!live.length || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) return [];
    const img = `https://weathercam.digitraffic.fi/${live[0].id}.jpg`;
    return [{ id: 'fi-' + live[0].id, name: String(p.name || live[0].id).replace(/_/g, ' '), lat: c[1], lng: c[0], url: img, fallbackUrl: img, refreshSec: 600, presets: live.map((x) => x.id), source: 'Fintraffic Digitraffic, Finland', detailsUrl: 'https://www.digitraffic.fi/en/road-traffic/' }];
  });
}
export function sgTrafficFeeds(j) {
  return (j?.items?.[0]?.cameras || []).filter((c) => Number.isFinite(c?.location?.latitude) && c.image).map((c) => ({
    id: 'sg-' + c.camera_id, name: 'Singapore LTA camera ' + c.camera_id, lat: c.location.latitude, lng: c.location.longitude,
    url: c.image, fallbackUrl: c.image, noBust: true, snapshotAt: c.timestamp, source: 'LTA via data.gov.sg, Singapore',
  }));
}

// Layers that Zenith Ops already draws with its own richer engines (kept in sync with GodsEye's list).
export const NATIVE = { aircraft: 'aircraft', satellites: 'sats', seismic: 'quakes' };
// GodsEye's store also has a weather-alerts layer (WeatherAlertsLayer.jsx) that LAYER_DEFS doesn't list.
if (!LAYER_DEFS.weatherAlerts) LAYER_DEFS.weatherAlerts = { label: 'WX ALERTS', color: '#fbbf24', icon: '⚠', description: 'Active US National Weather Service alerts (polygons).' };
export const GROUPS = { primary: SURVEILLANCE_PRIMARY_LAYERS, others: Object.keys(LAYER_DEFS).filter((k) => !SURVEILLANCE_PRIMARY_LAYERS.includes(k)) };
export { LAYER_DEFS };

const get = (o, ...ks) => { for (const k of ks) if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined; };
const HIDE = new Set(['centroid', 'position', 'id', 'lat', 'lng', 'lon', 'latitude', 'longitude', 'color', 'positionsFlat', 'positions', 'icon', 'iconUrl', 'entity', '_layerType', 'style', 'raw', 'rows', 'coordinates', 'geometry', 'ytChannel', 'mine']);

function adapt(layer, o, extra = {}) {
  if (!o) return null;
  let lat = Number(get(o, 'lat', 'latitude')), lon = Number(get(o, 'lon', 'lng', 'longitude'));
  let poly = null;
  if (Array.isArray(o.positionsFlat) && o.positionsFlat.length >= 6) {
    poly = []; for (let i = 0; i + 1 < o.positionsFlat.length; i += 2) poly.push([o.positionsFlat[i], o.positionsFlat[i + 1]]);
  }
  if (!Number.isFinite(lat) && Array.isArray(o.center)) { lon = o.center[0]; lat = o.center[1]; }
  for (const c of [o.centroid, o.position, o.center]) { // object-style positions ({lat, lon|lng})
    if (!Number.isFinite(lat) && c && typeof c === 'object' && !Array.isArray(c)) { lat = Number(c.lat ?? c.latitude); lon = Number(c.lon ?? c.lng ?? c.longitude); }
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const fields = {};
  for (const [k, v] of Object.entries(o)) {
    if (HIDE.has(k) || v === null || v === undefined || v === '' || v === 'N/A') continue;
    if (typeof v === 'object') continue;
    fields[k] = v;
  }
  const color = typeof o.color === 'string' ? o.color : o.style?.color || LAYER_DEFS[layer]?.color || '#fff';
  return { kind: 'ge', layer, id: `${layer}:${o.id ?? `${lat.toFixed(3)},${lon.toFixed(3)}`}`, name: String(get(o, 'name', 'title', 'label') || LAYER_DEFS[layer]?.label || layer), lat, lon, color, poly, fields, raw: o, ...extra };
}
const adaptAll = (layer, list, extra) => (list || []).map((o) => adapt(layer, o, extra)).filter(Boolean);
const chunk = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
let eonetCache = null;
async function eonet() {
  if (eonetCache && Date.now() - eonetCache.t < 110000) return eonetCache.p;
  const p = await getJSON(API_URLS.EONET_OPEN_EVENTS, { timeout: 25000 });
  eonetCache = { t: Date.now(), p };
  return p;
}
export const eonetPayload = eonet;

// ── Loaders: same calls, URLs, fallbacks and limits as each GodsEye *Layer component ──
const L = {
  async airports() {
    let t; try { t = await AP.fetchTextWithTimeout(API_URLS.OURAIRPORTS_AIRPORTS_CSV); } catch (_) { t = await AP.fetchTextWithTimeout(API_URLS.OURAIRPORTS_AIRPORTS_CSV_PROXY); }
    return adaptAll('airports', AP.parseOurAirportsCsv(t));
  },
  async hazards() { return adaptAll('hazards', HZ.normalizeEonetEvents(await eonet())); },
  async disasters() { return adaptAll('disasters', DI.normalizeDisasterEvents(await DI.fetchJsonWithTimeout(API_URLS.GDACS_EVENTS))); },
  async conflicts() { return adaptAll('conflicts', CF.parseConflictBindings(await CF.fetchJsonWithTimeout(API_URLS.WIKIDATA_SPARQL, CF.WIKIDATA_CONFLICT_QUERY))); },
  async maritime() {
    const m = await (await fetch('manifests/maritime-ports.json')).json();
    const ports = adaptAll('maritime', m.ports, { sub: 'port' });
    return ports.concat(Array.from(aisVessels.values()));
  },
  async oceanBuoys() {
    let raw = null, err;
    for (const u of [API_URLS.NDBC_LATEST_OBS, API_URLS.NDBC_LATEST_OBS_PROXY, API_URLS.NDBC_LATEST_OBS_PROXY_ALT]) { try { raw = await OB.fetchTextWithTimeout(u); if (raw) break; } catch (e) { err = e; } }
    if (!raw) throw err || new Error('NDBC unavailable');
    return adaptAll('oceanBuoys', OB.normalizeBuoyRows(raw));
  },
  async volcanoes() {
    let x; try { x = await VO.fetchTextWithTimeout(API_URLS.VOLCANO_WEEKLY_RSS); } catch (_) { x = await VO.fetchTextWithTimeout(API_URLS.VOLCANO_WEEKLY_RSS_PROXY); }
    return adaptAll('volcanoes', VO.parseWeeklyVolcanoFeed(x));
  },
  async spaceWeather() { return adaptAll('spaceWeather', SW.normalizeAuroraGrid(await SW.fetchJsonWithTimeout(API_URLS.SWPC_AURORA_LATEST)), { grid: true }); },
  async metar() {
    const res = await Promise.allSettled(MT.METAR_BBOXES.map((b) => MT.fetchMetarRegion(b)));
    const rows = res.filter((r) => r.status === 'fulfilled').flatMap((r) => r.value || []);
    if (!rows.length) throw new Error('aviationweather.gov unreachable');
    return adaptAll('metar', MT.normalizeMetarRows(rows));
  },
  async fireHotspots() {
    try { return adaptAll('fireHotspots', FI.normalizeHotspots(await FI.fetchFireCsv())); }
    catch (_) { return adaptAll('fireHotspots', FI.normalizeEonetWildfireEvents(await eonet()), { fallback: 'EONET wildfires' }); }
  },
  async aviationHazards() {
    const [a, s, m] = await Promise.allSettled([
      AH.fetchFromCandidates([API_URLS.AIRSIGMET, API_URLS.AIRSIGMET_PROXY, API_URLS.AIRSIGMET_PROXY_ALT]),
      AH.fetchFromCandidates([API_URLS.SIGMET, API_URLS.SIGMET_PROXY, API_URLS.SIGMET_PROXY_ALT]),
      AH.fetchFromCandidates([API_URLS.METAR_GLOBAL, `${API_URLS.METAR_PROXY_BASE}${encodeURIComponent(API_URLS.METAR_GLOBAL)}`, `${API_URLS.METAR_PROXY_ALT_BASE}-180,-90,180,90&hours=2&format=json`]),
    ]);
    const out = [];
    if (a.status === 'fulfilled') out.push(...AH.normalizeHazards(a.value));
    if (s.status === 'fulfilled') out.push(...AH.normalizeHazards(s.value));
    if (m.status === 'fulfilled') out.push(...AH.normalizeMetarHazards(m.value));
    if (!out.length && a.status === 'rejected' && s.status === 'rejected') throw a.reason;
    return adaptAll('aviationHazards', out);
  },
  async solarFlares() { return adaptAll('solarFlares', SF.normalizeSolarFlares(await SF.fetchJsonWithTimeout(API_URLS.SWPC_XRAY_FLARES_7D)), { note: 'Plotted at the observing GOES satellite’s sub-point (GodsEye convention), not a ground location.' }); },
  async seismicStations() {
    let t; try { t = await SS.fetchTextWithTimeout(SS.buildIrisStationsQueryUrl()); } catch (_) { t = await SS.fetchTextWithTimeout(API_URLS.IRIS_STATIONS_TEXT); }
    return adaptAll('seismicStations', SS.parseStationRows(t));
  },
  async weatherAlerts() { return adaptAll('weatherAlerts', WA.normalizeAlerts(await WA.fetchJsonWithTimeout(API_URLS.NWS_ALERTS_ACTIVE))); },
  async weather() {
    const nodes = WX.buildWeatherNodes();
    const groups = chunk(nodes, 40);
    const resp = await Promise.all(groups.map((g) => WX.fetchWeatherBatch(g)));
    let items = groups.flatMap((g, i) => WX.normalizeWeatherResponse(g, resp[i]));
    return adaptAll('weather', items);
  },
  async airQuality() {
    const groups = chunk(AQ.AIR_QUALITY_NODES, AQ.BATCH_SIZE);
    const out = [];
    for (const g of groups) out.push(...AQ.normalizeAirQualityBatch(g, await AQ.fetchAirQualityBatch(g)));
    return adaptAll('airQuality', out);
  },
  async powerGrid() {
    const [o, p] = await Promise.allSettled([PG.fetchOutages(), PG.fetchPowerPlantsCsv()]);
    const out = [];
    if (o.status === 'fulfilled') out.push(...PG.normalizeOutages(o.value));
    if (p.status === 'fulfilled') out.push(...PG.normalizePowerPlants(p.value));
    if (!out.length) throw (o.reason || p.reason || new Error('no power data'));
    return adaptAll('powerGrid', out);
  },
  async cctv() {
    const man = S.sharedCache?.cctvManifest || await (await fetch('manifests/cctv-verified.json')).json();
    const [ca, on, ab, tfl, fi, sg] = await Promise.allSettled([
      getText(API_URLS.CAMERA_CALTRANS_CATALOG, { timeout: 20000 }),
      getJSON(API_URLS.CAMERA_ONTARIO_511, { timeout: 20000 }),
      getJSON(API_URLS.CAMERA_ALBERTA_511, { timeout: 20000 }),
      getJSON(API_URLS.CAMERA_TFL_JAMCAMS, { timeout: 20000 }),
      cachedText('digitrafficCams', DIGITRAFFIC_CAMS, { maxAgeMs: 24 * 3600e3, timeout: 30000 }).then((r) => JSON.parse(r.text)),
      getJSON(SG_TRAFFIC_IMAGES, { timeout: 20000 }),
    ]);
    const groups = [man.feeds || []];
    if (ca.status === 'fulfilled') groups.push(normalizeCaltransFeed(ca.value, 2400));
    if (on.status === 'fulfilled') groups.push(normalize511Feeds(on.value, 'Ontario 511', 'Ontario', 850, 'https://511on.ca'));
    if (ab.status === 'fulfilled') groups.push(normalize511Feeds(ab.value, 'Alberta 511', 'Alberta', 600, 'https://511.alberta.ca'));
    if (tfl.status === 'fulfilled') groups.push(normalizeTflFeeds(tfl.value, 900));
    if (fi.status === 'fulfilled') { const f = digitrafficFeeds(fi.value); groups.push(f); log(`Finland Digitraffic weather cameras: ${f.length}`); } else log('Digitraffic cameras: ' + fi.reason?.message, 'err');
    if (sg.status === 'fulfilled') { const f = sgTrafficFeeds(sg.value); groups.push(f); log(`Singapore LTA traffic cameras: ${f.length}`); } else log('Singapore cameras: ' + sg.reason?.message, 'err');
    groups.push(WORLDCAMS_FEEDS.filter((f) => Number.isFinite(f.lat)));
    groups.unshift(myCamFeeds().filter((f) => Number.isFinite(f.lat))); // your own camera links with a location
    if (window.__ZENV?.VITE_YOUTUBE_API_KEY) { // GodsEye YouTube live discovery (needs a Data API v3 key)
      // GodsEye runs 20 searches (~100 quota units each = ~2,000 units). The CCTV layer refreshes every 15 min,
      // so discovery results are cached for 12 h to stay far below the API's daily quota.
      try {
        const c = await cacheGet('ytLiveFeeds'); let yt, src = 'cache';
        if (c && Date.now() - c.t < 12 * 3600e3) yt = JSON.parse(c.text);
        else { yt = await discoverYouTubeLiveFeeds(10); src = 'live'; if (yt.length) cachePut('ytLiveFeeds', JSON.stringify(yt)); }
        groups.push(yt); log(`YouTube live discovery: ${yt.length} geolocated live streams (${src}, refreshed every 12 h)`);
      } catch (e) { log('YouTube discovery: ' + e.message, 'err'); }
    }
    return adaptAll('cctv', prioritizeFeeds(mergeFeeds(groups)), { cam: true });
  },
  async traffic() {
    const base = S.data.layers.cctv?.items?.length ? S.data.layers.cctv.items.map((x) => x.raw) : WORLDCAMS_FEEDS;
    return adaptAll('traffic', base.filter((f) => TR.looksTrafficRelated(f) && (f.videoUrl || f.url)), { cam: true });
  },
  async militaryActivity() {
    return S.data.aircraft.filter((a) => a.flightClass === 'military').map((a) => ({ kind: 'ge', layer: 'militaryActivity', id: 'militaryActivity:' + a.id, name: a.name, lat: a.lat, lon: a.lon, color: LAYER_DEFS.militaryActivity.color, fields: { callsign: a.name, hex: a.id.toUpperCase(), type: a.type, registration: a.reg, operator: a.operator, altitudeFt: a.altFt, speedKt: a.gsKt, squawk: a.squawk }, ref: { kind: 'aircraft', id: a.id } }));
  },
  async militaryBases() {
    const groups = [];
    try {
      const r = await getJSON(API_URLS.MILITARY_BASES_NTAD, { timeout: 25000 });
      groups.push((r.features || []).map(MB.normalizeNtdBase).filter(Boolean));
    } catch (_) { /* NTAD down: OSM snapshot still loads */ }
    groups.push(await MB.buildOsmBaseList());
    return adaptAll('militaryBases', MB.mergeAndDedupeBases(groups));
  },
  async forbiddenZones() { return adaptAll('forbiddenZones', FORBIDDEN_ZONES).map((z) => ({ ...z, circleKm: (z.raw.radius || 0) / 1000 })); },
  async airspace() { return adaptAll('airspace', RESTRICTED_AIRSPACE).map((z) => ({ ...z, circleKm: (z.raw.radius || 0) / 1000 })); },
};
const DERIVED = new Set(['militaryActivity', 'traffic']);

// ── AIS live vessels (GodsEye: aisstream.io WebSocket, needs a free API key) ──
const aisVessels = new Map();
let aisWs = null;
export function startAis(key) {
  try { aisWs?.close(); } catch (_) { /* ignore */ }
  aisWs = null;
  if (!key) return;
  try {
    aisWs = new WebSocket(API_URLS.AISSTREAM_WS);
    aisWs.onopen = () => { // same subscription GodsEye sends (it tries both key spellings)
      const base = { BoundingBoxes: [[[90, -180], [-90, 180]]], FilterMessageTypes: ['PositionReport', 'ShipStaticData'] };
      aisWs.send(JSON.stringify({ ...base, APIKey: key }));
      aisWs.send(JSON.stringify({ ...base, Apikey: key }));
    };
    aisWs.onmessage = async (ev) => {
      try {
        const txt = typeof ev.data === 'string' ? ev.data : await ev.data.text();
        for (const msg of MAR.toAisMessageList(JSON.parse(txt))) {
          const p = MAR.normalizeAisPosition(msg);
          if (p) { const prev = aisVessels.get(p.mmsi)?.raw || {}; const it = adapt('maritime', { ...prev, ...p, id: 'ais-' + p.mmsi }, { sub: 'vessel' }); if (it) aisVessels.set(p.mmsi, it); }
          const st = MAR.normalizeAisStatic(msg);
          if (st && aisVessels.has(st.mmsi)) { const v = aisVessels.get(st.mmsi); Object.assign(v.raw, st); Object.assign(v.fields, st); v.name = st.name || v.name; }
        }
        if (aisVessels.size > 20000) aisVessels.delete(aisVessels.keys().next().value);
      } catch (_) { /* skip bad frame */ }
    };
    aisWs.onerror = () => setStatus('ge:maritime', 'partial', { msg: 'AIS stream error (check key)' });
  } catch (e) { setStatus('ge:maritime', 'partial', { msg: 'AIS: ' + e.message }); }
}

// ── Scheduler ──
const timers = {};
const POLL = {
  airports: POLL_INTERVALS.AIRPORTS, hazards: POLL_INTERVALS.HAZARDS, disasters: POLL_INTERVALS.DISASTERS, conflicts: POLL_INTERVALS.CONFLICTS,
  maritime: 60000, oceanBuoys: POLL_INTERVALS.OCEAN_BUOYS, volcanoes: POLL_INTERVALS.VOLCANOES, spaceWeather: POLL_INTERVALS.SPACE_WEATHER,
  metar: POLL_INTERVALS.METAR, fireHotspots: POLL_INTERVALS.FIRE_HOTSPOTS, aviationHazards: POLL_INTERVALS.AIR_HAZARDS, solarFlares: POLL_INTERVALS.SOLAR_FLARES,
  seismicStations: POLL_INTERVALS.SEISMIC_STATIONS, weather: POLL_INTERVALS.WEATHER, weatherAlerts: POLL_INTERVALS.WEATHER_ALERTS, airQuality: POLL_INTERVALS.AIR_QUALITY, powerGrid: POLL_INTERVALS.POWER_GRID,
  cctv: 15 * 60e3, traffic: 15 * 60e3, militaryActivity: 15000, militaryBases: 86400000, forbiddenZones: 0, airspace: 0,
};
export const geEnabled = (id) => !!S.geLayers[id];
export const geIds = () => Object.keys(L);

export async function loadLayer(id) {
  const st = (S.data.layers[id] = S.data.layers[id] || { items: [] });
  if (st.busy) return;
  st.busy = true;
  setStatus('ge:' + id, 'loading');
  log(`${LAYER_DEFS[id]?.label || id}: fetching…`);
  try {
    const items = await L[id]();
    st.items = items; st.t = Date.now(); st.err = null;
    setStatus('ge:' + id, 'ok', { n: items.length });
    log(`${LAYER_DEFS[id]?.label || id}: ${items.length.toLocaleString()} items`);
    emit('data', 'ge:' + id);
  } catch (e) {
    st.err = e.message;
    setStatus('ge:' + id, st.items.length ? 'stale' : 'error', { msg: e.message });
    log(`${LAYER_DEFS[id]?.label || id}: ERROR ${e.message}`, 'err');
  } finally { st.busy = false; }
}

export function setLayer(id, on) {
  S.geLayers[id] = !!on;
  clearInterval(timers[id]);
  if (!on) { emit('data', 'ge:' + id); return; }
  loadLayer(id);
  const ms = POLL[id];
  if (ms) timers[id] = setInterval(() => { if (!document.hidden) loadLayer(id); }, Math.max(15000, ms));
}

export function startEnabled() { for (const id of Object.keys(L)) if (S.geLayers[id]) setLayer(id, true); }
export function refreshDerived() { for (const id of DERIVED) if (S.geLayers[id]) loadLayer(id); }

// Flight classes exactly as GodsEye: passenger / cargo / military / private / unknown
export function classifyAircraft(a) {
  try { a.flightClass = a.military ? 'military' : AC.classifyFlight({ callsign: a.name, operator: a.operator, aircraftType: a.type, categoryCode: a.category }); }
  catch (_) { a.flightClass = 'unknown'; }
  return a.flightClass;
}

// Event log (GodsEye SysTerminal)
export function log(msg, level = 'info') {
  S.log.push({ t: Date.now(), msg, level });
  if (S.log.length > 400) S.log.splice(0, S.log.length - 400);
  emit('log');
}
