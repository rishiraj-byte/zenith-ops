// ZADIEN inside Zenith Ops — a chat box that answers from the app's live data and drives the app ("go to Tokyo",
// "show wind", "open events"). Brains, in the order chosen in Connections:
//   1. Zadien — Rj's own assistant over the home network / Tailscale (OpenAI-style, Ollama-style or simple JSON API)
//   2. Local AI — Ollama on this device (phone: Termux; PC: the usual install), e.g. a Qwen model
//   3. Built-in navigator — no AI at all: understands plain commands and answers from the live data
import { S, saveSettings, findEntity } from './store.js';
import { esc, haversineKm, compass, fmtAge } from './util.js';
import { aiRequest, isLocalAiHost } from './net.js';
import { SEV_NAME } from './events.js';
import { severeAhead } from './wx.js';
import { describe } from './tooltip.js';

const DEF = { mode: 'auto', zadienUrl: '', zadienToken: '', zadienKind: 'auto', zadienModel: '', localUrl: 'http://127.0.0.1:11434', localModel: '' };
S.ai = { ...DEF, ...(S.ai || {}) };
S.aiChat = S.aiChat || [];
let NAV = {}; // filled by main.js: goto, view, weather, panel, find, armode, layer
export const setNavigator = (n) => { NAV = n; };
const save = () => saveSettings();
const auth = (t) => (t ? { Authorization: 'Bearer ' + t } : {});
const trimSlash = (u) => String(u || '').trim().replace(/\/+$/, '');
const MODES = [['auto', 'Auto: Zadien → local AI → built-in'], ['zadien', 'Zadien only'], ['local', 'Local AI only'], ['rules', 'Built-in navigator (no AI)']];
const KINDS = [['auto', 'Detect'], ['openai', 'OpenAI-style (/v1/chat/completions)'], ['ollama', 'Ollama-style (/api/chat)'], ['simple', 'Simple JSON (POST {message} → {reply})']];

