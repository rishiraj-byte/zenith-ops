// EVENTS — one live board of what is happening on Earth, ranked by severity 1–5:
// conflicts, attacks, accidents, disasters, severe weather, earthquakes and cyclones.
// Sources: USGS earthquakes, GDACS/EONET storms, GodsEye layers (GDACS disasters, EONET hazards, NWS alerts,
// conflicts, military activity) and GDELT news (free DOC 2.0 API, ~1 request per 5 s).
import { S, emit, setStatus } from './store.js';
import { esc, fmtAge } from './util.js';
import { getJSON } from './net.js';
import { ALL_CITIES } from './ge/constants/cities.js';

export const EV_CATS = ['Conflict', 'Security', 'Accident', 'Disaster', 'Weather', 'Quake', 'Cyclone', 'Military'];
const NEWS_Q = [
  ['Conflict', '(airstrike OR "missile strike" OR shelling OR "armed clashes" OR "drone strike" OR offensive OR ceasefire)'],
  ['Security', '("terror attack" OR bombing OR "mass shooting" OR hostage OR cyberattack OR ransomware OR assassination)'],
  ['Accident', '("plane crash" OR derailment OR "train collision" OR "bus accident" OR explosion OR "building collapse" OR capsized OR stampede OR "industrial fire")'],
  ['Disaster', '(earthquake OR flood OR flooding OR landslide OR tsunami OR wildfire OR "volcano erupts" OR cyclone OR typhoon OR hurricane)'],
];
S.data.events = S.data.events || [];
let newsCache = [], newsT = 0, busy = false;

