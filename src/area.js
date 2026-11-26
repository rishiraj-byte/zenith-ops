// FIND → area search: geocode a place, fly every map there and list everything inside that area.
import { S, emit } from './store.js';
import { esc, haversineKm, fmtLatLon, compass, bearingDeg } from './util.js';
import { getJSON } from './net.js';
import { CATS, itemDef } from './cats.js';
import { NATIVE } from './gelayers.js';

const D2R = Math.PI / 180;
export function boxAround(lat, lon, km) {
  const dLat = km / 110.574, dLon = km / (111.32 * Math.max(0.05, Math.cos(lat * D2R)));
  return { s: Math.max(-90, lat - dLat), n: Math.min(90, lat + dLat), w: lon - dLon, e: lon + dLon };
}
const wrap = (x) => ((((x + 180) % 360) + 360) % 360) - 180;
export function inBox(b, lat, lon) {
  if (!(lat >= b.s && lat <= b.n)) return false;
  if (b.e - b.w >= 360) return true;
  const w = wrap(b.w), e = wrap(b.e), x = wrap(lon);
  return w <= e ? x >= w && x <= e : x >= w || x <= e; // box crossing the 180° meridian
}
export const boxCenter = (b) => ({ lat: (b.s + b.n) / 2, lon: wrap((b.w + b.e) / 2) });