// ── talking to the brains ────────────────────────────────────────────────────────────────────────────────────────
async function ollamaModels(base, token) {
  const j = JSON.parse(await aiRequest(trimSlash(base) + '/api/tags', { headers: auth(token), timeout: 8000 }));
  return (j.models || []).map((m) => m.name || m.model).filter(Boolean);
}
async function openaiModels(base, token) {
  const j = JSON.parse(await aiRequest(trimSlash(base).replace(/\/v1$/, '') + '/v1/models', { headers: auth(token), timeout: 8000 }));
  return (j.data || []).map((m) => m.id).filter(Boolean);
}
const pickModel = (list, want) => (want && list.includes(want) ? want : list.find((m) => /qwen/i.test(m)) || list[0] || want || '');
async function chatOllama(base, model, messages, token) {
  const j = JSON.parse(await aiRequest(trimSlash(base) + '/api/chat', { method: 'POST', headers: auth(token), body: JSON.stringify({ model, messages, stream: false, options: { num_predict: 350, temperature: 0.3 } }), timeout: 180000 }));
  return j.message?.content ?? j.response ?? '';
}
async function chatOpenAI(base, model, messages, token) {
  const b = trimSlash(base), url = /\/chat\/completions$/.test(b) ? b : b.replace(/\/v1$/, '') + '/v1/chat/completions';
  const j = JSON.parse(await aiRequest(url, { method: 'POST', headers: auth(token), body: JSON.stringify({ model: model || 'default', messages, max_tokens: 350, temperature: 0.3, stream: false }), timeout: 180000 }));
  return j.choices?.[0]?.message?.content ?? '';
}
async function chatSimple(url, messages, token) {
  const last = messages[messages.length - 1].content, ctx = messages[0].content;
  const txt = await aiRequest(trimSlash(url), { method: 'POST', headers: auth(token), body: JSON.stringify({ message: last, text: last, prompt: last, context: ctx, source: 'zenith-ops' }), timeout: 180000 });
  let j; try { j = JSON.parse(txt); } catch (_) { return txt; }
  const v = j.reply ?? j.response ?? j.answer ?? j.text ?? j.content ?? j.output ?? (typeof j.message === 'string' ? j.message : j.message?.content);
  if (typeof v !== 'string') throw new Error('reply not understood (expected a "reply", "response" or "text" field)');
  return v;
}
// Zadien's API style: as set, or detected once (Ollama tags → OpenAI models → simple POST to the URL as typed)
async function zadienKind() {
  const a = S.ai, u = trimSlash(a.zadienUrl);
  if (a.zadienKind !== 'auto') return a.zadienKind;
  if (a._kindFor === u && a._kind) return a._kind;
  let k = 'simple';
  if (/\/chat\/completions$|\/v1$/.test(u)) k = 'openai';
  else if (/\/api\/chat$/.test(u)) k = 'ollama';
  else {
    try { await ollamaModels(u, a.zadienToken); k = 'ollama'; } catch (_) {
      try { await openaiModels(u, a.zadienToken); k = 'openai'; } catch (_e) { k = 'simple'; }
    }
  }
  a._kind = k; a._kindFor = u; return k;
}
async function askZadien(messages) {
  const a = S.ai, u = trimSlash(a.zadienUrl); if (!u) throw new Error("no address set (Connections → Zadien)");
  const k = await zadienKind();
  if (k === 'ollama') { const base = u.replace(/\/api\/chat$/, ''); const list = await ollamaModels(base, a.zadienToken).catch(() => []); return { text: await chatOllama(base, pickModel(list, a.zadienModel), messages, a.zadienToken), via: 'Zadien' }; }
  if (k === 'openai') { const list = await openaiModels(u.replace(/\/chat\/completions$/, '').replace(/\/v1$/, ''), a.zadienToken).catch(() => []); return { text: await chatOpenAI(u, pickModel(list, a.zadienModel), messages, a.zadienToken), via: 'Zadien' }; }
  return { text: await chatSimple(u, messages, a.zadienToken), via: 'Zadien' };
}
async function askLocal(messages) {
  const a = S.ai, base = trimSlash(a.localUrl) || DEF.localUrl;
  const list = await ollamaModels(base);
  if (!list.length) throw new Error('Ollama answered but has no models (run: ollama pull qwen2.5:1.5b)');
  const model = pickModel(list, a.localModel);
  return { text: await chatOllama(base, model, messages), via: `Local AI · ${model}` };
}

