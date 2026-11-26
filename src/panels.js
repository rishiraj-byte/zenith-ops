// Drawers: LAYERS (all GodsEye + Zenith layers, filters, shaders, map options) · STORM OPS (Akvan tracker tabs)
// SKY (Zenith "tonight") · INTEL (GodsEye wire, brief, posture) · LIVE (news TV, webcams, satellite views) · LOG
import { S, emit, on, select, focusOn, saveSettings } from './store.js';
import { esc, fmtAge, fmtTime, compass, haversineKm, bearingDeg, fmtLatLon } from './util.js';
import { LAYER_DEFS, NATIVE, setLayer, startAis, log } from './gelayers.js';
import { CATS, itemDef, itemOn, itemStatus, itemCount } from './cats.js';
import { SHADER_MODES } from './ge/constants/dataSources.js';
import { ALL_CITIES } from './ge/constants/cities.js';
import { INTEL_REGIONS, classifyIntelSeverity, matchesIntelRegion, buildTrendingIntelKeywords, buildIntelSourceBreakdown, buildStrategicPosture, buildLocalIntelBrief } from './ge/services/intelMonitor.js';
import { CURATED_NEWS_STREAMS } from './ge/constants/newsRelay.js';
import { WORLDCAMS_FEEDS } from './ge/constants/worldcamsFeeds.js';
import { isHlsStreamUrl, isYoutubeEmbedUrl, getEffectiveCameraVideoUrl } from './ge/services/cctvFeeds.js';
import { meteorStatus, auroraForObserver, visibleNow, DSO_TYPES } from './zenith.js';
import { WINDY_OVERLAYS, windyUrl, conditionsTable, drawChart, mindmap, stormLinks, loadConditions, estimateLandfall, defaultViirsDate } from './storm.js';
import { loadNews, SAT_GROUPS, loadStormGeometry } from './feeds.js';
import { getJSON } from './net.js';
import { stormColor } from './mapview.js';
import { KEY_DEFS, applyKeys, loadGuardian, syncSharedCache } from './keys.js';
import { renderStellar } from './stellar.js';

const $ = (q, el = document) => el.querySelector(q);
const when = (t) => (t ? `${fmtTime(new Date(t), S.utc)}${new Date(t).toDateString() !== new Date().toDateString() ? ' ' + new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' }) : ''}` : '—');
const until = (t) => { const d = t - Date.now(), a = Math.abs(d), h = Math.floor(a / 3600e3), m = Math.floor((a % 3600e3) / 60e3); return `${d < 0 ? 'T+' : 'T−'}${h > 47 ? Math.floor(h / 24) + 'd ' + (h % 24) + 'h' : h + 'h ' + m + 'm'}`; };

