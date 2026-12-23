import * as UPD from './update.js';
import { S, on, emit, select, selected, focusOn, saveSettings, setStatus } from './store.js';
import { esc, fmtAge, fmtLatLon, fmtTime, haversineKm, bearingDeg, compass, norm360 } from './util.js';
import { riseSet, eqToHor, gmstDeg, refraction, parallaxAlt, bodiesEq } from './astro.js';
import { updateBodies, updateSelectedStar, updateJupiterMoons } from './sky.js';
import { SAT_GROUPS, loadSatellites, updateSats, loadAircraft, updateAircraft, loadStorms, loadQuakes, loadWorld, loadStars, loadNews, nextPass, loadStormGeometry } from './feeds.js';
import { MapView, STORM_COLORS, stormColor } from './mapview.js';
import { ARView } from './arview.js';
import { hasNative, hasProxy } from './net.js';
import { LAYER_DEFS, startEnabled, refreshDerived, classifyAircraft, startAis, log } from './gelayers.js';
import * as GE from './gelayers.js';
import * as Z from './zenith.js';
import { loadRadar, loadGdacsMap } from './storm.js';
import * as PN from './panels.js';
import { discoverEntityVisuals } from './ge/services/visualDiscovery.js';
import { getSatelliteLiveView } from './ge/constants/satelliteLiveViews.js';
import { CityView } from './cityview.js';
import * as PL from './places.js';
import * as LIVE from './live.js';
import * as RID from './remoteid.js';
import { MeteorWatch } from './meteorwatch.js';
import { applyKeys, syncSharedCache } from './keys.js';
import { geocode, setArea, renderArea, renderGeoHits, boxAround } from './area.js';
import { renderCams } from './cams.js';
import { CATS, catSummary, shortCount } from './cats.js';
import { loadEvents, refreshEventsFromData, renderEvents, SEV_NAME, SEV_COL } from './events.js';
import { renderWx, loadWxGrid, wxTime } from './wx.js';
import { loadTransients, updateSkyEvents } from './stellar.js';
import { attachTip } from './tooltip.js';
import { openSkyState } from './feeds.js';
import { renderNav, setNavigator, ask as navAsk, extend as navExtend } from './navigator.js';
import * as VO from './viewopts.js';
import { runDataCheck, paintCheck, checkText } from './datacheck.js';
import { WX_MODES } from './wx.js';

const $ = (q, el = document) => el.querySelector(q);
const VIEWS = { ar: 'AR SKY', flat: 'FLAT MAP', globe: 'GLOBE', city: 'CITY 3D' };
for (const k of ['paneA', 'paneB', 'paneC']) if (S[k] && !VIEWS[S[k]]) S[k] = S[k] === 'gmap' || S[k] === 'loc' ? 'flat' : 'globe'; // 5.2/5.3 had a separate map view: maps now live in the globe and flat map
// phones and tablets start in low-power mode (1 canvas pixel per CSS pixel); Setup → Display turns it off
S.lowPower = (navigator.hardwareConcurrency || 4) <= 4 || /lowpower=1/.test(location.search) || (window.matchMedia?.('(pointer: coarse)').matches && !/lowpower=0/.test(location.search));

// ── Panes ────────────────────────────────────────────────────────────────
const panes = { A: null, B: null, C: null };
const slotKey = (slot) => 'pane' + slot;
function makeView(kind, host) { return kind === 'ar' ? new ARView(host) : kind === 'city' ? new CityView(host) : new MapView(host, kind); }

function mountPane(slot) {
  const kind = S[slotKey(slot)];
  const host = $(`#pane${slot} .pane-body`);
  if (panes[slot]?.kind === kind) return;
  panes[slot]?.view.destroy();
  host.innerHTML = '';
  panes[slot] = { kind, view: makeView(kind, host) };
  attachTip(panes[slot].view); // hover read-out (mouse / pen)
  $(`#pane${slot}`).dataset.view = kind;
  $(`#pane${slot}`).querySelectorAll('.pane-switch button').forEach((b) => b.classList.toggle('on', b.dataset.v === kind));
  renderArTools();
}

const unmount = (slot) => { if (panes[slot]) { panes[slot].view.destroy(); panes[slot] = null; $(`#pane${slot} .pane-body`).innerHTML = ''; } };
const visibleSlots = () => ['A', 'B', 'C'].slice(0, S.views); // 1, 2 or 3 views, with or without God mode
const isPhone = () => window.matchMedia('(max-width: 600px), (max-height: 500px)').matches;
function layout() {
  const slots = visibleSlots(), n = slots.length;
  $('#panes').classList.toggle('split', n === 2);
  $('#panes').classList.toggle('tri', n === 3);
  document.body.classList.toggle('god', !!S.god);
  const used = new Set(); // every pane shows a different format, linked; A is the big one
  for (const slot of slots) {
    let k = S[slotKey(slot)];
    if (!k || used.has(k)) k = ['globe', 'flat', 'ar', 'city'].find((x) => !used.has(x));
    S[slotKey(slot)] = k; used.add(k);
  }
  for (const slot of ['C', 'B', 'A']) { const on = slots.includes(slot); $('#pane' + slot).hidden = !on; if (on) mountPane(slot); else unmount(slot); }
  document.querySelectorAll('#tabs button[data-v]').forEach((b) => b.classList.toggle('on', b.dataset.v === S.paneA));
  document.querySelectorAll('#viewctl button[data-views]').forEach((b) => { const on = Number(b.dataset.views) === n; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  $('#btnGod').classList.toggle('on', !!S.god);
  $('#btnView use').setAttribute('href', '#i-v' + n);
  renderArTools(); VO.render();
  saveSettings();
  scheduleAircraft(true);
}
function setViews(n) { S.views = [1, 2, 3].includes(n) ? n : 1; if (S.god) S.godViews = S.views; layout(); }

function setView(slot, kind) {
  const other = ['A', 'B', 'C'].find((s) => s !== slot && S[slotKey(s)] === kind);
  if (other) S[slotKey(other)] = S[slotKey(slot)]; // swap so every pane keeps a different format
  S[slotKey(slot)] = kind;
  layout();
}

// God mode: every layer on, in 1, 2 or 3 linked views (3 the first time, then as last used); leaving restores what was on before
function setGod(on) {
  if (on === !!S.god) return;
  if (on) {
    S.godPrev = { layers: { ...S.layers }, geLayers: { ...S.geLayers }, paneA: S.paneA, paneB: S.paneB, paneC: S.paneC, views: S.views };
    PN.setCats(true); if (!S.godPrev.geLayers.weather) GE.setLayer('weather', false); // its lattice of sample points hides the map
    S.layers.night = S.layers.borders = S.layers.labels = true;
    Object.assign(S, { god: true, views: S.godViews || 3, paneA: 'globe', paneB: 'ar', paneC: 'flat' });
    toast('God mode: all layers on, except the grid of weather sample points. Choose 1, 2 or 3 views at the top; switch heavy layers off if this device slows down.');
  } else {
    const p = S.godPrev; S.god = false;
    if (p) {
      for (const id of Object.keys(LAYER_DEFS)) if (!GE.NATIVE[id] && !!S.geLayers[id] !== !!p.geLayers[id]) GE.setLayer(id, !!p.geLayers[id]);
      S.layers = { ...S.layers, ...p.layers }; Object.assign(S, { paneA: p.paneA, paneB: p.paneB, paneC: p.paneC, views: p.views || (p.split ? 2 : 1) });
    }
    S.godPrev = null;
  }
  saveSettings(); emit('settings'); PN.renderLayers(); layerChanged('all'); layout();
}

// side effects of switching layers on/off
function layerChanged(k) {
  if (k === 'drones' || k === 'all') { RID.setScanning(S.layers.drones); if (k === 'drones' && !RID.hasBle() && S.layers.drones) toast('Drone Remote ID scanning needs the Android app (Bluetooth LE)'); }
  if (k === 'aircraft' || k === 'all') scheduleAircraft(true);
  if (k === 'satGroup') loadSatellites(S.satGroup);
  if (k === 'radar' && S.overlays.radar && !S.storm.radar) loadRadar();
}

// lat/lon box of the first flat map or globe on screen
function viewBox() {
  for (const slot of visibleSlots()) { const p = panes[slot]; if (p && (p.kind === 'flat' || p.kind === 'globe')) return p.view.viewBounds(); }
  return null;
}

function showIn(kind) {
  if (!visibleSlots().some((x) => S[slotKey(x)] === kind)) setView('A', kind);
  const e = selected();
  if (e) focusOn(S.sel.kind, S.sel.id);
}

const arView = () => { for (const s of ['A', 'B', 'C']) if (panes[s]?.kind === 'ar') return panes[s].view; return null; };

const viewMenu = (open) => { const c = $('#viewctl'), on = open ?? !c.classList.contains('open'); c.classList.toggle('open', on); $('#btnView').setAttribute('aria-expanded', on); };

// ── Top bar & drawers ────────────────────────────────────────────────────
function buildChrome() {
  document.querySelectorAll('#tabs button[data-v]').forEach((b) => b.addEventListener('click', () => setView('A', b.dataset.v)));
  $('#viewctl').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-views]'); if (b) setViews(Number(b.dataset.views)); if (isPhone()) viewMenu(false); });
  $('#btnView').addEventListener('click', () => viewMenu());
  document.addEventListener('pointerdown', (ev) => { if (!ev.target.closest('#viewctl, #btnView')) viewMenu(false); if (!ev.target.closest('#rail')) $('#rail').classList.remove('more'); });
  $('#btnRotate').addEventListener('click', () => VO.toggleRotate());
  $('#btnRotate').hidden = !VO.canRotate();
  $('#btnMore').addEventListener('click', () => { if (openDrawer) toggleDrawer(null); $('#rail').classList.toggle('more'); });
  $('#btnGod').addEventListener('click', () => setGod(!S.god));
  for (const slot of ['A', 'B', 'C']) {
    $(`#pane${slot} .pane-switch`).innerHTML = Object.entries(VIEWS).map(([k, v]) => `<button data-v="${k}">${{ ar: 'Sky', flat: 'Map', globe: 'Globe', city: 'City' }[k] || v}</button>`).join('');
    $(`#pane${slot} .pane-switch`).addEventListener('click', (ev) => { const v = ev.target.dataset.v; if (v) setView(slot, v); });
    $(`#pane${slot} .pane-max`).addEventListener('click', () => setView('A', S[slotKey(slot)]));
  }
  document.querySelectorAll('button[data-panel]').forEach((b) => b.addEventListener('click', () => toggleDrawer(b.dataset.panel)));
  document.querySelectorAll('.drawer .close').forEach((b) => b.addEventListener('click', () => toggleDrawer(null)));
  $('#btnNav').addEventListener('click', () => toggleNav());
  $('#navDock .nk-x').addEventListener('click', () => toggleNav(false));
  $('#navDock .nk-min').addEventListener('click', (ev) => { ev.stopPropagation(); $('#navDock').classList.toggle('min'); });
  $('#navDock .nk-head').addEventListener('click', (ev) => { if (!ev.target.closest('button')) $('#navDock').classList.remove('min'); });
  $('#findInput').addEventListener('input', renderFind);
  // top-bar search: places and objects in one go
  $('#quick').addEventListener('submit', (ev) => {
    ev.preventDefault(); const q = $('#quickInput').value.trim(); if (!q) return;
    if (openDrawer !== 'find') toggleDrawer('find');
    $('#areaInput').value = q; $('#findInput').value = q; renderFind(); areaSearch(q);
  });
  $('#areaForm').addEventListener('submit', (ev) => { ev.preventDefault(); const q = $('#areaInput').value.trim(); if (q) areaSearch(q); });
  $('#drawer-find').addEventListener('click', (ev) => {
    const g = ev.target.closest('[data-geo]'); if (g) { setArea(S._geoHits[Number(g.dataset.geo)]); renderArea($('#areaResults')); return; }
    const a = ev.target.closest('[data-area]');
    if (a) {
      if (a.dataset.area === 'view') { const b = viewBox(); if (!b) { toast('Open the flat map or globe first'); return; } S.area = { name: 'Current map view', detail: '', bbox: b, t: Date.now() }; emit('area'); }
      else setArea({ name: 'Around you', detail: '50 km box', bbox: boxAround(S.observer.lat, S.observer.lon, 50) });
      renderArea($('#areaResults')); return;
    }
    if (ev.target.closest('[data-panel-go="cams"]')) { S.camArea = null; toggleDrawer('cams'); return; }
    const li = ev.target.closest('.li[data-k][data-id]'); if (li && ev.currentTarget.contains(li) && li.closest('#areaResults')) { select(li.dataset.k, li.dataset.id); focusOn(li.dataset.k, li.dataset.id); }
  });
  $('#drawer-cams').addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-k][data-id]'); if (t) { select(t.dataset.k, t.dataset.id); focusOn(t.dataset.k, t.dataset.id); return; }
    const b = ev.target.closest('[data-cams]'); if (!b) return;
    const m = b.dataset.cams;
    if (m === 'on') { PN.setItem('ge:cctv', true); saveSettings(); emit('settings'); }
    else if (m === 'area') S.camArea = null;
    else if (m === 'view') { const vb = viewBox(); S.camArea = vb ? { name: 'the map view', bbox: vb } : null; }
    else if (m === 'me') S.camArea = { name: '50 km around you', bbox: boxAround(S.observer.lat, S.observer.lon, 50) };
    renderCams($('#camsPanel'), viewBox());
  });
  on('status', (k) => { if (k === 'ge:cctv' && openDrawer === 'cams') renderCams($('#camsPanel'), viewBox()); });
  // phones: a panel covers the screen, so picking something from it closes the panel to show the map and details
  on('sel', () => { if (S.sel && openDrawer && isPhone()) toggleDrawer(null); });
  window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && !/input|textarea|select/i.test(ev.target.tagName)) { if (openDrawer) toggleDrawer(null); else select(null); } });
  buildLayers();
  window.addEventListener('zops:setlocation', (ev) => {
    const { lat, lon } = ev.detail;
    if (confirm(`Set your location to ${fmtLatLon(lat, lon)}?\n(Long-press the map any time to move it; "Use GPS" in Layers to go back.)`)) {
      S.manualLocation = { lat, lon }; saveSettings(); applyLocation({ lat, lon, alt: 0, src: 'manual' });
    }
  });
}

