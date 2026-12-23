// NAVIGATOR — a command box that drives the app ("go to Tokyo", "show wind", "open events") and answers simple questions from the
// app's own live data. Runs entirely on the device: no AI, no server, nothing is sent anywhere.
// An installer may bundle an add-on that also answers free questions (ext.answer); the public build has none.
import { S, saveSettings } from './store.js';
import { esc, haversineKm, compass, fmtAge } from './util.js';
import { SEV_NAME } from './events.js';

S.navLog = S.navLog || [];
let NAV = {}; // filled by main.js: goto, view, weather, panel, find, armode, layer, check
export const setNavigator = (n) => { NAV = n; };
export const ext = { name: 'Navigator', answer: null, setupHtml: null, bindSetup: null, chips: [] };

// ── built-in navigator: plain commands + answers from live data, no AI needed ─────────────────────────────────────
const VIEWS = { ar: 'ar', sky: 'ar', 'ar view': 'ar', 'ar sky': 'ar', camera: 'ar', map: 'flat', 'flat map': 'flat', flat: 'flat', 'the map': 'flat', globe: 'globe', earth: 'globe', 'the globe': 'globe', city: 'city', '3d': 'city', 'city 3d': 'city', 'city view': 'city', 'street map': 'flat', streets: 'flat', location: 'flat', 'location map': 'flat', 'god mode': 'god', god: 'god' };
const WXW = { wind: 'wind', winds: 'wind', pressure: 'pressure', isobars: 'pressure', clouds: 'clouds', cloud: 'clouds', 'cloud cover': 'clouds', rain: 'rain', precipitation: 'rain', temperature: 'temp', temp: 'temp', heat: 'temp' };
function rules(text) {
  const t = text.toLowerCase().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ').trim();
  if (/^(?:run (?:a |the )?)?(?:(?:live )?data check|check (?:the |all )?(?:live )?(?:data|feeds)|(?:are|is) (?:the )?(?:data|feeds) (?:live|working|ok|accurate)|test (?:the |all )?feeds)$/.test(t)) return { actions: [{ do: 'check' }] };
  if (/\bfish ?eye\b/.test(t)) return { actions: [{ do: 'armode', mode: 'fisheye' }] };
  if (/\b(360|panorama|full view)\b/.test(t)) return { actions: [{ do: 'armode', mode: 'pano' }] };
  let v = /^(?:show |use |switch to )?(one|two|three|single|1|2|3|full) ?(?:views?|panes?|screens?)?$/.exec(t);
  if (v && !/^(?:full|1|2|3)$/.test(t)) return { actions: [{ do: 'views', n: { one: 1, single: 1, full: 1, 1: 1, two: 2, 2: 2, three: 3, 3: 3 }[v[1]] }] };
  if (/^(?:split|split view|split screen)$/.test(t)) return { actions: [{ do: 'views', n: 2 }] };
  if (/^(?:rotate|rotate (?:the )?screen|landscape(?: mode)?)$/.test(t)) return { actions: [{ do: 'rotate', to: 'landscape' }] };
  if (/^portrait(?: mode)?$/.test(t)) return { actions: [{ do: 'rotate', to: 'portrait' }] };
  let m = /^(?:turn off|hide|disable|remove|clear)\s+(?:the\s+)?(wind|winds|pressure|isobars|clouds?|rain|temperature|temp|weather)(?: (?:layer|overlay|map))?$/.exec(t);
  if (m) return { actions: [{ do: 'weather', mode: 'off' }] };
  m = /^(?:please\s+)?(show me|show|open|switch to|go to|goto|take me to|fly to|zoom to|zoom in on|navigate to|center on|centre on|move to|find|where is|where's|locate|turn on|enable)\s+(?:the\s+|me\s+)?(.+)$/.exec(t);
  if (!m) { const w = WXW[t.replace(/ (?:layer|overlay|map)$/, '')]; if (w) return { actions: [{ do: 'weather', mode: w }] }; if (VIEWS[t]) return { actions: [{ do: 'view', view: VIEWS[t] }] }; return null; }
  const verb = m[1]; let r = m[2].replace(/^(?:me |the )/, '').replace(/ (?:please|now)$/, '').trim();
  const rr = r.replace(/ (?:layer|overlay|view|mode)$/, '');
  if (VIEWS[rr]) return { actions: [{ do: 'view', view: VIEWS[rr] }] };
  const wx = WXW[rr.replace(/ (?:map|forecast)$/, '')]; if (wx) return { actions: [{ do: 'weather', mode: wx }] };
  if (/^(?:events|news|live events|conflicts|wars?|accidents|disasters)$/.test(rr)) return { actions: [{ do: 'panel', name: 'events' }] };
  if (/^(?:weather|weather panel|forecast)$/.test(rr)) return { actions: [{ do: 'panel', name: 'weather' }] };
  if (/^(?:cyclones?|storms?|hurricanes?|typhoons?|storm ops)$/.test(rr)) return { actions: [{ do: 'view', view: 'globe' }, { do: 'panel', name: 'storms' }] };
  if (/^(?:cameras?|cams|cctv|webcams?)$/.test(rr)) return { actions: [{ do: 'panel', name: 'cams' }] };
  if (/^(?:sky events|novae?|supernovae?|exploding stars)$/.test(rr)) return { actions: [{ do: 'panel', name: 'sky' }] };
  if (/^(?:planes?|aircraft|flights?|air traffic)$/.test(rr)) return { actions: [{ do: 'layer', name: 'aircraft', on: true }, { do: 'view', view: 'flat' }] };
  if (/^(?:satellites?|space)$/.test(rr)) return { actions: [{ do: 'layer', name: 'satellites', on: true }, { do: 'view', view: 'globe' }] };
  if (/^(?:me|my location|here|where i am)$/.test(rr)) return { actions: [{ do: 'goto', place: `${S.observer.lat.toFixed(4)}, ${S.observer.lon.toFixed(4)}` }] };
  if (/^(?:find|where is|where's|locate)$/.test(verb)) return { actions: [{ do: 'find', query: r }] };
  if (/^(?:turn on|enable)$/.test(verb)) return { actions: [{ do: 'layer', name: r, on: true }] };
  return { actions: [{ do: 'goto', place: r }] };
}
// answers from live data for common questions 
function infoAnswer(text) {
  const t = text.toLowerCase(), o = S.observer;
  if (/overhead|above me|in the sky|up there|what can i see|visible/.test(t)) {
    const up = (S.data.bodies || []).filter((b) => b.el > 0 && b.id !== 'earth').map((b) => `${b.name} (${Math.round(b.el)}° up, ${compass(b.az)})`);
    const near = (S.data.aircraft || []).filter((a) => a.el > 5).sort((a, b) => a.range - b.range).slice(0, 3).map((a) => `${a.name} ${Math.round(a.range)} km away`);
    const sats = (S.data.sats || []).filter((s) => s.el > 10 && s.sunlit).length;
    return `Above you now: ${up.join(', ') || 'no planets, Sun or Moon'}. ${near.length ? 'Aircraft in view: ' + near.join(', ') + '. ' : ''}${sats} tracked satellites are more than 10° up and sunlit.`;
  }
  if (/cyclone|storm|hurricane|typhoon/.test(t)) {
    const st = (S.data.storms || []).filter((s) => !s.past).map((s) => [s, haversineKm(o.lat, o.lon, s.lat, s.lon)]).sort((a, b) => a[1] - b[1]);
    const ended = (S.data.storms || []).filter((s) => s.past).sort((a, b) => b.ended - a.ended).slice(0, 3).map((s) => `${s.name} (ended ${fmtAge(Date.now() - s.ended)} ago)`);
    return (st.length ? `Active storms: ${st.slice(0, 4).map(([s, d]) => `${s.name}${s.windKts ? ' (' + Math.round(s.windKts) + ' kt)' : ''}, ${Math.round(d)} km from you`).join('; ')}.` : 'No active cyclones anywhere in the storm feeds right now.')
      + (ended.length ? ` Recently ended: ${ended.join('; ')}.` : '');
  }
  if (/event|news|happening|war|conflict|attack|accident|disaster/.test(t)) {
    const ev = (S.data.events || []).slice(0, 4);
    return ev.length ? `Top events: ${ev.map((e) => `${SEV_NAME[e.sev]} — ${e.title}${e.place ? ' (' + e.place + ')' : ''}`).join('; ')}.` : 'The events board is still loading.';
  }
  if (/weather|temperature|rain|cloud|wind/.test(t) && S.sky?.weather) {
    const w = S.sky.weather; return `Here: ${Math.round(w.temperature_2m)}°C, ${Math.round(w.cloud_cover)}% cloud, wind ${Math.round(w.wind_speed_10m)} km/h, humidity ${Math.round(w.relative_humidity_2m)}%.`;
  }
  if (/plane|aircraft|flight/.test(t)) return `${(S.data.aircraft || []).length} aircraft are tracked right now.`;
  return null;
}

// ── run actions through the app ───────────────────────────────────────────────────────────────────────────────
async function runActions(list) {
  const done = [];
  for (const a of list || []) {
    const f = Object.hasOwn(NAV, a?.do) ? NAV[a.do] : null; if (!f) continue;
    try { const r = await f(a); done.push({ ok: true, text: r || a.do }); } catch (e) { done.push({ ok: false, text: `${a.do}: ${e.message}` }); }
  }
  return done;
}

// ── conversation ─────────────────────────────────────────────────────────────────────────────────────────────────
const HELP = 'I can run commands like “go to Tokyo”, “show wind”, “open events”, “show the globe”, “two views”, “fisheye”, and answer “what\'s overhead?”, “any cyclones?”, “what\'s happening?”.';
let busy = false;
export async function ask(text) {
  text = String(text || '').trim(); if (!text || busy) return;
  busy = true; S.navLog.push({ role: 'user', text }); S.navLog.push({ role: 'wait' }); paint();
  const reply = (r) => {
    S.navLog = S.navLog.filter((m) => m.role !== 'wait'); S.navLog.push({ role: 'nav', ...r }); if (S.navLog.length > 40) S.navLog.splice(0, S.navLog.length - 40);
    busy = false; S.navLastVia = r.via; paint();
    // phones: the dock covers half the screen, so after the app moves, fold it to its title bar to show the result
    if ((r.done || []).some((d) => d.ok) && window.matchMedia?.('(max-width: 600px), (max-height: 500px)').matches) document.getElementById('navDock')?.classList.add('min');
  };
  try {
    const quick = rules(text); // clear commands run at once
    if (quick) { const done = await runActions(quick.actions); return reply({ text: done.map((d) => d.text).join(' · ') || 'Done.', via: 'Navigator', done }); }
    let note = '';
    if (ext.answer) {
      try { const r = await ext.answer(text, { log: S.navLog }); if (r) return reply({ text: r.text, via: r.via, done: await runActions(r.actions) }); } catch (e) { note = e.message; }
    }
    return reply({ text: infoAnswer(text) || HELP, via: 'Navigator', note });
  } catch (e) { return reply({ text: 'That did not work: ' + e.message, via: 'Navigator' }); }
}

// ── panel ────────────────────────────────────────────────────────────────────────────────────────────────────────
let root = null;
const CHIPS = ["What's overhead?", 'Any cyclones near me?', "What's happening in the world?", 'Two views', 'Show wind', 'Open events', 'Go to Tokyo', 'Check live data'];
function bubble(m) {
  if (m.role === 'wait') return '<div class="nk-msg bot wait"><i></i><i></i><i></i></div>';
  if (m.role === 'user') return `<div class="nk-msg me">${esc(m.text)}</div>`;
  return `<div class="nk-msg bot">${ext.answer ? `<div class="nk-via">${esc(m.via || '')}</div>` : ''}${m.text ? `<div class="nk-text">${esc(m.text).replace(/\n/g, '<br>')}</div>` : ''}${(m.done || []).filter((d) => !d.ok || d.text !== m.text).map((d) => `<div class="nk-act ${d.ok ? '' : 'bad'}">${esc(d.text)}</div>`).join('')}${m.note ? `<div class="nk-note">${esc(m.note)}</div>` : ''}</div>`;
}
export function paint() {
  if (!root) return;
  const log = root.querySelector('.nk-log');
  log.innerHTML = S.navLog.length ? S.navLog.map(bubble).join('') : '<div class="nk-hello">Say where to go or what to show. It runs on this device, with no AI.</div>';
  if (!S.navLog.length && ext.hello) log.innerHTML = `<div class="nk-hello">${esc(ext.hello)}</div>`;
  log.scrollTop = log.scrollHeight;
  root.querySelector('button[type=submit]').disabled = busy;
  const t = document.querySelector('#navDock .nk-head b'); if (t) t.textContent = ext.name;
  const b = document.getElementById('navVia'); if (b) b.textContent = ext.status ? ext.status() : '';
}
export function renderNav(el) {
  if (!el) return;
  if (root !== el || !el.querySelector('.nk-log')) {
    root = el;
    el.innerHTML = `<div class="nk-log" aria-live="polite"></div>
      <div class="nk-chips">${[...ext.chips, ...CHIPS].map((c) => `<button data-chip="${esc(c)}">${esc(c)}</button>`).join('')}</div>
      <form class="nk-form" autocomplete="off"><input id="navInput" placeholder="Go to Tokyo, show wind…" aria-label="Command"><button type="submit">Send</button></form>
      ${ext.setupHtml ? `<div class="nk-setup-wrap">${ext.setupHtml()}</div>` : ''}`;
    el.querySelector('.nk-form').addEventListener('submit', (ev) => { ev.preventDefault(); const i = el.querySelector('#navInput'); const v = i.value; i.value = ''; ask(v); });
    if (!el.dataset.bound) { el.dataset.bound = '1'; el.addEventListener('click', (ev) => { const chip = ev.target.closest('[data-chip]'); if (chip) ask(chip.dataset.chip); }); }
    ext.bindSetup?.(el, { save: saveSettings, paint });
  }
  paint();
}
export function extend(o) { Object.assign(ext, o); root = null; const el = document.querySelector('#navDock:not([hidden]) #navPanel'); if (el) renderNav(el); }

export const _test = { rules, infoAnswer };
