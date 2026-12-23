// Live data check (Setup → Check live data, or tell the Navigator "check data"): runs on this device, over its own network,
// and reports for every tab: does the feed answer, how many items, how old the newest data is, and — where a second,
// independent source exists — whether the two agree. Nothing here is guessed: each row says what it measured.
import { S, setStatus } from './store.js';
import { esc, fmtAge, haversineKm } from './util.js';
import { getJSON } from './net.js';
import { URLS, openSkyState, paced, loadStorms, loadQuakes, loadAircraft } from './feeds.js';
import { CATS, itemDef, itemOn, itemStatus, itemCount } from './cats.js';
import { loadLayer, geIds } from './gelayers.js';
import { loadEvents } from './events.js';
import { loadLocalWeather, loadLaunches, loadSpaceWeather, loadFireballs } from './zenith.js';
import { loadTransients } from './stellar.js';
import { loadRadar } from './storm.js';

const OK = 'ok', WARN = 'warn', FAIL = 'fail', INFO = 'info';
const median = (a) => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : NaN; };
const ageTxt = (ms) => (Number.isFinite(ms) ? fmtAge(Math.max(0, ms)) : '—');
const grade = (ms, ok, warn) => (!Number.isFinite(ms) ? WARN : ms <= ok ? OK : ms <= warn ? WARN : FAIL);
const H = 3600e3, MIN = 60e3, DAY = 864e5;
const row = (tab, feed, res, count, age, note) => ({ tab, feed, res, count, age, note });
const statusRes = (st, n, zeroOk) => (!st ? WARN : st.state === 'error' ? FAIL : st.state === 'stale' || st.state === 'partial' ? WARN : n === 0 && !zeroOk ? WARN : OK);