let openDrawer = null;
function toggleDrawer(name) {
  openDrawer = openDrawer === name ? null : name;
  $('#rail').classList.remove('more');
  const drawer = openDrawer?.startsWith('cat:') ? 'cat' : openDrawer;
  document.querySelectorAll('.drawer').forEach((d) => d.classList.toggle('open', d.id === 'drawer-' + drawer));
  document.body.classList.toggle('p-open', !!openDrawer); document.body.classList.toggle('p-wide', !!$('.drawer.open.wide'));
  document.querySelectorAll('button[data-panel]').forEach((b) => b.classList.toggle('on', b.dataset.panel === openDrawer));
  if (drawer === 'cat') PN.renderCategory(openDrawer.slice(4));
  if (drawer === 'sky') PN.renderSkyLayers();
  if (drawer === 'cams') renderCams($('#camsPanel'), viewBox());
  if (drawer === 'find') renderArea($('#areaResults'));
  if (drawer === 'layers') { renderDiag(); VO.render(); }
  if (drawer === 'events') { renderEvents($('#eventsPanel')); if (!S.eventsT) loadEvents(); }
  if (drawer === 'wx') { renderWx($('#wxPanel')); if (!S.wx.grid && S.wx.mode) loadWxGrid(wxBox()); }
  if (openDrawer === 'storms') PN.renderStormOps(true);
  if (openDrawer === 'sky') PN.renderSky();
  if (openDrawer === 'intel') PN.renderIntel();
  if (openDrawer === 'live') PN.renderLive(); else PN.stopLive(); // no hidden video keeps streaming
  if (openDrawer === 'map') PL.renderMapPanel($('#mapPanel'));
  if (openDrawer === 'log') PN.renderLog();
  if (openDrawer === 'layers') PN.renderLayers();
  if (openDrawer === 'find') { renderFind(); setTimeout(() => $('#findInput').focus(), 50); }
}

function buildLayers() {
  const L = [['sats', 'Satellites'], ['aircraft', 'Aircraft'], ['storms', 'Cyclones / storms'], ['quakes', 'Earthquakes'], ['planets', 'Sun · Moon · planets'], ['stars', 'Stars (AR)'], ['constellations', 'Constellations (AR)'], ['night', 'Day / night (maps)'], ['borders', 'Borders (maps)'], ['labels', 'Labels']];
  void L;
  PN.renderLayers();
  PN.bindLayers(layerChanged);
  const rng = (id, key, fmt) => { const el = $(id); el.value = S[key]; const out = el.nextElementSibling; out.textContent = fmt(S[key]); el.addEventListener('input', () => { S[key] = Number(el.value); out.textContent = fmt(S[key]); saveSettings(); emit('settings'); }); on('settings', () => { if (document.activeElement !== el) { el.value = S[key]; out.textContent = fmt(S[key]); } }); };
  rng('#starMag', 'starMag', (v) => `mag ≤ ${v.toFixed(1)}`);
  rng('#fovV', 'fovV', (v) => `${v.toFixed(0)}°`);
  $('#btnAlignReset').addEventListener('click', () => { S.headingOffset = 0; saveSettings(); emit('settings'); });
  $('#btnGps').addEventListener('click', () => { S.manualLocation = null; saveSettings(); startGps(true); });
  $('#btnSetLoc').addEventListener('click', () => {
    const lat = Number($('#inLat').value), lon = Number($('#inLon').value);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) { S.manualLocation = { lat, lon }; saveSettings(); applyLocation({ lat, lon, alt: 0, src: 'manual' }); }
  });
  $('#chkUtc').checked = S.utc;
  $('#chkUtc').addEventListener('change', (ev) => { S.utc = ev.target.checked; saveSettings(); });
  $('#chkLow').checked = S.lowPower;
  $('#chkLow').addEventListener('change', (ev) => { S.lowPower = ev.target.checked; Object.values(panes).forEach((p) => p?.view.resize()); });
  $('#btnCheck').addEventListener('click', () => runDataCheck($('#dataCheck'), { all: $('#chkAllLayers').checked }));
  $('#btnDiag').addEventListener('click', () => { const t = diagText(); (navigator.clipboard?.writeText(t) || Promise.reject(new Error('no clipboard'))).then(() => toast('Diagnostics copied: paste them into the chat')).catch(() => { GE.log('Diagnostics:\n' + t); toast('Diagnostics written to the Log panel'); }); });
  $('#stormLegend').innerHTML = STORM_COLORS.map(([k, c]) => `<span><i style="background:${c}"></i>${k}+</span>`).join('') + ' <em>kt (EONET wind)</em>';
}

function renderArTools() {
  const ar = arView(), tools = $('#arTools');
  tools.hidden = !ar;
  const slot = ['A', 'B', 'C'].find((s) => panes[s]?.kind === 'ar');
  if (slot && tools.parentElement.id !== 'pane' + slot) $('#pane' + slot).appendChild(tools); // sit inside the AR pane
}

// ── Weather (wind · pressure · clouds · rain · temperature) ─────────────
const wxBox = () => viewBox() || boxAround(S.observer.lat, S.observer.lon, 1600);
function setWxMode(m) {
  S.wx.mode = m; S.wxMode = m; saveSettings();
  if (m && !S.wx.grid) loadWxGrid(wxBox());
  Object.values(panes).forEach((p) => p && (p.view.dirty = true));
  renderWx($('#wxPanel')); renderRail();
}
function bindWx() {
  const el = $('#drawer-wx');
  el.addEventListener('click', (ev) => {
    const b = ev.target.closest('button'); if (!b) return;
    if (b.dataset.wx) setWxMode(b.dataset.wx === 'off' ? null : b.dataset.wx);
    else if ('wxplay' in b.dataset) { S.wx.play = !S.wx.play; if (S.wx.play && !S.wx.mode) setWxMode('wind'); renderWx($('#wxPanel')); }
    else if ('wxload' in b.dataset) { loadWxGrid(wxBox(), true); }
    else if (b.dataset.wxgo !== undefined) {
      S.wx.hour = Math.max(0, Number(b.dataset.wxgo) || 0);
      window.dispatchEvent(new CustomEvent('zops:goto', { detail: { lat: Number(b.dataset.lat), lon: Number(b.dataset.lon) } }));
      emit('wx'); renderWx($('#wxPanel'));
    }
  });
  el.addEventListener('input', (ev) => {
    if (ev.target.id !== 'wxHour') return;
    S.wx.hour = Number(ev.target.value) || 0; S.wx.play = false;
    const lab = ev.target.nextElementSibling; if (lab) lab.textContent = S.wx.hour ? '+' + S.wx.hour + ' h' : 'Now';
    emit('wx');
  });
  on('wx', () => { if (openDrawer === 'wx' && document.activeElement?.id !== 'wxHour') renderWx($('#wxPanel')); });
  setInterval(() => { // forecast playback: one hour per step
    if (!S.wx.play || !S.wx.grid) return;
    const T = wxTime(), max = T ? S.wx.grid.times.length - 1 - T.i0 : 71;
    S.wx.hour = S.wx.hour >= max ? 0 : S.wx.hour + 1; emit('wx');
  }, 650);
}

