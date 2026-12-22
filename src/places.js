// Places on the ground, in every view: tap an empty spot on the globe / flat map (or long-press) → its address
// (OpenStreetMap Nominatim) in the dossier card with Google Maps / Directions / Street View links (plain links: no key),
// and "Nearby" (hospitals, pharmacies, police, fuel, ATM, food, hotels, transit, toilets) from OpenStreetMap via
// OpenFreeMap vector tiles. The Map panel (left rail) picks the base map for all views.
import { S, emit, select, saveSettings } from './store.js';
import { esc, haversineKm, bearingDeg, compass, fmtLatLon } from './util.js';
import { getJSON } from './net.js';
import { ofmTile, lonLatToTile, tileToLonLat } from './mvt.js';
import { BASEMAPS } from './basemap.js';
import { gmapsSearchUrl, gmapsDirUrl, gmapsPanoUrl, osmUrl } from './links.js';

export const NEAR = [
  { id: 'hospital', label: 'Hospitals', cls: ['hospital'], icon: '✚' },
  { id: 'pharmacy', label: 'Pharmacies', cls: ['pharmacy'], icon: '℞' },
  { id: 'police', label: 'Police', cls: ['police'], icon: '⛨' },
  { id: 'fuel', label: 'Fuel', cls: ['fuel'], icon: '⛽' },
  { id: 'atm', label: 'ATM / bank', cls: ['atm', 'bank'], icon: '₹' },
  { id: 'food', label: 'Food', cls: ['restaurant', 'fast_food', 'cafe', 'ice_cream', 'bakery'], icon: '🍴' },
  { id: 'hotel', label: 'Hotels', cls: ['lodging'], icon: '⌂' },
  { id: 'transit', label: 'Transit', cls: ['bus', 'railway', 'entrance', 'airport', 'ferry_terminal'], icon: '⇄' },
  { id: 'toilets', label: 'Toilets', cls: ['toilets'], icon: 'WC' },
];