function placeIndex() {
  if (placeIndex.v && placeIndex.src === S.data.world) return placeIndex.v;
  const out = [], g = window.d3;
  for (const c of ALL_CITIES) if (c.name?.length >= 4) out.push({ re: new RegExp(`\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'), lat: c.latitude, lon: c.longitude, name: c.name });
  for (const f of S.data.world?.countries?.features || []) {
    const n = f.properties?.name; if (!n || n.length < 4 || !g) continue;
    const [lon, lat] = g.geoCentroid(f); out.push({ re: new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'), lat, lon, name: n, country: true });
  }
  placeIndex.src = S.data.world; placeIndex.v = out; return out;
}
export function locate(text) {
  let best = null;
  for (const p of placeIndex()) if (p.re.test(text) && (!best || (best.country && !p.country))) best = p; // a city beats a country
  return best;
}
export function newsSeverity(cat, title) {
  let s = { Conflict: 4, Security: 4, Accident: 3, Disaster: 3 }[cat] || 2;
  if (/\b(kill|kills|killed|killing|dead|deaths|dies|died|fatalities|massacre)\b/i.test(title)) s++;
  if (/\b(dozens|hundreds|scores of|mass casualty|thousands)\b/i.test(title)) s++;
  if (/\b(minor|no injuries|averted|drill|exercise|anniversary|trial|sentenced|report says)\b/i.test(title)) s--;
  return Math.max(1, Math.min(5, s));
}
const gdeltTime = (s) => { const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(s || ''); return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : Date.now(); };

async function loadNewsEvents() {
  if (Date.now() - newsT < 9.5 * 60e3 && newsCache.length) return newsCache;
  const out = [], seen = new Set();
  for (let i = 0; i < NEWS_Q.length; i++) {
    const [cat, q] = NEWS_Q[i];
    if (i) await new Promise((r) => setTimeout(r, 5500)); // GDELT asks for about one request every 5 s
    try {
      const j = await getJSON(`https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(q + ' sourcelang:english')}&mode=ArtList&format=json&maxrecords=75&timespan=12h&sort=DateDesc`, { timeout: 20000 });
      for (const a of j.articles || []) {
        const key = String(a.title || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').slice(0, 70); if (!key || seen.has(key)) continue; seen.add(key);
        const loc = locate(a.title || '');
        out.push({ kind: 'event', id: 'news:' + key.replace(/ /g, '_').slice(0, 60), title: a.title, cat, sev: newsSeverity(cat, a.title || ''), t: gdeltTime(a.seendate), src: a.domain || 'news', url: a.url, lat: loc?.lat, lon: loc?.lon, place: loc?.name || '', approx: true, news: true });
      }
    } catch (e) { S.eventsErr = `GDELT ${cat}: ${e.message}`; }
  }
  if (out.length) { newsCache = out; newsT = Date.now(); }
  return newsCache;
}

function fromData() {
  const out = [], D = S.data;
  for (const q of D.quakes || []) out.push({ kind: 'event', id: 'quake:' + q.id, title: q.name, cat: 'Quake', sev: q.mag >= 7 || q.tsunami ? 5 : q.mag >= 6 ? 4 : q.mag >= 5 ? 3 : q.mag >= 4 ? 2 : 1, t: q.time, src: 'USGS', url: q.url, lat: q.lat, lon: q.lon, ref: ['quake', q.id] });
  for (const s of (D.storms || []).filter((x) => !x.past)) out.push({ kind: 'event', id: 'storm:' + s.id, title: s.name, cat: 'Cyclone', sev: s.alert === 'Red' || s.windKts >= 113 ? 5 : s.alert === 'Orange' || s.windKts >= 64 ? 4 : 3, t: s.updated, src: s.gdacs ? 'GDACS' : 'NASA EONET', lat: s.lat, lon: s.lon, ref: ['storm', s.id] });
  const L = D.layers || {};
  const lvl = (x) => String(x || '').toLowerCase();
  for (const it of L.disasters?.items || []) { const a = lvl(it.raw?.alertlevel || it.raw?.alertLevel || it.raw?.severity); out.push({ kind: 'event', id: 'ge:' + it.id, title: it.name, cat: 'Disaster', sev: a.includes('red') ? 5 : a.includes('orange') ? 4 : 2, t: Date.parse(it.raw?.fromdate || it.raw?.date || '') || null, src: 'GDACS', lat: it.lat, lon: it.lon, ref: ['ge', it.id] }); }
  for (const it of L.weatherAlerts?.items || []) { const a = lvl(it.raw?.severity); out.push({ kind: 'event', id: 'ge:' + it.id, title: it.name, cat: 'Weather', sev: a === 'extreme' ? 5 : a === 'severe' ? 4 : a === 'moderate' ? 3 : 2, t: Date.parse(it.raw?.effective || it.raw?.sent || '') || null, src: 'NWS', lat: it.lat, lon: it.lon, ref: ['ge', it.id] }); }
  for (const it of L.conflicts?.items || []) out.push({ kind: 'event', id: 'ge:' + it.id, title: it.name, cat: 'Conflict', sev: newsSeverity('Conflict', it.name || '') - 1 || 3, t: Date.parse(it.raw?.date || it.raw?.event_date || '') || null, src: 'GodsEye conflicts', lat: it.lat, lon: it.lon, ref: ['ge', it.id] });
  for (const it of L.militaryActivity?.items || []) out.push({ kind: 'event', id: 'ge:' + it.id, title: it.name, cat: 'Military', sev: 3, t: Date.parse(it.raw?.date || '') || null, src: 'GodsEye military activity', lat: it.lat, lon: it.lon, ref: ['ge', it.id] });
  for (const it of L.hazards?.items || []) out.push({ kind: 'event', id: 'ge:' + it.id, title: it.name, cat: /storm|cyclone/i.test(it.name) ? 'Weather' : 'Disaster', sev: 3, t: Date.parse(it.raw?.date || it.raw?.geometry?.[0]?.date || '') || null, src: 'NASA EONET', lat: it.lat, lon: it.lon, ref: ['ge', it.id] });
  return out;
}

export async function loadEvents() {
  if (busy) return; busy = true;
  try {
    const news = await loadNewsEvents();
    const all = [...fromData(), ...news].filter((e) => e.title);
    all.sort((a, b) => b.sev - a.sev || (b.t || 0) - (a.t || 0));
    S.data.events = all; S.eventsT = Date.now();
    setStatus('events', news.length ? 'ok' : S.eventsErr ? 'partial' : 'ok', { n: all.length, msg: `${news.length} news items (GDELT) + ${all.length - news.length} from alert feeds${S.eventsErr ? ' · ' + S.eventsErr : ''}` });
    emit('data', 'events'); emit('events');
  } finally { busy = false; }
}

export function refreshEventsFromData() { // cheap: rebuild with the cached news when other feeds update
  const all = [...fromData(), ...newsCache].filter((e) => e.title);
  all.sort((a, b) => b.sev - a.sev || (b.t || 0) - (a.t || 0));
  S.data.events = all;
}

export const SEV_NAME = ['', 'Low', 'Guarded', 'Elevated', 'High', 'Critical'];
export const SEV_COL = ['', '#5aa9ff', '#4ee0c2', '#ffb43c', '#ff7a2e', '#ff2d55'];
S.evFilter = S.evFilter || { min: 1, cats: {} };

export function renderEvents(el) {
  const F = S.evFilter, list = (S.data.events || []).filter((e) => e.sev >= F.min && !F.cats[e.cat]);
  const counts = [5, 4, 3, 2, 1].map((s) => (S.data.events || []).filter((e) => e.sev >= s).length); // "High+" = High or Critical
  el.innerHTML = `<div class="ev-sum">${[5, 4, 3, 2, 1].map((s, i) => `<button data-evmin="${s}" class="${F.min === s ? 'on' : ''}" style="--c:${SEV_COL[s]}"><b class="num">${counts[i]}</b><small>${SEV_NAME[s]}${s < 5 ? '+' : ''}</small></button>`).join('')}</div>
    <div class="seg ev-cats">${EV_CATS.map((c) => `<button data-evcat="${c}" class="${F.cats[c] ? '' : 'on'}">${c}</button>`).join('')}</div>
    <div class="hint">${list.length.toLocaleString()} events · updated ${S.eventsT ? fmtAge(Date.now() - S.eventsT) + ' ago' : '…'} · news is refreshed every 10 min${S.eventsErr ? ' · ' + esc(S.eventsErr) : ''}</div>
    ${list.slice(0, 150).map((e) => `<button class="li ev" data-k="event" data-id="${esc(e.id)}"><i class="sevdot s${e.sev}" title="${SEV_NAME[e.sev]}"></i><span class="evcat">${e.cat}</span>${esc(e.title)}<small>${e.t ? fmtAge(Date.now() - e.t) + ' ago' : 'ongoing'} · ${esc(e.src || '')}${e.place ? ' · ' + esc(e.place) + (e.approx ? ' (from the headline)' : '') : !Number.isFinite(e.lat) ? ' · no location' : ''}</small></button>`).join('')}
    <div class="hint">Severity: earthquakes by magnitude, storms by GDACS alert or wind, US alerts by NWS severity, news by keywords in the headline (a rough guide). News places are guessed from the headline.</div>`;
}