// ── Events board ─────────────────────────────────────────────────────────
function bindEvents() {
  $('#drawer-events').addEventListener('click', (ev) => {
    const m = ev.target.closest('[data-evmin]'); if (m) { S.evFilter.min = Number(m.dataset.evmin); renderEvents($('#eventsPanel')); Object.values(panes).forEach((p) => p && (p.view.dirty = true)); return; }
    const c = ev.target.closest('[data-evcat]'); if (c) { const k = c.dataset.evcat; S.evFilter.cats[k] = !S.evFilter.cats[k]; renderEvents($('#eventsPanel')); Object.values(panes).forEach((p) => p && (p.view.dirty = true)); return; }
    const t = ev.target.closest('[data-k][data-id]'); if (t) { select(t.dataset.k, t.dataset.id); focusOn(t.dataset.k, t.dataset.id); }
  });
  let evT = null;
  on('data', (k) => { if (!['quakes', 'storms'].includes(k) && !/^ge:(disasters|weatherAlerts|conflicts|militaryActivity|hazards)$/.test(String(k))) return; clearTimeout(evT); evT = setTimeout(() => { refreshEventsFromData(); if (openDrawer === 'events') renderEvents($('#eventsPanel')); }, 1500); });
  on('events', () => { if (openDrawer === 'events') renderEvents($('#eventsPanel')); });
}

// ── AR projection modes ──────────────────────────────────────────────────
function setArMode(m) {
  S.arMode = m; saveSettings();
  const ar = arView();
  if (ar && m !== 'camera' && ar.cameraOn) { ar.meteor?.stop(); ar.stopCamera(); $('#btnCam').classList.remove('on'); $('#btnMeteor').classList.remove('on'); }
  if (ar) { ar.zoom = 1; ar.dirty = true; }
  document.querySelectorAll('#arModes button').forEach((b) => b.classList.toggle('on', b.dataset.arm === m));
  toast(m === 'fisheye' ? 'Fisheye: the whole sky as a dome — zenith in the middle, the way you face at the top' : m === 'pano' ? '360° view: every direction side by side (turn the phone sideways for all 360°)' : 'Camera view');
}

