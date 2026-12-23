// Setup → View: how the app looks. Every option here changes the screen at once and is remembered on this device.
import { S, saveSettings, emit } from './store.js';

const $ = (s) => document.querySelector(s);
export const ACCENTS = { blue: ['Arc blue', '86 190 255'], ice: ['Ice', '214 228 240'], red: ['Red', '255 92 92'], amber: ['Amber', '245 176 65'], green: ['Green', '96 214 150'] };
const num = (k, label, list) => ({ k, label, type: 'seg', list });
export const ROWS = [
  { k: 'views', label: 'Views on screen', type: 'views' },
  { k: 'orient', label: 'Screen rotation', type: 'seg', list: [['auto', 'Auto'], ['portrait', 'Portrait'], ['landscape', 'Landscape']] },
  { k: 'accent', label: 'Accent colour', type: 'seg', list: Object.entries(ACCENTS).map(([k, v]) => [k, v[0]]) },
  { k: 'bright', label: 'Map brightness', type: 'range', min: 0.3, max: 1, step: 0.05, fmt: (v) => Math.round(v * 100) + '%' },
  num('labels', 'Label size', [[0.85, 'Small'], [1, 'Normal'], [1.3, 'Large']]),
  num('marks', 'Marker size', [[0.75, 'Small'], [1, 'Normal'], [1.4, 'Large']]),
  num('panel', 'Panel text size', [[0.9, 'Small'], [1, 'Normal'], [1.15, 'Large'], [1.3, 'Larger']]),
  { k: 'fill', label: 'Flat map fills the screen', type: 'sw', hint: 'Off shows the whole world, with empty bands on a tall screen' },
  { k: 'grid', label: 'Latitude and longitude grid', type: 'sw' },
  { k: 'glow', label: 'Atmosphere around the globe', type: 'sw' },
  { k: 'spin', label: 'Globe turns by itself', type: 'sw', hint: 'Starts after 4 seconds without touching it' },
  { k: 'hud', label: 'Position and count readout', type: 'sw' },
  { k: 'bar', label: 'Feed status bar', type: 'sw', hint: 'Not shown on phones: open Log instead' },
  { k: 'railText', label: 'Names under the icons', type: 'sw' },
];
let ui = {};
export function applyView() {
  const V = S.view, r = document.documentElement, b = document.body;
  r.style.setProperty('--ac', (ACCENTS[V.accent] || ACCENTS.blue)[1]);
  r.style.setProperty('--zoom', String(V.panel));
  b.classList.toggle('no-hud', !V.hud); b.classList.toggle('no-bar', !V.bar); b.classList.toggle('no-railtext', !V.railText);
}
// ── screen rotation: Android app → system rotation; browsers → fullscreen + orientation lock where supported
export const canRotate = () => !!window.ZNative?.orient || (window.matchMedia?.('(pointer: coarse)').matches && typeof screen.orientation?.lock === 'function');
export async function setOrient(o, quiet) {
  if (!['auto', 'portrait', 'landscape'].includes(o)) return false;
  try {
    if (window.ZNative?.orient) window.ZNative.orient(o);
    else if (o === 'auto') { screen.orientation?.unlock?.(); if (document.fullscreenElement) await document.exitFullscreen(); }
    else if (canRotate()) { if (!document.fullscreenElement) await document.documentElement.requestFullscreen(); await screen.orientation.lock(o); }
    else throw new Error('no rotation control here');
    S.view.orient = o; saveSettings(); render(); return true;
  } catch (e) { if (!quiet) ui.toast?.(window.ZNative ? 'This installed version cannot rotate by itself yet: install the newest APK' : 'This screen cannot be turned by the app. Turn the device, or resize the window.'); render(); return false; }
}
export const toggleRotate = () => setOrient(S.view.orient !== 'auto' ? 'auto' : window.innerWidth > window.innerHeight ? 'portrait' : 'landscape');

