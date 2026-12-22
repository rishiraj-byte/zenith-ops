// Storm Ops: everything the Akvan tracker (StormLiveViewer) had, generalised to any active storm.
//  Map + Radar (RainViewer loop, NASA GIBS daily VIIRS, GDACS polygons) · Live conditions (Open-Meteo)
//  48 h chart · Live wind/rain (Windy) · News (GDELT) · Warnings · Mindmap · Links
import { S, emit, setStatus } from './store.js';
import { getJSON } from './net.js';
import { haversineKm, bearingDeg, compass, esc, fmtAge } from './util.js';
import { ALL_CITIES as CITIES } from './ge/constants/cities.js';

export const TILE = {
  esri: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  esriRef: 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
  viirs: (date) => `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/${date}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`,
};
export const RAINVIEWER = 'https://api.rainviewer.com/public/weather-maps.json';
export const GDACS_TC_MAP = 'https://www.gdacs.org/gdacsapi/api/events/geteventlist/MAP?eventtypes=TC';
// Windy embed (ECMWF model). Overlays as in the Akvan tracker's Wind tab.
export const WINDY_OVERLAYS = [['wind', 'Wind'], ['gust', 'Gusts'], ['rain', 'Rain'], ['pressure', 'Pressure'], ['clouds', 'Clouds'], ['waves', 'Waves'], ['satellite', 'Satellite']];
export const windyUrl = (lat, lon, overlay = 'wind', zoom = 5) =>
  `https://embed.windy.com/embed2.html?lat=${lat.toFixed(2)}&lon=${lon.toFixed(2)}&detailLat=${lat.toFixed(2)}&detailLon=${lon.toFixed(2)}&zoom=${zoom}&level=surface&overlay=${overlay}&product=ecmwf&menu=&message=true&marker=true&calendar=now&pressure=true&type=map&location=coordinates&detail=&metricWind=km%2Fh&metricTemp=%C2%B0C&radarRange=-1`;

S.storm = { radar: null, radarIdx: 0, viirsDate: null, gdacsMap: null, wx: null, wxFor: null, chart: null };

// ── RainViewer radar frames ──
export async function loadRadar() {
  try {
    const j = await getJSON(RAINVIEWER, { timeout: 15000 });
    const frames = (j.radar?.past || []).concat(j.radar?.nowcast || []);
    S.storm.radar = { host: j.host, frames, nowIdx: Math.max(0, (j.radar?.past || []).length - 1) };
    S.storm.radarIdx = S.storm.radar.nowIdx;
    setStatus('radar', 'ok', { n: frames.length, src: 'RainViewer' });
  } catch (e) { setStatus('radar', 'error', { msg: e.message }); }
  emit('data', 'radar');
}
export const radarTileUrl = () => {
  const r = S.storm.radar; const f = r?.frames?.[S.storm.radarIdx];
  return f ? `${r.host}${f.path}/256/{z}/{x}/{y}/2/1_1.png` : null;
};
export function defaultViirsDate() { const n = new Date(); if (n.getUTCHours() < 10) n.setUTCDate(n.getUTCDate() - 1); return n.toISOString().slice(0, 10); }

// ── GDACS TC map features (cones, tracks, buffers) ──
export async function loadGdacsMap() {
  try { S.storm.gdacsMap = await getJSON(GDACS_TC_MAP, { timeout: 25000 }); setStatus('gdacsmap', 'ok', { n: S.storm.gdacsMap.features?.length || 0 }); }
  catch (e) { setStatus('gdacsmap', 'error', { msg: e.message }); }
  emit('data', 'storms');
}