// ── Navigator: the commands it may run in the app ───────────────────
const NAV_PANELS = { events: 'events', news: 'events', weather: 'wx', wx: 'wx', forecast: 'wx', storms: 'storms', storm: 'storms', cyclones: 'storms', 'storm ops': 'storms', sky: 'sky', cams: 'cams', cameras: 'cams', find: 'find', search: 'find', intel: 'intel', live: 'live', tv: 'live', setup: 'layers', settings: 'layers', layers: 'layers', log: 'log', help: 'help', air: 'cat:air', space: 'cat:space', sea: 'cat:sea', earth: 'cat:earth', military: 'cat:mil', mil: 'cat:mil', infra: 'cat:infra', infrastructure: 'cat:infra' };
const PANEL_NAME = { events: 'Events', wx: 'Weather', storms: 'Storm Ops', sky: 'Sky tonight', cams: 'Cams', find: 'Find', intel: 'Intel', live: 'Live', layers: 'Setup', log: 'Log', help: 'Help' };
const LAYER_WORDS = { satellites: 'z:sats', satellite: 'z:sats', sats: 'z:sats', planes: 'z:aircraft', plane: 'z:aircraft', aircraft: 'z:aircraft', flights: 'z:aircraft', earthquakes: 'z:quakes', quakes: 'z:quakes', seismic: 'z:quakes', cyclones: 'z:storms', storms: 'z:storms', stars: 'z:stars', constellations: 'z:constellations', planets: 'z:planets', 'day night': 'z:night', night: 'z:night', terminator: 'z:night', borders: 'z:borders', labels: 'z:labels', launches: 'z:launches', fireballs: 'z:fireballs', 'deep sky': 'z:dso', messier: 'z:dso', dso: 'z:dso', meteors: 'z:meteors', drones: 'z:drones', events: 'z:events', novae: 'z:transients', supernovae: 'z:transients', transients: 'z:transients', ships: 'ge:maritime', boats: 'ge:maritime', maritime: 'ge:maritime', cameras: 'ge:cctv', cams: 'ge:cctv', cctv: 'ge:cctv', fires: 'ge:fireHotspots', wildfires: 'ge:fireHotspots', 'military bases': 'ge:militaryBases', bases: 'ge:militaryBases', 'no go zones': 'ge:forbiddenZones', buoys: 'ge:oceanBuoys', 'air quality': 'ge:airQuality', pollution: 'ge:airQuality', 'power grid': 'ge:powerGrid', power: 'ge:powerGrid' };
function resolveLayer(name) {
  const n = String(name || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(layer|layers|overlay|the|on|off)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (LAYER_WORDS[n]) return LAYER_WORDS[n];
  if (n in S.layers) return 'z:' + n;
  const flat = n.replace(/ /g, '');
  for (const [id, d] of Object.entries(LAYER_DEFS)) if (id.toLowerCase() === flat || String(d.label || '').toLowerCase().replace(/[^a-z0-9]/g, '') === flat) return 'ge:' + id;
  for (const [id, d] of Object.entries(LAYER_DEFS)) if (flat.length > 3 && (id.toLowerCase().includes(flat) || String(d.label || '').toLowerCase().replace(/[^a-z0-9]/g, '').includes(flat))) return 'ge:' + id;
  return null;
}
const mapOnScreen = () => visibleSlots().some((s) => ['flat', 'globe'].includes(S[slotKey(s)]));
const NAVIGATOR = {
  async goto({ place }) {
    const q = String(place || '').trim(); if (!q) throw new Error('no place given');
    const hits = await geocode(q); if (!hits.length) throw new Error(`couldn't find “${q}”`);
    const h = hits[0];
    if (!visibleSlots().some((s) => ['flat', 'globe', 'city'].includes(S[slotKey(s)]))) setView('A', 'globe');
    setArea(h); if (openDrawer === 'find') renderArea($('#areaResults'));
    return `Showing ${h.name}${h.detail && h.detail !== h.name ? ' (' + h.detail.split(',').map((x) => x.trim()).filter((x) => x && x !== h.name).slice(-2).join(', ') + ')' : ''}`;
  },
  view({ view }) {
    const v = String(view || '').toLowerCase();
    if (v === 'god') { setGod(true); return 'God mode on'; }
    if (!VIEWS[v]) throw new Error(`no view called “${view}”`);
    setView('A', v); return `Switched to ${VIEWS[v].toLowerCase()}`;
  },
  weather({ mode }) {
    const m = String(mode || '').toLowerCase();
    if (!m || m === 'off' || m === 'none') { setWxMode(null); return 'Weather overlay off'; }
    const k = WX_MODES.find(([id, l]) => id === m || l.toLowerCase() === m); if (!k) throw new Error(`no weather layer called “${mode}”`);
    if (!mapOnScreen()) setView('A', 'flat');
    setWxMode(k[0]); return `${k[1]} overlay on`;
  },
  panel({ name }) {
    const k = String(name || '').toLowerCase().trim(), d = NAV_PANELS[k] || (Object.values(NAV_PANELS).includes(k) ? k : null);
    if (!d) throw new Error(`no panel called “${name}”`);
    if (openDrawer !== d) toggleDrawer(d);
    return `Opened ${PANEL_NAME[d] || CATS[d.slice(4)]?.title || d}`;
  },
  find({ query }) {
    const q = String(query || '').trim(); if (!q) throw new Error('nothing to search for');
    if (openDrawer !== 'find') toggleDrawer('find');
    $('#areaInput').value = q; $('#findInput').value = q; renderFind(); areaSearch(q);
    return `Searching for “${q}”`;
  },
  armode({ mode }) {
    const m = { camera: 'camera', normal: 'camera', fisheye: 'fisheye', dome: 'fisheye', pano: 'pano', panorama: 'pano', '360': 'pano' }[String(mode || '').toLowerCase()];
    if (!m) throw new Error(`no AR mode called “${mode}”`);
    if (!visibleSlots().some((s) => S[slotKey(s)] === 'ar')) setView('A', 'ar');
    setArMode(m); return { camera: 'AR camera view', fisheye: 'Fisheye whole-sky view', pano: '360° panorama' }[m];
  },
  views({ n }) { setViews(Number(n)); return `${['', 'One view', 'Two views', 'Three views'][S.views]} on screen`; },
  async rotate({ to }) { if (!(await VO.setOrient(to, true))) throw new Error('the app cannot turn this screen'); return `Screen locked to ${to}`; },
  async check() {
    if (openDrawer !== 'layers') toggleDrawer('layers');
    setTimeout(() => $('#dataCheckHead')?.scrollIntoView({ block: 'start' }), 60);
    await runDataCheck($('#dataCheck'));
    return 'Live data check: ' + (S.dataCheck?.summary || 'see Setup');
  },
  layer({ name, on: onArg }) {
    const item = resolveLayer(name); if (!item) throw new Error(`no layer called “${name}”`);
    const want = onArg !== false && onArg !== 'false', id = item.split(':')[1];
    PN.setItem(item, want); saveSettings(); emit('settings'); layerChanged(GE.NATIVE[id] || id); PN.renderLayers(); renderRail();
    const label = item.startsWith('ge:') ? String(LAYER_DEFS[id]?.label || id).toLowerCase() : id === 'sats' ? 'satellites' : id;
    return `${label[0].toUpperCase() + label.slice(1)} layer ${want ? 'on' : 'off'}`;
  },
};
setNavigator(NAVIGATOR);
function toggleNav(open) {
  const d = $('#navDock'), show = open ?? d.hidden;
  d.hidden = !show; d.classList.remove('min'); $('#btnNav').classList.toggle('on', show);
  if (show) { renderNav($('#navPanel')); if (!isPhone()) setTimeout(() => $('#navInput')?.focus({ preventScroll: true }), 40); }
}

// ── Area search (Find) ───────────────────────────────────────────────────
async function areaSearch(q) {
  const el = $('#areaResults'); el.innerHTML = '<div class="dim">Searching for the place…</div>';
  try {
    const hits = await geocode(q); S._geoHits = hits;
    if (hits.length === 1) { setArea(hits[0]); renderArea(el); } else renderGeoHits(el, hits, q);
  } catch (e) { el.innerHTML = `<div class="hint">Place search is unreachable (${esc(e.message)}). Check the internet connection, or type coordinates like 22.57, 88.36.</div>`; }
}

// aircraft follow the map: when the main flat map / globe is zoomed in, fetch traffic around its centre
function updateMapFocus(now) {
  let f = null;
  for (const slot of visibleSlots()) {
    const p = panes[slot]; if (!p || (p.kind !== 'flat' && p.kind !== 'globe')) continue;
    const v = p.view, c = p.kind === 'globe' ? { lat: -v.rot[1], lon: ((((-v.rot[0] + 180) % 360) + 360) % 360) - 180 } : { lat: v.cLat, lon: v.cLon };
    if (v.k >= 2.5 && Number.isFinite(c.lat) && Number.isFinite(c.lon)) f = c;
    break; // the first map on screen leads
  }
  S.mapFocus = f;
  const target = S.aircraftFocus || f || S.observer, ref = S._acRef || S.observer;
  if (haversineKm(ref.lat, ref.lon, target.lat, target.lon) > 200 && now - (S._acRefT || 0) > 4000) { S._acRef = { lat: target.lat, lon: target.lon }; S._acRefT = now; scheduleAircraft(true); }
}

// Setup → Diagnostics: what to send if something misbehaves
S.errors = [];
function diagText() {
  const n = (x) => (Number.isFinite(x) ? Math.round(x) : '–');
  const views = ['A', 'B', 'C'].filter((s) => panes[s]).map((s) => `${s}:${panes[s].kind} ${n(panes[s].view.drawMs)} ms/frame`).join(' · ');
  const layers = Object.entries(S.geLayers).filter(([, on]) => on).map(([id]) => `${id} ${S.data.layers[id]?.items?.length ?? '…'}`).join(', ');
  const feeds = Object.entries(S.status).map(([k, v]) => `${k}: ${v.state}${v.n !== undefined ? ' ' + v.n : ''}${v.msg ? ' (' + String(v.msg).slice(0, 80) + ')' : ''}`).join('\n  ');
  return `Zenith Ops ${UPD.versionText()} · ${new Date().toISOString()}\nDevice: ${navigator.userAgent}\nCores ${navigator.hardwareConcurrency || '?'} · memory ${navigator.deviceMemory || '?'} GB · screen ${innerWidth}×${innerHeight} @${devicePixelRatio} · low power ${S.lowPower ? 'on' : 'off'} · native bridge ${window.ZNative ? 'yes' : 'no'}\nViews: ${views} · God mode ${S.god ? 'on' : 'off'}\nAircraft ${S.data.aircraft.length} (${S.data.aircraftScope || '–'}; OpenSky snapshot ${openSkyState().list.length}${openSkyState().t ? ' @ ' + new Date(openSkyState().t).toISOString().slice(11, 16) + 'Z' : ''}${openSkyState().err ? ' · ' + openSkyState().err : ''}), satellites ${S.data.sats.length} · weather ${S.wx.mode || 'off'}${S.wx.grid ? ' (' + S.wx.grid.nx + '×' + S.wx.grid.ny + ')' : ''} · events ${(S.data.events || []).length} · AR ${S.arMode || 'camera'} · ${S.views} view(s) · screen ${S.view.orient}\nGodsEye layers on: ${layers || 'none'}\nFeeds:\n  ${feeds}\nRecent errors:\n  ${S.errors.slice(-10).join('\n  ') || 'none'}\n${checkText()}`;
}
function renderDiag() { const el = $('#diag'); if (el) el.textContent = diagText(); }

// rail keys: lamp lit when a layer of that tab is on, count of objects it shows
function renderRail() {
  const evb = $('#rail button[data-panel="events"]');
  if (evb) { const hot = (S.data.events || []).filter((e) => e.sev >= 4).length; evb.classList.toggle('lit', hot > 0); evb.classList.toggle('alert', (S.data.events || []).some((e) => e.sev >= 5)); const em = evb.querySelector('em'); if (em) em.textContent = hot ? shortCount(hot) : ''; }
  const wxb = $('#rail button[data-panel="wx"]'); if (wxb) wxb.classList.toggle('lit', !!S.wx.mode);
  document.querySelectorAll('#rail button[data-panel]').forEach((b) => {
    const p = b.dataset.panel, cat = p.startsWith('cat:') ? p.slice(4) : p === 'sky' ? 'sky' : null; if (!cat || !CATS[cat]) return;
    const s = catSummary(cat);
    b.classList.toggle('lit', s.on > 0); b.classList.toggle('alert', s.err);
    const em = b.querySelector('em'); if (em) em.textContent = s.on && s.n ? shortCount(s.n) : '';
  });
}

// ── Location ─────────────────────────────────────────────────────────────
function applyLocation(o) {
  const prev = S.observer;
  S.observer = { ...o };
  $('#locText').textContent = `${fmtLatLon(o.lat, o.lon)} · ${o.src === 'gps' ? `GPS ±${Math.round(o.acc || 0)} m` : o.src === 'manual' ? 'manual' : 'APPROX — set location'}`;
  $('#inLat').value = o.lat.toFixed(4); $('#inLon').value = o.lon.toFixed(4);
  updateBodies(new Date()); updateSats(new Date(), true); updateAircraft(new Date());
  emit('observer');
  if (haversineKm(prev.lat, prev.lon, o.lat, o.lon) > 25) scheduleAircraft(true);
}
let gpsWatch = null;
function startGps(force) {
  if (S.manualLocation && !force) { applyLocation({ ...S.manualLocation, alt: 0, src: 'manual' }); return; }
  if (!navigator.geolocation) return;
  if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = navigator.geolocation.watchPosition(
    (p) => { if (S.manualLocation) return; applyLocation({ lat: p.coords.latitude, lon: p.coords.longitude, alt: p.coords.altitude || 0, acc: p.coords.accuracy, src: 'gps' }); },
    (err) => setStatus('gps', 'error', { msg: err.message }),
    { enableHighAccuracy: true, maximumAge: 60000, timeout: 30000 },
  );
}

// ── Info card ────────────────────────────────────────────────────────────
function row(k, v) { return v === undefined || v === null || v === '' ? '' : `<div class="r"><span>${esc(k)}</span><b>${v}</b></div>`; }
const fromYou = (e) => {
  const d = haversineKm(S.observer.lat, S.observer.lon, e.lat, e.lon), b = bearingDeg(S.observer.lat, S.observer.lon, e.lat, e.lon);
  return `${d < 10 ? d.toFixed(1) : Math.round(d).toLocaleString()} km · ${Math.round(b)}° ${compass(b)}`;
};
const tm = (d) => (d ? `${fmtTime(d, S.utc)}${d.toDateString() !== new Date().toDateString() ? ' ' + d.toLocaleDateString([], { day: 'numeric', month: 'short' }) : ''}` : '—');
let cardExtra = { key: null, html: '' };
const asyncCache = {};
function asyncExtra(key, name, fn) {
  asyncCache[key] = asyncCache[key] || {};
  if (name in asyncCache[key]) return;
  asyncCache[key][name] = '';
  fn().then((h) => { asyncCache[key][name] = h || ''; if (S.sel && S.sel.kind + ':' + S.sel.id === key) renderCard(); }).catch(() => {});
}

function riseSetFor(e) {
  const obs = S.observer;
  if (e.kind === 'body') {
    const fn = (d) => { const b = bodiesEq(d)[e.id]; let a = eqToHor(b.ra, b.dec, obs.lat, gmstDeg(d) + obs.lon).alt; if (e.id === 'moon') a = parallaxAlt(a, b.rEarth); return a; };
    return riseSet(fn, new Date(), e.id === 'sun' ? -0.833 : e.id === 'moon' ? 0.125 : -0.5667);
  }
  const fn = (d) => eqToHor(e.ra, e.dec, obs.lat, gmstDeg(d) + obs.lon).alt;
  return riseSet(fn, new Date(), -0.5667);
}

// Which country polygon (world-atlas 110m) contains a point — cached per 0.1°
const overCache = new Map();
function countryBelow(lat, lon) {
  const W = S.data.world?.countries?.features, g = window.d3; if (!W || !g?.geoContains) return '';
  if (overCache.src !== W) { overCache.clear(); overCache.src = W; } // new map data → forget old answers
  const k = lat.toFixed(1) + ',' + lon.toFixed(1); if (overCache.has(k)) return overCache.get(k);
  const f = W.find((x) => g.geoContains(x, [lon, lat]));
  const v = f ? esc(f.properties?.name || 'land') : 'open water <em>(no country polygon on the 1:110m map)</em>';
  if (overCache.size > 4000) { overCache.clear(); overCache.src = W; } overCache.set(k, v); return v;
}

function renderCard() {
  const e = selected(), card = $('#card');
  if (!e) { card.hidden = true; if (cardMediaCtl) { cardMediaCtl.destroy(); cardMediaCtl = null; cardMediaKey = null; } return; }
  card.hidden = false;
  const key = S.sel.kind + ':' + S.sel.id;
  if (cardExtra.key !== key) cardExtra = { key, html: '' };
  let title = esc(e.name || e.title || e.id), sub = '', body = '';
  const skyRow = Number.isFinite(e.el) && Number.isFinite(e.az) && e.kind !== 'storm' ? row('In your sky', `az ${e.az.toFixed(1)}° ${compass(e.az)} · alt ${e.el.toFixed(1)}°${e.el < 0 ? ' (below horizon)' : ''}`) : '';
  switch (e.kind) {
    case 'sat': {
      sub = `SATELLITE · NORAD ${esc(e.id)}`;
      body = row('Altitude', `${Math.round(e.altKm).toLocaleString()} km`) + row('Speed', `${e.speed?.toFixed(2)} km/s`) + row('Over', fmtLatLon(e.lat, e.lon)) + skyRow
        + row('Range', `${Math.round(e.range).toLocaleString()} km`) + row('Lighting', e.sunlit ? 'sunlit' : 'in Earth’s shadow')
        + row('Naked-eye now?', e.el > 0 && e.sunlit && (S.data.bodies.find((b) => b.id === 'sun')?.el ?? 0) < -6 ? 'possible (sunlit, your sky dark)' : 'no')
        + row('Orbit data age', `${e.tleAgeDays.toFixed(1)} days${e.tleAgeDays > 7 ? ' <em class="warn">OLD — position may be off</em>' : ''}`);
      body += `<div class="btns"><button data-act="pass">Next pass</button></div>`;
      const lv = getSatelliteLiveView(e.name);
      if (lv) body += `<div class="links">Live view: <a target="_blank" rel="noopener" href="${esc(lv.pageUrl || lv.url || lv.sourceUrl || lv.embedUrl || '')}">${esc(lv.label || lv.name || 'open')}</a></div>`;
      asyncExtra(key, 'satcat', async () => {
        const c = await Z.satcat(e.id);
        if (c.error) return '';
        return row('Owner', esc(c.OWNER)) + row('Type', esc(c.OBJECT_TYPE)) + row('Launched', esc(`${c.LAUNCH_DATE || ''} ${c.LAUNCH_SITE || ''}`)) + row('Orbit', `${esc(c.PERIGEE)}–${esc(c.APOGEE)} km · ${esc(c.INCLINATION)}° · ${esc(c.PERIOD)} min`) + row('Intl. designator', esc(c.OBJECT_ID));
      });
      break;
    }
    case 'aircraft': {
      sub = `AIRCRAFT · ${esc(e.id.toUpperCase())}${e.military ? ' · MILITARY FLAG' : ''}`;
      body = row('Registration', esc(e.reg)) + row('Type', esc([e.type, e.desc].filter(Boolean).join(' · '))) + row('Operator', esc(e.operator))
        + row('Altitude', e.altFt ? `${Math.round(e.altFt).toLocaleString()} ft` : '') + row('Ground speed', e.gsKt ? `${Math.round(e.gsKt)} kt` : '')
        + row('Track', e.track !== null ? `${Math.round(e.track)}° ${compass(e.track)}` : '') + row('Vertical', e.vsFpm ? `${e.vsFpm > 0 ? '+' : ''}${Math.round(e.vsFpm)} ft/min` : '')
        + row('Squawk', e.squawk === '7700' ? '<em class="warn">7700 · GENERAL EMERGENCY</em>' : e.squawk === '7600' ? '<em class="warn">7600 · RADIO FAILURE</em>' : e.squawk === '7500' ? '<em class="warn">7500 · UNLAWFUL INTERFERENCE</em>' : esc(e.squawk)) + row('From you', fromYou(e)) + (e.el > -5 ? skyRow : '')
        + row('Position', `${fmtLatLon(e.lat, e.lon)} <em>(estimated ${fmtAge(Date.now() - e.fixT)} since fix)</em>`) + row('Source', esc(e.provider)) + row('Class (GodsEye rules)', esc(e.flightClass || ''));
      asyncExtra(key, 'route', async () => {
        const [r, af] = await Promise.all([Z.flightRoute(e), Z.airframe(e.id)]);
        let h = '';
        if (!r.error) h += row('Route (adsbdb)', `${esc(r.from)} → ${esc(r.to)}${r.airline ? ' · ' + esc(r.airline) : ''}`) + (r.detour !== null && r.detour > 0.35 ? row('Route check', '<em class="warn">plane is far off this route — database route may be wrong</em>') : '');
        if (!af.error) h += row('Airframe', esc([af.manufacturer, af.type, af.registered_owner, af.registered_owner_country_name].filter(Boolean).join(' · '))) + (af.url_photo_thumbnail ? `<img class="thumb" src="${esc(af.url_photo_thumbnail)}" alt="">` : '');
        return h;
      });
      break;
    }
    case 'storm': {
      sub = `${e.past ? 'PAST CYCLONE · ENDED ' + esc(new Date(e.ended).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }).toUpperCase()) : 'CYCLONE / STORM'}${e.alert ? ` · GDACS ${esc(e.alert).toUpperCase()}` : ''}`;
      const tr = e.track, last = tr[tr.length - 1], prev = tr.length > 1 ? tr[tr.length - 2] : null;
      let motion = '';
      if (prev && last.t > prev.t) { const dkm = haversineKm(prev.lat, prev.lon, last.lat, last.lon), hrs = (last.t - prev.t) / 3600e3; const b = bearingDeg(prev.lat, prev.lon, last.lat, last.lon); motion = `${compass(b)} at ${(dkm / hrs).toFixed(0)} km/h <em>(computed from last 2 fixes)</em>`; }
      body = (e.past ? row('Status', `ended ${fmtAge(Date.now() - e.ended)} ago, not a live storm`) : '') + row('Wind (last fix)', e.windKts ? `${e.windKts} kt ≈ ${Math.round(e.windKts * 1.852)} km/h` : e.gdacs?.peakKmh ? `peak ${Math.round(e.gdacs.peakKmh)} km/h (GDACS)` : '') + row('Position', fmtLatLon(e.lat, e.lon)) + row('Last fix', last.t ? `${tm(new Date(last.t))} (${fmtAge(Date.now() - last.t)} ago)` : '')
        + row('Motion', e.past ? '' : motion) + row('From you', fromYou(e)) + row('Track points', tr.length) + row('Country', esc(e.country)) + row('GDACS', esc(e.gdacs?.severity || ''));
      const links = [];
      (e.sources || []).forEach((s) => s.url && links.push(`<a target="_blank" rel="noopener" href="${esc(s.url)}">${esc(s.id)}</a>`));
      if (e.gdacs?.report) links.push(`<a target="_blank" rel="noopener" href="${esc(e.gdacs.report)}">GDACS report</a>`);
      if (e.lon > 30 && e.lon < 105 && e.lat > -5 && e.lat < 35) links.push(`<a target="_blank" rel="noopener" href="https://rsmcnewdelhi.imd.gov.in/">IMD RSMC</a>`);
      body += links.length ? `<div class="links">${links.join(' · ')}</div>` : '';
      body += `<div class="btns"><button data-act="news">Live news</button><button data-act="stormops">Storm Ops</button></div>`;
      break;
    }
    case 'quake': {
      sub = 'EARTHQUAKE · USGS';
      body = row('Magnitude', e.mag?.toFixed(1)) + row('Where', esc(e.place)) + row('When', `${tm(new Date(e.time))} (${fmtAge(Date.now() - e.time)} ago)`) + row('Depth', `${e.depth?.toFixed(0)} km`)
        + row('From you', fromYou(e)) + row('Tsunami flag', e.tsunami ? 'YES (check official warnings)' : 'no') + (e.url ? `<div class="links"><a target="_blank" rel="noopener" href="${esc(e.url)}">USGS event page</a></div>` : '');
      break;
    }
    case 'body': {
      sub = e.id === 'sun' ? 'STAR · SOLAR SYSTEM' : e.id === 'moon' ? 'MOON' : 'PLANET';
      const rs = riseSetFor(e);
      body = skyRow + row('RA / Dec', `${(e.ra / 15).toFixed(2)} h / ${e.dec.toFixed(2)}°`) + row('Distance', e.distKm ? `${Math.round(e.distKm).toLocaleString()} km` : `${e.distAU.toFixed(3)} AU`)
        + row('Illuminated', Number.isFinite(e.illum) ? `${Math.round(e.illum * 100)}% (${e.waxing ? 'waxing' : 'waning'})` : '') + row('Next rise', tm(rs.rise)) + row('Next set', tm(rs.set))
        + row('Overhead at', fmtLatLon(e.lat, e.lon)) + row('Accuracy', '<em>low-precision formulas, ~1′ Sun/Moon, up to ~1° Saturn</em>');
      break;
    }
    case 'ge': {
      const d = LAYER_DEFS[e.layer] || {};
      sub = `${esc(d.icon || '')} ${esc(d.label || e.layer)} · GODSEYE`;
      body = Object.entries(e.fields).filter(([k]) => !/^(name|id|reference|url|videoUrl|fallbackUrl|detailsUrl|wikipedia_link)$/.test(k)).slice(0, 26)
        .map(([k, v]) => row(k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), esc(String(v)).slice(0, 160))).join('')
        + row('Position', fmtLatLon(e.lat, e.lon)) + row('From you', fromYou(e)) + (e.circleKm ? row('Radius', `${Math.round(e.circleKm)} km`) : '') + (e.note ? row('Note', `<em>${esc(e.note)}</em>`) : '');
      const ref = e.raw?.reference || e.raw?.wikipedia_link || e.raw?.detailsUrl;
      if (ref) body += `<div class="links"><a target="_blank" rel="noopener" href="${esc(ref)}">Source / reference ↗</a></div>`;
      if (e.ref) body += `<div class="btns"><button data-act="goref">Open aircraft</button></div>`;
      body += `<div class="btns"><button data-act="recon">Visual recon</button></div>`;
      break;
    }
    case 'launch': {
      sub = `ROCKET LAUNCH · ${esc(e.provider)}`;
      const d = e.net - Date.now(), a = Math.abs(d);
      body = row('Countdown', `${d < 0 ? 'T+' : 'T−'}${Math.floor(a / 86400e3)}d ${Math.floor((a % 86400e3) / 3600e3)}h ${Math.floor((a % 3600e3) / 60e3)}m`) + row('NET', tm(new Date(e.net))) + row('Window', `${tm(new Date(e.wStart))} – ${tm(new Date(e.wEnd))}`)
        + row('Status', esc(e.status)) + row('Rocket', esc(e.rocket)) + row('Mission', esc(e.mission)) + row('Orbit', esc(e.orbit)) + row('Type', esc(e.missionType)) + row('Pad', esc(`${e.pad}, ${e.location}`)) + row('From you', fromYou(e))
        + (e.desc ? `<div class="extra">${esc(e.desc)}</div>` : '') + (e.video ? `<div class="links"><a target="_blank" rel="noopener" href="${esc(e.video)}">${e.webcast ? 'LIVE webcast' : 'Webcast / video'} ↗</a></div>` : '');
      break;
    }
    case 'fireball': {
      sub = 'FIREBALL · JPL CNEOS';
      body = row('Peak brightness', `${new Date(e.date).toUTCString()}`) + row('Position', fmtLatLon(e.lat, e.lon)) + row('Altitude', Number.isFinite(e.altKm) ? e.altKm + ' km' : '') + row('Speed', Number.isFinite(e.vel) ? e.vel + ' km/s' : '')
        + row('Radiated energy', Number.isFinite(e.energyE10J) ? `${e.energyE10J} ×10¹⁰ J` : '') + row('Impact energy', Number.isFinite(e.impactKt) ? `${e.impactKt} kt TNT` : '') + row('From you', fromYou(e))
        + '<div class="links"><a target="_blank" rel="noopener" href="https://cneos.jpl.nasa.gov/fireballs/">CNEOS fireball table ↗</a></div>';
      break;
    }
    case 'dso': {
      sub = `${esc(Z.DSO_TYPES[e.type] || 'DEEP-SKY OBJECT').toUpperCase()} · MESSIER`;
      const rs = riseSetFor(e);
      body = skyRow + row('Catalogue', esc(`${e.short}${e.desig ? ' · ' + e.desig : ''}`)) + row('Magnitude', Number.isFinite(e.mag) ? `${e.mag}${e.mag > 6 ? ' (binoculars/telescope)' : ' (dark sky: naked eye)'}` : '') + row('Size', esc(e.dim ? e.dim + '′' : ''))
        + row('RA / Dec (of date)', `${(e.ra / 15).toFixed(3)} h / ${e.dec.toFixed(2)}°`) + row('Next rise', rs.rise ? tm(rs.rise) : '—') + row('Next set', rs.set ? tm(rs.set) : rs.rise ? '—' : 'never sets / never rises here');
      break;
    }
    case 'shower': {
      sub = `METEOR SHOWER · ${esc(e.code)} · IMO 2026`;
      body = skyRow + row('Rate now', e.el > 0 ? `~${e.hr.toFixed(1)} meteors/hour (lim. mag ${S.lm})` : 'radiant below horizon') + row('ZHR', e.zhr ? `${e.zhrNow.toFixed(1)} now · ${e.zhr} at peak` : 'variable')
        + row('Peak (2026)', `${esc(e.peak)} · λ☉ ${e.lmax}° · ${e.daysFromPeak < 0 ? Math.abs(e.daysFromPeak).toFixed(1) + ' d to go' : e.daysFromPeak.toFixed(1) + ' d after'}`) + row('Entry speed', `${e.v} km/s`) + row('Population index r', e.r)
        + row('Tip', 'Look 40–60° away from the radiant; meteors trace back to it.');
      break;
    }
    case 'drone': {
      sub = `DRONE · REMOTE ID (BLUETOOTH) · ${esc(e.addr)}`;
      const age = Date.now() - (e.posT || e.last), opD = Number.isFinite(e.opLat) && (e.opLat || e.opLon) ? haversineKm(S.observer.lat, S.observer.lon, e.opLat, e.opLon) : null;
      body = row('UAS ID', esc(e.uasId || '')) + row('ID type', esc(e.idType || '')) + row('UA type', esc(e.uaType || '')) + row('Status', e.status === 'Emergency' ? '<em class="warn">EMERGENCY</em>' : esc(e.status || ''))
        + row('Height', Number.isFinite(e.height) ? `${e.height.toFixed(1)} m ${e.heightType === 'AGL' ? 'above ground' : 'above take-off'}` : '') + row('Altitude (geodetic)', Number.isFinite(e.altGeo) ? `${e.altGeo.toFixed(1)} m` : '') + row('Altitude (pressure)', Number.isFinite(e.altPressure) ? `${e.altPressure.toFixed(1)} m` : '')
        + row('Speed', Number.isFinite(e.speed) ? `${e.speed.toFixed(1)} m/s (${(e.speed * 3.6).toFixed(0)} km/h)` : '') + row('Heading', Number.isFinite(e.direction) ? `${Math.round(e.direction)}° ${compass(e.direction)}` : '') + row('Climb', Number.isFinite(e.vspeed) ? `${e.vspeed > 0 ? '+' : ''}${e.vspeed.toFixed(1)} m/s` : '')
        + row('From you', `${(haversineKm(S.observer.lat, S.observer.lon, e.lat, e.lon) * 1000).toFixed(0)} m ${compass(bearingDeg(S.observer.lat, S.observer.lon, e.lat, e.lon))}`) + skyRow
        + row('Operator', opD !== null ? `${fmtLatLon(e.opLat, e.opLon)} · ${(opD * 1000).toFixed(0)} m from you${e.opLocType ? ' · ' + esc(e.opLocType) : ''}` : '') + row('Operator ID', esc(e.operatorId || '')) + row('Self-ID', esc(e.description || ''))
        + row('Signal', `${e.rssi} dBm · ${e.msgs} messages · position ${fmtAge(age)} old`) + row('Position', fmtLatLon(e.lat, e.lon))
        + row('Note', '<em>Broadcast data as sent by the drone (ASTM F3411 / ASD-STAN). Not verified by Zenith Ops.</em>');
      break;
    }
    case 'jmoon': {
      sub = 'MOON OF JUPITER · GALILEAN';
      body = skyRow + row('Offset from Jupiter', `${Math.round(e.sepArcsec)}″ ${e.X >= 0 ? 'west' : 'east'} · X ${e.X.toFixed(2)} Y ${e.Y.toFixed(2)} Jupiter radii`)
        + row('Now', e.hidden ? 'hidden behind Jupiter' : e.transit ? 'crossing in front of Jupiter' : e.behind ? 'far side of its orbit' : 'near side of its orbit')
        + row('Accuracy', '<em>Meeus low-accuracy method (fraction of a Jupiter radius); AR offset rotation approximated by the ecliptic (~2°)</em>');
      asyncExtra(key, 'wiki', async () => { const w = await Z.wiki(e.name + ' (moon)'); return w.error ? '' : `<div class="extra wiki">${w.thumb ? `<img src="${esc(w.thumb)}" alt="">` : ''}${esc(w.extract).slice(0, 500)} <a target="_blank" rel="noopener" href="${esc(w.url)}">Wikipedia ↗</a></div>`; });
      break;
    }
    case 'event': {
      title = esc(e.title);
      sub = `<i class="sevdot s${e.sev}"></i>EVENT · ${esc(e.cat).toUpperCase()} · SEVERITY ${e.sev} ${esc(SEV_NAME[e.sev] || '').toUpperCase()}`;
      body = row('When', e.t ? `${tm(new Date(e.t))} (${fmtAge(Date.now() - e.t)} ago)` : 'ongoing') + row('Source', esc(e.src || ''))
        + row('Place', e.place ? `${esc(e.place)}${e.approx ? ' <em>(guessed from the headline — not a precise location)</em>' : ''}` : Number.isFinite(e.lat) ? '' : '<em>no place found in the headline</em>')
        + (Number.isFinite(e.lat) ? row('Position', fmtLatLon(e.lat, e.lon) + (e.approx ? ' <em>(city / country centre)</em>' : '')) + row('From you', fromYou(e)) : '')
        + row('Severity basis', e.news ? '<em>keywords in the headline (rough guide)</em>' : e.cat === 'Quake' ? 'magnitude' : e.cat === 'Cyclone' ? 'GDACS alert / wind' : e.cat === 'Weather' ? 'NWS severity' : 'source alert level');
      if (e.url) body += `<div class="links"><a target="_blank" rel="noopener" href="${esc(e.url)}">Read the report ↗</a></div>`;
      if (e.ref) body += `<div class="btns"><button data-act="evref">Open ${esc(e.ref[0] === 'ge' ? 'layer item' : e.ref[0])}</button></div>`;
      break;
    }
    case 'transient': {
      title = esc(e.title);
      sub = `${esc(e.type).toUpperCase()} · IAU CENTRAL BUREAU (CBAT)`;
      body = row('Reported', e.t ? `${tm(new Date(e.t))} (${fmtAge(Date.now() - e.t)} ago)` : '') + (e.hasPos ? row('RA / Dec (J2000)', `${(e.ra / 15).toFixed(4)} h / ${e.dec >= 0 ? '+' : ''}${e.dec.toFixed(4)}° <em>(from the designation)</em>`) + skyRow : row('Position', '<em>not in the title — see the report</em>'))
        + (e.desc ? `<div class="extra">${esc(e.desc)}</div>` : '') + row('Seeing it', '<em>check the brightness in the report; supernovae in other galaxies are usually telescope targets</em>')
        + (e.link ? `<div class="links"><a target="_blank" rel="noopener" href="${esc(e.link)}">CBAT report ↗</a></div>` : '');
      break;
    }
    case 'mycam': {
      sub = 'YOUR CAMERA · LINK SAVED ON THIS DEVICE';
      body = row('Link', `<a target="_blank" rel="noopener" href="${esc(e.url)}">${esc(e.url.slice(0, 60))}</a>`) + row('Position', fmtLatLon(e.lat, e.lon)) + row('From you', fromYou(e));
      break;
    }
    case 'place': {
      title = esc(e.name || (e.pending ? 'Point on the map' : String(e.addr || 'Point on the map').split(',').slice(0, 2).join(',')));
      sub = `PLACE${e.type ? ' · ' + esc(e.type).toUpperCase() : ''} · OPENSTREETMAP`;
      body = PL.placeCardHtml(e, row);
      break;
    }
    case 'star': {
      sub = `STAR${e.con ? ' · ' + esc(e.con) : ''} · HIP ${esc(e.hip)}`;
      const rs = riseSetFor(e);
      body = skyRow + row('Magnitude', e.mag.toFixed(2)) + row('Colour (B−V)', Number.isFinite(e.bv) ? e.bv.toFixed(2) : '') + row('RA / Dec (of date)', `${(e.ra / 15).toFixed(3)} h / ${e.dec.toFixed(2)}°`)
        + row('Next rise', rs.rise ? tm(rs.rise) : '—') + row('Next set', rs.set ? tm(rs.set) : rs.rise ? '—' : 'never sets / never rises here');
      break;
    }
  }
  if (e.kind === 'body' && e.id === 'jupiter') body += `<div class="extra jupc"><b>GALILEAN MOONS</b> <small>(full table: ✦ Sky)</small>${PN.jupiterHtml(true)}</div>`;
  if (['sat', 'aircraft', 'drone', 'storm', 'quake', 'ge', 'launch', 'fireball', 'event'].includes(e.kind) && Number.isFinite(e.lat) && Number.isFinite(e.lon)) body += row('Country below', countryBelow(e.lat, e.lon));
  if (['body', 'star', 'dso'].includes(e.kind) || (e.kind === 'sat' && /\b(ISS|HST|TIANHE)\b/.test(e.name))) {
    const title = e.kind === 'body' ? (['mercury', 'venus', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune'].includes(e.id) ? e.name + ' (planet)' : e.name) : e.kind === 'dso' ? 'Messier ' + e.short.replace(/^M/, '') : e.kind === 'sat' ? (/ISS/.test(e.name) ? 'International Space Station' : /HST/.test(e.name) ? 'Hubble Space Telescope' : e.name) : e.proper ? e.name + ' (star)' : '';
    if (title) asyncExtra(key, 'wiki', async () => { let w = await Z.wiki(title); if (w.error && / \(.*\)$/.test(title)) w = await Z.wiki(title.replace(/ \(.*\)$/, '')); return w.error ? '' : `<div class="extra wiki">${w.thumb ? `<img src="${esc(w.thumb)}" alt="">` : ''}${esc(w.extract).slice(0, 600)} <a target="_blank" rel="noopener" href="${esc(w.url)}">Wikipedia ↗</a></div>`; });
  }
  body += Object.values(asyncCache[key] || {}).join('');
  const ar = arView();
  const views = `<div class="btns">
    <button data-act="globe">Globe</button><button data-act="flat">Flat map</button><button data-act="ar">Find in sky</button>${Number.isFinite(e.lat) && ['aircraft', 'drone', 'ge', 'quake', 'storm', 'launch', 'event', 'area', 'fireball', 'place', 'mycam'].includes(e.kind) ? '<button data-act="city">City 3D</button>' : ''}
    ${ar && (e.kind === 'body' || e.kind === 'star') ? '<button data-act="align" title="Centre this object in the circle, then tap">Align compass</button>' : ''}
    </div>`;
  const live = ['sat', 'aircraft', 'drone', 'storm', 'quake', 'ge', 'jmoon', 'body', 'launch'].includes(e.kind);
  // the card text is rebuilt every second; the camera player sits in its own box and is only rebuilt when the selection
  // changes (5.2 rebuilt it every second, so no stream could ever start)
  if (!card.querySelector(':scope > .card-main')) card.innerHTML = '<div class="card-main"></div><div class="card-media"></div><div class="card-foot"></div>';
  card.querySelector(':scope > .card-main').innerHTML = `<div class="card-head"><div><div class="cs">${sub}</div><div class="ct">${title}</div></div>${live ? '<span class="live" title="Updates every second">Live</span>' : ''}<button class="x" data-act="close" title="Close (Esc)">✕</button></div>${body}`;
  card.querySelector(':scope > .card-foot').innerHTML = `${cardExtra.html}${views}`;
  const mk = e.cam && e.raw ? key : null;
  if (mk !== cardMediaKey) {
    cardMediaCtl?.destroy(); cardMediaCtl = null; cardMediaKey = mk;
    const m = card.querySelector(':scope > .card-media'); m.innerHTML = '';
    if (mk) cardMediaCtl = LIVE.mountPlayer(m, LIVE.feedSource(e.raw), { name: e.name, page: e.raw.detailsUrl || e.raw.reference, source: e.raw.source || e.raw.provider || '' });
  }
}
let cardMediaKey = null, cardMediaCtl = null;
function setObserverAt(lat, lon) { S.manualLocation = { lat, lon }; saveSettings(); applyLocation({ lat, lon, alt: 0, src: 'manual' }); toast(`Your location set to ${fmtLatLon(lat, lon)} (GPS off; Setup → Location → GPS to go back)`); }

document.addEventListener('click', async (ev) => {
  const act = ev.target?.dataset?.act; if (!act || !ev.target.closest('#card, #drawer-storms')) return;
  const e = selected();
  if (act === 'close') select(null);
  else if (act === 'globe' || act === 'flat' || act === 'ar' || act === 'city') showIn(act);
  else if (act === 'near' && e) { ev.preventDefault(); await PL.loadNearby(ev.target.dataset.cat, e.lat, e.lon); renderCard(); }
  else if (act === 'nearsel') { ev.preventDefault(); const id = ev.target.dataset.id; select('place', id); focusOn('place', id); PL.placeSelected(selected()); }
  else if (act === 'nearclear') { ev.preventDefault(); PL.clearNearby(); renderCard(); }
  else if (act === 'sethere' && e) setObserverAt(e.lat, e.lon);
  else if (act === 'stormops') toggleDrawer('storms');
  else if (act === 'goref' && e?.ref) { select(e.ref.kind, e.ref.id); }
  else if (act === 'evref' && e?.ref) { select(e.ref[0], e.ref[1]); focusOn(e.ref[0], e.ref[1]); }
  else if (act === 'recon' && e) {
    cardExtra.html = '<div class="extra">SCANNING REFERENCE IMAGERY…</div>'; renderCard();
    try {
      const v = await discoverEntityVisuals({ ...(e.raw || {}), name: e.name });
      cardExtra.html = v.length ? `<div class="extra recon">${v.map((x) => `<a target="_blank" rel="noopener" href="${esc(x.sourceUrl || x.url)}"><img src="${esc(x.url)}" alt="${esc(x.title)}"><small>${esc(x.sourceLabel)}: ${esc(x.title)}</small></a>`).join('')}</div>` : '<div class="extra">NO REFERENCE IMAGERY FOUND</div>';
    } catch (err) { cardExtra.html = `<div class="extra warn">${esc(err.message)}</div>`; }
    renderCard();
  }
  else if (act === 'align') { const ok = arView()?.alignToSelected(); toast(ok ? `Compass aligned (${S.headingOffset.toFixed(1)}°)` : 'Align needs the phone sensors'); }
  else if (act === 'pass' && e) {
    cardExtra.html = '<div class="extra">Computing…</div>'; renderCard();
    setTimeout(() => {
      const p = nextPass(e, new Date(), 10);
      cardExtra.html = `<div class="extra">${p ? `Next pass above 10°: <b>${tm(p.rise)}</b> → max ${p.maxEl.toFixed(0)}° at ${tm(p.maxT)} → ${p.set ? tm(p.set) : '…'}` : 'No pass above 10° in the next 24 h.'}</div>`;
      renderCard();
    }, 20);
  } else if (act === 'news' && e) {
    const q = e.name.replace(/^(Tropical Cyclone|Tropical Storm|Typhoon|Hurricane|Super Typhoon|Cyclone)\s+/i, '').trim();
    cardExtra.html = '<div class="extra">Loading news…</div>'; renderCard();
    try {
      const items = await loadNews(`"${q}" (cyclone OR storm OR typhoon OR hurricane)`);
      cardExtra.html = `<div class="extra news">${items.length ? items.slice(0, 12).map((n) => `<a target="_blank" rel="noopener" href="${esc(n.url)}">${esc(n.title)}<small>${esc(n.domain)}${n.t ? ' · ' + fmtAge(Date.now() - n.t) + ' ago' : ''}</small></a>`).join('') : 'No articles in the last 3 days (GDELT).'}</div>`;
    } catch (err) { cardExtra.html = `<div class="extra warn">News unavailable: ${esc(err.message)}</div>`; }
    renderCard();
  } else if (act === 'stormsel') { const id = ev.target.dataset.id; select('storm', id); focusOn('storm', id); }
});

// ── Storm list (Akvan tracker, generalised to every active storm) ───────
function renderStorms() {
  const list = S.data.storms.filter((s) => !s.past).map((s) => ({ s, d: haversineKm(S.observer.lat, S.observer.lon, s.lat, s.lon) })).sort((a, b) => a.d - b.d);
  const recent = S.data.storms.filter((s) => s.past).sort((a, b) => b.ended - a.ended);
  const st = S.status.storms;
  $('#stormList').innerHTML = (list.length ? list.map(({ s, d }) => `<button class="storm" data-act="stormsel" data-id="${esc(s.id)}">
      <i style="background:${stormColor(s.windKts)}"></i><b data-act="stormsel" data-id="${esc(s.id)}">${esc(s.name)}</b>
      <small data-act="stormsel" data-id="${esc(s.id)}">${s.windKts ? s.windKts + ' kt · ' : ''}${s.alert ? 'GDACS ' + esc(s.alert) + ' · ' : ''}${Math.round(d).toLocaleString()} km ${compass(bearingDeg(S.observer.lat, S.observer.lon, s.lat, s.lon))} · fix ${fmtAge(Date.now() - s.updated)} ago</small></button>`).join('')
    : `<div class="dim">${st?.state === 'loading' ? 'Loading…' : st?.state === 'error' ? 'Feeds unreachable: ' + esc(st.msg) : 'No active tropical cyclones anywhere right now (GDACS + NASA EONET).'}</div>`)
    + (recent.length ? `<div class="dh sm">Ended in the last 30 days</div>` + recent.map((s) => `<button class="storm past" data-act="stormsel" data-id="${esc(s.id)}"><i></i><b data-act="stormsel" data-id="${esc(s.id)}">${esc(s.name)}</b><small data-act="stormsel" data-id="${esc(s.id)}">ended ${fmtAge(Date.now() - s.ended)} ago${s.alert ? ' · GDACS ' + esc(s.alert) : ''}</small></button>`).join('') : '');
}

// ── Search ───────────────────────────────────────────────────────────────
function renderFind() {
  const q = $('#findInput').value.trim().toLowerCase();
  const res = [];
  if (q.length >= 2) {
    const add = (kind, arr, label) => { for (const x of arr) { if (res.length > 60) break; if (String(x.name || x.title).toLowerCase().includes(q) || String(x.id).toLowerCase() === q) res.push({ kind, x, label }); } };
    add('body', S.data.bodies, 'planet');
    add('storm', S.data.storms.filter((x) => !x.past), 'storm');
    add('storm', S.data.storms.filter((x) => x.past), 'storm (ended)');
    add('sat', S.data.sats, 'satellite');
    add('aircraft', S.data.aircraft, 'aircraft');
    if (S.data.stars) add('star', S.data.stars.list.filter((s) => s.proper), 'star');
    add('quake', S.data.quakes, 'quake');
    add('drone', S.data.drones || [], 'drone (Remote ID)');
    add('jmoon', S.data.jmoons || [], 'moon of Jupiter');
    add('event', S.data.events || [], 'live event');
    add('transient', S.stellar?.transients || [], 'nova / supernova report');
  }
  $('#findList').innerHTML = res.map((r) => `<button data-k="${r.kind}" data-id="${esc(r.x.id)}"><b>${esc(r.x.name || r.x.title)}</b><small>${r.label}</small></button>`).join('') || `<div class="dim">${q.length < 2 ? 'Type 2+ letters: ISS, Moon, Mars, Sirius, a callsign, a storm…' : 'Nothing found in the loaded data.'}</div>`;
}
document.addEventListener('click', (ev) => {
  const b = ev.target.closest('#findList button'); if (!b) return;
  select(b.dataset.k, b.dataset.id); focusOn(b.dataset.k, b.dataset.id); toggleDrawer(null);
});

// ── Status bar ───────────────────────────────────────────────────────────
const FEEDS = [['sats', 'SAT'], ['aircraft', 'ADS-B'], ['storms', 'STORMS'], ['quakes', 'QUAKES'], ['events', 'EVENTS'], ['stars', 'STARS'], ['world', 'MAP'], ['drones', 'DRONES']];
function renderStatus() {
  $('#status').innerHTML = FEEDS.filter(([k]) => k !== 'drones' || S.layers.drones).map(([k, t]) => {
    const s = S.status[k]; const st = s?.state || 'idle';
    return `<span class="chip ${st}" title="${esc((s?.msg || '') + (s?.src ? ' · ' + s.src : ''))}">${t}${s?.n !== undefined ? ' ' + s.n.toLocaleString() : ''}${s?.t ? ' · ' + fmtAge(Date.now() - s.t) : ''}</span>`;
  }).join('') + `<span class="chip net">${hasNative() ? 'ANDROID' : hasProxy() ? 'PC' : 'WEB'}</span>`;
}
document.addEventListener('click', (ev) => { const c = ev.target.closest('#status .chip'); if (c && c.title) toast(c.title); });

// MissionHud-style overlay: clock, mode, location, live counts
function renderHud() {
  const counts = [['satellites', S.data.sats.length], ['aircraft', S.data.aircraft.length], ['storms', S.data.storms.filter((x) => !x.past).length]]; // per-layer counts live on the left rail
  if (S.layers.drones) counts.push(['drones', (S.data.drones || []).length]);
  const h = `<b>${fmtLatLon(S.observer.lat, S.observer.lon)}</b><span>${counts.map(([k, v]) => `${v.toLocaleString()} ${k}`).join('  ')}</span>`;
  document.querySelectorAll('.hud').forEach((el) => { el.innerHTML = h; });
}

let toastT = null;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3500); }