export function render() {
  const el = $('#viewOpts'); if (!el) return;
  const seg = (r, cur) => `<div class="seg" role="group" aria-label="${r.label}">${r.list.map(([v, l]) => `<button data-vk="${r.k}" data-vv="${v}" class="${String(cur) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  el.innerHTML = ROWS.map((r) => {
    const V = S.view[r.k], hint = r.hint ? `<small>${r.hint}</small>` : '';
    if (r.type === 'views') return `<div class="vrow" data-find="${r.label} split one two three god"><span>${r.label}</span>${seg({ ...r, list: [[1, '1'], [2, '2'], [3, '3']] }, S.views)}</div>`;
    if (r.type === 'seg') return `<div class="vrow" data-find="${r.label} ${r.list.map((x) => x[1]).join(' ')}"><span>${r.label}</span>${seg(r, V)}</div>`;
    if (r.type === 'range') return `<div class="vrow" data-find="${r.label}"><span>${r.label}</span><div class="rng"><input type="range" data-vk="${r.k}" min="${r.min}" max="${r.max}" step="${r.step}" value="${V}" aria-label="${r.label}"><output>${r.fmt(V)}</output></div></div>`;
    return `<label class="vrow" data-find="${r.label}"><span>${r.label}${hint}</span><span class="sw"><input type="checkbox" data-vk="${r.k}" ${V ? 'checked' : ''}><i></i></span></label>`;
  }).join('') + '<div class="seg"><button data-vreset="1">Reset view settings</button></div>';
  filterSetup();
}
function set(k, v) {
  if (k === 'views') { ui.setViews(Number(v)); render(); return; }
  if (k === 'orient') { setOrient(v); return; }
  const r = ROWS.find((x) => x.k === k); if (!r) return;
  S.view[k] = r.type === 'sw' ? !!v : k === 'accent' ? v : Number(v);
  applyView(); saveSettings(); emit('settings');
}
// ── Setup filter: section chips + search over every setting
let sec = 'all';
export function filterSetup() {
  const q = ($('#setFilter')?.value || '').trim().toLowerCase(), secs = [...document.querySelectorAll('#drawer-layers section[data-set]')];
  document.querySelectorAll('#setTabs button').forEach((b) => b.classList.toggle('on', !q && b.dataset.sec === sec));
  let any = false;
  for (const s of secs) {
    const title = s.dataset.set.toLowerCase(), rows = [...s.querySelectorAll('.vrow, .field, .tg, .seg, .lyr, .hint, .loc')].filter((r) => !r.parentElement.closest('.vrow, .field, .lyr'));
    if (!q) { s.hidden = sec !== 'all' && s.dataset.sec !== sec; rows.forEach((r) => r.classList.remove('nomatch')); any = true; continue; }
    const whole = title.includes(q); let hit = whole;
    for (const r of rows) { const ok = whole || ((r.dataset.find || '') + ' ' + r.textContent + ' ' + (r.querySelector('input')?.placeholder || '')).toLowerCase().includes(q); r.classList.toggle('nomatch', !ok); if (ok) hit = true; }
    s.hidden = !hit; any = any || hit;
  }
  const no = $('#setNone'); if (no) no.hidden = any;
}
export function bind(o) {
  ui = o; const el = $('#viewOpts');
  el.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-vreset]')) { const keep = S.view.orient; Object.assign(S.view, { fill: true, bright: 0.8, labels: 1, marks: 1, grid: false, glow: true, spin: false, hud: true, bar: true, railText: true, panel: 1, accent: 'blue', orient: keep }); applyView(); saveSettings(); emit('settings'); render(); return; }
    const b = ev.target.closest('button[data-vk]'); if (b) { set(b.dataset.vk, b.dataset.vv); render(); }
  });
  el.addEventListener('input', (ev) => { const t = ev.target; if (t.type !== 'range') return; set(t.dataset.vk, t.value); t.nextElementSibling.textContent = ROWS.find((r) => r.k === t.dataset.vk).fmt(Number(t.value)); });
  el.addEventListener('change', (ev) => { const t = ev.target; if (t.type === 'checkbox') set(t.dataset.vk, t.checked); });
  $('#setFilter').addEventListener('input', filterSetup);
  $('#setTabs').addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (!b) return; sec = b.dataset.sec; $('#setFilter').value = ''; filterSetup(); $('#drawer-layers').scrollTop = 0; });
  applyView(); render();
  if (window.ZNative?.orient && S.view.orient !== 'auto') setOrient(S.view.orient, true);
}