// ── freshness of the core feeds ─────────────────────────────────────────────────────────────────────────────────
function coreRows(now) {
  const R = [], st = S.status;
  const ac = S.data.aircraft || [], live = ac.filter((a) => !a.snap);
  const fixAge = median(live.map((a) => now - a.fixT));
  R.push(row('Air', 'Aircraft, live ADS-B around the map', st.aircraft?.state === 'error' ? FAIL : live.length ? grade(fixAge, 2 * MIN, 10 * MIN) : WARN, ac.length, ageTxt(fixAge), `${live.length} live fixes${st.aircraft?.src ? ' · ' + st.aircraft.src : ''}${st.aircraft?.msg ? ' · ' + st.aircraft.msg : ''}`));
  const sn = openSkyState();
  R.push(row('Air', 'Aircraft, OpenSky world snapshot', sn.list?.length ? grade(now - sn.t, 45 * MIN, 3 * H) : INFO, sn.list?.length || 0, sn.t ? ageTxt(now - sn.t) : '—', sn.list?.length ? 'one world snapshot every 30 min (free daily limit)' : 'only used for the whole-world view; loads when you zoom out'));
  const sats = S.data.sats || [], tle = median(sats.map((s) => s.tleAgeDays * DAY));
  const iss = sats.find((s) => /ISS \(ZARYA\)/.test(s.name));
  R.push(row('Space', 'Satellites (CelesTrak TLE + SGP4)', !sats.length ? FAIL : grade(tle, 3 * DAY, 10 * DAY), sats.length, ageTxt(tle) + ' (orbit data)',
    iss && Number.isFinite(iss.altKm) ? `ISS altitude ${Math.round(iss.altKm)} km ${iss.altKm > 370 && iss.altKm < 460 ? '(inside 370–460 km: orbit maths sane)' : '(OUTSIDE 370–460 km: check)'}` : 'ISS not in the loaded group'));
  const q = S.data.quakes || [], qNew = q.length ? now - Math.max(...q.map((x) => x.time || 0)) : NaN;
  R.push(row('Earth', 'Earthquakes (USGS M2.5+, past day)', st.quakes?.state === 'error' ? FAIL : grade(qNew, 6 * H, 24 * H), q.length, ageTxt(qNew), 'newest quake in the feed'));
  const live2 = S.data.storms.filter((s) => !s.past), past = S.data.storms.filter((s) => s.past);
  const both = live2.filter((s) => s.gdacs && !String(s.id).startsWith('gdacs-')).length;
  R.push(row('Storm', 'Cyclones (GDACS + NASA EONET)', statusRes(st.storms, 1), live2.length, st.storms?.t ? ageTxt(now - st.storms.t) + ' (checked)' : '—',
    `${live2.length} active${live2.length ? ` (${both} confirmed by both sources)` : ''} · ${past.length} ended in the last 30 days${past.length ? ': ' + past.slice(0, 3).map((s) => s.name.replace(/^Tropical Cyclone /, '')).join(', ') : ''}`));
  const ev = S.data.events || [], evNew = ev.length ? now - Math.max(...ev.map((e) => e.t || 0)) : NaN;
  R.push(row('Events', 'Live events (GDELT news + alerts)', st.events?.state === 'error' ? FAIL : grade(evNew, 3 * H, 12 * H), ev.length, ageTxt(evNew), 'newest item on the board'));
  const w = S.sky?.weather, wT = w?.time ? Date.parse(w.time + 'Z') - (S.sky.weatherOffset || 0) * 1000 : NaN;
  R.push(row('Weather', 'Weather here (Open-Meteo)', st.meteo?.state === 'error' ? FAIL : grade(now - wT, 90 * MIN, 6 * H), w ? 1 : 0, ageTxt(now - wT), w ? `${Math.round(w.temperature_2m)} °C, cloud ${Math.round(w.cloud_cover)} %, wind ${Math.round(w.wind_speed_10m)} km/h` : 'not loaded'));
  const g = S.wx?.grid;
  R.push(row('Weather', 'Weather fields (Open-Meteo grid)', g ? (g.times[0] <= now && g.times[g.times.length - 1] > now ? OK : WARN) : INFO, g ? g.nx * g.ny : 0, g ? ageTxt(now - g.t0) + ' (loaded)' : '—', g ? `${g.times.length} hours of forecast` : 'loads when a weather layer is on'));
  const rf = S.storm?.radar, rT = rf ? (rf.frames[rf.nowIdx]?.time || 0) * 1000 : NaN;
  R.push(row('Storm', 'Rain radar (RainViewer)', st.radar?.state === 'error' ? FAIL : rf ? grade(now - rT, 30 * MIN, 2 * H) : INFO, rf?.frames?.length || 0, ageTxt(now - rT), 'newest radar frame'));
  const kp = S.sky?.kp;
  R.push(row('Space', 'Space weather Kp (NOAA SWPC)', st.kp?.state === 'error' ? FAIL : kp ? grade(now - kp.t, 4 * H, 12 * H) : WARN, kp ? 1 : 0, kp ? ageTxt(now - kp.t) : '—', kp ? `Kp ${kp.kp}` : 'not loaded'));
  const la = S.sky?.launches || [], next = la.map((x) => x.net).filter((t) => t > now).sort((a, b) => a - b)[0];
  R.push(row('Sky', 'Rocket launches (Launch Library 2)', st.launches?.state === 'error' ? FAIL : la.length ? (next ? OK : WARN) : WARN, la.length, '—', next ? `next in ${fmtAge(next - now)}` : 'no upcoming launch found'));
  const fb = S.sky?.fireballs || [], fbNew = fb.length ? now - Math.max(...fb.map((f) => f.date || 0)) : NaN;
  R.push(row('Sky', 'Fireballs (NASA JPL CNEOS)', st.fireballs?.state === 'error' ? FAIL : fb.length ? INFO : WARN, fb.length, ageTxt(fbNew), 'reports are published days to weeks after the event'));
  const tr = S.stellar?.transients || [], trNew = tr.length ? now - Math.max(...tr.map((t) => t.t || 0)) : NaN;
  R.push(row('Sky', 'Novae / supernovae (IAU CBAT)', st.stellar?.state === 'error' ? FAIL : tr.length ? INFO : WARN, tr.length, ageTxt(trNew), 'newest report'));
  return R;
}