// ── AR tools ─────────────────────────────────────────────────────────────
function bindArTools() {
  $('#arModes').addEventListener('click', (ev) => { const b = ev.target.closest('button[data-arm]'); if (b) setArMode(b.dataset.arm); });
  document.querySelectorAll('#arModes button').forEach((b) => b.classList.toggle('on', b.dataset.arm === (S.arMode || 'camera')));
  $('#btnCam').addEventListener('click', async () => {
    const ar = arView(); if (!ar) return;
    try {
      if (ar.cameraOn) { ar.stopCamera(); $('#btnCam').classList.remove('on'); return; }
      if ((S.arMode || 'camera') !== 'camera') setArMode('camera');
      if (window.DeviceOrientationEvent && typeof DeviceOrientationEvent.requestPermission === 'function') { try { await DeviceOrientationEvent.requestPermission(); } catch (_) { /* iOS only */ } }
      await ar.startCamera(); $('#btnCam').classList.add('on');
    } catch (e) { toast('Camera: ' + e.message); }
  });
  $('#btnMeteor').addEventListener('click', async () => {
    const ar = arView(); if (!ar) return;
    ar.meteor = ar.meteor || new MeteorWatch(ar);
    if (ar.meteor.on) { ar.meteor.stop(); $('#btnMeteor').classList.remove('on'); toast('Meteor Watch off'); return; }
    if ((S.arMode || 'camera') !== 'camera') setArMode('camera');
    try { if (!ar.cameraOn) { await ar.startCamera(); $('#btnCam').classList.add('on'); } } catch (e) { toast('Meteor Watch needs the camera: ' + e.message); return; }
    ar.meteor.start(); $('#btnMeteor').classList.add('on');
    toast('Meteor Watch (experimental): keep the phone still, facing a dark sky');
  });
  $('#btnTouch').addEventListener('click', () => { S.ar.touchOnly = !S.ar.touchOnly; $('#btnTouch').classList.toggle('on', !!S.ar.touchOnly); toast(S.ar.touchOnly ? 'Touch mode: drag to look around' : 'Sensor mode: point your phone'); });
}