// Nominatim (OpenStreetMap) first: it returns a bounding box for cities, regions and countries.
// Open-Meteo geocoding is the fallback (place points only, so a box is drawn around them).
export async function geocode(q) {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(q);
  if (m) {
    const lat = Number(m[1]), lon = Number(m[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return [{ name: fmtLatLon(lat, lon), detail: 'Coordinates · 50 km box', lat, lon, bbox: boxAround(lat, lon, 50), src: 'coordinates' }];
  }
  try {
    const r = await getJSON(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=${encodeURIComponent(q)}`, { timeout: 12000 });
    if (Array.isArray(r) && r.length) {
      return r.map((x) => {
        const bb = (x.boundingbox || []).map(Number), lat = Number(x.lat), lon = Number(x.lon);
        const bbox = bb.length === 4 && bb.every(Number.isFinite) ? { s: bb[0], n: bb[1], w: bb[2], e: bb[3] } : boxAround(lat, lon, 25);
        return { name: x.name || String(x.display_name || '').split(',')[0], detail: x.display_name || '', type: x.addresstype || x.type || '', lat, lon, bbox, src: 'OpenStreetMap Nominatim' };
      }).filter((x) => Number.isFinite(x.lat));
    }
  } catch (_) { /* fall back to Open-Meteo */ }
  const r = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=6&language=en&format=json`, { timeout: 12000 });
  return (r.results || []).map((x) => ({ name: x.name, detail: [x.admin1, x.country].filter(Boolean).join(', '), type: x.feature_code || '', lat: x.latitude, lon: x.longitude, bbox: boxAround(x.latitude, x.longitude, x.population > 1e6 ? 40 : 20), src: 'Open-Meteo geocoding' }));
}

// Everything currently loaded that lies inside the box, grouped like the left rail.
export function inventory(b) {
  const groups = [];
  const add = (key, title, kind, list, label) => {
    const items = (list || []).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lon) && inBox(b, x.lat, x.lon));
    if (items.length) groups.push({ key, title, kind, items, label });
  };
  const L = S.layers;
  if (L.aircraft) add('aircraft', 'Aircraft', 'aircraft', S.data.aircraft, (a) => `${a.name}${a.altFt ? ' · ' + Math.round(a.altFt).toLocaleString() + ' ft' : ' · on ground'}`);
  if (L.drones) add('drones', 'Drones', 'drone', S.data.drones, (d) => d.name);
  if (L.sats) add('sats', 'Satellites overhead now', 'sat', S.data.sats, (x) => `${x.name} · ${Math.round(x.altKm).toLocaleString()} km up`);
  if (L.storms) add('storms', 'Storms', 'storm', S.data.storms, (x) => `${x.name}${x.windKts ? ' · ' + x.windKts + ' kt' : ''}`);
  if (L.quakes) add('quakes', 'Earthquakes', 'quake', S.data.quakes, (x) => x.name);
  if (L.launches) add('launches', 'Launch pads (upcoming)', 'launch', S.sky?.launches, (x) => x.name);
  if (L.fireballs) add('fireballs', 'Fireballs', 'fireball', S.sky?.fireballs, (x) => x.name);
  for (const cat of Object.keys(CATS)) {
    for (const it of CATS[cat].items) {
      const [t, id] = it.split(':');
      if (t !== 'ge' || NATIVE[id] || !S.geLayers[id]) continue;
      add('ge:' + id, itemDef(it).label, 'ge', S.data.layers[id]?.items, (x) => x.name);
    }
  }
  const c = boxCenter(b);
  for (const g of groups) g.items.sort((p, q) => haversineKm(c.lat, c.lon, p.lat, p.lon) - haversineKm(c.lat, c.lon, q.lat, q.lon));
  return groups.sort((p, q) => q.items.length - p.items.length);
}

export function setArea(a) {
  // a city's own outline is often only a few km across: pad to at least ~40 km so the air picture around it shows
  const b = { ...a.bbox }, c = boxCenter(b), minLat = 0.18, minLon = 0.18 / Math.max(0.05, Math.cos(c.lat * D2R));
  if (b.n - b.s < 2 * minLat) { b.s = Math.max(-90, c.lat - minLat); b.n = Math.min(90, c.lat + minLat); }
  if (((b.e - b.w) + 360) % 360 < 2 * minLon) { b.w = c.lon - minLon; b.e = c.lon + minLon; }
  a = { ...a, bbox: b };
  S.area = { ...a, t: Date.now() };
  S.fit = { ...a.bbox };
  emit('fit'); emit('area');
}

export function renderArea(el) {
  const a = S.area;
  if (!a) { el.innerHTML = '<div class="hint">Search a city, region, country or "lat, lon". Every map flies there and everything inside the area is listed here. Only layers that are switched on are counted.</div>'; return; }
  const groups = inventory(a.bbox), c = boxCenter(a.bbox);
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const cams = groups.filter((g) => g.key === 'ge:cctv' || g.key === 'ge:traffic').reduce((n, g) => n + g.items.length, 0);
  const wKm = haversineKm(c.lat, a.bbox.w, c.lat, a.bbox.e), hKm = haversineKm(a.bbox.s, c.lon, a.bbox.n, c.lon);
  el.innerHTML = `<div class="card2"><div class="ct">${esc(a.name)}</div><small>${esc(a.detail || '')}${a.detail ? ' · ' : ''}${Math.round(wKm).toLocaleString()} × ${Math.round(hKm).toLocaleString()} km${a.src ? ' · ' + esc(a.src) : ''}</small></div>
    <div class="area-sum"><div><b>${total.toLocaleString()}</b><small>objects</small></div><div><b>${groups.length}</b><small>layers</small></div><div><b>${cams.toLocaleString()}</b><small>cameras</small></div></div>
    ${groups.length ? '' : '<div class="hint">Nothing from the switched-on layers is inside this area yet. Turn on more layers from the tabs on the left, or wait for feeds to load.</div>'}
    ${groups.map((g, i) => `<details class="area-grp"${i < 2 ? ' open' : ''}><summary>${esc(g.title)} <b>${g.items.length.toLocaleString()}</b></summary>${g.items.slice(0, 60).map((x) => {
      const d = haversineKm(c.lat, c.lon, x.lat, x.lon);
      return `<button class="li" data-k="${g.kind}" data-id="${esc(x.id)}">${esc(g.label(x) || g.title)}<small>${d < 1 ? (d * 1000).toFixed(0) + ' m' : Math.round(d).toLocaleString() + ' km'} ${compass(bearingDeg(c.lat, c.lon, x.lat, x.lon))} of centre · ${fmtLatLon(x.lat, x.lon)}</small></button>`;
    }).join('')}${g.items.length > 60 ? `<div class="hint">+${(g.items.length - 60).toLocaleString()} more. Zoom into a smaller area to see them.</div>` : ''}</details>`).join('')}
    ${cams ? '<div class="seg"><button data-panel-go="cams">Open these cameras as a wall</button></div>' : ''}`;
}

export function renderGeoHits(el, hits, q) {
  el.innerHTML = hits.length ? `<div class="hint">Places matching “${esc(q)}”:</div>${hits.map((h, i) => `<button class="li geo-hit" data-geo="${i}">${esc(h.name)}<small>${esc(h.detail)}${h.type ? ' · ' + esc(h.type) : ''}</small></button>`).join('')}`
    : `<div class="hint">No place called “${esc(q)}” was found. Try a bigger place name, or type coordinates like 22.57, 88.36.</div>`;
}