// ═══ LAYERS · left-rail categories, after GodsEye's "Data Layers" panel ═════════
const STATE_TXT = { ok: 'Active', loading: 'Acquiring', error: 'Feed offline', stale: 'Stale data', partial: 'Partial' };
function layerRow(item) {
  const d = itemDef(item), on = itemOn(item), st = itemStatus(item), n = itemCount(item);
  const attr = d.ge ? `data-ge="${d.id}"` : `data-z="${d.id}"`;
  const state = on ? st?.state || 'loading' : 'off';
  const age = on && st?.t && !st.local ? fmtAge(Date.now() - st.t) + ' ago' : '';
  const stat = on
    ? `<span class="st ${state}">${STATE_TXT[state] || state}${st?.msg && state !== 'ok' ? ' · ' + esc(String(st.msg).slice(0, 70)) : ''}</span><span>${Number.isFinite(n) ? `<span class="cnt">${n.toLocaleString()}</span> tracked` : ''}${age ? (Number.isFinite(n) ? ' · ' : '') + age : ''}</span>`
    : '<span class="st">Standby</span><span></span>';
  return `<div class="lyr${on ? ' on' : ''}"><span class="ico" style="color:${d.color}">${d.icon}</span><div class="lname">${esc(d.label)}</div><label class="sw" title="${on ? 'Turn off' : 'Turn on'} ${esc(d.label)}"><input type="checkbox" ${attr} ${on ? 'checked' : ''} aria-label="${esc(d.label)}"><i></i></label><div class="lstat">${stat}</div><div class="ldesc">${esc(d.description)}${st?.src ? ' Source: ' + esc(st.src) + '.' : ''}</div></div>`;
}
let curCat = 'air';
export function renderCategory(cat = curCat) {
  curCat = cat; const C = CATS[cat]; if (!C) return;
  $('#catTitle').textContent = C.title;
  const head = '<div class="catbar"><button data-catall="1">All on</button><button data-catall="0">All off</button></div>';
  let pre = '', post = '';
  if (cat === 'air') post = `<div class="dh sm">Flight filters</div><div id="flightFilter" class="grid2">${Object.keys(S.flightFilter).map((k) => `<label class="tg"><input type="checkbox" data-ff="${k}" ${S.flightFilter[k] ? 'checked' : ''}><span>${k[0].toUpperCase() + k.slice(1)} <small>${S.data.aircraft.filter((a) => a.flightClass === k).length}</small></span></label>`).join('')}</div>`;
  if (cat === 'space') pre = `<label class="field">Satellite set <select id="satGroup">${Object.entries(SAT_GROUPS).map(([k, v]) => `<option value="${k}" ${S.satGroup === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>`;
  if (cat === 'sea') post = '<div class="hint">Live ship positions need a free AISStream key: Setup → Keys.</div>';
  if (cat === 'infra') post = '<div class="hint">Open <b>Cams</b> on the left to watch the cameras of an area as a live wall.</div>';
  if (cat === 'earth') post = '<div class="hint">Storm Ops on the left has the full cyclone tracker: radar, landfall, live wind and news.</div>';
  $('#catBody').innerHTML = head + pre + C.items.map(layerRow).join('') + post;
}
export function renderSkyLayers() { const el = $('#skyLayers'); if (el) el.innerHTML = CATS.sky.items.map(layerRow).join(''); }

// switch one layer item ("ge:<id>" or "z:<key>") on or off
export function setItem(item, on) {
  const [t, id] = item.split(':');
  if (t === 'z') { S.layers[id] = on; return; }
  const nat = NATIVE[id];
  if (nat) S.layers[nat] = on; else if (!!S.geLayers[id] !== on) setLayer(id, on);
}
export function setCats(on, cats = Object.keys(CATS)) { for (const c of cats) for (const it of CATS[c].items) setItem(it, on); }

export function renderLayers() {
  $('#shaders').innerHTML = SHADER_MODES.map((m) => `<button data-shader="${m.id}" class="${S.shader === m.id ? 'on' : ''}" title="key ${m.key}">${m.label}</button>`).join('');
  $('#mapOpts').innerHTML = `
    <div class="seg">Flat map <button data-proj="mercator" class="${S.flatProj === 'mercator' ? 'on' : ''}">Mercator</button><button data-proj="equirect" class="${S.flatProj === 'equirect' ? 'on' : ''}">Equirect</button></div>
    <div class="seg">Base <button data-base="vector" class="${S.base === 'vector' ? 'on' : ''}">Vector</button><button data-base="satellite" class="${S.base === 'satellite' ? 'on' : ''}">Satellite</button></div>
    <div class="seg">Overlays <button data-ov="radar" class="${S.overlays.radar ? 'on' : ''}">Radar loop</button><button data-ov="viirs" class="${S.overlays.viirs ? 'on' : ''}">VIIRS day</button><input type="date" id="viirsDate" value="${S.viirsDate || defaultViirsDate()}"></div>
    <div class="hint">Satellite base, radar and VIIRS draw on the flat map in Mercator (tiles: Esri, RainViewer, NASA GIBS).</div>
    ${['z:night', 'z:borders', 'z:labels'].map(layerRow).join('')}`;
  $('#arRegion').innerHTML = [['full', 'Full sphere'], ['hemisphere', 'Sky hemisphere'], ['facing', 'Facing half'], ['cone', 'View cone']].map(([k, t]) => `<button data-region="${k}" class="${S.arRegion === k ? 'on' : ''}">${t}</button>`).join('');
  if ($('#drawer-cat')?.classList.contains('open')) renderCategory();
  if ($('#drawer-sky')?.classList.contains('open')) renderSkyLayers();
}

export function bindLayers(onChange) {
  const change = (ev) => {
    const t = ev.target;
    if (t.dataset.ge) {
      const id = t.dataset.ge, nat = NATIVE[id];
      if (nat) { S.layers[nat] = t.checked; } else setLayer(id, t.checked);
      saveSettings(); emit('settings'); onChange?.(id); renderLayers(); return;
    }
    if (t.dataset.z) { S.layers[t.dataset.z] = t.checked; saveSettings(); emit('settings'); onChange?.(t.dataset.z); renderLayers(); return; }
    if (t.dataset.ff) { S.flightFilter[t.dataset.ff] = t.checked; saveSettings(); emit('settings'); return; }
    if (t.id === 'satGroup') { S.satGroup = t.value; saveSettings(); onChange?.('satGroup'); return; }
    if (t.id === 'viirsDate') { S.viirsDate = t.value; saveSettings(); emit('settings'); return; }
    if (t.dataset.key) { S.keys[t.dataset.key] = t.value.trim(); saveSettings(); applyKeys(); log(`Key ${t.dataset.key}: ${S.keys[t.dataset.key] ? 'set (stored on this device only)' : 'cleared'}`); if (t.dataset.key === 'guardian') intelT = 0; return; }
    if (t.id === 'aisKey') { S.aisKey = t.value.trim(); saveSettings(); startAis(S.aisKey); log(S.aisKey ? 'AIS stream: connecting…' : 'AIS stream off'); }
  };
  const click = (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.catall !== undefined) {
      const on = b.dataset.catall === '1';
      setCats(on, [curCat]); saveSettings(); emit('settings'); renderLayers();
      for (const it of CATS[curCat].items) onChange?.(it.split(':')[1]);
      return;
    }
    if (b.dataset.geall !== undefined) { setCats(b.dataset.geall === '1'); saveSettings(); emit('settings'); renderLayers(); onChange?.('all'); return; }
    if (b.dataset.sync) { syncSharedCache(b.dataset.sync === 'force').then((r) => log(r ? 'Shared cache sync finished: ' + r.status : 'Shared cache: set the Firebase URL and secret first', r ? 'ok' : 'warn')); return; }
    if (b.dataset.shader) { S.shader = b.dataset.shader; applyShader(); }
    else if (b.dataset.proj) S.flatProj = b.dataset.proj;
    else if (b.dataset.base) S.base = b.dataset.base;
    else if (b.dataset.ov) { S.overlays[b.dataset.ov] = !S.overlays[b.dataset.ov]; if (b.dataset.ov === 'viirs' && !S.viirsDate) S.viirsDate = defaultViirsDate(); }
    else if (b.dataset.region) S.arRegion = b.dataset.region;
    else return;
    saveSettings(); emit('settings'); renderLayers(); onChange?.(b.dataset.ov || b.dataset.base || '');
  };
  for (const id of ['#drawer-layers', '#drawer-cat', '#drawer-sky']) { const root = $(id); root.addEventListener('change', change); root.addEventListener('click', click); }
  $('#cityGo').addEventListener('change', (ev) => {
    const c = ALL_CITIES.find((x) => x.name === ev.target.value); if (!c) return;
    window.dispatchEvent(new CustomEvent('zops:goto', { detail: { lat: c.latitude, lon: c.longitude, name: c.name } }));
  });
  $('#cityList').innerHTML = ALL_CITIES.map((c) => `<option value="${esc(c.name)}">`).join('');
  $('#aisKey').value = S.aisKey || '';
  $('#keyFields').innerHTML = KEY_DEFS.map(([k, , label, what]) => `<label class="field">${esc(label)} <input data-key="${k}" type="${k === 'cacheSecret' ? 'password' : 'text'}" value="${esc(S.keys?.[k] || '')}" placeholder="${esc(what)}" autocomplete="off"></label>`).join('')
    + '<div class="seg"><button data-sync="1">Sync shared cache</button><button data-sync="force">Rebuild and publish</button></div><div class="hint">Keys stay on this device and are sent only to their own service. The Firebase cache is GodsEye\'s encrypted shared cache in your own Firebase project.</div>';
}

// GodsEye shader modes (NORMAL · NVG · FLIR · CRT · GOD · SURV) as screen filters on every view
export function applyShader() {
  document.body.dataset.shader = S.shader;
  window.addEventListener('keydown', shaderKeys);
}
function shaderKeys(ev) {
  if (/input|textarea|select/i.test(ev.target.tagName)) return;
  const m = SHADER_MODES.find((x) => x.key === ev.key);
  if (m) { S.shader = m.id; document.body.dataset.shader = m.id; saveSettings(); renderLayers(); }
}

// ═══ STORM OPS (Akvan tracker, every tab) ═══════════════════════════════
let stormTab = 'map', windyOverlay = 'wind', newsQ = '';
export function renderStormOps(force) {
  const box = $('#stormOps'); if (!box) return;
  const sel = S.sel?.kind === 'storm' ? S.data.storms.find((s) => s.id === S.sel.id) : null;
  const list = S.data.storms.filter((s) => !s.past).map((s) => ({ s, d: haversineKm(S.observer.lat, S.observer.lon, s.lat, s.lon) })).sort((a, b) => a.d - b.d);
  const recent = S.data.storms.filter((s) => s.past).sort((a, b) => b.ended - a.ended);
  const storm = sel || list[0]?.s || recent[0] || null;
  if (storm && storm.forecastGeo === undefined) loadStormGeometry(storm).then(() => renderStormOps());
  if (storm && S.storm.wxFor !== storm.id && !S.storm.wxBusy) { S.storm.wxBusy = true; loadConditions(storm).finally(() => (S.storm.wxBusy = false)); }
  const tabs = [['map', 'Map + Radar'], ['wind', 'Live Wind / Rain'], ['news', 'News'], ['info', 'Warnings · Mindmap · Links']];
  let body = '';
  if (stormTab === 'map') {
    const lf = storm && estimateLandfall(storm);
    body = `
      <div class="seg"><button data-sov="radar" class="${S.overlays.radar ? 'on' : ''}">Live radar loop</button><button data-sov="viirs" class="${S.overlays.viirs ? 'on' : ''}">Daily satellite pass</button><button data-sbase class="${S.base === 'satellite' ? 'on' : ''}">Satellite base</button><button data-sflat>Show on flat map</button></div>
      <div class="hint">${S.storm.radar ? `Radar frame ${new Date((S.storm.radar.frames[S.storm.radarIdx]?.time || 0) * 1000).toLocaleTimeString()} · RainViewer (coverage varies by country)` : 'Radar: loading…'}</div>
      <div class="dh sm">ACTIVE CYCLONES WORLDWIDE · nearest first</div>
      ${list.length ? list.map(({ s, d }) => `<button class="storm ${storm && s.id === storm.id ? 'on' : ''}" data-act="stormsel" data-id="${esc(s.id)}"><i style="background:${stormColor(s.windKts)}"></i><b data-act="stormsel" data-id="${esc(s.id)}">${esc(s.name)}</b><small data-act="stormsel" data-id="${esc(s.id)}">${s.windKts ? s.windKts + ' kt · ' : ''}${s.alert ? 'GDACS ' + esc(s.alert) + ' · ' : ''}${Math.round(d).toLocaleString()} km ${compass(bearingDeg(S.observer.lat, S.observer.lon, s.lat, s.lon))} · fix ${fmtAge(Date.now() - s.updated)} ago</small></button>`).join('') : `<div class="dim">${stormEmptyText()}</div>`}
      ${recent.length ? `<div class="dh sm">RECENT · ended in the last 30 days</div>${recent.map((s) => `<button class="storm past ${storm && s.id === storm.id ? 'on' : ''}" data-act="stormsel" data-id="${esc(s.id)}"><i></i><b data-act="stormsel" data-id="${esc(s.id)}">${esc(s.name)}</b><small data-act="stormsel" data-id="${esc(s.id)}">ended ${esc(fmtDay(s.ended))} (${fmtAge(Date.now() - s.ended)} ago)${s.gdacs?.peakKmh ? ` · peak ${Math.round(s.gdacs.peakKmh)} km/h` : ''}${s.alert ? ' · GDACS ' + esc(s.alert) : ''}</small></button>`).join('')}` : ''}
      ${storm ? `<div class="card2"><div class="ct">${esc(storm.name)}</div>
        ${row('Status', storm.past ? `<span class="warn">ended ${esc(fmtDay(storm.ended))} · past storm, not live</span>` : 'active')}
        ${row(storm.past ? 'Last position' : 'Position', fmtLatLon(storm.lat, storm.lon))}${row('Wind', storm.windKts ? `${storm.windKts} kt ≈ ${Math.round(storm.windKts * 1.852)} km/h` : storm.gdacs?.peakKmh ? `peak ${Math.round(storm.gdacs.peakKmh)} km/h (GDACS)` : '—')}
        ${row('From you', `${Math.round(haversineKm(S.observer.lat, S.observer.lon, storm.lat, storm.lon)).toLocaleString()} km ${compass(bearingDeg(S.observer.lat, S.observer.lon, storm.lat, storm.lon))}`)}
        ${storm.past ? '' : row('Landfall (computed)', lf?.none ? 'forecast stays over water' : lf ? `${fmtLatLon(lf.lat, lf.lon)} · ${esc(lf.near)}` : 'loading GDACS forecast…')}
        ${row('GDACS', esc(storm.gdacs?.severity || storm.alert || '—'))}</div>
        <div class="dh sm">LIVE CONDITIONS · Open-Meteo</div>${conditionsTable()}
        <div class="dh sm">YOUR NEXT 48 H · rain bars · gust line</div><canvas id="wxChart" class="chart"></canvas>` : ''}`;
  } else if (stormTab === 'wind') {
    const lat = storm?.lat ?? S.observer.lat, lon = storm?.lon ?? S.observer.lon;
    body = `<div class="seg">${WINDY_OVERLAYS.map(([k, t]) => `<button data-windy="${k}" class="${windyOverlay === k ? 'on' : ''}">${t}</button>`).join('')}</div>
      <iframe class="windy" src="${windyUrl(lat, lon, windyOverlay)}" title="Windy" loading="lazy" allowfullscreen></iframe>
      <div class="hint">Animated map by Windy.com (ECMWF model + satellite). Model fields are forecasts, not measurements. <a target="_blank" rel="noopener" href="https://www.windy.com/?${lat.toFixed(1)},${lon.toFixed(1)},5">Open full site</a></div>`;
  } else if (stormTab === 'news') {
    const q = newsQ || (storm ? storm.name.replace(/^(Tropical Cyclone|Tropical Storm|Typhoon|Hurricane|Super Typhoon|Cyclone)\s+/i, '') + ' cyclone' : 'cyclone');
    body = `<div class="loc"><input id="stormNewsQ" value="${esc(q)}" style="flex:1"><button data-snews>Search</button></div>
      <div class="hint"><a target="_blank" rel="noopener" href="https://news.google.com/search?q=${encodeURIComponent(q)}">Open Google News ↗</a> · GDELT, last 3 days, refresh 5 min</div><div id="stormNews" class="news">${S.storm.newsHtml || 'Loading…'}</div>`;
    if (force || S.storm.newsQ !== q || Date.now() - (S.storm.newsT || 0) > 5 * 60e3) { S.storm.newsQ = q; S.storm.newsT = Date.now(); fetchNews(q); }
  } else {
    body = `${storm ? mindmap(storm) : '<div class="dim">No storm selected.</div>'}
      <div class="dh sm">WARNINGS</div>${warningsHtml(storm)}
      <div class="dh sm">LINKS</div><div class="links">${stormLinks(storm).map(([t, u]) => `<a target="_blank" rel="noopener" href="${esc(u)}">${esc(t)}</a>`).join(' · ')}</div>`;
  }
  box.innerHTML = `<div class="tabs2">${tabs.map(([k, t]) => `<button data-stab="${k}" class="${stormTab === k ? 'on' : ''}">${t}</button>`).join('')}</div>${body}`;
  const cv = $('#wxChart'); if (cv) drawChart(cv);
}
function warningsHtml(storm) {
  const out = [];
  if (storm?.alert) out.push(`GDACS ${esc(storm.alert)} alert${storm.country ? ' · ' + esc(storm.country) : ''}${storm.gdacs?.severity ? ' · ' + esc(storm.gdacs.severity) : ''}`);
  const nws = (S.data.layers.weatherAlerts?.items || []).filter((a) => storm && haversineKm(storm.lat, storm.lon, a.lat, a.lon) < 1500).slice(0, 8);
  nws.forEach((a) => out.push(`NWS: ${esc(a.name)}`));
  return out.length ? `<ul class="plain">${out.map((x) => `<li>${x}</li>`).join('')}</ul>` : '<div class="dim">No machine-readable warnings near this storm. Check the national agency link below.</div>';
}
async function fetchNews(q) {
  try {
    const items = await loadNews(q);
    S.storm.newsHtml = items.length ? items.slice(0, 25).map((n) => `<a target="_blank" rel="noopener" href="${esc(n.url)}">${esc(n.title)}<small>${esc(n.domain)}${n.t ? ' · ' + fmtAge(Date.now() - n.t) + ' ago' : ''}</small></a>`).join('') : '<div class="dim">No articles in the last 3 days (GDELT).</div>';
  } catch (e) { S.storm.newsHtml = `<div class="warn">News unavailable: ${esc(e.message)}</div>`; }
  if (stormTab === 'news') { const n = $('#stormNews'); if (n) n.innerHTML = S.storm.newsHtml; }
}
export function bindStormOps(showIn) {
  $('#drawer-storms').addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.stab) { stormTab = b.dataset.stab; renderStormOps(true); }
    else if (b.dataset.windy) { windyOverlay = b.dataset.windy; renderStormOps(); }
    else if (b.dataset.sov) { S.overlays[b.dataset.sov] = !S.overlays[b.dataset.sov]; if (!S.viirsDate) S.viirsDate = defaultViirsDate(); if (S.overlays[b.dataset.sov]) { S.flatProj = 'mercator'; } saveSettings(); emit('settings'); renderStormOps(); }
    else if (b.dataset.sbase !== undefined) { S.base = S.base === 'satellite' ? 'vector' : 'satellite'; S.flatProj = 'mercator'; saveSettings(); emit('settings'); renderStormOps(); }
    else if (b.dataset.sflat !== undefined) { showIn('flat'); }
    else if (b.dataset.snews !== undefined) { newsQ = $('#stormNewsQ').value.trim(); renderStormOps(true); }
  });
}
const row = (k, v) => `<div class="r"><span>${esc(k)}</span><b>${v}</b></div>`;
const fmtDay = (t) => (Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '?');
function stormEmptyText() {
  const st = S.status.storms;
  if (!st || st.state === 'loading') return 'Loading GDACS + NASA EONET…';
  if (st.state === 'error') return 'Storm feeds unreachable: ' + esc(st.msg || '');
  return `No active tropical cyclones anywhere right now (GDACS + NASA EONET, checked ${new Date(st.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}).`;
}

// ═══ SKY (Zenith "tonight") ══════════════════════════════════════════════
export function renderSky() {
  const box = $('#skyPanel'); if (!box) return;
  const B = Object.fromEntries(S.data.bodies.map((b) => [b.id, b]));
  const sun = B.sun, moon = B.moon;
  const twi = !sun ? '' : sun.el > 0 ? 'Daylight' : sun.el > -6 ? 'Civil twilight' : sun.el > -12 ? 'Nautical twilight' : sun.el > -18 ? 'Astronomical twilight' : 'Night (dark sky)';
  S.meteors = meteorStatus(new Date(), S.lm);
  const au = auroraForObserver(S.observer.lat, S.observer.lon);
  const w = S.sky.weather, kp = S.sky.kp;
  const planetsUp = S.data.bodies.filter((b) => !['sun', 'moon'].includes(b.id) && b.el > 0).map((b) => `${b.name} ${Math.round(b.el)}° ${compass(b.az)}`);
  const vis = visibleNow();
  box.innerHTML = `
    <div class="card2">${row('Sky now', twi)}${row('Sun', sun ? `${sun.el.toFixed(1)}° alt` : '—')}${row('Moon', moon ? `${Math.round(moon.illum * 100)}% ${moon.waxing ? 'waxing' : 'waning'} · ${moon.el.toFixed(0)}° alt` : '—')}
      ${row('Clouds / weather', w ? `${w.cloud_cover}% cloud · ${Math.round(w.temperature_2m)}°C · RH ${w.relative_humidity_2m}% · wind ${Math.round(w.wind_speed_10m)} km/h` : 'loading…')}
      ${row('Planets up', planetsUp.join(' · ') || 'none above the horizon')}
      ${row('Space weather', kp ? `Kp ${kp.kp.toFixed(2)} (${kp.kp >= 5 ? 'G' + Math.min(5, Math.floor(kp.kp - 4)) + ' storm' : 'no storm'})` : 'loading…')}
      ${row('Aurora chance (OVATION)', au ? `${au.overhead}% overhead · ${au.horizon}% low on the ${S.observer.lat >= 0 ? 'northern' : 'southern'} horizon` : 'loading…')}</div>
    <div class="dh sm">EXPLODING &amp; FLARING STARS · IAU CBAT</div>${renderStellar()}
    <div class="dh sm">SATELLITES VISIBLE NOW (sunlit, dark sky, >10°)</div>
    ${vis.length ? vis.map((s) => `<button class="li" data-k="sat" data-id="${esc(s.id)}"><b>${esc(s.name)}</b><small>${Math.round(s.el)}° ${compass(s.az)} · ${Math.round(s.range).toLocaleString()} km</small></button>`).join('') : '<div class="dim">None right now (needs a dark sky and sunlit satellites).</div>'}
    <div class="dh sm">METEOR SHOWERS ACTIVE · λ☉ ${S.meteors.lam.toFixed(2)}° · LM <input id="lmIn" type="number" step="0.5" min="3" max="7" value="${S.lm}" style="width:54px"></div>
    ${S.meteors.active.length ? S.meteors.active.map((r) => `<button class="li" data-k="shower" data-id="${r.code}"><b>${esc(r.name)} (${r.code})</b><small>${r.zhr ? `ZHR ${r.zhrNow.toFixed(1)} now / ${r.zhr} at peak` : 'variable ZHR'} · ${r.el > 0 ? `~${r.hr.toFixed(1)}/h expected` : 'radiant below horizon'} · peak ${esc(r.peak)}</small></button>`).join('') : '<div class="dim">No showers in their activity period.</div>'}
    <div class="hint">IMO 2026 working list. Rate = ZHR·sin(radiant alt)/r^(6.5−LM); the ZHR profile around the peak is a GENERIC APPROXIMATION.</div>
    <div class="dh sm">METEOR WATCH LOG · EXPERIMENTAL (AR → CAM → ☄ WATCH)</div>${meteorLogHtml()}
    <div class="dh sm">JUPITER'S GALILEAN MOONS · Meeus low-accuracy</div>${jupiterHtml()}
    <div class="dh sm">NEXT PEAKS</div><div class="links">${S.meteors.upcoming.slice(0, 6).map((u) => `${esc(u.name)} ${u.at.toLocaleDateString([], { day: 'numeric', month: 'short' })}${u.zhr ? ' (ZHR ' + u.zhr + ')' : ''}`).join(' · ')}</div>
    <div class="dh sm">ROCKET LAUNCHES · Launch Library 2</div>
    ${(S.sky.launches || []).slice(0, 12).map((l) => `<button class="li" data-k="launch" data-id="${esc(l.id)}"><b>${esc(l.name)}</b><small>${until(l.net)} · ${when(l.net)} · ${esc(l.status)} · ${esc(l.location || l.pad)}${l.webcast ? ' · LIVE' : ''}</small></button>`).join('') || '<div class="dim">loading…</div>'}
    <div class="dh sm">ASTEROID CLOSE APPROACHES · next 60 days, &lt;0.05 AU</div>
    ${(S.sky.neo || []).slice(0, 12).map((n) => `<div class="li2"><b>${esc(n.name)}</b><small>${esc(n.cd)} UTC · ${n.ld.toFixed(1)} lunar distances (${Math.round(n.km).toLocaleString()} km) · ${n.vRel.toFixed(1)} km/s${n.diamM ? ` · ~${Math.round(n.diamM[0])}–${Math.round(n.diamM[1])} m` : ''}</small></div>`).join('') || '<div class="dim">loading…</div>'}
    <div class="dh sm">RECENT FIREBALLS · JPL CNEOS (US government sensors)</div>
    ${(S.sky.fireballs || []).slice(0, 10).map((f) => `<button class="li" data-k="fireball" data-id="${esc(f.id)}"><b>${new Date(f.date).toUTCString().slice(5, 22)} UTC</b><small>${fmtLatLon(f.lat, f.lon)} · ${Number.isFinite(f.impactKt) ? f.impactKt + ' kt' : ''} impact energy${Number.isFinite(f.altKm) ? ' · ' + f.altKm + ' km alt' : ''}</small></button>`).join('') || '<div class="dim">loading…</div>'}`;
}
export function meteorLogHtml() {
  const L = S.meteorLog || [];
  if (!L.length) return '<div class="dim">No detections yet. Open AR SKY, turn on ◉ CAM, tap ☄ WATCH and keep the phone still (tripod) facing a dark sky. Only bright meteors register on phone cameras.</div>';
  return `<div class="mlog">${L.slice(0, 20).map((d) => `<div class="mrow">${d.thumb ? `<img src="${d.thumb}" alt="">` : ''}<div><b>${esc(d.shower)}</b> ${esc(d.showerName)}<small>${when(d.t)} · ${d.lenDeg.toFixed(1)}° long · ~${d.durMs} ms · az ${d.from.az.toFixed(0)}° alt ${d.from.el.toFixed(0)}° → az ${d.to.az.toFixed(0)}° alt ${d.to.el.toFixed(0)}°${d.offDeg !== null ? ` · ${d.offDeg.toFixed(1)}° from radiant line` : ''}${d.aligned ? '' : ' · <em>touch mode: sky position unreliable</em>'}</small></div></div>`).join('')}</div><div class="seg"><button data-mlog="csv">Copy CSV</button><button data-mlog="clear">Clear log</button></div>`;
}
export function jupiterHtml(compact = false) {
  const M = S.data.jmoons || [], I = S.data.jmoonInfo, j = S.data.bodies.find((b) => b.id === 'jupiter');
  if (!M.length || !I) return '<div class="dim">computing…</div>';
  const sc = 5.2, cx = 150, cy = 34;
  const dots = M.map((m, i) => { const x = cx + m.X * sc, y = cy - m.Y * sc; return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.4" fill="${m.hidden ? 'none' : m.transit ? '#3a2a10' : '#fff5e0'}" stroke="#fff5e0" stroke-width="${m.hidden ? 0.8 : 0}"/><text x="${x.toFixed(1)}" y="${(y + (i % 2 ? -6 : 13)).toFixed(1)}" fill="#c9b48f" font-size="8" text-anchor="middle">${['I', 'II', 'III', 'IV'][i]}</text>`; }).join('');
  const svg = `<svg viewBox="0 0 300 68" role="img" aria-label="Galilean moons"><text x="4" y="10" fill="#7a8a99" font-size="8">E</text><text x="290" y="10" fill="#7a8a99" font-size="8">W</text><text x="4" y="64" fill="#7a8a99" font-size="7">north up · as seen naked-eye/binoculars</text><ellipse cx="${cx}" cy="${cy}" rx="${sc}" ry="${(sc * 0.935).toFixed(2)}" fill="#f3d9b1"/>${dots}</svg>`;
  const rows = M.map((m) => row(m.name, `X ${m.X >= 0 ? '+' : ''}${m.X.toFixed(2)} · Y ${m.Y >= 0 ? '+' : ''}${m.Y.toFixed(2)} R♃ · ${Math.round(m.sepArcsec)}″ ${m.X >= 0 ? 'W' : 'E'}${m.hidden ? ' · <em>hidden behind Jupiter</em>' : m.transit ? ' · <em>in front of the disc (transit)</em>' : ''}`)).join('');
  if (compact) return `<div class="jup">${svg}</div>`;
  return `<div class="jup">${svg}${rows}${row('Jupiter', j ? `${j.el.toFixed(0)}° alt ${compass(j.az)} · disc ${(2 * I.semidiamArcsec).toFixed(0)}″ · ${I.deltaAU.toFixed(2)} AU` : '')}<div class="hint">X/Y in Jupiter radii (X + = west, Y + = north). In AR, zoom (pinch/wheel) below ~10° FOV to see them beside Jupiter. Shadow transits/eclipses are not computed.</div></div>`;
}
export function bindSky() {
  $('#drawer-sky').addEventListener('click', (ev) => {
    const m = ev.target.closest('button[data-mlog]');
    if (m) {
      if (m.dataset.mlog === 'clear') { S.meteorLog = []; try { localStorage.removeItem('zops.meteorlog'); } catch (_) { /* ignore */ } renderSky(); return; }
      const csv = 'utc,shower,length_deg,duration_ms,from_az,from_alt,to_az,to_alt,off_radiant_deg,sensor_aligned\n' + (S.meteorLog || []).map((d) => [new Date(d.t).toISOString(), d.shower, d.lenDeg.toFixed(2), d.durMs, d.from.az.toFixed(1), d.from.el.toFixed(1), d.to.az.toFixed(1), d.to.el.toFixed(1), d.offDeg === null ? '' : d.offDeg.toFixed(1), d.aligned].join(',')).join('\n');
      (navigator.clipboard?.writeText(csv) || Promise.reject(new Error('no clipboard'))).then(() => log('Meteor log copied as CSV')).catch(() => { log('Meteor log CSV:\n' + csv); });
      return;
    }
    const b = ev.target.closest('button[data-k]'); if (!b) return;
    select(b.dataset.k, b.dataset.id); focusOn(b.dataset.k, b.dataset.id);
  });
  $('#drawer-sky').addEventListener('change', (ev) => { if (ev.target.id === 'lmIn') { S.lm = Number(ev.target.value) || 5.5; saveSettings(); renderSky(); } });
}

