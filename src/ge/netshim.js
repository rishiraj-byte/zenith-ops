// fetch() replacement for GodsEye code: real fetch first, then the Android bridge / PC proxy (no CORS limits).
import { getText } from '../net.js';
export async function zfetch(url, opts = {}) {
  const u = typeof url === 'string' ? url : url?.url;
  const method = (opts.method || 'GET').toUpperCase();
  try {
    return await fetch(url, opts);
  } catch (e) {
    if (method !== 'GET' || !/^https?:/i.test(u || '')) throw e;
    if (opts.signal?.aborted) throw e;
    const text = await getText(u, { timeout: 25000 });
    return new Response(text, { status: 200, headers: { 'content-type': /^\s*[[{]/.test(text) ? 'application/json' : 'text/plain' } });
  }
}