// ── every layer of every tab (the ones that are on, or all of them) ──────────────────────────────────────────────
const CORE_ITEMS = new Set(['ge:aircraft', 'ge:satellites', 'ge:seismic', 'z:storms', 'z:events', 'z:launches', 'z:fireballs', 'z:transients']);
const ZERO_OK = new Set(['z:drones', 'ge:weatherAlerts', 'ge:solarFlares', 'ge:forbiddenZones', 'ge:aviationHazards', 'ge:militaryActivity', 'ge:hazards', 'ge:disasters']);
function layerRows(all) {
  const R = [];
  for (const [cid, c] of Object.entries(CATS)) {
    for (const item of c.items) {
      if (CORE_ITEMS.has(item)) continue;
      const on = itemOn(item), [t, id] = item.split(':');
      if (!on && !(all && t === 'ge')) continue;
      const d = itemDef(item), st = itemStatus(item), n = itemCount(item), L = S.data.layers?.[id];
      if (st?.local) { R.push(row(c.title, d.label, OK, n, '—', 'computed on this device')); continue; }
      if (id === 'maritime' && !S.aisKey) { R.push(row(c.title, d.label, INFO, null, '—', 'needs a free AISStream key (Setup → Keys)')); continue; }
      if (id === 'drones') { R.push(row(c.title, d.label, INFO, n, '—', 'Bluetooth Remote ID, Android app only')); continue; }
      R.push(row(c.title, d.label + (on ? '' : ' (off)'), statusRes(st, n, ZERO_OK.has(item)), n, L?.t ? ageTxt(Date.now() - L.t) + ' (loaded)' : '—', st?.msg ? String(st.msg).slice(0, 90) : st ? '' : 'not loaded yet'));
    }
  }
  return R;
}

// ── second opinions from independent sources ─────────────────────────────────────────────────────────────────────
async function crossWeather() {
  const o = S.observer, w = S.sky?.weather;
  if (!w) return row('Weather', 'Cross-check: Open-Meteo vs nearest airport METAR', WARN, null, '—', 'Open-Meteo not loaded');
  const bbox = [o.lat - 1.5, o.lon - 1.5, o.lat + 1.5, o.lon + 1.5].map((x) => x.toFixed(2)).join(',');
  try {
    const rows = await getJSON(`https://aviationweather.gov/api/data/metar?bbox=${bbox}&hours=2&format=json`, { timeout: 20000 });
    const m = (Array.isArray(rows) ? rows : []).filter((r) => Number.isFinite(Number(r.temp)) && Number.isFinite(Number(r.lat)))
      .map((r) => ({ r, d: haversineKm(o.lat, o.lon, Number(r.lat), Number(r.lon)) })).sort((a, b) => a.d - b.d)[0];
    if (!m || m.d > 150) return row('Weather', 'Cross-check: Open-Meteo vs nearest airport METAR', INFO, null, '—', 'no airport report within 150 km in the last 2 h');
    const dT = w.temperature_2m - Number(m.r.temp), a = Math.abs(dT);
    return row('Weather', 'Cross-check: Open-Meteo vs nearest airport METAR', a <= 3 ? OK : a <= 5 ? WARN : FAIL, null, ageTxt(Date.now() - Number(m.r.obsTime) * 1000),
      `${w.temperature_2m.toFixed(1)} °C vs ${m.r.icaoId} ${Number(m.r.temp).toFixed(1)} °C (${Math.round(m.d)} km away): difference ${dT > 0 ? '+' : ''}${dT.toFixed(1)} °C (model vs station; up to ±3 °C is normal)`);
  } catch (e) { return row('Weather', 'Cross-check: Open-Meteo vs nearest airport METAR', WARN, null, '—', 'aviationweather.gov: ' + e.message); }
}
async function crossAircraft() {
  const o = S.observer, out = [];
  for (const p of URLS.adsb) {
    try {
      const j = await paced(p.host, () => getJSON(p.point(o.lat.toFixed(3), o.lon.toFixed(3), 100), { timeout: 20000 }));
      out.push({ name: p.name, ids: new Set((j.ac || j.aircraft || []).filter((a) => Number.isFinite(a.lat)).map((a) => String(a.hex || '').toLowerCase())) });
    } catch (e) { out.push({ name: p.name, err: e.message }); }
  }
  const ok = out.filter((x) => x.ids);
  if (ok.length < 2) return row('Air', 'Cross-check: adsb.lol vs adsb.fi (100 NM around you)', ok.length ? WARN : FAIL, ok[0]?.ids.size ?? null, '—', out.map((x) => x.err ? `${x.name}: ${x.err}` : `${x.name}: ${x.ids.size}`).join(' · '));
  const [A, B] = ok, common = [...A.ids].filter((h) => B.ids.has(h)).length, big = Math.max(A.ids.size, B.ids.size), small = Math.min(A.ids.size, B.ids.size);
  const agree = big ? common / big : 1;
  return row('Air', 'Cross-check: adsb.lol vs adsb.fi (100 NM around you)', big === 0 ? INFO : agree >= 0.6 ? OK : agree >= 0.35 ? WARN : FAIL, big, '—',
    `${A.name} ${A.ids.size} · ${B.name} ${B.ids.size} · ${common} seen by both (${Math.round(agree * 100)} %)${small === 0 && big === 0 ? ' · no aircraft near you right now' : ''}`);
}

