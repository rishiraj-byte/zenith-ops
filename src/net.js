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