// ═══ INTEL (GodsEye IntelWire + IntelBrief + StrategicIntel) ═════════════
let intelRegion = 'all', intelItems = [], intelT = 0;
async function loadIntel() {
  const out = [];
  if (S.keys?.guardian) { try { out.push(...await loadGuardian()); } catch (e) { log('Guardian: ' + e.message, 'err'); } }
  try { const m = S.sharedCache?.intelWire || await (await fetch('manifests/intel-wire.json')).json(); out.push(...(m.items || []).map((x) => ({ ...x, feed: 'GodsEye manifest ' + String(m.generatedAt || '').slice(0, 10) }))); } catch (_) { /* bundled */ }
  try {
    const g = await getJSON('https://api.gdeltproject.org/api/v2/doc/doc?query=' + encodeURIComponent('(military OR missile OR strike OR conflict OR earthquake OR cyclone OR outage OR cyberattack) sourcelang:english') + '&mode=ArtList&format=json&maxrecords=60&sort=DateDesc&timespan=1d', { timeout: 20000 });
    out.push(...(g.articles || []).map((a) => ({ id: a.url, title: a.title, source: a.domain, link: a.url, publishedAt: /^\d{8}T\d{6}Z$/.test(a.seendate || '') ? Date.parse(a.seendate.replace(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/, '$1-$2-$3T$4:$5:$6Z')) : null, feed: 'GDELT live' })));
  } catch (_) { /* offline */ }
  try {
    const h = await getJSON('https://hn.algolia.com/api/v1/search?tags=front_page', { timeout: 15000 });
    out.push(...(h.hits || []).map((x) => ({ id: 'hn' + x.objectID, title: x.title, source: 'Hacker News', link: x.url || `https://news.ycombinator.com/item?id=${x.objectID}`, publishedAt: (x.created_at_i || 0) * 1000, feed: 'HN' })));
  } catch (_) { /* offline */ }
  const seen = new Set();
  intelItems = out.filter((x) => x.title && !seen.has(x.title) && seen.add(x.title)).sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
  intelT = Date.now(); log(`Intel wire: ${intelItems.length} items`); renderIntel();
}
function geLayersForIntel() {
  const L = {};
  for (const id of Object.keys(LAYER_DEFS)) {
    const nat = NATIVE[id];
    const data = nat === 'aircraft' ? S.data.aircraft : nat === 'sats' ? [] : nat === 'quakes' ? S.data.quakes : (S.data.layers[id]?.items || []);
    L[id] = { enabled: nat ? !!S.layers[nat] : !!S.geLayers[id], data };
  }
  return L;
}
export function renderIntel() {
  const box = $('#intelPanel'); if (!box) return;
  if (!intelT) { box.innerHTML = '<div class="dim">Loading intel wire…</div>'; loadIntel(); return; }
  if (Date.now() - intelT > 10 * 60e3) loadIntel();
  const items = intelItems.filter((x) => matchesIntelRegion(x, intelRegion));
  const layers = geLayersForIntel();
  const post = buildStrategicPosture(intelItems, layers, intelRegion);
  const brief = buildLocalIntelBrief(intelItems, layers, intelRegion);
  const kw = buildTrendingIntelKeywords(intelItems, intelRegion, 6), src = buildIntelSourceBreakdown(intelItems, intelRegion, 5);
  box.innerHTML = `<div class="seg">${INTEL_REGIONS.map((r) => `<button data-region2="${r.id}" class="${intelRegion === r.id ? 'on' : ''}">${r.label}</button>`).join('')}</div>
    <div class="card2"><div class="ct">POSTURE: ${esc(String(post.level || '').toUpperCase())} · score ${post.score ?? '—'}</div>
      ${row('Headlines', `${post.headlineCount} (${post.criticalCount} critical · ${post.elevatedCount} elevated)`)}
      ${row('Signals', Object.entries(post.signals || {}).map(([k, v]) => `${k} ${v}`).join(' · '))}</div>
    <div class="card2"><div class="ct">LOCAL BRIEF</div><div>${esc(brief.summary || '')}</div><ul class="plain">${(brief.bullets || []).map((b) => `<li>${esc(typeof b === 'string' ? b : b.text || JSON.stringify(b))}</li>`).join('')}</ul></div>
    <div class="hint">Trending: ${kw.map((k) => esc(k.keyword || k.term || k[0] || k)).join(' · ') || '—'}<br>Sources: ${src.map((s) => esc(`${s.source || s.name || s[0]} ${s.count ?? s[1] ?? ''}`)).join(' · ') || '—'}</div>
    <div class="dh sm">WIRE · ${items.length} items</div>
    <div class="news">${items.slice(0, 80).map((x) => { const sev = classifyIntelSeverity(x); return `<a target="_blank" rel="noopener" href="${esc(x.link)}"><span class="sev ${esc(sev)}">${esc(String(sev).toUpperCase())}</span> ${esc(x.title)}<small>${esc(x.source || '')} · ${x.publishedAt ? fmtAge(Date.now() - x.publishedAt) + ' ago' : ''} · ${esc(x.feed)}</small></a>`; }).join('')}</div>`;
}
export function bindIntel() {
  $('#drawer-intel').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-region2]'); if (b) { intelRegion = b.dataset.region2; renderIntel(); } });
}