// ── run ─────────────────────────────────────────────────────────────────────────────────────────────────────────
let running = false;
export async function runDataCheck(el, { all = false } = {}) {
  if (running) return; running = true;
  const t0 = Date.now(), say = (m) => { if (el) el.innerHTML = `<div class="dim">${esc(m)}</div>`; };
  try {
    say('Refreshing every core feed…');
    await Promise.allSettled([loadStorms(), loadQuakes(), loadEvents(), loadLocalWeather(), loadRadar(), loadSpaceWeather(), loadLaunches(), loadFireballs(), loadTransients(), loadAircraft(false)]);
    const ids = geIds().filter((id) => (all || S.geLayers[id]) && !['aircraft', 'satellites', 'seismic'].includes(id) && !(id === 'maritime' && !S.aisKey));
    for (let i = 0; i < ids.length; i += 3) { say(`Testing layers ${i + 1}–${Math.min(i + 3, ids.length)} of ${ids.length}…`); await Promise.allSettled(ids.slice(i, i + 3).map((id) => loadLayer(id))); }
    say('Cross-checking with independent sources…');
    const cross = await Promise.all([crossAircraft(), crossWeather()]);
    const now = Date.now(), rows = [...coreRows(now), ...cross, ...layerRows(all)];
    const n = (r) => rows.filter((x) => x.res === r).length;
    S.dataCheck = { t: now, ms: now - t0, rows, summary: `${n(OK)} ok · ${n(WARN)} to watch · ${n(FAIL)} failing · ${n(INFO)} info` };
    setStatus('datacheck', n(FAIL) ? 'partial' : 'ok', { n: rows.length, msg: S.dataCheck.summary });
    paintCheck(el);
  } catch (e) { say('Check failed: ' + e.message); } finally { running = false; }
}
const ICON = { ok: '✓', warn: '!', fail: '✕', info: 'i' };
export function paintCheck(el) {
  const c = S.dataCheck; if (!el || !c) return;
  const order = { fail: 0, warn: 1, ok: 2, info: 3 };
  const rows = [...c.rows].sort((a, b) => order[a.res] - order[b.res]);
  el.innerHTML = `<div class="dc-sum">${esc(c.summary)} · ${new Date(c.t).toLocaleTimeString()} · ${(c.ms / 1000).toFixed(0)} s</div>
    <table class="dc"><thead><tr><th></th><th>Tab · feed</th><th>Items</th><th>Newest data</th></tr></thead><tbody>${rows.map((r) => `<tr class="${r.res}">
      <td class="dc-i" title="${r.res}">${ICON[r.res]}</td><td><b>${esc(r.tab)}</b> · ${esc(r.feed)}${r.note ? `<small>${esc(r.note)}</small>` : ''}</td>
      <td>${r.count == null ? '—' : Number(r.count).toLocaleString()}</td><td>${esc(r.age)}</td></tr>`).join('')}</tbody></table>`;
}
export const checkText = () => (S.dataCheck ? `Live data check ${new Date(S.dataCheck.t).toISOString()}: ${S.dataCheck.summary}\n  ` + S.dataCheck.rows.map((r) => `[${r.res}] ${r.tab} · ${r.feed}: ${r.count ?? '—'} items, newest ${r.age}${r.note ? ' · ' + r.note : ''}`).join('\n  ') : 'Live data check: not run yet');