let seq = 0;
// a point on the map → a "place" entity, selected (opens the card); the address arrives a moment later
export function openPlace(lat, lon, extra = {}) {
  const p = { kind: 'place', id: 'pl' + (++seq), lat, lon, name: extra.name || '', type: extra.type || '', addr: extra.addr || '', src: extra.src || '', pending: !extra.addr };
  S.data.places = [p]; // one picked point at a time (nearby results are kept separately)
  select('place', p.id); emit('data', 'places');
  if (!extra.addr) reverse(p);
  return p;
}
async function reverse(p) {
  try {
    const r = await getJSON(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${p.lat.toFixed(6)}&lon=${p.lon.toFixed(6)}&zoom=18&addressdetails=1`, { timeout: 12000 });
    p.addr = r.display_name || 'No address here'; if (!p.name && r.name) p.name = r.name; p.src = p.src || 'OpenStreetMap Nominatim';
  } catch (e) { p.addr = 'Address lookup failed: ' + e.message; }
  p.pending = false; emit('data', 'places');
}

// nearby places of one category around a point: 3×3 OpenFreeMap z14 tiles (≈ 6 km square), nearest first
export async function loadNearby(catId, lat, lon) {
  const cat = NEAR.find((n) => n.id === catId); if (!cat) return;
  const id0 = ++seq;
  S.data.nearby = { cat: catId, label: cat.label, lat, lon, items: [], loading: true, id: id0 }; emit('data', 'nearby');
  const [fx, fy] = lonLatToTile(lon, lat, 14), tx = Math.floor(fx), ty = Math.floor(fy), want = new Set(cat.cls), out = [], seen = new Set();
  try {
    const jobs = []; for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) jobs.push(ofmTile(14, tx + dx, ty + dy, ['poi']).then((t) => ({ x: tx + dx, y: ty + dy, t })).catch(() => null));
    for (const r of await Promise.all(jobs)) {
      const P = r?.t?.poi; if (!P) continue;
      for (const f of P.features) {
        if (f.type !== 1 || !want.has(f.props.class)) continue;
        for (const g of f.geom) for (const [px, py] of g) {
          if (px < 0 || py < 0 || px > P.extent || py > P.extent) continue; // tile buffer: the neighbour tile has it
          const [plon, plat] = tileToLonLat(14, r.x, r.y, P.extent, px, py);
          const name = f.props['name:latin'] || f.props.name_en || f.props.name || '', k = `${name}@${plat.toFixed(4)},${plon.toFixed(4)}`; if (seen.has(k)) continue; seen.add(k);
          const type = String(f.props.subclass || f.props.class).replace(/_/g, ' ');
          out.push({ kind: 'place', id: `nb${id0}-${out.length}`, lat: plat, lon: plon, name: name || `(unnamed ${type})`, type, d: haversineKm(lat, lon, plat, plon), src: 'OpenStreetMap via OpenFreeMap', near: true, pending: true });
        }
      }
    }
    if (S.data.nearby?.id !== id0) return;
    out.sort((a, b) => a.d - b.d).splice(40);
    out.forEach((p, i) => { p.n = i + 1; });
    Object.assign(S.data.nearby, { items: out, loading: false });
  } catch (e) { if (S.data.nearby?.id === id0) Object.assign(S.data.nearby, { loading: false, err: e.message }); }
  emit('data', 'nearby');
}
export function clearNearby() { S.data.nearby = null; emit('data', 'nearby'); }
// opening a nearby result fetches its address once
export function placeSelected(p) { if (p?.kind === 'place' && p.pending && !p._asked) { p._asked = true; reverse(p); } }

// ── dossier card for a place ──
export function placeCardHtml(e, row) {
  const d = haversineKm(S.observer.lat, S.observer.lon, e.lat, e.lon), b = bearingDeg(S.observer.lat, S.observer.lon, e.lat, e.lon);
  const nb = S.data.nearby, q = e.name && !e.name.startsWith('(unnamed') ? `${e.name} ${e.lat.toFixed(5)},${e.lon.toFixed(5)}` : null;
  let html = row('Address', e.addr ? esc(e.addr) : e.pending ? '<em>looking up…</em>' : '—') + row('Position', fmtLatLon(e.lat, e.lon)) + row('From you', `${d < 1 ? Math.round(d * 1000) + ' m' : d.toFixed(d < 10 ? 2 : 0) + ' km'} ${compass(b)}`) + (e.src ? row('Source', esc(e.src)) : '');
  html += `<div class="links"><a target="_blank" rel="noopener" href="${gmapsSearchUrl(e.lat, e.lon, q)}">Google Maps ↗</a> · <a target="_blank" rel="noopener" href="${gmapsDirUrl(e.lat, e.lon)}">Directions ↗</a> · <a target="_blank" rel="noopener" href="${gmapsPanoUrl(e.lat, e.lon)}">Street View ↗</a> · <a target="_blank" rel="noopener" href="${osmUrl(e.lat, e.lon)}">OpenStreetMap ↗</a></div>`;
  html += `<div class="btns"><button data-act="sethere">Set as my location</button></div>`;
  html += `<div class="dh sm">NEARBY</div><div class="nearchips">${NEAR.map((n) => `<button data-act="near" data-cat="${n.id}" class="${nb?.cat === n.id && Math.abs(nb.lat - e.lat) < 1e-6 ? 'on' : ''}">${n.icon} ${n.label}</button>`).join('')}</div>`;
  if (nb && (Math.abs(nb.lat - e.lat) < 1e-6 && Math.abs(nb.lon - e.lon) < 1e-6 || e.near)) html += nearbyListHtml(nb);
  return html;
}
export function nearbyListHtml(nb) {
  if (nb.loading) return `<div class="dim">Finding ${esc(nb.label.toLowerCase())}…</div>`;
  if (nb.err) return `<div class="dim">Nearby failed: ${esc(nb.err)}</div>`;
  return `<div class="hint">${nb.items.length || 'No'} ${esc(nb.label.toLowerCase())} within ~3 km, nearest first · from OpenStreetMap (only what local mappers added) · <a href="#" data-act="nearclear">clear</a></div>`
    + nb.items.map((p) => `<button class="li" data-act="nearsel" data-id="${esc(p.id)}"><b data-act="nearsel" data-id="${esc(p.id)}">${p.n}. ${esc(p.name)}</b><small data-act="nearsel" data-id="${esc(p.id)}">${esc(p.type)} · ${p.d < 1 ? Math.round(p.d * 1000) + ' m' : p.d.toFixed(1) + ' km'} ${compass(bearingDeg(nb.lat, nb.lon, p.lat, p.lon))}</small></button>`).join('');
}

// ── Map panel (left rail → Map): base map for every view + nearby around you ──
export function renderMapPanel(el) {
  const nb = S.data.nearby;
  el.innerHTML = `<div class="dh sm">BASE MAP · globe, flat map and City 3D ground</div>
    <div class="basegrid">${Object.entries(BASEMAPS).map(([k, b]) => `<button data-mbase="${k}" class="${S.base === k ? 'on' : ''}"><b>${b.name}</b><small>${esc(b.note || '')}</small></button>`).join('')}</div>
    <div class="hint">Zoom the globe or the flat map in to street level; tap an empty spot for its address and what is nearby. No API key is needed for any map.</div>
    <div class="dh sm">NEARBY · around you</div>
    <div class="nearchips">${NEAR.map((n) => `<button data-mnear="${n.id}" class="${nb?.cat === n.id && nb.mine ? 'on' : ''}">${n.icon} ${n.label}</button>`).join('')}</div>
    ${nb && nb.mine ? nearbyListHtml(nb) : ''}`;
}
export function bindMapPanel(el, onChange) {
  el.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-mbase], [data-mnear], [data-act]'); if (!b) return;
    if (b.dataset.mbase) { S.base = b.dataset.mbase; saveSettings(); emit('settings'); onChange?.(); renderMapPanel(el); return; }
    if (b.dataset.mnear) { ev.preventDefault(); const p = loadNearby(b.dataset.mnear, S.observer.lat, S.observer.lon); S.data.nearby.mine = true; renderMapPanel(el); await p; if (S.data.nearby) S.data.nearby.mine = true; renderMapPanel(el); onChange?.('near'); return; }
    if (b.dataset.act === 'nearsel') { select('place', b.dataset.id); placeSelected(S.data.nearby?.items.find((x) => x.id === b.dataset.id)); }
    if (b.dataset.act === 'nearclear') { ev.preventDefault(); clearNearby(); renderMapPanel(el); }
  });
}