// ── what the brains get to know: a compact picture of the app right now ───────────────────────────────────────────
const plain = (html) => String(html || '').replace(/<\/(span|b|div)>/g, ' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
function context() {
  const o = S.observer, L = [], km = (x) => `${Math.round(x)} km`;
  L.push(`TIME: ${new Date().toString().slice(0, 24)} local (${new Date().toISOString().slice(11, 16)} UTC)`);
  L.push(`USER LOCATION: ${o.lat.toFixed(3)}, ${o.lon.toFixed(3)} (${o.src})`);
  L.push(`VIEW: ${S.god ? 'God mode' : S.paneA}${S.paneA === 'ar' ? ' ' + (S.arMode || 'camera') : ''}; weather overlay ${S.wx?.mode || 'off'}`);
  if (S.sel) { const e = findEntity(S.sel.kind, S.sel.id); if (e) L.push('SELECTED: ' + plain(describe(S.sel.kind, e)).slice(0, 300)); }
  const w = S.sky?.weather; if (w) L.push(`WEATHER HERE: ${Math.round(w.temperature_2m)}°C, cloud ${Math.round(w.cloud_cover)}%, humidity ${Math.round(w.relative_humidity_2m)}%, wind ${Math.round(w.wind_speed_10m)} km/h, visibility ${Number.isFinite(w.visibility) ? Math.round(w.visibility / 1000) + ' km' : '?'}`);
  const up = (S.data.bodies || []).filter((b) => b.el > 0 && b.id !== 'earth').map((b) => `${b.name} alt ${Math.round(b.el)}° ${compass(b.az)}`);
  L.push(`SKY NOW (above horizon): ${up.join('; ') || 'no planets, Sun or Moon up'}`);
  const iss = (S.data.sats || []).find((s) => /ISS \(ZARYA\)/.test(s.name)); if (iss && Number.isFinite(iss.el)) L.push(`ISS: ${iss.el > 0 ? `in your sky, alt ${Math.round(iss.el)}° ${compass(iss.az)}` : 'below your horizon'}`);
  const ac = (S.data.aircraft || []).filter((a) => Number.isFinite(a.lat)).map((a) => [a, haversineKm(o.lat, o.lon, a.lat, a.lon)]).sort((x, y) => x[1] - y[1]);
  L.push(`AIRCRAFT: ${(S.data.aircraft || []).length} tracked; nearest: ${ac.slice(0, 3).map(([a, d]) => `${a.name}${a.type ? ' (' + a.type + ')' : ''} ${km(d)} away at ${a.altFt ? Math.round(a.altFt) + ' ft' : 'ground'}`).join('; ') || 'none'}`);
  const st = (S.data.storms || []).filter((s) => !s.past).map((s) => `${s.name}${s.windKts ? ' ' + Math.round(s.windKts) + ' kt' : ''}${s.alert ? ' (' + s.alert + ')' : ''} ${km(haversineKm(o.lat, o.lon, s.lat, s.lon))} away`);
  L.push(`CYCLONES / STORMS ACTIVE NOW: ${st.join('; ') || 'none active anywhere in GDACS / NASA EONET'}`);
  const ended = (S.data.storms || []).filter((s) => s.past).map((s) => `${s.name} (ended ${new Date(s.ended).toDateString().slice(4, 10)})`);
  if (ended.length) L.push(`CYCLONES ENDED IN THE LAST 30 DAYS: ${ended.join('; ')}`);
  const q = (S.data.quakes || []).slice().sort((a, b) => b.mag - a.mag).slice(0, 3).map((x) => `M${x.mag.toFixed(1)} ${x.name} (${fmtAge(Date.now() - x.time)} ago)`);
  if (q.length) L.push(`EARTHQUAKES (strongest): ${q.join('; ')}`);
  const ev = (S.data.events || []).slice(0, 6).map((e) => `[${e.sev} ${SEV_NAME[e.sev]}] ${e.cat}: ${e.title}${e.place ? ' — ' + e.place : ''}`);
  if (ev.length) L.push('TOP EVENTS:\n' + ev.join('\n'));
  try { const sv = severeAhead().slice(0, 3).map((x) => `${x.title} (${x.value}) near ${x.where} ${x.hour ? 'in ' + x.hour + ' h' : 'now'}`); if (sv.length) L.push(`WEATHER AHEAD (map area): ${sv.join('; ')}`); } catch (_) { /* no grid */ }
  const sk = (S.stellar?.sky || []).filter((e) => e.t > Date.now()).slice(0, 3).map((e) => `${e.title} ${new Date(e.t).toDateString().slice(4, 10)}`);
  if (sk.length) L.push(`SKY EVENTS AHEAD: ${sk.join('; ')}`);
  return L.join('\n');
}
const SYSTEM = `You are Zadien, the assistant built into Zenith Ops, a live console for the sky, aircraft, satellites, weather, cyclones and world events.
Answer in at most 4 short sentences. Use the LIVE DATA below for anything about what is happening now; if it is not there, say you don't have it in the app. Never invent numbers.
To make the app do something, end with exactly one line: ACTION {"do":"goto","place":"Tokyo"}
Allowed actions: goto {place} · view {view: ar|loc (location / street / satellite / Google map)|flat|globe|city|god} · weather {mode: wind|pressure|clouds|rain|temp|off} · panel {name: events|weather|storms|sky|cams|find|intel|live} · find {query} · armode {mode: camera|fisheye|pano} · layer {name, on: true|false} · check {} (tests every live feed).
Only add an ACTION when the user asks to see, show, open, go to, find or change something.`;

// ── built-in navigator: plain commands + answers from live data, no AI needed ─────────────────────────────────────
const VIEWS = { ar: 'ar', sky: 'ar', 'ar view': 'ar', 'ar sky': 'ar', camera: 'ar', map: 'flat', 'flat map': 'flat', flat: 'flat', 'the map': 'flat', globe: 'globe', earth: 'globe', 'the globe': 'globe', city: 'city', '3d': 'city', 'city 3d': 'city', 'city view': 'city', location: 'loc', 'location map': 'loc', 'street map': 'loc', streets: 'loc', google: 'loc', 'google map': 'loc', 'google maps': 'loc', 'satellite map': 'loc', 'nearby': 'loc', 'god mode': 'god', god: 'god' };
const WXW = { wind: 'wind', winds: 'wind', pressure: 'pressure', isobars: 'pressure', clouds: 'clouds', cloud: 'clouds', 'cloud cover': 'clouds', rain: 'rain', precipitation: 'rain', temperature: 'temp', temp: 'temp', heat: 'temp' };
function rules(text) {
  const t = text.toLowerCase().replace(/[?!.]+$/g, '').replace(/\s+/g, ' ').trim();
  if (/^(?:run (?:a |the )?)?(?:(?:live )?data check|check (?:the |all )?(?:live )?(?:data|feeds)|(?:are|is) (?:the )?(?:data|feeds) (?:live|working|ok|accurate)|test (?:the |all )?feeds)$/.test(t)) return { actions: [{ do: 'check' }] };
  if (/\bfish ?eye\b/.test(t)) return { actions: [{ do: 'armode', mode: 'fisheye' }] };
  if (/\b(360|panorama|full view)\b/.test(t)) return { actions: [{ do: 'armode', mode: 'pano' }] };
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
// answers from live data for common questions (used when no AI is reachable)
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
    const f = NAV[a?.do]; if (!f) continue;
    try { const r = await f(a); done.push({ ok: true, text: r || a.do }); } catch (e) { done.push({ ok: false, text: `${a.do}: ${e.message}` }); }
  }
  return done;
}
function parseActions(text) {
  const acts = []; let clean = String(text || '');
  clean = clean.replace(/^\s*`{0,3}\s*ACTION\s*:?\s*(\{[^\n]*\})\s*`{0,3}\s*$/gim, (_, j) => { try { acts.push(JSON.parse(j)); } catch (_e) { /* ignore malformed */ } return ''; });
  clean = clean.replace(/^\s*`{3}\s*$/gm, '').replace(/^\s*ACTION\b.*$/gim, ''); // leftovers: empty code fences, malformed ACTION lines
  return { text: clean.replace(/\n{3,}/g, '\n\n').trim(), actions: acts };
}

// ── conversation ─────────────────────────────────────────────────────────────────────────────────────────────────
let busy = false;
export async function ask(text) {
  text = String(text || '').trim(); if (!text || busy) return;
  busy = true; S.aiChat.push({ role: 'user', text }); S.aiChat.push({ role: 'wait' }); paint();
  const reply = (r) => {
    S.aiChat = S.aiChat.filter((m) => m.role !== 'wait'); S.aiChat.push({ role: 'assistant', ...r }); if (S.aiChat.length > 40) S.aiChat.splice(0, S.aiChat.length - 40);
    busy = false; S.aiLastVia = r.via; paint();
    // phones: the dock covers half the screen, so after the app moves, fold it to its title bar to show the result
    if ((r.done || []).some((d) => d.ok) && window.matchMedia?.('(max-width: 720px)').matches) document.getElementById('aiDock')?.classList.add('min');
  };
  // clear commands run at once, without waiting for a model
  const quick = rules(text);
  if (quick) { const done = await runActions(quick.actions); return reply({ text: done.map((d) => d.text).join(' · ') || 'Done.', via: 'Navigator', done }); }
  const order = { auto: ['zadien', 'local'], zadien: ['zadien'], local: ['local'], rules: [] }[S.ai.mode] || ['zadien', 'local'];
  const history = S.aiChat.filter((m) => m.role === 'user' || m.role === 'assistant').slice(-7, -1).map((m) => ({ role: m.role, content: m.text }));
  const messages = [{ role: 'system', content: SYSTEM + '\n\nLIVE DATA\n' + context() }, ...history, { role: 'user', content: text }];
  const errs = [];
  for (const b of order) {
    if (b === 'zadien' && !trimSlash(S.ai.zadienUrl) && S.ai.mode === 'auto') { errs.push('Zadien: no address set'); continue; }
    try {
      const r = await (b === 'zadien' ? askZadien(messages) : askLocal(messages));
      const p = parseActions(r.text), done = await runActions(p.actions);
      return reply({ text: p.text || (done.length ? '' : '(empty answer)'), via: r.via, done });
    } catch (e) { errs.push(`${b === 'zadien' ? 'Zadien' : 'Local AI'}: ${e.message}`); }
  }
  const info = infoAnswer(text);
  return reply({ text: info || "I couldn't reach an AI, but I can still run commands like “go to Tokyo”, “show wind”, “open events”, “show the globe”, “fisheye”, or answer “what's overhead?”, “any cyclones?”, “what's happening?”.", via: 'Navigator', note: errs.length && S.ai.mode !== 'rules' ? 'No AI answered — ' + errs.join(' · ') : '' });
}

// ── panel ────────────────────────────────────────────────────────────────────────────────────────────────────────
let root = null;
const CHIPS = ["What's overhead?", 'Any cyclones near me?', "What's happening in the world?", 'Check live data', 'Show wind', 'Open events', 'Go to Tokyo', 'Fisheye'];
function bubble(m) {
  if (m.role === 'wait') return '<div class="ai-msg bot wait"><i></i><i></i><i></i></div>';
  if (m.role === 'user') return `<div class="ai-msg me">${esc(m.text)}</div>`;
  return `<div class="ai-msg bot"><div class="ai-via">${esc(m.via || '')}</div>${m.text ? `<div class="ai-text">${esc(m.text).replace(/\n/g, '<br>')}</div>` : ''}${(m.done || []).map((d) => `<div class="ai-act ${d.ok ? '' : 'bad'}">${d.ok ? '→' : '✕'} ${esc(d.text)}</div>`).join('')}${m.note ? `<div class="ai-note">${esc(m.note)}</div>` : ''}</div>`;
}
function paint() {
  if (!root) return;
  const log = root.querySelector('.ai-log');
  log.innerHTML = S.aiChat.length ? S.aiChat.map(bubble).join('') : `<div class="ai-hello">Ask about anything on screen, or tell me where to go.${S.ai.zadienUrl ? '' : '<br>To use Zadien or a local AI, open <b>Connections</b> below. Commands like “show wind” work without either.'}<br><small>Brain: ${esc(MODES.find((x) => x[0] === S.ai.mode)?.[1] || '')}</small></div>`;
  log.scrollTop = log.scrollHeight;
  root.querySelector('button[type=submit]').disabled = busy;
  const b = document.getElementById('aiBrain'); if (b) b.textContent = { auto: 'auto', zadien: 'Zadien only', local: 'local AI only', rules: 'navigator only' }[S.ai.mode] + (S.aiLastVia ? ' · last: ' + S.aiLastVia : '');
}
function setupHtml() {
  const a = S.ai, opt = (list, v) => list.map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(l)}</option>`).join('');
  return `<details class="ai-setup"><summary>Connections</summary>
    <label class="field"><span>Brain</span><select data-ai="mode">${opt(MODES, a.mode)}</select></label>
    <div class="dh sm">Zadien</div>
    <label class="field"><span>Address</span><input data-ai="zadienUrl" value="${esc(a.zadienUrl)}" placeholder="http://100.x.y.z:PORT  or  http://my-pc:PORT/chat"></label>
    <label class="field"><span>Token</span><input type="password" data-ai="zadienToken" value="${esc(a.zadienToken)}" placeholder="if Zadien asks for one"></label>
    <label class="field"><span>API</span><select data-ai="zadienKind">${opt(KINDS, a.zadienKind)}</select></label>
    <label class="field"><span>Model</span><input data-ai="zadienModel" value="${esc(a.zadienModel)}" placeholder="optional, e.g. qwen2.5:3b-instruct"></label>
    <div class="seg"><button data-aitest="zadien">Test Zadien</button><span class="ai-t" id="aiTestZ"></span></div>
    <div class="dh sm">Local AI (Ollama on this device)</div>
    <label class="field"><span>Address</span><input data-ai="localUrl" value="${esc(a.localUrl)}"></label>
    <label class="field"><span>Model</span><select data-ai="localModel"><option value="${esc(a.localModel)}">${esc(a.localModel || 'first Qwen model found')}</option></select></label>
    <div class="seg"><button data-aitest="local">Test + list models</button><span class="ai-t" id="aiTestL"></span></div>
    <div class="hint">Phone: install Termux, then run <code>pkg install ollama</code>, <code>ollama serve &amp;</code> and <code>ollama pull qwen2.5:1.5b</code>; keep Termux open in the background. PC: Ollama listens on the same address. Only addresses on this device, your home network or Tailscale are accepted.</div>
  </details>`;
}
export function renderAI(el) {
  if (!el) return;
  if (root !== el || !el.querySelector('.ai-log')) {
    root = el;
    el.innerHTML = `<div class="ai-log" aria-live="polite"></div>
      <div class="ai-chips">${CHIPS.map((c) => `<button data-chip="${esc(c)}">${esc(c)}</button>`).join('')}</div>
      <form class="ai-form" autocomplete="off"><input id="aiInput" placeholder="Ask Zadien, or say where to go…" aria-label="Message to Zadien"><button type="submit">Send</button></form>
      <div class="ai-setup-wrap">${setupHtml()}</div>`;
    el.querySelector('.ai-form').addEventListener('submit', (ev) => { ev.preventDefault(); const i = el.querySelector('#aiInput'); const v = i.value; i.value = ''; ask(v); });
    el.addEventListener('click', async (ev) => {
      const chip = ev.target.closest('[data-chip]'); if (chip) { ask(chip.dataset.chip); return; }
      const t = ev.target.closest('[data-aitest]'); if (t) { ev.preventDefault(); await test(t.dataset.aitest); }
    });
    el.addEventListener('change', (ev) => {
      const k = ev.target.dataset.ai; if (!k) return;
      S.ai[k] = ev.target.value.trim(); if (k === 'zadienUrl' || k === 'zadienKind') S.ai._kind = null;
      save(); paint();
    });
  }
  paint();
}
async function test(which) {
  const out = root.querySelector(which === 'zadien' ? '#aiTestZ' : '#aiTestL');
  out.textContent = 'testing…'; out.className = 'ai-t';
  try {
    if (which === 'local') {
      const base = trimSlash(S.ai.localUrl) || DEF.localUrl; if (!isLocalAiHost(base)) throw new Error('not a local address');
      const list = await ollamaModels(base);
      const sel = root.querySelector('[data-ai="localModel"]');
      sel.innerHTML = list.map((m) => `<option value="${esc(m)}" ${m === pickModel(list, S.ai.localModel) ? 'selected' : ''}>${esc(m)}</option>`).join('') || '<option value="">no models</option>';
      if (!list.includes(S.ai.localModel)) { S.ai.localModel = pickModel(list, ''); save(); }
      out.textContent = list.length ? `online · ${list.length} model${list.length > 1 ? 's' : ''}` : 'online, but no models — run ollama pull qwen2.5:1.5b';
    } else {
      S.ai._kind = null; const k = await zadienKind();
      const r = await askZadien([{ role: 'system', content: 'Reply with the single word: ready' }, { role: 'user', content: 'ping' }]);
      out.textContent = `online · ${k} API · “${String(r.text).trim().slice(0, 40)}”`;
    }
    out.classList.add('ok');
  } catch (e) { out.textContent = e.message; out.classList.add('bad'); }
}

export const _test = { rules, parseActions, pickModel, infoAnswer };
