// Optional GodsEye runtime keys, entered in ☰ → Keys and kept only in this device's local storage.
// GodsEye's own code reads them from window.__ZENV (see src/ge/utils/runtimeEnv.js).
import { S } from './store.js';
import { getJSON } from './net.js';
import { hydrateSharedRuntimeCache, getSharedCacheSections } from './ge/services/sharedRuntimeCache.js';
import { log } from './gelayers.js';

export const KEY_DEFS = [
  ['youtube', 'VITE_YOUTUBE_API_KEY', 'YouTube Data API v3 key', 'adds live YouTube webcams to the CCTV layer (GodsEye feed discovery; ~100 quota units per search query)'],
  ['guardian', 'VITE_GUARDIAN_API_KEY', 'Guardian Open Platform key', 'adds Guardian articles to the Intel wire'],
  ['firebaseUrl', 'VITE_FIREBASE_RTDB_URL', 'Firebase Realtime Database URL', 'GodsEye shared cache (your own Firebase project)'],
  ['cacheSecret', 'VITE_GODSEYE_CACHE_SECRET', 'Shared-cache secret', 'encrypts/decrypts the shared cache (AES via Web Crypto)'],
];

export function applyKeys() {
  const env = (window.__ZENV = window.__ZENV || {});
  for (const [k, name] of KEY_DEFS) env[name] = (S.keys && S.keys[k]) || '';
  env.VITE_AISSTREAM_API_KEY = S.aisKey || '';
}

// Guardian Open Platform content search → Intel-wire items
export async function loadGuardian(query = 'military OR missile OR conflict OR earthquake OR cyclone OR cyberattack OR outage') {
  const key = S.keys?.guardian; if (!key) return [];
  const url = `https://content.guardianapis.com/search?q=${encodeURIComponent(query)}&order-by=newest&page-size=50&api-key=${encodeURIComponent(key)}`;
  const j = await getJSON(url, { timeout: 15000 });
  if (j?.response?.status && j.response.status !== 'ok') throw new Error(j.response.message || 'Guardian API error');
  return (j?.response?.results || []).map((r) => ({ id: r.id, title: r.webTitle, source: 'The Guardian · ' + (r.sectionName || ''), link: r.webUrl, publishedAt: Date.parse(r.webPublicationDate) || null, feed: 'Guardian API' }));
}

// GodsEye shared runtime cache (Firebase RTDB). Needs both the DB URL and the secret.
export async function syncSharedCache(force = false) {
  if (!S.keys?.firebaseUrl || !S.keys?.cacheSecret) return null;
  applyKeys();
  try {
    const r = await hydrateSharedRuntimeCache({ forceRefresh: force });
    S.sharedCache = r?.payload ? getSharedCacheSections(r.payload) : null;
    log(`Shared cache: ${r.status} (${r.source}, integrity ${r.integrity}${r.error ? ', ' + r.error : ''})`, r.status === 'active' ? 'ok' : 'warn');
    return r;
  } catch (e) { log('Shared cache: ' + e.message, 'err'); return null; }
}
