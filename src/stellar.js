// STELLAR EVENTS — exploding and flaring stars reported to the IAU Central Bureau (CBET supernova and
// variable-star/nova feeds, and the Transient Object Confirmation Page), plus sky events computed here:
// Moon phases and close approaches (conjunctions) of the Moon and planets over the next 30 days.
import { S, emit, setStatus } from './store.js';
import { esc, fmtAge } from './util.js';
import { cachedText } from './net.js';
import { bodiesEq, dayNum, precess } from './astro.js';

const FEEDS = [
  ['Supernova', 'https://tamkin3.eps.harvard.edu/rss/cbat/supernova.xml'],
  ['Nova / variable', 'https://tamkin3.eps.harvard.edu/rss/cbat/variable.xml'],
  ['Comet', 'https://tamkin3.eps.harvard.edu/rss/cbat/comet.xml'],
  ['Unconfirmed transient', 'https://www.cbat.eps.harvard.edu/unconf/tocp.xml', 'http://www.cbat.eps.harvard.edu/unconf/tocp.xml'],
];
S.stellar = S.stellar || { transients: [], sky: [], t: 0, err: '' };

// "PNV J19450648+1822422" → RA 19h45m06.48s, Dec +18°22'42.2" (J2000)
export function parseDesignation(text) {
  const m = /\bJ(\d{2})(\d{2})(\d{2})(\d{2})([+-])(\d{2})(\d{2})(\d{2})(\d)\b/.exec(text || '');
  if (!m) return null;
  const ra = (Number(m[1]) + Number(m[2]) / 60 + (Number(m[3]) + Number(m[4]) / 100) / 3600) * 15;
  const dec = (m[5] === '-' ? -1 : 1) * (Number(m[6]) + Number(m[7]) / 60 + (Number(m[8]) + Number(m[9]) / 10) / 3600);
  return ra < 360 && Math.abs(dec) <= 90 ? { ra, dec } : null;
}

function parseRss(xml, type) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  return [...doc.querySelectorAll('item, entry')].slice(0, 25).map((it) => {
    const q = (s) => it.querySelector(s)?.textContent?.trim() || '';
    const title = q('title'), desc = q('description') || q('summary');
    const link = q('link') || it.querySelector('link')?.getAttribute('href') || '';
    const t = Date.parse(q('pubDate') || q('updated') || q('dc\\:date') || '') || null;
    const pos = parseDesignation(title + ' ' + desc);
    if (pos) { const [rd, dd] = precess(pos.ra, pos.dec, new Date()); pos.raD = rd; pos.decD = dd; } // J2000 → of date (for alt/az)
    const kind = /supernova|\bSN ?20\d\d/i.test(title + desc) ? 'Supernova' : /nova\b|PNV/i.test(title + desc) ? 'Nova' : /comet|C\/20/i.test(title) ? 'Comet' : type;
    return { kind: 'transient', id: 'tr:' + (link || title).slice(-60), title, desc: desc.replace(/<[^>]+>/g, ' ').slice(0, 300), link, t, type: kind, ...(pos || {}), hasPos: !!pos };
  }).filter((x) => x.title);
}

async function feed([type, url, alt]) {
  const opt = { maxAgeMs: 3600e3, timeout: 20000 };
  try { return parseRss((await cachedText('cbat:' + type, url, opt)).text, type); }
  catch (e) { if (!alt) throw e; return parseRss((await cachedText('cbat:' + type, alt, opt)).text, type); }
}

export async function loadTransients() {
  const res = await Promise.allSettled(FEEDS.map(feed));
  const items = [], errs = [];
  res.forEach((r, i) => (r.status === 'fulfilled' ? items.push(...r.value) : errs.push(`${FEEDS[i][0]}: ${r.reason?.message}`)));
  const seen = new Set();
  S.stellar.transients = items.filter((x) => !seen.has(x.title) && seen.add(x.title)).sort((a, b) => (b.t || 0) - (a.t || 0));
  S.stellar.err = errs.join('; '); S.stellar.t = Date.now();
  setStatus('stellar', items.length ? (errs.length ? 'partial' : 'ok') : 'error', { n: S.stellar.transients.length, msg: errs.join('; ') || 'IAU CBAT feeds' });
  emit('data', 'stellar'); emit('stellar');
}