// ── Scheduling ───────────────────────────────────────────────────────────
let acTimer = null;
function scheduleAircraft(now) {
  clearTimeout(acTimer);
  if (!S.layers.aircraft) return;
  const mapShown = visibleSlots().some((s) => ['flat', 'globe'].includes(S[slotKey(s)]));
  const run = () => { loadAircraft(mapShown).finally(() => { acTimer = setTimeout(run, (mapShown ? 20000 : 10000) * (S.lowPower ? 2 : 1)); }); };
  if (now) run(); else acTimer = setTimeout(run, 10000);
}

let lastTick = 0;
function loop(now) {
  if (now - lastTick > 1000) {
    lastTick = now;
    const d = new Date();
    updateBodies(d); updateJupiterMoons(d); updateSats(d); updateAircraft(d); updateSelectedStar();
    $('#clock').textContent = S.utc ? d.toISOString().slice(11, 19) + ' UTC' : d.toLocaleTimeString();
    if (!$('#card').hidden) renderCard();
    if (openDrawer === 'storms' && (now - (S._stormR || 0) > 5000)) { S._stormR = now; PN.renderStormOps(); }
    if (openDrawer === 'sky' && now - (S._skyR || 0) > 5000) { S._skyR = now; PN.renderSky(); } else if (now - (S._metR || 0) > 30000) { S._metR = now; S.meteors = Z.meteorStatus(d, S.lm); }
    if (openDrawer === 'log') PN.renderLog();
    if (openDrawer?.startsWith('cat:') && now - (S._catR || 0) > 2000) { S._catR = now; PN.renderCategory(); }
    if (openDrawer === 'sky' && now - (S._skyL || 0) > 2000) { S._skyL = now; PN.renderSkyLayers(); }
    $('#utc').textContent = d.toISOString().slice(11, 19) + ' UTC';
    renderRail(); updateMapFocus(now);
    if (openDrawer === 'layers' && now - (S._diagR || 0) > 2000) { S._diagR = now; renderDiag(); }
    renderStatus();
    renderHud();
  }
  if (S.overlays.radar && S.storm.radar?.frames?.length && now - (S._radT || 0) > 700) { S._radT = now; S.storm.radarIdx = (S.storm.radarIdx + 1) % S.storm.radar.frames.length; Object.values(panes).forEach((p) => p && (p.view.dirty = true)); }
  panes.A?.view.frame(now); panes.B?.view.frame(now); panes.C?.view.frame(now);
  requestAnimationFrame(loop);
}