// ── Live conditions near a storm (Open-Meteo, model analysis) ──
export function placesFor(storm) {
  const out = [{ name: 'You', lat: S.observer.lat, lon: S.observer.lon }];
  if (storm) {
    out.push({ name: storm.past ? 'Last storm position' : 'Storm centre', lat: storm.lat, lon: storm.lon });
    const near = CITIES.map((c) => ({ name: c.name, lat: c.lat ?? c.latitude, lon: c.lon ?? c.lng ?? c.longitude }))
      .filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon))
      .map((c) => ({ ...c, d: haversineKm(storm.lat, storm.lon, c.lat, c.lon) }))
      .filter((c) => c.d < 900).sort((a, b) => a.d - b.d).slice(0, 8);
    out.push(...near);
  }
  return out;
}
export async function loadConditions(storm) {
  const places = placesFor(storm);
  const lat = places.map((p) => p.lat.toFixed(3)).join(','), lon = places.map((p) => p.lon.toFixed(3)).join(',');
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=precipitation,wind_speed_10m,wind_gusts_10m,wind_direction_10m,pressure_msl&hourly=precipitation,wind_gusts_10m&forecast_days=3&timezone=auto`;
  try {
    let j = await getJSON(url, { timeout: 20000 });
    if (!Array.isArray(j)) j = [j];
    S.storm.wx = places.map((p, i) => ({ ...p, cur: j[i]?.current || null, hourly: j[i]?.hourly || null }));
    S.storm.wxFor = storm?.id || null; S.storm.wxT = Date.now();
    setStatus('stormwx', 'ok', { msg: 'Open-Meteo model' });
  } catch (e) { setStatus('stormwx', 'error', { msg: e.message }); }
  emit('data', 'stormwx');
}

export function conditionsTable() {
  const wx = S.storm.wx;
  if (!wx) return '<div class="dim">Loading live conditions…</div>';
  const col = (g) => (g >= 90 ? '#ff3b30' : g >= 60 ? '#ff9f1a' : g >= 40 ? '#ffd23f' : 'inherit');
  return `<table class="wx"><tr><th>Place</th><th>Wind</th><th>Gust</th><th>Rain</th><th>hPa</th></tr>${wx.map((p) => {
    const c = p.cur; if (!c) return `<tr><td>${esc(p.name)}</td><td colspan="4" class="dim">—</td></tr>`;
    return `<tr><td>${esc(p.name)}${p.d ? `<small> ${Math.round(p.d)} km</small>` : ''}</td><td>${Math.round(c.wind_speed_10m)} ${compass(c.wind_direction_10m)}</td><td style="color:${col(c.wind_gusts_10m)}">${Math.round(c.wind_gusts_10m)}</td><td>${c.precipitation}</td><td>${Math.round(c.pressure_msl)}</td></tr>`;
  }).join('')}</table><div class="hint">km/h · mm · Open-Meteo model analysis (not station readings) · ${fmtAge(Date.now() - (S.storm.wxT || Date.now()))} ago</div>`;
}

// 48 h chart for your location: rain bars (mm/h) + gust line (km/h)
export function drawChart(canvas) {
  const me = S.storm.wx?.[0]?.hourly;
  const ctx = canvas.getContext('2d'), W = (canvas.width = canvas.clientWidth * 2), H = (canvas.height = 300);
  ctx.clearRect(0, 0, W, H);
  if (!me) { ctx.fillStyle = '#9aa4b2'; ctx.font = '22px monospace'; ctx.fillText('No forecast yet', 20, 40); return; }
  const now = Date.now();
  let i0 = me.time.findIndex((t) => Date.parse(t) >= now - 3600e3); if (i0 < 0) i0 = 0;
  const n = Math.min(48, me.time.length - i0), p = 44;
  const rain = me.precipitation.slice(i0, i0 + n), gust = me.wind_gusts_10m.slice(i0, i0 + n);
  const rMax = Math.max(4, ...rain), gMax = Math.max(40, ...gust);
  const x = (i) => p + (i / (n - 1)) * (W - 2 * p);
  ctx.strokeStyle = 'rgba(255,255,255,.15)'; ctx.lineWidth = 1;
  for (let k = 0; k <= 4; k++) { const y = p + (k / 4) * (H - 2 * p); ctx.beginPath(); ctx.moveTo(p, y); ctx.lineTo(W - p, y); ctx.stroke(); }
  ctx.fillStyle = 'rgba(90,169,255,.75)';
  rain.forEach((r, i) => { const h = (r / rMax) * (H - 2 * p); ctx.fillRect(x(i) - 4, H - p - h, 8, h); });
  ctx.strokeStyle = '#ff9f1a'; ctx.lineWidth = 3; ctx.beginPath();
  gust.forEach((g, i) => { const y = H - p - (g / gMax) * (H - 2 * p); i ? ctx.lineTo(x(i), y) : ctx.moveTo(x(i), y); }); ctx.stroke();
  ctx.fillStyle = '#ddd'; ctx.font = '20px monospace';
  ctx.fillText(`rain (bars) max ${rMax.toFixed(1)} mm/h`, p, 28); ctx.fillStyle = '#ff9f1a'; ctx.fillText(`gust (line) max ${Math.round(gMax)} km/h`, W / 2, 28);
  ctx.fillStyle = '#9aa4b2';
  for (let i = 0; i < n; i += 12) ctx.fillText(new Date(Date.parse(me.time[i0 + i])).toLocaleString([], { weekday: 'short', hour: '2-digit' }), x(i) - 30, H - 10);
}

// Forecast landfall: first forecast/track point that lies over land (computed from the GDACS geometry).
export function estimateLandfall(storm) {
  const land = S.data.world?.land, g = storm?.forecastGeo;
  if (!land || !g || !window.d3) return null;
  const pts = [];
  for (const f of g.features || []) {
    const t = f.geometry?.type;
    if (t === 'LineString') pts.push(...f.geometry.coordinates);
    if (t === 'Point') pts.push(f.geometry.coordinates);
  }
  for (const c of pts) {
    if (window.d3.geoContains(land, c)) {
      const city = CITIES.map((k) => ({ k, d: haversineKm(c[1], c[0], k.lat ?? k.latitude, k.lon ?? k.lng ?? k.longitude) })).sort((a, b) => a.d - b.d)[0];
      return { lat: c[1], lon: c[0], near: city ? `${Math.round(city.d)} km ${compass(bearingDeg(city.k.lat ?? city.k.latitude, city.k.lon ?? city.k.lng ?? city.k.longitude, c[1], c[0]))} of ${city.k.name}` : '' };
    }
  }
  return { none: true };
}

// Impact mindmap built only from live data (Akvan tracker's "Mindmap", automated)
export function mindmap(storm) {
  if (!storm) return '';
  const tr = storm.track || [], last = tr[tr.length - 1], first = tr[0];
  const winds = tr.map((t) => t.wind).filter(Number.isFinite);
  const trend = winds.length > 1 ? (winds[winds.length - 1] > winds[winds.length - 2] ? 'strengthening' : winds[winds.length - 1] < winds[winds.length - 2] ? 'weakening' : 'steady') : 'unknown';
  const d = haversineKm(S.observer.lat, S.observer.lon, storm.lat, storm.lon);
  const lf = estimateLandfall(storm);
  const gusty = (S.storm.wx || []).filter((p) => p.cur && p.cur.wind_gusts_10m >= 40 && p.name !== 'Storm centre').map((p) => `${p.name} ${Math.round(p.cur.wind_gusts_10m)} km/h`);
  const wet = (S.storm.wx || []).filter((p) => p.cur && p.cur.precipitation >= 1).map((p) => `${p.name} ${p.cur.precipitation} mm`);
  const node = (t, kids) => `<li><span class="node">${t}</span>${kids && kids.length ? `<ul>${kids.map((k) => `<li>${k}</li>`).join('')}</ul>` : ''}</li>`;
  return `<div class="mm"><ul><li><span class="node n-core">${esc(storm.name)}${storm.alert ? ' · GDACS ' + esc(storm.alert) : ''}</span><ul>
    ${node('TRACK', [`${tr.length} fixes since ${first?.t ? new Date(first.t).toLocaleString() : '—'}`, last?.t ? `last fix ${fmtAge(Date.now() - last.t)} ago at ${last.lat.toFixed(1)}°, ${last.lon.toFixed(1)}°` : ''].filter(Boolean))}
    ${node('INTENSITY', [winds.length ? `${winds[winds.length - 1]} kt now · peak ${Math.max(...winds)} kt` : 'no wind data', `trend: ${trend}`, storm.gdacs?.severity ? esc(storm.gdacs.severity) : ''].filter(Boolean))}
    ${node('LANDFALL (computed)', [lf?.none ? 'forecast geometry stays over water' : lf ? `forecast track meets land near ${lf.lat.toFixed(1)}°, ${lf.lon.toFixed(1)}° (${esc(lf.near)})` : 'select storm to load GDACS forecast'])}
    ${node('YOU', [`${Math.round(d).toLocaleString()} km ${compass(bearingDeg(S.observer.lat, S.observer.lon, storm.lat, storm.lon))} of you`])}
    ${node('WIND NOW (≥40 km/h gusts)', gusty.length ? gusty : ['none of the sampled places'])}
    ${node('RAIN NOW', wet.length ? wet : ['no rain ≥1 mm at sampled places'])}
  </ul></li></ul></div><div class="hint">Built automatically from EONET/GDACS/Open-Meteo data. Model values are not official warnings.</div>`;
}

export function stormLinks(storm) {
  const L = [];
  (storm?.sources || []).forEach((s) => s.url && L.push([s.id, s.url]));
  if (storm?.gdacs?.report) L.push(['GDACS report', storm.gdacs.report]);
  const lon = storm?.lon ?? S.observer.lon, lat = storm?.lat ?? S.observer.lat;
  if (lon > 30 && lon < 105 && lat > -5 && lat < 40) L.push(['IMD RSMC New Delhi', 'https://rsmcnewdelhi.imd.gov.in/'], ['MOSDAC (ISRO) satellite', 'https://mosdac.gov.in/']);
  if (lon < -30 || lon > 160) L.push(['NOAA NHC', 'https://www.nhc.noaa.gov/']);
  if (lon > 100 && lon < 180 && lat > 0) L.push(['JMA typhoon', 'https://www.jma.go.jp/bosai/map.html#contents=typhoon']);
  L.push(['JTWC', 'https://www.metoc.navy.mil/jtwc/jtwc.html'], ['zoom.earth satellite loop', 'https://zoom.earth/'], ['Windy.com', `https://www.windy.com/?${lat.toFixed(1)},${lon.toFixed(1)},5`], ['GDACS', 'https://www.gdacs.org/']);
  return L;
}
