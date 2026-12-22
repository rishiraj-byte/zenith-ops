// Overpass API (OpenStreetMap queries). The public servers are slow or down at times (checked 22 Dec 2026 from India:
// private.coffee and kumi.systems answered "runtime error: … osm3s_osm_base", overpass-api.de timed out after 40 s,
// maps.mail.ru answered in 28 s), so every query goes to all of them AT ONCE and the first valid answer wins.
import { getText } from './net.js';

export const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

async function post(base, q, signal) {
  const r = await fetch(base, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}
function parse(txt) {
  let js; try { js = JSON.parse(txt); } catch (_) { const m = /Error<\/strong>:?\s*([^<]{0,90})/.exec(txt) || /runtime error[^<\n]{0,80}/.exec(txt); throw new Error(m ? (m[1] || m[0]).trim() : 'not JSON'); }
  if (!Array.isArray(js.elements)) throw new Error(js.remark || 'no elements');
  if (js.remark && /runtime error|timed out|out of memory/i.test(js.remark) && !js.elements.length) throw new Error(js.remark);
  return js;
}

// → { js, txt, src }. Rejects with every server's error when none answers in `timeout` ms.
export function raceOverpass(q, { timeout = 30000, onTry } = {}) {
  const ctl = new AbortController(), errs = [];
  const tm = setTimeout(() => ctl.abort(), timeout);
  const one = async (base) => {
    const host = new URL(base).host;
    try {
      let txt;
      try { txt = await post(base, q, ctl.signal); }
      catch (e) { if (ctl.signal.aborted) throw e; txt = await getText(`${base}?data=${encodeURIComponent(q)}`, { timeout: Math.max(5000, timeout - 2000) }); } // CORS-blocked → native bridge / PC proxy
      return { js: parse(txt), txt, src: host };
    } catch (e) { errs.push(`${host}: ${ctl.signal.aborted ? 'no answer in ' + Math.round(timeout / 1000) + ' s' : e.message}`); throw e; }
  };
  onTry?.(OVERPASS.map((b) => new URL(b).host));
  return Promise.any(OVERPASS.map(one))
    .then((v) => { ctl.abort(); return v; })
    .catch(() => { throw new Error(errs.join(' · ') || 'no Overpass server answered'); })
    .finally(() => clearTimeout(tm));
}
