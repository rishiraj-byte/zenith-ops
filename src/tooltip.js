// Hover read-out (mouse/pen only): what is under the cursor on the globe, flat map, AR sky and City 3D.
// Uses each view's hit list (filled while drawing) and the live object from the store.
import { S, findEntity } from './store.js';
import { esc, fmtAge, fmtLatLon, compass } from './util.js';
import { LAYER_DEFS } from './gelayers.js';
import { sample, wxTime } from './wx.js';
import { SEV_NAME } from './events.js';

let tip = null;
const n0 = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '—');

export function describe(kind, e) {
  if (!e) return null;
  const rows = [];
  const add = (k, v) => { if (v !== undefined && v !== null && v !== '' && v !== '—') rows.push(`<span>${k}</span><b>${v}</b>`); };
  let title = esc(e.name || e.title || e.id), tag = kind;
  switch (kind) {
    case 'aircraft':
      tag = e.military ? 'Military aircraft' : 'Aircraft';
      add('Type', esc([e.type, e.desc].filter(Boolean).join(' · ')));
      add('Altitude', Number.isFinite(e.altFt) ? `${Math.round(e.altFt).toLocaleString()} ft` : '');
      add('Speed', Number.isFinite(e.gsKt) ? `${Math.round(e.gsKt)} kt · ${Math.round(e.gsKt * 1.852)} km/h` : '');
      add('Heading', Number.isFinite(e.track) ? `${Math.round(e.track)}° ${compass(e.track)}` : '');
      add('Climb', Number.isFinite(e.vsFpm) && Math.abs(e.vsFpm) > 200 ? `${e.vsFpm > 0 ? '+' : ''}${Math.round(e.vsFpm)} ft/min` : '');
      add('Reg / op', esc([e.reg, e.operator, e.country].filter(Boolean).join(' · ')));
      add('Squawk', esc(e.squawk));
      add('From you', Number.isFinite(e.range) && e.el > -5 ? `${Math.round(e.range)} km · alt ${n0(e.el, 0)}°` : '');
      add('Source', `${esc(e.provider || '')}${e.fixT ? ' · ' + fmtAge(Date.now() - e.fixT) + ' ago' : ''}${e.est ? ' · position estimated' : ''}`);
      break;
    case 'sat':
      tag = 'Satellite';
      add('Height', `${n0(e.altKm)} km`); add('Speed', Number.isFinite(e.speed) ? `${e.speed.toFixed(2)} km/s` : '');
      add('In your sky', e.el > 0 ? `alt ${n0(e.el)}° az ${n0(e.az)}° ${compass(e.az)}` : 'below your horizon');
      add('Lit by Sun', e.sunlit ? 'yes' : 'no (in Earth shadow)');
      add('NORAD', esc(e.id)); add('Orbit data', Number.isFinite(e.tleAgeDays) ? `${e.tleAgeDays.toFixed(1)} days old` : '');
      break;
    case 'storm':
      tag = 'Cyclone';
      add('Wind', Number.isFinite(e.windKts) ? `${Math.round(e.windKts)} kt · ${Math.round(e.windKts * 1.852)} km/h` : '');
      add('Alert', esc(e.alert || '')); add('Updated', e.updated ? fmtAge(Date.now() - e.updated) + ' ago' : '');
      add('Source', esc(e.gdacs ? 'GDACS' : 'NASA EONET'));
      break;
    case 'quake':
      tag = 'Earthquake';
      add('Magnitude', n0(e.mag, 1)); add('Depth', Number.isFinite(e.depth) ? `${n0(e.depth)} km` : '');
      add('When', e.time ? fmtAge(Date.now() - e.time) + ' ago' : ''); add('Tsunami flag', e.tsunami ? 'yes' : '');
      break;
    case 'event':
      tag = `${e.cat} · ${SEV_NAME[e.sev] || ''}`; title = esc(e.title);
      add('When', e.t ? fmtAge(Date.now() - e.t) + ' ago' : 'ongoing'); add('Source', esc(e.src || ''));
      add('Place', e.place ? esc(e.place) + (e.approx ? ' (from headline)' : '') : '');
      break;
    case 'ge': {
      const layer = e.id.split(':')[0]; tag = LAYER_DEFS[layer]?.label || layer;
      add('Where', Number.isFinite(e.lat) ? fmtLatLon(e.lat, e.lon) : '');
      if (e.cam) add('Camera', 'click to open the live view');
      for (const k of ['type', 'severity', 'alertlevel', 'status', 'magnitude', 'country', 'operator', 'event', 'date']) if (e.raw?.[k] !== undefined && typeof e.raw[k] !== 'object') add(k[0].toUpperCase() + k.slice(1), esc(String(e.raw[k]).slice(0, 60)));
      break;
    }
    case 'body': case 'star': case 'dso': case 'jmoon':
      tag = { body: 'Solar system', star: 'Star', dso: 'Deep-sky object', jmoon: 'Moon of Jupiter' }[kind];
      add('Brightness', Number.isFinite(e.mag) ? `mag ${e.mag.toFixed(1)}` : '');
      add('In your sky', Number.isFinite(e.el) ? `alt ${n0(e.el)}° az ${n0(e.az)}° ${compass(e.az)}` : '');
      if (e.id === 'moon' && Number.isFinite(e.illum)) add('Lit', `${Math.round(e.illum * 100)}% ${e.waxing ? 'waxing' : 'waning'}`);
      if (Number.isFinite(e.distAU)) add('Distance', `${e.distAU.toFixed(3)} AU`);
      break;
    case 'transient':
      tag = e.type; title = esc(e.title);
      add('Reported', e.t ? fmtAge(Date.now() - e.t) + ' ago' : ''); add('In your sky', Number.isFinite(e.el) ? `alt ${n0(e.el)}° az ${n0(e.az)}°` : '');
      add('Note', 'most are too faint for the eye');
      break;
    case 'drone':
      tag = 'Drone (Remote ID)'; add('Height', `${Math.round((e.altKm || 0) * 1000)} m`); add('Distance', Number.isFinite(e.range) ? `${Math.round(e.range * 1000)} m` : ''); add('Status', esc(e.status || ''));
      break;
    default:
      add('Where', Number.isFinite(e.lat) ? fmtLatLon(e.lat, e.lon) : '');
  }
  return `<div class="tip-tag">${esc(tag)}</div><div class="tip-title">${title}</div>${rows.length ? `<div class="tip-grid">${rows.join('')}</div>` : ''}`;
}