const sep = (a, b) => { const D = Math.PI / 180; const c = Math.sin(a.dec * D) * Math.sin(b.dec * D) + Math.cos(a.dec * D) * Math.cos(b.dec * D) * Math.cos((a.ra - b.ra) * D); return Math.acos(Math.max(-1, Math.min(1, c))) / D; };
// ecliptic longitude (of date) from RA/Dec, used for Moon phases (phase = Moon longitude − Sun longitude)
const eclLon = (ra, dec, date) => { const D = Math.PI / 180, e = (23.4393 - 3.563e-7 * dayNum(date)) * D, a = ra * D, d = dec * D; return ((Math.atan2(Math.sin(a) * Math.cos(e) + Math.tan(d) * Math.sin(e), Math.cos(a)) / D) + 360) % 360; };
const NAMES = { moon: 'Moon', mercury: 'Mercury', venus: 'Venus', mars: 'Mars', jupiter: 'Jupiter', saturn: 'Saturn' };

// Moon phases + conjunctions in the next 30 days (hourly sampling, refined to the minimum)
export function computeSkyEvents(from = new Date()) {
  const out = [], H = 3600e3, n = 30 * 24;
  const pos = [];
  for (let i = 0; i <= n; i++) { const t = new Date(from.getTime() + i * H), b = bodiesEq(t); b.phase = (eclLon(b.moon.ra, b.moon.dec, t) - b.sun.eclLon + 720) % 360; pos.push(b); }
  const phase = (e) => e.phase;
  const PH = [[0, 'New Moon'], [90, 'First quarter'], [180, 'Full Moon'], [270, 'Last quarter']];
  for (let i = 1; i <= n; i++) {
    const a = phase(pos[i - 1]), b = phase(pos[i]);
    for (const [deg, name] of PH) {
      const crosses = deg === 0 ? a > 300 && b < 60 : a < deg && b >= deg;
      if (crosses) { const da = deg === 0 ? a - 360 : a, k = (deg - da) / (b - da || 1); out.push({ t: from.getTime() + (i - 1 + k) * H, title: name, type: 'Moon phase' }); }
    }
  }
  const ids = Object.keys(NAMES);
  for (let x = 0; x < ids.length; x++) for (let y = x + 1; y < ids.length; y++) {
    const A = ids[x], B = ids[y], lim = A === 'moon' ? 4 : 3;
    for (let i = 1; i < n; i++) {
      const s0 = sep(pos[i - 1][A], pos[i - 1][B]), s1 = sep(pos[i][A], pos[i][B]), s2 = sep(pos[i + 1][A], pos[i + 1][B]);
      if (s1 <= s0 && s1 < s2 && s1 < lim) {
        const elong = Math.min(sep(pos[i].sun, pos[i][A]), sep(pos[i].sun, pos[i][B]));
        out.push({ t: from.getTime() + i * H, title: `${NAMES[A]} ${s1.toFixed(1)}° from ${NAMES[B]}`, type: 'Conjunction', note: elong < 15 ? 'too close to the Sun to see' : `${Math.round(elong)}° from the Sun`, sepDeg: s1 });
      }
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

export function updateSkyEvents() { S.stellar.sky = computeSkyEvents(); S.stellar.skyT = Date.now(); }

export function renderStellar() {
  const T = S.stellar.transients || [], E = (S.stellar.sky || []).filter((e) => e.t > Date.now() - 6 * 3600e3).slice(0, 14);
  const day = (t) => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return `<div class="hint">Reports from the IAU Central Bureau for Astronomical Telegrams. Most are far too faint for the eye; those with coordinates are marked in AR as ✶.</div>
    ${T.length ? T.slice(0, 16).map((x) => `<div class="li2 tr"><span class="evcat">${esc(x.type)}</span><b>${esc(x.title)}</b><small>${x.t ? fmtAge(Date.now() - x.t) + ' ago · ' : ''}${x.hasPos ? `RA ${x.ra.toFixed(3)}° Dec ${x.dec >= 0 ? '+' : ''}${x.dec.toFixed(3)}° · <button class="mini" data-k="transient" data-id="${esc(x.id)}">Show in sky</button> · ` : ''}${x.link ? `<a href="${esc(x.link)}" target="_blank" rel="noopener">report ↗</a>` : ''}</small></div>`).join('') : `<div class="dim">${S.stellar.t ? 'No reports reachable' + (S.stellar.err ? ': ' + esc(S.stellar.err) : '') : 'Loading reports…'}</div>`}
    <div class="dh sm">Coming up in the sky · next 30 days</div>
    ${E.length ? E.map((e) => `<div class="li2"><b>${esc(e.title)}</b><small>${day(e.t)} · ${e.type}${e.note ? ' · ' + esc(e.note) : ''}</small></div>`).join('') : '<div class="dim">computing…</div>'}
    <div class="hint">Phases and close approaches are computed on this device from low-precision orbits (good to a fraction of a degree and about an hour).</div>`;
}
