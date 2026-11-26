// Network layer shared by Android and PC.
// 1) direct fetch (works for CORS-enabled feeds)
// 2) Android: native HTTP via the ZNative JavaScript bridge (no CORS limits)
// 3) PC: the local launcher's /proxy endpoint (no CORS limits)
const pending = new Map();
let seq = 0;

window.__znCb = (id, status, body) => {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  if (status >= 200 && status < 300) p.resolve(body);
  else p.reject(new Error(`native HTTP ${status}`));
};

function nativeFetch(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const id = `n${++seq}`;
    pending.set(id, { resolve, reject });
    try { window.ZNative.fetch(id, url); } catch (e) { pending.delete(id); reject(e); return; }
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('native timeout')); } }, timeoutMs + 2000);
  });
}

async function directFetch(url, timeoutMs) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally { clearTimeout(t); }
}

export const hasNative = () => !!(window.ZNative && typeof window.ZNative.fetch === 'function');
export const hasProxy = () => !!window.ZOPS_PC;

export async function getText(url, { timeout = 20000, preferNative = false } = {}) {
  const errs = [];
  const tryNative = async () => { if (hasNative()) return nativeFetch(url, timeout); throw new Error('no native bridge'); };
  const tryProxy = async () => { if (hasProxy()) return directFetch('/proxy?u=' + encodeURIComponent(url), timeout); throw new Error('no proxy'); };
  const order = preferNative ? [tryNative, tryProxy, () => directFetch(url, timeout)] : [() => directFetch(url, timeout), tryNative, tryProxy];
  for (const f of order) {
    try { return await f(); } catch (e) { errs.push(e.message); }
  }
  throw new Error(errs.join(' / '));
}

export async function getJSON(url, opts) {
  return JSON.parse(await getText(url, opts));
}

// Small persistent cache for slow-changing payloads (TLEs, star catalog, world map).
// Cache Storage when available (secure contexts), else localStorage for small items.
const CACHE = 'zops-data-v1';
export async function cachePut(key, text) {
  try {
    if (window.caches) {
      const c = await caches.open(CACHE);
      await c.put(new Request('/__zops/' + encodeURIComponent(key)), new Response(text, { headers: { 'x-t': String(Date.now()) } }));
      return;
    }
  } catch (_) { /* fall through */ }
  try { if (text.length < 1.5e6) localStorage.setItem('zc.' + key, JSON.stringify({ t: Date.now(), text })); } catch (_) { /* full */ }
}
export async function cacheGet(key) {
  try {
    if (window.caches) {
      const c = await caches.open(CACHE);
      const r = await c.match(new Request('/__zops/' + encodeURIComponent(key)));
      if (r) return { t: Number(r.headers.get('x-t')) || 0, text: await r.text() };
    }
  } catch (_) { /* fall through */ }
  try { const v = localStorage.getItem('zc.' + key); if (v) return JSON.parse(v); } catch (_) { /* ignore */ }
  return null;
}

// Fetch with cache: fresh cache wins, otherwise network, otherwise stale cache, otherwise bundled file.
export async function cachedText(key, url, { maxAgeMs, bundled, timeout } = {}) {
  const c = await cacheGet(key);
  if (c && Date.now() - c.t < maxAgeMs) return { text: c.text, src: 'cache', t: c.t };
  try {
    const text = await getText(url, { timeout });
    cachePut(key, text);
    return { text, src: 'live', t: Date.now() };
  } catch (e) {
    if (c) return { text: c.text, src: 'stale-cache', t: c.t };
    if (bundled) {
      const r = await fetch(bundled);
      if (r.ok) return { text: await r.text(), src: 'bundled', t: 0 };
    }
    throw e;
  }
}

// ── Local AI endpoints (Zadien, Ollama): POST with JSON, long timeouts, private/Tailscale hosts only ──────────────
// PC: through the launcher's /ai relay (no CORS limits); Android: ZNative.ai (no CORS / mixed-content limits);
// plain browser: direct fetch. Resolves with the response text; rejects with "HTTP <status>: <body start>".
const aiPending = new Map();
window.__znAiCb = (id, status, body) => {
  const p = aiPending.get(id); if (!p) return;
  aiPending.delete(id); p({ status, body });
};
export function isLocalAiHost(url) {
  let h = '';
  try { h = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch (_) { return false; }
  if (h === 'localhost' || h === '::1' || !h.includes('.') && !h.includes(':')) return true; // localhost / MagicDNS short names
  if (/\.(ts\.net|local|lan|home\.arpa|internal)$/.test(h)) return true;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  return /^f[cd][0-9a-f]{2}:/.test(h); // IPv6 unique-local (Tailscale uses fd7a:115c:a1e0::/48)
}
export async function aiRequest(url, { method = 'GET', body = null, headers = {}, timeout = 120000 } = {}) {
  if (!isLocalAiHost(url)) throw new Error('only addresses on this device, your home network or Tailscale are allowed');
  const hdrs = { ...headers }; if (body != null) hdrs['Content-Type'] = 'application/json';
  const fail = (status, text) => new Error(`HTTP ${status}${text ? ': ' + String(text).replace(/\s+/g, ' ').slice(0, 140) : ''}`);
  if (window.ZOPS_PC) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout + 5000);
    try {
      const r = await fetch('/ai', { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', 'X-Zops': '1' }, body: JSON.stringify({ url, method, headers: hdrs, body, timeout: Math.round(timeout / 1000) }) });
      const txt = await r.text();
      if (!r.ok) throw r.headers.get('X-Zops-Relay') ? new Error(txt) : fail(r.status, txt); // relay's own errors read as plain text
      return txt;
    } catch (e) { throw e.name === 'AbortError' ? new Error('no answer in time') : e; } finally { clearTimeout(t); }
  }
  if (window.ZNative && typeof window.ZNative.ai === 'function') {
    const r = await new Promise((resolve) => {
      const id = `a${++seq}`; aiPending.set(id, resolve);
      try { window.ZNative.ai(id, url, method, body == null ? '' : body, JSON.stringify(hdrs), timeout); } catch (e) { aiPending.delete(id); resolve({ status: 0, body: e.message }); return; }
      setTimeout(() => { if (aiPending.has(id)) { aiPending.delete(id); resolve({ status: 0, body: 'no answer in time' }); } }, timeout + 5000);
    });
    if (r.status >= 200 && r.status < 300) return r.body;
    throw r.status ? fail(r.status, r.body) : new Error(r.body || 'not reachable');
  }
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(url, { method, headers: hdrs, body: body == null ? undefined : body, signal: ctl.signal });
    const txt = await r.text(); if (!r.ok) throw fail(r.status, txt); return txt;
  } catch (e) { throw e.name === 'AbortError' ? new Error('no answer in time') : e; } finally { clearTimeout(t); }
}