// ═══ LIVE (GodsEye LiveNewsRelay + WebcamDock + satellite live views) ════
let liveTab = 'tv', tvGroup = 'all', tvSel = null, camQ = '', camSel = null, hls = null;
const SATVIEWS = [
  { id: 'g19', name: 'GOES-19 full disk (Americas/Atlantic)', img: 'https://cdn.star.nesdis.noaa.gov/GOES19/ABI/FD/GEOCOLOR/678x678.jpg', page: 'https://www.star.nesdis.noaa.gov/GOES/fulldisk.php?sat=G19' },
  { id: 'g18', name: 'GOES-18 full disk (Pacific)', img: 'https://cdn.star.nesdis.noaa.gov/GOES18/ABI/FD/GEOCOLOR/678x678.jpg', page: 'https://www.star.nesdis.noaa.gov/GOES/fulldisk.php?sat=G18' },
  { id: 'iss', name: 'NASA live (ISS / NASA TV)', yt: 'https://www.youtube.com/embed/21X5lGlDOfg?autoplay=1&rel=0', page: 'https://www.nasa.gov/nasatv/' },
];
export function renderLive() {
  const box = $('#livePanel'); if (!box) return;
  const tabs = [['tv', 'News TV'], ['cams', 'Webcams / CCTV'], ['sat', 'Satellite views']];
  let body = '';
  if (liveTab === 'tv') {
    const groups = ['all', ...new Set(CURATED_NEWS_STREAMS.flatMap((s) => s.groups || []))];
    const list = CURATED_NEWS_STREAMS.filter((s) => tvGroup === 'all' || (s.groups || []).includes(tvGroup));
    const cur = CURATED_NEWS_STREAMS.find((s) => s.id === tvSel);
    body = `${cur ? `<iframe class="player" src="${esc(cur.streamUrl)}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen title="${esc(cur.name)}"></iframe><div class="hint">${esc(cur.name)} · ${esc(cur.note || '')} · <a target="_blank" rel="noopener" href="${esc(cur.sourceUrl)}">Open on YouTube</a> (if the embed is blocked)</div>` : ''}
      <div class="seg">${groups.map((g) => `<button data-tvg="${g}" class="${tvGroup === g ? 'on' : ''}">${esc(g)}</button>`).join('')}</div>
      ${list.map((s) => `<button class="li" data-tv="${esc(s.id)}"><b>${esc(s.name)}</b><small>${esc(s.provider || '')} · ${esc(s.language || '')} · ${esc(s.note || '')}</small></button>`).join('')}`;
  } else if (liveTab === 'cams') {
    const all = (S.data.layers.cctv?.items?.length ? S.data.layers.cctv.items.map((x) => x.raw) : WORLDCAMS_FEEDS);
    const q = camQ.toLowerCase();
    const list = (q ? all.filter((f) => `${f.name} ${f.city || ''} ${f.region || ''} ${f.country || ''} ${f.provider || ''}`.toLowerCase().includes(q)) : all).slice(0, 80);
    body = `${camSel ? camPlayer(camSel) : ''}<div class="loc"><input id="camQ" placeholder="search ${all.length.toLocaleString()} cameras: city, road, country…" value="${esc(camQ)}" style="flex:1"></div>
      ${list.map((f, i) => `<button class="li" data-cam="${i}"><b>${esc(f.name)}</b><small>${esc([f.city, f.region, f.country, f.provider].filter(Boolean).join(' · '))}</small></button>`).join('')}
      <div class="hint">Turn on the CCTV layer to add live government traffic cameras (Caltrans, Ontario 511, Alberta 511, TfL).</div>`;
    S._camList = list;
  } else {
    body = SATVIEWS.map((v) => v.img ? `<div class="card2"><div class="ct">${esc(v.name)}</div><img class="satimg" src="${v.img}?t=${Math.floor(Date.now() / 600000)}" alt=""><div class="hint"><a target="_blank" rel="noopener" href="${v.page}">NOAA STAR page</a> · refreshes ~10 min</div></div>` : `<div class="card2"><div class="ct">${esc(v.name)}</div><iframe class="player" src="${v.yt}" allowfullscreen title="NASA"></iframe><div class="hint"><a target="_blank" rel="noopener" href="${v.page}">nasa.gov</a></div></div>`).join('');
  }
  box.innerHTML = `<div class="tabs2">${tabs.map(([k, t]) => `<button data-ltab="${k}" class="${liveTab === k ? 'on' : ''}">${t}</button>`).join('')}</div>${body}`;
  const v = $('#camVideo'); if (v) startHls(v);
}
export function camPlayer(f) {
  const vid = getEffectiveCameraVideoUrl(f) || f.videoUrl;
  const img = f.url || f.fallbackUrl;
  if (vid && isYoutubeEmbedUrl(vid)) return `<iframe class="player" src="${esc(vid)}" allow="autoplay; encrypted-media" allowfullscreen title="${esc(f.name)}"></iframe><div class="hint">${esc(f.name)}${f.detailsUrl ? ` · <a target="_blank" rel="noopener" href="${esc(f.detailsUrl)}">source</a>` : ''}</div>`;
  if (vid && isHlsStreamUrl(vid)) return `<video id="camVideo" class="player" data-src="${esc(vid)}" muted autoplay playsinline controls></video><div class="hint">${esc(f.name)} · live stream</div>`;
  if (img) {
    const bust = !f.noBust && !f.refreshSec; // slow or signed sources are not hammered with cache-busting reloads
    const note = bust ? 'still image, refreshes every 5 s' : f.refreshSec ? `still image; the source updates it about every ${Math.round(f.refreshSec / 60)} min` : `snapshot${f.snapshotAt ? ' taken ' + when(Date.parse(f.snapshotAt)) : ''}; refreshed with the layer`;
    return `<img class="player" src="${esc(img)}${bust ? (img.includes('?') ? '&' : '?') + 't=' + Math.floor(Date.now() / 5000) : ''}" alt="${esc(f.name)}"${bust ? ` data-refresh="${esc(img)}"` : ''}><div class="hint">${esc(f.name)} · ${note}${f.source ? ' · ' + esc(f.source) : ''}${f.presets?.length > 1 ? ' · other views: ' + f.presets.slice(1).map((id) => `<a target="_blank" rel="noopener" href="https://weathercam.digitraffic.fi/${esc(id)}.jpg">${esc(id)}</a>`).join(' ') : ''}</div>`;
  }
  return '<div class="dim">No playable stream for this camera.</div>';
}
export function startHls(v) {
  const src = v.dataset.src; if (!src) return;
  try { hls?.destroy(); } catch (_) { /* ignore */ }
  hls = null;
  if (v.canPlayType('application/vnd.apple.mpegurl')) { v.src = src; return; }
  if (window.Hls?.isSupported()) { hls = new window.Hls({ lowLatencyMode: true }); hls.loadSource(src); hls.attachMedia(v); }
}
export function bindLive() {
  const d = $('#drawer-live');
  d.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.ltab) liveTab = b.dataset.ltab;
    else if (b.dataset.tvg) tvGroup = b.dataset.tvg;
    else if (b.dataset.tv) tvSel = b.dataset.tv;
    else if (b.dataset.cam !== undefined) camSel = S._camList[Number(b.dataset.cam)];
    else return;
    renderLive();
  });
  d.addEventListener('input', (ev) => { if (ev.target.id === 'camQ') { camQ = ev.target.value; clearTimeout(d._t); d._t = setTimeout(() => { renderLive(); const i = $('#camQ'); i?.focus(); i?.setSelectionRange(i.value.length, i.value.length); }, 300); } });
  setInterval(() => document.querySelectorAll('img[data-refresh]').forEach((im) => { const u = im.dataset.refresh; im.src = u + (u.includes('?') ? '&' : '?') + 't=' + Date.now(); }), 5000);
}

// ═══ LOG (GodsEye SysTerminal) ═══════════════════════════════════════════
export function renderLog() {
  const box = $('#logPanel'); if (!box) return;
  box.innerHTML = S.log.slice(-200).reverse().map((l) => `<div class="logl ${l.level}"><span>${new Date(l.t).toISOString().slice(11, 19)}</span> ${esc(l.msg)}</div>`).join('');
}

export { DSO_TYPES, SAT_GROUPS };