async function boot() {
  // capture errors so they show in Log and Setup → Diagnostics
  window.addEventListener('error', (ev) => { const m = `${ev.message || 'error'} @ ${(ev.filename || '').split('/').pop()}:${ev.lineno || ''}`; S.errors.push(new Date().toISOString().slice(11, 19) + ' ' + m); GE.log('Error: ' + m, 'err'); });
  window.addEventListener('unhandledrejection', (ev) => { const m = String(ev.reason?.message || ev.reason || 'rejected promise'); S.errors.push(new Date().toISOString().slice(11, 19) + ' ' + m); GE.log('Error: ' + m, 'err'); });
  applyKeys(); RID.installBridge();
  VO.bind({ toast, setViews });
  buildChrome(); bindArTools();
  on('sel', () => { updateSelectedStar(); cardExtra = { key: null, html: '' }; renderCard(); });
  on('sel', () => { if (openDrawer === 'storms' && S.sel?.kind === 'storm') PN.renderStormOps(); }); // picking a storm in Storm Ops updates its card at once
  on('status', renderStatus);
  startGps(false);
  if (!S.manualLocation) applyLocation(S.observer);
  updateBodies(new Date());
  layout();
  requestAnimationFrame(loop);
  loadWorld(); loadStars();
  loadSatellites(S.satGroup);
  loadStorms(); loadQuakes();
  PN.bindStormOps(showIn); PN.bindSky(); PN.bindIntel(); PN.bindLive(); PN.applyShader();
  bindWx(); bindEvents();
  window.addEventListener('zops:cams-on', () => { PN.setItem('ge:cctv', true); saveSettings(); emit('settings'); toast('Loading public camera networks…'); });
  setTimeout(() => { loadEvents(); setInterval(loadEvents, 10 * 60e3); }, 5000);           // GDELT news + alert feeds, every 10 min
  setTimeout(() => { updateSkyEvents(); loadTransients(); }, 2500);                        // moon phases / conjunctions + CBAT reports
  setInterval(() => { updateSkyEvents(); loadTransients(); }, 6 * 3600e3);
  if (S.wx.mode) setTimeout(() => !S.wx.grid && loadWxGrid(wxBox()), 3500);
  on('data', (k) => { if (k === 'aircraft') { S.data.aircraft.forEach(classifyAircraft); refreshDerived(); } if (k === 'ge:cctv' && S.geLayers.traffic) refreshDerived(); });
  on('log', () => { if (openDrawer === 'log') PN.renderLog(); });
  if (S.layers.drones) RID.setScanning(true);
  on('meteor', (m) => toast(`☄ Meteor logged: ${m.shower} · ${m.lenDeg.toFixed(1)}°`));
  syncSharedCache().finally(() => { startEnabled(); if (S.aisKey) startAis(S.aisKey); });
  Z.loadLaunches(); Z.loadNeo(); Z.loadFireballs(); Z.loadSpaceWeather(); Z.loadMessier(); Z.loadLocalWeather();
  setInterval(Z.loadLaunches, 30 * 60e3); setInterval(Z.loadNeo, 6 * 3600e3); setInterval(Z.loadFireballs, 6 * 3600e3); setInterval(Z.loadSpaceWeather, 10 * 60e3); setInterval(Z.loadLocalWeather, 15 * 60e3);
  loadRadar(); loadGdacsMap(); setInterval(loadRadar, 10 * 60e3); setInterval(loadGdacsMap, 15 * 60e3);
  window.addEventListener('zops:goto', (ev) => { const { lat, lon } = ev.detail; for (const p of Object.values(panes)) if (p && p.kind !== 'ar') p.view.centerOn(lat, lon, p.kind === 'globe' ? 3 : 8); });
  log('Zenith Ops started: Zenith AR + Akvan Storm Ops + GodsEye layers');
  setInterval(loadStorms, 10 * 60e3); setInterval(loadQuakes, 5 * 60e3); setInterval(() => loadSatellites(S.satGroup), 6 * 3600e3);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleAircraft(true); else clearTimeout(acTimer); });
  // open a view at a place (Location map → City 3D / Globe), make a point your location, read the Location map centre
  const openAt = (kind, lat, lon) => {
    if (!visibleSlots().some((x) => S[slotKey(x)] === kind)) setView('A', kind);
    for (const p of Object.values(panes)) if (p && p.kind === kind) p.view.centerOn(lat, lon, kind === 'globe' ? 3 : 8);
  };
  const setObserver = setObserverAt;
  const locCenter = () => { const b = viewBox(); return b ? { lat: (b.s + b.n) / 2, lon: norm180((b.w + b.e) / 2) } : null; };
  window.ZOPS = { S, select, selected, focusOn, setView, toast, loadLayer: GE.loadLayer, RID, arView, panes, setArMode, setWxMode, loadEvents, loadWxGrid, navAsk, NAVIGATOR, toggleNav, setViews, setGod, view: VO, nav: { extend: navExtend }, openAt, setObserver, locCenter, emit }; // also used by the views and tests
  window.addEventListener('zops:mycams', () => { if (S.geLayers.cctv) GE.loadLayer('cctv'); });
  window.dispatchEvent(new Event('zops:ready'));
  UPD.start({ toast, openSetup: () => $('#btnLayers').click() });
  PL.bindMapPanel($('#mapPanel'), () => { for (const p of Object.values(panes)) if (p) p.view.dirty = true; });
}
boot();
