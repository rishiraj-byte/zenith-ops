// Online updates: looks for a newer signed version on GitHub, downloads only the files that changed, and starts it at the
// next launch (or at once with "Restart now"). www/boot.js verifies and starts it, and goes back if it does not start.
import { esc } from './util.js';
import { log } from './gelayers.js';

const $ = (s) => document.querySelector(s);

const RAW = 'https://raw.githubusercontent.com/rishiraj-byte/zenith-ops/';
export const FEED = RAW + 'main/update/latest.json';
const EVERY = 6 * 3600e3;
const B = () => window.ZOPS_BOOT;
let ui = {}, busy = false, last = 0;
export const U = { state: 'idle', msg: '', next: null };   // idle · checking · downloading · ready · current · installer · error

export const versionText = () => (B() ? `${B().version} (build ${B().code}, ${B().source === 'online' ? 'online update' : 'installed'})` : 'dev');
const auto = () => B().read().auto !== false;
const mb = (n) => (n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');

async function get(url, ms) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { const r = await fetch(url, { cache: 'no-store', signal: c.signal }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.arrayBuffer(); } finally { clearTimeout(t); }
}

export async function check() {
  if (busy || !B()) return U.state;
  busy = true; last = Date.now(); set('checking', 'Checking…');
  try {
    const m = JSON.parse(new TextDecoder().decode(await get(FEED, 20000))), p = await B().verify(m), st = B().read();
    const have = Math.max(B().code, st.active?.code || 0);
    if (p.code <= have) {
      if (st.active && st.active.code > B().code) { U.next = st.active; return set('ready', `Version ${st.active.version} is downloaded`); }
      return set('current', 'You have the newest version');
    }
    if ((st.bad || []).includes(p.code)) return set('current', `Version ${p.version} did not start on this device, so it is skipped`);
    if ((p.minBoot || 1) > B().api) return set('installer', `Version ${p.version} needs a new installer (.apk / .deb)`);
    const need = Object.entries(p.files).filter(([f, x]) => x.h !== (B().bundled.files[f] || {}).h), total = need.reduce((s, [, x]) => s + x.s, 0);
    const cache = await caches.open(B().CACHE); let done = 0;
    for (const [f, x] of need) {
      set('downloading', `Downloading ${p.version}: ${Math.round((done / Math.max(1, total)) * 100)}% of ${mb(total)}`);
      if (!(await cache.match(B().cacheKey(x.h)))) {
        const buf = await get(RAW + p.ref + '/www/' + f, 120000);
        if ((await B().sha(buf)) !== x.h) throw new Error(f + ' does not match its checksum');
        await cache.put(B().cacheKey(x.h), new Response(buf));
      }
      done += x.s;
    }
    const s2 = B().read(), a = s2.active;
    if (a && a.ok) s2.prev = a;                          // the way back if the new one does not start
    s2.active = { payload: m.payload, sig: m.sig, code: p.code, version: p.version, notes: p.notes || [], tries: 0, ok: false };
    B().write(s2); await clean(cache, s2);
    U.next = s2.active; log(`Update ${p.version} downloaded (${need.length} files, ${mb(total)})`, 'ok');
    set('ready', `Version ${p.version} is downloaded`); showBar();
  } catch (e) { set('error', 'Could not update: ' + (e.name === 'AbortError' ? 'no answer in time' : e.message)); }
  finally { busy = false; render(); }
  return U.state;
}
async function clean(cache, st) {                         // keep only files the active and previous versions use
  const keep = new Set();
  for (const v of [st.active, st.prev]) if (v) for (const x of Object.values(JSON.parse(v.payload).files)) keep.add(x.h);
  for (const r of await cache.keys()) if (!keep.has(r.url.split('/').pop())) await cache.delete(r);
}
function set(state, msg) { U.state = state; U.msg = msg; render(); return state; }

function showBar() {
  const el = $('#updBar'); if (!el || !U.next) return;
  el.innerHTML = `<span>Update <b>${esc(U.next.version)}</b> is ready${U.next.notes[0] ? ': ' + esc(U.next.notes[0]) : ''}</span><button data-upd="restart">Restart now</button><button data-upd="later">Later</button>`;
  el.hidden = false;
}
export function render() {
  const el = $('#updPanel'); if (!el || !B()) return;
  const st = B().read(), rb = st.rolledBack, notes = U.next?.notes || [];
  el.innerHTML = `<div class="hint">Version <b>${esc(versionText())}</b>${U.msg ? ' · ' + esc(U.msg) : ''}</div>
    ${U.state === 'ready' && notes.length ? '<ul>' + notes.map((n) => `<li>${esc(n)}</li>`).join('') + '</ul>' : ''}
    <div class="seg"><button data-upd="check"${busy ? ' disabled' : ''}>Check for updates</button>${U.state === 'ready' ? '<button data-upd="restart">Restart now</button>' : ''}${st.active ? '<button data-upd="reset">Use the installed version</button>' : ''}</div>
    <label class="tg"><input type="checkbox" data-upd="auto"${auto() ? ' checked' : ''}><span>Update automatically (from github.com/rishiraj-byte/zenith-ops; starts at the next launch)</span></label>
    ${rb ? `<div class="hint">Version ${esc(rb.version)} was undone: ${esc(rb.why)}.</div>` : ''}`;
}
function act(ev) {
  const t = ev.target.closest('[data-upd]'); if (!t) return;
  const a = t.dataset.upd;
  if (a === 'check') check();
  else if (a === 'restart') location.reload();
  else if (a === 'later') $('#updBar').hidden = true;
  else if (a === 'auto' && ev.type === 'change') { const st = B().read(); st.auto = t.checked; B().write(st); if (t.checked) check(); }
  else if (a === 'reset') { const st = B().read(); st.active = st.prev = null; st.auto = false; B().write(st); location.reload(); } // auto off, or it would come straight back
}
export function start(o) {
  ui = o; if (!B()) return;
  for (const id of ['#updPanel', '#updBar']) { $(id)?.addEventListener('click', act); $(id)?.addEventListener('change', act); }
  render();
  setTimeout(() => {                                      // it started and kept running: this version is good
    const st = B().read();
    if (B().source === 'online' && st.active?.code === B().code && !st.active.ok) { st.active.ok = true; st.rolledBack = null; B().write(st); ui.toast(`Updated to ${B().version}`); log(`Now running ${versionText()}`, 'ok'); }
    render();
  }, 4000);
  const tick = () => { if (auto() && !document.hidden && Date.now() - last > EVERY) check(); };
  setTimeout(tick, 15000); setInterval(tick, 10 * 60e3); document.addEventListener('visibilitychange', () => last && tick());
}