// weather + position at an empty spot of a map
function mapSpot(view, x, y) {
  const ll = view.projection?.().invert([x, y]); if (!ll || !Number.isFinite(ll[0])) return null;
  if (view.mode === 'globe' && !view.visible(ll[0], ll[1])) return null;
  const [lon, lat] = ll, rows = [`<span>Position</span><b>${fmtLatLon(lat, lon)}</b>`];
  const T = S.wx.grid && wxTime();
  if (T) {
    const u = sample('u', lat, lon, T.tf), v = sample('v', lat, lon, T.tf);
    if (Number.isFinite(u)) {
      const sp = Math.hypot(u, v), from = (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360;
      rows.push(`<span>Wind</span><b>${Math.round(sp * 3.6)} km/h from ${compass(from)} · gusts ${Math.round(sample('wg', lat, lon, T.tf) * 3.6)}</b>`);
      rows.push(`<span>Pressure</span><b>${Math.round(sample('p', lat, lon, T.tf))} hPa</b>`, `<span>Temp</span><b>${n0(sample('t', lat, lon, T.tf))} °C</b>`);
      rows.push(`<span>Cloud / rain</span><b>${Math.round(sample('c', lat, lon, T.tf))}% · ${sample('r', lat, lon, T.tf).toFixed(1)} mm/h</b>`);
      rows.push(`<span>Time</span><b>${S.wx.hour ? '+' + S.wx.hour + ' h forecast' : 'now'} (grid estimate)</b>`);
    }
  }
  return `<div class="tip-tag">Map</div><div class="tip-grid">${rows.join('')}</div>`;
}

export function attachTip(view) {
  const c = view.canvas; if (!c || c.__tip) return; c.__tip = true;
  if (!tip) tip = document.getElementById('tip');
  let raf = 0, last = null, hideT = 0;
  const hide = () => { if (tip) tip.hidden = true; };
  const show = (ev) => {
    raf = 0; if (!tip) return;
    const x = ev.offsetX, y = ev.offsetY;
    let best = null, bd = 14;
    for (const h of view.hits || []) { const d = Math.hypot(h.x - x, h.y - y) - (h.r || 0); if (d < bd) { bd = d; best = h; } }
    let html = best ? describe(best.kind, findEntity(best.kind, best.id)) : null;
    // empty map spots only get a read-out when a weather field is on (otherwise the box would just chase the cursor)
    if (!html && view.projection && S.wx.mode && S.wx.grid) html = mapSpot(view, x, y);
    if (!html) { c.style.cursor = ''; clearTimeout(hideT); hideT = setTimeout(hide, 140); return; }
    clearTimeout(hideT); c.style.cursor = best ? 'pointer' : '';
    tip.innerHTML = html; tip.hidden = false;
    const r = tip.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
    let lx = ev.clientX + 16, ly = ev.clientY + 14;
    if (lx + r.width > W - 6) lx = ev.clientX - r.width - 14;
    if (ly + r.height > H - 6) ly = ev.clientY - r.height - 12;
    tip.style.transform = `translate(${Math.max(4, lx)}px, ${Math.max(4, ly)}px)`;
  };
  c.addEventListener('pointermove', (ev) => {
    if (ev.pointerType === 'touch' || ev.buttons) { hide(); return; }
    last = ev; if (!raf) raf = requestAnimationFrame(() => show(last));
  });
  c.addEventListener('pointerleave', hide);
  c.addEventListener('pointerdown', hide);
}
